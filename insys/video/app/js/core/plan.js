// The frame plan: what the timeline shows and sounds like at one moment, as plain data.
// The preview and the export both draw from this plan, so what plays is what is exported.
//
// A picture plan is a list of layers from the bottom track up. Each layer has one or more parts
// (two during a transition) that are added together and then blended onto what lies under them.
// A sound plan is a list of segments: which stretch of which source is heard, and how loud.
import { clipEnd, mediaById, sourceFrames, ENDLESS } from './model.js';
import { framesToSeconds, frameToSample, SAMPLE_RATE } from './time.js';

const TWO_SIDED = new Set(['dissolve', 'dip', 'wipe', 'push', 'crossfade']);
const prevOf = (track, i) => (i > 0 ? track.clips[i - 1] : null);

/**
 * The stretch of the timeline over which a clip's opening transition runs, and whether it is shared
 * with the clip before it. A transition between two clips that touch sits across the cut, half on
 * each side. A clip with nothing before it fades in from nothing over its own first frames.
 */
export function openingWindow(track, index) {
  const clip = track.clips[index], t = clip.transIn;
  if (!t) return null;
  const prev = prevOf(track, index);
  if (prev && prev.enabled && clipEnd(prev) === clip.start && TWO_SIDED.has(t.type)) {
    const before = Math.min(Math.floor(t.duration / 2), prev.duration), after = Math.min(t.duration - Math.floor(t.duration / 2), clip.duration);
    return { from: clip.start - before, to: clip.start + after, shared: true, prev };
  }
  return { from: clip.start, to: clip.start + Math.min(t.duration, clip.duration), shared: false, prev: null };
}
/** The stretch over which a clip's closing transition runs. It applies only when no transition of the next clip takes over the cut. */
export function closingWindow(track, index) {
  const clip = track.clips[index], t = clip.transOut;
  if (!t) return null;
  const next = track.clips[index + 1];
  if (next && next.enabled && next.start === clipEnd(clip) && next.transIn && TWO_SIDED.has(next.transIn.type)) return null;
  return { from: clipEnd(clip) - Math.min(t.duration, clip.duration), to: clipEnd(clip) };
}
/** How far a transition has come at a frame: between 0 and 1, never either of them, so both sides always show. */
const progress = (frame, win) => (frame - win.from + 1) / (win.to - win.from + 1);

/** The moment of its source that a clip shows at a timeline frame, in seconds. Held at the ends of the source. */
export function sourceSeconds(project, clip, frame) {
  if (clip.type === 'image' || clip.type === 'title') return 0;
  const total = sourceFrames(project, clip);
  let at = clip.srcIn + ((frame - clip.start) * clip.speed) / 100;
  at = Math.max(0, total >= ENDLESS ? at : Math.min(at, total - 1));
  return framesToSeconds(at, project.settings.fps);
}

function partOf(project, clip, frame) {
  const part = {
    clipId: clip.id, x: clip.x, y: clip.y, scale: clip.scale / 100, rotation: clip.rotation,
    cropL: clip.cropL / 100, cropT: clip.cropT / 100, cropR: clip.cropR / 100, cropB: clip.cropB / 100,
    flipH: clip.flipH, flipV: clip.flipV, opacity: clip.opacity / 100, offX: 0, offY: 0, wipe: null,
  };
  if (clip.type === 'title') return { ...part, kind: 'title', title: clip.title };
  return { ...part, kind: 'media', mediaId: clip.mediaId, still: clip.type === 'image', time: sourceSeconds(project, clip, frame) };
}
const solid = (color, opacity) => ({ kind: 'solid', color, opacity, x: 0, y: 0, scale: 1, rotation: 0, cropL: 0, cropT: 0, cropR: 0, cropB: 0, flipH: false, flipV: false, offX: 0, offY: 0, wipe: null });
const AXIS = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };

/** The parts of one transition at progress p. `a` is the clip going out, `b` the one coming in; either may be missing. */
function transitionParts(project, t, p, a, b) {
  const { width, height } = project.settings;
  const parts = [];
  const [dx, dy] = AXIS[t.dir] || AXIS.left;
  if (t.type === 'dip') {
    // the old picture fades into the colour over the first half, the new one out of it over the second
    const color = t.color || '#000000';
    if (p < 0.5) { if (a) parts.push({ ...a, opacity: a.opacity * (1 - 2 * p) }); parts.push(solid(color, 2 * p)); }
    else { parts.push(solid(color, 2 - 2 * p)); if (b) parts.push({ ...b, opacity: b.opacity * (2 * p - 1) }); }
  } else if (t.type === 'wipe') {
    // the new picture is uncovered along the direction; the old one is covered by the same edge
    if (a) parts.push({ ...a, wipe: { dir: t.dir || 'left', p, keep: 'old' } });
    if (b) parts.push({ ...b, wipe: { dir: t.dir || 'left', p, keep: 'new' } });
  } else if (t.type === 'push') {
    // the new picture pushes the old one out in the direction named
    if (a) parts.push({ ...a, offX: a.offX + dx * p * width, offY: a.offY + dy * p * height });
    if (b) parts.push({ ...b, offX: b.offX - dx * (1 - p) * width, offY: b.offY - dy * (1 - p) * height });
  } else {
    if (a) parts.push({ ...a, opacity: a.opacity * (1 - p) });
    if (b) parts.push({ ...b, opacity: b.opacity * p });
  }
  return parts;
}

/** What one picture track shows at a frame: null, or { blend, parts }. */
function trackLayer(project, track, frame) {
  const clips = track.clips;
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    if (!clip.enabled) continue;
    const open = openingWindow(track, i);
    if (open && open.shared && frame >= open.from && frame < open.to) {
      const parts = transitionParts(project, clip.transIn, progress(frame, open), partOf(project, open.prev, frame), partOf(project, clip, frame));
      return parts.length ? { blend: clip.blend, parts } : null;
    }
    if (frame < clip.start) break;
    if (frame >= clipEnd(clip)) continue;
    // a shared transition of the next clip, checked on its turn, may still claim this frame
    const next = clips[i + 1];
    if (next && next.enabled) { const w = openingWindow(track, i + 1); if (w && w.shared && frame >= w.from) continue; }
    const part = partOf(project, clip, frame);
    if (open && !open.shared && frame < open.to) return { blend: clip.blend, parts: transitionParts(project, clip.transIn, progress(frame, open), null, part) };
    const close = closingWindow(track, i);
    if (close && frame >= close.from) return { blend: clip.blend, parts: transitionParts(project, clip.transOut, progress(frame, close), part, null) };
    return { blend: clip.blend, parts: [part] };
  }
  return null;
}

/** The picture at a frame: { width, height, background, layers } with the bottom layer first. */
export function planFrame(project, frame) {
  const { width, height, background } = project.settings;
  const layers = [];
  for (const track of project.tracks) {
    if (track.kind !== 'video' || track.muted) continue;
    const layer = trackLayer(project, track, frame);
    if (layer) layers.push({ blend: layer.blend, parts: layer.parts.filter((p) => p.opacity > 0) });
  }
  return { width, height, background, layers: layers.filter((l) => l.parts.length) };
}

/** A plan that shows one piece of media by itself, fitted to a frame: what the source viewer draws. */
export function planSource(media, seconds, { width, height, background = '#000000' }) {
  if (media.kind === 'audio') return { width, height, background, layers: [] };
  const part = { kind: 'media', mediaId: media.id, still: media.kind === 'image', time: seconds, x: 0, y: 0, scale: 1, rotation: 0, cropL: 0, cropT: 0, cropR: 0, cropB: 0, flipH: false, flipV: false, opacity: 1, offX: 0, offY: 0, wipe: null };
  return { width, height, background, layers: [{ blend: 'normal', parts: [part] }] };
}

// ---- sound --------------------------------------------------------------------------------------
const dbToGain = (db) => (db <= -60 ? 0 : 10 ** (db / 20));

/**
 * The sound between two samples of the timeline (48,000 a second): a list of segments.
 * Each segment says which source is heard from sample `from` to sample `to`, where in the source
 * that starts (seconds) and how fast it runs, its level, its pan, and the ramps of its fades.
 */
export function planAudio(project, fromSample, toSample) {
  const fps = project.settings.fps, sr = SAMPLE_RATE;
  const anySolo = project.tracks.some((t) => t.kind === 'audio' && t.solo);
  const out = [];
  for (const track of project.tracks) {
    if (track.kind !== 'audio' || track.muted || (anySolo && !track.solo)) continue;
    for (let i = 0; i < track.clips.length; i++) {
      const clip = track.clips[i];
      if (!clip.enabled || clip.muted) continue;
      const media = mediaById(project, clip.mediaId);
      if (!media) continue;
      let first = clip.start, last = clipEnd(clip);
      const ramps = [];
      // a crossfade with the clip before: this clip is heard from the start of the shared stretch
      const open = openingWindow(track, i);
      if (open) { if (open.shared) first = open.from; ramps.push({ from: frameToSample(open.from, fps), to: frameToSample(open.to, fps), shape: open.shared ? 'power-in' : 'in' }); }
      // a crossfade into the clip after: this clip is heard until the end of the shared stretch
      const next = track.clips[i + 1];
      const nextOpen = next && next.enabled && !next.muted ? openingWindow(track, i + 1) : null;
      if (nextOpen && nextOpen.shared) { last = nextOpen.to; ramps.push({ from: frameToSample(nextOpen.from, fps), to: frameToSample(nextOpen.to, fps), shape: 'power-out' }); } else {
        const close = closingWindow(track, i);
        if (close) ramps.push({ from: frameToSample(close.from, fps), to: frameToSample(close.to, fps), shape: 'out' });
      }
      if (clip.fadeIn > 0) ramps.push({ from: frameToSample(clip.start, fps), to: frameToSample(clip.start + clip.fadeIn, fps), shape: 'in' });
      if (clip.fadeOut > 0) ramps.push({ from: frameToSample(clipEnd(clip) - clip.fadeOut, fps), to: frameToSample(clipEnd(clip), fps), shape: 'out' });
      const from = Math.max(fromSample, frameToSample(first, fps)), to = Math.min(toSample, frameToSample(last, fps));
      if (to <= from) continue;
      const rate = clip.speed / 100;
      // source seconds at sample `from`: the clip's in-point plus the time since the clip's own start, at its speed
      const sourceAt = framesToSeconds(clip.srcIn, fps) + ((from - frameToSample(clip.start, fps)) / sr) * rate;
      out.push({ clipId: clip.id, mediaId: clip.mediaId, from, to, sourceAt, rate, gain: dbToGain(clip.gainDb + track.gainDb), pan: clip.pan / 100, ramps, sourceEnd: media.duration > 0 ? media.duration : Infinity });
    }
  }
  return out;
}

/** The level a segment's fades give at one sample: every ramp that covers it multiplies in. */
export function rampGain(ramps, sample) {
  let g = 1;
  for (const r of ramps) {
    if (r.shape === 'in' || r.shape === 'power-in') { if (sample < r.from) return 0; if (sample >= r.to) continue; }
    else { if (sample >= r.to) return 0; if (sample < r.from) continue; }
    const p = (sample - r.from) / (r.to - r.from);
    if (r.shape === 'in') g *= p;
    else if (r.shape === 'out') g *= 1 - p;
    else if (r.shape === 'power-in') g *= Math.sin((p * Math.PI) / 2);
    else g *= Math.cos((p * Math.PI) / 2);
  }
  return g;
}
