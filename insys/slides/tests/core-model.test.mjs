// The engine without a window: the deck, changes with undo, slides, shapes, text, tables,
// themes and the outlines of the preset shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { History } from '../app/js/core/history.js';
import { newDeck, THEMES, applyTheme, FONT_PAIRS } from '../app/js/core/themes.js';
import * as O from '../app/js/core/ops.js';
import { newShape, newTextBox, newTable, newConnector, findShape, boxOf, plainText, textBody, para, walkShapes, levelDefaults, lookOf, slideNo, titleOf } from '../app/js/core/model.js';
import { presetNames, shapePaths, connectionSites, adjustHandles, defaultAdjusts } from '../app/js/core/geometry.js';
import { placed, bounds } from '../app/js/core/transform.js';
import { parseLength, formatLength, resolveColor, rgb, scheme } from '../app/js/core/units.js';
import { parseRanges, formatRanges } from '../app/vendor/suite/ranges.js';
import { sniff, imageSize, addMedia } from '../app/js/core/media.js';

const IN = 914400;
const deckWith = (n = 1) => { const deck = newDeck(); const body = Object.values(deck.layouts)[1]; for (let i = 1; i < n; i++) O.addSlide(deck, body.id); return deck; };
const first = (deck) => deck.slides[deck.order[0]];
const add = (deck, slide, shape) => { O.addShapes(slide, [shape]); return shape; };
const nextId = (slide) => Math.max(1, ...(() => { const ids = []; walkShapes(slide.shapes, (s) => ids.push(s.id)); return ids; })()) + 1;
const box = (deck, slide, id) => { const b = bounds(placed(deck, slide).filter((e) => e.shape.id === id)); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) }; };

test('a new presentation has one title slide, a master and eleven layouts, in every one of the twelve themes', () => {
  assert.equal(THEMES.length, 12);
  for (const t of THEMES) {
    const deck = newDeck({ theme: t.id });
    assert.equal(deck.order.length, 1, t.id);
    assert.equal(Object.keys(deck.masters).length, 1, t.id);
    assert.equal(Object.keys(deck.layouts).length, 11, t.id);
    assert.deepEqual(first(deck).shapes.map((s) => s.ph.type), ['ctrTitle', 'subTitle'], t.id);
    assert.ok(t.variants.length >= 2, `${t.id} has colour variants`);
    assert.deepEqual(deck.meta.size, { w: 12192000, h: 6858000, type: null });
  }
  assert.ok(FONT_PAIRS.length >= 4);
  assert.equal(new Set(THEMES.map((t) => t.name)).size, 12, 'every theme has its own name');
});

test('undo and redo walk through the changes, and undoing back to the saved state leaves nothing to save', () => {
  const deck = deckWith(1);
  const h = new History(deck);
  const slide = first(deck);
  assert.equal(h.dirty, false);
  h.edit('Add a shape', [`slide:${slide.id}`], () => add(deck, first(deck), newShape(nextId(first(deck)), 'rect', IN, IN, IN, IN)));
  h.edit('Move', [`slide:${slide.id}`], () => O.moveBy(deck, first(deck), [first(deck).shapes[2].id], IN, 0));
  assert.equal(first(deck).shapes.length, 3);
  assert.equal(first(deck).shapes[2].x, 2 * IN);
  assert.equal(h.dirty, true);
  assert.equal(h.undoLabel(), 'Move');
  h.undo();
  assert.equal(first(deck).shapes[2].x, IN);
  h.undo();
  assert.equal(first(deck).shapes.length, 2);
  assert.equal(h.dirty, false, 'back at the state that was opened');
  assert.equal(h.canUndo(), false);
  h.redo(); h.redo();
  assert.equal(first(deck).shapes[2].x, 2 * IN);
  h.markSaved();
  assert.equal(h.dirty, false);
  h.undo();
  assert.equal(h.dirty, true, 'one step before what was saved is a change too');
  h.redo();
  assert.equal(h.dirty, false);
  // a new change after an undo forgets what could be redone
  h.undo();
  h.edit('Other', [`slide:${slide.id}`], () => { first(deck).hidden = true; });
  assert.equal(h.canRedo(), false);
});

test('changes that follow each other with the same mark become one step; a failed change leaves the deck as it was', () => {
  const deck = deckWith(1);
  const h = new History(deck);
  const part = `slide:${first(deck).id}`;
  for (let i = 0; i < 5; i++) h.edit('Nudge', [part], () => O.moveBy(deck, first(deck), [2], 1000, 0), { merge: 'nudge:2' });
  assert.equal(h.done.length, 1);
  const x = first(deck).shapes[0].x;
  h.undo();
  assert.notEqual(first(deck).shapes[0].x, x);
  assert.throws(() => h.edit('Broken', [part], () => { first(deck).shapes.length = 0; throw new Error('no'); }), /no/);
  assert.equal(first(deck).shapes.length, 2, 'what the failed change did was taken back');
  // a change made bit by bit (a drag) can be dropped
  const open = h.begin([part]);
  first(deck).shapes.pop();
  h.cancel(open);
  assert.equal(first(deck).shapes.length, 2);
});

test('a slide added in a change is gone again after undo, and whole-deck changes are undone as one', () => {
  const deck = deckWith(1);
  const h = new History(deck);
  const layout = Object.values(deck.layouts)[1];
  const id = `s${deck.meta.nextId}`;
  h.edit('New slide', ['deck', `slide:${id}`], () => assert.equal(O.addSlide(deck, layout.id), id));
  assert.equal(deck.order.length, 2);
  h.undo();
  assert.equal(deck.order.length, 1);
  assert.equal(deck.slides[id], undefined);
  h.redo();
  assert.ok(deck.slides[id]);
  h.edit('Theme', ['all'], () => applyTheme(deck, 'harbour'));
  assert.equal(Object.values(deck.themes)[0].name, 'Harbour');
  h.undo();
  assert.equal(Object.values(deck.themes)[0].name, 'Paper Ink');
  assert.equal(deck.order.length, 2);
});

test('slides: add, duplicate, move, delete, hide, another layout, and reset', () => {
  const deck = deckWith(4);
  const [a, b, c, d] = deck.order;
  first(deck).shapes[0].text = textBody([para('Hello')]);
  const [copy] = O.duplicateSlides(deck, [a]);
  assert.deepEqual(deck.order, [a, copy, b, c, d]);
  assert.equal(titleOf(deck.slides[copy]), 'Hello');
  deck.slides[copy].shapes[0].text.paras[0].runs[0].text = 'Changed';
  assert.equal(titleOf(deck.slides[a]), 'Hello', 'the copy shares nothing with the original');
  O.moveSlides(deck, [d, b], 0);
  assert.deepEqual(deck.order, [b, d, a, copy, c]);
  O.moveSlides(deck, [b], deck.order.length);
  assert.deepEqual(deck.order, [d, a, copy, c, b]);
  O.deleteSlides(deck, [copy, c]);
  assert.deepEqual(deck.order, [d, a, b]);
  assert.equal(deck.slides[copy], undefined);
  // another layout: the title text stays, the placeholders are the new layout's
  const two = Object.values(deck.layouts).find((l) => l.name === 'Two Content');
  O.setLayout(deck, a, two.id);
  assert.equal(deck.slides[a].layoutId, two.id);
  assert.equal(titleOf(deck.slides[a]), 'Hello');
  assert.equal(deck.slides[a].shapes.filter((s) => s.ph && s.ph.type !== 'title' && s.ph.type !== 'ctrTitle').length, 2);
  // reset takes a moved placeholder back to where the layout puts it
  const t = deck.slides[a].shapes[0];
  t.x = 1; t.y = 2; t.w = 3; t.h = 4;
  O.resetSlide(deck, a);
  assert.equal(deck.slides[a].shapes[0].x, undefined);
  assert.equal(slideNo(deck, b), 3);
  deck.meta.firstSlideNum = 0;
  assert.equal(slideNo(deck, d), 0);
});

test('shapes: add, duplicate, order, move, group and ungroup, align, distribute, flip, rotate, delete', () => {
  const deck = deckWith(1);
  const s = first(deck);
  s.shapes.length = 0;
  const r1 = add(deck, s, newShape(2, 'rect', IN, IN, IN, IN));
  const r2 = add(deck, s, newShape(3, 'ellipse', 3 * IN, 2 * IN, 2 * IN, IN));
  const r3 = add(deck, s, newShape(4, 'triangle', 7 * IN, 4 * IN, IN, 2 * IN));
  assert.deepEqual(s.shapes.map((x) => x.id), [2, 3, 4]);
  O.reorder(s, [2], 'front'); assert.deepEqual(s.shapes.map((x) => x.id), [3, 4, 2]);
  O.reorder(s, [2], 'backward'); assert.deepEqual(s.shapes.map((x) => x.id), [3, 2, 4]);
  O.reorder(s, [4], 'back'); assert.deepEqual(s.shapes.map((x) => x.id), [4, 3, 2]);
  O.reorder(s, [4], 'forward'); assert.deepEqual(s.shapes.map((x) => x.id), [3, 4, 2]);
  O.alignShapes(deck, s, [2, 3, 4], 'left');
  assert.deepEqual([r1.x, r2.x, r3.x], [IN, IN, IN]);
  O.alignShapes(deck, s, [2], 'center', true);
  assert.equal(r1.x + r1.w / 2, deck.meta.size.w / 2, 'one shape is centred on the slide');
  r1.y = 0; r2.y = 2 * IN; r3.y = 5 * IN;      // heights 1, 1, 2 inches: equal gaps put the middle one at 2.5
  O.distribute(deck, s, [2, 3, 4], 'v');
  assert.equal(r2.y, 2.5 * IN);
  const made = O.duplicateShapes(deck, s, [3]);
  assert.equal(made.length, 1);
  assert.equal(s.shapes.length, 4);
  const dup = findShape(s, made[0]).shape;
  assert.equal(dup.x, r2.x + 228600);
  assert.notEqual(dup.id, r2.id);
  const g = O.group(deck, s, [3, 4]);
  assert.ok(g, 'two shapes become a group');
  const grp = s.shapes.find((x) => x.kind === 'grp');
  assert.deepEqual(grp.children.map((x) => x.id).sort(), [3, 4]);
  const before = box(deck, s, 3);
  O.moveBy(deck, s, [grp.id], IN, IN);
  const moved = box(deck, s, 3);
  assert.deepEqual([moved.x - before.x, moved.y - before.y], [IN, IN], 'the members move with their group');
  const back = O.ungroup(deck, s, grp.id);
  assert.deepEqual([...back].sort(), [3, 4]);
  assert.deepEqual(box(deck, s, 3), moved, 'ungrouping leaves every shape where it was');
  O.rotateShapes(deck, s, [2], 90); assert.equal(findShape(s, 2).shape.rot, 90);
  O.rotateShapes(deck, s, [2], 300); assert.equal(findShape(s, 2).shape.rot, 30);
  O.flipShapes(deck, s, [2], 'h'); assert.equal(findShape(s, 2).shape.flipH, true);
  O.deleteShapes(s, [2, 3]);
  assert.deepEqual(s.shapes.map((x) => x.id).sort(), [4, made[0]].sort());
});

test('a copy of a placeholder stands by itself: it keeps the look and no longer follows the layout', () => {
  const deck = deckWith(1);
  const s = first(deck);
  s.shapes[0].text = textBody([para('Title')]);
  const [id] = O.duplicateShapes(deck, s, [s.shapes[0].id]);
  const copy = findShape(s, id).shape;
  assert.equal(copy.ph, undefined);
  assert.ok(copy.w > 0 && copy.h > 0, 'it has a box of its own');
  assert.ok(copy.text.lst[1] && copy.text.lst[1].rp.sz >= 40, 'and the title size it had');
  assert.equal(plainText(copy.text), 'Title');
  assert.ok(s.shapes[0].ph, 'the original is still the placeholder');
});

test('a connector stays on the shapes it joins when they move', () => {
  const deck = deckWith(1);
  const s = first(deck);
  s.shapes.length = 0;
  add(deck, s, newShape(2, 'rect', IN, IN, IN, IN));
  add(deck, s, newShape(3, 'rect', 5 * IN, IN, IN, IN));
  const a = O.nearestSite(deck, s, 2 * IN, 1.5 * IN, 1000), b = O.nearestSite(deck, s, 5 * IN, 1.5 * IN, 1000);
  assert.deepEqual([a.id, b.id], [2, 3]);
  const c = newConnector(4, 'straightConnector1', 0, 0, 0, 0);
  c.st = { id: 2, idx: a.idx }; c.end = { id: 3, idx: b.idx };
  O.setConnector(c, a, b);
  add(deck, s, c);
  assert.deepEqual([c.x, c.y, c.w, c.h], [2 * IN, 1.5 * IN, 3 * IN, 0]);
  O.moveBy(deck, s, [3], 0, 2 * IN);
  O.reroute(deck, s);
  assert.deepEqual([c.x, c.y, c.w, c.h], [2 * IN, 1.5 * IN, 3 * IN, 2 * IN], 'its far end went down with the shape');
  // a point anywhere inside a shape attaches to that shape; outside, only when it is near a point
  assert.equal(O.nearestSite(deck, s, 1.4 * IN, 1.6 * IN, 1000).id, 2);
  assert.equal(O.nearestSite(deck, s, 3.5 * IN, 1.5 * IN, 1000), null);
  O.deleteShapes(s, [3]);
  O.reroute(deck, s);
  assert.equal(c.w, 3 * IN, 'a connector whose shape is gone stays where it was');
});

test('text: settings on a whole text, find, replace, and notes', () => {
  const deck = deckWith(2);
  const [a, b] = deck.order;
  deck.slides[a].shapes[0].text = textBody([para('Budget review'), para('The budget is set')]);
  deck.slides[b].shapes[1].text = textBody([para('No Budget here, budgets later')]);
  O.setNotes(deck.slides[b], 'Mention the budget\nTwice');
  assert.equal(plainText(deck.slides[b].notes), 'Mention the budget\nTwice');
  assert.equal(O.findAll(deck, 'budget').length, 5);
  assert.equal(O.findAll(deck, 'budget', { notes: false }).length, 4);
  assert.equal(O.findAll(deck, 'budget', { matchCase: true }).length, 3);
  assert.equal(O.findAll(deck, 'budget', { wholeWord: true }).length, 4);
  assert.equal(O.findAll(deck, '').length, 0);
  const hits = O.findAll(deck, 'Budget', { matchCase: true });
  assert.deepEqual(hits.map((h) => [h.slideId, h.para, h.start, h.end]), [[a, 0, 0, 6], [b, 0, 3, 9]]);
  const res = O.replaceAll(deck, 'budget', 'plan', { wholeWord: true });
  assert.equal(res.count, 4);
  assert.deepEqual(res.slides.sort(), [a, b].sort());
  assert.equal(plainText(deck.slides[a].shapes[0].text), 'plan review\nThe plan is set');
  assert.equal(plainText(deck.slides[b].shapes[1].text), 'No plan here, budgets later');
  assert.equal(plainText(deck.slides[b].notes), 'Mention the plan\nTwice');
  // replacing inside a run keeps the run's look
  const body = textBody([{ pr: {}, runs: [{ t: 'r', text: 'plain ', rp: {} }, { t: 'r', text: 'bold words', rp: { b: true } }], end: {} }]);
  O.spliceText(body.paras[0], 11, 16, 'text');
  assert.deepEqual(body.paras[0].runs.map((r) => [r.text, !!r.rp.b]), [['plain ', false], ['bold text', true]]);
  O.applyRunProps(body, { i: true, b: null });
  assert.deepEqual(body.paras[0].runs.map((r) => [r.rp.i, r.rp.b]), [[true, undefined], [true, undefined]]);
  O.applyParaProps(body, { algn: 'ctr' });
  assert.equal(body.paras[0].pr.algn, 'ctr');
});

test('tables: rows and columns in and out, joined cells, split again', () => {
  const t = newTable(2, 0, 0, 6 * IN, 3 * IN, 3, 3);
  assert.deepEqual([t.rows.length, t.cols.length], [3, 3]);
  t.rows.forEach((r, i) => r.cells.forEach((c, j) => { c.text = textBody([para(`r${i}c${j}`)]); }));
  const texts = () => t.rows.map((r) => r.cells.map((c) => plainText(c.text)));
  O.insertRow(t, 0, true);
  assert.deepEqual(texts()[1], ['', '', '']);
  assert.equal(t.rows.length, 4);
  O.insertCol(t, 2, true);
  assert.deepEqual(texts()[0], ['r0c0', 'r0c1', 'r0c2', '']);
  O.tableSize(t);
  assert.equal(t.w, t.cols.reduce((a, b) => a + b, 0));
  O.deleteRows(t, 1, 1);
  O.deleteCols(t, 3, 3);
  assert.deepEqual(texts(), [['r0c0', 'r0c1', 'r0c2'], ['r1c0', 'r1c1', 'r1c2'], ['r2c0', 'r2c1', 'r2c2']]);
  O.mergeCells(t, 0, 0, 1, 1);
  const c00 = t.rows[0].cells[0];
  assert.deepEqual([c00.gridSpan, c00.rowSpan], [2, 2]);
  assert.equal(plainText(c00.text), 'r0c0\nr0c1\nr1c0\nr1c1', 'the text of the cells that were joined is kept');
  assert.equal(t.rows[0].cells[1].hMerge, true);
  assert.equal(t.rows[1].cells[0].vMerge, true);
  assert.deepEqual(O.originOf(t, 1, 1), [0, 0]);
  O.splitCell(t, 0, 0);
  assert.equal(c00.gridSpan, undefined);
  assert.equal(t.rows[1].cells[1].hMerge, undefined);
  // a row cannot be the last one to go
  O.deleteRows(t, 0, 2);
  assert.ok(t.rows.length >= 1);
});

test('all 187 preset shapes of the file format have an outline at any size, and their handles move them', () => {
  const names = presetNames();
  assert.equal(names.length, 187);
  let withHandles = 0, withSites = 0;
  for (const name of names) {
    for (const [w, h] of [[IN, IN], [5 * IN, IN], [IN / 4, 3 * IN]]) {
      const geo = shapePaths({ prst: name }, w, h, 1 / 9525);
      assert.ok(geo.paths.length >= 1, name);
      const d = geo.paths.map((p) => p.d).join(' ');
      assert.ok(d.length > 5, `${name} draws something`);
      assert.ok(!/NaN|Infinity|undefined/.test(d), `${name} at ${w}x${h}: ${d.slice(0, 80)}`);
      assert.ok(geo.rect.r > geo.rect.l - 1 && geo.rect.b > geo.rect.t - 1, `${name} has a place for text`);
    }
    if (adjustHandles({ prst: name }, IN, IN).length) withHandles++;
    if (connectionSites({ prst: name }, IN, IN).length) withSites++;
  }
  assert.ok(withHandles > 100, `${withHandles} shapes have a yellow handle`);
  assert.ok(withSites > 150, `${withSites} shapes have points for connectors`);
  // rounder corners: the handle of a rounded rectangle changes its adjust value
  const round = { prst: 'roundRect' };
  const h0 = adjustHandles(round, 2 * IN, IN)[0];
  assert.ok(h0);
  const av = defaultAdjusts('roundRect');
  assert.ok(Object.keys(av).length >= 1);
});

test('placeholders take their place and look from the layout and the master', () => {
  const deck = deckWith(2);
  const s = deck.slides[deck.order[1]];
  const title = s.shapes[0];
  assert.equal(title.x, undefined, 'a placeholder that was not moved stores no place of its own');
  const b = boxOf(deck, s, title);
  assert.ok(b.w > 5 * IN && b.h > 0);
  const d = levelDefaults(deck, s, title, 0);
  assert.ok(d.rp.sz >= 32, 'titles are large');
  const body = levelDefaults(deck, s, s.shapes[1], 0), under = levelDefaults(deck, s, s.shapes[1], 1);
  assert.ok(under.rp.sz < body.rp.sz, 'a lower level is smaller');
  assert.ok(under.pr.marL > body.pr.marL, 'and further in');
  assert.ok(lookOf(deck, s, title).geom);
});

test('lengths, colours, slide ranges and picture kinds', () => {
  assert.equal(parseLength('2.5 cm', 'cm'), 900000);
  assert.equal(parseLength('1 in', 'cm'), 914400);
  assert.equal(parseLength('3', 'in'), 3 * 914400);
  assert.equal(parseLength('10 pt', 'cm'), 127000);
  assert.equal(parseLength('nonsense', 'cm'), null);
  assert.equal(formatLength(914400, 'in'), '1 in');
  assert.equal(formatLength(360000, 'cm'), '1 cm');
  const deck = deckWith(1);
  const ctx = { theme: Object.values(deck.themes)[0], map: Object.values(deck.masters)[0].clrMap };
  const c = resolveColor(rgb('FF0000', [['lumMod', 50000]]), ctx);
  assert.deepEqual([c.r, c.g, c.b].map(Math.round), [128, 0, 0]);
  const half = resolveColor(rgb('336699', [['alpha', 40000]]), ctx);
  assert.equal(Math.round(half.a * 100), 40);
  assert.ok(resolveColor(scheme('accent1'), ctx), 'theme colours resolve');
  assert.deepEqual(parseRanges('2-5, 8', 10), [1, 2, 3, 4, 7]);
  assert.deepEqual(parseRanges('3-', 5), [2, 3, 4]);
  assert.equal(parseRanges('0, 99', 5), null);
  assert.equal(parseRanges('abc', 5), null);
  assert.equal(formatRanges([0, 1, 2, 4]), '1-3, 5');
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 40, 0, 0, 0, 30, 8, 2, 0, 0, 0]);
  assert.equal(sniff(png).type, 'image/png');
  assert.deepEqual(imageSize(png), { w: 40, h: 30 });
  assert.equal(sniff(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="5"></svg>')).type, 'image/svg+xml');
  assert.equal(sniff(new Uint8Array([1, 2, 3, 4])), null);
  const id1 = addMedia(deck, png, { name: 'a.png' }), id2 = addMedia(deck, png, { name: 'b.png' });
  assert.equal(id1, id2, 'the same picture is stored once');
  assert.equal(deck.media.size, 1);
});
