// Adjustments and filters, checked against formulas written independently in NumPy and against Pillow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oracle, png, picture, noise, flat, maxDiff, same, Bitmap, Mask } from './helpers-core.mjs';
import { ADJUSTMENTS, ADJUSTMENT_ORDER, defaultParams, isNeutral, compileAdjustment, applyAdjustment, histogram, curveLut, IDENTITY_CURVE, autoContrastLuts, autoToneLuts, applyLuts } from '../app/js/core/adjust.js';
import { FILTERS, FILTER_GROUPS, filterDefaults, applyFilter, gaussianBlur, blurMask, isOpaque } from '../app/js/core/filters.js';
import { rgbToHsl, hslToRgb, rgbToHsv, hsvToRgb, parseHex, toHex } from '../app/js/core/color.js';

const adjusted = (bmp, type, params) => { const out = bmp.clone(); applyAdjustment(type, params, out.data); return out; };

test('colour conversions go there and back', () => {
  for (const c of [[0, 0, 0], [255, 255, 255], [255, 0, 0], [12, 200, 77], [128, 128, 128], [250, 240, 10], [3, 2, 1]]) {
    const hsl = rgbToHsl(...c), back = hslToRgb(hsl[0], hsl[1], hsl[2]);
    assert.ok(back.every((v, i) => Math.abs(v - c[i]) <= 1), `hsl ${c} -> ${back}`);
    const hsv = rgbToHsv(...c), back2 = hsvToRgb(...hsv);
    assert.ok(back2.every((v, i) => Math.abs(v - c[i]) <= 1), `hsv ${c} -> ${back2}`);
  }
  assert.deepEqual(parseHex('#fa0'), [255, 170, 0, 255]);
  assert.deepEqual(parseHex('10203040'), [16, 32, 48, 64]);
  assert.equal(parseHex('nope'), null);
  assert.equal(toHex([255, 170, 0]), '#ffaa00');
});

test('adjustments with a known formula match NumPy', () => {
  const b = picture(90, 60, 31, 'soft'), src = png(b);
  const cases = [
    ['invert', {}], ['desaturate', {}], ['threshold', { level: 100 }], ['threshold', { level: 200 }],
    ['levels', { channel: 'rgb', inBlack: 20, inWhite: 230, gamma: 1.4, outBlack: 10, outWhite: 240 }],
    ['levels', { channel: 'rgb', inBlack: 0, inWhite: 128, gamma: 0.6, outBlack: 0, outWhite: 255 }],
    ['posterize', { levels: 4 }], ['posterize', { levels: 2 }], ['sepia', { amount: 100 }],
    ['channel-mixer', { rr: 50, rg: 30, rb: 20, gr: 0, gg: 120, gb: -20, br: 10, bg: 10, bb: 80 }],
    ['brightness-contrast', { brightness: 25, contrast: 40 }], ['brightness-contrast', { brightness: -60, contrast: -30 }],
    ['gradient-map', { dark: '#102030', light: '#f0e0a0' }],
  ];
  for (const [type, params] of cases) {
    const r = oracle('adjust', type, JSON.stringify({ ...defaultParams(type), ...params }), src, png(adjusted(b, type, params)));
    assert.ok(r.max <= 1, `${type} ${JSON.stringify(params)}: ${JSON.stringify(r)}`);
  }
});

test('every adjustment leaves the picture alone at its neutral settings, never touches opacity, and is listed in the menus', () => {
  const b = picture(50, 40, 32, 'random');
  const always = ['invert', 'desaturate', 'threshold', 'posterize', 'gradient-map', 'black-white', 'sepia', 'photo-filter'];
  for (const type of Object.keys(ADJUSTMENTS)) {
    assert.ok(ADJUSTMENT_ORDER.includes(type), `${type} is in the menu order`);
    const d = defaultParams(type), out = adjusted(b, type, d);
    for (let i = 3; i < b.data.length; i += 4) if (out.data[i] !== b.data[i]) assert.fail(`${type} changed the opacity`);
    if (!always.includes(type)) {
      assert.equal(isNeutral(type, d), true, `${type} defaults are neutral`);
      assert.ok(maxDiff(out, b) <= 1, `${type} at defaults changes pixels by ${maxDiff(out, b)}`);
    } else if (type !== 'sepia' && type !== 'photo-filter') assert.equal(isNeutral(type, d), false);
  }
  assert.equal(isNeutral('sepia', { amount: 0 }), true);
  assert.ok(same(adjusted(b, 'sepia', { amount: 0 }), b));
  assert.equal(isNeutral('brightness-contrast', { brightness: 1, contrast: 0 }), false);
  assert.throws(() => compileAdjustment('nonsense', {}));
});

test('adjustments do what their names say', () => {
  const grey = flat(4, 4, [100, 100, 100, 255]), red = flat(4, 4, [200, 40, 40, 255]);
  assert.ok(adjusted(grey, 'brightness-contrast', { brightness: 40 }).pixel(0, 0)[0] > 100);
  assert.ok(adjusted(grey, 'exposure', { exposure: 1 }).pixel(0, 0)[0] > 130);
  assert.ok(adjusted(grey, 'exposure', { exposure: -1 }).pixel(0, 0)[0] < 80);
  const hue = adjusted(red, 'hue-saturation', { hue: 120 }).pixel(0, 0);
  assert.ok(hue[1] > hue[0] && hue[1] > hue[2], `red turned 120 degrees is green: ${hue}`);
  const full = adjusted(red, 'hue-saturation', { hue: 180 }), back = adjusted(full, 'hue-saturation', { hue: -180 });
  assert.ok(maxDiff(back, red) <= 2, 'half a turn and back');
  const unsat = adjusted(red, 'hue-saturation', { saturation: -100 }).pixel(0, 0);
  assert.ok(Math.abs(unsat[0] - unsat[1]) <= 1 && Math.abs(unsat[1] - unsat[2]) <= 1, `no saturation is grey: ${unsat}`);
  const light = adjusted(red, 'hue-saturation', { lightness: 100 }).pixel(0, 0);
  assert.deepEqual(light.slice(0, 3), [255, 255, 255]);
  const colorized = adjusted(grey, 'hue-saturation', { hue: 240, colorize: true }).pixel(0, 0);
  assert.ok(colorized[2] > colorized[0], `colourised blue: ${colorized}`);
  const vib = adjusted(flat(2, 2, [140, 120, 110, 255]), 'vibrance', { vibrance: 80 }).pixel(0, 0);
  assert.ok(vib[0] - vib[2] > 30, `vibrance pushes dull colours apart: ${vib}`);
  const warm = adjusted(grey, 'temperature', { temperature: 60 }).pixel(0, 0);
  assert.ok(warm[0] > 100 && warm[2] < 100, `warmer: ${warm}`);
  const bal = adjusted(grey, 'color-balance', { cyanRed: 80 }).pixel(0, 0);
  assert.ok(bal[0] > bal[1], `towards red: ${bal}`);
  const bw = adjusted(red, 'black-white', {}).pixel(0, 0);
  assert.ok(bw[0] === bw[1] && bw[1] === bw[2]);
  const tinted = adjusted(red, 'black-white', { tint: true, tintColor: '#3060c0' }).pixel(0, 0);
  assert.ok(tinted[2] > tinted[0], `tinted blue: ${tinted}`);
  const pf = adjusted(grey, 'photo-filter', { color: '#ff0000', density: 80, keepLuminosity: false }).pixel(0, 0);
  assert.ok(pf[0] > pf[1] && pf[1] === pf[2], `red filter: ${pf}`);
  const lv = adjusted(flat(1, 1, [10, 128, 250, 255]), 'levels', { channel: 'r', inBlack: 0, inWhite: 20 }).pixel(0, 0);
  assert.deepEqual(lv, [128, 128, 250, 255], 'levels on one channel leaves the others');
});

test('curves: the straight line changes nothing, points bend the tones, each channel has its own curve', () => {
  const id = curveLut(IDENTITY_CURVE);
  for (let i = 0; i < 256; i++) assert.equal(id[i], i);
  const lut = curveLut([[0, 0], [128, 180], [255, 255]]);
  assert.equal(lut[128], 180);
  for (let i = 1; i < 256; i++) assert.ok(lut[i] >= lut[i - 1], 'never turns back on itself');
  assert.equal(curveLut([[0, 255], [255, 0]])[10], 245, 'a falling line inverts');
  assert.equal(curveLut([[50, 20], [200, 240]])[0], 20, 'flat before the first point');
  const b = flat(2, 2, [100, 100, 100, 255]);
  const out = adjusted(b, 'curves', { curves: { rgb: IDENTITY_CURVE, r: [[0, 0], [100, 200], [255, 255]], g: IDENTITY_CURVE, b: IDENTITY_CURVE } });
  assert.deepEqual(out.pixel(0, 0), [200, 100, 100, 255]);
});

test('the histogram counts what NumPy counts, and auto contrast stretches to the full range', () => {
  const b = picture(70, 50, 33, 'soft'), h = histogram(b), ref = oracle('hist', png(b));
  for (const k of ['r', 'g', 'b', 'l']) assert.deepEqual(Array.from(h[k]), ref[k], `channel ${k}`);
  assert.equal(h.count, ref.count);
  const m = new Mask(70, 50); m.data.fill(255, 0, 70 * 10);
  assert.equal(histogram(b, m).count <= 700, true);
  const dull = new Bitmap(64, 4);
  for (let x = 0; x < 64; x++) for (let y = 0; y < 4; y++) dull.setPixel(x, y, [60 + x, 70 + x, 90 + x * 2, 255]);
  // auto contrast moves all three channels by the same amount, so a grey ramp ends up spanning black to white and stays grey
  const ramp = new Bitmap(64, 4);
  for (let x = 0; x < 64; x++) for (let y = 0; y < 4; y++) ramp.setPixel(x, y, [60 + x, 60 + x, 60 + x, 255]);
  const a = ramp.clone(); applyLuts(autoContrastLuts(a), a.data);
  assert.deepEqual([a.pixel(0, 0), a.pixel(63, 0)], [[0, 0, 0, 255], [255, 255, 255, 255]]);
  const cast = dull.clone(); applyLuts(autoContrastLuts(cast), cast.data);
  assert.ok(cast.pixel(30, 0)[2] > cast.pixel(30, 0)[0], 'a colour cast is kept by auto contrast');
  const t = dull.clone(); applyLuts(autoToneLuts(t), t.data);
  const ht = histogram(t);
  for (const k of ['r', 'g', 'b']) assert.ok(ht[k].findIndex((v) => v > 0) <= 2 && ht[k].findLastIndex((v) => v > 0) >= 253, `channel ${k} spans the range`);
});

test('Gaussian and box blur agree with Pillow, keep flat areas flat and do not darken see-through edges', () => {
  const b = picture(160, 110, 34), src = png(b);
  for (const sigma of [0.8, 2, 3, 6, 15, 40]) {
    const r = oracle('gauss', sigma, src, png(gaussianBlur(b, sigma)));
    assert.ok(r.mean < 1.2, `sigma ${sigma}: ${JSON.stringify(r)}`);
    const f = gaussianBlur(flat(40, 30, [190, 210, 205, 255]), sigma);
    assert.ok(maxDiff(f, flat(40, 30, [190, 210, 205, 255])) <= 1, `a flat picture stays as it is at sigma ${sigma}`);
  }
  for (const radius of [1, 3, 7]) {
    const r = oracle('boxblur', radius, src, png(applyFilter('box-blur', { radius }, b)));
    assert.ok(r.max <= 2, `box ${radius}: ${JSON.stringify(r)}`);
  }
  // a red dot on nothing: blurring spreads it but it stays red (no grey fringe from the invisible black around it)
  const dot = new Bitmap(21, 21); for (let y = 8; y < 13; y++) for (let x = 8; x < 13; x++) dot.setPixel(x, y, [255, 0, 0, 255]);
  const soft = gaussianBlur(dot, 3);
  for (let i = 0; i < soft.data.length; i += 4) if (soft.data[i + 3] > 8) assert.ok(soft.data[i] >= 250 && soft.data[i + 1] <= 2, `pixel ${i / 4}: ${soft.data.slice(i, i + 4)}`);
  assert.ok(soft.pixel(4, 10)[3] > 0 && soft.pixel(10, 10)[3] < 255);
  const m = new Mask(30, 30); m.data.fill(255, 0, 450);
  const bm = blurMask(m, 4);
  assert.ok(bm.data[14 * 30 + 5] > 90 && bm.data[14 * 30 + 5] < 165 && bm.data[0] === 255 && bm.data[899] === 0);
  assert.equal(isOpaque(b), true); assert.equal(isOpaque(dot), false);
});

test('every filter keeps the size, gives valid pixels on see-through pictures, and belongs to a menu group', () => {
  const b = picture(48, 36, 35, 'soft');
  for (const [type, def] of Object.entries(FILTERS)) {
    assert.ok(FILTER_GROUPS.includes(def.group), `${type} group`);
    const before = b.clone(), out = applyFilter(type, filterDefaults(type), b);
    assert.ok(same(b, before), `${type} must not change its input`);
    assert.equal(out.w, 48); assert.equal(out.h, 36);
    assert.ok(out.data.some((v) => v > 0), `${type} gives a picture`);
    // a preview at half size runs with the pixel settings scaled
    const small = applyFilter(type, filterDefaults(type), picture(24, 18, 35, 'soft'), 0.5);
    assert.equal(small.w, 24);
  }
  assert.throws(() => applyFilter('nonsense', {}, b));
});

test('filters do what their names say', () => {
  const b = picture(80, 60, 36), f = flat(30, 30, [90, 120, 150, 255]);
  // nothing to sharpen in a flat picture; an edge gets more contrast
  assert.ok(maxDiff(applyFilter('unsharp-mask', { amount: 200, radius: 3, threshold: 0 }, f), f) <= 1);
  const edge = new Bitmap(20, 4); for (let y = 0; y < 4; y++) for (let x = 0; x < 20; x++) edge.setPixel(x, y, x < 10 ? [80, 80, 80, 255] : [160, 160, 160, 255]);
  const sharp = applyFilter('sharpen', { amount: 150 }, edge);
  assert.ok(sharp.pixel(9, 2)[0] < 80 && sharp.pixel(10, 2)[0] > 160, `sharpened edge ${sharp.pixel(9, 2)} ${sharp.pixel(10, 2)}`);
  assert.deepEqual(sharp.pixel(2, 2), [80, 80, 80, 255]);
  // high pass and emboss turn a flat area mid grey
  assert.ok(maxDiff(applyFilter('high-pass', { radius: 5 }, f), flat(30, 30, [128, 128, 128, 255])) <= 1);
  assert.ok(maxDiff(applyFilter('emboss', {}, f), flat(30, 30, [128, 128, 128, 255])) <= 1);
  // pixelate: every block is the average of the block
  const r = oracle('pixelate', 8, png(b), png(applyFilter('pixelate', { size: 8 }, b)));
  assert.ok(r.max <= 1, `pixelate ${JSON.stringify(r)}`);
  // median removes single specks
  const speck = f.clone(); speck.setPixel(10, 10, [255, 255, 255, 255]); speck.setPixel(20, 5, [0, 0, 0, 255]);
  assert.ok(same(applyFilter('median', { radius: 1 }, speck), f));
  // noise: the same seed gives the same grain, the average stays, grey grain keeps grey grey
  const n1 = applyFilter('add-noise', { amount: 20, seed: 5 }, f), n2 = applyFilter('add-noise', { amount: 20, seed: 5 }, f), n3 = applyFilter('add-noise', { amount: 20, seed: 6 }, f);
  assert.ok(same(n1, n2) && !same(n1, n3) && !same(n1, f));
  let sum = 0; for (let i = 0; i < n1.data.length; i += 4) sum += n1.data[i];
  assert.ok(Math.abs(sum / 900 - 90) < 3, `noise keeps the average (${sum / 900})`);
  const mono = applyFilter('add-noise', { amount: 30, mono: true, seed: 2 }, flat(20, 20, [100, 100, 100, 255]));
  for (let i = 0; i < mono.data.length; i += 4) assert.ok(mono.data[i] === mono.data[i + 1] && mono.data[i + 1] === mono.data[i + 2]);
  // distortions at zero strength change nothing; at full strength they move pixels but keep the middle
  assert.ok(maxDiff(applyFilter('twirl', { angle: 0 }, b), b) <= 1);
  assert.ok(maxDiff(applyFilter('ripple', { amplitude: 0 }, b), b) <= 1);
  assert.ok(maxDiff(applyFilter('bulge', { amount: 0 }, b), b) <= 1);
  assert.ok(maxDiff(applyFilter('twirl', { angle: 200 }, b), b) > 30);
  // vignette darkens the corners and leaves the middle; a negative amount lightens them
  const v = applyFilter('vignette', { amount: 80 }, f), v2 = applyFilter('vignette', { amount: -80 }, f);
  assert.deepEqual(v.pixel(15, 15), [90, 120, 150, 255]);
  assert.ok(v.pixel(0, 0)[0] < 50 && v2.pixel(0, 0)[0] > 130);
  // motion blur along the row smears a vertical line sideways only
  const line = flat(31, 9, [0, 0, 0, 255]); for (let y = 0; y < 9; y++) line.setPixel(15, y, [255, 255, 255, 255]);
  const mb = applyFilter('motion-blur', { distance: 10, angle: 0 }, line);
  assert.ok(mb.pixel(12, 4)[0] > 5 && mb.pixel(15, 4)[0] < 255 && mb.pixel(2, 4)[0] === 0);
  // find edges: flat areas go white, the edge shows dark
  const fe = applyFilter('find-edges', {}, edge);
  assert.ok(fe.pixel(3, 2)[0] > 240 && fe.pixel(10, 2)[0] < 200, `edges ${fe.pixel(3, 2)} ${fe.pixel(10, 2)}`);
  // glow brightens, halftone gives only dots of black on white
  assert.ok(applyFilter('glow', { radius: 6, strength: 80 }, b).data.reduce((s, v) => s + v, 0) > b.data.reduce((s, v) => s + v, 0));
  const ht = applyFilter('halftone', { size: 6 }, b);
  for (let i = 0; i < ht.data.length; i += 4) assert.ok(ht.data[i] === ht.data[i + 1] && ht.data[i + 1] === ht.data[i + 2]);
  assert.ok(applyFilter('zoom-blur', { amount: 30 }, b).pixel(40, 30).every((v, i) => Math.abs(v - b.pixel(40, 30)[i]) <= 40));
});
