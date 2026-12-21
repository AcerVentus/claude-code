// Making a PDF smaller: re-encode large pictures, drop unused data, or (the
// strongest setting) turn every page into a picture.
import { PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFNumber, decodePDFRawStream } from '../vendor/pdf-lib.esm.min.js';
import { load, save, collectGarbage, replacePagesWithImages } from './pdfops.js';
import { openPdf, renderPage, canvasBytes } from './pdfjs.js';
import { pictureSizes, keepScale } from './placement.js';

/**
 * What Compress can be told: `quality` of the pictures (0.1 to 0.95), `dpi` (dots per inch the
 * pictures keep where they are shown; 0 leaves their size alone), `grey` (colour pictures become
 * grey) and `pages` (every page becomes one picture, at `dpi`).
 */
export const LEVELS = {
  light: { label: 'Light', desc: 'Pictures stay sharp enough to print.', quality: 0.82, dpi: 220 },
  balanced: { label: 'Balanced', desc: 'For email and sharing. Clear on screen.', quality: 0.62, dpi: 150 },
  strong: { label: 'Strong', desc: 'Fine for reading, soft when zoomed in.', quality: 0.42, dpi: 96 },
  maximum: { label: 'Maximum', desc: 'Pages become pictures. Smallest for scans.', quality: 0.5, dpi: 110, pages: true },
};
export const DPI_STEPS = [600, 400, 300, 250, 220, 200, 175, 150, 125, 110, 96, 72, 50];

/** Settings in a known shape, whatever was passed: a level's name, or the values themselves. */
export function settingsOf(v) {
  const from = typeof v === 'string' ? LEVELS[v] || LEVELS.balanced : v || LEVELS.balanced;
  const pages = !!from.pages;
  const q = Number(from.quality);
  let dpi = Math.round(Number(from.dpi));
  if (!Number.isFinite(dpi) || dpi < 0) dpi = 150;
  if (dpi) dpi = Math.min(600, Math.max(pages ? 36 : 20, dpi));
  else if (pages) dpi = 110;
  return { pages, grey: !!from.grey, dpi, quality: Math.min(0.95, Math.max(0.1, Number.isFinite(q) ? Math.round(q * 100) / 100 : 0.62)) };
}
export const keyOf = (s) => `${s.pages ? 'pages' : 'pictures'}:${Math.round(s.quality * 100)}:${s.dpi}:${s.grey ? 'grey' : 'colour'}`;
/** The name of the level with exactly these settings, or 'custom'. */
export function levelOf(v) {
  const key = keyOf(settingsOf(v));
  return Object.keys(LEVELS).find((name) => keyOf(settingsOf(name)) === key) || 'custom';
}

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

const isImage = (o) => o instanceof PDFRawStream && nameOf(o.dict.get(N('Subtype'))) === 'Image';

/**
 * One document being compressed. The work for a choice of settings is done once and kept, so
 * the size shown before the user decides and the document they then get are the same thing.
 */
export class Compressor {
  constructor(bytes, password = null) {
    this.bytes = bytes;
    this.password = password;
    this.kept = new Map(); // picture or page + settings -> its new bytes (or null: not worth it)
    this.keptBytes = 0;
    this.done = null;
    this.flight = null;
    this.ready = null;
    this.pdf = null;
    this.closed = false;
  }

  /** The pictures worth looking at, and how large each one is shown. Read once. */
  prepare() {
    if (!this.ready) {
      this.ready = (async () => {
        const doc = await load(this.bytes, this.password);
        const ctx = doc.context;
        const all = [...ctx.enumerateIndirectObjects()];
        // Pictures used as transparency masks must stay exact.
        const masks = new Set();
        for (const [, o] of all) {
          if (!isImage(o)) continue;
          for (const k of ['SMask', 'Mask']) { const m = o.dict.get(N(k)); if (m instanceof PDFRef) masks.add(m.objectNumber); }
        }
        const targets = all
          .filter(([ref, o]) => isImage(o) && !masks.has(ref.objectNumber) && o.dict.get(N('ImageMask'))?.toString() !== 'true' && o.contents.length > 12000)
          .map(([ref, stream]) => ({
            ref, stream, length: stream.contents.length,
            width: stream.dict.lookupMaybe(N('Width'), PDFNumber)?.asNumber() || 0,
            height: stream.dict.lookupMaybe(N('Height'), PDFNumber)?.asNumber() || 0,
          }));
        let placed;
        try { placed = pictureSizes(doc); } catch (err) { console.warn('Picture sizes on the page could not be read; assuming full pages.', err); placed = { sizes: new Map(), unsure: new Set(), pageSide: 842 }; }
        return { doc, ctx, targets, placed, pages: doc.getPageCount() };
      })();
    }
    return this.ready;
  }

  keep(key, value) {
    if (this.keptBytes > 300e6) { this.kept.clear(); this.keptBytes = 0; }
    this.kept.set(key, value);
    this.keptBytes += value ? value.bytes.length : 0;
  }

  /** The size a picture is given under these settings. */
  static sizeFor(target, placed, s) {
    const k = keepScale(placed, target.ref.tag, target.width, target.height, s.dpi);
    const floor = (v) => Math.max(Math.min(v, 16), Math.round(v * k));
    return { w: floor(target.width), h: floor(target.height) };
  }

  /** One picture under these settings: { bytes, w, h }, or null when it is better left as it is. */
  async picture(info, target, s) {
    if (!target.width || !target.height) return null;
    const { w, h } = Compressor.sizeFor(target, info.placed, s);
    const key = `${target.ref.tag}:${w}x${h}:${Math.round(s.quality * 100)}:${s.grey ? 1 : 0}`;
    if (this.kept.has(key)) return this.kept.get(key);
    let img = null;
    try { img = await decodeImage(target.stream, info.ctx); } catch { img = null; }
    let out = null;
    if (img) {
      try {
        const canvas = new OffscreenCanvas(w, h);
        const c2 = canvas.getContext('2d', { alpha: false });
        c2.fillStyle = '#ffffff';
        c2.fillRect(0, 0, w, h);
        c2.imageSmoothingQuality = 'high';
        if (s.grey) c2.filter = 'grayscale(1)';
        c2.drawImage(img.source, 0, 0, w, h);
        const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: s.quality });
        const jpg = new Uint8Array(await blob.arrayBuffer());
        // Only keep the new picture when it is clearly smaller.
        if (jpg.length < target.length * 0.9) out = { bytes: jpg, w, h };
      } catch { out = null; } finally { img.source.close(); }
    }
    this.keep(key, out);
    return out;
  }

  /** One page as a picture under these settings. */
  async page(index, s) {
    const key = `page${index}:${s.dpi}:${Math.round(s.quality * 100)}:${s.grey ? 1 : 0}`;
    if (this.kept.has(key)) return this.kept.get(key);
    if (!this.pdf) this.pdf = openPdf(this.bytes, { password: this.password }).then((r) => r.pdf);
    const pdf = await this.pdf;
    let canvas = await renderPage(pdf, index + 1, s.dpi / 72, { forms: false });
    if (s.grey) {
      const g = document.createElement('canvas');
      g.width = canvas.width; g.height = canvas.height;
      const c2 = g.getContext('2d', { alpha: false });
      c2.filter = 'grayscale(1)';
      c2.drawImage(canvas, 0, 0);
      canvas.width = canvas.height = 0;
      canvas = g;
    }
    const out = { bytes: await canvasBytes(canvas, 'image/jpeg', s.quality) };
    canvas.width = canvas.height = 0;
    this.keep(key, out);
    return out;
  }

  /**
   * The compressed document for these settings: { bytes, before, images, changed }, or null
   * when `alive()` said to stop. `onProgress({ text, done, total, expected })` reports as it
   * goes; `expected` is the size the result is heading for, a guess until the work is done.
   * Asking again for settings that are done, or under way, does not do the work twice.
   */
  result(settings, { onProgress = () => {}, alive = () => true } = {}) {
    const s = settingsOf(settings);
    const key = keyOf(s);
    if (this.done && this.done.key === key) return Promise.resolve(this.done.res);
    if (this.flight && this.flight.key === key) { this.flight.watchers.push({ onProgress, alive }); return this.flight.promise; }
    const flight = { key, watchers: [{ onProgress, alive }] };
    const tell = (p) => { for (const w of flight.watchers) { try { w.onProgress(p); } catch (err) { console.error(err); } } };
    const wanted = () => !this.closed && flight.watchers.some((w) => w.alive());
    flight.promise = this.work(s, tell, wanted)
      .then((res) => { if (res && !this.closed) this.done = { key, res }; return res; })
      .finally(() => { if (this.flight === flight) this.flight = null; });
    this.flight = flight;
    return flight.promise;
  }

  async work(s, tell, wanted) {
    const before = this.bytes.length;
    const info = await this.prepare();
    if (s.pages) {
      const images = [];
      let sum = 0;
      for (let i = 0; i < info.pages; i++) {
        if (!wanted()) return null;
        const im = await this.page(i, s);
        images.push({ index: i, bytes: im.bytes });
        sum += im.bytes.length;
        tell({ text: `Converting pages to pictures… ${i + 1} of ${info.pages}`, done: i + 1, total: info.pages, expected: Math.round((sum / (i + 1) + 400) * info.pages + 1500) });
      }
      if (!wanted()) return null;
      const doc = await load(this.bytes, this.password);
      await replacePagesWithImages(doc, images);
      collectGarbage(doc);
      return { bytes: await save(doc), before, images: info.pages, changed: info.pages };
    }
    const total = info.targets.reduce((sum, t) => sum + t.length, 0);
    const chosen = [];
    let seen = 0, saved = 0, n = 0;
    for (const t of info.targets) {
      if (!wanted()) return null;
      const out = await this.picture(info, t, s);
      seen += t.length;
      if (out) { saved += t.length - out.bytes.length; chosen.push([t, out]); }
      // what is left is expected to shrink as much as what has been done
      tell({ text: `Compressing pictures… ${++n} of ${info.targets.length}`, done: n, total: info.targets.length, expected: Math.round(before - saved - (total - seen) * (saved / seen)) });
    }
    if (!wanted()) return null;
    const doc = await load(this.bytes, this.password);
    const ctx = doc.context;
    for (const [t, out] of chosen) {
      const old = ctx.lookup(t.ref);
      if (!isImage(old)) continue;
      const dict = ctx.obj({ Type: 'XObject', Subtype: 'Image', Width: out.w, Height: out.h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' });
      for (const keep of ['SMask', 'Interpolate', 'OC', 'StructParent']) { const v = old.dict.get(N(keep)); if (v) dict.set(N(keep), v); }
      ctx.assign(t.ref, PDFRawStream.of(dict, out.bytes));
    }
    for (const page of doc.getPages()) page.node.delete(N('Thumb'));
    collectGarbage(doc);
    return { bytes: await save(doc), before, images: info.targets.length, changed: chosen.length };
  }

  /** Let go of everything held for this document. */
  close() {
    this.closed = true;
    this.kept.clear();
    this.keptBytes = 0;
    this.done = null;
    if (this.pdf) this.pdf.then((pdf) => pdf.loadingTask.destroy()).catch(() => {});
    this.pdf = null;
    this.ready = null;
  }
}

/** Re-encode the pictures inside a PDF. `level` is a level's name or settings. Returns { bytes, images, changed }. */
export async function compressImages(bytes, password, level, onProgress = () => {}) {
  const job = new Compressor(bytes, password);
  try { return await job.result({ ...settingsOf(level), pages: false }, { onProgress: (p) => onProgress(p.text) }); } finally { job.close(); }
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
