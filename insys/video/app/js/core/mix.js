// Sound mixing in plain JavaScript: the segments of a sound plan (see plan.js) added into two
// channels. The engine uses these functions for playback and for export alike.
import { rampGain } from './plan.js';
import { SAMPLE_RATE } from './time.js';

/** The stretch of a segment's source, in seconds, that timeline samples from..to need. */
export function sourceWindow(seg, from, to) {
  const a = seg.sourceAt + ((Math.max(from, seg.from) - seg.from) / SAMPLE_RATE) * seg.rate;
  const b = seg.sourceAt + ((Math.min(to, seg.to) - seg.from) / SAMPLE_RATE) * seg.rate;
  return [Math.max(0, a), Math.min(seg.sourceEnd, b)];
}

/**
 * Add one segment into outL and outR, which start at timeline sample `base`.
 * `source` holds a stretch of the segment's sound: { sampleRate, start, left, right }, where `start`
 * is the index, in source samples, of the first sample held, and `usable` (when given) how many of
 * the samples held this block answers for; a block may hold one sample more, so that the last of
 * its own can be read in a straight line to the next. Anything outside what it holds, before
 * the start of the source or past its end is silence. The source is read between its samples in a
 * straight line, which also takes care of other sample rates and of speed changes.
 */
export function mixSegment(outL, outR, base, seg, source) {
  const first = Math.max(seg.from, base), last = Math.min(seg.to, base + outL.length);
  const { left, right, start, sampleRate } = source, n = left.length, usable = source.usable ?? n;
  const gl = seg.gain * (seg.pan > 0 ? 1 - seg.pan : 1), gr = seg.gain * (seg.pan < 0 ? 1 + seg.pan : 1);
  const step = seg.rate / SAMPLE_RATE;
  const plain = seg.ramps.length === 0;
  for (let s = first; s < last; s++) {
    const t = seg.sourceAt + (s - seg.from) * step;
    if (t < 0 || t >= seg.sourceEnd) continue;
    const pos = t * sampleRate - start, i = Math.floor(pos);
    if (i < 0 || i >= usable) continue;
    const f = pos - i, j = i + 1 < n ? i + 1 : i;
    const g = plain ? 1 : rampGain(seg.ramps, s);
    if (g === 0) continue;
    outL[s - base] += (left[i] + (left[j] - left[i]) * f) * gl * g;
    outR[s - base] += (right[i] + (right[j] - right[i]) * f) * gr * g;
  }
}

/** The loudest sample of a stretch, as a number from 0 up (1 is full scale). */
export function peak(samples) {
  let p = 0;
  for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > p) p = a; }
  return p;
}

/** Keep sound within full scale, so that a loud mix clips cleanly and does not wrap around. */
export function limit(samples) {
  for (let i = 0; i < samples.length; i++) { const x = samples[i]; if (x > 1) samples[i] = 1; else if (x < -1) samples[i] = -1; }
  return samples;
}

/**
 * Loudness bars for drawing a waveform: for every `bucket` samples, the loudest sample (0 to 1).
 * `into` is filled from index `at` on and the next free index is returned, so a long sound can be
 * measured in pieces as it is decoded.
 */
export function addPeaks(into, at, samples, bucket, carry) {
  let { count, max } = carry;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > max) max = a;
    if (++count === bucket) { if (at < into.length) into[at++] = Math.min(1, max); count = 0; max = 0; }
  }
  carry.count = count; carry.max = max;
  return at;
}
