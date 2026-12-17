// The app's own file: an InSys Photo project (.insysphoto). It keeps
// everything that a flat picture cannot: layers, masks, editable text,
// adjustment layers, effects and the selection.
//
// The file is an ordinary zip archive:
//   manifest.json      the list of layers and their settings
//   layers/3.png       one PNG per layer (and layers/3-mask.png for its mask)
//   selection.png      the selection, when there is one
//   preview.png        the finished picture, for other programs to show
import { zipSync, unzipSync, strToU8, strFromU8 } from '../../vendor/fflate.js';
import { Doc, makeLayer, UserError } from './document.js';
import { Mask, resize } from './pixels.js';
import { encodePng, decodePng } from './png.js';
import { isBlendMode } from './blend.js';
import { ADJUSTMENTS, defaultParams } from './adjust.js';
import { flatten } from './render.js';

export const PROJECT_EXT = 'insysphoto';
const FORMAT = 1;
export const isProject = (bytes) => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5);

export function saveProject(doc) {
  const files = {}, store = (name, bytes) => { files[name] = [bytes, { level: 0 }]; }; // PNG is compressed already
  const layers = doc.layers.map((l) => {
    const entry = { id: l.id, name: l.name, kind: l.kind, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, x: l.x, y: l.y, maskOn: l.maskOn, text: l.text, adjust: l.adjust, fx: l.fx, bitmap: null, mask: null };
    if (l.bmp) { entry.bitmap = `layers/${l.id}.png`; store(entry.bitmap, encodePng(l.bmp)); }
    if (l.mask) { entry.mask = `layers/${l.id}-mask.png`; store(entry.mask, encodePng(l.mask)); }
    return entry;
  });
  const manifest = { app: 'InSys Photo', format: FORMAT, width: doc.w, height: doc.h, activeId: doc.activeId, layers, selection: null };
  if (doc.selection) { manifest.selection = 'selection.png'; store('selection.png', encodePng(doc.selection)); }
  let preview = flatten(doc);
  const k = Math.min(1, 1024 / Math.max(doc.w, doc.h));
  if (k < 1) preview = resize(preview, Math.max(1, Math.round(doc.w * k)), Math.max(1, Math.round(doc.h * k)), 'bilinear');
  store('preview.png', encodePng(preview));
  files['manifest.json'] = [strToU8(JSON.stringify(manifest, null, 1)), { level: 6 }];
  return zipSync(files);
}

const num = (v, lo, hi, def) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : def);

export function loadProject(bytes) {
  let files;
  try { files = unzipSync(bytes); } catch { throw new UserError('This file is not an InSys Photo project, or it is damaged.'); }
  if (!files['manifest.json']) throw new UserError('This file is not an InSys Photo project (its list of layers is missing).');
  let m;
  try { m = JSON.parse(strFromU8(files['manifest.json'])); } catch { throw new UserError('This project is damaged (its list of layers cannot be read).'); }
  if (m.app !== 'InSys Photo' || !Array.isArray(m.layers)) throw new UserError('This file is not an InSys Photo project.');
  if (m.format > FORMAT) throw new UserError('This project was saved by a newer version of InSys Photo. Update the app to open it.');
  const w = Math.round(m.width), h = Math.round(m.height);
  if (!(w >= 1 && h >= 1 && w <= 16000 && h <= 16000)) throw new UserError('This project has an impossible size.');
  const doc = new Doc(w, h);
  const need = (name) => { const f = files[name]; if (!f) throw new UserError(`This project is damaged: "${name}" is missing from it.`); return f; };
  const safe = (name) => typeof name === 'string' && /^[\w./-]+$/.test(name) && !name.includes('..');
  for (const e of m.layers) {
    const kind = ['raster', 'text', 'adjust'].includes(e.kind) ? e.kind : 'raster';
    const layer = makeLayer({
      id: Number.isInteger(e.id) && e.id > 0 && !doc.layer(e.id) ? e.id : 0, name: String(e.name ?? 'Layer').slice(0, 200), kind,
      visible: e.visible !== false, opacity: num(e.opacity, 0, 1, 1), blend: isBlendMode(e.blend) ? e.blend : 'normal', locked: !!e.locked,
      x: Math.round(num(e.x, -100000, 100000, 0)), y: Math.round(num(e.y, -100000, 100000, 0)), maskOn: e.maskOn !== false,
    });
    if (kind === 'adjust') {
      if (!e.adjust || !ADJUSTMENTS[e.adjust.type]) continue; // an adjustment this version does not know: leave it out
      layer.adjust = { type: e.adjust.type, params: { ...defaultParams(e.adjust.type), ...(e.adjust.params || {}) } };
      layer.x = 0; layer.y = 0;
    } else {
      if (!safe(e.bitmap)) throw new UserError('This project is damaged (a layer has no picture).');
      layer.bmp = decodePng(need(e.bitmap));
      if (kind === 'text') { if (e.text && typeof e.text.text === 'string') layer.text = e.text; else layer.kind = 'raster'; }
      if (e.fx && typeof e.fx === 'object') layer.fx = e.fx;
    }
    if (e.mask && safe(e.mask)) {
      const mask = decodePng(need(e.mask), { asMask: true });
      const mw = layer.bmp ? layer.bmp.w : w, mh = layer.bmp ? layer.bmp.h : h;
      if (mask.w === mw && mask.h === mh) layer.mask = mask;
    }
    doc.layers.push(layer);
  }
  for (const l of doc.layers) { if (!l.id) l.id = Math.max(0, ...doc.layers.map((x) => x.id)) + 1; }
  if (!doc.layers.length) throw new UserError('This project has no layers.');
  doc.nextId = Math.max(...doc.layers.map((l) => l.id)) + 1;
  doc.activeId = doc.layer(m.activeId) ? m.activeId : doc.layers[doc.layers.length - 1].id;
  doc.maskEdit = doc.active.kind === 'adjust' && !!doc.active.mask;
  if (m.selection && files[m.selection]) {
    const s = decodePng(files[m.selection], { asMask: true });
    if (s.w === w && s.h === h && s.data.some((v) => v)) doc.selection = s;
  }
  return doc;
}
export { Mask };
