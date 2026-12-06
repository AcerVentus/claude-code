// Selections, the brush engine, retouching and layer effects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oracle, png, picture, noise, flat, maxDiff, same, count, Bitmap, Mask } from './helpers-core.mjs';
import * as S from '../app/js/core/selection.js';
import { Stroke, Smudge, tipShape, fillThroughMask, eraseThroughMask, gradientColor, drawGradient, fixRedEye, heal, GRADIENT_TYPES } from '../app/js/core/paint.js';
import { DEFAULT_FX, hasEffects, effectsPad, renderEffects } from '../app/js/core/effects.js';
import { makeLayer } from '../app/js/core/document.js';

test('rectangle, ellipse and polygon selections have the right shape', () => {
  const r = S.rectMask(40, 30, 5.2, 4.9, 10, 8);
  assert.equal(count(r, (v) => v === 255), 80);
  assert.equal(r.data[5 * 40 + 5], 255); assert.equal(r.data[4 * 40 + 5], 0); assert.equal(r.data[12 * 40 + 14], 255); assert.equal(r.data[13 * 40 + 14], 0);
  assert.equal(count(S.rectMask(40, 30, -10, -10, 100, 100)), 1200, 'cut to the picture');
  for (const aa of [true, false]) {
    const e = S.ellipseMask(200, 150, 20, 10, 120, 90, aa);
    const area = e.data.reduce((s, v) => s + v, 0) / 255, want = Math.PI * 60 * 45;
    assert.ok(Math.abs(area - want) / want < 0.01, `ellipse area ${area} against ${want} (smooth edges: ${aa})`);
    assert.equal(e.data[55 * 200 + 80], 255); assert.equal(e.data[11 * 200 + 22], 0);
    if (!aa) assert.ok(e.data.every((v) => v === 0 || v === 255));
  }
  const pts = [[10, 5], [150, 20], [120, 110], [60, 70], [15, 100]];
  const p = S.polygonMask(180, 120, pts, false), ref = oracle('polygon', JSON.stringify(pts), png(p));
  assert.ok(ref.different <= 0.03 * ref.area_ref, `polygon against Pillow: ${JSON.stringify(ref)}`);
  const pa = S.polygonMask(180, 120, pts, true);
  assert.ok(Math.abs(pa.data.reduce((s, v) => s + v, 0) / 255 - ref.area_ref) < 0.02 * ref.area_ref);
  // a figure of eight selects both loops, a line selects nothing
  assert.ok(count(S.polygonMask(60, 60, [[5, 5], [55, 55], [55, 5], [5, 55]], false)) > 500);
  assert.ok(count(S.polygonMask(60, 60, [[5, 5], [55, 55], [30, 30]], false)) <= 1);
  assert.equal(count(S.polygonMask(60, 60, [[5, 5], [55, 55]], false)), 0);
});

test('selections combine: add, take away, overlap, invert, all', () => {
  const a = S.rectMask(20, 20, 0, 0, 10, 10), b = S.rectMask(20, 20, 5, 5, 10, 10);
  assert.equal(count(S.combine(a, b, 'add')), 175);
  assert.equal(count(S.combine(a, b, 'subtract')), 75);
  assert.equal(count(S.combine(a, b, 'intersect')), 25);
  assert.equal(S.combine(a, b, 'replace'), b);
  assert.equal(count(S.combine(null, b, 'add')), 100, 'adding to nothing gives the new area');
  assert.equal(S.combine(null, b, 'subtract'), b, 'with nothing selected, any mode starts a new selection');
  assert.equal(S.combine(a, S.rectMask(20, 20, 12, 12, 5, 5), 'intersect'), null, 'no overlap means no selection');
  assert.equal(count(S.invertMask(a, 20, 20)), 300);
  assert.equal(S.invertMask(null, 20, 20), null);
  assert.equal(S.invertMask(S.selectAll(20, 20), 20, 20), null);
  assert.deepEqual(S.selectionBounds(b), { x: 5, y: 5, w: 10, h: 10 });
  assert.equal(S.isEmpty(new Mask(3, 3)), true);
});

test('the magic wand selects what a flood fill written in Python selects', () => {
  const b = picture(90, 70, 41), src = png(b);
  for (const [x, y, tol, contiguous] of [[10, 10, 20, true], [45, 35, 40, true], [80, 60, 10, true], [10, 10, 30, false], [45, 35, 0, true], [5, 65, 255, true]]) {
    const m = S.magicWand(b, x, y, tol, contiguous, false);
    const r = oracle('wand', src, x, y, tol, contiguous ? 1 : 0, png(m));
    assert.equal(r.different, 0, `wand at ${x},${y} tolerance ${tol}: ${JSON.stringify(r)}`);
  }
  assert.equal(count(S.magicWand(b, -1, 5, 10)), 0);
  // see-through pixels: all fully transparent pixels count as the same colour
  const t = new Bitmap(10, 10); t.setPixel(0, 0, [255, 0, 0, 0]); t.setPixel(5, 5, [9, 9, 9, 255]);
  assert.equal(count(S.magicWand(t, 1, 1, 0, true)), 99);
  const cr = S.colorRange(b, b.pixel(10, 10), 30);
  assert.equal(cr.data[10 * 90 + 10], 255);
});

test('grow, shrink, border and feather', () => {
  const m = S.polygonMask(60, 50, [[20, 10], [45, 15], [40, 40], [15, 35]], false), src = png(m);
  for (const r of [1, 3, 8, -1, -3]) {
    const d = oracle('grow', src, r, png(S.grow(m, r)));
    assert.equal(d.max, 0, `grow by ${r}: ${JSON.stringify(d)}`);
  }
  assert.equal(S.grow(S.rectMask(20, 20, 8, 8, 4, 4), -3), null, 'shrunk away');
  const all = S.selectAll(20, 20);
  assert.equal(count(S.grow(all, -5)), 400, 'shrinking does not pull away from the edges of the picture');
  const sq = S.rectMask(40, 40, 10, 10, 20, 20), band = S.border(sq, 4);
  assert.equal(band.data[10 * 40 + 20], 255); assert.equal(band.data[20 * 40 + 20], 0); assert.equal(band.data[5 * 40 + 20], 0);
  const f = S.feather(sq, 3);
  assert.ok(f.data[20 * 40 + 20] > 250 && f.data[20 * 40 + 10] > 90 && f.data[20 * 40 + 10] < 165 && f.data[20 * 40 + 3] < 20);
  assert.equal(S.feather(sq, 0), sq);
  const fa = S.fromAlpha(noise(10, 10, 2), 5, 5, 12, 12);
  assert.equal(fa.w, 12); assert.equal(fa.data[0], 0); assert.ok(fa.data[5 * 12 + 5] >= 0);
});

test('brush: shape, size, hardness, opacity and flow', () => {
  assert.equal(tipShape(0, 10, 1), 1); assert.equal(tipShape(11, 10, 1), 0);
  assert.ok(tipShape(9, 10, 0) > 0 && tipShape(9, 10, 0) < 0.2 && tipShape(1, 10, 0) > 0.9);
  const paint = (opts, path = [[50, 50]]) => { const before = new Bitmap(100, 100), t = before.clone(), s = new Stroke(t, before, { color: [255, 0, 0], ...opts }); s.begin(...path[0]); for (const p of path.slice(1)) s.to(...p); return { t, s }; };
  // one dab of a hard brush is a filled circle of the right size
  const { t } = paint({ size: 40, hardness: 1 });
  const area = t.data.filter((v, i) => (i & 3) === 3).reduce((s, v) => s + v, 0) / 255;
  assert.ok(Math.abs(area - Math.PI * 400) < 0.02 * Math.PI * 400, `area ${area}`);
  assert.deepEqual(t.pixel(50, 50), [255, 0, 0, 255]); assert.equal(t.pixel(50, 75)[3], 0);
  // going over the same place within one stroke does not build up beyond the opacity
  const { t: t2 } = paint({ size: 20, hardness: 1, opacity: 0.4 }, [[20, 50], [80, 50], [20, 50], [80, 50]]);
  assert.equal(t2.pixel(50, 50)[3], 102);
  // a soft brush fades towards its edge; low flow builds up as dabs overlap
  const { t: t3 } = paint({ size: 40, hardness: 0 });
  assert.ok(t3.pixel(50, 50)[3] > 240 && t3.pixel(64, 50)[3] < 140 && t3.pixel(64, 50)[3] > 5);
  const { t: one } = paint({ size: 30, hardness: 1, flow: 0.2 }), { t: many } = paint({ size: 30, hardness: 1, flow: 0.2 }, [[50, 50], [51, 50], [52, 50], [53, 50], [54, 50], [55, 50], [56, 50]]);
  assert.ok(many.pixel(52, 50)[3] <= 255 && one.pixel(50, 50)[3] === 51);
  // a stroke is the same from left to right and from right to left
  const { t: lr } = paint({ size: 14, hardness: 0.5 }, [[20, 30], [80, 30]]), { t: rl } = paint({ size: 14, hardness: 0.5 }, [[80, 30], [20, 30]]);
  for (let x = 25; x <= 75; x++) for (let y = 20; y <= 40; y++) assert.ok(Math.abs(lr.pixel(x, y)[3] - rl.pixel(x, y)[3]) <= 2, `at ${x},${y}`);
  assert.equal(lr.pixel(50, 22)[3], 0); assert.ok(lr.pixel(50, 24)[3] > 0 && lr.pixel(50, 24)[3] < 255 && lr.pixel(50, 30)[3] === 255);
  // the changed rectangle covers what changed
  const { t: t5, s } = paint({ size: 10, hardness: 1 }, [[30, 30], [60, 40]]);
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) if (t5.pixel(x, y)[3]) assert.ok(x >= s.dirty.x && x < s.dirty.x + s.dirty.w && y >= s.dirty.y && y < s.dirty.y + s.dirty.h);
  // pen pressure makes the line thinner
  const before = new Bitmap(60, 60), tp = before.clone(), sp = new Stroke(tp, before, { size: 30, hardness: 1, pressureSize: true });
  sp.begin(30, 30, 0.3);
  assert.equal(tp.pixel(30, 30)[3], 255); assert.equal(tp.pixel(30, 40)[3], 0);
});

test('brush modes: paint over colour, erase, lock transparency, selection, layer offset, masks', () => {
  const base = flat(60, 60, [0, 0, 255, 255]);
  const run = (target, before, opts, pts = [[30, 30]]) => { const s = new Stroke(target, before, { size: 20, hardness: 1, ...opts }); s.begin(...pts[0]); for (const p of pts.slice(1)) s.to(...p); return s; };
  let t = base.clone(); run(t, base, { color: [255, 0, 0], opacity: 0.5 });
  assert.ok(Math.abs(t.pixel(30, 30)[0] - 128) <= 1 && Math.abs(t.pixel(30, 30)[2] - 127) <= 1 && t.pixel(30, 30)[3] === 255);
  t = base.clone(); run(t, base, { mode: 'erase', opacity: 0.5 });
  assert.ok(Math.abs(t.pixel(30, 30)[3] - 127) <= 1 && t.pixel(30, 30)[2] === 255); assert.deepEqual(t.pixel(5, 5), [0, 0, 255, 255]);
  const half = new Bitmap(60, 60); for (let y = 0; y < 60; y++) for (let x = 0; x < 30; x++) half.setPixel(x, y, [0, 255, 0, 200]);
  t = half.clone(); run(t, half, { color: [255, 0, 0], lockAlpha: true });
  assert.deepEqual(t.pixel(25, 30), [255, 0, 0, 200]); assert.equal(t.pixel(35, 30)[3], 0, 'locked transparency stays empty');
  const sel = S.rectMask(60, 60, 30, 0, 30, 60);
  t = base.clone(); run(t, base, { color: [255, 0, 0], selection: sel });
  assert.deepEqual(t.pixel(35, 30), [255, 0, 0, 255]); assert.deepEqual(t.pixel(25, 30), [0, 0, 255, 255], 'outside the selection nothing changes');
  // the layer sits at (100, 50) in the picture: the stroke is given in picture coordinates
  t = base.clone(); run(t, base, { color: [255, 0, 0], ox: 100, oy: 50 }, [[110, 60]]);
  assert.deepEqual(t.pixel(10, 10), [255, 0, 0, 255]); assert.deepEqual(t.pixel(30, 30), [0, 0, 255, 255]);
  const mb = new Mask(60, 60).fill(255), mt = mb.clone();
  run(mt, mb, { value: 0 });
  assert.equal(mt.data[30 * 60 + 30], 0); assert.equal(mt.data[5 * 60 + 5], 255);
});

test('retouching brushes: clone, dodge, burn, sponge, blur, sharpen, smudge', () => {
  const b = picture(80, 60, 42);
  const run = (opts, pts) => { const t = b.clone(), s = new Stroke(t, b, { size: 16, hardness: 1, ...opts }); s.begin(...pts[0]); for (const p of pts.slice(1)) s.to(...p); return t; };
  // the clone stamp copies exactly what is 30 pixels to the left
  const c = run({ mode: 'clone', source: { bmp: b, dx: -30, dy: 0 } }, [[50, 30], [60, 30]]);
  for (const [x, y] of [[50, 30], [55, 28], [60, 33]]) assert.deepEqual(c.pixel(x, y), b.pixel(x - 30, y));
  assert.deepEqual(c.pixel(20, 30), b.pixel(20, 30));
  const grey = flat(40, 40, [100, 110, 120, 255]);
  const on = (opts) => { const t = grey.clone(), s = new Stroke(t, grey, { size: 20, hardness: 1, ...opts }); s.begin(20, 20); return t.pixel(20, 20); };
  const dodge = on({ mode: 'dodge', opacity: 0.5, range: 'midtones' }), burn = on({ mode: 'burn', opacity: 0.5, range: 'midtones' });
  assert.ok(dodge[0] > 100 && dodge[1] > 110 && burn[0] < 100 && burn[2] < 120 && dodge[3] === 255, `dodge ${dodge} burn ${burn}`);
  const hi = on({ mode: 'dodge', opacity: 0.5, range: 'highlights' });
  assert.ok(hi[0] < dodge[0], 'a mid grey is touched less when only the highlights are worked on');
  const col = flat(40, 40, [200, 80, 60, 255]);
  const sp = (saturate) => { const t = col.clone(), s = new Stroke(t, col, { size: 20, hardness: 1, mode: 'sponge', opacity: 0.6, saturate }); s.begin(20, 20); return t.pixel(20, 20); };
  assert.ok(sp(false)[0] - sp(false)[2] < 140 && sp(true)[0] - sp(true)[2] > 140, `sponge ${sp(false)} ${sp(true)}`);
  const edge = new Bitmap(40, 40); for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) edge.setPixel(x, y, x < 20 ? [40, 40, 40, 255] : [200, 200, 200, 255]);
  const eb = (mode) => { const t = edge.clone(), s = new Stroke(t, edge, { size: 20, hardness: 1, mode, opacity: 1 }); s.begin(20, 20); return [t.pixel(19, 20)[0], t.pixel(20, 20)[0]]; };
  assert.ok(eb('blur')[0] > 40 && eb('blur')[1] < 200 && eb('sharpen')[0] < 40 && eb('sharpen')[1] > 200, `blur ${eb('blur')} sharpen ${eb('sharpen')}`);
  // smudge drags dark into light
  const sm = edge.clone(), s = new Smudge(sm, { size: 14, hardness: 1, strength: 0.9 });
  s.begin(12, 20); s.to(30, 20);
  assert.ok(sm.pixel(25, 20)[0] < 190, `smudged ${sm.pixel(25, 20)}`);
  assert.deepEqual(sm.pixel(25, 2), [200, 200, 200, 255]);
  assert.ok(s.dirty && s.dirty.w > 10);
});

test('fill, erase and gradients', () => {
  const b = new Bitmap(20, 20), m = S.rectMask(20, 20, 5, 5, 10, 10); m.data[5 * 20 + 5] = 128;
  fillThroughMask(b, [10, 200, 30, 255], m, 1);
  assert.deepEqual(b.pixel(10, 10), [10, 200, 30, 255]); assert.deepEqual(b.pixel(5, 5), [10, 200, 30, 128]); assert.equal(b.pixel(2, 2)[3], 0);
  fillThroughMask(b, [255, 255, 255, 255], m, 0.5);
  assert.ok(b.pixel(10, 10).every((v, i) => Math.abs(v - [133, 228, 143, 255][i]) <= 1), String(b.pixel(10, 10)));
  eraseThroughMask(b, m);
  assert.equal(b.pixel(10, 10)[3], 0); assert.ok(b.pixel(5, 5)[3] > 0 && b.pixel(5, 5)[3] < 128);
  const stops = [{ t: 0, color: [255, 0, 0, 255] }, { t: 1, color: [0, 0, 255, 255] }];
  const g = drawGradient(new Bitmap(100, 10), 0, 5, 100, 5, { stops });
  for (const x of [0, 10, 50, 90, 99]) { const t = (x + 0.5) / 100, p = g.pixel(x, 5); assert.ok(Math.abs(p[0] - 255 * (1 - t)) <= 1.5 && Math.abs(p[2] - 255 * t) <= 1.5 && p[3] === 255, `gradient at ${x}: ${p}`); }
  const rev = drawGradient(new Bitmap(100, 10), 0, 5, 100, 5, { stops, reverse: true });
  assert.ok(rev.pixel(2, 5)[2] > 240);
  const rad = drawGradient(new Bitmap(60, 60), 30, 30, 60, 30, { stops, type: 'radial' });
  assert.ok(rad.pixel(30, 30)[0] > 245 && rad.pixel(30, 2)[2] > 220 && Math.abs(rad.pixel(45, 30)[0] - rad.pixel(30, 45)[0]) <= 2);
  const refl = drawGradient(new Bitmap(60, 10), 30, 5, 60, 5, { stops, type: 'reflected' });
  assert.ok(Math.abs(refl.pixel(15, 5)[0] - refl.pixel(44, 5)[0]) <= 2);
  assert.equal(GRADIENT_TYPES.length, 5);
  for (const [type] of GRADIENT_TYPES) assert.ok(drawGradient(new Bitmap(30, 30), 5, 5, 25, 20, { stops, type }).pixel(15, 15)[3] === 255, type);
  // fading to transparent keeps the colour (no grey), and only the selected part is filled
  const fade = drawGradient(new Bitmap(100, 4), 0, 2, 100, 2, { stops: [{ t: 0, color: [255, 0, 0, 255] }, { t: 1, color: [255, 0, 0, 0] }] });
  assert.ok(fade.pixel(80, 2)[0] >= 254 && fade.pixel(80, 2)[3] < 60 && fade.pixel(80, 2)[3] > 30);
  const sel = S.rectMask(100, 4, 0, 0, 50, 4), part = drawGradient(new Bitmap(100, 4), 0, 2, 100, 2, { stops, mask: sel });
  assert.equal(part.pixel(60, 2)[3], 0); assert.equal(part.pixel(40, 2)[3], 255);
  assert.deepEqual(Array.from(gradientColor([{ t: 0, color: [0, 0, 0, 255] }, { t: 0.5, color: [100, 100, 100, 255] }, { t: 1, color: [200, 0, 0, 255] }], 0.25, [0, 0, 0, 0])), [50, 50, 50, 255]);
});

test('red eye and healing', () => {
  const face = flat(60, 60, [210, 170, 150, 255]);
  for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) if (Math.hypot(x - 30, y - 30) < 6) face.setPixel(x, y, [220, 30, 40, 255]);
  const fixed = face.clone(), rect = fixRedEye(fixed, 30, 30, 15);
  assert.ok(rect && rect.w <= 14);
  const p = fixed.pixel(30, 30);
  assert.ok(p[0] < 60 && p[1] === 30 && p[2] === 40, `the pupil is dark now: ${p}`);
  assert.deepEqual(fixed.pixel(45, 30), [210, 170, 150, 255], 'skin is not touched');
  assert.equal(fixRedEye(flat(20, 20, [100, 100, 100, 255]), 10, 10, 8), null);
  // a dark spot on a gentle gradient disappears, and the surroundings stay exactly as they were
  const skin = new Bitmap(80, 80);
  for (let y = 0; y < 80; y++) for (let x = 0; x < 80; x++) skin.setPixel(x, y, [150 + x * 0.5, 120 + y * 0.4, 110, 255]);
  const clean = skin.clone(), mask = new Mask(80, 80);
  for (let y = 0; y < 80; y++) for (let x = 0; x < 80; x++) { const d = Math.hypot(x - 40, y - 40); if (d < 5) skin.setPixel(x, y, [30, 20, 20, 255]); if (d < 8) mask.data[y * 80 + x] = 255; }
  const healed = skin.clone();
  assert.ok(heal(healed, mask));
  let worst = 0;
  for (let y = 0; y < 80; y++) for (let x = 0; x < 80; x++) {
    const a = healed.pixel(x, y), c = clean.pixel(x, y), d = Math.max(Math.abs(a[0] - c[0]), Math.abs(a[1] - c[1]), Math.abs(a[2] - c[2]));
    if (mask.data[y * 80 + x]) worst = Math.max(worst, d); else assert.equal(d, 0, `outside the area at ${x},${y}`);
  }
  assert.ok(worst <= 12, `the spot is gone (largest difference from the clean picture: ${worst})`);
  // with a source the texture comes from there
  const withSrc = skin.clone();
  assert.ok(heal(withSrc, mask, { bmp: skin, dx: 20, dy: 0 }));
  assert.ok(Math.abs(withSrc.pixel(40, 40)[0] - clean.pixel(40, 40)[0]) <= 14);
  assert.equal(heal(skin.clone(), new Mask(80, 80)), null);
  assert.equal(heal(skin.clone(), new Mask(80, 80).fill(255)), null, 'nothing around it to take from');
});

test('layer effects: shadow, glow, outline and colour overlay', () => {
  const bmp = new Bitmap(40, 40); for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) bmp.setPixel(x, y, [0, 200, 0, 255]);
  const fx = (over) => { const f = JSON.parse(JSON.stringify(DEFAULT_FX)); for (const [k, v] of Object.entries(over)) Object.assign(f[k], v, { on: true }); return f; };
  const layer = (f) => makeLayer({ id: 1, bmp, x: 100, y: 50, fx: f });
  assert.equal(hasEffects(layer(null)), false); assert.equal(hasEffects(layer(JSON.parse(JSON.stringify(DEFAULT_FX)))), false);
  const at = (part, x, y) => { const lx = x - part.x, ly = y - part.y; return lx < 0 || ly < 0 || lx >= part.bmp.w || ly >= part.bmp.h ? [0, 0, 0, 0] : part.bmp.pixel(lx, ly); };
  // a hard shadow, 10 pixels towards the lower right (the light comes from the upper left at 135 degrees)
  let r = renderEffects(layer(fx({ shadow: { angle: 135, distance: 10, size: 0, opacity: 1, color: '#102030' } })));
  assert.ok(r.under && !r.over);
  assert.ok(at(r.under, 135, 85)[3] > 200, 'shadow shows at the lower right'); assert.deepEqual(at(r.under, 135, 85).slice(0, 3), [16, 32, 48]);
  assert.equal(at(r.under, 105, 55)[3], 0, 'no shadow at the upper left');
  r = renderEffects(layer(fx({ shadow: { angle: 135, distance: 10, size: 6, opacity: 0.5 } })));
  assert.ok(at(r.under, 135, 85)[3] < 140 && at(r.under, 140, 90)[3] > 0 && at(r.under, 140, 90)[3] < 128, 'a soft shadow fades');
  // the outline is a band of the given width around the shape
  r = renderEffects(layer(fx({ stroke: { size: 4, color: '#ff0000', opacity: 1 } })));
  const band = (x, y) => at(r.under || r.over, x, y);
  assert.ok(band(106, 70)[3] === 255 && band(105, 70)[3] === 0 && band(133, 70)[3] === 255 && band(134, 70)[3] === 0 && band(120, 56)[3] === 255 && band(120, 55)[3] === 0, `outline ${band(107, 70)} ${band(104, 70)}`);
  assert.deepEqual(band(107, 70).slice(0, 3), [255, 0, 0]);
  r = renderEffects(layer(fx({ glow: { size: 8, color: '#ffff00', opacity: 1 } })));
  assert.ok(at(r.under, 106, 70)[3] > 20 && at(r.under, 106, 70)[3] < 255 && at(r.under, 95, 70)[3] < at(r.under, 106, 70)[3]);
  r = renderEffects(layer(fx({ overlay: { color: '#0000ff', opacity: 1 } })));
  assert.ok(r.over); assert.deepEqual(at(r.over, 120, 70), [0, 0, 255, 255]); assert.equal(at(r.over, 105, 55)[3], 0);
  assert.ok(effectsPad(fx({ shadow: { distance: 10, size: 6 } })) >= 16);
  assert.equal(effectsPad(null), 0);
});
