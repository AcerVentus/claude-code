// Runs the real desktop app (Electron) and checks the parts the browser tests cannot reach:
// opening a file given on the command line, the native menu, saving to disk, the recent list,
// the rule that the page may only write files chosen in a dialog, and the unsaved-changes prompt.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { fixture, pdfText, pdfInfo, pdfFonts, clickAt, drag } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-desktop-'));
const docPath = path.join(tmp, 'report.pdf');
const userData = path.join(tmp, 'profile');
let app, page;
// On Linux the app needs a display; run under xvfb-run on a machine without one.
const skip = process.platform === 'linux' && !process.env.DISPLAY ? 'no display (use: xvfb-run -a npm test)' : false;

const menuClick = (labels) => app.evaluate(({ Menu, BrowserWindow }, labels) => {
  let items = Menu.getApplicationMenu().items, item;
  for (const label of labels) {
    item = items.find((i) => i.label === label);
    if (!item) throw new Error(`No menu item "${label}" among: ${items.map((i) => i.label).join(', ')}`);
    items = item.submenu ? item.submenu.items : [];
  }
  item.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
}, labels);
const state = (fn) => page.evaluate(fn);

before(async () => {
  if (skip) return;
  fs.writeFileSync(docPath, fixture('basic.pdf'));
  // INSYS_APP_EXE points the same tests at a packaged build (the program inside an installer).
  const packaged = process.env.INSYS_APP_EXE;
  app = await electron.launch(packaged
    ? { executablePath: path.resolve(packaged), args: ['--no-sandbox', `--user-data-dir=${userData}`, docPath] }
    : { executablePath: require('electron'), args: [root, '--no-sandbox', `--user-data-dir=${userData}`, docPath], cwd: root });
  page = await app.firstWindow();
  await page.waitForSelector('body[data-ready="1"]');
});
after(async () => { await app?.close().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true }); });

test('the desktop app starts, reports its version and opens the PDF named on the command line', { skip }, async () => {
  await page.waitForFunction(() => window.insysApp.doc && window.insysApp.viewer.pagesCount === 5);
  assert.equal(await state(() => window.insysApp.version), '1.1.0');
  assert.equal(await state(() => window.insysApp.doc.path), docPath);
  assert.notEqual(await state(() => window.insysApp.platform), 'web');
  await page.waitForFunction(() => document.querySelectorAll('.page canvas').length > 0);
  const title = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
  assert.match(title, /report\.pdf/);
  assert.equal(await page.evaluate(() => location.protocol), 'insys:');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined', 'the page has no access to Node');
});

test('the native menu drives the app (View, Zoom In)', { skip }, async () => {
  const before = await state(() => window.insysApp.viewer.currentScale);
  await menuClick(['View', 'Zoom In']);
  await page.waitForFunction((b) => window.insysApp.viewer.currentScale > b, before);
});

test('File, Save writes the edited PDF back to the same file on disk', { skip }, async () => {
  await page.selectOption('#zoomSelect', '1');
  await page.click('#toolbar [data-tool="text"]');
  await clickAt(page, 1, 100, 500);
  await page.waitForSelector('textarea.textEditor');
  await page.keyboard.type('Saved from the desktop app');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.insysApp.doc.dirty);
  await page.waitForTimeout(300); // let the state reach the main process
  const edited = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return process.platform === 'darwin' ? w.isDocumentEdited() : w.getTitle().includes('•'); });
  assert.ok(edited, 'the window shows there are unsaved changes');
  const sizeBefore = fs.statSync(docPath).size;
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => window.insysApp.doc && !window.insysApp.doc.dirty, null, { timeout: 20000 });
  assert.notEqual(fs.statSync(docPath).size, sizeBefore);
  assert.match(pdfText(docPath, 0), /Saved from the desktop app/);
  assert.equal(pdfInfo(docPath).pages, 5);
  assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.endsWith('.tmp')), [], 'no temporary file is left behind');
});

test('the file is remembered in the recent list', { skip }, async () => {
  const recent = JSON.parse(fs.readFileSync(path.join(userData, 'recent.json'), 'utf8'));
  assert.deepEqual(recent, [docPath]);
  const labels = await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu().items.find((i) => i.label === 'File');
    const recent = file.submenu.items.find((i) => /Recent/.test(i.label));
    return recent.submenu.items.map((i) => i.label);
  });
  assert.ok(labels.includes('report.pdf'), `recent menu has ${labels}`);
});

test('fonts installed on this computer can be typed with and are saved inside the PDF', { skip }, async (t) => {
  const families = await page.evaluate(async () => { const m = await import('./js/fonts.js'); await m.loadSystemFonts(); return m.fontGroups()[2].fonts.map((f) => f.name); });
  assert.ok(families.length > 0, 'the desktop app can list the installed fonts');
  // Every Mac and Windows PC has Times New Roman; the Linux test machines have a look-alike.
  const expected = process.platform === 'linux' ? ['Liberation Serif', 'DejaVu Serif', 'DejaVu Sans'] : ['Times New Roman'];
  const family = expected.find((n) => families.includes(n));
  if (!family && process.platform === 'linux') { t.skip(`no known font installed (found ${families.length})`); return; }
  assert.ok(family, `Times New Roman is offered, got ${families.slice(0, 40).join(', ')}`);
  const typeLine = async (y, text) => {
    await page.click('#toolbar [data-tool="text"]');
    await clickAt(page, 1, 100, y);
    await page.waitForSelector('textarea.textEditor');
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('textarea.textEditor'));
  };
  await page.click('#toolbar [data-tool="text"]');
  await page.click('#propFont');
  await page.fill('.fontmenu input[type="search"]', family);
  await page.click(`.fontmenu [data-font="sys:${family}"]`);
  await typeLine(560, 'Typed in a font from this computer');
  await page.click('#toolbar [data-tool="text"]');
  await page.click('#propBold');
  await typeLine(590, 'And the same font in bold');
  await page.click('#toolbar [data-tool="text"]');
  await page.click('#propBold');
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => window.insysApp.doc && !window.insysApp.doc.dirty, null, { timeout: 20000 });
  const text = pdfText(docPath, 0);
  assert.match(text, /Typed in a font from this computer/);
  assert.match(text, /And the same font in bold/);
  const fonts = pdfFonts(docPath);
  const want = new RegExp(family.replace(/\s+/g, ''), 'i');
  assert.ok(fonts.some((f) => want.test(f.name) && f.embedded && !/bold/i.test(f.name)), `${family} is inside the file, got ${JSON.stringify(fonts)}`);
  assert.ok(fonts.some((f) => want.test(f.name) && f.embedded && /bold/i.test(f.name)), `${family} Bold is inside the file, got ${JSON.stringify(fonts)}`);
  await page.evaluate(() => window.insysApp.setFont('sans'));
});

test('the page cannot write to a file that was not chosen in a dialog', { skip }, async () => {
  const target = path.join(tmp, 'not-chosen.pdf');
  const err = await page.evaluate(async (target) => {
    try { await window.insysNative.writeFile(target, new Uint8Array([1, 2, 3])); return null; } catch (e) { return String(e.message || e); }
  }, target);
  assert.match(err || '', /not chosen in a file dialog/);
  assert.equal(fs.existsSync(target), false);
  const err2 = await page.evaluate(async (folder) => {
    try { await window.insysNative.writeInFolder(folder, 'x.png', new Uint8Array([1])); return null; } catch (e) { return String(e.message || e); }
  }, tmp);
  assert.match(err2 || '', /not chosen in a folder dialog/);
});

test('closing with unsaved changes asks first, and Cancel keeps the window open', { skip }, async () => {
  await page.click('#toolbar [data-tool="rect"]');
  await drag(page, 1, 120, 120, 200, 170); // the helper scrolls the spot into view first, whatever the window size
  await page.waitForFunction(() => window.insysApp.doc.dirty);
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
  // "Don't Save" closes without touching the file
  const mtime = fs.statSync(docPath).mtimeMs;
  await app.evaluate(({ BrowserWindow, dialog }) => {
    dialog.showMessageBoxSync = () => 1;
    BrowserWindow.getAllWindows()[0].close();
  }).catch(() => {});
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(fs.statSync(docPath).mtimeMs, mtime);
});
