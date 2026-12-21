// The project: its settings, the media it refers to, the tracks and the clips on them.
// A project is plain data (it goes to disk as JSON), and nothing here touches the screen or a file.
import { secondsToFrameCount, round2 } from './time.js';

export const FORMAT = 'insys-video';
export const VERSION = 1;

export const BLEND_MODES = ['normal', 'add', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference'];
export const BLEND_LABELS = { normal: 'Normal', add: 'Add', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten', difference: 'Difference' };

/** The transitions a picture clip can have at its start or end. `dir` is for wipes and pushes, `color` for a dip. */
export const TRANSITIONS = [
  { type: 'dissolve', label: 'Cross dissolve' },
  { type: 'dip', label: 'Dip to colour' },
  { type: 'wipe', label: 'Wipe' },
  { type: 'push', label: 'Push' },
];
export const DIRECTIONS = ['left', 'right', 'up', 'down'];
/** Sound clips have one transition: a crossfade. */
export const AUDIO_TRANSITION = 'crossfade';

export const SIZES = [
  { label: '4K UHD', width: 3840, height: 2160 },
  { label: 'Full HD', width: 1920, height: 1080 },
  { label: 'HD', width: 1280, height: 720 },
  { label: 'Upright Full HD', width: 1080, height: 1920 },
  { label: 'Square', width: 1080, height: 1080 },
];

/** How long a still picture or a title is when it is first put on the timeline, in seconds. */
export const STILL_SECONDS = 5;

export class EditError extends Error {}

export const clone = (x) => (typeof structuredClone === 'function' ? structuredClone(x) : JSON.parse(JSON.stringify(x)));

export function newProject({ name = 'Untitled', width = 1920, height = 1080, fps = { num: 30, den: 1 } } = {}) {
  return {
    format: FORMAT, version: VERSION, name,
    settings: { width, height, fps: { num: fps.num, den: fps.den }, sampleRate: 48000, background: '#000000' },
    media: [],
    tracks: [
      { id: 'v1', kind: 'video', name: 'V1', locked: false, muted: false, solo: false, gainDb: 0, clips: [] },
      { id: 'v2', kind: 'video', name: 'V2', locked: false, muted: false, solo: false, gainDb: 0, clips: [] },
      { id: 'a1', kind: 'audio', name: 'A1', locked: false, muted: false, solo: false, gainDb: 0, clips: [] },
      { id: 'a2', kind: 'audio', name: 'A2', locked: false, muted: false, solo: false, gainDb: 0, clips: [] },
    ],
    markers: [],
    nextId: 1,
  };
}

/** A new id, taken from the project's own counter so that the same edits always give the same ids. */
export function newId(project, prefix) { return `${prefix}${project.nextId++}`; }

export const TITLE_DEFAULTS = {
  text: 'Title', font: 'Helvetica Neue, Helvetica, Arial, sans-serif', size: 96, weight: 700, italic: false,
  color: '#ffffff', align: 'center', outlineColor: '#000000', outlineWidth: 0, boxColor: '#000000', boxOpacity: 0, lineHeight: 1.2,
};

/** What every clip has, whatever it shows. */
export function baseClip() {
  return {
    id: '', type: 'video', mediaId: null, name: '', start: 0, duration: 1, srcIn: 0, speed: 100, enabled: true, linkId: null,
    x: 0, y: 0, scale: 100, rotation: 0, cropL: 0, cropT: 0, cropR: 0, cropB: 0, flipH: false, flipV: false, opacity: 100, blend: 'normal',
    transIn: null, transOut: null,
    gainDb: 0, pan: 0, fadeIn: 0, fadeOut: 0, muted: false,
    title: null,
  };
}

export const isPicture = (clip) => clip.type !== 'audio';
export const clipEnd = (clip) => clip.start + clip.duration;
export const trackKindOf = (clip) => (clip.type === 'audio' ? 'audio' : 'video');

export const mediaById = (project, id) => project.media.find((m) => m.id === id) || null;
export const trackById = (project, id) => project.tracks.find((t) => t.id === id) || null;
export const videoTracks = (project) => project.tracks.filter((t) => t.kind === 'video');
export const audioTracks = (project) => project.tracks.filter((t) => t.kind === 'audio');

/** Find a clip. Returns { clip, track, index } or null. */
export function findClip(project, id) {
  for (const track of project.tracks) {
    const index = track.clips.findIndex((c) => c.id === id);
    if (index >= 0) return { clip: track.clips[index], track, index };
  }
  return null;
}
export const allClips = (project) => project.tracks.flatMap((t) => t.clips);
/** The clips that go with these: every clip that shares a link with one of them (the given ones included). */
export function withLinked(project, ids) {
  const set = new Set(ids), links = new Set();
  for (const c of allClips(project)) if (set.has(c.id) && c.linkId) links.add(c.linkId);
  for (const c of allClips(project)) if (c.linkId && links.has(c.linkId)) set.add(c.id);
  return [...set];
}

/** The frame after the last clip: the length of the film. */
export function timelineEnd(project) {
  let end = 0;
  for (const t of project.tracks) if (t.clips.length) end = Math.max(end, clipEnd(t.clips[t.clips.length - 1]));
  return end;
}

/** How many project frames of source a piece of media holds (a very large number for stills and titles). */
export const ENDLESS = 1e12;
export function sourceFrames(project, clip) {
  if (clip.type === 'image' || clip.type === 'title') return ENDLESS;
  const media = mediaById(project, clip.mediaId);
  if (!media || !(media.duration > 0)) return ENDLESS; // missing media must not block editing
  return secondsToFrameCount(media.duration, project.settings.fps);
}
/** How much source a clip uses for a length on the timeline, at its speed. */
export const sourceSpan = (clip, frames = clip.duration) => round2((frames * clip.speed) / 100);
/** The clip on a track that covers a frame, or null. */
export function clipAt(track, frame) {
  // tracks hold their clips in order of start, without overlaps
  let lo = 0, hi = track.clips.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, c = track.clips[mid];
    if (frame < c.start) hi = mid - 1; else if (frame >= c.start + c.duration) lo = mid + 1; else return c;
  }
  return null;
}

/**
 * Everything that must hold for a project. Returns a list of problems, empty when all is well.
 * The tests call this after every edit; the app calls it before saving and when opening a file.
 */
export function problems(project) {
  const out = [];
  const say = (m) => out.push(m);
  if (!project || project.format !== FORMAT) return ['not an InSys Video project'];
  const s = project.settings || {};
  if (!(Number.isInteger(s.width) && s.width >= 16 && s.width <= 8192)) say('width out of range');
  if (!(Number.isInteger(s.height) && s.height >= 16 && s.height <= 8192)) say('height out of range');
  if (!s.fps || !(Number.isInteger(s.fps.num) && Number.isInteger(s.fps.den) && s.fps.num > 0 && s.fps.den > 0)) say('frame rate is not a fraction');
  const ids = new Set();
  const once = (id, what) => { if (!id || ids.has(id)) say(`${what} id "${id}" is missing or used twice`); ids.add(id); };
  if (!Array.isArray(project.media) || !Array.isArray(project.tracks) || !Array.isArray(project.markers)) return [...out, 'lists are missing'];
  const mediaIds = new Set();
  for (const m of project.media) { once(m.id, 'media'); mediaIds.add(m.id); if (!['video', 'audio', 'image'].includes(m.kind)) say(`media ${m.id} has no kind`); }
  for (const t of project.tracks) {
    once(t.id, 'track');
    if (t.kind !== 'video' && t.kind !== 'audio') say(`track ${t.id} has no kind`);
    let at = 0;
    for (const c of t.clips) {
      once(c.id, 'clip');
      if (!Number.isInteger(c.start) || !Number.isInteger(c.duration)) say(`clip ${c.id} is not on whole frames`);
      if (c.duration < 1) say(`clip ${c.id} has no length`);
      if (c.start < at) say(`clip ${c.id} overlaps the clip before it or is out of order`);
      at = c.start + c.duration;
      if (trackKindOf(c) !== t.kind) say(`clip ${c.id} is on the wrong kind of track`);
      if (!(c.speed >= 1 && c.speed <= 10000)) say(`clip ${c.id} has an impossible speed`);
      if (c.srcIn < -1e-6) say(`clip ${c.id} starts before its source`);
      if (c.type === 'title') { if (!c.title) say(`title ${c.id} has no text settings`); } else if (!mediaIds.has(c.mediaId)) say(`clip ${c.id} points at media that is not in the project`);
      if (c.type !== 'title' && c.type !== 'image' && c.srcIn + sourceSpan(c) > sourceFrames(project, c) + 1e-6) say(`clip ${c.id} runs past the end of its source`);
      for (const tr of [c.transIn, c.transOut]) if (tr && !(Number.isInteger(tr.duration) && tr.duration >= 1)) say(`clip ${c.id} has a transition with no length`);
    }
  }
  for (const m of project.markers) { once(m.id, 'marker'); if (!Number.isInteger(m.frame) || m.frame < 0) say(`marker ${m.id} is not on a frame`); }
  if (!Number.isInteger(project.nextId) || project.nextId < 1) say('id counter is missing');
  return out;
}
