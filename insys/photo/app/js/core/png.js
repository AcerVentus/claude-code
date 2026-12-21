// A small PNG writer and reader. The app writes PNG itself (instead of asking
// the browser) so that every pixel, including half-transparent ones, is saved
// exactly as it is in memory.
import { zlibSync, unzlibSync } from '../../vendor/fflate.js';
import { Bitmap, Mask } from './pixels.js';
import { UserError } from './document.js';

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(bytes, start, end) { let c = 0xffffffff; for (let i = start; i < end; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

/** Filter the rows the way PNG wants, choosing for each row the filter that should compress best. */
function filterRows(raw, w, h, bpp) {
  const stride = w * bpp, out = new Uint8Array((stride + 1) * h);
  const cand = [new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride), new Uint8Array(stride)]; // sub, up, average, paeth
  const zero = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const row = raw.subarray(y * stride, (y + 1) * stride), prev = y ? raw.subarray((y - 1) * stride, y * stride) : zero;
    let best = 0, bestSum = 0;
    for (let i = 0; i < stride; i++) { const v = row[i]; bestSum += v < 128 ? v : 256 - v; }
    const sums = [0, 0, 0, 0];
    for (let i = 0; i < stride; i++) {
      const x = row[i], a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = (x - a) & 255; cand[0][i] = v; sums[0] += v < 128 ? v : 256 - v;
      v = (x - b) & 255; cand[1][i] = v; sums[1] += v < 128 ? v : 256 - v;
      v = (x - ((a + b) >> 1)) & 255; cand[2][i] = v; sums[2] += v < 128 ? v : 256 - v;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      v = (x - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255; cand[3][i] = v; sums[3] += v < 128 ? v : 256 - v;
    }
    for (let f = 0; f < 4; f++) if (sums[f] < bestSum) { bestSum = sums[f]; best = f + 1; }
    const o = y * (stride + 1);
    out[o] = best;
    out.set(best ? cand[best - 1] : row, o + 1);
  }
  return out;
}

/** Encode a Bitmap (as RGBA, or RGB when nothing is transparent) or a Mask (as greyscale). */
export function encodePng(img) {
  const { w, h } = img;
  let raw, bpp, colorType;
  if (img instanceof Mask) { raw = img.data; bpp = 1; colorType = 0; }
  else {
    const d = img.data;
    let opaque = true;
    for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) { opaque = false; break; }
    if (opaque) { raw = new Uint8Array(w * h * 3); for (let i = 0, o = 0; i < d.length; i += 4, o += 3) { raw[o] = d[i]; raw[o + 1] = d[i + 1]; raw[o + 2] = d[i + 2]; } bpp = 3; colorType = 2; }
    else { raw = new Uint8Array(d.buffer, d.byteOffset, d.length); bpp = 4; colorType = 6; }
  }
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = colorType;
  const body = zlibSync(filterRows(raw, w, h, bpp), { level: w * h > 6000000 ? 3 : 6 });
  const parts = [new Uint8Array(SIGNATURE), chunk('IHDR', ihdr), chunk('sRGB', new Uint8Array([0])), chunk('IDAT', body), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export const isPng = (bytes) => bytes.length > 8 && SIGNATURE.every((v, i) => bytes[i] === v);

/** Decode a PNG to a Bitmap (or to a Mask with asMask, taking its brightness). Not interlaced PNGs only. */
export function decodePng(bytes, { asMask = false } = {}) {
  if (!isPng(bytes)) throw new UserError('This is not a PNG picture.');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let w = 0, h = 0, depth = 0, colorType = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  for (let o = 8; o + 12 <= bytes.length;) {
    const len = dv.getUint32(o), type = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]), data = bytes.subarray(o + 8, o + 8 + len);
    if (o + 12 + len > bytes.length) throw new UserError('This PNG picture is cut short.');
    if (type === 'IHDR') { w = dv.getUint32(o + 8); h = dv.getUint32(o + 12); depth = data[8]; colorType = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    o += 12 + len;
  }
  if (!w || !h) throw new UserError('This PNG picture has no size.');
  if (w * h > 268000000) throw new UserError('This PNG picture is too large to open.');
  if (interlace) throw new UserError('Interlaced PNG pictures cannot be read here.');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels || ![1, 2, 4, 8, 16].includes(depth)) throw new UserError('This PNG picture uses a format that cannot be read.');
  let packed;
  if (idat.length === 1) packed = idat[0]; else { packed = new Uint8Array(idat.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of idat) { packed.set(p, o); o += p.length; } }
  const bpp = Math.max(1, (channels * depth) >> 3), stride = Math.ceil((w * channels * depth) / 8);
  let data;
  try { data = unzlibSync(packed, { out: new Uint8Array((stride + 1) * h) }); } catch { throw new UserError('This PNG picture is damaged.'); }
  if (data.length < (stride + 1) * h) throw new UserError('This PNG picture is cut short.');
  // undo the row filters in place
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1), f = data[o], row = o + 1, prev = row - stride - 1;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? data[row + i - bpp] : 0, b = y ? data[prev + i] : 0, c = y && i >= bpp ? data[prev + i - bpp] : 0;
      let v = data[row + i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (f !== 0) throw new UserError('This PNG picture is damaged.');
      data[row + i] = v;
    }
  }
  const out = new Bitmap(w, h), od = out.data;
  const sample = (row, i) => { // the i-th sample of a row, scaled to 0..255 (palette indexes are not scaled)
    if (depth === 8) return data[row + i];
    if (depth === 16) return data[row + i * 2];
    const bit = i * depth, v = (data[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
    return colorType === 3 ? v : Math.round((v * 255) / ((1 << depth) - 1));
  };
  const raw16 = (row, i) => (depth === 16 ? (data[row + i * 2] << 8) | data[row + i * 2 + 1] : depth === 8 ? data[row + i] : null);
  const tGray = trns && colorType === 0 ? (trns[0] << 8) | trns[1] : -1;
  const tRgb = trns && colorType === 2 ? [(trns[0] << 8) | trns[1], (trns[2] << 8) | trns[3], (trns[4] << 8) | trns[5]] : null;
  for (let y = 0; y < h; y++) {
    const row = y * (stride + 1) + 1;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      if (colorType === 6) { od[p] = sample(row, x * 4); od[p + 1] = sample(row, x * 4 + 1); od[p + 2] = sample(row, x * 4 + 2); od[p + 3] = sample(row, x * 4 + 3); }
      else if (colorType === 2) {
        od[p] = sample(row, x * 3); od[p + 1] = sample(row, x * 3 + 1); od[p + 2] = sample(row, x * 3 + 2);
        od[p + 3] = tRgb && raw16(row, x * 3) === tRgb[0] && raw16(row, x * 3 + 1) === tRgb[1] && raw16(row, x * 3 + 2) === tRgb[2] ? 0 : 255;
      } else if (colorType === 0) {
        const v = sample(row, x);
        od[p] = od[p + 1] = od[p + 2] = v;
        let transparent = false;
        if (tGray >= 0) { const bit = x * depth; const rawV = depth >= 8 ? raw16(row, x) : (data[row + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1); transparent = rawV === tGray; }
        od[p + 3] = transparent ? 0 : 255;
      } else if (colorType === 4) { const v = sample(row, x * 2); od[p] = od[p + 1] = od[p + 2] = v; od[p + 3] = sample(row, x * 2 + 1); }
      else { // palette
        const idx = sample(row, x);
        if (!palette || idx * 3 + 2 >= palette.length) throw new UserError('This PNG picture is damaged.');
        od[p] = palette[idx * 3]; od[p + 1] = palette[idx * 3 + 1]; od[p + 2] = palette[idx * 3 + 2]; od[p + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }
  if (!asMask) return out;
  const mask = new Mask(w, h);
  for (let i = 0; i < w * h; i++) mask.data[i] = od[i * 4];
  return mask;
}

/** True when a PNG says its colours are not plain sRGB (it carries a colour profile or its own gamma). */
export function pngHasColorInfo(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let o = 8; o + 12 <= bytes.length;) {
    const len = dv.getUint32(o), type = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
    if (type === 'iCCP' || type === 'gAMA' || type === 'cHRM' || type === 'cICP') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    o += 12 + len;
  }
  return false;
}
