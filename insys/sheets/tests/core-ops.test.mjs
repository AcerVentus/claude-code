// Editing a workbook: recalculation, structure changes, sort, filter, fill, paste, find, undo.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as ops from '../app/js/core/ops.js';
import { formatValue, changeDecimals, editText } from '../app/js/core/numfmt.js';
import { parseInput } from '../app/js/core/values.js';
import { shiftFormula, cycleAbsolute } from '../app/js/core/formula.js';
import { book, type, val, fx, rng, grid, column } from './helpers-core.mjs';
import { parseRanges, parseGroups, formatRanges, toBlocks } from '../app/vendor/suite/ranges.js';

test('typing: numbers, dates, percentages, text and formulas', () => {
  const wb = book({ A1: '12', A2: '1,234.5', A3: '25%', A4: '2024-02-29', A5: '3/15/2024', A6: '6:30 PM', A7: "'007", A8: 'hello', A9: 'TRUE', A10: '=A1*2', A11: '$1,200', A12: '1e3', A13: '-5', A14: '(5)', A15: '1/2' });
  assert.deepEqual(column(wb, 'A1:A14'), [12, 1234.5, 0.25, 45351, 45366, 0.7708333333333334, '007', 'hello', true, 24, 1200, 1000, -5, -5]);
  assert.equal(wb.sheet.styleAt(2, 0).fmt, '0%');
  assert.ok(/y/.test(wb.sheet.styleAt(3, 0).fmt));
  assert.equal(typeof val(wb, 'A15'), 'number', 'a date or a fraction, never text');
  assert.equal(parseInput('=').v, '=');
  assert.equal(parseInput('abc').v, 'abc');
});

test('recalculation follows chains, and circles are reported', () => {
  const wb = book({ A1: '1', A2: '=A1+1', A3: '=A2+1', B1: '=SUM(A1:A3)' });
  assert.equal(val(wb, 'B1'), 6);
  type(wb, wb.sheet, { A1: '10' });
  assert.equal(val(wb, 'B1'), 33);
  type(wb, wb.sheet, { C1: '=C2', C2: '=C1' });
  assert.equal(val(wb, 'C1'), '#CIRC!');
  assert.equal(wb.circular, true);
  type(wb, wb.sheet, { C2: '5' });
  assert.equal(val(wb, 'C1'), 5);
  assert.equal(wb.circular, false);
});

test('a long chain of formulas does not overflow', () => {
  const cells = { A1: '1' };
  for (let i = 2; i <= 20000; i++) cells[`A${i}`] = `=A${i - 1}+1`;
  const wb = book(cells);
  assert.equal(val(wb, 'A20000'), 20000);
});

test('array formulas spill, and report when they are blocked', () => {
  const wb = book({ A1: '=SEQUENCE(3,2)', D1: '=SUM(A1#)' });
  assert.deepEqual(grid(wb, 'A1:B3'), [[1, 2], [3, 4], [5, 6]]);
  assert.equal(val(wb, 'D1'), 21);
  type(wb, wb.sheet, { B2: 'x' });
  assert.equal(val(wb, 'A1'), '#SPILL!');
  assert.equal(val(wb, 'A2'), null);
  type(wb, wb.sheet, { B2: '' });
  assert.deepEqual(grid(wb, 'A1:B3'), [[1, 2], [3, 4], [5, 6]]);
  type(wb, wb.sheet, { A1: '=SEQUENCE(2)' });
  assert.deepEqual(grid(wb, 'A1:B3'), [[1, null], [2, null], [null, null]]);
});

test('inserting and deleting rows and columns moves references', () => {
  const wb = book({ A1: '1', A2: '2', A3: '3', B1: '=SUM(A1:A3)', B2: '=A3*2', C5: '=$A$2+A2' });
  ops.insertRows(wb, wb.sheet, 1, 2);
  assert.equal(fx(wb, 'B1'), 'SUM(A1:A5)');
  assert.equal(fx(wb, 'B4'), 'A5*2');
  assert.equal(fx(wb, 'C7'), '$A$4+A4');
  assert.equal(val(wb, 'B1'), 6);
  ops.deleteRows(wb, wb.sheet, 1, 2);
  assert.equal(fx(wb, 'B1'), 'SUM(A1:A3)');
  ops.deleteRows(wb, wb.sheet, 2, 1);
  assert.equal(fx(wb, 'B1'), 'SUM(A1:A2)');
  assert.equal(val(wb, 'B2'), '#REF!');
  wb.undo();
  assert.equal(fx(wb, 'B2'), 'A3*2');
  assert.equal(val(wb, 'B2'), 6);
  ops.insertCols(wb, wb.sheet, 0, 1);
  assert.equal(fx(wb, 'C1'), 'SUM(B1:B3)');
  ops.deleteCols(wb, wb.sheet, 0, 1);
  assert.equal(fx(wb, 'B1'), 'SUM(A1:A3)');
  wb.undo(); wb.undo();
  assert.equal(fx(wb, 'B1'), 'SUM(A1:A3)');
  assert.equal(val(wb, 'B1'), 6);
});

test('deleting a column and undoing brings every cell back', () => {
  const wb = book({ A1: 'a', B1: 'b', C1: 'c', D1: '=B1&C1', B2: '5', C2: '=B2*2' });
  const before = JSON.stringify(grid(wb, 'A1:D2'));
  ops.deleteCols(wb, wb.sheet, 1, 1);
  assert.equal(val(wb, 'C1'), '#REF!');
  wb.undo();
  assert.equal(JSON.stringify(grid(wb, 'A1:D2')), before);
  assert.equal(fx(wb, 'D1'), 'B1&C1');
  wb.redo();
  assert.equal(val(wb, 'B1'), 'c');
});

test('references to other sheets survive renaming, and break when the sheet goes', () => {
  const wb = book({ A1: '5' });
  ops.addSheet(wb, 'Two');
  type(wb, wb.sheets[1], { A1: '=Sheet1!A1*2' });
  ops.renameSheet(wb, wb.sheets[0], 'My data');
  assert.equal(fx(wb, 'A1', wb.sheets[1]), "'My data'!A1*2");
  assert.equal(val(wb, 'A1', wb.sheets[1]), 10);
  ops.deleteSheet(wb, wb.sheets[0]);
  assert.equal(val(wb, 'A1', wb.sheets[0]), '#REF!');
  wb.undo();
  assert.equal(val(wb, 'A1', wb.sheets[1]), 10);
  assert.throws(() => ops.renameSheet(wb, wb.sheets[1], 'my DATA'), /already/);
  assert.throws(() => ops.renameSheet(wb, wb.sheets[1], 'a/b'), /cannot contain/);
  ops.deleteSheet(wb, wb.sheets[1]);
  assert.throws(() => ops.deleteSheet(wb, wb.sheets[0]), ops.OpError);
});

test('sorting keeps rows together and moves formulas with them', () => {
  const wb = book({ A1: 'Name', B1: 'Score', C1: 'Double', A2: 'Cy', B2: '30', C2: '=B2*2', A3: 'ann', B3: '10', C3: '=B3*2', A4: 'Bob', B4: '20', C4: '=B4*2', A5: 'Dee', B5: '10', C5: '=B5*2' });
  ops.sortRange(wb, wb.sheet, rng('A1:C5'), [{ col: 0 }], true);
  assert.deepEqual(column(wb, 'A1:A5'), ['Name', 'ann', 'Bob', 'Cy', 'Dee']);
  assert.deepEqual(column(wb, 'C2:C5'), [20, 40, 60, 20]);
  assert.equal(fx(wb, 'C3'), 'B3*2');
  ops.sortRange(wb, wb.sheet, rng('A1:C5'), [{ col: 1, desc: true }, { col: 0, desc: true }], true);
  assert.deepEqual(column(wb, 'A2:A5'), ['Cy', 'Bob', 'Dee', 'ann']);
  wb.undo();
  assert.deepEqual(column(wb, 'A2:A5'), ['ann', 'Bob', 'Cy', 'Dee']);
});

test('sort order: numbers, then text, then TRUE and FALSE, then errors, blanks last', () => {
  const wb = book({ A1: 'b', A2: '10', A3: 'TRUE', A4: '=1/0', A6: 'A', A7: '2', A8: 'FALSE' });
  ops.sortRange(wb, wb.sheet, rng('A1:A8'), [{ col: 0 }], false);
  assert.deepEqual(column(wb, 'A1:A8'), [2, 10, 'A', 'b', false, true, '#DIV/0!', null]);
  ops.sortRange(wb, wb.sheet, rng('A1:A8'), [{ col: 0, desc: true }], false);
  assert.deepEqual(column(wb, 'A1:A8'), ['#DIV/0!', true, false, 'b', 'A', 10, 2, null]);
});

test('filter hides rows, SUBTOTAL skips them, and removing the filter shows them again', () => {
  const wb = book({ A1: 'Fruit', B1: 'Qty', A2: 'apple', B2: '5', A3: 'pear', B3: '7', A4: 'apple', B4: '1', A5: 'fig', B5: '20', D1: '=SUBTOTAL(9,B2:B5)', D2: '=SUM(B2:B5)' });
  const s = wb.sheet;
  ops.setFilter(wb, s, rng('A1:B5'));
  assert.deepEqual(ops.filterValues(wb, s, 0).map((x) => x.text ?? x.value ?? x), ['apple', 'fig', 'pear']);
  ops.setFilterColumn(wb, s, 0, { kind: 'values', values: ['apple'], blanks: false });
  assert.deepEqual([...s.hiddenRows.keys()].sort(), [2, 4]);
  assert.equal(val(wb, 'D1'), 6);
  assert.equal(val(wb, 'D2'), 33);
  ops.setFilterColumn(wb, s, 1, { kind: 'custom', and: true, tests: [{ op: 'greaterThan', val: '2' }] });
  assert.deepEqual([...s.hiddenRows.keys()].sort(), [2, 3, 4]);
  ops.setFilterColumn(wb, s, 0, null);
  assert.deepEqual([...s.hiddenRows.keys()].sort(), [3]);
  ops.setFilterColumn(wb, s, 1, { kind: 'top', top: true, percent: false, val: 2 });
  assert.deepEqual([...s.hiddenRows.keys()].sort(), [1, 3]);
  ops.setFilter(wb, s, null);
  assert.equal(s.hiddenRows.size, 0);
  wb.undo();
  assert.deepEqual([...s.hiddenRows.keys()].sort(), [1, 3]);
});

test('fill continues series and shifts formulas', () => {
  const wb = book({ A1: '1', A2: '2', B1: '5', B2: '10', C1: 'Mon', D1: 'Jan', E1: 'Item 1', F1: '=A1*2', G1: '2024-01-31', H1: 'x', I1: '7', J1: 'Q1' });
  const s = wb.sheet;
  ops.fillRange(wb, s, rng('A1:B2'), rng('A1:B6'));
  assert.deepEqual(column(wb, 'A1:A6'), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(column(wb, 'B1:B6'), [5, 10, 15, 20, 25, 30]);
  ops.fillRange(wb, s, rng('C1:J1'), rng('C1:J4'));
  assert.deepEqual(column(wb, 'C1:C4'), ['Mon', 'Tue', 'Wed', 'Thu']);
  assert.deepEqual(column(wb, 'D1:D4'), ['Jan', 'Feb', 'Mar', 'Apr']);
  assert.deepEqual(column(wb, 'E1:E4'), ['Item 1', 'Item 2', 'Item 3', 'Item 4']);
  assert.equal(fx(wb, 'F4'), 'A4*2');
  assert.deepEqual(column(wb, 'G1:G4'), [45322, 45323, 45324, 45325]);
  assert.deepEqual(column(wb, 'H1:H4'), ['x', 'x', 'x', 'x']);
  assert.deepEqual(column(wb, 'I1:I4'), [7, 7, 7, 7], 'a single number is copied, as in Excel');
  assert.deepEqual(column(wb, 'J1:J4'), ['Q1', 'Q2', 'Q3', 'Q4']);
  ops.fillRange(wb, s, rng('A1:A2'), rng('A1:D2'));
  assert.deepEqual(grid(wb, 'A1:D2'), [[1, 1, 1, 1], [2, 2, 2, 2]]);
  wb.undo();
  assert.equal(val(wb, 'C1'), 'Mon');
});

test('copy and paste: formulas shift, cut moves and keeps references pointing at the moved cells', () => {
  const wb = book({ A1: '1', A2: '2', B1: '=A1*10', B2: '=A2*10', D1: '=B1+1' });
  const s = wb.sheet;
  let clip = ops.copyCells(wb, s, rng('B1:B2'));
  ops.pasteCells(wb, s, rng('C1'), clip, {});
  assert.equal(fx(wb, 'C1'), 'B1*10');
  assert.equal(val(wb, 'C2'), 200);
  ops.pasteCells(wb, s, rng('E5'), clip, { mode: 'values' });
  assert.equal(fx(wb, 'E5'), null);
  assert.deepEqual(column(wb, 'E5:E6'), [10, 20]);
  ops.pasteCells(wb, s, rng('G1'), clip, { transpose: true });
  assert.deepEqual(grid(wb, 'G1:H1'), [[val(wb, 'G1'), val(wb, 'H1')]]);
  clip = ops.copyCells(wb, s, rng('B1:B2'), true);
  ops.pasteCells(wb, s, rng('B10'), clip, {});
  assert.equal(val(wb, 'B1'), null);
  assert.equal(fx(wb, 'B10'), 'A1*10');
  assert.equal(fx(wb, 'D1'), 'B10+1');
  assert.equal(val(wb, 'D1'), 11);
  ops.pasteText(wb, s, 14, 0, 'x\t5\n"multi\nline"\t=1+1\n');
  assert.deepEqual(grid(wb, 'A15:B16'), [['x', 5], ['multi\nline', 2]]);
});

test('pasting one cell over a selection fills the selection', () => {
  const wb = book({ A1: '=ROW()' });
  const clip = ops.copyCells(wb, wb.sheet, rng('A1'));
  ops.pasteCells(wb, wb.sheet, rng('B2:C3'), clip, {});
  assert.deepEqual(grid(wb, 'B2:C3'), [[2, 2], [3, 3]]);
});

test('formats: bold, borders, clearing, and merging', () => {
  const wb = book({ A1: '1', B1: '2', A2: '3' });
  const s = wb.sheet;
  ops.formatRange(wb, s, rng('A1:B2'), { bold: true, fill: '#ffff00' });
  assert.equal(s.styleAt(1, 1).bold, true);
  ops.formatRange(wb, s, rng('A1'), { bold: null });
  assert.equal(s.styleAt(0, 0).bold, undefined);
  assert.equal(s.styleAt(0, 0).fill, '#ffff00');
  ops.setBorders(wb, s, rng('A1:B2'), 'outer', { style: 'thin', color: '#000000' });
  assert.ok(s.styleAt(0, 0).border.t && s.styleAt(0, 0).border.l && !s.styleAt(0, 0).border.b);
  assert.ok(s.styleAt(1, 1).border.b && s.styleAt(1, 1).border.r && !s.styleAt(1, 1).border.t);
  ops.formatRange(wb, s, { r1: 0, c1: 3, r2: 1048575, c2: 3 }, { italic: true });
  assert.equal(s.styleAt(5000, 3).italic, true);
  assert.equal(s.rows.length < 100, true, 'formatting a whole column does not make a million cells');
  ops.clearRange(wb, s, rng('A1:B2'), 'formats');
  assert.deepEqual(s.styleAt(0, 0), {});
  assert.equal(val(wb, 'A1'), 1);
  ops.mergeCells(wb, s, rng('A1:B2'));
  assert.equal(val(wb, 'B1'), null);
  assert.equal(s.merges.length, 1);
  ops.unmergeCells(wb, s, rng('A1'));
  assert.equal(s.merges.length, 0);
  wb.undo(); wb.undo();
  assert.equal(val(wb, 'B1'), 2);
});

test('find and replace', () => {
  const wb = book({ A1: 'Apple pie', A2: 'apple', A3: '=LEN("apple")', B1: 'pineapple' });
  const s = wb.sheet;
  assert.equal(ops.findAll(wb, { text: 'apple' }).length, 3);
  assert.equal(ops.findAll(wb, { text: 'apple', matchCase: true }).length, 2);
  assert.equal(ops.findAll(wb, { text: 'apple', wholeCell: true }).length, 1);
  assert.equal(ops.findAll(wb, { text: 'apple', inFormulas: true }).length, 4);
  const n = ops.replaceIn(wb, ops.findAll(wb, { text: 'apple' }), { text: 'apple' }, 'pear');
  assert.equal(n, 3);
  assert.deepEqual([val(wb, 'A1'), val(wb, 'A2'), val(wb, 'B1')], ['pear pie', 'pear', 'pinepear']);
  assert.equal(val(wb, 'A3'), 5);
  wb.undo();
  assert.equal(val(wb, 'A1'), 'Apple pie');
});

test('names, duplicates and text to columns', () => {
  const wb = book({ A1: '1', A2: '2', A3: '2', A4: '1', B1: 'a,b', B2: 'c,d,e' });
  const s = wb.sheet;
  ops.defineName(wb, 'Nums', 'Sheet1!$A$1:$A$4');
  type(wb, s, { F1: '=SUM(Nums)' });
  assert.equal(val(wb, 'F1'), 6);
  assert.throws(() => ops.defineName(wb, 'A1', 'Sheet1!$A$1'), /cell reference/);
  assert.throws(() => ops.defineName(wb, 'bad name', 'Sheet1!$A$1'), /no spaces/);
  ops.insertRows(wb, s, 0, 1);
  assert.equal(wb.names.get('nums').ref, 'Sheet1!$A$2:$A$5');
  assert.equal(val(wb, 'F2'), 6);
  ops.deleteName(wb, 'Nums');
  assert.equal(val(wb, 'F2'), '#NAME?');
  wb.undo(); wb.undo();
  const removed = ops.removeDuplicates(wb, s, rng('A1:A4'), [0], false);
  assert.equal(removed, 2);
  assert.deepEqual(column(wb, 'A1:A4'), [1, 2, null, null]);
  ops.textToColumns(wb, s, rng('B1:B2'), ',');
  assert.deepEqual(grid(wb, 'B1:D2'), [['a', 'b', null], ['c', 'd', 'e']]);
});

test('hiding, sizes and freezing are undoable', () => {
  const wb = book({ A1: '1' });
  const s = wb.sheet;
  ops.setColWidths(wb, s, [0, 2], 150);
  ops.setRowHeights(wb, s, [1], 40);
  ops.setHidden(wb, s, 'rows', 3, 5, true);
  ops.setHidden(wb, s, 'cols', 1, 1, true);
  ops.setFreeze(wb, s, 1, 2);
  assert.equal(s.colWidth(2), 150); assert.equal(s.rowHeight(1), 40); assert.equal(s.rowHeight(4), 0); assert.equal(s.colWidth(1), 0);
  assert.deepEqual(s.freeze, { rows: 1, cols: 2 });
  for (let i = 0; i < 5; i++) wb.undo();
  assert.equal(s.colWidth(2), s.defColW); assert.equal(s.rowHeight(4), s.defRowH); assert.deepEqual(s.freeze, { rows: 0, cols: 0 });
});

test('number formats', () => {
  const f = (v, code) => formatValue(v, code).text;
  assert.equal(f(1234.567, '#,##0.00'), '1,234.57');
  assert.equal(f(-1234.567, '#,##0.00;[Red](#,##0.00)'), '(1,234.57)');
  assert.match(formatValue(-1, '0;[Red]0').color, /^#[0-9a-f]{6}$/);
  assert.ok(!formatValue(1, '0;[Red]0').color);
  assert.equal(f(0.256, '0.0%'), '25.6%');
  assert.equal(f(45351, 'yyyy-mm-dd'), '2024-02-29');
  assert.equal(f(45351, 'dddd d mmmm yyyy'), 'Thursday 29 February 2024');
  assert.equal(f(45351.75, 'm/d/yy h:mm AM/PM'), '2/29/24 6:00 PM');
  assert.equal(f(60, 'yyyy-mm-dd'), '1900-02-29');
  assert.equal(f(1.5, '[h]:mm:ss'), '36:00:00');
  assert.equal(f(0.5, '# ?/?'), ' 1/2');
  assert.equal(f(1234567, '0.00E+00'), '1.23E+06');
  assert.equal(f(1.005, '0.00'), '1.01');
  assert.equal(f(2.5, '0'), '3');
  assert.equal(f(-2.5, '0'), '-3');
  assert.equal(f(0.1 + 0.2, 'General'), '0.3');
  assert.equal(f(123456789012, 'General'), '1.23457E+11');
  assert.equal(f(1e-12, 'General'), '1E-12');
  assert.equal(f(1234.5, '$#,##0.00'), '$1,234.50');
  assert.equal(f(5, '000'), '005');
  assert.equal(f('abc', '0.00'), 'abc');
  assert.equal(f('abc', '@" pcs"'), 'abc pcs');
  assert.equal(f(1234567, '#,##0,"k"'), '1,235k');
  assert.equal(f(0, '0.00;-0.00;"-"'), '-');
  assert.equal(f(true, '0.00'), 'TRUE');
  assert.equal(changeDecimals('0.00', 1), '0.000');
  assert.equal(changeDecimals('#,##0.0', -1), '#,##0');
  assert.equal(changeDecimals('General', 1, 1.5), '0.00');
  assert.equal(editText(0.253, '0%'), '25.3%');
  assert.equal(editText(45351, 'd mmm yy'), '2024-02-29');
});

test('formula text helpers', () => {
  assert.equal(shiftFormula('A1+$B$2+C$3+$D4', 2, 1), 'B3+$B$2+D$3+$D6');
  assert.equal(shiftFormula('SUM(A1:B2)&"A1"', 1, 0), 'SUM(A2:B3)&"A1"');
  assert.equal(shiftFormula('A1', -1, 0), '#REF!');
  assert.equal(cycleAbsolute('A1'), '$A$1');
  assert.equal(cycleAbsolute('$A$1'), 'A$1');
  assert.equal(cycleAbsolute('A$1'), '$A1');
  assert.equal(cycleAbsolute('$A1'), 'A1');
});

test('wrong formulas are refused with a reason, and the cell keeps what it had', () => {
  const wb = book({ A1: '5' });
  let res;
  wb.transact('t', () => { res = wb.enter(wb.sheet, 0, 0, '=SUM(1,'); });
  assert.equal(res.ok, false);
  assert.ok(res.message.length > 5);
  assert.equal(val(wb, 'A1'), 5);
  wb.transact('t', () => { res = wb.enter(wb.sheet, 0, 0, '=NOPE(1)'); });
  assert.equal(res.ok, true);
  assert.equal(val(wb, 'A1'), '#NAME?');
});

test('ranges as people type them: 2-5, 8 (the suite\'s shared reader)', () => {
  const R = (t, n = 10) => parseRanges(t, n);
  assert.deepEqual(R('2-5, 8'), [1, 2, 3, 4, 7]);
  assert.deepEqual(R('8, 2-3, 3, 2'), [1, 2, 7], 'sorted, each number once');
  assert.deepEqual(R('1 - 3'), [0, 1, 2]);
  assert.deepEqual(R('1\u20133; 5 to 6'), [0, 1, 2, 4, 5]);
  assert.deepEqual(R('2:4'), [1, 2, 3], 'the colon of a spreadsheet range is understood');
  assert.deepEqual(R('9-'), [8, 9]);
  assert.deepEqual(R('-2'), [0, 1]);
  for (const bad of ['', ' ', '0', '11', '5-2', 'x', '1-2-3', '-', '2,,x']) assert.equal(R(bad), null, `"${bad}" is not a range`);
  assert.deepEqual(parseGroups('1-3, 3-4, 9', 10), [[0, 1, 2], [2, 3], [8]]);
  assert.equal(parseGroups('1-30', 10), null);
  assert.equal(formatRanges([0, 1, 2, 4, 7, 8]), '1-3, 5, 8-9');
  assert.deepEqual(toBlocks([0, 1, 2, 4, 7, 8]), [[0, 2], [4, 4], [7, 8]]);
  assert.deepEqual(toBlocks([]), []);
});

test('several blocks of rows or columns are deleted as one step', () => {
  const wb = book({ A1: 'r1', A2: 'r2', A3: 'r3', A4: 'r4', A5: 'r5', A6: 'r6', B1: '=A6', C1: 'c', D1: 'd', E1: '=SUM(C1:D1)&A1' });
  const steps = wb.undoStack.length;
  ops.deleteBlocks(wb, wb.sheet, 'rows', [[1, 2], [4, 4]]);
  assert.deepEqual(column(wb, 'A1:A6'), ['r1', 'r4', 'r6', null, null, null]);
  assert.equal(fx(wb, 'B1'), 'A3', 'a formula follows the cell it points at');
  assert.equal(wb.undoStack.length, steps + 1, 'one step to undo');
  assert.equal(wb.undoStack[wb.undoStack.length - 1].label, 'Delete rows');
  wb.undo();
  assert.deepEqual(column(wb, 'A1:A6'), ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']);
  assert.equal(fx(wb, 'B1'), 'A6');
  // the order the blocks are given in does not matter
  ops.deleteBlocks(wb, wb.sheet, 'cols', [[3, 3], [0, 1]]);
  assert.equal(val(wb, 'A1'), 'c');
  assert.equal(val(wb, 'B1'), '#REF!');
  wb.undo();
  assert.equal(val(wb, 'E1'), '0r1');
  ops.deleteBlocks(wb, wb.sheet, 'rows', [[5, 5]]);
  assert.equal(wb.undoStack[wb.undoStack.length - 1].label, 'Delete row');
});
