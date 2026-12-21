// Helpers for the tests of the core model (no window needed).
import { newProject, problems } from '../app/js/core/model.js';
import * as ops from '../app/js/core/ops.js';
import assert from 'node:assert/strict';

/** A project with three pieces of media: a 10 second film with sound, a 20 second sound and a still. */
export function sample({ fps = { num: 30, den: 1 } } = {}) {
  let p = newProject({ fps });
  p = ops.addMedia(p, { id: 'film', name: 'film.mp4', kind: 'video', duration: 10, video: { width: 1920, height: 1080, fps: 30 }, audio: { sampleRate: 48000, channels: 2 } });
  p = ops.addMedia(p, { id: 'song', name: 'song.wav', kind: 'audio', duration: 20, audio: { sampleRate: 44100, channels: 2 } });
  p = ops.addMedia(p, { id: 'still', name: 'still.png', kind: 'image', duration: 0, video: { width: 800, height: 600 } });
  p = ops.addMedia(p, { id: 'mute', name: 'mute.mp4', kind: 'video', duration: 4, video: { width: 1280, height: 720, fps: 30 }, audio: null });
  return p;
}
export const sound = (p, id) => { assert.deepEqual(problems(p), []); return p; };
export const clips = (p, trackId) => p.tracks.find((t) => t.id === trackId).clips;
export const spans = (p, trackId) => clips(p, trackId).map((c) => [c.start, c.start + c.duration]);
export const ids = (p, trackId) => clips(p, trackId).map((c) => c.id);
/** A small random number generator with a seed, so a failing run can be repeated. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
