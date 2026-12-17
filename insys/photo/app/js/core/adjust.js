// Colour and tone adjustments. Each one changes every pixel by itself (it
// never looks at neighbours), which is why the same code serves both the
// Image, Adjustments commands and the adjustment layers.
import { clamp, clamp8, rgbToHsl, hslToRgb, srgbToLinear, linearToSrgb, parseHex } from './color.js';

const range = (name, label, min, max, def, step = 1, unit = '') => ({ name, label, type: 'range', min, max, def, step, unit });

/** The straight line from (0,0) to (255,255): a curve that changes nothing. */
export const IDENTITY_CURVE = [[0, 0], [255, 255]];

/** A smooth curve through the points (monotone cubic), as a table of 256 values. */
export function curveLut(points) {
  const pts = [...(points && points.length ? points : IDENTITY_CURVE)].map((p) => [clamp(p[0], 0, 255), clamp(p[1], 0, 255)]).sort((a, b) => a[0] - b[0]);
  const xs = [], ys = [];
  for (const p of pts) { if (xs.length && p[0] === xs[xs.length - 1]) ys[ys.length - 1] = p[1]; else { xs.push(p[0]); ys.push(p[1]); } }
  const n = xs.length, lut = new Uint8Array(256);
  if (n === 1) { lut.fill(clamp8(ys[0])); return lut; }
  const d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) { // keep it from overshooting (Fritsch and Carlson)
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  let seg = 0;
  for (let x = 0; x < 256; x++) {
    if (x <= xs[0]) { lut[x] = clamp8(ys[0]); continue; }
    if (x >= xs[n - 1]) { lut[x] = clamp8(ys[n - 1]); continue; }
    while (x > xs[seg + 1]) seg++;
    const h = xs[seg + 1] - xs[seg], t = (x - xs[seg]) / h, t2 = t * t, t3 = t2 * t;
    lut[x] = clamp8((2 * t3 - 3 * t2 + 1) * ys[seg] + (t3 - 2 * t2 + t) * h * m[seg] + (-2 * t3 + 3 * t2) * ys[seg + 1] + (t3 - t2) * h * m[seg + 1]);
  }
  return lut;
}

const lutFrom = (fn) => { const l = new Uint8Array(256); for (let i = 0; i < 256; i++) l[i] = clamp8(fn(i)); return l; };
const compose = (first, then) => { const l = new Uint8Array(256); for (let i = 0; i < 256; i++) l[i] = then[first[i]]; return l; };
const levelsLut = (inB, inW, gamma, outB, outW) => {
  inW = Math.max(inW, inB + 1); gamma = clamp(gamma || 1, 0.1, 9.99);
  return lutFrom((v) => outB + (outW - outB) * Math.pow(clamp((v - inB) / (inW - inB), 0, 1), 1 / gamma));
};

/**
 * Every adjustment: its name in the menus, the settings it takes, and one of
 *   luts(p)  -> { r, g, b } tables of 256 values, or
 *   pixel(p) -> a function (data, from, to) that changes the pixels in place.
 * Alpha is never changed.
 */
export const ADJUSTMENTS = {
  'brightness-contrast': {
    label: 'Brightness and contrast',
    params: [range('brightness', 'Brightness', -100, 100, 0), range('contrast', 'Contrast', -100, 100, 0)],
    luts(p) {
      const c = clamp(p.contrast, -100, 100) * 1.275, f = (259 * (c + 255)) / (255 * (259 - c)), b = clamp(p.brightness, -100, 100) * 1.275;
      const l = lutFrom((v) => f * (v - 128) + 128 + b);
      return { r: l, g: l, b: l };
    },
  },
  levels: {
    label: 'Levels',
    params: [
      { name: 'channel', label: 'Channel', type: 'select', def: 'rgb', options: [['rgb', 'All colours'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue']] },
      range('inBlack', 'Black point', 0, 253, 0), range('gamma', 'Midtones', 0.1, 9.99, 1, 0.01), range('inWhite', 'White point', 2, 255, 255),
      range('outBlack', 'Output black', 0, 255, 0), range('outWhite', 'Output white', 0, 255, 255),
    ],
    histogram: true,
    luts(p) {
      const l = levelsLut(p.inBlack, p.inWhite, p.gamma, p.outBlack, p.outWhite), id = lutFrom((v) => v);
      const ch = p.channel || 'rgb';
      return { r: ch === 'rgb' || ch === 'r' ? l : id, g: ch === 'rgb' || ch === 'g' ? l : id, b: ch === 'rgb' || ch === 'b' ? l : id };
    },
  },
  curves: {
    label: 'Curves',
    params: [{ name: 'curves', label: 'Curve', type: 'curves', def: { rgb: IDENTITY_CURVE, r: IDENTITY_CURVE, g: IDENTITY_CURVE, b: IDENTITY_CURVE } }],
    histogram: true,
    luts(p) {
      const c = p.curves || {}, all = curveLut(c.rgb);
      return { r: compose(curveLut(c.r), all), g: compose(curveLut(c.g), all), b: compose(curveLut(c.b), all) };
    },
  },
  exposure: {
    label: 'Exposure',
    params: [range('exposure', 'Exposure', -5, 5, 0, 0.01, ' stops'), range('offset', 'Offset', -0.5, 0.5, 0, 0.001), range('gamma', 'Gamma', 0.1, 9.99, 1, 0.01)],
    luts(p) {
      const gain = Math.pow(2, p.exposure), g = 1 / clamp(p.gamma || 1, 0.1, 9.99);
      const l = lutFrom((v) => linearToSrgb(Math.pow(Math.max(0, srgbToLinear(v) * gain + p.offset), g)));
      return { r: l, g: l, b: l };
    },
  },
  'hue-saturation': {
    label: 'Hue and saturation',
    params: [range('hue', 'Hue', -180, 180, 0, 1, '°'), range('saturation', 'Saturation', -100, 100, 0), range('lightness', 'Lightness', -100, 100, 0), { name: 'colorize', label: 'Colourise (one hue for the whole picture)', type: 'bool', def: false }],
    pixel(p) {
      const dh = p.hue, ds = p.saturation / 100, dl = p.lightness / 100, colorize = !!p.colorize;
      const hsl = [0, 0, 0], rgb = [0, 0, 0];
      return (d, from, to) => {
        for (let i = from; i < to; i += 4) {
          rgbToHsl(d[i], d[i + 1], d[i + 2], hsl);
          let h, s;
          if (colorize) { h = ((dh % 360) + 360) % 360; s = clamp(0.25 + ds * 0.75 + (ds > 0 ? ds * 0.5 : 0), 0, 1); }
          else { h = hsl[0] + dh; s = hsl[1] * (1 + (ds > 0 ? ds * 2 : ds)); }
          hslToRgb(h, clamp(s, 0, 1), hsl[2], rgb);
          let r = rgb[0], g = rgb[1], b = rgb[2];
          if (dl > 0) { r += (255 - r) * dl; g += (255 - g) * dl; b += (255 - b) * dl; } else if (dl < 0) { r *= 1 + dl; g *= 1 + dl; b *= 1 + dl; }
          d[i] = r; d[i + 1] = g; d[i + 2] = b;
        }
      };
    },
  },
  vibrance: {
    label: 'Vibrance',
    params: [range('vibrance', 'Vibrance', -100, 100, 0), range('saturation', 'Saturation', -100, 100, 0)],
    pixel(p) {
      const vib = p.vibrance / 100, sat = p.saturation / 100;
      return (d, from, to) => {
        for (let i = from; i < to; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          const max = Math.max(r, g, b), min = Math.min(r, g, b), cur = max === 0 ? 0 : (max - min) / max;
          // vibrance pushes dull colours more than colours that are already strong
          const k = 1 + sat + vib * (vib > 0 ? 1 - cur : 1) * (1 - cur * 0.5);
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          d[i] = l + (r - l) * k; d[i + 1] = l + (g - l) * k; d[i + 2] = l + (b - l) * k;
        }
      };
    },
  },
  'color-balance': {
    label: 'Colour balance',
    params: [
      { name: 'tones', label: 'Tones', type: 'select', def: 'midtones', options: [['shadows', 'Shadows'], ['midtones', 'Midtones'], ['highlights', 'Highlights']] },
      range('cyanRed', 'Cyan to red', -100, 100, 0), range('magentaGreen', 'Magenta to green', -100, 100, 0), range('yellowBlue', 'Yellow to blue', -100, 100, 0),
      { name: 'keepLuminosity', label: 'Keep the brightness', type: 'bool', def: true },
    ],
    pixel(p) {
      const amt = [p.cyanRed * 0.6, p.magentaGreen * 0.6, p.yellowBlue * 0.6], tones = p.tones || 'midtones', keep = p.keepLuminosity !== false;
      const wgt = new Float32Array(256);
      for (let v = 0; v < 256; v++) {
        const t = v / 255;
        wgt[v] = tones === 'shadows' ? clamp(1 - t * 1.6, 0, 1) ** 1.2 : tones === 'highlights' ? clamp(t * 1.6 - 0.6, 0, 1) ** 1.2 : Math.max(0, 1 - Math.abs(t - 0.5) * 2) ** 0.7;
      }
      return (d, from, to) => {
        for (let i = from; i < to; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          const l = 0.299 * r + 0.587 * g + 0.114 * b, k = wgt[Math.round(l)];
          let nr = r + amt[0] * k, ng = g + amt[1] * k, nb = b + amt[2] * k;
          if (keep) { const dl = l - (0.299 * nr + 0.587 * ng + 0.114 * nb); nr += dl; ng += dl; nb += dl; }
          d[i] = nr; d[i + 1] = ng; d[i + 2] = nb;
        }
      };
    },
  },
  temperature: {
    label: 'Temperature and tint',
    params: [range('temperature', 'Temperature (blue to yellow)', -100, 100, 0), range('tint', 'Tint (green to magenta)', -100, 100, 0)],
    luts(p) {
      const t = p.temperature / 100, n = p.tint / 100;
      return { r: lutFrom((v) => v * (1 + 0.3 * t + 0.12 * n)), g: lutFrom((v) => v * (1 - 0.18 * n)), b: lutFrom((v) => v * (1 - 0.3 * t + 0.12 * n)) };
    },
  },
  'black-white': {
    label: 'Black and white',
    params: [range('red', 'Reds', -200, 300, 30, 1, '%'), range('green', 'Greens', -200, 300, 59, 1, '%'), range('blue', 'Blues', -200, 300, 11, 1, '%'),
      { name: 'tint', label: 'Tint with a colour', type: 'bool', def: false }, { name: 'tintColor', label: 'Tint colour', type: 'color', def: '#e1c9a0' }],
    pixel(p) {
      const wr = p.red / 100, wg = p.green / 100, wb = p.blue / 100;
      const tc = p.tint ? (parseHex(p.tintColor) || [225, 201, 160]) : null;
      const tl = tc ? Math.max(1, 0.299 * tc[0] + 0.587 * tc[1] + 0.114 * tc[2]) : 1;
      return (d, from, to) => {
        for (let i = from; i < to; i += 4) {
          const v = clamp(d[i] * wr + d[i + 1] * wg + d[i + 2] * wb, 0, 255);
          if (!tc) { d[i] = d[i + 1] = d[i + 2] = v; continue; }
          // tint: keep the brightness, take the colour's hue
          const k = v / tl;
          if (k <= 1) { d[i] = tc[0] * k; d[i + 1] = tc[1] * k; d[i + 2] = tc[2] * k; }
          else { const t = (v - tl) / (255 - tl || 1); d[i] = tc[0] + (255 - tc[0]) * t; d[i + 1] = tc[1] + (255 - tc[1]) * t; d[i + 2] = tc[2] + (255 - tc[2]) * t; }
        }
      };
    },
  },
  'photo-filter': {
    label: 'Photo filter',
    params: [{ name: 'color', label: 'Filter colour', type: 'color', def: '#ec8a00' }, range('density', 'Density', 0, 100, 25, 1, '%'), { name: 'keepLuminosity', label: 'Keep the brightness', type: 'bool', def: true }],
    pixel(p) {
      const c = parseHex(p.color) || [236, 138, 0], k = clamp(p.density, 0, 100) / 100, keep = p.keepLuminosity !== false;
      return (d, from, to) => {
        for (let i = from; i < to; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          let nr = r * (1 - k) + (r * c[0] / 255) * k, ng = g * (1 - k) + (g * c[1] / 255) * k, nb = b * (1 - k) + (b * c[2] / 255) * k;
          if (keep) {
            const l0 = 0.299 * r + 0.587 * g + 0.114 * b, l1 = 0.299 * nr + 0.587 * ng + 0.114 * nb;
            if (l1 > 0) { const s = l0 / l1; nr *= s; ng *= s; nb *= s; }
          }
          d[i] = nr; d[i + 1] = ng; d[i + 2] = nb;
        }
      };
    },
  },
  'channel-mixer': {
    label: 'Channel mixer',
    params: [
      range('rr', 'Red from red', -200, 200, 100, 1, '%'), range('rg', 'Red from green', -200, 200, 0, 1, '%'), range('rb', 'Red from blue', -200, 200, 0, 1, '%'),
      range('gr', 'Green from red', -200, 200, 0, 1, '%'), range('gg', 'Green from green', -200, 200, 100, 1, '%'), range('gb', 'Green from blue', -200, 200, 0, 1, '%'),
      range('br', 'Blue from red', -200, 200, 0, 1, '%'), range('bg', 'Blue from green', -200, 200, 0, 1, '%'), range('bb', 'Blue from blue', -200, 200, 100, 1, '%'),
    ],
    pixel(p) {
      const m = ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb'].map((k) => p[k] / 100);
      return (d, from, to) => {
        for (let i = from; i < to; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          d[i] = r * m[0] + g * m[1] + b * m[2]; d[i + 1] = r * m[3] + g * m[4] + b * m[5]; d[i + 2] = r * m[6] + g * m[7] + b * m[8];
        }
      };
    },
  },
  invert: { label: 'Invert', params: [], luts() { const l = lutFrom((v) => 255 - v); return { r: l, g: l, b: l }; } },
  threshold: {
    label: 'Threshold',
    params: [range('level', 'Level', 1, 255, 128)],
    histogram: true,
    pixel(p) {
      const level = p.level;
      return (d, from, to) => { for (let i = from; i < to; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] >= level ? 255 : 0; };
    },
  },
  posterize: {
    label: 'Posterise',
    params: [range('levels', 'Levels', 2, 32, 4)],
    luts(p) { const n = clamp(Math.round(p.levels), 2, 255); const l = lutFrom((v) => (Math.min(n - 1, Math.floor((v * n) / 256)) * 255) / (n - 1)); return { r: l, g: l, b: l }; },
  },
  desaturate: {
    label: 'Remove colour',
    params: [],
    pixel() { return (d, from, to) => { for (let i = from; i < to; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; }; },
  },
  sepia: {
    label: 'Sepia',
    params: [range('amount', 'Amount', 0, 100, 100, 1, '%')],
    pixel(p) {
      const k = clamp(p.amount, 0, 100) / 100;
      return (d, from, to) => {
        for (let i = from; i < to; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          d[i] = r + (Math.min(255, 0.393 * r + 0.769 * g + 0.189 * b) - r) * k;
          d[i + 1] = g + (Math.min(255, 0.349 * r + 0.686 * g + 0.168 * b) - g) * k;
          d[i + 2] = b + (Math.min(255, 0.272 * r + 0.534 * g + 0.131 * b) - b) * k;
        }
      };
    },
  },
  'gradient-map': {
    label: 'Gradient map',
    params: [{ name: 'dark', label: 'Colour for the darkest parts', type: 'color', def: '#1b1464' }, { name: 'light', label: 'Colour for the lightest parts', type: 'color', def: '#ffd27a' }],
    pixel(p) {
      const a = parseHex(p.dark) || [0, 0, 0], b = parseHex(p.light) || [255, 255, 255];
      const lr = lutFrom((v) => a[0] + ((b[0] - a[0]) * v) / 255), lg = lutFrom((v) => a[1] + ((b[1] - a[1]) * v) / 255), lb = lutFrom((v) => a[2] + ((b[2] - a[2]) * v) / 255);
      return (d, from, to) => { for (let i = from; i < to; i += 4) { const l = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]); d[i] = lr[l]; d[i + 1] = lg[l]; d[i + 2] = lb[l]; } };
    },
  },
};
/** The adjustments that can be an adjustment layer (all of them), in menu order. */
export const ADJUSTMENT_ORDER = ['brightness-contrast', 'levels', 'curves', 'exposure', '-', 'vibrance', 'hue-saturation', 'color-balance', 'temperature', 'black-white', 'photo-filter', 'channel-mixer', '-', 'invert', 'posterize', 'threshold', 'gradient-map', 'desaturate', 'sepia'];

export function defaultParams(type) {
  const def = ADJUSTMENTS[type];
  if (!def) throw new Error(`Unknown adjustment "${type}"`);
  return Object.fromEntries(def.params.map((p) => [p.name, typeof p.def === 'object' ? JSON.parse(JSON.stringify(p.def)) : p.def]));
}

/** True when the settings leave the picture exactly as it is. */
export function isNeutral(type, params) {
  if (['invert', 'desaturate', 'threshold', 'posterize', 'gradient-map', 'black-white'].includes(type)) return false;
  if (type === 'sepia') return !params.amount;
  if (type === 'photo-filter') return !params.density;
  const d = defaultParams(type);
  return ADJUSTMENTS[type].params.every((p) => p.type === 'select' || JSON.stringify(params[p.name] ?? d[p.name]) === JSON.stringify(d[p.name]));
}

/** A function (data, from, to) that applies the adjustment to RGBA bytes in place. */
export function compileAdjustment(type, params) {
  const def = ADJUSTMENTS[type];
  if (!def) throw new Error(`Unknown adjustment "${type}"`);
  const p = { ...defaultParams(type), ...(params || {}) };
  if (def.luts) {
    const { r, g, b } = def.luts(p);
    return (d, from = 0, to = d.length) => { for (let i = from; i < to; i += 4) { d[i] = r[d[i]]; d[i + 1] = g[d[i + 1]]; d[i + 2] = b[d[i + 2]]; } };
  }
  const fn = def.pixel(p);
  return (d, from = 0, to = d.length) => fn(d, from, to);
}
export function applyAdjustment(type, params, data) { compileAdjustment(type, params)(data, 0, data.length); return data; }

/** Counts of each brightness and of each channel value. `mask` (one byte per pixel) limits what is counted. */
export function histogram(bmp, mask = null) {
  const r = new Uint32Array(256), g = new Uint32Array(256), b = new Uint32Array(256), l = new Uint32Array(256), d = bmp.data;
  let count = 0;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    if (d[i + 3] === 0 || (mask && mask.data[p] < 128)) continue;
    r[d[i]]++; g[d[i + 1]]++; b[d[i + 2]]++; l[Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++;
    count++;
  }
  return { r, g, b, l, count };
}

/** The values below which `clip` of the pixels fall, and above which `clip` of them fall. */
function stretchEnds(h, count, clip) {
  const cut = count * clip;
  let lo = 0, hi = 255, acc = 0;
  while (lo < 255 && acc + h[lo] <= cut) acc += h[lo++];
  acc = 0;
  while (hi > 0 && acc + h[hi] <= cut) acc += h[hi--];
  return hi > lo ? [lo, hi] : [0, 255];
}
/** Auto contrast: stretch the brightness range to the full range, all channels by the same amount. */
export function autoContrastLuts(bmp, mask = null, clip = 0.001) {
  const h = histogram(bmp, mask);
  if (!h.count) return null;
  const [lo, hi] = stretchEnds(h.l, h.count, clip), l = levelsLut(lo, hi, 1, 0, 255);
  return { r: l, g: l, b: l };
}
/** Auto tone: stretch each channel by itself (this also removes a colour cast). */
export function autoToneLuts(bmp, mask = null, clip = 0.001) {
  const h = histogram(bmp, mask);
  if (!h.count) return null;
  const mk = (hh) => { const [lo, hi] = stretchEnds(hh, h.count, clip); return levelsLut(lo, hi, 1, 0, 255); };
  return { r: mk(h.r), g: mk(h.g), b: mk(h.b) };
}
export function applyLuts(luts, data) {
  const { r, g, b } = luts;
  for (let i = 0; i < data.length; i += 4) { data[i] = r[data[i]]; data[i + 1] = g[data[i + 1]]; data[i + 2] = b[data[i + 2]]; }
  return data;
}
