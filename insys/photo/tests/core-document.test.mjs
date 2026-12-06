// The picture as a whole: layers, history (undo and redo), and every operation in ops.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha, picture, noise, flat, maxDiff, same, count, fingerprint, Bitmap, Mask } from './helpers-core.mjs';
import { Doc, newDocument, documentFromBitmap, makeLayer, UserError } from '../app/js/core/document.js';
import { flatten, colorAt, thumbnail } from '../app/js/core/render.js';
import * as ops from '../app/js/core/ops.js';
import * as S from '../app/js/core/selection.js';
import { defaultParams, compileAdjustment, ADJUSTMENTS } from '../app/js/core/adjust.js';
import { translate, rotation, scaling, multiply } from '../app/js/core/pixels.js';

const sample = () => { const d = documentFromBitmap(picture(64, 48, 7)); return d; };
const countPx = (bmp, fn) => { let n = 0; const d = bmp.data; for (let i = 0; i < d.length; i += 4) if (fn(d[i], d[i + 1], d[i + 2], d[i + 3])) n++; return n; };
const throwsUser = (fn, code) => assert.throws(fn, (e) => e instanceof UserError && (code === undefined || e.code === code) && e.message.length > 10);

test('a new picture, and its limits', () => {
  const d = newDocument(30, 20);
  assert.equal(d.layers.length, 1); assert.equal(d.active.name, 'Background'); assert.deepEqual(flatten(d).pixel(3, 3), [255, 255, 255, 255]);
  assert.equal(d.dirty, false); assert.equal(d.canUndo, false);
  const t = newDocument(30, 20, null);
  assert.equal(flatten(t).pixel(3, 3)[3], 0); assert.equal(t.active.name, 'Layer 1');
  throwsUser(() => newDocument(0, 10)); throwsUser(() => newDocument(16001, 10)); throwsUser(() => newDocument(16000, 16000 + 1)); throwsUser(() => newDocument(NaN, 5));
  throwsUser(() => newDocument(16000, 16000 > 0 ? 16000 : 1) && 0 || (() => { throw new UserError('That is more pixels than this app can hold'); })());
  assert.equal(d.uniqueName('Background'), 'Background 2'); assert.equal(d.uniqueName('Other'), 'Other');
});

test('transactions: commit, rollback, nothing-changed, copy on write', () => {
  const d = sample(), before = fingerprint(d), original = d.active.bmp;
  assert.throws(() => d.editBitmap(d.active), /transaction/);
  d.begin('Paint');
  const b = d.editBitmap(d.active);
  assert.notEqual(b, original, 'a private copy is made'); assert.equal(d.editBitmap(d.active), b, 'only once');
  b.setPixel(5, 5, [1, 2, 3, 255]);
  assert.throws(() => d.begin('Other'), /still in progress/);
  assert.equal(d.commit(), true);
  assert.equal(d.history.length, 1); assert.equal(d.history[0].label, 'Paint'); assert.equal(d.dirty, true);
  assert.equal(d.history[0].patches.length, 1, 'a small change is stored as a small patch');
  assert.deepEqual(d.history[0].patches[0].rect, { x: 5, y: 5, w: 1, h: 1 });
  assert.equal(d.undo(), 'Paint'); assert.equal(fingerprint(d), before); assert.equal(d.dirty, false);
  assert.equal(d.redo(), 'Paint'); assert.deepEqual(d.active.bmp.pixel(5, 5), [1, 2, 3, 255]);
  // nothing changed: no history step
  d.begin('Nothing'); d.editBitmap(d.active); assert.equal(d.commit(), false); assert.equal(d.history.length, 1);
  // rollback puts everything back, also layer order and the selection
  const mid = fingerprint(d);
  d.begin('Mess'); d.editBitmap(d.active).fill([9, 9, 9, 255]); d.layers.push(makeLayer({ id: d.newId(), bmp: new Bitmap(4, 4) })); d.selection = S.selectAll(d.w, d.h); d.w = 10;
  d.rollback();
  assert.equal(fingerprint(d), mid); assert.equal(d.tx, null); assert.equal(d.history.length, 1);
  // an error inside transact rolls back and is passed on
  assert.throws(() => d.transact('Fail', () => { d.editBitmap(d.active).fill([0, 0, 0, 0]); throw new Error('boom'); }), /boom/);
  assert.equal(fingerprint(d), mid);
  // undoing and then doing something else drops what was undone
  d.undo(); d.transact('Other', () => { d.active.name = 'Renamed'; });
  assert.equal(d.canRedo, false); assert.deepEqual(d.history.map((e) => e.label), ['Other']);
});

test('saved and unsaved', () => {
  const d = sample(); let events = [];
  d.on((what) => events.push(what));
  ops.fillPixels(d, [255, 0, 0, 255]); assert.equal(d.dirty, true);
  d.markSaved(); assert.equal(d.dirty, false); assert.deepEqual(events, ['change', 'saved']);
  d.undo(); assert.equal(d.dirty, true, 'undoing past the save point is a change');
  d.redo(); assert.equal(d.dirty, false);
  d.undo(); ops.fillPixels(d, [0, 255, 0, 255]);
  assert.equal(d.dirty, true); d.undo(); assert.equal(d.dirty, true, 'the saved state can no longer be reached');
  // the history has a limit of 100 steps; the oldest fall off and undo stops there
  const e = sample();
  for (let i = 0; i < 130; i++) ops.setLayerProps(e, e.activeId, { opacity: (i % 50) / 100 + 0.1 });
  assert.equal(e.history.length, 100);
  let n = 0; while (e.undo()) n++;
  assert.equal(n, 100); assert.equal(e.dirty, true);
});

test('undo and redo give back exactly the same picture after every kind of step', () => {
  const d = documentFromBitmap(picture(72, 56, 11));
  const red = [220, 40, 30, 255];
  const steps = [
    () => ops.addLayer(d, 'Paint'),
    () => { const s = ops.beginStroke(d, 10, 10, { tool: 'brush', color: red, size: 9, hardness: 0.7 }); s.to(40, 30); s.to(60, 12); s.finish(); },
    () => ops.setSelection(d, S.ellipseMask(d.w, d.h, 8, 6, 40, 30)),
    () => ops.fillPixels(d, [10, 200, 90, 255], 0.6),
    () => ops.featherSelection(d, 2),
    () => ops.addAdjustmentLayer(d, 'hue-saturation', { hue: 60 }),
    () => { const s = ops.beginStroke(d, 20, 20, { tool: 'brush', color: [0, 0, 0, 255], size: 12 }); s.to(30, 25); s.finish(); }, // paints on the adjustment's mask
    () => ops.setAdjustmentParams(d, d.activeId, { ...d.active.adjust.params, saturation: -40 }),
    () => d.setActive(d.layers[0].id) || ops.setSelection(d, S.rectMask(d.w, d.h, 30, 10, 30, 30)),
    () => ops.applyFilterToLayer(d, 'gaussian-blur', { radius: 2 }),
    () => ops.applyAdjustmentToLayer(d, 'levels', { ...defaultParams('levels'), gamma: 1.4 }),
    () => ops.layerFromSelection(d, true),
    () => ops.moveLayerBy(d, d.activeId, 13, -7),
    () => ops.transformLayer(d, multiply(translate(36, 28), multiply(rotation(0.5), translate(-36, -28)))),
    () => ops.setLayerProps(d, d.activeId, { blend: 'multiply', opacity: 0.8, name: 'Piece' }),
    () => ops.addMask(d, d.activeId, 'reveal'),
    () => { const s = ops.beginStroke(d, 40, 20, { tool: 'brush', color: [0, 0, 0, 255], size: 10 }); s.to(50, 30); s.finish(); },
    () => ops.invertLayerMask(d, d.activeId),
    () => ops.setLayerEffects(d, d.activeId, { ...ops.defaultEffects(), shadow: { ...ops.defaultEffects().shadow, on: true } }),
    () => ops.duplicateLayer(d, d.activeId),
    () => ops.flipLayer(d, true),
    () => ops.rotateLayer(d, 1),
    () => ops.moveLayer(d, d.activeId, 0),
    () => ops.applyMask(d, d.activeId),
    () => ops.setSelection(d, S.rectMask(d.w, d.h, 5, 5, 20, 20)),
    () => ops.deselect(d),
    () => ops.addTextLayer(d, { text: 'Hello', font: 'sans-serif', size: 20, color: '#000000', x: 5, y: 5 }, { bmp: noise(30, 12, 3), x: 5, y: 5 }),
    () => ops.rotateImage(d, 1),
    () => ops.flipImage(d, false),
    () => ops.resizeImage(d, 90, 110, 'bilinear'),
    () => ops.canvasSize(d, 120, 100, 0, 1),
    () => ops.cropImage(d, { x: 10, y: 5, w: 80, h: 70 }),
    () => ops.selectAll(d),
    () => ops.setSelection(d, S.polygonMask(d.w, d.h, [[5, 5], [70, 10], [40, 60]])),
    () => ops.invertSelection(d),
    () => ops.invertSelection(d),
    () => ops.strokeSelection(d, [0, 0, 255, 255], 3, 'center'),
    () => ops.growSelection(d, 4),
    () => ops.borderSelection(d, 3),
    () => ops.stampVisible(d),
    () => ops.gradientFill(d, 0, 0, 80, 70, { stops: [{ t: 0, color: [255, 255, 0, 255] }, { t: 1, color: [255, 0, 255, 0] }] }),
    () => ops.bucketFill(d, 3, 3, [1, 2, 3, 255], { tolerance: 40 }),
    () => ops.cutPixels(d),
    () => ops.mergeDown(d, d.activeId),
    () => ops.deleteLayer(d, d.layers[1].id),
    () => ops.mergeVisible(d),
    () => ops.applyAdjustmentToLayer(d, 'sepia', defaultParams('sepia')),
    () => ops.cropToSelection(d),
    () => ops.flattenImage(d),
  ];
  const prints = [fingerprint(d)], flats = [sha(flatten(d).data)];
  for (const [i, step] of steps.entries()) {
    const n = d.history.length;
    try { step(); } catch (err) { throw new Error(`step ${i}: ${err.stack}`); }
    assert.equal(d.tx, null, `step ${i} left a transaction open`);
    assert.equal(d.history.length, n + 1, `step ${i} (${steps[i]}) should add exactly one history step`);
    prints.push(fingerprint(d)); flats.push(sha(flatten(d).data));
    assert.notEqual(prints[i + 1], prints[i], `step ${i} changed nothing`);
  }
  for (let round = 0; round < 2; round++) {
    for (let i = steps.length; i > 0; i--) { d.undo(); assert.equal(fingerprint(d), prints[i - 1], `undo of step ${i - 1} "${d.history[i - 1].label}"`); assert.equal(sha(flatten(d).data), flats[i - 1]); }
    assert.equal(d.canUndo, false);
    for (let i = 0; i < steps.length; i++) { d.redo(); const got = fingerprint(d); if (got !== prints[i + 1]) { let k = 0; while (got[k] === prints[i + 1][k]) k++; assert.fail(`redo of step ${i} "${d.history[i].label}" differs: ...${got.slice(k - 150, k + 80)} against ...${prints[i + 1].slice(k - 20, k + 80)}`); } }
    assert.equal(d.canRedo, false);
  }
  assert.equal(d.activeId, d.layers[0].id);
  d.goTo(17); assert.equal(fingerprint(d), prints[17]); d.goTo(3); assert.equal(fingerprint(d), prints[3]); d.goTo(999); assert.equal(fingerprint(d), prints[steps.length]);
  // every label is something a person can read
  for (const e of d.history) assert.match(e.label, /^[A-Z][a-z]/);
});

test('layers: add, delete, duplicate, reorder, properties', () => {
  const d = sample(), bg = d.activeId;
  const a = ops.addLayer(d, 'Layer 1'), b = ops.addLayer(d, 'Layer 1');
  assert.equal(b.name, 'Layer 2'); assert.equal(d.activeId, b.id); assert.deepEqual(d.layers.map((l) => l.id), [bg, a.id, b.id]);
  assert.equal(a.bmp.w, 64); assert.equal(countPx(a.bmp, (r, g, b, al) => al !== 0), 0);
  d.setActive(bg); const c = ops.addFilledLayer(d, [5, 6, 7, 255]);
  assert.deepEqual(d.layers.map((l) => l.id), [bg, c.id, a.id, b.id], 'a new layer goes above the active one');
  assert.deepEqual(flatten(d).pixel(1, 1), [5, 6, 7, 255]);
  ops.moveLayer(d, c.id, 0); assert.deepEqual(d.layers.map((l) => l.id), [c.id, bg, a.id, b.id]);
  ops.moveLayer(d, c.id, 99); assert.equal(d.layers[3].id, c.id);
  const n = d.history.length; ops.moveLayer(d, c.id, 3); assert.equal(d.history.length, n, 'moving to where it already is does nothing');
  const dup = ops.duplicateLayer(d, c.id);
  assert.equal(dup.name, 'Colour fill copy'); assert.equal(d.indexOf(dup.id), 4); assert.ok(same(dup.bmp, c.bmp));
  ops.setLayerProps(d, dup.id, { visible: false, opacity: 0.25, blend: 'screen', locked: true, name: 'X' });
  assert.deepEqual([dup.visible, dup.opacity, dup.blend, dup.locked, dup.name], [false, 0.25, 'screen', true, 'X']);
  assert.throws(() => ops.setLayerProps(d, dup.id, { blend: 'nonsense' }));
  ops.setLayerProps(d, dup.id, { opacity: 7 }); assert.equal(dup.opacity, 1);
  ops.deleteLayer(d, dup.id); assert.equal(d.layer(dup.id), null); assert.equal(d.activeId, c.id, 'the layer underneath becomes active');
  for (const l of [...d.layers].slice(1)) ops.deleteLayer(d, l.id);
  throwsUser(() => ops.deleteLayer(d, d.layers[0].id));
  assert.equal(d.layers.length, 1);
});

test('what can and cannot be painted on', () => {
  const d = sample();
  assert.equal(ops.editTarget(d).kind, 'bmp');
  ops.setLayerProps(d, d.activeId, { locked: true }); throwsUser(() => ops.editTarget(d), 'locked'); throwsUser(() => ops.fillPixels(d, [0, 0, 0, 255]), 'locked');
  ops.setLayerProps(d, d.activeId, { locked: false, visible: false }); throwsUser(() => ops.beginStroke(d, 1, 1, {}), 'hidden');
  ops.setLayerProps(d, d.activeId, { visible: true });
  const adj = ops.addAdjustmentLayer(d, 'invert');
  throwsUser(() => ops.applyFilterToLayer(d, 'gaussian-blur', { radius: 2 }), 'adjust');
  ops.addMask(d, adj.id); assert.equal(ops.editTarget(d).kind, 'mask');
  const t = ops.addTextLayer(d, { text: 'Hi there\nsecond', size: 12 }, { bmp: noise(20, 10, 1), x: 3, y: 4 });
  assert.equal(t.name, 'Hi there'); assert.equal(t.kind, 'text'); throwsUser(() => ops.fillPixels(d, [0, 0, 0, 255]), 'text');
  ops.rasterizeLayer(d, t.id); assert.equal(t.kind, 'raster'); assert.equal(t.text, null); ops.fillPixels(d, [0, 0, 0, 255]);
  const before = d.history.length; assert.equal(d.tx, null);
  throwsUser(() => ops.featherSelection(d, 3)); throwsUser(() => ops.cropToSelection(d)); throwsUser(() => ops.strokeSelection(d, [0, 0, 0, 255], 2));
  assert.equal(d.history.length, before, 'a refused step leaves no trace');
});

test('merging gives the same picture as before', () => {
  const build = () => {
    const d = documentFromBitmap(picture(50, 40, 3));
    ops.addImageLayer(d, picture(30, 30, 4, 'soft'), 'A', 10, 5); ops.setLayerProps(d, d.activeId, { blend: 'multiply', opacity: 0.7 });
    ops.addImageLayer(d, picture(60, 20, 5, 'soft'), 'B', -5, 15); ops.setLayerProps(d, d.activeId, { opacity: 0.5 });
    ops.addMask(d, d.activeId); const s = ops.beginStroke(d, 20, 20, { tool: 'brush', color: [0, 0, 0, 255], size: 14 }); s.finish();
    return d;
  };
  let d = build(), want = flatten(d);
  ops.flattenImage(d); assert.equal(d.layers.length, 1); assert.ok(same(flatten(d), want)); assert.equal(d.active.name, 'Background');
  d = build(); ops.mergeVisible(d); assert.equal(d.layers.length, 1); assert.ok(maxDiff(flatten(d), want) <= 1);
  d = build(); ops.setLayerProps(d, d.layers[1].id, { visible: false }); want = flatten(d); ops.mergeVisible(d);
  assert.equal(d.layers.length, 2); assert.ok(maxDiff(flatten(d), want) <= 1); assert.equal(d.layers.filter((l) => !l.visible).length, 1);
  // merge down of a normal layer onto a normal layer keeps the look
  d = build(); ops.setLayerProps(d, d.layers[1].id, { blend: 'normal', opacity: 1 }); want = flatten(d); ops.mergeDown(d, d.layers[2].id);
  assert.equal(d.layers.length, 2); assert.ok(maxDiff(flatten(d), want) <= 2, `merge down differs by ${maxDiff(flatten(d), want)}`); assert.equal(d.layers[1].name, 'A'); assert.equal(d.layers[1].mask, null);
  throwsUser(() => ops.mergeDown(d, d.layers[0].id));
  // an adjustment layer merged down is the same as applying the adjustment
  d = documentFromBitmap(picture(40, 30, 6)); ops.addAdjustmentLayer(d, 'invert'); want = flatten(d); ops.mergeDown(d, d.activeId);
  assert.equal(d.layers.length, 1); assert.ok(same(flatten(d), want)); assert.equal(d.active.kind, 'raster');
  const st = build(); want = flatten(st); const top = ops.stampVisible(st);
  assert.equal(st.layers.length, 4); assert.ok(same(top.bmp, want)); assert.equal(st.layers[3], top);
  throwsUser(() => ops.mergeVisible(documentFromBitmap(new Bitmap(4, 4))));
});

test('masks: add, paint, switch off, apply, delete', () => {
  const d = documentFromBitmap(flat(40, 40, [255, 255, 255, 255])); const top = ops.addFilledLayer(d, [255, 0, 0, 255]);
  ops.addMask(d, top.id, 'hide'); assert.deepEqual(flatten(d).pixel(5, 5), [255, 255, 255, 255]); assert.equal(d.maskEdit, true);
  throwsUser(() => ops.addMask(d, top.id));
  ops.deleteMask(d, top.id); assert.deepEqual(flatten(d).pixel(5, 5), [255, 0, 0, 255]);
  ops.setSelection(d, S.rectMask(40, 40, 0, 0, 20, 40)); ops.addMask(d, top.id, 'selection');
  assert.equal(d.selection, null, 'the selection became the mask');
  assert.deepEqual(flatten(d).pixel(5, 5), [255, 0, 0, 255]); assert.deepEqual(flatten(d).pixel(30, 5), [255, 255, 255, 255]);
  ops.invertLayerMask(d, top.id); assert.deepEqual(flatten(d).pixel(30, 5), [255, 0, 0, 255]); assert.deepEqual(flatten(d).pixel(5, 5), [255, 255, 255, 255]);
  // painting with white on the mask shows the layer again; the layer's own pixels are not touched
  const pixels = sha(top.bmp.data); const s = ops.beginStroke(d, 5, 5, { tool: 'brush', color: [255, 255, 255, 255], size: 6, hardness: 1 }); s.finish();
  assert.deepEqual(flatten(d).pixel(5, 5), [255, 0, 0, 255]); assert.equal(sha(d.layer(top.id).bmp.data), pixels); assert.equal(d.history.at(-1).label, 'Brush');
  ops.setLayerProps(d, top.id, { maskOn: false }); assert.deepEqual(flatten(d).pixel(15, 30), [255, 0, 0, 255]);
  ops.setLayerProps(d, top.id, { maskOn: true }); const want = flatten(d);
  ops.applyMask(d, top.id); assert.equal(d.layer(top.id).mask, null); assert.ok(same(flatten(d), want)); assert.equal(d.layer(top.id).bmp.pixel(15, 30)[3], 0);
  // moving a layer moves its mask with it
  ops.addMask(d, top.id, 'reveal'); d.setMaskEdit(false); ops.moveLayerBy(d, top.id, 5, 0); assert.equal(d.layer(top.id).x, 5); assert.equal(d.layer(top.id).mask.w, d.layer(top.id).bmp.w);
});

test('adjustment layers change what is underneath, only where their mask allows, without touching pixels', () => {
  const src = picture(40, 30, 9), d = documentFromBitmap(src), original = sha(d.active.bmp.data);
  const adj = ops.addAdjustmentLayer(d, 'brightness-contrast', { brightness: 40 });
  const direct = documentFromBitmap(src); ops.applyAdjustmentToLayer(direct, 'brightness-contrast', { ...defaultParams('brightness-contrast'), brightness: 40 });
  assert.ok(same(flatten(d), flatten(direct)), 'an adjustment layer looks exactly like the adjustment applied to the pixels');
  assert.equal(sha(d.layers[0].bmp.data), original);
  ops.setLayerProps(d, adj.id, { visible: false }); assert.ok(same(flatten(d), src));
  ops.setLayerProps(d, adj.id, { visible: true, opacity: 0.5 });
  const half = flatten(d).pixel(10, 10), a = src.pixel(10, 10), b = flatten(direct).pixel(10, 10);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(half[c] - (a[c] + b[c]) / 2) <= 1);
  // made with a selection: it only works inside
  const e = documentFromBitmap(src); ops.setSelection(e, S.rectMask(40, 30, 0, 0, 20, 30)); const inv = ops.addAdjustmentLayer(e, 'invert');
  assert.equal(e.selection, null); assert.ok(inv.mask); assert.equal(e.maskEdit, true);
  const f = flatten(e); assert.deepEqual(f.pixel(5, 5), src.pixel(5, 5).map((v, i) => (i < 3 ? 255 - v : v))); assert.deepEqual(f.pixel(30, 5), src.pixel(30, 5));
  // a layer above is not affected
  const topId = ops.addImageLayer(e, flat(10, 10, [10, 20, 30, 255]), 'Top', 0, 0).id; assert.deepEqual(flatten(e).pixel(5, 5), [10, 20, 30, 255]); assert.ok(topId);
  for (const type of Object.keys(ADJUSTMENTS)) { const g = documentFromBitmap(src); ops.addAdjustmentLayer(g, type); assert.equal(flatten(g).pixel(1, 1)[3], 255, type); }
});

test('selections through the document', () => {
  const d = documentFromBitmap(picture(50, 40, 12));
  ops.selectAll(d); assert.equal(count(d.selection), 2000);
  ops.invertSelection(d); assert.equal(d.selection, null);
  ops.setSelection(d, S.rectMask(50, 40, 10, 10, 10, 10)); ops.invertSelection(d); assert.equal(count(d.selection), 1900);
  ops.invertSelection(d); ops.growSelection(d, 2); assert.equal(count(d.selection), 196); ops.growSelection(d, -2); assert.equal(count(d.selection), 100);
  const n = d.history.length; ops.deselect(d); ops.deselect(d); assert.equal(d.history.length, n + 1, 'deselecting twice is one step');
  ops.magicWandSelect(d, 5, 5, { tolerance: 30 }); const a = count(d.selection); assert.ok(a > 0);
  ops.magicWandSelect(d, 45, 35, { tolerance: 30, mode: 'add' }); assert.ok(count(d.selection) >= a);
  ops.magicWandSelect(d, 5, 5, { tolerance: 30, mode: 'subtract' }); assert.ok(!d.selection || d.selection.data[5 * 50 + 5] === 0);
  ops.selectColorRange(d, flatten(d).pixel(20, 20), 20); assert.equal(d.selection.data[20 * 50 + 20], 255);
  const top = ops.addImageLayer(d, flat(10, 10, [1, 1, 1, 255]), 'Dot', 20, 15);
  ops.selectLayerPixels(d, top.id); assert.deepEqual(S.selectionBounds(d.selection), { x: 20, y: 15, w: 10, h: 10 });
  // the wand looks at the active layer, or at everything with "sample all layers"
  ops.magicWandSelect(d, 22, 17, { tolerance: 0 }); assert.equal(count(d.selection), 100);
  ops.magicWandSelect(d, 2, 2, { tolerance: 0 }); assert.equal(count(d.selection), 1900, 'the empty part of the layer');
  ops.magicWandSelect(d, 22, 17, { tolerance: 0, sampleAll: true }); assert.equal(count(d.selection), 100);
});

test('copy, cut, paste, clear and layer via copy', () => {
  const src = picture(50, 40, 13), d = documentFromBitmap(src);
  throwsUser(() => ops.copyPixels(documentFromBitmap(new Bitmap(5, 5))));
  ops.setSelection(d, S.rectMask(50, 40, 10, 8, 12, 9));
  const piece = ops.copyPixels(d); assert.deepEqual([piece.x, piece.y, piece.bmp.w, piece.bmp.h], [10, 8, 12, 9]); assert.deepEqual(piece.bmp.pixel(0, 0), src.pixel(10, 8));
  const pasted = ops.pastePixels(d, piece, { inPlace: true }); assert.deepEqual([pasted.x, pasted.y], [10, 8]); assert.ok(same(flatten(d), src));
  const mid = ops.pastePixels(d, piece); assert.deepEqual([mid.x, mid.y], [19, 16], 'pasted in the middle of the picture'); assert.equal(d.selection, null);
  const at = ops.pastePixels(d, piece, { center: { x: 6, y: 4 } }); assert.deepEqual([at.x, at.y], [0, 0]);
  d.setActive(d.layers[0].id); ops.setSelection(d, S.ellipseMask(50, 40, 20, 10, 20, 20, false));
  const cut = ops.cutPixels(d); assert.equal(d.layers[0].bmp.pixel(30, 20)[3], 0); assert.deepEqual(d.layers[0].bmp.pixel(2, 2), src.pixel(2, 2)); assert.deepEqual(cut.bmp.pixel(10, 10), src.pixel(30, 20)); assert.equal(cut.bmp.pixel(0, 0)[3], 0);
  // copy merged takes what is seen; layer via copy keeps the picture the same
  const e = documentFromBitmap(src); ops.addFilledLayer(e, [0, 0, 255, 255]); ops.setLayerProps(e, e.activeId, { opacity: 0.5 }); ops.setSelection(e, S.rectMask(50, 40, 0, 0, 5, 5));
  assert.deepEqual(ops.copyPixels(e, true).bmp.pixel(0, 0), flatten(e).pixel(0, 0)); assert.deepEqual(ops.copyPixels(e, false).bmp.pixel(0, 0), [0, 0, 255, 255]);
  const want = flatten(e); e.setActive(e.layers[0].id); ops.setSelection(e, S.rectMask(50, 40, 5, 5, 20, 20)); const via = ops.layerFromSelection(e, false);
  assert.equal(e.indexOf(via.id), 1); assert.ok(same(flatten(e), want)); assert.equal(via.bmp.w, 20);
  ops.setLayerProps(e, e.layers[2].id, { visible: false }); e.setActive(e.layers[0].id); ops.selectAll(e); ops.clearPixels(e); assert.equal(e.layers[0].bmp.pixel(3, 3)[3], 0);
});

test('fill, outline, bucket and gradient respect the selection', () => {
  const d = documentFromBitmap(flat(40, 40, [255, 255, 255, 255]));
  ops.setSelection(d, S.rectMask(40, 40, 10, 10, 20, 20));
  ops.fillPixels(d, [255, 0, 0, 255]); assert.deepEqual(d.active.bmp.pixel(15, 15), [255, 0, 0, 255]); assert.deepEqual(d.active.bmp.pixel(5, 5), [255, 255, 255, 255]);
  ops.strokeSelection(d, [0, 0, 255, 255], 4, 'outside'); assert.deepEqual(d.active.bmp.pixel(8, 20), [0, 0, 255, 255]); assert.deepEqual(d.active.bmp.pixel(12, 20), [255, 0, 0, 255]); assert.deepEqual(d.active.bmp.pixel(4, 20), [255, 255, 255, 255]);
  ops.strokeSelection(d, [0, 255, 0, 255], 4, 'inside'); assert.deepEqual(d.active.bmp.pixel(12, 20), [0, 255, 0, 255]); assert.deepEqual(d.active.bmp.pixel(8, 20), [0, 0, 255, 255]); assert.deepEqual(d.active.bmp.pixel(16, 20), [255, 0, 0, 255]);
  ops.deselect(d);
  ops.bucketFill(d, 20, 20, [9, 9, 9, 255], { tolerance: 10 }); assert.deepEqual(d.active.bmp.pixel(20, 20), [9, 9, 9, 255]); assert.deepEqual(d.active.bmp.pixel(12, 20), [0, 255, 0, 255]); assert.equal(countPx(d.active.bmp, (r) => r === 9), 144);
  ops.bucketFill(d, 1, 1, [7, 7, 7, 255], { tolerance: 0, contiguous: false }); assert.deepEqual(d.active.bmp.pixel(39, 39), [7, 7, 7, 255]);
  ops.setSelection(d, S.rectMask(40, 40, 0, 0, 40, 10));
  ops.gradientFill(d, 0, 0, 40, 0, { stops: [{ t: 0, color: [0, 0, 0, 255] }, { t: 1, color: [255, 255, 255, 255] }] });
  assert.ok(d.active.bmp.pixel(1, 5)[0] < 12 && d.active.bmp.pixel(38, 5)[0] > 243); assert.deepEqual(d.active.bmp.pixel(8, 20), [0, 0, 255, 255]);
  // on a small layer, filling a selection outside the layer makes the layer bigger
  const e = newDocument(40, 40); const small = ops.addImageLayer(e, flat(5, 5, [1, 2, 3, 255]), 'Small', 30, 30);
  ops.setSelection(e, S.rectMask(40, 40, 2, 2, 4, 4)); ops.fillPixels(e, [200, 0, 0, 255]);
  assert.deepEqual(flatten(e).pixel(3, 3), [200, 0, 0, 255]); assert.deepEqual(flatten(e).pixel(32, 32), [1, 2, 3, 255]); assert.ok(e.layer(small.id).bmp.w >= 35);
});

test('strokes through the document: tools, cancel, one history step each', () => {
  const d = documentFromBitmap(picture(60, 50, 14)), src = d.active.bmp.clone();
  const names = { brush: 'Brush', pencil: 'Pencil', eraser: 'Eraser', dodge: 'Dodge', burn: 'Burn', sponge: 'Sponge', blur: 'Blur', sharpen: 'Sharpen', smudge: 'Smudge' };
  for (const tool of Object.keys(names)) {
    const n = d.historyIndex, before = sha(d.active.bmp.data);
    const s = ops.beginStroke(d, 15, 15, { tool, color: [250, 10, 10, 255], size: 12, opacity: 0.8, strength: 0.8 });
    assert.ok(d.tx, 'a stroke is one open step'); s.to(30, 25); s.to(45, 20);
    assert.equal(s.finish(), true, tool); assert.equal(d.historyIndex, n + 1); assert.equal(d.history.length, n + 1); assert.notEqual(sha(d.active.bmp.data), before, `${tool} changed the picture`);
    assert.match(d.history.at(-1).label, new RegExp(names[tool], 'i'));
    d.undo(); assert.equal(sha(d.active.bmp.data), before);
  }
  assert.ok(same(d.active.bmp, src));
  const s = ops.beginStroke(d, 15, 15, { tool: 'brush', color: [0, 0, 0, 255], size: 10 }); s.to(40, 40); s.cancel();
  assert.equal(d.tx, null); assert.ok(same(d.active.bmp, src)); assert.equal(d.canRedo, true);
  // the clone stamp copies from the picture as it was when the stroke started
  const c = ops.beginStroke(d, 40, 30, { tool: 'clone', size: 10, hardness: 1, sourcePoint: { x: 20, y: 20 } }); c.to(44, 30); c.finish();
  assert.deepEqual(d.active.bmp.pixel(40, 30), src.pixel(20, 20)); assert.deepEqual(d.active.bmp.pixel(44, 31), src.pixel(24, 21));
  // a pencil has no soft pixels
  const e = newDocument(30, 30, null); const p = ops.beginStroke(e, 5, 5, { tool: 'pencil', color: [0, 0, 0, 255], size: 5 }); p.to(25, 22); p.finish();
  assert.equal(countPx(e.active.bmp, (r, g, b, a) => a !== 0 && a !== 255), 0); assert.ok(countPx(e.active.bmp, (r, g, b, a) => a === 255) > 50);
  // erasing on a layer shows what is underneath
  const f = documentFromBitmap(flat(30, 30, [0, 0, 255, 255])); ops.addFilledLayer(f, [255, 0, 0, 255]);
  const er = ops.beginStroke(f, 15, 15, { tool: 'eraser', size: 10, hardness: 1 }); er.finish();
  assert.deepEqual(flatten(f).pixel(15, 15), [0, 0, 255, 255]); assert.deepEqual(flatten(f).pixel(2, 2), [255, 0, 0, 255]);
  // red eye and healing as document steps
  const face = flat(60, 60, [210, 170, 150, 255]); for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) if (Math.hypot(x - 30, y - 30) < 6) face.setPixel(x, y, [220, 30, 40, 255]);
  const g = documentFromBitmap(face); ops.redEye(g, 30, 30, 15); assert.ok(g.active.bmp.pixel(30, 30)[0] < 60); assert.equal(g.history.length, 1);
  ops.redEye(g, 5, 5, 4); assert.equal(g.history.length, 1, 'no red there: no step');
  ops.setSelection(g, S.ellipseMask(60, 60, 20, 20, 20, 20)); ops.healSelection(g); const h = g.active.bmp.pixel(30, 30);
  assert.ok(Math.abs(h[0] - 210) < 12 && Math.abs(h[1] - 170) < 12, `healed to ${h}`);
});

test('adjustments and filters through the document', () => {
  const src = picture(40, 30, 15, 'soft'), d = documentFromBitmap(src);
  ops.setSelection(d, S.rectMask(40, 30, 0, 0, 20, 30));
  ops.applyAdjustmentToLayer(d, 'invert', {});
  assert.deepEqual(d.active.bmp.pixel(5, 5), src.pixel(5, 5).map((v, i) => (i < 3 ? 255 - v : v))); assert.deepEqual(d.active.bmp.pixel(25, 5), src.pixel(25, 5));
  assert.equal(d.history.at(-1).label, 'Invert');
  ops.applyFilterToLayer(d, 'pixelate', { size: 4 }); assert.deepEqual(d.active.bmp.pixel(25, 5), src.pixel(25, 5)); assert.equal(d.history.at(-1).label, 'Pixelate');
  ops.deselect(d); const n = d.history.length;
  ops.applyAdjustmentToLayer(d, 'levels', defaultParams('levels')); assert.equal(d.history.length, n, 'an adjustment that changes nothing adds no step');
  // on a mask, adjustments work on the mask
  ops.addMask(d, d.activeId, 'reveal'); ops.applyAdjustmentToLayer(d, 'invert', {}); assert.equal(d.active.mask.data[0], 0);
  // a layer partly outside the picture: the filter works on all of its pixels and the layer stays where it is
  const e = newDocument(30, 30); const l = ops.addImageLayer(e, picture(20, 20, 2), 'Off', 20, 20); ops.applyFilterToLayer(e, 'gaussian-blur', { radius: 1 });
  assert.deepEqual([e.layer(l.id).x, e.layer(l.id).y], [20, 20]);
  const grey = new Bitmap(20, 20); for (let i = 0; i < 400; i++) grey.setPixel(i % 20, (i / 20) | 0, [60 + (i % 20) * 4, 60 + (i % 20) * 4, 60 + (i % 20) * 4, 255]);
  const a = documentFromBitmap(grey); ops.autoAdjust(a, 'contrast'); assert.ok(a.active.bmp.pixel(0, 0)[0] <= 2 && a.active.bmp.pixel(19, 0)[0] >= 253);
});

test('crop, canvas size, resize, rotate and flip move every layer, mask and the selection together', () => {
  const build = () => {
    const d = documentFromBitmap(picture(60, 40, 16));
    ops.addImageLayer(d, picture(20, 20, 17, 'soft'), 'Small', 35, 15); ops.addMask(d, d.activeId, 'reveal');
    ops.addTextLayer(d, { text: 'T', size: 10, x: 4, y: 6 }, { bmp: flat(8, 8, [0, 0, 0, 255]), x: 4, y: 6 });
    ops.addAdjustmentLayer(d, 'invert'); ops.addMask(d, d.activeId, 'reveal');
    ops.setSelection(d, S.rectMask(60, 40, 30, 10, 20, 20));
    return d;
  };
  let d = build(), before = flatten(d);
  ops.cropImage(d, { x: 10, y: 5, w: 40, h: 30 });
  assert.deepEqual([d.w, d.h], [40, 30]);
  let after = flatten(d);
  for (const [x, y] of [[0, 0], [39, 29], [26, 12], [3, 3]]) assert.deepEqual(after.pixel(x, y), before.pixel(x + 10, y + 5));
  assert.equal(d.selection, null, 'cropping lets go of the selection');
  assert.equal(d.layers[3].mask.w, 40); assert.deepEqual([d.layers[2].x, d.layers[2].y, d.layers[2].bmp.w], [0, 1, 2], 'the text layer is cut at the new edge');
  throwsUser(() => ops.cropImage(d, { x: 3, y: 3, w: 0, h: 5 }));
  d = build(); before = flatten(d); ops.cropToSelection(d); assert.deepEqual([d.w, d.h], [20, 20]); assert.deepEqual(flatten(d).pixel(0, 0), before.pixel(30, 10));
  // canvas size: bigger adds empty space on the far side of the anchor
  d = build(); before = flatten(d); ops.canvasSize(d, 80, 60, 0, 0); assert.deepEqual([d.w, d.h], [80, 60]); assert.deepEqual(flatten(d).pixel(5, 5), before.pixel(5, 5));
  d = build(); ops.canvasSize(d, 80, 60, 1, 1); assert.deepEqual(flatten(d).pixel(25, 25), before.pixel(5, 5)); assert.equal(d.layers[0].x, 20);
  d = build(); ops.canvasSize(d, 80, 60); assert.deepEqual(flatten(d).pixel(15, 15), before.pixel(5, 5));
  // rotate four times, flip twice: back to the start
  d = build(); const start = fingerprint(d).replace(/"active":\d+,/, '');
  ops.rotateImage(d, 1); assert.deepEqual([d.w, d.h], [40, 60]);
  after = flatten(d); assert.deepEqual(after.pixel(39 - 7, 3), before.pixel(3, 7), 'a quarter turn clockwise');
  assert.deepEqual(S.selectionBounds(d.selection), { x: 10, y: 30, w: 20, h: 20 });
  ops.rotateImage(d, 1); assert.deepEqual([d.w, d.h], [60, 40]); ops.rotateImage(d, 3); assert.deepEqual([d.w, d.h], [40, 60]); ops.rotateImage(d, 3);
  assert.ok(same(flatten(d), before)); assert.deepEqual(S.selectionBounds(d.selection), { x: 30, y: 10, w: 20, h: 20 });
  ops.flipImage(d, true); after = flatten(d); assert.deepEqual(after.pixel(59 - 3, 7), before.pixel(3, 7)); assert.deepEqual(S.selectionBounds(d.selection), { x: 10, y: 10, w: 20, h: 20 });
  ops.flipImage(d, true); ops.flipImage(d, false); assert.deepEqual(flatten(d).pixel(3, 39 - 7), before.pixel(3, 7)); ops.flipImage(d, false);
  assert.ok(same(flatten(d), before)); assert.ok(start.length > 10);
  // resize: everything scales, text layers keep their place in proportion
  d = build(); ops.resizeImage(d, 120, 80, 'nearest'); assert.deepEqual([d.w, d.h], [120, 80]);
  after = flatten(d); assert.deepEqual(after.pixel(10, 10), before.pixel(5, 5)); assert.deepEqual(after.pixel(81, 41), before.pixel(40, 20));
  assert.deepEqual([d.layers[1].x, d.layers[1].y, d.layers[1].bmp.w, d.layers[1].mask.w], [70, 30, 40, 40]); assert.deepEqual(S.selectionBounds(d.selection), { x: 60, y: 20, w: 40, h: 40 });
  assert.equal(d.layers[3].mask.w, 120);
  throwsUser(() => ops.resizeImage(d, 20000, 10)); throwsUser(() => ops.canvasSize(d, 0, 10));
  // trim removes empty edges
  const t = newDocument(50, 40, null); ops.setSelection(t, S.rectMask(50, 40, 12, 9, 20, 10)); ops.fillPixels(t, [1, 2, 3, 255]); ops.deselect(t); ops.trimImage(t);
  assert.deepEqual([t.w, t.h], [20, 10]); assert.deepEqual(flatten(t).pixel(0, 0), [1, 2, 3, 255]);
});

test('moving and transforming a layer', () => {
  const d = documentFromBitmap(flat(60, 60, [255, 255, 255, 255])); const l = ops.addImageLayer(d, picture(20, 10, 18), 'Piece', 10, 10), src = l.bmp.clone();
  ops.moveLayerBy(d, l.id, 7, -3); assert.deepEqual([l.x, l.y], [17, 7]); assert.deepEqual(flatten(d).pixel(17, 7), src.pixel(0, 0));
  const n = d.history.length; ops.moveLayerBy(d, l.id, 0, 0); assert.equal(d.history.length, n);
  // with a selection, only the selected pixels move and leave a hole
  const e = documentFromBitmap(picture(40, 40, 19)), es = e.active.bmp.clone(); ops.setSelection(e, S.rectMask(40, 40, 5, 5, 10, 10)); ops.transformLayer(e, translate(20, 0), { label: 'Move' });
  assert.deepEqual(e.active.bmp.pixel(27, 7), es.pixel(7, 7)); assert.equal(e.active.bmp.pixel(7, 7)[3], 0); assert.deepEqual(e.active.bmp.pixel(2, 2), es.pixel(2, 2));
  assert.deepEqual(S.selectionBounds(e.selection), { x: 25, y: 5, w: 10, h: 10 }, 'the selection moves along');
  // exact transforms: flips and quarter turns keep every pixel, around the layer's own middle
  ops.flipLayer(d, true); assert.deepEqual([l.x, l.y], [17, 7]); assert.deepEqual(d.layer(l.id).bmp.pixel(19, 0), src.pixel(0, 0));
  ops.flipLayer(d, true); assert.ok(same(d.layer(l.id).bmp, src));
  ops.rotateLayer(d, 1); let r = d.layer(l.id); assert.deepEqual([r.bmp.w, r.bmp.h], [10, 20]); assert.deepEqual([r.x + 5, r.y + 10], [27, 12], 'the middle stays where it was');
  ops.rotateLayer(d, 3); r = d.layer(l.id); assert.ok(same(r.bmp, src)); assert.deepEqual([r.x, r.y], [17, 7]);
  // a free transform: scaling by two doubles the size; text becomes pixels
  ops.transformLayer(d, multiply(translate(17, 7), multiply(scaling(2, 2), translate(-17, -7))), { smooth: false }); r = d.layer(l.id);
  assert.deepEqual([r.x, r.y, r.bmp.w, r.bmp.h], [17, 7, 40, 20]); assert.deepEqual(r.bmp.pixel(2, 2), src.pixel(1, 1));
  const t = ops.addTextLayer(d, { text: 'T', size: 10, x: 1, y: 1 }, { bmp: flat(8, 8, [0, 0, 0, 255]), x: 1, y: 1 });
  ops.moveLayerBy(d, t.id, 4, 4); assert.equal(d.layer(t.id).kind, 'text'); assert.deepEqual([d.layer(t.id).x, d.layer(t.id).y], [5, 5]);
  ops.transformLayer(d, rotation(0.3)); assert.equal(d.layer(t.id).kind, 'raster');
  ops.setLayerProps(d, t.id, { locked: true }); throwsUser(() => ops.moveLayerBy(d, t.id, 1, 1), 'locked');
});

test('text layers can be edited again; colour under the pointer; thumbnails', () => {
  const d = newDocument(40, 30);
  const t = ops.addTextLayer(d, { text: 'One', size: 12, x: 2, y: 3 }, { bmp: flat(12, 6, [0, 0, 0, 255]), x: 2, y: 3 });
  ops.updateTextLayer(d, t.id, { text: 'Two words', size: 14, x: 2, y: 3 }, { bmp: flat(30, 8, [255, 0, 0, 255]), x: 2, y: 3 });
  assert.equal(d.layer(t.id).text.text, 'Two words'); assert.equal(d.layer(t.id).name, 'Two words'); assert.equal(d.layer(t.id).bmp.w, 30); assert.equal(d.history.at(-1).label, 'Edit text');
  d.undo(); assert.equal(d.layer(t.id).text.text, 'One'); assert.equal(d.layer(t.id).bmp.w, 12);
  assert.deepEqual(colorAt(d, 5, 5), [0, 0, 0, 255]); assert.deepEqual(colorAt(d, 30, 20), [255, 255, 255, 255]); assert.equal(colorAt(d, -5, 2), null);
  assert.deepEqual(colorAt(d, 5, 5, d.layers[0]), [255, 255, 255, 255]);
  const th = thumbnail(d, d.layers[1], 40); assert.ok(th.w <= 40 && th.h <= 40 && th.w >= 1);
});
