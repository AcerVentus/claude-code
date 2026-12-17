// Saving and opening files: .xlsx written here and by other programs, and .csv.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import * as ops from '../app/js/core/ops.js';
import { writeXlsx } from '../app/js/core/xlsx-write.js';
import { readXlsx, FileError } from '../app/js/core/xlsx-read.js';
import { readCsv, writeCsv, parseDelimited, detectDelimiter, decodeText } from '../app/js/core/csv.js';
import { newChart } from '../app/js/core/chart.js';
import { newPivot, refreshPivot } from '../app/js/core/pivot.js';
import { condFormatAt, isValid } from '../app/js/core/rules.js';
import { formatValue } from '../app/js/core/numfmt.js';
import { book, type, val, fx, rng, grid } from './helpers-core.mjs';

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

/** A workbook that uses every feature the file format code knows about. */
function fullWorkbook() {
  const wb = book({
    A1: 'Region', B1: 'Q1', C1: 'Q2', A2: 'North', B2: '120', C2: '150.5', A3: 'South', B3: '80', C3: '95', A4: 'East', B4: '200', C4: '=B4*1.1',
    A5: 'Total', B5: '=SUM(B2:B4)', C5: '=SUM(C2:C4)', A7: '=SORT(A2:A4)', C7: '=UNIQUE(A2:A4)&"!"', A11: '2024-02-29', B11: '25%', C11: 'TRUE', D11: '=1/0',
    A12: '  spaced ', B12: '=XLOOKUP("South",A2:A4,B2:B4)', C12: '=LET(x,2,x*3)', D12: '=IF(B2>100,"big","small")', A15: 'text <with> "marks" & more', A16: "'0042", A17: 'line one\nline two',
  });
  const s = wb.sheet;
  ops.formatRange(wb, s, rng('A1:C1'), { bold: true, fill: '#e8f5ee', color: '#177a48', align: 'center', border: { b: { style: 'medium', color: '#177a48' } } });
  ops.formatRange(wb, s, rng('B2:C5'), { fmt: '#,##0.00' });
  ops.formatRange(wb, s, rng('A12'), { italic: true, underline: true, strike: true, font: 'Georgia', size: 14, valign: 'top', wrap: true, indent: 1, rotate: -30 });
  ops.formatRange(wb, s, { r1: 0, c1: 13, r2: 1048575, c2: 13 }, { fmt: '0.0%' });
  ops.setColWidths(wb, s, [0], 140);
  ops.setRowHeights(wb, s, [0], 30);
  ops.setHidden(wb, s, 'cols', 7, 7, true);
  ops.setHidden(wb, s, 'rows', 19, 19, true);
  ops.setFreeze(wb, s, 1, 1);
  ops.mergeCells(wb, s, rng('A14:C14'));
  ops.defineName(wb, 'Sales', 'Sheet1!$B$2:$C$4');
  ops.setFilter(wb, s, rng('A1:C4'));
  ops.setFilterColumn(wb, s, 0, { kind: 'values', values: ['North', 'East'], blanks: false });
  ops.setFilterColumn(wb, s, 1, { kind: 'custom', and: true, tests: [{ op: 'greaterThan', val: '50' }, { op: 'lessThan', val: '500' }] });
  wb.transact('more', () => {
    wb.touchMeta(s);
    s.condFormats = [
      { ranges: [rng('B2:C4')], type: 'cellIs', op: 'greaterThan', f1: '100', style: { fill: '#ffe0e0', color: '#990000', bold: true } },
      { ranges: [rng('B2:B4')], type: 'cellIs', op: 'between', f1: '50', f2: '$B$5/2', style: { italic: true }, stopIfTrue: true },
      { ranges: [rng('B2:B4')], type: 'colorScale', points: [{ type: 'min', color: '#ffffff' }, { type: 'percentile', val: 50, color: '#ffeb84' }, { type: 'max', color: '#63be7b' }] },
      { ranges: [rng('C2:C4')], type: 'dataBar', color: '#3fb97a', min: { type: 'min' }, max: { type: 'max' } },
      { ranges: [rng('A2:A4')], type: 'text', textOp: 'contains', text: 'or', style: { italic: true } },
      { ranges: [rng('A2:A4')], type: 'text', textOp: 'beginsWith', text: 'S<"&', style: { strike: true } },
      { ranges: [rng('B2:C4')], type: 'top', rank: 1, percent: false, bottom: true, style: { underline: true } },
      { ranges: [rng('B2:C4')], type: 'average', above: false, equalAverage: true, style: { strike: true } },
      { ranges: [rng('A2:A4'), rng('E2:E4')], type: 'duplicate', style: { fill: '#ffff00' } },
      { ranges: [rng('A2:A4')], type: 'unique', style: { fill: '#ff00ff' } },
      { ranges: [rng('A2:C4')], type: 'expression', f1: '$B2>$C2', style: { fill: '#00ffff' } },
      { ranges: [rng('D2:D9')], type: 'blanks', style: { fill: '#eeeeee' } },
      { ranges: [rng('D2:D12')], type: 'errors', style: { color: '#ff0000' } },
    ];
    s.validations = [
      { ranges: [rng('E2:E21')], type: 'list', f1: '"Yes,No,Maybe"', allowBlank: true, dropdown: true, errorStyle: 'stop', error: 'Pick from the list', errorTitle: 'Oops', showError: true },
      { ranges: [rng('F2:F21')], type: 'whole', op: 'between', f1: '1', f2: '10', allowBlank: true, showError: true, prompt: '1 to 10', promptTitle: 'Number', showPrompt: true, errorStyle: 'warning' },
      { ranges: [rng('G2:G21')], type: 'list', f1: '$A$2:$A$4', allowBlank: false, dropdown: false, showError: true },
      { ranges: [rng('I2:I21')], type: 'decimal', op: 'greaterThanOrEqual', f1: '0.5', allowBlank: true, showError: true },
      { ranges: [rng('J2:J21')], type: 'custom', f1: 'LEN(J2)<5', allowBlank: true, showError: true },
      { ranges: [rng('K2:K21')], type: 'date', op: 'greaterThan', f1: '45000', allowBlank: true, showError: true },
      { ranges: [rng('L2:L21')], type: 'textLength', op: 'lessThanOrEqual', f1: '3', allowBlank: true, showError: true },
    ];
    s.links.set(12 * 16384 + 0, 'https://example.com/a?b=1&c=2');
    s.links.set(12 * 16384 + 1, '#Sheet1!A1');
    s.tabColor = '#3fb97a';
    s.zoom = 1.25;
    for (const t of ['column', 'bar', 'line', 'area', 'pie', 'doughnut', 'scatter']) {
      const ch = newChart(wb, s, t === 'scatter' ? rng('B2:C4') : rng('A1:C4'), t);
      Object.assign(ch, { r: 22 + s.charts.length * 16, c: 1, title: t === 'pie' ? 'Share <Q1> & more' : '', xTitle: t === 'scatter' ? 'X' : '', yTitle: t === 'scatter' ? 'Y' : '', stacked: t === 'area' ? true : t === 'bar' ? 'percent' : false, legend: t === 'line' ? 'bottom' : t === 'bar' ? null : 'right' });
      s.charts.push(ch);
    }
    const combo = newChart(wb, s, rng('A1:C4'), 'column');
    combo.series[1].type = 'line'; combo.series[0].color = '#112233'; combo.c = 10;
    s.charts.push(combo);
  });
  ops.addSheet(wb, "Data & it's more");
  const s2 = wb.sheets[1];
  type(wb, s2, { A1: '=Sheet1!B5*2', A2: '=SUM(Sales)', A3: 'text with "quotes", commas', A4: '=SEQUENCE(2,3)', A8: 'Kind', B8: 'N', A9: 'a', B9: '1', A10: 'b', B10: '2', A11: 'a', B11: '3' });
  ops.setShowGrid(wb, s2, false);
  refreshPivot(wb, s2, 1, { ...newPivot(wb, s2, s2, rng('A8:B11'), 7, 4), rows: ['Kind'], values: [{ field: 'N', agg: 'sum' }] });
  wb.active = 0;
  return wb;
}
function sameBook(a, b) {
  assert.deepEqual(b.sheets.map((s) => s.name), a.sheets.map((s) => s.name));
  a.sheets.forEach((sa, i) => {
    const sb = b.sheets[i];
    const ba = a.bounds(sa), bb = b.bounds(sb);
    for (let r = 0; r < Math.max(ba.rows, bb.rows); r++) for (let c = 0; c < Math.max(ba.cols, bb.cols); c++) {
      const where = `${sa.name} row ${r + 1} column ${c + 1}`;
      const va = a.valueAt(sa, r, c), vb = b.valueAt(sb, r, c);
      assert.deepEqual(vb && vb.code ? vb.code : vb, va && va.code ? va.code : va, where);
      assert.equal(b.formulaAt(sb, r, c), a.formulaAt(sa, r, c), where);
      assert.deepEqual(sb.styleAt(r, c), sa.styleAt(r, c), where);
    }
    const clean = (x) => { const j = JSON.stringify(x, (k, v) => (v === false || v === '' || v === null || k === 'id' || (k === 'op' && v === 'between') || (k === 'errorStyle' && v === 'stop') || (k === 'dropdown' && v === true) ? undefined : v)); return j === undefined ? undefined : JSON.parse(j); };
    for (const key of ['merges', 'freeze', 'filter', 'condFormats', 'validations', 'charts', 'pivots', 'tabColor', 'zoom', 'showGrid']) assert.deepEqual(clean(sb[key]), clean(sa[key]), `${sa.name}: ${key}`);
    for (const key of ['colWidths', 'rowHeights', 'hiddenRows', 'links']) assert.deepEqual([...sb[key]].sort(), [...sa[key]].sort(), `${sa.name}: ${key}`);
    assert.deepEqual([...sb.hiddenCols].sort(), [...sa.hiddenCols].sort());
    assert.equal(sb.styleAt(500, 13).fmt, sa.styleAt(500, 13).fmt, 'column formats');
    assert.deepEqual([sb.defColW, sb.defRowH], [sa.defColW, sa.defRowH]);
  });
  assert.deepEqual([...b.names.values()].map((n) => [n.name, n.ref]), [...a.names.values()].map((n) => [n.name, n.ref]));
  assert.equal(b.active, a.active);
}

test('a workbook saved as .xlsx reads back the same', () => {
  const wb = fullWorkbook();
  const { wb: back, warnings } = readXlsx(writeXlsx(wb));
  assert.deepEqual(warnings, []);
  sameBook(wb, back);
  // and once more, so that nothing drifts on the second save
  sameBook(back, readXlsx(writeXlsx(back)).wb);
  assert.equal(back.dirty, false);
  assert.equal(back.canUndo, false);
});

test('the saved file is laid out as Excel expects', () => {
  const files = unzipSync(writeXlsx(fullWorkbook(), { now: new Date('2024-01-02T03:04:05Z') }));
  const names = Object.keys(files);
  assert.equal(names[0], '[Content_Types].xml');
  for (const need of ['_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/sharedStrings.xml', 'xl/theme/theme1.xml', 'xl/metadata.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/drawings/drawing1.xml', 'xl/charts/chart8.xml', 'customXml/item1.xml', 'docProps/core.xml']) assert.ok(names.includes(need), need);
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /<f>_xlfn\.XLOOKUP\(/);
  assert.match(sheet, /<f>_xlfn\.LET\(_xlpm\.x,2,_xlpm\.x\*3\)<\/f>/);
  assert.match(sheet, /<c r="A7"[^>]* cm="1"[^>]*><f t="array" ref="A7:A9">_xlfn\._xlws\.SORT\(A2:A4\)<\/f>/);
  assert.match(sheet, /<c r="A8"[^>]*t="s"/, 'the cells an array formula fills hold its values');
  assert.match(strFromU8(files['xl/workbook.xml']), /fullCalcOnLoad="1"/);
  assert.match(strFromU8(files['xl/workbook.xml']), /_xlnm\._FilterDatabase/);
  assert.match(strFromU8(files['docProps/core.xml']), /2024-01-02T03:04:05Z/);
  // the order of the parts of a sheet is fixed by the format
  const order = ['<sheetPr', '<dimension', '<sheetViews', '<sheetFormatPr', '<cols', '<sheetData', '<autoFilter', '<mergeCells', '<conditionalFormatting', '<dataValidations', '<hyperlinks', '<pageMargins', '<drawing'];
  const at = order.map((tag) => sheet.indexOf(tag));
  assert.ok(at.every((x) => x >= 0), 'every part is there');
  assert.deepEqual([...at].sort((a, b) => a - b), at);
});

const schemas = process.env.INSYS_OOXML_SCHEMAS;
test('the saved file passes the Office Open XML schemas and opens in openpyxl', { skip: schemas ? false : 'set INSYS_OOXML_SCHEMAS to the folder with sml.xsd to run this' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-xsd-'));
  try {
    const file = path.join(dir, 'full.xlsx');
    fs.writeFileSync(file, writeXlsx(fullWorkbook()));
    const empty = path.join(dir, 'empty.xlsx');
    fs.writeFileSync(empty, writeXlsx(book()));
    const res = spawnSync('python3', [new URL('./validate_xlsx.py', import.meta.url).pathname, schemas, file, empty], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stdout + res.stderr);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

for (const name of ['from-openpyxl.xlsx', 'from-libreoffice.xlsx']) {
  test(`reads ${name}`, () => {
    const { wb, warnings } = readXlsx(fixture(name));
    assert.deepEqual(wb.sheets.map((s) => s.name), ['Sales', 'Notes & more']);
    assert.equal(wb.active, 1);
    const s = wb.sheets[0], n = wb.sheets[1];
    assert.deepEqual(grid(wb, 'A1:E6', s), [['Region', 'Month', 'Units', 'Price', 'Total'], ['North', 45322, 10, 2.5, 25], ['South', 45351, 4, 3.25, 13], ['East', 45382, 7, 1.75, 12.25], ['West', 45412, 12, 2, 24], ['Total', null, 33, null, 74.25]]);
    assert.equal(fx(wb, 'E3', s), 'C3*D3');
    assert.equal(formatValue(val(wb, 'B2', s), s.styleAt(1, 1).fmt).text, 'Jan 2024');
    assert.equal(formatValue(val(wb, 'E2', s), s.styleAt(1, 4).fmt).text, '$25.00');
    assert.equal(formatValue(val(wb, 'B9', s), s.styleAt(8, 1).fmt).text, '2024-05-06 13:30');
    assert.deepEqual([val(wb, 'A9', s), val(wb, 'C9', s), val(wb, 'D9', s), val(wb, 'E9', s), val(wb, 'A10', s)], [true, '#DIV/0!', 'many', 7, '  padded  ']);
    assert.equal(fx(wb, 'E9', s).toUpperCase(), 'XLOOKUP("EAST",A2:A5,C2:C5)');
    assert.equal(fx(wb, 'A11', s), null, 'a formula with a function the app does not have is not kept as a formula');
    assert.ok(warnings.some((w) => /NOSUCHFUNCTION/.test(w)));
    assert.ok(warnings.some((w) => /Comments/.test(w)));
    assert.ok(warnings.some((w) => /Tables/.test(w)));
    const head = s.styleAt(0, 0);
    assert.deepEqual([head.bold, head.color, head.fill, head.align, head.valign, head.wrap, head.font, head.size, head.border.b.style], [true, '#ffffff', '#1f7a48', 'center', 'middle', true, 'Arial', 12, 'medium']);
    const total = s.styleAt(5, 0);
    assert.deepEqual([total.italic, total.underline, total.strike], [true, true, true]);
    assert.deepEqual([s.styleAt(7, 0).fill, s.styleAt(7, 0).indent, s.styleAt(7, 0).rotate], ['#ffff00', 2, 45]);
    assert.equal(s.colWidths.get(0), 140);
    assert.ok(s.hiddenCols.has(5));
    assert.equal(s.rowHeights.get(0), 40);
    assert.equal(s.hiddenRows.get(11), 1);
    assert.deepEqual(s.merges, [{ r1: 12, c1: 0, r2: 13, c2: 2 }]);
    assert.deepEqual(s.freeze, { rows: 1, cols: 1 });
    assert.deepEqual(s.filter.range, { r1: 0, c1: 0, r2: 4, c2: 4 });
    assert.equal(s.tabColor, '#3fb97a');
    assert.equal(s.links.get(15 * 16384), 'https://example.com/page?x=1&y=2');
    assert.deepEqual(s.condFormats.map((r) => r.type), ['cellIs', 'colorScale', 'dataBar', 'expression']);
    assert.equal(condFormatAt(wb, s, 1, 2).fill, '#ffe0e0');
    assert.equal(condFormatAt(wb, s, 2, 2), null);
    assert.equal(condFormatAt(wb, s, 2, 3).fill, '#63be7b');
    assert.equal(condFormatAt(wb, s, 1, 4).bar.frac, 1);
    assert.equal(condFormatAt(wb, s, 1, 0).fill, '#00ffff');
    assert.deepEqual(s.validations.map((v) => [v.type, v.f1, v.f2 === '0' ? undefined : v.f2]), [['list', '"North,South,East,West"', undefined], ['whole', '0', '100']]);
    assert.deepEqual(s.charts.map((c) => [c.type, c.title, c.series.length, c.xTitle, c.yTitle]), [['column', 'Units by region', 1, 'Region', 'Units'], ['line', '', 2, '', ''], ['pie', '', 1, '', '']]);
    assert.equal(s.charts[0].series[0].vals.replace(/'/g, ''), 'Sales!$C$2:$C$5');
    assert.deepEqual([val(wb, 'A1', n), val(wb, 'A2', n), val(wb, 'A3', n)], [74.25, 33, 'Ünïcödé ☃ <tag> & "quotes"']);
    assert.equal(n.showGrid, false);
    assert.equal(n.zoom, 1.5);
    assert.equal(wb.names.get('units').ref, 'Sales!$C$2:$C$5');
    // and it can be saved again and read again
    const again = readXlsx(writeXlsx(wb)).wb;
    assert.deepEqual(grid(again, 'A1:E6', again.sheets[0]), grid(wb, 'A1:E6', s));
    assert.equal(again.sheets[0].charts.length, 3);
  });
}

test('files of other kinds are refused with a reason', () => {
  assert.throws(() => readXlsx(strToU8('just some text')), FileError);
  assert.throws(() => readXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), /password|\.xls/);
  assert.throws(() => readXlsx(zipSync({ 'content.xml': strToU8('<x/>') })), /OpenDocument/);
  assert.throws(() => readXlsx(zipSync({ 'word/document.xml': strToU8('<x/>') })), /not an Excel workbook/);
});

test('shared formulas, inline strings, dates from 1904 and odd files are read', () => {
  const ct = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';
  const rels = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/xl/workbook.xml"/></Relationships>';
  const wbXml = '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="1"/><sheets><sheet name="One" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="Bad">#REF!</definedName><definedName name="_xlnm.Print_Area" localSheetId="0">One!$A$1:$B$2</definedName></definedNames></workbook>';
  const wbRels = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
  const styles = '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts><font><sz val="11"/><name val="Calibri"/></font></fonts><fills><fill><patternFill patternType="none"/></fill></fills><borders><border/></borders><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="0" fontId="0"><alignment horizontal="right"/></xf></cellXfs></styleSheet>';
  const sheet = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
    + '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" ref="B1:B3" si="0">A1*2+$A$1</f><v>3</v></c><c r="C1" t="inlineStr"><is><r><t>rich </t></r><r><t>text</t></r></is></c><c r="D1" s="1"><v>100</v></c></row>'
    + '<row r="2"><c r="A2"><v>2</v></c><c r="B2"><f t="shared" si="0"/><v>5</v></c><c r="C2" t="str"><f>A1&amp;"x"</f><v>1x</v></c><c r="D2" t="d"><v>2024-03-01T12:00:00</v></c></row>'
    + '<row r="3"><c r="A3"><v>3</v></c><c r="B3"><f t="shared" si="0"/><v>7</v></c><c r="C3"><f>[1]Other!A1+1</f><v>42</v></c><c r="D3" t="e"><v>#N/A</v></c><c r="E3" s="2" t="b"><v>1</v></c></row>'
    + '<row><c><v>9</v></c><c><v>8</v></c></row>'
    + '<row r="6"><c r="A6" cm="1"><f t="array" ref="A6:A8">A1:A3*10</f><v>10</v></c></row><row r="7"><c r="A7"><v>20</v></c></row><row r="8"><c r="A8"><v>30</v></c></row>'
    + '</sheetData></worksheet>';
  const bytes = zipSync({ '[Content_Types].xml': strToU8(ct), '_rels/.rels': strToU8(rels), 'xl/workbook.xml': strToU8(wbXml), 'xl/_rels/workbook.xml.rels': strToU8(wbRels), 'xl/styles.xml': strToU8(styles), 'xl/worksheets/sheet1.xml': strToU8(sheet) });
  const { wb, warnings } = readXlsx(bytes);
  assert.deepEqual([fx(wb, 'B1'), fx(wb, 'B2'), fx(wb, 'B3')], ['A1*2+$A$1', 'A2*2+$A$1', 'A3*2+$A$1']);
  assert.deepEqual(grid(wb, 'A1:C3'), [[1, 3, 'rich text'], [2, 5, '1x'], [3, 7, 42]]);
  assert.equal(fx(wb, 'C3'), null);
  assert.equal(val(wb, 'D1'), 100 + 1462, 'a date from a 1904 workbook is moved');
  assert.equal(val(wb, 'D2'), 45352.5);
  assert.equal(val(wb, 'D3'), '#N/A');
  assert.equal(val(wb, 'E3'), true);
  assert.equal(wb.sheet.styleAt(2, 4).align, 'right');
  assert.deepEqual(grid(wb, 'A4:B4'), [[9, 8]], 'cells without an address follow on from the last one');
  assert.deepEqual(grid(wb, 'A6:A8'), [[10], [20], [30]]);
  assert.equal(fx(wb, 'A7'), null);
  assert.equal(wb.names.size, 0);
  assert.equal(warnings.length, 4);
});

test('.csv: delimiters, quotes, encodings, and what is kept as text', () => {
  assert.deepEqual(parseDelimited('a,b\r\n"x, y","say ""hi"""\n\n1,,3\n', ','), [['a', 'b'], ['x, y', 'say "hi"'], [''], ['1', '', '3']]);
  assert.deepEqual(parseDelimited('a,b', ','), [['a', 'b']]);
  assert.deepEqual(parseDelimited('a,', ','), [['a', '']]);
  assert.deepEqual(parseDelimited('"multi\nline",2', ','), [['multi\nline', '2']]);
  assert.equal(detectDelimiter('a;b;c\n1,5;2;3\n'), ';');
  assert.equal(detectDelimiter('a\tb\n1\t2\n'), '\t');
  assert.equal(detectDelimiter('just one column\nof text\n'), ',');
  assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])), 'a');
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0xe9, 0x00])), 'aé');
  assert.equal(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9])), 'café', 'Windows Latin when it is not UTF-8');
  assert.equal(decodeText(strToU8('naïve ☃')), 'naïve ☃');
  const { wb, delimiter } = readCsv('id,when,share,note,sum\n007,2024-02-29,25%,"a, b",=1+2\n12345678901234567890,3/15/2024,1.5,=NOPE(1),x\n');
  assert.equal(delimiter, ',');
  assert.deepEqual(grid(wb, 'A2:E3'), [['007', 45351, 0.25, 'a, b', 3], ['12345678901234567890', 45366, 1.5, '=NOPE(1)', 'x']]);
  assert.equal(formatValue(val(wb, 'C2'), wb.sheet.styleAt(1, 2).fmt).text, '25%');
  const text = writeCsv(wb, wb.sheet);
  assert.equal(text, 'id,when,share,note,sum\r\n007,2024-02-29,25%,"a, b",3\r\n12345678901234567890,2024-03-15,1.5,=NOPE(1),x\r\n');
  assert.deepEqual(grid(readCsv(text).wb, 'A1:E3'), grid(wb, 'A1:E3'));
  assert.equal(writeCsv(wb, wb.sheet, { delimiter: '\t' }).split('\r\n')[1], '007\t2024-02-29\t25%\ta, b\t3');
  assert.equal(writeCsv(book(), book().sheet), '');
});

test('a pivot table and data validation still work after a save and open', () => {
  const { wb } = readXlsx(writeXlsx(fullWorkbook()));
  const s2 = wb.sheets[1];
  assert.deepEqual(grid(wb, 'E8:F11', s2), [['Kind', 'Sum of N'], ['a', 4], ['b', 2], ['Grand Total', 6]]);
  type(wb, s2, { B9: '10' });
  refreshPivot(wb, s2, 1);
  assert.deepEqual(grid(wb, 'E9:F9', s2), [['a', 13]]);
  const s = wb.sheets[0];
  type(wb, s, { E2: 'Yes', E3: 'Nope', F2: '5', F3: '50', G2: 'East', G3: 'West', J2: 'abcd', J3: 'abcdef', L2: 'abc', L3: 'abcd' });
  assert.deepEqual(['E2', 'E3', 'F2', 'F3', 'G2', 'G3', 'J2', 'J3', 'L2', 'L3'].map((ref) => { const p = rng(ref); return isValid(wb, s, p.r1, p.c1); }), [true, false, true, false, true, false, true, false, true, false]);
});
