// Runs the real desktop app (Electron) and checks the parts the browser tests cannot reach:
// the workspace file on disk and its automatic saving, the native menu, opening a workspace
// named on the command line or left open last time, Save a Copy and Open through the system
// dialogs, the rule that the page may only write files chosen in a dialog, saving a view as
// PDF, and closing with a change still on its way to disk.
// Set INSYS_APP_EXE to the program of a packaged build to test that build.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-tracker-desktop-')));
const home = path.join(tmp, 'home');           // the app keeps its settings and new workspaces under here
const profile = path.join(tmp, 'profile');
let app, page;
// On Linux the app needs a display; run under xvfb-run on a machine without one.
const skip = process.platform === 'linux' && !process.env.DISPLAY ? 'no display (use: xvfb-run -a npm test)' : false;

async function start(...files) {
  const exe = process.env.INSYS_APP_EXE;
  const env = { ...process.env, INSYS_TRACKER_DATA: home };
  app = await electron.launch(exe
    ? { executablePath: exe, args: ['--no-sandbox', `--user-data-dir=${profile}`, ...files], env }
    : { executablePath: require('electron'), args: [root, '--no-sandbox', `--user-data-dir=${profile}`, ...files], cwd: root, env });
  page = await app.firstWindow();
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
const saved = () => page.waitForFunction(() => !window.insysApp.isDirty() && document.getElementById('statusSaved').textContent === 'Saved');
const onDisk = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
/** Make the next system file dialog answer with this path, without showing it. */
const answerDialog = (kind, file) => app.evaluate(({ dialog }, { kind, file }) => {
  if (kind === 'save') dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  else dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
}, { kind, file });
let workspace;

before(async () => { if (!skip) await start(); });
after(async () => { await app?.close().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true }); });

test('the desktop app starts on the welcome card, sandboxed, and reports its version', { skip }, async () => {
  assert.equal(await page.isVisible('#welcome .card'), true);
  assert.equal(await state(() => window.insysApp.app.version), '1.0.3');
  assert.equal(await page.evaluate(() => location.protocol), 'insys:');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined', 'the page has no access to Node');
  assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), 'InSys Tracker');
  assert.deepEqual(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label).filter((l) => ['File', 'Edit', 'View', 'Workspace'].includes(l))), ['File', 'Edit', 'View', 'Workspace']);
});

test('starting with the sample makes a workspace file, and every change saves itself', { skip }, async () => {
  // Slow the disk down for the first write, so that "the app says it is saved" and "the file is written"
  // cannot be mistaken for each other. (On a slow disk the app once said "Saved" over an empty file.)
  await app.evaluate(() => {
    const fsp = process.mainModule.require('node:fs/promises'), rename = fsp.rename;
    fsp.rename = async (...args) => { fsp.rename = rename; await new Promise((r) => setTimeout(r, 1500)); return rename(...args); };
  });
  await page.click('[data-action="start-sample"]');
  await page.waitForSelector('#pane-work .nav');
  workspace = await state(() => window.insysApp.app.path);
  // the file has its name but nothing in it yet: the app says so, and counts the workspace as not saved
  assert.equal(fs.readFileSync(workspace, 'utf8'), '', 'the first write is still on its way');
  assert.equal(await page.textContent('#statusSaved'), 'Saving…');
  assert.equal(await state(() => window.insysApp.isDirty()), true);
  await saved();
  assert.ok(fs.statSync(workspace).size > 0, '"Saved" is shown only once the file is written');
  assert.equal(path.dirname(workspace), path.join(home, 'workspaces'));
  assert.equal(path.basename(workspace), 'Sample workspace.istrack');
  const first = onDisk(workspace);
  assert.equal(first.format, 'insys-tracker');
  assert.equal(first.projects.length, 3);
  assert.match(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), /^Sample workspace - InSys Tracker$/);
  // the person on this computer is the first member
  const me = first.people.find((p) => p.id === first.settings.me);
  assert.equal(me.name.toLowerCase(), os.userInfo().username.toLowerCase());
  // a change made in the window is on disk moments later, with nobody pressing Save
  await page.click('#pane-work .nav[data-scope="all"]');
  await page.click('#viewtools [data-view="list"]');
  await page.fill('.adder', 'Written by the desktop test');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.insysApp.app.index.live.some((t) => t.title === 'Written by the desktop test'));
  await saved();
  assert.ok(onDisk(workspace).tasks.some((t) => t.title === 'Written by the desktop test'));
  assert.equal(await page.locator('#statusSaved').textContent(), 'Saved');
  // no half-written temporary files are left beside it
  assert.deepEqual(fs.readdirSync(path.dirname(workspace)).filter((f) => f.endsWith('.tmp')), []);
});

test('the native menu drives the window', { skip }, async () => {
  await menuClick(['View', 'Board']); await drawn();
  assert.equal(await state(() => window.insysApp.app.view), 'board');
  await menuClick(['View', 'Timeline']); await drawn();
  assert.equal(await state(() => window.insysApp.app.view), 'timeline');
  await menuClick(['File', 'New Task…']);
  await page.waitForSelector('#ntTitle');
  await page.fill('#ntTitle', 'From the File menu');
  await page.click('#dialogs .dlg button.primary');
  await page.waitForFunction(() => !document.querySelector('#dialogs .dlg'));
  assert.ok(await state(() => window.insysApp.app.index.live.some((t) => t.title === 'From the File menu')));
  await menuClick(['Edit', 'Undo Last Change to the Workspace']); await drawn();
  assert.equal(await state(() => window.insysApp.app.index.live.some((t) => t.title === 'From the File menu')), false);
  await menuClick(['View', 'Theme', 'Dark']);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await menuClick(['View', 'Theme', 'Light']);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await menuClick(['Workspace', 'People…']);
  await page.waitForSelector('#personAdd');
  await page.keyboard.press('Escape');
  await saved();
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
  await page.evaluate(() => window.insysApp.app.run('theme-dark'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'dark');
  assert.equal(await usesDark(), true);
  assert.equal(await behind(), await topRow(), 'in the dark theme the window behind the page has the colour of the app bar');
  await page.evaluate(() => window.insysApp.app.run('theme-light'));
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.waitForTimeout(200);
  assert.equal(await source(), 'light');
  assert.equal(await usesDark(), false);
  assert.equal(await behind(), await topRow(), 'in the light theme the window behind the page has the colour of the app bar');
  assert.equal(await behind(), '#ffffff');
  await page.evaluate(() => window.insysApp.app.run('theme-system'));
  await page.waitForTimeout(100);
  assert.equal(await source(), 'system');
});

test('the page may only write files the user chose', { skip }, async () => {
  const sneaky = path.join(tmp, 'not-chosen.txt');
  const err = await state(async (p) => { try { await window.insysNative.writeFile(p, new TextEncoder().encode('x'), {}); return null; } catch (e) { return String(e.message || e); } }, sneaky);
  assert.match(err, /not chosen in a file dialog/);
  assert.equal(fs.existsSync(sneaky), false);
});

test('the page is given nothing of the computer but the files chosen: no camera, microphone, place or notices', { skip }, async () => {
  await checkNoPermissions(page);
});

test('a link in a task leaves the app only after the person said yes, and only a web or mail address can', { skip }, async () => {
  // the way a click on a link goes, and the way a page that opens a window itself would go
  await checkLinks(app, { name: 'InSys Tracker', follow: (url) => page.evaluate((u) => { window.insysNative.openExternal(u); }, url) });
  await checkLinks(app, { name: 'InSys Tracker', follow: (url) => page.evaluate((u) => { window.open(u, '_blank', 'noopener'); }, url) });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
});

test('Save a Copy and exports go through the system dialog to disk', { skip }, async () => {
  const copy = path.join(tmp, 'A copy.istrack');
  await answerDialog('save', copy);
  await menuClick(['File', 'Save a Copy As…']);
  await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].some((t) => /Saved a copy/.test(t.textContent)));
  assert.equal(onDisk(copy).tasks.length, await state(() => window.insysApp.app.state.tasks.length));
  // the copy is a copy: the open workspace stays where it was
  assert.equal(await state(() => window.insysApp.app.path), workspace);
  const csv = path.join(tmp, 'everything.csv');
  await answerDialog('save', csv);
  await menuClick(['File', 'Export', 'As CSV…']);
  await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].some((t) => /Exported \d+ tasks/.test(t.textContent)));
  const text = fs.readFileSync(csv, 'utf8');
  assert.match(text.split('\n')[0], /Key,Title,Project/);
  assert.ok(text.includes('Written by the desktop test'));
  const pdf = path.join(tmp, 'view.pdf');
  await answerDialog('save', pdf);
  await menuClick(['File', 'Save This View as PDF…']);
  await page.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].some((t) => /Saved view\.pdf/.test(t.textContent)), null, { timeout: 60000 });
  const bytes = fs.readFileSync(pdf);
  assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(bytes.length > 5000);
});

test('Open Workspace switches files, and each keeps its own changes', { skip }, async () => {
  const other = path.join(tmp, 'A copy.istrack');
  await answerDialog('open', other);
  await menuClick(['File', 'Open Workspace…']);
  await page.waitForFunction((p) => window.insysApp.app.path === p, other);
  await page.click('#pane-work .nav[data-scope="all"]');
  await page.click('#viewtools [data-view="list"]');
  await page.fill('.adder', 'Only in the copy');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.insysApp.app.index.live.some((t) => t.title === 'Only in the copy'));
  await saved();
  assert.ok(onDisk(other).tasks.some((t) => t.title === 'Only in the copy'));
  assert.equal(onDisk(workspace).tasks.some((t) => t.title === 'Only in the copy'), false);
  // both are in File > Open Recent, newest first
  const recent = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items.find((i) => i.label === 'Open Recent').submenu.items.map((i) => i.label));
  assert.deepEqual(recent.slice(0, 2), ['A copy.istrack', 'Sample workspace.istrack']);
});

test('closing while a change is still being saved does not lose it, and the app reopens where it was', { skip }, async () => {
  const other = path.join(tmp, 'A copy.istrack');
  // change and close at once, before the save timer has fired
  await state(() => { const { app, ops } = window.insysApp; app.commit('last', (d) => ops.addTask(d, { projectId: app.state.projects[0].id, title: 'Typed just before closing' })); });
  assert.equal(await state(() => window.insysApp.isDirty()), true);
  const closed = page.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await closed;
  await app.close().catch(() => {}); // on a Mac the app stays in the Dock after its window closes
  assert.ok(onDisk(other).tasks.some((t) => t.title === 'Typed just before closing'));
  // start again with nothing on the command line: the workspace that was open last comes back
  await start();
  await page.waitForFunction(() => window.insysApp.app.store);
  assert.equal(await state(() => window.insysApp.app.path), other);
  assert.ok(await state(() => window.insysApp.app.index.live.some((t) => t.title === 'Typed just before closing')));
  // before the first save of a run, the file as it was is kept beside it as a .bak
  assert.equal(fs.existsSync(`${other}.bak`), false);
  await state(() => { const { app, ops } = window.insysApp; app.commit('next day', (d) => ops.addTask(d, { projectId: app.state.projects[0].id, title: 'Added the next day' })); });
  await saved();
  assert.ok(onDisk(other).tasks.some((t) => t.title === 'Added the next day'));
  assert.ok(fs.existsSync(`${other}.bak`));
  assert.equal(onDisk(`${other}.bak`).tasks.some((t) => t.title === 'Added the next day'), false);
  assert.ok(onDisk(`${other}.bak`).tasks.some((t) => t.title === 'Typed just before closing'));
  await app.close();
  // a workspace named on the command line wins over the one left open
  await start(workspace);
  await page.waitForFunction(() => window.insysApp.app.store);
  assert.equal(await state(() => window.insysApp.app.path), workspace);
  assert.equal(await state(() => window.insysApp.app.index.live.some((t) => t.title === 'Typed just before closing')), false);
  assert.ok(await state(() => window.insysApp.app.index.live.some((t) => t.title === 'Written by the desktop test')));
});

test('a new workspace gets its own file and never overwrites another', { skip }, async () => {
  await menuClick(['File', 'New Workspace']);
  await page.waitForSelector('#dialogs .dlg');
  await page.click('#dialogs .dlg button.primary');
  await page.waitForFunction((p) => window.insysApp.app.path && window.insysApp.app.path !== p, workspace);
  await page.waitForSelector('#npName');
  await page.keyboard.press('Escape');
  const fresh = await state(() => window.insysApp.app.path);
  assert.equal(path.dirname(fresh), path.join(home, 'workspaces'));
  assert.notEqual(fresh, workspace);
  await saved();
  assert.equal(onDisk(fresh).tasks.length, 0);
  assert.ok(onDisk(workspace).tasks.length > 20, 'the workspace that was open is untouched');
});

test('the app asks the internet for nothing, and checks spelling with the word lists inside it', { skip }, async (t) => {
  await app?.close().catch(() => {});
  await checkOffline(t, { electron, electronPath: require('electron'), root, env: (dir) => ({ INSYS_TRACKER_DATA: dir }) });
});
