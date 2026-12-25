// Runs the real desktop app (Electron) and checks the parts the browser tests cannot reach:
// files on disk (opening one named on the command line, Save, Save As, the list of recent
// documents), the native menu, the rule that the page may only write files chosen in a
// dialog, PDF export, the question before closing with unsaved changes, and the copies kept
// for recovery after a crash.
// Set INSYS_APP_EXE to the program of a packaged build to test that build.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { exportDocx } from '../app/js/core/docx-export.js';
import { importDocx } from '../app/js/core/docx-import.js';
import { emptyDoc, para, text, plainText } from '../app/js/core/model.js';
import { checkOffline } from '../../design/js/offline-check.mjs';
import { checkLinks } from '../../design/js/links-check.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-writer-desktop-')));
const home = path.join(tmp, 'home');           // the app keeps its settings and recovery copies under here
const profile = path.join(tmp, 'profile');
let app, page, proc, mainPid;
// On Linux the app needs a display; run under xvfb-run on a machine without one.
const skip = process.platform === 'linux' && !process.env.DISPLAY ? 'no display (use: xvfb-run -a npm test)' : false;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const opts = { skip, timeout: 120000 };   // a test that hangs fails instead of holding up the run

async function start(...files) {
  const exe = process.env.INSYS_APP_EXE;
  const env = { ...process.env, INSYS_WRITER_DATA: home };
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
  item.click(undefined, BrowserWindow.getAllWindows()[0], undefined);
}, labels);
const state = (fn, arg) => page.evaluate(fn, arg);
const drawn = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const settle = async () => { await drawn(); await state(() => { const ed = window.insys.mainEd(); if (ed) ed.layout.flush(); }); await drawn(); };
const texts = () => state(() => { const out = []; window.insys.mainEd().doc.descendants((n) => { if (n.type.name === 'paragraph') { out.push(n.textContent); return false; } return true; }); return out; });
const docCount = () => state(() => window.insys.app.docs.length);
const toEnd = () => state(() => { const ed = window.insys.mainEd(); ed.goTo(ed.doc.content.size); });
/** Make the next system file dialog answer with this path, without showing it. */
const answerDialog = (kind, file) => app.evaluate(({ dialog }, { kind, file }) => {
  if (kind === 'save') dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  else dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
}, { kind, file });
/** The text of a Word file on disk, paragraph by paragraph, read by the app's own reader in Node. */
const onDisk = (file) => importDocx(new Uint8Array(fs.readFileSync(file))).doc.content.flatMap((s) => s.content).map((b) => plainText(b));
function makeDocx(file, lines, title = '') {
  const doc = emptyDoc({ paper: 'Letter' });
  doc.content[0].content = lines.map((l) => para([text(l)]));
  doc.attrs.meta.title = title;
  fs.writeFileSync(file, exportDocx(doc, { now: '2026-12-07T12:00:00Z' }));
  return file;
}
const letter = path.join(tmp, 'Letter to Sam.docx');
const second = path.join(tmp, 'Second.docx');

before(async () => {
  if (skip) return;
  makeDocx(letter, ['Dear Sam,', 'Thank you for the book.'], 'A letter');
  makeDocx(second, ['The second file.']);
  await start();
});
/** Stop the app without it asking about unsaved changes. */
async function stop() {
  if (!app) return;
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
  killAll();
  app = null;
}
/** Make sure nothing of the app is left running: the process the test tool started and everything under it. */
function killAll() {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  else try { proc.kill('SIGKILL'); } catch { /* already gone */ }
}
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
  assert.deepEqual(await state(() => Object.keys(window.insysNative).sort()), ['cancelClose', 'clearRecovery', 'closeNow', 'onMenu', 'onOpenFile', 'openDialog', 'openExternal', 'openPath', 'pathOf', 'print', 'ready', 'recent', 'saveDialog', 'savePdf', 'saveRecovery', 'setSpellLanguage', 'setState', 'setTheme', 'writeFile']);
  const prefs = await app.evaluate(({ BrowserWindow }) => { const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration }; });
  assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), 'InSys Writer');
  assert.equal(await page.isHidden('#wRecentBox'), true, 'nothing has been opened yet');
});

test('the menu bar has the usual menus, and its entries work the window', opts, async () => {
  const top = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label));
  assert.deepEqual(top.slice(-8), ['File', 'Edit', 'View', 'Insert', 'Format', 'Review', 'Window', 'Help']);
  const fileMenu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items.map((i) => i.label).filter(Boolean));
  for (const label of ['New Document', 'Open…', 'Open Recent', 'Save', 'Save As…', 'Export', 'Print…']) assert.ok(fileMenu.includes(label), `File has ${label} (${fileMenu.join(', ')})`);
  await menuClick(['File', 'New Document']);
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  await settle();
  await page.keyboard.type('Typed in the desktop app');
  assert.deepEqual(await texts(), ['Typed in the desktop app']);
  assert.match(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), /^Document 1( •)? - InSys Writer$/);
  await menuClick(['Review', 'Track Changes']);
  await page.waitForFunction(() => document.getElementById('stTrack').textContent === 'Track changes: on');
  await menuClick(['Review', 'Track Changes']);
  // the menu entry reaches the page a moment later: wait for it, or it lands after the key below and undoes it
  await page.waitForFunction(() => document.getElementById('stTrack').textContent === 'Track changes: off');
  // one key press acts once, although the window and the menu both know the key
  await page.keyboard.press(`${mod}+b`); await page.keyboard.type(' bold');
  await page.keyboard.press(`${mod}+b`); await page.keyboard.type(' plain');
  const runs = await state(() => { const out = []; window.insys.mainEd().doc.descendants((n) => { if (n.isText) out.push([n.text, n.marks.map((m) => m.type.name).join()]); return true; }); return out; });
  assert.deepEqual(runs, [['Typed in the desktop app', ''], [' bold', 'bold'], [' plain', '']]);
});

test('Save asks where the first time, then writes to the same file; Save As makes another', opts, async () => {
  const first = path.join(tmp, 'My notes.docx');
  await answerDialog('save', first);
  await page.keyboard.press(`${mod}+s`);
  await page.waitForFunction(() => !window.insys.app.doc.dirty);
  assert.deepEqual(onDisk(first), ['Typed in the desktop app bold plain']);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), 'My notes - InSys Writer');
  // the second save does not ask (a dialog now would fail the test)
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => { throw new Error('asked again'); }; });
  await toEnd(); await page.keyboard.type('. More.');
  await page.waitForFunction(() => window.insys.app.doc.dirty);
  await page.waitForTimeout(600); // a menu entry that follows its own key within a moment is taken as the same press
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => !window.insys.app.doc.dirty);
  assert.deepEqual(onDisk(first), ['Typed in the desktop app bold plain. More.']);
  assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.includes('.tmp')), [], 'no half-written files are left behind');
  const copy = path.join(tmp, 'A copy.docx');
  await answerDialog('save', copy);
  await menuClick(['File', 'Save As…']);
  await page.waitForFunction(() => window.insys.app.doc.name === 'A copy.docx');
  assert.deepEqual(onDisk(copy), ['Typed in the desktop app bold plain. More.']);
  assert.equal(await state(() => window.insys.app.doc.path), copy);
});

test('the page can only write files that were chosen in a dialog', opts, async () => {
  const sneaky = path.join(tmp, 'not-chosen.docx');
  const res = await state(async (p) => { try { await window.insysNative.writeFile(p, new Uint8Array([1, 2, 3]), {}); return 'written'; } catch (e) { return String(e.message || e); } }, sneaky);
  assert.match(res, /not chosen in a file dialog/);
  assert.equal(fs.existsSync(sneaky), false);
  const read = await state(async (p) => { try { const r = await window.insysNative.openPath(p); return r ? 'opened' : 'refused'; } catch (e) { return 'refused'; } }, path.join(tmp, 'Second.docx'));
  assert.equal(read, 'refused', 'nor read a file that is not in the list of recent documents');
});

test('a link in a document leaves the app only after the person said yes, and only a web, mail or telephone address can', opts, async () => {
  // the way a click on a link goes, and the way a page that opens a window itself would go
  await checkLinks(app, { name: 'InSys Writer', tel: true, follow: (url) => page.evaluate((u) => { window.insysNative.openExternal(u); }, url) });
  await checkLinks(app, { name: 'InSys Writer', tel: true, follow: (url) => page.evaluate((u) => { window.open(u, '_blank', 'noopener'); }, url) });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
});

test('File > Open reads a Word file from disk into a new tab', opts, async () => {
  await answerDialog('open', letter);
  await menuClick(['File', 'Open…']);
  await page.waitForFunction(() => window.insys.app.docs.length === 2);
  await settle();
  assert.deepEqual(await texts(), ['Dear Sam,', 'Thank you for the book.']);
  assert.equal(await state(() => window.insys.app.doc.path), letter);
  assert.equal(await state(() => window.insys.app.doc.dirty), false);
  assert.equal(await state(() => window.insys.mainEd().doc.attrs.meta.title), 'A letter');
  // opening the same file again goes to its tab instead of opening it twice
  await answerDialog('open', letter);
  await menuClick(['File', 'Open…']);
  await drawn();
  assert.equal(await docCount(), 2);
});

test('a PDF is exported with the pages of the document', opts, async () => {
  const pdf = path.join(tmp, 'Letter.pdf');
  await answerDialog('save', pdf);
  await menuClick(['File', 'Export', 'PDF…']).catch(() => state(() => window.insys.act('export-pdf')));
  await page.waitForFunction(() => document.getElementById('busy').hidden, null, { timeout: 60000 });
  for (let i = 0; i < 100 && !fs.existsSync(pdf); i++) await new Promise((r) => setTimeout(r, 100));
  const bytes = fs.readFileSync(pdf);
  assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(bytes.length > 3000);
  const count = (bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  assert.equal(count, 1, 'a one-page letter makes a one-page PDF');
  assert.match(bytes.toString('latin1'), /\/MediaBox\s*\[\s*0 0 612 792\s*\]/, 'on US Letter paper');
});

test('a PDF of a range of pages holds those pages only', opts, async () => {
  // a document of four pages, each with its own word
  await state(() => window.insys.act('new'));
  await settle();
  await state(() => { const ed = window.insys.mainEd(); ed.focus(); });
  for (const [i, word] of ['Alpha', 'Bravo', 'Charlie', 'Delta'].entries()) {
    if (i) await page.keyboard.press(`${mod}+Enter`);
    await page.keyboard.type(`${word} page`);
  }
  await settle();
  assert.equal(await state(() => window.insys.mainEd().layout.total), 4);
  const pdf = path.join(tmp, 'Range.pdf');
  await answerDialog('save', pdf);
  await menuClick(['File', 'Export', 'PDF of a Range of Pages…']);
  await page.waitForSelector('#dialogs .dlg [name="pages"]');
  assert.equal(await page.inputValue('#dialogs .dlg [name="pages"]'), '4', 'the page the cursor is on is offered');
  await page.fill('#dialogs .dlg [name="pages"]', '2, 4');
  await page.click('#dialogs .backdrop:last-child .dlg button.primary');
  await page.waitForFunction(() => !document.querySelector('#dialogs .dlg'));
  await page.waitForFunction(() => document.getElementById('busy').hidden, null, { timeout: 60000 });
  for (let i = 0; i < 100 && !fs.existsSync(pdf); i++) await new Promise((r) => setTimeout(r, 100));
  const bytes = fs.readFileSync(pdf);
  assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
  const count = (bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  assert.equal(count, 2, 'pages 2 and 4 of four make a PDF of two pages');
  const read = spawnSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' });
  if (read.status === 0) {
    assert.match(read.stdout, /Bravo page[\s\S]*Delta page/, 'the second and the fourth page, in that order');
    assert.doesNotMatch(read.stdout, /Alpha|Charlie/);
  }
  assert.equal(await state(() => window.insys.mainEd().layout.total), 4, 'the document is not changed');
  // leave things as the tests after this one expect: this document closed without a question
  await state(async () => { const d = window.insys.app.doc; d.dirty = false; await window.insys.docs.closeDoc(d); });
  await drawn();
});

test('the theme chosen in the app is also the theme of the window itself, and no dark line can show under the menu bar', opts, async () => {
  const source = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  const usesDark = () => app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
  // On Windows a hair of the window can show between the menu bar and the page: it has the colour of the row of tabs.
  const behind = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase());
  const tabRow = () => page.evaluate(() => {
    const [r, g, b] = getComputedStyle(document.querySelector('#doctabs')).backgroundColor.match(/\d+/g).map(Number);
    return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  });
  // The test driver pins the page to a light colour scheme unless told to leave it to the window.
  await page.emulateMedia({ colorScheme: null });
  await state(() => window.insys.act('theme-dark'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'dark');
  assert.equal(await usesDark(), true);
  assert.equal(await behind(), await tabRow(), 'in the dark theme the window behind the page has the colour of the row of tabs');
  await state(() => window.insys.act('theme-light'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'light');
  assert.equal(await usesDark(), false);
  assert.equal(await behind(), await tabRow(), 'in the light theme the window behind the page has the colour of the row of tabs');
  assert.equal(await behind(), '#f4f4f1');
  await state(() => window.insys.act('theme-system'));
  await page.waitForTimeout(100);
  assert.equal(await source(), 'system');
});

test('the right-click menu offers what fits the place', opts, async () => {
  await state(() => window.insys.mainEd().goTo(3));
  const plain = await state(() => window.insysContext().map((i) => (typeof i === 'string' ? i : i.label)));
  for (const label of ['Cut', 'Copy', 'Paste', 'Link…', 'New comment', 'Font…', 'Paragraph…']) assert.ok(plain.includes(label), `${label} is offered (${plain.join(', ')})`);
  assert.ok(!plain.includes('Add a row above'));
  await state(() => { window.insys.act('table'); });
  await page.waitForSelector('#dialogs .dlg');
  await page.click('#dialogs .dlg button.primary'); await drawn();
  const inTable = await state(() => window.insysContext().map((i) => (typeof i === 'string' ? i : i.label)));
  assert.ok(inTable.includes('Add a row above') && inTable.includes('Delete this column'));
  await page.keyboard.press(`${mod}+z`); await drawn();
});

test('closing the window with unsaved changes asks first', opts, async () => {
  await toEnd(); await page.keyboard.type(' PS: see you soon.');
  await page.waitForFunction(() => window.insys.app.doc.dirty);
  await drawn();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await page.waitForSelector('#dialogs .dlg');
  assert.equal(await page.textContent('#dialogs .dlg h2'), 'Save your changes?');
  assert.match(await page.textContent('#dialogs .dlg'), /Letter to Sam/);
  await page.locator('#dialogs .dlg button', { hasText: 'Cancel' }).click(); await drawn();
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'Cancel keeps the window');
  assert.equal(await docCount(), 2);
  // Save in that question writes the file
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await page.waitForSelector('#dialogs .dlg');
  const gone = app.waitForEvent('close').catch(() => {});
  await page.locator('#dialogs .dlg button.primary').click();
  await Promise.race([gone, new Promise((r) => setTimeout(r, 15000))]);
  assert.deepEqual(onDisk(letter), ['Dear Sam,', 'Thank you for the book. PS: see you soon.']);
});

test('a document named when the app starts opens, and the recent documents are listed', opts, async () => {
  await stop();
  await start(second);
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  await settle();
  assert.deepEqual(await texts(), ['The second file.']);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), 'Second - InSys Writer');
  const recent = await state(() => window.insysNative.recent());
  assert.deepEqual(recent.map((r) => r.name), ['Second.docx', 'Letter to Sam.docx', 'A copy.docx', 'My notes.docx']);
  // closing the only document brings the first screen back, with the list on it
  await page.keyboard.press(`${mod}+w`);
  await page.waitForSelector('#welcome:not([hidden])');
  await page.waitForSelector('#wRecent .recentitem');
  assert.deepEqual(await page.locator('#wRecent .recentitem').evaluateAll((els) => els.map((e) => e.title)), [second, letter, path.join(tmp, 'A copy.docx'), path.join(tmp, 'My notes.docx')]);
  await page.locator('#wRecent .recentitem').nth(1).click();
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  await settle();
  assert.deepEqual(await texts(), ['Dear Sam,', 'Thank you for the book. PS: see you soon.']);
  // the menu lists them too
  const menu = await app.evaluate(({ Menu }) => { const f = Menu.getApplicationMenu().items.find((i) => i.label === 'File'); const r = f.submenu.items.find((i) => i.label === 'Open Recent'); return r ? r.submenu.items.map((i) => i.label).filter(Boolean) : []; });
  assert.ok(menu.some((l) => l.includes('Letter to Sam.docx')), menu.join(', '));
});

test('after a crash, a document with unsaved changes is brought back', opts, async () => {
  await toEnd(); await page.keyboard.type(' Not saved yet.');
  await page.waitForFunction(() => window.insys.app.doc.dirty);
  const dir = path.join(home, 'data', 'recovery');
  // The copy is written a few seconds after the typing stops. It is two files, the document and
  // then a note of its name, and only a copy that has both is brought back: wait for both. (On a
  // slow Mac the app was once killed between the two, and the test then waited for a document
  // the app had rightly not found.)
  const copied = () => { const names = fs.existsSync(dir) ? fs.readdirSync(dir) : []; return names.some((n) => n.endsWith('.docx')) && names.some((n) => n.endsWith('.json')); };
  for (let i = 0; i < 150 && !copied(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.docx')).length, 1);
  assert.deepEqual(onDisk(letter), ['Dear Sam,', 'Thank you for the book. PS: see you soon.'], 'the file itself is untouched');
  // the app dies without a chance to ask anything
  process.kill(mainPid, 'SIGKILL');
  await new Promise((r) => setTimeout(r, 1500));
  // The system can take a moment to let go of the killed app (it allows one copy
  // of the app at a time), so a start that fails is tried once more.
  try { await start(); } catch { killAll(); await new Promise((r) => setTimeout(r, 3000)); await start(); }
  await page.waitForFunction(() => window.insys.app.docs.length === 1);
  await settle();
  assert.deepEqual(await texts(), ['Dear Sam,', 'Thank you for the book. PS: see you soon. Not saved yet.']);
  assert.equal(await state(() => window.insys.app.doc.dirty), true, 'it comes back as unsaved, so closing asks');
  assert.match(await page.textContent('#toasts'), /brought back/);
  // once it is saved, the copy goes
  await answerDialog('save', path.join(tmp, 'Recovered.docx'));
  await page.keyboard.press(`${mod}+s`);
  await page.waitForFunction(() => !window.insys.app.doc.dirty);
  for (let i = 0; i < 50 && fs.readdirSync(dir).length; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(onDisk(path.join(tmp, 'Recovered.docx')), ['Dear Sam,', 'Thank you for the book. PS: see you soon. Not saved yet.']);
});

test('the app asks the internet for nothing, and checks spelling with the word lists inside it', opts, async (t) => {
  await stop();
  await checkOffline(t, { electron, electronPath: require('electron'), root, env: (dir) => ({ INSYS_WRITER_DATA: dir }),
    // the language of a document chooses the word list; a language the app has no list for is not checked at all
    also: async ({ app: app2, win }) => {
      if (process.platform === 'darwin') return;
      const languages = () => app2.evaluate(({ session }) => session.defaultSession.getSpellCheckerLanguages());
      assert.equal(await win.evaluate(() => window.insysNative.setSpellLanguage('en-IN')), true);
      assert.deepEqual(await languages(), ['en-GB']);
      assert.equal(await win.evaluate(() => window.insysNative.setSpellLanguage('fr-FR')), false);
      assert.deepEqual(await languages(), []);
      assert.equal(await win.evaluate(() => window.insysNative.setSpellLanguage('en-US')), true);
      assert.deepEqual(await languages(), ['en-US']);
    } });
});
