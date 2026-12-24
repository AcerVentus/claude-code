// Runs the real desktop app (Electron) and checks the parts the browser tests cannot reach:
// opening a picture given on the command line, the native menu (with the adjustments and filters
// it lists), saving to disk, Save As and Export through the system dialog, the recent list, the rule
// that the page may only write files chosen in a dialog, pictures on the system clipboard, more
// windows, one undo per key press, and the question about changes that are not saved.
// Set INSYS_APP_EXE to the program of a packaged build to test that build.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { state, px, flatBitmap, flatHash, drag, tool, colors, zoom, settle, dialogTitle, field, panelApply, waitToast, clearToasts } from './helpers-ui.mjs';
import { picture, same, oracle } from './helpers-core.mjs';
import { encodePng, decodePng } from '../app/js/core/png.js';
import { checkNoPermissions } from '../../design/js/permissions-check.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-photo-desktop-')));
const docPath = path.join(tmp, 'harbour.png');
const userData = path.join(tmp, 'profile');
const source = picture(96, 64, 12, 'opaque');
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
const menuLabels = (labels) => app.evaluate(({ Menu }, labels) => {
  let items = Menu.getApplicationMenu().items;
  for (const label of labels) items = items.find((i) => i.label === label).submenu.items;
  return items.map((i) => i.label);
}, labels);
const saveTo = (file) => app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => (file ? { canceled: false, filePath: file } : { canceled: true }); }, file);
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const waitDialog = (p, title) => p.waitForFunction((t) => { const d = document.querySelector('#dialogs .backdrop:last-child .dlg h2'); return d && d.textContent === t; }, title);
const primary = (p) => p.click('#dialogs .backdrop:last-child .dlg button.primary');
const history = () => page.evaluate(() => window.insysApp.doc.historyIndex);

before(async () => {
  if (skip) return;
  fs.writeFileSync(docPath, encodePng(source));
  const exe = process.env.INSYS_APP_EXE;
  app = await electron.launch(exe
    ? { executablePath: exe, args: ['--no-sandbox', `--user-data-dir=${userData}`, docPath] }
    : { executablePath: require('electron'), args: [root, '--no-sandbox', `--user-data-dir=${userData}`, docPath], cwd: root });
  page = await app.firstWindow();
  await page.waitForSelector('body[data-ready="1"]');
});
after(async () => { await app?.close().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true }); });

test('the desktop app starts, reports its version and opens the picture named on the command line', { skip }, async () => {
  await page.waitForFunction(() => window.insysApp.doc);
  assert.equal(await page.evaluate(() => window.insysApp.version), '1.0.3');
  const s = await state(page);
  assert.deepEqual([s.w, s.h, s.layers.length, s.dirty, s.file.name, s.file.format], [96, 64, 1, false, 'harbour.png', 'png']);
  assert.equal(await page.evaluate(() => window.insysApp.file.path), docPath);
  assert.ok(same(await flatBitmap(page), source), 'the pixels are those of the file');
  const title = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
  assert.match(title, /harbour\.png/);
  assert.equal(await page.evaluate(() => location.protocol), 'insys:');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined', 'the page has no access to Node');
  assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
});

test('the theme chosen in the app is also the theme of the window itself, and no dark line can show under the menu bar', { skip }, async () => {
  const source = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  const usesDark = () => app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
  // On Windows a hair of the window can show between the menu bar and the page: it has the colour of the app bar.
  const behind = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase());
  const topRow = () => page.evaluate(() => {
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
  assert.equal(await behind(), await topRow(), 'in the dark theme the window behind the page has the colour of the app bar');
  await page.evaluate(() => window.insysApp.run('theme-light'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'light');
  assert.equal(await usesDark(), false);
  assert.equal(await behind(), await topRow(), 'in the light theme the window behind the page has the colour of the app bar');
  assert.equal(await behind(), '#ffffff');
  await page.evaluate(() => window.insysApp.run('theme-system'));
  await page.waitForTimeout(100);
  assert.equal(await source(), 'system');
});

test('the native menu lists every adjustment and filter and drives the app', { skip }, async () => {
  const adjustments = await menuLabels(['Image', 'Adjustments']);
  for (const name of ['Auto Contrast', 'Brightness and contrast…', 'Levels…', 'Curves…', 'Hue and saturation…', 'Black and white…', 'Invert', 'Remove colour']) assert.ok(adjustments.includes(name), `Adjustments has ${name}: ${adjustments}`);
  assert.deepEqual((await menuLabels(['Filter'])).slice(2), ['Blur', 'Sharpen', 'Noise', 'Stylise', 'Distort']);
  assert.deepEqual(await menuLabels(['Filter', 'Blur']), ['Gaussian blur…', 'Box blur…', 'Motion blur…', 'Zoom blur…']);
  assert.ok((await menuLabels(['Layer', 'New Adjustment Layer'])).includes('Curves'));
  // View
  const z = (await state(page)).zoom;
  await menuClick(['View', 'Zoom In']); await page.waitForFunction((z) => window.insysApp.view.zoom > z, z);
  await menuClick(['View', 'Actual Size']); await page.waitForFunction(() => window.insysApp.view.zoom === 1);
  // an adjustment without settings works at once; Edit, Undo takes it back
  const was = await px(page, 20, 20);
  await menuClick(['Image', 'Adjustments', 'Invert']); await page.waitForFunction(() => window.insysApp.doc.historyIndex === 1);
  assert.deepEqual(await px(page, 20, 20), [255 - was[0], 255 - was[1], 255 - was[2], 255]);
  await menuClick(['Edit', 'Undo']); await page.waitForFunction(() => window.insysApp.doc.historyIndex === 0);
  assert.deepEqual(await px(page, 20, 20), was); assert.equal((await state(page)).dirty, false);
  // a filter with settings opens its panel; applying it changes the picture
  const hash = await flatHash(page);
  await menuClick(['Filter', 'Blur', 'Gaussian blur…']); await page.waitForFunction(() => window.insysApp.busyPanel);
  assert.equal(await page.evaluate(() => window.insysApp.busyPanel.title), 'Gaussian blur');
  await panelApply(page); assert.notEqual(await flatHash(page), hash); assert.equal((await state(page)).history.at(-1), 'Gaussian blur');
  await menuClick(['Edit', 'Undo']); await page.waitForFunction(() => window.insysApp.doc.historyIndex === 0); assert.equal(await flatHash(page), hash);
  // Layer menu
  await menuClick(['Layer', 'New Layer']); await page.waitForFunction(() => window.insysApp.doc.layers.length === 2);
  await menuClick(['Edit', 'Undo']); await page.waitForFunction(() => window.insysApp.doc.layers.length === 1);
});

test('one press of undo takes back exactly one step', { skip }, async () => {
  await zoom(page, 4); await tool(page, 'pencil'); await colors(page, [255, 0, 0]);
  for (const y of [10, 20, 30]) await drag(page, [[10, y], [40, y]]);
  assert.equal(await history(), 3);
  await page.keyboard.press(`${mod}+z`); await page.waitForTimeout(400);
  assert.equal(await history(), 2, 'the key and the menu bar do not both undo');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y'); await page.waitForTimeout(400);
  assert.equal(await history(), 3);
  await menuClick(['Edit', 'Undo']); await page.waitForTimeout(400); assert.equal(await history(), 2);
  await menuClick(['Edit', 'Redo']); await page.waitForTimeout(400); assert.equal(await history(), 3);
});

test('File, Save writes the changed picture back to the same file on disk', { skip }, async () => {
  assert.equal((await state(page)).dirty, true);
  await page.waitForTimeout(300); // let the state reach the main process
  const edited = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return process.platform === 'darwin' ? w.isDocumentEdited() : w.getTitle().includes('•'); });
  assert.ok(edited, 'the window shows there are changes that are not saved');
  const before = fs.readFileSync(docPath);
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => !window.insysApp.doc.dirty, null, { timeout: 20000 });
  const written = fs.readFileSync(docPath); assert.notDeepEqual(written, before);
  assert.ok(same(decodePng(new Uint8Array(written)), await flatBitmap(page)));
  const info = oracle('imginfo', docPath); assert.equal(info.format, 'PNG'); assert.deepEqual(info.size, [96, 64]);
  assert.deepEqual(decodePng(new Uint8Array(written)).pixel(20, 10), [255, 0, 0, 255]);
  assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.endsWith('.tmp')), [], 'no temporary file is left behind');
  // the keyboard shortcut saves too
  await drag(page, [[10, 40], [40, 40]]);
  const stamp = fs.statSync(docPath).mtimeMs; await page.waitForTimeout(50);
  await page.keyboard.press(`${mod}+s`);
  for (let i = 0; i < 50 && fs.statSync(docPath).mtimeMs === stamp; i++) await page.waitForTimeout(100);
  assert.notEqual(fs.statSync(docPath).mtimeMs, stamp);
  await page.waitForFunction(() => !window.insysApp.doc.dirty); await settle(page); await clearToasts(page);
});

test('Save As and Export go through the system dialog; layers are kept in a project', { skip }, async () => {
  await menuClick(['Layer', 'New Layer']); await page.waitForFunction(() => window.insysApp.doc.layers.length === 2);
  await colors(page, [0, 0, 255]); await tool(page, 'pencil'); await drag(page, [[50, 10], [80, 10]]);
  // File, Save does not write a flat PNG over the file now: it asks
  const before = fs.readFileSync(docPath), project = path.join(tmp, 'harbour work.insysphoto');
  await saveTo(project);
  await menuClick(['File', 'Save']); await waitDialog(page, 'Save as');
  assert.equal(await page.locator('#dialogs .dlg input[name="format"]:checked').getAttribute('value'), 'project');
  await primary(page); await page.waitForFunction((p) => window.insysApp.file.path === p, project);
  assert.deepEqual(fs.readFileSync(docPath), before, 'the PNG was left alone');
  const zip = oracle('zipinfo', project); assert.equal(zip.bad, null); assert.equal(zip.manifest.layers.length, 2);
  let s = await state(page); assert.deepEqual([s.dirty, s.file.name, s.file.format], [false, 'harbour work.insysphoto', 'project']);
  await clearToasts(page);
  // Export a JPEG: the project stays the file of the window
  const jpg = path.join(tmp, 'harbour.jpg'); await saveTo(jpg);
  await menuClick(['File', 'Export…']); await waitDialog(page, 'Export'); await field(page, 'format').selectOption('jpeg'); await primary(page);
  await waitToast(page, /Exported harbour\.jpg/); await clearToasts(page);
  const info = oracle('imginfo', jpg); assert.equal(info.format, 'JPEG'); assert.deepEqual(info.size, [96, 64]);
  s = await state(page); assert.equal(s.file.name, 'harbour work.insysphoto'); assert.equal(s.layers.length, 2);
  // a Photoshop file that other software reads
  const psd = path.join(tmp, 'harbour.psd'); await saveTo(psd);
  await menuClick(['File', 'Save As…']); await waitDialog(page, 'Save as'); await page.click('#dialogs .dlg input[name="format"][value="psd"]'); await primary(page);
  await waitToast(page, /Saved a copy as harbour\.psd/); await clearToasts(page);
  const pinfo = oracle('psdinfo', psd); assert.deepEqual(pinfo.size, [96, 64]); assert.equal(pinfo.layers.length, 2);
  if (await dialogTitle(page)) await primary(page);
  // a cancelled system dialog changes nothing
  await saveTo(null);
  await menuClick(['File', 'Save As…']); await waitDialog(page, 'Save as'); await primary(page); await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.insysApp.file.path), project);
});

test('the files are remembered in the recent list', { skip }, async () => {
  const recent = JSON.parse(fs.readFileSync(path.join(userData, 'recent.json'), 'utf8'));
  assert.deepEqual(recent.slice().sort(), [docPath, path.join(tmp, 'harbour work.insysphoto'), path.join(tmp, 'harbour.jpg'), path.join(tmp, 'harbour.psd')].sort());
  const labels = await menuLabels(['File', 'Open Recent']);
  assert.ok(labels.includes('harbour.png') && labels.includes('harbour work.insysphoto'), `recent menu has ${labels}`);
});

test('the page cannot write to a file that was not chosen in a dialog', { skip }, async () => {
  const target = path.join(tmp, 'not-chosen.png');
  const err = await page.evaluate(async (target) => {
    try { await window.insysNative.writeFile(target, new Uint8Array([1, 2, 3])); return null; } catch (e) { return String(e.message || e); }
  }, target);
  assert.match(err || '', /not chosen in a file dialog/);
  assert.equal(fs.existsSync(target), false);
});

test('the page is given nothing of the computer but the files chosen: no camera, microphone, place or notices', { skip }, async () => {
  await checkNoPermissions(page);
});

test('pictures go to and come from the system clipboard', { skip }, async () => {
  await page.evaluate(() => { const d = window.insysApp.doc; d.setActive(d.layers[0].id); });
  await tool(page, 'select-rect'); await drag(page, [[8, 8], [40, 32]]);
  await menuClick(['Edit', 'Copy']); await waitToast(page, /Copied/); await clearToasts(page);
  const size = await app.evaluate(async ({ clipboard, nativeImage }) => { const [item] = await clipboard.read(); const s = nativeImage.createFromBuffer(Buffer.from(await (await item.getType('image/png')).arrayBuffer())).getSize(); return [s.width, s.height]; });
  assert.deepEqual(size, [32, 24], 'the selected part is on the clipboard for other programs');
  // a picture copied in another program
  const outside = picture(20, 12, 3, 'opaque');
  await app.evaluate(({ clipboard, ClipboardItem }, b64) => clipboard.write([new ClipboardItem({ 'image/png': new Blob([Buffer.from(b64, 'base64')], { type: 'image/png' }) })]), Buffer.from(encodePng(outside)).toString('base64'));
  const n = (await state(page)).layers.length;
  await menuClick(['Edit', 'Paste']); await page.waitForFunction((n) => window.insysApp.doc.layers.length === n + 1, n); await settle(page);
  const s = await state(page), l = s.layers.find((x) => x.w === 20 && x.h === 12); assert.ok(l, 'the outside picture became a layer');
  const got = await page.evaluate((id) => { const b = window.insysApp.doc.layers.find((x) => x.id === id).bmp; return [b.pixel(0, 0), b.pixel(19, 11)]; }, l.id);
  // the system may store the picture in its own way, so allow the smallest of differences
  const want = [outside.pixel(0, 0), outside.pixel(19, 11)];
  assert.ok(got.every((p, i) => p.every((v, c) => Math.abs(v - want[i][c]) <= 3)), `pasted ${JSON.stringify(got)}, copied ${JSON.stringify(want)}`);
});

test('File, New and File, Open make more windows', { skip }, async () => {
  await menuClick(['File', 'New…']); await waitDialog(page, 'New picture');
  await field(page, 'width').fill('320'); await field(page, 'height').fill('200');
  const [second] = await Promise.all([app.waitForEvent('window'), primary(page)]);
  await second.waitForSelector('body[data-ready="1"]'); await second.waitForFunction(() => window.insysApp.doc);
  assert.deepEqual(await second.evaluate(() => { const a = window.insysApp; return [a.doc.w, a.doc.h, a.doc.layers.length, a.file.path, a.doc.dirty]; }), [320, 200, 1, null, false]);
  assert.equal(await windows(), 2);
  assert.equal((await state(page)).file.name, 'harbour work.insysphoto', 'the first window keeps its picture');
  // Open in the second window: its own picture is replaced only when a window is needed; here a third window opens
  await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, docPath);
  const [third] = await Promise.all([app.waitForEvent('window'), second.evaluate(() => { window.insysApp.run('open'); })]);
  await third.waitForSelector('body[data-ready="1"]'); await third.waitForFunction(() => window.insysApp.doc);
  assert.equal(await third.evaluate(() => window.insysApp.file.path), docPath); assert.equal(await windows(), 3);
  await third.close(); await second.close(); await page.waitForTimeout(300);
  assert.equal(await windows(), 1);
});

test('closing with changes that are not saved asks first, and Cancel keeps the window open', { skip }, async () => {
  await page.waitForFunction(() => window.insysApp.doc.dirty); // the paste above was not saved
  await page.waitForTimeout(300); // let the flag reach the main process
  const result = await app.evaluate(({ BrowserWindow, dialog }) => {
    const asked = [];
    dialog.showMessageBoxSync = (_win, opts) => { asked.push(opts.buttons); return 2; }; // Cancel
    BrowserWindow.getAllWindows()[0].close();
    return { asked, open: BrowserWindow.getAllWindows().length };
  });
  assert.deepEqual(result.asked, [['Save', "Don't Save", 'Cancel']]);
  assert.equal(result.open, 1);
  // "Save" writes the project and then closes the window
  const project = path.join(tmp, 'harbour work.insysphoto'), stamp = fs.statSync(project).mtimeMs, layers = (await state(page)).layers.length;
  await app.evaluate(({ BrowserWindow, dialog }) => {
    dialog.showMessageBoxSync = () => 0;
    BrowserWindow.getAllWindows()[0].close();
  }).catch(() => {});
  for (let i = 0; i < 60 && fs.statSync(project).mtimeMs === stamp; i++) await new Promise((r) => setTimeout(r, 200));
  assert.notEqual(fs.statSync(project).mtimeMs, stamp, 'the project was written before the window closed');
  assert.equal(oracle('zipinfo', project).manifest.layers.length, layers);
});

test('the app asks the internet for nothing', { skip }, async (t) => {
  // "The app makes no network requests": a fresh start of the app, with the engine's own record of its
  // network activity switched on. Nothing in that record may be a web address. (Before 1.0.2 the engine's
  // spelling checker fetched a dictionary from a Google server at every start on Windows and Linux.)
  await app?.close().catch(() => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-photo-net-'));
  const netlog = path.join(dir, 'net.json'), file = path.join(dir, 'quay.png');
  fs.writeFileSync(file, encodePng(source));
  const extra = [`--log-net-log=${netlog}`, '--no-sandbox', `--user-data-dir=${path.join(dir, 'profile')}`, file];
  const exe = process.env.INSYS_APP_EXE;
  const app2 = await electron.launch(exe ? { executablePath: path.resolve(exe), args: extra } : { executablePath: require('electron'), args: [root, ...extra], cwd: root });
  try {
    const win = await app2.firstWindow();
    await win.waitForSelector('body[data-ready="1"]');
    await win.waitForFunction(() => window.insysApp.doc);
    assert.equal(await app2.evaluate(({ session }) => session.defaultSession.isSpellCheckerEnabled()), false);
    await win.waitForTimeout(2500); // anything that fetches at startup has its chance
  } finally {
    await app2.close().catch(() => {});
    let urls = null;
    try { urls = [...new Set([...fs.readFileSync(netlog, 'utf8').matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]))]; } catch { /* no record was written */ }
    fs.rmSync(dir, { recursive: true, force: true });
    if (urls) assert.deepEqual(urls.filter((u) => /^(https?|wss?|ftp):/i.test(u)), [], 'the app asked the internet for nothing');
    else t.diagnostic('no network record was written on this system; the check for network requests did not run');
  }
});
