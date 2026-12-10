// The window, driven like a person would: typing, formulas, moving around, copy and paste, undo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, val, fx, style, shown, values, activeCell, selection, cellPoint, clickCell, dragSelect, select, typeRows, fill, ok, dialogGone, toastText, painted } from './helpers-ui.mjs';

let app, page;
before(async () => { app = await launch(); page = app.page; });
after(async () => { await app?.close(); });
const fresh = () => page.evaluate(() => window.insysApp.newBook());
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test('a new window shows an empty workbook, ready to type in', async () => {
  assert.equal(await page.title(), 'Book1 - InSys Sheets');
  assert.equal(await page.textContent('#statusHint'), 'Ready');
  assert.equal(await page.inputValue('#nameBox'), 'A1');
  assert.deepEqual(await page.evaluate(() => window.insysApp.wb().sheets.map((s) => s.name)), ['Sheet1']);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), '#177a48');
});

test('typing fills cells; Tab moves right, Enter goes back to the first column of the next row', async () => {
  await fresh();
  await clickCell(page, 'A1');
  await typeRows(page, 'A1', [['Item', 'Price', 'Qty'], ['Tea', '4.50', '3'], ['Milk', '1.2', '10']]);
  assert.deepEqual(await values(page, 'A1:C3'), [['Item', 'Price', 'Qty'], ['Tea', 4.5, 3], ['Milk', 1.2, 10]]);
  assert.equal(await activeCell(page), 'A4');
  assert.match(await page.title(), /Book\d+ • - InSys Sheets/);
});

test('what is typed is understood: numbers, percents, money, dates, times, text', async () => {
  await fresh();
  await typeRows(page, 'A1', [['1,234.5'], ['45%'], ['$12.50'], ['2026-03-15'], ['3/15/2026'], ['9:30'], ['TRUE'], ['007'], ["'123"], ['1e3'], ['(5)']]);
  assert.deepEqual((await values(page, 'A1:A11')).map((r) => r[0]), [1234.5, 0.45, 12.5, 46096, 46096, 0.3958333333333333, true, 7, '123', 1000, -5]);
  assert.equal(await shown(page, 'A2'), '45%');
  assert.equal(await shown(page, 'A3'), '$12.50');
  assert.equal(await shown(page, 'A4'), '2026-03-15');
  assert.equal(await shown(page, 'A6'), '9:30');
});

test('a formula can be typed, and cells can be picked with the mouse and with the arrow keys', async () => {
  await fresh();
  await fill(page, 'A1', [[10, 20], [30, 40], [50, 60]]);
  await select(page, 'D1');
  await page.keyboard.type('=a1+b1*2');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'D1'), 50);
  assert.equal(await fx(page, 'D1'), 'A1+B1*2');
  // pointing with the mouse: click a cell, then drag over a range
  await page.keyboard.type('=');
  await clickCell(page, 'A2');
  assert.equal(await page.inputValue('#cellEditor'), '=A2');
  await page.keyboard.type('+sum(');
  await dragSelect(page, 'A1:B3');
  assert.equal(await page.inputValue('#cellEditor'), '=A2+sum(A1:B3');
  await page.keyboard.press('Enter');
  assert.equal(await fx(page, 'D2'), 'A2+SUM(A1:B3)', 'the open bracket is closed and the name is put in capitals');
  assert.equal(await val(page, 'D2'), 240);
  // pointing with the arrow keys
  await select(page, 'C3');
  await page.keyboard.type('=');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.inputValue('#cellEditor'), '=A3');
  await page.keyboard.type('*');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+ArrowUp');
  assert.equal(await page.inputValue('#cellEditor'), '=A3*B2:B3');
  await page.keyboard.press('Escape');
  assert.equal(await val(page, 'C3'), null, 'Escape leaves the cell as it was');
  assert.equal(await page.inputValue('#fxInput'), '');
});

test('while typing a function its name is suggested and its arguments are shown; F4 switches a reference', async () => {
  await fresh();
  await select(page, 'B2');
  await page.keyboard.type('=vlo');
  await page.waitForSelector('#fnList:not([hidden])');
  assert.equal(await page.textContent('#fnList .it.on b'), 'VLOOKUP');
  await page.keyboard.press('Tab');
  assert.equal(await page.inputValue('#cellEditor'), '=VLOOKUP(');
  await page.waitForSelector('#fnHint:not([hidden])');
  assert.match(await page.textContent('#fnHint'), /VLOOKUP\(.*table/i);
  await page.keyboard.type('A1');
  await page.keyboard.press('F4');
  assert.equal(await page.inputValue('#cellEditor'), '=VLOOKUP($A$1');
  await page.keyboard.press('F4');
  assert.equal(await page.inputValue('#cellEditor'), '=VLOOKUP(A$1');
  await page.keyboard.press('Escape');
});

test('a formula that cannot be read is refused with a message, and the editor stays open to fix it', async () => {
  await fresh();
  await select(page, 'A1');
  await page.keyboard.type('=SUM(1,,');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('+*2');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.dlg');
  assert.match(await page.textContent('.dlg h2'), /cannot be used/);
  await ok(page);
  await dialogGone(page);
  assert.equal(await page.evaluate(() => window.insysApp.editor.active), true);
  await page.keyboard.press('Escape');
  assert.equal(await val(page, 'A1'), null);
  // an unknown function name is accepted, as in Excel, and shows #NAME?
  await page.keyboard.type('=NOSUCH(1)');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'A1'), '#NAME?');
});

test('errors show as Excel shows them, and dependent cells update as soon as a value changes', async () => {
  await fresh();
  await typeRows(page, 'A1', [['10', '0', '=A1/B1'], ['5', '=A1*2', '=IFERROR(C1,"none")']]);
  assert.deepEqual(await values(page, 'C1:C2'), [['#DIV/0!'], ['none']]);
  await select(page, 'B1');
  await page.keyboard.type('4');
  await page.keyboard.press('Enter');
  assert.deepEqual(await values(page, 'B2:C2'), [[20, 2.5]]);
  await select(page, 'A1');
  await page.keyboard.type('100');
  await page.keyboard.press('Enter');
  assert.deepEqual(await values(page, 'B2:C2'), [[200, 25]]);
});

test('F2 edits in place, the formula bar edits too, Delete clears, and Ctrl+Z and Ctrl+Y undo and redo', async () => {
  await fresh();
  await typeRows(page, 'A1', [['Hello']]);
  await select(page, 'A1');
  await page.keyboard.press('F2');
  await page.keyboard.type(' world');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'A1'), 'Hello world');
  await select(page, 'A1');
  await page.click('#fxInput');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'A1'), 'Hello world!');
  await select(page, 'A1');
  await page.keyboard.press('Delete');
  assert.equal(await val(page, 'A1'), null);
  await page.keyboard.press(`${mod}+z`);
  assert.equal(await val(page, 'A1'), 'Hello world!');
  await page.keyboard.press(`${mod}+z`);
  assert.equal(await val(page, 'A1'), 'Hello world');
  await page.keyboard.press(`${mod}+y`);
  assert.equal(await val(page, 'A1'), 'Hello world!');
  assert.equal(await page.getAttribute('#btnUndo', 'title'), 'Undo Typing');
  await page.click('#btnUndo'); await page.click('#btnUndo'); await page.click('#btnUndo');
  assert.equal(await val(page, 'A1'), null);
  assert.equal(await page.isDisabled('#btnUndo'), true);
});

test('the arrow keys, Ctrl+arrows, Shift, Home, End, Page Down and Ctrl+A move and select as in Excel', async () => {
  await fresh();
  await fill(page, 'B2', [[1, 2, 3], [4, 5, 6], [7, 8, 9]]);
  await select(page, 'B2');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowDown');
  assert.equal(await activeCell(page), 'C3');
  await page.keyboard.press(`${mod}+ArrowDown`);
  assert.equal(await activeCell(page), 'C4');
  await page.keyboard.press(`${mod}+ArrowRight`);
  assert.equal(await activeCell(page), 'D4');
  await page.keyboard.press(`${mod}+ArrowUp`);
  assert.equal(await activeCell(page), 'D2');
  await page.keyboard.press(`${mod}+Shift+ArrowLeft`);
  assert.deepEqual(await selection(page), [1, 1, 1, 3]);
  await page.keyboard.press('Shift+ArrowDown');
  assert.deepEqual(await selection(page), [1, 1, 2, 3]);
  await page.waitForFunction(() => /Sum: 21.*Average: 3\.5.*Count: 6/.test(document.getElementById('statusStats').textContent));
  await page.keyboard.press(`${mod}+a`);
  assert.deepEqual(await selection(page), [1, 1, 3, 3], 'first the block of data');
  await page.keyboard.press(`${mod}+a`);
  assert.deepEqual(await selection(page), [0, 0, 1048575, 16383], 'then the whole sheet');
  await page.keyboard.press(`${mod}+Home`);
  assert.equal(await activeCell(page), 'A1');
  await page.keyboard.press(`${mod}+End`);
  assert.equal(await activeCell(page), 'D4');
  await page.keyboard.press('Home');
  assert.equal(await activeCell(page), 'A4');
  await page.keyboard.press('PageDown');
  assert.ok((await page.evaluate(() => window.insysApp.grid.sel.active.r)) > 15);
  // the name box jumps to a cell or a range
  await page.fill('#nameBox', 'C3:D4');
  await page.press('#nameBox', 'Enter');
  assert.deepEqual(await selection(page), [2, 2, 3, 3]);
  await page.fill('#nameBox', 'ZZ1000');
  await page.press('#nameBox', 'Enter');
  assert.equal(await activeCell(page), 'ZZ1000');
});

test('copy and paste with the keyboard: formulas follow, cut moves, and values-only drops the formula', async () => {
  await fresh();
  await fill(page, 'A1', [[1, 10], [2, 20], [3, 30]]);
  await typeRows(page, 'C1', [['=A1+B1']]);
  await select(page, 'C1');
  await page.keyboard.press(`${mod}+c`);
  await select(page, 'C2:C3');
  await page.keyboard.press(`${mod}+v`);
  assert.deepEqual(await values(page, 'C1:C3'), [[11], [22], [33]]);
  assert.equal(await fx(page, 'C3'), 'A3+B3');
  // paste values only
  await select(page, 'C1:C3');
  await page.keyboard.press(`${mod}+c`);
  await select(page, 'E1');
  await page.keyboard.press(`${mod}+Shift+v`);
  await page.waitForFunction(() => { const wb = window.insysApp.wb(); return wb.valueAt(wb.sheet, 2, 4) !== null; }); // this paste asks the system for the clipboard, which answers a moment later
  assert.deepEqual(await values(page, 'E1:E3'), [[11], [22], [33]]);
  assert.equal(await fx(page, 'E2'), null);
  // cut and paste moves the cells, and formulas that point at them follow
  await select(page, 'A1:A3');
  await page.keyboard.press(`${mod}+x`);
  await select(page, 'G1');
  await page.keyboard.press(`${mod}+v`);
  assert.deepEqual(await values(page, 'A1:A3'), [[null], [null], [null]]);
  assert.deepEqual(await values(page, 'G1:G3'), [[1], [2], [3]]);
  assert.equal(await fx(page, 'C2'), 'G2+B2');
  assert.deepEqual(await values(page, 'C1:C3'), [[11], [22], [33]]);
  // text from another program lands as cells
  await page.evaluate(() => navigator.clipboard.writeText('x\ty\n1\t2'));
  await select(page, 'A6');
  await page.keyboard.press(`${mod}+v`);
  assert.deepEqual(await values(page, 'A6:B7'), [['x', 'y'], [1, 2]]);
});

test('dragging the small square of the selection fills a series; Ctrl+D fills down', async () => {
  await fresh();
  await fill(page, 'A1', [[1, 'Mon', '=A1*2'], [2, 'Tue', '']]);
  await select(page, 'A1:B2');
  await painted(page);
  const from = await cellPoint(page, 'B2'), to = await cellPoint(page, 'B6');
  const hx = from.box.left + from.box.width - 1, hy = from.box.top + from.box.height - 1;
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx, (hy + to.y) / 2); await page.mouse.move(to.x, to.y); await page.mouse.up();
  assert.deepEqual(await values(page, 'A1:B6'), [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat']]);
  await select(page, 'C1:C6');
  await page.keyboard.press(`${mod}+d`);
  assert.deepEqual((await values(page, 'C1:C6')).map((r) => r[0]), [2, 4, 6, 8, 10, 12]);
  assert.equal(await fx(page, 'C6'), 'A6*2');
});

test('Ctrl+Enter puts what was typed into every selected cell', async () => {
  await fresh();
  await fill(page, 'A1', [[1], [2], [3]]);
  await select(page, 'B1:B3');
  await page.keyboard.type('=A1*10');
  await page.keyboard.press(`${mod}+Enter`);
  assert.deepEqual(await values(page, 'B1:B3'), [[10], [20], [30]]);
});

test('a formula that spills fills the cells below it, and says so when something is in the way', async () => {
  await fresh();
  await fill(page, 'A1', [[3], [1], [2]]);
  await typeRows(page, 'C1', [['=SORT(A1:A3)']]);
  assert.deepEqual(await values(page, 'C1:C3'), [[1], [2], [3]]);
  await select(page, 'C2');
  assert.equal(await page.inputValue('#fxInput'), '2');
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'C1'), '#SPILL!');
  await page.keyboard.press(`${mod}+z`);
  assert.deepEqual(await values(page, 'C1:C3'), [[1], [2], [3]]);
});

test('a name typed in the name box names the selection and works in formulas and in the name box', async () => {
  await fresh();
  await fill(page, 'A1', [[5], [6], [7]]);
  await select(page, 'A1:A3');
  await page.fill('#nameBox', 'Scores');
  await page.press('#nameBox', 'Enter');
  assert.match(await toastText(page), /"Scores" now names A1:A3/);
  await typeRows(page, 'C1', [['=SUM(Scores)']]);
  assert.equal(await val(page, 'C1'), 18);
  await select(page, 'E5');
  await page.fill('#nameBox', 'scores');
  await page.press('#nameBox', 'Enter');
  assert.deepEqual(await selection(page), [0, 0, 2, 0]);
  assert.equal(await page.inputValue('#nameBox'), 'Scores');
});

test('nothing was written to the browser console as an error', () => { assert.deepEqual(app.errors, []); });
void style;
