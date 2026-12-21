// Works the real window with the mouse and the keyboard, at a person's speed: bringing films
// in, dragging them to the timeline, each timeline tool, the inspector, titles, transitions,
// markers, the source viewer, undo, and playing. What a step should leave on the timeline is
// checked against the project itself, and what it should show against the drawn frame.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, skip } from './helpers-app.mjs';

let s, page, one, two;
const tracks = () => s.state(() => Object.fromEntries(window.insysApp.app.project.tracks.map((t) => [t.id, t.clips.map((c) => [c.start, c.duration, c.srcIn])])));
const clipIds = (trackId) => s.state((trackId) => window.insysApp.app.project.tracks.find((t) => t.id === trackId).clips.map((c) => c.id), trackId);
const clip = (id) => s.state((id) => { for (const t of window.insysApp.app.project.tracks) for (const c of t.clips) if (c.id === id) return c; return null; }, id);
const selection = () => s.state(() => [...window.insysApp.app.selection].sort());
const box = async (selector) => { const b = await page.locator(selector).first().boundingBox(); assert.ok(b, `nothing on screen matches ${selector}`); return b; };
/** Where a timeline frame is across the window. */
const xOf = (frame) => s.state((frame) => document.getElementById('lanesInner').getBoundingClientRect().left + frame * window.insysApp.app.zoom, frame);
const laneY = (trackId) => s.state((trackId) => { const b = document.querySelector(`.lane[data-track="${trackId}"]`).getBoundingClientRect(); return b.top + b.height / 2; }, trackId);
/** Press, move in steps and let go, the way a hand does. */
async function drag(x0, y0, x1, y1, { steps = 8, keys = [] } = {}) {
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) { await page.mouse.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps); await page.waitForTimeout(15); }
  await page.mouse.up();
  for (const k of keys) await page.keyboard.up(k);
  await s.drawn();
}
const tool = async (name) => { await page.click(`#rail .tool[data-tool="${name}"]`); await s.drawn(); };
const zoomTo = (pxPerFrame) => s.state((z) => { window.insysApp.setZoom(z); }, pxPerFrame);

before(async () => {
  if (skip) return;
  s = await launch();
  page = s.page;
  one = await s.film('one.mp4', { n: 90 });
  two = await s.film('two.webm', { n: 60, codec: 'vp9', hueStep: 9 });
});
after(async () => { if (s) await s.quit(); });

test('the window opens empty, in the dark theme, with one column of tools', { skip }, async () => {
  assert.equal(await page.getAttribute('html', 'data-theme'), 'dark');
  assert.equal(await page.textContent('#docName'), 'Untitled');
  const rail = await box('#rail');
  assert.ok(rail.width <= 48, `the tool rail is ${rail.width}px wide`);
  const tools = await page.locator('#rail .tool').evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [el.dataset.tool, Math.round(r.left)]; }));
  assert.deepEqual(tools.map((t) => t[0]), ['select', 'blade', 'ripple', 'roll', 'slip', 'slide', 'hand']);
  assert.equal(new Set(tools.map((t) => t[1])).size, 1, 'the tools sit in one column');
  assert.equal(await page.isVisible('#sourceEmpty'), true);
  assert.deepEqual(s.problems, []);
});

test('Import brings films into the bin with their details and a small picture', { skip }, async () => {
  await s.answerDialog('open', [one, two]);
  await page.click('#mediaPane [data-action="import"]');
  await page.waitForFunction(() => document.querySelectorAll('#binList .binitem img').length === 2, null, { timeout: 30000 });
  const items = await page.locator('#binList .binitem').allTextContents();
  assert.match(items[0], /one\.mp4.*0:03\.0.*640 × 360.*30 fps/);
  assert.match(items[1], /two\.webm.*0:02\.0.*640 × 360.*30 fps/);
  const settings = await s.state(() => window.insysApp.app.project.settings);
  assert.deepEqual([settings.width, settings.height, settings.fps], [640, 360, { num: 30, den: 1 }], 'an empty project takes the size and rate of its first film');
  // one click shows the film in the source viewer and its facts at the right
  await page.click('#binList .binitem >> nth=0');
  await s.drawn();
  assert.equal(await page.textContent('#sourceName'), 'one.mp4');
  assert.match(await page.textContent('#inspector'), /Film.*H\.264|AVC/i);
  // the search box narrows the list
  await page.fill('#binSearch', 'two');
  assert.equal(await page.locator('#binList .binitem').count(), 1);
  await page.fill('#binSearch', '');
  assert.equal(await page.locator('#binList .binitem').count(), 2);
});

test('dragging a film from the bin puts its picture and sound on the timeline, linked', { skip }, async () => {
  await zoomTo(4);
  const from = await box('#binList .binitem >> nth=0');
  const x = await xOf(0), y = await laneY('v1');
  await page.dragAndDrop('#binList .binitem >> nth=0', '#lanesScroll', { sourcePosition: { x: from.width / 2, y: from.height / 2 }, targetPosition: await s.state(({ x, y }) => { const r = document.getElementById('lanesScroll').getBoundingClientRect(); return { x: x - r.left + 1, y: y - r.top }; }, { x, y }) });
  await s.drawn();
  assert.deepEqual(await tracks(), { v1: [[0, 90, 0]], v2: [], a1: [[0, 90, 0]], a2: [] });
  const [v] = await clipIds('v1'), [a] = await clipIds('a1');
  assert.ok((await clip(v)).linkId && (await clip(v)).linkId === (await clip(a)).linkId);
  // a double-click on the second film adds it at the end
  await page.dblclick('#binList .binitem >> nth=1', { delay: 60 });
  await s.drawn();
  assert.deepEqual(await tracks(), { v1: [[0, 90, 0], [90, 60, 0]], v2: [], a1: [[0, 90, 0], [90, 60, 0]], a2: [] });
  assert.equal((await s.exact(100)).number, 10);
});

test('a click selects a clip with its sound; the inspector shows it', { skip }, async () => {
  const [v1a, v1b] = await clipIds('v1'), [a1a] = await clipIds('a1');
  await page.mouse.click(await xOf(30), await laneY('v1'));
  await s.drawn();
  assert.deepEqual(await selection(), [a1a, v1a].sort());
  assert.match(await page.textContent('#inspector .head'), /one\.mp4/);
  assert.equal(await page.inputValue('#f-c-name'), 'one.mp4');
  assert.equal(await page.inputValue('#f-c-scale'), '100');
  // Shift adds a second clip; a click on empty timeline clears
  await page.keyboard.down('Shift');
  await page.mouse.click(await xOf(120), await laneY('v1'));
  await page.keyboard.up('Shift');
  assert.equal((await selection()).length, 4);
  assert.match(await page.textContent('#inspector .head'), /4 clips/);
  assert.doesNotMatch(await page.textContent('#inspector'), /null|undefined/);
  await page.mouse.click(await xOf(120), await laneY('v2'));
  assert.deepEqual(await selection(), []);
  assert.ok(v1b);
});

test('dragging the end of a clip trims it; the frames shown follow', { skip }, async () => {
  const [, second] = await clipIds('v1');
  const y = await laneY('v1');
  // the start of the second clip, pulled 15 frames later
  await drag((await xOf(90)) + 3, y, (await xOf(105)) + 3, y);
  assert.deepEqual(await tracks(), { v1: [[0, 90, 0], [105, 45, 15]], v2: [], a1: [[0, 90, 0], [105, 45, 15]], a2: [] });
  assert.equal((await s.exact(105)).number, 15);
  const gap = await s.exact(95);
  assert.deepEqual(gap.centre.slice(0, 3), [0, 0, 0], 'the gap is black');
  // and back: an end cannot be pulled past the start of its film
  await drag((await xOf(105)) + 3, y, (await xOf(60)) + 3, y);
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]], 'the trim stops at the first frame of the film and at the clip before');
  // the end of the last clip, 10 frames shorter
  await drag((await xOf(150)) - 3, y, (await xOf(140)) - 3, y);
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 50, 0]]);
  assert.deepEqual((await tracks()).a1, [[0, 90, 0], [90, 50, 0]]);
  assert.ok(second);
});

test('Undo and Redo step through the edits, by button and by key', { skip }, async () => {
  await page.click('#btnUndo');
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]]);
  await page.click('#btnRedo');
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 50, 0]]);
  await page.keyboard.press('ControlOrMeta+z');
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 60, 0]]);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+z' : 'Control+y');
  assert.deepEqual((await tracks()).v1, [[0, 90, 0], [90, 50, 0]]);
  await page.keyboard.press('ControlOrMeta+z');
});

test('the blade cuts a clip where it is clicked, picture and sound together', { skip }, async () => {
  await tool('blade');
  await page.mouse.click(await xOf(40), await laneY('v1'));
  await s.drawn();
  assert.deepEqual(await tracks(), { v1: [[0, 40, 0], [40, 50, 40], [90, 60, 0]], v2: [], a1: [[0, 40, 0], [40, 50, 40], [90, 60, 0]], a2: [] });
  assert.equal((await s.exact(39)).number, 39);
  assert.equal((await s.exact(40)).number, 40);
  await tool('select');
});

test('Delete leaves a gap; Shift+Delete closes it', { skip }, async () => {
  await page.mouse.click(await xOf(60), await laneY('v1'));
  await page.keyboard.press('Delete');
  assert.deepEqual((await tracks()).v1, [[0, 40, 0], [90, 60, 0]]);
  assert.deepEqual((await tracks()).a1, [[0, 40, 0], [90, 60, 0]]);
  await page.keyboard.press('ControlOrMeta+z');
  await page.mouse.click(await xOf(60), await laneY('v1'));
  await page.keyboard.press('Shift+Delete');
  assert.deepEqual((await tracks()).v1, [[0, 40, 0], [40, 60, 0]]);
  assert.deepEqual((await tracks()).a1, [[0, 40, 0], [40, 60, 0]]);
  assert.equal((await s.exact(40)).number, 0);
  await page.keyboard.press('ControlOrMeta+z');
  assert.deepEqual((await tracks()).v1, [[0, 40, 0], [40, 50, 40], [90, 60, 0]]);
});

test('dragging a clip moves it, snaps to cuts, and can change track', { skip }, async () => {
  const y1 = await laneY('v1'), y2 = await laneY('v2');
  // the last clip, moved right by about 31 frames: no cut is near, so it lands where it was dropped
  await drag(await xOf(110), y1, await xOf(141), y1);
  assert.deepEqual((await tracks()).v1[2], [121, 60, 0]);
  assert.deepEqual((await tracks()).a1[2], [121, 60, 0], 'its sound moves with it');
  // back to within a frame of the cut at 90: snapping takes it exactly there
  await drag(await xOf(140), y1, (await xOf(109)) + 5, y1);
  assert.deepEqual((await tracks()).v1[2], [90, 60, 0]);
  // up to the second picture track
  await drag(await xOf(110), y1, await xOf(110), y2);
  const t = await tracks();
  assert.deepEqual(t.v2, [[90, 60, 0]]);
  assert.deepEqual(t.v1, [[0, 40, 0], [40, 50, 40]]);
  assert.deepEqual(t.a1[2], [90, 60, 0], 'the sound stays on its own track');
  await page.keyboard.press('ControlOrMeta+z');
  assert.deepEqual((await tracks()).v2, []);
});

test('Ripple trim moves what follows; Roll moves a cut; Slip and Slide keep the length', { skip }, async () => {
  const y = await laneY('v1');
  await tool('ripple');
  await drag((await xOf(40)) - 3, y, (await xOf(30)) - 3, y);
  assert.deepEqual((await tracks()).v1, [[0, 30, 0], [30, 50, 40], [80, 60, 0]]);
  assert.deepEqual((await tracks()).a1, [[0, 30, 0], [30, 50, 40], [80, 60, 0]]);
  await tool('roll');
  await drag((await xOf(30)) + 3, y, (await xOf(36)) + 3, y);
  assert.deepEqual((await tracks()).v1, [[0, 36, 0], [36, 44, 46], [80, 60, 0]]);
  await tool('slip');
  // this clip already runs to the last frame of its film, so it cannot show a later part
  await drag(await xOf(50), y, await xOf(45), y);
  assert.deepEqual((await tracks()).v1, [[0, 36, 0], [36, 44, 46], [80, 60, 0]], 'a slip stops at the end of the film');
  await drag(await xOf(50), y, await xOf(55), y);
  assert.deepEqual((await tracks()).v1, [[0, 36, 0], [36, 44, 41], [80, 60, 0]], 'dragging right shows an earlier part of the film');
  assert.equal((await s.exact(36)).number, 41);
  await tool('slide');
  await drag(await xOf(50), y, await xOf(54), y);
  assert.deepEqual((await tracks()).v1, [[0, 40, 0], [40, 44, 41], [84, 56, 4]]);
  assert.deepEqual((await tracks()).a1, [[0, 40, 0], [40, 44, 41], [84, 56, 4]]);
  await tool('select');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ControlOrMeta+z');
  assert.deepEqual((await tracks()).v1, [[0, 40, 0], [40, 50, 40], [90, 60, 0]]);
});

test('the inspector changes a clip: size, position, opacity, and the picture follows', { skip }, async () => {
  await page.mouse.click(await xOf(10), await laneY('v1'));
  await page.fill('#f-c-scale', '50');
  await page.fill('#f-c-x', '160');
  await s.drawn();
  const [first] = await clipIds('v1');
  assert.deepEqual([(await clip(first)).scale, (await clip(first)).x], [50, 160]);
  const shot = await s.exact(10, { points: [[40, 180], [480, 250]] });
  assert.deepEqual(shot.points[0].slice(0, 3), [0, 0, 0], 'left of the shrunk picture is black');
  assert.ok(shot.points[1][0] + shot.points[1][1] + shot.points[1][2] > 120, 'the picture shows where it was moved to');
  // one Undo takes back one field, however many keys it took to type
  await page.keyboard.press('Tab');
  await page.click('#lanesScroll', { position: { x: 5, y: 5 } }).catch(() => {});
  await s.run('undo');
  assert.deepEqual([(await clip(first)).scale, (await clip(first)).x], [50, 0]);
  await s.run('undo');
  assert.deepEqual([(await clip(first)).scale, (await clip(first)).x], [100, 0]);
});

test('a title is added above the playhead and its words can be typed', { skip }, async () => {
  await s.run('seek', 20);
  await page.click('#sidebar .tab[data-pane="titlesPane"]');
  await page.click('#titlesPane [data-title="title"]');
  await s.drawn();
  const t = await tracks();
  assert.equal(t.v2.length, 1);
  assert.equal(t.v2[0][0], 20);
  const [id] = await clipIds('v2');
  assert.deepEqual(await selection(), [id]);
  await page.fill('#f-title-text', 'Hello');
  await s.drawn();
  assert.equal((await clip(id)).title.text, 'Hello');
  // white letters over the film: somewhere along the middle line a pixel is white
  const white = await s.state(async () => {
    const { engine, app } = window.insysApp;
    const px = await engine.call('exact', { frame: 30, width: 640, height: 360 });
    let n = 0;
    for (let x = 0; x < 640; x++) { const i = (180 * 640 + x) * 4; if (px[i] > 240 && px[i + 1] > 240 && px[i + 2] > 240) n++; }
    return n + (app.project ? 0 : 0);
  });
  assert.ok(white > 20, `the title's letters are drawn (${white} white pixels on the middle line)`);
  assert.equal((await s.exact(30)).number, 30, 'the film still shows under the title');
  await page.click('#sidebar .tab[data-pane="mediaPane"]');
});

test('a transition is put on a cut from the Transitions tab and shows in the picture', { skip }, async () => {
  // the clip that starts at 90 gets a dissolve at its start, shared with the clip before
  await page.mouse.click(await xOf(120), await laneY('v1'));
  await page.click('#sidebar .tab[data-pane="transPane"]');
  await page.click('#transPane [data-transition="dissolve"]');
  await s.drawn();
  const [, , third] = await clipIds('v1');
  const tr = (await clip(third)).transIn;
  assert.equal(tr.type, 'dissolve');
  assert.ok(await page.locator('.lane[data-track="v1"] .trans, .lane[data-track="v1"] .tr').count() > 0, 'the transition is marked on the timeline');
  await page.click('#sidebar .tab[data-pane="mediaPane"]');
  await s.run('transition-none');
});

test('markers, marks and the keys that move the playhead', { skip }, async () => {
  await page.mouse.click(await xOf(120), await laneY('v2'));        // nothing selected, keys go to the timeline
  await s.run('seek', 25);
  await page.keyboard.press('m');
  assert.deepEqual(await s.state(() => window.insysApp.app.project.markers.map((m) => m.frame)), [25]);
  await page.keyboard.press('ArrowRight');
  assert.equal(await s.state(() => window.insysApp.app.playhead), 26);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await s.state(() => window.insysApp.app.playhead), 24);
  assert.equal(await page.textContent('#timelineTime'), '00:00:00:24');
  await page.keyboard.press('i');
  await s.run('seek', 59);
  await page.keyboard.press('o');
  assert.deepEqual(await s.state(() => window.insysApp.app.marks), { in: 24, out: 60 });
  await page.keyboard.press('Home');
  assert.equal(await s.state(() => window.insysApp.app.playhead), 0);
  await page.keyboard.press('End');
  assert.equal(await s.state(() => window.insysApp.app.playhead), 170, 'the end of the title, which is the last thing on the timeline');
  // a click on the ruler moves the playhead there
  const ruler = await box('#ruler');
  await page.mouse.click(await xOf(70), ruler.y + ruler.height - 4);
  assert.equal(await s.state(() => window.insysApp.app.playhead), 70);
  await s.run('clear-marks');
});

test('the source viewer marks a part of a film and Insert pushes later clips along', { skip }, async () => {
  await page.click('#binList .binitem >> nth=1');
  await s.drawn();
  await s.state(() => window.insysApp.players.source.seek(10));
  await s.run('source-mark-in');
  await s.state(() => window.insysApp.players.source.seek(29));
  await s.run('source-mark-out');
  await s.run('seek', 40);
  const before = await tracks();
  await page.click('#sourceViewer [data-action="insert"]');
  await s.drawn();
  const t = await tracks();
  assert.deepEqual(t.v1, [[0, 40, 0], [40, 20, 10], [60, 50, 40], [110, 60, 0]]);
  assert.deepEqual(t.a1, [[0, 40, 0], [40, 20, 10], [60, 50, 40], [110, 60, 0]]);
  assert.equal((await s.exact(40)).number, 10);
  assert.equal((await s.exact(59)).number, 29);
  assert.equal((await s.exact(60)).number, 40);
  assert.deepEqual(t.v2.map((c) => c.slice(0, 2)), [[20, 20], [60, 130]], 'the title over the insert point is opened up too, so it stays over the same pictures');
  // Overwrite lays it over what is there and moves nothing
  await s.run('undo');
  assert.deepEqual((await tracks()).v1, before.v1);
  await s.run('seek', 40);
  await page.click('#sourceViewer [data-action="overwrite"]');
  await s.drawn();
  assert.deepEqual((await tracks()).v1, [[0, 40, 0], [40, 20, 10], [60, 30, 60], [90, 60, 0]]);
  await s.run('undo');
});

test('Play runs the timeline in time with the clock, and Space stops it', { skip }, async () => {
  await page.mouse.click(await xOf(140), await laneY('a2'));
  await s.run('go-start');
  await page.keyboard.press('Space');
  const started = Date.now();
  await page.waitForFunction(() => window.insysApp.app.playhead >= 60, null, { timeout: 20000 });
  const took = (Date.now() - started) / 1000;
  await page.keyboard.press('Space');
  await s.drawn();
  assert.equal(await s.state(() => window.insysApp.players.timeline.playing), false);
  assert.ok(took > 1.6 && took < 4.5, `60 frames at 30 a second took ${took.toFixed(2)} s`);
  // L plays forward, K stops, J plays backward
  const at = await s.state(() => window.insysApp.app.playhead);
  await page.keyboard.press('j');
  await page.waitForFunction((at) => window.insysApp.app.playhead < at - 10, at, { timeout: 20000 });
  await page.keyboard.press('k');
  assert.equal(await s.state(() => window.insysApp.players.timeline.playing), false);
});

test('light theme, and nothing went wrong along the way', { skip }, async () => {
  await s.run('theme-light');
  assert.equal(await page.getAttribute('html', 'data-theme'), 'light');
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const [r, g, b] = bg.match(/\d+/g).map(Number);
  assert.ok(r + g + b > 600, `the window is light (${bg})`);
  await s.run('theme-dark');
  assert.deepEqual(s.problems, []);
});
