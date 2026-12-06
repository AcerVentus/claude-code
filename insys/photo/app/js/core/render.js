// Turning the stack of layers into one picture, exactly (this is what is saved
// and exported; the screen uses the browser's own compositing, which follows
// the same rules).
import { Bitmap, intersect } from './pixels.js';
import { compositeOver, mixInto } from './blend.js';
import { compileAdjustment } from './adjust.js';
import { renderEffects } from './effects.js';

/** Put one layer on top of `out`, which shows the rectangle `r` of the picture. */
export function drawLayer(out, layer, r, opts = {}) {
  const opacity = layer.opacity * (opts.opacity ?? 1);
  if (opacity <= 0) return;
  if (layer.kind === 'adjust') {
    const changed = out.clone();
    compileAdjustment(layer.adjust.type, layer.adjust.params)(changed.data);
    mixInto(out, changed, opacity, layer.mask && layer.maskOn ? layer.mask : null, layer.x - r.x, layer.y - r.y);
    return;
  }
  if (!layer.bmp) return;
  const fx = opts.effects === false ? null : renderEffects(layer);
  if (fx && fx.under) compositeOver(out, fx.under.bmp, fx.under.x - r.x, fx.under.y - r.y, { opacity });
  compositeOver(out, layer.bmp, layer.x - r.x, layer.y - r.y, { opacity, mode: layer.blend, mask: layer.mask && layer.maskOn ? layer.mask : null });
  if (fx && fx.over) compositeOver(out, fx.over.bmp, fx.over.x - r.x, fx.over.y - r.y, { opacity });
}

/**
 * The picture as one bitmap.
 * opts: rect (part of the picture, default all), background ([r, g, b] to make it opaque),
 *   layers (which to draw, default the visible ones), below (id: only the layers under this one).
 */
export function flatten(doc, opts = {}) {
  const r = opts.rect || { x: 0, y: 0, w: doc.w, h: doc.h };
  const out = new Bitmap(r.w, r.h);
  let layers = opts.layers || doc.layers.filter((l) => l.visible);
  if (opts.below != null) { const stop = doc.indexOf(opts.below); layers = layers.filter((l) => doc.indexOf(l.id) < stop); }
  for (const layer of layers) drawLayer(out, layer, r);
  if (opts.background) {
    const bg = new Bitmap(r.w, r.h).fill([opts.background[0], opts.background[1], opts.background[2], 255]);
    compositeOver(bg, out, 0, 0);
    return bg;
  }
  return out;
}

/** The colour of the picture at one point: of all visible layers together, or of one layer. */
export function colorAt(doc, x, y, layer = null) {
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= doc.w || y >= doc.h) return null;
  if (layer) {
    if (!layer.bmp) return null;
    const lx = x - layer.x, ly = y - layer.y;
    if (lx < 0 || ly < 0 || lx >= layer.bmp.w || ly >= layer.bmp.h) return [0, 0, 0, 0];
    return layer.bmp.pixel(lx, ly);
  }
  return flatten(doc, { rect: { x, y, w: 1, h: 1 } }).pixel(0, 0);
}

/** A small picture of one layer for the layers panel (nearest pixel, quick). Returns a Bitmap of at most size x size. */
export function thumbnail(doc, layer, size = 40) {
  const scale = Math.min(size / doc.w, size / doc.h), tw = Math.max(1, Math.round(doc.w * scale)), th = Math.max(1, Math.round(doc.h * scale));
  const out = new Bitmap(tw, th);
  if (!layer.bmp) return out;
  const b = layer.bmp, m = layer.mask && layer.maskOn ? layer.mask : null;
  for (let y = 0; y < th; y++) {
    const sy = Math.floor((y + 0.5) / scale) - layer.y;
    if (sy < 0 || sy >= b.h) continue;
    for (let x = 0; x < tw; x++) {
      const sx = Math.floor((x + 0.5) / scale) - layer.x;
      if (sx < 0 || sx >= b.w) continue;
      const s = (sy * b.w + sx) * 4, d = (y * tw + x) * 4;
      out.data[d] = b.data[s]; out.data[d + 1] = b.data[s + 1]; out.data[d + 2] = b.data[s + 2];
      out.data[d + 3] = m ? (b.data[s + 3] * m.data[sy * b.w + sx]) / 255 : b.data[s + 3];
    }
  }
  return out;
}
export { intersect };
