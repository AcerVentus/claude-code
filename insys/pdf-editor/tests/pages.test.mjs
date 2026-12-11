import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, shutdown, open, fixture, fixtures, output, writeOut, pdfText, pdfInfo, pixelAt, objs, py } from './helpers.mjs';

let s;
before(async () => { s = await launch(); });
after(async () => { await s.close(); await shutdown(); });
const app = (fn, arg) => s.page.evaluate(fn, arg);
const fresh = async (name = 'basic.pdf') => { await app(() => { if (window.insysApp.doc) window.insysApp.doc.dirty = false; }); await open(s.page, fixture(name), name); await s.page.selectOption('#zoomSelect', '1'); await s.page.waitForTimeout(150); };
const save = async (name) => writeOut(name, await output(s.page));
const idle = () => s.page.waitForFunction(() => document.getElementById('busy').hidden);
const markers = (file) => [...pdfText(file).matchAll(/UNIQUE-MARKER-(\d+)/g)].map((m) => Number(m[1]));
const confirmDialog = async () => { await s.page.waitForSelector('.dlg'); await s.page.click('.dlg button.primary'); await idle(); };
/** Does any stream in the file still hold this text? */
const holds = (file, needle) => py(`
import sys
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
found = False
for i in range(1, 400):
    try: o = r.get_object(i)
    except Exception: continue
    if hasattr(o, "get_data"):
        try:
            if sys.argv[2].encode() in o.get_data(): found = True
        except Exception: pass
print(found)`, file, needle).trim() === 'True';
const download = async (trigger) => { const [d] = await Promise.all([s.page.waitForEvent('download'), trigger()]); const p = await d.path(); return { name: d.suggestedFilename(), file: writeOut(`dl-${d.suggestedFilename()}`, readFileSync(p)) }; };
const stamp = () => app(() => {
  const a = window.insysApp;
  a.commit('test', () => {
    a.doc.objs[0].push({ id: 'box', type: 'rect', x: 50, y: 60, w: 100, h: 40, stroke: '#0000ff', fill: '#0000ff', width: 1, opacity: 1 });
    a.doc.objs[2].push({ id: 'p3', type: 'text', x: 72, y: 500, text: 'ON-PAGE-THREE', size: 14, font: 'sans', color: '#000000' });
  });
});

test('rotating a page turns it and everything added to it', async () => {
  await fresh();
  await stamp();
  await s.page.locator('#thumbs .thumb').nth(0).click();
  await s.page.click('#pane-thumbs [data-action="rotate-right"]');
  await idle();
  let o = (await objs(s.page))[0];
  assert.deepEqual([o.x, o.y, o.w, o.h].map((v) => Math.round(v * 100) / 100), [741.89, 50, 40, 100]);
  let file = await save('pages-rot.pdf');
  let info = pdfInfo(file);
  assert.equal(info.sizes[0][2], 90);
  assert.equal(info.sizes[1][2], 0, 'only the selected page turned');
  let c = pixelAt(file, 0, 750, 60, 20, 80);
  assert.ok(c[2] > 240 && c[0] < 15, `box turned with the page, got ${c}`);
  // three more quarter turns bring everything back
  for (let i = 0; i < 3; i++) { await app(() => window.insysApp.run('rotate-right')); await idle(); }
  o = (await objs(s.page))[0];
  assert.deepEqual([o.x, o.y, o.w, o.h].map((v) => Math.round(v * 100) / 100), [50, 60, 100, 40]);
  assert.equal(pdfInfo(await save('pages-rot4.pdf')).sizes[0][2], 0);
  // rotate left, then undo
  await app(() => window.insysApp.run('rotate-left')); await idle();
  assert.equal(pdfInfo(await save('pages-rotl.pdf')).sizes[0][2], 270);
  await s.page.click('[data-action="undo"]'); await idle();
  assert.equal(pdfInfo(await save('pages-rotundo.pdf')).sizes[0][2], 0);
  assert.equal((await objs(s.page))[0].x, 50);
});

test('deleting a page removes it from the file completely and keeps edits on the right pages', async () => {
  await fresh();
  await stamp();
  await s.page.locator('#thumbs .thumb').nth(1).click();
  await s.page.click('#pane-thumbs [data-action="delete-pages"]');
  await confirmDialog();
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 4);
  assert.equal((await objs(s.page, 1))[0].text, 'ON-PAGE-THREE', 'the text added to old page 3 is now on page 2');
  const file = await save('pages-deleted.pdf');
  assert.deepEqual(markers(file), [1, 3, 4, 5]);
  assert.match(pdfText(file, 1), /ON-PAGE-THREE/);
  assert.equal(holds(file, 'UNIQUE-MARKER-002'), false, 'the deleted page is not left behind inside the file');
  assert.equal(holds(file, 'UNIQUE-MARKER-003'), true);
  // undo brings the page back
  await s.page.click('[data-action="undo"]'); await idle();
  assert.deepEqual(markers(await save('pages-undeleted.pdf')), [1, 2, 3, 4, 5]);
  assert.equal((await objs(s.page, 2))[0].text, 'ON-PAGE-THREE');
});

test('all pages cannot be deleted', async () => {
  await fresh();
  await s.page.locator('#thumbs .thumb').nth(0).click();
  await s.page.locator('#thumbs .thumb').nth(4).click({ modifiers: ['Shift'] });
  assert.equal(await app(() => window.insysApp.selPages.size), 5);
  await app(() => window.insysApp.run('delete-pages'));
  await s.page.waitForSelector('.toast.error');
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 5);
});

test('pages can be moved, alone or several at once', async () => {
  await fresh();
  await stamp();
  await app(() => window.insysApp.movePages([4], 0)); await idle();
  assert.deepEqual(markers(await save('pages-moved.pdf')), [5, 1, 2, 3, 4]);
  assert.equal((await objs(s.page, 3))[0].text, 'ON-PAGE-THREE');
  assert.equal((await objs(s.page, 1))[0].id, 'box');
  await app(() => window.insysApp.movePages([0, 1], 5)); await idle();
  const file = await save('pages-moved2.pdf');
  assert.deepEqual(markers(file), [2, 3, 4, 5, 1]);
  assert.match(pdfText(file, 1), /ON-PAGE-THREE/);
  // bookmarks still point at their pages
  const dests = py(`
import sys
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
print([ (o.title, r.get_destination_page_number(o)) for o in r.outline ])`, file);
  assert.match(dests, /\('Chapter 1', 4\).*\('Chapter 2', 0\).*\('Chapter 5', 3\)/);
});

test('pages can be dragged to a new position in the sidebar', async () => {
  await fresh();
  await s.page.waitForSelector('#thumbs .thumb:nth-child(3) canvas');
  const from = s.page.locator('#thumbs .thumb').nth(2);
  const to = s.page.locator('#thumbs .thumb').nth(0);
  const tb = await to.boundingBox();
  await from.dragTo(to, { targetPosition: { x: tb.width / 2, y: 6 } });
  await idle();
  await s.page.waitForFunction(() => window.insysApp.doc.undo.length === 1, null, { timeout: 5000 });
  assert.deepEqual(markers(await save('pages-dragged.pdf')), [3, 1, 2, 4, 5]);
});

test('pages from another PDF and from pictures can be inserted, and a blank page added', async () => {
  await fresh();
  await s.page.locator('#thumbs .thumb').nth(1).click();
  const [chooser] = await Promise.all([s.page.waitForEvent('filechooser'), s.page.click('#pane-thumbs [data-action="insert-file"]')]);
  await chooser.setFiles([join(fixtures, 'mixed.pdf'), join(fixtures, 'photo.jpg'), join(fixtures, 'stamp.png')]);
  await s.page.waitForFunction(() => window.insysApp.viewer.pagesCount === 13, null, { timeout: 20000 });
  await idle();
  let file = await save('pages-inserted.pdf');
  let info = pdfInfo(file);
  assert.equal(info.pages, 13);
  const text = pdfText(file).split('\f');
  assert.match(text[1], /UNIQUE-MARKER-002/);
  assert.match(text[2], /Mixed one portrait A4/);
  assert.match(text[7], /Mixed six upside down/);
  assert.match(text[10], /UNIQUE-MARKER-003/);
  assert.deepEqual(info.sizes[8].slice(0, 2), [480, 315], 'the photo page takes the photo\'s shape');
  assert.equal(info.sizes[4][2], 90, 'rotation of inserted pages is kept');
  assert.ok(pixelAt(file, 8, 200, 150, 10, 10)[2] > 100 && pixelAt(file, 8, 200, 150, 10, 10)[0] < 250);
  // blank page after page 1
  await s.page.locator('#thumbs .thumb').nth(0).click();
  await app(() => window.insysApp.run('insert-blank')); await idle();
  file = await save('pages-blank.pdf');
  info = pdfInfo(file);
  assert.equal(info.pages, 14);
  assert.equal(pdfText(file, 1).trim(), '');
  assert.deepEqual(info.sizes[1].slice(0, 2).map(Math.round), [595, 842]);
});

test('a password-protected PDF cannot be inserted silently', async () => {
  await fresh();
  const [chooser] = await Promise.all([s.page.waitForEvent('filechooser'), s.page.click('#pane-thumbs [data-action="insert-file"]')]);
  await chooser.setFiles([join(fixtures, 'locked-user.pdf')]);
  await s.page.waitForFunction(() => [...document.querySelectorAll('.toast.error')].some((t) => /protected with a password/.test(t.textContent)));
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 5);
});

test('pages can be extracted to a new PDF, with the edits made to them', async () => {
  await fresh();
  await stamp();
  await app(() => { window.insysApp.run('extract-pages'); });
  await s.page.waitForSelector('.dlg input[name="pages"]');
  await s.page.fill('.dlg input[name="pages"]', '0-2');
  await s.page.click('.dlg button.primary');
  assert.match(await s.page.locator('.dlg .error').textContent(), /between 1 and 5/);
  await s.page.fill('.dlg input[name="pages"]', '3, 5');
  const d = await download(() => s.page.click('.dlg button.primary'));
  assert.equal(d.name, 'basic-pages-3_5.pdf');
  assert.equal(pdfInfo(d.file).pages, 2);
  assert.deepEqual(markers(d.file), [3, 5]);
  assert.match(pdfText(d.file, 0), /ON-PAGE-THREE/);
  assert.equal(holds(d.file, 'UNIQUE-MARKER-001'), false);
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 5, 'the open document is unchanged');
});

test('a document can be split into several files', async () => {
  await fresh();
  await app(() => { window.insysApp.run('split'); });
  await s.page.fill('.dlg input[name="size"]', '2');
  const got = [];
  s.page.on('download', async (d) => { got.push({ name: d.suggestedFilename(), file: writeOut(`dl-${d.suggestedFilename()}`, readFileSync(await d.path())) }); });
  await s.page.click('.dlg button.primary');
  await s.page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /Saved 3 files/.test(t.textContent)));
  await s.page.waitForTimeout(500);
  got.sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(got.map((g) => g.name), ['basic-part1.pdf', 'basic-part2.pdf', 'basic-part3.pdf']);
  assert.deepEqual(got.map((g) => markers(g.file)), [[1, 2], [3, 4], [5]]);
});

test('a range of pages can be deleted in one go, and undone', async () => {
  await fresh();
  await stamp();
  await app(() => { window.insysApp.run('delete-range'); });
  await s.page.waitForSelector('.dlg input[name="pages"]');
  assert.equal(await s.page.inputValue('.dlg input[name="pages"]'), '1', 'it starts from the page on screen');
  // not a page of this document
  await s.page.fill('.dlg input[name="pages"]', '2-9');
  await s.page.click('.dlg button.primary');
  assert.match(await s.page.locator('.dlg .error').textContent(), /between 1 and 5/);
  // every page: refused, a document needs one
  await s.page.fill('.dlg input[name="pages"]', '1-5');
  await s.page.click('.dlg button.primary');
  assert.match(await s.page.locator('.dlg .error').textContent(), /at least one page/);
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 5);
  // a range and a single page, typed loosely
  await s.page.fill('.dlg input[name="pages"]', '1 - 2, 4');
  await s.page.click('.dlg button.primary');
  await idle();
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 2);
  await s.page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /Deleted 3 pages \(1-2, 4\)/.test(t.textContent)));
  assert.equal((await objs(s.page, 0))[0].text, 'ON-PAGE-THREE', 'the text added to old page 3 is now on page 1');
  const file = await save('pages-range-deleted.pdf');
  assert.deepEqual(markers(file), [3, 5]);
  for (const gone of ['UNIQUE-MARKER-001', 'UNIQUE-MARKER-002', 'UNIQUE-MARKER-004']) assert.equal(holds(file, gone), false, `${gone} is not left behind inside the file`);
  // one undo brings all three back
  await s.page.click('[data-action="undo"]'); await idle();
  assert.deepEqual(markers(await save('pages-range-undeleted.pdf')), [1, 2, 3, 4, 5]);
});

test('the Pages menu offers the page on screen and a range, for deleting and for extracting', async () => {
  await fresh();
  await s.page.click('[data-menu="pagesMenu"]');
  const labels = await s.page.locator('#menus .menu button').allTextContents();
  for (const want of ['Delete page', 'Delete a range of pages…', 'Extract page to a new PDF…', 'Extract a range of pages…', 'Split the document…']) assert.ok(labels.includes(want), `${want} in ${JSON.stringify(labels)}`);
  // "Extract page" saves the page on screen straight away, with no questions
  await app(() => { window.insysApp.viewer.currentPageNumber = 4; });
  const d = await download(() => s.page.click('#menus .menu button[data-id="extract-selected"]'));
  assert.equal(d.name, 'basic-pages-4.pdf');
  assert.deepEqual(markers(d.file), [4]);
  // with pages picked in the thumbnails it is those pages
  await s.page.locator('#thumbs .thumb').nth(1).click();
  await s.page.locator('#thumbs .thumb').nth(2).click({ modifiers: ['Shift'] });
  await s.page.click('[data-menu="pagesMenu"]');
  assert.ok((await s.page.locator('#menus .menu button').allTextContents()).includes('Extract 2 pages to a new PDF…'));
  const d2 = await download(() => s.page.click('#menus .menu button[data-id="extract-selected"]'));
  assert.equal(d2.name, 'basic-pages-2-3.pdf');
  assert.deepEqual(markers(d2.file), [2, 3]);
  // and the range dialog starts from them
  await s.page.click('[data-menu="pagesMenu"]');
  await s.page.click('#menus .menu button[data-id="extract-pages"]');
  await s.page.waitForSelector('.dlg input[name="pages"]');
  assert.equal(await s.page.inputValue('.dlg input[name="pages"]'), '2-3');
  await s.page.fill('.dlg input[name="pages"]', '4-');
  const d3 = await download(() => s.page.click('.dlg button.primary'));
  assert.equal(d3.name, 'basic-pages-4-5.pdf');
  assert.deepEqual(markers(d3.file), [4, 5]);
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 5, 'the open document is unchanged');
});

test('a document can be split at page ranges, one file for each range', async () => {
  await fresh();
  await stamp();
  await app(() => { window.insysApp.run('split'); });
  await s.page.waitForSelector('.dlg input[name="size"]');
  // the range box is on view only once "at the page ranges I give" is chosen
  assert.equal(await s.page.locator('.dlg input[name="ranges"]').isVisible(), false);
  await s.page.check('.dlg input[name="mode"][value="ranges"]');
  assert.equal(await s.page.locator('.dlg input[name="ranges"]').isVisible(), true);
  assert.equal(await s.page.locator('.dlg input[name="size"]').isVisible(), false);
  assert.equal(await s.page.inputValue('.dlg input[name="ranges"]'), '1-3, 4-5');
  await s.page.fill('.dlg input[name="ranges"]', '1-2, 7');
  await s.page.click('.dlg button.primary');
  assert.match(await s.page.locator('.dlg .error').textContent(), /between 1 and 5/);
  await s.page.fill('.dlg input[name="ranges"]', '1-2, 3, 4-');
  const got = [];
  const onDownload = async (d) => { got.push({ name: d.suggestedFilename(), file: writeOut(`dl-${d.suggestedFilename()}`, readFileSync(await d.path())) }); };
  s.page.on('download', onDownload);
  await s.page.click('.dlg button.primary');
  await s.page.waitForFunction(() => [...document.querySelectorAll('.toast')].some((t) => /Saved 3 files/.test(t.textContent)));
  await s.page.waitForTimeout(500);
  s.page.off('download', onDownload);
  got.sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(got.map((g) => g.name), ['basic-pages-1-2.pdf', 'basic-pages-3.pdf', 'basic-pages-4-5.pdf']);
  assert.deepEqual(got.map((g) => markers(g.file)), [[1, 2], [3], [4, 5]]);
  assert.match(pdfText(got[1].file, 0), /ON-PAGE-THREE/, 'edits go with their page');
  assert.equal(holds(got[1].file, 'UNIQUE-MARKER-001'), false, 'a file holds only its own pages');
  assert.equal(await app(() => window.insysApp.viewer.pagesCount), 5, 'the open document is unchanged');
});

test('page ranges are understood however they are typed, and bad ones are refused', async () => {
  const r = await app(async () => {
    const ops = await import('./js/pdfops.js');
    const R = (t, n = 10) => ops.parseRanges(t, n), G = (t, n = 10) => ops.parseGroups(t, n);
    return {
      plain: R('1-3, 5'), spaced: R('1 - 3 ,5'), dash: R('1–3; 5'), words: R('1 to 3, 5'), open: R('8-'), upTo: R('-2'), twice: R('2, 2, 1-2'),
      bad: [R(''), R('0'), R('11'), R('5-3'), R('a'), R('1-2-3'), R('-')],
      groups: G('1-3, 4-10'), overlap: G('1-2, 2-3'), order: G('5, 1'), badGroups: [G(''), G('1-3, 12'), G('x')],
      back: ops.formatRanges([0, 1, 2, 4, 7, 8]),
    };
  });
  for (const k of ['plain', 'spaced', 'dash', 'words']) assert.deepEqual(r[k], [0, 1, 2, 4], k);
  assert.deepEqual(r.open, [7, 8, 9]);
  assert.deepEqual(r.upTo, [0, 1]);
  assert.deepEqual(r.twice, [0, 1]);
  assert.deepEqual(r.bad, [null, null, null, null, null, null, null]);
  assert.deepEqual(r.groups, [[0, 1, 2], [3, 4, 5, 6, 7, 8, 9]]);
  assert.deepEqual(r.overlap, [[0, 1], [1, 2]]);
  assert.deepEqual(r.order, [[4], [0]]);
  assert.deepEqual(r.badGroups, [null, null, null]);
  assert.equal(r.back, '1-3, 5, 8-9');
});

test('no unexpected errors were logged', () => { assert.deepEqual(s.errors.filter((e) => !/protected with a password/.test(e)), []); });
