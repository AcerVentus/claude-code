import test from 'node:test';
import assert from 'node:assert/strict';
import * as ops from '../app/js/core/ops.js';
import { planFrame, planAudio, planSource, rampGain, sourceSeconds } from '../app/js/core/plan.js';
import { renderPlan, shrinkBy, hexColor } from '../app/js/core/raster.js';
import { mixSegment, sourceWindow, peak, limit, addPeaks } from '../app/js/core/mix.js';
import { packProject, unpackProject } from '../app/js/core/project.js';
import { zipSync, strToU8 } from 'fflate';
import { sample, sound, clips } from './helpers-core.mjs';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);
const film = (p, at, extra = {}) => ops.addFromMedia(p, { mediaId: 'film', at, videoTrackId: 'v1', audioTrackId: 'a1', ...extra });

test('the plan shows the right moment of the right source, bottom track first', () => {
  let p = film(sample(), 30, { srcIn: 60, srcOut: 160 });
  p = ops.addFromMedia(p, { mediaId: 'still', at: 0, videoTrackId: 'v2' });
  assert.equal(planFrame(p, 200).layers.length, 0, 'nothing after the end');
  let plan = planFrame(p, 45);
  assert.deepEqual(plan.layers.map((l) => l.parts[0].mediaId), ['film', 'still']);
  near(plan.layers[0].parts[0].time, 75 / 30);
  assert.equal(plan.layers[1].parts[0].still, true);
  p = ops.setTrack(p, { id: 'v2', patch: { muted: true } });
  assert.equal(planFrame(p, 45).layers.length, 1, 'a hidden track is not drawn');
  const v = clips(p, 'v1')[0].id;
  p = ops.setSpeed(p, { ids: [v], speed: 200 });
  near(planFrame(p, 40).layers[0].parts[0].time, (60 + 20) / 30);
  p = ops.setClips(p, { ids: [v], patch: { enabled: false } });
  assert.equal(planFrame(p, 40).layers.length, 0, 'a clip that is switched off is not drawn');
});

test('a fade from nothing, a transition across a cut and a fade to nothing', () => {
  let p = ops.addFromMedia(sample(), { mediaId: 'mute', at: 0, videoTrackId: 'v1', srcIn: 30, srcOut: 90 });      // 0..60
  p = ops.addFromMedia(p, { mediaId: 'film', at: 60, videoTrackId: 'v1', audioTrackId: 'a1', srcIn: 100, srcOut: 160 }); // 60..120
  const [a, b] = clips(p, 'v1');
  p = ops.setTransition(p, { ids: [a.id], edge: 'in', transition: { type: 'dissolve', duration: 9 } });
  p = ops.setTransition(p, { ids: [b.id], edge: 'in', transition: { type: 'dissolve', duration: 20 } });
  p = sound(ops.setTransition(p, { ids: [b.id], edge: 'out', transition: { type: 'dip', duration: 10, color: '#ffffff' } }));
  // fading in over frames 0..8: never fully clear, never fully there
  near(planFrame(p, 0).layers[0].parts[0].opacity, 0.1);
  near(planFrame(p, 8).layers[0].parts[0].opacity, 0.9);
  assert.equal(planFrame(p, 9).layers[0].parts[0].opacity, 1);
  // across the cut: frames 50..69 show both, and the two always add up to one
  assert.equal(planFrame(p, 49).layers[0].parts.length, 1);
  for (let f = 50; f < 70; f++) {
    const parts = planFrame(p, f).layers[0].parts;
    assert.deepEqual(parts.map((x) => x.mediaId), ['mute', 'film'], `frame ${f}`);
    near(parts[0].opacity + parts[1].opacity, 1, 1e-12);
    near(parts[1].opacity, (f - 49) / 21, 1e-12);
  }
  // each side plays on through the transition, using source beyond its own cut
  near(planFrame(p, 65).layers[0].parts[0].time, (30 + 65) / 30);
  near(planFrame(p, 55).layers[0].parts[1].time, (100 - 5) / 30);
  assert.equal(planFrame(p, 70).layers[0].parts.length, 1);
  assert.equal(planFrame(p, 70).layers[0].parts[0].mediaId, 'film');
  // the dip at the end: the picture goes, then the colour comes
  const dip = planFrame(p, 112).layers[0].parts;
  assert.deepEqual(dip.map((x) => x.kind), ['media', 'solid']);
  const late = planFrame(p, 119).layers[0].parts;
  assert.deepEqual(late.map((x) => x.kind), ['solid']);
  assert.equal(late[0].color, '#ffffff');
});

test('a push moves both pictures by one frame width in all, a wipe names its side', () => {
  let p = ops.addFromMedia(sample(), { mediaId: 'mute', at: 0, videoTrackId: 'v1', srcOut: 60 });
  p = ops.addFromMedia(p, { mediaId: 'still', at: 60, videoTrackId: 'v1' });
  const b = clips(p, 'v1')[1].id;
  p = ops.setTransition(p, { ids: [b], edge: 'in', transition: { type: 'push', duration: 10, dir: 'left' } });
  let parts = planFrame(p, 60).layers[0].parts;
  near(parts[1].offX - parts[0].offX, 1920);
  assert.ok(parts[0].offX < 0 && parts[1].offX > 0);
  p = ops.setTransition(p, { ids: [b], edge: 'in', transition: { type: 'wipe', duration: 10, dir: 'down' } });
  parts = planFrame(p, 60).layers[0].parts;
  assert.deepEqual(parts.map((x) => [x.wipe.dir, x.wipe.keep]), [['down', 'old'], ['down', 'new']]);
});

test('a source is held on its last frame when a clip asks for more than there is', () => {
  let p = ops.addFromMedia(sample(), { mediaId: 'mute', at: 0, videoTrackId: 'v1' });
  const c = clips(p, 'v1')[0];
  near(sourceSeconds(p, c, 500), 119 / 30);
  near(sourceSeconds(p, c, -5), 0);
  const view = planSource(p.media[0], 1.5, { width: 640, height: 360 });
  assert.equal(view.layers[0].parts[0].time, 1.5);
});

test('the sound plan: where, how loud, and which fades', () => {
  let p = film(sample(), 30, { srcIn: 60, srcOut: 160 });           // frames 30..130, one second in
  const a = clips(p, 'a1')[0].id;
  p = sound(ops.setClips(p, { ids: [a], patch: { gainDb: -6, pan: -50, fadeIn: 15, fadeOut: 30 } }));
  const segs = planAudio(p, 0, 48000 * 10);
  assert.equal(segs.length, 1);
  const s = segs[0];
  assert.deepEqual([s.from, s.to], [48000, 208000]);
  near(s.sourceAt, 2);
  near(s.gain, 10 ** (-6 / 20));
  assert.equal(s.pan, -0.5);
  near(rampGain(s.ramps, 48000), 0);
  near(rampGain(s.ramps, 48000 + 12000), 0.5);
  near(rampGain(s.ramps, 100000), 1);
  near(rampGain(s.ramps, 208000 - 24000), 0.5);
  const part = planAudio(p, 96000, 100000)[0];
  assert.deepEqual([part.from, part.to], [96000, 100000]);
  near(part.sourceAt, 3, 1e-9);
  assert.equal(planAudio(ops.setTrack(p, { id: 'a1', patch: { muted: true } }), 0, 480000).length, 0);
  let q = ops.addFromMedia(p, { mediaId: 'song', at: 0, videoTrackId: 'v1', audioTrackId: 'a2' });
  q = ops.setTrack(q, { id: 'a2', patch: { solo: true } });
  assert.deepEqual(planAudio(q, 0, 480000).map((x) => x.mediaId), ['song'], 'solo silences the other tracks');
});

test('a crossfade keeps the loudness even and both sounds play through it', () => {
  let p = ops.addFromMedia(sample(), { mediaId: 'song', at: 0, audioTrackId: 'a1', srcIn: 30, srcOut: 90 });
  p = ops.addFromMedia(p, { mediaId: 'song', at: 60, audioTrackId: 'a1', srcIn: 300, srcOut: 360 });
  const b = clips(p, 'a1')[1].id;
  p = sound(ops.setTransition(p, { ids: [b], edge: 'in', transition: { type: 'crossfade', duration: 20 } }));
  const [one, two] = planAudio(p, 0, 48000 * 5);
  assert.deepEqual([one.to, two.from], [70 * 1600, 50 * 1600]);
  near(two.sourceAt, (300 - 10) / 30);
  for (const s of [50 * 1600, 55 * 1600 + 7, 60 * 1600, 69 * 1600]) {
    const g1 = rampGain(one.ramps, s), g2 = rampGain(two.ramps, s);
    near(g1 * g1 + g2 * g2, 1, 1e-9);
  }
});

test('mixing: a tone lands at the right samples at the right level on the right side', () => {
  const src = { sampleRate: 48000, start: 0, left: new Float32Array(48000).fill(0.5), right: new Float32Array(48000).fill(0.5) };
  const seg = { from: 1000, to: 3000, sourceAt: 0, rate: 1, gain: 0.5, pan: 1, ramps: [], sourceEnd: 1 };
  const L = new Float32Array(4000), R = new Float32Array(4000);
  mixSegment(L, R, 0, seg, src);
  assert.deepEqual([L[999], L[1000], R[999], R[1000], R[2999], R[3000]], [0, 0, 0, 0.25, 0.25, 0]);
  // a block that starts later sees the same sound
  const L2 = new Float32Array(500), R2 = new Float32Array(500);
  mixSegment(L2, R2, 2800, { ...seg, pan: 0 }, src);
  assert.deepEqual([L2[0], L2[199], L2[200]], [0.25, 0.25, 0]);
  // a ramp of the source is read between its samples at half and at double speed, and at another sample rate
  const ramp = { sampleRate: 24000, start: 0, left: Float32Array.from({ length: 24000 }, (_, i) => i / 24000), right: new Float32Array(24000) };
  const out = new Float32Array(100), mute = new Float32Array(100);
  mixSegment(out, mute, 0, { from: 0, to: 100, sourceAt: 0.25, rate: 2, gain: 1, pan: 0, ramps: [], sourceEnd: 1 }, ramp);
  near(out[0], 0.25, 1e-6); near(out[30], 0.25 + 60 / 48000, 1e-6);
  // sound that the block does not hold, or that lies past the end of the source, is silence
  const tail = new Float32Array(10);
  mixSegment(tail, new Float32Array(10), 0, { from: 0, to: 10, sourceAt: 0.99999, rate: 1, gain: 1, pan: 0, ramps: [], sourceEnd: 1 }, ramp);
  assert.ok(tail[0] > 0.9 && tail[5] === 0);
  assert.deepEqual(sourceWindow({ from: 100, to: 48100, sourceAt: 2, rate: 2, sourceEnd: 3.5 }, 0, 24100), [2, 3]);
  assert.deepEqual(sourceWindow({ from: 100, to: 48100, sourceAt: 2, rate: 2, sourceEnd: 3.5 }, 0, 96000), [2, 3.5]);
  near(peak(Float32Array.of(0.1, -0.7, 0.3)), 0.7, 1e-6);
  assert.deepEqual([...limit(Float32Array.of(2, -3, 0.5))], [1, -1, 0.5]);
  const bars = new Float32Array(3), carry = { count: 0, max: 0 };
  let at = addPeaks(bars, 0, Float32Array.of(0.1, -0.2, 0.3), 2, carry);
  at = addPeaks(bars, at, Float32Array.of(0.9, 0.5, 0.4), 2, carry);
  assert.equal(at, 3);
  near(bars[0], 0.2, 1e-6); near(bars[1], 0.9, 1e-6); near(bars[2], 0.5, 1e-6);
});

// ---- the reference picture ------------------------------------------------------------------------
const flat = (w, h, rgba) => { const data = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) data.set(rgba, i * 4); return { w, h, data }; };
const part = (extra = {}) => ({ kind: 'media', mediaId: 'm', x: 0, y: 0, scale: 1, rotation: 0, cropL: 0, cropT: 0, cropR: 0, cropB: 0, flipH: false, flipV: false, opacity: 1, offX: 0, offY: 0, wipe: null, ...extra });
const at = (out, w, x, y) => [...out.subarray((y * w + x) * 4, (y * w + x) * 4 + 3)];
const plan = (layers, w = 8, h = 8, background = '#000000') => ({ width: w, height: h, background, layers });

test('a picture the size of the frame comes out as it went in', () => {
  const src = { w: 8, h: 8, data: new Uint8ClampedArray(256) };
  for (let i = 0; i < 64; i++) src.data.set([i * 4, 255 - i * 4, (i * 37) % 256, 255], i * 4);
  const out = renderPlan(plan([{ blend: 'normal', parts: [part()] }]), 8, 8, () => src);
  assert.deepEqual([...out], [...src.data]);
});

test('opacity, the background colour and every blend mode follow their formulas', () => {
  const red = flat(8, 8, [255, 0, 0, 255]), grey = flat(8, 8, [128, 128, 128, 255]), blue = flat(8, 8, [51, 102, 204, 255]);
  let out = renderPlan(plan([{ blend: 'normal', parts: [part({ opacity: 0.5 })] }], 8, 8, '#0000ff'), 8, 8, () => red);
  assert.deepEqual(at(out, 8, 3, 3), [128, 0, 128]);
  const b = [128 / 255, 128 / 255, 128 / 255], s = [51 / 255, 102 / 255, 204 / 255];
  const want = {
    multiply: (x, y) => x * y, screen: (x, y) => x + y - x * y, overlay: (x, y) => (x <= 0.5 ? 2 * x * y : 1 - 2 * (1 - x) * (1 - y)),
    darken: Math.min, lighten: Math.max, add: (x, y) => Math.min(1, x + y), difference: (x, y) => Math.abs(x - y), normal: (x, y) => y,
  };
  for (const [mode, f] of Object.entries(want)) {
    out = renderPlan(plan([{ blend: 'normal', parts: [part({ mediaId: 'grey' })] }, { blend: mode, parts: [part({ mediaId: 'blue' })] }]), 8, 8, (p) => (p.mediaId === 'grey' ? grey : blue));
    assert.deepEqual(at(out, 8, 4, 4), b.map((x, i) => Math.round(f(x, s[i]) * 255)), mode);
    // at half opacity the result lies halfway between the picture under it and the blended one
    out = renderPlan(plan([{ blend: 'normal', parts: [part({ mediaId: 'grey' })] }, { blend: mode, parts: [part({ mediaId: 'blue', opacity: 0.5 })] }]), 8, 8, (p) => (p.mediaId === 'grey' ? grey : blue));
    at(out, 8, 4, 4).forEach((got, i) => near(got, (b[i] + (f(b[i], s[i]) - b[i]) * 0.5) * 255, 0.5 + 1e-6));
  }
});

test('placing: fit, scale, move, crop, flip and turn', () => {
  // a 4 by 2 picture, left half red and right half green, in an 8 by 8 frame: fitted to the width, centred
  const src = { w: 4, h: 2, data: new Uint8ClampedArray(32) };
  for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) src.data.set(x < 2 ? [255, 0, 0, 255] : [0, 255, 0, 255], (y * 4 + x) * 4);
  const draw = (extra) => renderPlan(plan([{ blend: 'normal', parts: [part(extra)] }]), 8, 8, () => src);
  let out = draw({});
  assert.deepEqual([at(out, 8, 1, 1), at(out, 8, 1, 3), at(out, 8, 6, 4), at(out, 8, 1, 6)], [[0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 0]]);
  out = draw({ scale: 0.5 });       // 4 by 2 in the middle
  assert.deepEqual([at(out, 8, 1, 3), at(out, 8, 2, 3), at(out, 8, 5, 4), at(out, 8, 6, 4)], [[0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 0]]);
  out = draw({ scale: 0.5, x: 2, y: -3 });
  assert.deepEqual([at(out, 8, 4, 0), at(out, 8, 7, 1), at(out, 8, 3, 0), at(out, 8, 4, 2)], [[255, 0, 0], [0, 255, 0], [0, 0, 0], [0, 0, 0]]);
  out = draw({ cropL: 0.5 });
  assert.deepEqual([at(out, 8, 1, 3), at(out, 8, 6, 4)], [[0, 0, 0], [0, 255, 0]]);
  out = draw({ flipH: true });
  assert.deepEqual([at(out, 8, 1, 3), at(out, 8, 6, 4)], [[0, 255, 0], [255, 0, 0]]);
  out = draw({ rotation: 90 });     // a quarter turn clockwise: the left of the picture is now at the top
  assert.deepEqual([at(out, 8, 3, 1), at(out, 8, 4, 6), at(out, 8, 1, 3)], [[255, 0, 0], [0, 255, 0], [0, 0, 0]]);
  out = draw({ rotation: 180 });
  assert.deepEqual([at(out, 8, 1, 3), at(out, 8, 6, 4)], [[0, 255, 0], [255, 0, 0]]);
  // footage stored on its side: a 2 by 4 picture, top half red and bottom half green, that needs a quarter
  // turn clockwise to stand upright. Upright it is 4 by 2 with green at the left (the bottom swings left).
  const side = { w: 2, h: 4, turn: 90, data: new Uint8ClampedArray(32) };
  for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) side.data.set(y < 2 ? [255, 0, 0, 255] : [0, 255, 0, 255], (y * 2 + x) * 4);
  out = renderPlan(plan([{ blend: 'normal', parts: [part()] }]), 8, 8, () => side);
  assert.deepEqual([at(out, 8, 1, 3), at(out, 8, 6, 4), at(out, 8, 1, 1)], [[0, 255, 0], [255, 0, 0], [0, 0, 0]]);
  out = renderPlan(plan([{ blend: 'normal', parts: [part()] }]), 8, 8, () => ({ ...side, turn: 270 }));
  assert.deepEqual([at(out, 8, 1, 3), at(out, 8, 6, 4)], [[255, 0, 0], [0, 255, 0]]);
});

test('a picture drawn small is averaged first, and a dissolve adds its two sides', () => {
  const check = { w: 16, h: 16, data: new Uint8ClampedArray(16 * 16 * 4) };
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) check.data.set((x + y) % 2 ? [255, 255, 255, 255] : [0, 0, 0, 255], (y * 16 + x) * 4);
  const small = shrinkBy(check, 4);
  assert.deepEqual([small.w, small.h, small.data[0], small.data[3]], [4, 4, 0.5, 1]);
  let out = renderPlan(plan([{ blend: 'normal', parts: [part()] }], 16, 16), 4, 4, () => check);
  assert.deepEqual(at(out, 4, 1, 2), [128, 128, 128], 'a fine pattern drawn at a quarter size is an even grey, not noise');
  const red = flat(8, 8, [255, 0, 0, 255]), blue = flat(8, 8, [0, 0, 255, 255]);
  out = renderPlan(plan([{ blend: 'normal', parts: [part({ mediaId: 'red', opacity: 0.25 }), part({ mediaId: 'blue', opacity: 0.75 })] }], 8, 8, '#00ff00'), 8, 8, (p) => (p.mediaId === 'red' ? red : blue));
  assert.deepEqual(at(out, 8, 2, 2), [64, 0, 191], 'the two sides add up to a full picture, so the background does not show through');
  out = renderPlan(plan([{ blend: 'normal', parts: [part({ mediaId: 'red', wipe: { dir: 'right', p: 0.5, keep: 'old' } }), part({ mediaId: 'blue', wipe: { dir: 'right', p: 0.5, keep: 'new' } })] }]), 8, 8, (p) => (p.mediaId === 'red' ? red : blue));
  assert.deepEqual([at(out, 8, 1, 4), at(out, 8, 6, 4)], [[0, 0, 255], [255, 0, 0]], 'a wipe to the right uncovers the new picture from the left');
  assert.deepEqual(hexColor('#102030').map((x) => Math.round(x * 255)), [16, 32, 48]);
});

// ---- the project file ------------------------------------------------------------------------------
test('a project file comes back as it was saved, with its small pictures', () => {
  let p = film(sample(), 0);
  p = ops.addTitle(p, { trackId: 'v2', at: 10, title: { text: 'Grüße ✓' } });
  p = ops.addMarker(p, { frame: 12, name: 'here' });
  const jpeg = Uint8Array.of(0xff, 0xd8, 1, 2, 3, 0xff, 0xd9);
  const bytes = packProject(p, new Map([['film', jpeg], ['gone', jpeg]]));
  assert.equal(String.fromCharCode(...bytes.subarray(0, 2)), 'PK');
  const { project, thumbs } = unpackProject(bytes);
  assert.deepEqual(project, p);
  assert.deepEqual([...thumbs.keys()], ['film']);
  assert.deepEqual([...thumbs.get('film')], [...jpeg]);
});

test('files that are not projects, or are damaged or too new, are refused in plain words', () => {
  assert.throws(() => unpackProject(Uint8Array.of(1, 2, 3, 4)), /not an InSys Video project/);
  assert.throws(() => unpackProject(zipSync({ 'other.txt': strToU8('hello') })), /not an InSys Video project/);
  assert.throws(() => unpackProject(zipSync({ 'project.json': strToU8('{broken') })), /damaged/);
  assert.throws(() => unpackProject(zipSync({ 'project.json': strToU8(JSON.stringify({ format: 'insys-video', version: 99 })) })), /newer version/);
  const p = film(sample(), 0);
  const broken = JSON.parse(JSON.stringify(p));
  broken.tracks[0].clips.push({ ...broken.tracks[0].clips[0], id: 'x' });       // two clips in the same place
  assert.throws(() => unpackProject(zipSync({ 'project.json': strToU8(JSON.stringify(broken)) })), /damaged/);
  // a file from before a setting existed still opens, with that setting at its default
  const old = JSON.parse(JSON.stringify(p));
  delete old.tracks[0].clips[0].blend; delete old.tracks[0].clips[0].flipH; delete old.markers;
  const back = unpackProject(zipSync({ 'project.json': strToU8(JSON.stringify(old)) })).project;
  assert.equal(back.tracks[0].clips[0].blend, 'normal');
  assert.deepEqual(back.markers, []);
});
