// The kinds of file people bring: films with frames stored out of order (B-frames) in MP4, MOV,
// MKV and MPEG-TS, sound in AAC, MP3, FLAC, Vorbis and WAV at another sample rate, still
// pictures, phone footage that is stored turned, and footage at a frame rate that is not the
// project's. Files this version cannot read must be refused in plain words, never half-read.
// The films made with ffmpeg are tested where ffmpeg is installed, or named in INSYS_FFMPEG
// (the workflow does that on Mac and Windows); elsewhere those tests are skipped and say so.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch, skip, filmColour } from './helpers-app.mjs';

let s, page, one;
const FFMPEG = process.env.INSYS_FFMPEG || 'ffmpeg';   // the workflow names the program on Mac and Windows
const ffmpeg = spawnSync(FFMPEG, ['-version']).status === 0;
const noFfmpeg = skip || (ffmpeg ? false : 'ffmpeg is not installed here');
const ff = (...args) => { const r = spawnSync(FFMPEG, ['-v', 'error', '-y', ...args]); assert.equal(r.status, 0, `ffmpeg ${args.join(' ')}: ${r.stderr}`); };
const fresh = async () => { await s.state(() => { window.insysApp.app.history.markSaved(); }); await s.run('new'); };
/** A new project holding one file, on the timeline from frame 0. Returns the media as the project keeps it. */
async function alone(file) {
  await fresh();
  const [id] = await s.importFiles([file]);
  await s.run('bin-select', id);
  await s.run('append');
  return s.state(() => ({ media: window.insysApp.app.project.media[0], settings: window.insysApp.app.project.settings, tracks: window.insysApp.app.project.tracks.map((t) => t.clips.map((c) => [c.type, c.start, c.duration])) }));
}
const mix = (from, to) => s.state(async ({ from, to }) => { const r = await window.insysApp.engine.call('mix', { from, to }); return { left: Array.from(r.left), right: Array.from(r.right) }; }, { from, to });
/** Where the beep that should start at `second` really starts, in samples after that second. */
const onset = (list, second) => { const a = second * 48000; for (let i = Math.max(0, a - 4800); i < a + 4800; i++) if (Math.abs(list[i]) > 0.05) return i - a; return null; };
const rms = (list, from, to) => { let t = 0; for (let i = from; i < to; i++) t += list[i] * list[i]; return Math.sqrt(t / (to - from)); };
const dialogText = () => page.textContent('#dialogs .dlg');

before(async () => {
  if (skip) return;
  s = await launch();
  page = s.page;
  one = await s.film('one.mp4', { n: 90 });
});
after(async () => { if (s) await s.quit(); });

for (const [name, args] of [
  ['bframes.mp4', ['-c:v', 'libx264', '-preset', 'veryfast', '-bf', '3', '-g', '45', '-pix_fmt', 'yuv420p', '-b:v', '3M', '-c:a', 'aac', '-b:a', '160k']],
  ['bframes.mov', null], ['bframes.mkv', null], ['bframes.ts', null],
]) {
  test(`a film with frames stored out of order shows the right frame every time: ${name}`, { skip: noFfmpeg }, async () => {
    const file = path.join(s.dir, name);
    if (args) ff('-i', one, ...args, file); else ff('-i', path.join(s.dir, 'bframes.mp4'), '-c', 'copy', file);
    const got = await alone(file);
    assert.equal(got.media.video.codec, 'avc');
    assert.equal(got.media.audio.codec, 'aac');
    assert.deepEqual([got.media.video.width, got.media.video.height], [640, 360]);
    assert.ok(Math.abs(got.media.video.fps - 30) < 0.05, `${got.media.video.fps} frames a second`);
    assert.deepEqual(got.tracks[0], [['video', 0, 90]], `the clip is 90 frames long (the file says ${got.media.duration} s)`);
    const order = [0, 1, 2, 3, 44, 45, 46, 89, 88, 87, 30, 31, 29, 60, 5, 61, 62, 63, 64, 12];
    const wrong = [];
    for (const f of order) { const shot = await s.exact(f); if (shot.number !== f) wrong.push([f, shot.number]); }
    assert.deepEqual(wrong, [], 'frames asked for against frames shown');
    // AAC starts a little late by nature; it must still be within a fiftieth of a second
    const { left } = await mix(0, 48000 * 3);
    for (const sec of [0, 1, 2]) { const at = onset(left, sec); assert.ok(at != null && Math.abs(at) < 960, `the beep at ${sec} s starts ${at} samples off`); }
  });
}

for (const [name, args, codec, limit] of [
  ['beeps.m4a', ['-vn', '-c:a', 'aac', '-b:a', '160k'], 'aac', 960],
  ['beeps.mp3', ['-vn', '-c:a', 'libmp3lame', '-b:a', '192k'], 'mp3', 1500],
  ['beeps.flac', ['-vn', '-c:a', 'flac'], 'flac', 2],
  ['beeps.ogg', ['-vn', '-c:a', 'libvorbis', '-b:a', '160k'], 'vorbis', 960],
  ['beeps-44k-mono.wav', ['-vn', '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le'], 'pcm-s16', 6],
]) {
  test(`a sound file goes on a sound track with its beeps in place: ${name}`, { skip: noFfmpeg }, async () => {
    const file = path.join(s.dir, name);
    ff('-i', one, ...args, file);
    const got = await alone(file);
    assert.equal(got.media.kind, 'audio');
    assert.equal(got.media.audio.codec, codec);
    assert.equal(got.tracks[0].length, 0, 'nothing on the picture tracks');
    const sound = got.tracks.find((t) => t.length && t[0][0] === 'audio');
    assert.ok(sound && Math.abs(sound[0][2] - 90) <= 2, `one sound clip of about 90 frames (${sound && sound[0][2]})`);
    const { left, right } = await mix(0, 48000 * 3 - 4800);
    const mono = got.media.audio.channels === 1;
    for (const sec of [0, 1, 2]) {
      const at = onset(left, sec);
      assert.ok(at != null && Math.abs(at) <= limit, `the beep at ${sec} s starts ${at} samples off (limit ${limit})`);
      // the film's beep is at half level; in even seconds it is on the left only, so a one-channel copy of it is at a quarter there
      const level = rms(left, sec * 48000 + limit + 480, sec * 48000 + 4320), want = mono && sec % 2 === 0 ? 0.1768 : 0.3536;
      assert.ok(Math.abs(level - want) < 0.03, `the beep at ${sec} s is at its level (${level.toFixed(3)}, expected ${want})`);
      assert.ok(rms(left, sec * 48000 + 9600, sec * 48000 + 40000) < 0.02, `quiet after the beep at ${sec} s`);
      if (mono) assert.ok(Math.abs(rms(right, sec * 48000 + 960, sec * 48000 + 4320) - level) < 0.01, 'one-channel sound plays on both sides alike');
    }
  });
}

test('surround sound is folded down to two channels: speech in the centre is heard on both sides', { skip: noFfmpeg }, async () => {
  // second 0: a tone in the centre only; 1: front left only; 2: the bass effects channel only; 3: back right only
  // (the channels are in the order front left, front right, centre, bass, back left, back right; a comma inside a filter needs a backslash before it)
  const tone = '0.5*sin(2*PI*1000*t)';
  const exprs = [`${tone}*between(t,1,1.999)`, '0', `${tone}*lt(t,0.999)`, '0.5*sin(2*PI*60*t)*between(t,2,2.999)', '0', `${tone}*gte(t,3)`].join('|').replaceAll(',', '\\,');
  for (const [name, codec, args] of [['surround.flac', 'flac', ['-c:a', 'flac']], ['surround.m4a', 'aac', ['-c:a', 'aac', '-b:a', '384k']]]) {
    const file = path.join(s.dir, name);
    ff('-f', 'lavfi', '-i', `aevalsrc=${exprs}:c=5.1:s=48000:d=4`, ...args, file);
    const got = await alone(file);
    assert.equal(got.media.audio.codec, codec);
    assert.equal(got.media.audio.channels, 6, name);
    const { left, right } = await mix(0, 48000 * 4 - 4800);
    const level = (side, sec) => rms(side, sec * 48000 + 9600, sec * 48000 + 38400);
    const full = 0.5 / Math.SQRT2, norm = 1 + Math.SQRT2;       // every channel is scaled by 1 / (1 + 0.707 + 0.707)
    const want = [[full * Math.SQRT1_2 / norm, full * Math.SQRT1_2 / norm], [full / norm, 0], [0, 0], [0, full * Math.SQRT1_2 / norm]];
    want.forEach(([l, r], sec) => {
      assert.ok(Math.abs(level(left, sec) - l) < 0.012, `${name}, second ${sec}, left: ${level(left, sec).toFixed(4)}, expected ${l.toFixed(4)}`);
      assert.ok(Math.abs(level(right, sec) - r) < 0.012, `${name}, second ${sec}, right: ${level(right, sec).toFixed(4)}, expected ${r.toFixed(4)}`);
    });
  }
});

test('films this computer cannot decode are refused in plain words', { skip: noFfmpeg }, async () => {
  const about = await s.state(() => window.insysApp.app.about);
  await fresh();
  const prores = path.join(s.dir, 'prores.mov');
  ff('-i', one, '-c:v', 'prores_ks', '-profile:v', '0', '-an', '-frames:v', '10', prores);
  await s.answerDialog('open', [prores]);
  s.run('import').catch(() => {});                       // it ends only when the message is closed
  await page.waitForSelector('#dialogs .dlg');
  assert.match(await dialogText(), /prores\.mov/);
  assert.match(await dialogText(), /cannot decode|not in a format/);
  await page.click('#dialogs .dlg button:text-is("OK")');
  assert.equal(await s.state(() => window.insysApp.app.project.media.length), 0, 'nothing half-read is left in the project');
  if (!about.abilities.decode.hevc) {
    const hevc = path.join(s.dir, 'hevc.mp4');
    ff('-i', one, '-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1', '-c:a', 'aac', hevc);
    await s.answerDialog('open', [hevc]);
    s.run('import').catch(() => {});
    await page.waitForSelector('#dialogs .dlg');
    assert.match(await dialogText(), /HEVC \(H\.265\), which this computer cannot decode/);
    await page.click('#dialogs .dlg button:text-is("OK")');
    // its sound can still be used
    assert.deepEqual(await s.state(() => window.insysApp.app.project.media.map((m) => m.kind)), ['audio']);
  }
  const text = path.join(s.dir, 'notes.mp4');
  fs.writeFileSync(text, 'this is not a film');
  await s.answerDialog('open', [text]);
  s.run('import').catch(() => {});
  await page.waitForSelector('#dialogs .dlg');
  assert.match(await dialogText(), /notes\.mp4.*not in a format InSys Video can read/);
  await page.click('#dialogs .dlg button:text-is("OK")');
});

test('a still picture becomes a five-second clip and keeps its shape', { skip }, async () => {
  const png = path.join(s.dir, 'card.png');
  const b64 = await s.state(async () => {
    const c = new OffscreenCanvas(400, 300), x = c.getContext('2d');
    x.fillStyle = '#1e64c8'; x.fillRect(0, 0, 400, 300);
    x.fillStyle = '#ffd200'; x.fillRect(0, 0, 200, 150);
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
    let str = ''; for (const b of bytes) str += String.fromCharCode(b);
    return btoa(str);
  });
  fs.writeFileSync(png, Buffer.from(b64, 'base64'));
  await fresh();
  await s.state(() => window.insysApp.edit('size', (p) => window.insysApp.ops.setSettings(p, { width: 640, height: 360, fps: { num: 30, den: 1 } })));
  const [id] = await s.importFiles([png]);
  await s.run('bin-select', id); await s.run('append');
  const got = await s.state(() => ({ media: window.insysApp.app.project.media[0], clips: window.insysApp.app.project.tracks.find((t) => t.id === 'v1').clips }));
  assert.equal(got.media.kind, 'image');
  assert.deepEqual([got.media.video.width, got.media.video.height], [400, 300]);
  assert.deepEqual([got.clips[0].type, got.clips[0].duration], ['image', 150]);
  // 4:3 in a 16:9 project: fitted to the height (480 wide), black at the sides
  const shot = await s.exact(75, { points: [[20, 250], [90, 250], [200, 60], [400, 250], [550, 250], [620, 250]] });
  const [side, edge, yellow, blue, edge2, side2] = shot.points.map((p) => p.slice(0, 3));
  assert.deepEqual(side, [0, 0, 0]); assert.deepEqual(side2, [0, 0, 0]);
  assert.deepEqual(yellow, [255, 210, 0]);
  assert.deepEqual(blue, [30, 100, 200]);
  assert.deepEqual(edge, [30, 100, 200], 'the picture starts at x = 80'); assert.deepEqual(edge2, [30, 100, 200]);
  // a still can be made as long as wanted
  await s.state((id) => window.insysApp.edit('long', (p) => window.insysApp.ops.trimClips(p, { ids: [id], edge: 'end', delta: 900 })), got.clips[0].id);
  assert.equal(await s.state(() => window.insysApp.app.project.tracks.find((t) => t.id === 'v1').clips[0].duration), 1050);
});

test('phone footage stored turned is shown upright', { skip }, async () => {
  const file = await s.film('turned.mp4', { n: 20, rotation: 90, sound: false });
  const got = await alone(file);
  assert.equal(got.media.video.rotation, 90);
  assert.deepEqual([got.media.video.width, got.media.video.height], [360, 640], 'its size is given as it is seen');
  assert.deepEqual([got.settings.width, got.settings.height], [360, 640], 'an empty project takes the upright shape');
  // the row of blocks at the top of the stored picture runs down the right side once it is upright
  const px = await s.state(() => window.insysApp.engine.call('exact', { frame: 13, width: 360, height: 640 }));
  let n = 0;
  for (let b = 0; b < 16; b++) { const x = 359 - 28, y = 16 + b * 24 + 12, i = (y * 360 + x) * 4; if (px[i] + px[i + 1] + px[i + 2] > 380) n |= 1 << b; }
  assert.equal(n, 13);
});

test('footage at another frame rate keeps its speed: each timeline frame shows the film frame of that moment', { skip }, async () => {
  const file = await s.film('film24.mp4', { n: 48, fps: 24 });
  await fresh();
  // settings chosen in the Project settings dialog are kept: the film does not change them to its own
  s.run('settings').catch(() => {});                    // it ends only when the dialog is closed
  await page.waitForSelector('#dialogs .dlg');
  await page.selectOption('#dialogs .dlg select[name="size"]', 'custom');
  await page.fill('#dialogs .dlg input[name="width"]', '640');
  await page.fill('#dialogs .dlg input[name="height"]', '360');
  await page.selectOption('#dialogs .dlg select[name="fps"]', { label: '30' });
  await page.click('#dialogs .dlg button:text-is("Apply")');
  assert.deepEqual(await s.state(() => { const x = window.insysApp.app.project.settings; return [x.width, x.height, x.fps.num, x.fps.den, x.chosen]; }), [640, 360, 30, 1, true]);
  const [id] = await s.importFiles([file]);
  await s.run('bin-select', id); await s.run('append');
  const clips = await s.state(() => window.insysApp.app.project.tracks.find((t) => t.id === 'v1').clips);
  assert.equal(clips[0].duration, 60, '2 seconds of film are 60 frames of a 30-a-second project');
  const wrong = [];
  for (const f of [0, 1, 2, 3, 4, 5, 10, 29, 30, 45, 59]) { const want = Math.floor((f * 24) / 30 + 1e-9); const shot = await s.exact(f); if (shot.number !== want) wrong.push([f, shot.number, want]); }
  assert.deepEqual(wrong, []);
  const { left } = await mix(0, 48000 * 2 - 4800);
  assert.ok(Math.abs(onset(left, 0)) <= 2 && Math.abs(onset(left, 1)) <= 2, 'the sound keeps its own time');
});

test('a 29.97 film sets a 29.97 project, frame for frame', { skip }, async () => {
  const file = await s.film('ntsc.mp4', { n: 60, fps: 30000 / 1001 });
  const got = await alone(file);
  assert.deepEqual(got.settings.fps, { num: 30000, den: 1001 });
  assert.deepEqual(got.tracks[0], [['video', 0, 60]]);
  const wrong = [];
  for (const f of [0, 1, 29, 30, 31, 58, 59]) { const shot = await s.exact(f); if (shot.number !== f) wrong.push([f, shot.number]); }
  assert.deepEqual(wrong, []);
  assert.equal(await s.state(() => { window.insysApp.run('seek', 59); return document.getElementById('timelineTime').textContent; }), '00:00:01;29', 'drop-frame timecode is written with a semicolon');
});

test('nothing went wrong along the way', { skip }, async () => {
  assert.deepEqual(s.problems.filter((p) => !/prores|notes\.mp4|hevc/i.test(p)), []);
  assert.ok(filmColour(0)[0] > 0);
});
