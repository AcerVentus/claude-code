// Playing: the sound that reaches the loudspeaker is the clock, and the picture shown is the
// picture of that moment. Then the whole app once more on a computer with no usable graphics
// card (INSYS_VIDEO_GPU=off): the slow exact drawing must show, play and export the same film.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, skip } from './helpers-app.mjs';

let s = null;
after(async () => { if (s) await s.quit(); });
/** A new app for a test. One left open by a test that failed is closed first, so that none is left running. */
async function open(options) { if (s) { await s.quit(); s = null; } s = await launch(options); return s; }

async function timeline() {
  const ids = await s.importFiles([await s.film('one.mp4', { n: 90 }), await s.film('two.webm', { n: 60, codec: 'vp9', hueStep: 9 })]);
  await s.run('bin-select', ids[0]); await s.run('append');
  await s.run('bin-select', ids[1]); await s.run('append');
}
/**
 * Play from the start until `seconds` of the film have been heard, and note, each time the loudspeaker
 * reports, what was heard and which frame was on screen. The wait is counted in sound played and not
 * in time passed: a slow computer takes a moment to get going, and the film is what must be heard.
 * (Where there is no sound output a timer stands in, and the wait is for the playhead.)
 */
async function listen(seconds) {
  await s.run('go-start');
  await s.state(() => {
    const { engine } = window.insysApp;
    window.heardLog = [];
    engine.on('heard', (m) => window.heardLog.push([m.at, m.peak, Number(document.getElementById('timelineCanvas').dataset.frame), m.starved ? 1 : 0]));
    // For telling a slow moment of the app from one of the computer: when each frame arrived, how long
    // the engine drew it and how long it was on its way, and every moment the window itself stood still.
    const viewer = window.insysApp.players.timeline, show = viewer.show.bind(viewer), asked = new Map();
    window.frameLog = []; window.stallLog = [];
    viewer.show = (...args) => { const done = show(...args); asked.set(viewer.token, performance.now()); return done; };
    engine.on('frame', (m) => { if (m.view === 'timeline') { const now = performance.now(); window.frameLog.push([Math.round(now), m.frame, Math.round(m.ms), Math.round(now - (asked.get(m.token) ?? now))]); } });
    let beat = performance.now();
    setInterval(() => { const now = performance.now(); if (now - beat > 60) window.stallLog.push([Math.round(beat), Math.round(now - beat)]); beat = now; }, 10);
  });
  await s.page.click('#timelinePlay');
  const began = Date.now();
  await s.page.waitForFunction((samples) => {
    const { engine, players } = window.insysApp, log = window.heardLog, c = engine.clock;
    return (log.length && log[log.length - 1][0] >= samples) || (c && c.timer && players.timeline.frame >= samples / 1600);
  }, Math.round(seconds * 48000), { timeout: 30000 }).catch(() => {});
  const took = Date.now() - began;
  const clock = await s.state(() => { const c = window.insysApp.engine.clock; return c ? { alive: c.alive, timer: c.timer, latency: c.latency } : null; });
  // the playhead and what had been heard at that same moment, read together
  const player = await s.state(() => { const p = window.insysApp.players.timeline, log = window.heardLog; return { frame: p.frame, playing: p.playing, drawn: p.drawn, skipped: p.skipped, lag: p.lag, heard: log.length ? log[log.length - 1][0] : 0 }; });
  await s.page.click('#timelinePlay');
  return { clock, player, took, log: await s.state(() => window.heardLog), frames: await s.state(() => window.frameLog), stalls: await s.state(() => window.stallLog) };
}

/**
 * What listen() noted, held against the film: its beeps are heard at their level and nothing between
 * them, and the frame on screen is the frame of the sound being heard. `level` is the listening level.
 */
function inStep(t, { clock, player, log, frames, stalls }, level = 1) {
  const heard = log.length ? log[log.length - 1][0] : 0;
  assert.ok(heard >= 2.4 * 48000, `2.4 s of the film is heard within 30 s (${(heard / 48000).toFixed(2)} s was)`);
  assert.ok(log.length > 100, `the loudspeaker reported ${log.length} times`);
  // samples are counted without a gap: each report is later than the one before
  for (let i = 1; i < log.length; i++) assert.ok(log[i][0] >= log[i - 1][0], 'the count of samples heard only goes up');
  // the beeps of the film are really played: at half level at the start of seconds 0, 1 and 2, quiet between
  const peakIn = (from, to) => Math.max(0, ...log.filter((m) => m[0] > from && m[0] <= to).map((m) => m[1]));
  const beeps = [peakIn(0, 4800), peakIn(48000, 52800), peakIn(96000, 100800)], gaps = [peakIn(9600, 43200), peakIn(57600, 91200)];
  assert.ok(beeps.every((v) => v > 0.4 * level && v < 0.6 * level), `each beep reaches the loudspeaker at its level (peaks ${beeps.map((v) => v.toFixed(2))}, expected about ${0.5 * level})`);
  assert.ok(gaps.every((v) => v < 0.02), `and silence between them (peaks ${gaps.map((v) => v.toFixed(3))})`);
  // The frame on screen belongs to the sound being heard. Two things are told apart. A standing gap
  // between the two is a fault whatever the computer, so the mean must be small (GitHub's Mac showed
  // 13 frames before Play waited for the loudspeaker, and 2 before frames were asked for ahead).
  // How far single frames stray is a matter of speed: a computer that takes four frames' time to
  // draw one shows each for that long, so the allowance grows with the time a frame took to arrive
  // here, and is tight on a fast computer.
  const late = log.filter((m) => m[0] > 24000 && !m[3] && Number.isFinite(m[2])).map((m) => (m[0] - clock.latency) / 1600 - m[2]);
  const sizes = late.map(Math.abs).sort((a, b) => a - b);
  const mean = late.reduce((a, b) => a + b, 0) / late.length, most = sizes[Math.floor(sizes.length * 0.9)], worst = sizes[sizes.length - 1];
  const slow = player.lag / (1000 / 30);   // how many frames' time a frame took to reach the screen
  t.diagnostic(`picture against sound: mean ${mean.toFixed(2)} frames, nine in ten within ${most.toFixed(1)}, worst ${worst.toFixed(1)}; a frame took ${Math.round(player.lag)} ms to reach the screen`);
  // where the time went, when a picture was long in coming (times in ms on the window's clock)
  const waits = frames.map((f, i) => ({ at: f[0], frame: f[1], drew: f[2], onItsWay: f[3], since: i ? f[0] - frames[i - 1][0] : 0 })).filter((f) => f.since > 80 || f.onItsWay > 80);
  if (waits.length) t.diagnostic(`pictures long in coming: ${waits.slice(0, 12).map((f) => `frame ${f.frame} at ${f.at} came ${f.since} ms after the one before (drawn in ${f.drew} ms, ${f.onItsWay} ms from asking to arriving)`).join('; ')}`);
  if (stalls.length) t.diagnostic(`the window itself stood still: ${stalls.slice(0, 12).map((x) => `${x[1]} ms from ${x[0]}`).join('; ')}`);
  assert.ok(late.length > 50, `picture and sound were compared ${late.length} times`);
  assert.ok(slow >= 0 && slow < 15, `a frame reaches the screen in ${Math.round(player.lag)} ms`);
  assert.ok(Math.abs(mean) <= 1.5, `picture and sound are ${mean.toFixed(2)} frames apart on average`);
  assert.ok(most <= 1.5 + slow, `nine times in ten picture and sound are within ${most.toFixed(1)} frames (a frame takes ${slow.toFixed(1)} frames' time to arrive)`);
  assert.ok(worst <= 5 + 2 * slow, `picture and sound are ${worst.toFixed(1)} frames apart at worst (a frame takes ${slow.toFixed(1)} frames' time to arrive)`);
  assert.ok(Math.abs(player.frame - (player.heard - clock.latency) / 1600) < 4, `when ${(player.heard / 48000).toFixed(2)} s had been heard the playhead was at frame ${player.frame}`);
}

test('while playing, the sound is the clock and the picture keeps to it', { skip }, async (t) => {
  await open();
  await timeline();
  const got = await listen(2.4);
  const { clock, player, took } = got;
  assert.ok(clock, 'the clock runs while playing');
  if (!clock.alive) { t.diagnostic('this computer has no sound output, so a timer stood in for the loudspeaker'); assert.equal(clock.timer, true); assert.ok(player.frame >= 72 && player.frame < 110, `after 2.4 s of film the playhead is at frame ${player.frame}`); return; }
  t.diagnostic(`sound output latency ${clock.latency} samples; 2.4 s of film took ${(took / 1000).toFixed(1)} s to play; ${player.drawn} frames drawn, ${player.skipped} skipped`);
  assert.ok(took < 8000, `playing 2.4 s of film takes ${(took / 1000).toFixed(1)} s`);
  inStep(t, got);
  // stopping leaves the playhead on the frame that was showing, and that frame is drawn in full
  const at = await s.state(() => window.insysApp.app.playhead);
  await s.page.waitForSelector(`#timelineCanvas[data-frame="${at}"]`);
  assert.deepEqual(s.problems, []);
  await s.quit(); s = null;
});

test('a loudspeaker that is slow to start: the picture waits for it, and a listening level set beforehand holds', { skip }, async (t) => {
  await open();
  await timeline();
  // On some computers the sound output takes a second to get going the first time (GitHub's Mac did).
  // The same is made to happen here: setting the loudspeaker up takes a second and a half longer.
  await s.state(() => {
    const real = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = async function addModule(...args) { await new Promise((r) => setTimeout(r, 1500)); return real.apply(this, args); };
    const level = document.getElementById('volume');
    level.value = '50'; level.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const got = await listen(2.4);
  if (!got.clock || !got.clock.alive) { t.diagnostic('this computer has no sound output; nothing to hold the picture against'); return; }
  t.diagnostic(`with a slow start, 2.4 s of film took ${(got.took / 1000).toFixed(1)} s to play`);
  assert.ok(got.took >= 3500, `the film waited for the loudspeaker (${got.took} ms for 2.4 s of film)`);
  assert.equal(got.clock.timer, false, 'the sound stayed the clock');
  inStep(t, got, 0.5);
  assert.deepEqual(s.problems, []);
  await s.quit(); s = null;
});

test('a computer that is slow to draw: frames are asked for ahead of the sound, so the picture does not trail it', { skip }, async (t) => {
  await open();
  await timeline();
  // On a slow computer with no graphics card a frame takes several frames' time to reach the screen
  // (GitHub's Mac, under load: the picture trailed the sound by two frames on average). The same is
  // made to happen here: every frame reaches the viewer 150 ms after it was drawn.
  await s.state(() => { const { engine } = window.insysApp; engine.listeners.frame = engine.listeners.frame.map((fn) => (m) => setTimeout(() => fn(m), 150)); });
  const got = await listen(2.4);
  if (!got.clock || !got.clock.alive) { t.diagnostic('this computer has no sound output; nothing to hold the picture against'); return; }
  // the picture is in step all the same, and the playhead stood where the sound was (not at the frames being fetched)
  inStep(t, got);
  assert.ok(got.player.lag >= 150, `the viewer measured how long a frame takes to arrive (${Math.round(got.player.lag)} ms)`);
  assert.deepEqual(s.problems, []);
  await s.quit(); s = null;
});

test('with no sound output at all the film still plays, timed by a plain timer', { skip }, async () => {
  await open();
  await timeline();
  await s.state(() => { window.AudioContext = class { constructor() { throw new Error('no sound output on this computer'); } }; });
  const got = await listen(2);
  assert.ok(got.clock && got.clock.timer, 'a timer stands in for the loudspeaker');
  assert.equal(got.log.length, 0, 'nothing is heard');
  assert.ok(got.player.frame >= 60 && got.player.frame < 80, `after 2 s of film the playhead is at frame ${got.player.frame}`);
  assert.ok(got.took > 1700 && got.took < 4000, `2 s of film took ${got.took} ms`);
  // Space stops it where it is
  assert.equal(await s.state(() => window.insysApp.players.timeline.playing), false);
  assert.deepEqual(s.problems, []);
  await s.quit(); s = null;
});

test('with no graphics card the app shows, plays and exports the same film', { skip }, async (t) => {
  await open({ gpu: 'off' });
  const about = await s.state(() => window.insysApp.app.about);
  assert.equal(about.renderer, 'cpu');
  assert.match(await s.page.textContent('#statusGpu'), /without|No graphics|Drawing/i);
  await timeline();
  // a busy frame: a second film over the first, turned and see-through, with a title
  await s.state(() => {
    const { edit, ops, app } = window.insysApp;
    edit('stack', (p) => {
      p = ops.addFromMedia(p, { mediaId: app.project.media[1].id, at: 10, videoTrackId: 'v2', srcIn: 0, srcOut: 40 });
      const c = p.tracks.find((x) => x.id === 'v2').clips[0];
      return ops.setClips(p, { ids: [c.id], patch: { scale: 50, x: 150, y: 80, rotation: 10, opacity: 80 } });
    });
  });
  for (const f of [0, 20, 49, 89, 90, 149]) assert.equal((await s.exact(f)).number, f < 90 ? f : f - 90, `frame ${f}`);
  const { clock, player, took } = await listen(2);
  assert.ok(clock && (clock.alive || clock.timer));
  assert.ok(player.frame >= 55 && player.frame < 90, `after 2 s of film the playhead is at frame ${player.frame}`);
  assert.ok(took < 8000, `playing 2 s of film takes ${(took / 1000).toFixed(1)} s`);
  t.diagnostic(`without a graphics card: ${player.drawn} frames drawn while 2 s of film played in ${(took / 1000).toFixed(1)} s, ${player.skipped} skipped`);
  // export a second of it and read it back
  const out = path.join(s.dir, about.abilities.encodeVideo.avc ? 'cpu.mp4' : 'cpu.webm');
  await s.answerDialog('save', out);
  const before = [await s.exact(15, { points: [[470, 260]] }), await s.exact(40, { points: [[470, 260]] })];
  await s.state(() => { window.insysApp.app.marks = { in: 10, out: 50 }; });
  const done = await s.state(async (format) => { const { files, dialogs } = window.insysApp; return files.runExport(dialogs.exportJob({ format, range: 'marks' }), 'x'); }, about.abilities.encodeVideo.avc ? 'mp4' : 'webm-vp9');
  assert.equal(done.frames, 40);
  assert.ok(fs.statSync(out).size > 5000);
  const [id] = (await s.importFiles([out])).slice(-1);
  await s.state((id) => window.insysApp.edit('put', (p) => window.insysApp.ops.addFromMedia(p, { mediaId: id, at: 400, videoTrackId: 'v1', audioTrackId: 'a1' })), id);
  for (const [f, was] of [[405, before[0]], [430, before[1]]]) {
    const shot = await s.exact(f, { points: [[470, 260]] });
    assert.equal(shot.number, was.number, `exported frame ${f - 400}`);
    assert.ok(shot.points[0].slice(0, 3).every((v, i) => Math.abs(v - was.points[0][i]) <= 14), `the stacked film is in the export as on the timeline: ${shot.points[0]} against ${was.points[0]}`);
  }
  assert.deepEqual(s.problems, []);
});
