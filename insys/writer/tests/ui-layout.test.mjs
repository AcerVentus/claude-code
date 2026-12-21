// Pages in the real window: page count and breaks, page setup, columns, headers and footers,
// page numbers, sections, contents lists, footnotes, watermarks, zoom, the other views, and
// the PDF having the same pages as the screen.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, drawn, settle, ev, act, docJson, paras, texts, select, toEnd, typeLines, key, tab, tool, pick, dialogTitle, field, ok, pages, pageStarts } from './helpers-ui.mjs';
import { tmp, cleanup, noPdfText, pdfText, pdfPages } from './helpers-core.mjs';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app.close(); cleanup(); });
async function fresh(lines = [], template = 'blank') {
  for (let i = 0; i < 4 && await page.locator('#dialogs .backdrop, #menus .menu').count(); i++) await page.keyboard.press('Escape');
  await ev(page, async (t) => { if (window.insys.app.session) window.insys.docs.closeSession(); for (const d of [...window.insys.app.docs]) { d.dirty = false; await window.insys.docs.closeDoc(d); } await window.insys.docs.newDoc(t); }, template);
  await page.waitForSelector('.docscroll:not([hidden]) .ProseMirror');
  await settle(page);
  await page.click('#rtabs [data-tab="home"]');
  await ev(page, () => window.insys.mainEd().focus());
  if (lines.length) await typeLines(page, lines);
  await settle(page);
}
/** Put many paragraphs in at once (typing them would take a while). */
const fill = async (n, text = (i) => `Paragraph ${i + 1} of the long text.`) => {
  await ev(page, (lines) => { const { mainEd, commands: C } = window.insys; const ed = mainEd(); const { schema } = ed.state; const nodes = lines.map((t) => schema.nodes.paragraph.create({ style: 'Normal' }, schema.text(t))); ed.view.dispatch(ed.state.tr.insert(ed.state.selection.$from.after(), nodes)); }, Array.from({ length: n }, (_, i) => text(i)));
  await settle(page);
};
const sheetBoxes = () => page.evaluate(() => [...document.querySelectorAll('.pmdoc .sheet')].map((s) => { const b = s.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; }));
const sheetTexts = () => page.evaluate(() => [...document.querySelectorAll('.pmdoc .sheet')].map((s) => ({ top: s.querySelector('.hdr') ? s.querySelector('.hdr').innerText.replace(/\s+/g, ' ').trim() : '', bottom: s.querySelector('.ftr') ? s.querySelector('.ftr').innerText.replace(/\s+/g, ' ').trim() : '' })));
const section = async (i = 0) => (await docJson(page)).content[i].attrs;
/** Where on the screen a paragraph is, relative to the sheet of the page it is on. */
const where = (needle) => page.evaluate((needle) => {
  const ed = window.insys.mainEd();
  const p = [...ed.view.dom.querySelectorAll('.flow p')].find((x) => x.textContent.includes(needle));
  const pg = ed.layout.pageOf(p).physical;
  const sheet = ed.root.querySelectorAll('.sheet')[pg - 1].getBoundingClientRect();
  const b = p.getBoundingClientRect();
  const z = ed.zoom || 1;
  return { page: pg, x: Math.round((b.left - sheet.left) / z), y: Math.round((b.top - sheet.top) / z), w: Math.round(b.width / z) };
}, needle);

test('text that does not fit goes on to a new page, and every page is a sheet of paper', async () => {
  await fresh(['First line']);
  assert.deepEqual(await sheetBoxes(), [{ w: 816, h: 1056 }]);
  const first = await where('First line');
  assert.deepEqual([first.page, first.x, first.y, first.w], [1, 96, 96, 624], 'inside one-inch margins');
  await fill(80);
  const info = await pages(page);
  assert.equal(info.total, 3);
  assert.equal(info.sheets, 3);
  assert.equal(await page.textContent('#stPage'), 'Page 1 of 3');
  const starts = await pageStarts(page, 40);
  assert.equal(starts[1], 'First line');
  const n2 = Number(/Paragraph (\d+)/.exec(starts[2])[1]), n3 = Number(/Paragraph (\d+)/.exec(starts[3])[1]);
  assert.ok(n2 > 25 && n2 < 40 && n3 > n2 + 25, `pages start at paragraphs ${n2} and ${n3}`);
  const top = await where(`Paragraph ${n2} of`), last = await where(`Paragraph ${n2 - 1} of`);
  assert.deepEqual([top.page, top.y], [2, 96], 'the first line of page 2 is at the top margin');
  assert.ok(last.page === 1 && last.y < 1056 - 96, 'the last line of page 1 ends above the bottom margin');
  await toEnd(page);
  assert.equal(await page.textContent('#stPage'), 'Page 3 of 3');
});

test('a page break starts a new page; removing it brings the text back', async () => {
  await fresh(['Before the break', 'After the break']);
  await select(page, 'After', { collapse: 'start' });
  await key(page, 'Mod+Enter');
  await settle(page);
  assert.equal((await pages(page)).total, 2);
  assert.deepEqual(await where('After the break').then((w) => [w.page, w.y]), [2, 96]);
  assert.equal(await page.textContent('#stPage'), 'Page 2 of 2');
  await page.keyboard.press('Backspace'); await settle(page);
  assert.equal((await pages(page)).total, 1);
  assert.deepEqual(await texts(page), ['Before the break', 'After the break']);
  // the other way to ask for it: "start on a new page" on the paragraph
  await tab(page, 'insert'); await tool(page, 'break'); await pick(page, 'Page break');
  await settle(page);
  assert.equal((await pages(page)).total, 2);
});

test('page setup: paper size, which way up, and margins', async () => {
  await fresh(['Setup text']);
  await act(page, 'page-setup');
  assert.equal(await dialogTitle(page), 'Page setup');
  await field(page, 'paper', 'A4');
  await ok(page); await settle(page);
  assert.deepEqual(await sheetBoxes(), [{ w: 794, h: 1123 }], 'A4 is 210 by 297 mm');
  assert.deepEqual([(await section()).page.w, (await section()).page.h], [595.3, 841.9]);
  await tab(page, 'layout'); await tool(page, 'orientation'); await pick(page, 'Landscape');
  await settle(page);
  assert.deepEqual(await sheetBoxes(), [{ w: 1123, h: 794 }]);
  await tool(page, 'margins'); await pick(page, 'Narrow');
  await settle(page);
  const w = await where('Setup text');
  assert.deepEqual([w.x, w.y], [48, 48], 'narrow margins are half an inch');
  assert.equal(w.w, 1123 - 96);
  await act(page, 'page-setup');
  await field(page, 'paper', 'Letter'); await field(page, 'orient', 'portrait');
  await field(page, 'top', 2); await field(page, 'left', 1.5); await field(page, 'right', 1.5);
  await ok(page); await settle(page);
  const v = await where('Setup text');
  assert.deepEqual([v.x, v.y, v.w], [144, 192, 816 - 288]);
  await tool(page, 'paper'); await pick(page, 'Legal');
  await settle(page);
  assert.deepEqual(await sheetBoxes(), [{ w: 816, h: 1344 }]);
});

test('columns: the text runs down one and continues at the top of the next', async () => {
  await fresh(['Column start']);
  await fill(50, (i) => `Item ${i + 1}`);
  assert.equal((await pages(page)).total, 2);
  await tab(page, 'layout'); await tool(page, 'columns'); await pick(page, 'Two');
  await settle(page);
  assert.equal((await section()).cols.count, 2);
  assert.equal((await pages(page)).total, 1, 'in two columns it all fits on one page');
  const a = await where('Column start'), b = await where('Item 50');
  assert.equal(a.x, 96);
  assert.ok(b.x > 400 && b.x < 440, `the second column starts past the middle of the page (${b.x})`);
  assert.ok(a.w < 312 && a.w > 280, `each column is a bit under half the text width (${a.w})`);
  // a column break moves on to the next column
  await select(page, 'Item 3', { collapse: 'start' });
  await act(page, 'column-break'); await settle(page);
  const c = await where('Item 3');
  assert.deepEqual([c.page, c.y], [1, 96]);
  assert.ok(c.x > 400);
  await tool(page, 'columns'); await pick(page, 'One');
  await settle(page);
  assert.equal((await section()).cols.count, 1);
});

test('a header and a footer are written once and appear on every page, with page numbers', async () => {
  await fresh(['Body']);
  await fill(70);
  assert.equal((await pages(page)).total, 3);
  await tab(page, 'insert'); await tool(page, 'header');
  assert.equal(await page.isVisible('#rtabs [data-tab="hf"]'), true, 'the Header and footer tools appear');
  assert.match(await page.textContent('.hftag'), /^Header/);
  await page.keyboard.type('Quarterly report');
  await page.keyboard.press('Escape'); await settle(page);
  assert.deepEqual((await sheetTexts()).map((s) => s.top), ['Quarterly report', 'Quarterly report', 'Quarterly report']);
  assert.equal(await page.isHidden('#rtabs [data-tab="hf"]'), true);
  await tool(page, 'pagenum'); await pick(page, 'Page 1 of 9');
  await settle(page);
  assert.deepEqual((await sheetTexts()).map((s) => s.bottom), ['Page 1 of 3', 'Page 2 of 3', 'Page 3 of 3']);
  const foot = (await section()).footers.default;
  assert.deepEqual(foot[0].content.filter((n) => n.type === 'field').map((n) => n.attrs.kind), ['page', 'numpages']);
  assert.equal(foot[0].attrs.pPr.align, 'center');
  // where they sit on the paper: half an inch from the edges
  const pos = await page.evaluate(() => { const s = document.querySelector('.pmdoc .sheet'); const sb = s.getBoundingClientRect(); const hb = s.querySelector('.hdr p').getBoundingClientRect(), fb = s.querySelector('.ftr p').getBoundingClientRect(); return { top: Math.round(hb.top - sb.top), bottom: Math.round(sb.bottom - fb.bottom) }; });
  assert.equal(pos.top, 48);
  assert.ok(Math.abs(pos.bottom - 48) <= 1, `the footer ends half an inch above the edge (${pos.bottom})`);
  // a double click on the footer opens it for editing
  await page.locator('.pmdoc .sheet .ftr').nth(1).scrollIntoViewIfNeeded();
  const f = await page.locator('.pmdoc .sheet .ftr').nth(1).boundingBox();
  await page.mouse.dblclick(f.x + f.width / 2, f.y + f.height / 2); await drawn(page);
  assert.match(await page.textContent('.hftag'), /^Footer/);
  await page.keyboard.press('End'); await page.keyboard.type(' - internal');
  await tool(page, 'hf-close'); await settle(page);
  assert.equal((await sheetTexts())[2].bottom, 'Page 3 of 3 - internal');
  await key(page, 'Mod+z'); await settle(page);
  assert.equal((await sheetTexts())[2].bottom, 'Page 3 of 3', 'a change to a footer is undone like any other');
});

test('the first page can have its own header, and so can odd and even pages', async () => {
  await tab(page, 'insert'); await tool(page, 'header');
  await tool(page, 'hf-first'); await settle(page);
  assert.equal((await section()).titlePage, true);
  assert.deepEqual((await sheetTexts()).map((s) => s.top), ['', 'Quarterly report', 'Quarterly report'], 'the first page starts with an empty header of its own');
  assert.match(await page.textContent('.hftag'), /First page header/);
  await page.keyboard.type('Cover');
  await tool(page, 'hf-close'); await settle(page);
  assert.deepEqual((await sheetTexts()).map((s) => s.top), ['Cover', 'Quarterly report', 'Quarterly report']);
  assert.deepEqual((await sheetTexts()).map((s) => s.bottom), ['', 'Page 2 of 3', 'Page 3 of 3']);
  // odd and even: open the header of page 2 (an even page)
  await page.locator('.pmdoc .sheet .hdr').nth(1).scrollIntoViewIfNeeded(); await drawn(page);
  const hb = await page.locator('.pmdoc .sheet .hdr').nth(1).boundingBox();
  await page.mouse.dblclick(hb.x + hb.width / 2, hb.y + hb.height / 2); await drawn(page);
  await tool(page, 'hf-even'); await settle(page);
  assert.equal((await docJson(page)).attrs.settings.evenOdd, true);
  assert.match(await page.textContent('.hftag'), /Even page header/);
  await page.keyboard.type('Left-hand page');
  await page.keyboard.press('Escape'); await settle(page);
  assert.deepEqual((await sheetTexts()).map((s) => s.top), ['Cover', 'Left-hand page', 'Quarterly report']);
});

test('a section break lets part of the document be landscape, with its own page numbers', async () => {
  await fresh(['Tall part', 'Wide part']);
  await select(page, 'Wide part', { collapse: 'start' });
  await act(page, 'section-break'); await settle(page);
  assert.equal((await docJson(page)).content.length, 2);
  assert.deepEqual(await where('Wide part').then((w) => [w.page, w.y]), [2, 96]);
  await select(page, 'Wide part', { collapse: 'end' });
  await act(page, 'landscape'); await settle(page);
  assert.deepEqual(await sheetBoxes(), [{ w: 816, h: 1056 }, { w: 1056, h: 816 }], 'only the section the cursor is in turns');
  await act(page, 'pagenum-bottom'); await settle(page);
  await act(page, 'page-setup');
  await field(page, 'start', 5); await field(page, 'fmt', 'lowerRoman');
  await ok(page); await settle(page);
  const s = await sheetTexts();
  assert.equal(s[1].bottom, 'v', 'the second section counts from 5, in small roman numbers');
  assert.equal((await section(1)).pageNum.start, 5);
  // deleting the break joins the sections again
  await select(page, 'Wide part', { collapse: 'start' });
  await page.keyboard.press('Backspace'); await settle(page);
  assert.equal((await docJson(page)).content.length, 1);
  assert.deepEqual(await texts(page), ['Tall part', 'Wide part']);
});

test('the PDF has the same pages as the screen, with the same text on each', { skip: noPdfText }, async () => {
  await fresh([], 'report');
  const screen = await pages(page);
  const starts = await pageStarts(page, 30);
  assert.ok(screen.total >= 3, `the report template has a cover, a contents page and the text (${screen.total} pages)`);
  assert.deepEqual([starts[1], starts[2]], ['Report title', 'Contents']);
  const file = path.join(tmp, 'report.pdf');
  await page.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
  assert.equal(pdfPages(file), screen.total);
  const text = pdfText(file).split('\f');
  for (let i = 1; i <= screen.total; i++) {
    const words = starts[i].split(/\s+/).slice(0, 2).join(' ');
    assert.ok(text[i - 1].replace(/\s+/g, ' ').includes(words), `page ${i} of the PDF has “${words}”`);
  }
  assert.ok(text[1].replace(/\s+/g, ' ').includes(`Page 2 of ${screen.total}`), 'the footer with its page number is printed');
  assert.ok(!/Page \d of \d/.test(text[0]), 'the cover page has no footer, as on screen');
  // a landscape section prints as a landscape page
  await fresh(['Tall', 'Wide']);
  await select(page, 'Wide', { collapse: 'start' }); await act(page, 'section-break');
  await select(page, 'Wide', { collapse: 'end' }); await act(page, 'landscape'); await settle(page);
  const mixed = path.join(tmp, 'mixed.pdf');
  await page.pdf({ path: mixed, preferCSSPageSize: true, printBackground: true });
  const { spawnSync } = await import('node:child_process');
  const sizes = [1, 2].map((n) => /size:\s+([\d.]+) x ([\d.]+)/.exec(spawnSync('pdfinfo', ['-f', String(n), '-l', String(n), mixed], { encoding: 'utf8' }).stdout).slice(1, 3).map((x) => Math.round(Number(x))));
  assert.deepEqual(sizes, [[612, 792], [792, 612]]);
  assert.ok(fs.statSync(mixed).size > 1000);
});

test('a contents list is made from the headings and keeps up with them', async () => {
  await fresh(['Opening', 'First chapter', 'text', 'A part of it', 'text', 'Second chapter', 'text']);
  for (const t of ['First chapter', 'Second chapter']) { await select(page, t, { collapse: 'end' }); await key(page, 'Mod+Alt+1'); }
  await select(page, 'A part of it', { collapse: 'end' }); await key(page, 'Mod+Alt+2');
  await select(page, 'Second chapter', { collapse: 'start' }); await key(page, 'Mod+Enter');
  await select(page, 'Opening', { collapse: 'end' }); await page.keyboard.press('Enter');
  await tab(page, 'references'); await tool(page, 'toc');
  assert.equal(await dialogTitle(page), 'Insert a contents list');
  await ok(page);
  await page.waitForFunction(() => document.querySelectorAll('.pmdoc .flow .toc-line').length === 3);
  const lines = () => page.evaluate(() => [...document.querySelectorAll('.pmdoc .flow .toc-line')].map((l) => l.innerText.replace(/\s+/g, ' ').trim()));
  assert.equal(await page.textContent('.pmdoc .flow .toc .toc-title, .pmdoc .flow .toc p:first-child'), 'Contents');
  assert.deepEqual(await lines(), ['First chapter 1', 'A part of it 1', 'Second chapter 2']);
  const indent = await page.evaluate(() => [...document.querySelectorAll('.pmdoc .flow .toc-line')].map((l) => Math.round(parseFloat(getComputedStyle(l).paddingLeft) + parseFloat(getComputedStyle(l).marginLeft))));
  assert.ok(indent[1] > indent[0], 'a second-level heading is set in');
  // a heading changes, and one moves to another page: the list follows by itself
  await select(page, 'First chapter', { collapse: 'end' }); await page.keyboard.type(' revised');
  await select(page, 'A part of it', { collapse: 'start' }); await key(page, 'Mod+Enter');
  await page.waitForFunction(() => /First chapter revised 1/.test(document.querySelector('.pmdoc .flow .toc').innerText.replace(/\s+/g, ' ')) && /A part of it 2/.test(document.querySelector('.pmdoc .flow .toc').innerText.replace(/\s+/g, ' ')));
  assert.deepEqual(await lines(), ['First chapter revised 1', 'A part of it 2', 'Second chapter 3']);
  // Ctrl+click on a line goes to that heading
  await page.locator('.pmdoc .flow .toc-line').nth(2).scrollIntoViewIfNeeded();
  const l = await page.locator('.pmdoc .flow .toc-line').nth(2).boundingBox();
  await page.keyboard.down('Control'); await page.mouse.click(l.x + 30, l.y + l.height / 2); await page.keyboard.up('Control'); await drawn(page);
  assert.equal(await page.textContent('#stPage'), 'Page 3 of 3');
  assert.equal(await ev(page, () => window.insys.mainEd().state.selection.$from.parent.textContent), 'Second chapter');
});

test('footnotes and endnotes number themselves', async () => {
  await fresh(['Alpha and beta and gamma.']);
  await select(page, 'beta', { collapse: 'end' });
  await key(page, 'Mod+Alt+f');
  await page.waitForSelector('.noteedit');
  await page.keyboard.type('About beta.');
  await page.keyboard.press('Escape'); await settle(page);
  await select(page, 'gamma', { collapse: 'end' });
  await act(page, 'footnote'); await page.keyboard.type('About gamma.'); await page.keyboard.press('Escape'); await settle(page);
  const marks = () => page.evaluate(() => [...document.querySelectorAll('.pmdoc .flow p sup.note')].map((n) => getComputedStyle(n, '::after').content.replace(/"/g, '') || n.textContent || n.dataset.n));
  const list = () => page.evaluate(() => { const box = document.querySelector('.pmdoc .notes'); return box ? box.innerText.split('\n').map((x) => x.trim()).filter(Boolean) : []; });
  assert.deepEqual(await list(), ['1', 'About beta.', '2', 'About gamma.']);
  // one put in before them takes number 1
  await select(page, 'Alpha', { collapse: 'end' });
  await act(page, 'footnote'); await page.keyboard.type('About alpha.'); await page.keyboard.press('Escape'); await settle(page);
  assert.deepEqual(await list(), ['1', 'About alpha.', '2', 'About beta.', '3', 'About gamma.']);
  assert.equal((await marks()).length, 3);
  // an endnote counts on its own, in small roman numbers as in Word
  await toEnd(page);
  await key(page, 'Mod+Alt+d'); await page.keyboard.type('The end note.'); await page.keyboard.press('Escape'); await settle(page);
  assert.deepEqual((await list()).slice(-2), ['i', 'The end note.']);
  // a click on the mark opens the note again
  const m = await page.locator('.pmdoc .flow p sup.note').nth(1).boundingBox();
  await page.mouse.click(m.x + m.width / 2, m.y + m.height / 2); await drawn(page);
  await page.waitForSelector('.noteedit');
  assert.deepEqual(await texts(page), ['About beta.']);
  await page.keyboard.press('End'); await page.keyboard.type(' More.'); await page.keyboard.press('Escape'); await settle(page);
  assert.equal((await list())[3], 'About beta. More.');
  // deleting the mark deletes the note
  await select(page, 'Alpha', { collapse: 'end' }); await page.keyboard.press('Delete'); await settle(page);
  assert.deepEqual((await list()).slice(0, 4), ['1', 'About beta. More.', '2', 'About gamma.']);
});

test('a watermark, a page colour and a border round the page', async () => {
  await fresh(['Marked']);
  await fill(40);
  await act(page, 'watermark');
  await field(page, 'text', 'DRAFT');
  await ok(page); await settle(page);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.pmdoc .sheet .watermark')].map((w) => w.textContent)), ['DRAFT', 'DRAFT']);
  assert.deepEqual((await docJson(page)).attrs.settings.watermark, { text: 'DRAFT', color: '#C0C0C0', diagonal: true });
  await act(page, 'page-background');
  await field(page, 'color-none', false); await field(page, 'color', '#fff8e1'); await field(page, 'style', 'single'); await field(page, 'width', 1.5); await field(page, 'bcolor', '#1f5fb4');
  await ok(page); await settle(page);
  const st = (await docJson(page)).attrs.settings;
  assert.equal(st.pageColor.toLowerCase(), '#fff8e1');
  assert.equal(st.pageBorder.style, 'single');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.pmdoc .sheet')).backgroundColor), 'rgb(255, 248, 225)');
  assert.ok(await page.evaluate(() => !!document.querySelector('.pmdoc .sheet .pborder, .pmdoc .sheet [class*=border]')), 'the border is drawn on the sheet');
  await act(page, 'watermark'); await field(page, 'text', ''); await ok(page); await settle(page);
  assert.equal(await page.locator('.pmdoc .sheet .watermark').count(), 0);
});

test('zoom: the tools, the slider and fitting the width', async () => {
  await fresh(['Zoom me']);
  assert.equal(await page.textContent('#stZoom'), '100%');
  await page.click('#zoomIn'); await settle(page);
  assert.equal(await page.textContent('#stZoom'), '110%');
  assert.deepEqual(await sheetBoxes(), [{ w: 898, h: 1162 }]);
  await key(page, 'Mod+Alt+Minus'); await key(page, 'Mod+Alt+Minus'); await settle(page);
  assert.equal(await page.textContent('#stZoom'), '90%');
  await page.evaluate(() => { const s = document.getElementById('zoomSlider'); s.value = '150'; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle(page);
  assert.equal(await page.textContent('#stZoom'), '150%');
  assert.equal((await sheetBoxes())[0].w, 1224);
  const w = await where('Zoom me');
  assert.deepEqual([w.x, w.y], [96, 96], 'the page is the same page, only bigger');
  await page.keyboard.type('!'); await drawn(page);
  assert.deepEqual(await texts(page), ['Zoom me!'], 'typing still lands where the cursor is');
  await tab(page, 'view'); await tool(page, 'zoom-fit'); await settle(page);
  const fit = await page.evaluate(() => { const s = document.querySelector('.pmdoc .sheet').getBoundingClientRect(); const d = window.insys.app.doc.el.getBoundingClientRect(); return [Math.round(s.width), Math.round(d.width)]; });
  assert.ok(fit[0] <= fit[1] && fit[0] > fit[1] - 100, `the page is as wide as the window allows (${fit})`);
  await key(page, 'Mod+0'); await settle(page);
  assert.equal(await page.textContent('#stZoom'), '100%');
  assert.equal(await ev(page, () => JSON.parse(localStorage.getItem('insys-writer-settings')).zoom), 1, 'the zoom is remembered');
});

test('web layout has no pages; focus mode hides the tools until Escape', async () => {
  await fresh(['Read me']);
  await fill(50);
  await page.click('#stWeb'); await settle(page);
  assert.equal(await page.textContent('#stPage'), 'Web layout');
  assert.equal(await page.locator('.pmdoc .sheet').count(), 0);
  assert.equal(await ev(page, () => window.insys.mainEd().root.classList.contains('web')), true);
  await page.keyboard.type('still editable '); await drawn(page);
  assert.equal((await texts(page))[0], 'Read mestill editable ', 'typing carries on where the cursor was');
  await page.click('#stPages'); await settle(page);
  assert.equal((await pages(page)).sheets, 2);
  await page.click('#stFocus'); await drawn(page);
  assert.equal(await page.evaluate(() => document.body.classList.contains('focus-mode')), true);
  assert.equal(await page.isHidden('#ribbon'), true);
  assert.equal(await page.isHidden('#status'), true);
  assert.equal(await page.isVisible('#focusExit'), true);
  await page.keyboard.type('x'); await page.keyboard.press('Escape'); await drawn(page);
  assert.equal(await page.evaluate(() => document.body.classList.contains('focus-mode')), false);
  assert.equal(await page.isVisible('#ribbon'), true);
});

test('formatting marks, and the dark look that leaves the paper white', async () => {
  await fresh(['Show marks']);
  await tab(page, 'view'); await tool(page, 'marks'); await drawn(page);
  assert.equal(await ev(page, () => window.insys.mainEd().root.classList.contains('show-marks')), true);
  assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('.pmdoc .flow p'), '::after').content), /¶/);
  await tool(page, 'marks');
  await act(page, 'theme-dark'); await drawn(page);
  const look = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, bar: getComputedStyle(document.getElementById('mainbar')).backgroundColor, sheet: getComputedStyle(document.querySelector('.pmdoc .sheet')).backgroundColor }));
  assert.equal(look.theme, 'dark');
  assert.equal(look.sheet, 'rgb(255, 255, 255)');
  const lum = look.bar.match(/\d+/g).slice(0, 3).reduce((a, b) => a + Number(b), 0);
  assert.ok(lum < 200, `the bars are dark (${look.bar})`);
  await act(page, 'theme-light');
});

test('nothing went wrong in the page while all this was done', () => {
  assert.deepEqual(app.errors, []);
});
