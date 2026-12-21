// The loudspeaker end of playback (app/js/engine/sound-worklet.js), run here without a sound card.
// The window tells it when a run of playing starts; the engine sends it the sound. The two messages
// travel by different paths and can arrive in either order. On a Mac the sound once came first and
// was thrown away: the first tenth of a second was lost and the rest played early. Whatever the
// order, every sample must be played once, in place, and the count of samples heard must be true.
import { test } from 'node:test';
import assert from 'node:assert/strict';

let Player = null;
const posted = [];
globalThis.currentTime = 0;
globalThis.sampleRate = 48000;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = { onmessage: null, postMessage: (m) => posted.push(m) }; } };
globalThis.registerProcessor = (_name, cls) => { Player = cls; };
await import('../app/js/engine/sound-worklet.js');

/** A player with an engine port, as the window sets one up. */
function player() {
  const p = new Player();
  const engine = { onmessage: null, postMessage() {} };
  p.port.onmessage({ data: { type: 'engine', port: engine } });
  return { p, start: (run, at) => p.port.onmessage({ data: { type: 'start', run, at } }), stop: () => p.port.onmessage({ data: { type: 'stop' } }), chunk: (run, at, n = 480) => engine.onmessage({ data: { type: 'chunk', run, at, left: Float32Array.from({ length: n }, (_v, i) => at + i + 1), right: Float32Array.from({ length: n }, (_v, i) => -(at + i + 1)) } }) };
}
/** Run the loudspeaker for some blocks of 128 samples; returns what came out of the left side. */
function play(p, blocks) {
  const all = [];
  for (let b = 0; b < blocks; b++) { const out = [[new Float32Array(128), new Float32Array(128)]]; p.process([], out); all.push(...out[0][0]); }
  return all;
}
// each sample of the test sound is its own place on the timeline plus one, so what plays says where it is from
const inPlace = (heard, from) => heard.every((v, i) => v === from + i + 1);

test('sound that arrives after "start" plays from its first sample', () => {
  const { p, start, chunk } = player();
  start(1, 0);
  chunk(1, 0); chunk(1, 480);
  const heard = play(p, 7).slice(0, 896);
  assert.ok(inPlace(heard, 0));
  assert.equal(p.at, 896);
});

test('sound that arrives before "start" is kept and plays from its first sample', () => {
  const { p, start, chunk } = player();
  chunk(1, 0); chunk(1, 480);            // the engine was quicker than the window's message
  assert.deepEqual(play(p, 1).slice(0, 4), [0, 0, 0, 0], 'nothing plays before the run has started');
  start(1, 0);
  chunk(1, 960);
  const heard = play(p, 11);
  assert.ok(inPlace(heard.slice(0, 1408), 0), 'every sample, once, in order');
  assert.equal(p.at, 1408);
});

test('sound of a run that was stopped is never played in the next one', () => {
  const { p, start, stop, chunk } = player();
  start(1, 0); chunk(1, 0);
  play(p, 1);
  stop();
  chunk(1, 480);                         // still on its way when playing stopped
  chunk(3, 48000);                       // the next run's first sound, ahead of its "start"
  start(3, 48000);
  const heard = play(p, 3);
  assert.ok(inPlace(heard, 48000), 'the new run plays its own sound from its own place');
  assert.equal(p.at, 48000 + 384);
});

test('the count of samples heard follows what is played, and stands still when there is nothing to play', () => {
  const { p, start, chunk } = player();
  start(2, 9600);
  play(p, 3);
  assert.equal(p.at, 9600, 'no sound yet: the count has not moved');
  chunk(2, 9600, 200);
  play(p, 1);
  assert.equal(p.at, 9728);
  play(p, 2);
  assert.equal(p.at, 9800, 'the count stops where the sound ran out');
  const last = posted.filter((m) => m.type === 'heard').pop();
  assert.equal(last.at, 9800);
  assert.equal(last.starved, true);
});
