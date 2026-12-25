// Runs the real InSys Suite program (Electron): the home window and its tiles, starting an app
// from it, each app running in the suite as itself, a file handed to the app it belongs to, and
// the rule that nothing is asked of the internet.
//
// From source this needs `npm run assemble` first. Set INSYS_SUITE_EXE to the program of a packed
// build to test that build. What each app does once started is covered by the app's own desktop
// tests, which scripts/test-apps.mjs runs against the suite's program.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { APP_IDS, describe } from '../scripts/assemble.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const EXE = process.env.INSYS_SUITE_EXE ? path.resolve(process.env.INSYS_SUITE_EXE) : '';
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-suite-')));
const apps = APP_IDS.map(describe);
// On Linux the program needs a display; run under xvfb-run on a machine without one.
const skip = process.platform === 'linux' && !process.env.DISPLAY ? 'no display (use: xvfb-run -a npm test)' : false;
// Each app's page says it is ready in its own way.
const READY = { projects: 'html[data-ready="1"]' };

let n = 0;
/** A fresh folder for one start of the program, and the environment that keeps every app inside it. */
function sandbox() {
  const dir = path.join(tmp, `run${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, INSYS_SUITE_TRACE: path.join(dir, 'trace.jsonl') };
  delete env.INSYS_SUITE_APP;
  // the apps that take a data folder from the environment keep theirs here too
  for (const name of ['TRACKER', 'WRITER', 'PROJECTS', 'VIDEO', 'SLIDES']) env[`INSYS_${name}_DATA`] = path.join(dir, name.toLowerCase());
  return { dir, env, trace: env.INSYS_SUITE_TRACE, profile: path.join(dir, 'profile') };
}
// `at` names another copy of the suite than the one under test: { exe } for a packed copy, { root } for a copy of the source.
const programArgs = (box, ...more) => [...(EXE ? [] : [root]), '--no-sandbox', `--user-data-dir=${box.profile}`, ...more];
const launchOptions = (box, ...more) => ({ executablePath: EXE || require('electron'), args: programArgs(box, ...more), env: box.env, ...(EXE ? {} : { cwd: root }) });
const argsAt = (at, box, ...more) => [...(at.exe ? [] : [at.root]), '--no-sandbox', `--user-data-dir=${box.profile}`, ...more];
const optionsAt = (at, box, ...more) => ({ executablePath: at.exe || require('electron'), args: argsAt(at, box, ...more), env: box.env, ...(at.exe ? {} : { cwd: at.root }) });

/**
 * A copy of the suite as the installer leaves it when some apps are not ticked: the same program
 * with those apps' files taken off. From source the apps are folders; in a packed build each is
 * one file beside the program (resources/apps/<id>.asar).
 */
let copyNo = 0;
function copyWithout(leftOut) {
  const to = path.join(tmp, `copy${++copyNo}`);
  if (!EXE) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of ['main.js', 'preload.js', 'registry.cjs', 'package.json']) fs.copyFileSync(path.join(root, name), path.join(to, name));
    for (const name of ['home', 'icons']) fs.cpSync(path.join(root, name), path.join(to, name), { recursive: true });
    fs.mkdirSync(path.join(to, 'apps'));
    fs.copyFileSync(path.join(root, 'apps', 'apps.json'), path.join(to, 'apps', 'apps.json'));
    for (const a of apps) if (!leftOut.includes(a.id)) fs.cpSync(path.join(root, 'apps', a.id), path.join(to, 'apps', a.id), { recursive: true });
    return { root: to, appFile: (id) => path.join(to, 'apps', id, 'main.js') };
  }
  // the packed program: the folder that holds it, or on a Mac the .app it is inside
  const mac = /\.app\/Contents\/MacOS\//.test(EXE.split(path.sep).join('/'));
  const top = mac ? path.resolve(EXE, '..', '..', '..') : path.dirname(EXE);
  const copy = path.join(to, path.basename(top));
  fs.cpSync(top, copy, { recursive: true, verbatimSymlinks: true });
  const resources = mac ? path.join(copy, 'Contents', 'Resources') : path.join(copy, 'resources');
  for (const id of leftOut) fs.rmSync(path.join(resources, 'apps', `${id}.asar`));
  return { exe: path.join(copy, path.relative(top, EXE)), appFile: (id) => path.join(resources, 'apps', `${id}.asar`) };
}
const readTrace = (box) => { try { return fs.readFileSync(box.trace, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
async function waitForTrace(box, find, what, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) {
    const hit = readTrace(box).find(find);
    if (hit) return hit;
    if (Date.now() > end) throw new Error(`${what} did not happen within ${ms / 1000} s. The suite wrote: ${JSON.stringify(readTrace(box))}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
// Apps the suite starts are processes of their own, which outlive it. The tests end them.
const started = new Set();
function endProcess(pid) {
  if (!pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
}
function endStarted(box) {
  for (const line of readTrace(box)) { if (line.event === 'window') started.add(line.pid); if (line.child) started.add(line.child); }
  for (const pid of started) endProcess(pid);
  started.clear();
}
async function close(app) {
  const proc = app.process();
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
  endProcess(proc.pid);
}
after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });

test('the home window shows every app with its own name and version', { skip }, async () => {
  const box = sandbox();
  const app = await electron.launch(launchOptions(box));
  try {
    const win = await app.firstWindow();
    await win.waitForSelector('body[data-ready="1"]');
    const tiles = await win.evaluate(() => [...document.querySelectorAll('.tile')].map((t) => ({ id: t.dataset.app, name: t.querySelector('.name').textContent, version: t.querySelector('.ver').textContent, line: t.querySelector('.line').textContent, icon: t.querySelector('img').naturalWidth > 0 })));
    assert.deepEqual(tiles.map((t) => [t.id, t.name, t.version]), apps.map((a) => [a.id, a.name, `Version ${a.version}`]), 'one tile for each app, in order, from the app\'s own package.json');
    for (const t of tiles) { assert.ok(t.icon, `${t.name} shows its icon`); assert.ok(t.line.length > 10 && !t.line.startsWith('InSys'), `${t.name} says what it is: "${t.line}"`); }
    assert.equal(await app.evaluate(({ app }) => app.getName()), 'InSys Suite');
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), 'InSys Suite');
    // the page is shut in like every InSys app's page
    assert.equal(await win.evaluate(() => location.protocol), 'insys:');
    assert.equal(await win.evaluate(() => typeof window.require), 'undefined', 'the page has no access to Node');
    assert.equal(await win.evaluate(() => typeof window.process), 'undefined');
    assert.deepEqual(await win.evaluate(() => Object.keys(window.insysSuite).sort()), ['apps', 'launch', 'onNotice']);
    assert.equal(await win.isVisible('#more'), false, 'every app is here, so nothing is said about apps that were left out');
    assert.equal(await win.isVisible('#notice'), false);
    assert.equal(await win.evaluate(() => window.insysSuite.launch('no-such-app')), false, 'only an app of the suite can be started');
    // The tiles of all the apps fit the window as it opens, without scrolling. What the page needs
    // is measured apart from the window, because a small screen (some test machines) cuts the window down.
    const room = await win.evaluate(() => {
      const home = document.querySelector('.home');
      home.style.minHeight = '0'; const needs = Math.ceil(home.getBoundingClientRect().height); home.style.minHeight = '';
      return { needs, window: window.innerHeight, scrolls: document.documentElement.scrollHeight > window.innerHeight };
    });
    assert.ok(room.needs <= 720, `the home page needs ${room.needs} pixels of height and the window opens with 720: ${JSON.stringify(room)}`);
    if (room.window >= 720) assert.equal(room.scrolls, false, `the tiles of all the apps fit the window without scrolling: ${JSON.stringify(room)}`);
    else assert.equal(room.scrolls, room.needs > room.window, `a window cut down by a small screen scrolls only when it must: ${JSON.stringify(room)}`);
    // arrow keys move between the tiles
    await win.focus('.tile[data-app="pdf-editor"]');
    await win.keyboard.press('ArrowRight');
    assert.equal(await win.evaluate(() => document.activeElement.dataset.app), 'sheets');
    await win.keyboard.press('End');
    assert.equal(await win.evaluate(() => document.activeElement.dataset.app), apps.at(-1).id);
  } finally { await close(app); endStarted(box); }
});

test('a click on a tile starts that app as a program of its own, under its own name, version and data folder', { skip }, async () => {
  const box = sandbox();
  const app = await electron.launch(launchOptions(box));
  try {
    const win = await app.firstWindow();
    await win.waitForSelector('body[data-ready="1"]');
    const tracker = apps.find((a) => a.id === 'tracker');
    // The second click is made by the page itself the moment the first one arrives, so it lands
    // while the app is opening however slow the machine is. Two clicks sent from here one after
    // the other were more than 2.5 seconds apart on a busy Mac build machine, by which time the
    // tile takes a press again, and the test counted two starts.
    await win.evaluate(() => {
      const tile = document.querySelector('.tile[data-app="tracker"]');
      tile.addEventListener('click', () => {
        tile.click(); // a second click while it opens starts nothing more
        window.tileSaid = tile.querySelector('.ver').textContent;
      }, { once: true });
    });
    await win.click('.tile[data-app="tracker"]');
    assert.equal(await win.evaluate(() => window.tileSaid), 'Opening…');
    const opened = await waitForTrace(box, (l) => l.event === 'window' && l.id === 'tracker', 'InSys Tracker opening its window');
    assert.equal(opened.name, tracker.name);
    assert.equal(opened.version, tracker.version, 'the app reports its own version, not the suite\'s');
    assert.equal(opened.userData, path.join(box.env.INSYS_TRACKER_DATA, 'data'), 'the app keeps its data where it does when installed by itself');
    assert.notEqual(opened.pid, app.process().pid, 'the app is a process of its own');
    assert.equal(readTrace(box).filter((l) => l.event === 'launch').length, 1, 'one start for two fast clicks');
    assert.equal(await win.isVisible('.tile[data-app="tracker"]'), true, 'the home window stays open');
  } finally { await close(app); endStarted(box); }
});

for (const a of apps) {
  test(`${a.name} runs in the suite as itself`, { skip }, async () => {
    const box = sandbox();
    const app = await electron.launch(launchOptions(box, `--insys-app=${a.id}`));
    try {
      const win = await app.firstWindow();
      await win.waitForSelector(READY[a.id] || 'body[data-ready="1"]');
      assert.equal(await app.evaluate(({ app }) => app.getName()), a.name);
      assert.equal(await app.evaluate(({ app }) => app.getVersion()), a.version);
      assert.match(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()), new RegExp(`${a.name}$`));
      assert.equal(await win.evaluate(() => location.href), 'insys://app/index.html', 'the app\'s own page, from the app\'s own folder');
      const line = readTrace(box).find((l) => l.event === 'window');
      assert.deepEqual([line.id, line.name, line.version], [a.id, a.name, a.version]);
    } finally { await close(app); endStarted(box); }
  });
}

test('a file named at the start goes to the app it belongs to, and the home window does not open', { skip }, async () => {
  const box = sandbox();
  const file = path.join(box.dir, 'A note.txt');
  fs.writeFileSync(file, 'A note for the word processor.\n');
  // the way Windows and Linux start a program for a double-clicked file
  const run = spawnSync(EXE || require('electron'), programArgs(box, file), { env: box.env, cwd: EXE ? undefined : root, timeout: 60000, stdio: 'ignore' });
  try {
    assert.equal(run.status, 0, 'the suite handed the file over and ended');
    const launch = readTrace(box).find((l) => l.event === 'launch');
    assert.deepEqual([launch.id, launch.files], ['writer', [file]]);
    const opened = await waitForTrace(box, (l) => l.event === 'window' && l.id === 'writer', 'InSys Writer opening its window');
    assert.equal(opened.name, 'InSys Writer');
    assert.equal(readTrace(box).some((l) => l.event === 'window' && l.pid === launch.pid), false, 'the home window was never made');
  } finally { endStarted(box); }
});

test('a file that reaches the wrong app of the suite is passed on to the right one', { skip }, async () => {
  // macOS hands a double-clicked file to whichever part of the suite is running. The same event is
  // sent by hand here, so that the rule is checked on every system.
  const box = sandbox();
  const file = path.join(box.dir, 'Another note.txt');
  fs.writeFileSync(file, 'Not a tracker workspace.\n');
  const app = await electron.launch(launchOptions(box, '--insys-app=tracker'));
  try {
    const win = await app.firstWindow();
    await win.waitForSelector('body[data-ready="1"]');
    const prevented = await app.evaluate(({ app }, file) => { let stopped = false; app.emit('open-file', { preventDefault() { stopped = true; } }, file); return stopped; }, file);
    assert.equal(prevented, true);
    const launch = await waitForTrace(box, (l) => l.event === 'launch', 'the file being passed on');
    assert.deepEqual([launch.id, launch.files], ['writer', [file]]);
    assert.equal(await win.isVisible('#welcome .card'), true, 'InSys Tracker did not try to open it');
    await waitForTrace(box, (l) => l.event === 'window' && l.id === 'writer', 'InSys Writer opening its window');
  } finally { await close(app); endStarted(box); }
});

test('a name that is no app of the suite shows the home window', { skip }, async () => {
  const box = sandbox();
  const app = await electron.launch(launchOptions(box, '--insys-app=../../etc'));
  try {
    const win = await app.firstWindow();
    await win.waitForSelector('body[data-ready="1"]');
    assert.equal(await win.locator('.tile').count(), apps.length);
  } finally { await close(app); endStarted(box); }
});

test('a suite installed with some apps left out shows the ones that are here, and says how to get the others', { skip }, async () => {
  const leftOut = ['photo', 'video'];
  const copy = copyWithout(leftOut);
  const here = apps.filter((a) => !leftOut.includes(a.id));
  const photo = apps.find((a) => a.id === 'photo');
  {
    const box = sandbox();
    const app = await electron.launch(optionsAt(copy, box));
    try {
      const win = await app.firstWindow();
      await win.waitForSelector('body[data-ready="1"]');
      assert.deepEqual(await win.evaluate(() => [...document.querySelectorAll('.tile')].map((t) => t.dataset.app)), here.map((a) => a.id), 'a tile for each installed app and no other');
      assert.equal(await win.textContent('#more'), 'Not installed: InSys Photo, InSys Video. Run the InSys Suite installer again to add them.');
      assert.equal(await win.isVisible('#notice'), false, 'nothing was asked for that is not here');
      assert.equal(await win.evaluate(() => window.insysSuite.launch('photo')), false, 'an app that was left out cannot be started');
      assert.equal(readTrace(box).filter((l) => l.event === 'launch').length, 0);
      const home = readTrace(box).find((l) => l.event === 'home');
      assert.deepEqual([home.apps, home.missing], [here.map((a) => a.id), leftOut]);
    } finally { await close(app); endStarted(box); }
  }
  // a shortcut or a command that still names the app: the home window opens and says what to do
  {
    const box = sandbox();
    const app = await electron.launch(optionsAt(copy, box, '--insys-app=photo'));
    try {
      const win = await app.firstWindow();
      await win.waitForSelector('body[data-ready="1"]');
      assert.equal(await app.evaluate(({ app }) => app.getName()), 'InSys Suite');
      assert.equal(await win.textContent('#notice span'), 'InSys Photo is not installed on this computer. Run the InSys Suite installer again to add it.');
      await win.click('#notice .close');
      assert.equal(await win.isVisible('#notice'), false, 'the message can be closed');
    } finally { await close(app); endStarted(box); }
  }
  // a file of the app that was left out
  {
    const box = sandbox();
    const file = path.join(box.dir, `A picture.${photo.opens[0]}`);
    fs.writeFileSync(file, 'not really a picture');
    const app = await electron.launch(optionsAt(copy, box, file));
    try {
      const win = await app.firstWindow();
      await win.waitForSelector('body[data-ready="1"]');
      assert.equal(await win.textContent('#notice span'), `A picture.${photo.opens[0]} opens with InSys Photo, which is not installed on this computer. Run the InSys Suite installer again to add it.`);
      assert.equal(readTrace(box).filter((l) => l.event === 'launch').length, 0, 'no app was started for it');
      // the same file again, while the home window is open (a second double-click)
      await win.click('#notice .close');
      spawnSync(copy.exe || require('electron'), argsAt(copy, box, file), { env: box.env, cwd: copy.exe ? undefined : copy.root, timeout: 60000, stdio: 'ignore' });
      await win.waitForSelector('#notice:not([hidden])');
      assert.match(await win.textContent('#notice span'), /^A picture\..* opens with InSys Photo/);
    } finally { await close(app); endStarted(box); }
  }
  // an installed app still runs from that copy, and its files still go to it
  {
    const box = sandbox();
    const app = await electron.launch(optionsAt(copy, box, '--insys-app=sheets'));
    try {
      const win = await app.firstWindow();
      await win.waitForSelector('body[data-ready="1"]');
      assert.equal(await app.evaluate(({ app }) => app.getName()), 'InSys Sheets');
    } finally { await close(app); endStarted(box); }
  }
});

test('an app whose file was changed after it was installed is not started', { skip: skip || (EXE ? false : 'from source the apps are folders being worked on; the check is for packed builds') }, async () => {
  const copy = copyWithout([]);
  const file = copy.appFile('tracker');
  // one byte in the middle of the app's file is not what it was
  const fd = fs.openSync(file, 'r+');
  const at = Math.floor(fs.fstatSync(fd).size / 2);
  const one = Buffer.alloc(1);
  fs.readSync(fd, one, 0, 1, at);
  one[0] ^= 0xff;
  fs.writeSync(fd, one, 0, 1, at);
  fs.closeSync(fd);
  const box = sandbox();
  const run = spawnSync(copy.exe, argsAt(copy, box, '--insys-app=tracker'), { env: box.env, timeout: 60000, stdio: 'ignore' });
  try {
    assert.equal(run.status, 1, 'the suite ended without starting the app');
    assert.deepEqual(readTrace(box).map((l) => [l.event, l.id]), [['damaged', 'tracker']], 'it says the file is damaged, and opens no window');
    // the other apps of that copy are untouched and start
    const box2 = sandbox();
    const app = await electron.launch(optionsAt(copy, box2, '--insys-app=sheets'));
    try {
      const win = await app.firstWindow();
      await win.waitForSelector('body[data-ready="1"]');
      assert.equal(await app.evaluate(({ app }) => app.getName()), 'InSys Sheets');
    } finally { await close(app); endStarted(box2); }
  } finally { endStarted(box); }
});

test('the home window asks the internet for nothing', { skip }, async (t) => {
  const box = sandbox();
  const netlog = path.join(box.dir, 'net.json');
  const app = await electron.launch(launchOptions(box, `--log-net-log=${netlog}`));
  try {
    const win = await app.firstWindow();
    await win.waitForSelector('body[data-ready="1"]');
    assert.equal(await app.evaluate(({ session }) => session.defaultSession.isSpellCheckerEnabled()), false, 'no spelling checker, so no word list to fetch');
    if (process.platform !== 'darwin') assert.deepEqual(await app.evaluate(({ session }) => session.defaultSession.getSpellCheckerLanguages()), []);
    await win.waitForTimeout(2500); // anything that fetches at startup has its chance
  } finally { await close(app); endStarted(box); }
  let urls = null;
  try { urls = [...new Set([...fs.readFileSync(netlog, 'utf8').matchAll(/"url":"([^"]+)"/g)].map((m) => m[1]))]; } catch { /* no record was written */ }
  if (urls) assert.deepEqual(urls.filter((u) => /^(https?|wss?|ftp):/i.test(u)), [], 'the home window asked the internet for nothing');
  else t.diagnostic('no network record was written on this system; the check for network requests did not run');
});
