// The tools: what happens when the mouse goes down, moves and comes up on the
// picture, and what each tool draws on top of it while it works.
import { app } from './state.js';
import { toast } from './ui.js';
import * as ops from './core/ops.js';
import * as sel from './core/selection.js';
import { Bitmap, Mask, cropMask, multiply, translate, rotation, scaling, applyMatrix, contentBounds, intersect } from './core/pixels.js';
import { eraseThroughMask } from './core/paint.js';
import { blurMask } from './core/filters.js';
import { flatten, colorAt } from './core/render.js';
import { bitmapToCanvas } from './view.js';
import { renderText, renderShape } from './draw.js';
import { openTextPanel } from './dialogs.js';

const doc = () => app.doc;
const view = () => app.view;
const lum = (c) => Math.round(0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]);

/** The groups of the tool strip, in order. A group shows the tool of it that was used last. */
export const TOOL_GROUPS = [
  ['move'], ['select-rect', 'select-ellipse'], ['lasso', 'lasso-poly'], ['wand', 'quick-select'], ['crop'], ['eyedropper'],
  ['brush', 'pencil', 'eraser'], ['bucket', 'gradient'], ['clone', 'heal', 'spot-heal', 'redeye'], ['dodge', 'burn', 'sponge'], ['blur', 'sharpen', 'smudge'],
  ['text'], ['shape-rect', 'shape-ellipse', 'shape-line'], ['hand', 'zoom'],
];

// ---- drawing helpers for overlays (screen coordinates, CSS pixels) --------------------
function dashed(ctx, draw) {
  ctx.lineWidth = 1; ctx.setLineDash([]); ctx.strokeStyle = 'rgba(255,255,255,.95)'; draw(); ctx.stroke();
  ctx.setLineDash([4, 4]); ctx.strokeStyle = '#000'; draw(); ctx.stroke(); ctx.setLineDash([]);
}
function handle(ctx, x, y) {
  ctx.fillStyle = '#fff'; ctx.strokeStyle = '#222'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.rect(Math.round(x) - 4.5, Math.round(y) - 4.5, 9, 9); ctx.fill(); ctx.stroke();
}
function ring(ctx, x, y, r) {
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.beginPath(); ctx.arc(x, y, Math.max(1, r), 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.beginPath(); ctx.arc(x, y, Math.max(1, r) + 1, 0, Math.PI * 2); ctx.stroke();
}
function cross(ctx, x, y, s = 6) {
  ctx.lineWidth = 1;
  for (const [c, o] of [['rgba(255,255,255,.9)', 1], ['#000', 0]]) { ctx.strokeStyle = c; ctx.beginPath(); ctx.moveTo(x - s, y + o); ctx.lineTo(x + s, y + o); ctx.moveTo(x + o, y - s); ctx.lineTo(x + o, y + s); ctx.stroke(); }
}
const modeFromKeys = (e, fallback) => (e.shiftKey && e.altKey ? 'intersect' : e.shiftKey ? 'add' : e.altKey ? 'subtract' : fallback);
const normRect = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) });
function constrain(a, b, square) {
  if (!square) return b;
  const s = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  return { x: a.x + Math.sign(b.x - a.x || 1) * s, y: a.y + Math.sign(b.y - a.y || 1) * s };
}

/** The topmost visible layer that has something at a point of the picture. */
function layerAt(x, y) {
  const d = doc();
  for (let i = d.layers.length - 1; i >= 0; i--) {
    const l = d.layers[i];
    if (!l.visible || !l.bmp) continue;
    const lx = Math.floor(x) - l.x, ly = Math.floor(y) - l.y;
    if (lx < 0 || ly < 0 || lx >= l.bmp.w || ly >= l.bmp.h) continue;
    let a = l.bmp.data[(ly * l.bmp.w + lx) * 4 + 3];
    if (l.mask && l.maskOn) a = (a * l.mask.data[ly * l.bmp.w + lx]) / 255;
    if (a > 8) return l;
  }
  return null;
}

/** Split a layer into the selected pixels (the piece) and the rest (with a hole), as canvases, for a live preview. */
export function floatParts(layer) {
  const d = doc(), s = cropMask(d.selection, layer.x, layer.y, layer.bmp.w, layer.bmp.h);
  const piece = layer.bmp.clone(), hole = layer.bmp.clone();
  for (let i = 0; i < s.data.length; i++) piece.data[i * 4 + 3] = (piece.data[i * 4 + 3] * s.data[i]) / 255;
  eraseThroughMask(hole, s);
  if (layer.mask && layer.maskOn) for (const b of [piece, hole]) for (let i = 0; i < layer.mask.data.length; i++) b.data[i * 4 + 3] = (b.data[i * 4 + 3] * layer.mask.data[i]) / 255;
  const pb = contentBounds(piece);
  return { piece: bitmapToCanvas(piece), hole: bitmapToCanvas(hole), bounds: pb ? { x: pb.x + layer.x, y: pb.y + layer.y, w: pb.w, h: pb.h } : null };
}

// ---- brush-like tools ------------------------------------------------------------------
function brushTool(id, label, hint, extra = {}) {
  return {
    id, label, hint, cursor: 'none', brushCursor: true,
    down(e, p) {
      const o = app.opts[id], d = doc();
      if ((id === 'clone' || id === 'heal') && e.altKey) {
        app.cloneSource = { x: Math.round(p.x), y: Math.round(p.y) }; app.cloneOffset = null;
        toast('Source set. Now paint where the copy should go.');
        view().request();
        return;
      }
      if ((id === 'brush' || id === 'pencil') && e.altKey) { // Alt and click: take the colour under the pointer and go on painting with it
        const c = colorAt(d, p.x, p.y);
        if (c && c[3] > 0) app.setColor('fg', c);
        return;
      }
      const settings = { tool: id, size: o.size, hardness: (o.hardness ?? 100) / 100, opacity: (o.opacity ?? 100) / 100, flow: (o.flow ?? 100) / 100, color: app.fg, pressureSize: e.pointerType === 'pen', pressure: e.pressure || 1 };
      if (id === 'eraser') settings.value = lum(app.bg);
      if (id === 'dodge' || id === 'burn') { settings.opacity = o.exposure / 100; settings.range = o.range; }
      if (id === 'sponge') { settings.opacity = o.flow / 100; settings.saturate = o.mode === 'saturate'; }
      if (id === 'blur' || id === 'sharpen' || id === 'smudge') { settings.opacity = o.strength / 100; settings.strength = o.strength / 100; }
      if (id === 'clone' || id === 'heal') {
        if (app.cloneSource && !app.cloneOffset) app.cloneOffset = { x: app.cloneSource.x - p.x, y: app.cloneSource.y - p.y };
        if (app.cloneOffset) settings.sourcePoint = { x: p.x + app.cloneOffset.x, y: p.y + app.cloneOffset.y };
        settings.sampleAll = !!o.sampleAll;
      }
      // Shift and click: a straight line from where the last stroke ended
      const from = e.shiftKey && app.lastStroke && app.lastStroke.tool === id ? app.lastStroke : null;
      this.stroke = app.guard(() => ops.beginStroke(d, from ? from.x : p.x, from ? from.y : p.y, settings));
      if (!this.stroke) return;
      if (from) this.stroke.to(p.x, p.y, settings.pressure);
      this.start = p;
      view().request();
    },
    move(e, p) {
      if (!this.stroke) return;
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      if (events.length > 1) for (const ce of events) { const q = view().toDoc(ce.clientX, ce.clientY); this.stroke.to(q.x, q.y, ce.pressure || 1); }
      else this.stroke.to(p.x, p.y, e.pressure || 1);
      view().request();
    },
    up(e, p) {
      if (!this.stroke) return;
      const s = this.stroke; this.stroke = null;
      app.lastStroke = { tool: id, x: p.x, y: p.y };
      app.guard(() => s.finish());
      view().request();
    },
    cancel() { if (this.stroke) { this.stroke.cancel(); this.stroke = null; view().request(); } },
    overlay(ctx, v, pointer) {
      if (pointer) { const s = v.toScreen(pointer.x, pointer.y), r = (app.opts[id].size * v.zoom) / 2; if (r >= 2) ring(ctx, s.x, s.y, r); else cross(ctx, s.x, s.y, 5); }
      if ((id === 'clone' || id === 'heal') && app.cloneSource) {
        const src = this.stroke && app.cloneOffset && pointer ? { x: pointer.x + app.cloneOffset.x, y: pointer.y + app.cloneOffset.y } : app.cloneSource;
        const s = v.toScreen(src.x, src.y); cross(ctx, s.x, s.y, 8);
      }
    },
    ...extra,
  };
}

// ---- selection tools ---------------------------------------------------------------------
function commitSelection(mask, mode, label) {
  const d = doc(), o = app.opts.select;
  if (o.feather > 0) mask = blurMask(mask, o.feather);
  app.guard(() => ops.setSelection(d, sel.combine(d.selection, mask, mode), label));
}
function marquee(id, label, ellipse) {
  return {
    id, label, cursor: 'crosshair', hint: `Drag to select ${ellipse ? 'an ellipse' : 'a rectangle'}. Shift adds, Alt takes away, both keeps the overlap.`,
    down(e, p) { this.a = p; this.b = p; this.mode = modeFromKeys(e, app.opts.select.mode); this.shiftAtStart = e.shiftKey; },
    move(e, p) { if (!this.a) return; this.b = constrain(this.a, p, e.shiftKey && !this.shiftAtStart); view().request(); },
    up(e, p) {
      if (!this.a) return;
      const d = doc(), r = normRect(this.a, constrain(this.a, p, e.shiftKey && !this.shiftAtStart));
      this.a = null; view().request();
      if (r.w * view().zoom < 2 || r.h * view().zoom < 2) { if (this.mode === 'replace' && d.selection) app.guard(() => ops.deselect(d)); return; }
      const mask = ellipse ? sel.ellipseMask(d.w, d.h, r.x, r.y, r.w, r.h, app.opts.select.antialias) : sel.rectMask(d.w, d.h, r.x, r.y, r.w, r.h);
      commitSelection(mask, this.mode, ellipse ? 'Elliptical selection' : 'Rectangular selection');
    },
    cancel() { this.a = null; view().request(); },
    overlay(ctx, v) {
      if (!this.a) return;
      const r = normRect(this.a, this.b), s = v.toScreen(r.x, r.y), w = r.w * v.zoom, h = r.h * v.zoom;
      dashed(ctx, () => { ctx.beginPath(); if (ellipse) ctx.ellipse(s.x + w / 2, s.y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); else ctx.rect(Math.round(s.x) + 0.5, Math.round(s.y) + 0.5, Math.round(w), Math.round(h)); });
    },
  };
}
function pathOverlay(ctx, v, pts, extra) {
  if (!pts || !pts.length) return;
  dashed(ctx, () => {
    ctx.beginPath();
    pts.forEach((p, i) => { const s = v.toScreen(p[0], p[1]); if (i) ctx.lineTo(s.x, s.y); else ctx.moveTo(s.x, s.y); });
    if (extra) { const s = v.toScreen(extra.x, extra.y); ctx.lineTo(s.x, s.y); }
  });
}

// ---- free transform --------------------------------------------------------------------------
/** Start a free transform of the active layer (or of the selected pixels). Shows a box with handles. */
export function startTransform() {
  const d = doc(), layer = d.active;
  if (!layer || !layer.bmp) { toast('Pick a layer with pixels or text to transform.', { error: true }); return; }
  if (layer.locked) { toast(`The layer "${layer.name}" is locked.`, { error: true }); return; }
  const floating = !!d.selection && layer.kind === 'raster';
  let box, parts = null;
  if (floating) { parts = floatParts(layer); box = parts.bounds; } else { const b = contentBounds(layer.bmp); box = b ? { x: b.x + layer.x, y: b.y + layer.y, w: b.w, h: b.h } : null; }
  if (!box) { toast('There is nothing on this layer to transform.', { error: true }); return; }
  const t = Object.assign(tools.transform, { layer, floating, parts, box, cx: box.x + box.w / 2, cy: box.y + box.h / 2, tx: 0, ty: 0, sx: 1, sy: 1, rot: 0, drag: null, prevTool: app.tool });
  app.actions.setTool('transform');
  t.update();
}
const tools = {};
tools.transform = {
  id: 'transform', label: 'Free transform', cursor: 'default', hidden: true,
  hint: 'Drag a handle to scale, drag outside the box to rotate, drag inside to move. Enter applies, Esc cancels. Shift lets the shape stretch.',
  matrix() { return multiply(translate(this.cx + this.tx, this.cy + this.ty), multiply(rotation(this.rot), multiply(scaling(this.sx, this.sy), translate(-this.cx, -this.cy)))); },
  corners() { const m = this.matrix(), b = this.box; return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map((p) => applyMatrix(m, p[0], p[1])); },
  handles() { const c = this.corners(), mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; return [c[0], mid(c[0], c[1]), c[1], mid(c[1], c[2]), c[2], mid(c[2], c[3]), c[3], mid(c[3], c[0])]; },
  update() {
    const l = this.layer, m = this.matrix(), v = view(), entry = v.cache.get(l.id);
    if (this.floating) v.override = { layerId: l.id, parts: [{ canvas: this.parts.hole, matrix: [1, 0, 0, 1, l.x, l.y] }, { canvas: this.parts.piece, matrix: multiply(m, translate(l.x, l.y)) }] };
    else if (entry) v.override = { layerId: l.id, parts: [{ canvas: entry.canvas, matrix: multiply(m, translate(l.x, l.y)) }] };
    v.invalidate();
    app.emit('transform');
  },
  hit(p) {
    const v = view(), s = v.toScreen(p.x, p.y), hs = this.handles();
    for (let i = 0; i < hs.length; i++) { const h = v.toScreen(hs[i][0], hs[i][1]); if (Math.abs(h.x - s.x) <= 7 && Math.abs(h.y - s.y) <= 7) return i; }
    // inside the box?
    const c = this.corners();
    let inside = true;
    for (let i = 0; i < 4; i++) { const a = c[i], b = c[(i + 1) % 4]; if ((b[0] - a[0]) * (p.y - a[1]) - (b[1] - a[1]) * (p.x - a[0]) < 0 !== (this.sx * this.sy < 0)) { inside = false; break; } }
    return inside ? 'move' : 'rotate';
  },
  down(e, p) { this.drag = { what: this.hit(p), start: p, tx: this.tx, ty: this.ty, sx: this.sx, sy: this.sy, rot: this.rot }; },
  move(e, p) {
    const g = this.drag;
    if (!g) return;
    const ccx = this.cx + g.tx, ccy = this.cy + g.ty;
    if (g.what === 'move') { this.tx = g.tx + p.x - g.start.x; this.ty = g.ty + p.y - g.start.y; }
    else if (g.what === 'rotate') {
      let r = g.rot + Math.atan2(p.y - ccy, p.x - ccx) - Math.atan2(g.start.y - ccy, g.start.x - ccx);
      if (e.shiftKey) r = Math.round(r / (Math.PI / 12)) * (Math.PI / 12);
      this.rot = r;
    } else {
      // scale about the centre: compare the pointer's distance from the centre (in the box's own axes) with the start
      const c = Math.cos(-g.rot), s = Math.sin(-g.rot);
      const loc = (q) => ({ x: (q.x - ccx) * c - (q.y - ccy) * s, y: (q.x - ccx) * s + (q.y - ccy) * c });
      const a = loc(g.start), b = loc(p), i = g.what, horizontal = i === 3 || i === 7, vertical = i === 1 || i === 5;
      let kx = Math.abs(a.x) > 1e-6 ? b.x / a.x : 1, ky = Math.abs(a.y) > 1e-6 ? b.y / a.y : 1;
      if (horizontal) ky = 1; else if (vertical) kx = 1;
      else if (!e.shiftKey) { const k = Math.abs(kx) > Math.abs(ky) ? kx : ky; kx = ky = k; } // corners keep the proportions
      const lim = (v) => (Math.abs(v) < 0.01 ? 0.01 * (v < 0 ? -1 : 1) : v);
      this.sx = lim(g.sx * kx); this.sy = lim(g.sy * ky);
    }
    this.update();
  },
  up() { this.drag = null; },
  hover(e, p) { const h = this.hit(p); view().canvas.style.cursor = h === 'move' ? 'move' : h === 'rotate' ? 'alias' : 'nwse-resize'; },
  overlay(ctx, v) {
    if (!this.layer) return;
    const c = this.corners().map((p) => v.toScreen(p[0], p[1]));
    ctx.lineWidth = 1; ctx.strokeStyle = '#fff'; ctx.beginPath(); c.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.stroke();
    ctx.strokeStyle = '#1a73e8'; ctx.setLineDash([5, 3]); ctx.stroke(); ctx.setLineDash([]);
    for (const h of this.handles()) { const s = v.toScreen(h[0], h[1]); handle(ctx, s.x, s.y); }
  },
  apply() {
    const m = this.matrix(), d = doc(), layer = this.layer;
    this.finish();
    if (Math.abs(m[0] - 1) < 1e-9 && Math.abs(m[3] - 1) < 1e-9 && Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9 && Math.abs(m[4]) < 1e-9 && Math.abs(m[5]) < 1e-9) return;
    // a plain move in whole pixels keeps every pixel exactly as it is
    const pure = Math.abs(m[0] - 1) < 1e-9 && Math.abs(m[3] - 1) < 1e-9 && Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9;
    const mm = pure ? [1, 0, 0, 1, Math.round(m[4]), Math.round(m[5])] : m;
    app.guard(() => (pure && !d.selection ? ops.moveLayerBy(d, layer.id, mm[4], mm[5]) : ops.transformLayer(d, mm, { smooth: !pure })));
  },
  finish() {
    const v = view();
    v.override = null; v.invalidate();
    this.parts = null;
    const prev = this.prevTool || 'move';
    this.layer = null;
    app.actions.setTool(prev === 'transform' ? 'move' : prev);
  },
  cancel() { if (this.layer) this.finish(); },
  onKey(e) {
    if (e.key === 'Enter') { this.apply(); return true; }
    if (e.key === 'Escape') { this.cancel(); return true; }
    return false;
  },
  leave() { if (this.layer) { const v = view(); v.override = null; v.invalidate(); this.layer = null; this.parts = null; } },
};

// ---- the tools -----------------------------------------------------------------------------------
Object.assign(tools, {
  move: {
    id: 'move', label: 'Move', key: 'v', cursor: 'move', hint: 'Drag to move the layer (or the selected pixels). Arrow keys nudge by one pixel, with Shift by ten.',
    down(e, p) {
      const d = doc();
      if (app.opts.move.autoSelect && !d.selection) { const l = layerAt(p.x, p.y); if (l && l.id !== d.activeId) d.setActive(l.id); }
      const layer = d.active;
      if (!layer) return;
      if (layer.locked) { toast(`The layer "${layer.name}" is locked. Unlock it in the Layers panel to move it.`, { error: true }); return; }
      if (!layer.bmp && !layer.mask) { toast('An adjustment layer covers the whole picture, so there is nothing to move.', { error: true }); return; }
      this.g = { layer, start: p, dx: 0, dy: 0, floating: !!d.selection && layer.kind === 'raster', began: false };
    },
    move(e, p) {
      const g = this.g;
      if (!g) return;
      let dx = Math.round(p.x - g.start.x), dy = Math.round(p.y - g.start.y);
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      if (dx === g.dx && dy === g.dy) return;
      g.dx = dx; g.dy = dy;
      const v = view(), l = g.layer;
      if (!g.began) {
        g.began = true;
        if (g.floating) g.parts = floatParts(l);
        else if (l.bmp) g.canvas = (v.cache.get(l.id) || {}).canvas;
      }
      if (g.floating) v.override = { layerId: l.id, parts: [{ canvas: g.parts.hole, matrix: [1, 0, 0, 1, l.x, l.y] }, { canvas: g.parts.piece, matrix: [1, 0, 0, 1, l.x + dx, l.y + dy] }] };
      else if (g.canvas) v.override = { layerId: l.id, parts: [{ canvas: g.canvas, matrix: [1, 0, 0, 1, l.x + dx, l.y + dy] }] };
      v.invalidate();
    },
    up() {
      const g = this.g;
      if (!g) return;
      this.g = null;
      const v = view(), d = doc();
      v.override = null; v.invalidate();
      if (!g.dx && !g.dy) return;
      app.guard(() => (g.floating ? ops.transformLayer(d, translate(g.dx, g.dy), { smooth: false, label: 'Move selection' }) : ops.moveLayerBy(d, g.layer.id, g.dx, g.dy)));
    },
    cancel() { if (this.g) { this.g = null; view().override = null; view().invalidate(); } },
    onKey(e) {
      const step = e.shiftKey ? 10 : 1, d = doc();
      const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!delta || e.ctrlKey || e.metaKey) return false;
      const layer = d.active;
      app.guard(() => (d.selection && layer && layer.kind === 'raster' ? ops.transformLayer(d, translate(delta[0], delta[1]), { smooth: false, label: 'Nudge' }) : ops.moveLayerBy(d, d.activeId, delta[0], delta[1], 'Nudge')));
      return true;
    },
  },
  'select-rect': { ...marquee('select-rect', 'Rectangle select', false), key: 'm' },
  'select-ellipse': { ...marquee('select-ellipse', 'Ellipse select', true), key: 'm' },
  lasso: {
    id: 'lasso', label: 'Lasso', key: 'l', cursor: 'crosshair', hint: 'Drag around the area to select it. Shift adds, Alt takes away.',
    down(e, p) { this.pts = [[p.x, p.y]]; this.mode = modeFromKeys(e, app.opts.select.mode); },
    move(e, p) { if (!this.pts) return; const l = this.pts[this.pts.length - 1]; if (Math.hypot(p.x - l[0], p.y - l[1]) * view().zoom >= 1.5) { this.pts.push([p.x, p.y]); view().request(); } },
    up() {
      const pts = this.pts, d = doc();
      this.pts = null; view().request();
      if (!pts) return;
      if (pts.length < 3) { if (this.mode === 'replace' && d.selection) app.guard(() => ops.deselect(d)); return; }
      commitSelection(sel.polygonMask(d.w, d.h, pts, app.opts.select.antialias), this.mode, 'Lasso');
    },
    cancel() { this.pts = null; view().request(); },
    overlay(ctx, v) { pathOverlay(ctx, v, this.pts); },
  },
  'lasso-poly': {
    id: 'lasso-poly', label: 'Polygon lasso', key: 'l', cursor: 'crosshair', hint: 'Click from corner to corner. Double-click or press Enter to close the shape, Backspace takes back a corner, Esc cancels.',
    down(e, p) {
      if (!this.pts) { this.pts = [[p.x, p.y]]; this.mode = modeFromKeys(e, app.opts.select.mode); this.cur = p; view().request(); return; }
      const first = this.pts[0], near = Math.hypot(p.x - first[0], p.y - first[1]) * view().zoom < 8;
      if (near || (e.clicks || e.detail) >= 2) { this.close(); return; }
      this.pts.push([p.x, p.y]); view().request();
    },
    hover(e, p) { if (this.pts) { this.cur = p; view().request(); } },
    move(e, p) { if (this.pts) { this.cur = p; view().request(); } },
    close() {
      const pts = this.pts, d = doc();
      this.pts = null; view().request();
      if (pts && pts.length >= 3) commitSelection(sel.polygonMask(d.w, d.h, pts, app.opts.select.antialias), this.mode, 'Polygon lasso');
    },
    cancel() { this.pts = null; view().request(); },
    leave() { this.pts = null; },
    onKey(e) {
      if (!this.pts) return false;
      if (e.key === 'Enter') { this.close(); return true; }
      if (e.key === 'Escape') { this.cancel(); return true; }
      if (e.key === 'Backspace' || e.key === 'Delete') { this.pts.pop(); if (!this.pts.length) this.pts = null; view().request(); return true; }
      return false;
    },
    overlay(ctx, v) { pathOverlay(ctx, v, this.pts, this.cur); if (this.pts) { const s = v.toScreen(this.pts[0][0], this.pts[0][1]); handle(ctx, s.x, s.y); } },
  },
  wand: {
    id: 'wand', label: 'Magic wand', key: 'w', cursor: 'crosshair', hint: 'Click a colour to select the area of that colour. Shift adds, Alt takes away. Tolerance sets how alike the colours must be.',
    down(e, p) {
      const d = doc(), o = app.opts.wand;
      if (p.x < 0 || p.y < 0 || p.x >= d.w || p.y >= d.h) return;
      app.guard(() => ops.magicWandSelect(d, p.x, p.y, { ...o, mode: modeFromKeys(e, app.opts.select.mode) }));
    },
  },
  'quick-select': {
    id: 'quick-select', label: 'Quick selection', key: 'w', cursor: 'none', brushCursor: true, hint: 'Paint over what you want selected: the selection grows to the edges it finds. Alt takes away.',
    down(e, p) {
      const d = doc();
      this.subtract = e.altKey;
      this.src = flatten(d);
      this.work = d.selection ? d.selection.clone() : new Mask(d.w, d.h); // every stroke adds to what is selected already
      d.begin('Quick selection');
      this.on = true; this.last = null;
      this.sample(p);
    },
    sample(p) {
      const d = doc(), o = app.opts['quick-select'];
      if (this.last && Math.hypot(p.x - this.last.x, p.y - this.last.y) < Math.max(2, o.size / 4)) return;
      this.last = p;
      const half = Math.max(8, Math.round(o.size * 2)), x = Math.round(p.x), y = Math.round(p.y);
      const r = intersect({ x: x - half, y: y - half, w: half * 2, h: half * 2 }, { x: 0, y: 0, w: d.w, h: d.h });
      if (!r || x < r.x || y < r.y || x >= r.x + r.w || y >= r.y + r.h) return;
      // look only at a window around the brush, so the selection grows step by step and stays quick
      const win = new Bitmap(r.w, r.h);
      for (let yy = 0; yy < r.h; yy++) { const s = ((r.y + yy) * d.w + r.x) * 4; win.data.set(this.src.data.subarray(s, s + r.w * 4), yy * r.w * 4); }
      const found = sel.magicWand(win, x - r.x, y - r.y, o.tolerance, true), w = this.work.data, rad = o.size / 2;
      for (let yy = 0; yy < r.h; yy++) for (let xx = 0; xx < r.w; xx++) {
        const i = (r.y + yy) * d.w + r.x + xx, hit = found.data[yy * r.w + xx] || Math.hypot(r.x + xx + 0.5 - p.x, r.y + yy + 0.5 - p.y) <= rad;
        if (hit) w[i] = this.subtract ? 0 : 255;
      }
      d.selection = sel.normalize(new Mask(d.w, d.h, w)); // same bytes, new identity: the outline on screen follows
      view().request();
    },
    move(e, p) { if (this.on) this.sample(p); },
    up() {
      if (!this.on) return;
      this.on = false;
      const d = doc();
      d.selection = sel.normalize(this.work.clone());
      this.src = null; this.work = null;
      d.commit();
    },
    cancel() { if (this.on) { this.on = false; doc().rollback(); } },
    overlay(ctx, v, pointer) { if (pointer) { const s = v.toScreen(pointer.x, pointer.y); ring(ctx, s.x, s.y, (app.opts['quick-select'].size * v.zoom) / 2); } },
  },
  crop: {
    id: 'crop', label: 'Crop', key: 'c', cursor: 'crosshair', hint: 'Drag over the part to keep, adjust it with the handles, then press Enter (or Apply). Esc cancels.',
    ratio() { const r = app.opts.crop.ratio, d = doc(); if (r === 'free') return 0; if (r === 'original') return d.w / d.h; const [a, b] = r.split(':').map(Number); return a / b; },
    handlesOf(r) { return [[r.x, r.y], [r.x + r.w / 2, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h / 2], [r.x + r.w, r.y + r.h], [r.x + r.w / 2, r.y + r.h], [r.x, r.y + r.h], [r.x, r.y + r.h / 2]]; },
    hit(p) {
      if (!this.r) return null;
      const v = view(), s = v.toScreen(p.x, p.y), hs = this.handlesOf(this.r);
      for (let i = 0; i < 8; i++) { const h = v.toScreen(hs[i][0], hs[i][1]); if (Math.abs(h.x - s.x) <= 7 && Math.abs(h.y - s.y) <= 7) return i; }
      const r = this.r;
      return p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h ? 'move' : null;
    },
    down(e, p) {
      if ((e.clicks || e.detail) >= 2 && this.r && this.hit(p) === 'move') { this.apply(); return; }
      const what = this.hit(p);
      this.g = what == null ? { what: 'new', start: p } : { what, start: p, r: { ...this.r } };
      if (what == null) this.r = null;
    },
    move(e, p) {
      const g = this.g;
      if (!g) return;
      const ratio = this.ratio();
      if (g.what === 'new') {
        let b = p;
        if (ratio) { const w = Math.abs(p.x - g.start.x), h = w / ratio; b = { x: p.x, y: g.start.y + Math.sign(p.y - g.start.y || 1) * h }; }
        this.r = normRect(g.start, b);
      } else if (g.what === 'move') this.r = { ...g.r, x: g.r.x + p.x - g.start.x, y: g.r.y + p.y - g.start.y };
      else {
        let { x, y, w, h } = g.r, x2 = x + w, y2 = y + h;
        const i = g.what;
        if (i === 0 || i === 6 || i === 7) x = Math.min(p.x, x2 - 1);
        if (i === 2 || i === 3 || i === 4) x2 = Math.max(p.x, x + 1);
        if (i === 0 || i === 1 || i === 2) y = Math.min(p.y, y2 - 1);
        if (i === 4 || i === 5 || i === 6) y2 = Math.max(p.y, y + 1);
        if (ratio) {
          if (i === 1 || i === 5) { const nw = (y2 - y) * ratio, cx = (x + x2) / 2; x = cx - nw / 2; x2 = cx + nw / 2; }
          else { const nh = (x2 - x) / ratio; if (i === 0 || i === 1 || i === 2) y = y2 - nh; else if (i === 3 || i === 7) { const cy = (y + y2) / 2; y = cy - nh / 2; y2 = cy + nh / 2; } else y2 = y + nh; }
        }
        this.r = { x, y, w: x2 - x, h: y2 - y };
      }
      view().request(); app.emit('crop');
    },
    up() {
      this.g = null;
      if (this.r) { const r = this.r; this.r = { x: Math.round(r.x), y: Math.round(r.y), w: Math.max(1, Math.round(r.w)), h: Math.max(1, Math.round(r.h)) }; if (r.w * view().zoom < 3 || r.h * view().zoom < 3) this.r = null; }
      view().request(); app.emit('crop');
    },
    hover(e, p) { const h = this.hit(p); view().canvas.style.cursor = h === 'move' ? 'move' : h == null ? 'crosshair' : ['nwse-resize', 'ns-resize', 'nesw-resize', 'ew-resize'][h % 4]; },
    apply() {
      const r = this.r, d = doc();
      if (!r) { toast('Drag over the part of the picture to keep first.'); return; }
      this.r = null; view().request(); app.emit('crop');
      app.guard(() => ops.cropImage(d, r));
      view().fit();
    },
    cancel() { this.r = null; this.g = null; view().request(); app.emit('crop'); },
    leave() { this.r = null; this.g = null; },
    onKey(e) {
      if (!this.r) return false;
      if (e.key === 'Enter') { this.apply(); return true; }
      if (e.key === 'Escape') { this.cancel(); return true; }
      return false;
    },
    overlay(ctx, v) {
      const r = this.r;
      if (!r) return;
      const s = v.toScreen(r.x, r.y), w = r.w * v.zoom, h = r.h * v.zoom;
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.beginPath(); ctx.rect(0, 0, v.cw, v.ch); ctx.rect(s.x, s.y, w, h); ctx.fill('evenodd');
      ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1; ctx.strokeRect(Math.round(s.x) + 0.5, Math.round(s.y) + 0.5, Math.round(w), Math.round(h));
      ctx.strokeStyle = 'rgba(255,255,255,.4)'; ctx.beginPath();
      for (let i = 1; i < 3; i++) { ctx.moveTo(s.x + (w * i) / 3, s.y); ctx.lineTo(s.x + (w * i) / 3, s.y + h); ctx.moveTo(s.x, s.y + (h * i) / 3); ctx.lineTo(s.x + w, s.y + (h * i) / 3); }
      ctx.stroke();
      for (const hp of this.handlesOf(r)) { const q = v.toScreen(hp[0], hp[1]); handle(ctx, q.x, q.y); }
    },
  },
  eyedropper: {
    id: 'eyedropper', label: 'Eyedropper', key: 'i', cursor: 'crosshair', hint: 'Click a colour in the picture to paint with it. Alt and click sets the background colour.',
    pick(e, p) {
      const d = doc(), x = Math.floor(p.x), y = Math.floor(p.y);
      if (x < 0 || y < 0 || x >= d.w || y >= d.h) return;
      // the exact colour as it would be saved, not what the screen happened to round it to
      const c = app.opts.eyedropper.sampleAll || !d.active || !d.active.bmp ? colorAt(d, x, y) : colorAt(d, x, y, d.active);
      if (!c || c[3] === 0) return;
      app.setColor(e.altKey ? 'bg' : 'fg', c);
    },
    down(e, p) { this.on = true; this.pick(e, p); },
    move(e, p) { if (this.on) this.pick(e, p); },
    up() { this.on = false; },
  },
  brush: { ...brushTool('brush', 'Brush', 'Drag to paint with the painting colour. Shift and click draws a straight line from the last point. Alt and click picks a colour. [ and ] change the size.'), key: 'b' },
  pencil: { ...brushTool('pencil', 'Pencil', 'Drag to draw hard-edged lines. Shift and click draws a straight line from the last point.'), key: 'b' },
  eraser: { ...brushTool('eraser', 'Eraser', 'Drag to rub out pixels of the layer, so that the layers underneath show.'), key: 'e' },
  bucket: {
    id: 'bucket', label: 'Paint bucket', key: 'g', cursor: 'crosshair', hint: 'Click an area to fill it with the painting colour.',
    down(e, p) {
      const d = doc(), o = app.opts.bucket;
      if (p.x < 0 || p.y < 0 || p.x >= d.w || p.y >= d.h) return;
      app.guard(() => ops.bucketFill(d, p.x, p.y, [...app.fg, 255], { ...o, opacity: o.opacity / 100 }));
    },
  },
  gradient: {
    id: 'gradient', label: 'Gradient', key: 'g', cursor: 'crosshair', hint: 'Drag a line: the gradient starts where you press and ends where you let go. Shift keeps the line straight.',
    down(e, p) { this.a = p; this.b = p; },
    snap(e, p) { if (!e.shiftKey) return p; const dx = p.x - this.a.x, dy = p.y - this.a.y, ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(dx, dy); return { x: this.a.x + Math.cos(ang) * len, y: this.a.y + Math.sin(ang) * len }; },
    move(e, p) { if (this.a) { this.b = this.snap(e, p); view().request(); } },
    up(e, p) {
      if (!this.a) return;
      const a = this.a, b = this.snap(e, p), o = app.opts.gradient, d = doc();
      this.a = null; view().request();
      if (Math.hypot(b.x - a.x, b.y - a.y) * view().zoom < 2) return;
      app.guard(() => ops.gradientFill(d, a.x, a.y, b.x, b.y, { type: o.type, stops: gradientStops(o.preset), opacity: o.opacity / 100, reverse: o.reverse }));
    },
    cancel() { this.a = null; view().request(); },
    overlay(ctx, v) {
      if (!this.a) return;
      const a = v.toScreen(this.a.x, this.a.y), b = v.toScreen(this.b.x, this.b.y);
      dashed(ctx, () => { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); });
      handle(ctx, a.x, a.y); handle(ctx, b.x, b.y);
    },
  },
  clone: { ...brushTool('clone', 'Clone stamp', 'Hold Alt (Option on a Mac) and click the place to copy from, then paint where the copy should go.'), key: 's' },
  heal: { ...brushTool('heal', 'Healing brush', 'Hold Alt (Option) and click a clean area, then paint over a flaw: the copy takes on the colour and light around it.'), key: 'j' },
  'spot-heal': { ...brushTool('spot-heal', 'Spot healing', 'Paint over a spot, a scratch or a blemish: it is replaced with what surrounds it.'), key: 'j' },
  redeye: {
    id: 'redeye', label: 'Red eye', key: 'j', cursor: 'none', brushCursor: true, hint: 'Click the red pupil of an eye to take the red out.',
    down(e, p) { app.guard(() => ops.redEye(doc(), p.x, p.y, app.opts.redeye.size / 2)); },
    overlay(ctx, v, pointer) { if (pointer) { const s = v.toScreen(pointer.x, pointer.y); ring(ctx, s.x, s.y, (app.opts.redeye.size * v.zoom) / 2); } },
  },
  dodge: { ...brushTool('dodge', 'Dodge', 'Drag over an area to lighten it.'), key: 'o' },
  burn: { ...brushTool('burn', 'Burn', 'Drag over an area to darken it.'), key: 'o' },
  sponge: { ...brushTool('sponge', 'Sponge', 'Drag over an area to make its colours weaker or stronger.'), key: 'o' },
  blur: { ...brushTool('blur', 'Blur brush', 'Drag over an area to soften it.'), key: 'r' },
  sharpen: { ...brushTool('sharpen', 'Sharpen brush', 'Drag over an area to make its detail crisper.'), key: 'r' },
  smudge: { ...brushTool('smudge', 'Smudge', 'Drag to smear the colours, like a finger through wet paint.'), key: 'r' },
  text: {
    id: 'text', label: 'Text', key: 't', cursor: 'text', hint: 'Click where the text should start. Click existing text to change it.',
    down() {}, // the panel opens when the button is let go, so that its text box keeps the keyboard
    up(e, p) {
      const d = doc();
      // clicking on a text layer edits it
      for (let i = d.layers.length - 1; i >= 0; i--) {
        const l = d.layers[i];
        if (l.kind === 'text' && l.visible && p.x >= l.x && p.y >= l.y && p.x < l.x + l.bmp.w && p.y < l.y + l.bmp.h) { d.setActive(l.id); openTextPanel({ layer: l }); return; }
      }
      openTextPanel({ at: { x: Math.round(p.x), y: Math.round(p.y) } });
    },
  },
  hand: {
    id: 'hand', label: 'Hand', key: 'h', cursor: 'grab', hint: 'Drag to move around the picture. Holding the space bar does the same with any tool.',
    down() {}, // moving around is handled by the window for every tool
  },
  zoom: {
    id: 'zoom', label: 'Zoom', key: 'z', cursor: 'zoom-in', hint: 'Click to zoom in, Alt and click to zoom out.',
    down(e) { const v = view(), r = v.canvas.getBoundingClientRect(); v.setZoom(v.zoom * (e.altKey ? 1 / 1.5 : 1.5), { x: e.clientX - r.left, y: e.clientY - r.top }); },
  },
});
for (const [id, label, kind] of [['shape-rect', 'Rectangle', 'rect'], ['shape-ellipse', 'Ellipse', 'ellipse'], ['shape-line', 'Line', 'line']]) {
  tools[id] = {
    id, label, key: 'u', cursor: 'crosshair', hint: `Drag to draw ${kind === 'line' ? 'a line' : kind === 'rect' ? 'a rectangle' : 'an ellipse'} on a new layer, in the painting colour. Shift keeps it ${kind === 'line' ? 'straight' : 'square or round'}.`,
    fix(e, p) {
      if (!e.shiftKey) return p;
      if (kind !== 'line') return constrain(this.a, p, true);
      const dx = p.x - this.a.x, dy = p.y - this.a.y, ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(dx, dy);
      return { x: this.a.x + Math.cos(ang) * len, y: this.a.y + Math.sin(ang) * len };
    },
    down(e, p) { this.a = p; this.b = p; },
    move(e, p) { if (this.a) { this.b = this.fix(e, p); view().request(); } },
    up(e, p) {
      if (!this.a) return;
      const a = this.a, b = this.fix(e, p), o = app.opts.shape, d = doc();
      this.a = null; view().request();
      if (Math.hypot(b.x - a.x, b.y - a.y) * view().zoom < 3) return;
      const shape = renderShape(kind, a, b, { color: app.fg, style: o.style, width: o.width, radius: o.radius });
      if (shape) app.guard(() => ops.addImageLayer(d, shape.bmp, label, shape.x, shape.y, `Draw ${label.toLowerCase()}`));
    },
    cancel() { this.a = null; view().request(); },
    overlay(ctx, v) {
      if (!this.a) return;
      const o = app.opts.shape, a = v.toScreen(this.a.x, this.a.y), b = v.toScreen(this.b.x, this.b.y), col = `rgb(${app.fg[0]},${app.fg[1]},${app.fg[2]})`;
      ctx.save();
      ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, o.width * v.zoom); ctx.lineCap = 'round';
      ctx.beginPath();
      if (kind === 'line') { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
      else {
        const r = normRect(a, b);
        if (kind === 'ellipse') ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2); else ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(o.radius * v.zoom, r.w / 2, r.h / 2));
        if (o.style === 'fill') ctx.fill(); else ctx.stroke();
      }
      ctx.restore();
    },
  };
}

/** The colours of a gradient preset, from the two current colours. */
export function gradientStops(preset) {
  const fg = [...app.fg, 255], bg = [...app.bg, 255];
  switch (preset) {
    case 'fg-transparent': return [{ t: 0, color: fg }, { t: 1, color: [app.fg[0], app.fg[1], app.fg[2], 0] }];
    case 'black-white': return [{ t: 0, color: [0, 0, 0, 255] }, { t: 1, color: [255, 255, 255, 255] }];
    case 'rainbow': return [[255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255], [255, 0, 0]].map((c, i) => ({ t: i / 6, color: [...c, 255] }));
    case 'sunset': return [{ t: 0, color: [44, 19, 86, 255] }, { t: 0.5, color: [233, 78, 96, 255] }, { t: 1, color: [255, 206, 107, 255] }];
    default: return [{ t: 0, color: fg }, { t: 1, color: bg }];
  }
}

export { tools };
export const toolList = () => TOOL_GROUPS.flat().map((id) => tools[id]);
