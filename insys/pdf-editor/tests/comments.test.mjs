import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, shutdown, open, fixture, output, baseBytes, writeOut, pdfInfo, pixelAt, drag, clickAt, objs, py } from './helpers.mjs';

let s;
before(async () => { s = await launch(); });
after(async () => { await s.close(); await shutdown(); });
const app = (fn, arg) => s.page.evaluate(fn, arg);
const tool = (name) => s.page.click(`#toolbar [data-tool="${name}"]`);
const fresh = async (name = 'basic.pdf', buf = null) => { await app(() => { if (window.insysApp.doc) window.insysApp.doc.dirty = false; }); await open(s.page, buf || fixture(name), name); await s.page.selectOption('#zoomSelect', '1'); await s.page.waitForTimeout(200); };
const save = async (name) => writeOut(name, await output(s.page));
const annots = (file) => JSON.parse(py(`
import sys, json
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
out = []
for i, p in enumerate(r.pages):
    for a in (p.get("/Annots") or []):
        a = a.get_object()
        out.append({"page": i, "type": str(a.get("/Subtype")), "contents": str(a.get("/Contents", "")), "author": str(a.get("/T", "")),
                    "quads": [float(x) for x in a.get("/QuadPoints", [])], "rect": [float(x) for x in a["/Rect"]], "ap": "/AP" in a, "color": [float(x) for x in a.get("/C", [])]})
print(json.dumps(out))`, file));

test('selecting text and choosing Highlight writes a real PDF highlight', async () => {
  await fresh();
  await drag(s.page, 1, 74, 117, 300, 117);
  await s.page.waitForSelector('#selbar:not([hidden])');
  await s.page.click('#selbar [data-mark="highlight"]');
  const list = await objs(s.page);
  assert.equal(list.length, 1);
  assert.equal(list[0].type, 'highlight');
  assert.match(list[0].quote, /^Line 1 of page 1/);
  assert.equal(list[0].rects.length, 1);
  const file = await save('comment-highlight.pdf');
  const a = annots(file);
  assert.equal(a.length, 1);
  assert.equal(a[0].type, '/Highlight');
  assert.equal(a[0].ap, true);
  assert.equal(a[0].quads.length, 8);
  // the quad sits on line 1 (baseline at y=720 in PDF units) and starts at the left margin
  const ys = a[0].quads.filter((_, i) => i % 2 === 1), xs = a[0].quads.filter((_, i) => i % 2 === 0);
  assert.ok(Math.min(...ys) > 712 && Math.max(...ys) < 736, `quad y ${ys}`);
  assert.ok(Math.abs(Math.min(...xs) - 72) < 4 && Math.max(...xs) > 280, `quad x ${xs}`);
  const c = pixelAt(file, 0, 480, 117, 3, 3); // not highlighted
  const hgl = pixelAt(file, 0, 68 + 4, 110, 2, 2); // inside the highlight, between glyphs
  assert.ok(c[2] > 240, `plain paper outside, got ${c}`);
  assert.ok(hgl[0] > 200 && hgl[1] > 180 && hgl[2] < 170, `yellow inside, got ${hgl}`);
  // the words are still readable under the highlight
  const dark = pixelAt(file, 0, 74, 113, 60, 9);
  assert.ok(dark[0] < 235, `text shows through, got ${dark}`);
});

test('Highlight, Underline and Strike tools mark text as soon as it is selected, across lines', async () => {
  await fresh();
  await tool('highlight');
  await drag(s.page, 1, 74, 135, 200, 171); // lines 2 to 4
  await tool('underline');
  await drag(s.page, 1, 74, 189, 250, 189);
  await tool('strikeout');
  await drag(s.page, 1, 74, 207, 250, 207);
  await s.page.waitForFunction(() => window.insysApp.doc.objs[0].length === 3);
  const list = await objs(s.page);
  assert.deepEqual(list.map((o) => o.type), ['highlight', 'underline', 'strikeout']);
  assert.equal(list[0].rects.length, 3, 'one rectangle per line');
  const file = await save('comment-marks.pdf');
  const a = annots(file);
  assert.deepEqual(a.map((x) => x.type), ['/Highlight', '/Underline', '/StrikeOut']);
  assert.equal(a[0].quads.length, 24);
  const under = pixelAt(file, 0, 150, 194.3, 20, 1.2);
  assert.ok(under[1] > under[0] + 30, `green underline below line 5, got ${under}`);
});

test('a note can be added, shows in the Comments list, and can be edited and deleted there', async () => {
  await fresh();
  await tool('note');
  await clickAt(s.page, 1, 450, 300);
  await s.page.waitForSelector('.dlg textarea');
  await s.page.fill('.dlg textarea', 'Please check this figure — नमस्ते');
  await s.page.fill('.dlg input[name="author"]', 'Manu');
  await s.page.click('.dlg button.primary');
  let list = await objs(s.page);
  assert.equal(list[0].type, 'note');
  assert.equal(list[0].author, 'Manu');
  await s.page.click('.tab[data-tab="comments"]');
  assert.equal(await s.page.locator('#comments .cm').count(), 1);
  assert.match(await s.page.locator('#comments .cm').first().textContent(), /Note · page 1 · Manu/);
  let file = await save('comment-note.pdf');
  let a = annots(file);
  assert.equal(a[0].type, '/Text');
  assert.equal(a[0].contents, 'Please check this figure — नमस्ते');
  assert.equal(a[0].author, 'Manu');
  assert.ok(Math.abs(a[0].rect[0] - 440) < 1 && Math.abs(a[0].rect[3] - (841.89 - 290)) < 1, `note rect ${a[0].rect}`);
  // edit from the list
  await s.page.click('#comments .cm .acts button:has-text("Edit")');
  await s.page.fill('.dlg textarea', 'Changed my mind');
  await s.page.click('.dlg button.primary');
  assert.equal((await objs(s.page))[0].note, 'Changed my mind');
  // delete from the list, then undo
  await s.page.click('#comments .cm .acts button:has-text("Delete")');
  assert.equal((await objs(s.page)).length, 0);
  assert.match(await s.page.locator('#comments').textContent(), /No comments yet/);
  await s.page.click('[data-action="undo"]');
  assert.equal((await objs(s.page)).length, 1);
  await s.page.click('.tab[data-tab="thumbs"]');
});

test('comments saved here can be edited again after reopening, without being duplicated', async () => {
  await fresh();
  await drag(s.page, 1, 74, 117, 300, 117);
  await s.page.click('#selbar [data-mark="highlight"]');
  await s.page.dblclick('.objLayer .obj.markup');
  await s.page.waitForSelector('.dlg textarea');
  await s.page.fill('.dlg textarea', 'first pass');
  await s.page.click('.dlg button.primary');
  await tool('note');
  await clickAt(s.page, 1, 450, 300);
  await s.page.fill('.dlg textarea', 'a note');
  await s.page.click('.dlg button.primary');
  const before = await objs(s.page);
  const first = await output(s.page);
  await fresh('reopened.pdf', first);
  await s.page.waitForFunction(() => window.insysApp.doc.objs[0].length === 2, null, { timeout: 10000 });
  const again = await objs(s.page);
  assert.deepEqual(again.map((o) => [o.type, o.note]).sort(), [['highlight', 'first pass'], ['note', 'a note']]);
  const hl = again.find((o) => o.type === 'highlight'), hl0 = before.find((o) => o.type === 'highlight');
  for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(hl.rects[0][k] - hl0.rects[0][k]) < 0.6, `highlight ${k} survives: ${hl.rects[0][k]} vs ${hl0.rects[0][k]}`);
  const nt = again.find((o) => o.type === 'note'), nt0 = before.find((o) => o.type === 'note');
  assert.ok(Math.abs(nt.x - nt0.x) < 0.6 && Math.abs(nt.y - nt0.y) < 0.6);
  assert.equal(await app(() => window.insysApp.doc.dirty), false, 'opening a file does not mark it changed');
  // the comments now live in the editable layer, not in the page underneath
  const base = writeOut('comment-base.pdf', await baseBytes(s.page));
  assert.equal(annots(base).length, 0);
  const file = await save('comment-roundtrip.pdf');
  assert.equal(annots(file).length, 2, 'still two comments, not four');
  // delete one and save: it is really gone
  await tool('select');
  await s.page.click('.objLayer .obj.markup');
  await s.page.keyboard.press('Delete');
  assert.deepEqual(annots(await save('comment-roundtrip2.pdf')).map((x) => x.type), ['/Text']);
});

test('comments made in other programs are taken over for editing with their text and author', async () => {
  await fresh('annotated.pdf');
  await s.page.waitForFunction(() => window.insysApp.doc.objs[0].length === 3, null, { timeout: 10000 });
  const list = await objs(s.page);
  assert.deepEqual(list.map((o) => [o.type, o.note, o.author]), [['highlight', 'Check this claim', 'Asha'], ['underline', '', 'Asha'], ['note', 'A sticky note from elsewhere', 'Ben']]);
  const r = list[0].rects[0];
  assert.ok(Math.abs(r.x - 72) < 0.5 && Math.abs(r.y - (841.89 - 732)) < 0.5 && Math.abs(r.w - 228) < 0.5 && Math.abs(r.h - 16) < 0.5, JSON.stringify(r));
  assert.equal(list[0].color, '#ffe633');
  const file = await save('comment-foreign.pdf');
  const a = annots(file);
  assert.deepEqual(a.map((x) => [x.type, x.contents, x.author]), [['/Highlight', 'Check this claim', 'Asha'], ['/Underline', '', 'Asha'], ['/Text', 'A sticky note from elsewhere', 'Ben']]);
  assert.deepEqual(a[0].quads.map((v) => Math.round(v)), [72, 732, 300, 732, 72, 716, 300, 716]);
  assert.equal(pdfInfo(file).pages, 2);
});

test('comments on a rotated page land on the text', async () => {
  await fresh('mixed.pdf');
  await app(() => window.insysApp.viewer.currentPageNumber = 3);
  await s.page.waitForSelector('.page[data-page-number="3"] .textLayer span');
  const box = await app(() => {
    const span = [...document.querySelectorAll('.page[data-page-number="3"] .textLayer span')].find((e) => e.textContent.includes('rotated ninety'));
    const r = span.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  // on this page the text runs down the screen
  await s.page.mouse.move(box.x + box.w / 2, box.y + 2);
  await s.page.mouse.down();
  await s.page.mouse.move(box.x + box.w / 2, box.y + box.h - 2, { steps: 6 });
  await s.page.mouse.up();
  await s.page.click('#selbar [data-mark="highlight"]');
  const o = (await objs(s.page, 2))[0];
  assert.match(o.quote, /Mixed three rotated ninety/);
  const file = await save('comment-rotated.pdf');
  const hgl = pixelAt(file, 2, o.rects[0].x + 1.2, o.rects[0].y + 1.2, 1, 1);
  assert.ok(hgl[0] > 200 && hgl[1] > 180 && hgl[2] < 170, `highlight drawn over the rotated text, got ${hgl}`);
  assert.ok(pixelAt(file, 2, o.rects[0].x + o.rects[0].w + 30, o.rects[0].y + 4, 4, 4)[2] > 240);
});

test('no errors were logged', () => { assert.deepEqual(s.errors, []); });
