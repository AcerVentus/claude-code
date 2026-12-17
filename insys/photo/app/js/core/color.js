// Colour conversions. Channels are 0 to 255 unless a function says otherwise.

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const clamp8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
export const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

/** "#rrggbb", "#rgb" or "#rrggbbaa" to [r, g, b, a]; null when the text is not a colour. */
export function parseHex(text) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(text).trim());
  if (!m) return null;
  let s = m[1];
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  const n = parseInt(s.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, s.length === 8 ? parseInt(s.slice(6), 16) : 255];
}
export const toHex = (c) => '#' + [c[0], c[1], c[2]].map((v) => clamp8(v).toString(16).padStart(2, '0')).join('');

/** r, g, b in 0..255 to h in 0..360, s and v in 0..1. */
export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6; else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : d / max, max];
}
export function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; } else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
  return [clamp8((r + m) * 255), clamp8((g + m) * 255), clamp8((b + m) * 255)];
}

/** r, g, b in 0..255 to h in 0..360, s and l in 0..1. Writes into `out` to avoid allocating per pixel. */
export function rgbToHsl(r, g, b, out = [0, 0, 0]) {
  r /= 255; g /= 255; b /= 255;
  const max = r > g ? (r > b ? r : b) : (g > b ? g : b), min = r < g ? (r < b ? r : b) : (g < b ? g : b);
  const l = (max + min) / 2, d = max - min;
  let h = 0, s = 0;
  if (d > 1e-9) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0); else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60;
  }
  out[0] = h; out[1] = s; out[2] = l;
  return out;
}
function hue2rgb(p, q, t) {
  if (t < 0) t += 1; else if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}
/** h in degrees, s and l in 0..1, to r, g, b in 0..255 (not rounded). */
export function hslToRgb(h, s, l, out = [0, 0, 0]) {
  if (s <= 0) { out[0] = out[1] = out[2] = l * 255; return out; }
  h = (((h % 360) + 360) % 360) / 360;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  out[0] = hue2rgb(p, q, h + 1 / 3) * 255; out[1] = hue2rgb(p, q, h) * 255; out[2] = hue2rgb(p, q, h - 1 / 3) * 255;
  return out;
}

export const srgbToLinear = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
export const linearToSrgb = (v) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/** A small repeatable random number generator (mulberry32), so that "Add noise" can be tested. */
export function rng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
