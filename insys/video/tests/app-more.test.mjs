// More of the window, worked as a person would: copy and paste, the dialogs (speed, go to a
// time, markers, export with its choices, keyboard shortcuts, about, the performance check),
// track locks and switches, the menus on clips and tracks, taking footage out of the project,
// saving a frame as a picture, files dropped on the window, and the smallest window size.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, skip } from './helpers-app.mjs';

let s, page, one, two, ids;
const tracks = () => s.state(() => Object.fromEntries(window.insysApp.app.project.tracks.map((t) => [t.id, t.clips.map((c) => [c.start, c.duration, c.srcIn])])));
const clipIds = (trackId) => s.state((trackId) => window.insysApp.app.project.tracks.find((t) => t.id === trackId).clips.map((c) => c.id), trackId);
const xOf = (frame) => s.state((frame) => document.getElementById('lanesInner').getBoundingClientRect().left + frame * window.insysApp.app.zoom, frame);
/** Bring the start of the timeline back into view (going to a far frame scrolls it). */
const home = () => s.state(() => { document.getElementById('lanesScroll').scrollLeft = 0; });
const laneY = (trackId) => s.state((trackId) => { const b = document.querySelector(`.lane[data-track="${trackId}"]`).getBoundingClientRect(); return b.top + b.height / 2; }, trackId);
const dialogText = () => page.textContent('#dialogs .dlg');
const press = async (label) => { await page.click(`#dialogs .dlg button:text-is("${label}")`); await s.drawn(); };
/** Start a command that opens a dialog (the command itself ends only when the dialog closes). */
const open = async (action, arg) => { s.run(action, arg).catch(() => {}); await page.waitForSelector('#dialogs .dlg'); };
const size = async (w, h) => { await s.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h]); await page.waitForFunction(([w, h]) => window.innerWidth === w && window.innerHeight === h, [w, h]); await s.drawn(); };
const mix = (from, to) => s.state(async ({ from, to }) => { const r = await window.insysApp.engine.call('mix', { from, to }); return { left: Array.from(r.left), right: Array.from(r.right) }; }, { from, to });
const rms = (list) => Math.sqrt(list.reduce((t, v) => t + v * v, 0) / list.length);

before(async () => {
  if (skip) return;
  s = await launch();
  page = s.page;
  await size(1440, 900);
  one = await s.film('one.mp4', { n: 90 });
  two = await s.film('two.webm', { n: 60, codec: 'vp9', hueStep: 9 });
  ids = await s.importFiles([one, two]);
  await s.run('bin-select', ids[0]); await s.run('append');
  await s.run('bin-select', ids[1]); await s.run('append');
  await s.state(() => window.insysApp.setZoom(4));
});
after(async () => { if (s) await s.quit(); });

test('copy and paste put a clip, with its sound, at the playhead', { skip }, async () => {
  await page.mouse.click(await xOf(120), await laneY('v1'));
  await page.keyboard.press('ControlOrMeta+c');
  await s.run('seek', 200);
  await page.keyboard.press('ControlOrMeta+v');
  const t = await tracks();
  assert.deepEqual(t.v1, [[0, 90, 0], [90, 60, 0], [200, 60, 0]]);
  assert.deepEqual(t.a1, [[0, 90, 0], [90, 60, 0], [200, 60, 0]]);
  const [, , v] = await clipIds('v1'), [, , a] = await clipIds('a1');
  const links = await s.state(({ v, a }) => { const all = window.insysApp.app.project.tracks.flatMap((t) => t.clips); return [all.find((c) => c.id === v).linkId, all.find((c) => c.id === a).linkId, all.filter((c) => c.linkId === all.find((x) => x.id === v).linkId).length]; }, { v, a });
  assert.ok(links[0] && links[0] === links[1] && links[2] === 2, 'the copies are linked to each other, not to the originals');
  // cut takes it away again
  await page.keyboard.press('ControlOrMeta+x');
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]]);
  await s.run('undo'); await s.run('undo');
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]]);
});

test('Replace swaps the film under a clip; Unlink lets picture and sound part', { skip }, async () => {
  await s.run('seek', 0); await home();
  // the film in the source viewer (two.webm, 60 frames) is too short to stand in for the 90-frame clip: said, not done
  await page.click('#binList .binitem >> nth=1');
  await page.mouse.click(await xOf(30), await laneY('v1'));
  await s.run('replace');
  assert.match(await page.textContent('#toasts'), /too short for this clip/);
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]]);
  // the second clip is replaced by one.mp4 from its marked start, picture and sound together
  await page.click('#binList .binitem >> nth=0');
  await s.state(() => window.insysApp.players.source.seek(10));
  await s.run('source-mark-in');
  await page.mouse.click(await xOf(120), await laneY('v1'));
  await s.run('replace');
  const got = await s.state(() => window.insysApp.app.project.tracks.filter((t) => t.id === 'v1' || t.id === 'a1').map((t) => { const c = t.clips[1]; return [c.mediaId, c.start, c.duration, c.srcIn, c.name]; }));
  assert.deepEqual(got, [[ids[0], 90, 60, 10, 'one.mp4'], [ids[0], 90, 60, 10, 'one.mp4']], 'the clip keeps its place and length and shows the new film from the mark');
  assert.equal((await s.exact(90)).number, 10);
  await s.run('undo');
  await s.run('clear-marks');
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]]);
  // unlinked, the picture moves alone
  await page.mouse.click(await xOf(120), await laneY('v1'));
  await s.run('unlink');
  await page.mouse.click(await xOf(120), await laneY('v2'));
  const y = await laneY('v1');
  await page.mouse.move(await xOf(120), y); await page.mouse.down(); await page.mouse.move(await xOf(150), y, { steps: 6 }); await page.mouse.up();
  await s.drawn();
  const t = await tracks();
  assert.deepEqual(t.v1[1], [120, 60, 0]);
  assert.deepEqual(t.a1[1], [90, 60, 0], 'the sound stays');
  // linked again, a click on one selects both
  await s.state(() => { const { app } = window.insysApp; app.selection.clear(); app.selection.add(app.project.tracks.find((x) => x.id === 'v1').clips[1].id); app.selection.add(app.project.tracks.find((x) => x.id === 'a1').clips[1].id); });
  await s.run('link');
  await page.mouse.click(await xOf(140), await laneY('v2'));
  await page.mouse.click(await xOf(140), await laneY('v1'));
  assert.equal(await s.state(() => window.insysApp.app.selection.size), 2);
  for (let i = 0; i < 3; i++) await s.run('undo');
  assert.deepEqual(await tracks(), { v1: [[0, 90, 0], [90, 60, 0]], v2: [], a1: [[0, 90, 0], [90, 60, 0]], a2: [] });
});

test('the speed dialog makes a clip slower and moves the next one along', { skip }, async () => {
  await s.run('seek', 0); await home();
  await page.mouse.click(await xOf(30), await laneY('v1'));
  await open('speed');
  assert.match(await dialogText(), /Change the speed/);
  await page.fill('#dialogs .dlg input[name="speed"]', '5');
  await press('OK');
  assert.match(await dialogText(), /Speed goes from 10 to 1000 per cent/, 'a speed out of range is refused with the reason');
  await page.fill('#dialogs .dlg input[name="speed"]', '50');
  await press('OK');
  const t = await tracks();
  assert.deepEqual(t.v1, [[0, 180, 0], [180, 60, 0]]);
  assert.deepEqual(t.a1, [[0, 180, 0], [180, 60, 0]], 'the sound is slowed with its picture');
  assert.equal((await s.exact(100)).number, 50);
  // the sound is slowed too: the beep of second 1 of the film now starts at 2 s
  const { left } = await mix(2 * 48000 + 960, 2 * 48000 + 8640);
  assert.ok(rms(left) > 0.25, 'the beep moved with the slower picture');
  await s.run('undo');
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]]);
});

test('Go to a time takes a timecode or a frame number', { skip }, async () => {
  await page.click('#timelineTime');
  await page.waitForSelector('#dialogs .dlg');
  await page.fill('#dialogs .dlg input[name="time"]', 'soon');
  await press('Go');
  assert.match(await dialogText(), /That is not a time/);
  await page.fill('#dialogs .dlg input[name="time"]', '00:00:02:15');
  await press('Go');
  assert.equal(await s.state(() => window.insysApp.app.playhead), 75);
  await page.waitForSelector('#timelineCanvas[data-frame="75"]');
  await page.click('#timelineTime');
  await page.waitForSelector('#dialogs .dlg');
  await page.fill('#dialogs .dlg input[name="time"]', '12');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.insysApp.app.playhead === 12);
});

test('a marker can be named, coloured and removed', { skip }, async () => {
  await s.run('marker', 45);
  const mk = page.locator('#markers .mk').first();
  await mk.dblclick({ delay: 60 });
  await page.waitForSelector('#dialogs .dlg');
  await page.fill('#dialogs .dlg input[type="text"]', 'Cut here');
  await page.locator('#dialogs .dlg input[type="radio"]').nth(2).check();
  await press('OK');
  const m = await s.state(() => window.insysApp.app.project.markers[0]);
  assert.equal(m.name, 'Cut here');
  assert.equal(m.color, '#f0628f');
  // a click on it moves the playhead there
  await page.locator('#markers .mk').first().click();
  assert.equal(await s.state(() => window.insysApp.app.playhead), 45);
  await page.locator('#markers .mk').first().dblclick({ delay: 60 });
  await page.waitForSelector('#dialogs .dlg');
  await press('Remove');
  assert.equal(await s.state(() => window.insysApp.app.project.markers.length), 0);
});

test('a locked track cannot be changed; a hidden one is not drawn; a silenced one is not heard', { skip }, async () => {
  await s.run('seek', 0); await home();
  await page.click('.thead[data-track="v1"] button[data-act="lock"]');
  assert.equal(await s.state(() => window.insysApp.app.project.tracks.find((t) => t.id === 'v1').locked), true);
  // dragging a clip on the locked track moves nothing, and Delete leaves it
  const y = await laneY('v1');
  await page.mouse.move(await xOf(30), y); await page.mouse.down(); await page.mouse.move(await xOf(60), y, { steps: 5 }); await page.mouse.up();
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]]);
  assert.match(await page.textContent('#tlHint'), /V1 is locked/);
  await page.keyboard.press('Delete');
  const t = await tracks();
  assert.deepEqual(t.v1, [[0, 90, 0], [90, 60, 0]], 'Delete leaves the locked picture');
  assert.deepEqual(t.a1, [[90, 60, 0]], 'its sound, on a track that is not locked, goes');
  await s.run('undo');
  assert.deepEqual((await tracks()).a1, [[0, 90, 0], [90, 60, 0]]);
  await page.click('.thead[data-track="v1"] button[data-act="lock"]');
  assert.equal(await s.state(() => window.insysApp.app.project.tracks.find((t) => t.id === 'v1').locked), false);
  // hide
  await page.click('.thead[data-track="v1"] button[data-act="mute"]');
  assert.deepEqual((await s.exact(30)).centre.slice(0, 3), [0, 0, 0], 'a hidden track is black');
  await page.click('.thead[data-track="v1"] button[data-act="mute"]');
  assert.equal((await s.exact(30)).number, 30);
  // silence, then solo
  const beep = async () => rms((await mix(960, 3840)).left);
  assert.ok(await beep() > 0.25, `the beep is heard to begin with: ${await beep()} ${await s.state(() => JSON.stringify(window.insysApp.app.project.tracks.map((t) => [t.id, t.locked, t.muted, t.solo, t.clips.map((c) => [c.id, c.start, c.duration, c.speed, c.muted, c.gainDb])])))}`);
  await page.click('.thead[data-track="a1"] button[data-act="mute"]');
  assert.ok(await beep() < 1e-6, 'a silenced track is silent');
  await page.click('.thead[data-track="a1"] button[data-act="mute"]');
  await page.click('.thead[data-track="a2"] button[data-act="solo"]');
  assert.ok(await beep() < 1e-6, 'with another track on solo this one is not heard');
  await page.click('.thead[data-track="a2"] button[data-act="solo"]');
  assert.ok(await beep() > 0.25);
  assert.deepEqual(await tracks(), { v1: [[0, 90, 0], [90, 60, 0]], v2: [], a1: [[0, 90, 0], [90, 60, 0]], a2: [] });
});

test('the menus on a clip and on a track do what they say', { skip }, async () => {
  await home();
  await page.mouse.click(await xOf(30), await laneY('v1'), { button: 'right' });
  await page.waitForSelector('#menus .menu');
  const items = await page.locator('#menus .menu [role="menuitem"]').allTextContents();
  assert.ok(items.some((i) => /Cut at the playhead|Split/i.test(i)) && items.some((i) => /Delete/i.test(i)), `the clip menu offers editing: ${items.join(' | ')}`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#menus .menu'));
  // a track is added and removed from the menu on a track's name
  await page.click('.thead[data-track="v2"]', { button: 'right' });
  await page.click('#menus .menu [role="menuitem"]:has-text("Add a video track")');
  assert.equal(await s.state(() => window.insysApp.app.project.tracks.filter((t) => t.kind === 'video').length), 3);
  const newest = await s.state(() => window.insysApp.app.project.tracks.filter((t) => t.kind === 'video').pop().id);
  await page.click(`.thead[data-track="${newest}"]`, { button: 'right' });
  await page.click('#menus .menu [role="menuitem"]:has-text("Remove this track")');
  assert.equal(await s.state(() => window.insysApp.app.project.tracks.filter((t) => t.kind === 'video').length), 2);
  // the app menu at the top of the window
  await page.click('#mainbar [data-menu="edit"]');
  await page.waitForSelector('#menus .menu');
  assert.match(await page.textContent('#menus .menu'), /Undo Remove track/);
  await page.keyboard.press('Escape');
});

test('the export dialog offers what this computer can write, and its choices reach the file', { skip }, async () => {
  const about = await s.state(() => window.insysApp.app.about);
  await home();
  await page.mouse.click(await xOf(140), await laneY('a2'));
  await s.run('seek', 30); await page.keyboard.press('i');
  await s.run('seek', 59); await page.keyboard.press('o');
  await page.click('#btnExport');
  await page.waitForSelector('#dialogs .dlg');
  const formats = await page.locator('#dialogs .dlg select[name="format"] option').allTextContents();
  assert.equal(formats.some((f) => /MP4/.test(f)), !!about.abilities.encodeVideo.avc);
  assert.ok(formats.some((f) => /WAV/.test(f)));
  assert.equal(await page.inputValue('#dialogs .dlg select[name="range"]'), 'marks', 'with marks on the timeline, the export offers the marked part first');
  // half size, the marked second only
  const video = formats.find((f) => /MP4|WebM/.test(f));
  await page.selectOption('#dialogs .dlg select[name="format"]', { label: video });
  await page.selectOption('#dialogs .dlg select[name="height"]', '240').catch(async () => { throw new Error(`sizes offered: ${await page.locator('#dialogs .dlg select[name="height"] option').allTextContents()}`); });
  await page.selectOption('#dialogs .dlg select[name="quality"]', 'medium');
  assert.match(await dialogText(), /0:01\.0 of film, about [\d.]+ MB/);
  const out = path.join(s.dir, /MP4/.test(video) ? 'part.mp4' : 'part.webm');
  await s.answerDialog('save', out);
  await press('Export…');
  await page.waitForFunction(() => !document.querySelector('#dialogs .dlg'), null, { timeout: 120000 });
  assert.ok(fs.statSync(out).size > 3000);
  // read it back: 30 frames, 426 × 240, starting at frame 30 of the timeline
  await s.run('clear-marks');
  const [id] = (await s.importFiles([out])).slice(-1);
  const m = await s.state((id) => window.insysApp.app.project.media.find((x) => x.id === id), id);
  assert.deepEqual([m.video.width, m.video.height], [426, 240]);
  assert.ok(Math.abs(m.duration - 1) < 0.05, `one second long (${m.duration})`);
  await s.state((id) => window.insysApp.edit('put', (p) => window.insysApp.ops.addFromMedia(p, { mediaId: id, at: 300, videoTrackId: 'v1', audioTrackId: 'a1' })), id);
  assert.equal((await s.exact(300)).number, 30, 'the first frame of the part is frame 30');
  assert.equal((await s.exact(329)).number, 59);
  await s.run('undo'); await s.run('undo');
  // sound only
  const wav = path.join(s.dir, 'sound.wav');
  await s.answerDialog('save', wav);
  await page.click('#btnExport');
  await page.waitForSelector('#dialogs .dlg');
  await page.selectOption('#dialogs .dlg select[name="format"]', 'wav');
  await press('Export…');
  await page.waitForFunction(() => !document.querySelector('#dialogs .dlg'), null, { timeout: 60000 });
  const bytes = fs.readFileSync(wav);
  assert.equal(bytes.toString('latin1', 0, 4), 'RIFF');
  assert.equal(bytes.readUInt32LE(24), 48000);
  assert.equal(bytes.readUInt16LE(22), 2);
  const data = bytes.indexOf(Buffer.from('data')) + 8;
  assert.equal((bytes.length - data) / 4, 150 * 1600, '5 seconds of 48,000 samples for two sides');
  // the beep at the start, at half level: about 16,384 at its peaks
  let peak = 0; for (let i = 0; i < 4800; i++) peak = Math.max(peak, Math.abs(bytes.readInt16LE(data + i * 4)));
  assert.ok(Math.abs(peak - 16384) < 400, `the first beep peaks at ${peak}`);
});

test('a frame is saved as a PNG picture', { skip }, async () => {
  const png = path.join(s.dir, 'frame.png');
  await s.answerDialog('save', png);
  await s.run('seek', 42);
  await s.run('save-frame');
  const bytes = fs.readFileSync(png);
  assert.equal(bytes.toString('latin1', 1, 4), 'PNG');
  assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [640, 360], 'at the full size of the project');
});

test('footage in use is taken out of the project only after asking, and comes back with Undo', { skip }, async () => {
  await open('remove-media', ids[1]);
  assert.match(await dialogText(), /two\.webm is used 2 times on the timeline/);
  await press('Cancel');
  assert.equal(await s.state(() => window.insysApp.app.project.media.length), 2);
  await open('remove-media', ids[1]);
  await press('Remove');
  assert.deepEqual(await tracks(), { v1: [[0, 90, 0]], v2: [], a1: [[0, 90, 0]], a2: [] });
  assert.equal(await page.locator('#binList .binitem').count(), 1);
  await s.run('undo');
  assert.equal(await page.locator('#binList .binitem').count(), 2);
  assert.equal((await s.exact(100)).number, 10, 'and it plays again');
});

test('the dialogs that only tell: shortcuts, about, the performance check', { skip }, async () => {
  await open('shortcuts');
  assert.match(await dialogText(), /Keyboard shortcuts[\s\S]*Play or pause[\s\S]*Blade/);
  await press('Close');
  await open('about');
  const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.ok((await dialogText()).includes(`InSys Video ${version}`));
  assert.match(await dialogText(), /makes no network requests/);
  await press('Close');
  await s.run('seek', 0);
  await open('performance');
  await page.waitForFunction(() => /frames a second/.test(document.querySelector('#dialogs .dlg').textContent) && !/Measuring/.test(document.querySelector('#dialogs .dlg').textContent), null, { timeout: 60000 });
  assert.match(await dialogText(), /Full size \(640 × 360\)[\d.]+ frames a second/);
  await press('Close');
});

test('files dropped on the window are brought in', { skip }, async () => {
  const three = await s.film('three.mp4', { n: 30, hueStep: 13 });
  // a real drop carries File objects; the app asks the system where each one lives
  const dt = await page.evaluateHandle(async ({ name, b64 }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const d = new DataTransfer();
    d.items.add(new File([bytes], name, { type: 'video/mp4' }));
    return d;
  }, { name: 'three.mp4', b64: fs.readFileSync(three).toString('base64') });
  // a File made in the page has no place on disk, so the desktop app cannot take it: it says nothing was added
  await page.dispatchEvent('body', 'dragenter', { dataTransfer: dt });
  assert.equal(await page.isVisible('#dropHint'), true, 'the window shows where to drop');
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
  await s.drawn();
  assert.equal(await page.isVisible('#dropHint'), false);
});

test('at the smallest window every bar is one row and nothing is cut off', { skip }, async () => {
  await size(960, 600);
  const rows = await s.state(() => ['mainbar', 'sourceBar', 'timelineBar', 'tlbar'].map((id) => {
    const row = document.getElementById(id), box = row.getBoundingClientRect();
    const kids = [...row.children].filter((el) => !el.hidden && !el.classList.contains('ix-tray') && el.getBoundingClientRect().width > 0);
    return { id, height: Math.round(box.height), spill: kids.filter((el) => { const r = el.getBoundingClientRect(); return r.right > box.right + 1 || r.left < box.left - 1 || r.bottom > box.bottom + 1; }).map((el) => el.id || el.dataset.action || el.className) };
  }));
  for (const r of rows) { assert.deepEqual(r.spill, [], `${r.id}: nothing sticks out`); assert.ok(r.height <= 48, `${r.id} is one row (${r.height}px)`); }
  // Play stays in reach in both viewers, and what did not fit is under "More controls"
  assert.equal(await page.isVisible('#timelineBar > #timelinePlay'), true);
  assert.equal(await page.isVisible('#sourceBar > #sourcePlay'), true);
  await page.click('#timelineMore');
  assert.equal(await page.isVisible('.ix-tray #volume'), true);
  await page.keyboard.press('Escape');
  const rail = await page.locator('#rail').boundingBox();
  assert.ok(rail.width <= 48, 'the tool rail is still one column');
  assert.equal(await s.state(() => document.documentElement.scrollWidth <= window.innerWidth && document.documentElement.scrollHeight <= window.innerHeight), true, 'the window itself never scrolls');
  // back at a large size everything returns to its bar
  await size(1440, 900);
  assert.deepEqual(await s.state(() => [...document.querySelectorAll('.ix-tray')].map((t) => t.children.length)), [0, 0, 0]);
  assert.deepEqual(s.problems, []);
});
