// Opening a PDF this app saved before: taking the editable layer off its pages and giving the
// items on it back as objects. See layer.js for what is stored and why.
import { PDFName, PDFRef, PDFRawStream, PDFNumber, PDFArray } from '../vendor/pdf-lib.esm.min.js';
import { load, save, viewGeom, checkObject } from './pdfops.js';
import { decodeImage, inflate } from './compress.js';
import { readLayer, takeLayer, hasLayerMark } from './layer.js';

const N = (s) => PDFName.of(s);
const MAX_SIDE = 16384, MAX_PIXELS = 80e6;

export const hasLayers = hasLayerMark;

/** The see-through part of a picture (its soft mask), as one byte per pixel with its size, or null when it cannot be read. */
async function alphaOf(ctx, ref) {
  const m = ctx.lookup(ref);
  if (!(m instanceof PDFRawStream)) return null;
  const d = m.dict;
  const num = (k) => d.lookupMaybe(N(k), PDFNumber)?.asNumber();
  const w = num('Width'), h = num('Height');
  if (!(w > 0 && h > 0) || w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS || num('BitsPerComponent') !== 8) return null;
  if (d.get(N('ColorSpace')) !== N('DeviceGray') || d.get(N('Filter')) !== N('FlateDecode') || d.has(N('DecodeParms'))) return null;
  const dec = d.get(N('Decode'));
  if (dec && !(dec instanceof PDFArray && dec.size() === 2 && dec.get(0) instanceof PDFNumber && dec.get(0).asNumber() === 0 && dec.get(1) instanceof PDFNumber && dec.get(1).asNumber() === 1)) return null;
  const raw = await inflate(m.contents);
  return raw.length >= w * h ? { data: raw, w, h } : null;
}

/** A soft mask brought to the size of its picture (Compress may have made the picture smaller than its mask). */
function fitAlpha(a, w, h) {
  if (a.w === w && a.h === h) return a.data;
  const px = new Uint8ClampedArray(a.w * a.h * 4);
  for (let i = 0, n = a.w * a.h; i < n; i++) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = a.data[i]; px[i * 4 + 3] = 255; }
  const from = new OffscreenCanvas(a.w, a.h);
  from.getContext('2d').putImageData(new ImageData(px, a.w, a.h), 0, 0);
  const to = new OffscreenCanvas(w, h);
  const c2 = to.getContext('2d');
  c2.imageSmoothingQuality = 'high';
  c2.drawImage(from, 0, 0, w, h);
  const got = c2.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h);
  for (let i = 0, n = w * h; i < n; i++) out[i] = got[i * 4];
  return out;
}

/** A picture the app stored in the file, back as a picture file the app can show and store again. */
async function assetFrom(ctx, id, ref) {
  const stream = ctx.lookup(ref);
  if (!(stream instanceof PDFRawStream)) throw new Error('a picture is not readable');
  const img = await decodeImage(stream, ctx);
  if (!img) throw new Error('a picture is of a kind that cannot be read back');
  try {
    const { width: w, height: h } = img;
    if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS) throw new Error('a picture is too large');
    const mask = stream.dict.get(N('SMask'));
    if (!mask && img.jpeg) return { id, bytes: img.jpeg, w, h };
    let alpha = null;
    if (mask) {
      const a = mask instanceof PDFRef ? await alphaOf(ctx, mask) : null;
      if (!a) throw new Error('a picture is of a kind that cannot be read back');
      alpha = fitAlpha(a, w, h);
    }
    const canvas = new OffscreenCanvas(w, h);
    const c2 = canvas.getContext('2d');
    c2.drawImage(img.source, 0, 0);
    if (alpha) {
      const px = c2.getImageData(0, 0, w, h);
      for (let i = 0, n = w * h; i < n; i++) px.data[i * 4 + 3] = alpha[i];
      c2.putImageData(px, 0, 0);
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return { id, bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
  } finally { img.source.close(); }
}

/**
 * Take the editable layers off the pages of a PDF. Returns null when there is nothing to take,
 * otherwise { bytes, objs, assets, pages }: the document without its layers (never encrypted),
 * the objects per page, the pictures they use, and how many pages gave something back.
 * `only`: a set of page indices to look at (used after pages were inserted from another file).
 */
export async function takeLayers(bytes, password = null, { only = null } = {}) {
  const doc = await load(bytes, password);
  const ctx = doc.context;
  const pages = doc.getPages();
  const objs = pages.map(() => []);
  const assets = new Map();
  let taken = 0;
  for (let i = 0; i < pages.length; i++) {
    if (only && !only.has(i)) continue;
    const page = pages[i];
    let info = null;
    try { info = readLayer(ctx, page.node, viewGeom(page)); } catch { info = null; }
    if (!info) continue;
    if (!info.valid) { console.warn(`Page ${i + 1}: what was added earlier stays part of the page (${info.why}).`); continue; }
    try {
      const list = info.items.map((it) => { checkObject(it.o); return structuredClone(it.o); });
      const need = new Map();
      for (const o of list) if (o.type === 'image' && !assets.has(o.asset)) need.set(o.asset, info.assets.get(o.asset));
      const got = [];
      for (const [id, ref] of need) got.push(await assetFrom(ctx, id, ref));
      for (const a of got) assets.set(a.id, a);
      if (info.state === 'drawn') takeLayer(ctx, page.node, info);
      objs[i] = list;
      taken++;
    } catch (err) {
      console.warn(`Page ${i + 1}: what was added earlier stays part of the page.`, err);
    }
  }
  if (!taken) return null;
  return { bytes: await save(doc), objs, assets: [...assets.values()], pages: taken };
}
