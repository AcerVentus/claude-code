// Lengths, angles and colours as PowerPoint files count them.
//
// Lengths are EMU (English Metric Units): 914400 to the inch, 12700 to the point, 9525 to a
// screen pixel at 96 to the inch. Angles in files are 60000ths of a degree; in the deck they are
// degrees. Font sizes in the deck are points.

export const EMU_IN = 914400;
export const EMU_PT = 12700;
export const EMU_PX = 9525;
export const EMU_CM = 360000;
export const px = (emu) => emu / EMU_PX;
export const emu = (pixels) => Math.round(pixels * EMU_PX);
export const ptToPx = (pt) => (pt * 96) / 72;
export const round = (v, digits = 2) => { const f = 10 ** digits; return Math.round(v * f) / f; };
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A length as people type it ("2.5 cm", "1 in", "36 pt", "120 px"; a bare number is in `unit`) to EMU, or null. */
export function parseLength(text, unit = 'cm') {
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*(cm|mm|in|"|pt|px)?\s*$/i.exec(String(text));
  if (!m) return null;
  const v = Number(m[1].replace(',', '.'));
  const u = (m[2] || unit).toLowerCase();
  const per = u === 'cm' ? EMU_CM : u === 'mm' ? EMU_CM / 10 : u === 'in' || u === '"' ? EMU_IN : u === 'pt' ? EMU_PT : EMU_PX;
  return Math.round(v * per);
}
export function formatLength(value, unit = 'cm') {
  const per = unit === 'cm' ? EMU_CM : unit === 'in' ? EMU_IN : unit === 'pt' ? EMU_PT : EMU_PX;
  return `${round(value / per, unit === 'pt' || unit === 'px' ? 1 : 2)} ${unit}`;
}

// ---- colours ----------------------------------------------------------------------------------
// A colour in the deck: { t: 'rgb', v: 'RRGGBB' } | { t: 'scheme', v: 'accent1' } | { t: 'sys', v, last }
// | { t: 'prst', v: 'red' } | { t: 'hsl', h, s, l } with an optional list of changes
// m: [['lumMod', 75000], ['alpha', 50000], ...] in the order the file gives them.

export const rgb = (hex, m) => (m && m.length ? { t: 'rgb', v: hex.replace('#', '').toUpperCase(), m } : { t: 'rgb', v: hex.replace('#', '').toUpperCase() });
export const scheme = (name, m) => (m && m.length ? { t: 'scheme', v: name, m } : { t: 'scheme', v: name });

const PRESET_COLORS = {
  aliceBlue: 'F0F8FF', antiqueWhite: 'FAEBD7', aqua: '00FFFF', aquamarine: '7FFFD4', azure: 'F0FFFF', beige: 'F5F5DC', bisque: 'FFE4C4', black: '000000', blanchedAlmond: 'FFEBCD', blue: '0000FF',
  blueViolet: '8A2BE2', brown: 'A52A2A', burlyWood: 'DEB887', cadetBlue: '5F9EA0', chartreuse: '7FFF00', chocolate: 'D2691E', coral: 'FF7F50', cornflowerBlue: '6495ED', cornsilk: 'FFF8DC', crimson: 'DC143C',
  cyan: '00FFFF', dkBlue: '00008B', dkCyan: '008B8B', dkGoldenrod: 'B8860B', dkGray: 'A9A9A9', dkGrey: 'A9A9A9', dkGreen: '006400', dkKhaki: 'BDB76B', dkMagenta: '8B008B', dkOliveGreen: '556B2F',
  dkOrange: 'FF8C00', dkOrchid: '9932CC', dkRed: '8B0000', dkSalmon: 'E9967A', dkSeaGreen: '8FBC8F', dkSlateBlue: '483D8B', dkSlateGray: '2F4F4F', dkSlateGrey: '2F4F4F', dkTurquoise: '00CED1', dkViolet: '9400D3',
  deepPink: 'FF1493', deepSkyBlue: '00BFFF', dimGray: '696969', dimGrey: '696969', dodgerBlue: '1E90FF', firebrick: 'B22222', floralWhite: 'FFFAF0', forestGreen: '228B22', fuchsia: 'FF00FF', gainsboro: 'DCDCDC',
  ghostWhite: 'F8F8FF', gold: 'FFD700', goldenrod: 'DAA520', gray: '808080', grey: '808080', green: '008000', greenYellow: 'ADFF2F', honeydew: 'F0FFF0', hotPink: 'FF69B4', indianRed: 'CD5C5C', indigo: '4B0082',
  ivory: 'FFFFF0', khaki: 'F0E68C', lavender: 'E6E6FA', lavenderBlush: 'FFF0F5', lawnGreen: '7CFC00', lemonChiffon: 'FFFACD', ltBlue: 'ADD8E6', ltCoral: 'F08080', ltCyan: 'E0FFFF', ltGoldenrodYellow: 'FAFAD2',
  ltGray: 'D3D3D3', ltGrey: 'D3D3D3', ltGreen: '90EE90', ltPink: 'FFB6C1', ltSalmon: 'FFA07A', ltSeaGreen: '20B2AA', ltSkyBlue: '87CEFA', ltSlateGray: '778899', ltSlateGrey: '778899', ltSteelBlue: 'B0C4DE',
  ltYellow: 'FFFFE0', lime: '00FF00', limeGreen: '32CD32', linen: 'FAF0E6', magenta: 'FF00FF', maroon: '800000', medAquamarine: '66CDAA', medBlue: '0000CD', medOrchid: 'BA55D3', medPurple: '9370DB',
  medSeaGreen: '3CB371', medSlateBlue: '7B68EE', medSpringGreen: '00FA9A', medTurquoise: '48D1CC', medVioletRed: 'C71585', midnightBlue: '191970', mintCream: 'F5FFFA', mistyRose: 'FFE4E1', moccasin: 'FFE4B5',
  navajoWhite: 'FFDEAD', navy: '000080', oldLace: 'FDF5E6', olive: '808000', oliveDrab: '6B8E23', orange: 'FFA500', orangeRed: 'FF4500', orchid: 'DA70D6', paleGoldenrod: 'EEE8AA', paleGreen: '98FB98',
  paleTurquoise: 'AFEEEE', paleVioletRed: 'DB7093', papayaWhip: 'FFEFD5', peachPuff: 'FFDAB9', peru: 'CD853F', pink: 'FFC0CB', plum: 'DDA0DD', powderBlue: 'B0E0E6', purple: '800080', red: 'FF0000',
  rosyBrown: 'BC8F8F', royalBlue: '4169E1', saddleBrown: '8B4513', salmon: 'FA8072', sandyBrown: 'F4A460', seaGreen: '2E8B57', seaShell: 'FFF5EE', sienna: 'A0522D', silver: 'C0C0C0', skyBlue: '87CEEB',
  slateBlue: '6A5ACD', slateGray: '708090', slateGrey: '708090', snow: 'FFFAFA', springGreen: '00FF7F', steelBlue: '4682B4', tan: 'D2B48C', teal: '008080', thistle: 'D8BFD8', tomato: 'FF6347',
  turquoise: '40E0D0', violet: 'EE82EE', wheat: 'F5DEB3', white: 'FFFFFF', whiteSmoke: 'F5F5F5', yellow: 'FFFF00', yellowGreen: '9ACD32',
};
// The colours Windows gives the "system colour" names when a file does not say what they were.
const SYSTEM_COLORS = { window: 'FFFFFF', windowText: '000000', btnFace: 'F0F0F0', btnText: '000000', highlight: '0078D7', highlightText: 'FFFFFF', grayText: '6D6D6D', menu: 'F0F0F0', menuText: '000000', infoBk: 'FFFFE1', infoText: '000000' };

const hexToRgb = (hex) => { const n = parseInt(hex, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
export const toHex = (r, g, b) => [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
const toLinear = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const fromLinear = (v) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
export function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
export function hslToRgb(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360;
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

/**
 * What a colour comes to on a slide: { r, g, b, a } with a from 0 to 1.
 * `ctx` gives the theme's twelve colours (`colors`), the colour map of the master (`map`, such
 * as { bg1: 'lt1', tx1: 'dk1', ... }) and, for a theme style, the colour standing in for
 * "placeholder colour" (`ph`).
 */
export function resolveColor(color, ctx = {}) {
  if (!color) return null;
  let r = 0, g = 0, b = 0, a = 1;
  if (color.t === 'rgb') [r, g, b] = hexToRgb(color.v);
  else if (color.t === 'scheme') {
    if (color.v === 'phClr') {
      const ph = ctx.ph ? resolveColor(ctx.ph, { ...ctx, ph: null }) : null;
      if (ph) ({ r, g, b, a } = ph);
    } else {
      const map = ctx.map || {};
      const key = map[color.v] || ({ bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' })[color.v] || color.v;
      const hex = (ctx.colors || {})[key];
      if (hex) [r, g, b] = hexToRgb(hex);
    }
  } else if (color.t === 'sys') [r, g, b] = hexToRgb(color.last || SYSTEM_COLORS[color.v] || '000000');
  else if (color.t === 'prst') [r, g, b] = hexToRgb(PRESET_COLORS[color.v] || '000000');
  else if (color.t === 'hsl') [r, g, b] = hslToRgb(color.h, color.s, color.l);
  else if (color.t === 'scrgb') { r = fromLinear(color.r); g = fromLinear(color.g); b = fromLinear(color.b); }
  for (const [op, raw] of color.m || []) {
    const v = raw / 100000;
    if (op === 'alpha') a = v;
    else if (op === 'alphaMod') a *= v;
    else if (op === 'alphaOff') a += v;
    else if (op === 'tint') { [r, g, b] = [r, g, b].map((c) => fromLinear(toLinear(c) * v + (1 - v))); }
    else if (op === 'shade') { [r, g, b] = [r, g, b].map((c) => fromLinear(toLinear(c) * v)); }
    else if (op === 'comp') { const [h, s, l] = rgbToHsl(r, g, b); [r, g, b] = hslToRgb(h + 180, s, l); }
    else if (op === 'inv') { r = 255 - r; g = 255 - g; b = 255 - b; }
    else if (op === 'gray') { const y = 0.299 * r + 0.587 * g + 0.114 * b; r = g = b = y; }
    else if (op === 'lumMod' || op === 'lumOff' || op === 'lum' || op === 'satMod' || op === 'satOff' || op === 'sat' || op === 'hueMod' || op === 'hueOff' || op === 'hue') {
      let [h, s, l] = rgbToHsl(r, g, b);
      if (op === 'lumMod') l *= v; else if (op === 'lumOff') l += v; else if (op === 'lum') l = v;
      else if (op === 'satMod') s *= v; else if (op === 'satOff') s += v; else if (op === 'sat') s = v;
      else if (op === 'hueMod') h *= v; else if (op === 'hueOff') h += raw / 60000; else h = raw / 60000;
      [r, g, b] = hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1));
    } else if (op === 'red' || op === 'green' || op === 'blue') { if (op === 'red') r = 255 * v; else if (op === 'green') g = 255 * v; else b = 255 * v; }
    else if (op === 'redMod') r *= v; else if (op === 'greenMod') g *= v; else if (op === 'blueMod') b *= v;
    else if (op === 'redOff') r += 255 * v; else if (op === 'greenOff') g += 255 * v; else if (op === 'blueOff') b += 255 * v;
  }
  return { r: clamp(Math.round(r), 0, 255), g: clamp(Math.round(g), 0, 255), b: clamp(Math.round(b), 0, 255), a: clamp(a, 0, 1) };
}
/** A resolved colour as CSS. */
export function css(c) {
  if (!c) return 'none';
  return c.a >= 0.999 ? `#${toHex(c.r, c.g, c.b).toLowerCase()}` : `rgba(${c.r},${c.g},${c.b},${round(c.a, 3)})`;
}
export const hexOf = (c) => (c ? toHex(c.r, c.g, c.b) : null);
/** How bright a colour looks, 0 (black) to 1 (white). */
export const luminance = (c) => 0.2126 * toLinear(c.r) + 0.7152 * toLinear(c.g) + 0.0722 * toLinear(c.b);
/** The same colour with another list of changes (for example a lighter or see-through one). */
export const withMods = (color, m) => ({ ...color, m: [...(color.m || []), ...m] });
/** The alpha a colour carries by its own list of changes, 0 to 1. */
export const alphaOf = (color) => { let a = 1; for (const [op, v] of (color && color.m) || []) { if (op === 'alpha') a = v / 100000; else if (op === 'alphaMod') a *= v / 100000; } return a; };
