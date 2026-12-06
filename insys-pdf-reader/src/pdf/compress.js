// File-size reduction: lossless restructuring plus optional image
// downsampling/re-encoding. The pixel work is delegated to a `recode`
// callback so this module stays usable without a canvas.
import {
  PDFDict, PDFArray, PDFRef, PDFNumber, PDFName, PDFStream, PDFRawStream, N,
  loadDoc, saveDoc, pageBox, pageRotation, decodePDFRawStream,
} from './lib.js';

export const PRESETS = {
  lossless: { label: 'Lossless', dpi: null, quality: null },
  balanced: { label: 'Balanced', dpi: 150, quality: 0.72 },
  strong: { label: 'Strong', dpi: 110, quality: 0.55 },
  extreme: { label: 'Smallest', dpi: 72, quality: 0.4 },
};

const numOf = (ctx, v, def = NaN) => { const o = v instanceof PDFRef ? ctx.lookup(v) : v; return o instanceof PDFNumber ? o.asNumber() : def; };

/** 1 or 3 colour channels when the colour space is one we can safely re-encode, else 0. */
function channelsOf(ctx, cs, depth = 0) {
  const o = cs instanceof PDFRef ? ctx.lookup(cs) : cs;
  if (o === N('DeviceRGB') || o === N('CalRGB')) return 3;
  if (o === N('DeviceGray') || o === N('CalGray')) return 1;
  if (o instanceof PDFArray && o.size() >= 1 && depth < 3) {
    const kind = o.lookup(0);
    if (kind === N('CalRGB')) return 3;
    if (kind === N('CalGray')) return 1;
    if (kind === N('ICCBased')) {
      const profile = o.lookup(1);
      const n = profile instanceof PDFStream ? numOf(ctx, profile.dict.get(N('N'))) : NaN;
      return n === 3 || n === 1 ? n : 0;
    }
  }
  return 0;
}

/** EXIF orientation of a JPEG (1 = upright / none). Browsers would rotate others on decode. */
export function jpegOrientation(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let p = 2;
  while (p + 4 <= b.length && b[p] === 0xff) {
    const marker = b[p + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const len = (b[p + 2] << 8) | b[p + 3];
    if (marker === 0xe1 && len >= 14 && String.fromCharCode(...b.subarray(p + 4, p + 8)) === 'Exif') {
      const t = p + 10; // TIFF header
      const le = b[t] === 0x49;
      const u16 = (o) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const u32 = (o) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
      const ifd = t + u32(t + 4);
      if (ifd + 2 > b.length) return 1;
      const count = u16(ifd);
      for (let i = 0; i < count; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > b.length) break;
        if (u16(e) === 0x0112) return u16(e + 8) || 1;
      }
      return 1;
    }
    p += 2 + len;
  }
  return 1;
}

/** Number of colour components declared in a JPEG's frame header (0 if not found). */
export function jpegComponents(b) {
  let p = 2;
  while (p + 4 <= b.length && b[p] === 0xff) {
    const marker = b[p + 1];
    const len = (b[p + 2] << 8) | b[p + 3];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return b[p + 9] || 0;
    if (marker === 0xda || marker === 0xd9) break;
    p += 2 + len;
  }
  return 0;
}

/** Undo PNG (10-15) and TIFF (2) predictors for 8-bit samples. Returns null if unsupported. */
export function undoPredictor(data, predictor, colors, columns) {
  const rowLen = colors * columns;
  if (predictor === 1) return data;
  if (predictor === 2) {
    if (data.length < rowLen) return null;
    const out = data.slice();
    for (let r = 0; r + rowLen <= out.length; r += rowLen) for (let i = colors; i < rowLen; i++) out[r + i] = (out[r + i] + out[r + i - colors]) & 255;
    return out;
  }
  if (predictor < 10 || predictor > 15) return null;
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowLen + 1)];
    const src = r * (rowLen + 1) + 1;
    const dst = r * rowLen;
    for (let i = 0; i < rowLen; i++) {
      const raw = data[src + i];
      const left = i >= colors ? out[dst + i - colors] : 0;
      const up = r > 0 ? out[dst - rowLen + i] : 0;
      const upLeft = r > 0 && i >= colors ? out[dst - rowLen + i - colors] : 0;
      let v;
      switch (type) {
        case 0: v = raw; break;
        case 1: v = raw + left; break;
        case 2: v = raw + up; break;
        case 3: v = raw + ((left + up) >> 1); break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left); const pb = Math.abs(p - up); const pc = Math.abs(p - upLeft);
          v = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
          break;
        }
        default: return null;
      }
      out[dst + i] = v & 255;
    }
  }
  return out;
}

/** Collect image XObjects reachable from pages with the largest page (in inches) each appears on. */
function collectImages(doc) {
  const ctx = doc.context;
  const found = new Map(); // ref -> { long, short } page size in inches
  for (const page of doc.getPages()) {
    const box = pageBox(page.node);
    const w = (box[2] - box[0]) / 72; const h = (box[3] - box[1]) / 72;
    const size = { long: Math.max(w, h), short: Math.min(w, h) };
    const seen = new Set();
    const walk = (resources, depth) => {
      const res = resources instanceof PDFRef ? ctx.lookup(resources) : resources;
      if (!(res instanceof PDFDict) || seen.has(res) || depth > 12) return;
      seen.add(res);
      const xo = res.lookup(N('XObject'));
      if (!(xo instanceof PDFDict)) return;
      for (const [, v] of xo.entries()) {
        const o = ctx.lookup(v);
        if (!(o instanceof PDFStream) || !(v instanceof PDFRef)) continue;
        const sub = o.dict.lookup(N('Subtype'));
        if (sub === N('Image')) {
          const prev = found.get(v);
          found.set(v, prev ? { long: Math.max(prev.long, size.long), short: Math.max(prev.short, size.short) } : size);
        } else if (sub === N('Form')) walk(o.dict.get(N('Resources')), depth + 1);
      }
    };
    walk(page.node.Resources(), 0);
    void pageRotation; // rotation does not change the physical page size
  }
  return found;
}

/**
 * Describe an image stream for re-encoding, or return null when it must be left alone.
 */
function describeImage(ctx, ref, stream) {
  if (!(stream instanceof PDFRawStream)) return null;
  const d = stream.dict;
  if (d.lookup(N('ImageMask')) && String(d.lookup(N('ImageMask'))) === 'true') return null;
  if (numOf(ctx, d.get(N('BitsPerComponent'))) !== 8) return null;
  if (d.get(N('Decode')) !== undefined) return null;
  if (d.lookup(N('Mask')) instanceof PDFArray) return null; // colour-key masking needs exact pixel values
  const width = numOf(ctx, d.get(N('Width'))); const height = numOf(ctx, d.get(N('Height')));
  if (!(width > 0 && height > 0) || !Number.isInteger(width) || !Number.isInteger(height)) return null;
  const channels = channelsOf(ctx, d.get(N('ColorSpace')));
  if (!channels) return null;
  let filter = d.lookup(N('Filter'));
  let parms = d.lookup(N('DecodeParms'));
  if (filter instanceof PDFArray) {
    if (filter.size() > 1) return null;
    parms = parms instanceof PDFArray ? parms.lookup(0) : parms;
    filter = filter.size() ? filter.lookup(0) : undefined;
  }
  const base = { ref, stream, width, height, channels, length: stream.contents.length };
  if (filter === N('DCTDecode')) {
    if (jpegOrientation(stream.contents) !== 1) return null;
    if (jpegComponents(stream.contents) !== channels) return null; // e.g. CMYK/YCCK data or mislabelled
    return { ...base, kind: 'jpeg' };
  }
  if (filter === undefined || filter === N('FlateDecode')) {
    return { ...base, kind: 'raw', flate: filter !== undefined, parms: parms instanceof PDFDict ? parms : null };
  }
  return null;
}

function rawPixels(ctx, info) {
  let data;
  try {
    data = info.flate ? decodePDFRawStream(info.stream).decode() : info.stream.contents;
  } catch { return null; }
  if (info.parms) {
    const predictor = numOf(ctx, info.parms.get(N('Predictor')), 1);
    const colors = numOf(ctx, info.parms.get(N('Colors')), 1);
    const columns = numOf(ctx, info.parms.get(N('Columns')), 1);
    const bpc = numOf(ctx, info.parms.get(N('BitsPerComponent')), 8);
    if (predictor !== 1) {
      if (bpc !== 8 || colors !== info.channels || columns !== info.width) return null;
      data = undoPredictor(data, predictor, colors, columns);
      if (!data) return null;
    }
  }
  const need = info.width * info.height * info.channels;
  if (data.length < need) return null;
  return data.length === need ? data : data.subarray(0, need);
}

/**
 * Compress a PDF.
 *   options: { dpi, quality, recode, stripPrivate, onProgress }
 *   recode(source, target) -> Promise<{ bytes: Uint8Array(JPEG), width, height } | null>
 *     source: { kind: 'jpeg', bytes, width, height, channels } | { kind: 'raw', pixels, width, height, channels }
 *     target: { width, height, quality }
 * Returns { bytes, before, after, images: { recompressed, kept }, changed }.
 */
export async function compressPdf(bytes, { dpi = null, quality = null, recode = null, stripPrivate = true, onProgress = null } = {}) {
  const doc = await loadDoc(bytes);
  const ctx = doc.context;
  const stats = { recompressed: 0, kept: 0 };

  if (recode && quality) {
    const images = collectImages(doc);
    const todo = [];
    for (const [ref, page] of images) {
      const info = describeImage(ctx, ref, ctx.lookup(ref));
      if (!info || info.length < 3072 || info.width * info.height < 1024) { stats.kept++; continue; }
      let scale = 1;
      if (dpi) {
        const long = Math.max(info.width, info.height); const short = Math.min(info.width, info.height);
        scale = Math.min(1, (page.long * dpi) / long, (page.short * dpi) / short);
        if (scale > 0.9) scale = 1; // not worth resampling for under 10%
      }
      todo.push({ info, scale });
    }
    let done = 0;
    for (const { info, scale } of todo) {
      if (onProgress) onProgress(done++, todo.length);
      const target = { width: Math.max(1, Math.round(info.width * scale)), height: Math.max(1, Math.round(info.height * scale)), quality };
      let source;
      if (info.kind === 'jpeg') source = { kind: 'jpeg', bytes: info.stream.contents, width: info.width, height: info.height, channels: info.channels };
      else {
        const pixels = rawPixels(ctx, info);
        if (!pixels) { stats.kept++; continue; }
        source = { kind: 'raw', pixels, width: info.width, height: info.height, channels: info.channels };
      }
      let result = null;
      try { result = await recode(source, target); } catch { result = null; }
      if (!result || !result.bytes || result.bytes.length >= info.length * 0.9 || result.bytes[0] !== 0xff || result.bytes[1] !== 0xd8) { stats.kept++; continue; }
      const dict = info.stream.dict.clone(ctx);
      dict.delete(N('DecodeParms'));
      dict.set(N('Filter'), N('DCTDecode'));
      dict.set(N('Width'), PDFNumber.of(result.width));
      dict.set(N('Height'), PDFNumber.of(result.height));
      dict.set(N('BitsPerComponent'), PDFNumber.of(8));
      // The canvas encoder always writes three components; grey sources become RGB.
      if (info.channels === 1) dict.set(N('ColorSpace'), N('DeviceRGB'));
      dict.set(N('Length'), PDFNumber.of(result.bytes.length));
      ctx.assign(info.ref, PDFRawStream.of(dict, result.bytes));
      stats.recompressed++;
    }
    if (onProgress) onProgress(todo.length, todo.length);
  }

  if (stripPrivate) {
    // Editing-application leftovers and embedded page thumbnails are not needed to view the file.
    doc.catalog.delete(N('PieceInfo'));
    for (const page of doc.getPages()) { page.node.delete(N('PieceInfo')); page.node.delete(N('Thumb')); }
  }

  // Deflate streams stored without any compression.
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || obj.dict.get(N('Filter')) !== undefined || obj.contents.length < 64) continue;
    const type = obj.dict.lookup(N('Type'));
    if (type === N('XRef') || type === N('ObjStm') || type === N('Metadata')) continue; // metadata stays readable by convention
    const packed = ctx.flateStream(obj.contents, {}).contents;
    if (packed.length >= obj.contents.length) continue;
    const dict = obj.dict.clone(ctx);
    dict.set(N('Filter'), N('FlateDecode'));
    dict.delete(N('DecodeParms'));
    dict.set(N('Length'), PDFNumber.of(packed.length));
    ctx.assign(ref, PDFRawStream.of(dict, packed));
  }

  const out = await saveDoc(doc, { objectStreams: true });
  const changed = out.length < bytes.length;
  return { bytes: changed ? out : bytes, before: bytes.length, after: changed ? out.length : bytes.length, images: stats, changed };
}
