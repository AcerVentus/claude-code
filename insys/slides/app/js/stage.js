// The editing surface: the slide being worked on, drawn at the zoom in use, with the marks of
// what is selected laid over it. Gestures (drags) are in gestures.js.
import { app, on, emit, refresh, containerNow, refNow, slideNumber, saveSettings } from './state.js';
import { mediaUrl } from './docs.js';
import { slideSvg, tableGrid } from './render/slide.js';
import { installTextCss } from './render/css.js';
import { placed, corners, apply, invert, mul, frame, parentMatrix, bounds } from './core/transform.js';
import { findShape, walkShapes, lookOf, isEmptyText, kindOf, slideNo } from './core/model.js';
import { adjustHandles, isConnectorPreset } from './core/geometry.js';
import { EMU_PX } from './core/units.js';
import { lineRatio } from './fonts.js';
import { openEditor, closeEditor, editing } from './textedit.js';

const $ = (id) => document.getElementById(id);
const n = (v) => Math.round(v * 100) / 100;
export const view = { z: 1, W: 1280, H: 720 };

// ---- zoom ---------------------------------------------------------------------------------------
const ZOOMS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
export function fitZoom() {
  const vp = $('viewport');
  const w = vp.clientWidth - 56, h = vp.clientHeight - 56 - 54;   // room for the bar of options at the foot
  return Math.max(0.1, Math.min(4, Math.min(w / view.W, h / view.H)));
}
export function zoomNow(doc = app.doc) { return !doc ? 1 : doc.view.zoom === 'fit' ? fitZoom() : doc.view.zoom; }
export function setZoom(value, around = null) {
  const doc = app.doc;
  if (!doc) return;
  const vp = $('viewport');
  const before = view.z;
  const rect = $('canvas').getBoundingClientRect();
  const at = around || { x: vp.getBoundingClientRect().left + vp.clientWidth / 2, y: vp.getBoundingClientRect().top + vp.clientHeight / 2 };
  const px = (at.x - rect.left) / before, py = (at.y - rect.top) / before;
  doc.view.zoom = value === 'fit' ? 'fit' : Math.max(0.1, Math.min(4, Number(value) || 1));
  layout();
  if (value !== 'fit') {
    const r2 = $('canvas').getBoundingClientRect();
    vp.scrollLeft += r2.left + px * view.z - at.x;
    vp.scrollTop += r2.top + py * view.z - at.y;
  }
  refresh();
}
export function zoomStep(dir, around = null) {
  const z = view.z;
  const next = dir > 0 ? ZOOMS.find((v) => v > z + 0.005) || 4 : [...ZOOMS].reverse().find((v) => v < z - 0.005) || 0.1;
  setZoom(next, around);
}

// ---- drawing ------------------------------------------------------------------------------------
/** Set the size of the surface for the slide size and the zoom. */
export function layout() {
  const doc = app.doc;
  if (!doc) return;
  view.W = doc.deck.meta.size.w / EMU_PX; view.H = doc.deck.meta.size.h / EMU_PX;
  const before = view.z;
  view.z = zoomNow(doc);
  doc.zoomNow = view.z;
  if (view.z !== before) emit('zoom', view.z);      // the status bar shows the size the slide really has
  const canvas = $('canvas');
  canvas.style.width = `${n(view.W * view.z)}px`;
  canvas.style.height = `${n(view.H * view.z)}px`;
  draw();
}
let drawQueued = 0;
/** Draw the slide again before the next frame is shown (several changes become one drawing). */
export function redraw() { if (!drawQueued) drawQueued = requestAnimationFrame(() => { drawQueued = 0; draw(); }); }
export function draw() {
  const doc = app.doc, c = containerNow(doc);
  const slide = $('slide');
  if (drawQueued) { cancelAnimationFrame(drawQueued); drawQueued = 0; }
  if (!doc || !c) { slide.textContent = ''; $('overlay').textContent = ''; return; }
  const ed = editing();
  const opts = {
    url: (id) => mediaUrl(doc, id), id: 'st', prompts: true, ratio: lineRatio, number: doc.view.mode !== 'master' ? slideNo(doc.deck, doc.view.slideId) : 1, now: new Date(),
    editing: ed && !ed.cell ? new Set([ed.shapeId]) : null,
    editingCell: ed && ed.cell ? { id: ed.shapeId, r: ed.cell.r, c: ed.cell.c } : null,
  };
  slide.innerHTML = slideSvg(doc.deck, c, opts);
  if (ed) ed.layout();
  drawOverlay();
}

/** The line shapes that are moved by their two ends instead of by a box. */
export const isLine = (deck, c, s) => s.kind === 'cxn' || (s.kind === 'sp' && isConnectorPreset((lookOf(deck, c, s).geom || {}).prst) && !s.text);
/** The matrix that places the handles of a shape: its frame without the mirroring. */
export const handleMatrix = (e) => mul(parentMatrix(e), frame({ ...e.box, flipH: false, flipV: false }));
const HANDLES = [['nw', 0, 0], ['n', 0.5, 0], ['ne', 1, 0], ['e', 1, 0.5], ['se', 1, 1], ['s', 0.5, 1], ['sw', 0, 1], ['w', 0, 0.5]];
const CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
/** The resize cursor for a pull in the direction (dx, dy) on screen. */
const cursorFor = (dx, dy) => CURSORS[((Math.round((Math.atan2(dy, dx) * 180) / Math.PI / 45) % 4) + 4) % 4];

export const overlayState = { guides: [], marquee: null, ghost: null, sites: null, crop: null };
/** The marks over the slide: what is selected, its handles, guides, and whatever a drag shows. */
export function drawOverlay() {
  const doc = app.doc, c = containerNow(doc);
  const svg = $('overlay');
  if (!doc || !c) { svg.textContent = ''; return; }
  const k = view.z / EMU_PX;
  const P = (p) => `${n(p.x * k)},${n(p.y * k)}`;
  const entries = placed(doc.deck, c);
  let out = '';
  const W = view.W * view.z, H = view.H * view.z;
  if (app.settings.grid) {
    const step = gridStep() * k;
    if (step >= 6) out += `<defs><pattern id="ovgrid" width="${n(step)}" height="${n(step)}" patternUnits="userSpaceOnUse"><circle cx="0.6" cy="0.6" r="0.6" class="gridDot"/></pattern></defs><rect width="${n(W)}" height="${n(H)}" fill="url(#ovgrid)" pointer-events="none"/>`;
  }
  if (app.settings.guides) {
    const g = app.settings.guideLines || { v: [], h: [] };
    g.v.forEach((f, i) => { out += `<line class="guide" x1="${n(f * W)}" y1="-4000" x2="${n(f * W)}" y2="4000"/><line class="guideHit" data-h="guide" data-axis="v" data-i="${i}" x1="${n(f * W)}" y1="-4000" x2="${n(f * W)}" y2="4000"/>`; });
    g.h.forEach((f, i) => { out += `<line class="guide" x1="-4000" y1="${n(f * H)}" x2="4000" y2="${n(f * H)}"/><line class="guideHit" data-h="guide" data-axis="h" data-i="${i}" x1="-4000" y1="${n(f * H)}" x2="4000" y2="${n(f * H)}"/>`; });
  }
  const sel = doc.sel.map((id) => entries.find((e) => e.shape.id === id)).filter(Boolean);
  const single = sel.length === 1 ? sel[0] : null;
  const ed = editing();
  for (const e of sel) {
    const s = e.shape;
    if (isLine(doc.deck, c, s)) {
      const a = apply(e.m, 0, 0), b = apply(e.m, e.box.w, e.box.h);
      if (!single) out += `<line class="selLine" x1="${n(a.x * k)}" y1="${n(a.y * k)}" x2="${n(b.x * k)}" y2="${n(b.y * k)}"/>`;
      if (single) {
        out += `<circle class="h end${s.st ? ' joined' : ''}" data-h="p1" cx="${n(a.x * k)}" cy="${n(a.y * k)}" r="5.5"/><circle class="h end${s.end ? ' joined' : ''}" data-h="p2" cx="${n(b.x * k)}" cy="${n(b.y * k)}" r="5.5"/>`;
        out += adjustMarks(doc, c, e, k);
      }
      continue;
    }
    out += `<polygon class="sel${ed && ed.shapeId === s.id ? ' typing' : ''}" points="${corners(e).map(P).join(' ')}"/>`;
    if (!single) continue;
    const um = handleMatrix(e);
    const ctr = apply(um, e.box.w / 2, e.box.h / 2);
    if (doc.crop === s.id && s.kind === 'pic') {
      for (const [name, fx, fy] of HANDLES) { const p = apply(um, fx * e.box.w, fy * e.box.h); out += `<rect class="h crop" data-h="crop-${name}" x="${n(p.x * k - 6)}" y="${n(p.y * k - 6)}" width="12" height="12" style="cursor:${cursorFor(p.x - ctr.x, p.y - ctr.y)}"/>`; }
      continue;
    }
    if (s.kind === 'tbl') out += tableMarks(doc, e, k);
    const small = Math.min(e.box.w, e.box.h) * k < 26;
    for (const [name, fx, fy] of HANDLES) {
      if (small && name.length === 1 && Math.max(e.box.w, e.box.h) * k < 40) continue;   // a tiny shape keeps only its corners
      const p = apply(um, fx * e.box.w, fy * e.box.h);
      out += `<rect class="h" data-h="${name}" x="${n(p.x * k - 4.5)}" y="${n(p.y * k - 4.5)}" width="9" height="9" rx="${name.length === 2 ? 4.5 : 1.5}" style="cursor:${cursorFor(p.x - ctr.x, p.y - ctr.y)}"/>`;
    }
    if (s.kind !== 'tbl') {
      const top = apply(um, e.box.w / 2, 0);
      const len = Math.hypot(top.x - ctr.x, top.y - ctr.y) || 1;
      const ux = (top.x - ctr.x) / len, uy = (top.y - ctr.y) / len;
      const rx = top.x * k + ux * 24, ry = top.y * k + uy * 24;
      out += `<line class="rotLine" x1="${n(top.x * k)}" y1="${n(top.y * k)}" x2="${n(rx)}" y2="${n(ry)}"/><circle class="h rot" data-h="rot" cx="${n(rx)}" cy="${n(ry)}" r="5.5"/>`;
    }
    out += adjustMarks(doc, c, e, k);
  }
  if (sel.length > 1) { const b = bounds(sel); out += `<rect class="selAll" x="${n(b.x * k)}" y="${n(b.y * k)}" width="${n(b.w * k)}" height="${n(b.h * k)}"/>`; }
  // what a drag shows
  for (const g of overlayState.guides) out += g.axis === 'v' ? `<line class="snap" x1="${n(g.at * k)}" y1="${n(g.from * k)}" x2="${n(g.at * k)}" y2="${n(g.to * k)}"/>` : `<line class="snap" x1="${n(g.from * k)}" y1="${n(g.at * k)}" x2="${n(g.to * k)}" y2="${n(g.at * k)}"/>`;
  if (overlayState.marquee) { const m = overlayState.marquee; out += `<rect class="marquee" x="${n(m.x * k)}" y="${n(m.y * k)}" width="${n(m.w * k)}" height="${n(m.h * k)}"/>`; }
  if (overlayState.ghost) out += overlayState.ghost(k);
  if (overlayState.sites) for (const p of overlayState.sites) out += `<circle class="site${p.on ? ' on' : ''}" cx="${n(p.x * k)}" cy="${n(p.y * k)}" r="${p.on ? 6 : 3.5}"/>`;
  svg.innerHTML = out;
}
function adjustMarks(doc, c, e, k) {
  const s = e.shape;
  if (s.kind === 'tbl' || s.kind === 'kept' || s.kind === 'grp') return '';
  const geom = lookOf(doc.deck, c, s).geom;
  let out = '';
  try {
    adjustHandles(geom, e.box.w, e.box.h).forEach((hd, i) => {
      const p = apply(e.m, hd.x, hd.y);
      out += `<rect class="h adj" data-h="adj" data-i="${i}" x="${n(p.x * k - 4.5)}" y="${n(p.y * k - 4.5)}" width="9" height="9" transform="rotate(45 ${n(p.x * k)} ${n(p.y * k)})"/>`;
    });
  } catch { /* a shape whose handles cannot be worked out has none */ }
  return out;
}
/** Where the rows of a table really are on screen (rows grow with their text), in slide pixels from the table's top. */
export function rowEdges(tableId) {
  const g = document.querySelector(`#slide g[data-id="${tableId}"] table`);
  if (!g) return null;
  const top = g.getBoundingClientRect().top;
  const ys = [0];
  for (const tr of g.rows) ys.push((tr.getBoundingClientRect().bottom - top) / view.z);
  return ys;
}
function tableMarks(doc, e, k) {
  const t = e.shape;
  const { xs, ys: plan } = tableGrid(t, e.box.w);
  const ys = rowEdges(t.id) || plan;
  const x0 = e.box.x * k, y0 = e.box.y * k, z = view.z;
  let out = '';
  // the selected cells
  const cs = doc.cell && doc.cell.id === t.id ? doc.cell : null;
  if (cs) {
    const r0 = Math.min(cs.r0, cs.r1), r1 = Math.max(cs.r0, cs.r1), c0 = Math.min(cs.c0, cs.c1), c1 = Math.max(cs.c0, cs.c1);
    out += `<rect class="cells" x="${n(x0 + xs[c0] * z)}" y="${n(y0 + ys[r0] * z)}" width="${n((xs[c1 + 1] - xs[c0]) * z)}" height="${n((ys[r1 + 1] - ys[r0]) * z)}"/>`;
  }
  // the lines between columns and rows can be dragged
  for (let c = 1; c < xs.length; c++) out += `<line class="tblEdge" data-h="col" data-i="${c - 1}" x1="${n(x0 + xs[c] * z)}" y1="${n(y0)}" x2="${n(x0 + xs[c] * z)}" y2="${n(y0 + ys[ys.length - 1] * z)}"/>`;
  for (let r = 1; r < ys.length; r++) out += `<line class="tblEdge row" data-h="row" data-i="${r - 1}" x1="${n(x0)}" y1="${n(y0 + ys[r] * z)}" x2="${n(x0 + xs[xs.length - 1] * z)}" y2="${n(y0 + ys[r] * z)}"/>`;
  return out;
}
export const gridStep = () => (app.settings.units === 'in' ? 228600 : 180000);   // a quarter of an inch, or half a centimetre

// ---- from the screen to the slide ---------------------------------------------------------------
/** A place on screen as a place on the slide, in EMU. */
export function toSlide(e) {
  const r = $('canvas').getBoundingClientRect();
  return { x: ((e.clientX - r.left) / view.z) * EMU_PX, y: ((e.clientY - r.top) / view.z) * EMU_PX };
}
/** What is under a place on screen: { id, top, cell, link } of the slide's own shape there, or null. */
export function hitAt(x, y) {
  const doc = app.doc, c = containerNow(doc);
  if (!doc || !c) return null;
  const slide = $('slide');
  let entries = null;
  for (const el of document.elementsFromPoint(x, y)) {
    if (!slide.contains(el)) continue;
    const g = el.closest('g.sl-sh[data-id]');
    if (!g) continue;
    const id = Number(g.dataset.id);
    if (el.classList.contains('sl-hit-edge')) {
      // an empty box with no fill is taken by its edge only, so what lies inside it can be reached
      entries = entries || placed(doc.deck, c);
      const e = entries.find((q) => q.shape.id === id);
      if (e) {
        const p = apply(invert(e.m), ...Object.values(toSlide({ clientX: x, clientY: y })));
        const edge = (7 / view.z) * EMU_PX;
        if (p.x > edge && p.y > edge && p.x < e.box.w - edge && p.y < e.box.h - edge) continue;
      }
    }
    const td = el.closest('td[data-cell]');
    const linkEl = el.closest('[data-link]');
    return { id, top: Number(g.dataset.top), cell: td ? td.dataset.cell.split(',').map(Number) : null, inText: !!el.closest('.sl-body'), link: linkEl ? linkEl.dataset.link : null };
  }
  return null;
}

// ---- what is selected ---------------------------------------------------------------------------
export function select(ids, { cell = null, keepEdit = false } = {}) {
  const doc = app.doc;
  if (!doc) return;
  if (!keepEdit) stopEdit();
  doc.sel = [...new Set(ids)];
  doc.cell = cell;
  if (doc.crop && !doc.sel.includes(doc.crop)) doc.crop = null;
  drawOverlay();
  emit('sel');
  refresh();
}
export const selected = (doc = app.doc) => { const c = containerNow(doc); return doc && c ? doc.sel.map((id) => findShape(c, id)).filter(Boolean).map((f) => f.shape) : []; };
export function selectAll() {
  const c = containerNow();
  if (c) select(c.shapes.map((s) => s.id));
}
/** Go to the next or the previous shape of the slide (Tab and Shift+Tab). */
export function selectNext(by) {
  const doc = app.doc, c = containerNow(doc);
  if (!c || !c.shapes.length) return;
  const ids = c.shapes.map((s) => s.id);
  const i = ids.indexOf(doc.sel[0]);
  select([ids[(i + by + ids.length) % ids.length] ?? ids[0]]);
}

// ---- typing -------------------------------------------------------------------------------------
/** Can text be typed into this shape? */
export function takesText(doc, c, s) { return s.kind === 'tbl' || (s.kind === 'sp' && !isLine(doc.deck, c, s) && !(s.ph && ['pic', 'clipArt', 'media'].includes(s.ph.type) && !s.text)); }
/** Open a shape's text for typing. `at` is a place on screen for the cursor; `all` selects the text; `cell` is [row, col] of a table. */
export function startEdit(id, { at = null, all = false, cell = null, end = false } = {}) {
  const doc = app.doc, c = containerNow(doc);
  const f = c ? findShape(c, id) : null;
  if (!f || !takesText(doc, c, f.shape)) return null;
  const ed = openEditor(doc, id, cell ? { r: cell[0], c: cell[1] } : null);
  if (!ed) return null;
  doc.sel = [f.shape.id];
  doc.cell = ed.cell ? { id, r0: ed.cell.r, c0: ed.cell.c, r1: ed.cell.r, c1: ed.cell.c } : null;
  draw();
  ed.focus();
  if (all) ed.selectAll(); else if (at) ed.caretAt(at.x, at.y); else if (end) ed.caretEnd();
  emit('sel');
  refresh();
  return ed;
}
export function stopEdit() {
  if (!closeEditor()) return false;
  draw();
  refresh();
  return true;
}
app.afterEdit = () => { draw(); $('viewport').focus({ preventScroll: true }); emit('sel'); refresh(); };

// ---- keeping in step ----------------------------------------------------------------------------
on('doc', () => {
  closeEditor();
  const has = !!app.doc;
  $('welcome').hidden = has;
  $('viewport').hidden = !has;
  if (has) { layout(); const vp = $('viewport'); vp.scrollLeft = (vp.scrollWidth - vp.clientWidth) / 2; vp.scrollTop = 0; }
  else { $('slide').textContent = ''; $('overlay').textContent = ''; }
});
on('leave', () => { closeEditor(); });
on('deck', ({ doc, step, how }) => {
  if (doc !== app.doc) return;
  const ed = editing();
  if (ed) {
    // the shape being typed into may be gone, or its text may have been changed by undo or redo
    if (!ed.shape() || refNow(doc).id !== (ed.ref || refNow(doc)).id) closeEditor();
    else if (!ed.applying && (how === 'undo' || how === 'redo')) ed.reload();
  }
  if ((step.parts || []).some((p) => p === 'deck' || p === 'all')) layout(); else draw();
});
on('view', () => { closeEditor(); if (app.doc) { app.doc.crop = null; layout(); } });
new ResizeObserver(() => { if (app.doc && app.doc.view.zoom === 'fit') layout(); }).observe($('viewport'));
installTextCss(document);
export { kindOf, walkShapes, isEmptyText, saveSettings };
