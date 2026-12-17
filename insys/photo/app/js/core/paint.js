// Painting and retouching: the brush engine behind the brush, eraser, clone
// stamp, dodge, burn, sponge, blur and sharpen tools; smudge; fills; gradients;
// and healing (blending a patch in so that it takes on its surroundings).
import { Bitmap, Mask, union, contentBounds } from './pixels.js';
import { clamp, rgbToHsl, hslToRgb } from './color.js';

const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** How much of a round brush tip covers a point `d` pixels from its centre (0 to 1). */
export function tipShape(d, r, hardness) {
  const edge = clamp(r - d + 0.5, 0, 1); // one pixel of anti-aliasing at the rim
  if (hardness >= 0.99 || r < 1) return edge;
  const inner = r * hardness;
  if (d <= inner) return 1;
  return Math.min(edge, smooth((r - d) / (r - inner)));
}

/**
 * One stroke of a brush-like tool on a Bitmap or a Mask.
 *
 * `target` is changed as the stroke goes; `before` is the same buffer as it was when the stroke
 * began and is only read. Because every pixel is recomputed from `before` and the stroke's coverage,
 * going over the same place twice in one stroke never exceeds the stroke's opacity.
 *
 * opts: mode (paint, erase, clone, dodge, burn, sponge, blur, sharpen), color [r, g, b],
 *   size (diameter), hardness 0..1, opacity 0..1, flow 0..1, spacing (part of the size, default 0.1),
 *   ox, oy (where the target sits in the picture), selection (picture-sized Mask or null),
 *   lockAlpha, source { bmp, dx, dy } for clone (in target coordinates: reads bmp at x + dx, y + dy),
 *   range (shadows, midtones, highlights) for dodge and burn, saturate (true or false) for sponge,
 *   value 0..255 when painting on a Mask.
 *   aliased: hard pixels with no soft edge (the pencil).
 */
export class Stroke {
  constructor(target, before, opts = {}) {
    this.t = target; this.b = before;
    this.isMask = target instanceof Mask;
    this.o = { mode: 'paint', color: [0, 0, 0], size: 20, hardness: 0.8, opacity: 1, flow: 1, spacing: 0.1, ox: 0, oy: 0, selection: null, value: 255, ...opts };
    this.cov = new Uint16Array(target.w * target.h);
    this.last = null; this.carry = 0;
    this.dirty = null;
    if (!this.isMask && (this.o.mode === 'dodge' || this.o.mode === 'burn')) {
      const range = this.o.range || 'midtones';
      this.rangeW = new Float32Array(256);
      for (let v = 0; v < 256; v++) { const t = v / 255; this.rangeW[v] = range === 'shadows' ? (1 - t) ** 2 : range === 'highlights' ? t ** 2 : 1 - (2 * t - 1) ** 2 * 0.75; }
    }
  }
  /** Start at (x, y) in picture coordinates. */
  begin(x, y, pressure = 1) { this.last = [x, y]; this.carry = 0; return this.dab(x, y, pressure); }
  /** Continue to (x, y). Returns the rectangle of the target that changed (or null). */
  to(x, y, pressure = 1) {
    if (!this.last) return this.begin(x, y, pressure);
    const [lx, ly] = this.last, dx = x - lx, dy = y - ly, dist = Math.hypot(dx, dy);
    const step = Math.max(1, this.o.size * this.o.spacing);
    let rect = null, pos = step - this.carry;
    while (pos <= dist) {
      const t = pos / dist;
      rect = union(rect, this.dab(lx + dx * t, ly + dy * t, pressure));
      pos += step;
    }
    this.carry = dist - (pos - step);
    this.last = [x, y];
    return rect;
  }
  dab(x, y, pressure = 1) {
    const o = this.o, { w, h } = this.t;
    const r = Math.max(0.5, (o.size * (o.pressureSize ? clamp(pressure, 0.05, 1) : 1)) / 2);
    const cx = x - o.ox, cy = y - o.oy;
    const x0 = Math.max(0, Math.floor(cx - r - 1)), y0 = Math.max(0, Math.floor(cy - r - 1)), x1 = Math.min(w - 1, Math.ceil(cx + r + 1)), y1 = Math.min(h - 1, Math.ceil(cy + r + 1));
    if (x1 < x0 || y1 < y0) return null;
    const cov = this.cov, flow = clamp(o.flow, 0.01, 1), sel = o.selection;
    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px <= x1; px++) {
        let s = tipShape(Math.hypot(px + 0.5 - cx, dy), r, o.hardness);
        if (o.aliased) s = s >= 0.5 ? 1 : 0; // the pencil: a pixel is either painted or not
        if (s <= 0) continue;
        const p = py * w + px, cur = cov[p], want = s * 65535;
        if (want <= cur) continue;
        const next = flow >= 1 ? want : cur + (want - cur) * flow;
        cov[p] = next;
        let t = (cov[p] / 65535) * o.opacity;
        if (sel) {
          const sx = px + o.ox, sy = py + o.oy;
          t = sx >= 0 && sy >= 0 && sx < sel.w && sy < sel.h ? (t * sel.data[sy * sel.w + sx]) / 255 : 0;
        }
        this.put(p, px, py, t);
      }
    }
    const rect = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    this.dirty = union(this.dirty, rect);
    return rect;
  }
  /** Recompute one pixel of the target from `before` and the stroke strength t (0 to 1). */
  put(p, px, py, t) {
    const o = this.o;
    if (this.isMask) {
      const bv = this.b.data[p];
      this.t.data[p] = bv + (o.value - bv) * t;
      return;
    }
    const i = p * 4, bd = this.b.data, td = this.t.data;
    const br = bd[i], bg = bd[i + 1], bb = bd[i + 2], ba = bd[i + 3];
    let sr, sg, sb;
    switch (o.mode) {
      case 'erase': td[i] = br; td[i + 1] = bg; td[i + 2] = bb; td[i + 3] = ba * (1 - t); return;
      case 'clone': {
        const src = o.source, sx = px + src.dx, sy = py + src.dy;
        if (sx < 0 || sy < 0 || sx >= src.bmp.w || sy >= src.bmp.h) return;
        const j = (sy * src.bmp.w + sx) * 4, sd = src.bmp.data;
        sr = sd[j]; sg = sd[j + 1]; sb = sd[j + 2]; t *= sd[j + 3] / 255;
        break;
      }
      case 'dodge': case 'burn': {
        if (ba === 0) return;
        const k = t * this.rangeW[Math.round(0.299 * br + 0.587 * bg + 0.114 * bb)];
        if (o.mode === 'dodge') { td[i] = br + (255 - br) * k * 0.5; td[i + 1] = bg + (255 - bg) * k * 0.5; td[i + 2] = bb + (255 - bb) * k * 0.5; }
        else { td[i] = br * (1 - k * 0.6); td[i + 1] = bg * (1 - k * 0.6); td[i + 2] = bb * (1 - k * 0.6); }
        td[i + 3] = ba;
        return;
      }
      case 'sponge': {
        if (ba === 0) return;
        const l = 0.299 * br + 0.587 * bg + 0.114 * bb, k = o.saturate ? 1 + t : 1 - t;
        td[i] = l + (br - l) * k; td[i + 1] = l + (bg - l) * k; td[i + 2] = l + (bb - l) * k; td[i + 3] = ba;
        return;
      }
      case 'blur': case 'sharpen': {
        if (ba === 0) return;
        const { w, h } = this.b, R = 2;
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let yy = Math.max(0, py - R); yy <= Math.min(h - 1, py + R); yy++) {
          for (let xx = Math.max(0, px - R); xx <= Math.min(w - 1, px + R); xx++) { const j = (yy * w + xx) * 4, pa = bd[j + 3]; r += bd[j] * pa; g += bd[j + 1] * pa; b += bd[j + 2] * pa; a += pa; n++; }
        }
        if (a === 0) return;
        const ar = r / a, ag = g / a, ab = b / a;
        if (o.mode === 'blur') { td[i] = br + (ar - br) * t; td[i + 1] = bg + (ag - bg) * t; td[i + 2] = bb + (ab - bb) * t; td[i + 3] = ba + (a / n - ba) * t; }
        else { td[i] = br + (br - ar) * t * 1.5; td[i + 1] = bg + (bg - ag) * t * 1.5; td[i + 2] = bb + (bb - ab) * t * 1.5; td[i + 3] = ba; }
        return;
      }
      default: sr = o.color[0]; sg = o.color[1]; sb = o.color[2];
    }
    if (o.lockAlpha) { // keep the layer's transparency: only recolour what is already there
      td[i] = br + (sr - br) * t; td[i + 1] = bg + (sg - bg) * t; td[i + 2] = bb + (sb - bb) * t; td[i + 3] = ba;
      return;
    }
    const a0 = (ba / 255) * (1 - t), oa = t + a0;
    if (oa <= 0) { td[i] = br; td[i + 1] = bg; td[i + 2] = bb; td[i + 3] = 0; return; }
    td[i] = (sr * t + br * a0) / oa; td[i + 1] = (sg * t + bg * a0) / oa; td[i + 2] = (sb * t + bb * a0) / oa; td[i + 3] = oa * 255;
  }
  /** The stroke's coverage as a mask (used by the healing tools, which work on the painted area afterwards). */
  coverageMask() {
    const m = new Mask(this.t.w, this.t.h), o = this.o, sel = o.selection;
    for (let p = 0; p < m.data.length; p++) {
      let v = (this.cov[p] / 65535) * 255;
      if (v && sel) { const sx = (p % m.w) + o.ox, sy = Math.floor(p / m.w) + o.oy; v = sx >= 0 && sy >= 0 && sx < sel.w && sy < sel.h ? (v * sel.data[sy * sel.w + sx]) / 255 : 0; }
      m.data[p] = v;
    }
    return m;
  }
}

/** The smudge tool: drags the colours under the brush along with it. Works directly on `target`. */
export class Smudge {
  constructor(target, opts = {}) {
    this.t = target;
    this.o = { size: 30, hardness: 0.5, strength: 0.6, ox: 0, oy: 0, selection: null, ...opts };
    this.r = Math.max(1, this.o.size / 2);
    this.side = Math.ceil(this.r) * 2 + 1;
    this.finger = new Float32Array(this.side * this.side * 4);
    this.last = null; this.carry = 0; this.dirty = null;
  }
  pick(cx, cy) { // load the colours under the brush into the "finger"
    const { w, h, data: d } = this.t, half = (this.side - 1) / 2, f = this.finger;
    for (let j = 0; j < this.side; j++) {
      for (let i = 0; i < this.side; i++) {
        const x = clamp(Math.round(cx) - half + i, 0, w - 1), y = clamp(Math.round(cy) - half + j, 0, h - 1), p = (y * w + x) * 4, q = (j * this.side + i) * 4, a = d[p + 3] / 255;
        f[q] = d[p] * a; f[q + 1] = d[p + 1] * a; f[q + 2] = d[p + 2] * a; f[q + 3] = d[p + 3];
      }
    }
  }
  begin(x, y) { this.last = [x, y]; this.carry = 0; this.pick(x - this.o.ox, y - this.o.oy); return null; }
  to(x, y) {
    if (!this.last) return this.begin(x, y);
    const [lx, ly] = this.last, dx = x - lx, dy = y - ly, dist = Math.hypot(dx, dy), step = Math.max(1, this.o.size * 0.06);
    let rect = null, pos = step - this.carry;
    while (pos <= dist) { const t = pos / dist; rect = union(rect, this.dab(lx + dx * t, ly + dy * t)); pos += step; }
    this.carry = dist - (pos - step);
    this.last = [x, y];
    return rect;
  }
  dab(x, y) {
    const o = this.o, { w, h, data: d } = this.t, f = this.finger, half = (this.side - 1) / 2, sel = o.selection;
    const cx = x - o.ox, cy = y - o.oy, bx = Math.round(cx) - half, by = Math.round(cy) - half, k = clamp(o.strength, 0, 0.99);
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let j = 0; j < this.side; j++) {
      const py = by + j;
      if (py < 0 || py >= h) continue;
      for (let i = 0; i < this.side; i++) {
        const px = bx + i;
        if (px < 0 || px >= w) continue;
        let s = tipShape(Math.hypot(i - half, j - half), this.r, o.hardness);
        const p = (py * w + px) * 4, q = (j * this.side + i) * 4, a = d[p + 3] / 255;
        const cr = d[p] * a, cg = d[p + 1] * a, cb = d[p + 2] * a, ca = d[p + 3];
        if (s > 0 && sel) { const sx = px + o.ox, sy = py + o.oy; s = sx >= 0 && sy >= 0 && sx < sel.w && sy < sel.h ? (s * sel.data[sy * sel.w + sx]) / 255 : 0; }
        if (s > 0) {
          const t = s * k, na = ca + (f[q + 3] - ca) * t;
          if (na > 0.5) { const inv = 255 / na; d[p] = (cr + (f[q] - cr) * t) * inv; d[p + 1] = (cg + (f[q + 1] - cg) * t) * inv; d[p + 2] = (cb + (f[q + 2] - cb) * t) * inv; d[p + 3] = na; } else d[p + 3] = 0;
          if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
        }
        // the finger slowly takes on what it passes over
        f[q] = f[q] * k + cr * (1 - k); f[q + 1] = f[q + 1] * k + cg * (1 - k); f[q + 2] = f[q + 2] * k + cb * (1 - k); f[q + 3] = f[q + 3] * k + ca * (1 - k);
      }
    }
    if (x1 < x0) return null;
    const rect = { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    this.dirty = union(this.dirty, rect);
    return rect;
  }
}

/** Paint a colour through a mask: each pixel gets the colour at strength mask x opacity. Mask is positioned at (mx, my) in bmp. */
export function fillThroughMask(bmp, color, mask, opacity = 1, mx = 0, my = 0, lockAlpha = false) {
  const { w, h, data: d } = bmp, ca = (color[3] ?? 255) / 255;
  for (let y = Math.max(0, my); y < Math.min(h, my + (mask ? mask.h : h)); y++) {
    for (let x = Math.max(0, mx); x < Math.min(w, mx + (mask ? mask.w : w)); x++) {
      const t = (mask ? mask.data[(y - my) * mask.w + (x - mx)] / 255 : 1) * opacity * ca;
      if (t <= 0) continue;
      const i = (y * w + x) * 4;
      if (lockAlpha) { d[i] += (color[0] - d[i]) * t; d[i + 1] += (color[1] - d[i + 1]) * t; d[i + 2] += (color[2] - d[i + 2]) * t; continue; }
      const a0 = (d[i + 3] / 255) * (1 - t), oa = t + a0;
      d[i] = (color[0] * t + d[i] * a0) / oa; d[i + 1] = (color[1] * t + d[i + 1] * a0) / oa; d[i + 2] = (color[2] * t + d[i + 2] * a0) / oa; d[i + 3] = oa * 255;
    }
  }
  return bmp;
}
/** Make the pixels under a mask transparent (mask x amount). */
export function eraseThroughMask(bmp, mask, mx = 0, my = 0) {
  const { w, h, data: d } = bmp;
  for (let y = Math.max(0, my); y < Math.min(h, my + mask.h); y++) {
    for (let x = Math.max(0, mx); x < Math.min(w, mx + mask.w); x++) {
      const t = mask.data[(y - my) * mask.w + (x - mx)];
      if (t) d[(y * w + x) * 4 + 3] *= 1 - t / 255;
    }
  }
  return bmp;
}

export const GRADIENT_TYPES = [['linear', 'Linear'], ['radial', 'Radial'], ['angle', 'Angle'], ['reflected', 'Reflected'], ['diamond', 'Diamond']];
/** The colour at position t (0 to 1) of a list of stops [{ t, color: [r, g, b, a] }], into `out`. */
export function gradientColor(stops, t, out) {
  if (t <= stops[0].t) { const c = stops[0].color; out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; out[3] = c[3] ?? 255; return out; }
  const last = stops[stops.length - 1];
  if (t >= last.t) { const c = last.color; out[0] = c[0]; out[1] = c[1]; out[2] = c[2]; out[3] = c[3] ?? 255; return out; }
  let i = 0;
  while (t > stops[i + 1].t) i++;
  const a = stops[i], b = stops[i + 1], k = (t - a.t) / (b.t - a.t || 1), aa = a.color[3] ?? 255, ab = b.color[3] ?? 255;
  // colours are mixed weighted by their alpha, so fading to transparent does not go grey
  const wa = aa * (1 - k), wb = ab * k, ws = wa + wb;
  if (ws <= 0) { out[0] = a.color[0]; out[1] = a.color[1]; out[2] = a.color[2]; out[3] = 0; return out; }
  out[0] = (a.color[0] * wa + b.color[0] * wb) / ws; out[1] = (a.color[1] * wa + b.color[1] * wb) / ws; out[2] = (a.color[2] * wa + b.color[2] * wb) / ws; out[3] = ws;
  return out;
}
/**
 * Draw a gradient over a bitmap from (x0, y0) to (x1, y1), given in the bitmap's own coordinates.
 * opts: type, stops, opacity, reverse, mask (picture-sized selection) with its offset ox, oy.
 */
export function drawGradient(bmp, x0, y0, x1, y1, opts = {}) {
  const { w, h, data: d } = bmp, type = opts.type || 'linear', stops = opts.stops, opacity = opts.opacity ?? 1, sel = opts.mask || null, ox = opts.ox || 0, oy = opts.oy || 0;
  const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy || 1, len = Math.sqrt(len2), c = [0, 0, 0, 0];
  const base = Math.atan2(dy, dx);
  // one lookup table of the colours along the gradient
  const N = 1024, table = new Float32Array((N + 1) * 4);
  for (let i = 0; i <= N; i++) { gradientColor(stops, opts.reverse ? 1 - i / N : i / N, c); table.set(c, i * 4); }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let amount = opacity;
      if (sel) { const sx = x + ox, sy = y + oy; amount = sx >= 0 && sy >= 0 && sx < sel.w && sy < sel.h ? (amount * sel.data[sy * sel.w + sx]) / 255 : 0; }
      if (amount <= 0) continue;
      const px = x + 0.5 - x0, py = y + 0.5 - y0;
      let t;
      if (type === 'radial') t = Math.sqrt(px * px + py * py) / len;
      else if (type === 'angle') { t = (Math.atan2(py, px) - base) / (2 * Math.PI); t -= Math.floor(t); }
      else if (type === 'reflected') t = Math.abs((px * dx + py * dy) / len2);
      else if (type === 'diamond') t = (Math.abs(px * dx + py * dy) + Math.abs(px * -dy + py * dx)) / len2;
      else t = (px * dx + py * dy) / len2;
      const k = Math.round(clamp(t, 0, 1) * N) * 4, tA = (table[k + 3] / 255) * amount;
      if (tA <= 0) continue;
      const i = (y * w + x) * 4, a0 = (d[i + 3] / 255) * (1 - tA), oa = tA + a0;
      d[i] = (table[k] * tA + d[i] * a0) / oa; d[i + 1] = (table[k + 1] * tA + d[i + 1] * a0) / oa; d[i + 2] = (table[k + 2] * tA + d[i + 2] * a0) / oa; d[i + 3] = oa * 255;
    }
  }
  return bmp;
}

/** Take the red out of the pupils inside a circle. */
export function fixRedEye(bmp, cx, cy, radius, selection = null, ox = 0, oy = 0) {
  const { w, h, data: d } = bmp;
  let rect = null;
  for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(h - 1, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(w - 1, Math.ceil(cx + radius)); x++) {
      let s = tipShape(Math.hypot(x + 0.5 - cx, y + 0.5 - cy), radius, 0.7);
      if (s > 0 && selection) { const sx = x + ox, sy = y + oy; s = sx >= 0 && sy >= 0 && sx < selection.w && sy < selection.h ? (s * selection.data[sy * selection.w + sx]) / 255 : 0; }
      if (s <= 0) continue;
      const i = (y * w + x) * 4, r = d[i], g = d[i + 1], b = d[i + 2], gb = (g + b) / 2;
      const redness = (r - gb) / Math.max(1, r); // 0 = grey, 1 = pure red
      if (r < 60 || redness < 0.45) continue; // skin is reddish too (up to about 0.4): only the strong red of a lit pupil counts
      const k = s * clamp((redness - 0.45) / 0.15, 0, 1);
      d[i] = r + (gb * 0.9 - r) * k;
      rect = union(rect, { x, y, w: 1, h: 1 });
    }
  }
  return rect;
}

// ---- healing ------------------------------------------------------------------------
/**
 * Blend a patch into `bmp` over the area of `mask` (same size as bmp) so that it keeps the patch's
 * texture but takes on the colour and light of what surrounds the area (Poisson blending).
 * `source` is { bmp, dx, dy }: the texture for pixel (x, y) is read at (x + dx, y + dy).
 * With source null the best nearby patch is found automatically; when none fits, the area is
 * filled smoothly from its edges.
 * Returns the rectangle that changed, or null.
 */
export function heal(bmp, mask, source = null) {
  const box = contentBounds(mask);
  if (!box) return null;
  const { w, h, data: d } = bmp, md = mask.data;
  // work on the box plus a one pixel rim (the rim supplies the surroundings)
  const x0 = Math.max(0, box.x - 1), y0 = Math.max(0, box.y - 1), x1 = Math.min(w - 1, box.x + box.w), y1 = Math.min(h - 1, box.y + box.h);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1, n = bw * bh;
  const inside = new Uint8Array(n);
  let count = 0, edge = false;
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { if (md[(y + y0) * w + x + x0] > 0) { inside[y * bw + x] = 1; count++; } else edge = true; }
  if (!count) return null;
  if (!edge) return null; // the mask covers everything: there are no surroundings to match
  if (!source) source = findPatch(bmp, mask, { x: x0, y: y0, w: bw, h: bh });
  const sb = source ? source.bmp : null, sd = sb ? sb.data : null;
  const srcAt = (x, y, c) => sd[(clamp(y + source.dy, 0, sb.h - 1) * sb.w + clamp(x + source.dx, 0, sb.w - 1)) * 4 + c];
  const omega = 2 / (1 + Math.sin(Math.PI / Math.max(4, Math.max(bw, bh))));
  const iterations = clamp(Math.max(bw, bh) * 3, 60, 1500);
  const f = new Float32Array(n), g = new Float32Array(n), div = new Float32Array(n);
  for (let c = 0; c < 3; c++) {
    // start from the surroundings outside, and the patch (shifted to match on average) inside
    let off = 0, cnt = 0;
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const i = y * bw + x, t = d[((y + y0) * w + x + x0) * 4 + c];
      g[i] = sd ? srcAt(x + x0, y + y0, c) : 0;
      f[i] = t;
      if (!inside[i]) { off += t - g[i]; cnt++; }
    }
    off = cnt && sd ? off / cnt : 0;
    if (sd) for (let i = 0; i < n; i++) if (inside[i]) f[i] = g[i] + off;
    // what the patch's own texture says the difference to each neighbour should be
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const i = y * bw + x;
      if (!inside[i]) continue;
      let s = 0;
      if (x > 0) s += g[i] - g[i - 1];
      if (x < bw - 1) s += g[i] - g[i + 1];
      if (y > 0) s += g[i] - g[i - bw];
      if (y < bh - 1) s += g[i] - g[i + bw];
      div[i] = s;
    }
    for (let it = 0; it < iterations; it++) {
      let change = 0;
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        const i = y * bw + x;
        if (!inside[i]) continue;
        let s = div[i], k = 0;
        if (x > 0) { s += f[i - 1]; k++; }
        if (x < bw - 1) { s += f[i + 1]; k++; }
        if (y > 0) { s += f[i - bw]; k++; }
        if (y < bh - 1) { s += f[i + bw]; k++; }
        const v = f[i] + omega * (s / k - f[i]), dv = Math.abs(v - f[i]);
        if (dv > change) change = dv;
        f[i] = v;
      }
      if (change < 0.05) break;
    }
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const i = y * bw + x;
      if (!inside[i]) continue;
      const p = ((y + y0) * w + x + x0) * 4 + c, m = md[(y + y0) * w + x + x0] / 255;
      d[p] = d[p] + (f[i] - d[p]) * m;
    }
  }
  if (sd) { // where the picture was see-through, take the patch's opacity too
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      if (!inside[y * bw + x]) continue;
      const p = ((y + y0) * w + x + x0) * 4 + 3, m = md[(y + y0) * w + x + x0] / 255, sa = srcAt(x + x0, y + y0, 3);
      if (sa > d[p]) d[p] = d[p] + (sa - d[p]) * m;
    }
  }
  return { x: x0, y: y0, w: bw, h: bh };
}

/** Look around the area for the patch whose edge best matches the area's edge. */
function findPatch(bmp, mask, box) {
  const { w, h, data: d } = bmp, md = mask.data;
  // the ring: pixels just outside the mask
  const ring = [];
  for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) {
    if (md[y * w + x] > 0) continue;
    const near = (x > 0 && md[y * w + x - 1] > 0) || (x < w - 1 && md[y * w + x + 1] > 0) || (y > 0 && md[(y - 1) * w + x] > 0) || (y < h - 1 && md[(y + 1) * w + x] > 0);
    if (near) ring.push(x, y);
  }
  if (!ring.length) return null;
  const stride = Math.max(1, Math.floor(ring.length / 2 / 400)) * 2; // look at no more than about 400 ring points
  let best = null, bestScore = Infinity;
  const size = Math.max(box.w, box.h);
  for (const dist of [size * 1.1 + 4, size * 1.8 + 8, size * 2.8 + 12]) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2, dx = Math.round(Math.cos(ang) * dist), dy = Math.round(Math.sin(ang) * dist);
      if (box.x + dx < 0 || box.y + dy < 0 || box.x + box.w + dx > w || box.y + box.h + dy > h) continue;
      let score = 0, used = 0, bad = false;
      for (let i = 0; i < ring.length; i += stride) {
        const x = ring[i], y = ring[i + 1], q = ((y + dy) * w + x + dx) * 4, p = (y * w + x) * 4;
        if (md[(y + dy) * w + x + dx] > 0 || d[q + 3] < 128) { bad = true; break; }
        score += (d[p] - d[q]) ** 2 + (d[p + 1] - d[q + 1]) ** 2 + (d[p + 2] - d[q + 2]) ** 2;
        used++;
      }
      if (bad || !used) continue;
      // the patch itself must not overlap the area being healed
      let overlap = false;
      for (let y = box.y; y < box.y + box.h && !overlap; y += Math.max(1, box.h >> 3)) for (let x = box.x; x < box.x + box.w; x += Math.max(1, box.w >> 3)) if (md[y * w + x] > 0 && md[(y + dy) * w + x + dx] > 0) { overlap = true; break; }
      if (overlap) continue;
      score /= used;
      if (score < bestScore) { bestScore = score; best = { bmp, dx, dy }; }
    }
  }
  return best;
}
