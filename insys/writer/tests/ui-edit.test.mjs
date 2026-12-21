// Writing and formatting in the real window: typing, character and paragraph formatting,
// styles, lists, tables, pictures, links, the clipboard and undo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, drawn, settle, ev, act, docJson, paras, texts, markers, select, toEnd, typeLines, key, tab, tool, pick, dlg, dialogTitle, field, ok, choose, PNG, bigPng } from './helpers-ui.mjs';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app.close(); });
/** A clean blank document for the next test. */
async function fresh(lines = []) {
  for (let i = 0; i < 4 && await page.locator('#dialogs .backdrop, #menus .menu').count(); i++) await page.keyboard.press('Escape');
  await ev(page, async () => { for (const d of [...window.insys.app.docs]) { d.dirty = false; await window.insys.docs.closeDoc(d); } await window.insys.docs.newDoc('blank'); });
  await page.waitForSelector('.docscroll:not([hidden]) .ProseMirror');
  await settle(page);
  await page.click('#rtabs [data-tab="home"]');
  await ev(page, () => window.insys.mainEd().focus());
  if (lines.length) await typeLines(page, lines);
}
const run = async (needle) => { for (const p of await paras(page)) for (const r of p.runs) if (r.text.includes(needle)) return r; return null; };
const pressed = (id) => page.evaluate((id) => { const b = document.querySelector(`#ribbon [data-id="${id}"]`); return b.classList.contains('on') || b.classList.contains('active'); }, id);

test('the first screen offers a blank document; typing appears on the page and in the status bar', async () => {
  assert.equal(await page.title(), 'Document 1 - InSys Writer');
  assert.equal(await page.isHidden('#welcome'), true);
  await typeLines(page, ['Hello there', 'Second line']);
  assert.deepEqual(await texts(page), ['Hello there', 'Second line']);
  await page.waitForFunction(() => document.getElementById('stWords').textContent === '4 words');
  assert.equal(await page.textContent('#stPage'), 'Page 1 of 1');
  assert.equal(await page.title(), 'Document 1 • - InSys Writer');
  assert.ok(await page.locator('#doctabs .ix-doctab.active.dirty').count(), 'the tab shows there are unsaved changes');
  const sheet = await page.locator('.pmdoc .sheet').first().boundingBox();
  assert.equal(Math.round(sheet.width), 816, 'US Letter is 8.5 in wide at 96 px per inch');
  assert.equal(Math.round(sheet.height), 1056);
});

test('bold, italic, underline and strikethrough from the tools and the keyboard', async () => {
  await fresh(['plain bold italic under struck end']);
  await select(page, 'bold'); await tool(page, 'bold');
  assert.equal(await pressed('bold'), true, 'the Bold tool shows as on');
  await select(page, 'italic'); await key(page, 'Mod+i');
  await select(page, 'under'); await key(page, 'Mod+u');
  await select(page, 'struck'); await tool(page, 'strike');
  assert.deepEqual(Object.keys((await run('bold')).marks), ['bold']);
  assert.deepEqual(Object.keys((await run('italic')).marks), ['italic']);
  assert.deepEqual(Object.keys((await run('under')).marks), ['underline']);
  assert.deepEqual(Object.keys((await run('struck')).marks), ['strike']);
  assert.equal(await page.locator('.pmdoc .flow p strong, .pmdoc .flow p b').first().textContent(), 'bold');
  // off again
  await select(page, 'bold'); await key(page, 'Mod+b');
  assert.deepEqual((await run('plain')).marks, {});
  assert.equal((await run('plain')).text, 'plain bold ');
  // bold typed from an empty cursor
  await toEnd(page);
  await key(page, 'Mod+b'); await page.keyboard.type(' NEW'); await key(page, 'Mod+b'); await page.keyboard.type(' after');
  assert.deepEqual(Object.keys((await run(' NEW')).marks), ['bold']);
  assert.deepEqual((await run(' after')).marks, {});
});

test('font, size, colour, highlight, superscript, capitals; then all of it removed', async () => {
  await fresh(['change my look please']);
  await select(page, 'my look');
  await tool(page, 'font');
  await page.fill('.fontsearch input', 'merri');
  await page.locator('.fontlist .fontitem', { hasText: 'Merriweather' }).first().click();
  await drawn(page);
  await page.fill('#ribbon .sizebox', '18'); await page.keyboard.press('Enter'); await drawn(page);
  await tool(page, 'color-more'); await page.click('.colormenu [data-color="#C0392B"]'); await drawn(page);
  await tool(page, 'highlight');
  await tool(page, 'more-text'); await pick(page, 'Superscript');
  await tool(page, 'more-text'); await pick(page, 'Small capitals');
  const r = await run('my look');
  assert.equal(r.marks.font.family, 'Merriweather');
  assert.equal(r.marks.size.pt, 18);
  assert.equal(r.marks.color.c, '#C0392B');
  assert.equal(r.marks.highlight.c, '#FFFF00');
  assert.equal(r.marks.vert.v, 'sup');
  assert.equal(r.marks.caps.small, true);
  const shown = await page.evaluate(() => { const el = [...document.querySelectorAll('.pmdoc .flow p span, .pmdoc .flow p sup, .pmdoc .flow p mark')].find((e) => e.textContent === 'my look' && !e.children.length); const cs = getComputedStyle(el); return { family: cs.fontFamily, color: cs.color }; });
  assert.match(shown.family, /Merriweather/);
  assert.equal(shown.color, 'rgb(192, 57, 43)');
  assert.equal(await page.inputValue('#ribbon .sizebox'), '18');
  assert.equal(await page.textContent('#ribbon [data-id="font"] .val'), 'Merriweather');
  // grow and shrink step through the usual sizes
  await tool(page, 'grow'); assert.equal((await run('my look')).marks.size.pt, 20);
  await tool(page, 'shrink'); await tool(page, 'shrink'); assert.equal((await run('my look')).marks.size.pt, 16);
  await tool(page, 'clear');
  assert.deepEqual(await texts(page), ['change my look please']);
  assert.deepEqual((await paras(page))[0].runs.map((x) => Object.keys(x.marks)), [[]]);
});

test('the Font dialog sets several things at once', async () => {
  await fresh(['dialog words here']);
  await select(page, 'words');
  await key(page, 'Mod+d');
  assert.equal(await dialogTitle(page), 'Font');
  await field(page, 'size', 22); await field(page, 'bold', true); await field(page, 'underline', 'double');
  await ok(page);
  const r = await run('words');
  assert.equal(r.marks.size.pt, 22);
  assert.ok(r.marks.bold);
  assert.equal(r.marks.underline.style, 'double');
});

test('paragraph styles from the list and the keyboard; the headings appear in the side panel', async () => {
  await fresh(['My title', 'Chapter one', 'Some text.', 'A smaller part', 'More text.']);
  await select(page, 'My title', { collapse: 'end' }); await tool(page, 'style'); await page.click('.stylemenu [data-style="Title"]'); await drawn(page);
  await select(page, 'Chapter one', { collapse: 'end' }); await key(page, 'Mod+Alt+1');
  await select(page, 'A smaller part', { collapse: 'end' }); await key(page, 'Mod+Alt+2');
  assert.deepEqual((await paras(page)).map((p) => p.style), ['Title', 'Heading1', 'Normal', 'Heading2', 'Normal']);
  assert.equal(await page.textContent('#ribbon [data-id="style"] .val'), 'Heading 2');
  assert.deepEqual(await page.locator('#sideBody .navitem').allTextContents(), ['My title', 'Chapter one', 'A smaller part']);
  const size = (t) => page.evaluate((t) => parseFloat(getComputedStyle([...document.querySelectorAll('.pmdoc .flow p')].find((p) => p.textContent === t)).fontSize), t);
  assert.ok(await size('Chapter one') > await size('A smaller part') && await size('A smaller part') > await size('Some text.'));
  // Enter after a heading goes back to ordinary text
  await select(page, 'Chapter one', { collapse: 'end' }); await page.keyboard.press('Enter'); await page.keyboard.type('under the heading'); await drawn(page);
  assert.equal((await paras(page)).find((p) => p.text === 'under the heading').style, 'Normal');
  // a click in the side panel moves the cursor to that heading
  await page.locator('#sideBody .navitem', { hasText: 'A smaller part' }).click(); await drawn(page);
  assert.equal(await page.textContent('#ribbon [data-id="style"] .val'), 'Heading 2');
  await key(page, 'Mod+Shift+n');
  assert.equal((await paras(page)).find((p) => p.text === 'A smaller part').style, 'Normal');
});

test('a style can be changed, and every paragraph with it follows; a new style can be made', async () => {
  await fresh(['Head A', 'text', 'Head B']);
  for (const t of ['Head A', 'Head B']) { await select(page, t, { collapse: 'end' }); await key(page, 'Mod+Alt+1'); }
  await ev(page, () => { import('./js/dialogs.js').then((D) => D.styleDialog('Heading1')); });
  await page.waitForSelector('#dialogs .dlg');
  await field(page, 'size', 30); await field(page, 'italic', true);
  await ok(page);
  const looks = await page.evaluate(() => [...document.querySelectorAll('.pmdoc .flow p.s-Heading1')].map((p) => { const cs = getComputedStyle(p); return [cs.fontSize, cs.fontStyle]; }));
  assert.deepEqual(looks, [['40px', 'italic'], ['40px', 'italic']]);
  assert.equal((await docJson(page)).attrs.styles.Heading1.rPr.size, 30);
  await select(page, 'text', { collapse: 'end' });
  await ev(page, () => { import('./js/dialogs.js').then((D) => D.styleDialog(null, { pPr: {}, rPr: {} })); });
  await page.waitForSelector('#dialogs .dlg');
  await field(page, 'name', 'Pull quote'); await field(page, 'size', 15);
  await ok(page);
  const styles = (await docJson(page)).attrs.styles;
  assert.ok(styles.Pullquote && styles.Pullquote.name === 'Pull quote');
  assert.equal((await paras(page))[1].style, 'Pullquote', 'the new style is put on the paragraph the cursor is in');
});

test('alignment, line spacing, indents and the Paragraph dialog', async () => {
  await fresh(['one', 'two', 'three']);
  await select(page, 'one', { collapse: 'end' }); await key(page, 'Mod+e');
  await select(page, 'two', { collapse: 'end' }); await tool(page, 'align-right');
  await select(page, 'three', { collapse: 'end' }); await key(page, 'Mod+j'); await key(page, 'Mod+2'); await tool(page, 'indent');
  let p = await paras(page);
  assert.equal(p[0].pPr.align, 'center'); assert.equal(p[1].pPr.align, 'right'); assert.equal(p[2].pPr.align, 'justify');
  assert.equal(p[2].pPr.line, 2);
  assert.equal(p[2].pPr.indentLeft, 36);
  assert.equal(await pressed('align-justify'), true);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelectorAll('.pmdoc .flow p')[0]).textAlign), 'center');
  await act(page, 'paragraph');
  assert.equal(await dialogTitle(page), 'Paragraph');
  await field(page, 'before', 24); await field(page, 'special', 'first'); await field(page, 'by', 0.5); await field(page, 'breakBefore', true);
  await ok(page);
  p = await paras(page);
  assert.equal(p[2].pPr.spaceBefore, 24);
  assert.equal(p[2].pPr.indentFirst, 36);
  assert.equal(p[2].pPr.pageBreakBefore, true);
  assert.equal(await page.textContent('#stPage'), 'Page 2 of 2', 'a paragraph that starts a new page is on page 2');
  await tool(page, 'outdent');
  assert.ok(!(await paras(page))[2].pPr.indentLeft);
});

test('lists: typed shortcuts, levels with Tab, leaving a list, check boxes, numbering that starts again', async () => {
  await fresh(['Shopping', '- apples']);
  await page.keyboard.press('Enter'); await page.keyboard.type('pears');
  await page.keyboard.press('Enter'); await page.keyboard.press('Tab'); await page.keyboard.type('green ones');
  await page.keyboard.press('Enter'); await page.keyboard.press('Shift+Tab'); await page.keyboard.type('plums');
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await page.keyboard.type('Steps');
  await page.keyboard.press('Enter'); await page.keyboard.type('1. first'); await page.keyboard.press('Enter'); await page.keyboard.type('second');
  await drawn(page);
  assert.deepEqual(await texts(page), ['Shopping', 'apples', 'pears', 'green ones', 'plums', 'Steps', 'first', 'second']);
  assert.deepEqual(await markers(page), [null, '•', '•', '◦', '•', null, '1.', '2.']);
  assert.equal(await pressed('numbers'), true);
  // a list from the tools, over several paragraphs
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
  await typeLines(page, ['todo a', 'todo b']);
  await select(page, 'todo a'); await page.keyboard.down('Shift'); await page.keyboard.press('ArrowDown'); await page.keyboard.up('Shift');
  await tool(page, 'checklist');
  assert.deepEqual((await markers(page)).slice(-2), ['☐', '☐']);
  // a click on the box ticks it
  const box = await page.evaluate(() => { const p = [...document.querySelectorAll('.pmdoc .flow p.li-check')][0]; const r = p.getBoundingClientRect(); return { x: r.left - 12, y: r.top + r.height / 2 }; });
  await page.mouse.click(box.x, box.y); await drawn(page);
  assert.deepEqual((await markers(page)).slice(-2), ['☑', '☐']);
  assert.equal((await paras(page)).find((p) => p.text === 'todo a').pPr.checked, true);
  // numbering: another look, and starting again at 1
  await select(page, 'second', { collapse: 'end' });
  await tool(page, 'numbers-more'); await pick(page, 'I.  II.  III.');
  assert.deepEqual((await markers(page)).slice(6, 8), ['I.', 'II.']);
  await tool(page, 'numbers-more'); await pick(page, 'Start numbering again here');
  assert.deepEqual((await markers(page)).slice(6, 8), ['I.', 'I.']);
  // Backspace at the start of an item takes it out of the list
  await select(page, 'apples', { collapse: 'start' }); await page.keyboard.press('Backspace'); await drawn(page);
  assert.equal((await markers(page))[1], null);
  assert.equal((await texts(page))[1], 'apples');
});

test('undo and redo walk back and forth through typing and formatting', async () => {
  await fresh(['first']);
  await select(page, 'first'); await tool(page, 'bold');
  await toEnd(page); await page.keyboard.press('Enter'); await page.keyboard.type('second'); await drawn(page);
  assert.equal(await page.isDisabled('#btnUndo'), false);
  await page.click('#btnUndo'); await drawn(page);
  assert.deepEqual(await texts(page), ['first']);
  await key(page, 'Mod+z');
  assert.deepEqual((await paras(page))[0].runs[0].marks, {}, 'the bold is undone');
  await key(page, 'Mod+y');
  assert.ok((await paras(page))[0].runs[0].marks.bold);
  await page.click('#btnRedo'); await drawn(page);
  assert.deepEqual(await texts(page), ['first', 'second']);
  assert.equal(await page.isDisabled('#btnRedo'), true);
});

test('typing aids: curly quotes, dashes, symbols and links; and they can be turned off', async () => {
  await fresh();
  await page.keyboard.type('"Hi," she said -- it\'s (c) 2026... see www.example.com now');
  await drawn(page);
  const p = (await paras(page))[0];
  assert.equal(p.text, '“Hi,” she said — it’s © 2026… see www.example.com now');
  assert.equal(p.runs.find((r) => r.text === 'www.example.com').marks.link.href, 'https://www.example.com');
  await key(page, 'Mod+z');
  await act(page, 'options');
  await field(page, 'quotes', false); await field(page, 'symbols', false); await field(page, 'links', false); await field(page, 'lists', false);
  await ok(page);
  await fresh();
  await page.keyboard.type('- "x" -- (c) www.example.com '); await drawn(page);
  const q = (await paras(page))[0];
  assert.equal(q.text, '- "x" -- (c) www.example.com ');
  assert.equal(q.runs.length, 1);
  assert.deepEqual(await markers(page), [null]);
  await act(page, 'options');
  for (const f of ['quotes', 'symbols', 'links', 'lists']) await field(page, f, true);
  await ok(page);
});

test('a table: made from the grid, filled with Tab, grown, joined, styled and removed', async () => {
  await fresh(['Before']);
  await page.keyboard.press('Enter');
  await tab(page, 'insert');
  await tool(page, 'table-grid'); await page.click('.tgrid [data-r="2"][data-c="3"]'); await drawn(page);
  for (const t of ['A1', 'B1', 'C1', 'A2', 'B2', 'C2']) { await page.keyboard.type(t); await page.keyboard.press('Tab'); }
  await page.keyboard.type('A3'); await drawn(page);
  const grid = () => page.evaluate(() => [...document.querySelectorAll('.pmdoc .flow table tr')].map((tr) => [...tr.children].map((td) => `${td.textContent}${td.colSpan > 1 ? `/${td.colSpan}` : ''}`)));
  assert.deepEqual(await grid(), [['A1', 'B1', 'C1'], ['A2', 'B2', 'C2'], ['A3', '', '']], 'Tab in the last cell adds a row');
  assert.equal(await page.isHidden('#rtabs [data-tab="table"]'), false, 'the Table tab is offered while the cursor is in a table');
  await tab(page, 'table');
  await select(page, 'B2', { collapse: 'end' });
  await tool(page, 'col-right'); await tool(page, 'row-above');
  assert.deepEqual(await grid(), [['A1', 'B1', '', 'C1'], ['', '', '', ''], ['A2', 'B2', '', 'C2'], ['A3', '', '', '']]);
  await tool(page, 'delete'); await pick(page, 'Delete this row');
  assert.deepEqual(await grid(), [['A1', 'B1', '', 'C1'], ['', '', '', ''], ['A3', '', '', '']], 'the row the cursor is in goes');
  await select(page, 'B1', { collapse: 'end' }); await tool(page, 'delete'); await pick(page, 'Delete this column');
  assert.deepEqual(await grid(), [['A1', '', 'C1'], ['', '', ''], ['A3', '', '']]);
  // join the first two cells of the top row, then split them again
  const cell = (r, c) => page.evaluate(([r, c]) => { const b = document.querySelectorAll('.pmdoc .flow table tr')[r].children[c].getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }, [r, c]);
  const from = await cell(0, 0), to = await cell(0, 1);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 6 }); await page.mouse.up(); await drawn(page);
  await tool(page, 'merge-cells');
  assert.deepEqual((await grid())[0], ['A1/2', 'C1']);
  await tool(page, 'split-cell');
  assert.deepEqual((await grid())[0], ['A1', '', 'C1']);
  // look: heading row off, a fill colour, another table style
  await select(page, 'A3', { collapse: 'end' });
  await tool(page, 'cell-fill');
  await tool(page, 'table-style'); await pick(page, 'Striped');
  const table = (await docJson(page)).content[0].content.find((b) => b.type === 'table');
  assert.equal(table.attrs.style, 'TableStriped');
  assert.equal(table.content[2].content[0].attrs.bg, '#EEF4FC');
  await tool(page, 'heading-row');
  assert.equal((await docJson(page)).content[0].content.find((b) => b.type === 'table').attrs.look.firstRow, false);
  await tool(page, 'delete'); await pick(page, 'Delete the table');
  assert.equal(await page.locator('.pmdoc .flow table').count(), 0);
  assert.equal(await page.isHidden('#rtabs [data-tab="table"]'), true);
  assert.deepEqual((await texts(page)).filter(Boolean), ['Before']);
});

test('the Insert a table dialog makes a table of the size asked for', async () => {
  await fresh();
  await act(page, 'table');
  assert.equal(await dialogTitle(page), 'Insert a table');
  await field(page, 'rows', 4); await field(page, 'cols', 5);
  await ok(page);
  assert.equal(await page.locator('.pmdoc .flow table tr').count(), 4);
  assert.equal(await page.locator('.pmdoc .flow table tr:first-child td').count(), 5);
  const widths = await page.evaluate(() => [...document.querySelectorAll('.pmdoc .flow table tr:first-child td')].map((td) => Math.round(td.getBoundingClientRect().width)));
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 2, 'the columns share the width of the text evenly');
  assert.ok(Math.abs(widths.reduce((a, b) => a + b) - 624) <= 4, 'the table is as wide as the text (6.5 in)');
});

test('a picture: inserted from a file, resized, wrapped, described', async () => {
  await fresh(['Text before the picture.']);
  await page.keyboard.press('Enter');
  const data = await bigPng(page);
  await choose(page, () => act(page, 'insert-picture'), [{ name: 'chart.png', type: 'image/png', data }]);
  await page.waitForSelector('.pmdoc .flow .imgbox img');
  await drawn(page);
  const img = async () => { let found = null; const walk = (n) => { if (n.type === 'image') found = n; (n.content || []).forEach(walk); }; walk(await docJson(page)); return found; };
  let a = (await img()).attrs;
  assert.match(a.src, /^data:image\/png;base64,/);
  assert.equal(Math.round(a.w / a.h * 100), 200, 'the picture keeps its shape');
  assert.equal(a.w, 180, '240 px at 96 px per inch is 180 pt');
  assert.equal(await page.isHidden('#rtabs [data-tab="picture"]'), false);
  await act(page, 'picture-props');
  assert.equal(await dialogTitle(page), 'Picture');
  await field(page, 'w', 3); await field(page, 'alt', 'A blue chart');
  await ok(page);
  a = (await img()).attrs;
  assert.equal(a.w, 216); assert.equal(a.h, 108, 'the height follows the width');
  assert.equal(a.alt, 'A blue chart');
  await tab(page, 'picture');
  await tool(page, 'wrap-right');
  assert.equal((await img()).attrs.wrap, 'right');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.pmdoc .flow .imgbox')).float), 'right');
  await tool(page, 'picture-fit');
  assert.equal(Math.round((await img()).attrs.w), 468, 'as wide as the text: 6.5 in');
  // dragging a corner handle resizes it
  await tool(page, 'wrap-inline');
  const h = await page.locator('.pmdoc .flow .imgh-se').boundingBox();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await page.mouse.down(); await page.mouse.move(h.x - 200, h.y - 100, { steps: 5 }); await page.mouse.up(); await drawn(page);
  a = (await img()).attrs;
  assert.ok(a.w < 400 && a.w > 250, `narrower after the drag (${a.w})`);
  assert.equal(Math.round(a.w / a.h * 100), 200);
  await page.keyboard.press('Delete'); await drawn(page);
  assert.equal(await page.locator('.pmdoc .flow .imgbox').count(), 0);
});

test('links, bookmarks and jumping to a bookmark', async () => {
  await fresh(['Go to the site or the end.', ...Array.from({ length: 50 }, (_, i) => `filler ${i}`), 'The end is here.']);
  await select(page, 'site');
  await key(page, 'Mod+k');
  assert.equal(await dialogTitle(page), 'Link');
  await field(page, 'href', 'example.com/page');
  await ok(page);
  assert.equal((await run('site')).marks.link.href, 'https://example.com/page');
  assert.equal(await page.locator('.pmdoc .flow a').first().getAttribute('href'), 'https://example.com/page');
  await select(page, 'The end', { collapse: 'start' });
  await act(page, 'bookmark');
  assert.equal(await dialogTitle(page), 'Bookmarks');
  await dlg(page).locator('input[type=text]').fill('Ending');
  await ok(page);
  await select(page, 'the end');
  await act(page, 'link');
  await field(page, 'place', '#Ending');
  await ok(page);
  assert.equal((await run('the end')).marks.link.href, '#Ending');
  // Ctrl+click follows the link inside the document
  await ev(page, () => { window.insys.app.doc.el.scrollTop = 0; });
  const at = await page.locator('.pmdoc .flow a', { hasText: 'the end' }).boundingBox();
  await page.keyboard.down('Control'); await page.mouse.click(at.x + 5, at.y + at.height / 2); await page.keyboard.up('Control'); await drawn(page);
  assert.equal(await page.textContent('#stPage'), 'Page 2 of 2');
  assert.ok(await ev(page, () => window.insys.app.doc.el.scrollTop > 300), 'the page scrolled to the bookmark');
  // remove the link again
  await select(page, 'site', { collapse: 'end' });
  await ev(page, () => window.insys.target().exec(window.insys.commands.setLink(null)));
  assert.deepEqual((await run('site')).marks, {});
});

test('symbols, the date, a line across the page and changing case', async () => {
  await fresh(['price: ']);
  await act(page, 'symbol');
  await page.locator('.symgrid button', { hasText: '€' }).first().click();
  if (await page.locator('#dialogs .dlg').count()) await page.keyboard.press('Escape');
  await drawn(page);
  await page.keyboard.type('5 on ');
  await act(page, 'date');
  await field(page, 'live', true);
  await ok(page);
  const p = (await paras(page))[0];
  assert.equal(p.text, 'price: €5 on ');
  assert.equal(p.runs[p.runs.length - 1].text, '[field]');
  assert.match(await page.textContent('.pmdoc .flow span.field'), /2\d{3}/);
  await act(page, 'rule');
  assert.ok((await paras(page)).some((x) => x.pPr.border && x.pPr.border.bottom), 'the line is a paragraph border, as in Word');
  await toEnd(page); await page.keyboard.type('make me LOUD'); await drawn(page);
  await select(page, 'make me LOUD');
  await tool(page, 'case'); await pick(page, 'UPPERCASE');
  assert.ok((await texts(page)).includes('MAKE ME LOUD'));
  await key(page, 'Shift+F3');
  assert.ok((await texts(page)).some((t) => t === 'make me loud' || t === 'Make Me Loud' || t === 'Make me loud'));
});

test('copy and paste inside the app keeps the formatting; pasted web text is cleaned up', async () => {
  await fresh(['Keep this bold word.', '']);
  await select(page, 'bold'); await tool(page, 'bold');
  await select(page, 'this bold word');
  await key(page, 'Mod+c');
  await toEnd(page);
  await key(page, 'Mod+v');
  const last = (await paras(page)).at(-1);
  assert.equal(last.text, 'this bold word');
  assert.deepEqual(last.runs.map((r) => [r.text, Object.keys(r.marks)]), [['this ', []], ['bold', ['bold']], [' word', []]]);
  // text from a web page: a heading, a list, a table, and things that must not come along
  const outside = []; page.on('request', (r) => { if (!/^(http:\/\/(127\.0\.0\.1|localhost)|data:|blob:)/.test(r.url())) outside.push(r.url()); });
  await page.keyboard.press('Enter');
  await page.evaluate(() => {
    const html = '<meta charset="utf-8"><h2 style="color:#333">Web heading</h2><p>Some <b>strong</b> and <i>slanted</i> text <script>window.hacked = 1</script><img src="https://example.com/track.gif" onerror="window.hacked = 2"></p><ul><li>one</li><li>two</li></ul><table><tr><td>x</td><td>y</td></tr></table>';
    const dt = new DataTransfer(); dt.setData('text/html', html); dt.setData('text/plain', 'Web heading');
    window.insys.mainEd().view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await drawn(page); await drawn(page);
  const all = await paras(page);
  assert.equal(all.find((p) => p.text === 'Web heading').style, 'Heading2');
  const mixed = all.find((p) => p.text.startsWith('Some strong'));
  assert.ok(mixed.runs.find((r) => r.text === 'strong').marks.bold && mixed.runs.find((r) => r.text === 'slanted').marks.italic);
  const m = await markers(page);
  assert.deepEqual([m[all.findIndex((p) => p.text === 'one')], m[all.findIndex((p) => p.text === 'two')]], ['•', '•']);
  assert.equal(await page.locator('.pmdoc .flow table td').count(), 2);
  assert.equal(await page.evaluate(() => window.hacked), undefined, 'nothing in the pasted text was run');
  assert.deepEqual(outside, [], 'and nothing was asked of another computer');
  assert.equal(await page.locator('.pmdoc .flow img[src^="http"]').count(), 0, 'pictures on other computers are not fetched');
  // plain text with line breaks becomes paragraphs
  await toEnd(page);
  await page.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'line one\nline two'); window.insys.mainEd().view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
  await drawn(page);
  assert.deepEqual((await texts(page)).slice(-2).map((t) => t.replace(/^.*(line (one|two))$/, '$1')), ['line one', 'line two']);
});

test('the format painter copies the look of one piece of text onto another', async () => {
  await fresh(['source words', 'target words']);
  await select(page, 'source'); await tool(page, 'bold'); await tool(page, 'italic');
  await tool(page, 'painter');
  assert.equal(await pressed('painter'), true);
  const box = await page.evaluate(() => { const p = [...document.querySelectorAll('.pmdoc .flow p')][1]; const r = document.createRange(); r.setStart(p.firstChild, 0); r.setEnd(p.firstChild, 6); const b = r.getBoundingClientRect(); return { x1: b.left + 1, x2: b.right - 1, y: b.top + b.height / 2 }; });
  await page.mouse.move(box.x1, box.y); await page.mouse.down(); await page.mouse.move(box.x2, box.y, { steps: 4 }); await page.mouse.up();
  await drawn(page); await drawn(page);
  assert.deepEqual(Object.keys((await run('target')).marks).sort(), ['bold', 'italic']);
  assert.equal(await pressed('painter'), false);
});

test('nothing went wrong in the page while all this was done', () => {
  assert.deepEqual(app.errors, []);
});
