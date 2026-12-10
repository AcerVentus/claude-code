// Formatting, rows and columns, sheets, sorting, filtering and finding, through the real controls.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, val, fx, style, shown, values, activeCell, selection, cellPoint, clickCell, select, typeRows, fill, menu, ok, dialogGone, toastText, pixel, painted, SALES } from './helpers-ui.mjs';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app?.close(); });
const fresh = () => page.evaluate(() => window.insysApp.newBook());
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const sheetState = (fn) => page.evaluate(fn);

test('the toolbar sets bold, italic, underline, colours, alignment and wrapping, and shows the state of the active cell', async () => {
  await fresh();
  await fill(page, 'A1', [['Title', 'x'], ['Body', 'y']]);
  await select(page, 'A1:B1');
  await page.click('#btnBold'); await page.click('#btnItalic'); await page.click('#btnUnderline');
  await page.click('#btnCenter');
  await page.click('#btnFill'); await page.click('.menu .swatches button[data-color="#fff2cc"]');
  await page.click('#btnTextColor'); await page.click('.menu .swatches button[data-color="#980000"]');
  assert.deepEqual(await style(page, 'B1'), { bold: true, italic: true, underline: true, color: '#980000', fill: '#fff2cc', align: 'center' });
  assert.equal(await page.evaluate(() => document.getElementById('btnBold').classList.contains('on')), true);
  await select(page, 'A2');
  assert.equal(await page.evaluate(() => document.getElementById('btnBold').classList.contains('on')), false);
  // the fill is really painted
  await painted(page);
  const p = await cellPoint(page, 'B1', { dx: 30, dy: -6 });
  assert.deepEqual(await pixel(page, p.x, p.y), [255, 242, 204]);
  // keyboard shortcuts, and turning a format off again
  await select(page, 'A2');
  await page.keyboard.press(`${mod}+b`);
  assert.equal((await style(page, 'A2')).bold, true);
  await page.keyboard.press(`${mod}+b`);
  assert.equal((await style(page, 'A2')).bold, undefined);
  await page.click('#btnWrap');
  assert.equal((await style(page, 'A2')).wrap, true);
  await page.selectOption('#fontName', 'Georgia');
  await page.selectOption('#fontSize', '18');
  assert.deepEqual(await style(page, 'A2'), { font: 'Georgia', size: 18, wrap: true });
  assert.ok((await sheetState(() => window.insysApp.wb().sheet.rowHeight(1))) > 21, 'the row grew for the larger font');
  await select(page, 'A1:B1');
  await page.click('#btnFill'); await page.click('.menu [data-id="none"]');
  assert.equal((await style(page, 'A1')).fill, undefined);
});

test('number formats: the list, currency, percent, thousands, more and fewer decimals', async () => {
  await fresh();
  await fill(page, 'A1', [[1234.567], [0.256], [46096], [0.5]]);
  await select(page, 'A1');
  await page.click('[data-action="fmt-currency"]');
  assert.equal(await shown(page, 'A1'), '$1,234.57');
  await page.click('[data-action="dec-inc"]');
  assert.equal(await shown(page, 'A1'), '$1,234.567');
  await page.click('[data-action="dec-dec"]'); await page.click('[data-action="dec-dec"]');
  assert.equal(await shown(page, 'A1'), '$1,234.6');
  await page.click('[data-action="fmt-comma"]');
  assert.equal(await shown(page, 'A1'), '1,234.57');
  await select(page, 'A2');
  await page.click('[data-action="fmt-percent"]');
  assert.equal(await shown(page, 'A2'), '26%');
  await select(page, 'A3');
  await page.selectOption('#numFmt', 'dddd, mmmm d, yyyy');
  assert.equal(await shown(page, 'A3'), 'Sunday, March 15, 2026');
  await page.selectOption('#numFmt', 'm/d/yyyy');
  assert.equal(await shown(page, 'A3'), '3/15/2026');
  await select(page, 'A4');
  await page.selectOption('#numFmt', '# ?/?');
  assert.equal(await shown(page, 'A4').then((t) => t.trim()), '1/2');
  await page.selectOption('#numFmt', '0.00E+00');
  assert.equal(await shown(page, 'A4'), '5.00E-01');
  await select(page, 'A3');
  assert.equal(await page.inputValue('#numFmt'), 'm/d/yyyy', 'the list follows the active cell');
});

test('Format cells (Ctrl+1) applies a custom number format, font, alignment, fill and borders', async () => {
  await fresh();
  await fill(page, 'B2', [[-5, 7], [3, -1]]);
  await select(page, 'B2:C3');
  await page.keyboard.press(`${mod}+1`);
  await page.waitForSelector('.dlg');
  await page.fill('.dlg input[aria-label="Format code"]', '0.0;[Red]-0.0');
  assert.equal(await page.textContent('.dlg .preview'), '-5.0');
  await page.click('.dlg .seg button:has-text("Font")');
  await page.check('.dlg label.check:has-text("Bold") input');
  await page.click('.dlg .seg button:has-text("Alignment")');
  await page.selectOption('.dlg .field:has-text("Across") select', 'center');
  await page.click('.dlg .seg button:has-text("Fill and borders")');
  await page.selectOption('.dlg .line select >> nth=0', 'outer');
  await page.selectOption('.dlg .line select >> nth=1', 'medium');
  await ok(page);
  await dialogGone(page);
  assert.equal(await shown(page, 'B2'), '-5.0');
  const st = await style(page, 'B2');
  assert.equal(st.fmt, '0.0;[Red]-0.0'); assert.equal(st.bold, true); assert.equal(st.align, 'center');
  assert.deepEqual(st.border, { t: { style: 'medium', color: '#000000' }, l: { style: 'medium', color: '#000000' } });
  assert.deepEqual((await style(page, 'C3')).border, { r: { style: 'medium', color: '#000000' }, b: { style: 'medium', color: '#000000' } });
  // one undo takes the whole dialog back
  await page.keyboard.press(`${mod}+z`);
  assert.deepEqual(await style(page, 'B2'), {});
});

test('borders from the toolbar, merging cells, and the format painter', async () => {
  await fresh();
  await fill(page, 'A1', [['Head', '', ''], [1, 2, 3]]);
  await select(page, 'A2:C2');
  await menu(page, 'borders', 'border-all');
  assert.deepEqual(Object.keys((await style(page, 'B2')).border).sort(), ['b', 'l', 'r', 't']);
  await menu(page, 'borders', 'border-none');
  assert.equal((await style(page, 'B2')).border, undefined);
  await select(page, 'A1:C1');
  await page.click('#btnMerge');
  assert.deepEqual(await sheetState(() => window.insysApp.wb().sheet.merges), [{ r1: 0, c1: 0, r2: 0, c2: 2 }]);
  await clickCell(page, 'B1');
  assert.equal(await activeCell(page), 'A1', 'a click anywhere in the merged block selects the block');
  assert.deepEqual(await selection(page), [0, 0, 0, 2]);
  await page.click('#btnMerge');
  assert.deepEqual(await sheetState(() => window.insysApp.wb().sheet.merges), []);
  // format painter: copy the look of A1 onto A2:C2
  await select(page, 'A1');
  await page.click('#btnBold'); await page.click('#btnItalic');
  await page.click('#btnPaint');
  const a = await cellPoint(page, 'A2'), b = await cellPoint(page, 'C2');
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y); await page.mouse.up();
  await page.waitForFunction(() => !window.insysApp.state.painter); // the painter paints just after the mouse is let go
  assert.deepEqual(await style(page, 'C2'), { bold: true, italic: true });
  assert.equal(await val(page, 'C2'), 3, 'only the format was copied');
});

test('rows and columns: insert and delete from the header menu, resize by dragging, fit by double click, hide and show', async () => {
  await fresh();
  await fill(page, 'A1', [['a', 'b', 'c'], [1, 2, '=A2+B2'], ['A much longer piece of text', 5, 6]]);
  const head = async (kind, index) => page.evaluate(({ kind, index }) => { const g = window.insysApp.grid; g.layout(); const b = document.getElementById('gridCanvas').getBoundingClientRect(); return kind === 'col' ? { x: b.left + g.posX(index) + g.colW(index) / 2, y: b.top + 10, edge: b.left + g.posX(index) + g.colW(index) } : { x: b.left + 12, y: b.top + g.posY(index) + g.rowH(index) / 2, edge: b.top + g.posY(index) + g.rowH(index) }; }, { kind, index });
  // insert a column left of B through the right-click menu of the column header
  let h = await head('col', 1);
  await page.mouse.click(h.x, h.y, { button: 'right' });
  await page.click('.menu [data-id="insert-col-left"]');
  assert.deepEqual(await values(page, 'A1:D2'), [['a', null, 'b', 'c'], [1, null, 2, 3]]);
  assert.equal(await fx(page, 'D2'), 'A2+C2', 'the formula follows its cells');
  h = await head('col', 1);
  await page.mouse.click(h.x, h.y, { button: 'right' });
  await page.click('.menu [data-id="delete-cols"]');
  assert.equal(await fx(page, 'C2'), 'A2+B2');
  // rows
  h = await head('row', 1);
  await page.mouse.click(h.x, h.y, { button: 'right' });
  await page.click('.menu [data-id="insert-row-above"]');
  assert.deepEqual((await values(page, 'A1:A4')).map((r) => r[0]), ['a', null, 1, 'A much longer piece of text']);
  await page.keyboard.press(`${mod}+z`);
  // drag the edge of column B to make it wider
  h = await head('col', 1);
  await page.mouse.move(h.edge, h.y); await page.mouse.down(); await page.mouse.move(h.edge + 30, h.y); await page.mouse.move(h.edge + 60, h.y); await page.mouse.up();
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.colWidth(1)), 148);
  // double click the edge of column A to fit its text
  h = await head('col', 0);
  await page.mouse.dblclick(h.edge, h.y);
  const w = await sheetState(() => window.insysApp.wb().sheet.colWidth(0));
  assert.ok(w > 150 && w < 260, `column A fits its longest text (${w})`);
  // hide and show rows
  await select(page, 'A2:A2');
  await menu(page, 'format', 'hide-rows');
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.rowHeight(1)), 0);
  await select(page, 'A1:A3');
  await menu(page, 'format', 'show-rows');
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.rowHeight(1)), 21);
  // a set width
  await select(page, 'C1');
  await menu(page, 'format', 'col-width');
  await page.fill('.dlg input[type="number"]', '40');
  await ok(page);
  await dialogGone(page);
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.colWidth(2)), 40);
});

test('sheets: add, rename, formulas across sheets by clicking, duplicate, reorder, delete', async () => {
  await fresh();
  await fill(page, 'A1', [[100], [200]]);
  await page.click('[data-action="add-sheet"]');
  assert.deepEqual(await sheetState(() => window.insysApp.wb().sheets.map((s) => s.name)), ['Sheet1', 'Sheet2']);
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.name), 'Sheet2');
  // rename the first sheet by double clicking its tab
  await page.dblclick('#sheetTabs .sheettab >> nth=0');
  await page.fill('#sheetTabs .sheettab input', 'Sales 2026');
  await page.press('#sheetTabs .sheettab input', 'Enter');
  assert.deepEqual(await sheetState(() => window.insysApp.wb().sheets.map((s) => s.name)), ['Sales 2026', 'Sheet2']);
  // on Sheet2, build a formula by clicking over to the other sheet
  await page.click('#sheetTabs .sheettab >> nth=1');
  await select(page, 'B2');
  await page.keyboard.type('=SUM(');
  await page.click('#sheetTabs .sheettab >> nth=0');
  const a = await cellPoint(page, 'A1'), b = await cellPoint(page, 'A2');
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y); await page.mouse.up();
  assert.equal(await page.inputValue('#fxInput'), "=SUM('Sales 2026'!A1:A2");
  await page.keyboard.press('Enter');
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.name), 'Sheet2', 'Enter returns to the sheet of the formula');
  assert.equal(await val(page, 'B2'), 300);
  assert.equal(await fx(page, 'B2'), "SUM('Sales 2026'!A1:A2)");
  // a name that is taken is refused
  await page.dblclick('#sheetTabs .sheettab >> nth=1');
  await page.fill('#sheetTabs .sheettab input', 'sales 2026');
  await page.press('#sheetTabs .sheettab input', 'Enter');
  assert.match(await toastText(page), /already/i);
  // duplicate, move and delete from the tab menu
  await page.click('#sheetTabs .sheettab >> nth=0', { button: 'right' });
  await page.click('.menu button:has-text("Duplicate")');
  assert.deepEqual(await sheetState(() => window.insysApp.wb().sheets.map((s) => s.name)), ['Sales 2026', 'Sales 2026 copy', 'Sheet2']);
  await page.click('#sheetTabs .sheettab >> nth=1', { button: 'right' });
  await page.click('.menu button:has-text("Move right")');
  assert.deepEqual(await sheetState(() => window.insysApp.wb().sheets.map((s) => s.name)), ['Sales 2026', 'Sheet2', 'Sales 2026 copy']);
  await page.click('#sheetTabs .sheettab >> nth=2', { button: 'right' });
  await page.click('.menu button:has-text("Delete")');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await sheetState(() => window.insysApp.wb().sheets.map((s) => s.name)), ['Sales 2026', 'Sheet2']);
  await page.keyboard.press(`${mod}+PageUp`);
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.name), 'Sales 2026');
});

test('sort: the toolbar sorts the block around the active cell and keeps the headings; the dialog sorts by several columns', async () => {
  await fresh();
  await fill(page, 'A1', SALES);
  await select(page, 'D3');
  await menu(page, 'sort', 'sort-za');
  assert.deepEqual((await values(page, 'D1:D9')).map((r) => r[0]), ['Revenue', 4100, 3000, 2700, 2500, 2400, 1800, 1300, 1250]);
  assert.equal(await val(page, 'A2'), 'South', 'whole rows moved together');
  await menu(page, 'sort', 'sort-custom');
  await page.waitForSelector('.dlg');
  assert.match(await page.textContent('.dlg h2'), /Sort A1:D9/);
  await page.selectOption('.dlg select[aria-label="Column"]', { label: 'Region' });
  await page.click('.dlg button:has-text("Add a level")');
  await page.selectOption('.dlg .line >> nth=1 >> select[aria-label="Column"]', { label: 'Units' });
  await page.selectOption('.dlg .line >> nth=1 >> select[aria-label="Order"]', 'desc');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await values(page, 'A2:C9'), [['East', 'Apples', 150], ['East', 'Plums', 90], ['North', 'Apples', 120], ['North', 'Pears', 80], ['South', 'Apples', 200], ['South', 'Pears', 60], ['West', 'Pears', 110], ['West', 'Plums', 40]]);
});

test('filter: pick values from the drop-down, filter by a condition, see the count, and clear', async () => {
  await fresh();
  await fill(page, 'A1', SALES);
  await select(page, 'B4');
  await page.click('#btnFilter');
  await painted(page);
  // the arrow in the heading cell opens the list
  const openArrow = async (ref) => { const p = await cellPoint(page, ref); await page.mouse.click(p.box.left + p.box.width - 8, p.box.top + p.box.height - 8); await page.waitForSelector('.filtermenu'); };
  await openArrow('A1');
  await page.uncheck('.filterlist input[data-value="North"]');
  await page.uncheck('.filterlist input[data-value="West"]');
  await page.click('.filtermenu [data-id="filter-ok"]');
  const visible = () => page.evaluate(() => { const s = window.insysApp.wb().sheet, out = []; for (let r = 1; r <= 8; r++) if (!s.hiddenRows.has(r)) out.push(r + 1); return out; });
  assert.deepEqual(await visible(), [4, 5, 6, 7]);
  assert.equal(await page.textContent('#statusHint'), '4 of 8 rows shown by the filter');
  // a second column narrows it further
  await openArrow('C1');
  await page.click('.filtermenu [data-id="filter-condition"]');
  await page.selectOption('.dlg .line select >> nth=0', 'greaterThan');
  await page.fill('.dlg .line input >> nth=0', '100');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await visible(), [4, 6]);
  // sums in the status bar count only what is shown
  await select(page, 'C2:C9');
  await page.waitForFunction(() => /Sum: 350/.test(document.getElementById('statusStats').textContent));
  // SUBTOTAL skips the filtered rows
  await typeRows(page, 'F1', [['=SUBTOTAL(109,C2:C9)']]);
  assert.equal(await val(page, 'F1'), 350);
  await openArrow('A1');
  await page.click('.filtermenu [data-id="filter-clear"]');
  assert.deepEqual(await visible(), [2, 4, 6, 8]);
  await page.click('#btnFilter');
  assert.deepEqual(await visible(), [2, 3, 4, 5, 6, 7, 8, 9]);
});

test('find and replace: step through the matches, replace one and replace all', async () => {
  await fresh();
  await fill(page, 'A1', [['apple pie', 'Apple'], ['pear', 'apple tart'], ['=LEN("apple")', 'grape']]);
  await select(page, 'A1');
  await page.keyboard.press(`${mod}+f`);
  await page.fill('#findInput', 'apple');
  assert.equal(await page.textContent('#findCount'), '3 found');
  await page.press('#findInput', 'Enter');
  assert.equal(await page.textContent('#findCount'), '1 of 3');
  assert.equal(await activeCell(page), 'A1');
  await page.press('#findInput', 'Enter');
  assert.equal(await activeCell(page), 'B1');
  await page.press('#findInput', 'Enter');
  assert.equal(await activeCell(page), 'B2');
  await page.press('#findInput', 'Shift+Enter');
  assert.equal(await activeCell(page), 'B1');
  await page.fill('#replaceInput', 'plum');
  await page.click('[data-action="replace-one"]');
  assert.equal(await val(page, 'B1'), 'plum');
  await page.click('[data-action="replace-all"]');
  assert.deepEqual(await values(page, 'A1:B2'), [['plum pie', 'plum'], ['pear', 'plum tart']]);
  assert.equal(await fx(page, 'A3'), 'LEN("apple")', 'formulas are left alone unless asked');
  await page.click('[data-action="find-close"]');
  assert.equal(await page.isHidden('#findbar'), true);
});

test('freeze panes keep headings in view while the rest scrolls; zoom changes the size', async () => {
  await fresh();
  await fill(page, 'A1', SALES);
  await menu(page, 'view', 'freeze-row');
  assert.deepEqual(await sheetState(() => window.insysApp.wb().sheet.freeze), { rows: 1, cols: 0 });
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, 2000);
  await painted(page);
  const rows = await sheetState(() => window.insysApp.grid.rows.slice(0, 2).map((o) => o.r));
  assert.equal(rows[0], 0, 'row 1 stays at the top');
  assert.ok(rows[1] > 5, 'the rest scrolled');
  await menu(page, 'view', 'unfreeze');
  assert.deepEqual(await sheetState(() => window.insysApp.wb().sheet.freeze), { rows: 0, cols: 0 });
  await page.click('[data-action="zoom-in"]'); await page.click('[data-action="zoom-in"]');
  assert.equal(await page.textContent('#zoomLabel'), '120%');
  assert.equal(await sheetState(() => window.insysApp.grid.colW(0)), 106);
  await page.click('#zoomLabel'); await page.click('.menu button:has-text("100%")');
  assert.equal(await page.textContent('#zoomLabel'), '100%');
});

test('nothing was written to the browser console as an error', () => { assert.deepEqual(app.errors, []); });
