// Edit commands. Each one takes a project and returns a new project; the one it was given is never
// changed. That is what makes undo, autosave and the tests simple: a step back is the project as it
// was. An edit that cannot be done throws an EditError with words for the person at the screen, and
// every result is checked against the rules in model.js before it is handed back.
import {
  EditError, clone, newId, baseClip, clipEnd, trackById, mediaById, findClip, sourceFrames, sourceSpan, problems,
  BLEND_MODES, TRANSITIONS, DIRECTIONS, AUDIO_TRANSITION, TITLE_DEFAULTS, STILL_SECONDS, ENDLESS, trackKindOf,
} from './model.js';
import { round2, fpsOf } from './time.js';

function edit(project, fn) {
  const p = clone(project);
  fn(p);
  for (const t of p.tracks) { t.clips.sort((a, b) => a.start - b.start); t.clips.forEach(tidy); }
  const bad = problems(p);
  if (bad.length) throw new Error(`This edit would have damaged the project (${bad[0]}), so it was not made.`);
  // an edit that changed nothing (a slip with no room, a trim already at its limit) gives the project
  // back as it was, so the caller can tell and no empty step goes into the undo history
  return JSON.stringify(p) === JSON.stringify(project) ? project : p;
}
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const isStill = (clip) => clip.type === 'image' || clip.type === 'title';
const need = (ok, message) => { if (!ok) throw new EditError(message); };
const unlocked = (track) => need(!track.locked, `Track ${track.name} is locked.`);

/** Fades and transitions can never be longer than the clip they belong to. */
function tidy(clip) {
  clip.fadeIn = clamp(Math.round(clip.fadeIn || 0), 0, clip.duration);
  clip.fadeOut = clamp(Math.round(clip.fadeOut || 0), 0, clip.duration - clip.fadeIn);
  for (const key of ['transIn', 'transOut']) if (clip[key]) clip[key].duration = clamp(clip[key].duration, 1, clip.duration);
  return clip;
}
/** When clips that were linked are cut in two, the right-hand pieces are linked to each other with a new link. */
function linker(p) {
  const map = new Map();
  return { right(old) { if (!old) return null; if (!map.has(old)) map.set(old, newId(p, 'l')); return map.get(old); } };
}
/** How far a clip's start can still be pulled out to the left (in timeline frames) before its source runs out. */
const headRoom = (clip) => (isStill(clip) ? ENDLESS : Math.floor((clip.srcIn * 100) / clip.speed + 1e-6));
/** How far a clip's end can still be pulled out to the right before its source runs out. */
const tailRoom = (p, clip) => (isStill(clip) ? ENDLESS : Math.floor(((sourceFrames(p, clip) - clip.srcIn) * 100) / clip.speed + 1e-6) - clip.duration);
const moveIn = (clip, frames) => { if (!isStill(clip)) clip.srcIn = Math.max(0, round2(clip.srcIn + sourceSpan(clip, frames))); };

/** The right-hand piece of a clip cut at a frame. The clip itself becomes the left-hand piece. */
function cutAt(p, clip, frame, links) {
  const right = { ...clone(clip), id: newId(p, 'c'), start: frame, duration: clipEnd(clip) - frame, transIn: null, fadeIn: 0, linkId: links.right(clip.linkId) };
  moveIn(right, frame - clip.start);
  clip.duration = frame - clip.start; clip.transOut = null; clip.fadeOut = 0;
  return right;
}

/** Empty a stretch of a track: clips inside go, clips across an end are trimmed, a clip across both is cut in two. */
function clearRange(p, track, a, b, links) {
  if (b <= a) return;
  const out = [];
  for (const c of track.clips) {
    const s = c.start, e = clipEnd(c);
    if (e <= a || s >= b) { out.push(c); continue; }
    if (s < a) {
      const right = e > b ? cutAt(p, c, b, links) : null;        // c now ends at b (or stays whole)
      c.duration = a - s; c.transOut = null; c.fadeOut = 0;
      out.push(c);
      if (right) out.push(right);
    } else if (e > b) {
      moveIn(c, b - s);
      c.start = b; c.duration = e - b; c.transIn = null; c.fadeIn = 0;
      out.push(c);
    }
  }
  track.clips = out;
}

/** Make room: on every unlocked track, cut what lies across `at` and move everything from there on later by `frames`. */
function openGap(p, at, frames, links) {
  for (const track of p.tracks) {
    if (track.locked) continue;
    const out = [];
    for (const c of track.clips) {
      if (clipEnd(c) <= at) { out.push(c); continue; }
      if (c.start >= at) { c.start += frames; out.push(c); continue; }
      const right = cutAt(p, c, at, links);
      right.start += frames;
      out.push(c, right);
    }
    track.clips = out;
  }
  for (const m of p.markers) if (m.frame >= at) m.frame += frames;
}

// ---- media ------------------------------------------------------------------------------------
export function addMedia(project, media) {
  return edit(project, (p) => { p.media.push({ ...clone(media), id: media.id || newId(p, 'm') }); });
}
export function setMedia(project, { id, patch }) {
  return edit(project, (p) => { const m = mediaById(p, id); need(m, 'That media is not in the project.'); Object.assign(m, clone(patch), { id }); });
}
/** Take media out of the project, with every clip that uses it. */
export function removeMedia(project, { id }) {
  return edit(project, (p) => {
    need(mediaById(p, id), 'That media is not in the project.');
    p.media = p.media.filter((m) => m.id !== id);
    for (const t of p.tracks) t.clips = t.clips.filter((c) => c.mediaId !== id);
  });
}

// ---- tracks -----------------------------------------------------------------------------------
export function addTrack(project, { kind }) {
  return edit(project, (p) => {
    need(kind === 'video' || kind === 'audio', 'A track is for picture or for sound.');
    const same = p.tracks.filter((t) => t.kind === kind);
    need(same.length < 32, 'A project can have 32 tracks of each kind.');
    const letter = kind === 'video' ? 'V' : 'A';
    let n = same.length + 1;
    while (p.tracks.some((t) => t.name === `${letter}${n}`)) n++;
    const track = { id: newId(p, 't'), kind, name: `${letter}${n}`, locked: false, muted: false, solo: false, gainDb: 0, clips: [] };
    const last = p.tracks.map((t) => t.kind).lastIndexOf(kind);
    p.tracks.splice(last + 1, 0, track);
  });
}
export function removeTrack(project, { id }) {
  return edit(project, (p) => {
    const track = trackById(p, id);
    need(track, 'That track is not in the project.');
    need(p.tracks.filter((t) => t.kind === track.kind).length > 1, `A project keeps at least one ${track.kind === 'video' ? 'picture' : 'sound'} track.`);
    p.tracks = p.tracks.filter((t) => t.id !== id);
  });
}
export function setTrack(project, { id, patch }) {
  return edit(project, (p) => {
    const track = trackById(p, id);
    need(track, 'That track is not in the project.');
    if ('name' in patch) track.name = String(patch.name).trim().slice(0, 40) || track.name;
    for (const key of ['locked', 'muted', 'solo']) if (key in patch) track[key] = !!patch[key];
    if ('gainDb' in patch) track.gainDb = clamp(Number(patch.gainDb) || 0, -60, 24);
  });
}

// ---- putting clips on the timeline ------------------------------------------------------------
/**
 * Put a piece of media on the timeline at frame `at`. A film with sound gives two clips, picture
 * and sound, linked to each other. mode "overwrite" replaces what was there; "insert" pushes
 * everything from `at` on later, on every unlocked track. srcIn and srcOut choose the part used.
 */
export function addFromMedia(project, { mediaId, at, videoTrackId = null, audioTrackId = null, srcIn = 0, srcOut = null, duration = null, mode = 'overwrite' }) {
  return edit(project, (p) => {
    const media = mediaById(p, mediaId);
    need(media, 'That media is not in the project.');
    need(Number.isInteger(at) && at >= 0, 'A clip starts on a whole frame.');
    const fps = p.settings.fps;
    const vTrack = videoTrackId ? trackById(p, videoTrackId) : null, aTrack = audioTrackId ? trackById(p, audioTrackId) : null;
    const wantV = media.kind !== 'audio' && vTrack, wantA = media.kind !== 'image' && media.audio && aTrack;
    need(wantV || wantA, media.kind === 'audio' ? 'Choose a sound track for this clip.' : 'Choose a track for this clip.');
    if (wantV) { need(vTrack.kind === 'video', 'Picture goes on a picture track.'); unlocked(vTrack); }
    if (wantA) { need(aTrack.kind === 'audio', 'Sound goes on a sound track.'); unlocked(aTrack); }
    let length;
    if (media.kind === 'image') { srcIn = 0; length = Math.max(1, Math.round(duration || STILL_SECONDS * fpsOf(fps))); } else {
      const total = sourceFrames(p, { type: media.kind, mediaId });
      srcIn = clamp(Math.round(srcIn), 0, Math.max(0, total - 1));
      const out = srcOut == null ? total : clamp(Math.round(srcOut), srcIn + 1, total);
      length = out - srcIn;
      need(length >= 1, 'This media is shorter than one frame of the project.');
    }
    const links = linker(p);
    if (mode === 'insert') openGap(p, at, length, links);
    const linkId = wantV && wantA ? newId(p, 'l') : null;
    const make = (type) => ({ ...baseClip(), id: newId(p, 'c'), type, mediaId, name: media.name, start: at, duration: length, srcIn, linkId });
    if (wantV) { clearRange(p, vTrack, at, at + length, links); vTrack.clips.push(make(media.kind === 'image' ? 'image' : 'video')); }
    if (wantA) { clearRange(p, aTrack, at, at + length, links); aTrack.clips.push(make('audio')); }
  });
}

export function addTitle(project, { trackId, at, duration = null, title = {}, mode = 'overwrite' }) {
  return edit(project, (p) => {
    const track = trackById(p, trackId);
    need(track && track.kind === 'video', 'A title goes on a picture track.');
    unlocked(track);
    const length = Math.max(1, Math.round(duration || STILL_SECONDS * fpsOf(p.settings.fps)));
    const links = linker(p);
    if (mode === 'insert') openGap(p, at, length, links);
    clearRange(p, track, at, at + length, links);
    const settings = { ...TITLE_DEFAULTS, ...clone(title) };
    track.clips.push({ ...baseClip(), id: newId(p, 'c'), type: 'title', name: String(settings.text).split('\n')[0].slice(0, 40) || 'Title', start: at, duration: length, title: settings });
  });
}

/** Put copies of clips (as copied earlier) on the timeline, the earliest of them at frame `at`. */
export function pasteClips(project, { clips, at }) {
  return edit(project, (p) => {
    need(clips && clips.length, 'There is nothing to paste.');
    const first = Math.min(...clips.map((x) => x.clip.start));
    const links = new Map(), cut = linker(p);
    const placed = [];
    for (const { clip, trackId } of clips) {
      const kind = trackKindOf(clip);
      const track = (trackById(p, trackId) && trackById(p, trackId).kind === kind ? trackById(p, trackId) : null) || p.tracks.find((t) => t.kind === kind && !t.locked);
      need(track, 'There is no unlocked track to paste onto.');
      unlocked(track);
      need(clip.type === 'title' || mediaById(p, clip.mediaId), 'The media of a copied clip is no longer in the project.');
      const copy = { ...baseClip(), ...clone(clip), id: newId(p, 'c'), start: at + (clip.start - first) };
      if (clip.linkId) { if (!links.has(clip.linkId)) links.set(clip.linkId, newId(p, 'l')); copy.linkId = links.get(clip.linkId); }
      placed.push({ copy, track });
    }
    for (const { copy, track } of placed) clearRange(p, track, copy.start, clipEnd(copy), cut);
    for (const { copy, track } of placed) track.clips.push(copy);
  });
}

// ---- cutting, removing, moving ----------------------------------------------------------------
/** Cut clips in two at a frame: the clips named, or every clip under the frame on unlocked tracks. */
export function splitClips(project, { frame, ids = null }) {
  return edit(project, (p) => {
    const links = linker(p);
    let count = 0;
    for (const track of p.tracks) {
      const out = [];
      for (const c of track.clips) {
        const under = c.start < frame && frame < clipEnd(c);
        if (!under || (ids ? !ids.includes(c.id) : track.locked)) { out.push(c); continue; }
        unlocked(track);
        out.push(c, cutAt(p, c, frame, links));
        count++;
      }
      track.clips = out;
    }
    need(count, 'There is no clip under the playhead to cut.');
  });
}

/** Take clips away. With `ripple`, the clips after them on the same track close the gap. */
export function removeClips(project, { ids, ripple = false }) {
  return edit(project, (p) => {
    const set = new Set(ids);
    let count = 0;
    for (const track of p.tracks) {
      if (!track.clips.some((c) => set.has(c.id))) continue;
      unlocked(track);
      let shift = 0;
      const out = [];
      for (const c of track.clips) {
        if (set.has(c.id)) { count++; if (ripple) shift += c.duration; continue; }
        c.start -= shift;
        out.push(c);
      }
      track.clips = out;
    }
    need(count, 'Select a clip first.');
  });
}

/**
 * Move clips by `delta` frames, and optionally to other tracks (toTrack: clip id to track id).
 * Whatever lies where they land is overwritten. The move stops at the start of the timeline.
 */
export function moveClips(project, { ids, delta = 0, toTrack = {} }) {
  return edit(project, (p) => {
    const set = new Set(ids), moving = [];
    for (const track of p.tracks) for (const c of track.clips) if (set.has(c.id)) { unlocked(track); moving.push({ clip: c, from: track }); }
    need(moving.length, 'Select a clip first.');
    const d = Math.max(Math.round(delta), -Math.min(...moving.map((m) => m.clip.start)));
    for (const track of p.tracks) track.clips = track.clips.filter((c) => !set.has(c.id));
    for (const m of moving) {
      m.to = toTrack[m.clip.id] ? trackById(p, toTrack[m.clip.id]) : m.from;
      need(m.to && m.to.kind === trackKindOf(m.clip), 'Picture stays on picture tracks and sound on sound tracks.');
      unlocked(m.to);
      m.clip.start += d;
    }
    const byTrack = new Map();
    for (const m of moving) { if (!byTrack.has(m.to)) byTrack.set(m.to, []); byTrack.get(m.to).push(m.clip); }
    for (const list of byTrack.values()) {
      list.sort((a, b) => a.start - b.start);
      for (let i = 1; i < list.length; i++) need(list[i].start >= clipEnd(list[i - 1]), 'These clips would land on top of each other.');
    }
    const links = linker(p);
    for (const m of moving) clearRange(p, m.to, m.clip.start, clipEnd(m.clip), links);
    for (const m of moving) m.to.clips.push(m.clip);
  });
}

// ---- trimming ---------------------------------------------------------------------------------
/** The furthest a set of edits may go, when each clip has its own limits. Returns the delta to use. */
function within(delta, limits) {
  let lo = -Infinity, hi = Infinity;
  for (const [a, b] of limits) { lo = Math.max(lo, a); hi = Math.min(hi, b); }
  if (lo > hi) return 0;
  return clamp(Math.round(delta), Math.ceil(lo), Math.floor(hi));
}
function located(p, ids) {
  const out = [];
  for (const id of ids) { const f = findClip(p, id); need(f, 'That clip is no longer on the timeline.'); unlocked(f.track); out.push(f); }
  need(out.length, 'Select a clip first.');
  return out;
}

/**
 * Pull the start or the end of clips by `delta` frames. A plain trim stops at the neighbouring clip
 * and at the end of the source. With `ripple` the clips after it on the same track move along, so no
 * gap opens and nothing is overwritten.
 */
export function trimClips(project, { ids, edge, delta, ripple = false }) {
  return edit(project, (p) => {
    need(edge === 'start' || edge === 'end', 'A clip is trimmed at its start or its end.');
    const found = located(p, ids);
    const limits = found.map(({ clip, track, index }) => {
      const prev = track.clips[index - 1], next = track.clips[index + 1];
      if (edge === 'start') return [Math.max(-headRoom(clip), ripple ? -Infinity : (prev ? clipEnd(prev) : 0) - clip.start), clip.duration - 1];
      return [-(clip.duration - 1), Math.min(tailRoom(p, clip), ripple || !next ? Infinity : next.start - clipEnd(clip))];
    });
    const d = within(delta, limits);
    if (!d) return;
    // later clips first, so that moving the clips after one trim does not disturb the next
    for (const { clip, track } of found.sort((a, b) => b.clip.start - a.clip.start)) {
      const after = track.clips.filter((c) => c.start > clip.start);
      if (edge === 'start') {
        moveIn(clip, d);
        clip.duration -= d;
        if (ripple) for (const c of after) c.start -= d; else clip.start += d;
      } else {
        clip.duration += d;
        if (ripple) for (const c of after) c.start += d;
      }
    }
  });
}

/** Move the cut between two clips that touch: one gets longer as the other gets shorter. */
export function rollEdit(project, { pairs, delta }) {
  return edit(project, (p) => {
    const found = pairs.map(({ leftId, rightId }) => {
      const [l, r] = located(p, [leftId, rightId]);
      need(l.track === r.track && clipEnd(l.clip) === r.clip.start, 'A cut can be rolled only where two clips touch.');
      return { left: l.clip, right: r.clip };
    });
    const d = within(delta, found.map(({ left, right }) => [Math.max(-(left.duration - 1), -headRoom(right)), Math.min(right.duration - 1, tailRoom(p, left))]));
    if (!d) return;
    for (const { left, right } of found) {
      left.duration += d;
      moveIn(right, d);
      right.start += d; right.duration -= d;
    }
  });
}

/** Slip: the clip stays where it is and shows an earlier or later part of its source. */
export function slipClips(project, { ids, delta }) {
  return edit(project, (p) => {
    const found = located(p, ids).filter(({ clip }) => !isStill(clip));
    if (!found.length) return;
    const d = within(delta, found.map(({ clip }) => [-headRoom(clip), tailRoom(p, clip)]));
    for (const { clip } of found) moveIn(clip, d);
  });
}

/** Slide: the clip moves between its neighbours, which get longer and shorter to make room. */
export function slideClips(project, { ids, delta }) {
  return edit(project, (p) => {
    const found = located(p, ids), set = new Set(ids);
    const sides = found.map(({ clip, track, index }) => {
      const prev = track.clips[index - 1], next = track.clips[index + 1];
      return {
        clip,
        prev: prev && !set.has(prev.id) ? prev : null, prevTouches: !!prev && clipEnd(prev) === clip.start, prevMoves: !!prev && set.has(prev.id),
        next: next && !set.has(next.id) ? next : null, nextTouches: !!next && next.start === clipEnd(clip), nextMoves: !!next && set.has(next.id),
      };
    });
    const limits = [];
    for (const s of sides) {
      if (!s.prevMoves) limits.push(s.prev && s.prevTouches ? [-(s.prev.duration - 1), tailRoom(p, s.prev)] : [(s.prev ? clipEnd(s.prev) : 0) - s.clip.start, Infinity]);
      if (!s.nextMoves) limits.push(s.next && s.nextTouches ? [-headRoom(s.next), s.next.duration - 1] : [-Infinity, s.next ? s.next.start - clipEnd(s.clip) : Infinity]);
    }
    const d = within(delta, limits);
    if (!d) return;
    for (const s of sides) {
      s.clip.start += d;
      if (s.prev && s.prevTouches) s.prev.duration += d;
      if (s.next && s.nextTouches) { moveIn(s.next, d); s.next.start += d; s.next.duration -= d; }
    }
  });
}

// ---- what a clip looks and sounds like --------------------------------------------------------
const number = (v, lo, hi, was) => (Number.isFinite(Number(v)) ? clamp(Number(v), lo, hi) : was);
/** Change settings of clips: place, size, turn, crop, opacity, blend mode, sound level, pan, fades, name, title text. */
export function setClips(project, { ids, patch }) {
  return edit(project, (p) => {
    for (const { clip } of located(p, ids)) {
      if ('name' in patch) clip.name = String(patch.name).slice(0, 120);
      for (const key of ['enabled', 'flipH', 'flipV', 'muted']) if (key in patch) clip[key] = !!patch[key];
      if ('x' in patch) clip.x = number(patch.x, -100000, 100000, clip.x);
      if ('y' in patch) clip.y = number(patch.y, -100000, 100000, clip.y);
      if ('scale' in patch) clip.scale = number(patch.scale, 1, 2000, clip.scale);
      if ('rotation' in patch) clip.rotation = number(patch.rotation, -3600, 3600, clip.rotation);
      if ('opacity' in patch) clip.opacity = number(patch.opacity, 0, 100, clip.opacity);
      if ('blend' in patch && BLEND_MODES.includes(patch.blend)) clip.blend = patch.blend;
      for (const key of ['cropL', 'cropT', 'cropR', 'cropB']) if (key in patch) clip[key] = number(patch[key], 0, 95, clip[key]);
      // at least a twentieth of the picture stays, whichever way it is cropped
      if (clip.cropL + clip.cropR > 95) { if ('cropL' in patch) clip.cropL = 95 - clip.cropR; else clip.cropR = 95 - clip.cropL; }
      if (clip.cropT + clip.cropB > 95) { if ('cropT' in patch) clip.cropT = 95 - clip.cropB; else clip.cropB = 95 - clip.cropT; }
      if ('gainDb' in patch) clip.gainDb = number(patch.gainDb, -60, 24, clip.gainDb);
      if ('pan' in patch) clip.pan = number(patch.pan, -100, 100, clip.pan);
      if ('fadeIn' in patch) clip.fadeIn = Math.round(number(patch.fadeIn, 0, clip.duration, clip.fadeIn));
      if ('fadeOut' in patch) clip.fadeOut = Math.round(number(patch.fadeOut, 0, clip.duration, clip.fadeOut));
      if ('title' in patch && clip.type === 'title') {
        const t = { ...clip.title, ...clone(patch.title) };
        t.text = String(t.text).slice(0, 2000);
        t.size = number(t.size, 4, 1000, clip.title.size);
        t.weight = number(t.weight, 100, 900, clip.title.weight);
        t.outlineWidth = number(t.outlineWidth, 0, 100, clip.title.outlineWidth);
        t.boxOpacity = number(t.boxOpacity, 0, 100, clip.title.boxOpacity);
        t.lineHeight = number(t.lineHeight, 0.5, 4, clip.title.lineHeight);
        if (!['left', 'center', 'right'].includes(t.align)) t.align = clip.title.align;
        clip.title = t;
      }
    }
  });
}

/**
 * Play clips faster or slower (per cent, 100 is normal). The same part of the source is kept, so the
 * clip gets shorter or longer; it stops at the next clip unless `ripple` moves the later clips along.
 */
export function setSpeed(project, { ids, speed, ripple = false }) {
  return edit(project, (p) => {
    const pct = Math.round(Number(speed));
    need(pct >= 10 && pct <= 1000, 'Speed goes from 10% to 1000%.');
    for (const { clip, track } of located(p, ids).sort((a, b) => b.clip.start - a.clip.start)) {
      if (isStill(clip)) continue;
      const used = sourceSpan(clip), was = clip.duration;
      const next = track.clips.find((c) => c.start > clip.start);
      clip.speed = pct;
      let length = Math.max(1, Math.round((used * 100) / pct));
      while (length > 1 && clip.srcIn + sourceSpan(clip, length) > sourceFrames(p, clip) + 1e-6) length--;
      if (!ripple && next) length = Math.min(length, next.start - clip.start);
      clip.duration = length;
      if (ripple) for (const c of track.clips) if (c.start > clip.start) c.start += length - was;
    }
  });
}

/** Give a clip a transition at its start ("in") or end ("out"), or take it away with null. */
export function setTransition(project, { ids, edge, transition }) {
  return edit(project, (p) => {
    need(edge === 'in' || edge === 'out', 'A transition sits at the start or the end of a clip.');
    for (const { clip } of located(p, ids)) {
      const key = edge === 'in' ? 'transIn' : 'transOut';
      if (!transition) { clip[key] = null; continue; }
      const duration = clamp(Math.round(Number(transition.duration) || 1), 1, Math.min(clip.duration, 3600));
      if (clip.type === 'audio') { clip[key] = { type: AUDIO_TRANSITION, duration }; continue; }
      const type = TRANSITIONS.some((t) => t.type === transition.type) ? transition.type : 'dissolve';
      clip[key] = { type, duration, dir: DIRECTIONS.includes(transition.dir) ? transition.dir : 'left', color: /^#[0-9a-f]{6}$/i.test(transition.color || '') ? transition.color : '#000000' };
    }
  });
}

/** Show other media in a clip's place: the clip keeps its position, length and settings. */
export function replaceMedia(project, { id, mediaId, srcIn = 0 }) {
  return edit(project, (p) => {
    const [{ clip }] = located(p, [id]);
    const media = mediaById(p, mediaId);
    need(media, 'That media is not in the project.');
    need(clip.type !== 'title', 'A title has no media to replace.');
    const kind = clip.type === 'audio' ? 'audio' : media.kind === 'image' ? 'image' : 'video';
    need(clip.type === 'audio' ? media.kind !== 'image' && media.audio : media.kind !== 'audio', clip.type === 'audio' ? 'This media has no sound.' : 'This media has no picture.');
    const probe = { ...clip, type: kind, mediaId, srcIn: kind === 'image' ? 0 : Math.max(0, Math.round(srcIn)) };
    need(isStill(probe) || probe.srcIn + sourceSpan(probe) <= sourceFrames(p, probe) + 1e-6, 'The new media is too short for this clip from that point.');
    Object.assign(clip, { type: kind, mediaId, srcIn: probe.srcIn, name: media.name });
    if (kind === 'image') clip.speed = 100;
  });
}

export function linkClips(project, { ids }) {
  return edit(project, (p) => {
    const found = located(p, ids);
    need(found.length >= 2, 'Select two or more clips to link.');
    const linkId = newId(p, 'l');
    for (const { clip } of found) clip.linkId = linkId;
  });
}
export function unlinkClips(project, { ids }) {
  return edit(project, (p) => { for (const { clip } of located(p, ids)) clip.linkId = null; });
}

// ---- markers ----------------------------------------------------------------------------------
export const MARKER_COLORS = ['#2ec4c6', '#f3ac3a', '#f0628f', '#3fb97a', '#9180f5', '#f47a45'];
export function addMarker(project, { frame, name = '', color = MARKER_COLORS[0] }) {
  return edit(project, (p) => {
    need(Number.isInteger(frame) && frame >= 0, 'A marker sits on a frame.');
    need(!p.markers.some((m) => m.frame === frame), 'There is already a marker on this frame.');
    p.markers.push({ id: newId(p, 'k'), frame, name: String(name).slice(0, 120), color });
    p.markers.sort((a, b) => a.frame - b.frame);
  });
}
export function setMarker(project, { id, patch }) {
  return edit(project, (p) => {
    const m = p.markers.find((x) => x.id === id);
    need(m, 'That marker is gone.');
    if ('name' in patch) m.name = String(patch.name).slice(0, 120);
    if ('color' in patch) m.color = String(patch.color);
    if ('frame' in patch) m.frame = Math.max(0, Math.round(patch.frame));
    p.markers.sort((a, b) => a.frame - b.frame);
  });
}
export function removeMarker(project, { id }) {
  return edit(project, (p) => { need(p.markers.some((m) => m.id === id), 'That marker is gone.'); p.markers = p.markers.filter((m) => m.id !== id); });
}

// ---- project settings -------------------------------------------------------------------------
/**
 * Change the size, background or frame rate of the project. A new frame rate keeps every clip at
 * the same moment in time: all positions are counted again in frames of the new rate.
 */
export function setSettings(project, patch) {
  return edit(project, (p) => {
    const s = p.settings;
    if ('name' in patch) p.name = String(patch.name).slice(0, 120) || p.name;
    if ('width' in patch) { need(Number.isInteger(patch.width) && patch.width >= 16 && patch.width <= 8192, 'Width goes from 16 to 8192 pixels.'); s.width = patch.width; }
    if ('height' in patch) { need(Number.isInteger(patch.height) && patch.height >= 16 && patch.height <= 8192, 'Height goes from 16 to 8192 pixels.'); s.height = patch.height; }
    if ('background' in patch && /^#[0-9a-f]{6}$/i.test(patch.background)) s.background = patch.background;
    // settings the person chose themselves are not changed again to match the first film brought in
    if (patch.chosen === true) s.chosen = true;
    if ('fps' in patch) {
      const to = patch.fps;
      need(to && Number.isInteger(to.num) && Number.isInteger(to.den) && to.num > 0 && to.den > 0, 'That is not a frame rate.');
      const ratio = (to.num * s.fps.den) / (to.den * s.fps.num);
      if (ratio !== 1) {
        const at = (f) => Math.round(f * ratio);
        for (const t of p.tracks) {
          let floor = 0;
          for (const c of t.clips) {
            const start = Math.max(floor, at(c.start)), end = Math.max(start + 1, at(clipEnd(c)));
            c.srcIn = round2(c.srcIn * ratio);
            c.start = start; c.duration = end - start;
            c.fadeIn = at(c.fadeIn); c.fadeOut = at(c.fadeOut);
            for (const key of ['transIn', 'transOut']) if (c[key]) c[key].duration = Math.max(1, at(c[key].duration));
            floor = end;
          }
        }
        const seen = new Set();
        for (const m of p.markers) { m.frame = at(m.frame); while (seen.has(m.frame)) m.frame++; seen.add(m.frame); }
        s.fps = { num: to.num, den: to.den };
        // a clip that now ends a hair past its source is pulled back by that hair
        for (const t of p.tracks) for (const c of t.clips) while (!isStill(c) && c.duration > 1 && c.srcIn + sourceSpan(c) > sourceFrames(p, c) + 1e-6) c.duration--;
        for (const t of p.tracks) for (const c of t.clips) if (!isStill(c) && c.srcIn + sourceSpan(c) > sourceFrames(p, c) + 1e-6) c.srcIn = Math.max(0, round2(sourceFrames(p, c) - sourceSpan(c)));
      }
    }
  });
}
