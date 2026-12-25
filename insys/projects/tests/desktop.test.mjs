// Runs the real desktop app (Electron) and checks the parts the browser tests cannot reach: the
// sandbox, saving and opening through the system dialogs, the rule that the page may only write
// files chosen in a dialog, the native menu, exports, saving a view as PDF, the colour of the
// window in each theme, the list of recent files, a file named on the command line, and closing
// with changes that are not saved.
// Set INSYS_APP_EXE to the program of a packaged build to test that build.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { readerSkip, sampleFile } from './helpers-reader.mjs';
import { checkOffline } from '../../design/js/offline-check.mjs';
import { checkLinks } from '../../design/js/links-check.mjs';
import { checkNoPermissions } from '../../design/js/permissions-check.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-projects-desktop-')));
const home = path.join(tmp, 'home');     // the app keeps its list of recent files under here
const profile = path.join(tmp, 'profile');
const work = path.join(tmp, 'work');     // where the tests "choose" to save
fs.mkdirSync(work, { recursive: true });
let app, page, proc, mainPid;
// On Linux the app needs a display; run under xvfb-run on a machine without one.
const skip = process.platform === 'linux' && !process.env.DISPLAY ? 'no display (use: xvfb-run -a npm test)' : false;
const opts = { skip, timeout: 120000 }; // a test that hangs fails instead of holding up the run
const has = (cmd) => { try { execFileSync(cmd, ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } };
const poppler = has('pdfinfo') && has('pdftotext');
// Opening .mpp and Primavera XML needs the file reader (npm run reader); a packaged app carries its own.
const readerOpts = { ...opts, skip: skip || readerSkip() };

async function start(...files) {
  const exe = process.env.INSYS_APP_EXE;
  const env = { ...process.env, INSYS_PROJECTS_DATA: home };
  app = await electron.launch(exe
    ? { executablePath: exe, args: ['--no-sandbox', `--user-data-dir=${profile}`, ...files], env }
    : { executablePath: require('electron'), args: [root, '--no-sandbox', `--user-data-dir=${profile}`, ...files], cwd: root, env });
  proc = app.process();
  // On Windows the test tool starts the app through a command shell, so the process it hands
  // back is the shell. This is the app's own main process.
  mainPid = await app.evaluate(() => process.pid);
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.waitForSelector('html[data-ready="1"]');
}
/** Stop the app without it asking about changes, and leave nothing of it running. */
async function stop() {
  if (!app) return;
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  else { try { proc.kill('SIGKILL'); } catch { /* already gone */ } try { process.kill(mainPid, 'SIGKILL'); } catch { /* already gone */ } }
  app = null;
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
const toast = (re) => page.waitForFunction((src) => [...document.querySelectorAll('#toasts .toast')].some((t) => new RegExp(src).test(t.textContent)), re.source, { timeout: 60000 });
const names = () => state(() => window.insysProjects.app.doc.tasks.map((t) => t.name));
const title = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
/** Make the system file dialogs answer with this path without showing, and note what they were asked. */
const answerDialog = (kind, file) => app.evaluate(({ dialog }, { kind, file }) => {
  global.asked = global.asked || [];
  if (kind === 'save') dialog.showSaveDialog = async (_win, o) => { global.asked.push({ kind, ...o }); return file ? { canceled: false, filePath: file } : { canceled: true }; };
  else dialog.showOpenDialog = async (_win, o) => { global.asked.push({ kind, ...o }); return file ? { canceled: false, filePaths: [file] } : { canceled: true, filePaths: [] }; };
}, { kind, file });
const asked = () => app.evaluate(() => { const list = global.asked || []; global.asked = []; return list; });
const typeCell = async (row, col, text) => {
  await page.click(`.grid .grid-row[data-k="${row - 1}"] .gc.c-${col}`);
  await page.keyboard.press('F2');
  await page.waitForSelector('.grid-editor');
  await page.fill('.grid-editor', text);
  await page.keyboard.press('Enter');
  await drawn();
};
const plan = path.join(work, 'Fit-out plan.isproj');

before(async () => { if (!skip) await start(); });
after(async () => { await stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('the desktop app starts on the start card, sandboxed, with its own menu', opts, async () => {
  assert.equal(await page.isVisible('#welcome .card'), true);
  assert.equal(await page.evaluate(() => location.protocol), 'insys:');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined', 'the page has no access to Node');
  assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
  assert.deepEqual(await page.evaluate(() => Object.keys(window.insysNative).sort()), ['closeNow', 'convert', 'newWindow', 'onMenu', 'onOpenFile', 'openDialog', 'openRecent', 'opened', 'print', 'ready', 'recent', 'saveDialog', 'savePdf', 'setState', 'setTheme', 'showInFolder', 'writeFile'], 'the bridge to the system is this short list and nothing else');
  assert.equal(await title(), 'InSys Projects');
  const prefs = await app.evaluate(({ BrowserWindow }) => { const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration }; });
  assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false });
  assert.deepEqual(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label).filter((l) => ['File', 'Edit', 'Task', 'Project', 'View'].includes(l))), ['File', 'Edit', 'Task', 'Project', 'View']);
  assert.deepEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMinimumSize()), [760, 480]);
  await menuClick(['Help', 'About InSys Projects']);
  await page.waitForSelector('#dialogs .dlg');
  assert.ok((await page.textContent('#dialogs .dlg')).includes(`InSys Projects ${version}`), 'About shows the version of the package');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#dialogs .dlg'));
});

test('Save asks where once, writes the plan to disk, and after that saves in place', opts, async () => {
  await page.click('#welcome [data-action="sample"]');
  await page.waitForSelector('.grid-row');
  await typeCell(2, 'name', 'Agree the brief with the client');
  assert.equal(await page.textContent('#statusSaved'), 'Not saved');
  await answerDialog('save', plan);
  await menuClick(['File', 'Save']);
  await toast(/Saved Fit-out plan\.isproj/);
  const first = await asked();
  assert.equal(first.length, 1);
  assert.equal(path.basename(first[0].defaultPath), 'Office fit-out.isproj');
  assert.deepEqual(first[0].filters, [{ name: 'InSys Projects plan', extensions: ['isproj'] }]);
  let disk = JSON.parse(fs.readFileSync(plan, 'utf8'));
  assert.equal(disk.format, 'insys-projects');
  assert.equal(disk.tasks[1].name, 'Agree the brief with the client');
  assert.equal(await page.textContent('#statusSaved'), 'Saved');
  await page.waitForFunction(() => document.title === 'Fit-out plan - InSys Projects');
  assert.equal(await title(), 'Fit-out plan - InSys Projects');
  // a second change: the title says so, and Save writes without asking
  await typeCell(3, 'name', 'Survey');
  await page.waitForFunction(() => /•/.test(document.title));
  assert.equal(await title(), process.platform === 'darwin' ? 'Fit-out plan - InSys Projects' : 'Fit-out plan • - InSys Projects');
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => document.getElementById('statusSaved').textContent === 'Saved');
  assert.deepEqual(await asked(), [], 'no dialog the second time');
  disk = JSON.parse(fs.readFileSync(plan, 'utf8'));
  assert.equal(disk.tasks[2].name, 'Survey');
  assert.deepEqual(fs.readdirSync(work), ['Fit-out plan.isproj'], 'no half-written file is left beside it');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'data', 'recent.json'), 'utf8')), [plan]);
});

test('the page can only write a file that was chosen in a dialog', opts, async () => {
  const sneaky = path.join(work, 'sneaky.isproj');
  const err = await page.evaluate(async (p) => { try { await window.insysNative.writeFile(p, new Uint8Array([1, 2, 3])); return null; } catch (e) { return String(e.message || e); } }, sneaky);
  assert.match(err, /not chosen in a file dialog/);
  assert.equal(fs.existsSync(sneaky), false);
  // nor show a folder it was not given
  await page.evaluate((p) => window.insysNative.showInFolder(p), os.homedir());
});

test('the page is given nothing of the computer but the files chosen: no camera, microphone, place or notices', opts, async () => {
  await checkNoPermissions(page);
});

test('a link leaves the app only after the person said yes, and only a web or mail address can', opts, async () => {
  await checkLinks(app, { name: 'InSys Projects', follow: (url) => page.evaluate((u) => { window.open(u, '_blank', 'noopener'); }, url) });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
});

test('the menu bar drives the window', opts, async () => {
  await menuClick(['View', 'Network Diagram']);
  await page.waitForSelector('.network .nbox');
  assert.match(await page.textContent('#statusHint'), /Network diagram/);
  await menuClick(['View', 'Gantt Chart']);
  await page.waitForSelector('.gantt-svg');
  const before = await names();
  await page.click('.grid .grid-row[data-k="4"] .gc.c-name');
  await menuClick(['Task', 'Delete Task']);
  await page.waitForFunction((n) => window.insysProjects.app.doc.tasks.length === n - 1, before.length);
  await menuClick(['Edit', 'Undo']);
  await page.waitForFunction((n) => window.insysProjects.app.doc.tasks.length === n, before.length);
  assert.deepEqual(await names(), before);
  await page.click('.grid .grid-row[data-k="1"] .gc.c-name');
  await menuClick(['Task', 'Mark Complete', '50%']);
  await page.waitForFunction(() => window.insysProjects.app.doc.tasks[1].percent === 50);
  await menuClick(['Project', 'Set Baseline…']);
  await page.waitForSelector('#dialogs .dlg #blWhich');
  await page.click('#dialogs .dlg button.primary');
  await toast(/Baseline was saved/);
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => document.getElementById('statusSaved').textContent === 'Saved');
  assert.equal(JSON.parse(fs.readFileSync(plan, 'utf8')).tasks[1].percent, 50);
});

test('exports go where the dialog says, and do not change which file Save writes', opts, async () => {
  const xml = path.join(work, 'out.xml'), xer = path.join(work, 'out.xer'), csv = path.join(work, 'out.csv');
  await answerDialog('save', xml);
  await menuClick(['File', 'Export', 'Microsoft Project XML…']);
  await toast(/Exported out\.xml/);
  assert.match(fs.readFileSync(xml, 'utf8').slice(0, 300), /<Project xmlns="http:\/\/schemas\.microsoft\.com\/project">/);
  await answerDialog('save', xer);
  await menuClick(['File', 'Export', 'Primavera XER…']);
  await toast(/Exported out\.xer/);
  assert.match(fs.readFileSync(xer, 'utf8'), /^ERMHDR\t/);
  await page.click('#noticeClose');
  await answerDialog('save', csv);
  await menuClick(['File', 'Export', 'This Table as CSV…']);
  await toast(/Exported out\.csv/);
  assert.match(fs.readFileSync(csv, 'utf8'), /^﻿Outline level,ID,Task name,/);
  const all = await asked();
  assert.deepEqual(all.map((a) => path.basename(a.defaultPath)), ['Fit-out plan.xml', 'Fit-out plan.xer', 'Office fit-out - Tasks.csv']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'data', 'recent.json'), 'utf8')), [plan], 'exports are not in the list of recent files');
  // cancelling the dialog writes nothing and says nothing
  await answerDialog('save', null);
  await menuClick(['File', 'Export', 'Microsoft Project XML…']);
  await page.waitForFunction(() => window.insysProjects && true);
  assert.equal((await asked()).length, 1);
  // Save still goes to the plan
  await typeCell(6, 'name', 'Design approved');
  await menuClick(['File', 'Save']);
  await page.waitForFunction(() => document.getElementById('statusSaved').textContent === 'Saved');
  assert.equal(JSON.parse(fs.readFileSync(plan, 'utf8')).tasks[5].name, 'Design approved');
});

test('a view is saved as a PDF with the rows and paper chosen', opts, async () => {
  const pdf = path.join(work, 'gantt.pdf');
  await answerDialog('save', pdf);
  await menuClick(['File', 'Export', 'PDF…']);
  await page.waitForSelector('#dialogs .dlg #prRows');
  assert.equal(await page.textContent('#dialogs .dlg h2'), 'Save Gantt chart as PDF');
  await page.fill('#prRows', '1-12');
  await page.selectOption('#prPaper', 'A4');
  await page.selectOption('#prLand', 'landscape');
  await page.selectOption('#prWide', '2');
  assert.equal(await page.textContent('#prCount'), '2 pages');
  await page.click('#dialogs .dlg button.primary');
  await toast(/Saved gantt\.pdf/);
  const bytes = fs.readFileSync(pdf);
  assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.equal(path.basename((await asked())[0].defaultPath), 'Office fit-out - Gantt chart.pdf');
  assert.equal(await page.locator('#printRoot .ppage').count(), 0, 'the sheets are cleared away afterwards');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), await page.evaluate(() => (window.insysProjects.app.prefs.theme === 'dark' || (window.insysProjects.app.prefs.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light')), 'the theme is as it was');
  if (!poppler) return;
  const info = execFileSync('pdfinfo', [pdf]).toString();
  assert.equal(Number(/Pages:\s+(\d+)/.exec(info)[1]), 2);
  const [, w, h] = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info);
  assert.ok(Math.abs(w - 842) <= 1.5 && Math.abs(h - 595) <= 1.5, `A4 on its side (${w} x ${h})`);
  const words = execFileSync('pdftotext', ['-layout', pdf, '-']).toString();
  assert.match(words, /Office fit-out/);
  assert.match(words, /Rows 1-12/);
  assert.match(words, /Plaster and dry/);
  assert.doesNotMatch(words, /Snagging/);
  assert.match(words, /Page 2 of 2/);
});

test('the theme chosen in the app is the theme of the window too, so no dark line shows under the menu bar', opts, async () => {
  const source = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  // On Windows a hair of the window can show between the menu bar and the page: it has the colour of the top row.
  const behind = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase());
  const topRow = () => page.evaluate(() => {
    const [r, g, b] = getComputedStyle(document.querySelector('.ix-top')).backgroundColor.match(/\d+/g).map(Number);
    return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  });
  // The test driver pins the page to a light colour scheme unless told to leave it to the window.
  await page.emulateMedia({ colorScheme: null });
  await menuClick(['View', 'Theme', 'Dark']);
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'dark');
  assert.equal(await behind(), await topRow(), 'in the dark theme the window behind the page has the colour of the top row');
  await menuClick(['View', 'Theme', 'Light']);
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'light');
  assert.equal(await behind(), await topRow(), 'and in the light theme too');
  assert.equal(await behind(), '#ffffff');
  await menuClick(['View', 'Theme', 'Match System']);
  await page.waitForFunction(() => window.insysProjects.app.prefs.theme === 'system');
  await page.waitForTimeout(100);
  assert.equal(await source(), 'system');
});

test('New Project opens a second window and leaves the first alone', opts, async () => {
  const count = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const [second] = await Promise.all([app.waitForEvent('window'), menuClick(['File', 'New Project'])]);
  await second.waitForSelector('html[data-ready="1"]');
  assert.equal(await count(), 2);
  assert.equal(await second.isVisible('#welcome .card'), true);
  await second.waitForSelector('#recent .recent');
  assert.deepEqual(await second.locator('#recent .recent').allTextContents(), ['Fit-out plan.isproj'], 'the start card lists the recent file');
  await second.close();
  await page.waitForFunction(() => true);
  assert.equal(await count(), 1);
  assert.equal((await names())[5], 'Design approved');
});

test('closing with changes that are not saved asks first', opts, async () => {
  await typeCell(8, 'name', 'Strip out the old fittings');
  await page.waitForFunction(() => /•/.test(document.title));
  const alive = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  // Cancel: the window stays, with the change
  await app.evaluate(({ dialog, BrowserWindow }) => { global.boxes = []; dialog.showMessageBoxSync = (_w, o) => { global.boxes.push(o); return 2; }; BrowserWindow.getAllWindows()[0].close(); });
  await page.waitForTimeout(300);
  assert.equal(await alive(), 1);
  const box = (await app.evaluate(() => global.boxes))[0];
  assert.deepEqual(box.buttons, ['Save', "Don't Save", 'Cancel']);
  assert.match(box.message, /save the changes/);
  assert.equal((await names())[7], 'Strip out the old fittings');
  // Save: the file is written, then the window closes
  await app.evaluate(({ dialog, BrowserWindow }) => { dialog.showMessageBoxSync = () => 0; BrowserWindow.getAllWindows()[0].close(); });
  await new Promise((resolve, reject) => { const t0 = Date.now(); const tick = () => { try { if (JSON.parse(fs.readFileSync(plan, 'utf8')).tasks[7].name === 'Strip out the old fittings') return resolve(); } catch { /* being written */ } if (Date.now() - t0 > 20000) return reject(new Error('the plan was not saved on closing')); setTimeout(tick, 100); }; tick(); });
  await stop();
});

test('a plan named on the command line opens straight away, and the start card remembers it', opts, async () => {
  await start(plan);
  await page.waitForSelector('.grid-row');
  assert.equal(await page.isHidden('#welcome'), true);
  assert.equal((await names())[7], 'Strip out the old fittings');
  assert.equal(await title(), 'Fit-out plan - InSys Projects');
  assert.equal(await page.textContent('#statusSaved'), 'Saved');
  assert.equal(await state(() => window.insysProjects.app.doc.tasks.filter((t) => t.baselines && t.baselines[0]).length), 23, 'the baseline was kept in the file');
  // Open Recent in the menu bar
  const recentMenu = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items.find((i) => i.label === 'Open Recent').submenu.items.map((i) => i.label));
  for (let n = 0; n < 50 && (await recentMenu())[0] !== 'Fit-out plan.isproj'; n++) await page.waitForTimeout(100);
  assert.deepEqual((await recentMenu()).slice(0, 1), ['Fit-out plan.isproj']);
  await stop();
  await start();
  assert.equal(await page.isVisible('#welcome .card'), true);
  await page.waitForSelector('#recent .recent');
  assert.deepEqual(await page.locator('#recent .recent').allTextContents(), ['Fit-out plan.isproj']);
  await page.click('#recent .recent');
  await page.waitForSelector('.grid-row');
  assert.equal((await names())[7], 'Strip out the old fittings');
  await stop();
});

test('a Microsoft Project file opens from the command line, and Save keeps it as a plan under a new name', opts, async () => {
  const xml = path.join(work, 'out.xml');
  const before = fs.readFileSync(xml);
  await start(xml);
  await page.waitForSelector('.grid-row');
  assert.match(await page.textContent('#noticeText'), /Opened from a Microsoft Project XML file/);
  assert.equal((await names()).length, 23);
  await typeCell(2, 'name', 'Changed after import');
  const copy = path.join(work, 'From Project.isproj');
  await answerDialog('save', copy);
  await menuClick(['File', 'Save']);
  await toast(/Saved From Project\.isproj/);
  const q = await asked();
  assert.equal(path.basename(q[0].defaultPath), 'out.isproj', 'Save offers a plan of our own, not the XML file');
  assert.equal(JSON.parse(fs.readFileSync(copy, 'utf8')).tasks[1].name, 'Changed after import');
  assert.deepEqual(fs.readFileSync(xml), before, 'the Microsoft Project file is untouched');
  assert.equal(await title(), 'From Project - InSys Projects');
  // a file that cannot be read is refused in words, in the app
  await stop();
  const bad = path.join(work, 'Old.xml');
  fs.writeFileSync(bad, 'not a project at all');
  await start(bad);
  await page.waitForSelector('#dialogs .dlg');
  assert.match(await page.textContent('#dialogs .dlg'), /Old\.xml: This file is not an InSys Projects plan/);
  await page.click('#dialogs .dlg button.primary');
  assert.equal(await page.isVisible('#welcome .card'), true);
  await page.waitForSelector('#recent .recent');
  assert.deepEqual(await page.locator('#recent .recent').allTextContents(), ['From Project.isproj', 'out.xml', 'Fit-out plan.isproj'], 'and the start card still lists the recent files, without the one that would not open');
});

// ---- Microsoft Project .mpp and Primavera P6 XML, through the file reader ------------------------------
const noticeText = (re) => page.waitForFunction((src) => new RegExp(src).test(document.getElementById('noticeText').textContent), re.source, { timeout: 60000 });
const openThroughDialog = async (file) => { await answerDialog('open', file); await menuClick(['File', 'Open…']); };

test('a Microsoft Project .mpp file opens from the Open dialog with the dates Project gave it', readerOpts, async () => {
  await asked();
  await openThroughDialog(sampleFile('mpxj/task-links-project2013-mpp14.mpp'));
  await page.waitForSelector('.grid-row');
  await noticeText(/Opened from a Microsoft Project file/);
  const notice = await page.textContent('#noticeText');
  assert.match(notice, /All 16 tasks have the same dates here as in the file\./);
  assert.match(notice, /Save keeps it as an InSys Projects plan/);
  assert.equal((await names()).length, 16);
  assert.equal(await title(), 'task-links-project2013-mpp14 - InSys Projects');
  assert.deepEqual(await state(() => { const { app, iso } = window.insysProjects; return [iso(app.sched.rows[1].start), iso(app.sched.rows[9].start)]; }), ['2014-10-20T08:00', '2014-11-03T08:00']);
  const q = await asked();
  assert.deepEqual(q[0].filters.map((f) => f.name), ['Project files', 'InSys Projects plan', 'Microsoft Project', 'Primavera', 'All files']);
  assert.ok(q[0].filters[0].extensions.includes('mpp') && q[0].filters[0].extensions.includes('xer'));
  // Save offers a plan of our own; the .mpp is never written to
  const before = fs.readFileSync(sampleFile('mpxj/task-links-project2013-mpp14.mpp'));
  const copy = path.join(work, 'From mpp.isproj');
  await answerDialog('save', copy);
  await menuClick(['File', 'Save']);
  await toast(/Saved From mpp\.isproj/);
  assert.equal(path.basename((await asked())[0].defaultPath), 'task-links-project2013-mpp14.isproj');
  assert.equal(JSON.parse(fs.readFileSync(copy, 'utf8')).tasks.length, 16);
  assert.deepEqual(fs.readFileSync(sampleFile('mpxj/task-links-project2013-mpp14.mpp')), before);
  // the older formats open the same way
  await page.click('#noticeClose');
  await openThroughDialog(sampleFile('tika/testPROJECT2003.mpp'));
  await noticeText(/All 3 tasks have the same dates/);
  assert.deepEqual(await names(), ['Aquire fox', 'Obtain Dog', 'Fox does his jump']);
});

test('a file with a password is refused in words, and the plan in the window stays', readerOpts, async () => {
  await openThroughDialog(sampleFile('mpxj/password-protected-mpp9.mpp'));
  await page.waitForSelector('#dialogs .dlg');
  assert.match(await page.textContent('#dialogs .dlg'), /password-protected-mpp9\.mpp: This file is protected with a password\. Open it in Microsoft Project, save it without the password/);
  await page.click('#dialogs .dlg button.primary');
  await page.waitForSelector('#dialogs .dlg', { state: 'detached' });
  assert.deepEqual(await names(), ['Aquire fox', 'Obtain Dog', 'Fox does his jump']);
});

test('Primavera P6 XML opens, and a plan is written as P6 XML and opens again as the same plan', readerOpts, async () => {
  await openThroughDialog(sampleFile('mpxj/percent-complete-8.4.pmxml'));
  await noticeText(/Opened from a Primavera P6 XML file/);
  assert.match(await page.textContent('#noticeText'), /3 of 12 tasks have dates here that differ from the dates in the file/);
  assert.equal(await title(), 'percent-complete-8.4 - InSys Projects');
  assert.deepEqual(await state(() => window.insysProjects.app.doc.tasks.slice(0, 2).map((t) => [t.code, t.name])), [['A1000', 'Duration 0%'], ['A1010', 'Duration 25%']]);
  await page.click('#noticeClose');
  // the fit-out plan saved earlier, which has a baseline, goes out as Primavera XML
  await openThroughDialog(plan);
  await page.waitForFunction(() => window.insysProjects.app.doc.tasks.length === 23);
  const rowsNow = () => state(() => { const { app, iso } = window.insysProjects; return app.doc.tasks.map((t, i) => [t.name, iso(app.sched.rows[i].start), iso(app.sched.rows[i].finish)]); });
  const mine = await rowsNow();
  const baseline = () => state(() => window.insysProjects.app.doc.tasks.map((t) => (t.baselines[0] ? [t.baselines[0].start, t.baselines[0].finish] : null)));
  const myBaseline = await baseline();
  const out = path.join(work, 'p6.xml');
  await asked();
  await answerDialog('save', out);
  await menuClick(['File', 'Export', 'Primavera P6 XML…']);
  await toast(/Exported p6\.xml/);
  const text = fs.readFileSync(out, 'utf8');
  assert.match(text.slice(0, 400), /<APIBusinessObjects/);
  assert.equal((text.match(/<BaselineProject>/g) || []).length, 1);
  assert.match(await page.textContent('#noticeText'), /The baseline was written into the file as the project's baseline\./);
  assert.equal(path.basename((await asked())[0].defaultPath), 'Fit-out plan.xml');
  await page.click('#noticeClose');
  await openThroughDialog(out);
  await noticeText(/Opened from a Primavera P6 XML file/);
  const notice = await page.textContent('#noticeText');
  assert.match(notice, /The baseline in the file was kept as the baseline of 19 tasks\./);
  assert.match(notice, /All 19 tasks have the same dates here as in the file\./);
  assert.deepEqual(await rowsNow(), mine);
  const theirs = await baseline();
  assert.deepEqual(theirs, myBaseline, 'the baseline of every task, and of the summaries above them');
});

test('the baseline goes out as a Primavera file of its own, and a baseline is taken from such a file', readerOpts, async () => {
  await page.click('#noticeClose');
  await openThroughDialog(plan);
  await page.waitForFunction(() => window.insysProjects.app.fileName === 'Fit-out plan.isproj');
  const base = path.join(work, 'Fit-out plan baseline.xer');
  await asked();
  await answerDialog('save', base);
  await menuClick(['File', 'Export', 'Baseline as Primavera XER…']);
  await toast(/Exported Fit-out plan baseline\.xer/);
  assert.match(fs.readFileSync(base, 'utf8'), /^ERMHDR\t/);
  assert.equal(path.basename((await asked())[0].defaultPath), 'Fit-out plan baseline.xer');
  assert.match(await page.textContent('#noticeText'), /The baseline was written as a project of its own/);
  await page.click('#noticeClose');
  // Project, Set Baseline, "Take the baseline from a file": here as baseline 1
  const kept = await state(() => window.insysProjects.app.doc.tasks.map((t) => (t.baselines[0] ? [t.baselines[0].start, t.baselines[0].finish] : null)));
  await answerDialog('open', base);
  await menuClick(['Project', 'Set Baseline…']);
  await page.waitForSelector('#dialogs .dlg #blWhich');
  await page.selectOption('#dialogs .dlg #blWhich', '1');
  await page.check('#dialogs .dlg input[name="blWhat"][value="file"]');
  await page.click('#dialogs .dlg button.primary');
  await noticeText(/Baseline 1 was taken from Fit-out plan baseline\.xer: 19 of 19 tasks were matched/);
  const taken = await state(() => window.insysProjects.app.doc.tasks.map((t) => (t.baselines[1] ? [t.baselines[1].start, t.baselines[1].finish] : null)));
  assert.deepEqual(taken, kept, 'baseline 1 now holds what baseline 0 held');
  assert.equal(await state(() => window.insysProjects.app.prefs.baseline), 1);
});

test('the app asks the internet for nothing, and checks spelling with the word lists inside it', opts, async (t) => {
  await stop();
  await checkOffline(t, { electron, electronPath: require('electron'), root, env: (dir) => ({ INSYS_PROJECTS_DATA: dir }), ready: 'html[data-ready="1"]' });
});
