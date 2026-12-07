// The object layer: draws the user's additions (text, shapes, pictures,
// comments) over each page and handles creating, selecting, moving and resizing them.
import { measureText, cssFont, baselineOf, LINE_HEIGHT, inkPath, arrowGeom, isMarkup, NOTE_SIZE } from './pdfops.js';
import { cssFamily, screenReady } from './fonts.js';

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  return el;
};
const r2 = (n) => Math.round(n * 100) / 100;
const BOX_TYPES = new Set(['rect', 'ellipse', 'whiteout', 'redact', 'image']);
const DRAG_TOOLS = new Set(['rect', 'ellipse', 'line', 'arrow', 'whiteout', 'redact', 'ink', 'area']);
let nextId = 1;
export const newId = () => `o${Date.now().toString(36)}${(nextId++).toString(36)}`;

/** Bounding box of an object in view coordinates. */
export function bbox(o) {
  switch (o.type) {
    case 'text': { const m = measureText(o); return { x: o.x, y: o.y, w: m.w, h: m.h }; }
    case 'line': case 'arrow': return { x: Math.min(o.x1, o.x2), y: Math.min(o.y1, o.y2), w: Math.abs(o.x2 - o.x1), h: Math.abs(o.y2 - o.y1) };
    case 'ink': {
      const xs = o.points.map((p) => p[0]), ys = o.points.map((p) => p[1]);
      const x = Math.min(...xs), y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    case 'highlight': case 'underline': case 'strikeout': {
      const x = Math.min(...o.rects.map((q) => q.x)), y = Math.min(...o.rects.map((q) => q.y));
      return { x, y, w: Math.max(...o.rects.map((q) => q.x + q.w)) - x, h: Math.max(...o.rects.map((q) => q.y + q.h)) - y };
    }
    case 'note': return { x: o.x, y: o.y, w: NOTE_SIZE, h: NOTE_SIZE };
    default: return { x: o.x, y: o.y, w: o.w, h: o.h };
  }
}

/** Move an object by (dx, dy). */
export function translate(o, dx, dy) {
  if (o.type === 'line' || o.type === 'arrow') { o.x1 += dx; o.x2 += dx; o.y1 += dy; o.y2 += dy; }
  else if (o.type === 'ink') o.points = o.points.map(([x, y]) => [x + dx, y + dy]);
  else if (isMarkup(o.type)) o.rects = o.rects.map((q) => ({ ...q, x: q.x + dx, y: q.y + dy }));
  else { o.x += dx; o.y += dy; if (o.cover) { o.cover.x += dx; o.cover.y += dy; } }
}

/** Turn an object a quarter turn clockwise with its page; (W, H) is the page size before turning. */
export function rotateWithPage(o, W, H) {
  const pt = (x, y) => [H - y, x];
  const box = (b) => ({ x: H - b.y - b.h, y: b.x, w: b.h, h: b.w });
  if (o.type === 'line' || o.type === 'arrow') { [o.x1, o.y1] = pt(o.x1, o.y1); [o.x2, o.y2] = pt(o.x2, o.y2); }
  else if (o.type === 'ink') o.points = o.points.map(([x, y]) => pt(x, y));
  else if (isMarkup(o.type)) o.rects = o.rects.map((q) => ({ ...q, ...box(q) }));
  else if (o.type === 'text' || o.type === 'image') {
    // These keep their own shape and gain a quarter turn about their centre.
    const b = bbox(o);
    const [cx, cy] = pt(b.x + b.w / 2, b.y + b.h / 2);
    if (o.cover) Object.assign(o.cover, box(o.cover));
    o.x = cx - b.w / 2; o.y = cy - b.h / 2;
    o.rot = ((o.rot || 0) + 90) % 360;
  } else if (o.type === 'note') { [o.x, o.y] = pt(o.x, o.y + NOTE_SIZE); }
  else Object.assign(o, box(o));
}

export class Overlay {
  /**
   * `host` supplies: objs(pageIndex), pageView(pageNumber), tool(), setTool(name),
   * props(type), commit(label, fn), selected(), select(id, pageIndex), assets,
   * editNote(obj, pageIndex), author(), onPlaced().
   */
  constructor(host, container) {
    this.host = host;
    this.container = container;
    this.drag = null;
    this.editor = null;
    this.pending = null; // an image waiting to be placed, or a rectangle request
    container.addEventListener('pointerdown', (e) => this.onDown(e));
    window.addEventListener('pointermove', (e) => this.onMove(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    window.addEventListener('pointercancel', (e) => this.onUp(e));
  }

  // ---- layers ---------------------------------------------------------------
  layerFor(pageNumber, create = true) {
    const view = this.host.pageView(pageNumber);
    if (!view || !view.div) return null;
    let layer = view.div.querySelector(':scope > .objLayer');
    if (!layer && create) {
      layer = document.createElement('div');
      layer.className = 'objLayer';
      layer.dataset.page = String(pageNumber);
      layer.append(svgEl('svg', { preserveAspectRatio: 'none' }));
      view.div.append(layer);
    }
    if (layer) {
      const vp = view.viewport;
      const W = vp.width / vp.scale, H = vp.height / vp.scale;
      layer.firstChild.setAttribute('viewBox', `0 0 ${r2(W)} ${r2(H)}`);
      layer._size = { W, H, scale: vp.scale };
    }
    return layer;
  }

  pageSize(pageNumber) {
    const view = this.host.pageView(pageNumber);
    const vp = view.viewport;
    return { W: vp.width / vp.scale, H: vp.height / vp.scale, scale: vp.scale };
  }

  render(pageNumber) {
    const layer = this.layerFor(pageNumber);
    if (!layer) return;
    const svg = layer.firstChild;
    const objs = this.host.objs(pageNumber - 1) || [];
    const sel = this.host.selected();
    const frag = document.createDocumentFragment();
    for (const o of objs) {
      if (this.editor && this.editor.obj.id === o.id) continue;
      const el = this.draw(o);
      if (el) { el.classList.add('obj'); el.dataset.id = o.id; frag.append(el); }
    }
    if (this.drag && this.drag.draft && this.drag.pageNumber === pageNumber) {
      const el = this.draw(this.drag.draft);
      if (el) { el.style.pointerEvents = 'none'; frag.append(el); }
    }
    const selObj = sel && sel.pageIndex === pageNumber - 1 ? objs.find((o) => o.id === sel.id) : null;
    if (selObj && !(this.editor && this.editor.obj.id === selObj.id)) frag.append(this.drawSelection(selObj, layer._size.scale));
    svg.replaceChildren(frag);
  }

  renderAll() {
    for (const layer of this.container.querySelectorAll('.objLayer')) this.render(Number(layer.dataset.page));
  }

  draw(o) {
    const alpha = o.opacity == null ? null : o.opacity;
    switch (o.type) {
      case 'rect': return svgEl('rect', { x: o.x, y: o.y, width: o.w, height: o.h, fill: o.fill || 'transparent', 'fill-opacity': o.fill ? 1 : 0, stroke: o.stroke, 'stroke-width': o.width, opacity: alpha });
      case 'ellipse': return svgEl('ellipse', { cx: o.x + o.w / 2, cy: o.y + o.h / 2, rx: o.w / 2, ry: o.h / 2, fill: o.fill || 'transparent', 'fill-opacity': o.fill ? 1 : 0, stroke: o.stroke, 'stroke-width': o.width, opacity: alpha });
      case 'whiteout': return svgEl('rect', { x: o.x, y: o.y, width: o.w, height: o.h, fill: o.fill || '#ffffff' });
      case 'redact': {
        const g = svgEl('g');
        g.append(svgEl('rect', { x: o.x, y: o.y, width: o.w, height: o.h, fill: o.fill || '#000000' }));
        return g;
      }
      case 'line': {
        const g = svgEl('g', { opacity: alpha });
        g.append(svgEl('line', { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, stroke: 'transparent', 'stroke-width': Math.max(o.width, 10) }));
        g.append(svgEl('line', { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, stroke: o.stroke, 'stroke-width': o.width, 'stroke-linecap': 'round' }));
        return g;
      }
      case 'arrow': {
        const a = arrowGeom(o);
        const g = svgEl('g', { opacity: alpha });
        g.append(svgEl('line', { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, stroke: 'transparent', 'stroke-width': Math.max(o.width, 10) }));
        g.append(svgEl('line', { x1: o.x1, y1: o.y1, x2: a.shaftEnd[0], y2: a.shaftEnd[1], stroke: o.stroke, 'stroke-width': o.width }));
        g.append(svgEl('polygon', { points: a.head.map((p) => p.map(r2).join(',')).join(' '), fill: o.stroke }));
        return g;
      }
      case 'ink': {
        const d = inkPath(o.points).map((c) => `${c[0]}${c.slice(1).map(r2).join(' ')}`).join('');
        const g = svgEl('g', { opacity: alpha });
        g.append(svgEl('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': Math.max(o.width, 10) }));
        g.append(svgEl('path', { d, fill: 'none', stroke: o.stroke, 'stroke-width': o.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
        return g;
      }
      case 'image': {
        const asset = this.host.assets.get(o.asset);
        const g = svgEl('g', { opacity: alpha });
        if (o.rot) g.setAttribute('transform', `rotate(${o.rot} ${o.x + o.w / 2} ${o.y + o.h / 2})`);
        g.append(svgEl('image', { x: o.x, y: o.y, width: o.w, height: o.h, href: asset ? asset.url : '', preserveAspectRatio: 'none' }));
        return g;
      }
      case 'text': {
        screenReady(o); // starts loading its font if needed; the layer is drawn again when it arrives
        const m = measureText(o);
        const g = svgEl('g');
        if (o.rot) g.setAttribute('transform', `rotate(${o.rot} ${o.x + m.w / 2} ${o.y + m.h / 2})`);
        if (o.cover) g.append(svgEl('rect', { x: o.cover.x, y: o.cover.y, width: o.cover.w, height: o.cover.h, fill: o.cover.color || '#ffffff' }));
        g.append(svgEl('rect', { x: o.x, y: o.y, width: m.w, height: m.h, fill: 'transparent' }));
        const t = svgEl('text', { fill: o.color, 'font-size': o.size, 'font-family': cssFamily(o.font), 'font-weight': o.bold ? 'bold' : 'normal', 'font-style': o.italic ? 'italic' : 'normal', 'xml:space': 'preserve' });
        t.style.whiteSpace = 'pre';
        m.lines.forEach((line, i) => {
          const ts = svgEl('tspan', { x: o.x, y: o.y + i * o.size * LINE_HEIGHT + o.size * baselineOf(o) });
          ts.textContent = line;
          t.append(ts);
        });
        g.append(t);
        return g;
      }
      case 'highlight': case 'underline': case 'strikeout': {
        const g = svgEl('g', { opacity: alpha });
        g.classList.add('markup');
        for (const q of o.rects) {
          if (o.type === 'highlight') g.append(svgEl('rect', { x: q.x, y: q.y, width: q.w, height: q.h, fill: o.color, 'fill-opacity': 0.45 }));
          else {
            const y = q.y + q.h * (o.type === 'underline' ? 0.92 : 0.55);
            g.append(svgEl('rect', { x: q.x, y: q.y, width: q.w, height: q.h, fill: 'transparent' }));
            g.append(svgEl('line', { x1: q.x, y1: y, x2: q.x + q.w, y2: y, stroke: o.color, 'stroke-width': Math.max(0.6, Math.min(q.h, q.w) * 0.07) }));
          }
        }
        if (o.note) g.append(Object.assign(svgEl('title'), { textContent: o.note }));
        return g;
      }
      case 'note': {
        const g = svgEl('g', { transform: `translate(${o.x} ${o.y})` });
        g.append(svgEl('path', { d: 'M1 1h18v14H10l-5 4 1.5-4H1z', fill: o.color || '#ffd54f', stroke: '#333', 'stroke-width': 1, 'stroke-linejoin': 'round' }));
        g.append(svgEl('path', { d: 'M5 5h10M5 8.5h10M5 12h6', stroke: '#333', 'stroke-width': 0.8, fill: 'none' }));
        g.append(Object.assign(svgEl('title'), { textContent: o.note || '' }));
        return g;
      }
      default: return null;
    }
  }

  drawSelection(o, scale) {
    const g = svgEl('g');
    const b = bbox(o);
    const pad = 3 / scale, hs = 4.5 / scale;
    const box = svgEl('rect', { class: 'selbox', x: b.x - pad, y: b.y - pad, width: b.w + pad * 2, height: b.h + pad * 2 });
    if (o.rot) {
      const swap = o.rot % 180 !== 0;
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2, w = swap ? b.h : b.w, hh = swap ? b.w : b.h;
      Object.entries({ x: cx - w / 2 - pad, y: cy - hh / 2 - pad, width: w + pad * 2, height: hh + pad * 2 }).forEach(([k, v]) => box.setAttribute(k, v));
    }
    g.append(box);
    const handle = (name, x, y) => g.append(svgEl('rect', { class: 'handle', 'data-handle': name, x: x - hs, y: y - hs, width: hs * 2, height: hs * 2, rx: hs / 3, style: `cursor:${{ nw: 'var(--nwse)', se: 'var(--nwse)', ne: 'var(--nesw)', sw: 'var(--nesw)', p1: 'var(--cross)', p2: 'var(--cross)' }[name]}` }));
    if (o.type === 'line' || o.type === 'arrow') { handle('p1', o.x1, o.y1); handle('p2', o.x2, o.y2); }
    else if (BOX_TYPES.has(o.type) && !o.rot) {
      handle('nw', b.x, b.y); handle('ne', b.x + b.w, b.y); handle('sw', b.x, b.y + b.h); handle('se', b.x + b.w, b.y + b.h);
    }
    return g;
  }

  // ---- pointer handling -------------------------------------------------------
  hit(e) {
    const layer = e.target.closest && e.target.closest('.objLayer');
    const pageDiv = e.target.closest && e.target.closest('.page');
    if (!pageDiv) return null;
    const pageNumber = Number(pageDiv.dataset.pageNumber);
    const lay = layer || this.layerFor(pageNumber);
    if (!lay) return null;
    return { pageNumber, layer: lay, pt: this.point(lay, e) };
  }

  point(layer, e) {
    const svg = layer.firstChild;
    const m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  onDown(e) {
    if (e.button !== 0) return;
    if (this.editor && e.target !== this.editor.el) this.finishEdit();
    const tool = this.host.tool();
    const h = this.hit(e);
    const objEl = e.target.closest && e.target.closest('.objLayer .obj');
    const handleEl = e.target.closest && e.target.closest('.objLayer .handle');

    if (this.pending && h) { // placing a picture, or asking for a rectangle
      e.preventDefault();
      if (this.pending.kind === 'image') this.placeImage(h);
      else this.drag = { kind: 'request', pageNumber: h.pageNumber, layer: h.layer, start: h.pt, draft: { type: 'rect', x: h.pt.x, y: h.pt.y, w: 0, h: 0, stroke: '#1f6feb', width: 1, fill: '#1f6feb', opacity: 0.25 } };
      return;
    }

    if (tool === 'select') {
      if (handleEl && h) {
        const sel = this.host.selected();
        const o = this.find(sel);
        if (o) { e.preventDefault(); this.drag = { kind: 'resize', handle: handleEl.dataset.handle, pageNumber: h.pageNumber, layer: h.layer, start: h.pt, orig: structuredClone(o), id: o.id, moved: false }; }
        return;
      }
      if (objEl && h) {
        e.preventDefault();
        const id = objEl.dataset.id;
        // Two presses on the same object in quick succession open it (the drawing is rebuilt on
        // selection, so the browser's own double-click event cannot be relied on).
        const twice = this.lastDown && this.lastDown.id === id && e.timeStamp - this.lastDown.t < 450
          && Math.hypot(e.clientX - this.lastDown.x, e.clientY - this.lastDown.y) < 6;
        this.lastDown = twice ? null : { id, t: e.timeStamp, x: e.clientX, y: e.clientY };
        this.host.select(id, h.pageNumber - 1);
        if (twice) { this.openObject(id, h.pageNumber); return; }
        const o = this.find({ id, pageIndex: h.pageNumber - 1 });
        if (o) this.drag = { kind: 'move', pageNumber: h.pageNumber, layer: h.layer, start: h.pt, orig: structuredClone(o), id, moved: false };
        return;
      }
      if (this.host.selected() && !e.target.closest('#selbar')) this.host.select(null);
      return;
    }
    if (!h) return;

    if (DRAG_TOOLS.has(tool)) {
      e.preventDefault();
      const p = this.host.props(tool);
      let draft;
      if (tool === 'ink') draft = { type: 'ink', points: [[h.pt.x, h.pt.y]], stroke: p.color, width: p.width, opacity: p.opacity };
      else if (tool === 'line' || tool === 'arrow') draft = { type: tool, x1: h.pt.x, y1: h.pt.y, x2: h.pt.x, y2: h.pt.y, stroke: p.color, width: p.width, opacity: p.opacity };
      else if (tool === 'whiteout') draft = { type: 'whiteout', x: h.pt.x, y: h.pt.y, w: 0, h: 0, fill: p.color };
      else if (tool === 'redact') draft = { type: 'redact', x: h.pt.x, y: h.pt.y, w: 0, h: 0, fill: p.color || '#000000' };
      else draft = { type: tool, x: h.pt.x, y: h.pt.y, w: 0, h: 0, stroke: p.color, width: p.width, fill: p.fill || null, opacity: p.opacity };
      this.drag = { kind: 'create', pageNumber: h.pageNumber, layer: h.layer, start: h.pt, draft, shift: e.shiftKey };
      return;
    }
    if (tool === 'text') {
      e.preventDefault();
      if (objEl) { const o = this.find({ id: objEl.dataset.id, pageIndex: h.pageNumber - 1 }); if (o && o.type === 'text') { this.startEdit(h.pageNumber, o, false); return; } }
      const p = this.host.props('text');
      this.startEdit(h.pageNumber, { id: newId(), type: 'text', x: h.pt.x, y: h.pt.y - p.size * 0.6, text: '', size: p.size, font: p.font, bold: p.bold, italic: p.italic, color: p.color }, true);
      return;
    }
    if (tool === 'note') {
      e.preventDefault();
      const p = this.host.props('note');
      const o = { id: newId(), type: 'note', x: h.pt.x - NOTE_SIZE / 2, y: h.pt.y - NOTE_SIZE / 2, note: '', color: p.color, author: this.host.author(), date: new Date().toISOString() };
      this.host.editNote(o, h.pageNumber - 1, true);
    }
  }

  onMove(e) {
    const d = this.drag;
    if (!d) return;
    const pt = this.point(d.layer, e);
    const { W, H } = d.layer._size;
    const cl = { x: Math.max(0, Math.min(W, pt.x)), y: Math.max(0, Math.min(H, pt.y)) };
    if (d.kind === 'create' || d.kind === 'request') {
      const o = d.draft;
      if (o.type === 'ink') {
        const last = o.points[o.points.length - 1];
        if (Math.hypot(cl.x - last[0], cl.y - last[1]) > 0.7) o.points.push([r2(cl.x), r2(cl.y)]);
      } else if (o.type === 'line' || o.type === 'arrow') {
        o.x2 = cl.x; o.y2 = cl.y;
        if (e.shiftKey) { // snap to 45 degree steps
          const ang = Math.round(Math.atan2(cl.y - o.y1, cl.x - o.x1) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(cl.x - o.x1, cl.y - o.y1);
          o.x2 = o.x1 + Math.cos(ang) * len; o.y2 = o.y1 + Math.sin(ang) * len;
        }
      } else {
        let w = cl.x - d.start.x, hh = cl.y - d.start.y;
        if (e.shiftKey && d.kind === 'create') { const s = Math.max(Math.abs(w), Math.abs(hh)); w = Math.sign(w || 1) * s; hh = Math.sign(hh || 1) * s; }
        o.x = Math.min(d.start.x, d.start.x + w); o.y = Math.min(d.start.y, d.start.y + hh); o.w = Math.abs(w); o.h = Math.abs(hh);
      }
      this.render(d.pageNumber);
      return;
    }
    const dx = pt.x - d.start.x, dy = pt.y - d.start.y;
    if (!d.moved && Math.hypot(dx, dy) * d.layer._size.scale < 3) return;
    d.moved = true;
    const live = this.find({ id: d.id, pageIndex: d.pageNumber - 1 });
    if (!live) return;
    const o = structuredClone(d.orig);
    if (d.kind === 'move') {
      const b = bbox(o);
      // Keep at least a corner of the object on the page.
      const mx = Math.max(-b.x - b.w + 8, Math.min(W - b.x - 8, dx)), my = Math.max(-b.y - b.h + 8, Math.min(H - b.y - 8, dy));
      translate(o, mx, my);
    } else if (d.handle === 'p1') { o.x1 = cl.x; o.y1 = cl.y; }
    else if (d.handle === 'p2') { o.x2 = cl.x; o.y2 = cl.y; }
    else {
      let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
      if (d.handle.includes('w')) x0 = cl.x; else x1 = cl.x;
      if (d.handle.includes('n')) y0 = cl.y; else y1 = cl.y;
      let w = Math.max(4, Math.abs(x1 - x0)), hh = Math.max(4, Math.abs(y1 - y0));
      if (o.type === 'image' ? !e.shiftKey : e.shiftKey) { // pictures keep their proportions unless Shift is held
        const ratio = d.orig.w / d.orig.h;
        if (w / hh > ratio) hh = w / ratio; else w = hh * ratio;
      }
      o.x = d.handle.includes('w') ? d.orig.x + d.orig.w - w : d.orig.x;
      o.y = d.handle.includes('n') ? d.orig.y + d.orig.h - hh : d.orig.y;
      o.w = w; o.h = hh;
    }
    Object.assign(live, o);
    this.render(d.pageNumber);
  }

  onUp() {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.kind === 'request') {
      const r = d.draft;
      this.render(d.pageNumber);
      if (r.w > 8 && r.h > 8) { const p = this.pending; this.pending = null; document.body.classList.remove('placing'); p.resolve({ pageIndex: d.pageNumber - 1, x: r.x, y: r.y, w: r.w, h: r.h }); }
      return;
    }
    if (d.kind === 'create') {
      const o = d.draft;
      const b = bbox(o);
      const tiny = o.type === 'ink' ? o.points.length < 2 : (o.type === 'line' || o.type === 'arrow') ? Math.hypot(b.w, b.h) < 4 : (b.w < 4 || b.h < 4);
      if (tiny) { this.render(d.pageNumber); return; }
      o.id = newId();
      this.host.commit(`Add ${o.type}`, () => this.host.objs(d.pageNumber - 1).push(o));
      if (o.type !== 'ink' && o.type !== 'whiteout' && o.type !== 'redact') { this.host.setTool('select'); this.host.select(o.id, d.pageNumber - 1); }
      else this.render(d.pageNumber);
      return;
    }
    if (d.moved) {
      // The object was changed live while dragging; record it as one undoable step.
      const live = this.find({ id: d.id, pageIndex: d.pageNumber - 1 });
      const after = structuredClone(live);
      Object.assign(live, d.orig);
      for (const k of Object.keys(live)) if (!(k in d.orig)) delete live[k];
      this.host.commit('Move', () => Object.assign(live, after));
    }
  }

  openObject(id, pageNumber) {
    const o = this.find({ id, pageIndex: pageNumber - 1 });
    if (!o) return;
    if (o.type === 'text') this.startEdit(pageNumber, o, false);
    else if (o.type === 'note' || isMarkup(o.type)) this.host.editNote(o, pageNumber - 1, false);
  }

  find(sel) {
    if (!sel) return null;
    return (this.host.objs(sel.pageIndex) || []).find((o) => o.id === sel.id) || null;
  }

  // ---- text editing -------------------------------------------------------------
  startEdit(pageNumber, obj, isNew, original = null) {
    this.finishEdit();
    const view = this.host.pageView(pageNumber);
    const { scale } = this.pageSize(pageNumber);
    const el = document.createElement('textarea');
    el.className = 'textEditor';
    el.value = obj.text;
    el.spellcheck = false;
    el.wrap = 'off';
    this.editor = { el, obj, pageNumber, isNew, original };
    const fit = () => {
      screenReady(obj);
      const o = { ...obj, text: el.value || ' ' };
      const m = measureText(o);
      el.style.font = cssFont(obj, obj.size * scale);
      el.style.lineHeight = String(LINE_HEIGHT);
      el.style.color = obj.color;
      el.style.left = `${obj.x * scale - 1}px`;
      el.style.top = `${obj.y * scale - 1}px`;
      el.style.width = `${(m.w + obj.size * 0.8) * scale + 2}px`;
      el.style.height = `${m.h * scale + 2}px`;
      if (obj.cover) el.style.background = obj.cover.color || '#ffffff';
    };
    this.editor.fit = fit;
    el.addEventListener('input', fit);
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); this.finishEdit(); }
    });
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('blur', () => setTimeout(() => { if (this.editor && this.editor.el === el && document.activeElement !== el) this.finishEdit(); }, 0));
    view.div.append(el);
    fit();
    this.render(pageNumber);
    el.focus();
    if (isNew && !original) el.select(); else el.setSelectionRange(el.value.length, el.value.length);
  }

  finishEdit() {
    const ed = this.editor;
    if (!ed) return;
    this.editor = null;
    const text = ed.el.value.replace(/\s+$/, '');
    ed.el.remove();
    const pageIndex = ed.pageNumber - 1;
    const list = this.host.objs(pageIndex);
    if (ed.isNew) {
      const unchanged = ed.original != null && text === ed.original;
      if (text && !unchanged) {
        const o = { ...ed.obj, text };
        this.host.commit('Add text', () => list.push(o));
        this.host.setTool('select');
        this.host.select(o.id, pageIndex);
        return;
      }
      if (ed.original != null && !text) { // existing text was cleared: keep just the cover
        const o = { ...ed.obj, type: 'whiteout', x: ed.obj.cover.x, y: ed.obj.cover.y, w: ed.obj.cover.w, h: ed.obj.cover.h, fill: ed.obj.cover.color };
        delete o.cover; delete o.text;
        this.host.commit('Remove text', () => list.push(o));
      }
    } else if (text !== ed.obj.text) {
      const live = list.find((o) => o.id === ed.obj.id);
      if (live) {
        if (text) this.host.commit('Edit text', () => { live.text = text; });
        else this.host.commit('Delete text', () => list.splice(list.indexOf(live), 1));
      }
    }
    this.render(ed.pageNumber);
  }

  refreshEditor() {
    if (!this.editor) return;
    const view = this.host.pageView(this.editor.pageNumber);
    if (view && view.div && this.editor.el.parentNode !== view.div) view.div.append(this.editor.el);
    this.editor.fit();
  }

  // ---- placing pictures and asking for a rectangle ---------------------------------
  /** The next click on a page places this picture there. */
  beginPlaceImage(assetId, opts = {}) {
    this.cancelPending();
    this.pending = { kind: 'image', assetId, ...opts };
    document.body.classList.add('placing');
    if (this.host.status) this.host.status();
  }

  placeImage(h) {
    const p = this.pending;
    this.pending = null;
    document.body.classList.remove('placing');
    const asset = this.host.assets.get(p.assetId);
    const { W, H } = h.layer._size;
    const maxW = p.maxW || W * 0.5, maxH = p.maxH || H * 0.5;
    const k = Math.min(1, maxW / (asset.w * 0.75), maxH / (asset.h * 0.75));
    const w = asset.w * 0.75 * k, hh = asset.h * 0.75 * k;
    const o = { id: newId(), type: 'image', asset: p.assetId, x: Math.max(0, Math.min(W - w, h.pt.x - w / 2)), y: Math.max(0, Math.min(H - hh, h.pt.y - hh / 2)), w, h: hh, opacity: 1 };
    if (p.signature) o.signature = true;
    this.host.commit('Add image', () => this.host.objs(h.pageNumber - 1).push(o));
    this.host.setTool('select');
    this.host.select(o.id, h.pageNumber - 1);
  }

  /** Ask the user to drag a rectangle on a page. Resolves with { pageIndex, x, y, w, h } or null. */
  requestRect() {
    this.cancelPending();
    return new Promise((resolve) => {
      this.pending = { kind: 'rect', resolve };
      document.body.classList.add('placing');
      if (this.host.status) this.host.status();
    });
  }

  cancelPending() {
    if (!this.pending) return false;
    const p = this.pending;
    this.pending = null;
    document.body.classList.remove('placing');
    if (p.resolve) p.resolve(null);
    return true;
  }
}

/** Rectangles covering the current text selection, grouped by page: Map(pageNumber -> [{x,y,w,h}]). */
export function selectionRects(overlay) {
  const sel = getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const byPage = new Map();
  for (let i = 0; i < sel.rangeCount; i++) {
    const range = sel.getRangeAt(i);
    const root = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentNode;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    if (range.commonAncestorContainer.nodeType === 3) nodes.push(range.commonAncestorContainer);
    else for (let n = walker.nextNode(); n; n = walker.nextNode()) if (range.intersectsNode(n)) nodes.push(n);
    for (const node of nodes) {
      const span = node.parentElement;
      if (!span || !span.closest('.textLayer') || span.classList.contains('endOfContent') || !node.data.trim()) continue;
      const pageDiv = span.closest('.page');
      if (!pageDiv) continue;
      const pageNumber = Number(pageDiv.dataset.pageNumber);
      const layer = overlay.layerFor(pageNumber);
      if (!layer) continue;
      const r = document.createRange();
      r.setStart(node, node === range.startContainer ? range.startOffset : 0);
      r.setEnd(node, node === range.endContainer ? range.endOffset : node.data.length);
      const inv = layer.firstChild.getScreenCTM().inverse();
      for (const cr of r.getClientRects()) {
        if (cr.width < 0.5 || cr.height < 0.5) continue;
        const a = new DOMPoint(cr.left, cr.top).matrixTransform(inv), b = new DOMPoint(cr.right, cr.bottom).matrixTransform(inv);
        if (!byPage.has(pageNumber)) byPage.set(pageNumber, []);
        byPage.get(pageNumber).push({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });
      }
    }
  }
  // Join pieces that sit on the same line.
  for (const [page, rects] of byPage) {
    rects.sort((p, q) => (Math.abs(p.y - q.y) < Math.min(p.h, q.h) * 0.5 ? p.x - q.x : p.y - q.y));
    const merged = [];
    for (const q of rects) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.y - q.y) < Math.min(last.h, q.h) * 0.5 && q.x <= last.x + last.w + Math.max(last.h, q.h) * 0.6) {
        const x1 = Math.max(last.x + last.w, q.x + q.w), y0 = Math.min(last.y, q.y), y1 = Math.max(last.y + last.h, q.y + q.h);
        last.w = x1 - last.x; last.y = y0; last.h = y1 - y0;
      } else merged.push({ ...q });
    }
    byPage.set(page, merged.map((q) => ({ x: r2(q.x), y: r2(q.y), w: r2(q.w), h: r2(q.h) })));
  }
  return byPage.size ? byPage : null;
}
