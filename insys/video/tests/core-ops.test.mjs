import test from 'node:test';
import assert from 'node:assert/strict';
import { problems, EditError, findClip, timelineEnd, withLinked, clone } from '../app/js/core/model.js';
import * as ops from '../app/js/core/ops.js';
import { History } from '../app/js/core/history.js';
import { sample, sound, clips, spans, ids, rng } from './helpers-core.mjs';

const film = (p, at, extra = {}) => ops.addFromMedia(p, { mediaId: 'film', at, videoTrackId: 'v1', audioTrackId: 'a1', ...extra });

test('a film with sound lands as two linked clips, picture and sound', () => {
  const p = sound(film(sample(), 0));
  const [v] = clips(p, 'v1'), [a] = clips(p, 'a1');
  assert.deepEqual([v.type, v.start, v.duration, v.srcIn], ['video', 0, 300, 0]);
  assert.deepEqual([a.type, a.start, a.duration, a.srcIn], ['audio', 0, 300, 0]);
  assert.ok(v.linkId && v.linkId === a.linkId);
  assert.deepEqual(withLinked(p, [v.id]).sort(), [v.id, a.id].sort());
  assert.equal(timelineEnd(p), 300);
});

test('part of a source, a still, a sound and a silent film each land as they should', () => {
  let p = film(sample(), 10, { srcIn: 30, srcOut: 90 });
  assert.deepEqual([clips(p, 'v1')[0].start, clips(p, 'v1')[0].duration, clips(p, 'v1')[0].srcIn], [10, 60, 30]);
  p = ops.addFromMedia(p, { mediaId: 'still', at: 100, videoTrackId: 'v2', audioTrackId: 'a2' });
  assert.deepEqual([clips(p, 'v2')[0].type, clips(p, 'v2')[0].duration], ['image', 150]);
  assert.equal(clips(p, 'a2').length, 0, 'a still has no sound clip');
  p = ops.addFromMedia(p, { mediaId: 'song', at: 0, videoTrackId: 'v2', audioTrackId: 'a2' });
  assert.deepEqual([clips(p, 'a2')[0].type, clips(p, 'a2')[0].duration, clips(p, 'a2')[0].linkId], ['audio', 600, null]);
  p = ops.addFromMedia(p, { mediaId: 'mute', at: 400, videoTrackId: 'v1', audioTrackId: 'a1' });
  assert.equal(clips(p, 'v1')[1].linkId, null, 'a film without sound gives one clip');
  sound(p);
  assert.throws(() => ops.addFromMedia(p, { mediaId: 'song', at: 0, videoTrackId: 'v1' }), EditError);
});

test('overwrite replaces what was there; insert pushes everything later', () => {
  let p = film(sample(), 0);
  p = sound(ops.addFromMedia(p, { mediaId: 'mute', at: 100, videoTrackId: 'v1' }));       // overwrite 100..220 of the picture
  assert.deepEqual(spans(p, 'v1'), [[0, 100], [100, 220], [220, 300]]);
  assert.equal(clips(p, 'v1')[2].srcIn, 220, 'the piece after the new clip carries on where the film would be');
  assert.deepEqual(spans(p, 'a1'), [[0, 300]], 'the sound was not touched');
  let q = film(sample(), 0);
  q = sound(ops.addFromMedia(q, { mediaId: 'mute', at: 100, videoTrackId: 'v1', mode: 'insert' }));
  assert.deepEqual(spans(q, 'v1'), [[0, 100], [100, 220], [220, 420]]);
  assert.deepEqual(spans(q, 'a1'), [[0, 100], [220, 420]], 'the sound was cut and moved along with the picture');
  assert.equal(clips(q, 'v1')[2].srcIn, 100);
  assert.equal(clips(q, 'a1')[1].srcIn, 100);
  assert.equal(clips(q, 'v1')[2].linkId, clips(q, 'a1')[1].linkId, 'the right-hand pieces are linked to each other');
  assert.notEqual(clips(q, 'v1')[2].linkId, clips(q, 'v1')[0].linkId);
});

test('cutting a clip gives two that play on without a jump', () => {
  let p = film(sample(), 20);
  p = sound(ops.splitClips(p, { frame: 120 }));
  assert.deepEqual(spans(p, 'v1'), [[20, 120], [120, 320]]);
  assert.deepEqual(clips(p, 'v1').map((c) => c.srcIn), [0, 100]);
  assert.deepEqual(spans(p, 'a1'), [[20, 120], [120, 320]]);
  assert.throws(() => ops.splitClips(p, { frame: 120 }), EditError, 'nothing to cut on a cut');
  assert.throws(() => ops.splitClips(p, { frame: 5 }), EditError);
});

test('removing leaves a gap; ripple removing closes it on that track', () => {
  let p = film(sample(), 0);
  p = ops.splitClips(p, { frame: 100 });
  p = ops.splitClips(p, { frame: 200 });
  const middle = [clips(p, 'v1')[1].id, clips(p, 'a1')[1].id];
  const lifted = sound(ops.removeClips(p, { ids: middle }));
  assert.deepEqual(spans(lifted, 'v1'), [[0, 100], [200, 300]]);
  const closed = sound(ops.removeClips(p, { ids: middle, ripple: true }));
  assert.deepEqual(spans(closed, 'v1'), [[0, 100], [100, 200]]);
  assert.deepEqual(spans(closed, 'a1'), [[0, 100], [100, 200]]);
  assert.equal(clips(closed, 'v1')[1].srcIn, 200);
});

test('moving overwrites what it lands on and cannot go before the start', () => {
  let p = film(sample(), 0);
  p = ops.addFromMedia(p, { mediaId: 'mute', at: 400, videoTrackId: 'v1' });
  const mute = clips(p, 'v1')[1].id;
  let q = sound(ops.moveClips(p, { ids: [mute], delta: -300 }));
  assert.deepEqual(spans(q, 'v1'), [[0, 100], [100, 220], [220, 300]]);
  q = sound(ops.moveClips(p, { ids: [mute], delta: -9999 }));
  assert.equal(findClip(q, mute).clip.start, 0);
  q = sound(ops.moveClips(p, { ids: [mute], delta: 0, toTrack: { [mute]: 'v2' } }));
  assert.deepEqual(ids(q, 'v2'), [mute]);
  assert.throws(() => ops.moveClips(p, { ids: [mute], toTrack: { [mute]: 'a1' } }), EditError);
});

test('a plain trim stops at the source and at the neighbour; a ripple trim moves the rest along', () => {
  let p = film(sample(), 0, { srcIn: 60, srcOut: 240 });       // 180 frames, 60 of source on each side
  p = ops.addFromMedia(p, { mediaId: 'mute', at: 200, videoTrackId: 'v1' });
  const [a, b] = clips(p, 'v1');
  let q = sound(ops.trimClips(p, { ids: [a.id], edge: 'end', delta: 500 }));
  assert.equal(clips(q, 'v1')[0].duration, 200, 'the end stops at the next clip');
  q = sound(ops.trimClips(p, { ids: [a.id], edge: 'end', delta: 500, ripple: true }));
  assert.equal(clips(q, 'v1')[0].duration, 240, 'with ripple it stops where the source ends');
  assert.equal(clips(q, 'v1')[1].start, 260, 'and the next clip keeps its distance');
  q = sound(ops.trimClips(p, { ids: [a.id], edge: 'start', delta: -500, ripple: true }));
  assert.deepEqual([clips(q, 'v1')[0].start, clips(q, 'v1')[0].duration, clips(q, 'v1')[0].srcIn], [0, 240, 0]);
  q = sound(ops.trimClips(p, { ids: [a.id], edge: 'start', delta: 50 }));
  assert.deepEqual([clips(q, 'v1')[0].start, clips(q, 'v1')[0].duration, clips(q, 'v1')[0].srcIn], [50, 130, 110]);
  q = sound(ops.trimClips(p, { ids: [a.id], edge: 'start', delta: 9999 }));
  assert.equal(clips(q, 'v1')[0].duration, 1, 'a clip keeps at least one frame');
  q = sound(ops.trimClips(p, { ids: [b.id], edge: 'start', delta: -500 }));
  assert.equal(clips(q, 'v1')[1].start, 200, 'the silent film starts at its first frame and cannot be pulled out further');
});

test('roll, slip and slide keep the film the same length', () => {
  let p = film(sample(), 0, { srcIn: 30, srcOut: 150 });
  p = ops.addFromMedia(p, { mediaId: 'mute', at: 120, videoTrackId: 'v1', srcIn: 20, srcOut: 100 });
  p = ops.addFromMedia(p, { mediaId: 'still', at: 200, videoTrackId: 'v1' });
  const [a, b, c] = clips(p, 'v1');
  const end = timelineEnd(p);
  let q = sound(ops.rollEdit(p, { pairs: [{ leftId: a.id, rightId: b.id }], delta: 10 }));
  assert.deepEqual(spans(q, 'v1'), [[0, 130], [130, 200], [200, 350]]);
  assert.equal(clips(q, 'v1')[1].srcIn, 30);
  q = sound(ops.rollEdit(p, { pairs: [{ leftId: a.id, rightId: b.id }], delta: -500 }));
  assert.equal(clips(q, 'v1')[1].srcIn, 0, 'the roll stops where the right clip runs out of source');
  assert.deepEqual(spans(q, 'v1'), [[0, 100], [100, 200], [200, 350]]);
  q = sound(ops.slipClips(p, { ids: [b.id], delta: 15 }));
  assert.equal(clips(q, 'v1')[1].srcIn, 35);
  assert.deepEqual(spans(q, 'v1'), spans(p, 'v1'));
  q = sound(ops.slipClips(p, { ids: [b.id], delta: 999 }));
  assert.equal(clips(q, 'v1')[1].srcIn, 40, 'a slip stops at the end of the source (120 frames, 80 used)');
  q = sound(ops.slideClips(p, { ids: [b.id], delta: 12 }));
  assert.deepEqual(spans(q, 'v1'), [[0, 132], [132, 212], [212, 350]]);
  assert.equal(clips(q, 'v1')[1].srcIn, 20, 'the sliding clip shows the same part of its source');
  assert.equal(timelineEnd(q), end);
  q = sound(ops.slideClips(p, { ids: [b.id], delta: 999 }));
  assert.deepEqual(spans(q, 'v1'), [[0, 269], [269, 349], [349, 350]], 'a slide stops while the clip after keeps one frame');
  q = sound(ops.slideClips(p, { ids: [b.id], delta: -999 }));
  assert.deepEqual(spans(q, 'v1'), [[0, 1], [1, 81], [81, 350]], 'and the other way while the clip before keeps one');
  assert.throws(() => ops.rollEdit(p, { pairs: [{ leftId: a.id, rightId: c.id }], delta: 1 }), EditError);
});

test('speed keeps the same part of the source and changes the length', () => {
  let p = film(sample(), 0, { srcIn: 0, srcOut: 100 });
  const pair = [clips(p, 'v1')[0].id, clips(p, 'a1')[0].id];
  let q = sound(ops.setSpeed(p, { ids: pair, speed: 200 }));
  assert.equal(clips(q, 'v1')[0].duration, 50);
  assert.equal(clips(q, 'a1')[0].duration, 50);
  q = sound(ops.setSpeed(q, { ids: pair, speed: 50 }));
  assert.equal(clips(q, 'v1')[0].duration, 200);
  q = sound(ops.splitClips(q, { frame: 75 }));
  assert.equal(clips(q, 'v1')[1].srcIn, 37.5, 'half speed: 75 frames in is 37.5 frames of source');
  p = ops.addFromMedia(p, { mediaId: 'mute', at: 120, videoTrackId: 'v1' });
  q = sound(ops.setSpeed(p, { ids: [clips(p, 'v1')[0].id], speed: 50 }));
  assert.equal(clips(q, 'v1')[0].duration, 120, 'a slowed clip stops at the next clip');
  q = sound(ops.setSpeed(p, { ids: [clips(p, 'v1')[0].id], speed: 50, ripple: true }));
  assert.deepEqual(spans(q, 'v1'), [[0, 200], [220, 340]]);
  assert.throws(() => ops.setSpeed(p, { ids: pair, speed: 5 }), EditError);
});

test('settings of a clip are kept within their limits', () => {
  let p = film(sample(), 0);
  const v = clips(p, 'v1')[0].id, a = clips(p, 'a1')[0].id;
  p = sound(ops.setClips(p, { ids: [v], patch: { x: 120, y: -40, scale: 5000, rotation: 45, opacity: 150, blend: 'screen', cropL: 60, cropR: 60 } }));
  const c = clips(p, 'v1')[0];
  assert.deepEqual([c.x, c.y, c.scale, c.rotation, c.opacity, c.blend], [120, -40, 2000, 45, 100, 'screen']);
  assert.ok(c.cropL + c.cropR <= 95);
  p = sound(ops.setClips(p, { ids: [a], patch: { gainDb: -200, pan: 300, fadeIn: 400, fadeOut: 400, blend: 'nonsense' } }));
  const s = clips(p, 'a1')[0];
  assert.deepEqual([s.gainDb, s.pan, s.fadeIn, s.fadeOut, s.blend], [-60, 100, 300, 0, 'normal']);
});

test('transitions, titles, markers, tracks and links', () => {
  let p = film(sample(), 0);
  p = sound(ops.addTitle(p, { trackId: 'v2', at: 30, title: { text: 'Hello\nworld' } }));
  const t = clips(p, 'v2')[0];
  assert.deepEqual([t.type, t.name, t.duration, t.title.text], ['title', 'Hello', 150, 'Hello\nworld']);
  p = sound(ops.setTransition(p, { ids: [t.id], edge: 'in', transition: { type: 'wipe', duration: 20, dir: 'up' } }));
  assert.deepEqual(clips(p, 'v2')[0].transIn, { type: 'wipe', duration: 20, dir: 'up', color: '#000000' });
  p = sound(ops.setTransition(p, { ids: [clips(p, 'a1')[0].id], edge: 'out', transition: { type: 'wipe', duration: 9999 } }));
  assert.deepEqual(clips(p, 'a1')[0].transOut, { type: 'crossfade', duration: 300 });
  p = sound(ops.setTransition(p, { ids: [t.id], edge: 'in', transition: null }));
  assert.equal(clips(p, 'v2')[0].transIn, null);
  p = sound(ops.addMarker(p, { frame: 45, name: 'beat' }));
  assert.throws(() => ops.addMarker(p, { frame: 45 }), EditError);
  p = sound(ops.setMarker(p, { id: p.markers[0].id, patch: { frame: 60, name: 'drop' } }));
  assert.deepEqual([p.markers[0].frame, p.markers[0].name], [60, 'drop']);
  p = sound(ops.removeMarker(p, { id: p.markers[0].id }));
  p = sound(ops.addTrack(p, { kind: 'video' }));
  p = sound(ops.addTrack(p, { kind: 'audio' }));
  assert.deepEqual(p.tracks.map((x) => x.name), ['V1', 'V2', 'V3', 'A1', 'A2', 'A3']);
  p = sound(ops.setTrack(p, { id: 'v1', patch: { locked: true } }));
  assert.throws(() => ops.removeClips(p, { ids: [clips(p, 'v1')[0].id] }), EditError, 'a locked track is not edited');
  assert.throws(() => film(p, 400), EditError);
  p = sound(ops.setTrack(p, { id: 'v1', patch: { locked: false } }));
  p = sound(ops.unlinkClips(p, { ids: [clips(p, 'v1')[0].id] }));
  assert.equal(clips(p, 'v1')[0].linkId, null);
  p = sound(ops.linkClips(p, { ids: [clips(p, 'v1')[0].id, clips(p, 'a1')[0].id] }));
  assert.equal(clips(p, 'v1')[0].linkId, clips(p, 'a1')[0].linkId);
  p = sound(ops.removeTrack(p, { id: 'v2' }));
  p = sound(ops.removeTrack(p, { id: p.tracks[1].id }));
  assert.throws(() => ops.removeTrack(p, { id: 'v1' }), EditError, 'one picture track always stays');
});

test('copies are pasted with new ids and new links', () => {
  let p = film(sample(), 0, { srcOut: 60 });
  const copied = [{ clip: clips(p, 'v1')[0], trackId: 'v1' }, { clip: clips(p, 'a1')[0], trackId: 'a1' }];
  p = sound(ops.pasteClips(p, { clips: copied, at: 100 }));
  assert.deepEqual(spans(p, 'v1'), [[0, 60], [100, 160]]);
  const [v1, v2] = clips(p, 'v1'), [, a2] = clips(p, 'a1');
  assert.notEqual(v1.id, v2.id);
  assert.equal(v2.linkId, a2.linkId);
  assert.notEqual(v1.linkId, v2.linkId);
});

test('replacing media keeps the clip where it is', () => {
  let p = film(sample(), 0, { srcOut: 100 });
  const v = clips(p, 'v1')[0].id;
  let q = sound(ops.replaceMedia(p, { id: v, mediaId: 'mute', srcIn: 10 }));
  assert.deepEqual([clips(q, 'v1')[0].mediaId, clips(q, 'v1')[0].srcIn, clips(q, 'v1')[0].duration], ['mute', 10, 100]);
  assert.throws(() => ops.replaceMedia(p, { id: v, mediaId: 'mute', srcIn: 50 }), EditError, 'too short from there');
  assert.throws(() => ops.replaceMedia(p, { id: v, mediaId: 'song' }), EditError);
  q = sound(ops.replaceMedia(p, { id: v, mediaId: 'still' }));
  assert.equal(clips(q, 'v1')[0].type, 'image');
});

test('removing media takes its clips along', () => {
  let p = film(sample(), 0);
  p = ops.addFromMedia(p, { mediaId: 'still', at: 300, videoTrackId: 'v1' });
  p = sound(ops.removeMedia(p, { id: 'film' }));
  assert.deepEqual(clips(p, 'v1').map((c) => c.mediaId), ['still']);
  assert.equal(clips(p, 'a1').length, 0);
});

test('a new frame rate keeps every clip at the same moment', () => {
  let p = film(sample(), 30);                                // one second in, ten seconds long
  p = ops.splitClips(p, { frame: 105 });
  p = ops.addMarker(p, { frame: 60 });
  const q = sound(ops.setSettings(p, { fps: { num: 60, den: 1 } }));
  assert.deepEqual(spans(q, 'v1'), [[60, 210], [210, 660]]);
  assert.equal(clips(q, 'v1')[1].srcIn, 150);
  assert.equal(q.markers[0].frame, 120);
  const r = sound(ops.setSettings(p, { fps: { num: 24000, den: 1001 } }));
  assert.equal(clips(r, 'v1')[0].start, 24);
  assert.ok(Math.abs(timelineEnd(r) / (24000 / 1001) - 11) < 0.05, 'the film is still eleven seconds long');
  const s = sound(ops.setSettings(p, { width: 1280, height: 720, background: '#102030' }));
  assert.deepEqual([s.settings.width, s.settings.height, s.settings.background], [1280, 720, '#102030']);
  assert.throws(() => ops.setSettings(p, { width: 3 }), EditError);
});

test('an edit never changes the project it was given, and undo brings every state back', () => {
  const start = sample();
  const frozen = JSON.stringify(start);
  const h = new History(start);
  let p = film(start, 0);
  h.push(p, 'Add clip');
  p = ops.splitClips(p, { frame: 50 });
  h.push(p, 'Cut');
  const afterCut = JSON.stringify(p);
  p = ops.removeClips(p, { ids: [clips(p, 'v1')[0].id] });
  h.push(p, 'Delete');
  assert.equal(JSON.stringify(start), frozen);
  assert.equal(h.undoLabel, 'Delete');
  h.undo();
  assert.equal(JSON.stringify(h.current), afterCut);
  h.undo(); h.undo();
  assert.equal(JSON.stringify(h.current), frozen);
  assert.equal(h.canUndo, false);
  h.redo(); h.redo(); h.redo();
  assert.equal(JSON.stringify(h.current), JSON.stringify(p));
  assert.equal(h.dirty, true);
  h.markSaved();
  assert.equal(h.dirty, false);
  h.undo();
  assert.equal(h.dirty, true);
});

test('two thousand random edits never break a rule of the project', () => {
  for (const seed of [1, 2, 3, 4]) {
    const rand = rng(seed), pick = (list) => list[Math.floor(rand() * list.length)], int = (a, b) => a + Math.floor(rand() * (b - a + 1));
    let p = sample({ fps: seed % 2 ? { num: 30, den: 1 } : { num: 30000, den: 1001 } });
    let done = 0, refused = 0;
    for (let step = 0; step < 500; step++) {
      const all = p.tracks.flatMap((t) => t.clips), some = () => (all.length ? pick(all) : null);
      const vt = pick(p.tracks.filter((t) => t.kind === 'video')).id, at = pick(p.tracks.filter((t) => t.kind === 'audio')).id;
      const c = some(), c2 = some();
      const actions = [
        () => ops.addFromMedia(p, { mediaId: pick(['film', 'song', 'still', 'mute']), at: int(0, 900), videoTrackId: vt, audioTrackId: at, srcIn: int(0, 100), srcOut: int(101, 300), mode: pick(['overwrite', 'insert']) }),
        () => ops.addTitle(p, { trackId: vt, at: int(0, 900), duration: int(1, 200) }),
        () => ops.splitClips(p, { frame: int(0, 1000) }),
        () => c && ops.removeClips(p, { ids: withLinked(p, [c.id]), ripple: rand() < 0.5 }),
        () => c && ops.moveClips(p, { ids: withLinked(p, [c.id]), delta: int(-300, 300) }),
        () => c && ops.moveClips(p, { ids: [c.id], delta: int(-50, 50), toTrack: { [c.id]: pick(p.tracks).id } }),
        () => c && ops.trimClips(p, { ids: [c.id], edge: pick(['start', 'end']), delta: int(-200, 200), ripple: rand() < 0.5 }),
        () => c && c2 && ops.rollEdit(p, { pairs: [{ leftId: c.id, rightId: c2.id }], delta: int(-100, 100) }),
        () => c && ops.slipClips(p, { ids: [c.id], delta: int(-200, 200) }),
        () => c && ops.slideClips(p, { ids: [c.id], delta: int(-200, 200) }),
        () => c && ops.setSpeed(p, { ids: [c.id], speed: int(10, 1000), ripple: rand() < 0.5 }),
        () => c && ops.setClips(p, { ids: [c.id], patch: { fadeIn: int(0, 400), fadeOut: int(0, 400), scale: int(-10, 3000), cropL: int(0, 100), cropR: int(0, 100) } }),
        () => c && ops.setTransition(p, { ids: [c.id], edge: pick(['in', 'out']), transition: rand() < 0.2 ? null : { type: pick(['dissolve', 'dip', 'wipe', 'push']), duration: int(1, 400) } }),
        () => c && ops.replaceMedia(p, { id: c.id, mediaId: pick(['film', 'song', 'still', 'mute']), srcIn: int(0, 200) }),
        () => ops.setSettings(p, { fps: pick([{ num: 24, den: 1 }, { num: 25, den: 1 }, { num: 30000, den: 1001 }, { num: 60, den: 1 }]) }),
        () => ops.setTrack(p, { id: pick(p.tracks).id, patch: { locked: rand() < 0.2, muted: rand() < 0.3 } }),
        () => ops.addMarker(p, { frame: int(0, 500) }),
      ];
      const before = JSON.stringify(p);
      try {
        const next = pick(actions)();
        if (next) { assert.deepEqual(problems(next), []); assert.equal(JSON.stringify(p), before, 'the project given was left as it was'); p = next; done++; }
      } catch (err) {
        if (!(err instanceof EditError)) throw new Error(`seed ${seed}, step ${step}: ${err.stack}`);
        refused++;
      }
    }
    assert.ok(done > 250, `most edits went through (${done} done, ${refused} refused)`);
  }
});
