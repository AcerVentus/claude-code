// Opening and saving files, and the tools around them, through the real controls.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, val, fx, style, shown, values, activeCell, cellPoint, select, fill, menu, ok, dialogGone, toastText, painted, SALES } from './helpers-ui.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'insys-sheets-ui-'));
const schemas = process.env.INSYS_OOXML_SCHEMAS;
let app, page;
before(async () => { app = await launch(); page = app.page; page.setDefaultTimeout(10000); });
after(async () => { await app?.close(); });
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
/** Start again with an empty workbook, whatever the test before left open. */
const fresh = async () => { await page.reload(); await page.waitForSelector('body[data-ready="1"]'); };
const state = (fn, arg) => page.evaluate(fn, arg);
const title = () => page.title();
const tabs = () => page.locator('#sheetTabs .sheettab').allTextContents();
const clearToasts = () => page.evaluate(() => document.getElementById('toasts').replaceChildren());

/** Choose a file in the Open dialog of the browser. */
async function openWith(path, click = () => page.click('[data-action="open"]')) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click()]);
  await chooser.setFiles(path);
}
/** Do something that saves, and return where the saved file was put. */
async function saved(doIt) {
  const [download] = await Promise.all([page.waitForEvent('download'), doIt()]);
  const dir = mkdtempSync(join(tmp, 'saved-'));
  const path = join(dir, download.suggestedFilename());
  await download.saveAs(path);
  return { path, name: download.suggestedFilename() };
}
/** Everything of the workbook that a saved file must bring back. */
const digest = () => page.evaluate(() => {
  const wb = window.insysApp.wb();
  // an empty setting may be written as null, '', false or left out: all of these mean the same
  const tidy = (x) => (Array.isArray(x) ? x.map(tidy) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false).map(([k, v]) => [k, tidy(v)])) : x);
  return tidy(wb.sheets.map((s) => {
    const b = wb.bounds(s), cells = [];
    for (let r = 0; r < b.rows; r++) for (let c = 0; c < b.cols; c++) {
      const v = wb.valueAt(s, r, c), f = wb.formulaAt(s, r, c), st = s.styleAt(r, c);
      if (v !== null || f !== null || Object.keys(st).length) cells.push([r, c, v && v.code ? v.code : v, f, JSON.stringify(st, Object.keys(st).sort())]);
    }
    return {
      name: s.name, cells, merges: s.merges, freeze: s.freeze, filter: s.filter && { ...s.filter, range: window.insysApp.ops.filterExtent(wb, s) }, showGrid: s.showGrid, zoom: s.zoom || 1, tab: s.tabColor || null,
      widths: [...s.colWidths].sort(), heights: [...s.rowHeights].sort(), hiddenRows: [...s.hiddenRows.keys()].sort(), hiddenCols: [...s.hiddenCols].sort(),
      rules: s.condFormats, checks: s.validations, links: [...s.links].sort(),
      charts: s.charts.map((c) => ({ ...c, id: null })), pivots: s.pivots.map((p) => ({ ...p, id: null })),
    };
  }).concat([[...wb.names.values()].map((n) => [n.name, n.ref]).sort()]));
});

test('open a workbook made by another program: sheets, values, formats, charts, and a note about what is not kept', async () => {
  await fresh();
  await openWith(join(here, 'fixtures', 'from-openpyxl.xlsx'));
  await page.waitForFunction(() => document.title.startsWith('from-openpyxl.xlsx'));
  assert.equal(await title(), 'from-openpyxl.xlsx - InSys Sheets');
  assert.deepEqual(await tabs(), ['Sales', 'Notes & more']);
  assert.equal(await state(() => window.insysApp.wb().sheet.name), 'Notes & more', 'the sheet that was in front in the file is in front here');
  assert.equal(await val(page, 'A1'), 74.25);
  assert.equal(await val(page, 'A2'), 33);
  assert.equal(await page.textContent('#zoomLabel'), '150%');
  const note = await page.textContent('#notice');
  assert.match(note, /This file has \d+ things InSys Sheets does not keep or show/);
  await page.click('#notice a:has-text("Show them")');
  const list = await page.locator('.dlg li').allTextContents();
  assert.ok(list.includes('Comments and notes are not kept.') && list.some((t) => t.startsWith('Tables become plain ranges')), list.join(' / '));
  await page.click('.dlg .buttons button');
  await dialogGone(page);
  await page.click('#sheetTabs .sheettab >> nth=0');
  assert.equal(await shown(page, 'E2'), '$25.00');
  assert.equal(await shown(page, 'B2'), 'Jan 2024');
  assert.equal(await fx(page, 'E9'), 'XLOOKUP("East",A2:A5,C2:C5)');
  assert.equal(await val(page, 'E9'), 7);
  assert.deepEqual({ ...(await style(page, 'A1')), border: undefined }, { bold: true, color: '#ffffff', font: 'Arial', size: 12, fill: '#1f7a48', align: 'center', valign: 'middle', wrap: true, border: undefined });
  await page.waitForSelector('#chartLayer .chartbox svg.chart');
  assert.equal(await page.locator('#chartLayer .chartbox').count(), 3);
  assert.equal(await page.textContent('#chartLayer .chartbox >> nth=0 >> text.title'), 'Units by region');
  assert.equal(await page.locator('#btnFilter.on').count(), 1, 'the filter button shows that the sheet has a filter');
  // the note has an x; once dismissed it stays away while this workbook is open
  await page.click('#noticeClose');
  assert.equal(await page.isHidden('#notice'), true);
  await page.click('#sheetTabs .sheettab >> nth=1');
  await page.click('#sheetTabs .sheettab >> nth=0');
  assert.equal(await page.isHidden('#notice'), true, 'changing sheets does not bring the note back');
  // and it is shown again when the file is opened again
  await openWith(join(here, 'fixtures', 'from-openpyxl.xlsx'));
  await page.waitForSelector('#notice:not([hidden])');
  assert.match(await page.textContent('#noticeText'), /This file has \d+ things/);
});

test('change an opened workbook and save it: the saved file is a valid workbook and opens again the same', async () => {
  await fresh();
  await openWith(join(here, 'fixtures', 'from-openpyxl.xlsx'));
  await page.waitForFunction(() => document.title.startsWith('from-openpyxl.xlsx'));
  await page.click('#sheetTabs .sheettab >> nth=0');
  await select(page, 'C2');
  await page.keyboard.type('25');
  await page.keyboard.press('Enter');
  assert.equal(await title(), 'from-openpyxl.xlsx • - InSys Sheets');
  assert.equal(await val(page, 'E6'), 111.75);
  const before = await digest();
  const out = await saved(() => page.click('[data-action="save"]'));
  assert.equal(out.name, 'from-openpyxl.xlsx');
  assert.equal(await title(), 'from-openpyxl.xlsx - InSys Sheets');
  assert.match(await toastText(page), /Saved\./);
  if (schemas) execFileSync('python3', [join(here, 'validate_xlsx.py'), schemas, out.path], { stdio: 'pipe' });
  const py = execFileSync('python3', ['-W', 'ignore', '-c', `
import json, sys, openpyxl
wb = openpyxl.load_workbook(sys.argv[1]); ws = wb["Sales"]
print(json.dumps({"sheets": wb.sheetnames, "C2": ws["C2"].value, "E6": ws["E6"].value, "A1bold": ws["A1"].font.b, "fmt": ws["E2"].number_format, "merged": [str(m) for m in ws.merged_cells.ranges],
  "freeze": ws.freeze_panes, "charts": len(ws._charts), "rules": sum(len(r.rules) for r in ws.conditional_formatting), "checks": len(ws.data_validations.dataValidation), "names": list(wb.defined_names.keys()), "link": ws["A16"].hyperlink.target}))`, out.path]).toString();
  assert.deepEqual(JSON.parse(py), { sheets: ['Sales', 'Notes & more'], C2: 25, E6: '=SUM(E2:E5)', A1bold: true, fmt: '"$"#,##0.00', merged: ['A13:C14'], freeze: 'B2', charts: 3, rules: 4, checks: 2, names: ['Units'], link: 'https://example.com/page?x=1&y=2' });
  await fresh();
  await openWith(out.path);
  await page.waitForFunction(() => document.title.startsWith('from-openpyxl.xlsx'));
  assert.deepEqual(await digest(), before);
});

test('a workbook built here, with rules, a chart, a pivot table and names, survives save and open', async () => {
  await fresh();
  await fill(page, 'A1', SALES);
  await select(page, 'A1:D1');
  await page.click('#btnBold');
  await page.click('[data-menu="fillcolor"]');
  await page.click('.menu .swatches button >> nth=12');
  await select(page, 'D2:D9');
  await page.click('[data-action="fmt-currency"]');
  await menu(page, 'condfmt', 'cond-bar-green');
  await select(page, 'C2:C9');
  await menu(page, 'condfmt', 'cond-top');
  await ok(page);
  await dialogGone(page);
  await select(page, 'B2:B9');
  await menu(page, 'data', 'validation');
  await page.fill('.dlg input[aria-label="Choices"]', 'Apples, Pears, Plums');
  await ok(page);
  await dialogGone(page);
  await select(page, 'D2:D9');
  await page.click('#nameBox');
  await page.keyboard.type('Revenue');
  await page.keyboard.press('Enter');
  await select(page, 'C11');
  await page.keyboard.type('=sum(Revenue)/sum(c2:c9)');
  await page.keyboard.press('Tab');
  await page.keyboard.type('=UNIQUE(A2:A9)');
  await page.keyboard.press('Enter');
  await select(page, 'F1:G1');
  await page.click('#btnMerge');
  await page.keyboard.type('Totals by region');
  await page.keyboard.press('Enter');
  await select(page, 'A2');
  await menu(page, 'view', 'freeze-row');
  await select(page, 'A12');
  await page.keyboard.press(`${mod}+k`);
  await page.fill('.dlg .field:has-text("Address") input', 'example.com/prices');
  await page.fill('.dlg .field:has-text("Text in the cell") input', 'Price list');
  await ok(page);
  await dialogGone(page);
  assert.equal(await val(page, 'A12'), 'Price list');
  await select(page, 'A1:D9');
  await page.click('[data-action="chart"]');
  await page.click('.dlg .charttypes button[data-type="bar"]');
  await ok(page);
  await dialogGone(page);
  await select(page, 'A1');
  await page.click('[data-action="pivot"]');
  await page.click('.fieldlist [data-field="Product"] [data-to="rows"]');
  await page.click('.fieldlist [data-field="Units"] [data-to="values"]');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await values(page, 'A1:B5'), [['Product', 'Sum of Units'], ['Apples', 470], ['Pears', 250], ['Plums', 130], ['Grand Total', 850]]);
  await page.click('#sheetTabs .sheettab >> nth=0');
  assert.deepEqual(await values(page, 'C11:D14'), [[19050 / 850, 'North'], [null, 'South'], [null, 'East'], [null, 'West']]);
  const before = await digest();
  const out = await saved(() => page.keyboard.press(`${mod}+s`));
  assert.equal(out.name, 'Book1.xlsx');
  if (schemas) execFileSync('python3', [join(here, 'validate_xlsx.py'), schemas, out.path], { stdio: 'pipe' });
  await fresh();
  await openWith(out.path);
  await page.waitForFunction(() => document.title.startsWith('Book1.xlsx'));
  assert.equal(await page.isHidden('#notice'), true, 'nothing of our own file is reported as lost');
  assert.deepEqual(await digest(), before);
  // the pivot table that came back can still be refreshed and edited
  await select(page, 'D2');
  await page.keyboard.type('5000');
  await page.keyboard.press('Enter');
  await page.click('#sheetTabs .sheettab >> nth=1');
  await menu(page, 'data', 'pivot-edit');
  await page.click('.fieldlist [data-field="Revenue"] [data-to="values"]');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await values(page, 'A1:C2'), [['Product', 'Sum of Units', 'Sum of Revenue'], ['Apples', 470, 12100]]);
});

test('CSV: open one with semicolons, change it and save it the same way; formulas ask before they are lost', async () => {
  const src = join(tmp, 'prices.csv');
  writeFileSync(src, 'Item;Price;Note\r\nTea;3,5;"says ""hello"""\r\n"Rice; long grain";12;multi\r\n007;1e3;2024-03-05\r\n');
  await fresh();
  await openWith(src);
  await page.waitForFunction(() => document.title.startsWith('prices.csv'));
  assert.deepEqual(await tabs(), ['prices']);
  assert.deepEqual(await values(page, 'A1:C3'), [['Item', 'Price', 'Note'], ['Tea', '3,5', 'says "hello"'], ['Rice; long grain', 12, 'multi']]);
  assert.equal(await val(page, 'A4'), '007', 'leading zeros are kept as text');
  assert.equal(await val(page, 'B4'), 1000);
  assert.equal(await shown(page, 'C4'), '2024-03-05');
  await select(page, 'B2');
  await page.keyboard.type('4');
  await page.keyboard.press('Enter');
  let out = await saved(() => page.click('[data-action="save"]'));
  assert.equal(out.name, 'prices.csv');
  assert.equal(readFileSync(out.path, 'utf8'), '\ufeffItem;Price;Note\r\nTea;4;"says ""hello"""\r\n"Rice; long grain";12;multi\r\n007;1000;2024-03-05\r\n');
  // a formula cannot live in a CSV file: ask first
  await select(page, 'B5');
  await page.keyboard.type('=SUM(B2:B4)');
  await page.keyboard.press('Enter');
  await page.click('[data-action="save"]');
  await page.waitForSelector('.dlg');
  assert.equal(await page.textContent('.dlg h2'), 'Keep this as a CSV file?');
  await page.click('.dlg .buttons button:has-text("Cancel")');
  await dialogGone(page);
  assert.match(await title(), /prices\.csv •/);
  await page.click('[data-action="save"]');
  out = await saved(() => page.click('.dlg .buttons button:has-text("Save as an Excel workbook")'));
  assert.equal(out.name, 'prices.xlsx');
  assert.equal(await title(), 'prices.xlsx - InSys Sheets');
  // and the other way: one sheet of a workbook as CSV, leaving the workbook as it is
  await clearToasts();
  out = await saved(() => menu(page, 'more', 'export-csv'));
  assert.equal(out.name, 'prices.csv');
  assert.match(readFileSync(out.path, 'utf8'), /\r\n;1016;?\r\n$/);
  assert.match(await toastText(page), /Exported prices\.csv/);
  assert.equal(await title(), 'prices.xlsx - InSys Sheets');
});

test('unsaved changes are asked about before another workbook replaces them', async () => {
  await fresh();
  await select(page, 'A1');
  await page.keyboard.type('keep me');
  await page.keyboard.press('Enter');
  assert.match(await title(), /^Book\d+ • - InSys Sheets$/);
  await page.click('[data-action="new"]');
  await page.waitForSelector('.dlg');
  assert.equal(await page.textContent('.dlg h2'), 'Save your changes?');
  await page.click('.dlg .buttons button:has-text("Cancel")');
  await dialogGone(page);
  assert.equal(await val(page, 'A1'), 'keep me');
  // opening a file asks too
  await openWith(join(here, 'fixtures', 'from-libreoffice.xlsx'));
  await page.waitForSelector('.dlg');
  await page.click('.dlg .buttons button:has-text("Cancel")');
  await dialogGone(page);
  assert.equal(await val(page, 'A1'), 'keep me');
  await page.click('[data-action="new"]');
  await page.click('.dlg .buttons button:has-text("Don\'t save")');
  await dialogGone(page);
  assert.equal(await val(page, 'A1'), null);
  assert.match(await title(), /^Book\d+ - InSys Sheets$/);
  // "Save" in the prompt saves first
  await page.keyboard.type('x');
  await page.keyboard.press('Enter');
  await page.click('[data-action="new"]');
  const out = await saved(() => ok(page));
  assert.match(out.name, /^Book\d+\.xlsx$/);
  await dialogGone(page);
  assert.equal(await val(page, 'A1'), null);
});

test('files that cannot be read say why, and the workbook in the window stays', async () => {
  await fresh();
  await fill(page, 'A1', [['still here']]);
  await page.evaluate(() => { window.insysApp.wb().dirty = false; });
  const bad = join(tmp, 'broken.xlsx'); writeFileSync(bad, 'this is not a workbook');
  const old = join(tmp, 'old.xls'); writeFileSync(old, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]));
  const cut = join(tmp, 'cut.xlsx'); writeFileSync(cut, readFileSync(join(here, 'fixtures', 'from-openpyxl.xlsx')).subarray(0, 3000));
  const quiet = app.errors.length;
  for (const [file, re] of [[bad, /damaged or is not a real Excel workbook/], [old, /old Excel file \(\.xls\)/], [cut, /damaged|could not be read|not a real/i]]) {
    await openWith(file);
    await page.waitForSelector('.dlg');
    assert.equal(await page.textContent('.dlg h2'), 'This file could not be opened');
    assert.match(await page.textContent('.dlg .content'), re);
    await ok(page);
    await dialogGone(page);
    assert.equal(await val(page, 'A1'), 'still here');
  }
  app.errors.length = quiet; // the three refusals are logged to the console on purpose
});

test('the same workbook written by LibreOffice opens too', async () => {
  await fresh();
  copyFileSync(join(here, 'fixtures', 'from-libreoffice.xlsx'), join(tmp, 'lo.xlsx'));
  await openWith(join(tmp, 'lo.xlsx'));
  await page.waitForFunction(() => document.title.startsWith('lo.xlsx'));
  await page.click('#sheetTabs .sheettab >> nth=0');
  assert.equal(await val(page, 'E6'), 74.25);
  assert.equal(await shown(page, 'E2'), '$25.00');
  assert.equal(await page.locator('#chartLayer .chartbox').count(), 3);
});

test('a cell can be asked where it is the moment the app says it is ready, before the first frame is drawn', async () => {
  // Asked from inside the page at the very moment the ready mark is set: nothing has been drawn yet.
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (window.__early || !document.body || document.body.dataset.ready !== '1') return;
      try { const b = window.insysApp.grid.cellBox(2, 1); window.__early = { width: b.width, height: b.height, x: b.x, y: b.y }; } catch (e) { window.__early = { error: String(e) }; }
    }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-ready'] });
  });
  await fresh();
  const early = await state(() => window.__early);
  await painted(page);
  const later = await state(() => { const b = window.insysApp.grid.cellBox(2, 1); return { width: b.width, height: b.height, x: b.x, y: b.y }; });
  assert.deepEqual(early, later, 'the answer before the first frame is the answer after it');
  assert.equal(later.width, 88);
});

test('zoom from the status bar and with Ctrl and the wheel', async () => {
  await fresh();
  const width = () => state(() => window.insysApp.grid.cellBox(0, 0).width);
  assert.equal(await width(), 88);
  await page.click('#zoomLabel');
  await page.click('.menu button:has-text("150%")');
  assert.equal(await page.textContent('#zoomLabel'), '150%');
  assert.equal(await width(), 132);
  const p = await cellPoint(page, 'B3');
  await page.mouse.move(p.x, p.y);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, 120); await page.keyboard.up('Control');
  await page.waitForFunction(() => document.getElementById('zoomLabel').textContent !== '150%');
  assert.ok(parseInt(await page.textContent('#zoomLabel'), 10) < 150);
  await menu(page, 'view', 'zoom-actual');
  assert.equal(await page.textContent('#zoomLabel'), '100%');
});

test('the side panel: find a function and put it in the cell, and jump to a name', async () => {
  await fresh();
  await fill(page, 'A1', SALES);
  await state(() => { const a = window.insysApp; a.ops.defineName(a.wb(), 'Units', 'Sheet1!$C$2:$C$9'); });
  if (await page.isHidden('#sidebar')) await menu(page, 'view', 'toggle-sidebar');
  await page.fill('#fnSearch', 'vlook');
  assert.deepEqual(await page.locator('#fnBrowser button b').allTextContents(), ['VLOOKUP']);
  await select(page, 'F2');
  await page.click('#fnBrowser button[data-fn="VLOOKUP"]');
  assert.equal(await page.inputValue('#cellEditor'), '=VLOOKUP(');
  assert.match(await page.textContent('#fnHint'), /VLOOKUP\(/);
  await page.keyboard.type('"Pears",B2:D9,3,FALSE)');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'F2'), 1800);
  await page.click('#sidebar .tab[data-pane="namesPane"]');
  await page.click('#namesList button:has-text("Units")');
  assert.deepEqual(await state(() => { const g = window.insysApp.grid.primary(); return [g.r1, g.c1, g.r2, g.c2]; }), [1, 2, 8, 2]);
  await menu(page, 'view', 'toggle-sidebar');
  assert.equal(await page.isHidden('#sidebar'), true);
});

test('the function dialog, named ranges, paste special, remove duplicates and text to columns', async () => {
  await fresh();
  await fill(page, 'A1', [['Name', 'Town'], ['Ann', 'Oslo'], ['Bob', 'Rome'], ['Ann', 'Oslo'], ['ann', 'OSLO'], ['Cy', 'Oslo']]);
  // insert function
  await select(page, 'D1');
  await page.click('#btnFx');
  await page.fill('.dlg input[aria-label="Search functions"]', 'counta');
  assert.match(await page.textContent('.dlg .fnabout'), /COUNTA\(/);
  await ok(page);
  await dialogGone(page);
  await page.keyboard.type('A:A)');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'D1'), 6);
  // names: add, use, change, delete
  await select(page, 'B2:B6');
  await menu(page, 'data', 'names');
  await page.fill('.dlg input[aria-label="Name"]', 'Towns');
  await page.click('.dlg [data-id="name-save"]');
  assert.deepEqual(await page.locator('.dlg .listbox .it b').allTextContents(), ['Towns']);
  await page.fill('.dlg input[aria-label="Name"]', 'A1');
  await page.click('.dlg .line button:has-text("New")');
  await page.fill('.dlg input[aria-label="Name"]', 'B2');
  await page.click('.dlg [data-id="name-save"]');
  assert.match(await page.textContent('.dlg .err'), /cell/i, 'a name that looks like a cell is refused');
  await page.click('.dlg .buttons button');
  await dialogGone(page);
  await select(page, 'D2');
  await page.keyboard.type('=COUNTIF(Towns,"oslo")');
  await page.keyboard.press('Enter');
  assert.equal(await val(page, 'D2'), 4);
  await menu(page, 'data', 'names');
  await page.click('.dlg .listbox .it');
  await page.fill('.dlg input[aria-label="Refers to"]', 'Sheet1!$B$2:$B$3');
  await page.click('.dlg [data-id="name-save"]');
  await page.click('.dlg .buttons button');
  await dialogGone(page);
  assert.equal(await val(page, 'D2'), 1);
  // paste special: values only, rows and columns swapped
  await select(page, 'D1:D2');
  await page.keyboard.press(`${mod}+c`);
  await select(page, 'F1');
  await menu(page, 'more', 'paste-special');
  await page.check('.dlg input[type="radio"][value="values"]');
  await page.check('.dlg input[name="transpose"]');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await values(page, 'F1:G1'), [[6, 1]]);
  assert.equal(await fx(page, 'F1'), null);
  await page.keyboard.press('Escape');
  // remove duplicates (text is compared without regard to capitals, as in Excel)
  await select(page, 'A1');
  await menu(page, 'data', 'remove-duplicates');
  assert.match(await page.textContent('.dlg'), /Rows of A1:B6/);
  assert.deepEqual(await page.locator('.dlg .listbox label').allTextContents(), ['Column A', 'Column B'], 'a top row of text over rows of text is not taken for headings');
  await page.check('.dlg label:has-text("The first row holds headings") input');
  assert.deepEqual(await page.locator('.dlg .listbox label').allTextContents(), ['Name', 'Town']);
  await ok(page);
  await dialogGone(page);
  assert.match(await toastText(page), /2 duplicate rows were removed/);
  assert.deepEqual(await values(page, 'A1:B6'), [['Name', 'Town'], ['Ann', 'Oslo'], ['Bob', 'Rome'], ['Cy', 'Oslo'], [null, null], [null, null]]);
  await page.keyboard.press(`${mod}+z`);
  assert.equal(await val(page, 'A6'), 'Cy');
  // text to columns
  await fill(page, 'A10', [['red, green ,blue'], ['1,2'], ['plain']]);
  await select(page, 'A10:A12');
  await menu(page, 'data', 'text-to-columns');
  await ok(page);
  await dialogGone(page);
  assert.deepEqual(await values(page, 'A10:C12'), [['red', 'green', 'blue'], [1, 2, null], ['plain', null, null]]);
});

test('printing lays out the sheet with its formats, its rules and its charts', async () => {
  await fresh();
  await page.evaluate(() => { window.printed = 0; window.print = () => { window.printed++; }; });
  await page.click('[data-action="print"]');
  assert.match(await toastText(page), /This sheet is empty/);
  await fill(page, 'A1', [['Month', 'Sales'], ['Jan', 1200.5], ['Feb', -300]]);
  await select(page, 'B2:B3');
  await page.click('[data-action="fmt-currency"]');
  await menu(page, 'condfmt', 'cond-lt');
  await page.fill('.dlg input[aria-label="Value"]', '0');
  await ok(page);
  await dialogGone(page);
  await select(page, 'A1:B3');
  await page.click('[data-action="chart"]');
  await ok(page);
  await dialogGone(page);
  await select(page, 'A1');
  await page.keyboard.press(`${mod}+p`);
  await page.waitForFunction(() => window.printed === 1);
  assert.match(await page.textContent('#printArea h1'), /^Book\d+ - Sheet1$/);
  assert.deepEqual(await page.locator('#printArea tr').evaluateAll((rows) => rows.map((tr) => [...tr.cells].map((td) => td.textContent))), [['Month', 'Sales'], ['Jan', '$1,200.50'], ['Feb', '-$300.00']]);
  const cell = await page.locator('#printArea tr >> nth=2 >> td >> nth=1').evaluate((td) => [td.style.background, td.style.color, td.style.textAlign]);
  assert.deepEqual(cell, ['rgb(255, 199, 206)', 'rgb(156, 0, 6)', 'right']);
  assert.equal(await page.locator('#printArea svg.chart path.bar').count(), 2);
  // on paper only the print area shows
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.isVisible('#printArea table'), true);
  assert.equal(await page.isVisible('#toolbar'), false);
  assert.equal(await page.isVisible('#gridCanvas'), false);
  await page.emulateMedia({ media: null });
});

test('links: Ctrl and click opens the address, and the link can be removed', async () => {
  await fresh();
  await select(page, 'B2');
  await menu(page, 'insert', 'link');
  await ok(page);
  assert.match(await page.textContent('.dlg .err'), /Type an address/);
  await page.fill('.dlg .field:has-text("Address") input', 'javascript:alert(1)');
  await ok(page);
  assert.match(await page.textContent('.dlg .err'), /Only web addresses/);
  await page.fill('.dlg .field:has-text("Address") input', 'ann@example.com');
  await ok(page);
  await dialogGone(page);
  assert.equal(await val(page, 'B2'), 'ann@example.com');
  assert.equal(await state(() => [...window.insysApp.wb().sheet.links.values()][0]), 'mailto:ann@example.com');
  await page.evaluate(() => { window.opened = []; window.open = (...a) => { window.opened.push(a); return null; }; });
  const p = await cellPoint(page, 'B2');
  await page.mouse.click(p.x, p.y);
  assert.deepEqual(await state(() => window.opened), [], 'a plain click only selects the cell');
  await page.keyboard.down(mod); await page.mouse.click(p.x, p.y); await page.keyboard.up(mod);
  assert.deepEqual(await state(() => window.opened), [['mailto:ann@example.com', '_blank', 'noopener']]);
  await page.mouse.move(p.x + 2, p.y + 1);
  await page.waitForSelector('#cellTip:not([hidden])');
  assert.match(await page.textContent('#cellTip'), /mailto:ann@example\.com/);
  await page.keyboard.press(`${mod}+k`);
  assert.equal(await page.textContent('.dlg h2'), 'Change link');
  await page.click('.dlg .buttons button:has-text("Remove link")');
  await dialogGone(page);
  assert.equal(await state(() => window.insysApp.wb().sheet.links.size), 0);
  assert.equal(await val(page, 'B2'), 'ann@example.com');
});

test('the theme follows the system until one is chosen, and the choice is remembered', async () => {
  await fresh();
  await menu(page, 'view', 'theme-system');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await menu(page, 'view', 'theme-dark');
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), '#3fb97a');
  await menu(page, 'view', 'theme-light');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()), '#177a48');
});

test('every tool stays in reach in a narrow window, and text stays readable on fills in the dark theme', async () => {
  await fresh();
  const outside = () => page.evaluate(() => [...document.querySelectorAll('#toolbar > *, #mainbar > *')].filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.left < 0 || b.right > innerWidth + 0.5); }).map((e) => e.id || e.title || e.className));
  for (const width of [1360, 1100, 760]) {
    await page.setViewportSize({ width, height: 840 });
    await painted(page); // the tool row is fitted to the new width before the window is next drawn
    assert.deepEqual(await outside(), [], `at ${width} pixels wide`);
    assert.equal(await page.evaluate(() => document.getElementById('toolbar').offsetHeight), 54, `one row of tools at ${width} pixels wide`);
  }
  await page.setViewportSize({ width: 1360, height: 840 });
  assert.equal(await page.evaluate(() => document.getElementById('toolbar').offsetHeight), 54, 'one row of tools at the usual window width');
  const ink = (color, fill) => page.evaluate(([color, fill]) => window.insysApp.grid.inkFor(color, fill, false), [color, fill]);
  assert.equal(await ink(null, '#ffeb9c'), '#0b0b0b');
  await menu(page, 'view', 'theme-dark');
  await page.waitForFunction(() => window.insysApp.grid.colors.dark);
  assert.equal(await ink(null, null), '#f0efec');
  assert.equal(await ink(null, '#ffeb9c'), '#0b0b0b', 'dark text on a light fill');
  assert.equal(await ink(null, '#1f4e79'), '#f0efec', 'light text on a dark fill');
  assert.equal(await ink('#000000', null), '#f0efec', 'black text on the bare sheet is shown light');
  assert.equal(await ink('#c00000', null), '#c00000', 'a chosen colour is kept');
  assert.equal(await ink('#000000', '#ffffff'), '#000000');
  await menu(page, 'view', 'theme-light');
});

test('the shortcuts list and the about box open', async () => {
  await fresh();
  await menu(page, 'more', 'shortcuts');
  assert.match(await page.textContent('.dlg'), /Keyboard shortcuts/);
  await page.keyboard.press('Escape');
  await dialogGone(page);
  await menu(page, 'more', 'about');
  assert.match(await page.textContent('.dlg'), /InSys Sheets/);
  await page.keyboard.press('Escape');
  await dialogGone(page);
});

test('nothing was written to the browser console as an error', () => { assert.deepEqual(app.errors, []); });
void activeCell;
