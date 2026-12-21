// Runs the real desktop app and checks what only it can do: the project file on disk, opening a
// project named on the command line, finding footage again by its place beside the project,
// missing footage and pointing at it again, the backup made before a project is first written
// over, unsaved work brought back after the app is cut off, the native menu, closing with
// unsaved changes, exporting through the dialogs, the rule that the page may only write files
// chosen in a dialog, and that the app asks the internet for nothing.
// Set INSYS_APP_EXE to the program of a packaged build to test that build.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { unzipSync, strFromU8 } from 'fflate';
import { launch, skip, root, filmColour } from './helpers-app.mjs';
import { checkOffline } from '../../design/js/offline-check.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-video-desktop-')));
const work = path.join(tmp, 'work');                 // the person's folder: project and footage side by side
fs.mkdirSync(path.join(work, 'footage'), { recursive: true });
const projectFile = path.join(work, 'holiday.insysvideo');
let s = null;
// (an app left open by a test that failed is closed first: a second copy would only hand its file to the first and leave)
const start = async (...files) => { await stop(); s = await launch({ files, tmp }); return s; };
const stop = async () => { if (s) { await s.quit({ keep: true }); s = null; } };
after(async () => { await stop(); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

const tracks = () => s.state(() => Object.fromEntries(window.insysApp.app.project.tracks.map((t) => [t.id, t.clips.map((c) => [c.start, c.duration, c.srcIn])])));
const dialogText = () => s.page.textContent('#dialogs .dlg');
const pressDialog = async (label) => { await s.page.click(`#dialogs .dlg button:text-is("${label}")`); await s.drawn(); };
const near = (a, b, tol, what) => assert.ok(a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol), `${what}: got ${a.slice(0, 3)}, expected about ${b}`);

test('the app starts sandboxed, reports its version, and has its menu', { skip }, async () => {
  await start();
  const info = await s.app.evaluate(({ app, BrowserWindow, Menu }) => {
    const w = BrowserWindow.getAllWindows()[0], p = w.webContents.getLastWebPreferences();
    return { version: app.getVersion(), name: app.getName(), sandbox: p.sandbox, isolated: p.contextIsolation, node: p.nodeIntegration, menu: Menu.getApplicationMenu().items.map((i) => i.label) };
  });
  assert.equal(info.version, JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
  assert.deepEqual([info.sandbox, info.isolated, info.node], [true, true, false]);
  for (const label of ['File', 'Edit', 'Timeline', 'View']) assert.ok(info.menu.includes(label), `the menu has ${label}`);
  assert.equal(await s.state(() => typeof window.require), 'undefined', 'the page has no Node');
  assert.equal(await s.page.title(), 'Untitled - InSys Video');
});

test('a project is saved through the dialog as one small file that names its footage', { skip }, async () => {
  const one = await s.film('one.mp4', { n: 90 });
  const two = await s.film('two.webm', { n: 60, codec: 'vp9', hueStep: 9 });
  fs.renameSync(one, path.join(work, 'footage', 'one.mp4')); fs.renameSync(two, path.join(work, 'footage', 'two.webm'));
  const ids = await s.importFiles([path.join(work, 'footage', 'one.mp4'), path.join(work, 'footage', 'two.webm')]);
  await s.run('bin-select', ids[0]); await s.run('append');
  await s.run('bin-select', ids[1]); await s.run('append');
  await s.run('marker', 45);
  // the small pictures of the footage are made after it is brought in; a person saves once they are there
  await s.page.waitForFunction(() => document.querySelectorAll('#binList .binitem img').length === 2, null, { timeout: 30000 });
  assert.match(await s.page.textContent('#docName'), /Untitled/);
  assert.equal(await s.state(() => window.insysApp.app.history.dirty), true);
  await s.answerDialog('save', projectFile);
  await s.menuClick(['File', 'Save']);
  await s.page.waitForFunction(() => !window.insysApp.app.history.dirty);
  assert.match(await s.page.textContent('#docName'), /^holiday/);
  assert.equal(await s.page.title(), 'holiday - InSys Video');
  const zip = unzipSync(new Uint8Array(fs.readFileSync(projectFile)));
  assert.equal(strFromU8(zip.mimetype), 'application/x-insys-video');
  const saved = JSON.parse(strFromU8(zip['project.json']));
  assert.deepEqual(saved.media.map((m) => m.rel), ['footage/one.mp4', 'footage/two.webm'], 'each file is also named as seen from the project');
  assert.equal(saved.media[0].path, path.join(work, 'footage', 'one.mp4'));
  assert.equal(saved.markers[0].frame, 45);
  assert.ok(zip['thumbs/m1.jpg'] && zip['thumbs/m1.jpg'].length > 500, 'the small pictures of the footage are kept in the file');
  assert.ok(fs.statSync(projectFile).size < 200000, 'the footage itself is not copied into the project');
  assert.deepEqual(fs.readdirSync(work).sort(), ['footage', 'holiday.insysvideo'], 'no half-written file is left');
});

test('the page may only write files chosen in a dialog', { skip }, async () => {
  const sneaky = path.join(work, 'sneaky.txt');
  const answer = await s.state(async (file) => { try { await window.insysNative.writeFile(file, new Uint8Array([1, 2, 3])); return 'written'; } catch (e) { return String(e.message || e); } }, sneaky);
  assert.match(answer, /not chosen in a file dialog/);
  assert.equal(fs.existsSync(sneaky), false);
});

test('closing with unsaved changes asks first', { skip }, async () => {
  await s.run('marker', 10);
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await s.page.waitForSelector('#dialogs .dlg');
  assert.match(await dialogText(), /Save the changes to this project\?/);
  await pressDialog('Cancel');
  assert.equal(await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'Cancel keeps the window');
  // Save writes the file (keeping the earlier one as a backup) and then closes the window. On Windows
  // and Linux the app ends with its last window; on a Mac it stays in the Dock, as Mac apps do.
  const mac = process.platform === 'darwin';
  const closed = mac ? s.page.waitForEvent('close') : s.app.waitForEvent('close');
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await s.page.waitForSelector('#dialogs .dlg');
  await s.page.click('#dialogs .dlg button:text-is("Save")').catch(() => {});
  await closed;
  if (mac) { assert.equal(await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 0, 'the window is closed'); await stop(); }
  s = null;
  const saved = JSON.parse(strFromU8(unzipSync(new Uint8Array(fs.readFileSync(projectFile)))['project.json']));
  assert.deepEqual(saved.markers.map((m) => m.frame), [10, 45]);
});

test('a project named on the command line opens with its timeline and footage', { skip }, async () => {
  await start(projectFile);
  await s.page.waitForFunction(() => window.insysApp.app.project.media.length === 2 && [...window.insysApp.app.runtime.values()].every((r) => r.status === 'ready'), null, { timeout: 30000 });
  assert.match(await s.page.textContent('#docName'), /^holiday/);
  assert.deepEqual(await tracks(), { v1: [[0, 90, 0], [90, 60, 0]], v2: [], a1: [[0, 90, 0], [90, 60, 0]], a2: [] });
  assert.equal(await s.state(() => window.insysApp.app.history.dirty), false);
  assert.equal((await s.exact(100)).number, 10);
  assert.equal(await s.page.isVisible('#notice'), false);
  assert.equal(await s.page.locator('#binList .binitem img').count(), 2, 'the small pictures come from the project file at once');
  // the first save of a run keeps the project as it was, as a backup
  await s.run('marker', 99);
  await s.menuClick(['File', 'Save']);
  await s.page.waitForFunction(() => !window.insysApp.app.history.dirty);
  const backup = JSON.parse(strFromU8(unzipSync(new Uint8Array(fs.readFileSync(`${projectFile}.bak`)))['project.json']));
  assert.deepEqual(backup.markers.map((m) => m.frame), [10, 45]);
  await stop();
});

test('a project moved together with its footage still finds it', { skip }, async () => {
  const moved = path.join(tmp, 'moved');
  fs.renameSync(work, moved);
  await start(path.join(moved, 'holiday.insysvideo'));
  await s.page.waitForFunction(() => window.insysApp.app.project.media.length === 2 && [...window.insysApp.app.runtime.values()].every((r) => r.status === 'ready'), null, { timeout: 30000 });
  assert.equal((await s.exact(20)).number, 20);
  assert.equal(await s.page.isVisible('#notice'), false);
  await stop();
  fs.renameSync(moved, work);
});

test('missing footage is said plainly, shows dark red, and can be pointed at again', { skip }, async () => {
  const away = path.join(tmp, 'elsewhere');
  fs.mkdirSync(away);
  fs.renameSync(path.join(work, 'footage', 'one.mp4'), path.join(away, 'one.mp4'));
  await start(projectFile);
  await s.page.waitForSelector('#notice:not([hidden])');
  assert.match(await s.page.textContent('#noticeText'), /"one\.mp4" was not found/);
  const red = await s.exact(20);
  near(red.centre, [0x5c, 0x1f, 0x24], 3, 'a clip whose file is missing');
  assert.equal((await s.exact(100)).number, 10, 'the other film still shows');
  assert.ok(await s.page.locator('.lane[data-track="v1"] .clip.missing').count() >= 1, 'the clip is marked on the timeline');
  // the timeline is still whole: nothing was dropped from the project
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]]);
  // Find missing files, then "Look in a folder…"
  await s.app.evaluate(({ dialog }, dir) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] }); }, away);
  await s.page.click('#noticeAction');
  await s.page.waitForSelector('#dialogs .dlg');
  assert.match(await dialogText(), /one\.mp4/);
  await s.page.click('#dialogs .dlg button:text-is("Look in a folder…")');
  await s.page.waitForSelector('#dialogs .dlg .relink .ok');
  await pressDialog('Done');
  assert.equal((await s.exact(20)).number, 20);
  assert.equal(await s.page.isVisible('#notice'), false);
  assert.equal(await s.state(() => window.insysApp.app.project.media[0].path), path.join(away, 'one.mp4'));
});

test('work that was never saved comes back after the app is cut off', { skip }, async () => {
  await s.run('marker', 120);
  assert.equal(await s.state(() => window.insysApp.app.history.dirty), true);
  await s.state(() => window.insysApp.files.recoveryTick());          // the app does this by itself every half minute
  assert.ok(fs.existsSync(path.join(s.data, 'recovery', 'unsaved.insysvideo')));
  await s.app.evaluate(({ app }) => app.exit(1));                      // no chance to save
  await s.app.close().catch(() => {});
  s = null;
  await start();
  await s.page.waitForSelector('#dialogs .dlg');
  assert.match(await dialogText(), /Bring back unsaved work\?[\s\S]*holiday/);
  await pressDialog('Bring It Back');
  await s.page.waitForFunction(() => window.insysApp.app.project.markers.length === 4, null, { timeout: 30000 });
  assert.deepEqual(await s.state(() => window.insysApp.app.project.markers.map((m) => m.frame)), [10, 45, 99, 120]);
  assert.equal(await s.state(() => window.insysApp.app.history.dirty), true, 'brought-back work still counts as unsaved');
  assert.equal(await s.state(() => window.insysApp.app.file.path), projectFile, 'Save goes to the project it came from');
  await s.page.waitForFunction(() => [...window.insysApp.app.runtime.values()].every((r) => r.status === 'ready'), null, { timeout: 30000 });
  // once saved, the recovery copy is gone
  await s.menuClick(['File', 'Save']);
  await s.page.waitForFunction(() => !window.insysApp.app.history.dirty);
  assert.equal(fs.existsSync(path.join(s.data, 'recovery', 'unsaved.insysvideo')), false);
  // a copy that is still being written when the project is saved does not outlive the save:
  // the write is held up for a moment here, as a busy disk would hold it
  await s.app.evaluate(() => {
    const fsp = process.mainModule.require('node:fs/promises');
    const mkdir = fsp.mkdir;
    fsp.mkdir = async (dir, ...rest) => {
      if (/recovery$/.test(String(dir))) { fsp.mkdir = mkdir; await new Promise((done) => setTimeout(done, 500)); }
      return mkdir(dir, ...rest);
    };
  });
  await s.run('marker', 130);
  await s.state(async () => { const { files } = window.insysApp; const copy = files.recoveryTick(); await files.save(); await copy; });
  assert.equal(await s.state(() => window.insysApp.app.history.dirty), false);
  assert.equal(fs.existsSync(path.join(s.data, 'recovery', 'unsaved.insysvideo')), false);
});

test('Export writes a film through the dialogs, and the app can read its own film back frame for frame', { skip }, async () => {
  const about = await s.state(() => window.insysApp.app.about);
  const out = path.join(tmp, about.abilities.encodeVideo.avc ? 'film.mp4' : 'film.webm');
  // what the timeline shows, to hold the export against
  const shown = new Map();
  for (let f = 0; f < 150; f += 10) shown.set(f, await s.exact(f));
  await s.answerDialog('save', out);
  await s.menuClick(['File', 'Export…']);
  await s.page.waitForSelector('#dialogs .dlg');
  assert.match(await dialogText(), /Export the film/);
  await pressDialog('Export…');
  await s.page.waitForFunction(() => !document.querySelector('#dialogs .dlg'), null, { timeout: 120000 });
  assert.ok(fs.statSync(out).size > 20000);
  assert.deepEqual(fs.readdirSync(tmp).filter((f) => f.includes('.insys-')), [], 'no half-written file is left');
  // bring the exported film into a new project and compare it with what the timeline shows
  await s.run('new');
  const [id] = await s.importFiles([out]);
  const m = await s.state(() => window.insysApp.app.project.media[0]);
  assert.equal(m.video.width, 640); assert.equal(m.video.height, 360);
  assert.ok(Math.abs(m.duration - 5) < 0.06, `the film is ${m.duration} s long`);
  assert.ok(Math.abs(m.video.fps - 30) < 0.01);
  await s.run('bin-select', id); await s.run('append');
  const wrong = [];
  for (let f = 0; f < 150; f += 1) {
    const shot = await s.exact(f);
    const want = f < 90 ? f : f - 90;
    if (shot.number !== want) wrong.push([f, shot.number]);
    if (shown.has(f)) {
      // The test films change colour all over on every frame while staying as bright, which software
      // encoders follow late in flat corners (they judge "nothing moved here" by brightness). Real
      // footage does not do this; the middle of the picture is held to a tight limit, the corner to a loose one.
      near(shot.corner, shown.get(f).corner, 45, `the corner of exported frame ${f} against the timeline`);
      near(shot.centre, shown.get(f).centre, 10, `the middle of exported frame ${f} against the timeline`);
      near(shot.centre, filmColour(want, f < 90 ? 4 : 9), 12, `the colour of exported frame ${f}`);
    }
  }
  assert.deepEqual(wrong, [], 'every frame of the export is the frame of the timeline');
  // the sound of the export has its beeps where the timeline has them
  const beeps = await s.state(async () => {
    const r = await window.insysApp.engine.call('mix', { from: 0, to: 48000 * 5 });
    const rms = (a, from, to) => { let t = 0; for (let i = from; i < to; i++) t += a[i] * a[i]; return Math.sqrt(t / (to - from)); };
    const out = [];
    for (let sec = 0; sec < 5; sec++) out.push([rms(r.left, sec * 48000 + 960, sec * 48000 + 3840), rms(r.left, sec * 48000 + 9600, sec * 48000 + 43200), rms(r.right, sec * 48000 + 960, sec * 48000 + 3840)]);
    let first = -1; for (let i = 0; i < 48000; i++) if (Math.abs(r.left[i]) > 0.05) { first = i; break; }
    return { out, first };
  });
  for (const [sec, [on, off]] of beeps.out.entries()) { assert.ok(on > 0.25, `a beep at ${sec} s (${on.toFixed(3)})`); assert.ok(off < 0.02, `quiet after it (${off.toFixed(3)})`); }
  assert.ok(beeps.first < 480, `the first beep starts ${beeps.first} samples in (under a hundredth of a second)`);
  assert.ok(beeps.out[0][2] < 0.02 && beeps.out[1][2] > 0.25 && beeps.out[3][2] < 0.02 && beeps.out[4][2] > 0.25, 'left and right are kept apart');
  assert.deepEqual(s.problems, []);
  await stop();
});

test('the app asks the internet for nothing', { skip }, (t) => checkOffline(t, { electron, electronPath: require('electron'), root, env: (dir) => ({ INSYS_VIDEO_DATA: dir }) }));
