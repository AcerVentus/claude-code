// The engine, in the real app: that it shows exactly the frame asked for (whatever order the
// frames are asked in, at any speed), that the graphics card and the slow exact drawing agree,
// that the sound is where the picture is, and that proxies change the speed but never the edit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, skip, filmColour, decodersInPage } from './helpers-app.mjs';

let s, page, ids, about;
const near = (a, b, tol, what) => assert.ok(a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) <= tol), `${what}: got ${a.slice(0, 3)}, expected about ${b}`);
/** Make an edit with the app's own edit functions; `fn` runs in the page with (project, ops). */
const edit = (fn, arg) => s.state(({ fn, arg }) => { const { edit, ops } = window.insysApp; const f = new Function('p', 'ops', 'arg', `return (${fn})(p, ops, arg);`); if (!edit('test', (p) => f(p, ops, arg))) throw new Error('the edit changed nothing'); }, { fn: fn.toString(), arg });
const clipsOf = (trackId) => s.state((trackId) => window.insysApp.app.project.tracks.find((t) => t.id === trackId).clips, trackId);
/** How far the two ways of drawing are apart on one timeline frame. */
const twins = (frame) => s.state(async (frame) => {
  const { engine, app } = window.insysApp;
  const { width, height } = app.project.settings;
  const a = await engine.call('exact', { frame, width, height, backend: 'gpu' });
  const b = await engine.call('exact', { frame, width, height, backend: 'cpu' });
  let worst = 0, far = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > worst) worst = d; if (d > 3) far++; }
  return { worst, far, share: far / a.length };
}, frame);
const rms = (list, from, to) => { let t = 0; for (let i = from; i < to; i++) t += list[i] * list[i]; return Math.sqrt(t / (to - from)); };
const mix = (from, to) => s.state(async ({ from, to }) => { const r = await window.insysApp.engine.call('mix', { from, to }); return { left: Array.from(r.left), right: Array.from(r.right) }; }, { from, to });

before(async () => {
  if (skip) return;
  s = await launch();
  page = s.page;
  const one = await s.film('one.mp4', { n: 90 });
  const two = await s.film('two.webm', { n: 60, codec: 'vp9', hueStep: 9 });
  const av1 = await s.film('three.mp4', { n: 45, codec: 'av1', hueStep: 13, key: 45 });   // one key frame only: every seek decodes from the start
  ids = await s.importFiles([one, two, av1]);
  about = await s.state(() => window.insysApp.app.about);
});
after(async () => { if (s) await s.quit(); });

test('what this computer can read and write is reported', { skip }, async () => {
  console.log(`# drawing: ${about.renderer}${about.info ? ` (${about.info.vendor} ${about.info.architecture}${about.info.software ? ', software' : ''})` : ''}, frames given as ${about.upload}`);
  console.log(`# reads: ${Object.entries(about.abilities.decode).filter(([, v]) => v).map(([k]) => k).join(', ')}`);
  console.log(`# writes picture: ${Object.entries(about.abilities.encodeVideo).filter(([, v]) => v).map(([k]) => k).join(', ')}; sound: ${Object.entries(about.abilities.encodeAudio).filter(([, v]) => v).map(([k]) => k).join(', ')}`);
  assert.ok(['gpu', 'cpu'].includes(about.renderer));
  assert.ok(about.abilities.encodeVideo.avc || about.abilities.encodeVideo.vp9, 'at least one way to write a film');
  assert.ok(about.abilities.encodeAudio.opus || about.abilities.encodeAudio.aac, 'at least one way to write sound');
});

test('every frame asked for is the frame shown, in any order, from three kinds of file', { skip }, async () => {
  await s.run('bin-select', ids[0]); await s.run('append');
  await s.run('bin-select', ids[1]); await s.run('append');
  await s.run('bin-select', ids[2]); await s.run('append');
  const want = (f) => (f < 90 ? [f, 4] : f < 150 ? [f - 90, 9] : [f - 150, 13]);
  // forwards, then scattered, then backwards
  const order = [];
  for (let f = 0; f < 195; f += 7) order.push(f);
  for (let i = 0; i < 40; i++) order.push((i * 83 + 11) % 195);
  for (let f = 194; f >= 0; f -= 9) order.push(f);
  const wrong = [];
  for (const f of order) {
    const shot = await s.exact(f);
    const [n, step] = want(f);
    if (shot.number !== n) wrong.push([f, shot.number]);
    near(shot.centre, filmColour(n, step), 8, `the colour of frame ${f}`);
  }
  assert.deepEqual(wrong, []);
});

test('speed changes which frames show and how long the clip is', { skip }, async () => {
  const [first] = await clipsOf('v1');
  await edit((p, ops, id) => ops.setSpeed(p, { ids: [id], speed: 200, ripple: true }), first.id);
  const [fast, next] = await clipsOf('v1');
  assert.deepEqual([fast.start, fast.duration, next.start], [0, 45, 45]);
  assert.equal((await s.exact(0)).number, 0);
  assert.equal((await s.exact(10)).number, 20);
  assert.equal((await s.exact(44)).number, 88);
  assert.equal((await s.exact(45)).number, 0, 'the next clip follows at once');
  await edit((p, ops, id) => ops.setSpeed(p, { ids: [id], speed: 50, ripple: true }), first.id);
  const [slow] = await clipsOf('v1');
  assert.equal(slow.duration, 180);
  assert.equal((await s.exact(0)).number, 0);
  assert.equal((await s.exact(1)).number, 0, 'at half speed each frame of the film shows twice');
  assert.equal((await s.exact(2)).number, 1);
  assert.equal((await s.exact(179)).number, 89);
  await s.run('undo'); await s.run('undo');
  assert.equal((await clipsOf('v1'))[0].duration, 90);
});

test('the graphics card and the exact drawing give the same picture', { skip: skip || false }, async (t) => {
  if (about.renderer !== 'gpu') { t.skip('this computer draws without a graphics card, so there is nothing to compare'); return; }
  // a busy stack: the film, a second film over it (smaller, turned, cropped, see-through, blended),
  // a title with an outline and a band, and three kinds of transition
  await edit((p, ops, m) => {
    p = ops.addFromMedia(p, { mediaId: m, at: 20, videoTrackId: 'v2', srcIn: 5, srcOut: 50 });
    const c = p.tracks.find((t) => t.id === 'v2').clips[0];
    p = ops.setClips(p, { ids: [c.id], patch: { x: 90, y: -40, scale: 55, rotation: 17, cropL: 8, cropT: 12, cropR: 4, opacity: 70, blend: 'screen', flipH: true } });
    p = ops.setTransition(p, { ids: [c.id], edge: 'in', transition: { type: 'wipe', duration: 12, dir: 'right' } });
    p = ops.setTransition(p, { ids: [c.id], edge: 'out', transition: { type: 'dip', duration: 10, color: '#3355aa' } });
    p = ops.addTrack(p, { kind: 'video' });
    const top = p.tracks.filter((t) => t.kind === 'video').pop();
    p = ops.addTitle(p, { trackId: top.id, at: 30, duration: 60, title: { text: 'Twins\nÄgypten 123', size: 64, color: '#ffe08a', outlineWidth: 4, outlineColor: '#102030', boxOpacity: 60, boxColor: '#000000', align: 'left' } });
    const title = top.clips ? p.tracks.find((t) => t.id === top.id).clips[0] : null;
    p = ops.setClips(p, { ids: [title.id], patch: { rotation: -6, scale: 80, opacity: 85, y: 60 } });
    const v1 = p.tracks.find((t) => t.id === 'v1').clips;
    p = ops.setTransition(p, { ids: [v1[1].id], edge: 'in', transition: { type: 'dissolve', duration: 20 } });
    p = ops.setTransition(p, { ids: [v1[2].id], edge: 'in', transition: { type: 'push', duration: 16, dir: 'up' } });
    return p;
  }, ids[1]);
  const report = [];
  for (const frame of [0, 22, 26, 31, 40, 62, 66, 85, 92, 100, 148, 152, 158, 190]) {
    const d = await twins(frame);
    report.push(`${frame}:${d.worst}`);
    assert.ok(d.share < 0.002, `frame ${frame}: ${(d.share * 100).toFixed(3)}% of the picture differs by more than 3 (worst ${d.worst})`);
    assert.ok(d.worst <= 24, `frame ${frame}: the worst difference is ${d.worst}`);
  }
  console.log(`# largest difference between the two drawings, frame:levels of 255: ${report.join(' ')}`);
  // and the picture is really made of those parts
  const shot = await s.exact(40, { points: [[20, 340]] });
  near(shot.points[0], filmColour(40), 8, 'the film shows where nothing covers it');
  await s.run('undo');
  assert.equal((await clipsOf('v2')).length, 0);
});

test('the drawing without a graphics card shows the same frames', { skip }, async () => {
  for (const f of [3, 77, 120, 180]) {
    const shot = await s.exact(f, { backend: 'cpu' });
    const n = f < 90 ? f : f < 150 ? f - 90 : f - 150;
    assert.equal(shot.number, n, `frame ${f}`);
  }
});

test('the sound sits where the picture is: beeps at the start of every second of each film', { skip }, async () => {
  // films: 3 s, 2 s, 1.5 s; each beeps for a tenth of a second from each of its own whole seconds
  const starts = [0, 1, 2, 3, 4, 5, 6];                       // seconds of the timeline where a beep begins
  const { left, right } = await mix(0, 48000 * 6.5);
  assert.equal(left.length, 48000 * 6.5);
  for (const sec of starts) {
    const a = sec * 48000;
    assert.ok(rms(left, a + 480, a + 4320) > 0.3, `a beep at ${sec} s`);
    assert.ok(rms(left, a + 9600, a + 40000 > left.length ? left.length : a + 40000) < 0.01, `quiet after the beep at ${sec} s`);
  }
  // the first beep starts within a sample of where it should and lasts a tenth of a second
  const first = left.findIndex((v) => Math.abs(v) > 0.05), last = left.slice(0, 48000).findLastIndex((v) => Math.abs(v) > 0.05);
  assert.ok(first <= 2, `the first beep starts at sample ${first}`);
  assert.ok(Math.abs(last - 4799) <= 2, `the first beep ends at sample ${last}`);
  // the second film starts at 3 s: its first beep starts exactly there
  const at3 = left.slice(3 * 48000 - 100, 3 * 48000 + 100).findIndex((v) => Math.abs(v) > 0.05) - 100;
  assert.ok(Math.abs(at3) <= 2, `the beep of the second film starts ${at3} samples from 3 s`);
  // the films have the beep on the left only in their even seconds
  assert.ok(rms(right, 480, 4320) < 0.01 && rms(right, 48000 + 480, 48000 + 4320) > 0.3);
});

test('sound asked for out of order is as right as sound asked for in order', { skip }, async () => {
  // the first film's sound, read from its start in order
  const whole = await mix(0, 48000 * 3);
  // a film with the same sound that has not been read yet, put at the end of the timeline
  const end = await s.state(() => Math.max(...window.insysApp.app.project.tracks.flatMap((t) => t.clips.map((c) => c.start + c.duration))));
  const [id] = (await s.importFiles([await s.film('four.mp4', { n: 90, hueStep: 7 })])).slice(-1);
  await s.run('bin-select', id); await s.run('append');
  const offset = end * 1600;
  // a jump into the middle, then back to the start, then about (scrubbing does this all the time)
  for (const [from, to] of [[100800, 105600], [52800, 57600], [0, 4800], [96000, 100800], [48000, 52800], [139200, 144000], [4800, 48000]]) {
    const got = (await mix(offset + from, offset + to)).left;
    let worst = 0;
    for (let i = 0; i < got.length; i++) worst = Math.max(worst, Math.abs(got[i] - whole.left[from + i]));
    assert.ok(worst < 1e-4, `the sound from sample ${from} differs from the same stretch read in order by ${worst}`);
  }
  await s.run('undo'); await s.run('undo');
  assert.equal(await s.state(() => window.insysApp.app.project.media.length), 3);
});

test('level, balance, fades and silence change the sound as they say', { skip }, async () => {
  const [a] = await clipsOf('a1');
  // the beep in second 1 of the film, which is on both sides
  const beep = async () => { const m = await mix(48000 + 480, 48000 + 4320); return [rms(m.left, 0, m.left.length), rms(m.right, 0, m.right.length)]; };
  const [base] = await beep();
  await edit((p, ops, id) => ops.setClips(p, { ids: [id], patch: { gainDb: -6 } }), a.id);
  assert.ok(Math.abs((await beep())[0] / base - 10 ** (-6 / 20)) < 0.01, '6 dB down is about half');
  await edit((p, ops, id) => ops.setClips(p, { ids: [id], patch: { gainDb: 0, pan: 100 } }), a.id);
  const [l, r] = await beep();
  assert.ok(l < 0.005 && r > 0.2, `all the way right: left ${l.toFixed(3)}, right ${r.toFixed(3)}`);
  await edit((p, ops, id) => ops.setClips(p, { ids: [id], patch: { pan: 0, fadeIn: 30 } }), a.id);
  const faded = await mix(0, 4800);
  assert.ok(rms(faded.left, 0, 1200) < rms(faded.left, 3600, 4800) * 0.5, 'a fade in starts quiet');
  await edit((p, ops, id) => ops.setClips(p, { ids: [id], patch: { fadeIn: 0, muted: true } }), a.id);
  assert.ok((await beep())[0] < 1e-6, 'a silenced clip is silent');
  for (let i = 0; i < 4; i++) await s.run('undo');
  assert.ok(Math.abs((await beep())[0] - base) < 1e-6);
});

test('a proxy is made beside the settings, plays in place of the film, and never reaches an export', { skip }, async () => {
  const ok = await s.state((id) => window.insysApp.files.makeProxy(id), ids[0]);
  assert.equal(ok, true);
  const dir = path.join(s.data, 'proxies');
  const made = fs.readdirSync(dir).filter((f) => f.endsWith('.mp4'));
  assert.equal(made.length, 1, `one proxy file in ${dir}`);
  assert.ok(fs.statSync(path.join(dir, made[0])).size > 5000);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.endsWith('.mp4')), [], 'no half-written file is left behind');
  // playing with proxies shows the same frames
  await s.state(() => window.insysApp.files.setProxies(true));
  await s.run('seek', 33);
  await page.waitForSelector('#timelineCanvas[data-frame="33"]', { timeout: 20000 });
  assert.ok((await s.state(() => window.insysApp.engine.call('stats'))).proxyReaders >= 1, 'the viewer reads the proxy');
  const shown = await s.state(() => { const c = document.getElementById('timelineCanvas'); const ctx = c.getContext('2d'); const k = c.width / 640; let n = 0; for (let b = 0; b < 16; b++) { const d = ctx.getImageData(Math.round((16 + b * 24 + 12) * k), Math.round(28 * k), 1, 1).data; if (d[0] + d[1] + d[2] > 380) n |= 1 << b; } return n; });
  assert.equal(shown, 33, 'the viewer shows frame 33 from the proxy');
  // an exact frame (what an export draws) still comes from the original file
  assert.equal((await s.exact(33)).number, 33);
  await s.state(() => window.insysApp.files.setProxies(false));
});

test('a film marked BT.709 shows the colours it holds, whichever decoder reads it', { skip }, async () => {
  // Export marks its films BT.709, as cameras and phones do. A Mac's own decoder hands such frames over
  // with a bent brightness curve (frame 10, stored as 162,122,40, came back as 172,133,45); the engine
  // undoes that marking before it turns a frame to RGB. H.264 is read by a Mac's own decoder where it
  // has one, HEVC by nothing else anywhere, so HEVC joins in wherever a computer can write and read it.
  const kinds = [['avc', 'marked.mp4']];
  if (about.abilities.encodeVideo.hevc && about.abilities.decode.hevc) kinds.push(['hevc', 'marked-hevc.mp4']);
  const files = [];
  for (const [codec, name] of kinds) files.push(await s.film(name, { n: 30, codec, marked: true, sound: false }));
  // for the notes: what each way of decoding gives on this computer, for these films and the three above
  const all = [...files, path.join(s.dir, 'one.mp4'), path.join(s.dir, 'two.webm'), path.join(s.dir, 'three.mp4')];
  const rows = await s.state(decodersInPage, { films: all.map((f) => ({ name: path.basename(f), b64: fs.readFileSync(f).toString('base64') })) });
  for (const row of rows) console.log(`# decoding ${row}`);
  // in the app: every frame is the frame asked for, in the colour it was given
  const have = (await s.state(() => window.insysApp.app.project.media.length));
  const now = await s.importFiles(files);
  for (const [i, [codec]] of kinds.entries()) {
    await s.run('bin-select', now[have + i]); await s.run('append');
    const clip = (await clipsOf('v1')).pop();
    assert.equal(clip.duration, 30, `the ${codec} film is 30 frames long`);
    for (const n of [0, 7, 10, 15, 29]) {
      const shot = await s.exact(clip.start + n);
      assert.equal(shot.number, n, `${codec}: frame ${n}`);
      near(shot.centre, filmColour(n), 8, `${codec}: the colour of frame ${n}`);
      const plainly = await s.exact(clip.start + n, { backend: 'cpu' });
      near(plainly.centre, filmColour(n), 8, `${codec}: the colour of frame ${n}, drawn without the graphics card`);
    }
  }
});

test('nothing went wrong along the way', { skip }, async () => {
  const stats = await s.state(() => window.insysApp.engine.call('stats'));
  assert.equal(stats.lost, false);
  assert.deepEqual(s.problems, []);
});
