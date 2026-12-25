// Runs the real desktop app (Electron) and checks the parts the browser tests cannot reach:
// opening a file given on the command line, the native menu, saving to disk, the recent list,
// the rule that the page may only write files chosen in a dialog, the unsaved-changes prompt,
// files opened from the system arriving as tabs of the same window, tabs moving between windows,
// and that what is saved to disk can be edited again after the app is closed and started afresh.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { fixture, pdfText, pdfInfo, pdfFonts, pixelAt, clickAt, drag } from './helpers.mjs';
import { checkLinks } from '../../design/js/links-check.mjs';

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
  assert.equal(await state(() => window.insysApp.version), '1.6.1');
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

// Manu, 2026-12-14: text typed in Calibri stopped the save ("Cannot decode glyph 0"). The fonts that do
// this cannot be shipped with the tests, but the Windows and Mac test machines have them installed, so
// here every installed font is put through the same code that Save uses.
test('text in every font installed on this computer can be saved', { skip, timeout: 900000 }, async (t) => {
  const res = await page.evaluate(async () => {
    const fonts = await import('./js/fonts.js');
    const ops = await import('./js/pdfops.js');
    await fonts.loadSystemFonts();
    const families = fonts.fontGroups()[2].fonts.map((f) => f.name);
    const out = { families: families.length, real: [], pictured: [], failed: [], ms: 0 };
    const started = performance.now();
    const saveWith = async (batch) => {
      const doc = await ops.PDFDocument.create();
      doc.addPage([600, 40 + batch.length * 30]);
      const objs = [batch.flatMap((family, i) => [
        { id: `r${i}`, type: 'text', x: 20, y: 20 + i * 30, text: 'Hamburgefonstiv 0123 AaBbCc', size: 10, font: `sys:${family}`, color: '#000000' },
        { id: `b${i}`, type: 'text', x: 320, y: 20 + i * 30, text: 'Bold and italic', size: 10, font: `sys:${family}`, bold: true, italic: true, color: '#000000' },
      ])];
      const report = await ops.applyObjects(doc, objs, new Map());
      const bytes = await ops.save(doc);
      if (report.skipped.length) throw new Error(`left out: ${JSON.stringify(report.skipped)}`);
      await ops.load(bytes); // what was written can be read back
      return report.pictured.map((id) => id.slice(4));
    };
    for (let i = 0; i < families.length; i += 10) {
      const batch = families.slice(i, i + 10);
      try {
        const pictured = await saveWith(batch);
        for (const f of batch) (pictured.includes(f) ? out.pictured : out.real).push(f);
      } catch {
        // find the font or fonts of this batch that stop the save
        for (const f of batch) {
          try { const pictured = await saveWith([f]); (pictured.includes(f) ? out.pictured : out.real).push(f); } catch (e) { out.failed.push(`${f}: ${String(e.message).slice(0, 120)}`); }
        }
      }
      fonts.forgetFontFiles();
    }
    out.ms = Math.round(performance.now() - started);
    return out;
  });
  t.diagnostic(`${res.families} installed font families in ${res.ms} ms: ${res.real.length} saved as real text, ${res.pictured.length} as pictures (${res.pictured.slice(0, 30).join(', ')})`);
  const known = ['Calibri', 'Cambria', 'Consolas', 'Candara', 'Constantia', 'Corbel', 'Segoe UI', 'Segoe UI Emoji', 'MS Gothic', 'SimSun', 'Apple Color Emoji', 'Helvetica Neue', 'Menlo'];
  t.diagnostic(`of the usual suspects: ${known.filter((f) => res.real.includes(f)).map((f) => `${f} real text`).concat(known.filter((f) => res.pictured.includes(f)).map((f) => `${f} picture`)).join('; ') || 'none installed'}`);
  assert.deepEqual(res.failed, [], 'no installed font stops a save');
  assert.ok(res.real.length + res.pictured.length === res.families && res.families > 0);
  // Calibri and the fonts built like it must stay real, searchable text wherever they are installed
  for (const f of ['Calibri', 'Cambria', 'Consolas']) if (res.real.includes(f) || res.pictured.includes(f)) assert.ok(res.real.includes(f), `${f} is saved as real text, not as a picture`);
});

test('the theme chosen in the app is also the theme of the window itself', { skip }, async () => {
  // On a Mac the system colours its text pointer by the window's theme, so the two must agree.
  const source = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  const usesDark = () => app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
  // On Windows a hair of the window can show between the menu bar and the tab row; it must not be a dark line.
  const behind = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase());
  const tabRow = () => page.evaluate(() => {
    const [r, g, b] = getComputedStyle(document.querySelector('#doctabs')).backgroundColor.match(/\d+/g).map(Number);
    return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  });
  // The test driver pins the page to a light colour scheme unless told to leave it to the window.
  await page.emulateMedia({ colorScheme: null });
  await page.evaluate(() => window.insysApp.run('theme-dark'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'dark');
  assert.equal(await usesDark(), true);
  assert.equal(await behind(), await tabRow(), 'in the dark theme the window behind the page has the colour of the tab row');
  await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches, null, { timeout: 5000 });
  await page.evaluate(() => window.insysApp.run('theme-light'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'light');
  assert.equal(await usesDark(), false);
  assert.equal(await behind(), await tabRow(), 'in the light theme the window behind the page has the colour of the tab row');
  assert.equal(await behind(), '#f4f4f1');
  await page.waitForFunction(() => !matchMedia('(prefers-color-scheme: dark)').matches, null, { timeout: 5000 });
  // and over the page the pointers are the app's own whatever the theme
  assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('.pdfViewer .textLayer span')).cursor), /^url\(.*\) 12 12, text$/);
  await page.evaluate(() => window.insysApp.run('theme-system'));
  await page.waitForTimeout(200);
  assert.equal(await source(), 'system');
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

test('a link in a PDF leaves the app only after the person said yes, and only a web or mail address can', { skip }, async () => {
  const before = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  await checkLinks(app, { name: 'InSys PDF Editor', follow: (url) => page.evaluate((u) => { window.open(u, '_blank', 'noopener'); }, url) });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), before);
});

const secondPath = path.join(tmp, 'second.pdf');
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const tabNames = () => page.locator('#doctabList .ix-doctab .nm').allTextContents();
// What the system does when a PDF is double-clicked while the app is running: macOS sends
// 'open-file', Windows starts the app a second time and the running one gets 'second-instance'.
const openFromSystem = (file, how) => app.evaluate(({ app }, { file, how }) => {
  if (how === 'open-file') app.emit('open-file', { preventDefault() {} }, file);
  else app.emit('second-instance', {}, [...Array(app.isPackaged ? 1 : 2).fill('x'), file], process.cwd());
}, { file, how });

test('a second PDF opened from the system becomes a tab in the same window, not another window', { skip }, async () => {
  fs.writeFileSync(secondPath, fixture('mixed.pdf'));
  assert.equal(await windows(), 1);
  await openFromSystem(secondPath, 'second-instance');
  await page.waitForFunction(() => window.insysApp.docs.length === 2 && window.insysApp.doc.name === 'second.pdf');
  assert.equal(await windows(), 1);
  assert.deepEqual(await tabNames(), ['report.pdf', 'second.pdf']);
  assert.equal(await state(() => window.insysApp.doc.path), secondPath);
  await page.waitForFunction(() => window.insysApp.viewer.pagesCount > 0 && document.querySelectorAll('.page canvas').length > 0);
  await page.waitForTimeout(300);
  assert.match(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), /second\.pdf/);
  // a file that is already open is shown again rather than opened twice
  await openFromSystem(docPath, 'open-file');
  await page.waitForFunction(() => window.insysApp.doc.name === 'report.pdf');
  assert.equal(await state(() => window.insysApp.docs.length), 2);
  assert.equal(await windows(), 1);
  await page.waitForTimeout(300);
  assert.match(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), /report\.pdf/);
  const recent = JSON.parse(fs.readFileSync(path.join(userData, 'recent.json'), 'utf8'));
  assert.deepEqual(recent.slice().sort(), [docPath, secondPath].sort());
});

test('the menu moves between tabs and closes one, and Save writes only the file of the tab on screen', { skip }, async () => {
  await menuClick(['Window', 'Show Next Tab']);
  await page.waitForFunction(() => window.insysApp.doc.name === 'second.pdf');
  await menuClick(['Window', 'Show Previous Tab']);
  await page.waitForFunction(() => window.insysApp.doc.name === 'report.pdf');
  // saving goes to the file of the tab on screen and leaves the other file alone
  const secondBefore = fs.readFileSync(secondPath);
  await page.selectOption('#zoomSelect', '1');
  await page.click('#toolbar [data-tool="text"]');
  await clickAt(page, 1, 100, 640);
  await page.waitForSelector('textarea.textEditor');
  await page.keyboard.type('Saved with two tabs open');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.insysApp.doc.dirty);
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => window.insysApp.doc && !window.insysApp.doc.dirty, null, { timeout: 20000 });
  assert.match(pdfText(docPath, 0), /Saved with two tabs open/);
  assert.ok(fs.readFileSync(secondPath).equals(secondBefore), 'the other open file was not written to');
  await page.click('#toolbar [data-tool="select"]');

  await openFromSystem(secondPath, 'open-file');
  await page.waitForFunction(() => window.insysApp.doc.name === 'second.pdf');
  await menuClick(['File', 'Close Tab']);
  await page.waitForFunction(() => window.insysApp.docs.length === 1 && window.insysApp.doc.name === 'report.pdf');
  assert.equal(await windows(), 1, 'closing a tab does not close the window');
});

// ---- tabs taken out into their own window, and put back ----
const waitWindows = async (n) => {
  await app.evaluate(async ({ BrowserWindow }, n) => { for (let i = 0; i < 150 && BrowserWindow.getAllWindows().length !== n; i++) await new Promise((r) => setTimeout(r, 100)); }, n);
  assert.equal(await windows(), n);
};
const otherPage = async () => {
  for (let i = 0; i < 100; i++) { const w = app.windows().find((x) => x !== page); if (w) return w; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('the second window did not appear');
};
// a menu item clicked for the window that this test's page is in
const menuClickHere = (labels) => app.evaluate(({ Menu, BrowserWindow }, { labels, id }) => {
  let items = Menu.getApplicationMenu().items, item;
  for (const label of labels) { item = items.find((i) => i.label === label); items = item.submenu ? item.submenu.items : []; }
  item.click(undefined, BrowserWindow.fromId(id), undefined);
}, { labels, id: mainId });
let mainId = 0;

test('a tab is taken out into its own window with its unsaved changes and undo history, and put back again', { skip }, async () => {
  mainId = await state(() => window.insysApp.windowId);
  assert.ok(mainId > 0);
  await openFromSystem(secondPath, 'open-file');
  await page.waitForFunction(() => window.insysApp.docs.length === 2 && window.insysApp.doc.name === 'second.pdf');
  await page.waitForFunction(() => window.insysApp.viewer.pagesCount > 0 && !!document.querySelector('.pdfViewer .page[data-loaded="true"] canvas'));
  await page.selectOption('#zoomSelect', '1');
  await page.click('#toolbar [data-tool="text"]');
  await clickAt(page, 1, 90, 200);
  await page.waitForSelector('textarea.textEditor');
  await page.keyboard.type('Travels with the tab');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.insysApp.doc.dirty && window.insysApp.doc.objs[0].length === 1);
  await page.click('#toolbar [data-tool="select"]');
  // and a picture, whose data has to travel too
  await page.evaluate(async (b64) => { await window.insysApp.addImageBytes(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); }, fixture('photo.jpg').toString('base64'));
  await clickAt(page, 1, 300, 420);
  await page.waitForFunction(() => window.insysApp.doc.objs[0].length === 2);
  const onDisk = fs.readFileSync(secondPath);

  await page.locator('#doctabList .ix-doctab', { hasText: 'second.pdf' }).click({ button: 'right' });
  await page.click('.menu [data-id="tab-new-window"]');
  await page.waitForFunction(() => window.insysApp.docs.length === 1 && window.insysApp.doc.name === 'report.pdf');
  await waitWindows(2);
  let other = await otherPage();
  await other.waitForFunction(() => window.insysApp && window.insysApp.doc && window.insysApp.doc.name === 'second.pdf', null, { timeout: 20000 });
  const moved = await other.evaluate(() => { const d = window.insysApp.doc; return { n: window.insysApp.docs.length, dirty: d.dirty, kinds: d.objs[0].map((o) => o.text || o.type), path: d.path, undo: d.undo.length, zoom: window.insysApp.viewer.currentScaleValue }; });
  assert.deepEqual(moved, { n: 1, dirty: true, kinds: ['Travels with the tab', 'image'], path: secondPath, undo: 2, zoom: '1' });
  await other.waitForFunction(() => { const img = document.querySelector('.objLayer image'); return !!img && img.getBoundingClientRect().width > 20; });
  assert.ok(fs.readFileSync(secondPath).equals(onDisk), 'moving a tab does not save it');
  // the undo history came along
  await other.click('#btnUndo');
  assert.equal(await other.evaluate(() => window.insysApp.doc.objs[0].length), 1);
  await other.click('#btnRedo');
  assert.equal(await other.evaluate(() => window.insysApp.doc.objs[0].length), 2);
  // opening that file again from the system shows the window it now lives in, not a second copy
  await openFromSystem(secondPath, 'open-file');
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await state(() => window.insysApp.docs.length), 1);
  assert.equal(await other.evaluate(() => window.insysApp.docs.length), 1);

  // Window, Merge All Windows brings it back as a tab, still unsaved, and its window goes away
  await menuClickHere(['Window', 'Merge All Windows']);
  await page.waitForFunction(() => window.insysApp.docs.length === 2 && window.insysApp.doc.name === 'second.pdf', null, { timeout: 20000 });
  await waitWindows(1);
  assert.deepEqual(await tabNames(), ['report.pdf', 'second.pdf']);
  assert.deepEqual(await state(() => { const d = window.insysApp.doc; return [d.dirty, d.objs[0].map((o) => o.text || o.type), d.undo.length]; }), [true, ['Travels with the tab', 'image'], 2]);
  // and it can still be saved to its own file from here
  await menuClickHere(['File', 'Save']);
  await page.waitForFunction(() => window.insysApp.doc && !window.insysApp.doc.dirty, null, { timeout: 20000 });
  assert.match(pdfText(secondPath, 0), /Travels with the tab/);
  const px = pixelAt(secondPath, 0, 310, 430, 6, 6);
  assert.ok(!(px[0] > 245 && px[1] > 245 && px[2] > 245), `the picture is in the saved file, got ${px}`);
});

test('a tab dragged out of the window becomes a window; dropped on another window, or sent there from its menu, it joins it', { skip }, async () => {
  // Dragging between real windows cannot be driven from here, so the events a drag produces are sent by hand.
  await page.evaluate(() => {
    const tab = [...document.querySelectorAll('#doctabList .ix-doctab')].find((t) => t.textContent.includes('second.pdf'));
    const dt = new DataTransfer();
    tab.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }));
    tab.dispatchEvent(new DragEvent('dragend', { dataTransfer: dt, bubbles: true, clientX: -80, clientY: 200, screenX: 180, screenY: 160 }));
  });
  await waitWindows(2);
  await page.waitForFunction(() => window.insysApp.docs.length === 1);
  let other = await otherPage();
  await other.waitForFunction(() => window.insysApp && window.insysApp.doc && window.insysApp.doc.name === 'second.pdf', null, { timeout: 20000 });
  const from = await other.evaluate(() => ({ window: window.insysApp.windowId, doc: window.insysApp.doc.id }));
  assert.notEqual(from.window, mainId);

  // dropped on the first window
  await page.evaluate((from) => {
    const dt = new DataTransfer();
    dt.setData('application/x-insys-pdf-tab', JSON.stringify(from));
    const target = document.getElementById('stage');
    target.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
    const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
    target.dispatchEvent(over);
    if (!over.defaultPrevented) throw new Error('the window does not accept a tab from another window');
    if (!document.body.classList.contains('tabover')) throw new Error('no sign that the tab can be dropped here');
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, from);
  await page.waitForFunction(() => window.insysApp.docs.length === 2 && window.insysApp.doc.name === 'second.pdf', null, { timeout: 20000 });
  await waitWindows(1);
  assert.equal(await state(() => document.body.classList.contains('tabover')), false);

  // out again from the Window menu, then back with "Move to the window with …" on the tab
  await menuClickHere(['Window', 'Move Tab to New Window']);
  await waitWindows(2);
  other = await otherPage();
  await other.waitForFunction(() => window.insysApp && window.insysApp.doc && window.insysApp.doc.name === 'second.pdf', null, { timeout: 20000 });
  await other.locator('#doctabList .ix-doctab', { hasText: 'second.pdf' }).click({ button: 'right' });
  await other.waitForSelector(`.menu [data-id="tab-to-${mainId}"]`);
  assert.equal(await other.locator(`.menu [data-id="tab-to-${mainId}"]`).textContent(), 'report.pdf');
  assert.equal(await other.locator('.menu [data-id="tab-new-window"]').isDisabled(), true, 'a lone tab is already in a window of its own');
  await other.click(`.menu [data-id="tab-to-${mainId}"]`);
  await page.waitForFunction(() => window.insysApp.docs.length === 2 && window.insysApp.doc.name === 'second.pdf', null, { timeout: 20000 });
  await waitWindows(1);

  await menuClickHere(['File', 'Close Tab']);
  await page.waitForFunction(() => window.insysApp.docs.length === 1 && window.insysApp.doc.name === 'report.pdf');
});

test('closing the window with several unsaved documents offers to review them', { skip }, async () => {
  await openFromSystem(secondPath, 'open-file');
  await page.waitForFunction(() => window.insysApp.docs.length === 2 && window.insysApp.doc.name === 'second.pdf');
  await page.waitForFunction(() => window.insysApp.viewer.pagesCount > 0 && !!document.querySelector('.pdfViewer .page[data-loaded="true"] canvas'));
  await page.click('#toolbar [data-tool="rect"]');
  await drag(page, 1, 120, 120, 200, 170);
  await page.waitForFunction(() => window.insysApp.doc.dirty);
  await page.locator('#doctabList .ix-doctab', { hasText: 'report.pdf' }).click();
  await page.waitForFunction(() => window.insysApp.doc.name === 'report.pdf' && window.insysApp.viewer.pagesCount === 5 && !!document.querySelector('.pdfViewer .page[data-loaded="true"] canvas'));
  await page.click('#toolbar [data-tool="rect"]');
  await drag(page, 1, 120, 120, 200, 170);
  await page.waitForFunction(() => window.insysApp.docs.every((d) => d.dirty));
  await page.waitForTimeout(300); // let the state reach the main process
  const mtimes = [docPath, secondPath].map((f) => fs.statSync(f).mtimeMs);
  const result = await app.evaluate(({ BrowserWindow, dialog }) => {
    const asked = [];
    dialog.showMessageBoxSync = (_win, opts) => { asked.push([opts.buttons, opts.message]); return 0; }; // Review Changes…
    BrowserWindow.getAllWindows()[0].close();
    return { asked, open: BrowserWindow.getAllWindows().length };
  });
  assert.equal(result.open, 1);
  assert.deepEqual(result.asked[0][0], ['Review Changes…', "Don't Save", 'Cancel']);
  assert.match(result.asked[0][1], /^2 documents/);
  // the app now asks about each document in turn; stopping at the first keeps everything open
  await page.waitForSelector('.dlg');
  const first = await page.locator('.dlg .content').textContent();
  assert.match(first, /has changes that have not been saved/);
  await page.click('.dlg button[data-value="discard"]');
  await page.waitForFunction((t) => { const c = document.querySelector('.dlg .content'); return c && c.textContent !== t; }, first);
  assert.match(await page.locator('.dlg .content').textContent(), /has changes that have not been saved/);
  await page.click('.dlg button[data-value="cancel"]');
  await page.waitForTimeout(300);
  assert.equal(await windows(), 1);
  assert.equal(await state(() => window.insysApp.docs.length), 2);
  assert.deepEqual([docPath, secondPath].map((f) => fs.statSync(f).mtimeMs), mtimes, 'nothing was written');
  // leave one document, with changes, for the next test
  await page.locator('#doctabList .ix-doctab', { hasText: 'second.pdf' }).click({ button: 'middle' });
  await page.waitForSelector('.dlg');
  await page.click('.dlg button[data-value="discard"]');
  await page.waitForFunction(() => window.insysApp.docs.length === 1 && window.insysApp.doc.name === 'report.pdf');
  await page.waitForFunction(() => window.insysApp.viewer.pagesCount === 5 && !!document.querySelector('.pdfViewer .page[data-loaded="true"] canvas'));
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

test('several PDFs named when the app starts open as tabs of one window, and the app asks the internet for nothing', { skip }, async (t) => {
  await app?.close().catch(() => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-desktop2-'));
  const files = ['alpha.pdf', 'beta.pdf', 'gamma.pdf'].map((n) => path.join(dir, n));
  fs.writeFileSync(files[0], fixture('basic.pdf')); fs.writeFileSync(files[1], fixture('mixed.pdf')); fs.writeFileSync(files[2], fixture('form.pdf'));
  const packaged = process.env.INSYS_APP_EXE;
  const netlog = path.join(dir, 'net.json');
  const extra = [`--log-net-log=${netlog}`, '--no-sandbox', `--user-data-dir=${path.join(dir, 'profile')}`, ...files];
  const app2 = await electron.launch(packaged ? { executablePath: path.resolve(packaged), args: extra } : { executablePath: require('electron'), args: [root, ...extra], cwd: root });
  try {
    const win = await app2.firstWindow();
    await win.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
    await win.waitForFunction(() => window.insysApp.docs.length === 3);
    assert.equal(await app2.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
    assert.deepEqual(await win.locator('#doctabList .ix-doctab .nm').allTextContents(), ['alpha.pdf', 'beta.pdf', 'gamma.pdf']);
    assert.deepEqual(await win.evaluate(() => window.insysApp.docs.map((d) => d.path)), files);
    await win.locator('#doctabList .ix-doctab', { hasText: 'alpha.pdf' }).click();
    await win.waitForFunction(() => window.insysApp.doc.name === 'alpha.pdf' && window.insysApp.viewer.pagesCount === 5);
    // the Pages menu of the system deletes a range of pages in one go
    const pagesMenu = await app2.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'Pages').submenu.items.map((i) => i.label).filter(Boolean));
    for (const want of ['Delete Current Page', 'Delete Page Range…', 'Extract Current Page…', 'Extract Page Range…', 'Split Document…']) assert.ok(pagesMenu.includes(want), `${want} in ${JSON.stringify(pagesMenu)}`);
    await app2.evaluate(({ Menu, BrowserWindow }) => Menu.getApplicationMenu().items.find((i) => i.label === 'Pages').submenu.items.find((i) => i.label === 'Delete Page Range…').click(undefined, BrowserWindow.getAllWindows()[0], undefined));
    await win.waitForSelector('.dlg input[name="pages"]');
    await win.fill('.dlg input[name="pages"]', '2-4');
    await win.click('.dlg button.primary');
    await win.waitForFunction(() => window.insysApp.viewer.pagesCount === 2 && document.getElementById('busy').hidden);
    // leave nothing unsaved behind, so that closing asks no questions
    await win.evaluate(() => { for (const d of window.insysApp.docs) d.dirty = false; window.insysApp.refresh(); });
    // type something, so that anything typing would set off (a spelling checker, say) has its chance
    await win.click('#toolbar [data-tool="text"]');
    await clickAt(win, 1, 100, 560);
    await win.waitForSelector('textarea.textEditor');
    await win.keyboard.type('Typed with speling mistakes');
    await win.keyboard.press('Escape');
    await win.waitForTimeout(1500);
    await win.evaluate(() => { for (const d of window.insysApp.docs) d.dirty = false; window.insysApp.refresh(); });
    await win.waitForTimeout(200);
  } finally {
    await app2.close().catch(() => {});
    // "The app makes no network requests": the app's own record of its network activity for this whole
    // session must show nothing that goes to the internet.
    let urls = null;
    try { urls = [...new Set([...fs.readFileSync(netlog, 'utf8').matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]))]; } catch { /* no record was written */ }
    fs.rmSync(dir, { recursive: true, force: true });
    if (urls) assert.deepEqual(urls.filter((u) => /^(https?|wss?|ftp):/i.test(u)), [], 'the app asked the internet for nothing');
    else t.diagnostic('no network record was written on this system; the check for network requests did not run');
  }
});

// Manu, 2026-12-17: typed text was "locked away after one save"; everything except redaction must
// be editable again in a different copy of the app. Here the real app saves to a real file, is
// closed, and a second and third start, each with a brand new profile as on another computer,
// open that file and go on editing it.
test('what was added and saved can be edited again after the app is closed and started afresh', { skip, timeout: 240000 }, async () => {
  await app?.close().catch(() => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-desktop3-'));
  const file = path.join(dir, 'letter.pdf');
  fs.writeFileSync(file, fixture('basic.pdf'));
  const packaged = process.env.INSYS_APP_EXE;
  const start = async (profile) => {
    const extra = ['--no-sandbox', `--user-data-dir=${path.join(dir, profile)}`, file];
    const a = await electron.launch(packaged ? { executablePath: path.resolve(packaged), args: extra } : { executablePath: require('electron'), args: [root, ...extra], cwd: root });
    const win = await a.firstWindow();
    await win.waitForSelector('body[data-ready="1"]', { timeout: 30000 });
    await win.waitForFunction(() => window.insysApp.doc && window.insysApp.viewer.pagesCount === 5);
    await win.selectOption('#zoomSelect', '1');
    await win.waitForTimeout(300);
    return { a, win };
  };
  const saveFromMenu = async ({ a, win }) => {
    await a.evaluate(({ Menu, BrowserWindow }) => Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items.find((i) => i.label === 'Save').click(undefined, BrowserWindow.getAllWindows()[0], undefined));
    await win.waitForFunction(() => window.insysApp.doc && !window.insysApp.doc.dirty && document.getElementById('busy').hidden, null, { timeout: 30000 });
  };
  const items = (win) => win.evaluate(() => JSON.parse(JSON.stringify(window.insysApp.doc.objs[0])));
  try {
    // first start: type, draw, place a picture, save, quit
    let s = await start('profile-a');
    await s.win.click('#toolbar [data-tool="text"]');
    await clickAt(s.win, 1, 320, 500);
    await s.win.waitForSelector('textarea.textEditor');
    await s.win.keyboard.type('First session 1001');
    await s.win.keyboard.press('Escape');
    await s.win.click('#toolbar [data-tool="rect"]');
    await drag(s.win, 1, 320, 560, 420, 610);
    await s.win.evaluate(async (b64) => { await window.insysApp.addImageBytes(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))); }, fixture('stamp.png').toString('base64'));
    await clickAt(s.win, 1, 480, 660);
    await s.win.waitForFunction(() => window.insysApp.doc.objs[0].length === 3);
    const first = await items(s.win);
    assert.deepEqual(first.map((o) => o.type), ['text', 'rect', 'image']);
    await saveFromMenu(s);
    await s.a.close();
    assert.match(pdfText(file, 0), /First session 1001/);

    // second start, new profile: everything is an object again; retype, move, save, quit
    s = await start('profile-b');
    await s.win.waitForFunction(() => window.insysApp.doc.objs[0].length === 3, null, { timeout: 20000 });
    assert.deepEqual(await items(s.win), first, 'the same three objects came back');
    assert.equal(await s.win.evaluate(() => window.insysApp.doc.dirty), false);
    assert.equal(await s.win.locator('.page[data-page-number="1"] .objLayer .obj').count(), 3);
    await s.win.click('#toolbar [data-tool="select"]');
    await clickAt(s.win, 1, first[0].x + 10, first[0].y + 6, { clickCount: 2 });
    await s.win.waitForSelector('textarea.textEditor');
    await s.win.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await s.win.keyboard.type('Second session 2002');
    await s.win.keyboard.press('Escape');
    await drag(s.win, 1, first[1].x, first[1].y + first[1].h / 2, first[1].x + 60, first[1].y + first[1].h / 2);
    const second = await items(s.win);
    assert.equal(second[0].text, 'Second session 2002');
    assert.ok(Math.abs(second[1].x - first[1].x - 60) < 3, `the rectangle moved: ${first[1].x} to ${second[1].x}`);
    await saveFromMenu(s);
    await s.a.close();
    const t = pdfText(file, 0);
    assert.match(t, /Second session 2002/);
    assert.doesNotMatch(t, /First session/);
    assert.equal(pdfInfo(file).pages, 5);
    assert.ok(pixelAt(file, 0, first[1].x - 3, first[1].y + 5, 6, 30).every((v) => v > 245), 'the rectangle left its old place');

    // third start, another new profile: still editable; delete the text, save
    s = await start('profile-c');
    await s.win.waitForFunction(() => window.insysApp.doc.objs[0].length === 3, null, { timeout: 20000 });
    assert.deepEqual(await items(s.win), second);
    await s.win.click('#toolbar [data-tool="select"]');
    await clickAt(s.win, 1, second[0].x + 10, second[0].y + 6);
    await s.win.keyboard.press('Delete');
    assert.equal((await items(s.win)).length, 2);
    await saveFromMenu(s);
    await s.a.close();
    assert.doesNotMatch(pdfText(file, 0), /session/);
    assert.match(pdfText(file, 0), /Page 1 heading/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
