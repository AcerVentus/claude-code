import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { makePdf, richPdf, facts, pdftotext, qpdfCheck, testImage } from './helpers.js';
import {
  rearrangePages, deletePages, extractPages, splitPdf, rotatePages, insertBlankPage, duplicatePages,
  insertPdf, mergePdfs, insertImages, newBlankPdf, cropPages, uncropPages,
} from '../../src/pdf/pages.js';

const order = (bytes) => [...pdftotext(bytes).matchAll(/SECRET(\d)/g)].map((m) => +m[1]);
const titles = (items) => items.map((i) => (i.children.length ? [i.title, titles(i.children)] : i.title));
const RICH = richPdf();

test('fixture sanity', () => {
  assert.equal(qpdfCheck(RICH), '');
  assert.deepEqual(order(RICH), [1, 2, 3, 4]);
});

test('reorder keeps everything attached to its page', async () => {
  const out = await rearrangePages(RICH, [3, 0, 2, 1]);
  assert.equal(qpdfCheck(out), '');
  assert.deepEqual(order(out), [4, 1, 3, 2]);
  const f = facts(out);
  assert.equal(f.pages, 4);
  assert.deepEqual(f.labels, ['P-2', 'i', 'P-1', 'ii']);
  assert.deepEqual(f.links, [[1], [3], [0], [2]]); // page4->1, page1->2, page3->4, page2->3 in new positions
  assert.deepEqual(f.outline.map((o) => o.page), [1, 3, 2, 0, 3]);
  assert.deepEqual(f.fields.map((x) => [x.name, x.pages]), [['name1', [1]], ['choice', [1, 2]], ['name2', [3]], ['name3', [2]], ['name4', [0]]]);
  assert.equal(f.openAction, 3);
  assert.equal(f.struct.elems.length, 9);
  assert.equal(f.title, 'Rich fixture');
});

test('delete removes the page and every trace of it', async () => {
  const out = await deletePages(RICH, [1]);
  assert.equal(qpdfCheck(out), '');
  assert.deepEqual(order(out), [1, 3, 4]);
  const f = facts(out, { dump: true });
  assert.equal(f.pages, 3);
  assert.ok(!f.raw.includes('SECRET2'), 'page text gone from every object');
  assert.ok(!f.raw.includes('ALTTEXT2'), 'tag text gone');
  assert.ok(!f.raw.includes('val2'), 'form value gone');
  assert.ok(f.raw.includes('SECRET3') && f.raw.includes('ALTTEXT3') && f.raw.includes('val3'));
  // Bookmarks to the deleted page are gone, the rest intact with correct counts.
  assert.deepEqual(titles(f.outline), ['Chapter 1', 'Chapter 3', 'Chapter 4']);
  assert.deepEqual(f.outline.map((o) => o.page), [0, 1, 2]);
  assert.equal(f.outlineCount, 3);
  // Link from page 1 to deleted page removed; others retargeted.
  assert.deepEqual(f.links, [[], [2], [0]]);
  assert.deepEqual(f.fields.map((x) => [x.name, x.pages]), [['name1', [0]], ['choice', [0, 1]], ['name3', [1]], ['name4', [2]]]);
  assert.equal(f.openAction, null);
  assert.deepEqual(f.struct.elems.filter((e) => e.s === '/P').map((e) => e.actual), ['ALTTEXT1', 'ALTTEXT3', 'ALTTEXT4']);
  assert.deepEqual(f.struct.parentKeys, [0, 2, 3]);
  assert.deepEqual(f.struct.ids, ['id1', 'id3', 'id4']);
  assert.deepEqual(f.labels, ['i', 'P-1', 'P-2']);
  assert.ok(!JSON.stringify(f).includes('dangling'));
});

test('delete a page holding one half of a radio group keeps the other half', async () => {
  const out = await deletePages(RICH, [0, 1]);
  const f = facts(out, { dump: true });
  assert.deepEqual(f.fields.map((x) => [x.name, x.pages]), [['choice', [0]], ['name3', [0]], ['name4', [1]]]);
  assert.ok(!f.raw.includes('SECRET1') && !f.raw.includes('SECRET2'));
  assert.equal(qpdfCheck(out), '');
  const all = await deletePages(RICH, [0, 2, 3]);
  assert.deepEqual(facts(all).fields.map((x) => x.name), ['name2']);
  await assert.rejects(() => deletePages(RICH, [0, 1, 2, 3]), /at least one page/);
  await assert.rejects(() => deletePages(RICH, [7]), /does not exist/);
  await assert.rejects(() => rearrangePages(RICH, [0, 0]), /twice/);
});

test('extract and split', async () => {
  const ex = await extractPages(RICH, [2, 0]);
  assert.deepEqual(order(ex), [1, 3]);
  const f = facts(ex, { dump: true });
  assert.ok(!f.raw.includes('SECRET2') && !f.raw.includes('SECRET4'));
  assert.deepEqual(f.links, [[], []]); // 1->2 and 3->4 both pointed at removed pages
  const parts = await splitPdf(RICH, [[0, 1], [2], [3]]);
  assert.deepEqual(parts.map(order), [[1, 2], [3], [4]]);
  for (const p of parts) assert.equal(qpdfCheck(p), '');
  assert.deepEqual(facts(parts[0]).links, [[1], []]);
});

test('rotate accumulates and normalizes', async () => {
  let out = await rotatePages(RICH, [0, 2], 90);
  assert.deepEqual(facts(out).rotate, [90, 0, 90, 0]);
  out = await rotatePages(out, [0], -180);
  assert.deepEqual(facts(out).rotate, [270, 0, 90, 0]);
  out = await rotatePages(out, [0], 90);
  assert.deepEqual(facts(out).rotate, [0, 0, 90, 0]);
  assert.equal(qpdfCheck(out), '');
  await assert.rejects(() => rotatePages(RICH, [0], 45), /multiple of 90/);
});

test('rotate respects an inherited /Rotate', async () => {
  const d = await PDFDocument.load(await makePdf({ pages: 2 }));
  const tree = d.catalog.Pages();
  tree.set(PDFName.of('Rotate'), d.context.obj(90));
  const src = await d.save();
  const out = await rotatePages(src, [0], 90);
  const info = await PDFDocument.load(out);
  assert.equal(info.getPage(0).getRotation().angle, 180);
  assert.equal(info.getPage(1).getRotation().angle, 90);
});

test('insert blank page matches neighbour and keeps labels sane', async () => {
  const rotated = await rotatePages(RICH, [0], 90);
  const out = await insertBlankPage(rotated, 1);
  const f = facts(out);
  assert.equal(f.pages, 5);
  assert.deepEqual(f.boxes[1], [0, 0, 792, 612]);
  assert.deepEqual(f.labels, ['i', 'ii', 'ii', 'P-1', 'P-2']);
  assert.deepEqual(order(out), [1, 2, 3, 4]);
  assert.deepEqual(f.links, [[2], [], [3], [4], [0]]);
  assert.equal(qpdfCheck(out), '');
  const atEnd = await insertBlankPage(RICH, 4, [300, 400]);
  assert.deepEqual(facts(atEnd).boxes[4], [0, 0, 300, 400]);
});

test('duplicate shares resources and leaves forms on the original', async () => {
  const jpg = testImage('jpeg', 1200, 900);
  const withImage = await insertImages(RICH, 4, [{ bytes: jpg, mime: 'image/jpeg' }]);
  const out = await duplicatePages(withImage, [0, 4]);
  const f = facts(out);
  assert.equal(f.pages, 7);
  assert.deepEqual(order(out), [1, 1, 2, 3, 4]);
  assert.deepEqual(f.annots[0], ['/Link', '/Widget', '/Widget']);
  assert.deepEqual(f.annots[1], ['/Link']);
  assert.deepEqual(f.links[1], [2]);
  assert.ok(out.length < withImage.length + jpg.length / 2, 'image not stored twice');
  assert.equal(qpdfCheck(out), '');
  assert.deepEqual(f.labels.slice(0, 3), ['i', 'i', 'ii']);
});

test('merge carries links, fields and bookmarks of the inserted file', async () => {
  const other = richPdf('B-');
  const out = await insertPdf(RICH, 2, other, { bookmarkTitle: 'other.pdf' });
  assert.equal(qpdfCheck(out), '');
  const f = facts(out);
  assert.equal(f.pages, 8);
  assert.deepEqual(order(out), [1, 2, 1, 2, 3, 4, 3, 4]);
  // Links inside the inserted pages point at the inserted copies (positions 2..5).
  assert.deepEqual(f.links, [[1], [6], [3], [4], [5], [2], [7], [0]]);
  const names = f.fields.map((x) => x.name).sort();
  assert.deepEqual(names, ['B-choice', 'B-name1', 'B-name2', 'B-name3', 'B-name4', 'choice', 'name1', 'name2', 'name3', 'name4']);
  assert.deepEqual(f.fields.find((x) => x.name === 'B-choice').pages, [2, 4]);
  assert.deepEqual(titles(f.outline).slice(-1)[0], ['other.pdf', ['B-Chapter 1', ['B-Section 2.1', ['B-Section 2.1']], 'B-Chapter 3', 'B-Chapter 4', 'B-Explicit to 2']]);
  const sub = f.outline[f.outline.length - 1];
  assert.equal(sub.page, 2);
  assert.deepEqual(sub.children.map((c) => c.page), [2, 3, 4, 5, 3]);
  assert.ok(!JSON.stringify(f).includes('dangling'));
});

test('merging the same form twice renames clashing fields', async () => {
  const out = await mergePdfs([{ bytes: RICH, name: 'a.pdf' }, { bytes: RICH, name: 'b.pdf' }]);
  const f = facts(out);
  assert.equal(f.pages, 8);
  assert.deepEqual(f.outline.map((n) => [n.title, n.page, n.children.length]), [['a.pdf', 0, 5], ['b.pdf', 4, 5]], 'one bookmark per source file');
  const plain = await mergePdfs([{ bytes: await makePdf({ pages: 2 }), name: 'x' }, { bytes: await makePdf({ pages: 1 }), name: 'y' }]);
  assert.deepEqual(facts(plain).outline.map((n) => [n.title, n.page]), [['x', 0], ['y', 2]]);
  assert.equal(qpdfCheck(plain), '');
  assert.deepEqual(f.fields.map((x) => x.name).sort(), ['choice', 'choice_2', 'name1', 'name1_2', 'name2', 'name2_2', 'name3', 'name3_2', 'name4', 'name4_2']);
  assert.equal(qpdfCheck(out), '');
});

test('inserting a subset does not smuggle in the other pages', async () => {
  const other = richPdf('B-');
  const out = await insertPdf(await makePdf({ pages: 1 }), 1, other, { pages: [2] });
  const f = facts(out, { dump: true });
  assert.equal(f.pages, 2);
  assert.ok(f.raw.includes('B-Page 3 SECRET3'));
  for (const n of [1, 2, 4]) assert.ok(!f.raw.includes(`SECRET${n}`), `page ${n} of the source leaked`);
  assert.deepEqual(titles(f.outline), ['B-Chapter 3']);
  assert.equal(qpdfCheck(out), '');
});

test('images become pages', async () => {
  const png = testImage('png', 300, 150);
  const jpg = testImage('jpeg', 400, 200);
  const alpha = testImage('png-alpha', 100, 100);
  const out = await insertImages(null, 0, [{ bytes: png, mime: 'image/png' }, { bytes: jpg, mime: 'image/jpeg', dpi: 200 }, { bytes: alpha, mime: 'image/png' }]);
  const f = facts(out);
  assert.equal(f.pages, 3);
  assert.deepEqual(f.boxes, [[0, 0, 225, 112.5], [0, 0, 144, 72], [0, 0, 75, 75]]);
  assert.equal(qpdfCheck(out), '');
  const a4 = await insertImages(RICH, 0, [{ bytes: jpg, mime: 'image/jpeg' }], { pageSize: 'a4', margin: 36 });
  assert.deepEqual(facts(a4).boxes[0], [0, 0, 841.89, 595.28]);
  assert.deepEqual(order(a4), [1, 2, 3, 4]);
  await assert.rejects(() => insertImages(null, 0, [{ bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' }]), (e) => e.code === 'image');
  assert.equal(facts(await newBlankPdf('a4')).pages, 1);
});

test('crop follows the displayed orientation; uncrop restores', async () => {
  let out = await cropPages(RICH, [0], { top: 10, right: 20, bottom: 30, left: 40 });
  assert.deepEqual(facts(out).boxes[0], [40, 30, 592, 782]);
  const rot = await rotatePages(RICH, [0], 90);
  out = await cropPages(rot, [0], { top: 10, right: 20, bottom: 30, left: 40 });
  // Rotated 90 clockwise: displayed top = original left edge, displayed left = original bottom.
  assert.deepEqual(facts(out).boxes[0], [10, 40, 582, 772]);
  out = await cropPages(out, [0], { top: 5, right: 0, bottom: 0, left: 0 });
  assert.deepEqual(facts(out).boxes[0], [15, 40, 582, 772]);
  out = await uncropPages(out, [0]);
  assert.deepEqual(facts(out).boxes[0], [0, 0, 612, 792]);
  await assert.rejects(() => cropPages(RICH, [0], { top: 400, bottom: 390 }), /smaller than 10/);
  assert.equal(qpdfCheck(out), '');
});

test('rasterize replaces page content so the original text is unrecoverable', async () => {
  const { rasterizePages } = await import('../../src/pdf/pages.js');
  const { render, near } = await import('./helpers.js');
  const rot = await rotatePages(RICH, [1], 90);
  const jpg = testImage('jpeg', 612, 792, '(250, 250, 250)');
  const out = await rasterizePages(rot, [{ index: 1, bytes: jpg, mime: 'image/jpeg' }]);
  assert.equal(qpdfCheck(out), '');
  const f = facts(out, { dump: true });
  assert.equal(f.pages, 4);
  assert.deepEqual(order(out), [1, 3, 4]);
  for (const s of ['SECRET2', 'ALTTEXT2', 'val2']) assert.ok(!f.raw.includes(s), `${s} is gone from the file`);
  assert.ok(f.raw.includes('SECRET1') && f.raw.includes('SECRET3'));
  assert.deepEqual(f.annots[1], []);
  assert.deepEqual(f.rotate, [0, 90, 0, 0]);
  assert.deepEqual(f.fields.map((x) => x.name), ['name1', 'choice', 'name3', 'name4']);
  assert.deepEqual(f.links, [[1], [], [3], [0]]); // links TO the page still work
  assert.deepEqual(f.outline.map((o) => o.page), [0, 1, 2, 3, 1]);
  assert.deepEqual(f.struct.elems.filter((e) => e.s === '/P').map((e) => e.actual), ['ALTTEXT1', 'ALTTEXT3', 'ALTTEXT4']);
  const r = render(out, 1);
  assert.equal(r.width, 792);
  assert.ok(!near(r.px(400, 300), [255, 255, 255], 2), 'replacement image fills the rotated page');
});

test('insert blank page: named sizes, the size of a chosen page, bad sizes refused', async () => {
  const boxes = (bytes) => facts(bytes).boxes.map((b) => b.map((n) => Math.round(n)));
  const base = await insertBlankPage(await makePdf({ pages: 1 }), 1, [300, 400]);
  assert.deepEqual(boxes(await insertBlankPage(base, 1, 'a4'))[1], [0, 0, 595, 842]);
  assert.deepEqual(boxes(await insertBlankPage(base, 0, 'Letter'))[0], [0, 0, 612, 792]);
  assert.deepEqual(boxes(await insertBlankPage(base, 2, 'legal'))[2], [0, 0, 612, 1008]);
  // Without a size the new page copies its left neighbour, or the page named by `like`.
  assert.deepEqual(boxes(await insertBlankPage(base, 0))[0], [0, 0, 612, 792]);
  assert.deepEqual(boxes(await insertBlankPage(base, 0, null, { like: 1 }))[0], [0, 0, 300, 400]);
  assert.deepEqual(boxes(await insertBlankPage(base, 2, null, { like: 0 }))[2], [0, 0, 612, 792]);
  await assert.rejects(() => insertBlankPage(base, 0, 'tabloid'), (e) => e.code === 'range');
  await assert.rejects(() => insertBlankPage(base, 0, [0, 100]), (e) => e.code === 'range');
});
