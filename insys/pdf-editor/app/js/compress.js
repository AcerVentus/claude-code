// Making a PDF smaller: re-encode large pictures, drop unused data, or (the
// strongest setting) turn every page into a picture.
import { PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFNumber, decodePDFRawStream } from '../vendor/pdf-lib.esm.min.js';
import { load, save, collectGarbage, replacePagesWithImages } from './pdfops.js';
import { openPdf, renderPage, canvasBytes } from './pdfjs.js';

export const LEVELS = {
  light: { label: 'Light', desc: 'Keeps pictures sharp. Smallest saving.', quality: 0.82, maxSide: 2600 },
  balanced: { label: 'Balanced', desc: 'Good for email and sharing. Pictures stay clear on screen.', quality: 0.62, maxSide: 1700 },
  strong: { label: 'Strong', desc: 'Much smaller pictures. Fine for reading, soft when zoomed in.', quality: 0.42, maxSide: 1100 },
  maximum: { label: 'Maximum (pages become pictures)', desc: 'Every page is turned into a picture. Smallest for scans, but text can no longer be selected or searched, and forms and links stop working.', quality: 0.5, dpi: 110 },
};

const N = (s) => PDFName.of(s);
const nameOf = (o) => (o instanceof PDFName ? o.asString().replace(/^\//, '') : null);

/** The stream's filters, in order, with their parameters. */
function filtersOf(dict, ctx) {
  let f = dict.get(N('Filter'));
  if (f instanceof PDFRef) f = ctx.lookup(f);
  let p = dict.get(N('DecodeParms'));
  if (p instanceof PDFRef) p = ctx.lookup(p);
  const names = f instanceof PDFArray ? Array.from({ length: f.size() }, (_, i) => nameOf(f.lookup(i))) : f ? [nameOf(f)] : [];
  const parms = p instanceof PDFArray ? Array.from({ length: p.size() }, (_, i) => p.lookup(i)) : [p];
  return names.map((name, i) => ({ name, parms: parms[i] instanceof PDFDict ? parms[i] : null }));
}
const TEXT_FILTERS = new Set(['ASCII85Decode', 'ASCIIHexDecode']);
const DATA_FILTERS = new Set(['FlateDecode', 'LZWDecode', 'RunLengthDecode', 'ASCII85Decode', 'ASCIIHexDecode']);

/** Undo the given (non-picture) filters with pdf-lib's own decoders. */
function unfilter(stream, filters, ctx) {
  if (!filters.length) return stream.contents;
  const dict = ctx.obj({});
  dict.set(N('Filter'), ctx.obj(filters.map((f) => f.name)));
  return decodePDFRawStream(PDFRawStream.of(dict, stream.contents)).decode();
}

/** Number of colour channels for the colour spaces we can safely re-encode, or 0. */
function channels(dict, ctx) {
  let cs = dict.get(N('ColorSpace'));
  if (cs instanceof PDFRef) cs = ctx.lookup(cs);
  const n = nameOf(cs);
  if (n === 'DeviceRGB' || n === 'CalRGB') return 3;
  if (n === 'DeviceGray' || n === 'CalGray') return 1;
  if (cs instanceof PDFArray && cs.size() >= 2) {
    const kind = nameOf(cs.lookup(0));
    if (kind === 'ICCBased') {
      const icc = cs.lookup(1);
      const cnt = icc && icc.dict && icc.dict.lookupMaybe(N('N'), PDFNumber);
      const v = cnt ? cnt.asNumber() : 0;
      return v === 3 || v === 1 ? v : 0;
    }
    if (kind === 'CalRGB') return 3;
    if (kind === 'CalGray') return 1;
  }
  return 0;
}

export async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Undo PNG row filters (PDF "Predictor" 10-15). */
function unpredict(data, columns, colors) {
  const bpp = colors, rowLen = columns * colors;
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  for (let r = 0; r < rows; r++) {
    const ft = data[r * (rowLen + 1)];
    const src = r * (rowLen + 1) + 1, dst = r * rowLen, prev = dst - rowLen;
    for (let i = 0; i < rowLen; i++) {
      const raw = data[src + i];
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = r > 0 ? out[prev + i] : 0;
      const c = r > 0 && i >= bpp ? out[prev + i - bpp] : 0;
      let v;
      if (ft === 0) v = raw;
      else if (ft === 1) v = raw + a;
      else if (ft === 2) v = raw + b;
      else if (ft === 3) v = raw + ((a + b) >> 1);
      else { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      out[dst + i] = v & 255;
    }
  }
  return out;
}

/** A picture stored in a PDF, as a bitmap, when it is of a kind that can be read safely; otherwise null. */
export async function decodeImage(stream, ctx) {
  const dict = stream.dict;
  const width = dict.lookupMaybe(N('Width'), PDFNumber)?.asNumber();
  const height = dict.lookupMaybe(N('Height'), PDFNumber)?.asNumber();
  const bpc = dict.lookupMaybe(N('BitsPerComponent'), PDFNumber)?.asNumber();
  if (!width || !height || bpc !== 8) return null;
  if (dict.has(N('Decode')) || dict.has(N('Mask'))) return null;
  const ch = channels(dict, ctx);
  if (!ch) return null;
  const filters = filtersOf(dict, ctx);
  if (filters.some((f) => !f.name)) return null;
  const last = filters[filters.length - 1];
  if (last && last.name === 'DCTDecode') {
    const pre = filters.slice(0, -1);
    if (!pre.every((f) => TEXT_FILTERS.has(f.name))) return null;
    const jpeg = unfilter(stream, pre, ctx);
    const bmp = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }));
    if (bmp.width !== width || bmp.height !== height) { bmp.close(); return null; }
    return { source: bmp, width, height, lossy: true, jpeg };
  }
  if (filters.every((f) => DATA_FILTERS.has(f.name))) {
    let predictor = 1;
    for (const f of filters) {
      if (!f.parms) continue;
      const pr = f.parms.lookupMaybe(N('Predictor'), PDFNumber)?.asNumber() ?? 1;
      if (pr === 1) continue;
      const colors = f.parms.lookupMaybe(N('Colors'), PDFNumber)?.asNumber() ?? 1;
      const columns = f.parms.lookupMaybe(N('Columns'), PDFNumber)?.asNumber() ?? 1;
      const pb = f.parms.lookupMaybe(N('BitsPerComponent'), PDFNumber)?.asNumber() ?? 8;
      if (pr < 10 || predictor !== 1 || colors !== ch || columns !== width || pb !== 8) return null;
      predictor = pr;
    }
    let raw = filters.length === 1 && filters[0].name === 'FlateDecode' ? await inflate(stream.contents) : unfilter(stream, filters, ctx);
    if (predictor >= 10) raw = unpredict(raw, width, ch);
    if (raw.length < width * height * ch) return null;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, j = 0, n = width * height; i < n; i++, j += 4) {
      if (ch === 3) { rgba[j] = raw[i * 3]; rgba[j + 1] = raw[i * 3 + 1]; rgba[j + 2] = raw[i * 3 + 2]; } else { rgba[j] = rgba[j + 1] = rgba[j + 2] = raw[i]; }
      rgba[j + 3] = 255;
    }
    const bmp = await createImageBitmap(new ImageData(rgba, width, height));
    return { source: bmp, width, height, lossy: false };
  }
  return null;
}

/** Re-encode the pictures inside a PDF. Returns { bytes, images, changed }. */
export async function compressImages(bytes, password, levelName, onProgress = () => {}) {
  const level = LEVELS[levelName] || LEVELS.balanced;
  const doc = await load(bytes, password);
  const ctx = doc.context;
  const all = [...ctx.enumerateIndirectObjects()];
  const isImage = (o) => o instanceof PDFRawStream && nameOf(o.dict.get(N('Subtype'))) === 'Image';
  // Pictures used as transparency masks must stay exact.
  const masks = new Set();
  for (const [, o] of all) {
    if (!isImage(o)) continue;
    for (const k of ['SMask', 'Mask']) { const m = o.dict.get(N(k)); if (m instanceof PDFRef) masks.add(m.objectNumber); }
  }
  const targets = all.filter(([ref, o]) => isImage(o) && !masks.has(ref.objectNumber) && o.dict.get(N('ImageMask'))?.toString() !== 'true' && o.contents.length > 12000);
  let changed = 0, done = 0;
  for (const [ref, stream] of targets) {
    onProgress(`Compressing pictures… ${++done} of ${targets.length}`);
    let img = null;
    try { img = await decodeImage(stream, ctx); } catch { img = null; }
    if (!img) continue;
    try {
      const k = Math.min(1, level.maxSide / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * k)), hgt = Math.max(1, Math.round(img.height * k));
      const canvas = new OffscreenCanvas(w, hgt);
      const c2 = canvas.getContext('2d', { alpha: false });
      c2.fillStyle = '#ffffff';
      c2.fillRect(0, 0, w, hgt);
      c2.imageSmoothingQuality = 'high';
      c2.drawImage(img.source, 0, 0, w, hgt);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: level.quality });
      const jpg = new Uint8Array(await blob.arrayBuffer());
      // Only keep the new picture when it is clearly smaller.
      if (jpg.length < stream.contents.length * 0.9) {
        const dict = ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: w, Height: hgt, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' });
        for (const keep of ['SMask', 'Interpolate', 'OC', 'StructParent']) { const v = stream.dict.get(N(keep)); if (v) dict.set(N(keep), v); }
        ctx.assign(ref, PDFRawStream.of(dict, jpg));
        changed++;
      }
    } finally { img.source.close(); }
  }
  for (const page of doc.getPages()) page.node.delete(N('Thumb'));
  collectGarbage(doc);
  return { bytes: await save(doc), images: targets.length, changed };
}

/** Turn pages into pictures of themselves. `draw(ctx, index, scale)` may paint on top first (used by Redact). */
export async function rasterisePages(bytes, password, indices, { dpi = 150, quality = 0.8, type = 'image/jpeg', draw = null, onProgress = () => {} } = {}) {
  const { pdf } = await openPdf(bytes, { password });
  const images = [];
  try {
    let n = 0;
    for (const index of indices) {
      onProgress(`Converting pages to pictures… ${++n} of ${indices.length}`);
      const scale = dpi / 72;
      const canvas = await renderPage(pdf, index + 1, scale, { forms: false });
      if (draw) draw(canvas.getContext('2d'), index, scale);
      images.push({ index, bytes: await canvasBytes(canvas, type, quality) });
      canvas.width = canvas.height = 0;
    }
  } finally { await pdf.loadingTask.destroy(); }
  const doc = await load(bytes, password);
  await replacePagesWithImages(doc, images);
  collectGarbage(doc);
  return save(doc);
}
