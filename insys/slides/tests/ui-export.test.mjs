// Export and print: pictures of slides, and the pages of a PDF or a print run (slides, notes
// pages, handouts). In a browser the app hands its pages to the browser's own printing, so
// the PDF here is made by Chromium from exactly those pages; the desktop test makes one
// through the app's own Export a PDF.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from '../app/vendor/fflate.js';
import { launch, drawn, key, act, slide, deckInfo, typeTitle, dialogTitle, ok, dlg, field, download, drawShape } from './helpers-ui.mjs';
import { needsPython, tmpDir, pdfPages } from './helpers-core.mjs';

const MM = 72 / 25.4;
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what || 'value'}: ${a} is not within ${tol} of ${b}`);
async function deck(page) {
  await typeTitle(page, 'First slide');
  for (const t of ['Second slide', 'Third slide', 'Fourth slide', 'Fifth slide']) { await key(page, 'Mod+m'); await typeTitle(page, t); }
  await page.click('#btnNotes'); await page.click('#notesText'); await page.keyboard.type('Notes for the fifth slide.'); await drawn(page);
  await page.locator('#thumbs .thumb').nth(3).click(); await drawn(page);
  await act(page, 'hide-slide');
  await page.locator('#thumbs .thumb').nth(1).click(); await drawn(page);
}
const pngSize = (b) => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20) });
/** Run Export a PDF or Print with these choices and return the PDF Chromium makes of the pages the app laid out. */
async function pdfOf(page, action, choices, dir, name) {
  await page.evaluate(() => {
    window.__pages = null;
    window.print = () => { window.__pages = { html: document.getElementById('printArea').innerHTML, css: [...document.querySelectorAll('style')].map((s) => s.textContent).find((t) => /@page/.test(t)) || '' }; };
  });
  page.evaluate((a) => { window.insys.run(a); }, action);
  await page.waitForSelector('#dialogs .dlg');
  for (const [k, v] of Object.entries(choices)) await field(page, k, v);
  await ok(page);
  await page.waitForFunction(() => window.__pages && document.getElementById('busy').hidden);
  assert.equal(await page.evaluate(() => document.getElementById('printArea').childElementCount), 0, 'the pages are cleared away after printing');
  const got = await page.evaluate(() => window.__pages);
  // put the same pages back and let the browser print them
  await page.evaluate((g) => { document.getElementById('printArea').innerHTML = g.html; const st = document.createElement('style'); st.id = 'testPageRule'; st.textContent = g.css; document.head.append(st); }, got);
  const file = path.join(dir, name);
  await page.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
  await page.evaluate(() => { document.getElementById('printArea').replaceChildren(); document.getElementById('testPageRule').remove(); });
  return { file, css: got.css };
}

test('pictures of slides: one PNG at the size asked for, or a set of JPEGs for a range of slides', async () => {
  const { page, errors, close } = await launch();
  try {
    await deck(page);
    page.evaluate(() => { window.insys.run('export-images'); });
    await page.waitForSelector('#dialogs .dlg');
    assert.equal(await dialogTitle(page), 'Export pictures of the slides');
    await field(page, 'which', 'current'); await field(page, 'width', '1280');
    const png = await download(page, () => ok(page));
    assert.equal(png.name, 'Presentation 1 - Slide 02.png');
    assert.deepEqual(pngSize(png.data), { w: 1280, h: 720 });
    // the picture is the slide: white paper with dark title text somewhere in the upper part
    const ink = await page.evaluate(async (b64) => {
      const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
      const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }); const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data; let dark = 0, white = 0;
      for (let i = 0; i < d.length; i += 4 * 7) { if (d[i] < 80 && d[i + 1] < 80 && d[i + 2] < 80) dark++; else if (d[i] > 245 && d[i + 1] > 245 && d[i + 2] > 245) white++; }
      return { dark, white, corner: [d[0], d[1], d[2], d[3]] };
    }, png.data.toString('base64'));
    assert.ok(ink.dark > 150, `the title is drawn (${ink.dark} dark samples)`);
    assert.ok(ink.white > ink.dark * 10, 'on a white slide');
    assert.deepEqual(ink.corner, [255, 255, 255, 255]);
    // a range, as JPEG: a zip of numbered pictures; the hidden slide 4 is left out of "2-5"
    page.evaluate(() => { window.insys.run('export-images'); });
    await page.waitForSelector('#dialogs .dlg');
    await field(page, 'format', 'jpeg'); await field(page, 'range', '2-5');
    assert.equal(await dlg(page).locator('[name="which"]').inputValue(), 'range', 'typing numbers chooses "These numbers"');
    const zip = await download(page, () => ok(page));
    assert.match(zip.name, /^Presentation 1.*\.zip$/);
    const files = unzipSync(new Uint8Array(zip.data));
    assert.deepEqual(Object.keys(files).sort(), ['Presentation 1 - Slide 02.jpg', 'Presentation 1 - Slide 03.jpg', 'Presentation 1 - Slide 05.jpg']);
    for (const f of Object.values(files)) assert.deepEqual([f[0], f[1], f[2]], [0xff, 0xd8, 0xff], 'each one is a JPEG');
    // with the hidden ones
    page.evaluate(() => { window.insys.run('export-images'); });
    await page.waitForSelector('#dialogs .dlg');
    await field(page, 'which', 'all'); await field(page, 'hidden', true);
    const all = await download(page, () => ok(page));
    assert.equal(Object.keys(unzipSync(new Uint8Array(all.data))).length, 5);
    // numbers that are not slides are refused with a reason
    page.evaluate(() => { window.insys.run('export-images'); });
    await page.waitForSelector('#dialogs .dlg');
    await field(page, 'range', '7-9');
    await page.click('#dialogs .backdrop:last-child .dlg button.primary'); await drawn(page);
    assert.equal(await dialogTitle(page), 'Export pictures of the slides', 'the dialog stays');
    assert.match(await dlg(page).locator('.error').innerText(), /\S/, 'and says what is wrong');
    await key(page, 'Escape');
    assert.equal((await deckInfo(page)).undo > 0, true);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('a PDF of the slides: one page a slide at the slide\'s own size, hidden slides left out, text that can be searched', { skip: needsPython }, async () => {
  const { page, errors, close } = await launch();
  try {
    await deck(page);
    const dir = tmpDir();
    const { file, css } = await pdfOf(page, 'export-pdf', { what: 'slides' }, dir, 'slides.pdf');
    assert.match(css, /@page \{ size: 338\.67mm 190\.5mm; margin: 0; \}/);
    const pages = pdfPages(file);
    assert.equal(pages.length, 4, 'five slides, one of them hidden');
    for (const p of pages) { near(p.w, 338.67 * MM, 1.5, 'page width'); near(p.h, 190.5 * MM, 1.5, 'page height'); }
    assert.deepEqual(pages.map((p) => p.text.replace(/\s+/g, ' ').trim()), ['First slide', 'Second slide', 'Third slide', 'Fifth slide']);
    // a range
    const r = await pdfOf(page, 'export-pdf', { what: 'slides', range: '1, 3' }, dir, 'range.pdf');
    assert.deepEqual(pdfPages(r.file).map((p) => p.text.replace(/\s+/g, ' ').trim()), ['First slide', 'Third slide']);
    assert.ok(fs.statSync(file).size > 3000);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});

test('notes pages and handouts: on A4 or Letter, the notes under the slide, 2 to 9 slides on a handout page', { skip: needsPython }, async () => {
  const { page, errors, close } = await launch();
  try {
    await deck(page);
    const dir = tmpDir();
    const notes = pdfPages((await pdfOf(page, 'export-pdf', { what: 'notes', paper: 'A4', which: 'all' }, dir, 'notes.pdf')).file);
    assert.equal(notes.length, 4);
    for (const p of notes) { near(p.w, 210 * MM, 1.5, 'A4 width'); near(p.h, 297 * MM, 1.5, 'A4 height'); }
    assert.match(notes[3].text.replace(/\s+/g, ' '), /Fifth slide.*Notes for the fifth slide\./, 'the notes are under their slide');
    assert.doesNotMatch(notes[0].text, /Notes for/);
    const three = pdfPages((await pdfOf(page, 'export-pdf', { what: 'handouts', per: '3', paper: 'Letter', which: 'all' }, dir, 'h3.pdf')).file);
    assert.equal(three.length, 2, 'four slides, three to a page');
    for (const p of three) { near(p.w, 8.5 * 72, 1.5, 'Letter width'); near(p.h, 11 * 72, 1.5, 'Letter height'); }
    assert.match(three[0].text.replace(/\s+/g, ' '), /First slide.*Second slide.*Third slide/);
    assert.match(three[1].text.replace(/\s+/g, ' '), /Fifth slide/);
    assert.match(three[1].text, /2 of 2|Page 2/i, 'pages are numbered');
    for (const [per, count] of [['2', 2], ['4', 1], ['6', 1], ['9', 1]]) {
      const got = pdfPages((await pdfOf(page, 'export-pdf', { what: 'handouts', per, paper: 'A4', which: 'all' }, dir, `h${per}.pdf`)).file);
      assert.equal(got.length, count, `${per} to a page`);
    }
    // printing uses the same pages; slides on paper are fitted to the sheet, turned as the slide is
    const print = await pdfOf(page, 'print', { what: 'slides', paper: 'A4', which: 'current' }, dir, 'print.pdf');
    const sheet = pdfPages(print.file);
    assert.equal(sheet.length, 1);
    near(sheet[0].w, 297 * MM, 1.5, 'the sheet lies on its side for a wide slide');
    near(sheet[0].h, 210 * MM, 1.5, 'sheet height');
    assert.match(sheet[0].text, /Second slide/);
    assert.deepEqual(errors, []);
  } finally { await close(); }
});
