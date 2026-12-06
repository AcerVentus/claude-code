// Filters: operations where a pixel's new value depends on its neighbours
// (blur, sharpen, noise, distortions and so on).
import { Bitmap, Mask } from './pixels.js';
import { clamp, rng } from './color.js';

const range = (name, label, min, max, def, step = 1, unit = '', px = false) => ({ name, label, type: 'range', min, max, def, step, unit, px });

export function isOpaque(bmp) {
  const d = bmp.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return false;
  return true;
}

// ---- blur of one plane of numbers -----------------------------------------------
function boxSizes(sigma, n = 3) {
  const ideal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(ideal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}
/** One box blur pass along rows (horizontal = true) or columns, edges repeated. */
function boxPass(src, dst, w, h, r, horizontal) {
  const len = horizontal ? w : h, lines = horizontal ? h : w, step = horizontal ? 1 : w, lineStep = horizontal ? w : 1;
  const k = 1 / (2 * r + 1);
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    const first = src[base], last = src[base + (len - 1) * step];
    let acc = first * r; // the part of the first window that lies before the line starts
    for (let i = 0; i < r; i++) acc += src[base + Math.min(i, len - 1) * step];
    for (let i = 0; i < len; i++) {
      const add = i + r < len ? src[base + (i + r) * step] : last;
      acc += add;
      dst[base + i * step] = acc * k;
      const sub = i - r >= 0 ? src[base + (i - r) * step] : first;
      acc -= sub;
    }
  }
}
function kernelPass(src, dst, w, h, kernel, horizontal) {
  const r = (kernel.length - 1) / 2, len = horizontal ? w : h, lines = horizontal ? h : w, step = horizontal ? 1 : w, lineStep = horizontal ? w : 1;
  for (let l = 0; l < lines; l++) {
    const base = l * lineStep;
    for (let i = 0; i < len; i++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) { const j = i + k; acc += src[base + (j < 0 ? 0 : j >= len ? len - 1 : j) * step] * kernel[k + r]; }
      dst[base + i * step] = acc;
    }
  }
}
/** Gaussian blur of a Float32Array plane, in place. `tmp` is scratch space of the same size. */
export function blurPlane(plane, w, h, sigma, tmp) {
  if (!(sigma > 0.05)) return plane;
  if (sigma <= 2) {
    const r = Math.max(1, Math.ceil(sigma * 3)), kernel = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) { kernel[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += kernel[i + r]; }
    for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
    kernelPass(plane, tmp, w, h, kernel, true);
    kernelPass(tmp, plane, w, h, kernel, false);
    return plane;
  }
  const sizes = boxSizes(sigma);
  for (const s of sizes) { boxPass(plane, tmp, w, h, (s - 1) / 2, true); plane.set(tmp); }
  for (const s of sizes) { boxPass(plane, tmp, w, h, (s - 1) / 2, false); plane.set(tmp); }
  return plane;
}

/** Gaussian blur. `sigma` is the radius in pixels (the standard deviation). */
export function gaussianBlur(bmp, sigma) {
  const { w, h } = bmp, n = w * h, d = bmp.data;
  const out = new Bitmap(w, h), od = out.data;
  if (!(sigma > 0.05)) { od.set(d); return out; }
  const plane = new Float32Array(n), tmp = new Float32Array(n);
  const opaque = isOpaque(bmp);
  let alpha = null;
  if (!opaque) {
    alpha = new Float32Array(n);
    for (let i = 0; i < n; i++) alpha[i] = d[i * 4 + 3];
    blurPlane(alpha, w, h, sigma, tmp);
  }
  for (let c = 0; c < 3; c++) {
    if (opaque) for (let i = 0; i < n; i++) plane[i] = d[i * 4 + c];
    else for (let i = 0; i < n; i++) plane[i] = (d[i * 4 + c] * d[i * 4 + 3]) / 255;
    blurPlane(plane, w, h, sigma, tmp);
    if (opaque) for (let i = 0; i < n; i++) od[i * 4 + c] = plane[i];
    else for (let i = 0; i < n; i++) od[i * 4 + c] = alpha[i] > 0.001 ? (plane[i] * 255) / alpha[i] : 0;
  }
  if (opaque) for (let i = 0; i < n; i++) od[i * 4 + 3] = 255; else for (let i = 0; i < n; i++) od[i * 4 + 3] = alpha[i];
  return out;
}
/** Soften a mask (used for "feather"). */
export function blurMask(mask, sigma) {
  const { w, h } = mask, n = w * h;
  const plane = Float32Array.from(mask.data);
  blurPlane(plane, w, h, sigma, new Float32Array(n));
  const out = new Mask(w, h);
  for (let i = 0; i < n; i++) out.data[i] = plane[i] < 0 ? 0 : plane[i] > 255 ? 255 : Math.round(plane[i]);
  return out;
}

function boxBlur(bmp, radius) {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return bmp.clone();
  const { w, h } = bmp, n = w * h, d = bmp.data, out = new Bitmap(w, h), od = out.data;
  const plane = new Float32Array(n), tmp = new Float32Array(n), alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) alpha[i] = d[i * 4 + 3];
  boxPass(alpha, tmp, w, h, r, true); boxPass(tmp, alpha, w, h, r, false);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < n; i++) plane[i] = (d[i * 4 + c] * d[i * 4 + 3]) / 255;
    boxPass(plane, tmp, w, h, r, true); boxPass(tmp, plane, w, h, r, false);
    for (let i = 0; i < n; i++) od[i * 4 + c] = alpha[i] > 0.001 ? (plane[i] * 255) / alpha[i] : 0;
  }
  for (let i = 0; i < n; i++) od[i * 4 + 3] = alpha[i];
  return out;
}

function motionBlur(bmp, distance, angleDeg) {
  const n = Math.max(1, Math.round(distance));
  if (n <= 1) return bmp.clone();
  const { w, h } = bmp, d = bmp.data, out = new Bitmap(w, h), od = out.data;
  const a = (angleDeg * Math.PI) / 180, cx = Math.cos(a), cy = -Math.sin(a);
  const dx = new Int32Array(n), dy = new Int32Array(n);
  for (let i = 0; i < n; i++) { const t = i - (n - 1) / 2; dx[i] = Math.round(cx * t); dy[i] = Math.round(cy * t); }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, al = 0;
      for (let i = 0; i < n; i++) {
        let sx = x + dx[i], sy = y + dy[i];
        sx = sx < 0 ? 0 : sx >= w ? w - 1 : sx; sy = sy < 0 ? 0 : sy >= h ? h - 1 : sy;
        const p = (sy * w + sx) * 4, pa = d[p + 3];
        r += d[p] * pa; g += d[p + 1] * pa; b += d[p + 2] * pa; al += pa;
      }
      const o = (y * w + x) * 4;
      if (al > 0) { od[o] = r / al; od[o + 1] = g / al; od[o + 2] = b / al; od[o + 3] = al / n; }
    }
  }
  return out;
}

/** Sample with smooth interpolation; positions outside take the nearest edge pixel. Result in `out` (premultiplied sums). */
function sampleInto(d, w, h, u, v, out) {
  u = u < 0 ? 0 : u > w - 1 ? w - 1 : u; v = v < 0 ? 0 : v > h - 1 ? h - 1 : v;
  const x0 = Math.floor(u), y0 = Math.floor(v), x1 = x0 + 1 < w ? x0 + 1 : x0, y1 = y0 + 1 < h ? y0 + 1 : y0, fx = u - x0, fy = v - y0;
  let r = 0, g = 0, b = 0, a = 0;
  let p = (y0 * w + x0) * 4, k = (1 - fx) * (1 - fy) * d[p + 3]; r += d[p] * k; g += d[p + 1] * k; b += d[p + 2] * k; a += k;
  p = (y0 * w + x1) * 4; k = fx * (1 - fy) * d[p + 3]; r += d[p] * k; g += d[p + 1] * k; b += d[p + 2] * k; a += k;
  p = (y1 * w + x0) * 4; k = (1 - fx) * fy * d[p + 3]; r += d[p] * k; g += d[p + 1] * k; b += d[p + 2] * k; a += k;
  p = (y1 * w + x1) * 4; k = fx * fy * d[p + 3]; r += d[p] * k; g += d[p + 1] * k; b += d[p + 2] * k; a += k;
  out[0] = r; out[1] = g; out[2] = b; out[3] = a;
}
/** Build a picture by asking, for every pixel, where in the original it comes from. */
function remap(bmp, where) {
  const { w, h } = bmp, d = bmp.data, out = new Bitmap(w, h), od = out.data, s = [0, 0, 0, 0], uv = [0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      where(x, y, uv);
      sampleInto(d, w, h, uv[0], uv[1], s);
      const o = (y * w + x) * 4;
      if (s[3] > 0.001) { od[o] = s[0] / s[3]; od[o + 1] = s[1] / s[3]; od[o + 2] = s[2] / s[3]; od[o + 3] = s[3]; }
    }
  }
  return out;
}

function zoomBlur(bmp, amount) {
  const { w, h } = bmp, d = bmp.data, out = new Bitmap(w, h), od = out.data, s = [0, 0, 0, 0];
  const cx = (w - 1) / 2, cy = (h - 1) / 2, k = clamp(amount, 0, 100) / 100 * 0.35;
  const steps = Math.max(2, Math.min(48, Math.round(4 + Math.hypot(w, h) * k * 0.05)));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let i = 0; i < steps; i++) {
        const t = 1 - (k * i) / (steps - 1);
        sampleInto(d, w, h, cx + (x - cx) * t, cy + (y - cy) * t, s);
        r += s[0]; g += s[1]; b += s[2]; a += s[3];
      }
      const o = (y * w + x) * 4;
      if (a > 0.001) { od[o] = r / a; od[o + 1] = g / a; od[o + 2] = b / a; od[o + 3] = a / steps; }
    }
  }
  return out;
}

function unsharpMask(bmp, amountPct, radius, threshold = 0) {
  const blurred = gaussianBlur(bmp, radius), d = bmp.data, bd = blurred.data, out = new Bitmap(bmp.w, bmp.h), od = out.data, k = amountPct / 100;
  for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const diff = d[i + c] - bd[i + c];
      od[i + c] = Math.abs(diff) >= threshold ? d[i + c] + diff * k : d[i + c];
    }
    od[i + 3] = d[i + 3];
  }
  return out;
}

function addNoise(bmp, amountPct, gaussian, mono, seed) {
  const out = bmp.clone(), d = out.data, rand = rng(seed || 1), k = (clamp(amountPct, 0, 400) / 100) * 255;
  const next = gaussian ? () => ((rand() + rand() + rand() + rand()) / 4 - 0.5) * 2 * k : () => (rand() - 0.5) * k;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    if (mono) { const n = next(); d[i] += n; d[i + 1] += n; d[i + 2] += n; } else { d[i] += next(); d[i + 1] += next(); d[i + 2] += next(); }
  }
  return out;
}

/** Median of the square of pixels around each pixel: removes specks while keeping edges. */
function median(bmp, radius) {
  const r = clamp(Math.round(radius), 1, 20), { w, h } = bmp, d = bmp.data, out = bmp.clone(), od = out.data;
  const hist = new Int32Array(256), side = 2 * r + 1, half = (side * side) >> 1;
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h; y++) {
      hist.fill(0);
      let med = 0, below = 0; // below = how many values in the window are < med
      const addCol = (x, sign) => {
        const xx = x < 0 ? 0 : x >= w ? w - 1 : x;
        for (let dy = -r; dy <= r; dy++) {
          const yy = y + dy < 0 ? 0 : y + dy >= h ? h - 1 : y + dy;
          const v = d[(yy * w + xx) * 4 + c];
          hist[v] += sign;
          if (v < med) below += sign;
        }
      };
      for (let x = -r; x <= r; x++) addCol(x, 1);
      for (let x = 0; x < w; x++) {
        if (x > 0) { addCol(x + r, 1); addCol(x - r - 1, -1); }
        while (below > half) { med--; below -= hist[med]; }
        while (below + hist[med] <= half) { below += hist[med]; med++; }
        od[(y * w + x) * 4 + c] = med;
      }
    }
  }
  return out;
}

function pixelate(bmp, size) {
  const s = Math.max(1, Math.round(size));
  if (s === 1) return bmp.clone();
  const { w, h } = bmp, d = bmp.data, out = new Bitmap(w, h), od = out.data;
  for (let by = 0; by < h; by += s) {
    for (let bx = 0; bx < w; bx += s) {
      const ex = Math.min(w, bx + s), ey = Math.min(h, by + s);
      let r = 0, g = 0, b = 0, a = 0;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) { const p = (y * w + x) * 4, pa = d[p + 3]; r += d[p] * pa; g += d[p + 1] * pa; b += d[p + 2] * pa; a += pa; }
      const cnt = (ex - bx) * (ey - by), fr = a ? r / a : 0, fg = a ? g / a : 0, fb = a ? b / a : 0, fa = a / cnt;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) { const p = (y * w + x) * 4; od[p] = fr; od[p + 1] = fg; od[p + 2] = fb; od[p + 3] = fa; }
    }
  }
  return out;
}

function findEdges(bmp) {
  const { w, h } = bmp, d = bmp.data, out = new Bitmap(w, h), od = out.data;
  const at = (x, y, c) => d[((y < 0 ? 0 : y >= h ? h - 1 : y) * w + (x < 0 ? 0 : x >= w ? w - 1 : x)) * 4 + c];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const gx = -at(x - 1, y - 1, c) - 2 * at(x - 1, y, c) - at(x - 1, y + 1, c) + at(x + 1, y - 1, c) + 2 * at(x + 1, y, c) + at(x + 1, y + 1, c);
        const gy = -at(x - 1, y - 1, c) - 2 * at(x, y - 1, c) - at(x + 1, y - 1, c) + at(x - 1, y + 1, c) + 2 * at(x, y + 1, c) + at(x + 1, y + 1, c);
        od[o + c] = 255 - Math.hypot(gx, gy);
      }
      od[o + 3] = d[o + 3];
    }
  }
  return out;
}

function emboss(bmp, angleDeg, height, amountPct) {
  const { w, h } = bmp, d = bmp.data, out = new Bitmap(w, h), od = out.data;
  const a = (angleDeg * Math.PI) / 180, dx = Math.round(Math.cos(a) * height), dy = Math.round(-Math.sin(a) * height), k = amountPct / 100;
  const lumAt = (x, y) => { const p = ((y < 0 ? 0 : y >= h ? h - 1 : y) * w + (x < 0 ? 0 : x >= w ? w - 1 : x)) * 4; return 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]; };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, v = 128 + (lumAt(x + dx, y + dy) - lumAt(x - dx, y - dy)) * k;
      od[o] = od[o + 1] = od[o + 2] = v; od[o + 3] = d[o + 3];
    }
  }
  return out;
}

function vignette(bmp, amountPct, midpointPct, featherPct) {
  const { w, h } = bmp, out = bmp.clone(), od = out.data;
  const cx = (w - 1) / 2, cy = (h - 1) / 2, maxD = Math.hypot(cx, cy) || 1;
  const k = clamp(amountPct, -100, 100) / 100, start = clamp(midpointPct, 0, 100) / 100, span = Math.max(0.01, (clamp(featherPct, 0, 100) / 100) * (1.2 - start) + 0.01);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let t = (Math.hypot(x - cx, y - cy) / maxD - start) / span;
      if (t <= 0) continue;
      t = t >= 1 ? 1 : t * t * (3 - 2 * t);
      const o = (y * w + x) * 4;
      if (k >= 0) { const f = 1 - k * t; od[o] *= f; od[o + 1] *= f; od[o + 2] *= f; }
      else { const f = -k * t; od[o] += (255 - od[o]) * f; od[o + 1] += (255 - od[o + 1]) * f; od[o + 2] += (255 - od[o + 2]) * f; }
    }
  }
  return out;
}

function highPass(bmp, radius) {
  const blurred = gaussianBlur(bmp, radius), d = bmp.data, bd = blurred.data, out = new Bitmap(bmp.w, bmp.h), od = out.data;
  for (let i = 0; i < d.length; i += 4) { od[i] = 128 + d[i] - bd[i]; od[i + 1] = 128 + d[i + 1] - bd[i + 1]; od[i + 2] = 128 + d[i + 2] - bd[i + 2]; od[i + 3] = d[i + 3]; }
  return out;
}

function glow(bmp, radius, strengthPct) {
  const blurred = gaussianBlur(bmp, radius), d = bmp.data, bd = blurred.data, out = new Bitmap(bmp.w, bmp.h), od = out.data, k = clamp(strengthPct, 0, 100) / 100;
  for (let i = 0; i < d.length; i += 4) {
    for (let c = 0; c < 3; c++) { const a = d[i + c] / 255, b = (bd[i + c] / 255) * k; od[i + c] = (a + b - a * b) * 255; }
    od[i + 3] = d[i + 3];
  }
  return out;
}

function twirl(bmp, angleDeg, radiusPct) {
  const { w, h } = bmp, cx = (w - 1) / 2, cy = (h - 1) / 2, rad = (Math.min(w, h) / 2) * (clamp(radiusPct, 1, 200) / 100), ang = (angleDeg * Math.PI) / 180;
  return remap(bmp, (x, y, uv) => {
    const dx = x - cx, dy = y - cy, dist = Math.hypot(dx, dy);
    if (dist >= rad) { uv[0] = x; uv[1] = y; return; }
    const t = 1 - dist / rad, a = ang * t * t, c = Math.cos(a), s = Math.sin(a);
    uv[0] = cx + dx * c - dy * s; uv[1] = cy + dx * s + dy * c;
  });
}
function ripple(bmp, amplitude, wavelength) {
  const wl = Math.max(2, wavelength), k = (2 * Math.PI) / wl;
  return remap(bmp, (x, y, uv) => { uv[0] = x + Math.sin(y * k) * amplitude; uv[1] = y + Math.sin(x * k) * amplitude; });
}
function bulge(bmp, amountPct, radiusPct) {
  const { w, h } = bmp, cx = (w - 1) / 2, cy = (h - 1) / 2, rad = (Math.min(w, h) / 2) * (clamp(radiusPct, 1, 200) / 100), amt = clamp(amountPct, -100, 100) / 100;
  return remap(bmp, (x, y, uv) => {
    const dx = x - cx, dy = y - cy, dist = Math.hypot(dx, dy);
    if (dist >= rad || dist === 0) { uv[0] = x; uv[1] = y; return; }
    const t = dist / rad, f = amt >= 0 ? Math.pow(t, 1 + amt * 1.5) / t : Math.pow(t, 1 / (1 - amt * 1.5)) / t;
    uv[0] = cx + dx * f; uv[1] = cy + dy * f;
  });
}

function halftone(bmp, size, angleDeg) {
  const { w, h } = bmp, d = bmp.data, out = new Bitmap(w, h), od = out.data;
  const s = Math.max(2, size), a = (angleDeg * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // position inside the rotated grid of dots, and the centre of the dot this pixel belongs to
      const u = x * ca + y * sa, v = -x * sa + y * ca;
      const cu = (Math.floor(u / s) + 0.5) * s, cv = (Math.floor(v / s) + 0.5) * s;
      const px = Math.round(cu * ca - cv * sa), py = Math.round(cu * sa + cv * ca);
      const p = ((py < 0 ? 0 : py >= h ? h - 1 : py) * w + (px < 0 ? 0 : px >= w ? w - 1 : px)) * 4;
      const dark = 1 - (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]) / 255;
      const rDot = Math.sqrt(dark) * s * 0.72, dist = Math.hypot(u - cu, v - cv);
      const cover = clamp(rDot - dist + 0.5, 0, 1), o = (y * w + x) * 4;
      od[o] = od[o + 1] = od[o + 2] = 255 * (1 - cover); od[o + 3] = d[o + 3];
    }
  }
  return out;
}

export const FILTERS = {
  'gaussian-blur': { label: 'Gaussian blur', group: 'Blur', params: [range('radius', 'Radius', 0.1, 250, 4, 0.1, ' px', true)], apply: (b, p) => gaussianBlur(b, p.radius) },
  'box-blur': { label: 'Box blur', group: 'Blur', params: [range('radius', 'Radius', 1, 200, 5, 1, ' px', true)], apply: (b, p) => boxBlur(b, p.radius) },
  'motion-blur': { label: 'Motion blur', group: 'Blur', params: [range('distance', 'Distance', 1, 400, 20, 1, ' px', true), range('angle', 'Angle', -180, 180, 0, 1, '°')], apply: (b, p) => motionBlur(b, p.distance, p.angle) },
  'zoom-blur': { label: 'Zoom blur', group: 'Blur', params: [range('amount', 'Amount', 1, 100, 20, 1, '%')], apply: (b, p) => zoomBlur(b, p.amount) },
  sharpen: { label: 'Sharpen', group: 'Sharpen', params: [range('amount', 'Amount', 1, 300, 60, 1, '%')], apply: (b, p) => unsharpMask(b, p.amount, 1, 0) },
  'unsharp-mask': { label: 'Unsharp mask', group: 'Sharpen', params: [range('amount', 'Amount', 1, 500, 100, 1, '%'), range('radius', 'Radius', 0.1, 100, 2, 0.1, ' px', true), range('threshold', 'Threshold', 0, 255, 0)], apply: (b, p) => unsharpMask(b, p.amount, p.radius, p.threshold) },
  'high-pass': { label: 'High pass', group: 'Sharpen', params: [range('radius', 'Radius', 0.1, 250, 10, 0.1, ' px', true)], apply: (b, p) => highPass(b, p.radius) },
  'add-noise': { label: 'Add noise', group: 'Noise', params: [range('amount', 'Amount', 0.5, 100, 10, 0.5, '%'), { name: 'gaussian', label: 'Natural spread (most grains are faint)', type: 'bool', def: true }, { name: 'mono', label: 'Grey grain only', type: 'bool', def: false }, { name: 'seed', type: 'hidden', def: 1 }], apply: (b, p) => addNoise(b, p.amount, p.gaussian, p.mono, p.seed) },
  median: { label: 'Reduce noise (median)', group: 'Noise', params: [range('radius', 'Radius', 1, 20, 1, 1, ' px', true)], apply: (b, p) => median(b, p.radius) },
  pixelate: { label: 'Pixelate', group: 'Stylise', params: [range('size', 'Block size', 2, 200, 10, 1, ' px', true)], apply: (b, p) => pixelate(b, p.size) },
  halftone: { label: 'Halftone dots', group: 'Stylise', params: [range('size', 'Dot spacing', 3, 100, 8, 1, ' px', true), range('angle', 'Angle', 0, 90, 45, 1, '°')], apply: (b, p) => halftone(b, p.size, p.angle) },
  'find-edges': { label: 'Find edges', group: 'Stylise', params: [], apply: (b) => findEdges(b) },
  emboss: { label: 'Emboss', group: 'Stylise', params: [range('angle', 'Angle', -180, 180, 135, 1, '°'), range('height', 'Height', 1, 20, 2, 1, ' px', true), range('amount', 'Amount', 1, 500, 100, 1, '%')], apply: (b, p) => emboss(b, p.angle, p.height, p.amount) },
  glow: { label: 'Soft glow', group: 'Stylise', params: [range('radius', 'Radius', 1, 100, 12, 0.5, ' px', true), range('strength', 'Strength', 0, 100, 60, 1, '%')], apply: (b, p) => glow(b, p.radius, p.strength) },
  vignette: { label: 'Vignette', group: 'Stylise', params: [range('amount', 'Amount (negative lightens)', -100, 100, 50), range('midpoint', 'Start', 0, 100, 40, 1, '%'), range('feather', 'Softness', 0, 100, 70, 1, '%')], apply: (b, p) => vignette(b, p.amount, p.midpoint, p.feather) },
  twirl: { label: 'Twirl', group: 'Distort', params: [range('angle', 'Angle', -720, 720, 120, 1, '°'), range('radius', 'Size', 1, 200, 100, 1, '%')], apply: (b, p) => twirl(b, p.angle, p.radius) },
  bulge: { label: 'Bulge and pinch', group: 'Distort', params: [range('amount', 'Amount (negative pinches)', -100, 100, 50), range('radius', 'Size', 1, 200, 100, 1, '%')], apply: (b, p) => bulge(b, p.amount, p.radius) },
  ripple: { label: 'Ripple', group: 'Distort', params: [range('amplitude', 'Height', 0, 100, 6, 0.5, ' px', true), range('wavelength', 'Wave length', 2, 400, 40, 1, ' px', true)], apply: (b, p) => ripple(b, p.amplitude, p.wavelength) },
};
export const FILTER_GROUPS = ['Blur', 'Sharpen', 'Noise', 'Stylise', 'Distort'];

export function filterDefaults(type) {
  const def = FILTERS[type];
  if (!def) throw new Error(`Unknown filter "${type}"`);
  return Object.fromEntries(def.params.map((p) => [p.name, p.def]));
}
/** Run a filter. `scale` shrinks the pixel-sized settings, for previews on a smaller copy. */
export function applyFilter(type, params, bmp, scale = 1) {
  const def = FILTERS[type];
  if (!def) throw new Error(`Unknown filter "${type}"`);
  const p = { ...filterDefaults(type), ...(params || {}) };
  if (scale !== 1) for (const d of def.params) if (d.px) p[d.name] = Math.max(d.name === 'size' || d.name === 'wavelength' ? 2 : 0.05, p[d.name] * scale);
  return def.apply(bmp, p);
}
