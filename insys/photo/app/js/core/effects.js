// Layer effects: drop shadow, outer glow, outline and colour overlay. They are
// computed from the layer's shape and redrawn whenever the layer changes; the
// layer's own pixels are never touched.
import { Bitmap } from './pixels.js';
import { blurPlane } from './filters.js';
import { parseHex, clamp } from './color.js';

export const DEFAULT_FX = {
  shadow: { on: false, color: '#000000', opacity: 0.5, angle: 135, distance: 8, size: 8 },
  glow: { on: false, color: '#ffffff', opacity: 0.75, size: 12 },
  stroke: { on: false, color: '#000000', opacity: 1, size: 3 },
  overlay: { on: false, color: '#d768dc', opacity: 1 },
};
export const hasEffects = (layer) => !!(layer.fx && layer.bmp && Object.values(layer.fx).some((e) => e && e.on));
/** How far effects can reach outside the layer's own bitmap. */
export function effectsPad(fx) {
  if (!fx) return 0;
  let pad = 0;
  if (fx.shadow && fx.shadow.on) pad = Math.max(pad, fx.shadow.distance + fx.shadow.size * 2);
  if (fx.glow && fx.glow.on) pad = Math.max(pad, fx.glow.size * 2);
  if (fx.stroke && fx.stroke.on) pad = Math.max(pad, fx.stroke.size + 1);
  return Math.ceil(pad) + 2;
}

/** Squared distance from every cell to the nearest cell where `inside` is set (Felzenszwalb and Huttenlocher). */
function distanceSquared(inside, w, h) {
  const INF = 1e20, n = Math.max(w, h);
  const d = new Float32Array(w * h), f = new Float32Array(n), v = new Int32Array(n), z = new Float32Array(n + 1), out = new Float32Array(n);
  for (let i = 0; i < w * h; i++) d[i] = inside[i] ? 0 : INF;
  const pass = (len, get, set) => {
    for (let i = 0; i < len; i++) f[i] = get(i);
    let k = 0;
    v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s;
      do { const p = v[k]; s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p); } while (s <= z[k] && --k >= 0);
      k++;
      v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; const p = v[k]; out[q] = (q - p) * (q - p) + f[p]; }
    for (let i = 0; i < len; i++) set(i, out[i]);
  };
  for (let x = 0; x < w; x++) pass(h, (i) => d[i * w + x], (i, val) => { d[i * w + x] = val; });
  for (let y = 0; y < h; y++) pass(w, (i) => d[y * w + i], (i, val) => { d[y * w + i] = val; });
  return d;
}

/**
 * The pictures to draw under and over a layer for its effects:
 * { under: { bmp, x, y } or null, over: { bmp, x, y } or null }, positions in the picture.
 */
export function renderEffects(layer) {
  if (!hasEffects(layer)) return { under: null, over: null };
  const fx = layer.fx, src = layer.bmp, mask = layer.mask && layer.maskOn ? layer.mask : null;
  const pad = effectsPad(fx), w = src.w + pad * 2, h = src.h + pad * 2, n = w * h;
  // the layer's shape (its opacity, 0 to 255) on a padded plane
  const shape = new Float32Array(n);
  let any = false;
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      let a = src.data[(y * src.w + x) * 4 + 3];
      if (a && mask) a = (a * mask.data[y * src.w + x]) / 255;
      if (a) { shape[(y + pad) * w + x + pad] = a; any = true; }
    }
  }
  const result = { under: null, over: null };
  if (!any) return result;
  const needUnder = (fx.shadow && fx.shadow.on) || (fx.glow && fx.glow.on) || (fx.stroke && fx.stroke.on);
  if (needUnder) {
    const under = new Bitmap(w, h), ud = under.data, tmp = new Float32Array(n);
    const paint = (plane, color, opacity) => { // put a coloured plane on top of what is in `under`
      const c = parseHex(color) || [0, 0, 0];
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        const t = clamp(plane[i] / 255, 0, 1) * opacity;
        if (t <= 0) continue;
        const a0 = (ud[p + 3] / 255) * (1 - t), oa = t + a0;
        ud[p] = (c[0] * t + ud[p] * a0) / oa; ud[p + 1] = (c[1] * t + ud[p + 1] * a0) / oa; ud[p + 2] = (c[2] * t + ud[p + 2] * a0) / oa; ud[p + 3] = oa * 255;
      }
    };
    if (fx.shadow && fx.shadow.on) {
      const s = fx.shadow, a = (s.angle * Math.PI) / 180, dx = Math.round(-Math.cos(a) * s.distance), dy = Math.round(Math.sin(a) * s.distance);
      const plane = new Float32Array(n);
      for (let y = 0; y < h; y++) { const sy = y - dy; if (sy < 0 || sy >= h) continue; for (let x = 0; x < w; x++) { const sx = x - dx; if (sx >= 0 && sx < w) plane[y * w + x] = shape[sy * w + sx]; } }
      blurPlane(plane, w, h, s.size / 2, tmp);
      paint(plane, s.color, s.opacity);
    }
    if (fx.glow && fx.glow.on) {
      const g = fx.glow, plane = Float32Array.from(shape);
      blurPlane(plane, w, h, g.size / 2, tmp);
      for (let i = 0; i < n; i++) plane[i] = Math.min(255, plane[i] * 1.6); // a little stronger near the shape
      paint(plane, g.color, g.opacity);
    }
    if (fx.stroke && fx.stroke.on) {
      const s = fx.stroke, inside = new Uint8Array(n);
      for (let i = 0; i < n; i++) inside[i] = shape[i] >= 128 ? 1 : 0;
      const d2 = distanceSquared(inside, w, h), plane = new Float32Array(n);
      for (let i = 0; i < n; i++) plane[i] = clamp(s.size + 1 - Math.sqrt(d2[i]), 0, 1) * 255; // distances run between pixel centres, so the first pixel outside is at 1
      paint(plane, s.color, s.opacity);
    }
    result.under = { bmp: under, x: layer.x - pad, y: layer.y - pad };
  }
  if (fx.overlay && fx.overlay.on) {
    const c = parseHex(fx.overlay.color) || [0, 0, 0], over = new Bitmap(src.w, src.h), od = over.data, k = clamp(fx.overlay.opacity, 0, 1);
    for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
      const a = shape[(y + pad) * w + x + pad];
      if (!a) continue;
      const p = (y * src.w + x) * 4;
      od[p] = c[0]; od[p + 1] = c[1]; od[p + 2] = c[2]; od[p + 3] = a * k;
    }
    result.over = { bmp: over, x: layer.x, y: layer.y };
  }
  return result;
}
