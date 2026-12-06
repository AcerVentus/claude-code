// Blend modes and putting one picture on top of another. The formulas are the
// ones in the W3C "Compositing and Blending" specification, which is also what
// the screen uses, so what is exported matches what is shown.
import { intersect } from './pixels.js';

export const BLEND_MODES = [
  ['normal', 'Normal'],
  ['darken', 'Darken'], ['multiply', 'Multiply'], ['color-burn', 'Colour burn'],
  ['lighten', 'Lighten'], ['screen', 'Screen'], ['color-dodge', 'Colour dodge'],
  ['overlay', 'Overlay'], ['soft-light', 'Soft light'], ['hard-light', 'Hard light'],
  ['difference', 'Difference'], ['exclusion', 'Exclusion'],
  ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Colour'], ['luminosity', 'Luminosity'],
];
export const isBlendMode = (m) => BLEND_MODES.some((b) => b[0] === m);

const SEP = {
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  overlay: (b, s) => (b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  darken: (b, s) => (b < s ? b : s),
  lighten: (b, s) => (b > s ? b : s),
  'color-dodge': (b, s) => (b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
  'color-burn': (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  'hard-light': (b, s) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  'soft-light': (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
};

const lumOf = (r, g, b) => 0.3 * r + 0.59 * g + 0.11 * b;
const tmp = [0, 0, 0];
function clipColor(r, g, b) {
  const l = lumOf(r, g, b), n = Math.min(r, g, b), x = Math.max(r, g, b);
  if (n < 0) { const k = l / (l - n); r = l + (r - l) * k; g = l + (g - l) * k; b = l + (b - l) * k; }
  if (x > 1) { const k = (1 - l) / (x - l); r = l + (r - l) * k; g = l + (g - l) * k; b = l + (b - l) * k; }
  tmp[0] = r; tmp[1] = g; tmp[2] = b;
}
function setLum(r, g, b, l) { const d = l - lumOf(r, g, b); clipColor(r + d, g + d, b + d); }
const satOf = (r, g, b) => Math.max(r, g, b) - Math.min(r, g, b);
function setSat(r, g, b, s) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max === min) { tmp[0] = tmp[1] = tmp[2] = 0; return; }
  const k = s / (max - min);
  tmp[0] = (r - min) * k; tmp[1] = (g - min) * k; tmp[2] = (b - min) * k;
}
/** Blend one colour over another (channels 0 to 1). The answer is left in the returned array, which is reused. */
export function blendColor(mode, br, bg, bb, sr, sg, sb) {
  const f = SEP[mode];
  if (f) { tmp[0] = f(br, sr); tmp[1] = f(bg, sg); tmp[2] = f(bb, sb); return tmp; }
  switch (mode) {
    case 'hue': setSat(sr, sg, sb, satOf(br, bg, bb)); setLum(tmp[0], tmp[1], tmp[2], lumOf(br, bg, bb)); break;
    case 'saturation': setSat(br, bg, bb, satOf(sr, sg, sb)); setLum(tmp[0], tmp[1], tmp[2], lumOf(br, bg, bb)); break;
    case 'color': setLum(sr, sg, sb, lumOf(br, bg, bb)); break;
    case 'luminosity': setLum(br, bg, bb, lumOf(sr, sg, sb)); break;
    default: tmp[0] = sr; tmp[1] = sg; tmp[2] = sb;
  }
  return tmp;
}

/**
 * Put `src` on top of `dst`, with src's top-left corner at (ox, oy) in dst.
 * opts: opacity 0..1, mode, mask (same size as src), clip (a rectangle of dst to stay inside).
 */
export function compositeOver(dst, src, ox, oy, opts = {}) {
  const opacity = opts.opacity ?? 1, mode = opts.mode || 'normal', mask = opts.mask || null;
  if (opacity <= 0) return dst;
  let r = intersect({ x: ox, y: oy, w: src.w, h: src.h }, { x: 0, y: 0, w: dst.w, h: dst.h });
  if (r && opts.clip) r = intersect(r, opts.clip);
  if (!r) return dst;
  const dd = dst.data, sd = src.data, md = mask ? mask.data : null;
  const normal = mode === 'normal';
  const sep = SEP[mode] || null;
  for (let y = r.y; y < r.y + r.h; y++) {
    let d = (y * dst.w + r.x) * 4, s = ((y - oy) * src.w + (r.x - ox)) * 4, m = (y - oy) * src.w + (r.x - ox);
    for (let x = 0; x < r.w; x++, d += 4, s += 4, m++) {
      let sa = sd[s + 3];
      if (sa === 0) continue;
      sa = (sa / 255) * opacity;
      if (md) { const mv = md[m]; if (mv === 0) continue; sa *= mv / 255; }
      const ba = dd[d + 3] / 255;
      if (normal || ba === 0) {
        if (sa >= 1 || ba === 0) { dd[d] = sd[s]; dd[d + 1] = sd[s + 1]; dd[d + 2] = sd[s + 2]; dd[d + 3] = sa * 255; continue; }
        const oa = sa + ba * (1 - sa), k = (ba * (1 - sa)) / oa, ks = sa / oa;
        dd[d] = sd[s] * ks + dd[d] * k; dd[d + 1] = sd[s + 1] * ks + dd[d + 1] * k; dd[d + 2] = sd[s + 2] * ks + dd[d + 2] * k; dd[d + 3] = oa * 255;
        continue;
      }
      const br = dd[d] / 255, bg = dd[d + 1] / 255, bb = dd[d + 2] / 255;
      const sr = sd[s] / 255, sg = sd[s + 1] / 255, sb = sd[s + 2] / 255;
      let mr, mg, mb;
      if (sep) { mr = sep(br, sr); mg = sep(bg, sg); mb = sep(bb, sb); } else { const t = blendColor(mode, br, bg, bb, sr, sg, sb); mr = t[0]; mg = t[1]; mb = t[2]; }
      // where the backdrop is see-through the source shows unblended
      const cr = (1 - ba) * sr + ba * mr, cg = (1 - ba) * sg + ba * mg, cb = (1 - ba) * sb + ba * mb;
      const oa = sa + ba * (1 - sa), k = (ba * (1 - sa)) / oa, ks = sa / oa;
      dd[d] = (cr * ks + br * k) * 255; dd[d + 1] = (cg * ks + bg * k) * 255; dd[d + 2] = (cb * ks + bb * k) * 255; dd[d + 3] = oa * 255;
    }
  }
  return dst;
}

/** Mix `changed` into `dst` (same size): amount 0..1, optionally limited by a mask positioned at (mx, my) relative to dst. */
export function mixInto(dst, changed, amount = 1, mask = null, mx = 0, my = 0, clip = null) {
  const { w, h } = dst, dd = dst.data, cd = changed.data;
  let r = { x: 0, y: 0, w, h };
  if (clip) r = intersect(r, clip);
  if (!r) return dst;
  for (let y = r.y; y < r.y + r.h; y++) {
    const my2 = y - my;
    if (mask && (my2 < 0 || my2 >= mask.h)) continue;
    for (let x = r.x; x < r.x + r.w; x++) {
      let a = amount;
      if (mask) { const mx2 = x - mx; if (mx2 < 0 || mx2 >= mask.w) continue; a *= mask.data[my2 * mask.w + mx2] / 255; }
      if (a <= 0) continue;
      const i = (y * w + x) * 4;
      if (a >= 1) { dd[i] = cd[i]; dd[i + 1] = cd[i + 1]; dd[i + 2] = cd[i + 2]; dd[i + 3] = cd[i + 3]; continue; }
      // mix with the colours weighted by their alpha, so a transparent side does not tint the result
      const a0 = dd[i + 3] * (1 - a), a1 = cd[i + 3] * a, oa = a0 + a1;
      if (oa <= 0) { dd[i + 3] = 0; continue; }
      dd[i] = (dd[i] * a0 + cd[i] * a1) / oa; dd[i + 1] = (dd[i + 1] * a0 + cd[i + 1] * a1) / oa; dd[i + 2] = (dd[i + 2] * a0 + cd[i + 2] * a1) / oa; dd[i + 3] = oa;
    }
  }
  return dst;
}
