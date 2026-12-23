// Runs the real desktop app (Electron) and checks the parts the browser tests cannot reach:
// files on disk (opening one named on the command line, Save, Save As, recent files), the
// native menu, the rule that the page may only write files chosen in a dialog, PDF export
// through the app's own engine, the show's windows (full screen, the audience window of the
// presenter view), tabs moved to a window of their own, the question before closing with
// unsaved changes, the copies kept for recovery after a crash, and that the app asks the
// internet for nothing.
// Set INSYS_APP_EXE to the program of a packaged build to test that build.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { unzipSync } from '../app/vendor/fflate.js';
import { readPptx } from '../app/js/core/pptx-read.js';
import { writePptx } from '../app/js/core/pptx-write.js';
import { newDeck } from '../app/js/core/themes.js';
import { addSlide, setNotes } from '../app/js/core/ops.js';
import { textBody, para, titleOf, plainText } from '../app/js/core/model.js';
import { checkOffline } from '../../design/js/offline-check.mjs';
import { python, pdfPages } from './helpers-core.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-slides-desktop-')));
const home = path.join(tmp, 'home');           // the app keeps its settings and recovery copies under here
const profile = path.join(tmp, 'profile');
let app, page, proc, mainPid;
// On Linux the app needs a display; run under xvfb-run on a machine without one.
const skip = process.platform === 'linux' && !process.env.DISPLAY ? 'no display (use: xvfb-run -a npm test)' : false;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const opts = { skip, timeout: 120000 };   // a test that hangs fails instead of holding up the run
const MM = 72 / 25.4;
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what || 'value'}: ${a} is not within ${tol} of ${b}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function start(...files) {
  const exe = process.env.INSYS_APP_EXE;
  const env = { ...process.env, INSYS_SLIDES_DATA: home };
  app = await electron.launch(exe
    ? { executablePath: exe, args: ['--no-sandbox', `--user-data-dir=${profile}`, ...files], env }
    : { executablePath: require('electron'), args: [root, '--no-sandbox', `--user-data-dir=${profile}`, ...files], cwd: root, env });
  proc = app.process();
  // On Windows the test tool starts the app through a command shell, so the process it
  // hands back is the shell. This is the app's own main process.
  mainPid = await app.evaluate(() => process.pid);
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.waitForSelector('body[data-ready="1"]');
}
const menuClick = (labels) => app.evaluate(({ Menu, BrowserWindow }, labels) => {
  let items = Menu.getApplicationMenu().items, item;
  for (const label of labels) {
    item = items.find((i) => i.label === label);
    if (!item) throw new Error(`No menu item "${label}" among: ${items.map((i) => i.label).join(', ')}`);
    items = item.submenu ? item.submenu.items : [];
  }
  item.click(undefined, BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0], undefined);
}, labels);
const state = (fn, arg) => page.evaluate(fn, arg);
const drawn = (p = page) => p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const titles = (p = page) => p.evaluate(() => { const d = window.insys.app.doc.deck; return d.order.map((id) => { const t = d.slides[id].shapes.find((x) => x.ph && /title/i.test(x.ph.type || '')); return t && t.text ? t.text.paras.map((q) => q.runs.map((r) => r.text || '').join('')).join(' ') : ''; }); });
const docNames = (p = page) => p.evaluate(() => window.insys.app.docs.map((d) => d.name));
const dirty = () => state(() => { const d = window.insys.app.doc; return d.history.dirty || !!d.forced; });
const winTitle = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => !/show$/.test(w.getTitle())).getTitle());
/** Click the title of the slide on screen and type at its end. */
async function typeTitle(text, p = page) {
  const b = await p.evaluate(() => { const d = window.insys.app.doc; const s = d.deck.slides[d.view.slideId].shapes.find((x) => x.ph && /title/i.test(x.ph.type || '')); const r = document.querySelector(`#slide g.sl-sh[data-id="${s.id}"] .sl-hit`).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await p.mouse.click(b.x, b.y); await drawn(p);
  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await p.keyboard.type(text);
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape'); await drawn(p);
}
/** Make the next system file dialog answer with this path, without showing it. */
const answerDialog = (kind, file) => app.evaluate(({ dialog }, { kind, file }) => {
  if (kind === 'save') dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  else dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
}, { kind, file });
/** A PowerPoint file on disk as the app's own reader reads it in Node: the titles of its slides. */
const onDisk = (file) => { const { deck } = readPptx(new Uint8Array(fs.readFileSync(file))); return deck.order.map((id) => titleOf(deck.slides[id])); };
function makeDeck(file, names, { kind = 'pptx', notes = null } = {}) {
  const deck = newDeck({ title: names[0], author: 'Tester' });
  const body = Object.values(deck.layouts)[1];
  names.forEach((name, i) => { const id = i === 0 ? deck.order[0] : addSlide(deck, body.id); deck.slides[id].shapes[0].text = textBody([para(name)]); if (notes && notes[i]) setNotes(deck.slides[id], notes[i]); });
  fs.writeFileSync(file, writePptx(deck, { kind, now: new Date('2026-12-23T10:00:00Z') }));
  return file;
}
const talk = path.join(tmp, 'Talk for Sam.pptx');
const second = path.join(tmp, 'Second.pptx');
const showFile = path.join(tmp, 'Straight to the show.ppsx');

before(async () => {
  if (skip) return;
  makeDeck(talk, ['A talk', 'Its middle', 'Its end'], { notes: [null, 'Say this in the middle.', null] });
  makeDeck(second, ['The second file']);
  makeDeck(showFile, ['Show one', 'Show two'], { kind: 'ppsx' });
  await start();
});
/** Stop the app without it asking about unsaved changes. */
async function stop() {
  if (!app) return;
  await Promise.race([app.close().catch(() => {}), sleep(4000)]);
  killAll();
  app = null;
}
/** Make sure nothing of the app is left running: the process the test tool started and everything under it. */
function killAll() {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  else try { proc.kill('SIGKILL'); } catch { /* already gone */ }
}
// A test that fails halfway must not leave a show running, or a made-up screen, for the tests
// after it: on the first Mac run one failure in the show made five later tests fail with it.
afterEach(async () => {
  if (!app || !page || page.isClosed()) return;
  try {
    await app.evaluate(({ screen }) => { if (globalThis.__realDisplays) { screen.getAllDisplays = globalThis.__realDisplays; delete globalThis.__realDisplays; } });
    if (await page.evaluate(() => !!(window.insys && window.insys.app.show))) {
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !window.insys.app.show, null, { timeout: 5000 });
    }
    const showWindows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => /show$/.test(w.getTitle())).length);
    for (let i = 0; i < 50 && (await showWindows()) > 0; i++) await sleep(100);
  } catch { /* the app of that test has gone */ }
});
after(async () => {
  await stop();
  // Windows lets go of an app's files a moment after the app has gone
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

test('the desktop app starts on its first screen, sandboxed, and reports its version', opts, async () => {
  assert.equal(await page.isVisible('#welcome'), true);
  assert.equal(await state(() => window.insys.app.version), version);
  assert.equal(await state(() => typeof window.require), 'undefined', 'the page has no access to Node');
  assert.equal(await state(() => typeof window.process), 'undefined');
  assert.deepEqual(await state(() => Object.keys(window.insysNative).sort()), ['cancelClose', 'chooseFolder', 'claimTab', 'clearRecovery', 'closeNow', 'displays', 'listWindows', 'mergeAllWindows', 'moveDoc', 'onAdoptDoc', 'onMenu', 'onOpenFile', 'onReleaseDocs', 'openDialog', 'openExternal', 'openPath', 'pathOf', 'print', 'ready', 'recent', 'revealLinkedFile', 'saveDialog', 'savePdf', 'saveRecovery', 'setFullScreen', 'setSpellLanguage', 'setState', 'setTheme', 'showInFolder', 'writeFile', 'writeInFolder']);
  const prefs = await app.evaluate(({ BrowserWindow }) => { const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration }; });
  assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false });
  assert.equal(await winTitle(), 'InSys Slides');
  assert.equal(await page.locator('#recentList button').count(), 0, 'nothing has been opened yet');
});

test('the menu bar has the usual menus, and its entries work the window', opts, async () => {
  const top = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label));
  assert.deepEqual(top.slice(-7), ['File', 'Edit', 'View', 'Slide', 'Show', 'Window', 'Help']);
  const fileMenu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items.map((i) => i.label).filter(Boolean));
  for (const label of ['New Presentation', 'Open…', 'Open Recent', 'Save', 'Save As…', 'Save as Template…', 'Save as Show…', 'Export as PDF…', 'Export Slides as Pictures…', 'Print…']) assert.ok(fileMenu.includes(label), `File has ${label} (${fileMenu.join(', ')})`);
  await menuClick(['File', 'New Presentation']);
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  await drawn();
  await typeTitle('Typed in the desktop app');
  assert.deepEqual(await titles(), ['Typed in the desktop app']);
  assert.match(await winTitle(), /^Presentation 1\.pptx( •)? - InSys Slides$/);
  await menuClick(['Slide', 'New Slide']);
  await page.waitForFunction(() => window.insys.app.doc.deck.order.length === 2);
  await menuClick(['View', 'All Slides']);
  await page.waitForFunction(() => window.insys.app.doc.view.sorter === true);
  await menuClick(['View', 'Slides']);
  await page.waitForFunction(() => window.insys.app.doc.view.sorter === false);
  // one key press acts once, although the window and the menu both know the key
  await page.keyboard.press(`${mod}+m`);
  await page.waitForFunction(() => window.insys.app.doc.deck.order.length >= 3);
  await sleep(500);
  assert.equal(await state(() => window.insys.app.doc.deck.order.length), 3, 'one press of the key made one slide');
  await menuClick(['Edit', 'Undo']);
  await page.waitForFunction(() => window.insys.app.doc.deck.order.length === 2);
});

test('Save asks where the first time, then writes to the same file; Save As makes another', opts, async () => {
  const first = path.join(tmp, 'My talk.pptx');
  await answerDialog('save', first);
  await page.keyboard.press(`${mod}+s`);
  await page.waitForFunction(() => !window.insys.app.doc.history.dirty && window.insys.app.doc.path);
  assert.deepEqual(onDisk(first), ['Typed in the desktop app', '']);
  assert.equal(await winTitle(), 'My talk.pptx - InSys Slides');
  const thumb = unzipSync(new Uint8Array(fs.readFileSync(first)))['docProps/thumbnail.jpeg'];
  assert.ok(thumb && thumb[0] === 0xff && thumb[1] === 0xd8, 'the file carries a small picture of its first slide');
  // the second save does not ask (a dialog now would fail the test)
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => { throw new Error('asked again'); }; });
  await page.locator('#thumbs .thumb').nth(1).click(); await drawn();
  await typeTitle('More');
  await page.waitForFunction(() => window.insys.app.doc.history.dirty);
  assert.match(await winTitle(), process.platform === 'darwin' ? /^My talk\.pptx - / : /^My talk\.pptx • - /);
  await sleep(600); // a menu entry that follows its own key within a moment is taken as the same press
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => !window.insys.app.doc.history.dirty);
  assert.deepEqual(onDisk(first), ['Typed in the desktop app', 'More']);
  assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.includes('.tmp')), [], 'no half-written files are left behind');
  const copy = path.join(tmp, 'A copy.pptx');
  await answerDialog('save', copy);
  await menuClick(['File', 'Save As…']);
  await page.waitForFunction(() => window.insys.app.doc.name === 'A copy.pptx');
  assert.deepEqual(onDisk(copy), ['Typed in the desktop app', 'More']);
  assert.equal(await state(() => window.insys.app.doc.path), copy);
  // a template is written beside it and the presentation stays where it is
  const tpl = path.join(tmp, 'House.potx');
  await answerDialog('save', tpl);
  await menuClick(['File', 'Save as Template…']);
  for (let i = 0; i < 100 && !fs.existsSync(tpl); i++) await sleep(100);
  assert.equal(readPptx(new Uint8Array(fs.readFileSync(tpl))).deck.meta.kind, 'potx');
  assert.equal(await state(() => window.insys.app.doc.path), copy);
});

test('the page can only write files that were chosen in a dialog', opts, async () => {
  const sneaky = path.join(tmp, 'not-chosen.pptx');
  const res = await state(async (p) => { try { await window.insysNative.writeFile(p, new Uint8Array([1, 2, 3]), {}); return 'written'; } catch (e) { return String(e.message || e); } }, sneaky);
  assert.match(res, /not chosen in a file dialog/);
  assert.equal(fs.existsSync(sneaky), false);
  const read = await state(async (p) => { try { const r = await window.insysNative.openPath(p); return r ? 'opened' : 'refused'; } catch (e) { return 'refused'; } }, second);
  assert.equal(read, 'refused', 'nor read a file that is not in the list of recent files');
  const folder = await state(async (p) => { try { await window.insysNative.writeInFolder(p, 'x.png', new Uint8Array([1])); return 'written'; } catch (e) { return String(e.message || e); } }, tmp);
  assert.match(folder, /not chosen in a folder dialog/);
});

test('File > Open reads a PowerPoint file from disk into a new tab', opts, async () => {
  await answerDialog('open', talk);
  await menuClick(['File', 'Open…']);
  await page.waitForFunction(() => window.insys.app.docs.length === 2);
  await drawn();
  assert.deepEqual(await docNames(), ['A copy.pptx', 'Talk for Sam.pptx']);
  assert.deepEqual(await titles(), ['A talk', 'Its middle', 'Its end']);
  assert.equal(await dirty(), false);
  assert.equal(await winTitle(), 'Talk for Sam.pptx - InSys Slides');
  // the same file opened again is shown, not opened twice
  await menuClick(['File', 'Open…']);
  await sleep(500);
  assert.equal((await docNames()).length, 2);
});

test('a PDF is exported by the app itself: a page a slide at the slide\'s size, with text that can be searched', { ...opts, skip: skip || (python ? false : 'needs Python with pypdf') }, async () => {
  const out = path.join(tmp, 'Talk.pdf');
  await answerDialog('save', out);
  await menuClick(['File', 'Export as PDF…']);
  await page.waitForSelector('#dialogs .dlg');
  assert.equal(await page.textContent('#dialogs .dlg h2'), 'Export a PDF');
  await page.click('#dialogs .dlg button.primary');
  for (let i = 0; i < 200 && !fs.existsSync(out); i++) await sleep(100);
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  let pages = pdfPages(out);
  assert.equal(pages.length, 3);
  for (const p of pages) { near(p.w, 338.67 * MM, 1.5, 'page width'); near(p.h, 190.5 * MM, 1.5, 'page height'); }
  assert.deepEqual(pages.map((p) => p.text.replace(/\s+/g, ' ').trim()), ['A talk', 'Its middle', 'Its end']);
  assert.match(await page.textContent('#toasts'), /Saved Talk\.pdf/);
  // notes pages of slides 2 to 3, on A4
  const notes = path.join(tmp, 'Talk notes.pdf');
  await answerDialog('save', notes);
  await menuClick(['File', 'Export as PDF…']);
  await page.waitForSelector('#dialogs .dlg');
  await page.locator('#dialogs .dlg [name="what"][value="notes"]').check();
  await page.fill('#dialogs .dlg [name="range"]', '2-3');
  await page.selectOption('#dialogs .dlg [name="paper"]', 'A4');
  await page.click('#dialogs .dlg button.primary');
  for (let i = 0; i < 200 && !fs.existsSync(notes); i++) await sleep(100);
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  pages = pdfPages(notes);
  assert.equal(pages.length, 2);
  near(pages[0].w, 210 * MM, 1.5, 'A4 width'); near(pages[0].h, 297 * MM, 1.5, 'A4 height');
  assert.match(pages[0].text.replace(/\s+/g, ' '), /Its middle.*Say this in the middle\./);
  assert.equal(await state(() => document.getElementById('printArea').childElementCount), 0);
});

test('pictures of the slides are written into the folder that was chosen', opts, async () => {
  const folder = path.join(tmp, 'pictures');
  fs.mkdirSync(folder);
  await answerDialog('open', folder);
  await menuClick(['File', 'Export Slides as Pictures…']);
  await page.waitForSelector('#dialogs .dlg');
  await page.selectOption('#dialogs .dlg [name="width"]', '1280');
  await page.click('#dialogs .dlg button.primary');
  for (let i = 0; i < 200 && fs.readdirSync(folder).length < 3; i++) await sleep(100);
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  const files = fs.readdirSync(folder).sort();
  assert.deepEqual(files, ['Talk for Sam - Slide 01.png', 'Talk for Sam - Slide 02.png', 'Talk for Sam - Slide 03.png']);
  const png = fs.readFileSync(path.join(folder, files[0]));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1280, 720]);
});

test('the show fills the screen and Escape brings the window back; in a window it does not', opts, async () => {
  const full = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return w.isFullScreen() || (process.platform === 'darwin' && w.isSimpleFullScreen()); });
  await page.locator('#thumbs .thumb').first().click(); await drawn();
  assert.equal(await full(), false);
  await menuClick(['Show', 'From the First Slide']);
  await page.waitForFunction(() => window.insys.app.show && window.insys.app.show.at);
  for (let i = 0; i < 150 && !(await full()); i++) await sleep(100);
  assert.equal(await full(), true, 'the window is full screen for the show');
  assert.match(await state(() => [...document.querySelectorAll('#showLayer .show-layer')].at(-1).textContent), /A talk/);
  const size = await state(() => { const r = document.getElementById('showLayer').getBoundingClientRect(); return [r.width, r.height, window.innerWidth, window.innerHeight]; });
  assert.deepEqual([size[0], size[1]], [size[2], size[3]], 'the show covers the whole window');
  // the menu's keys do not reach the editor behind the show
  await page.keyboard.press(`${mod}+m`); await sleep(300);
  assert.equal(await state(() => window.insys.app.doc.deck.order.length), 3, 'no slide was added during the show');
  await page.keyboard.press('ArrowRight'); await sleep(700);
  assert.equal(await state(() => { const s = window.insys.app.show; return s.doc.deck.order.indexOf(s.at); }), 1);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.insys.app.show || !window.insys.app.show.doc);
  for (let i = 0; i < 150 && (await full()); i++) await sleep(100);
  assert.equal(await full(), false, 'the window is as it was');
  await menuClick(['Show', 'In a Window']);
  await page.waitForFunction(() => window.insys.app.show && window.insys.app.show.at);
  await sleep(300);
  assert.equal(await full(), false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.insys.app.show || !window.insys.app.show.doc);
});

test('the presenter view puts the audience in a window of its own, which follows the presenter and closes with the show', opts, async () => {
  const screens = await state(() => window.insysNative.displays());
  assert.ok(screens.length >= 1 && screens.every((d) => d.width > 0 && d.label), 'the app knows the screens of this computer');
  await page.locator('#thumbs .thumb').first().click(); await drawn();
  const [child] = await Promise.all([app.waitForEvent('window'), menuClick(['Show', 'Presenter View'])]);
  await page.waitForFunction(() => window.insys.app.show && window.insys.app.show.at);
  await child.waitForSelector('.show-layer');
  const wins = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ title: w.getTitle(), menu: w.isMenuBarVisible(), prefs: (({ sandbox, contextIsolation, nodeIntegration }) => ({ sandbox, contextIsolation, nodeIntegration }))(w.webContents.getLastWebPreferences()) })));
  assert.equal(wins.length, 2);
  const aud = wins.find((w) => /show$/.test(w.title));
  assert.ok(aud, `the audience window is there (${wins.map((w) => w.title).join(', ')})`);
  assert.deepEqual(aud.prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false });
  assert.equal(await child.evaluate(() => typeof window.insysNative), 'undefined', 'the audience window has no bridge to the system');
  assert.match(await child.evaluate(() => [...document.querySelectorAll('.show-layer')].at(-1).textContent), /A talk/);
  assert.match(await child.evaluate(() => getComputedStyle(document.querySelector('.show-layer p span, .show-layer p')).fontFamily), /Inter/, 'with the fonts of the presentation');
  assert.equal(await child.evaluate(() => document.fonts.check('32px "Inter"')), true);
  assert.equal(await page.isVisible('.pv'), true);
  await page.keyboard.press('ArrowRight');
  await child.waitForFunction(() => /Its middle/.test([...document.querySelectorAll('.show-layer')].at(-1).textContent));
  assert.match(await page.locator('.pv').innerText(), /Say this in the middle\./, 'the presenter sees the notes');
  assert.doesNotMatch(await child.evaluate(() => document.body.innerText), /Say this in the middle/, 'the audience does not');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.insys.app.show || !window.insys.app.show.doc);
  for (let i = 0; i < 50 && (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) > 1; i++) await sleep(100);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'the audience window closed with the show');
  assert.equal(await page.isVisible('.pv'), false);
});

test('with a second screen the audience gets that screen, full screen, and the presenter view fills this one', opts, async () => {
  // This computer has one screen, so a second one is made up for the app: a screen of 800 by 600.
  await app.evaluate(({ screen }) => {
    const real = screen.getAllDisplays()[0];
    const other = { ...real, id: 4242, label: 'Projector', bounds: { x: 0, y: 0, width: 800, height: 600 }, workArea: { x: 0, y: 0, width: 800, height: 600 }, size: { width: 800, height: 600 } };
    globalThis.__realDisplays = screen.getAllDisplays;
    screen.getAllDisplays = () => [real, other];
  });
  // where the Dock and the menu bar leave room for windows: the same after the show as before it
  const room = () => app.evaluate(({ screen }) => { const d = screen.getPrimaryDisplay(); return { area: d.workArea, screen: d.bounds }; });
  const before = await room();
  try {
    const screens = await state(() => window.insysNative.displays());
    assert.deepEqual(screens.map((d) => [d.label, d.here]), [[screens[0].label, true], ['Projector', false]]);
    const [child] = await Promise.all([app.waitForEvent('window'), menuClick(['Show', 'Presenter View'])]);
    await page.waitForFunction(() => window.insys.app.show && window.insys.app.show.at);
    await child.waitForSelector('.show-layer');
    assert.match(child.url(), /show\.html\?display=4242&full=1$/, 'the audience window was asked for on the other screen, full screen');
    const wins = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ show: /show$/.test(w.getTitle()), full: w.isFullScreen() || (process.platform === 'darwin' && w.isSimpleFullScreen()), bounds: w.getBounds() })));
    let w = await wins();
    for (let i = 0; i < 150 && !w.every((x) => x.full); i++) { await sleep(100); w = await wins(); }
    const aud = w.find((x) => x.show), pres = w.find((x) => !x.show);
    assert.equal(aud.full, true, 'the audience window is full screen');
    assert.equal(pres.full, true, 'and so is the presenter view');
    if (process.platform === 'darwin') {
      // the made-up screen is 800 by 600: on a Mac the window has grown from that to the screen it is on
      for (let i = 0; i < 50 && (await wins()).find((x) => x.show).bounds.width !== before.screen.width; i++) await sleep(100);
      const b = (await wins()).find((x) => x.show).bounds;
      assert.equal(b.width, before.screen.width, 'the audience window is as wide as its screen');
      assert.ok(b.height >= before.area.height, `the audience window covers its screen from top to bottom (${b.height} of ${before.screen.height})`);
    }
    assert.equal(await page.isVisible('.pv'), true);
    assert.match(await page.locator('.pv').innerText(), /Its middle|Its end|Next/);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.insys.app.show || !window.insys.app.show.doc);
    for (let i = 0; i < 150 && ((await wins()).length > 1 || (await wins())[0].full); i++) await sleep(100);
    w = await wins();
    assert.equal(w.length, 1, 'the audience window closed with the show');
    assert.equal(w[0].full, false, 'and this window is as it was');
    let after = await room();
    for (let i = 0; i < 100 && JSON.stringify(after.area) !== JSON.stringify(before.area); i++) { await sleep(100); after = await room(); }
    assert.deepEqual(after.area, before.area, 'the Dock and the menu bar are back where they were');
  } finally {
    await app.evaluate(({ screen }) => { screen.getAllDisplays = globalThis.__realDisplays; });
  }
});

test('the theme chosen in the app is also the theme of the window itself', opts, async () => {
  const source = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  const behind = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase());
  const tabRow = () => page.evaluate(() => { const [r, g, b] = getComputedStyle(document.querySelector('#doctabs')).backgroundColor.match(/\d+/g).map(Number); return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''); });
  await page.emulateMedia({ colorScheme: null });
  await state(() => { window.insys.run('theme-dark'); });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await sleep(200);
  assert.equal(await source(), 'dark');
  assert.equal(await behind(), await tabRow(), 'in the dark theme the window behind the page has the colour of the row of tabs');
  await state(() => { window.insys.run('theme-light'); });
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await sleep(200);
  assert.equal(await source(), 'light');
  assert.equal(await behind(), await tabRow());
  await state(() => { window.insys.run('theme-system'); });
  await sleep(100);
  assert.equal(await source(), 'system');
});

test('the right-click menu offers what fits the place', opts, async () => {
  const labels = () => state(() => window.insysContext().map((i) => (typeof i === 'string' ? i : i.label)).filter(Boolean));
  await state(() => { window.insys.stage.select([]); });
  const empty = await labels();
  for (const label of ['Paste', 'New slide']) assert.ok(empty.some((l) => l.startsWith(label)), `${label} is offered on the empty slide (${empty.join(', ')})`);
  await state(() => { const d = window.insys.app.doc; window.insys.stage.select([d.deck.slides[d.view.slideId].shapes[0].id]); });
  const onShape = await labels();
  for (const label of ['Cut', 'Copy', 'Paste', 'Duplicate', 'Delete', 'Bring to the front', 'Link…', 'Alt text…']) assert.ok(onShape.includes(label), `${label} is offered on an item (${onShape.join(', ')})`);
});

test('a tab can be moved to a window of its own and back', opts, async () => {
  assert.deepEqual(await docNames(), ['A copy.pptx', 'Talk for Sam.pptx']);
  const [other] = await Promise.all([app.waitForEvent('window'), menuClick(['Window', 'Move Tab to New Window'])]);
  await other.waitForSelector('body[data-ready="1"]');
  await other.waitForFunction(() => window.insys.app.docs.length === 1);
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  assert.deepEqual(await docNames(other), ['Talk for Sam.pptx']);
  assert.deepEqual(await docNames(), ['A copy.pptx']);
  assert.deepEqual(await titles(other), ['A talk', 'Its middle', 'Its end']);
  assert.equal(await other.evaluate(() => window.insys.app.doc.path), talk, 'it still knows its file');
  assert.equal(await other.evaluate(() => window.insys.app.doc.history.dirty), false);
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find((x) => /Talk for Sam/.test(x.getTitle())); w.focus(); });
  await other.evaluate(() => window.insysNative.mergeAllWindows());
  await page.waitForFunction(() => window.insys.app.docs.length === 2).catch(() => {});
  const all = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  assert.equal(all, 1, 'the windows are one again');
  page = (await app.windows())[0];
  await page.waitForFunction(() => window.insys.app.docs.length === 2);
  assert.deepEqual((await docNames()).sort(), ['A copy.pptx', 'Talk for Sam.pptx']);
});

test('closing the window with unsaved changes asks first', opts, async () => {
  await state(() => { const a = window.insys.app; const d = a.docs.find((x) => x.name === 'Talk for Sam.pptx'); window.insys.docs.activate(d); });
  await drawn();
  await page.locator('#thumbs .thumb').nth(2).click(); await drawn();
  await typeTitle(', at last');
  await page.waitForFunction(() => window.insys.app.doc.history.dirty);
  await drawn(); await sleep(300);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await page.waitForSelector('#dialogs .dlg');
  assert.equal(await page.textContent('#dialogs .dlg h2'), 'Save the changes?');
  assert.match(await page.textContent('#dialogs .dlg'), /Talk for Sam/);
  await page.keyboard.press('Escape'); await drawn();
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'Escape keeps the window');
  assert.equal((await docNames()).length, 2);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await page.waitForSelector('#dialogs .dlg');
  await page.locator('#dialogs .dlg button', { hasText: 'Cancel' }).click(); await drawn();
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'Cancel keeps the window');
  // Save in that question writes the file
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await page.waitForSelector('#dialogs .dlg');
  const gone = app.waitForEvent('close').catch(() => {});
  await page.locator('#dialogs .dlg button.primary').click();
  await Promise.race([gone, sleep(15000)]);
  assert.deepEqual(onDisk(talk), ['A talk', 'Its middle', 'Its end, at last']);
});

test('a file named when the app starts opens, and the recent files are listed', opts, async () => {
  await stop();
  await start(second);
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  await drawn();
  assert.deepEqual(await titles(), ['The second file']);
  assert.equal(await winTitle(), 'Second.pptx - InSys Slides');
  const recent = await state(() => window.insysNative.recent());
  assert.deepEqual(recent.map((r) => r.name), ['Second.pptx', 'Talk for Sam.pptx', 'A copy.pptx', 'My talk.pptx']);
  // closing the only presentation brings the first screen back, with the list on it
  await page.keyboard.press(`${mod}+w`);
  await page.waitForSelector('#welcome:not([hidden])');
  await page.waitForSelector('#recentList button');
  assert.deepEqual(await page.locator('#recentList button').evaluateAll((els) => els.map((e) => e.title)), [second, talk, path.join(tmp, 'A copy.pptx'), path.join(tmp, 'My talk.pptx')]);
  await page.locator('#recentList button').nth(1).click();
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  await drawn();
  assert.deepEqual(await titles(), ['A talk', 'Its middle', 'Its end, at last']);
  const menu = await app.evaluate(({ Menu }) => { const f = Menu.getApplicationMenu().items.find((i) => i.label === 'File'); const r = f.submenu.items.find((i) => i.label === 'Open Recent'); return r ? r.submenu.items.map((i) => i.label).filter(Boolean) : []; });
  assert.ok(menu.some((l) => l.includes('Talk for Sam.pptx')), menu.join(', '));
});

test('after a crash, a presentation with unsaved changes is brought back', opts, async () => {
  await page.locator('#thumbs .thumb').first().click(); await drawn();
  await typeTitle(' not saved yet');
  await page.waitForFunction(() => window.insys.app.doc.history.dirty);
  const dir = path.join(home, 'data', 'recovery');
  // the copy is written a few seconds after the typing stops
  for (let i = 0; i < 200 && !(fs.existsSync(dir) && fs.readdirSync(dir).some((n) => n.endsWith('.insysrec'))); i++) await sleep(100);
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.insysrec')).length, 1);
  assert.deepEqual(onDisk(talk), ['A talk', 'Its middle', 'Its end, at last'], 'the file itself is untouched');
  // the app dies without a chance to ask anything
  process.kill(mainPid, 'SIGKILL');
  await sleep(1500);
  // The system can take a moment to let go of the killed app (it allows one copy
  // of the app at a time), so a start that fails is tried once more.
  try { await start(); } catch { killAll(); await sleep(3000); await start(); }
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  await drawn();
  assert.deepEqual(await titles(), ['A talk not saved yet', 'Its middle', 'Its end, at last']);
  assert.equal(await dirty(), true, 'it comes back as unsaved, so closing asks');
  assert.match(await state(() => document.getElementById('noticeText').textContent), /copy kept when the app closed without saving/);
  assert.equal(await state(() => window.insys.app.doc.path), talk, 'and still knows its file');
  // once it is saved, the copy goes
  await page.keyboard.press(`${mod}+s`);
  await page.waitForFunction(() => !window.insys.app.doc.history.dirty && !window.insys.app.doc.forced);
  for (let i = 0; i < 50 && fs.readdirSync(dir).length; i++) await sleep(100);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(onDisk(talk), ['A talk not saved yet', 'Its middle', 'Its end, at last']);
});

test('a show file (.ppsx) named at the start goes straight into the show, and ends on the editor', opts, async () => {
  await stop();
  await start(showFile);
  await page.waitForFunction(() => window.insys.app.show && window.insys.app.show.at, null, { timeout: 30000 });
  assert.match(await state(() => [...document.querySelectorAll('#showLayer .show-layer')].at(-1).textContent), /Show one/);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.insys.app.show || !window.insys.app.show.doc);
  assert.deepEqual(await titles(), ['Show one', 'Show two']);
  assert.equal(await state(() => window.insys.app.doc.kind), 'ppsx');
});

test('the app asks the internet for nothing, and checks spelling with the word lists inside it', opts, async (t) => {
  await stop();
  await checkOffline(t, { electron, electronPath: require('electron'), root, env: (dir) => ({ INSYS_SLIDES_DATA: dir }) });
});
