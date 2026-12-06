// Pixel buffers and the geometry operations on them. No screen is needed for
// anything in app/js/core, so all of it also runs in the tests under Node.
//
// A Bitmap is 8 bits per channel RGBA with straight (not premultiplied) alpha.
// A Mask is one byte per pixel: 0 is "not at all", 255 is "fully".

let nextToken = 1;

export class Bitmap {
  constructor(w, h, data) {
    if (!(w > 0 && h > 0) || !Number.isInteger(w) || !Number.isInteger(h)) throw new Error(`Bad bitmap size ${w} x ${h}`);
    this.w = w; this.h = h;
    this.data = data || new Uint8ClampedArray(w * h * 4);
    if (this.data.length !== w * h * 4) throw new Error('Bitmap data has the wrong length');
    this.token = nextToken++; // lets the screen cache tell "same picture, new copy" from "new picture"
  }
  clone() { return new Bitmap(this.w, this.h, this.data.slice()); }
  /** A copy that the screen may treat as the same picture (used when a layer is copied before an edit). */
  cloneForEdit() { const b = this.clone(); b.token = this.token; return b; }
  get bytes() { return this.data.length; }
  pixel(x, y) { const i = (y * this.w + x) * 4, d = this.data; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; }
  setPixel(x, y, c) { const i = (y * this.w + x) * 4, d = this.data; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = c[3] ?? 255; }
  fill(c) {
    const d = this.data;
    if (!c || (c[0] === 0 && c[1] === 0 && c[2] === 0 && c[3] === 0)) { d.fill(0); return this; }
    const u32 = new Uint32Array(d.buffer, d.byteOffset, d.length >> 2);
    d[0] = c[0]; d[1] = c[1]; d[2] = c[2]; d[3] = c[3] ?? 255;
    u32.fill(u32[0]);
    return this;
  }
}

export class Mask {
  constructor(w, h, data) {
    if (!(w > 0 && h > 0)) throw new Error(`Bad mask size ${w} x ${h}`);
    this.w = w; this.h = h;
    this.data = data || new Uint8Array(w * h);
    if (this.data.length !== w * h) throw new Error('Mask data has the wrong length');
    this.token = nextToken++;
  }
  clone() { return new Mask(this.w, this.h, this.data.slice()); }
  cloneForEdit() { const m = this.clone(); m.token = this.token; return m; }
  get bytes() { return this.data.length; }
  fill(v) { this.data.fill(v); return this; }
}

export const rect = (x, y, w, h) => ({ x, y, w, h });
export function intersect(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w), bt = Math.min(a.y + a.h, b.y + b.h);
  return r > x && bt > y ? { x, y, w: r - x, h: bt - y } : null;
}
export function union(a, b) {
  if (!a) return b; if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** Copy a rectangle out of a bitmap. Parts outside the bitmap come out transparent. */
export function crop(src, x, y, w, h) {
  const out = new Bitmap(w, h);
  const r = intersect({ x, y, w, h }, { x: 0, y: 0, w: src.w, h: src.h });
  if (!r) return out;
  for (let yy = r.y; yy < r.y + r.h; yy++) {
    const s = (yy * src.w + r.x) * 4;
    out.data.set(src.data.subarray(s, s + r.w * 4), ((yy - y) * w + (r.x - x)) * 4);
  }
  return out;
}
export function cropMask(src, x, y, w, h, outside = 0) {
  const out = new Mask(w, h);
  if (outside) out.data.fill(outside);
  const r = intersect({ x, y, w, h }, { x: 0, y: 0, w: src.w, h: src.h });
  if (!r) return out;
  for (let yy = r.y; yy < r.y + r.h; yy++) {
    const s = yy * src.w + r.x;
    out.data.set(src.data.subarray(s, s + r.w), (yy - y) * w + (r.x - x));
  }
  return out;
}

/** Copy src over dst (replacing, not blending) with its top-left corner at dx, dy. */
export function blit(dst, src, dx, dy) {
  const r = intersect({ x: dx, y: dy, w: src.w, h: src.h }, { x: 0, y: 0, w: dst.w, h: dst.h });
  if (!r) return dst;
  const ch = dst instanceof Mask ? 1 : 4;
  for (let y = r.y; y < r.y + r.h; y++) {
    const s = ((y - dy) * src.w + (r.x - dx)) * ch;
    dst.data.set(src.data.subarray(s, s + r.w * ch), (y * dst.w + r.x) * ch);
  }
  return dst;
}

/** The smallest rectangle holding every pixel that is not fully transparent, or null. */
export function contentBounds(bmp) {
  const { w, h, data } = bmp;
  const step = bmp instanceof Mask ? 1 : 4, off = bmp instanceof Mask ? 0 : 3;
  let top = -1, bottom = -1, left = w, right = -1;
  for (let y = 0; y < h; y++) {
    let i = y * w * step + off, first = -1, last = -1;
    for (let x = 0; x < w; x++, i += step) if (data[i]) { if (first < 0) first = x; last = x; }
    if (first >= 0) {
      if (top < 0) top = y;
      bottom = y;
      if (first < left) left = first;
      if (last > right) right = last;
    }
  }
  return top < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** The smallest rectangle in which two same-sized buffers differ, or null when they are equal. */
export function diffBounds(a, b) {
  const { w, h } = a;
  if (a instanceof Mask) {
    const da = a.data, db = b.data;
    let top = -1, bottom = -1, left = w, right = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let first = -1, last = -1;
      for (let x = 0; x < w; x++) if (da[row + x] !== db[row + x]) { if (first < 0) first = x; last = x; }
      if (first >= 0) { if (top < 0) top = y; bottom = y; if (first < left) left = first; if (last > right) right = last; }
    }
    return top < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
  }
  const ua = new Uint32Array(a.data.buffer, a.data.byteOffset, w * h), ub = new Uint32Array(b.data.buffer, b.data.byteOffset, w * h);
  let top = -1, bottom = -1, left = w, right = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let first = -1;
    for (let x = 0; x < w; x++) if (ua[row + x] !== ub[row + x]) { first = x; break; }
    if (first < 0) continue;
    let last = first;
    for (let x = w - 1; x > first; x--) if (ua[row + x] !== ub[row + x]) { last = x; break; }
    if (top < 0) top = y;
    bottom = y;
    if (first < left) left = first;
    if (last > right) right = last;
  }
  return top < 0 ? null : { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

/** The bytes of a rectangle, as one array (rows one after the other). */
export function readRect(buf, r) {
  const ch = buf instanceof Mask ? 1 : 4;
  const out = new (buf instanceof Mask ? Uint8Array : Uint8ClampedArray)(r.w * r.h * ch);
  for (let y = 0; y < r.h; y++) {
    const s = ((r.y + y) * buf.w + r.x) * ch;
    out.set(buf.data.subarray(s, s + r.w * ch), y * r.w * ch);
  }
  return out;
}
export function writeRect(buf, r, bytes) {
  const ch = buf instanceof Mask ? 1 : 4;
  for (let y = 0; y < r.h; y++) buf.data.set(bytes.subarray(y * r.w * ch, (y + 1) * r.w * ch), ((r.y + y) * buf.w + r.x) * ch);
}

export function flipH(src) {
  const isMask = src instanceof Mask, { w, h } = src;
  const out = isMask ? new Mask(w, h) : new Bitmap(w, h);
  if (isMask) { for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.data[y * w + x] = src.data[y * w + (w - 1 - x)]; return out; }
  const s = new Uint32Array(src.data.buffer, src.data.byteOffset, w * h), d = new Uint32Array(out.data.buffer);
  for (let y = 0; y < h; y++) { const row = y * w; for (let x = 0; x < w; x++) d[row + x] = s[row + w - 1 - x]; }
  return out;
}
export function flipV(src) {
  const isMask = src instanceof Mask, { w, h } = src, ch = isMask ? 1 : 4;
  const out = isMask ? new Mask(w, h) : new Bitmap(w, h);
  for (let y = 0; y < h; y++) out.data.set(src.data.subarray((h - 1 - y) * w * ch, (h - y) * w * ch), y * w * ch);
  return out;
}
/** Rotate by a number of quarter turns clockwise (1, 2 or 3). */
export function rotate90(src, turns) {
  turns = ((turns % 4) + 4) % 4;
  const isMask = src instanceof Mask, { w, h } = src;
  if (turns === 0) return src.clone();
  const ow = turns === 2 ? w : h, oh = turns === 2 ? h : w;
  const out = isMask ? new Mask(ow, oh) : new Bitmap(ow, oh);
  const s = isMask ? src.data : new Uint32Array(src.data.buffer, src.data.byteOffset, w * h);
  const d = isMask ? out.data : new Uint32Array(out.data.buffer);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let nx, ny;
      if (turns === 1) { nx = h - 1 - y; ny = x; } else if (turns === 2) { nx = w - 1 - x; ny = h - 1 - y; } else { nx = y; ny = w - 1 - x; }
      d[ny * ow + nx] = s[y * w + x];
    }
  }
  return out;
}

// ---- resampling ---------------------------------------------------------------
const KERNELS = {
  nearest: null,
  bilinear: { support: 1, fn: (x) => (x < 1 ? 1 - x : 0) },
  bicubic: { support: 2, fn: (x) => { // Catmull-Rom
    if (x < 1) return 1.5 * x * x * x - 2.5 * x * x + 1;
    if (x < 2) return -0.5 * x * x * x + 2.5 * x * x - 4 * x + 2;
    return 0;
  } },
  lanczos: { support: 3, fn: (x) => {
    if (x === 0) return 1;
    if (x >= 3) return 0;
    const px = Math.PI * x;
    return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
  } },
};
export const RESAMPLE_METHODS = Object.keys(KERNELS);

/** For every output position: the first input index and the weights of the inputs that feed it. */
function contributions(inSize, outSize, kernel) {
  const scale = outSize / inSize;
  const fscale = Math.max(1, 1 / scale); // widen the kernel when shrinking, so nothing is skipped
  const support = kernel.support * fscale;
  const starts = new Int32Array(outSize), counts = new Int32Array(outSize);
  const maxN = Math.ceil(support * 2) + 2;
  const weights = new Float32Array(outSize * maxN);
  for (let o = 0; o < outSize; o++) {
    const center = (o + 0.5) / scale;
    let lo = Math.floor(center - support), hi = Math.ceil(center + support);
    if (lo < 0) lo = 0;
    if (hi > inSize) hi = inSize;
    let sum = 0, n = 0;
    for (let i = lo; i < hi; i++) {
      const wgt = kernel.fn(Math.abs((i + 0.5 - center) / fscale));
      weights[o * maxN + n++] = wgt;
      sum += wgt;
    }
    if (sum !== 0) for (let k = 0; k < n; k++) weights[o * maxN + k] /= sum;
    else { weights[o * maxN] = 1; n = 1; lo = Math.min(inSize - 1, Math.max(0, Math.floor(center))); }
    starts[o] = lo; counts[o] = n;
  }
  return { starts, counts, weights, maxN };
}

/** Resample `ch` interleaved float channels. Returns a Float32Array. */
function resampleFloat(src, sw, sh, ch, dw, dh, kernel) {
  let cur = src, cw = sw;
  if (dw !== sw) {
    const c = contributions(sw, dw, kernel), out = new Float32Array(dw * sh * ch);
    for (let y = 0; y < sh; y++) {
      const rowIn = y * sw * ch, rowOut = y * dw * ch;
      for (let x = 0; x < dw; x++) {
        const st = c.starts[x], n = c.counts[x], wo = x * c.maxN;
        for (let k = 0; k < ch; k++) {
          let acc = 0;
          for (let j = 0; j < n; j++) acc += cur[rowIn + (st + j) * ch + k] * c.weights[wo + j];
          out[rowOut + x * ch + k] = acc;
        }
      }
    }
    cur = out; cw = dw;
  }
  if (dh !== sh) {
    const c = contributions(sh, dh, kernel), out = new Float32Array(cw * dh * ch);
    const rowLen = cw * ch;
    for (let y = 0; y < dh; y++) {
      const st = c.starts[y], n = c.counts[y], wo = y * c.maxN, rowOut = y * rowLen;
      for (let j = 0; j < n; j++) {
        const wgt = c.weights[wo + j], rowIn = (st + j) * rowLen;
        for (let i = 0; i < rowLen; i++) out[rowOut + i] += cur[rowIn + i] * wgt;
      }
    }
    cur = out;
  }
  return cur;
}

/** Scale a bitmap or a mask to a new size. method: nearest, bilinear, bicubic or lanczos. */
export function resize(src, dw, dh, method = 'bicubic') {
  dw = Math.max(1, Math.round(dw)); dh = Math.max(1, Math.round(dh));
  const isMask = src instanceof Mask, { w: sw, h: sh } = src;
  if (dw === sw && dh === sh) return src.clone();
  const kernel = KERNELS[method];
  if (kernel === undefined) throw new Error(`Unknown resampling method "${method}"`);
  const out = isMask ? new Mask(dw, dh) : new Bitmap(dw, dh);
  if (!kernel) { // nearest
    const s = isMask ? src.data : new Uint32Array(src.data.buffer, src.data.byteOffset, sw * sh);
    const d = isMask ? out.data : new Uint32Array(out.data.buffer);
    const xs = new Int32Array(dw);
    for (let x = 0; x < dw; x++) xs[x] = Math.min(sw - 1, Math.floor(((x + 0.5) * sw) / dw));
    for (let y = 0; y < dh; y++) {
      const sy = Math.min(sh - 1, Math.floor(((y + 0.5) * sh) / dh)) * sw, row = y * dw;
      for (let x = 0; x < dw; x++) d[row + x] = s[sy + xs[x]];
    }
    return out;
  }
  if (isMask) {
    const f = resampleFloat(Float32Array.from(src.data), sw, sh, 1, dw, dh, kernel);
    for (let i = 0; i < f.length; i++) out.data[i] = f[i] < 0 ? 0 : f[i] > 255 ? 255 : Math.round(f[i]);
    return out;
  }
  // Colours are weighted by their alpha while resampling, so transparent pixels do not bleed in.
  const n = sw * sh, pre = new Float32Array(n * 4), sd = src.data;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const a = sd[p + 3] / 255;
    pre[p] = sd[p] * a; pre[p + 1] = sd[p + 1] * a; pre[p + 2] = sd[p + 2] * a; pre[p + 3] = sd[p + 3];
  }
  const f = resampleFloat(pre, sw, sh, 4, dw, dh, kernel), od = out.data;
  for (let p = 0; p < f.length; p += 4) {
    const a = f[p + 3];
    if (a <= 0.5) continue;
    const k = 255 / a;
    od[p] = f[p] * k; od[p + 1] = f[p + 1] * k; od[p + 2] = f[p + 2] * k; od[p + 3] = a;
  }
  return out;
}

// ---- affine transforms -----------------------------------------------------------
// A matrix is [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f (the same order as the canvas).
export const IDENTITY = [1, 0, 0, 1, 0, 0];
export function multiply(m, n) { // first n, then m
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}
export function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) throw new Error('This transform cannot be undone (it squashes the picture flat).');
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
export const translate = (tx, ty) => [1, 0, 0, 1, tx, ty];
export const scaling = (sx, sy) => [sx, 0, 0, sy, 0, 0];
export const rotation = (rad) => { const c = Math.cos(rad), s = Math.sin(rad); return [c, s, -s, c, 0, 0]; };
export const applyMatrix = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Where the four corners of a w x h picture land under a matrix: the bounding box, in whole pixels. */
export function transformedBounds(m, w, h) {
  const pts = [applyMatrix(m, 0, 0), applyMatrix(m, w, 0), applyMatrix(m, w, h), applyMatrix(m, 0, h)];
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x = Math.floor(Math.min(...xs) + 1e-6), y = Math.floor(Math.min(...ys) + 1e-6);
  return { x, y, w: Math.max(1, Math.ceil(Math.max(...xs) - 1e-6) - x), h: Math.max(1, Math.ceil(Math.max(...ys) - 1e-6) - y) };
}

/**
 * Draw `src` through matrix `m` into a new bitmap that covers `bounds` (in the target's coordinates).
 * Smooth (bilinear) sampling. When the matrix shrinks the picture a lot, the source is first scaled
 * down with a proper filter so that detail is averaged and not skipped.
 */
export function transform(src, m, bounds, { smooth = true } = {}) {
  const isMask = src instanceof Mask;
  const sx = Math.hypot(m[0], m[1]), sy = Math.hypot(m[2], m[3]);
  if (smooth && (sx < 0.6 || sy < 0.6)) {
    const fx = Math.min(1, sx / 0.9 || 1), fy = Math.min(1, sy / 0.9 || 1);
    const nw = Math.max(1, Math.round(src.w * fx)), nh = Math.max(1, Math.round(src.h * fy));
    if (nw !== src.w || nh !== src.h) {
      const small = resize(src, nw, nh, 'bicubic');
      return transform(small, multiply(m, scaling(src.w / nw, src.h / nh)), bounds, { smooth });
    }
  }
  const inv = invert(m), { w: sw, h: sh } = src, sd = src.data;
  const out = isMask ? new Mask(bounds.w, bounds.h) : new Bitmap(bounds.w, bounds.h), od = out.data;
  for (let y = 0; y < bounds.h; y++) {
    const py = bounds.y + y + 0.5;
    for (let x = 0; x < bounds.w; x++) {
      const px = bounds.x + x + 0.5;
      const u = inv[0] * px + inv[2] * py + inv[4] - 0.5, v = inv[1] * px + inv[3] * py + inv[5] - 0.5;
      if (u <= -1 || v <= -1 || u >= sw || v >= sh) continue;
      if (!smooth) {
        const ix = Math.round(u), iy = Math.round(v);
        if (ix < 0 || iy < 0 || ix >= sw || iy >= sh) continue;
        if (isMask) od[y * bounds.w + x] = sd[iy * sw + ix];
        else { const s = (iy * sw + ix) * 4, d = (y * bounds.w + x) * 4; od[d] = sd[s]; od[d + 1] = sd[s + 1]; od[d + 2] = sd[s + 2]; od[d + 3] = sd[s + 3]; }
        continue;
      }
      const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      const in00 = x0 >= 0 && y0 >= 0, in10 = x0 + 1 < sw && y0 >= 0, in01 = x0 >= 0 && y0 + 1 < sh, in11 = x0 + 1 < sw && y0 + 1 < sh;
      if (isMask) {
        const i = y0 * sw + x0;
        od[y * bounds.w + x] = Math.round((in00 ? sd[i] * w00 : 0) + (in10 ? sd[i + 1] * w10 : 0) + (in01 ? sd[i + sw] * w01 : 0) + (in11 ? sd[i + sw + 1] * w11 : 0));
        continue;
      }
      const i = (y0 * sw + x0) * 4;
      let r = 0, g = 0, b = 0, a = 0;
      if (in00) { const al = sd[i + 3] * w00; r += sd[i] * al; g += sd[i + 1] * al; b += sd[i + 2] * al; a += al; }
      if (in10) { const j = i + 4, al = sd[j + 3] * w10; r += sd[j] * al; g += sd[j + 1] * al; b += sd[j + 2] * al; a += al; }
      if (in01) { const j = i + sw * 4, al = sd[j + 3] * w01; r += sd[j] * al; g += sd[j + 1] * al; b += sd[j + 2] * al; a += al; }
      if (in11) { const j = i + sw * 4 + 4, al = sd[j + 3] * w11; r += sd[j] * al; g += sd[j + 1] * al; b += sd[j + 2] * al; a += al; }
      if (a < 0.5) continue;
      const d = (y * bounds.w + x) * 4;
      od[d] = r / a; od[d + 1] = g / a; od[d + 2] = b / a; od[d + 3] = a;
    }
  }
  return out;
}

/** A grey picture of a mask (for filters and adjustments that work on a layer mask). */
export function maskToBitmap(mask) {
  const out = new Bitmap(mask.w, mask.h), d = out.data, m = mask.data;
  for (let i = 0, p = 0; i < m.length; i++, p += 4) { d[p] = d[p + 1] = d[p + 2] = m[i]; d[p + 3] = 255; }
  return out;
}
export function bitmapToMask(bmp) {
  const out = new Mask(bmp.w, bmp.h), d = bmp.data, m = out.data;
  for (let i = 0, p = 0; i < m.length; i++, p += 4) m[i] = Math.round((d[p] * 299 + d[p + 1] * 587 + d[p + 2] * 114) / 1000);
  return out;
}
