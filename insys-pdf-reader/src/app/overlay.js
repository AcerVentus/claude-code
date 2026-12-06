// Draws editable objects on top of pages and handles selecting, moving,
// resizing, text editing and comment pop-ups.
import { store, on, emit, findObject, setSelection, commitObjects, status, setTypingDirty } from './store.js';
import { app } from './app.js';
import { s, h, icon, clamp } from './dom.js';
import {
  ANNOT_TYPES, MARKUP_TYPES, BOX_TYPES, FONT_FAMILIES, NOTE_SIZE, TEXT_PAD, newId, boxAxes, boxCorners, arrowHead,
  objectBounds, translateObject, textBoxSize, textBaseline, smoothPath,
} from '../model.js';
import { fontKey, layoutSync } from '../pdf/bake.js';

export const TYPE_LABELS = {
  highlight: 'Highlight', underline: 'Underline', strikeout: 'Strikethrough', note: 'Note', ink: 'Drawing',
  rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', text: 'Text', image: 'Image',
  whiteout: 'Whiteout', redact: 'Redaction mark',
};
export const labelOf = (o) => (o.type === 'image' && o.role === 'signature' ? 'Signature' : o.type === 'image' && o.role === 'stamp' ? 'Stamp' : TYPE_LABELS[o.type] || 'Object');

const RECT_TYPES = new Set(['rect', 'ellipse', 'whiteout', 'redact']);
const isMovable = (o) => !MARKUP_TYPES.has(o.type);

/* ---------- text layout ---------- */

let measureCtx = null;
export const cssFont = (o, px) => `${o.italic ? 'italic ' : ''}${o.bold ? 'bold ' : ''}${px}px ${(FONT_FAMILIES[o.font] || FONT_FAMILIES.Helvetica).css}`;

/** Lines, their widths in points and the resulting box size of a text object. */
export function layoutText(o) {
  const lines = String(o.text).split('\n').map((l) => l.replace(/\t/g, '    '));
  let { widths, encodable } = layoutSync(o.text, fontKey(o), o.size);
  if (!encodable) {
    // Characters outside the built-in PDF fonts: measured (and later saved) with the system font.
    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
    measureCtx.font = cssFont(o, 100);
    widths = lines.map((l) => (measureCtx.measureText(l).width * o.size) / 100);
  }
  return { lines, widths, encodable, ...textBoxSize(widths, o.size) };
}

/* ---------- drawing ---------- */

const inkD = (flat) => smoothPath(flat).map((g) => (g.op === 'Q' ? `Q${g.c[0]} ${g.c[1]} ${g.p[0]} ${g.p[1]}` : `${g.op}${g.p[0]} ${g.p[1]}`)).join('');
const quadPoints = (q) => `${q[0]},${q[1]} ${q[2]},${q[3]} ${q[6]},${q[7]} ${q[4]},${q[5]}`;
const darker = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${[n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(v * 0.55)).join(',')})`;
};
const localMatrix = (o) => { const { u, v } = boxAxes(o.rot); return `matrix(${u[0]} ${u[1]} ${v[0]} ${v[1]} ${o.x} ${o.y})`; };

/**
 * Build the SVG for one object, in PDF user space.
 * Returns { node, multiply } where `multiply` (optional) belongs in the blend layer under the text.
 */
export function buildObject(o, { hitScale = 1, thumb = false } = {}) {
  const g = s('g', { class: `ix-obj${isMovable(o) ? ' ix-movable' : ''}`, 'data-id': o.id });
  let multiply = null;
  const opacity = o.opacity ?? 1;
  const hitW = (w) => Math.max(w || 0, 10 / hitScale);
  switch (o.type) {
    case 'highlight': {
      const vis = s('g', { fill: o.color, opacity, 'data-id': o.id });
      for (const q of o.quads) vis.append(s('polygon', { points: quadPoints(q) }));
      if (thumb) { vis.setAttribute('opacity', opacity * 0.45); g.append(vis); } else multiply = vis;
      for (const q of o.quads) g.append(s('polygon', { points: quadPoints(q), fill: 'none', class: 'ix-hit-fill' }));
      break;
    }
    case 'underline': case 'strikeout': {
      const t = o.type === 'underline' ? 0.08 : 0.4;
      for (const q of o.quads) {
        const hgt = Math.hypot(q[0] - q[4], q[1] - q[5]);
        g.append(s('line', {
          x1: q[4] + t * (q[0] - q[4]), y1: q[5] + t * (q[1] - q[5]), x2: q[6] + t * (q[2] - q[6]), y2: q[7] + t * (q[3] - q[7]),
          stroke: o.color, 'stroke-width': Math.max(0.5, hgt * 0.07), opacity,
        }));
        g.append(s('polygon', { points: quadPoints(q), fill: 'none', class: 'ix-hit-fill' }));
      }
      break;
    }
    case 'ink': {
      const d = o.paths.map(inkD).join('');
      g.append(s('path', { d, fill: 'none', stroke: o.color, 'stroke-width': o.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity }));
      g.append(s('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': hitW(o.width), 'stroke-linecap': 'round', class: 'ix-hit-stroke' }));
      break;
    }
    case 'rect': case 'ellipse': {
      const x = Math.min(o.x1, o.x2); const y = Math.min(o.y1, o.y2); const w = Math.abs(o.x2 - o.x1); const hgt = Math.abs(o.y2 - o.y1);
      const geom = o.type === 'rect' ? ['rect', { x, y, width: w, height: hgt }] : ['ellipse', { cx: x + w / 2, cy: y + hgt / 2, rx: w / 2, ry: hgt / 2 }];
      g.append(s(geom[0], { ...geom[1], fill: o.fill || 'none', stroke: o.color, 'stroke-width': o.width, opacity }));
      g.append(s(geom[0], { ...geom[1], fill: 'none', stroke: 'transparent', 'stroke-width': hitW(o.width), class: o.fill ? 'ix-hit-all' : 'ix-hit-stroke' }));
      break;
    }
    case 'line': case 'arrow': {
      const vis = s('g', { fill: 'none', stroke: o.color, 'stroke-width': o.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity });
      vis.append(s('line', { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2 }));
      if (o.type === 'arrow') { const [a, b] = arrowHead(o); vis.append(s('polyline', { points: `${a[0]},${a[1]} ${o.x2},${o.y2} ${b[0]},${b[1]}` })); }
      g.append(vis);
      g.append(s('line', { x1: o.x1, y1: o.y1, x2: o.x2, y2: o.y2, stroke: 'transparent', 'stroke-width': hitW(o.width), 'stroke-linecap': 'round', class: 'ix-hit-stroke' }));
      break;
    }
    case 'whiteout': case 'redact': {
      const [x1, y1, x2, y2] = objectBounds(o);
      const attrs = { x: x1, y: y1, width: x2 - x1, height: y2 - y1, class: 'ix-hit-fill' };
      if (o.type === 'whiteout') g.append(s('rect', { ...attrs, fill: o.color || '#ffffff' }));
      else g.append(s('rect', { ...attrs, fill: '#000', 'fill-opacity': 0.35, stroke: '#d00000', 'stroke-width': 1.2 }));
      break;
    }
    case 'note': {
      const n = NOTE_SIZE;
      const local = s('g', { transform: localMatrix(o) });
      local.append(s('path', {
        d: `M1.5 1.5H${n - 1.5}V${n - 6}H10L6 ${n - 1.5}V${n - 6}H1.5Z`, fill: o.color, stroke: darker(o.color), 'stroke-width': 0.8, 'stroke-linejoin': 'round',
      }));
      local.append(s('path', { d: `M5 6H${n - 5}M5 10H${n - 5}`, stroke: darker(o.color), 'stroke-width': 1, fill: 'none' }));
      local.append(s('rect', { x: 0, y: 0, width: n, height: n, fill: 'none', class: 'ix-hit-fill' }));
      g.append(local);
      break;
    }
    case 'text': {
      const local = s('g', { transform: localMatrix(o), opacity });
      const { lines, widths, encodable } = layoutText(o);
      const family = (FONT_FAMILIES[o.font] || FONT_FAMILIES.Helvetica).css;
      lines.forEach((line, i) => {
        if (!line.trim()) return;
        const t = s('text', {
          x: TEXT_PAD, y: textBaseline(i, o.size), 'font-size': o.size, 'font-family': family, fill: o.color,
          'font-weight': o.bold ? 'bold' : 'normal', 'font-style': o.italic ? 'italic' : 'normal', style: 'white-space:pre',
        });
        // Stretch to the exact width the PDF font will produce, so what you see is what is saved.
        if (encodable && widths[i] > 0) { t.setAttribute('textLength', widths[i]); t.setAttribute('lengthAdjust', 'spacingAndGlyphs'); }
        t.textContent = line;
        local.append(t);
      });
      local.append(s('rect', { x: 0, y: 0, width: o.w, height: o.h, fill: 'none', class: 'ix-hit-fill' }));
      g.append(local);
      break;
    }
    case 'image': {
      const local = s('g', { transform: localMatrix(o), opacity });
      const asset = store.assets.get(o.asset);
      if (asset) local.append(s('image', { href: asset.url, x: 0, y: 0, width: o.w, height: o.h, preserveAspectRatio: 'none' }));
      else local.append(s('rect', { x: 0, y: 0, width: o.w, height: o.h, fill: '#eee', stroke: '#c00' }));
      local.append(s('rect', { x: 0, y: 0, width: o.w, height: o.h, fill: 'none', class: 'ix-hit-fill' }));
      g.append(local);
      break;
    }
    default:
  }
  return { node: g, multiply };
}

const HANDLE_CURSORS = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', p1: 'crosshair', p2: 'crosshair' };

function viewRect(view, x1, y1, x2, y2) {
  const [ax, ay] = view.toView(x1, y1); const [bx, by] = view.toView(x2, y2);
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
}

function buildSelection(o, view) {
  const g = s('g', { class: 'ix-selection' });
  const hs = 9 / view.scale;
  const handle = (name, [x, y]) => g.append(s('rect', { class: 'ix-handle', 'data-handle': name, x: x - hs / 2, y: y - hs / 2, width: hs, height: hs, rx: hs / 5, style: `cursor:${HANDLE_CURSORS[name]}` }));
  if (BOX_TYPES.has(o.type)) {
    const c = boxCorners(o).map((p) => view.toView(p[0], p[1]));
    g.append(s('polygon', { class: 'ix-sel-outline', points: c.map((p) => p.join(',')).join(' ') }));
    if (o.type === 'image') ['nw', 'ne', 'se', 'sw'].forEach((n, i) => handle(n, c[i]));
  } else if (o.type === 'line' || o.type === 'arrow') {
    handle('p1', view.toView(o.x1, o.y1));
    handle('p2', view.toView(o.x2, o.y2));
  } else {
    const b = RECT_TYPES.has(o.type) ? [o.x1, o.y1, o.x2, o.y2] : objectBounds(o);
    const [x1, y1, x2, y2] = viewRect(view, b[0], b[1], b[2], b[3]);
    const pad = RECT_TYPES.has(o.type) ? 0 : 2;
    g.append(s('rect', { class: 'ix-sel-outline', x: x1 - pad, y: y1 - pad, width: x2 - x1 + 2 * pad, height: y2 - y1 + 2 * pad }));
    if (RECT_TYPES.has(o.type)) {
      const mx = (x1 + x2) / 2; const my = (y1 + y2) / 2;
      const pts = { nw: [x1, y1], n: [mx, y1], ne: [x2, y1], e: [x2, my], se: [x2, y2], s: [mx, y2], sw: [x1, y2], w: [x1, my] };
      for (const [n, p] of Object.entries(pts)) handle(n, p);
    }
  }
  return g;
}

const hidden = new Set(); // objects being edited in place
let override = null; // { page, obj } live preview while dragging

export function renderPage(view) {
  if (!store.doc || !view) return;
  const list = store.doc.pages[view.index] || [];
  const m = `matrix(${view.viewport1.transform.join(' ')})`;
  const mult = s('g', { transform: m });
  const top = s('g', { transform: m });
  let selected = null;
  for (let o of list) {
    if (hidden.has(o.id)) continue;
    if (override && override.page === view.index && override.obj.id === o.id) o = override.obj;
    const { node, multiply } = buildObject(o, { hitScale: view.scale });
    if (multiply) mult.append(multiply);
    if (store.selection && store.selection.page === view.index && store.selection.id === o.id) { node.classList.add('ix-selected'); selected = o; }
    top.append(node);
  }
  view.multiplySvg.replaceChildren(mult);
  view.svg.replaceChildren(top);
  if (selected) view.svg.append(buildSelection(selected, view));
}

export function renderAll(pages = null) {
  if (!app.viewer) return;
  for (const view of app.viewer.views) if (!pages || pages.includes(view.index)) renderPage(view);
}

/* ---------- object operations ---------- */

export const selectedObject = () => (store.selection ? findObject(store.selection.page, store.selection.id) : null);

export function updateSelected(patch, label = 'Change properties') {
  const sel = store.selection;
  const cur = selectedObject();
  if (!cur) return;
  commitObjects(label, (pages) => {
    const o = pages[sel.page].find((x) => x.id === sel.id);
    Object.assign(o, patch);
    for (const k of Object.keys(patch)) if (patch[k] === null || patch[k] === undefined) delete o[k];
    if (o.type === 'text') { const { w, h: hgt } = layoutText(o); o.w = w; o.h = hgt; }
    if (ANNOT_TYPES.has(o.type)) o.modified = new Date().toISOString();
  }, { coalesce: `prop:${sel.id}:${Object.keys(patch).join(',')}`, pages: [sel.page] });
}

export function deleteSelection() {
  const sel = store.selection;
  const o = selectedObject();
  if (!o) return false;
  closeComment();
  setSelection(null);
  commitObjects(`Delete ${labelOf(o).toLowerCase()}`, (pages) => { pages[sel.page] = pages[sel.page].filter((x) => x.id !== sel.id); }, { pages: [sel.page] });
  return true;
}

let clipboard = null;
export function copySelection() {
  const o = selectedObject();
  if (!o) return false;
  clipboard = { obj: structuredClone(o), page: store.selection.page };
  status(`${labelOf(o)} copied.`);
  return true;
}
export const hasClipboard = () => !!clipboard;

function clampIntoPage(view, o) {
  const [px1, py1, px2, py2] = view.page.view;
  const b = objectBounds(o);
  const cx = (b[0] + b[2]) / 2; const cy = (b[1] + b[3]) / 2;
  const dx = clamp(cx, Math.min(px1, px2), Math.max(px1, px2)) - cx;
  const dy = clamp(cy, Math.min(py1, py2), Math.max(py1, py2)) - cy;
  return dx || dy ? translateObject(o, dx, dy) : o;
}

export function pasteObject() {
  if (!clipboard || !store.doc || !app.viewer.views.length) return false;
  const page = app.viewer.current;
  const view = app.viewer.views[page];
  let o = structuredClone(clipboard.obj);
  o.id = newId();
  if (ANNOT_TYPES.has(o.type)) { o.created = new Date().toISOString(); o.modified = o.created; }
  if (page === clipboard.page) o = translateObject(o, 12, -12);
  o = clampIntoPage(view, o);
  clipboard = { obj: structuredClone(o), page };
  commitObjects(`Paste ${labelOf(o).toLowerCase()}`, (pages) => { pages[page].push(o); }, { pages: [page] });
  setSelection({ page, id: o.id });
  return true;
}

export function duplicateSelection() {
  const o = selectedObject();
  if (!o) return false;
  const page = store.selection.page;
  let copy = translateObject(o, 12, -12);
  copy.id = newId();
  copy = clampIntoPage(app.viewer.views[page], copy);
  commitObjects(`Duplicate ${labelOf(o).toLowerCase()}`, (pages) => { pages[page].push(copy); }, { pages: [page] });
  setSelection({ page, id: copy.id });
  return true;
}

export function nudgeSelection(vdx, vdy) {
  const o = selectedObject();
  if (!o || !isMovable(o)) return false;
  const sel = store.selection;
  const view = app.viewer.views[sel.page];
  const [ox, oy] = view.toPdf(0, 0); const [px, py] = view.toPdf(vdx, vdy);
  const moved = clampIntoPage(view, translateObject(o, px - ox, py - oy));
  commitObjects('Move', (pages) => { const i = pages[sel.page].findIndex((x) => x.id === sel.id); pages[sel.page][i] = moved; }, { coalesce: `nudge:${sel.id}`, pages: [sel.page] });
  return true;
}

export function revealObject(page, id) {
  const o = findObject(page, id);
  const view = app.viewer.views[page];
  if (!o || !view) return;
  const b = objectBounds(o);
  const [x1, y1, x2, y2] = viewRect(view, b[0], b[1], b[2], b[3]);
  app.viewer.revealRect(page, x1, y1, x2 - x1, y2 - y1);
  setSelection({ page, id });
}

/* ---------- dragging ---------- */

function resized(orig, handle, view, e) {
  const [px, py] = view.clientToPdf(e.clientX, e.clientY);
  const o = structuredClone(orig);
  if (orig.type === 'line' || orig.type === 'arrow') {
    const other = handle === 'p1' ? [orig.x2, orig.y2] : [orig.x1, orig.y1];
    let x = px; let y = py;
    if (e.shiftKey) {
      const ang = Math.round(Math.atan2(py - other[1], px - other[0]) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(px - other[0], py - other[1]);
      x = other[0] + len * Math.cos(ang); y = other[1] + len * Math.sin(ang);
    }
    if (handle === 'p1') { o.x1 = x; o.y1 = y; } else { o.x2 = x; o.y2 = y; }
    return o;
  }
  if (orig.type === 'image') {
    const { u, v } = boxAxes(orig.rot);
    const c = boxCorners(orig);
    const fixed = { nw: c[2], ne: c[3], se: c[0], sw: c[1] }[handle];
    // Pointer position relative to the fixed corner, in the box's own frame.
    const a = Math.abs((px - fixed[0]) * u[0] + (py - fixed[1]) * u[1]);
    const b = Math.abs((px - fixed[0]) * v[0] + (py - fixed[1]) * v[1]);
    let w = Math.max(8, a); let hgt = Math.max(8, b);
    if (!e.shiftKey) { const k = Math.max(w / orig.w, hgt / orig.h); w = orig.w * k; hgt = orig.h * k; }
    const sx = handle === 'nw' || handle === 'sw' ? -1 : 0; // does the origin sit `w` left of the fixed corner?
    const sy = handle === 'nw' || handle === 'ne' ? -1 : 0;
    o.w = w; o.h = hgt;
    o.x = fixed[0] + sx * w * u[0] + sy * hgt * v[0];
    o.y = fixed[1] + sx * w * u[1] + sy * hgt * v[1];
    return o;
  }
  // Axis-aligned shapes: work in view space, where handle names make sense.
  const [vx, vy] = view.clientToView(e.clientX, e.clientY);
  let [x1, y1, x2, y2] = viewRect(view, orig.x1, orig.y1, orig.x2, orig.y2);
  const min = 4;
  if (handle.includes('w')) x1 = Math.min(vx, x2 - min);
  if (handle.includes('e')) x2 = Math.max(vx, x1 + min);
  if (handle.includes('n')) y1 = Math.min(vy, y2 - min);
  if (handle.includes('s')) y2 = Math.max(vy, y1 + min);
  const [ax, ay] = view.toPdf(x1, y1); const [bx, by] = view.toPdf(x2, y2);
  Object.assign(o, { x1: Math.min(ax, bx), y1: Math.min(ay, by), x2: Math.max(ax, bx), y2: Math.max(ay, by) });
  return o;
}

function startDrag(e, view, orig, handle) {
  const page = view.index;
  const start = view.clientToPdf(e.clientX, e.clientY);
  const startClient = [e.clientX, e.clientY];
  let moved = false;
  let latest = orig;
  const onMove = (ev) => {
    if (!moved && Math.hypot(ev.clientX - startClient[0], ev.clientY - startClient[1]) < 3) return;
    moved = true;
    if (handle) latest = resized(orig, handle, view, ev);
    else {
      const [px, py] = view.clientToPdf(ev.clientX, ev.clientY);
      latest = clampIntoPage(view, translateObject(orig, px - start[0], py - start[1]));
    }
    override = { page, obj: latest };
    renderPage(view);
  };
  const finish = (commit) => {
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', onCancel, true);
    window.removeEventListener('keydown', onKey, true);
    override = null;
    if (commit && moved && findObject(page, orig.id)) {
      commitObjects(handle ? 'Resize' : 'Move', (pages) => {
        const i = pages[page].findIndex((x) => x.id === orig.id);
        if (ANNOT_TYPES.has(latest.type)) latest.modified = new Date().toISOString();
        pages[page][i] = latest;
      }, { pages: [page] });
    } else renderPage(view);
  };
  const onUp = () => finish(true);
  const onCancel = () => finish(false);
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); } };
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onCancel, true);
  window.addEventListener('keydown', onKey, true);
}

/* ---------- inline text editing ---------- */

let activeEditor = null;
export const isEditingText = () => !!activeEditor;
export function finishTextEditing() { if (activeEditor) activeEditor.commit(); }

/** Edit a text object in place. `obj` may be a new object that is not in the document yet. */
export function editText(view, obj, { isNew = false } = {}) {
  finishTextEditing();
  closeComment();
  const page = view.index;
  const draft = structuredClone(obj);
  hidden.add(draft.id);
  setSelection(null);
  renderPage(view);
  // The box appears upright when its own rotation matches the page's; otherwise anchor at its top-left on screen.
  const corners = boxCorners(draft).map((p) => view.toView(p[0], p[1]));
  const vx = Math.min(...corners.map((p) => p[0])); const vy = Math.min(...corners.map((p) => p[1]));
  const ta = h('textarea.ix-text-editor', { spellcheck: false, autocapitalize: 'off', 'aria-label': 'Text' });
  ta.value = draft.text;
  const fit = () => {
    const { w, h: hgt } = layoutText({ ...draft, text: ta.value });
    Object.assign(ta.style, {
      left: `calc(var(--scale-factor) * ${vx}px)`, top: `calc(var(--scale-factor) * ${vy}px)`,
      width: `calc(var(--scale-factor) * ${w + draft.size * 0.8}px)`, height: `calc(var(--scale-factor) * ${hgt}px)`,
      fontSize: `calc(var(--scale-factor) * ${draft.size}px)`, padding: `calc(var(--scale-factor) * ${TEXT_PAD}px)`,
      fontFamily: (FONT_FAMILIES[draft.font] || FONT_FAMILIES.Helvetica).css, fontWeight: draft.bold ? 'bold' : 'normal',
      fontStyle: draft.italic ? 'italic' : 'normal', color: draft.color,
    });
  };
  fit();
  let done = false;
  const close = (commit) => {
    if (done) return;
    done = true;
    activeEditor = null;
    hidden.delete(draft.id);
    ta.remove();
    emit('editing');
    setTypingDirty(false);
    const text = ta.value.replace(/\r/g, '').replace(/\s+$/, '');
    const exists = !!findObject(page, draft.id);
    if (commit && text && (isNew || text !== obj.text || restyled())) {
      draft.text = text;
      const { w, h: hgt } = layoutText(draft);
      draft.w = w; draft.h = hgt;
      commitObjects(isNew ? 'Add text' : 'Edit text', (pages) => {
        const i = pages[page].findIndex((x) => x.id === draft.id);
        if (i >= 0) pages[page][i] = draft; else pages[page].push(draft);
      }, { pages: [page] });
      setSelection({ page, id: draft.id });
    } else if (commit && !text && exists) {
      commitObjects('Delete text', (pages) => { pages[page] = pages[page].filter((x) => x.id !== draft.id); }, { pages: [page] });
    } else {
      renderPage(view);
      if (exists) setSelection({ page, id: draft.id });
    }
  };
  // Font, size or colour changed in the properties bar while editing.
  const restyled = () => ['font', 'size', 'color', 'bold', 'italic', 'opacity'].some((k) => draft[k] !== obj[k]);
  // Typed text is unsaved work even before it becomes part of the document.
  const track = () => setTypingDirty(isNew ? !!ta.value.trim() : ta.value !== obj.text || restyled());
  ta.addEventListener('input', () => { fit(); track(); });
  // Adjusting font or colour in the properties bar must not end the edit.
  ta.addEventListener('blur', (e) => { if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest('.ix-propbar'))) close(true); });
  ta.addEventListener('keydown', (e) => {
    // Save, open, print and find keep working while typing; everything else stays in the text box.
    const appShortcut = (e.ctrlKey || e.metaKey) && !e.altKey && ['s', 'o', 'p', 'f', 'g'].includes(e.key.toLowerCase());
    if (!appShortcut) e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(false); app.viewerEl.focus({ preventScroll: true }); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); close(true); app.viewerEl.focus({ preventScroll: true }); }
  });
  for (const type of ['pointerdown', 'dblclick', 'wheel']) ta.addEventListener(type, (e) => e.stopPropagation());
  view.el.append(ta);
  activeEditor = { commit: () => close(true), cancel: () => close(false), draft, restyle: (patch) => { Object.assign(draft, patch); fit(); track(); }, focus: () => ta.focus({ preventScroll: true }) };
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(ta.value.length, ta.value.length);
  emit('editing');
  return activeEditor;
}
export const textEditor = () => activeEditor;

/* ---------- comment pop-up ---------- */

let popup = null;
export function closeComment() { if (popup) popup.close(); }

export function openComment(page, id, { focus = true } = {}) {
  closeComment();
  const o = findObject(page, id);
  const view = app.viewer.views[page];
  if (!o || !view || !ANNOT_TYPES.has(o.type)) return;
  const ta = h('textarea.ix-textarea', { placeholder: 'Add a comment…', value: o.comment || '', 'aria-label': 'Comment' });
  const when = o.modified || o.created;
  const meta = [o.author, when ? new Date(when).toLocaleString() : ''].filter(Boolean).join(' · ');
  const save = () => {
    const text = ta.value.trim();
    if (text === (o.comment || '') || !findObject(page, id)) return;
    commitObjects('Edit comment', (pages) => {
      const t = pages[page].find((x) => x.id === id);
      if (text) t.comment = text; else delete t.comment;
      t.modified = new Date().toISOString();
      if (!t.author && store.settings.author) t.author = store.settings.author;
    }, { pages: [page] });
  };
  const el = h('div.ix-popup', { role: 'dialog', 'aria-label': `${labelOf(o)} comment` },
    h('div.ix-popup-head', h('span.ix-popup-title', labelOf(o)), h('button.ix-tb', { title: 'Close', onclick: () => popup?.close() }, icon('close', 16))),
    meta ? h('div.ix-popup-meta', meta) : null,
    ta,
    h('div.ix-popup-foot',
      h('button.ix-btn.ix-danger', { onclick: () => { popup?.close(false); setSelection({ page, id }); deleteSelection(); } }, icon('trash', 15), 'Delete'),
      h('button.ix-btn.ix-primary', { onclick: () => popup?.close() }, 'Done')));
  document.body.append(el);
  const b = objectBounds(o);
  const [x1, y1, x2, y2] = viewRect(view, b[0], b[1], b[2], b[3]);
  const r = view.el.getBoundingClientRect();
  const k = r.width / view.width1;
  let left = r.left + x2 * k + 10; let top = r.top + y1 * k;
  if (left + 290 > window.innerWidth) left = Math.max(8, r.left + x1 * k - 290);
  top = clamp(top, 8, Math.max(8, window.innerHeight - el.offsetHeight - 8));
  Object.assign(el.style, { left: `${left}px`, top: `${top}px` });
  const onDown = (e) => { if (!el.contains(e.target)) popup?.close(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); popup?.close(); } };
  window.addEventListener('pointerdown', onDown, true);
  el.addEventListener('keydown', onKey);
  popup = {
    page, id,
    close(commit = true) {
      if (popup !== this) return;
      popup = null;
      window.removeEventListener('pointerdown', onDown, true);
      el.remove();
      if (commit) save();
    },
  };
  if (focus) ta.focus();
}

/* ---------- wiring ---------- */

let lastDown = { id: null, time: 0, x: 0, y: 0 };

export function initOverlay() {
  const root = app.viewerEl;
  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || store.tool !== 'select' || !store.doc) return;
    const target = e.target instanceof Element ? e.target : null;
    if (!target || target.closest('.ix-text-editor')) return;
    finishTextEditing();
    const view = app.viewer.views[Number(target.closest('.ix-page')?.dataset.page)];
    const handleEl = target.closest('.ix-handle');
    const objEl = target.closest('.ix-obj');
    if (view && handleEl && store.selection?.page === view.index) {
      const o = selectedObject();
      if (!o) return;
      e.preventDefault();
      startDrag(e, view, o, handleEl.dataset.handle);
      return;
    }
    if (view && objEl) {
      const o = findObject(view.index, objEl.dataset.id);
      if (!o) return;
      e.preventDefault();
      finishTextEditing();
      window.getSelection()?.removeAllRanges();
      root.focus({ preventScroll: true });
      setSelection({ page: view.index, id: o.id });
      // Double-click: edit the text or the comment. Detected here because the
      // object is redrawn when it gets selected, which the browser's own
      // double-click event does not survive reliably.
      const now = performance.now();
      const twice = lastDown.id === o.id && now - lastDown.time < 450 && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) < 6;
      lastDown = { id: twice ? null : o.id, time: now, x: e.clientX, y: e.clientY };
      if (twice) {
        if (o.type === 'text') editText(view, o);
        else if (ANNOT_TYPES.has(o.type)) openComment(view.index, o.id);
        return;
      }
      if (isMovable(o)) startDrag(e, view, o, null);
      return;
    }
    lastDown.id = null;
    setSelection(null);
  });
  on('objects', (d) => {
    renderAll(d?.pages || null);
    if (popup && !findObject(popup.page, popup.id)) popup.close(false);
  });
  on('selection', (d) => {
    const pages = new Set([d?.prev?.page, store.selection?.page].filter((p) => p !== undefined && p !== null));
    renderAll([...pages]);
    if (popup && (store.selection?.id !== popup.id)) popup.close();
  });
  on('doc', () => { closeComment(); if (activeEditor) activeEditor.cancel(); hidden.clear(); override = null; });
}
