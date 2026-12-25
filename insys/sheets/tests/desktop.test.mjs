// Runs the real desktop app (Electron) and checks the parts the browser tests cannot reach:
// opening a file given on the command line, the native menu, saving to disk, Save As through the
// system dialog, the recent list, the rule that the page may only write files chosen in a dialog,
// the system clipboard, a second window, and the unsaved-changes prompt.
// Set INSYS_APP_EXE to the program of a packaged build to test that build.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { checkOffline } from '../../design/js/offline-check.mjs';
import { checkLinks } from '../../design/js/links-check.mjs';
import { checkNoPermissions } from '../../design/js/permissions-check.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-sheets-desktop-')));
const docPath = path.join(tmp, 'sales.xlsx');
const userData = path.join(tmp, 'profile');
const python = process.env.PYTHON || 'python3';
let app, page;
// On Linux the app needs a display; run under xvfb-run on a machine without one.
const skip = process.platform === 'linux' && !process.env.DISPLAY ? 'no display (use: xvfb-run -a npm test)' : false;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const menuClick = (labels) => app.evaluate(({ Menu, BrowserWindow }, labels) => {
  let items = Menu.getApplicationMenu().items, item;
  for (const label of labels) {
    item = items.find((i) => i.label === label);
    if (!item) throw new Error(`No menu item "${label}" among: ${items.map((i) => i.label).join(', ')}`);
    items = item.submenu ? item.submenu.items : [];
  }
  item.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
}, labels);
const state = (fn, arg) => page.evaluate(fn, arg);
const cell = (ref) => state((ref) => { const m = /^([A-Z])(\d+)$/.exec(ref); const wb = window.insysApp.wb(); return wb.valueAt(wb.sheet, Number(m[2]) - 1, m[1].charCodeAt(0) - 65); }, ref);
const select = (ref) => state((ref) => { const m = /^([A-Z])(\d+)$/.exec(ref); const a = window.insysApp; a.grid.selectRange({ r1: Number(m[2]) - 1, c1: m[1].charCodeAt(0) - 65, r2: Number(m[2]) - 1, c2: m[1].charCodeAt(0) - 65 }); a.focusGrid(); }, ref);
const clean = () => state(() => !window.insysApp.wb().dirty);
/** Read cells of a saved workbook with another program (openpyxl). */
const readBack = (file, sheet, refs) => JSON.parse(execFileSync(python, ['-W', 'ignore', '-c', `
import json, sys, openpyxl
ws = openpyxl.load_workbook(sys.argv[1])[sys.argv[2]]
print(json.dumps([ws[r].value for r in sys.argv[3:]]))`, file, sheet, ...refs]).toString());

before(async () => {
  if (skip) return;
  fs.copyFileSync(path.join(here, 'fixtures', 'from-openpyxl.xlsx'), docPath);
  const exe = process.env.INSYS_APP_EXE;
  app = await electron.launch(exe
    ? { executablePath: exe, args: ['--no-sandbox', `--user-data-dir=${userData}`, docPath] }
    : { executablePath: require('electron'), args: [root, '--no-sandbox', `--user-data-dir=${userData}`, docPath], cwd: root });
  page = await app.firstWindow();
  await page.waitForSelector('body[data-ready="1"]');
});
after(async () => { await app?.close().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true }); });

test('the desktop app starts, reports its version and opens the workbook named on the command line', { skip }, async () => {
  await page.waitForFunction(() => window.insysApp.state.path);
  assert.equal(await state(() => window.insysApp.version), '1.1.2');
  assert.equal(await state(() => window.insysApp.state.path), docPath);
  assert.deepEqual(await state(() => window.insysApp.wb().sheets.map((s) => s.name)), ['Sales', 'Notes & more']);
  assert.equal(await cell('A1'), 74.25);
  const title = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
  assert.match(title, /sales\.xlsx/);
  assert.equal(await page.evaluate(() => location.protocol), 'insys:');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined', 'the page has no access to Node');
  assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
});

test('the theme chosen in the app is also the theme of the window itself, and no dark line can show under the menu bar', { skip }, async () => {
  const source = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  const usesDark = () => app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
  // On Windows a hair of the window can show between the menu bar and the page: it has the colour of the app bar.
  const behind = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase());
  const topBar = () => page.evaluate(() => {
    const [r, g, b] = getComputedStyle(document.querySelector('#topbar')).backgroundColor.match(/\d+/g).map(Number);
    return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  });
  // The test driver pins the page to a light colour scheme unless told to leave it to the window.
  await page.emulateMedia({ colorScheme: null });
  await page.evaluate(() => window.insysApp.run('theme-dark'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'dark');
  assert.equal(await usesDark(), true);
  assert.equal(await behind(), await topBar(), 'in the dark theme the window behind the page has the colour of the app bar');
  await page.evaluate(() => window.insysApp.run('theme-light'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'light');
  assert.equal(await usesDark(), false);
  assert.equal(await behind(), await topBar(), 'in the light theme the window behind the page has the colour of the app bar');
  assert.equal(await behind(), '#ffffff');
  await page.evaluate(() => window.insysApp.run('theme-system'));
  await page.waitForTimeout(100);
  assert.equal(await source(), 'system');
});

test('the native menu drives the app (View, Zoom In; Insert, New Sheet; Edit, Undo)', { skip }, async () => {
  await menuClick(['View', 'Zoom In']);
  await page.waitForFunction(() => window.insysApp.wb().sheet.zoom > 1.5);
  await menuClick(['View', 'Actual Size']);
  await page.waitForFunction(() => (window.insysApp.wb().sheet.zoom || 1) === 1);
  await menuClick(['Insert', 'New Sheet']);
  await page.waitForFunction(() => window.insysApp.wb().sheets.length === 3);
  await menuClick(['Edit', 'Undo']);
  await page.waitForFunction(() => window.insysApp.wb().sheets.length === 2);
});

test('File, Save writes the changed workbook back to the same file on disk', { skip }, async () => {
  await page.click('#sheetTabs .sheettab >> nth=0');
  await select('C2');
  await page.keyboard.type('25');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.insysApp.wb().dirty);
  await page.waitForTimeout(300); // let the state reach the main process
  const edited = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return process.platform === 'darwin' ? w.isDocumentEdited() : w.getTitle().includes('•'); });
  assert.ok(edited, 'the window shows there are unsaved changes');
  const before = fs.readFileSync(docPath);
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => !window.insysApp.wb().dirty, null, { timeout: 20000 });
  assert.notDeepEqual(fs.readFileSync(docPath), before);
  assert.deepEqual(readBack(docPath, 'Sales', ['C2', 'E6', 'A1']), [25, '=SUM(E2:E5)', 'Region']);
  assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.endsWith('.tmp')), [], 'no temporary file is left behind');
  // the keyboard shortcut saves too
  const written = fs.statSync(docPath).mtimeMs;
  await page.waitForTimeout(50);
  await page.keyboard.press(`${mod}+s`);
  for (let i = 0; i < 50 && fs.statSync(docPath).mtimeMs === written; i++) await page.waitForTimeout(100);
  assert.notEqual(fs.statSync(docPath).mtimeMs, written);
  await page.waitForFunction(() => !document.getElementById('busy') || document.getElementById('busy').hidden);
  assert.equal(await clean(), true);
});

test('Save As goes through the system dialog and the window then works on the new file', { skip }, async () => {
  const copy = path.join(tmp, 'copy of sales.xlsx');
  await app.evaluate(({ dialog }, copy) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: copy }); }, copy);
  await menuClick(['File', 'Save As…']);
  await page.waitForFunction((copy) => window.insysApp.state.path === copy, copy);
  assert.deepEqual(readBack(copy, 'Sales', ['C2']), [25]);
  // export one sheet as CSV: the workbook stays the document of the window
  const csv = path.join(tmp, 'sales.csv');
  await app.evaluate(({ dialog }, csv) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: csv }); }, csv);
  await menuClick(['File', 'Export Sheet as CSV…']);
  await page.waitForFunction(() => /Exported sales\.csv/.test(document.getElementById('toasts').textContent));
  assert.match(fs.readFileSync(csv, 'utf8'), /^\ufeffRegion,Month,Units,Price,Total\r\nNorth,2024-01-31,25,2\.5,62\.5\r\n/, 'values are written in full, dates as year-month-day');
  assert.equal(await state(() => window.insysApp.state.path), copy);
  // a cancelled dialog changes nothing
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true }); });
  await menuClick(['File', 'Save As…']);
  await page.waitForTimeout(300);
  assert.equal(await state(() => window.insysApp.state.path), copy);
});

test('the files are remembered in the recent list', { skip }, async () => {
  const recent = JSON.parse(fs.readFileSync(path.join(userData, 'recent.json'), 'utf8'));
  assert.deepEqual(recent, [path.join(tmp, 'copy of sales.xlsx'), docPath]);
  const labels = await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu().items.find((i) => i.label === 'File');
    const recent = file.submenu.items.find((i) => /Recent/.test(i.label));
    return recent.submenu.items.map((i) => i.label);
  });
  assert.ok(labels.includes('sales.xlsx') && labels.includes('copy of sales.xlsx'), `recent menu has ${labels}`);
});

test('the page cannot write to a file that was not chosen in a dialog', { skip }, async () => {
  const target = path.join(tmp, 'not-chosen.xlsx');
  const err = await page.evaluate(async (target) => {
    try { await window.insysNative.writeFile(target, new Uint8Array([1, 2, 3])); return null; } catch (e) { return String(e.message || e); }
  }, target);
  assert.match(err || '', /not chosen in a file dialog/);
  assert.equal(fs.existsSync(target), false);
});

test('the page is given nothing of the computer but the files chosen: no camera, microphone, place or notices', { skip }, async () => {
  await checkNoPermissions(page);
});

test('copy puts the cells on the system clipboard, and text from another program can be pasted', { skip }, async () => {
  await state(() => { const a = window.insysApp; a.grid.selectRange({ r1: 0, c1: 0, r2: 1, c2: 1 }); a.focusGrid(); });
  const edit = (what) => app.evaluate(({ BrowserWindow }, what) => BrowserWindow.getAllWindows()[0].webContents[what](), what); // what Edit, Copy and Edit, Paste do
  await edit('copy');
  await page.waitForFunction(() => window.insysApp.state.clip);
  const text = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.equal(text.replace(/\r\n/g, '\n').trim(), 'Region\tMonth\nNorth\tJan 2024');
  await app.evaluate(({ clipboard }) => clipboard.writeText('from\toutside\n1\t2'));
  await select('H30');
  await edit('paste');
  await page.waitForFunction(() => { const wb = window.insysApp.wb(); return wb.valueAt(wb.sheet, 30, 8) === 2; });
  assert.equal(await cell('H30'), 'from');
});

test('File, New opens a second window with an empty workbook, and links open outside the app', { skip }, async () => {
  const [second] = await Promise.all([app.waitForEvent('window'), menuClick(['File', 'New'])]);
  await second.waitForSelector('body[data-ready="1"]');
  assert.equal(await second.evaluate(() => window.insysApp.state.path), null);
  assert.equal(await second.evaluate(() => window.insysApp.wb().sheets.length), 1);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2);
  // a link in a cell is never loaded inside the app, and leaves it only after the person said yes
  await checkLinks(app, { name: 'InSys Sheets', follow: (url) => second.evaluate((u) => { window.open(u, '_blank', 'noopener'); }, url) });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2);
  await second.close();
  await page.waitForTimeout(200);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
});

test('closing with unsaved changes asks first, and Cancel keeps the window open', { skip }, async () => {
  await page.waitForFunction(() => window.insysApp.wb().dirty); // the paste above was not saved
  await page.waitForTimeout(300); // let the dirty flag reach the main process
  const result = await app.evaluate(({ BrowserWindow, dialog }) => {
    const asked = [];
    dialog.showMessageBoxSync = (_win, opts) => { asked.push(opts.buttons); return 2; }; // Cancel
    const win = BrowserWindow.getAllWindows()[0];
    win.close();
    return { asked, open: BrowserWindow.getAllWindows().length };
  });
  assert.deepEqual(result.asked, [['Save', "Don't Save", 'Cancel']]);
  assert.equal(result.open, 1);
  // "Save" writes the file and then closes the window
  const file = path.join(tmp, 'copy of sales.xlsx');
  await app.evaluate(({ BrowserWindow, dialog }) => {
    dialog.showMessageBoxSync = () => 0;
    BrowserWindow.getAllWindows()[0].close();
  }).catch(() => {});
  for (let i = 0; i < 50 && readBack(file, 'Sales', ['H30'])[0] !== 'from'; i++) await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(readBack(file, 'Sales', ['H30', 'I31']), ['from', 2]);
});

test('the app asks the internet for nothing, and checks spelling with the word lists inside it', { skip }, async (t) => {
  await app?.close().catch(() => {});
  await checkOffline(t, { electron, electronPath: require('electron'), root });
});
