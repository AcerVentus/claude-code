// Pixels, geometry, blend modes and putting layers together, checked against NumPy and Pillow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { oracle, png, tmp, picture, noise, flat, maxDiff, same, Bitmap, Mask } from './helpers-core.mjs';
import * as P from '../app/js/core/pixels.js';
import { BLEND_MODES, compositeOver, mixInto } from '../app/js/core/blend.js';
import { makeLayer, newDocument } from '../app/js/core/document.js';
import { flatten, colorAt, thumbnail } from '../app/js/core/render.js';
import { rectMask } from '../app/js/core/selection.js';

test('a bitmap refuses sizes and data that do not fit', () => {
  assert.throws(() => new Bitmap(0, 5));
  assert.throws(() => new Bitmap(2.5, 5));
  assert.throws(() => new Bitmap(2, 2, new Uint8ClampedArray(3)));
  const b = new Bitmap(3, 2).fill([10, 20, 30, 40]);
  assert.deepEqual(b.pixel(2, 1), [10, 20, 30, 40]);
  const c = b.cloneForEdit();
  assert.equal(c.token, b.token, 'a copy made for editing counts as the same picture for the screen');
  assert.notEqual(b.clone().token, b.token);
});

test('rectangles: intersect and union', () => {
  assert.deepEqual(P.intersect({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 6, w: 10, h: 10 }), { x: 5, y: 6, w: 5, h: 4 });
  assert.equal(P.intersect({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 }), null);
  assert.deepEqual(P.union({ x: 0, y: 0, w: 2, h: 2 }, { x: 5, y: 6, w: 1, h: 1 }), { x: 0, y: 0, w: 6, h: 7 });
  assert.deepEqual(P.union(null, { x: 1, y: 2, w: 3, h: 4 }), { x: 1, y: 2, w: 3, h: 4 });
});

test('crop, blit and the bounds of what is there', () => {
  const b = noise(20, 15, 3);
  const c = P.crop(b, -3, -2, 10, 8);
  assert.deepEqual(c.pixel(0, 0), [0, 0, 0, 0], 'outside the source is transparent');
  assert.deepEqual(c.pixel(3, 2), b.pixel(0, 0));
  assert.deepEqual(c.pixel(9, 7), b.pixel(6, 5));
  const big = new Bitmap(30, 30);
  P.blit(big, b, 25, 20);
  assert.deepEqual(big.pixel(25, 20), b.pixel(0, 0));
  assert.deepEqual(big.pixel(29, 29), b.pixel(4, 9));
  const e = new Bitmap(12, 12);
  assert.equal(P.contentBounds(e), null);
  e.setPixel(3, 4, [1, 2, 3, 9]); e.setPixel(8, 10, [1, 2, 3, 255]);
  assert.deepEqual(P.contentBounds(e), { x: 3, y: 4, w: 6, h: 7 });
  const f = e.clone(); f.setPixel(5, 5, [9, 9, 9, 9]);
  assert.deepEqual(P.diffBounds(e, f), { x: 5, y: 5, w: 1, h: 1 });
  assert.equal(P.diffBounds(e, e.clone()), null);
});

test('quarter turns and flips match NumPy exactly', () => {
  const b = noise(23, 17, 5), src = png(b);
  for (const [op, out] of [['rot90', P.rotate90(b, 1)], ['rot180', P.rotate90(b, 2)], ['rot270', P.rotate90(b, 3)], ['fliph', P.flipH(b)], ['flipv', P.flipV(b)]]) {
    const r = oracle('geom', op, src, png(out));
    assert.ok(r.same_size && r.max === 0, `${op}: ${JSON.stringify(r)}`);
  }
  assert.ok(same(P.rotate90(P.rotate90(b, 1), 3), b));
  const m = new Mask(4, 3); m.data[1] = 200;
  assert.equal(P.rotate90(m, 1).data[1 * 3 + 2], 200, 'masks turn the same way');
});

test('resizing agrees with Pillow for every method, making pictures smaller and larger', () => {
  const b = picture(120, 90, 2), src = png(b);
  const limits = { nearest: [0, 0], bilinear: [14, 1.2], bicubic: [16, 1.2], lanczos: [16, 1.2] };
  for (const method of P.RESAMPLE_METHODS) {
    for (const [w, h] of [[60, 45], [47, 31], [240, 180], [150, 200]]) {
      const out = P.resize(b, w, h, method);
      assert.equal(out.w, w); assert.equal(out.h, h);
      const r = oracle('resize', method, src, png(out));
      const [mx, mean] = method === 'nearest' ? (w === 60 || w === 240 ? [0, 0] : [255, 3]) : limits[method];
      assert.ok(r.max <= mx && r.mean <= mean, `${method} to ${w}x${h}: ${JSON.stringify(r)}`);
    }
  }
});

test('resizing does not let the colour of invisible pixels leak in', () => {
  const b = new Bitmap(8, 8);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) b.setPixel(x, y, x < 4 ? [255, 0, 0, 255] : [0, 255, 0, 0]);
  for (const method of ['bilinear', 'bicubic', 'lanczos']) {
    const out = P.resize(b, 16, 16, method);
    for (let x = 0; x < 16; x++) { const p = out.pixel(x, 8); if (p[3] > 0) assert.ok(p[0] >= 250 && p[1] <= 5, `${method} at x=${x}: ${p}`); }
  }
});

test('matrices: multiply, invert, and transform by whole steps is exact', () => {
  const m = P.multiply(P.translate(10, 5), P.scaling(2, 3));
  assert.deepEqual(P.applyMatrix(m, 1, 1), [12, 8]);
  const inv = P.invert(m), back = P.applyMatrix(inv, 12, 8);
  assert.ok(Math.abs(back[0] - 1) < 1e-9 && Math.abs(back[1] - 1) < 1e-9);
  const b = noise(9, 7, 4);
  const moved = P.transform(b, P.translate(3, 2), { x: 0, y: 0, w: 14, h: 10 }, { smooth: true });
  assert.deepEqual(moved.pixel(3, 2), b.pixel(0, 0));
  assert.deepEqual(moved.pixel(11, 8), b.pixel(8, 6));
  assert.deepEqual(moved.pixel(0, 0), [0, 0, 0, 0]);
  // a quarter turn through the matrix path gives the same picture as the exact quarter turn
  const rot = P.multiply(P.translate(7, 0), P.rotation(Math.PI / 2));
  const bounds = P.transformedBounds(rot, 9, 7);
  assert.deepEqual(bounds, { x: 0, y: 0, w: 7, h: 9 });
  assert.ok(maxDiff(P.transform(b, rot, bounds, { smooth: true }), P.rotate90(b, 1)) <= 1);
  // doubling without smoothing repeats every pixel
  const dbl = P.transform(b, P.scaling(2, 2), { x: 0, y: 0, w: 18, h: 14 }, { smooth: false });
  assert.deepEqual(dbl.pixel(5, 3), b.pixel(2, 1));
});

test('every blend mode matches the W3C formulas (checked in NumPy), with opaque and see-through pictures', () => {
  const back = picture(64, 48, 11), src = picture(64, 48, 12), backA = picture(64, 48, 13, 'soft'), srcA = noise(64, 48, 14);
  const fb = png(back), fs2 = png(src), fba = png(backA), fsa = png(srcA);
  assert.equal(BLEND_MODES.length, 16);
  for (const [mode] of BLEND_MODES) {
    const out = compositeOver(back.clone(), src, 0, 0, { mode });
    let r = oracle('blend', mode, fb, fs2, png(out));
    assert.ok(r.max <= 1, `${mode}, opaque: ${JSON.stringify(r)}`);
    const out2 = compositeOver(backA.clone(), srcA, 0, 0, { mode, opacity: 0.7 });
    r = oracle('blend', mode, fba, fsa, png(out2), 0.7);
    assert.ok(r.max <= 2 && r.mean < 0.4, `${mode}, see-through at 70%: ${JSON.stringify(r)}`);
  }
});

test('compositing respects position, a mask and a clip rectangle', () => {
  const dst = flat(10, 10, [0, 0, 255, 255]), src = flat(4, 4, [255, 0, 0, 255]);
  const mask = new Mask(4, 4).fill(255); mask.data[0] = 0; mask.data[1] = 128;
  compositeOver(dst, src, 8, 8, { mask: null });
  assert.deepEqual(dst.pixel(9, 9), [255, 0, 0, 255]);
  assert.deepEqual(dst.pixel(7, 7), [0, 0, 255, 255]);
  const d2 = flat(10, 10, [0, 0, 255, 255]);
  compositeOver(d2, src, 2, 2, { mask, clip: { x: 0, y: 0, w: 5, h: 10 } });
  assert.deepEqual(d2.pixel(2, 2), [0, 0, 255, 255], 'masked out');
  assert.deepEqual(d2.pixel(3, 2), [128, 0, 127, 255], 'half masked');
  assert.deepEqual(d2.pixel(4, 2), [255, 0, 0, 255]);
  assert.deepEqual(d2.pixel(5, 2), [0, 0, 255, 255], 'outside the clip');
  const a = flat(2, 1, [100, 100, 100, 255]), b = flat(2, 1, [200, 0, 0, 255]);
  mixInto(a, b, 0.5);
  assert.deepEqual(a.pixel(0, 0), [150, 50, 50, 255]);
});

test('the flattened picture equals an independent composite of the layers (blend modes, opacity, masks, offsets)', () => {
  const doc = newDocument(80, 60, [255, 255, 255, 255]);
  const add = (props) => { const l = makeLayer({ id: doc.newId(), ...props }); doc.layers.push(l); return l; };
  const m = rectMask(40, 30, 5, 5, 30, 20); for (let i = 0; i < 40; i++) m.data[10 * 40 + i] = 100;
  const layers = [
    doc.layers[0],
    add({ bmp: picture(80, 60, 21, 'soft'), x: 0, y: 0, opacity: 1, blend: 'normal' }),
    add({ bmp: picture(40, 30, 22), x: 30, y: 20, opacity: 0.6, blend: 'multiply', mask: m }),
    add({ bmp: noise(50, 50, 23), x: -10, y: 35, opacity: 0.8, blend: 'screen' }),
    add({ bmp: picture(30, 80, 24, 'soft'), x: 60, y: -10, opacity: 0.5, blend: 'overlay' }),
    add({ bmp: picture(80, 60, 25), x: 0, y: 0, visible: false }),
    add({ bmp: picture(20, 20, 26), x: 5, y: 5, opacity: 1, blend: 'luminosity' }),
  ];
  const spec = { width: 80, height: 60, layers: layers.filter((l) => l.visible).map((l, i) => ({ file: png(l.bmp, `flat-${i}`), x: l.x, y: l.y, opacity: l.opacity, mode: l.blend, mask: l.mask ? png(l.mask, `flat-mask-${i}`) : null })) };
  const specFile = path.join(tmp, 'flatten.json');
  fs.writeFileSync(specFile, JSON.stringify(spec));
  const out = flatten(doc);
  const r = oracle('flatten', specFile, png(out));
  assert.ok(r.max <= 2 && r.mean < 0.2, JSON.stringify(r));
  // a part of the picture is the same as that part of the whole
  const part = flatten(doc, { rect: { x: 25, y: 15, w: 30, h: 20 } });
  assert.ok(same(part, P.crop(out, 25, 15, 30, 20)));
  assert.deepEqual(colorAt(doc, 40, 30), out.pixel(40, 30));
  assert.equal(colorAt(doc, 80, 0), null);
  const t = thumbnail(doc, layers[2], 40);
  assert.ok(t.w === 40 && t.h === 30);
  // an opaque background behind a see-through picture
  const clear = newDocument(4, 4, null);
  assert.deepEqual(flatten(clear).pixel(0, 0), [0, 0, 0, 0]);
  assert.deepEqual(flatten(clear, { background: [10, 20, 30] }).pixel(0, 0), [10, 20, 30, 255]);
});
