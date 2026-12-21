// The timeline: tracks, clips, the ruler and the playhead, and everything done to them with the mouse.
// While something is dragged the edit is worked out afresh from the project as it was when the drag
// began and shown at once; letting go makes it one step of the history, Escape drops it.
import { app, on, emit, edit, commit, select, setPlayhead } from './state.js';
import { clipEnd, findClip, withLinked, timelineEnd, mediaById, EditError, allClips } from './core/model.js';
import * as ops from './core/ops.js';
import { openingWindow, closingWindow } from './core/plan.js';
import { timecode, fpsOf, framesToSeconds } from './core/time.js';
import { PEAKS_PER_SECOND } from './engine/peaks.js';
import { h, showMenu } from './ui.js';
import { icon } from './icons.js';

const TRACK_H = 56, RULER_H = 26, SNAP_PX = 9, MAX_WIDTH = 12_000_000;
const $ = (id) => document.getElementById(id);
let run = () => {};
let shown = null;          // the project on screen: the real one, or the one being tried out during a drag
let drag = null;

export const tracksInOrder = (project) => [...project.tracks.filter((t) => t.kind === 'video')].reverse().concat(project.tracks.filter((t) => t.kind === 'audio'));
const fps = () => app.project.settings.fps;
const x2f = (x) => x / app.zoom;
const f2x = (f) => f * app.zoom;
const tc = (f) => timecode(Math.max(0, Math.round(f)), fps());
const hint = (text) => { $('tlHint').textContent = text || ''; };

// ---- zoom ------------------------------------------------------------------------------------
const MIN_ZOOM = 0.004, MAX_ZOOM = 40;
export function setZoom(value, anchorFrame = app.playhead) {
  const scroll = $('lanesScroll');
  const end = Math.max(1, timelineEnd(app.project));
  const max = Math.min(MAX_ZOOM, MAX_WIDTH / (end + 1));
  const before = f2x(anchorFrame) - scroll.scrollLeft;
  app.zoom = Math.min(max, Math.max(MIN_ZOOM, value));
  $('zoom').value = String(Math.round((Math.log(app.zoom / MIN_ZOOM) / Math.log(MAX_ZOOM / MIN_ZOOM)) * 100));
  render();
  scroll.scrollLeft = Math.max(0, f2x(anchorFrame) - before);
  drawRuler();
}
export function zoomBy(factor) { setZoom(app.zoom * factor); }
export function zoomFit() {
  const scroll = $('lanesScroll');
  const end = Math.max(fpsOf(fps()) * 10, timelineEnd(app.project) * 1.05);
  setZoom((scroll.clientWidth - 24) / end, 0);
  scroll.scrollLeft = 0;
}

// ---- drawing ---------------------------------------------------------------------------------
function width(project) {
  const scroll = $('lanesScroll');
  return Math.max(scroll.clientWidth, f2x(timelineEnd(project) + fpsOf(project.settings.fps) * 30));
}
function headOf(track, first) {
  const btn = (name, on, title, action) => h('button', { class: `tb${on ? ' on' : ''}`, title, 'aria-pressed': String(!!on), dataset: { track: track.id, act: action }, innerHTML: icon(name) });
  return h('div', { class: `thead${track.locked ? ' locked' : ''}${first ? ' divide' : ''}`, style: { height: `${TRACK_H}px` }, dataset: { track: track.id } },
    h('span', { class: 'nm', title: track.name }, track.name),
    btn(track.locked ? 'lock' : 'unlock', track.locked, track.locked ? 'Locked: nothing on this track can be changed. Click to unlock.' : 'Lock this track', 'lock'),
    track.kind === 'video'
      ? btn(track.muted ? 'eyeoff' : 'eye', track.muted, track.muted ? 'Hidden. Click to show this track.' : 'Hide this track', 'mute')
      : [btn(track.muted ? 'mute' : 'speaker', track.muted, track.muted ? 'Silent. Click to hear this track.' : 'Silence this track', 'mute'), btn('solo', track.solo, track.solo ? 'Only solo tracks are heard. Click to hear all.' : 'Hear only this track', 'solo')]);
}
function waveOf(clip, media, runtime, w, height) {
  const canvas = h('canvas', { class: 'wave' });
  const cw = Math.max(1, Math.min(3000, Math.round(w)));
  canvas.width = cw; canvas.height = height;
  canvas.style.width = `${w}px`;
  const peaks = runtime && runtime.peaks;
  if (!peaks || !peaks.length) return canvas;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--clip-a-ink') || '#dcf5e4';
  const rate = fps(), mid = height / 2;
  const from = framesToSeconds(clip.srcIn, rate), span = framesToSeconds((clip.duration * clip.speed) / 100, rate);
  for (let x = 0; x < cw; x++) {
    const a = Math.floor((from + (x / cw) * span) * PEAKS_PER_SECOND), b = Math.max(a + 1, Math.floor((from + ((x + 1) / cw) * span) * PEAKS_PER_SECOND));
    let peak = 0;
    for (let i = a; i < b && i < peaks.length; i++) if (peaks[i] > peak) peak = peaks[i];
    const bar = Math.max(1, (peak / 255) * (height - 6));
    ctx.fillRect(x, mid - bar / 2, 1, bar);
  }
  return canvas;
}
function clipEl(project, track, index) {
  const clip = track.clips[index];
  const media = clip.mediaId ? mediaById(project, clip.mediaId) : null;
  const runtime = clip.mediaId ? app.runtime.get(clip.mediaId) : null;
  const w = Math.max(2, f2x(clip.duration));
  const missing = clip.type !== 'title' && (!runtime || runtime.status !== 'ready');
  const el = h('div', {
    class: `clip ${clip.type}${app.selection.has(clip.id) ? ' sel' : ''}${clip.enabled ? '' : ' off'}${missing ? ' missing' : ''}`,
    style: { left: `${f2x(clip.start)}px`, width: `${w}px` }, dataset: { id: clip.id }, title: `${clip.name}${missing ? ' (file not found)' : ''}`,
  });
  if (clip.type === 'audio') el.append(waveOf(clip, media, runtime, w, TRACK_H - 8));
  else if (runtime && runtime.thumbUrl && w > 44) el.append(h('img', { class: 'th', src: runtime.thumbUrl, alt: '', draggable: false }));
  el.append(h('span', { class: 'nm' }, clip.type === 'title' ? (clip.title.text || 'Title').split('\n')[0] : clip.name));
  const tags = [];
  if (clip.speed !== 100) tags.push(`${clip.speed}%`);
  if (clip.type === 'audio' && clip.gainDb) tags.push(`${clip.gainDb > 0 ? '+' : ''}${clip.gainDb} dB`);
  if (clip.type === 'audio' && clip.muted) tags.push('silent');
  if (clip.type !== 'audio' && clip.opacity !== 100) tags.push(`${clip.opacity}% opaque`);
  if (tags.length && w > 60) el.append(h('span', { class: 'tags' }, tags.join(' · ')));
  // fades and transitions that belong to this clip alone
  const open = openingWindow(track, index), close = closingWindow(track, index);
  if (open && !open.shared) el.append(h('div', { class: 'tr', style: { left: '0', width: `${f2x(open.to - open.from)}px` } }));
  if (close) el.append(h('div', { class: 'tr', style: { right: '0', width: `${f2x(close.to - close.from)}px` } }));
  if (clip.type === 'audio' && clip.fadeIn > 0) el.append(h('div', { class: 'fade', style: { left: '0', width: `${f2x(Math.min(clip.fadeIn, clip.duration))}px` } }));
  if (clip.type === 'audio' && clip.fadeOut > 0) el.append(h('div', { class: 'fade out', style: { right: '0', width: `${f2x(Math.min(clip.fadeOut, clip.duration))}px` } }));
  if (w >= 16) el.append(h('div', { class: 'hl', dataset: { edge: 'start' } }), h('div', { class: 'hr', dataset: { edge: 'end' } }));
  return el;
}
/** Draw the tracks of a project (the real one, or one being tried out during a drag). */
export function render(project = app.project) {
  shown = project;
  const order = tracksInOrder(project);
  const firstAudio = order.findIndex((t) => t.kind === 'audio');
  $('headsList').replaceChildren(...order.map((t, i) => headOf(t, i === firstAudio && i > 0)));
  const w = width(project);
  $('lanesInner').style.width = `${w}px`;
  $('lanes').replaceChildren(...order.map((track, i) => {
    const lane = h('div', { class: `lane${track.locked ? ' locked' : ''}${i === firstAudio && i > 0 ? ' divide' : ''}`, style: { height: `${TRACK_H}px` }, dataset: { track: track.id, kind: track.kind } });
    track.clips.forEach((clip, index) => {
      lane.append(clipEl(project, track, index));
      // a transition shared with the clip before sits across the cut
      const open = openingWindow(track, index);
      if (open && open.shared) lane.append(h('div', { class: 'trans', style: { left: `${f2x(open.from)}px`, width: `${f2x(open.to - open.from)}px` }, title: `${clip.transIn.type} transition, ${tc(open.to - open.from)}` }));
    });
    return lane;
  }));
  $('markers').replaceChildren(...project.markers.map((m) => h('div', { class: 'mk', style: { left: `${f2x(m.frame)}px`, background: m.color }, title: `${m.name || 'Marker'} at ${tc(m.frame)}. Double-click to change.`, dataset: { marker: m.id } })));
  const { in: a, out: b } = app.marks;
  const range = $('markRange');
  range.hidden = a == null && b == null;
  if (!range.hidden) { const from = a ?? 0, to = b ?? timelineEnd(project); range.style.left = `${f2x(from)}px`; range.style.width = `${Math.max(2, f2x(to - from))}px`; }
  placePlayhead();
  drawRuler();
  $('headsList').scrollTop = $('lanesScroll').scrollTop;
}
function placePlayhead() { $('playhead').style.left = `${f2x(app.playhead)}px`; }

const STEPS = (rate) => { const s = Math.round(fpsOf(rate)); return [1, 2, 5, 10, s, s * 2, s * 5, s * 10, s * 15, s * 30, s * 60, s * 120, s * 300, s * 600, s * 1800, s * 3600]; };
export function drawRuler() {
  const scroll = $('lanesScroll'), canvas = $('rulerCanvas');
  const dpr = window.devicePixelRatio || 1, w = scroll.clientWidth, left = scroll.scrollLeft;
  canvas.style.left = `${left}px`; canvas.style.width = `${w}px`;
  canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.round(RULER_H * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  ctx.fillStyle = css.getPropertyValue('--muted'); ctx.strokeStyle = css.getPropertyValue('--line-strong');
  ctx.font = '10px ui-monospace, Menlo, Consolas, monospace'; ctx.textBaseline = 'top';
  const rate = fps(), steps = STEPS(rate);
  const major = steps.find((s) => f2x(s) >= 96) || steps[steps.length - 1];
  const minor = steps.filter((s) => s < major && major % s === 0 && f2x(s) >= 7).shift() || major;
  const first = Math.floor(x2f(left) / minor) * minor;
  ctx.beginPath();
  for (let f = first; f2x(f) - left < w; f += minor) {
    const x = Math.round(f2x(f) - left) + 0.5;
    if (x < 0) continue;
    const big = f % major === 0;
    ctx.moveTo(x, big ? 12 : 19); ctx.lineTo(x, RULER_H);
    if (big) ctx.fillText(timecode(f, rate), x + 4, 3);
  }
  ctx.stroke();
}

// ---- snapping --------------------------------------------------------------------------------
function snapPoints(project, skip = new Set(), withPlayhead = true) {
  const points = new Set([0]);
  if (withPlayhead) points.add(app.playhead);
  for (const m of project.markers) points.add(m.frame);
  if (app.marks.in != null) points.add(app.marks.in);
  if (app.marks.out != null) points.add(app.marks.out);
  for (const c of allClips(project)) if (!skip.has(c.id)) { points.add(c.start); points.add(clipEnd(c)); }
  return [...points];
}
/** The nudge (in frames) that puts one of `edges` on a snapping point, and that point; 0 and null when none is near. */
function snapFor(edges, points) {
  if (!app.snapping) return { nudge: 0, at: null };
  const reach = SNAP_PX / app.zoom;
  let best = null;
  for (const e of edges) for (const p of points) { const d = p - e; if (Math.abs(d) <= reach && (!best || Math.abs(d) < Math.abs(best.nudge))) best = { nudge: d, at: p }; }
  return best ? { nudge: Math.round(best.nudge), at: best.at } : { nudge: 0, at: null };
}
function showSnap(at) { const line = $('snapLine'); line.hidden = at == null; if (at != null) line.style.left = `${f2x(at)}px`; }

// ---- where the mouse is ------------------------------------------------------------------------
function frameAt(clientX) { const r = $('lanesInner').getBoundingClientRect(); return Math.max(0, x2f(clientX - r.left)); }
function laneAt(clientY) {
  for (const lane of $('lanes').children) { const r = lane.getBoundingClientRect(); if (clientY >= r.top && clientY < r.bottom) return lane; }
  return null;
}

// ---- dragging --------------------------------------------------------------------------------
function attempt(fn) {
  try { const next = fn(drag.base); drag.result = next; hint(drag.say ? drag.say() : ''); render(next); } catch (err) { if (!(err instanceof EditError)) throw err; hint(err.message); }
}
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${tc(Math.abs(n))}`;

function startDrag(e, d) {
  drag = { base: app.project, result: null, startX: e.clientX, startY: e.clientY, moved: false, ...d };
  document.body.classList.add('dragging');
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp, { once: true });
  document.addEventListener('keydown', onDragKey, true);
}
function endDrag() {
  document.removeEventListener('pointermove', onMove);
  document.removeEventListener('keydown', onDragKey, true);
  document.body.classList.remove('dragging');
  showSnap(null); $('marquee').hidden = true;
  hint('');
  drag = null;
}
function onDragKey(e) {
  if (e.key !== 'Escape' || !drag) return;
  e.preventDefault(); e.stopPropagation();
  document.removeEventListener('pointerup', onUp);
  endDrag();
  render();
}
function onMove(e) {
  if (!drag) return;
  const dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
  if (!drag.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
  drag.moved = true;
  const raw = Math.round(x2f(dx));
  const base = drag.base;
  if (drag.kind === 'scrub') { scrubTo(e); return; }
  if (drag.kind === 'hand') { const s = $('lanesScroll'); s.scrollLeft = drag.scrollLeft - dx; s.scrollTop = drag.scrollTop - dy; return; }
  if (drag.kind === 'marquee') { marquee(e); return; }
  if (drag.kind === 'move') {
    const clips = drag.ids.map((id) => findClip(base, id).clip);
    const { nudge, at } = e.altKey ? { nudge: 0, at: null } : snapFor(clips.flatMap((c) => [c.start + raw, clipEnd(c) + raw]), drag.points);
    const delta = raw + nudge;
    // moving up or down: the clip under the mouse goes to the track under the mouse, and others of its kind move as far
    const toTrack = {};
    const lane = laneAt(e.clientY);
    if (lane && lane.dataset.kind === drag.grabKind && lane.dataset.track !== drag.grabTrack) {
      const sameKind = base.tracks.filter((t) => t.kind === drag.grabKind);
      const shift = sameKind.findIndex((t) => t.id === lane.dataset.track) - sameKind.findIndex((t) => t.id === drag.grabTrack);
      let ok = true;
      for (const id of drag.ids) {
        const found = findClip(base, id);
        if (found.track.kind !== drag.grabKind) continue;
        const target = sameKind[sameKind.indexOf(found.track) + shift];
        if (!target) { ok = false; break; }
        toTrack[id] = target.id;
      }
      if (!ok) for (const k of Object.keys(toTrack)) delete toTrack[k];
    }
    drag.say = () => `Move ${signed(delta)}`;
    showSnap(nudge || at != null ? at : null);
    attempt((p) => ops.moveClips(p, { ids: drag.ids, delta, toTrack }));
    return;
  }
  if (drag.kind === 'trim' || drag.kind === 'roll') {
    const clip = findClip(base, drag.id).clip;
    const edgeAt = drag.edge === 'start' ? clip.start : clipEnd(clip);
    const { nudge, at } = e.altKey ? { nudge: 0, at: null } : snapFor([edgeAt + raw], drag.points);
    const delta = raw + nudge;
    showSnap(at);
    if (drag.kind === 'roll') { drag.say = () => `Roll the cut ${signed(delta)}`; attempt((p) => ops.rollEdit(p, { pairs: drag.pairs, delta })); } else { drag.say = () => `${drag.ripple ? 'Ripple trim' : 'Trim'} ${signed(delta)}`; attempt((p) => ops.trimClips(p, { ids: drag.ids, edge: drag.edge, delta, ripple: drag.ripple })); }
    return;
  }
  if (drag.kind === 'slip') { drag.say = () => `Slip ${signed(-raw)}`; attempt((p) => ops.slipClips(p, { ids: drag.ids, delta: -raw })); return; }
  if (drag.kind === 'slide') { drag.say = () => `Slide ${signed(raw)}`; attempt((p) => ops.slideClips(p, { ids: drag.ids, delta: raw })); }
}
function onUp(e) {
  if (!drag) return;
  const d = drag;
  endDrag();
  if (d.kind === 'scrub' || d.kind === 'hand') return;
  if (d.kind === 'marquee') { if (!d.moved && !e.shiftKey && !e.metaKey && !e.ctrlKey) { app.selection.clear(); emit('selection'); } return; }
  if (!d.moved) {
    // a plain click on a clip that was already selected with others selects it alone
    if (d.clicked && !e.shiftKey && !e.metaKey && !e.ctrlKey && app.selection.size > withLinked(app.project, [d.clicked]).length) select([d.clicked]);
    return;
  }
  const label = { move: 'Move clips', trim: d.ripple ? 'Ripple trim' : 'Trim', roll: 'Roll edit', slip: 'Slip', slide: 'Slide' }[d.kind];
  if (!d.result || !commit(label, d.result)) render();
}
function marquee(e) {
  const inner = $('lanesInner').getBoundingClientRect();
  const x0 = Math.min(drag.startX, e.clientX) - inner.left, x1 = Math.max(drag.startX, e.clientX) - inner.left;
  const y0 = Math.min(drag.startY, e.clientY) - inner.top, y1 = Math.max(drag.startY, e.clientY) - inner.top;
  const box = $('marquee');
  box.hidden = false;
  Object.assign(box.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
  const ids = [];
  for (const el of $('lanes').querySelectorAll('.clip')) {
    const r = el.getBoundingClientRect();
    if (r.left - inner.left < x1 && r.right - inner.left > x0 && r.top - inner.top < y1 && r.bottom - inner.top > y0) ids.push(el.dataset.id);
  }
  app.selection.clear();
  for (const id of drag.keep) app.selection.add(id);
  for (const id of app.linked ? withLinked(app.project, ids) : ids) app.selection.add(id);
  emit('selection');
}
function scrubTo(e) {
  let frame = Math.round(frameAt(e.clientX));
  if (app.snapping && !e.altKey) { const { nudge } = snapFor([frame], snapPoints(app.project, new Set(), false)); frame += nudge; }
  run('seek', frame);
}

/** The clips trimmed together with one: with linked selection on, its linked partners whose same edge is at the same frame. */
function trimSet(project, id, edge) {
  const { clip } = findClip(project, id);
  const at = edge === 'start' ? clip.start : clipEnd(clip);
  const ids = app.linked ? withLinked(project, [id]) : [id];
  return ids.filter((x) => { const c = findClip(project, x).clip; return (edge === 'start' ? c.start : clipEnd(c)) === at; });
}
/** The cuts rolled together with the one at an edge of a clip: [{ leftId, rightId }], or none when nothing touches there. */
function rollPairs(project, id, edge) {
  const pairs = [];
  for (const x of trimSet(project, id, edge)) {
    const { track, index } = findClip(project, x);
    const a = edge === 'start' ? track.clips[index - 1] : track.clips[index], b = edge === 'start' ? track.clips[index] : track.clips[index + 1];
    if (a && b && clipEnd(a) === b.start) pairs.push({ leftId: a.id, rightId: b.id });
  }
  return pairs;
}

function onLanesDown(e) {
  if (e.button !== 0) return;
  const clipNode = e.target.closest('.clip');
  const tool = app.tool;
  run('focus', 'timeline');
  if (tool === 'hand') { const s = $('lanesScroll'); startDrag(e, { kind: 'hand', scrollLeft: s.scrollLeft, scrollTop: s.scrollTop }); return; }
  if (!clipNode) {
    if (tool === 'blade') return;
    startDrag(e, { kind: 'marquee', keep: e.shiftKey || e.metaKey || e.ctrlKey ? [...app.selection] : [] });
    return;
  }
  const id = clipNode.dataset.id;
  const found = findClip(app.project, id);
  if (!found) return;
  if (tool === 'blade') {
    let frame = Math.round(frameAt(e.clientX));
    if (app.snapping && !e.altKey) frame += snapFor([frame], snapPoints(app.project)).nudge;
    edit('Cut', (p) => ops.splitClips(p, { frame, ids: app.linked ? withLinked(p, [id]) : [id] }));
    return;
  }
  const multi = e.shiftKey || e.metaKey || e.ctrlKey;
  const wasSelected = app.selection.has(id);
  if (multi) select([id], { toggle: true }); else if (!wasSelected) select([id]);
  if (found.track.locked) { hint(`${found.track.name} is locked.`); return; }
  const edge = e.target.dataset.edge;
  const skip = new Set(app.linked ? withLinked(app.project, [id]) : [id]);
  if (edge && (tool === 'select' || tool === 'ripple' || tool === 'roll')) {
    const pairs = tool === 'roll' ? rollPairs(app.project, id, edge) : [];
    if (tool === 'roll' && pairs.length) { startDrag(e, { kind: 'roll', id, edge, pairs, points: snapPoints(app.project, new Set(pairs.flatMap((p) => [p.leftId, p.rightId]))) }); return; }
    startDrag(e, { kind: 'trim', id, edge, ids: trimSet(app.project, id, edge), ripple: tool === 'ripple', points: snapPoints(app.project, skip) });
    return;
  }
  if (tool === 'slip' || tool === 'slide') { startDrag(e, { kind: tool, ids: app.linked ? withLinked(app.project, [id]) : [id] }); return; }
  if (multi && !app.selection.has(id)) return;
  const ids = [...app.selection].filter((x) => { const f = findClip(app.project, x); return f && !f.track.locked; });
  startDrag(e, { kind: 'move', ids, clicked: wasSelected ? id : null, grabKind: found.track.kind, grabTrack: found.track.id, points: snapPoints(app.project, new Set(ids)) });
}

// ---- menus -----------------------------------------------------------------------------------
function clipMenu(e) {
  const node = e.target.closest('.clip');
  e.preventDefault();
  if (node) {
    if (!app.selection.has(node.dataset.id)) select([node.dataset.id]);
    const one = findClip(app.project, node.dataset.id).clip;
    showMenu({ x: e.clientX, y: e.clientY }, [
      { label: 'Cut', hint: 'Ctrl+X', fn: () => run('cut') }, { label: 'Copy', hint: 'Ctrl+C', fn: () => run('copy') },
      { label: 'Delete', hint: 'Delete', fn: () => run('delete') }, { label: 'Delete and close the gap', hint: 'Shift+Delete', fn: () => run('ripple-delete') }, '-',
      { label: 'Cut at the playhead', hint: 'Ctrl+B', fn: () => run('split') },
      { label: one.enabled ? 'Switch off' : 'Switch on', fn: () => run('toggle-enabled') },
      { label: 'Change the speed…', fn: () => run('speed') }, '-',
      { label: 'Add a transition at the start', fn: () => run('transition-in') }, { label: 'Add a transition at the end', fn: () => run('transition-out') },
      { label: 'Remove its transitions', fn: () => run('transition-none') }, '-',
      { label: 'Link picture and sound', fn: () => run('link') }, { label: 'Unlink picture and sound', fn: () => run('unlink') }, '-',
      { label: 'Replace with the clip in the source viewer', disabled: !app.binSelection || one.type === 'title', fn: () => run('replace') },
      { label: 'Show in Media', disabled: !one.mediaId, fn: () => run('reveal', one.id) },
    ]);
    return;
  }
  const frame = Math.round(frameAt(e.clientX));
  showMenu({ x: e.clientX, y: e.clientY }, [
    { label: 'Paste here', hint: 'Ctrl+V', fn: () => run('paste', frame) },
    { label: 'Add a marker here', fn: () => run('marker', frame) },
    { label: 'Move the playhead here', fn: () => run('seek', frame) }, '-',
    { label: 'Add a video track', fn: () => run('add-video-track') }, { label: 'Add a sound track', fn: () => run('add-audio-track') },
  ]);
}
function headMenu(e) {
  const head = e.target.closest('.thead');
  if (!head) return;
  e.preventDefault();
  const id = head.dataset.track;
  showMenu({ x: e.clientX, y: e.clientY }, [
    { label: 'Add a video track', fn: () => run('add-video-track') }, { label: 'Add a sound track', fn: () => run('add-audio-track') }, '-',
    { label: 'Select everything on this track', fn: () => { const t = app.project.tracks.find((x) => x.id === id); select(t.clips.map((c) => c.id)); } },
    { label: 'Remove this track', fn: () => edit('Remove track', (p) => ops.removeTrack(p, { id })) },
  ]);
}

// ---- dropping footage from the bin ---------------------------------------------------------------
function dropTarget(e) {
  const lane = laneAt(e.clientY);
  let frame = Math.round(frameAt(e.clientX));
  if (app.snapping) frame += snapFor([frame], snapPoints(app.project)).nudge;
  return { lane, frame };
}
function onDragOver(e) {
  if (![...e.dataTransfer.types].includes('application/x-insys-media')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  const { lane, frame } = dropTarget(e);
  for (const l of $('lanes').children) l.classList.toggle('droptarget', l === lane);
  showSnap(frame);
  hint(`Drop at ${tc(frame)}`);
}
function clearDrop() { for (const l of $('lanes').children) l.classList.remove('droptarget'); showSnap(null); hint(''); }
function onDrop(e) {
  const id = e.dataTransfer.getData('application/x-insys-media');
  if (!id) return;
  e.preventDefault();
  const { lane, frame } = dropTarget(e);
  clearDrop();
  run('add-media', { mediaId: id, at: frame, trackId: lane ? lane.dataset.track : null, mode: e.shiftKey ? 'insert' : 'overwrite' });
}

// ---- setting up ----------------------------------------------------------------------------------
export function initTimeline(options) {
  run = options.run;
  const scroll = $('lanesScroll');
  $('lanes').addEventListener('pointerdown', onLanesDown);
  $('lanes').addEventListener('contextmenu', clipMenu);
  $('lanes').addEventListener('dblclick', (e) => { const node = e.target.closest('.clip'); if (node) run('reveal', node.dataset.id); });
  $('headsList').addEventListener('contextmenu', headMenu);
  $('headsList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const track = app.project.tracks.find((t) => t.id === b.dataset.track), act = b.dataset.act;
    if (act === 'lock') edit(track.locked ? 'Unlock track' : 'Lock track', (p) => ops.setTrack(p, { id: track.id, patch: { locked: !track.locked } }));
    if (act === 'mute') edit(track.kind === 'video' ? (track.muted ? 'Show track' : 'Hide track') : track.muted ? 'Unmute track' : 'Mute track', (p) => ops.setTrack(p, { id: track.id, patch: { muted: !track.muted } }));
    if (act === 'solo') edit(track.solo ? 'Solo off' : 'Solo track', (p) => ops.setTrack(p, { id: track.id, patch: { solo: !track.solo } }));
  });
  $('ruler').addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const mk = e.target.closest('.mk');
    run('focus', 'timeline');
    if (mk) { const m = app.project.markers.find((x) => x.id === mk.dataset.marker); if (m) run('seek', m.frame); return; }
    startDrag(e, { kind: 'scrub' });
    drag.moved = true;
    scrubTo(e);
  });
  $('ruler').addEventListener('dblclick', (e) => { const mk = e.target.closest('.mk'); if (mk) run('edit-marker', mk.dataset.marker); });
  scroll.addEventListener('dragover', onDragOver);
  scroll.addEventListener('dragleave', clearDrop);
  scroll.addEventListener('drop', onDrop);
  scroll.addEventListener('scroll', () => { $('headsList').scrollTop = scroll.scrollTop; drawRuler(); });
  scroll.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(app.zoom * (e.deltaY < 0 ? 1.25 : 0.8), Math.round(frameAt(e.clientX))); } else if (e.shiftKey && !e.deltaX) { e.preventDefault(); scroll.scrollLeft += e.deltaY; }
  }, { passive: false });
  $('zoom').addEventListener('input', (e) => setZoom(MIN_ZOOM * (MAX_ZOOM / MIN_ZOOM) ** (Number(e.target.value) / 100)));
  new ResizeObserver(() => { if (!drag) render(shown && shown !== app.project ? shown : app.project); }).observe(scroll);

  on('project', () => { if (!drag) render(); });
  on('media', () => { if (!drag) render(); });
  on('selection', () => {
    for (const el of $('lanes').querySelectorAll('.clip')) el.classList.toggle('sel', app.selection.has(el.dataset.id));
  });
  on('marks', () => { if (!drag) render(); });
  on('playhead', (info) => {
    placePlayhead();
    // while playing, turn the page when the playhead leaves the window
    const x = f2x(app.playhead) - scroll.scrollLeft;
    if (info && info.from === 'play') { if (x > scroll.clientWidth - 30 || x < 0) scroll.scrollLeft = Math.max(0, f2x(app.playhead) - 60); } else if (info && info.from !== 'scrub' && (x > scroll.clientWidth - 12 || x < 12)) scroll.scrollLeft = Math.max(0, f2x(app.playhead) - scroll.clientWidth / 2);
  });
  setZoom(app.zoom, 0);
}
