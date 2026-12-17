// Conditional formatting, data validation, charts and pivot tables, through the real controls.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, val, style, shown, values, activeCell, cellPoint, clickCell, select, typeRows, fill, menu, ok, dialogGone, toastText, pixel, painted, SALES } from './helpers-ui.mjs';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app?.close(); });
const fresh = () => page.evaluate(() => window.insysApp.newBook());
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const sheetState = (fn, arg) => page.evaluate(fn, arg);
/** The look a conditional rule gives a cell right now. */
const ruleLook = (ref) => page.evaluate(async (ref) => { const { condFormatAt } = await import('/js/core/rules.js'); const m = /^([A-Z])(\d+)$/.exec(ref); const wb = window.insysApp.wb(); return condFormatAt(wb, wb.sheet, Number(m[2]) - 1, m[1].charCodeAt(0) - 65); }, ref);
const fillPixel = async (ref) => { await painted(page); const p = await cellPoint(page, ref, { dx: -30, dy: -6 }); return pixel(page, p.x, p.y); };

test('conditional formatting: highlight cells greater than a value, and see it follow the data', async () => {
  await fresh();
  await fill(page, 'A1', SALES);
  await select(page, 'D2:D9');
  await menu(page, 'condfmt', 'cond-gt');
  await page.waitForSelector('.dlg');
  assert.equal(await page.inputValue('.dlg input[aria-label="Applies to"]'), 'D2:D9');
  await page.fill('.dlg input[aria-label="Value"]', '2500');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await ruleLook('D4'), { color: '#9c0006', fill: '#ffc7ce' });
  assert.equal(await ruleLook('D3'), null);
  await select(page, 'F12');
  assert.deepEqual(await fillPixel('D4'), [255, 199, 206], 'the cell is painted with the rule colour');
  assert.deepEqual(await fillPixel('D3'), [255, 255, 255]);
  // change a value: the format follows at once
  await select(page, 'D3');
  await page.keyboard.type('9000');
  await page.keyboard.press('Enter');
  assert.deepEqual(await ruleLook('D3'), { color: '#9c0006', fill: '#ffc7ce' });
});

test('conditional formatting: colour scale, data bars, duplicates, a formula rule, and managing the rules', async () => {
  await fresh();
  await fill(page, 'A1', SALES);
  await select(page, 'C2:C9');
  await menu(page, 'condfmt', 'cond-scale-gyr');
  const low = await ruleLook('C9'), high = await ruleLook('C4');
  assert.equal(low.fill.toLowerCase(), '#63be7b');
  assert.equal(high.fill.toLowerCase(), '#f8696b');
  await select(page, 'D2:D9');
  await menu(page, 'condfmt', 'cond-bar-blue');
  const bar = await ruleLook('D4');
  assert.equal(bar.bar.frac, 1);
  assert.ok(Math.abs((await ruleLook('D2')).bar.frac - 2400 / 4100) < 1e-9);
  await select(page, 'A2:A9');
  await menu(page, 'condfmt', 'cond-duplicate');
  await page.selectOption('.dlg select[aria-label="Format"]', 'green');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await ruleLook('A2'), { color: '#006100', fill: '#c6efce' });
  // a formula rule that colours whole rows
  await select(page, 'A2:D9');
  await menu(page, 'condfmt', 'cond-new');
  await page.selectOption('.dlg select[aria-label="Rule"]', 'formula');
  await page.fill('.dlg input[aria-label="Formula"]', '=$B2="Plums"');
  await page.selectOption('.dlg select[aria-label="Format"]', 'custom');
  await page.check('.dlg .stylebar label:has-text("Bold") input');
  await page.uncheck('.dlg .stylebar label:has-text("Fill") input[type="checkbox"]');
  await page.uncheck('.dlg .stylebar label:has-text("Text") input[type="checkbox"]');
  await ok(page);
  await dialogGone(page);
  assert.equal((await ruleLook('A7')).bold, true);
  assert.equal(await ruleLook('B8'), null, 'a row with another product is left alone');
  // the manager lists the four rules; delete the first one (the formula rule)
  await menu(page, 'condfmt', 'cond-manage');
  await page.waitForSelector('.dlg .listbox .it');
  assert.equal(await page.locator('.dlg .listbox .it').count(), 4);
  assert.match(await page.textContent('.dlg .listbox .it >> nth=0'), /Formula: =\$B2="Plums".*A2:D9/);
  await page.click('.dlg .listbox .it >> nth=0 >> [data-id="rule-delete"]');
  assert.equal(await page.locator('.dlg .listbox .it').count(), 3);
  await page.click('.dlg .buttons button');
  await dialogGone(page);
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.condFormats.length), 3);
  // clear the rules from one column only
  await select(page, 'C2:C9');
  await menu(page, 'condfmt', 'cond-clear');
  assert.equal(await ruleLook('C4'), null);
  assert.ok(await ruleLook('D4'));
});

test('data validation: a list gives a drop-down in the cell, and other entries are refused', async () => {
  await fresh();
  await select(page, 'B2:B5');
  await menu(page, 'data', 'validation');
  await page.waitForSelector('.dlg');
  await page.fill('.dlg input[aria-label="Choices"]', 'Open, In progress, Done');
  await ok(page);
  await dialogGone(page);
  // choose from the drop-down arrow of the cell
  await clickCell(page, 'B2');
  await painted(page);
  const p = await cellPoint(page, 'B2');
  await page.mouse.click(p.box.left + p.box.width - 8, p.box.top + p.box.height - 8);
  await page.waitForSelector('.menu');
  assert.deepEqual(await page.locator('.menu button').allTextContents(), ['Open', 'In progress', 'Done']);
  await page.click('.menu button:has-text("In progress")');
  assert.equal(await val(page, 'B2'), 'In progress');
  // typing something else is refused, and the editor stays open
  await select(page, 'B3');
  await page.keyboard.type('Maybe');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.dlg');
  assert.match(await page.textContent('.dlg'), /Choose one of the values in the list/);
  await ok(page);
  await dialogGone(page);
  assert.equal(await sheetState(() => window.insysApp.editor.active), true);
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.type('done');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'B3'), 'done');
  assert.equal(await sheetState(() => window.insysApp.wb().canUndo), true);
});

test('data validation: a whole number between limits, with a custom message; a warning rule lets the entry through', async () => {
  await fresh();
  await select(page, 'A1:A3');
  await menu(page, 'data', 'validation');
  await page.selectOption('.dlg select[aria-label="Allow"]', 'whole');
  await page.fill('.dlg input[aria-label="Value"]', '1');
  await page.fill('.dlg input[aria-label="Second value"]', '10');
  await page.fill('.dlg .cols >> nth=1 >> input >> nth=0', 'Out of range');
  await page.fill('.dlg .cols >> nth=1 >> input >> nth=1', 'Type a whole number from 1 to 10.');
  await ok(page);
  await dialogGone(page);
  await select(page, 'A1');
  await page.keyboard.type('11');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.dlg');
  assert.equal(await page.textContent('.dlg h2'), 'Out of range');
  assert.match(await page.textContent('.dlg .content'), /Type a whole number from 1 to 10\./);
  await ok(page);
  await dialogGone(page);
  await page.keyboard.press('Escape');
  assert.equal(await val(page, 'A1'), null);
  await page.keyboard.type('7');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'A1'), 7);
  await page.keyboard.type('2.5');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.dlg');
  await ok(page);
  await dialogGone(page);
  await page.keyboard.press('Escape');
  // change the rule of A3 to a warning: the entry is kept and a note is shown
  await select(page, 'A3');
  await menu(page, 'data', 'validation');
  assert.equal(await page.inputValue('.dlg select[aria-label="Allow"]'), 'whole', 'the dialog opens with the rule of the cell');
  await page.selectOption('.dlg .field:has-text("What happens") select', 'warning');
  await ok(page);
  await dialogGone(page);
  await page.keyboard.type('99');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'A3'), 99);
  assert.match(await toastText(page), /Out of range/);
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.validations.length), 2);
  // "Any value" removes the rule
  await select(page, 'A1:A3');
  await menu(page, 'data', 'validation');
  await page.selectOption('.dlg select[aria-label="Allow"]', 'any');
  await ok(page);
  await dialogGone(page);
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.validations.length), 0);
});

test('charts: insert a column chart from the selection, change its kind, move it, and delete it', async () => {
  await fresh();
  await fill(page, 'A1', [['Month', 'Sales', 'Costs'], ['Jan', 120, 80], ['Feb', 150, 90], ['Mar', 90, 70], ['Apr', 180, 110]]);
  await select(page, 'A1:C5');
  await page.click('[data-action="chart"]');
  await page.waitForSelector('.dlg svg.chart');
  assert.equal(await page.inputValue('.dlg input[aria-label="Data range"]'), 'Sheet1!$A$1:$C$5');
  assert.equal(await page.locator('.dlg svg.chart path.bar').count(), 8);
  await page.fill('.dlg .field:has-text("Title") input >> nth=0', 'Sales and costs');
  await ok(page);
  await dialogGone(page);
  await page.waitForSelector('#chartLayer .chartbox svg.chart');
  assert.equal(await page.locator('#chartLayer path.bar').count(), 8);
  assert.equal(await page.textContent('#chartLayer text.title'), 'Sales and costs');
  assert.deepEqual(await page.locator('#chartLayer .legend text').allTextContents(), ['Sales', 'Costs']);
  // the bars follow the numbers
  const heights = () => page.evaluate(() => [...document.querySelectorAll('#chartLayer path.bar')].map((p) => Math.round(p.getBBox().height)));
  const before = await heights();
  await select(page, 'B2');
  await page.keyboard.type('60');
  await page.keyboard.press('Enter');
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.rowHeights.size), 0, 'typing a plain number leaves the row height alone');
  const now = await heights();
  assert.ok(now[0] < before[0] && now[1] === before[1], `the first bar shrank (${before[0]} to ${now[0]})`);
  // hovering shows the values of that month
  const box = await page.locator('#chartLayer .chartbox svg.chart .hit').boundingBox();
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height / 2);
  await page.waitForSelector('#chartLayer .chart-tip:not([hidden])');
  assert.match(await page.textContent('#chartLayer .chart-tip'), /Jan.*Sales.*60.*Costs.*80/);
  await page.mouse.move(5, 5);
  // double click opens the editor: switch to a line chart
  await page.dblclick('#chartLayer .chartbox', { position: { x: 20, y: 12 } });
  await page.waitForSelector('.dlg');
  await page.click('.dlg .charttypes button[data-type="line"]');
  await ok(page);
  await dialogGone(page);
  assert.equal(await page.locator('#chartLayer path.bar').count(), 0);
  assert.equal(await page.locator('#chartLayer path.line').count(), 2);
  // pie: one slice per month
  await page.dblclick('#chartLayer .chartbox', { position: { x: 20, y: 12 } });
  await page.click('.dlg .charttypes button[data-type="pie"]');
  await ok(page);
  await dialogGone(page);
  assert.equal(await page.locator('#chartLayer path.slice').count(), 4);
  // drag it somewhere else
  const was = await sheetState(() => { const c = window.insysApp.wb().sheet.charts[0]; return [c.r, c.c]; });
  const cb = await page.locator('#chartLayer .chartbox').boundingBox();
  const step = await sheetState(() => { const s = window.insysApp.wb().sheet; return { w: s.colWidth(0), h: s.rowHeight(0) }; });
  await page.mouse.move(cb.x + 30, cb.y + 14); await page.mouse.down(); await page.mouse.move(cb.x + 130, cb.y + 100); await page.mouse.move(cb.x + 30 + 2 * step.w, cb.y + 14 + 6 * step.h); await page.mouse.up();
  const is = await sheetState(() => { const c = window.insysApp.wb().sheet.charts[0]; return [c.r, c.c]; });
  assert.deepEqual(is, [was[0] + 6, was[1] + 2]);
  // Delete removes the selected chart, undo brings it back
  await page.keyboard.press('Delete');
  assert.equal(await page.locator('#chartLayer .chartbox').count(), 0);
  await page.keyboard.press(`${mod}+z`);
  assert.equal(await page.locator('#chartLayer .chartbox').count(), 1);
});

test('charts: every kind draws, stacked and combined too, in light and in dark', async () => {
  await fresh();
  await fill(page, 'A1', [['Month', 'Sales', 'Costs'], ['Jan', 120, 80], ['Feb', 150, 90], ['Mar', 90, 70], ['Apr', 180, 110]]);
  const kinds = { column: ['path.bar', 8], bar: ['path.bar', 8], line: ['path.line', 2], area: ['path.area', 2], pie: ['path.slice', 4], doughnut: ['path.slice', 8], scatter: ['circle.dot', 8] };
  for (const [type, [sel, n]] of Object.entries(kinds)) {
    await sheetState((type) => { const a = window.insysApp, wb = a.wb(), s = wb.sheet; const base = { id: 'c1', type, stacked: false, title: type, legend: 'right', xTitle: '', yTitle: '', r: 6, c: 0, dx: 0, dy: 0, w: 460, h: 280, source: 'Sheet1!$A$1:$C$5' };
      const series = type === 'scatter' ? [{ nameRef: 'Sheet1!$C$1', cats: 'Sheet1!$B$2:$B$5', vals: 'Sheet1!$C$2:$C$5' }, { name: 'Twice', cats: 'Sheet1!$B$2:$B$5', vals: 'Sheet1!$B$2:$B$5' }]
        : [{ nameRef: 'Sheet1!$B$1', cats: 'Sheet1!$A$2:$A$5', vals: 'Sheet1!$B$2:$B$5' }, { nameRef: 'Sheet1!$C$1', cats: 'Sheet1!$A$2:$A$5', vals: 'Sheet1!$C$2:$C$5' }];
      a.ops.setSheetList(wb, s, 'charts', [{ ...base, series }], 'chart'); }, type);
    assert.equal(await page.locator(`#chartLayer ${sel}`).count(), n, `${type} chart`);
  }
  // stacked columns: the second series sits on top of the first; a line series can be added to columns
  await sheetState(() => { const a = window.insysApp, wb = a.wb(), s = wb.sheet; const c = s.charts[0]; a.ops.setSheetList(wb, s, 'charts', [{ ...c, type: 'column', stacked: true, series: [{ nameRef: 'Sheet1!$B$1', cats: 'Sheet1!$A$2:$A$5', vals: 'Sheet1!$B$2:$B$5' }, { nameRef: 'Sheet1!$C$1', cats: 'Sheet1!$A$2:$A$5', vals: 'Sheet1!$C$2:$C$5' }] }], 'chart'); });
  const boxes = await page.evaluate(() => [...document.querySelectorAll('#chartLayer path.bar')].slice(0, 2).map((p) => { const b = p.getBBox(); return [Math.round(b.x), Math.round(b.y), Math.round(b.y + b.height)]; }));
  assert.equal(boxes[0][0], boxes[1][0], 'same column');
  assert.ok(boxes[1][2] <= boxes[0][1], 'the second piece ends where the first begins');
  await sheetState(() => { const a = window.insysApp, wb = a.wb(), s = wb.sheet; const c = s.charts[0]; a.ops.setSheetList(wb, s, 'charts', [{ ...c, stacked: false, series: [c.series[0], { ...c.series[1], type: 'line' }] }], 'chart'); });
  assert.equal(await page.locator('#chartLayer path.bar').count(), 4);
  assert.equal(await page.locator('#chartLayer path.line').count(), 1);
  // dark theme: the series colours switch to the dark set
  const light = await page.getAttribute('#chartLayer path.bar >> nth=0', 'fill');
  await menu(page, 'view', 'theme-dark');
  const dark = await page.getAttribute('#chartLayer path.bar >> nth=0', 'fill');
  assert.equal(light, '#257de0'); assert.equal(dark, '#338ced');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await painted(page);
  const p = await cellPoint(page, 'H20');
  assert.deepEqual(await pixel(page, p.x, p.y), [26, 26, 25], 'the sheet itself is dark too');
  await menu(page, 'view', 'theme-light');
});

test('pivot tables: build one from data, change it, refresh it after the data changes, and delete it', async () => {
  await fresh();
  await fill(page, 'A1', SALES);
  await select(page, 'B3');
  await page.click('[data-action="pivot"]');
  await page.waitForSelector('.dlg .fieldlist .it');
  assert.equal(await page.inputValue('.dlg input[aria-label="Source data"]'), 'Sheet1!$A$1:$D$9');
  assert.deepEqual(await page.locator('.dlg .fieldlist .it .grow').allTextContents(), ['Region', 'Product', 'Units', 'Revenue']);
  await page.click('.fieldlist [data-field="Region"] [data-to="rows"]');
  await page.click('.fieldlist [data-field="Product"] [data-to="cols"]');
  await page.click('.fieldlist [data-field="Revenue"] [data-to="values"]');
  await ok(page);
  await dialogGone(page);
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.name), 'Pivot');
  assert.deepEqual(await values(page, 'A1:E6'), [
    ['Region', 'Apples', 'Pears', 'Plums', 'Grand Total'],
    ['East', 3000, null, 2700, 5700], ['North', 2400, 1800, null, 4200], ['South', 4100, 1300, null, 5400], ['West', null, 2500, 1250, 3750],
    ['Grand Total', 9500, 5600, 3950, 19050]]);
  assert.equal((await style(page, 'A1')).bold, true);
  // typing into the pivot table is refused
  await select(page, 'B2');
  await page.keyboard.type('5');
  assert.match(await toastText(page), /belongs to a pivot table/);
  assert.equal(await val(page, 'B2'), 3000);
  // edit: count of units instead, percent of grand total
  await menu(page, 'data', 'pivot-edit');
  await page.waitForSelector('.dlg .pivotgrid');
  await page.selectOption('.dlg .pivotgrid select[title="How to summarise"]', 'average');
  await page.selectOption('.dlg .pivotgrid select[title="Show the values as"]', 'pctTotal');
  await ok(page);
  await dialogGone(page);
  assert.equal(await shown(page, 'E6'), '100.00%');
  assert.ok(Math.abs((await val(page, 'B2')) - 3000 / (19050 / 8)) < 1e-9);
  await page.keyboard.press(`${mod}+z`);
  assert.equal(await val(page, 'B2'), 3000, 'one undo takes the change back');
  // change the source data, then refresh
  await page.click('#sheetTabs .sheettab >> nth=0');
  await select(page, 'D2');
  await page.keyboard.type('3400');
  await page.keyboard.press('Enter');
  await page.click('#sheetTabs .sheettab >> nth=1');
  assert.equal(await val(page, 'B3'), 2400, 'a pivot table changes only when it is refreshed');
  await menu(page, 'data', 'pivot-refresh');
  assert.equal(await val(page, 'B3'), 3400);
  assert.equal(await val(page, 'E6'), 20050);
  // delete from the cell menu
  const p = await cellPoint(page, 'C3');
  await page.mouse.click(p.x, p.y, { button: 'right' });
  await page.click('.menu [data-id="pivot-delete"]');
  assert.deepEqual(await values(page, 'A1:B2'), [[null, null], [null, null]]);
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.pivots.length), 0);
});

test('pivot tables: two row fields with subtotals, a filter, and a table placed on the same sheet', async () => {
  await fresh();
  await fill(page, 'A1', SALES);
  await select(page, 'A1');
  await page.click('[data-action="pivot"]');
  await page.waitForSelector('.dlg .fieldlist .it');
  await page.selectOption('.dlg select[aria-label="Where"]', 'here');
  await page.fill('.dlg input[aria-label="Cell"]', 'G2');
  await page.click('.fieldlist [data-field="Region"] [data-to="rows"]');
  await page.click('.fieldlist [data-field="Product"] [data-to="rows"]');
  await page.click('.fieldlist [data-field="Units"] [data-to="values"]');
  await page.click('.fieldlist [data-field="Product"] [data-to="filters"]');
  await page.click('.dlg .pivotgrid button:has-text("Choose…")');
  await page.uncheck('#dialogs .backdrop:last-child input[data-label="Plums"]');
  await ok(page);
  await page.waitForFunction(() => document.querySelectorAll('#dialogs .backdrop').length === 1);
  assert.match(await page.textContent('.dlg .pivotgrid'), /1 hidden/);
  await ok(page);
  await dialogGone(page);
  assert.equal(await sheetState(() => window.insysApp.wb().sheet.name), 'Sheet1');
  const rows = (await values(page, 'G2:I14')).filter((r) => r.some((v) => v !== null));
  assert.deepEqual(rows, [
    ['Region', 'Product', 'Sum of Units'],
    ['East', 'Apples', 150], ['East Total', null, 150],
    ['North', 'Apples', 120], [null, 'Pears', 80], ['North Total', null, 200],
    ['South', 'Apples', 200], [null, 'Pears', 60], ['South Total', null, 260],
    ['West', 'Pears', 110], ['West Total', null, 110],
    ['Grand Total', null, 720]]);
  // a pivot table may not be put on top of its own data
  await select(page, 'A1');
  await page.click('[data-action="pivot"]');
  await page.selectOption('.dlg select[aria-label="Where"]', 'here');
  await page.fill('.dlg input[aria-label="Cell"]', 'B2');
  await page.click('.fieldlist [data-field="Region"] [data-to="rows"]');
  await ok(page);
  await page.waitForFunction(() => /cover/.test(document.querySelector('.dlg .err').textContent));
  await page.click('.dlg .buttons button:has-text("Cancel")');
  await dialogGone(page);
  assert.equal(await val(page, 'B2'), 'Apples');
});

test('nothing was written to the browser console as an error', () => { assert.deepEqual(app.errors, []); });
void activeCell; void typeRows;
