// Selections. A selection is a Mask the size of the picture (255 = fully
// selected); "no selection" is null, which means the whole picture may change.
import { Mask, contentBounds } from './pixels.js';
import { blurMask } from './filters.js';

/** Adds the part of [x0, x1) that falls on each pixel of a row to `acc`, times `weight`. */
function addSpan(acc, w, x0, x1, weight) {
  if (x0 < 0) x0 = 0;
  if (x1 > w) x1 = w;
  if (x1 <= x0) return;
  const i0 = Math.floor(x0), i1 = Math.floor(x1);
  if (i0 === i1) { acc[i0] += (x1 - x0) * weight; return; }
  acc[i0] += (i0 + 1 - x0) * weight;
  for (let i = i0 + 1; i < i1; i++) acc[i] += weight;
  if (i1 < w) acc[i1] += (x1 - i1) * weight;
}
/** Fill a shape given as "the spans covered at height y". With antialias the edge pixels get part values. */
function rasterize(w, h, yMin, yMax, spansAt, antialias) {
  const mask = new Mask(w, h), acc = new Float32Array(w), SUB = antialias ? 4 : 1;
  const y0 = Math.max(0, Math.floor(yMin)), y1 = Math.min(h - 1, Math.ceil(yMax));
  for (let y = y0; y <= y1; y++) {
    acc.fill(0);
    for (let s = 0; s < SUB; s++) {
      const spans = spansAt(y + (s + 0.5) / SUB);
      for (let i = 0; i + 1 < spans.length; i += 2) {
        if (antialias) addSpan(acc, w, spans[i], spans[i + 1], 1 / SUB);
        else addSpan(acc, w, Math.ceil(spans[i] - 0.5), Math.ceil(spans[i + 1] - 0.5), 1);
      }
    }
    const row = y * w;
    for (let x = 0; x < w; x++) { const v = acc[x]; if (v > 0) mask.data[row + x] = v >= 1 ? 255 : Math.round(v * 255); }
  }
  return mask;
}

export function rectMask(w, h, x, y, rw, rh) {
  const mask = new Mask(w, h);
  const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y)), x1 = Math.min(w, Math.round(x + rw)), y1 = Math.min(h, Math.round(y + rh));
  for (let yy = y0; yy < y1; yy++) mask.data.fill(255, yy * w + x0, yy * w + x1);
  return mask;
}
export function ellipseMask(w, h, x, y, rw, rh, antialias = true) {
  const cx = x + rw / 2, cy = y + rh / 2, rx = rw / 2, ry = rh / 2;
  if (!(rx > 0 && ry > 0)) return new Mask(w, h);
  return rasterize(w, h, y, y + rh, (sy) => {
    const t = (sy - cy) / ry;
    if (t <= -1 || t >= 1) return [];
    const hw = rx * Math.sqrt(1 - t * t);
    return [cx - hw, cx + hw];
  }, antialias);
}
/** points: [[x, y], ...] in picture coordinates. The shape is closed automatically. */
export function polygonMask(w, h, points, antialias = true) {
  if (points.length < 3) return new Mask(w, h);
  let yMin = Infinity, yMax = -Infinity;
  for (const p of points) { if (p[1] < yMin) yMin = p[1]; if (p[1] > yMax) yMax = p[1]; }
  const n = points.length;
  return rasterize(w, h, yMin, yMax, (sy) => {
    const xs = [];
    for (let i = 0; i < n; i++) {
      const a = points[i], b = points[(i + 1) % n];
      if ((a[1] <= sy && b[1] > sy) || (b[1] <= sy && a[1] > sy)) xs.push(a[0] + ((sy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    return xs.sort((p, q) => p - q);
  }, antialias);
}

export const isEmpty = (mask) => { if (!mask) return true; const d = mask.data; for (let i = 0; i < d.length; i++) if (d[i]) return false; return true; };
/** A selection with nothing in it is the same as no selection. */
export const normalize = (mask) => (mask && !isEmpty(mask) ? mask : null);
export const selectionBounds = (mask) => (mask ? contentBounds(mask) : null);

/** mode: replace, add, subtract or intersect. Returns a new mask (or null for "nothing selected"). */
export function combine(base, added, mode = 'replace') {
  if (!base || mode === 'replace') return normalize(added);
  const out = new Mask(base.w, base.h), a = base.data, b = added.data, o = out.data;
  if (mode === 'add') for (let i = 0; i < o.length; i++) o[i] = a[i] > b[i] ? a[i] : b[i];
  else if (mode === 'subtract') for (let i = 0; i < o.length; i++) { const v = 255 - b[i]; o[i] = a[i] < v ? a[i] : v; }
  else if (mode === 'intersect') for (let i = 0; i < o.length; i++) o[i] = a[i] < b[i] ? a[i] : b[i];
  else throw new Error(`Unknown way to combine selections: ${mode}`);
  return normalize(out);
}
export function invertMask(mask, w, h) {
  const out = new Mask(w, h);
  if (!mask) return null; // inverting "no selection" would select nothing
  for (let i = 0; i < out.data.length; i++) out.data[i] = 255 - mask.data[i];
  return normalize(out);
}
export const selectAll = (w, h) => new Mask(w, h).fill(255);
export const feather = (mask, radius) => (mask && radius > 0 ? normalize(blurMask(mask, radius)) : mask);

/** Largest value within `r` pixels along each row (or column): a sliding-window maximum. */
function maxPass(src, dst, w, h, r, horizontal, outside) {
  const len = horizontal ? w : h, lines = horizontal ? h : w, step = horizontal ? 1 : w, lineStep = horizontal ? w : 1;
  const q = new Int32Array(len + 2 * r + 2);
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    let head = 0, tail = 0;
    const val = (i) => (i < 0 || i >= len ? outside : src[base + i * step]);
    for (let i = -r; i < len + r; i++) {
      const v = val(i);
      while (tail > head && val(q[tail - 1]) <= v) tail--;
      q[tail++] = i;
      const center = i - r;
      if (center < 0) continue;
      if (center >= len) break;
      while (q[head] < center - r) head++;
      dst[base + center * step] = val(q[head]);
    }
  }
}
/** Grow (pixels > 0) or shrink (pixels < 0) a selection. Shrinking does not pull away from the picture's edges. */
export function grow(mask, pixels) {
  if (!mask || !pixels) return mask;
  const r = Math.min(500, Math.abs(Math.round(pixels))), { w, h } = mask;
  const src = pixels > 0 ? mask.data : mask.data.map((v) => 255 - v);
  const tmp = new Uint8Array(w * h), out = new Mask(w, h);
  maxPass(src, tmp, w, h, r, true, 0);
  maxPass(tmp, out.data, w, h, r, false, 0);
  if (pixels < 0) for (let i = 0; i < out.data.length; i++) out.data[i] = 255 - out.data[i];
  return normalize(out);
}
/** A band of the given width along the edge of the selection. */
export function border(mask, width) {
  if (!mask) return null;
  const r = Math.max(1, Math.round(width / 2));
  const outer = grow(mask, r), inner = grow(mask, -r);
  return inner ? combine(outer, inner, 'subtract') : outer;
}

function colorDistance(d, i, r, g, b, a) {
  const pa = d[i + 3];
  if (pa === 0 && a === 0) return 0;
  let m = Math.abs(d[i] - r), v = Math.abs(d[i + 1] - g);
  if (v > m) m = v;
  v = Math.abs(d[i + 2] - b); if (v > m) m = v;
  v = Math.abs(pa - a); if (v > m) m = v;
  return m;
}
/**
 * Magic wand: select the pixels whose colour is within `tolerance` (0 to 255) of the pixel at (x, y).
 * contiguous: only the area connected to that pixel. Returns a Mask the size of the bitmap.
 */
export function magicWand(bmp, x, y, tolerance = 32, contiguous = true, antialias = false) {
  const { w, h, data: d } = bmp, mask = new Mask(w, h), m = mask.data;
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= w || y >= h) return mask;
  const s = (y * w + x) * 4, r = d[s], g = d[s + 1], b = d[s + 2], a = d[s + 3];
  const ok = (p) => colorDistance(d, p * 4, r, g, b, a) <= tolerance;
  if (!contiguous) {
    for (let p = 0; p < w * h; p++) if (ok(p)) m[p] = 255;
  } else {
    const stack = [x, y];
    while (stack.length) {
      const cy = stack.pop(), cx0 = stack.pop();
      let p = cy * w + cx0;
      if (m[p] || !ok(p)) continue;
      let lx = cx0, rx = cx0;
      while (lx > 0 && !m[p - (cx0 - lx) - 1] && ok(p - (cx0 - lx) - 1)) lx--;
      while (rx < w - 1 && !m[p + (rx - cx0) + 1] && ok(p + (rx - cx0) + 1)) rx++;
      const row = cy * w;
      for (let i = lx; i <= rx; i++) m[row + i] = 255;
      for (const ny of [cy - 1, cy + 1]) {
        if (ny < 0 || ny >= h) continue;
        const nrow = ny * w;
        let inRun = false;
        for (let i = lx; i <= rx; i++) {
          const good = !m[nrow + i] && ok(nrow + i);
          if (good && !inRun) { stack.push(i, ny); inRun = true; } else if (!good) inRun = false;
        }
      }
    }
  }
  if (!antialias) return mask;
  // Soften the stair-steps of slanted edges without thinning the area or blurring straight edges:
  // blur a little, steepen around the middle, and never take away a pixel that matched.
  const soft = blurMask(mask, 0.6), sd = soft.data;
  for (let i = 0; i < sd.length; i++) { const v = (sd[i] - 127.5) * 2 + 127.5; sd[i] = m[i] || v >= 255 ? 255 : v <= 0 ? 0 : Math.round(v); }
  return soft;
}
/** Select by colour over the whole picture, with a soft fall-off (`fuzziness` 0 to 255). */
export function colorRange(bmp, color, fuzziness = 40) {
  const { w, h, data: d } = bmp, mask = new Mask(w, h), m = mask.data, soft = Math.max(1, fuzziness * 0.5);
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    if (d[i + 3] === 0) continue;
    const dist = Math.max(Math.abs(d[i] - color[0]), Math.abs(d[i + 1] - color[1]), Math.abs(d[i + 2] - color[2]));
    if (dist <= fuzziness) m[p] = 255; else if (dist < fuzziness + soft) m[p] = Math.round(255 * (1 - (dist - fuzziness) / soft));
  }
  return mask;
}
/** A selection made of a layer's own opacity (what "select the layer's pixels" gives). */
export function fromAlpha(bmp, ox, oy, w, h, layerMask = null) {
  const mask = new Mask(w, h);
  for (let y = Math.max(0, oy); y < Math.min(h, oy + bmp.h); y++) {
    for (let x = Math.max(0, ox); x < Math.min(w, ox + bmp.w); x++) {
      const p = (y - oy) * bmp.w + (x - ox);
      let a = bmp.data[p * 4 + 3];
      if (layerMask) a = (a * layerMask.data[p]) / 255;
      mask.data[y * w + x] = a;
    }
  }
  return mask;
}
