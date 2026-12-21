// Helpers for the tests of the picture engine (no window needed).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bitmap, Mask } from '../app/js/core/pixels.js';
import { encodePng } from '../app/js/core/png.js';
import { rng } from '../app/js/core/color.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const python = process.env.PYTHON || 'python3';
export const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-photo-')));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

/** Ask the independent checker (tests/oracle.py: Pillow, NumPy, psd-tools). Returns its JSON answer. */
export function oracle(command, ...args) {
  return JSON.parse(execFileSync(python, ['-W', 'ignore', path.join(here, 'oracle.py'), command, ...args.map(String)], { maxBuffer: 64 * 1024 * 1024 }).toString());
}
let counter = 0;
/** Write a bitmap or mask as a PNG in the temporary folder. Returns the path. */
export function png(img, name = `img${++counter}`) {
  const file = path.join(tmp, `${name}.png`);
  fs.writeFileSync(file, encodePng(img));
  return file;
}
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * A test picture with smooth areas, hard edges and noise, so that mistakes show.
 * alpha: 'opaque', 'soft' (a see-through gradient with holes) or 'random'.
 */
export function picture(w, h, seed = 1, alpha = 'opaque') {
  const r = rng(seed), b = new Bitmap(w, h), d = b.data;
  const cx = w * (0.3 + 0.4 * r()), cy = h * (0.3 + 0.4 * r()), rad = Math.min(w, h) * (0.2 + 0.2 * r());
  const c1 = [r() * 255, r() * 255, r() * 255], c2 = [r() * 255, r() * 255, r() * 255];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, inside = Math.hypot(x - cx, y - cy) < rad, stripe = ((x >> 3) + (y >> 3)) & 1;
    d[i] = inside ? c1[0] : (x / w) * 255;
    d[i + 1] = inside ? c1[1] + (stripe ? 20 : 0) : (y / h) * 255;
    d[i + 2] = inside ? c1[2] : c2[2] * (stripe ? 1 : 0.6) + r() * 30;
    d[i + 3] = alpha === 'opaque' ? 255 : alpha === 'random' ? Math.floor(r() * 256) : (inside ? 255 : Math.max(0, Math.min(255, 300 * (x / w) - 20))) * (y % 11 === 0 && x % 7 < 3 ? 0 : 1);
  }
  return b;
}
export function noise(w, h, seed = 1, alpha = true) {
  const r = rng(seed), b = new Bitmap(w, h);
  for (let i = 0; i < b.data.length; i++) b.data[i] = (i & 3) === 3 && !alpha ? 255 : Math.floor(r() * 256);
  return b;
}
export function flat(w, h, color) { return new Bitmap(w, h).fill(color); }
/** The largest difference between two bitmaps (or masks) of the same size. Colour under fully transparent pixels is not counted. */
export function maxDiff(a, b) {
  if (a.w !== b.w || a.h !== b.h) return Infinity;
  let m = 0;
  const A = a.data, B = b.data, rgba = a instanceof Bitmap;
  for (let i = 0; i < A.length; i++) {
    if (rgba && (i & 3) !== 3 && A[i | 3] === 0 && B[i | 3] === 0) continue;
    const d = Math.abs(A[i] - B[i]);
    if (d > m) m = d;
  }
  return m;
}
export const same = (a, b) => maxDiff(a, b) === 0;
export const px = (bmp, x, y) => bmp.pixel(x, y);
export const count = (mask, fn = (v) => v > 0) => { let n = 0; for (const v of mask.data) if (fn(v)) n++; return n; };
/** Everything that makes up the state of a picture, as one string. */
export function fingerprint(doc) {
  return JSON.stringify({
    w: doc.w, h: doc.h, sel: doc.selection ? sha(doc.selection.data) : null,
    layers: doc.layers.map((l) => ({ id: l.id, name: l.name, kind: l.kind, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, x: l.x, y: l.y, maskOn: l.maskOn, text: l.text, adjust: l.adjust, fx: l.fx,
      bmp: l.bmp ? `${l.bmp.w}x${l.bmp.h}:${sha(l.bmp.data)}` : null, mask: l.mask ? `${l.mask.w}x${l.mask.h}:${sha(l.mask.data)}` : null })),
  });
}
export { Bitmap, Mask, fs, path };
