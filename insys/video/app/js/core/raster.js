// The reference picture: a frame plan drawn in plain JavaScript, one pixel at a time.
// It is slow and exact. The GPU shaders in engine/gpu.js do the same sums; the tests compare the
// two, and a computer with no usable GPU falls back to this file.
//
// Colour is premultiplied by opacity throughout. Each part of a layer is placed by going from a
// pixel of the output back to a point of its source, so both drawings follow the same formulas.

export const WIPE_SOFT = 0.04;

export function hexColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '') || [null, '000000'];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * The numbers that place one part of a layer. `src` is { w, h, turn } of its picture (turn: the
 * quarter turns clockwise, in degrees, that the stored picture needs to stand upright), the plan is in
 * project pixels, and k is output pixels per project pixel. When the picture is drawn at less than
 * half its size it is first averaged down by a whole factor (`shrink`), which keeps it smooth.
 */
export function placement(part, plan, src, k) {
  // footage from a phone is often stored on its side, with a note saying how far to turn it
  const turn4 = (((src.turn || 0) / 90) % 4 + 4) % 4, onSide = turn4 % 2 === 1;
  const sw = onSide ? src.h : src.w, sh = onSide ? src.w : src.h;
  const fit = Math.min(plan.width / sw, plan.height / sh);
  const size = fit * part.scale;                       // project pixels per source pixel
  const turn = (part.rotation * Math.PI) / 180;
  const shrink = Math.max(1, Math.min(8, Math.floor(1 / (size * k) + 1e-9)));
  return {
    cx: plan.width / 2 + part.x + part.offX, cy: plan.height / 2 + part.y + part.offY,
    cos: Math.cos(turn), sin: Math.sin(turn), size, shrink,
    sw, sh, tw: src.w, th: src.h, turn4, flipX: part.flipH ? -1 : 1, flipY: part.flipV ? -1 : 1,
    cropL: part.cropL, cropT: part.cropT, cropR: part.cropR, cropB: part.cropB,
    edge: size * k,                                     // output pixels per source pixel, for the soft edge
  };
}

/** How much of a wipe shows at a point of the output (u, v from 0 to 1). */
export function wipeCover(wipe, u, v) {
  if (!wipe) return 1;
  const along = wipe.dir === 'right' ? u : wipe.dir === 'left' ? 1 - u : wipe.dir === 'down' ? v : 1 - v;
  const shown = Math.min(1, Math.max(0, (wipe.p * (1 + WIPE_SOFT) - along) / WIPE_SOFT));
  return wipe.keep === 'new' ? shown : 1 - shown;
}

/** Average a picture down by a whole factor n. Returns { w, h, data } of floats, premultiplied, 0 to 1. */
export function shrinkBy(src, n) {
  const w = Math.ceil(src.w / n), h = Math.ceil(src.h / n);
  const out = new Float32Array(w * h * 4), d = src.data, scale = src.float ? 1 : 1 / 255;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      // the last block of a row or column repeats the edge, as a clamped texture read does
      for (let j = 0; j < n; j++) {
        const sy = Math.min(src.h - 1, y * n + j);
        for (let i = 0; i < n; i++) {
          const p = (sy * src.w + Math.min(src.w - 1, x * n + i)) * 4;
          r += d[p]; g += d[p + 1]; b += d[p + 2]; a += d[p + 3];
        }
      }
      const o = (y * w + x) * 4, f = scale / (n * n);
      out[o] = r * f; out[o + 1] = g * f; out[o + 2] = b * f; out[o + 3] = a * f;
    }
  }
  return { w, h, data: out, float: true };
}

function bilinear(tex, fx, fy, out) {
  const scale = tex.float ? 1 : 1 / 255, d = tex.data, w = tex.w, h = tex.h;
  const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
  const xa = Math.min(w - 1, Math.max(0, x0)), xb = Math.min(w - 1, Math.max(0, x0 + 1));
  const ya = Math.min(h - 1, Math.max(0, y0)), yb = Math.min(h - 1, Math.max(0, y0 + 1));
  const p00 = (ya * w + xa) * 4, p10 = (ya * w + xb) * 4, p01 = (yb * w + xa) * 4, p11 = (yb * w + xb) * 4;
  for (let c = 0; c < 4; c++) {
    const top = d[p00 + c] + (d[p10 + c] - d[p00 + c]) * tx, bottom = d[p01 + c] + (d[p11 + c] - d[p01 + c]) * tx;
    out[c] = (top + (bottom - top) * ty) * scale;
  }
}

const B = {
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  overlay: (b, s) => (b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)),
  darken: (b, s) => Math.min(b, s),
  lighten: (b, s) => Math.max(b, s),
  add: (b, s) => Math.min(1, b + s),
  difference: (b, s) => Math.abs(b - s),
};

/** Put a premultiplied colour (s) onto what is under it (dst at offset o), with a blend mode. "plus" just adds. */
export function blendOnto(dst, o, s, mode) {
  const sa = s[3], da = dst[o + 3];
  if (mode === 'plus') { for (let c = 0; c < 4; c++) dst[o + c] = Math.min(1, dst[o + c] + s[c]); return; }
  if (mode === 'normal' || !B[mode]) { for (let c = 0; c < 4; c++) dst[o + c] = s[c] + dst[o + c] * (1 - sa); return; }
  const f = B[mode];
  for (let c = 0; c < 3; c++) {
    const sc = sa > 0 ? s[c] / sa : 0, dc = da > 0 ? dst[o + c] / da : 0;
    dst[o + c] = s[c] * (1 - da) + dst[o + c] * (1 - sa) + sa * da * f(dc, sc);
  }
  dst[o + 3] = sa + da * (1 - sa);
}

/** Draw one part into a float picture `dst` (outW by outH, premultiplied), blended with `mode`. */
export function drawPart(dst, outW, outH, part, plan, k, source, mode) {
  const px = [0, 0, 0, 0];
  if (part.kind === 'solid') {
    const [r, g, b] = hexColor(part.color), a = part.opacity;
    for (let j = 0; j < outH; j++) for (let i = 0; i < outW; i++) {
      const m = a * wipeCover(part.wipe, (i + 0.5) / outW, (j + 0.5) / outH);
      if (m <= 0) continue;
      px[0] = r * m; px[1] = g * m; px[2] = b * m; px[3] = m;
      blendOnto(dst, (j * outW + i) * 4, px, mode);
    }
    return;
  }
  if (!source) return;
  const g = placement(part, plan, source, k);
  const tex = g.shrink > 1 ? shrinkBy(source, g.shrink) : source;
  for (let j = 0; j < outH; j++) {
    for (let i = 0; i < outW; i++) {
      const dx = (i + 0.5) / k - g.cx, dy = (j + 0.5) / k - g.cy;
      const qx = ((dx * g.cos + dy * g.sin) / g.size) * g.flipX, qy = ((-dx * g.sin + dy * g.cos) / g.size) * g.flipY;
      const u = qx / g.sw + 0.5, v = qy / g.sh + 0.5;
      const inside = Math.min(Math.min(u - g.cropL, 1 - g.cropR - u) * g.sw, Math.min(v - g.cropT, 1 - g.cropB - v) * g.sh) * g.edge;
      let cover = Math.min(1, Math.max(0, inside + 0.5)) * part.opacity;
      if (cover <= 0) continue;
      cover *= wipeCover(part.wipe, (i + 0.5) / outW, (j + 0.5) / outH);
      if (cover <= 0) continue;
      // from the picture as shown to the picture as stored
      const tu = g.turn4 === 1 ? v : g.turn4 === 2 ? 1 - u : g.turn4 === 3 ? 1 - v : u;
      const tv = g.turn4 === 1 ? 1 - u : g.turn4 === 2 ? 1 - v : g.turn4 === 3 ? u : v;
      bilinear(tex, (tu * g.tw) / g.shrink - 0.5, (tv * g.th) / g.shrink - 0.5, px);
      px[0] *= cover; px[1] *= cover; px[2] *= cover; px[3] *= cover;
      blendOnto(dst, (j * outW + i) * 4, px, mode);
    }
  }
}

/**
 * Draw a whole plan at outW by outH. `sourceOf(part)` returns { w, h, data } (premultiplied RGBA
 * bytes) for a media or title part, or null when it has no picture. Returns RGBA bytes, opaque.
 */
export function renderPlan(plan, outW, outH, sourceOf) {
  const k = outW / plan.width;
  const acc = new Float32Array(outW * outH * 4);
  let temp = null;
  const px = [0, 0, 0, 0];
  for (const layer of plan.layers) {
    if (layer.parts.length === 1) { const part = layer.parts[0]; drawPart(acc, outW, outH, part, plan, k, part.kind === 'solid' ? null : sourceOf(part), layer.blend); continue; }
    temp = temp || new Float32Array(outW * outH * 4);
    temp.fill(0);
    for (const part of layer.parts) drawPart(temp, outW, outH, part, plan, k, part.kind === 'solid' ? null : sourceOf(part), 'plus');
    for (let o = 0; o < temp.length; o += 4) {
      if (temp[o + 3] <= 0) continue;
      px[0] = temp[o]; px[1] = temp[o + 1]; px[2] = temp[o + 2]; px[3] = temp[o + 3];
      blendOnto(acc, o, px, layer.blend);
    }
  }
  const [br, bg, bb] = hexColor(plan.background);
  const out = new Uint8ClampedArray(outW * outH * 4);
  for (let o = 0; o < acc.length; o += 4) {
    const rest = 1 - acc[o + 3];
    out[o] = Math.round((acc[o] + br * rest) * 255); out[o + 1] = Math.round((acc[o + 1] + bg * rest) * 255);
    out[o + 2] = Math.round((acc[o + 2] + bb * rest) * 255); out[o + 3] = 255;
  }
  return out;
}
