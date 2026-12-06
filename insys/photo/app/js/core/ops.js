// Everything that can be done to a picture, each as one undoable step.
// The window (app/js) calls these; the tests call them directly.
import { Bitmap, Mask, crop, cropMask, blit, resize, rotate90, flipH, flipV, transform, transformedBounds, multiply, translate, contentBounds, intersect, union, maskToBitmap, bitmapToMask } from './pixels.js';
import { makeLayer, UserError } from './document.js';
import { compositeOver, mixInto, isBlendMode } from './blend.js';
import { ADJUSTMENTS, compileAdjustment, defaultParams, autoContrastLuts, autoToneLuts, applyLuts } from './adjust.js';
import { FILTERS, applyFilter } from './filters.js';
import * as sel from './selection.js';
import { fillThroughMask, eraseThroughMask, drawGradient, heal, Stroke, Smudge, fixRedEye } from './paint.js';
import { flatten, drawLayer } from './render.js';
import { DEFAULT_FX } from './effects.js';

const full = (doc) => ({ x: 0, y: 0, w: doc.w, h: doc.h });
const must = (doc, id) => { const l = doc.layer(id ?? doc.activeId); if (!l) throw new UserError('There is no layer to work on.'); return l; };

// ---- what the tools change ---------------------------------------------------------
/**
 * The buffer that painting, filters and adjustments work on: the active layer's pixels, or its mask
 * while the mask is being edited. Throws a UserError that explains why nothing can be changed.
 */
export function editTarget(doc) {
  const layer = doc.active;
  if (!layer) throw new UserError('There is no layer to work on.');
  if (layer.locked) throw new UserError(`The layer "${layer.name}" is locked. Unlock it in the Layers panel to change it.`, 'locked');
  if (doc.maskEdit && layer.mask) return { layer, kind: 'mask' };
  if (layer.kind === 'adjust') throw new UserError('An adjustment layer has no pixels of its own. Pick another layer, or add a mask to this one and paint on that.', 'adjust');
  if (layer.kind === 'text') throw new UserError('This is a text layer. Turn it into pixels first (Layer, Turn text into pixels).', 'text');
  if (!layer.visible) throw new UserError(`The layer "${layer.name}" is hidden. Show it to change it.`, 'hidden');
  return { layer, kind: 'bmp' };
}
/** Make sure a layer's bitmap covers the whole picture (so that painting anywhere on the canvas works). */
export function coverCanvas(doc, layer) {
  const b = layer.bmp, r = union({ x: layer.x, y: layer.y, w: b.w, h: b.h }, full(doc));
  if (r.x === layer.x && r.y === layer.y && r.w === b.w && r.h === b.h) return;
  if (r.w * r.h > 400000000) throw new UserError('This layer reaches too far outside the picture to paint on. Crop it first (Image, Trim).');
  const nb = new Bitmap(r.w, r.h);
  blit(nb, b, layer.x - r.x, layer.y - r.y);
  if (layer.mask) { const nm = new Mask(r.w, r.h); blit(nm, layer.mask, layer.x - r.x, layer.y - r.y); layer.mask = doc.own(nm); }
  layer.bmp = doc.own(nb); layer.x = r.x; layer.y = r.y;
  doc.touch(layer.id);
}
/** The selection cut to a layer's bitmap (a Mask of the bitmap's size), or null when nothing is selected. */
function selectionFor(doc, layer) {
  if (!doc.selection) return null;
  const b = layer.bmp || layer.mask;
  return cropMask(doc.selection, layer.x, layer.y, b.w, b.h);
}

// ---- layers --------------------------------------------------------------------------
/** Insert a layer above the active one (or at `index`). Not a history step by itself: call inside a transaction. */
export function insertLayer(doc, props, index = null) {
  const layer = makeLayer({ ...props, id: doc.newId() });
  layer.name = doc.uniqueName(layer.name);
  const at = index ?? (doc.indexOf(doc.activeId) + 1 || doc.layers.length);
  doc.layers.splice(at, 0, layer);
  doc.activeId = layer.id;
  doc.maskEdit = layer.kind === 'adjust' && !!layer.mask;
  doc.touch(layer.id);
  return layer;
}
export function addLayer(doc, name = 'Layer 1') {
  return doc.transact('New layer', () => insertLayer(doc, { name, bmp: new Bitmap(doc.w, doc.h) }));
}
export function addFilledLayer(doc, color, name = 'Colour fill') {
  return doc.transact('New fill layer', () => insertLayer(doc, { name, bmp: new Bitmap(doc.w, doc.h).fill(color) }));
}
/** Add a picture as a new layer. Centred unless x and y are given. */
export function addImageLayer(doc, bmp, name = 'Layer', x = null, y = null, label = 'Add picture as layer') {
  return doc.transact(label, () => insertLayer(doc, { name, bmp, x: x ?? Math.round((doc.w - bmp.w) / 2), y: y ?? Math.round((doc.h - bmp.h) / 2) }));
}
export function deleteLayer(doc, id) {
  const layer = must(doc, id);
  if (doc.layers.length <= 1) throw new UserError('A picture needs at least one layer.');
  doc.transact('Delete layer', () => {
    const i = doc.indexOf(layer.id);
    doc.layers.splice(i, 1);
    doc.activeId = doc.layers[Math.max(0, i - 1)].id;
    doc.maskEdit = false;
  });
}
export function duplicateLayer(doc, id) {
  const layer = must(doc, id);
  return doc.transact('Duplicate layer', () => insertLayer(doc, { ...layer, name: `${layer.name} copy`, bmp: layer.bmp ? layer.bmp.clone() : null, mask: layer.mask ? layer.mask.clone() : null }, doc.indexOf(layer.id) + 1));
}
/** Move a layer to a new position in the stack (0 = bottom). */
export function moveLayer(doc, id, toIndex) {
  const from = doc.indexOf(id);
  toIndex = Math.max(0, Math.min(doc.layers.length - 1, toIndex));
  if (from < 0 || from === toIndex) return;
  doc.transact('Reorder layers', () => { const [l] = doc.layers.splice(from, 1); doc.layers.splice(toIndex, 0, l); });
}
/** Change simple properties: name, visible, opacity, blend, locked, maskOn, x, y. */
export function setLayerProps(doc, id, props, label = 'Change layer') {
  const layer = must(doc, id);
  if (props.blend && !isBlendMode(props.blend)) throw new Error(`Unknown blend mode ${props.blend}`);
  doc.transact(label, () => {
    Object.assign(layer, props);
    if ('opacity' in props) layer.opacity = Math.max(0, Math.min(1, layer.opacity));
    doc.touch(layer.id, { x: 0, y: 0, w: 0, h: 0 });
  });
}
export function setLayerEffects(doc, id, fx, label = 'Layer effects') {
  const layer = must(doc, id);
  if (!layer.bmp) throw new UserError('Effects need a layer with pixels or text.');
  doc.transact(label, () => { layer.fx = fx ? JSON.parse(JSON.stringify(fx)) : null; doc.touch(layer.id, { x: 0, y: 0, w: 0, h: 0 }); });
}
export const defaultEffects = () => JSON.parse(JSON.stringify(DEFAULT_FX));

/** One bitmap holding the given layers drawn on top of each other, with where it sits. Covers the layers and the canvas. */
function mergeBitmap(doc, layers) {
  let r = null;
  for (const l of layers) if (l.bmp) r = union(r, { x: l.x, y: l.y, w: l.bmp.w, h: l.bmp.h });
  r = intersect(r || full(doc), full(doc)) || full(doc);
  const out = new Bitmap(r.w, r.h);
  for (const l of layers) drawLayer(out, l, r);
  return { bmp: out, x: r.x, y: r.y };
}
export function mergeDown(doc, id) {
  const top = must(doc, id), i = doc.indexOf(top.id);
  if (i <= 0) throw new UserError('There is no layer underneath to merge with.');
  const below = doc.layers[i - 1];
  if (below.kind === 'adjust') throw new UserError('The layer underneath is an adjustment layer. Move this layer, or use Merge visible.');
  doc.transact('Merge down', () => {
    let merged;
    if (top.kind === 'adjust') {
      // an adjustment merged down changes the pixels of the layer underneath
      const r = { x: below.x, y: below.y, w: below.bmp.w, h: below.bmp.h }, out = new Bitmap(r.w, r.h);
      drawLayer(out, { ...below, opacity: 1, blend: 'normal', visible: true }, r);
      drawLayer(out, top, r);
      merged = { bmp: out, x: r.x, y: r.y };
      merged.opacity = below.opacity; merged.blend = below.blend;
    } else {
      const r = union({ x: below.x, y: below.y, w: below.bmp.w, h: below.bmp.h }, { x: top.x, y: top.y, w: top.bmp.w, h: top.bmp.h }), out = new Bitmap(r.w, r.h);
      drawLayer(out, { ...below, blend: 'normal' }, r);
      drawLayer(out, top, r);
      merged = { bmp: out, x: r.x, y: r.y, opacity: 1, blend: below.blend };
    }
    doc.layers.splice(i - 1, 2, makeLayer({ id: below.id, name: below.name, bmp: merged.bmp, x: merged.x, y: merged.y, opacity: merged.opacity, blend: merged.blend, visible: below.visible, locked: below.locked }));
    doc.activeId = below.id; doc.maskEdit = false;
    doc.touch(below.id);
  });
}
export function mergeVisible(doc) {
  const vis = doc.layers.filter((l) => l.visible);
  if (vis.length < 2) throw new UserError('Merge visible needs at least two visible layers.');
  doc.transact('Merge visible', () => {
    const m = mergeBitmap(doc, vis), first = doc.indexOf(vis[0].id), keep = vis.find((l) => l.id === doc.activeId) || vis[vis.length - 1];
    doc.layers = doc.layers.filter((l) => !l.visible);
    const layer = makeLayer({ id: keep.id, name: keep.kind === 'adjust' ? 'Merged' : keep.name, bmp: m.bmp, x: m.x, y: m.y });
    doc.layers.splice(Math.min(first, doc.layers.length), 0, layer);
    doc.activeId = layer.id; doc.maskEdit = false;
    doc.touch(layer.id);
  });
}
/** Everything becomes one layer. Hidden layers are thrown away. */
export function flattenImage(doc) {
  doc.transact('Flatten image', () => {
    const bmp = flatten(doc);
    const layer = makeLayer({ id: doc.newId(), name: 'Background', bmp });
    doc.layers = [layer];
    doc.activeId = layer.id; doc.maskEdit = false;
    doc.touch(layer.id);
  });
}
/** A new layer at the top holding a copy of everything visible ("stamp visible"). */
export function stampVisible(doc) {
  return doc.transact('Copy visible to new layer', () => insertLayer(doc, { name: 'Merged copy', bmp: flatten(doc) }, doc.layers.length));
}
/** Text becomes ordinary pixels (and can then be painted on, filtered and so on). */
export function rasterizeLayer(doc, id) {
  const layer = must(doc, id);
  if (layer.kind !== 'text') return;
  doc.transact('Turn text into pixels', () => { layer.kind = 'raster'; layer.text = null; doc.touch(layer.id, { x: 0, y: 0, w: 0, h: 0 }); });
}

// ---- layer masks -----------------------------------------------------------------------
/** how: reveal (all white), hide (all black) or selection (white where selected). */
export function addMask(doc, id, how = 'reveal') {
  const layer = must(doc, id);
  if (layer.mask) throw new UserError('This layer already has a mask.');
  doc.transact('Add layer mask', () => {
    const w = layer.bmp ? layer.bmp.w : doc.w, h = layer.bmp ? layer.bmp.h : doc.h;
    if (how === 'selection' && doc.selection) layer.mask = cropMask(doc.selection, layer.x, layer.y, w, h);
    else layer.mask = new Mask(w, h).fill(how === 'hide' ? 0 : 255);
    layer.maskOn = true;
    if (how === 'selection') doc.selection = null;
    doc.maskEdit = true;
    doc.touch(layer.id);
  });
}
export function deleteMask(doc, id) {
  const layer = must(doc, id);
  if (!layer.mask) return;
  doc.transact('Delete layer mask', () => { layer.mask = null; doc.maskEdit = false; doc.touch(layer.id); });
}
/** Make the mask permanent: the hidden parts of the layer are erased, and the mask is removed. */
export function applyMask(doc, id) {
  const layer = must(doc, id);
  if (!layer.mask) return;
  if (!layer.bmp) throw new UserError('The mask of an adjustment layer cannot be applied to pixels.');
  doc.transact('Apply layer mask', () => {
    const b = doc.editBitmap(layer), m = layer.mask.data;
    for (let i = 0; i < m.length; i++) b.data[i * 4 + 3] = (b.data[i * 4 + 3] * m[i]) / 255;
    layer.mask = null; doc.maskEdit = false;
    if (layer.kind === 'text') { layer.kind = 'raster'; layer.text = null; }
    doc.touch(layer.id);
  });
}
export function invertLayerMask(doc, id) {
  const layer = must(doc, id);
  if (!layer.mask) return;
  doc.transact('Invert mask', () => { const m = doc.editMask(layer); for (let i = 0; i < m.data.length; i++) m.data[i] = 255 - m.data[i]; doc.touch(layer.id); });
}

// ---- adjustment layers and text ----------------------------------------------------------
export function addAdjustmentLayer(doc, type, params = null) {
  if (!ADJUSTMENTS[type]) throw new Error(`Unknown adjustment "${type}"`);
  return doc.transact(`New ${ADJUSTMENTS[type].label.toLowerCase()} layer`, () => {
    const mask = doc.selection ? doc.selection.clone() : null;
    const layer = insertLayer(doc, { name: ADJUSTMENTS[type].label, kind: 'adjust', adjust: { type, params: { ...defaultParams(type), ...(params || {}) } }, mask });
    if (mask) doc.selection = null;
    return layer;
  });
}
export function setAdjustmentParams(doc, id, params, label = 'Change adjustment') {
  const layer = must(doc, id);
  if (layer.kind !== 'adjust') return;
  doc.transact(label, () => { layer.adjust = { type: layer.adjust.type, params: { ...params } }; doc.touch(layer.id, { x: 0, y: 0, w: 0, h: 0 }); });
}
/** `rendered` is { bmp, x, y }: the text already drawn (the window does the drawing, with the system's fonts). */
export function addTextLayer(doc, text, rendered) {
  return doc.transact('Add text', () => insertLayer(doc, { name: (text.text.split('\n')[0] || 'Text').slice(0, 30), kind: 'text', text: { ...text }, bmp: rendered.bmp, x: rendered.x, y: rendered.y }, doc.layers.length));
}
export function updateTextLayer(doc, id, text, rendered) {
  const layer = must(doc, id);
  if (layer.kind !== 'text') throw new UserError('This is not a text layer.');
  doc.transact('Edit text', () => {
    const renamed = layer.name !== (layer.text.text.split('\n')[0] || 'Text').slice(0, 30);
    layer.text = { ...text }; layer.bmp = rendered.bmp; layer.x = rendered.x; layer.y = rendered.y; layer.mask = null;
    if (!renamed) layer.name = (text.text.split('\n')[0] || 'Text').slice(0, 30);
    doc.touch(layer.id);
  });
}

// ---- selections ----------------------------------------------------------------------------
export function setSelection(doc, mask, label = 'Select') {
  mask = sel.normalize(mask);
  if (mask === doc.selection || (!mask && !doc.selection)) return;
  doc.transact(label, () => { doc.selection = mask; });
}
export const selectAll = (doc) => setSelection(doc, sel.selectAll(doc.w, doc.h), 'Select all');
export const deselect = (doc) => setSelection(doc, null, 'Deselect');
export function invertSelection(doc) {
  setSelection(doc, doc.selection ? sel.invertMask(doc.selection, doc.w, doc.h) : sel.selectAll(doc.w, doc.h), 'Invert selection');
}
const needSelection = (doc) => { if (!doc.selection) throw new UserError('Select something first.'); };
export function featherSelection(doc, radius) { needSelection(doc); setSelection(doc, sel.feather(doc.selection, radius), 'Feather selection'); }
export function growSelection(doc, pixels) { needSelection(doc); setSelection(doc, sel.grow(doc.selection, pixels), pixels > 0 ? 'Grow selection' : 'Shrink selection'); }
export function borderSelection(doc, width) { needSelection(doc); setSelection(doc, sel.border(doc.selection, width), 'Border selection'); }
/** Select what a layer shows (its opacity, with its mask). mode: replace, add, subtract, intersect. */
export function selectLayerPixels(doc, id, mode = 'replace') {
  const layer = must(doc, id);
  if (!layer.bmp) throw new UserError('This layer has no pixels to select.');
  setSelection(doc, sel.combine(doc.selection, sel.fromAlpha(layer.bmp, layer.x, layer.y, doc.w, doc.h, layer.mask && layer.maskOn ? layer.mask : null), mode), 'Select layer pixels');
}
/** Magic wand at a point of the picture. opts: tolerance, contiguous, sampleAll, antialias, mode. */
export function magicWandSelect(doc, x, y, opts = {}) {
  const src = wandSource(doc, opts.sampleAll);
  const m = sel.magicWand(src.bmp, x - src.x, y - src.y, opts.tolerance ?? 32, opts.contiguous !== false, !!opts.antialias);
  const placed = src.x === 0 && src.y === 0 && m.w === doc.w && m.h === doc.h ? m : blit(new Mask(doc.w, doc.h), m, src.x, src.y);
  setSelection(doc, sel.combine(doc.selection, placed, opts.mode || 'replace'), 'Magic wand');
  return placed;
}
function wandSource(doc, sampleAll) {
  const layer = doc.active;
  if (sampleAll || !layer || !layer.bmp) return { bmp: flatten(doc), x: 0, y: 0 };
  return { bmp: crop(layer.bmp, -layer.x, -layer.y, doc.w, doc.h), x: 0, y: 0 };
}
export function selectColorRange(doc, color, fuzziness = 40) {
  setSelection(doc, sel.colorRange(flatten(doc), color, fuzziness), 'Select by colour');
}

// ---- copy, cut, paste, clear, fill -------------------------------------------------------------
/** The selected part of the active layer (or of everything visible) as { bmp, x, y }. Nothing selected means the whole layer. */
export function copyPixels(doc, merged = false) {
  const layer = must(doc);
  let src, sx, sy;
  if (merged || !layer.bmp) { src = flatten(doc); sx = 0; sy = 0; } else { src = layer.bmp; sx = layer.x; sy = layer.y; }
  let r = intersect({ x: sx, y: sy, w: src.w, h: src.h }, full(doc));
  if (doc.selection) { const b = sel.selectionBounds(doc.selection); r = b && r ? intersect(r, b) : null; }
  if (!r) throw new UserError('There is nothing in the selection on this layer.');
  const out = crop(src, r.x - sx, r.y - sy, r.w, r.h);
  if (!merged && layer.mask && layer.maskOn) { const m = cropMask(layer.mask, r.x - sx, r.y - sy, r.w, r.h); for (let i = 0; i < m.data.length; i++) out.data[i * 4 + 3] = (out.data[i * 4 + 3] * m.data[i]) / 255; }
  if (doc.selection) { const m = cropMask(doc.selection, r.x, r.y, r.w, r.h); for (let i = 0; i < m.data.length; i++) out.data[i * 4 + 3] = (out.data[i * 4 + 3] * m.data[i]) / 255; }
  const tight = contentBounds(out);
  if (!tight) throw new UserError('The selected area is empty on this layer.');
  return { bmp: tight.w === out.w && tight.h === out.h ? out : crop(out, tight.x, tight.y, tight.w, tight.h), x: r.x + tight.x, y: r.y + tight.y };
}
/** Erase the selected pixels of the active layer (on a mask: paint them black). */
export function clearPixels(doc, label = 'Clear') {
  const { layer, kind } = editTarget(doc);
  if (!doc.selection) throw new UserError('Select the area to clear first (or delete the layer in the Layers panel).');
  doc.transact(label, () => {
    const s = selectionFor(doc, layer);
    if (kind === 'mask') { const m = doc.editMask(layer); for (let i = 0; i < m.data.length; i++) m.data[i] = (m.data[i] * (255 - s.data[i])) / 255; }
    else eraseThroughMask(doc.editBitmap(layer), s);
    doc.touch(layer.id);
  });
}
export function cutPixels(doc) {
  const piece = copyPixels(doc);
  if (!doc.selection) throw new UserError('Select the area to cut first.');
  clearPixels(doc, 'Cut');
  return piece;
}
/** Paste a piece as a new layer: where it came from (inPlace) or in the middle of the view given by `center`. */
export function pastePixels(doc, piece, { inPlace = false, center = null, name = 'Pasted layer' } = {}) {
  const c = center || { x: doc.w / 2, y: doc.h / 2 };
  const x = inPlace ? piece.x : Math.round(c.x - piece.bmp.w / 2) + 0, y = inPlace ? piece.y : Math.round(c.y - piece.bmp.h / 2) + 0; // + 0 turns -0 into 0
  return doc.transact('Paste', () => { doc.selection = null; return insertLayer(doc, { name, bmp: piece.bmp.clone(), x, y }); });
}
/** "Layer via copy" and "layer via cut": the selected pixels become a layer of their own. */
export function layerFromSelection(doc, cut = false) {
  const piece = copyPixels(doc);
  return doc.transact(cut ? 'Layer via cut' : 'Layer via copy', () => {
    if (cut && doc.selection) { const { layer } = editTarget(doc); eraseThroughMask(doc.editBitmap(layer), selectionFor(doc, layer)); doc.touch(layer.id); }
    doc.selection = null;
    return insertLayer(doc, { name: 'Layer from selection', bmp: piece.bmp, x: piece.x, y: piece.y });
  });
}
/** Fill the selection (or the whole layer) with a colour. */
export function fillPixels(doc, color, opacity = 1, label = 'Fill') {
  const { layer, kind } = editTarget(doc);
  doc.transact(label, () => {
    if (kind === 'mask') {
      const m = doc.editMask(layer), s = selectionFor(doc, layer), v = Math.round(0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]);
      for (let i = 0; i < m.data.length; i++) { const t = (s ? s.data[i] / 255 : 1) * opacity; m.data[i] += (v - m.data[i]) * t; }
    } else {
      coverCanvas(doc, layer);
      const b = doc.editBitmap(layer);
      fillThroughMask(b, color, doc.selection || new Mask(doc.w, doc.h).fill(255), opacity, -layer.x, -layer.y);
    }
    doc.touch(layer.id);
  });
}
/** Draw a line of the given width along the edge of the selection. where: inside, center or outside. */
export function strokeSelection(doc, color, width, where = 'center') {
  needSelection(doc);
  const { layer, kind } = editTarget(doc);
  if (kind !== 'bmp') throw new UserError('Stroke works on a layer with pixels.');
  const w = Math.max(1, Math.round(width)), s = doc.selection;
  const band = where === 'inside' ? sel.combine(s, sel.grow(s, -w) || new Mask(doc.w, doc.h), 'subtract') : where === 'outside' ? sel.combine(sel.grow(s, w), s, 'subtract') : sel.border(s, w);
  if (!band) throw new UserError('The selection is too small for a line of that width.');
  doc.transact('Stroke selection', () => { coverCanvas(doc, layer); fillThroughMask(doc.editBitmap(layer), color, band, 1, -layer.x, -layer.y); doc.touch(layer.id); });
}
/** Paint bucket: fill the area of similar colour around a point. */
export function bucketFill(doc, x, y, color, opts = {}) {
  const { layer, kind } = editTarget(doc);
  if (kind !== 'bmp') { fillPixels(doc, color, opts.opacity ?? 1, 'Paint bucket'); return; }
  doc.transact('Paint bucket', () => {
    const src = wandSource(doc, opts.sampleAll);
    let m = sel.magicWand(src.bmp, x, y, opts.tolerance ?? 32, opts.contiguous !== false, opts.antialias !== false);
    if (doc.selection) m = sel.combine(m, doc.selection, 'intersect') || new Mask(doc.w, doc.h);
    coverCanvas(doc, layer);
    fillThroughMask(doc.editBitmap(layer), color, m, opts.opacity ?? 1, -layer.x, -layer.y);
    doc.touch(layer.id);
  });
}
/** Gradient from (x0, y0) to (x1, y1) in picture coordinates. opts: type, stops, opacity, reverse. */
export function gradientFill(doc, x0, y0, x1, y1, opts) {
  const { layer, kind } = editTarget(doc);
  doc.transact('Gradient', () => {
    if (kind === 'mask') {
      const m = doc.editMask(layer), tmp = maskToBitmap(m);
      drawGradient(tmp, x0 - layer.x, y0 - layer.y, x1 - layer.x, y1 - layer.y, { ...opts, mask: doc.selection, ox: layer.x, oy: layer.y });
      m.data.set(bitmapToMask(tmp).data);
    } else {
      coverCanvas(doc, layer);
      drawGradient(doc.editBitmap(layer), x0 - layer.x, y0 - layer.y, x1 - layer.x, y1 - layer.y, { ...opts, mask: doc.selection, ox: layer.x, oy: layer.y });
    }
    doc.touch(layer.id);
  });
}
/** Fill the selection from what surrounds it, so that what was there disappears ("content-aware" in spirit). */
export function healSelection(doc) {
  needSelection(doc);
  const { layer, kind } = editTarget(doc);
  if (kind !== 'bmp') throw new UserError('Healing works on a layer with pixels.');
  doc.transact('Fill from surroundings', () => {
    const b = doc.editBitmap(layer), s = selectionFor(doc, layer);
    if (!heal(b, s)) throw new UserError('The selection must leave some of the layer around it to take the fill from.');
    doc.touch(layer.id);
  });
}

// ---- adjustments and filters applied to pixels ---------------------------------------------------
/** Run fn(bitmap) -> bitmap on the active layer (or its mask), limited to the selection. */
function changePixels(doc, label, fn) {
  const { layer, kind } = editTarget(doc);
  doc.transact(label, () => {
    const s = selectionFor(doc, layer);
    if (kind === 'mask') {
      const m = doc.editMask(layer), before = maskToBitmap(m), after = fn(before.clone());
      if (s) mixInto(before, after, 1, s); else before.data.set(after.data);
      m.data.set(bitmapToMask(before).data);
    } else {
      const b = doc.editBitmap(layer), after = fn(s ? b.clone() : b);
      if (s) mixInto(b, after, 1, s); else if (after !== b) b.data.set(after.data);
    }
    doc.touch(layer.id);
  });
}
export function applyAdjustmentToLayer(doc, type, params) {
  const fn = compileAdjustment(type, params);
  changePixels(doc, ADJUSTMENTS[type].label, (b) => { fn(b.data); return b; });
}
export function applyFilterToLayer(doc, type, params) {
  if (!FILTERS[type]) throw new Error(`Unknown filter "${type}"`);
  changePixels(doc, FILTERS[type].label, (b) => applyFilter(type, params, b));
}
/** kind: contrast (one stretch for all channels) or tone (each channel by itself). */
export function autoAdjust(doc, kind = 'contrast') {
  changePixels(doc, kind === 'tone' ? 'Auto tone' : 'Auto contrast', (b) => {
    const luts = kind === 'tone' ? autoToneLuts(b) : autoContrastLuts(b);
    if (luts) applyLuts(luts, b.data);
    return b;
  });
}

// ---- the whole picture ---------------------------------------------------------------------------
function eachBuffer(doc, fn) { // fn(layer) replaces layer.bmp, layer.mask, layer.x, layer.y
  for (const layer of doc.layers) { fn(layer); doc.touch(layer.id); }
}
/** Crop the picture to a rectangle (which may also reach outside it, making the canvas bigger there). */
export function cropImage(doc, r, label = 'Crop') {
  r = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
  if (r.w < 1 || r.h < 1) throw new UserError('The crop area is empty.');
  doc.transact(label, () => {
    eachBuffer(doc, (layer) => {
      if (layer.kind === 'adjust') { if (layer.mask) layer.mask = cropMask(layer.mask, r.x, r.y, r.w, r.h, 255); return; }
      const lr = { x: layer.x, y: layer.y, w: layer.bmp.w, h: layer.bmp.h }, keep = intersect(lr, r);
      if (!keep) { layer.bmp = new Bitmap(1, 1); layer.mask = layer.mask ? new Mask(1, 1) : null; layer.x = 0; layer.y = 0; return; }
      layer.bmp = crop(layer.bmp, keep.x - lr.x, keep.y - lr.y, keep.w, keep.h);
      if (layer.mask) layer.mask = cropMask(layer.mask, keep.x - lr.x, keep.y - lr.y, keep.w, keep.h);
      if (layer.text) layer.text = { ...layer.text, padX: (layer.text.padX || 0) - (keep.x - lr.x), padY: (layer.text.padY || 0) - (keep.y - lr.y) };
      layer.x = keep.x - r.x; layer.y = keep.y - r.y;
    });
    doc.w = r.w; doc.h = r.h; doc.selection = null;
  });
}
export function cropToSelection(doc) {
  needSelection(doc);
  cropImage(doc, sel.selectionBounds(doc.selection));
}
/** Cut away the fully transparent edges of the picture. */
export function trimImage(doc) {
  const b = contentBounds(flatten(doc));
  if (!b) throw new UserError('The picture is completely transparent, so there is nothing to trim to.');
  if (b.w === doc.w && b.h === doc.h) throw new UserError('There are no transparent edges to trim.');
  cropImage(doc, b, 'Trim');
}
/** Change the size of the canvas without scaling. ax, ay say where the old picture sits: 0 = left or top, 0.5 = middle, 1 = right or bottom. */
export function canvasSize(doc, w, h, ax = 0.5, ay = 0.5) {
  w = Math.round(w); h = Math.round(h);
  if (!(w >= 1 && h >= 1 && w <= 16000 && h <= 16000)) throw new UserError('Width and height must be between 1 and 16,000 pixels.');
  cropImage(doc, { x: -Math.round((w - doc.w) * ax), y: -Math.round((h - doc.h) * ay), w, h }, 'Canvas size');
}
/** Scale the whole picture. */
export function resizeImage(doc, w, h, method = 'bicubic') {
  w = Math.round(w); h = Math.round(h);
  if (!(w >= 1 && h >= 1 && w <= 16000 && h <= 16000)) throw new UserError('Width and height must be between 1 and 16,000 pixels.');
  if (w * h > 268000000) throw new UserError('That is more pixels than this app can hold (the limit is about 268 million).');
  if (w === doc.w && h === doc.h) return;
  const fx = w / doc.w, fy = h / doc.h, soft = method === 'nearest' ? 'nearest' : 'bilinear'; // how masks and the selection are scaled
  doc.transact('Image size', () => {
    eachBuffer(doc, (layer) => {
      if (layer.kind === 'adjust') { if (layer.mask) layer.mask = resize(layer.mask, w, h, soft); return; }
      const nx = Math.round(layer.x * fx), ny = Math.round(layer.y * fy);
      const nw = Math.max(1, Math.round((layer.x + layer.bmp.w) * fx) - nx), nh = Math.max(1, Math.round((layer.y + layer.bmp.h) * fy) - ny);
      layer.bmp = resize(layer.bmp, nw, nh, method);
      if (layer.mask) layer.mask = resize(layer.mask, nw, nh, soft);
      if (layer.text) layer.text = { ...layer.text, size: Math.max(1, layer.text.size * Math.sqrt(fx * fy)), padX: (layer.text.padX || 0) * fx, padY: (layer.text.padY || 0) * fy };
      layer.x = nx; layer.y = ny;
    });
    doc.selection = doc.selection ? sel.normalize(resize(doc.selection, w, h, soft)) : null;
    doc.w = w; doc.h = h;
  });
}
/** Rotate the whole picture by quarter turns clockwise (1, 2 or 3). */
export function rotateImage(doc, turns) {
  turns = ((turns % 4) + 4) % 4;
  if (!turns) return;
  doc.transact(turns === 2 ? 'Rotate 180°' : turns === 1 ? 'Rotate 90° clockwise' : 'Rotate 90° anticlockwise', () => {
    const W = doc.w, H = doc.h;
    eachBuffer(doc, (layer) => {
      const bw = layer.bmp ? layer.bmp.w : layer.mask ? layer.mask.w : W, bh = layer.bmp ? layer.bmp.h : layer.mask ? layer.mask.h : H;
      if (layer.bmp) layer.bmp = rotate90(layer.bmp, turns);
      if (layer.mask) layer.mask = rotate90(layer.mask, turns);
      const { x, y } = layer;
      if (turns === 1) { layer.x = H - (y + bh); layer.y = x; } else if (turns === 2) { layer.x = W - (x + bw); layer.y = H - (y + bh); } else { layer.x = y; layer.y = W - (x + bw); }
      if (layer.kind === 'text') { layer.kind = 'raster'; layer.text = null; }
    });
    if (doc.selection) doc.selection = rotate90(doc.selection, turns);
    if (turns !== 2) { doc.w = H; doc.h = W; }
  });
}
export function flipImage(doc, horizontal = true) {
  doc.transact(horizontal ? 'Flip horizontally' : 'Flip vertically', () => {
    eachBuffer(doc, (layer) => {
      const bw = layer.bmp ? layer.bmp.w : layer.mask ? layer.mask.w : doc.w, bh = layer.bmp ? layer.bmp.h : layer.mask ? layer.mask.h : doc.h;
      if (layer.bmp) layer.bmp = horizontal ? flipH(layer.bmp) : flipV(layer.bmp);
      if (layer.mask) layer.mask = horizontal ? flipH(layer.mask) : flipV(layer.mask);
      if (horizontal) layer.x = doc.w - (layer.x + bw); else layer.y = doc.h - (layer.y + bh);
      if (layer.kind === 'text') { layer.kind = 'raster'; layer.text = null; }
    });
    if (doc.selection) doc.selection = horizontal ? flipH(doc.selection) : flipV(doc.selection);
  });
}

// ---- moving and transforming one layer ------------------------------------------------------------
export function moveLayerBy(doc, id, dx, dy, label = 'Move') {
  const layer = must(doc, id);
  if (layer.locked) throw new UserError(`The layer "${layer.name}" is locked.`, 'locked');
  if (!dx && !dy) return;
  if (layer.kind === 'adjust' && !layer.mask) throw new UserError('An adjustment layer covers the whole picture, so there is nothing to move.');
  doc.transact(label, () => {
    if (layer.kind === 'adjust') { // the mask of an adjustment layer always covers the picture: shift what is in it
      const m = new Mask(doc.w, doc.h); blit(m, layer.mask, Math.round(dx), Math.round(dy)); layer.mask = m;
    } else { layer.x += Math.round(dx); layer.y += Math.round(dy); }
    doc.touch(layer.id, layer.kind === 'adjust' ? null : { x: 0, y: 0, w: 0, h: 0 });
  });
}
/**
 * Transform the active layer with a matrix given in picture coordinates (scale, rotate, skew, move).
 * With a selection only the selected pixels are transformed (the selection moves with them).
 */
export function transformLayer(doc, m, { smooth = true, label = 'Transform' } = {}) {
  const layer = must(doc);
  if (layer.locked) throw new UserError(`The layer "${layer.name}" is locked.`, 'locked');
  if (!layer.bmp) throw new UserError('This layer has no pixels to transform.');
  doc.transact(label, () => {
    const toDoc = translate(layer.x, layer.y);
    if (doc.selection && layer.kind === 'raster') {
      const s = selectionFor(doc, layer), b = doc.editBitmap(layer);
      // lift the selected pixels out, transform them, and put them back on the layer
      const piece = b.clone();
      for (let i = 0; i < s.data.length; i++) piece.data[i * 4 + 3] = (piece.data[i * 4 + 3] * s.data[i]) / 255;
      eraseThroughMask(b, s);
      const mm = multiply(m, toDoc), bounds = transformedBounds(mm, piece.w, piece.h), moved = transform(piece, mm, bounds, { smooth });
      const r = union({ x: layer.x, y: layer.y, w: b.w, h: b.h }, bounds), nb = new Bitmap(r.w, r.h);
      blit(nb, b, layer.x - r.x, layer.y - r.y);
      compositeOver(nb, moved, bounds.x - r.x, bounds.y - r.y);
      if (layer.mask) { const nm = new Mask(r.w, r.h); blit(nm, layer.mask, layer.x - r.x, layer.y - r.y); layer.mask = nm; }
      layer.bmp = nb; layer.x = r.x; layer.y = r.y;
      const sb = transformedBounds(m, doc.w, doc.h), ts = transform(doc.selection, m, sb, { smooth });
      doc.selection = sel.normalize(blit(new Mask(doc.w, doc.h), ts, sb.x, sb.y));
    } else {
      const mm = multiply(m, toDoc), bounds = transformedBounds(mm, layer.bmp.w, layer.bmp.h);
      if (bounds.w * bounds.h > 400000000) throw new UserError('That would make the layer too large.');
      const mask = layer.mask ? transform(layer.mask, mm, bounds, { smooth }) : null;
      layer.bmp = transform(layer.bmp, mm, bounds, { smooth });
      layer.mask = mask; layer.x = bounds.x; layer.y = bounds.y;
      if (layer.kind === 'text') { layer.kind = 'raster'; layer.text = null; }
    }
    doc.touch(layer.id);
  });
}
/** Flip or rotate just the active layer, around its own middle. */
export function flipLayer(doc, horizontal = true) {
  const layer = must(doc);
  if (!layer.bmp) throw new UserError('This layer has no pixels to flip.');
  if (layer.locked) throw new UserError(`The layer "${layer.name}" is locked.`, 'locked');
  doc.transact(horizontal ? 'Flip layer horizontally' : 'Flip layer vertically', () => {
    layer.bmp = horizontal ? flipH(layer.bmp) : flipV(layer.bmp);
    if (layer.mask) layer.mask = horizontal ? flipH(layer.mask) : flipV(layer.mask);
    if (layer.kind === 'text') { layer.kind = 'raster'; layer.text = null; }
    doc.touch(layer.id);
  });
}
export function rotateLayer(doc, turns) {
  const layer = must(doc);
  if (!layer.bmp) throw new UserError('This layer has no pixels to rotate.');
  if (layer.locked) throw new UserError(`The layer "${layer.name}" is locked.`, 'locked');
  doc.transact('Rotate layer', () => {
    const cx = layer.x + layer.bmp.w / 2, cy = layer.y + layer.bmp.h / 2;
    layer.bmp = rotate90(layer.bmp, turns);
    if (layer.mask) layer.mask = rotate90(layer.mask, turns);
    layer.x = Math.round(cx - layer.bmp.w / 2); layer.y = Math.round(cy - layer.bmp.h / 2);
    if (layer.kind === 'text') { layer.kind = 'raster'; layer.text = null; }
    doc.touch(layer.id);
  });
}

// ---- strokes -------------------------------------------------------------------------------------------
/**
 * Start a brush-like stroke on the active layer. Opens a transaction; call finish() or cancel() on the
 * returned object when the mouse is released.
 * opts: tool (brush, eraser, clone, heal, spot-heal, dodge, burn, sponge, blur, sharpen, smudge) plus the
 * brush settings of paint.js. For clone and heal, opts.sourcePoint is the picture point that the first
 * point of the stroke copies from, and opts.sampleAll takes the source from all layers.
 */
export function beginStroke(doc, x, y, opts = {}) {
  const { layer, kind } = editTarget(doc);
  const tool = opts.tool || 'brush';
  const labels = { brush: 'Brush', eraser: 'Eraser', clone: 'Clone stamp', heal: 'Healing brush', 'spot-heal': 'Spot healing', dodge: 'Dodge', burn: 'Burn', sponge: 'Sponge', blur: 'Blur brush', sharpen: 'Sharpen brush', smudge: 'Smudge', pencil: 'Pencil' };
  if (kind === 'mask' && !['brush', 'eraser', 'pencil'].includes(tool)) throw new UserError('Only the brush, pencil, eraser, fill and gradient work on a mask. Click the layer\'s picture in the Layers panel to work on its pixels.');
  if ((tool === 'clone' || tool === 'heal') && !opts.sourcePoint) throw new UserError('First hold Alt (Option on a Mac) and click the place to copy from.');
  doc.begin(labels[tool] || 'Paint');
  try {
    let engine, target, before;
    const common = { ...opts, ox: layer.x, oy: layer.y, selection: doc.selection };
    if (kind === 'mask') {
      before = layer.mask; target = layer.mask = doc.own(before.cloneForEdit());
      const c = opts.color || [0, 0, 0];
      if (tool === 'pencil') { common.hardness = 1; common.aliased = true; }
      engine = new Stroke(target, before, { ...common, mode: 'paint', value: opts.value ?? Math.round(0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) });
    } else {
      if (['brush', 'pencil', 'clone', 'heal', 'spot-heal'].includes(tool)) coverCanvas(doc, layer);
      before = layer.bmp; target = layer.bmp = doc.own(before.cloneForEdit());
      common.ox = layer.x; common.oy = layer.y;
      if (tool === 'smudge') engine = new Smudge(target, common);
      else {
        let mode = { brush: 'paint', pencil: 'paint', eraser: 'erase', clone: 'clone', heal: 'clone', 'spot-heal': 'paint', dodge: 'dodge', burn: 'burn', sponge: 'sponge', blur: 'blur', sharpen: 'sharpen' }[tool] || 'paint';
        let source = null;
        if (tool === 'clone' || tool === 'heal') {
          // the source is read from a copy taken now, so the stroke never copies its own fresh paint
          const srcBmp = opts.sampleAll ? flatten(doc) : before, sx = opts.sampleAll ? 0 : layer.x, sy = opts.sampleAll ? 0 : layer.y;
          source = { bmp: srcBmp, dx: Math.round(opts.sourcePoint.x - x) + layer.x - sx, dy: Math.round(opts.sourcePoint.y - y) + layer.y - sy };
        }
        if (tool === 'pencil') { common.hardness = 1; common.aliased = true; }
        if (tool === 'spot-heal') { common.color = [255, 0, 255]; common.opacity = 1; common.flow = 1; common.hardness = Math.max(0.6, common.hardness ?? 0.6); }
        if (tool === 'heal') { common.opacity = 1; common.flow = 1; }
        engine = new Stroke(target, before, { ...common, mode, source });
      }
    }
    const touchRect = (r) => { if (r) doc.touch(layer.id, r); return r; };
    touchRect(engine.begin(x, y, opts.pressure ?? 1));
    return {
      layer, tool,
      to(nx, ny, pressure = 1) { return touchRect(engine.to(nx, ny, pressure)); },
      finish() {
        if (tool === 'heal' || tool === 'spot-heal') {
          // the stroke only marked the area: now put back the original and blend the patch in properly
          const area = engine.coverageMask();
          target.data.set(before.data);
          const src = tool === 'heal' ? { bmp: engine.o.source.bmp, dx: engine.o.source.dx, dy: engine.o.source.dy } : null;
          heal(target, area, src);
          doc.touch(layer.id);
        }
        return doc.commit();
      },
      cancel() { doc.rollback(); },
    };
  } catch (err) { doc.rollback(); throw err; }
}
/** Remove red eye around a point (radius in pixels). */
export function redEye(doc, x, y, radius = 30) {
  const { layer, kind } = editTarget(doc);
  if (kind !== 'bmp') throw new UserError('Red eye removal works on a layer with pixels.');
  doc.transact('Remove red eye', () => {
    const r = fixRedEye(doc.editBitmap(layer), x - layer.x, y - layer.y, radius, doc.selection, layer.x, layer.y);
    if (r) doc.touch(layer.id, r);
  });
}
