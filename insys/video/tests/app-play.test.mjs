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
async function listen(seconds, { before = null } = {}) {
  await s.run('go-start');
  await s.state(() => {
    const { engine } = window.insysApp;
    window.heardLog = [];
    // [samples the report counts, its peak, the frame on screen, starved, samples heard by now, the window's clock]
    // A report can be kept waiting; what has been heard by now is read from the loudspeaker's own clock.
    engine.on('heard', (m) => window.heardLog.push([m.at, m.peak, Number(document.getElementById('timelineCanvas').dataset.frame), m.starved ? 1 : 0, engine.heardNow(), performance.now()]));
    // For telling a slow moment of the app from one of the computer: when each frame arrived, how long
    // the engine drew it and how long it was on its way, and every moment the window itself stood still.
    const viewer = window.insysApp.players.timeline, show = viewer.show.bind(viewer), asked = new Map();
    window.frameLog = []; window.stallLog = [];
    // The last number says whether the frame was asked for while playing. Not whether it arrived
    // while playing: on a busy computer the frames asked for before Play (the end of each clip as
    // it was put on the timeline, then the start) can still be on their way when Play is pressed,
    // and they are no part of the playing. A frame asked for before this log began is one of those.
    viewer.show = (...args) => { const done = show(...args); asked.set(viewer.token, [performance.now(), viewer.playing ? 1 : 0]); return done; };
    engine.on('frame', (m) => { if (m.view === 'timeline') { const now = performance.now(), [at, playing] = asked.get(m.token) ?? [now, 0]; window.frameLog.push([Math.round(now), m.frame, Math.round(m.ms), Math.round(now - at), playing]); } });
    window.headLog = [];
    const look = () => { if (viewer.playing) { const at = engine.position(); if (at != null) window.headLog.push([viewer.frame, at]); } requestAnimationFrame(look); };
    requestAnimationFrame(look);
    let beat = performance.now();
    setInterval(() => { const now = performance.now(); if (now - beat > 60) window.stallLog.push([Math.round(beat), Math.round(now - beat)]); beat = now; }, 10);
  });
  if (before) await s.state(before);   // something a test sets up once the notes above are being taken
  await s.page.click('#timelinePlay');
  const began = Date.now();
  await s.page.waitForFunction((samples) => {
    const { engine, players } = window.insysApp, log = window.heardLog, c = engine.clock;
    return (log.length && log[log.length - 1][0] >= samples) || (c && c.timer && players.timeline.frame >= samples / 1600);
  }, Math.round(seconds * 48000), { timeout: 30000 }).catch(() => {});
  const took = Date.now() - began;
  const clock = await s.state(() => { const c = window.insysApp.engine.clock; return c ? { alive: c.alive, timer: c.timer, latency: c.latency } : null; });
  const player = await s.state(() => { const p = window.insysApp.players.timeline; return { frame: p.frame, playing: p.playing, drawn: p.drawn, skipped: p.skipped, lag: p.lag }; });
  await s.page.click('#timelinePlay');
  return { clock, player, took, log: await s.state(() => window.heardLog), frames: await s.state(() => window.frameLog), stalls: await s.state(() => window.stallLog), heads: await s.state(() => window.headLog) };
}

/** The middle one of a list of numbers. */
const usual = (list) => [...list].sort((a, b) => a - b)[list.length >> 1] || 0;

/**
 * What listen() noted, held against the film: its beeps are heard at their level and nothing between
 * them, and the frame on screen is the frame of the sound being heard. `level` is the listening level.
 */
function inStep(t, { clock, player, log, frames, stalls, heads }, level = 1, { standingStill = 0 } = {}) {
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
  // The frame on screen belongs to the sound being heard. Three things are told apart.
  // A standing gap between the two is a fault whatever the computer, so the mean must be small:
  // a frame, and a quarter of the time a frame takes to arrive (GitHub's Mac showed 13 frames before
  // Play waited for the loudspeaker, and 2 before frames were asked for ahead). How far single frames stray is a matter of speed: a computer that takes four
  // frames' time to draw one shows each for that long, so the allowance grows with the time a frame
  // usually took to arrive here, and is tight on a fast computer. And a computer that stands still
  // (the same Mac: the window for up to 0.9 s at a time, a frame half a second on its way) shows nothing
  // new meanwhile, whatever the app does: those moments and the 150 ms after them are
  // left out, and what is asked is that the picture is back in step after that.
  // Standing still is told from being slow: it is a wait of a tenth of a second or more that is
  // also three times what a frame usually takes on this computer.
  const drewUsually = usual(frames.map((f) => f[2]));
  const long = standingStill || Math.max(100, 3 * player.lag);   // (a test that makes the window stand still says for how long)
  // It shows in two ways: the window itself does nothing, or a frame asked for while playing is that
  // long on its way, whatever held it up (the engine not getting its turn, a slow draw, the window).
  const still = [
    ...stalls.filter(([, ms]) => ms > long).map(([from, ms]) => [from, from + ms, `the window stood still for ${ms} ms`]),
    ...frames.filter((f) => f[4] && f[3] > long).map((f) => [f[0] - f[3], f[0], `frame ${f[1]} was ${f[3]} ms on its way (${f[2]} ms of it being drawn)`]),
  ];
  const disturbed = (at) => still.some(([from, to]) => at >= from && at <= to + 150);
  const measured = log.filter((m) => m[0] > 24000 && !m[3] && Number.isFinite(m[2]));
  const calm = measured.filter((m) => !disturbed(m[5]));
  const late = calm.map((m) => (m[4] - clock.latency) / 1600 - m[2]);
  const sizes = late.map(Math.abs).sort((a, b) => a - b);
  const mean = late.reduce((a, b) => a + b, 0) / late.length, most = sizes[Math.floor(sizes.length * 0.9)], worst = sizes[sizes.length - 1];
  const slow = player.lag / (1000 / 30);   // how many frames' time a frame usually took to reach the screen
  // the pace of this computer, for reading a failure: [usual, nine in ten, longest] in ms
  const pace = (list) => { const v = [...list].sort((a, b) => a - b); return v.length ? `${v[v.length >> 1]}, ${v[Math.floor(v.length * 0.9)]}, ${v[v.length - 1]}` : 'none'; };
  const playing = frames.filter((f) => f[4]);
  t.diagnostic(`pace: a frame was drawn in [${pace(playing.map((f) => f[2]))}] ms and reached the screen in [${pace(playing.map((f) => f[3]))}] ms; the window stood still (over 60 ms) ${stalls.length} times, ${stalls.reduce((a, x) => a + x[1], 0)} ms in all, longest ${Math.max(0, ...stalls.map((x) => x[1]))} ms`);
  if (still.length) t.diagnostic(`this computer stood still ${still.length} times while playing (${still.slice(0, 8).map((x) => x[2]).join('; ')}); ${measured.length - calm.length} of ${measured.length} comparisons were left out`);
  // The playhead stands where the sound is (and not at the frame being fetched ahead): looked at on
  // every screen refresh while playing, the sound is usually less than a frame and a half past it
  // (more on a computer so slow that moving the playhead itself takes a frame's time).
  const ahead = usual(heads.map(([frame, at]) => at / 1600 - frame));
  assert.ok(heads.length > 30 && ahead > -0.5 && ahead < 1.5 + player.lag / (1000 / 30), `the sound is usually ${ahead.toFixed(2)} frames past the playhead (looked at ${heads.length} times)`);
  assert.ok(Number.isFinite(slow) && slow >= 0 && slow < 15, `a frame usually reaches the screen in ${Math.round(player.lag)} ms`);
  if (calm.length < measured.length / 3 || calm.length < 30) {
    t.diagnostic(`this computer stood still for most of the film (${calm.length} of ${measured.length} comparisons left), so picture against sound was not judged`);
    return;
  }
  t.diagnostic(`picture against sound: mean ${mean.toFixed(2)} frames, nine in ten within ${most.toFixed(1)}, worst ${worst.toFixed(1)}; a frame usually took ${Math.round(player.lag)} ms to reach the screen and ${Math.round(drewUsually)} ms to draw`);
  assert.ok(Math.abs(mean) <= 1 + slow / 4, `picture and sound are ${mean.toFixed(2)} frames apart on average (a frame takes ${slow.toFixed(1)} frames' time to arrive)`);
  assert.ok(most <= 1.5 + slow, `nine times in ten picture and sound are within ${most.toFixed(1)} frames (a frame takes ${slow.toFixed(1)} frames' time to arrive)`);
  assert.ok(worst <= 5 + 2 * slow, `picture and sound are ${worst.toFixed(1)} frames apart at worst (a frame takes ${slow.toFixed(1)} frames' time to arrive)`);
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

test('a window that stands still now and then: the picture never steps back, and is in step again right after', { skip }, async (t) => {
  await open();
  await timeline();
  // GitHub's Mac stood still for a tenth of a second to nearly a second at a time while the sound
  // played on. The same is made to happen here: every 0.6 s the window does nothing for 150 ms.
  await s.state(() => { setInterval(() => { const from = performance.now(); while (performance.now() - from < 150) { /* standing still */ } }, 600); });
  const got = await listen(2.4);
  if (!got.clock || !got.clock.alive) { t.diagnostic('this computer has no sound output; nothing to hold the picture against'); return; }
  assert.equal(got.clock.timer, false, 'the sound stayed the clock');
  assert.ok(got.stalls.length >= 3, `the window stood still ${got.stalls.length} times`);
  // Playing forwards, the pictures come in order. (When single long waits set how far ahead frames
  // were fetched, the picture jumped half a second ahead after a stall and then walked back.)
  const shown = got.frames.filter((f) => f[4]).map((f) => f[1]);   // asked for while playing (stopping draws the playhead's own frame)
  const back = shown.filter((f, i) => i && f < shown[i - 1]);
  assert.deepEqual(back, [], `no picture is older than the one before it (${shown.join(' ')})`);
  // and a stall does not teach the viewer to fetch far ahead: what it takes for the usual time a
  // frame needs to reach the screen is the usual time, not one pulled up by the long waits
  const onItsWay = usual(got.frames.filter((f) => f[4]).map((f) => f[3]));
  assert.ok(got.player.lag <= 2 * onItsWay + 30, `the viewer reckons with ${Math.round(got.player.lag)} ms for a frame to reach the screen; it usually took ${onItsWay} ms`);
  inStep(t, got, 1, { standingStill: 100 });
  assert.deepEqual(s.problems, []);
  await s.quit(); s = null;
});

test('stalls in quick succession do not teach the viewer to fetch far ahead', { skip }, async (t) => {
  await open();
  await timeline();
  // GitHub's Mac, with eight jobs at once, stood still several times a second, and a frame in every
  // few was a third of a second on its way. Here the engine's answers are held back the same way: for
  // 0.3 s nothing arrives (then the frame that was waiting and the newest one do), then 0.08 s go normally.
  const got = await listen(2.4, { before: () => {
    const { engine, players } = window.insysApp, viewer = players.timeline, to = engine.listeners.frame;
    const deliver = (m) => { for (const fn of to) fn(m); if (viewer.playing && viewer.took.length >= 9 && viewer.lag > window.lagMost) window.lagMost = viewer.lag; };
    let held = null, normalUntil = 0;
    window.lagMost = 0;
    engine.listeners.frame = [(m) => {
      const now = performance.now();
      if (m.view !== 'timeline' || !viewer.playing) return deliver(m);
      if (held) { held.newest = m; return; }
      if (now < normalUntil) return deliver(m);
      held = { first: m, newest: null };
      normalUntil = now + 300 + 80;
      setTimeout(() => { const { first, newest } = held; held = null; deliver(first); if (newest) deliver(newest); }, 300);
    }];
  } });
  if (!got.clock || !got.clock.alive) { t.diagnostic('this computer has no sound output; nothing to hold the picture against'); return; }
  const playing = got.frames.filter((f) => f[4]);
  const onItsWay = usual(playing.map((f) => f[3])), long = playing.filter((f) => f[3] > 250).length;
  const most = await s.state(() => window.lagMost);
  t.diagnostic(`${long} of ${playing.length} frames were over a quarter of a second on their way; a frame usually took ${onItsWay} ms; the most the viewer reckoned with was ${Math.round(most)} ms`);
  assert.ok(long >= 4 && long * 6 >= playing.length, `frames were held back (${long} of ${playing.length})`);
  // On a machine that is itself this slow, the held frames are no longer the unusual ones and the
  // viewer is right to reckon with a long wait: then there is nothing to tell.
  if (onItsWay > 100 || long * 5 > playing.length * 2) { t.diagnostic('this computer was too slow by itself for this test to tell anything'); await s.quit(); s = null; return; }
  // (The average of the last nine without the two longest went up to 80 ms here, four times the usual
  // time, and the pictures that did come promptly were fetched that far ahead of the sound.)
  assert.ok(most <= 2 * onItsWay + 30, `the viewer reckoned with up to ${Math.round(most)} ms for a frame to reach the screen; it usually took ${onItsWay} ms`);
  inStep(t, got, 1, { standingStill: 100 });
  assert.deepEqual(s.problems, []);
  await s.quit(); s = null;
});

test('the sound clock goes on while the window stands still', { skip }, async (t) => {
  await open();
  await timeline();
  await s.run('go-start');
  await s.page.click('#timelinePlay');
  await s.page.waitForFunction(() => { const c = window.insysApp.engine.clock; return c && (c.timer || (c.alive && window.insysApp.engine.position() > 14400)); }, null, { timeout: 30000 });
  // The window does nothing for 200 ms, so no report from the loudspeaker can reach it, and the
  // clock is read before and straight after. The sound played on, so the clock is 200 ms further.
  // (It used to run on for 40 ms at most after a report, and then set the film back by the rest.)
  const got = await s.state(() => {
    const { engine } = window.insysApp;
    if (engine.clock.timer) return null;
    const loudspeaker = engine.sound.context, before = engine.position(), heard = loudspeaker.currentTime, from = performance.now();
    while (performance.now() - from < 200) { /* standing still */ }
    // `since`: how long before the first reading the last report had come (the clock runs on a quarter of a second at most)
    return { went: engine.position() - before, played: Math.round((loudspeaker.currentTime - heard) * 48000), since: Math.round(Math.max(0, heard - engine.clock.heardTime) * 48000), starved: engine.clock.starved };
  });
  await s.page.click('#timelinePlay');
  if (got == null) { t.diagnostic('this computer has no sound output; a timer is the clock'); await s.quit(); s = null; return; }
  t.diagnostic(`while the window stood still for 200 ms the loudspeaker played ${(got.played / 48).toFixed(0)} ms and the sound clock went on by ${(got.went / 48).toFixed(0)} ms`);
  if (got.starved || got.played < 4800) t.diagnostic('the sound itself stopped for a moment on this computer, so there was nothing for the clock to follow');
  else assert.ok(Math.abs(got.went - (Math.min(got.since + got.played, 12000) - Math.min(got.since, 12000))) <= 480, `the loudspeaker played ${(got.played / 48).toFixed(0)} ms and the sound clock went on by ${(got.went / 48).toFixed(0)} ms`);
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
