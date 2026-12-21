// Photoshop files (.psd), read and written with the ag-psd library.
// What carries over both ways: layers with their names, positions, opacity,
// blend modes, visibility and masks. Text arrives as pixels. Photoshop's own
// adjustment layers, effects and smart objects are not understood here.
import { Doc, makeLayer, UserError } from './document.js';
import { Bitmap, Mask } from './pixels.js';
import { flatten, drawLayer } from './render.js';
import { hasEffects, effectsPad } from './effects.js';

const TO_PSD = { normal: 'normal', darken: 'darken', multiply: 'multiply', 'color-burn': 'color burn', lighten: 'lighten', screen: 'screen', 'color-dodge': 'color dodge', overlay: 'overlay', 'soft-light': 'soft light', 'hard-light': 'hard light', difference: 'difference', exclusion: 'exclusion', hue: 'hue', saturation: 'saturation', color: 'color', luminosity: 'luminosity' };
const FROM_PSD = Object.fromEntries(Object.entries(TO_PSD).map(([k, v]) => [v, k]));

export const isPsd = (bytes) => bytes.length > 4 && bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53; // "8BPS"

const prepared = new WeakSet();
/** The library only needs plain pixel arrays from us, never a canvas: tell it so once. */
function prepare(lib) {
  if (prepared.has(lib)) return lib;
  lib.initializeCanvas(() => { throw new Error('no canvas is used'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }));
  prepared.add(lib);
  return lib;
}

/**
 * Read a PSD. `lib` is the ag-psd library. Returns { doc, notes } where notes is a list of
 * sentences about what could not be carried over.
 */
export function readPsdDocument(bytes, lib) {
  let psd;
  try { psd = prepare(lib).readPsd(bytes, { skipThumbnail: true, useImageData: true, logMissingFeatures: false }); }
  catch (err) {
    const msg = String((err && err.message) || err);
    if (/color mode|bit depth|bits per channel|Bit depth/i.test(msg)) throw new UserError('This Photoshop file uses a colour mode or bit depth that cannot be opened here. In Photoshop, change it to RGB colour, 8 bits per channel, and save it again.');
    throw new UserError(`This Photoshop file could not be read (${msg}).`);
  }
  const w = psd.width, h = psd.height;
  if (!(w >= 1 && h >= 1 && w <= 16000 && h <= 16000)) throw new UserError('This Photoshop file has a size that cannot be opened here.');
  const doc = new Doc(w, h), notes = [];
  let skippedAdjust = 0, otherBlend = 0, effects = 0, groups = 0, text = 0;
  const walk = (children, hidden, opacity) => {
    for (const c of children || []) {
      if (c.children) { groups++; walk(c.children, hidden || !!c.hidden, opacity * (c.opacity ?? 1)); continue; }
      if (c.adjustment) { skippedAdjust++; continue; }
      const lw = (c.right ?? 0) - (c.left ?? 0), lh = (c.bottom ?? 0) - (c.top ?? 0), img = c.imageData;
      let bmp;
      if (img && lw > 0 && lh > 0 && img.data && img.data.length === lw * lh * 4) bmp = new Bitmap(lw, lh, new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length).slice());
      else bmp = new Bitmap(1, 1);
      const layer = makeLayer({ id: doc.newId(), name: String(c.name || 'Layer').slice(0, 200), bmp, x: c.left || 0, y: c.top || 0, visible: !(hidden || c.hidden), opacity: Math.max(0, Math.min(1, (c.opacity ?? 1) * opacity)), blend: FROM_PSD[c.blendMode] || 'normal', locked: false });
      if (c.blendMode && !FROM_PSD[c.blendMode] && c.blendMode !== 'pass through') otherBlend++;
      if (c.effects && !c.effects.disabled) effects++;
      if (c.text) text++;
      const m = c.mask;
      if (m && m.imageData && m.imageData.data) {
        const mw = (m.right ?? 0) - (m.left ?? 0), mh = (m.bottom ?? 0) - (m.top ?? 0), mask = new Mask(bmp.w, bmp.h).fill(m.defaultColor ?? 0);
        if (mw > 0 && mh > 0 && m.imageData.data.length === mw * mh * 4) {
          const dx = (m.left || 0) - layer.x, dy = (m.top || 0) - layer.y;
          for (let y = Math.max(0, dy); y < Math.min(bmp.h, dy + mh); y++) for (let x = Math.max(0, dx); x < Math.min(bmp.w, dx + mw); x++) mask.data[y * bmp.w + x] = m.imageData.data[((y - dy) * mw + (x - dx)) * 4];
        }
        layer.mask = mask; layer.maskOn = !m.disabled;
      }
      doc.layers.push(layer);
    }
  };
  walk(psd.children, false, 1);
  if (!doc.layers.length) { // a flat file: only the finished picture is in it
    const img = psd.imageData;
    if (!img || !img.data || img.data.length !== w * h * 4) throw new UserError('This Photoshop file has no picture in it that can be read.');
    doc.layers.push(makeLayer({ id: doc.newId(), name: 'Background', bmp: new Bitmap(w, h, new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.length).slice()) }));
  }
  doc.activeId = doc.layers[doc.layers.length - 1].id;
  if (skippedAdjust) notes.push(`${skippedAdjust} Photoshop adjustment ${skippedAdjust === 1 ? 'layer was' : 'layers were'} left out.`);
  if (effects) notes.push(`Layer effects on ${effects} ${effects === 1 ? 'layer' : 'layers'} are not shown.`);
  if (otherBlend) notes.push(`${otherBlend} ${otherBlend === 1 ? 'layer uses' : 'layers use'} a blend mode this app does not have and ${otherBlend === 1 ? 'is' : 'are'} shown as Normal.`);
  if (text) notes.push(`Text ${text === 1 ? 'layer' : 'layers'} arrived as pixels.`);
  if (groups) notes.push('Layer groups were opened up into a plain list of layers.');
  return { doc, notes };
}

const imageData = (bmp) => ({ width: bmp.w, height: bmp.h, data: bmp.data });

/** Write a PSD. Returns { bytes, notes }. */
export function writePsdDocument(doc, lib) {
  const notes = [], children = [];
  let adjust = 0, baked = 0, text = 0;
  for (const l of doc.layers) {
    if (l.kind === 'adjust') { adjust++; continue; }
    if (l.kind === 'text') text++;
    let bmp = l.bmp, x = l.x, y = l.y, mask = l.mask;
    if (hasEffects(l)) { // draw the effects into the layer's pixels
      const pad = effectsPad(l.fx), r = { x: l.x - pad, y: l.y - pad, w: bmp.w + pad * 2, h: bmp.h + pad * 2 }, out = new Bitmap(r.w, r.h);
      drawLayer(out, { ...l, opacity: 1, blend: 'normal' }, r);
      bmp = out; x = r.x; y = r.y; mask = null; baked++;
    }
    const child = { name: l.name, left: x, top: y, right: x + bmp.w, bottom: y + bmp.h, opacity: l.opacity, blendMode: TO_PSD[l.blend] || 'normal', hidden: !l.visible, imageData: imageData(bmp) };
    if (mask) {
      const md = new Uint8ClampedArray(mask.w * mask.h * 4);
      for (let i = 0; i < mask.data.length; i++) { md[i * 4] = md[i * 4 + 1] = md[i * 4 + 2] = mask.data[i]; md[i * 4 + 3] = 255; }
      child.mask = { left: x, top: y, right: x + mask.w, bottom: y + mask.h, defaultColor: 0, disabled: !l.maskOn, imageData: { width: mask.w, height: mask.h, data: md } };
    }
    children.push(child);
  }
  if (!children.length) throw new UserError('There is no layer with pixels to save as a Photoshop file.');
  const psd = { width: doc.w, height: doc.h, children, imageData: imageData(flatten(doc)) };
  let buffer;
  try { buffer = prepare(lib).writePsd(psd, { generateThumbnail: false, noBackground: true }); } catch (err) { throw new UserError(`The Photoshop file could not be written (${String((err && err.message) || err)}).`); }
  if (adjust) notes.push(`${adjust} adjustment ${adjust === 1 ? 'layer is' : 'layers are'} not in the Photoshop file (Photoshop would not understand ${adjust === 1 ? 'it' : 'them'}). Merge ${adjust === 1 ? 'it' : 'them'} down first to keep the look.`);
  if (baked) notes.push('Layer effects were drawn into the pixels of their layers.');
  if (text) notes.push('Text was saved as pixels.');
  return { bytes: new Uint8Array(buffer), notes };
}
