import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, shutdown, open, fixture, output, writeOut, pdfText, pdfInfo, pixelAt, drag, clickAt, pagePoint, objs, py } from './helpers.mjs';

let s;
before(async () => { s = await launch(); });
after(async () => { await s.close(); await shutdown(); });
const app = (fn, arg) => s.page.evaluate(fn, arg);
const tool = (name) => s.page.click(`#toolbar [data-tool="${name}"]`);
const fresh = async (name = 'basic.pdf') => { await app(() => { if (window.insysApp.doc) window.insysApp.doc.dirty = false; }); await open(s.page, fixture(name), name); await s.page.selectOption('#zoomSelect', '1'); await s.page.waitForTimeout(150); };
const save = async (name) => writeOut(name, await output(s.page));
const isRed = (c) => c[0] > 170 && c[1] < 110 && c[2] < 110;
const isWhite = (c) => c[0] > 245 && c[1] > 245 && c[2] > 245;

test('text typed with the Text tool is saved as real, searchable text in the right place', async () => {
  await fresh();
  await tool('text');
  await clickAt(s.page, 1, 100, 500);
  await s.page.waitForSelector('textarea.textEditor');
  await s.page.keyboard.type('Hello InSys 123');
  await s.page.keyboard.press('Enter');
  await s.page.keyboard.type('second line');
  await s.page.keyboard.press('Escape');
  const list = await objs(s.page);
  assert.equal(list.length, 1);
  assert.equal(list[0].text, 'Hello InSys 123\nsecond line');
  assert.equal(await app(() => window.insysApp.tool), 'select');
  assert.match(await s.page.title(), /•/);
  const file = await save('edit-text.pdf');
  const text = pdfText(file, 0);
  assert.match(text, /Hello InSys 123/);
  assert.match(text, /second line/);
  assert.match(text, /Page 1 heading/);
  // ink where the text was typed, checked with a different PDF renderer (pdfium)
  const c = pixelAt(file, 0, list[0].x, list[0].y + 2, 80, 10);
  assert.ok(c[0] < 250, `expected dark pixels where the text is, got ${c}`);
  assert.ok(isWhite(pixelAt(file, 0, 100, 560, 80, 10)));
});

test('text options: size, bold, colour and font are applied', async () => {
  await tool('select');
  const o = (await objs(s.page))[0];
  const p = await pagePoint(s.page, 1, o.x + 5, o.y + 5);
  await s.page.mouse.click(p.x, p.y);
  assert.equal(await app(() => window.insysApp.sel && window.insysApp.sel.id), o.id);
  await s.page.selectOption('#propSize', '24');
  await s.page.click('#propBold');
  await s.page.click('#propFont'); await s.page.click('.fontmenu [data-font="serif"]');
  await s.page.evaluate(() => { const el = document.getElementById('propColor'); el.value = '#0000ff'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  const n = (await objs(s.page))[0];
  assert.deepEqual([n.size, n.bold, n.font, n.color], [24, true, 'serif', '#0000ff']);
  const file = await save('edit-text-props.pdf');
  const fonts = py(`
import sys
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
print(sorted(str(f.get_object()["/BaseFont"]) for f in r.pages[0]["/Resources"]["/Font"].values()))`, file);
  assert.match(fonts, /Times-Bold/);
  const c = pixelAt(file, 0, n.x, n.y + 4, 120, 18);
  assert.ok(c[2] > c[0] + 5, `expected blue ink, got ${c}`);
});

test('shapes: box, ellipse, line, arrow and freehand drawing', async () => {
  await fresh();
  await tool('rect'); await drag(s.page, 1, 100, 450, 200, 500);
  await tool('ellipse'); await drag(s.page, 1, 250, 450, 350, 500);
  await tool('line'); await drag(s.page, 1, 100, 550, 200, 550);
  await tool('arrow'); await drag(s.page, 1, 250, 550, 350, 550);
  await tool('ink'); await drag(s.page, 1, 100, 620, 300, 620, 20);
  const list = await objs(s.page);
  assert.deepEqual(list.map((o) => o.type), ['rect', 'ellipse', 'line', 'arrow', 'ink']);
  const file = await save('edit-shapes.pdf');
  assert.ok(isRed(pixelAt(file, 0, 99.5, 470, 1, 6)), 'left edge of the box');
  assert.ok(isWhite(pixelAt(file, 0, 150, 475, 4, 4)), 'box is not filled');
  assert.ok(isRed(pixelAt(file, 0, 249.5, 474, 1, 2)), 'left edge of the ellipse');
  assert.ok(isRed(pixelAt(file, 0, 150, 549.5, 4, 1)), 'line');
  assert.ok(isRed(pixelAt(file, 0, 280, 549.5, 4, 1)), 'arrow shaft');
  assert.ok(isRed(pixelAt(file, 0, 344, 549.5, 2, 1)), 'arrow head');
  const ink = pixelAt(file, 0, 200, 619.5, 4, 1);
  assert.ok(ink[2] > 150 && ink[0] < 100, `freehand line is blue, got ${ink}`);
  assert.equal(pdfInfo(file).pages, 5);
});

test('an object can be selected, filled, moved, resized, nudged, copied and deleted, with undo and redo', async () => {
  await tool('select');
  const box = (await objs(s.page))[0];
  let p = await pagePoint(s.page, 1, box.x, box.y + 20);
  await s.page.mouse.click(p.x, p.y);
  assert.equal(await app(() => window.insysApp.sel.id), box.id);
  await s.page.check('#propFillOn');
  await s.page.evaluate(() => { const el = document.getElementById('propFill'); el.value = '#00aa00'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  assert.equal((await objs(s.page))[0].fill, '#00aa00');
  // move by dragging its middle (now filled)
  await drag(s.page, 1, box.x + 50, box.y + 25, box.x + 110, box.y + 55);
  let now = (await objs(s.page))[0];
  assert.ok(Math.abs(now.x - (box.x + 60)) < 1 && Math.abs(now.y - (box.y + 30)) < 1, `moved to ${now.x},${now.y}`);
  await s.page.click('[data-action="undo"]');
  now = (await objs(s.page))[0];
  assert.ok(Math.abs(now.x - box.x) < 0.01, 'undo puts it back');
  await s.page.click('[data-action="redo"]');
  now = (await objs(s.page))[0];
  assert.ok(Math.abs(now.x - (box.x + 60)) < 1, 'redo moves it again');
  // resize with the bottom-right handle
  p = await pagePoint(s.page, 1, now.x + 5, now.y + 5);
  await s.page.mouse.click(p.x, p.y);
  await drag(s.page, 1, now.x + now.w, now.y + now.h, now.x + now.w + 40, now.y + now.h + 20);
  const big = (await objs(s.page))[0];
  assert.ok(Math.abs(big.w - (now.w + 40)) < 1 && Math.abs(big.h - (now.h + 20)) < 1, `resized to ${big.w}x${big.h}`);
  await s.page.keyboard.press('ArrowRight');
  assert.ok(Math.abs((await objs(s.page))[0].x - (big.x + 1)) < 0.01);
  const file = await save('edit-moved.pdf');
  const c = pixelAt(file, 0, big.x + 40, big.y + 30, 6, 6);
  assert.ok(c[1] > 140 && c[0] < 60, `box is filled green, got ${c}`);
  // copy and paste
  await s.page.keyboard.press('Control+c');
  await s.page.keyboard.press('Control+v');
  assert.equal((await objs(s.page)).length, 6);
  await s.page.keyboard.press('Delete');
  assert.equal((await objs(s.page)).length, 5);
  await s.page.keyboard.press('Escape');
  assert.equal(await app(() => window.insysApp.sel), null);
});

test('whiteout hides what is under it', async () => {
  await fresh();
  await tool('whiteout');
  await drag(s.page, 1, 60, 55, 420, 95);
  const file = await save('edit-whiteout.pdf');
  assert.ok(isWhite(pixelAt(file, 0, 72, 60, 300, 30)), 'heading is covered');
  assert.ok(!isWhite(pixelAt(fixture('basic.pdf') && `${process.cwd()}/tests/fixtures/basic.pdf`, 0, 72, 60, 300, 30)), 'heading was there before');
});

test('redact removes the content from the file, not just from view', async () => {
  await fresh();
  await tool('redact');
  await drag(s.page, 1, 60, 110, 540, 128);
  assert.equal((await objs(s.page))[0].type, 'redact');
  const file = await save('edit-redact.pdf');
  const page1 = pdfText(file, 0);
  assert.doesNotMatch(page1, /Line 1 of page 1/);
  assert.equal(page1.trim(), '', 'the redacted page holds no text at all');
  assert.match(pdfText(file, 1), /Line 1 of page 2/, 'other pages are untouched');
  const black = pixelAt(file, 0, 200, 115, 100, 8);
  assert.ok(black[0] < 20 && black[1] < 20 && black[2] < 20, `black box drawn, got ${black}`);
  // nothing of the page's text is left anywhere in the file
  const leak = py(`
import sys
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
found = False
for i in range(1, len(r.xref[0]) + 50):
    try:
        o = r.get_object(i)
    except Exception:
        continue
    if hasattr(o, "get_data"):
        try:
            if b"Line 1 of page 1" in o.get_data(): found = True
        except Exception:
            pass
print(found)`, file).trim();
  assert.equal(leak, 'False');
  assert.equal(pdfInfo(file).pages, 5);
});

test('redaction can be any colour, and still removes what is under it', async () => {
  await fresh();
  await tool('redact');
  assert.equal(await s.page.locator('#propSwatches').isVisible(), true, 'quick colours are offered');
  await s.page.click('#propSwatches [data-color="#d32f2f"]');
  await drag(s.page, 1, 60, 110, 540, 128);
  await s.page.evaluate(() => { const el = document.getElementById('propColor'); el.value = '#1a9c3c'; el.dispatchEvent(new Event('change', { bubbles: true })); });
  await drag(s.page, 1, 60, 134, 540, 152);
  assert.deepEqual((await objs(s.page)).map((o) => [o.type, o.fill]), [['redact', '#d32f2f'], ['redact', '#1a9c3c']]);
  const file = await save('edit-redact-colour.pdf');
  const page1 = pdfText(file, 0);
  assert.equal(page1.trim(), '', 'the redacted page holds no text at all');
  assert.ok(isRed(pixelAt(file, 0, 200, 115, 100, 8)), 'first box is red');
  const green = pixelAt(file, 0, 200, 139, 100, 8);
  assert.ok(green[1] > 130 && green[0] < 70 && green[2] < 100, `second box is green, got ${green}`);
  // back to black for whoever redacts next
  await tool('redact');
  await s.page.click('#propSwatches [data-color="#000000"]');
  assert.equal(await s.page.locator('#propSwatches .on').getAttribute('data-color'), '#000000');
});

test('a picture can be placed on the page', async () => {
  await fresh();
  await app(async (b64) => { await window.insysApp.addImageBytes(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); }, fixture('photo.jpg').toString('base64'));
  await clickAt(s.page, 1, 300, 600);
  const list = await objs(s.page);
  assert.equal(list[0].type, 'image');
  assert.ok(Math.abs(list[0].w / list[0].h - 640 / 420) < 0.01, 'keeps its proportions');
  const file = await save('edit-image.pdf');
  const c = pixelAt(file, 0, 300, 600, 10, 10);
  assert.ok(!isWhite(c) && c[2] > 100, `photo pixels, got ${c}`);
  // transparent PNG
  await app(async (b64) => { await window.insysApp.addImageBytes(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); }, fixture('stamp.png').toString('base64'));
  await clickAt(s.page, 1, 150, 430);
  assert.equal((await objs(s.page)).length, 2);
  await save('edit-image2.pdf');
});

test('existing text can be changed in place', async () => {
  await fresh();
  await tool('edittext');
  await clickAt(s.page, 1, 110, 359);
  await s.page.waitForSelector('textarea.textEditor');
  assert.equal(await s.page.inputValue('textarea.textEditor'), 'UNIQUE-MARKER-001');
  await s.page.keyboard.press('Control+a');
  await s.page.keyboard.type('CHANGED-MARKER-XYZ');
  await s.page.keyboard.press('Escape');
  const o = (await objs(s.page))[0];
  assert.equal(o.text, 'CHANGED-MARKER-XYZ');
  assert.equal(o.font, 'mono');
  assert.ok(Math.abs(o.size - 11) < 0.2, `size ${o.size}`);
  assert.equal(o.cover.color, '#ffffff');
  const file = await save('edit-existing.pdf');
  assert.match(pdfText(file, 0), /CHANGED-MARKER-XYZ/);
  // the new text sits on the old baseline: compare ink rows with the original
  const rows = (f) => py(`
import sys, json
import pypdfium2 as pdfium
img = pdfium.PdfDocument(sys.argv[1])[0].render(scale=2).to_pil().convert("L")
box = img.crop((144, 2 * 345, 144 + 110, 2 * 372))
w, h = box.size
px = box.load()
rows = [y for y in range(h) if any(px[x, y] < 128 for x in range(w))]
print(json.dumps([rows[0], rows[-1]]))`, f);
  const a = JSON.parse(rows(`${process.cwd()}/tests/fixtures/basic.pdf`)), b = JSON.parse(rows(file));
  // tops of the capitals line up; the old text had a Q whose tail hangs 3 rows below the baseline
  assert.ok(Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - 3 - b[1]) <= 1, `ink rows before ${a} and after ${b}`);
  // clicking without changing anything adds nothing
  await tool('edittext');
  await clickAt(s.page, 1, 110, 125);
  await s.page.waitForSelector('textarea.textEditor');
  await s.page.keyboard.press('Escape');
  assert.equal((await objs(s.page)).length, 1);
});

test('text in other scripts is kept, drawn as a picture', async () => {
  await fresh();
  await tool('text');
  await clickAt(s.page, 1, 100, 500);
  await s.page.waitForSelector('textarea.textEditor', { timeout: 3000 }).catch(async (e) => { await s.page.screenshot({ path: 'tests/out/fail9.png' }); console.log('STATE', await app(() => [window.insysApp.tool, document.activeElement.tagName, document.getElementById('dialogs').innerHTML.slice(0, 200), document.getElementById('busy').hidden, JSON.stringify(window.insysApp.doc.objs[0])])); throw e; });
  await s.page.keyboard.insertText('नमस्ते 你好 Ω');
  await s.page.keyboard.press('Escape');
  assert.equal((await objs(s.page))[0].text, 'नमस्ते 你好 Ω');
  const file = await save('edit-unicode.pdf');
  const o = (await objs(s.page))[0];
  assert.ok(pixelAt(file, 0, o.x, o.y, 60, 14)[0] < 252);
});

test('edits land in the right place on rotated, landscape and cropped pages', async () => {
  await fresh('mixed.pdf');
  const sizes = await app(async () => {
    const a = window.insysApp, out = [];
    for (let i = 0; i < a.doc.pdf.numPages; i++) { const vp = (await a.doc.pdf.getPage(i + 1)).getViewport({ scale: 1 }); out.push([vp.width, vp.height]); }
    a.commit('test', () => {
      for (let i = 0; i < a.doc.objs.length; i++) {
        a.doc.objs[i].push({ id: `r${i}`, type: 'rect', x: 50, y: 60, w: 100, h: 40, stroke: '#0000ff', fill: '#0000ff', width: 1, opacity: 1 });
        a.doc.objs[i].push({ id: `t${i}`, type: 'text', x: 200, y: 60, text: `STAMP${i}`, size: 14, font: 'sans', bold: false, italic: false, color: '#000000' });
      }
    });
    return out;
  });
  const file = await save('edit-mixed.pdf');
  for (let i = 0; i < 6; i++) {
    const c = pixelAt(file, i, 60, 70, 80, 20);
    assert.ok(c[2] > 240 && c[0] < 15, `page ${i + 1}: blue box at the same spot as on screen, got ${c}`);
    assert.ok(isWhite(pixelAt(file, i, 30, 70, 10, 20)) , `page ${i + 1}: nothing left of the box`);
    assert.match(pdfText(file, i), new RegExp(`STAMP${i}`));
  }
  // text must be upright on screen: wider than tall once rendered
  const shape = py(`
import sys, json
import pypdfium2 as pdfium
pdf = pdfium.PdfDocument(sys.argv[1])
out = []
for i in range(len(pdf)):
    img = pdf[i].render(scale=2).to_pil().convert("L").crop((390, 110, 560, 170))
    px = img.load(); w, h = img.size
    xs = [x for x in range(w) for y in range(h) if px[x, y] < 100]; ys = [y for x in range(w) for y in range(h) if px[x, y] < 100]
    out.append([max(xs) - min(xs), max(ys) - min(ys)] if xs else None)
print(json.dumps(out))`, file);
  for (const [i, wh] of JSON.parse(shape).entries()) assert.ok(wh && wh[0] > wh[1] * 3, `page ${i + 1}: text reads left to right, got ${wh}`);
  assert.equal(sizes.length, 6);
});

test('no errors were logged', () => { assert.deepEqual(s.errors, []); });
