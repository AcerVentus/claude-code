// The Text tool's fonts: the list, the fonts that ship with the app, the fonts on this machine,
// and what ends up inside the saved PDF (checked with pypdf and pdfium, not with the app).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, shutdown, open, fixture, output, writeOut, pdfText, pdfFonts, pixelAt, clickAt, objs } from './helpers.mjs';

let s;
before(async () => { s = await launch(); });
after(async () => { await s.close(); await shutdown(); });
const app = (fn, arg) => s.page.evaluate(fn, arg);
const fresh = async () => { await app(() => { if (window.insysApp.doc) window.insysApp.doc.dirty = false; }); await open(s.page, fixture('basic.pdf'), 'basic.pdf'); await s.page.selectOption('#zoomSelect', '1'); await s.page.waitForTimeout(150); };
const save = async (name) => writeOut(name, await output(s.page));
const isWhite = (c) => c[0] > 250 && c[1] > 250 && c[2] > 250;
const pickFont = async (search, id) => {
  await s.page.click('#toolbar [data-tool="text"]');
  await s.page.click('#propFont');
  await s.page.fill('.fontmenu input[type="search"]', search);
  await s.page.click(`.fontmenu [data-font="${id}"]`);
};
const typeAt = async (y, text) => {
  await s.page.click('#toolbar [data-tool="text"]');
  await clickAt(s.page, 1, 80, y);
  await s.page.waitForSelector('textarea.textEditor');
  await s.page.keyboard.type(text);
  await s.page.keyboard.press('Escape');
  await s.page.waitForFunction(() => !document.querySelector('textarea.textEditor'));
};
/** The text object's box holds ink in the saved file, and the strip just above it is clean. */
const inkWhereTyped = async (file, o) => {
  const box = await app((id) => { const el = document.querySelector(`.objLayer [data-id="${id}"] rect:not([fill="#ffffff"])`); return el ? ['x', 'y', 'width', 'height'].map((k) => Number(el.getAttribute(k))) : null; }, o.id);
  assert.ok(box, 'the text is on screen');
  const [x, y, w, h] = box;
  const ink = pixelAt(file, 0, x, y, w, h);
  assert.ok(ink[0] < 252, `text is drawn inside its box, got ${ink}`);
  assert.ok(isWhite(pixelAt(file, 0, x, y - 9, w, 5)), 'nothing is drawn above the box');
  assert.ok(isWhite(pixelAt(file, 0, x, y + h + 4, w, 5)), 'nothing is drawn below the box');
};

test('the font list offers standard, included and installed fonts, and can be searched', async () => {
  await fresh();
  await s.page.click('#toolbar [data-tool="text"]');
  await s.page.click('#propFont');
  await s.page.waitForSelector('.fontmenu');
  const labels = await s.page.locator('.fontmenu .label').allTextContents();
  assert.deepEqual(labels, ['Standard', 'Included with the app', 'On this computer']);
  assert.ok(await s.page.locator('.fontmenu .fontitem').count() >= 31, 'three standard fonts and at least 28 included ones');
  await s.page.fill('.fontmenu input[type="search"]', 'times new');
  const found = await s.page.locator('.fontmenu .fontitem').evaluateAll((els) => els.map((e) => e.dataset.font));
  assert.ok(found.includes('g:tinos'), `searching "times new" finds the font made to stand in for Times New Roman, got ${found}`);
  assert.ok(found.every((id) => id === 'g:tinos' || /times new/i.test(id)), `and nothing unrelated, got ${found}`);
  await s.page.keyboard.press('Enter');
  await s.page.waitForSelector('.fontmenu', { state: 'detached' });
  assert.equal(await s.page.locator('#propFontName').textContent(), 'Tinos');
  // clicking the button again closes the list instead of flashing it
  await s.page.click('#propFont');
  await s.page.waitForSelector('.fontmenu');
  await s.page.click('#propFont');
  await s.page.waitForSelector('.fontmenu', { state: 'detached' });
});

test('text in an included font is saved as real text in that font, bold and italic included', async () => {
  await fresh();
  await pickFont('tinos', 'g:tinos');
  await typeAt(420, 'Office memo 2026: plain');
  await s.page.click('#toolbar [data-tool="text"]');
  await s.page.click('#propBold'); await s.page.click('#propItalic');
  await typeAt(460, 'Office memo 2026: bold italic');
  await s.page.click('#toolbar [data-tool="text"]');
  await s.page.click('#propBold'); await s.page.click('#propItalic');
  const list = await objs(s.page);
  assert.deepEqual(list.map((o) => [o.font, o.bold, o.italic]), [['g:tinos', false, false], ['g:tinos', true, true]]);
  const file = await save('fonts-included.pdf');
  const text = pdfText(file, 0);
  assert.match(text, /Office memo 2026: plain/);
  assert.match(text, /Office memo 2026: bold italic/);
  const fonts = pdfFonts(file);
  assert.ok(fonts.some((f) => /Tinos-Regular/.test(f.name) && f.embedded), `regular is inside the file, got ${JSON.stringify(fonts)}`);
  assert.ok(fonts.some((f) => /Tinos-BoldItalic/.test(f.name) && f.embedded), `bold italic is inside the file, got ${JSON.stringify(fonts)}`);
  for (const o of list) await inkWhereTyped(file, o);
  assert.ok(file.length && (await output(s.page)).length < 60000, 'only the letters used are stored, not the whole font');
});

test('Greek and Cyrillic stay real text when the font has them', async () => {
  await fresh();
  await pickFont('noto sans', 'g:noto-sans');
  await typeAt(430, 'Ελληνικά Привет Ünïcödé');
  const file = await save('fonts-greek.pdf');
  assert.match(pdfText(file, 0), /Ελληνικά Привет Ünïcödé/);
  assert.ok(pdfFonts(file).some((f) => /NotoSans/.test(f.name) && f.embedded));
});

test('writing a font cannot hold is saved as a picture in the same place', async () => {
  await fresh();
  await pickFont('roboto mono', 'g:roboto-mono');
  await typeAt(430, 'السلام عليكم');
  const [o] = await objs(s.page);
  const file = await save('fonts-picture.pdf');
  assert.ok(!pdfFonts(file).some((f) => /RobotoMono/.test(f.name)), 'no font is added for it');
  await inkWhereTyped(file, o);
});

test('a font installed on this computer can be used and goes into the file', async (t) => {
  await fresh();
  const families = await app(async () => { const m = await import('./js/fonts.js'); await m.loadSystemFonts(); return m.fontGroups()[2].fonts.map((f) => f.name); });
  const family = ['Times New Roman', 'Liberation Serif', 'DejaVu Serif', 'DejaVu Sans', 'Arial'].find((n) => families.includes(n));
  if (!family) { t.skip(`none of the expected fonts is installed here (found ${families.length})`); return; }
  await pickFont(family, `sys:${family}`);
  await typeAt(430, 'From this computer 123');
  const [o] = await objs(s.page);
  assert.equal(o.font, `sys:${family}`);
  const file = await save('fonts-system.pdf');
  assert.match(pdfText(file, 0), /From this computer 123/);
  const want = new RegExp(family.replace(/\s+/g, ''), 'i');
  assert.ok(pdfFonts(file).some((f) => want.test(f.name) && f.embedded), `${family} is inside the file, got ${JSON.stringify(pdfFonts(file))}`);
  await inkWhereTyped(file, o);
});

test('the three standard fonts still need no font file', async () => {
  await fresh();
  await pickFont('', 'serif');
  await typeAt(430, 'Standard serif');
  const file = await save('fonts-standard.pdf');
  assert.match(pdfText(file, 0), /Standard serif/);
  const f = pdfFonts(file).find((x) => /Times-Roman/.test(x.name));
  assert.ok(f && !f.embedded);
  await pickFont('', 'sans');
});
