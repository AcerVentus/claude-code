// Everything done with the mouse on the editing surface: picking, moving, resizing, turning,
// reshaping, cropping, drawing new shapes, dragging the lines of a table and the guides.
// A drag changes the deck as it goes and becomes one step of the history when it ends.
import { app, containerNow, partNow, refresh, emit, saveSettings, isMac } from './state.js';
import { view, draw, drawOverlay, toSlide, hitAt, select, startEdit, stopEdit, isLine, overlayState, gridStep, takesText, rowEdges, zoomStep } from './stage.js';
import { placed, bounds, apply, invert, parentMatrix, storeBox } from './core/transform.js';
import { findShape, nextShapeId, newShape, newTextBox, newConnector, lookOf, boxOf } from './core/model.js';
import { moveBy, duplicateShapes, reroute, setConnector, nearestSite, ownBox, refitGroups, addShapes, tableSize, originOf } from './core/ops.js';
import { dragHandle } from './core/geometry.js';
import { EMU_PX } from './core/units.js';
import { fitShapes } from './textedit.js';

const $ = (id) => document.getElementById(id);
let drag = null;
export const dragging = () => !!drag;

// ---- snapping -----------------------------------------------------------------------------------
/** The lines a moving thing can snap to: the slide's edges and middle, the guides, and the other shapes. */
/** The key that makes a drag leave a copy behind, or a resize keep the middle in place: Option on a Mac, Ctrl elsewhere. */
const copyKey = (e) => (isMac() ? e.altKey : e.ctrlKey);
/** The key that places things freely while it is held, with no lining up: Command on a Mac, Alt elsewhere. */
const freeKey = (e) => (isMac() ? e.metaKey : e.altKey);
function snapLines(skip) {
  const doc = app.doc, c = containerNow(doc), size = doc.deck.meta.size;
  const v = [{ at: 0 }, { at: size.w / 2 }, { at: size.w }], h = [{ at: 0 }, { at: size.h / 2 }, { at: size.h }];
  if (app.settings.guides) { for (const f of app.settings.guideLines.v) v.push({ at: f * size.w }); for (const f of app.settings.guideLines.h) h.push({ at: f * size.h }); }
  for (const e of placed(doc.deck, c)) {
    if (e.parent || skip.has(e.shape.id)) continue;
    const b = bounds(e);
    for (const at of [b.x, b.x + b.w / 2, b.x + b.w]) v.push({ at, from: b.y, to: b.y + b.h });
    for (const at of [b.y, b.y + b.h / 2, b.y + b.h]) h.push({ at, from: b.x, to: b.x + b.w });
  }
  return { v, h, size };
}
/** How far to shift so that one of `vals` lands on one of `lines`, within `tol`: { d, hits }. */
function nearest(vals, lines, tol) {
  let best = null;
  for (const val of vals) for (const line of lines) { const d = line.at - val; if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line, val }; }
  return best;
}
const tolerance = () => (6 / view.z) * EMU_PX;
/** Snap a moving box. Returns the shift to add and sets the guide lines to show. */
function snapBox(b, lines, on) {
  overlayState.guides = [];
  if (!on) return { dx: 0, dy: 0 };
  const tol = tolerance();
  let dx = 0, dy = 0;
  const sx = nearest([b.x, b.x + b.w / 2, b.x + b.w], lines.v, tol), sy = nearest([b.y, b.y + b.h / 2, b.y + b.h], lines.h, tol);
  if (sx) dx = sx.d; else if (app.settings.grid) { const g = gridStep(); dx = Math.round(b.x / g) * g - b.x; }
  if (sy) dy = sy.d; else if (app.settings.grid) { const g = gridStep(); dy = Math.round(b.y / g) * g - b.y; }
  const nb = { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h };
  const near = (a, bb) => Math.abs(a - bb) < 2;
  if (sx) for (const line of lines.v) if ([nb.x, nb.x + nb.w / 2, nb.x + nb.w].some((val) => near(val, line.at))) overlayState.guides.push({ axis: 'v', at: line.at, from: Math.min(nb.y, line.from ?? 0), to: Math.max(nb.y + nb.h, line.to ?? lines.size.h) });
  if (sy) for (const line of lines.h) if ([nb.y, nb.y + nb.h / 2, nb.y + nb.h].some((val) => near(val, line.at))) overlayState.guides.push({ axis: 'h', at: line.at, from: Math.min(nb.x, line.from ?? 0), to: Math.max(nb.x + nb.w, line.to ?? lines.size.w) });
  return { dx, dy };
}

// ---- the arithmetic of resizing -----------------------------------------------------------------
/**
 * A box pulled by one of its eight handles to the place `p` (in the space the box is in). The
 * opposite side stays where it is on the slide, however the box is turned. `keep` holds the
 * proportions, `centre` resizes about the middle. Pulling a side through the opposite one
 * mirrors the shape, unless `noFlip`.
 */
export function pulled(box, handle, p, { keep = false, centre = false, noFlip = false, limit = null } = {}) {
  const rad = ((box.rot || 0) * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  // the pointer in the box's own upright space
  const q = { x: cx + (p.x - cx) * cos + (p.y - cy) * sin, y: cy - (p.x - cx) * sin + (p.y - cy) * cos };
  const hx = handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0, hy = handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0;
  let l = box.x, t = box.y, r = box.x + box.w, b = box.y + box.h;
  if (hx < 0) l = q.x; else if (hx > 0) r = q.x;
  if (hy < 0) t = q.y; else if (hy > 0) b = q.y;
  if (keep && box.w > 0 && box.h > 0) {
    const ratio = box.w / box.h;
    let w = r - l, h = b - t;
    if (hx && hy) { if (Math.abs(w) / ratio > Math.abs(h)) h = (Math.sign(h) || 1) * Math.abs(w) / ratio; else w = (Math.sign(w) || 1) * Math.abs(h) * ratio; }
    else if (hx) h = Math.abs(w) / ratio; else w = Math.abs(h) * ratio;
    if (hx < 0) l = r - w; else if (hx > 0) r = l + w; else { l = cx - w / 2; r = cx + w / 2; }
    if (hy < 0) t = b - h; else if (hy > 0) b = t + h; else { t = cy - h / 2; b = cy + h / 2; }
  }
  if (centre) {
    if (hx < 0) r = 2 * cx - l; else if (hx > 0) l = 2 * cx - r;
    if (hy < 0) b = 2 * cy - t; else if (hy > 0) t = 2 * cy - b;
  }
  if (limit) { l = Math.max(limit.l, Math.min(l, limit.r)); r = Math.max(limit.l, Math.min(r, limit.r)); t = Math.max(limit.t, Math.min(t, limit.b)); b = Math.max(limit.t, Math.min(b, limit.b)); }
  let flipH = !!box.flipH, flipV = !!box.flipV;
  if (r < l) { if (noFlip) { if (hx < 0) l = r; else r = l; } else { [l, r] = [r, l]; flipH = !flipH; } }
  if (b < t) { if (noFlip) { if (hy < 0) t = b; else b = t; } else { [t, b] = [b, t]; flipV = !flipV; } }
  // the middle of the new box, back in the turned space
  const nx = (l + r) / 2 - cx, ny = (t + b) / 2 - cy;
  const c2 = { x: cx + nx * cos - ny * sin, y: cy + nx * sin + ny * cos };
  return { x: c2.x - (r - l) / 2, y: c2.y - (b - t) / 2, w: r - l, h: b - t, rot: box.rot || 0, flipH, flipV, local: { l, t, r, b } };
}

// ---- starting and ending a change made by dragging ----------------------------------------------
function begin() {
  const doc = app.doc, c = containerNow(doc);
  drag.open = doc.history.begin([partNow(doc)]);
  drag.orig = structuredClone(c.shapes);
}
/** Put the slide back to how it was when the drag began (each move starts from there). */
function rewind() { containerNow().shapes = structuredClone(drag.orig); }
function finish(label, ids = null) {
  const doc = app.doc, c = containerNow(doc);
  if (ids) fitShapes(doc.deck, c, ids);
  refitGroups(doc.deck, c);
  reroute(doc.deck, c);
  doc.history.commit(drag.open, label);
}
const entryOf = (id) => placed(app.doc.deck, containerNow()).find((e) => e.shape.id === id);
const toParent = (e, p) => apply(invert(parentMatrix(e)), p.x, p.y);

// ---- pointer down -------------------------------------------------------------------------------
function down(e) {
  const doc = app.doc;
  if (!doc || drag) return;
  const vp = $('viewport');
  if (e.target === vp && (e.offsetX > vp.clientWidth || e.offsetY > vp.clientHeight)) return;   // the scroll bars
  if (e.target.closest('#textlayer')) return;   // the text being typed has the mouse
  const start = (kind, data = {}) => {
    drag = { kind, x0: e.clientX, y0: e.clientY, p0: toSlide(e), moved: false, shift: e.shiftKey, ...data };
    try { vp.setPointerCapture(e.pointerId); } catch { /* a pointer that is already gone */ }
  };
  if (e.button === 1 || (e.button === 0 && (app.tool === 'hand' || app.space))) { e.preventDefault(); start('pan', { sl: vp.scrollLeft, st: vp.scrollTop }); return; }
  if (e.button === 2) {
    // a right click acts on what is under it
    const hit = hitAt(e.clientX, e.clientY);
    if (hit && !doc.sel.includes(hit.top) && !doc.sel.includes(hit.id)) select([hit.top]);
    return;
  }
  if (e.button !== 0) return;
  const c = containerNow(doc);
  const hEl = e.target.closest('[data-h]');
  if (hEl) {
    e.preventDefault();
    const h = hEl.dataset.h;
    if (h === 'guide') { start('guide', { axis: hEl.dataset.axis, i: Number(hEl.dataset.i) }); return; }
    const id = doc.sel[0];
    if (h === 'move') { start('move', { ids: [...doc.sel], hit: null, fresh: false }); return; }
    if (h === 'rot') { start('rotate', { id }); return; }
    if (h === 'adj') { start('adjust', { id, i: Number(hEl.dataset.i) }); return; }
    if (h === 'p1' || h === 'p2') { start('end', { id, which: h }); return; }
    if (h === 'col' || h === 'row') { start(h, { id, i: Number(hEl.dataset.i) }); return; }
    if (h.startsWith('crop-')) { start('crop', { id, handle: h.slice(5) }); return; }
    start('resize', { id, handle: h });
    return;
  }
  if (app.tool !== 'select') { e.preventDefault(); stopEdit(); start('create', { tool: app.tool, arg: app.toolArg }); return; }
  const hit = hitAt(e.clientX, e.clientY);
  if (!hit) {
    stopEdit();
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) select([]);
    start('marquee', { base: e.shiftKey || e.ctrlKey || e.metaKey ? [...doc.sel] : [] });
    return;
  }
  e.preventDefault();
  $('viewport').focus({ preventScroll: true });
  const before = [...doc.sel];
  const add = e.shiftKey || e.ctrlKey || e.metaKey;
  const f = findShape(c, hit.id);
  // a table that is selected: dragging over its cells picks cells
  if (f && f.shape.kind === 'tbl' && hit.cell && before.length === 1 && before[0] === hit.id && !add) {
    stopEdit();
    const [r, cc] = hit.cell;
    doc.cell = e.shiftKey && doc.cell ? { ...doc.cell, r1: r, c1: cc } : { id: hit.id, r0: r, c0: cc, r1: r, c1: cc };
    drawOverlay(); emit('sel'); refresh();
    start('cells', { id: hit.id, cell: hit.cell });
    return;
  }
  // inside a group that is selected already, a click reaches the shape itself
  const topSelected = before.includes(hit.top) || before.some((sid) => { const en = entryOf(sid); return en && en.top.shape.id === hit.top; });
  const child = hit.id !== hit.top && topSelected;
  let ids, off = null;
  // Ctrl on a shape that is selected: a drag moves a copy of the selection, a plain click takes the shape out of it
  if (add && before.includes(hit.top) && copyKey(e) && !e.shiftKey) { ids = before; off = hit.top; }
  else if (add) { ids = before.includes(hit.top) ? before.filter((x) => x !== hit.top) : [...before.filter((x) => !findParentGroup(c, x)), hit.top]; select(ids); }
  else if (before.includes(hit.top) || before.includes(hit.id)) { ids = before; stopEdit(); }
  else { ids = [hit.top]; select(ids, { cell: f && f.shape.kind === 'tbl' && hit.cell ? { id: hit.id, r0: hit.cell[0], c0: hit.cell[1], r1: hit.cell[0], c1: hit.cell[1] } : null }); }
  start('move', { ids, hit, add, off, child, fresh: !before.includes(hit.top) && !before.includes(hit.id), copy: copyKey(e) && !e.shiftKey });
}
const findParentGroup = (c, id) => { const f = findShape(c, id); return f ? f.group : null; };

// ---- pointer move -------------------------------------------------------------------------------
let raf = 0, last = null;
function move(e) {
  if (!drag) { hover(e); return; }
  last = e;
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (drag && last) step(last); });
}
function step(e) {
  const doc = app.doc, c = containerNow(doc);
  const p = toSlide(e);
  if (!drag.moved) {
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 3) return;
    drag.moved = true;
    if (['move', 'resize', 'rotate', 'adjust', 'end', 'col', 'row', 'crop'].includes(drag.kind)) {
      begin();
      if (drag.kind === 'move' && drag.copy) {
        // dragging with Ctrl (Option on a Mac) leaves the original and moves a copy
        const made = duplicateShapes(doc.deck, c, drag.ids, 0, 0);
        drag.orig = structuredClone(c.shapes);
        drag.ids = made;
        doc.sel = made;
      }
      const es = placed(doc.deck, c);
      drag.entries = drag.kind === 'move' ? es.filter((x) => drag.ids.includes(x.shape.id)) : [es.find((x) => x.shape.id === drag.id)];
      drag.b0 = bounds(drag.entries.filter(Boolean));
      drag.lines = snapLines(new Set(drag.kind === 'move' ? drag.ids : [drag.id]));
      $('viewport').classList.add('dragging');
    }
  }
  const e0 = drag.entries ? drag.entries[0] : null;
  switch (drag.kind) {
    case 'pan': { const vp = $('viewport'); vp.scrollLeft = drag.sl - (e.clientX - drag.x0); vp.scrollTop = drag.st - (e.clientY - drag.y0); return; }
    case 'move': {
      let dx = p.x - drag.p0.x, dy = p.y - drag.p0.y;
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      const s = snapBox({ x: drag.b0.x + dx, y: drag.b0.y + dy, w: drag.b0.w, h: drag.b0.h }, drag.lines, app.settings.snap && !freeKey(e));
      if (!e.shiftKey || dx) dx += s.dx;
      if (!e.shiftKey || dy) dy += s.dy;
      rewind();
      moveBy(doc.deck, c, drag.ids, dx, dy);
      break;
    }
    case 'resize': {
      rewind();
      const f = findShape(c, drag.id);
      if (!f || !e0) return;
      const s = f.shape;
      let pp = toParent(e0, p);
      // an upright shape at the top of the slide snaps its moving sides
      overlayState.guides = [];
      if (!e0.parent && !(e0.box.rot || 0) && app.settings.snap && !freeKey(e)) {
        const tol = tolerance();
        if (/[ew]/.test(drag.handle)) { const sx = nearest([pp.x], drag.lines.v, tol); if (sx) { pp = { ...pp, x: sx.line.at }; overlayState.guides.push({ axis: 'v', at: sx.line.at, from: Math.min(e0.box.y, sx.line.from ?? 0), to: Math.max(e0.box.y + e0.box.h, sx.line.to ?? drag.lines.size.h) }); } }
        if (/[ns]/.test(drag.handle)) { const sy = nearest([pp.y], drag.lines.h, tol); if (sy) { pp = { ...pp, y: sy.line.at }; overlayState.guides.push({ axis: 'h', at: sy.line.at, from: Math.min(e0.box.x, sy.line.from ?? 0), to: Math.max(e0.box.x + e0.box.w, sy.line.to ?? drag.lines.size.w) }); } }
      }
      const corner = drag.handle.length === 2;
      const keep = s.kind === 'pic' || s.kind === 'kept' ? corner && !e.shiftKey : e.shiftKey;
      const nb = pulled(e0.box, drag.handle, pp, { keep, centre: copyKey(e), noFlip: s.kind === 'tbl' || s.kind === 'grp' || s.kind === 'kept' });
      ownBox(doc.deck, c, s);
      const oldW = s.w || 1, oldH = s.h || 1;
      storeBox({ shape: s, sx: e0.sx, sy: e0.sy, ox: e0.ox, oy: e0.oy }, nb);
      if (s.kind === 'tbl') {
        // the columns and rows share the change in proportion
        const kx = s.w / oldW, ky = s.h / oldH;
        s.cols = s.cols.map((v) => Math.max(91440, Math.round(v * kx)));
        for (const row of s.rows) row.h = Math.max(91440, Math.round(row.h * ky));
        tableSize(s);
      }
      reroute(doc.deck, c);
      break;
    }
    case 'crop': {
      rewind();
      const f = findShape(c, drag.id);
      if (!f || !e0) return;
      const s = f.shape, box = e0.box;
      // the whole picture stays where it is; the frame moves over it
      const cr = s.crop || {};
      const l = (cr.l || 0) / 1e5, t = (cr.t || 0) / 1e5, r = (cr.r || 0) / 1e5, b = (cr.b || 0) / 1e5;
      const fw = box.w / Math.max(0.0001, 1 - l - r), fh = box.h / Math.max(0.0001, 1 - t - b);
      const full = { l: box.x - fw * l, t: box.y - fh * t, r: box.x - fw * l + fw, b: box.y - fh * t + fh };
      const nb = pulled(box, drag.handle, toParent(e0, p), { noFlip: true, limit: full });
      if (nb.w < fw * 0.02 || nb.h < fh * 0.02) break;
      // a mirrored picture shows its right side at the frame's left
      const lo = nb.local;
      let nl = (lo.l - full.l) / fw, nr = (full.r - lo.r) / fw, nt = (lo.t - full.t) / fh, nbm = (full.b - lo.b) / fh;
      if (box.flipH) [nl, nr] = [nr, nl];
      if (box.flipV) [nt, nbm] = [nbm, nt];
      const crop = {};
      for (const [k, v] of [['l', nl], ['t', nt], ['r', nr], ['b', nbm]]) if (v > 0.0005) crop[k] = Math.round(v * 1e5);
      if (Object.keys(crop).length) s.crop = crop; else delete s.crop;
      storeBox({ shape: s, sx: e0.sx, sy: e0.sy, ox: e0.ox, oy: e0.oy }, { ...nb, flipH: undefined, flipV: undefined, rot: undefined });
      break;
    }
    case 'rotate': {
      rewind();
      const f = findShape(c, drag.id);
      if (!f || !e0) return;
      const pp = toParent(e0, p);
      const cx = e0.box.x + e0.box.w / 2, cy = e0.box.y + e0.box.h / 2;
      let ang = (Math.atan2(pp.y - cy, pp.x - cx) * 180) / Math.PI + 90;
      if (e0.box.flipV) ang += 180;
      ang = ((ang % 360) + 360) % 360;
      ang = e.shiftKey ? Math.round(ang / 15) * 15 : Math.abs(ang - Math.round(ang / 90) * 90) < 2.5 ? Math.round(ang / 90) * 90 : Math.round(ang);
      ownBox(doc.deck, c, f.shape);
      const rot = ((ang % 360) + 360) % 360;
      if (rot) f.shape.rot = rot; else delete f.shape.rot;
      reroute(doc.deck, c);
      drag.angle = rot;
      break;
    }
    case 'adjust': {
      rewind();
      const f = findShape(c, drag.id);
      if (!f || !e0) return;
      const local = apply(invert(e0.m), p.x, p.y);
      const geom = lookOf(doc.deck, c, f.shape).geom;
      const av = dragHandle(geom, e0.box.w, e0.box.h, drag.i, local.x, local.y);
      if (av) f.shape.geom = { ...structuredClone(geom), av };
      reroute(doc.deck, c);
      break;
    }
    case 'end': {
      rewind();
      const f = findShape(c, drag.id);
      if (!f || !e0) return;
      const s = f.shape;
      const a = apply(e0.m, 0, 0), b = apply(e0.m, e0.box.w, e0.box.h);
      let q = { ...p };
      overlayState.sites = null;
      const key = drag.which === 'p1' ? 'st' : 'end';
      if (s.kind === 'cxn' && !e0.parent) {
        const site = nearestSite(doc.deck, c, p.x, p.y, (14 / view.z) * EMU_PX, s.id);
        if (site && !freeKey(e)) { q = { x: site.x, y: site.y, ang: site.ang }; s[key] = { id: site.id, idx: site.idx }; overlayState.sites = [{ x: site.x, y: site.y, on: true }]; } else delete s[key];
      }
      if (e.shiftKey && !s[key]) {
        // a free end with Shift held runs along a multiple of 15 degrees
        const o = drag.which === 'p1' ? b : a;
        const len = Math.hypot(q.x - o.x, q.y - o.y), an = Math.round(Math.atan2(q.y - o.y, q.x - o.x) / (Math.PI / 12)) * (Math.PI / 12);
        q = { x: o.x + Math.cos(an) * len, y: o.y + Math.sin(an) * len };
      }
      const pm = invert(parentMatrix(e0));
      const p1 = drag.which === 'p1' ? q : a, p2 = drag.which === 'p1' ? b : q;
      const l1 = apply(pm, p1.x, p1.y), l2 = apply(pm, p2.x, p2.y);
      const tmp = { ...s };
      setConnector(tmp, { ...l1, ang: p1.ang }, { ...l2, ang: p2.ang });
      storeBox({ shape: s, sx: e0.sx, sy: e0.sy, ox: e0.ox, oy: e0.oy }, { x: tmp.x, y: tmp.y, w: tmp.w, h: tmp.h, rot: tmp.rot || 0, flipH: !!tmp.flipH, flipV: !!tmp.flipV });
      if (!e0.parent) reroute(doc.deck, c);
      break;
    }
    case 'col': case 'row': {
      rewind();
      const f = findShape(c, drag.id);
      if (!f) return;
      const t = f.shape;
      const min = 182880;
      if (drag.kind === 'col') {
        const sum = t.cols.reduce((a, b) => a + b, 0) || 1;
        const d = ((p.x - drag.p0.x) * sum) / (t.w || sum);
        const i = drag.i;
        if (i + 1 < t.cols.length) { const dd = Math.max(min - t.cols[i], Math.min(t.cols[i + 1] - min, d)); t.cols[i] = Math.round(t.cols[i] + dd); t.cols[i + 1] = Math.round(t.cols[i + 1] - dd); }
        else t.cols[i] = Math.max(min, Math.round(t.cols[i] + d));
      } else t.rows[drag.i].h = Math.max(min, Math.round(t.rows[drag.i].h + (p.y - drag.p0.y)));
      tableSize(t);
      fitShapes(doc.deck, c, [t.id]);
      break;
    }
    case 'cells': {
      const hit = hitAt(e.clientX, e.clientY);
      if (hit && hit.id === drag.id && hit.cell && doc.cell) { doc.cell = { ...doc.cell, r1: hit.cell[0], c1: hit.cell[1] }; drawOverlay(); emit('sel'); refresh(); }
      return;
    }
    case 'marquee': {
      const m = { x: Math.min(p.x, drag.p0.x), y: Math.min(p.y, drag.p0.y), w: Math.abs(p.x - drag.p0.x), h: Math.abs(p.y - drag.p0.y) };
      overlayState.marquee = m;
      const inside = placed(doc.deck, c).filter((x) => !x.parent).filter((x) => { const b = bounds(x); return b.x >= m.x && b.y >= m.y && b.x + b.w <= m.x + m.w && b.y + b.h <= m.y + m.h; }).map((x) => x.shape.id);
      doc.sel = [...new Set([...drag.base, ...inside])];
      drawOverlay();
      return;
    }
    case 'guide': {
      const size = doc.deck.meta.size;
      const f = drag.axis === 'v' ? p.x / size.w : p.y / size.h;
      // near the middle a guide stops on it
      const g = app.settings.guideLines;
      g[drag.axis][drag.i] = Math.abs(f - 0.5) < 0.006 ? 0.5 : Math.round(f * 1000) / 1000;
      drag.out = f < -0.01 || f > 1.01;
      drawOverlay();
      return;
    }
    case 'create': { createPreview(p, e); drawOverlay(); return; }
    default: return;
  }
  draw();
}

// ---- drawing a new shape ------------------------------------------------------------------------
const lineTool = (tool) => tool === 'line' || tool === 'connector';
function createBox(p, e) {
  let x0 = drag.p0.x, y0 = drag.p0.y, x1 = p.x, y1 = p.y;
  if (e.shiftKey) {
    if (lineTool(drag.tool)) { const len = Math.hypot(x1 - x0, y1 - y0), an = Math.round(Math.atan2(y1 - y0, x1 - x0) / (Math.PI / 4)) * (Math.PI / 4); x1 = x0 + Math.cos(an) * len; y1 = y0 + Math.sin(an) * len; }
    else { const d = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); x1 = x0 + Math.sign(x1 - x0 || 1) * d; y1 = y0 + Math.sign(y1 - y0 || 1) * d; }
  }
  return { x0, y0, x1, y1 };
}
function createPreview(p, e) {
  const doc = app.doc, c = containerNow(doc);
  const b = createBox(p, e);
  overlayState.sites = null;
  if (drag.tool === 'connector') {
    const tol = (14 / view.z) * EMU_PX;
    const s1 = nearestSite(doc.deck, c, b.x0, b.y0, tol);
    let s2 = nearestSite(doc.deck, c, b.x1, b.y1, tol);
    if (s1 && s2 && s1.id === s2.id) s2 = null;      // a line does not join a shape to itself
    drag.st = s1; drag.en = s2;
    overlayState.sites = [s1, s2].filter(Boolean).map((s) => ({ x: s.x, y: s.y, on: true }));
    if (s1) { b.x0 = s1.x; b.y0 = s1.y; }
    if (s2) { b.x1 = s2.x; b.y1 = s2.y; }
  }
  drag.box = b;
  const r = (v) => Math.round(v * 100) / 100;
  overlayState.ghost = lineTool(drag.tool)
    ? (k) => `<line class="ghost" x1="${r(b.x0 * k)}" y1="${r(b.y0 * k)}" x2="${r(b.x1 * k)}" y2="${r(b.y1 * k)}"/>`
    : (k) => `<rect class="ghost" x="${r(Math.min(b.x0, b.x1) * k)}" y="${r(Math.min(b.y0, b.y1) * k)}" width="${r(Math.abs(b.x1 - b.x0) * k)}" height="${r(Math.abs(b.y1 - b.y0) * k)}"/>`;
}
/** Put the shape the tool draws on the slide. A click without a drag gives it a usual size. */
function create(e) {
  const doc = app.doc, c = containerNow(doc);
  const p = toSlide(e);
  if (!drag.box) createPreview(p, e);
  const b = drag.box, tool = drag.tool, arg = drag.arg || {};
  const dragged = drag.moved && Math.hypot(b.x1 - b.x0, b.y1 - b.y0) > (6 / view.z) * EMU_PX;
  let shape = null, editAfter = false;
  const id = nextShapeId(c);
  const R = Math.round;
  if (lineTool(tool)) {
    if (!dragged) { b.x1 = b.x0 + 1371600; b.y1 = b.y0; if (tool === 'connector' && drag.en && !(drag.st && drag.st.id !== drag.en.id)) drag.en = null; }
    shape = newConnector(id, arg.prst || (tool === 'connector' ? 'bentConnector3' : 'line'), 0, 0, 0, 0);
    if (arg.head) shape.line.head = { type: arg.head };
    if (arg.tail) shape.line.tail = { type: arg.tail };
    if (tool === 'connector') { if (drag.st) shape.st = { id: drag.st.id, idx: drag.st.idx }; if (drag.en) shape.end = { id: drag.en.id, idx: drag.en.idx }; }
    setConnector(shape, { x: b.x0, y: b.y0, ang: drag.st ? drag.st.ang : undefined }, { x: b.x1, y: b.y1, ang: drag.en ? drag.en.ang : undefined });
  } else if (tool === 'text') {
    const x = Math.min(b.x0, b.x1), y = Math.min(b.y0, b.y1);
    if (dragged && Math.abs(b.x1 - b.x0) > 228600) shape = newTextBox(id, R(x), R(y), R(Math.abs(b.x1 - b.x0)), 369332);
    else { shape = newTextBox(id, R(b.x0), R(b.y0 - 184666), 184731, 369332); shape.text.props.wrap = false; }
    editAfter = true;
  } else {
    const prst = arg.prst || 'rect';
    if (dragged) shape = newShape(id, prst, R(Math.min(b.x0, b.x1)), R(Math.min(b.y0, b.y1)), R(Math.abs(b.x1 - b.x0)), R(Math.abs(b.y1 - b.y0)));
    else shape = newShape(id, prst, R(b.x0 - 548640), R(b.y0 - 548640), 1097280, 1097280);
  }
  doc.history.edit('Add a shape', [partNow(doc)], () => { addShapes(c, [shape]); reroute(doc.deck, c); });
  app.setTool('select');
  select([shape.id]);
  if (editAfter) startEdit(shape.id);
}

// ---- pointer up ---------------------------------------------------------------------------------
function up(e) {
  if (!drag) return;
  const d = drag;
  const doc = app.doc, c = containerNow(doc);
  if (raf) { cancelAnimationFrame(raf); raf = 0; if (last) step(last); }
  last = null;
  $('viewport').classList.remove('dragging');
  overlayState.guides = []; overlayState.marquee = null; overlayState.ghost = null; overlayState.sites = null;
  try {
    if (!doc || !c) return;
    switch (d.kind) {
      case 'move':
        if (d.moved) { finish(d.copy ? 'Copy' : 'Move'); break; }
        clicked(d, e);
        break;
      case 'resize': if (d.moved) finish('Resize', [d.id]); break;
      case 'crop': if (d.moved) finish('Crop'); break;
      case 'rotate': if (d.moved) finish('Rotate'); break;
      case 'adjust': if (d.moved) finish('Reshape', [d.id]); break;
      case 'end': if (d.moved) finish('Move the end of a line'); break;
      case 'col': case 'row': if (d.moved) finish(d.kind === 'col' ? 'Change a column width' : 'Change a row height'); break;
      case 'cells': if (!d.moved && !e.shiftKey) startEdit(d.id, { cell: d.cell, at: { x: e.clientX, y: e.clientY } }); break;
      case 'marquee': emit('sel'); break;
      case 'guide': {
        const g = app.settings.guideLines;
        if (d.out) g[d.axis].splice(d.i, 1);   // a guide dragged off the slide is gone
        saveSettings({ guideLines: g });
        break;
      }
      case 'create': create(e); break;
      default: break;
    }
  } finally {
    drag = null;
    draw();
    refresh();
  }
}
/** A click that was not a drag. */
function clicked(d, e) {
  const doc = app.doc, c = containerNow(doc);
  if (d.hit && d.off != null) { select(doc.sel.filter((x) => x !== d.off)); return; }
  if (!d.hit || d.add) return;
  const at = { x: e.clientX, y: e.clientY };
  if (d.hit.link && (e.ctrlKey || e.metaKey)) { app.followLink && app.followLink(d.hit.link); return; }
  if (d.child && !doc.sel.includes(d.hit.id)) { select([d.hit.id]); return; }
  const id = doc.sel.includes(d.hit.id) ? d.hit.id : d.hit.top;
  const f = findShape(c, id);
  if (!f) return;
  const s = f.shape;
  if (app.painter) { app.applyPainter && app.applyPainter(id); return; }
  if (s.kind === 'tbl') return;   // a first click picks the table and the cell; the next one types (see 'cells')
  if (s.kind === 'grp') return;
  if (!takesText(doc, c, s)) return;
  // a click on the words goes straight to typing; so does a second click on a shape that is selected
  if (d.hit.inText || !d.fresh) startEdit(id, { at: d.hit.inText ? at : null, end: !d.hit.inText });
}
function cancel() {
  if (!drag) return false;
  const d = drag;
  drag = null;
  if (raf) { cancelAnimationFrame(raf); raf = 0; }
  if (d.open) app.doc.history.cancel(d.open);
  overlayState.guides = []; overlayState.marquee = null; overlayState.ghost = null; overlayState.sites = null;
  $('viewport').classList.remove('dragging');
  draw();
  return true;
}
export { cancel as cancelDrag };

// ---- what the pointer looks like ----------------------------------------------------------------
function hover(e) {
  const vp = $('viewport');
  if (!app.doc) return;
  let cur = '';
  if (app.tool === 'hand' || app.space) cur = 'grab';
  else if (app.tool !== 'select') cur = app.tool === 'text' ? 'text' : 'crosshair';
  else if (app.painter) cur = 'copy';
  if (vp.dataset.cur !== cur) { vp.dataset.cur = cur; vp.style.cursor = cur; }
}

// ---- keys that move things ----------------------------------------------------------------------
/** Move the selection a small step (the arrow keys). `fine` is one pixel of the slide. */
export function nudge(dx, dy, fine) {
  const doc = app.doc, c = containerNow(doc);
  if (!doc || !doc.sel.length) return false;
  const stepBy = fine ? EMU_PX : app.settings.grid ? gridStep() : 5 * EMU_PX;
  doc.history.edit('Move', [partNow(doc)], () => { moveBy(doc.deck, c, doc.sel, dx * stepBy, dy * stepBy); refitGroups(doc.deck, c); }, { merge: 'nudge' });
  return true;
}

export function wireGestures() {
  const vp = $('viewport');
  vp.addEventListener('pointerdown', down);
  vp.addEventListener('pointermove', move);
  vp.addEventListener('pointerup', up);
  vp.addEventListener('pointercancel', () => cancel());
  vp.addEventListener('dblclick', (e) => {
    const doc = app.doc, c = containerNow(doc);
    if (!doc || app.tool !== 'select' || e.target.closest('#textlayer') || e.target.closest('[data-h]')) return;
    const hit = hitAt(e.clientX, e.clientY);
    if (!hit) return;
    const f = findShape(c, hit.id);
    if (!f) return;
    if (f.shape.kind === 'tbl') { if (hit.cell) startEdit(hit.id, { cell: originOf(f.shape, hit.cell[0], hit.cell[1]), at: { x: e.clientX, y: e.clientY } }); return; }
    if (f.shape.kind === 'pic') { app.run && app.run('crop'); return; }
    if (takesText(doc, c, f.shape)) { select([hit.id]); startEdit(hit.id, { at: hit.inText ? { x: e.clientX, y: e.clientY } : null, end: !hit.inText }); }
  });
  vp.addEventListener('wheel', (e) => {
    if (!app.doc || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    zoomStep(e.deltaY < 0 ? 1 : -1, { x: e.clientX, y: e.clientY });
  }, { passive: false });
}
export { boxOf, isLine };
