// InSys Video: the window. This file starts the engine, wires the panels and the timeline
// together, and holds every command (what a button, a menu entry or a key does).
import { app, on, emit, edit, undo, redo, select, selectedClips, setPlayhead, status, projectChanged } from './state.js';
import { native, store } from './platform.js';
import { Engine } from './engine/client.js';
import { Player, pauseAll } from './player.js';
import { newProject, timelineEnd, mediaById, findClip, withLinked, allClips, clipEnd, clone, STILL_SECONDS, EditError } from './core/model.js';
import * as ops from './core/ops.js';
import { timecode, fpsOf, secondsToFrameCount, rateLabel } from './core/time.js';
import { initTimeline, render as renderTimeline, zoomBy, zoomFit, setZoom, tracksInOrder } from './timeline.js';
import { initPanels, titlePreset, transitionPreset } from './panels.js';
import * as files from './files.js';
import * as dialogs from './dialogs.js';
import { h, toast, showMenu, closeMenu, menuOpen, dialog } from './ui.js';
import { applyIcons, setIcon, icon } from './icons.js';
import { keepOneRow } from '../vendor/suite/overflow.js';

const $ = (id) => document.getElementById(id);
const mac = /Mac/i.test(navigator.platform);
const fps = () => app.project.settings.fps;
let boot = { platform: 'browser', version: '', file: null, recovery: null, gpu: 'auto', test: false };
let timelinePlayer, sourcePlayer, sourceProject = null;
let clipboard = null;

// ---- the source viewer: the clip selected in Media, as a small timeline of its own ---------------------
const even = (n) => Math.max(16, Math.round(n / 2) * 2);
function buildSource() {
  const m = app.binSelection ? mediaById(app.project, app.binSelection) : null;
  const r = m ? app.runtime.get(m.id) : null;
  if (!m || !r || r.status !== 'ready') { sourceProject = null; return; }
  let p = newProject({ width: m.video ? even(m.video.width) : 640, height: m.video ? even(m.video.height) : 360, fps: fps() });
  p = ops.addMedia(p, clone(m));
  try { p = ops.addFromMedia(p, { mediaId: m.id, at: 0, videoTrackId: 'v1', audioTrackId: 'a1' }); } catch { sourceProject = null; return; }
  sourceProject = p;
}
function refreshSource({ keepFrame = false } = {}) {
  const was = sourceProject ? sourceProject.media[0].id : null;
  buildSource();
  const m = sourceProject ? sourceProject.media[0] : null;
  $('sourceName').textContent = m ? m.name : 'Nothing selected';
  $('sourceEmpty').hidden = !!m && m.kind !== 'audio';
  $('sourceEmpty').textContent = m ? 'Sound only' : app.binSelection ? 'This file is not in place' : 'Select a clip in Media to look at it here';
  app.engine.send('setProject', { view: 'source', project: sourceProject });
  if (sourcePlayer.playing) sourcePlayer.pause();
  if (!keepFrame || !m || m.id !== was) sourcePlayer.frame = 0;
  sourcePlayer.frame = Math.min(sourcePlayer.frame, Math.max(0, sourcePlayer.end() - 1));
  sourcePlayer.show();
  drawSourceBar();
}
const sourceMarks = () => (sourceProject ? app.sourceMarks.get(sourceProject.media[0].id) || {} : {});
function sourceRange() {
  const end = sourcePlayer.end(), m = sourceMarks();
  const a = Math.min(m.in ?? 0, Math.max(0, end - 1)), b = Math.max(a + 1, Math.min(m.out ?? end, end));
  return [a, b];
}
function drawSourceBar() {
  const end = Math.max(1, sourcePlayer.end()), bar = $('sourceScrub');
  const [a, b] = sourceProject ? sourceRange() : [0, 0];
  const range = bar.querySelector('.range'), knob = bar.querySelector('.knob');
  range.style.left = `${(a / end) * 100}%`; range.style.width = `${((b - a) / end) * 100}%`;
  range.hidden = !sourceProject || (sourceMarks().in == null && sourceMarks().out == null);
  knob.style.left = `${(Math.min(sourcePlayer.frame, end) / end) * 100}%`;
  $('sourceTime').textContent = timecode(sourcePlayer.frame, fps());
  $('sourceDur').textContent = sourceProject ? timecode(b - a, fps()) : timecode(0, fps());
}

// ---- what is shown around the edges ------------------------------------------------------------------
function drawChrome() {
  const name = $('docName');
  name.textContent = app.file.name;
  name.title = app.file.path || 'Not saved yet';
  name.classList.toggle('dirty', app.history.dirty);
  document.title = `${app.file.name}${app.history.dirty ? ' •' : ''} - InSys Video`;
  $('btnUndo').disabled = !app.history.canUndo; $('btnUndo').title = app.history.canUndo ? `Undo ${app.history.undoLabel}` : 'Nothing to undo';
  $('btnRedo').disabled = !app.history.canRedo; $('btnRedo').title = app.history.canRedo ? `Redo ${app.history.redoLabel}` : 'Nothing to redo';
  const s = app.project.settings;
  $('statusProject').textContent = `${s.width} × ${s.height} · ${rateLabel(s.fps)} fps · ${timecode(timelineEnd(app.project), s.fps)}`;
  $('timelineInfo').textContent = `${s.width} × ${s.height} at ${rateLabel(s.fps)}${app.options.proxies ? ' · proxies' : ''}`;
  if (native) native.setState({ dirty: app.history.dirty, title: app.file.name, path: app.file.path });
}
function drawSelection() {
  const n = app.selection.size;
  $('statusSel').textContent = n ? `${n} ${n === 1 ? 'clip' : 'clips'} selected` : '';
}
function drawToggles() {
  $('btnSnap').classList.toggle('on', app.snapping); $('btnSnap').setAttribute('aria-pressed', String(app.snapping));
  $('btnLinked').classList.toggle('on', app.linked); $('btnLinked').setAttribute('aria-pressed', String(app.linked));
  $('btnLoop').classList.toggle('on', app.loop); $('btnLoop').setAttribute('aria-pressed', String(app.loop));
  for (const b of $('rail').children) { const active = b.dataset.tool === app.tool; b.classList.toggle('active', active); b.setAttribute('aria-checked', String(active)); }
  document.body.className = document.body.className.replace(/\btool-\w+/g, '').trim() + ` tool-${app.tool}`;
  for (const v of document.querySelectorAll('.viewer')) v.classList.toggle('focus', v.dataset.view === app.focus);
}
function applyTheme(theme) {
  if (theme) store.set('theme', theme);
  const t = store.get('theme', 'dark');
  if (native) native.setTheme(t);
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  renderTimeline();
}
function showNotice(n) {
  $('notice').hidden = !n;
  if (!n) return;
  $('noticeText').textContent = n.text;
  const b = $('noticeAction');
  b.hidden = !n.action; b.textContent = n.action || ''; b.onclick = () => run(n.run);
}

// ---- helpers for the commands ---------------------------------------------------------------------------
const TOOLS = [
  ['select', 'select', 'Select and move', 'V'], ['blade', 'blade', 'Blade: cut a clip where you click', 'B'],
  ['ripple', 'rippletool', 'Ripple trim: drag an end of a clip, later clips follow', 'R'], ['roll', 'rolltool', 'Roll: drag the cut between two clips', 'N'],
  ['slip', 'slip', 'Slip: drag a clip to change which part of its source shows', 'Y'], ['slide', 'slide', 'Slide: drag a clip between its neighbours', 'U'],
  ['hand', 'hand', 'Hand: drag the timeline about', 'H'],
];
const targetTrack = (kind) => app.project.tracks.find((t) => t.kind === kind && !t.locked) || null;
const unlockedSelection = () => selectedClips().filter((x) => !x.track.locked).map((x) => x.clip.id);
function seek(frame, from = null) {
  setPlayhead(frame, { from });
  timelinePlayer.seek(app.playhead, { quiet: true });
}
/** Put the clip of the source viewer (the part between its marks) on the timeline at a frame. */
function addFromSource(mode, { at = app.playhead, trackId = null, mediaId = null, whole = false } = {}) {
  const id = mediaId || app.binSelection;
  const m = id ? mediaById(app.project, id) : null;
  if (!m) { toast('Select a clip in Media first.'); return false; }
  if ((app.runtime.get(id) || {}).status !== 'ready') { toast(`${m.name} is not in place. Find the file first.`); return false; }
  const marks = whole ? {} : app.sourceMarks.get(id) || {};
  const track = trackId ? app.project.tracks.find((t) => t.id === trackId) : null;
  const video = track && track.kind === 'video' ? track : targetTrack('video'), audio = track && track.kind === 'audio' ? track : targetTrack('audio');
  const before = new Set(allClips(app.project).map((c) => c.id));
  const done = edit(mode === 'insert' ? 'Insert clip' : 'Add clip', (p) => ops.addFromMedia(p, { mediaId: id, at, videoTrackId: video ? video.id : null, audioTrackId: audio ? audio.id : null, srcIn: marks.in ?? 0, srcOut: marks.out ?? null, mode }));
  if (!done) return false;
  const fresh = allClips(app.project).filter((c) => !before.has(c.id) && c.mediaId === id);
  if (fresh.length) { select(fresh.map((c) => c.id)); seek(Math.max(...fresh.map(clipEnd))); }
  return true;
}
function copySelection() {
  const picked = selectedClips();
  if (!picked.length) return false;
  clipboard = picked.map((x) => ({ clip: clone(x.clip), trackId: x.track.id }));
  return true;
}
function paste(at = app.playhead) {
  if (!clipboard || !clipboard.length) { toast('Nothing has been copied yet.'); return; }
  const before = new Set(allClips(app.project).map((c) => c.id));
  if (edit('Paste', (p) => ops.pasteClips(p, { clips: clipboard, at }))) select(allClips(app.project).filter((c) => !before.has(c.id)).map((c) => c.id));
}
function cuts() {
  const set = new Set([0, timelineEnd(app.project)]);
  for (const c of allClips(app.project)) { set.add(c.start); set.add(clipEnd(c)); }
  for (const m of app.project.markers) set.add(m.frame);
  return [...set].sort((a, b) => a - b);
}
function addTitle(presetId) {
  const preset = titlePreset(presetId);
  const length = Math.round(fpsOf(fps()) * STILL_SECONDS), at = app.playhead;
  // the highest picture track with room at the playhead; a new track when there is none
  const free = (t) => !t.locked && !t.clips.some((c) => c.start < at + length && clipEnd(c) > at);
  const before = new Set(allClips(app.project).map((c) => c.id));
  const done = edit('Add title', (p) => {
    let track = [...p.tracks.filter((t) => t.kind === 'video')].reverse().find((t) => free(t) && t !== p.tracks.find((x) => x.kind === 'video'));
    if (!track) { p = ops.addTrack(p, { kind: 'video' }); track = [...p.tracks.filter((t) => t.kind === 'video')].pop(); }
    const had = new Set(allClips(p).map((c) => c.id));
    let q = ops.addTitle(p, { trackId: track.id, at, title: preset.title });
    const made = allClips(q).filter((c) => !had.has(c.id)).map((c) => c.id);
    if (preset.y && made.length) q = ops.setClips(q, { ids: made, patch: { y: Math.round(q.settings.height * preset.y) } });
    return q;
  });
  if (!done) return;
  const fresh = allClips(app.project).filter((c) => !before.has(c.id));
  if (fresh.length) select(fresh.map((c) => c.id));
}
function applyTransition({ preset = 'dissolve', edge = 'in', seconds = 1 } = {}) {
  const ids = unlockedSelection();
  if (!ids.length) { toast('Select the clips to put a transition on first.'); return; }
  const duration = Math.max(1, Math.round(seconds * fpsOf(fps())));
  edit('Add transition', (p) => ops.setTransition(p, { ids: app.linked ? withLinked(p, ids) : ids, edge, transition: preset ? { ...transitionPreset(preset), duration } : null }));
}
function setMark(which) {
  if (app.focus === 'source') {
    if (!sourceProject) return;
    const id = sourceProject.media[0].id, m = { ...(app.sourceMarks.get(id) || {}) };
    if (which === 'clear') { app.sourceMarks.delete(id); drawSourceBar(); return; }
    if (which === 'in') { m.in = sourcePlayer.frame; if (m.out != null && m.out <= m.in) delete m.out; } else { m.out = Math.min(sourcePlayer.end(), sourcePlayer.frame + 1); if (m.in != null && m.in >= m.out) delete m.in; }
    app.sourceMarks.set(id, m);
    drawSourceBar();
    return;
  }
  if (which === 'clear') app.marks = { in: null, out: null };
  else if (which === 'in') { app.marks.in = app.playhead; if (app.marks.out != null && app.marks.out <= app.playhead) app.marks.out = null; } else { app.marks.out = app.playhead + 1; if (app.marks.in != null && app.marks.in >= app.marks.out) app.marks.in = null; }
  emit('marks');
}
const active = () => (app.focus === 'source' ? sourcePlayer : timelinePlayer);
function shuttle(direction) {
  const p = active();
  const next = p.playing && Math.sign(p.rate) === direction ? Math.min(2, Math.abs(p.rate) * 2) * direction : direction;
  p.play(next);
}

// ---- commands -------------------------------------------------------------------------------------------
const commands = {
  new: () => files.newFile(), open: () => files.openFile(), save: () => files.save(), 'save-as': () => files.save({ as: true }),
  import: () => files.importMedia(), export: () => dialogs.exportDialog(), settings: () => dialogs.settingsDialog(),
  undo: () => { if (inText()) document.execCommand('undo'); else undo(); },
  redo: () => { if (inText()) document.execCommand('redo'); else redo(); },
  cut: () => { if (inText()) return document.execCommand('cut'); if (copySelection()) commands.delete(); },
  copy: () => { if (inText()) return document.execCommand('copy'); if (copySelection()) toast(`${clipboard.length === 1 ? 'Clip' : `${clipboard.length} clips`} copied.`, { ms: 1500 }); },
  paste: (at) => { if (inText() && at == null) return document.execCommand('paste'); paste(typeof at === 'number' ? at : app.playhead); },
  'select-all': () => { if (inText()) return document.activeElement.select && document.activeElement.select(); select(allClips(app.project).map((c) => c.id)); },
  delete: () => { const ids = unlockedSelection(); if (ids.length) edit('Delete clips', (p) => ops.removeClips(p, { ids })); },
  'ripple-delete': () => { const ids = unlockedSelection(); if (ids.length) edit('Ripple delete', (p) => ops.removeClips(p, { ids, ripple: true })); },
  split: () => {
    const under = app.selection.size ? unlockedSelection() : null;
    edit('Cut', (p) => ops.splitClips(p, { frame: app.playhead, ids: under && under.length ? under : null }));
  },
  'toggle-enabled': () => { const ids = unlockedSelection(); if (ids.length) { const on = !findClip(app.project, ids[0]).clip.enabled; edit(on ? 'Switch clips on' : 'Switch clips off', (p) => ops.setClips(p, { ids, patch: { enabled: on } })); } },
  speed: () => { const ids = unlockedSelection(); if (ids.length) dialogs.speedDialog(withLinked(app.project, ids), findClip(app.project, ids[0]).clip.speed); else toast('Select a clip first.'); },
  link: () => { const ids = unlockedSelection(); if (ids.length > 1) edit('Link clips', (p) => ops.linkClips(p, { ids })); else toast('Select the picture and the sound to link first.'); },
  unlink: () => { const ids = unlockedSelection(); if (ids.length) edit('Unlink clips', (p) => ops.unlinkClips(p, { ids })); },
  insert: () => addFromSource('insert'), overwrite: () => addFromSource('overwrite'),
  append: () => addFromSource('overwrite', { at: timelineEnd(app.project), whole: false }),
  'add-media': (o) => addFromSource(o.mode || 'overwrite', o),
  replace: () => {
    const picked = unlockedSelection().map((id) => findClip(app.project, id).clip).filter((c) => c.type !== 'title');
    if (!picked.length || !app.binSelection) { toast('Select a clip on the timeline and a clip in Media first.'); return; }
    const marks = app.sourceMarks.get(app.binSelection) || {};
    // a picture and its sound are replaced together; if the new media cannot take the place of any of them
    // (too short from the mark, no picture, no sound) the reason is said and nothing changes
    let reason = null, done = 0;
    edit('Replace clip', (p) => picked.reduce((q, c) => { try { const next = ops.replaceMedia(q, { id: c.id, mediaId: app.binSelection, srcIn: marks.in ?? 0 }); done++; return next; } catch (err) { if (!(err instanceof EditError)) throw err; reason = reason || err.message; return q; } }, p));
    if (!done && reason) toast(reason);
  },
  marker: (frame) => edit('Add marker', (p) => ops.addMarker(p, { frame: typeof frame === 'number' ? frame : app.playhead })),
  'edit-marker': (id) => dialogs.markerDialog(id),
  'mark-in': () => { app.focus = 'timeline'; drawToggles(); setMark('in'); }, 'mark-out': () => { app.focus = 'timeline'; drawToggles(); setMark('out'); },
  'source-mark-in': () => { app.focus = 'source'; drawToggles(); setMark('in'); }, 'source-mark-out': () => { app.focus = 'source'; drawToggles(); setMark('out'); },
  'clear-marks': () => setMark('clear'),
  title: (preset) => addTitle(typeof preset === 'string' ? preset : 'title'),
  'apply-transition': (o) => applyTransition(o),
  transition: () => applyTransition({ preset: 'dissolve', edge: 'in', seconds: 1 }),
  'transition-in': () => applyTransition({ preset: 'dissolve', edge: 'in', seconds: 1 }),
  'transition-out': () => applyTransition({ preset: 'dissolve', edge: 'out', seconds: 1 }),
  'transition-none': () => { const ids = unlockedSelection(); if (ids.length) edit('Remove transitions', (p) => ops.setTransition(ops.setTransition(p, { ids, edge: 'in', transition: null }), { ids, edge: 'out', transition: null })); },
  'add-video-track': () => edit('Add video track', (p) => ops.addTrack(p, { kind: 'video' })),
  'add-audio-track': () => edit('Add sound track', (p) => ops.addTrack(p, { kind: 'audio' })),
  play: () => { app.focus = 'timeline'; drawToggles(); timelinePlayer.toggle(); },
  'source-play': () => { app.focus = 'source'; drawToggles(); if (sourceProject) sourcePlayer.toggle(); },
  step: () => { timelinePlayer.pause(); seek(app.playhead + 1); }, 'step-back': () => { timelinePlayer.pause(); seek(app.playhead - 1); },
  'source-step': () => sourceProject && sourcePlayer.step(1), 'source-step-back': () => sourceProject && sourcePlayer.step(-1),
  'go-start': () => { timelinePlayer.pause(); seek(0); }, 'go-end': () => { timelinePlayer.pause(); seek(timelineEnd(app.project)); },
  'prev-cut': () => { timelinePlayer.pause(); const c = cuts().filter((f) => f < app.playhead).pop(); if (c != null) seek(c); },
  'next-cut': () => { timelinePlayer.pause(); const c = cuts().find((f) => f > app.playhead); if (c != null) seek(c); },
  seek: (frame) => { timelinePlayer.pause(); seek(frame, 'scrub'); },
  goto: async () => { const f = await dialogs.gotoDialog(app.playhead); if (f != null) { timelinePlayer.pause(); seek(f); } },
  loop: () => { app.loop = !app.loop; drawToggles(); },
  snap: () => { app.snapping = !app.snapping; drawToggles(); },
  linked: () => { app.linked = !app.linked; drawToggles(); },
  'zoom-in': () => zoomBy(1.5), 'zoom-out': () => zoomBy(1 / 1.5), 'zoom-fit': () => zoomFit(),
  proxies: () => { files.setProxies(!app.options.proxies); toast(app.options.proxies ? 'Playing with proxies where a film has one. Exports still use the original files.' : 'Playing with the original files.'); },
  'make-proxy': (id) => files.makeProxy(id), 'make-proxies': () => files.makeAllProxies(),
  relink: () => files.relink(), 'remove-media': (id) => files.removeMedia(id),
  'bin-select': (id) => { if (app.binSelection !== id) { app.binSelection = id; emit('bin'); } app.focus = 'source'; drawToggles(); },
  reveal: (clipId) => {
    const f = findClip(app.project, clipId);
    if (!f || !f.clip.mediaId) return;
    app.binSelection = f.clip.mediaId; emit('bin');
    // the source viewer goes to the same frame of the source as the playhead shows of this clip
    const inside = Math.min(Math.max(app.playhead, f.clip.start), clipEnd(f.clip) - 1) - f.clip.start;
    sourcePlayer.seek(Math.round(f.clip.srcIn + (inside * f.clip.speed) / 100));
  },
  focus: (view) => { if (app.focus !== view) { app.focus = view; drawToggles(); } },
  'theme-system': () => applyTheme('system'), 'theme-light': () => applyTheme('light'), 'theme-dark': () => applyTheme('dark'),
  shortcuts: () => dialogs.shortcutsDialog(), about: () => dialogs.aboutDialog(boot.version), performance: () => dialogs.performanceDialog(),
  'save-frame': async () => {
    const s = app.project.settings;
    const pixels = await app.engine.call('exact', { frame: app.playhead, width: s.width, height: s.height });
    const canvas = new OffscreenCanvas(s.width, s.height);
    canvas.getContext('2d').putImageData(new ImageData(pixels, s.width, s.height), 0, 0);
    const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    const { saveFile } = await import('./platform.js');
    const saved = await saveFile({ data: png, defaultName: `${app.file.name} ${timecode(app.playhead, s.fps).replace(/[:;]/g, '-')}.png`, kind: 'png', title: 'Save this frame as a picture' });
    if (saved) toast(`Saved ${saved.name}.`);
  },
  close: async () => { if (await files.settleChanges('closing')) { if (native) { await native.recoveryClear().catch(() => {}); native.closeNow(); } } },
};
for (const [tool] of TOOLS) commands[`tool-${tool}`] = () => { app.tool = tool; drawToggles(); };
const inText = () => { const el = document.activeElement; return !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'color', 'button'].includes(el.type)) || el.isContentEditable); };

export function run(action, arg) {
  const fn = commands[action];
  if (!fn) return undefined;
  try { return fn(arg); } catch (err) { if (err instanceof EditError) { toast(err.message); return undefined; } console.error(err); toast(`That did not work: ${err.message}`, { error: true }); return undefined; }
}

// ---- menus in the app bar (the desktop app has the same entries in its menu bar) --------------------------
const MOD = mac ? '⌘' : 'Ctrl+';
const item = (action, label, hint, extra = {}) => ({ label, hint, fn: () => run(action), ...extra });
const MENUS = {
  file: () => [item('new', 'New project', `${MOD}N`), item('open', 'Open a project…', `${MOD}O`), '-', item('save', 'Save', `${MOD}S`), item('save-as', 'Save as…'), '-', item('import', 'Import media…', `${MOD}I`), item('export', 'Export the film…', `${MOD}E`), item('save-frame', 'Save this frame as a picture…'), '-', item('settings', 'Project settings…'), item('relink', 'Find missing files…')],
  edit: () => [item('undo', app.history.canUndo ? `Undo ${app.history.undoLabel}` : 'Undo', `${MOD}Z`, { disabled: !app.history.canUndo }), item('redo', app.history.canRedo ? `Redo ${app.history.redoLabel}` : 'Redo', mac ? '⇧⌘Z' : 'Ctrl+Y', { disabled: !app.history.canRedo }), '-', item('cut', 'Cut', `${MOD}X`), item('copy', 'Copy', `${MOD}C`), item('paste', 'Paste at the playhead', `${MOD}V`), item('select-all', 'Select every clip', `${MOD}A`), '-', item('delete', 'Delete', 'Delete'), item('ripple-delete', 'Delete and close the gap', 'Shift+Delete'), item('split', 'Cut at the playhead', `${MOD}B`), item('speed', 'Change the speed…')],
  timeline: () => [item('insert', 'Insert the source clip', ','), item('overwrite', 'Put the source clip over the timeline', '.'), item('replace', 'Replace the selected clip with the source clip'), '-', item('title', 'Add a title', `${MOD}T`), item('transition', 'Add a dissolve to the selection', `${MOD}D`), item('marker', 'Add a marker', 'M'), item('clear-marks', 'Clear the marks', 'Alt+X'), '-', item('add-video-track', 'Add a video track'), item('add-audio-track', 'Add a sound track'), '-', item('link', 'Link picture and sound'), item('unlink', 'Unlink picture and sound'), item('snap', 'Snapping', 'S', { checked: app.snapping }), item('linked', 'Select picture and sound together', '', { checked: app.linked })],
  view: () => { const t = store.get('theme', 'dark'); return [item('zoom-in', 'Zoom the timeline in', `${MOD}=`), item('zoom-out', 'Zoom the timeline out', `${MOD}-`), item('zoom-fit', 'Fit the whole timeline', 'Shift+Z'), '-', item('proxies', 'Use proxies for playback', '', { checked: app.options.proxies }), item('make-proxies', 'Make proxies for every film'), item('performance', 'Performance check…'), { heading: 'Appearance' }, item('theme-dark', 'Dark', '', { checked: t === 'dark' }), item('theme-light', 'Light', '', { checked: t === 'light' }), item('theme-system', 'Match the system', '', { checked: t === 'system' })]; },
  help: () => [item('shortcuts', 'Keyboard shortcuts'), item('about', 'About InSys Video')],
};

// ---- keys -----------------------------------------------------------------------------------------------
function onKey(e) {
  if (document.getElementById('dialogs').childElementCount || menuOpen()) return;
  const mod = mac ? e.metaKey : e.ctrlKey, key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const go = (action, arg) => { e.preventDefault(); run(action, arg); };
  if (mod) {
    const table = { n: 'new', o: 'open', s: e.shiftKey ? 'save-as' : 'save', i: 'import', e: 'export', b: 'split', d: 'transition', t: 'title', '=': 'zoom-in', '+': 'zoom-in', '-': 'zoom-out' };
    if (key === 'z') return go(e.shiftKey ? 'redo' : 'undo');
    if (key === 'y') return go('redo');
    // in the desktop app the menu bar handles copy, cut, paste and select all; in a browser the page does
    if (!inText() && ['c', 'x', 'v', 'a'].includes(key)) return go({ c: 'copy', x: 'cut', v: 'paste', a: 'select-all' }[key]);
    if (table[key] && !(inText() && ['b', 'i', 'd', 't', 'e'].includes(key))) return go(table[key]);
    return undefined;
  }
  if (inText()) { if (e.key === 'Escape') document.activeElement.blur(); return undefined; }
  if (e.altKey) { if (key === 'x') go('clear-marks'); return undefined; }
  const source = app.focus === 'source';
  switch (key) {
    case ' ': return go(source ? 'source-play' : 'play');
    case 'k': e.preventDefault(); return active().pause();
    case 'l': e.preventDefault(); return shuttle(1);
    case 'j': e.preventDefault(); return shuttle(-1);
    case 'ArrowLeft': case 'ArrowRight': {
      e.preventDefault();
      const n = (e.shiftKey ? Math.round(fpsOf(fps())) : 1) * (key === 'ArrowLeft' ? -1 : 1);
      if (source) { if (sourceProject) sourcePlayer.step(n); } else { timelinePlayer.pause(); seek(app.playhead + n); }
      return undefined;
    }
    case 'ArrowUp': return go('prev-cut');
    case 'ArrowDown': return go('next-cut');
    case 'Home': return source ? (e.preventDefault(), sourceProject && sourcePlayer.seek(0)) : go('go-start');
    case 'End': return source ? (e.preventDefault(), sourceProject && sourcePlayer.seek(Math.max(0, sourcePlayer.end() - 1))) : go('go-end');
    case 'i': e.preventDefault(); return setMark('in');
    case 'o': e.preventDefault(); return setMark('out');
    case 'm': return go('marker');
    case ',': return go('insert');
    case '.': return go('overwrite');
    case 'Delete': case 'Backspace': return go(e.shiftKey ? 'ripple-delete' : 'delete');
    case 's': return go('snap');
    case 'Z': case 'z': if (e.shiftKey) return go('zoom-fit'); return undefined;
    case 'Escape': if (app.selection.size) { e.preventDefault(); app.selection.clear(); emit('selection'); } return undefined;
    default: { const tool = TOOLS.find((t) => t[3].toLowerCase() === key); if (tool && !e.shiftKey) return go(`tool-${tool[0]}`); return undefined; }
  }
}

// ---- starting -------------------------------------------------------------------------------------------
async function start() {
  if (native) boot = await native.ready();
  applyIcons(document);
  // each bar stays one row at any window size: what does not fit goes under its "More controls" button
  for (const [row, more, keep] of [['sourceBar', 'sourceMore', 2], ['timelineBar', 'timelineMore', 2], ['tlbar', 'tlMore', 1]]) keepOneRow($(row), { more: $(more), keep });
  $('rail').replaceChildren(...TOOLS.map(([tool, ic, label, key], i) => h('button', { class: `tool${i === 2 || i === 6 ? ' grp' : ''}`, role: 'radio', title: `${label} (${key})`, 'aria-label': label, dataset: { action: `tool-${tool}`, tool, tip: label, key }, innerHTML: icon(ic) })));
  const theme = store.get('theme', 'dark');
  document.documentElement.dataset.theme = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  if (native) native.setTheme(theme);

  const engine = new Engine();
  app.engine = engine;
  try { app.about = await engine.init(boot.gpu); } catch (err) { document.body.dataset.ready = 'error'; await dialog({ title: 'InSys Video could not start', content: h('p', {}, `The part of the app that reads and draws film did not start: ${err.message}`) }); return; }
  $('statusGpu').textContent = app.about.renderer === 'gpu' ? (app.about.info.software ? 'Software drawing' : 'Graphics card') : 'No graphics card';
  $('statusGpu').title = app.about.renderer === 'gpu' && !app.about.info.software ? `Frames are drawn on the graphics card (${app.about.info.vendor} ${app.about.info.architecture}).` : 'Frames are drawn without a real graphics card, which is slow. See View, Performance check.';
  engine.on('note', (m) => toast(m.text, { error: true }));

  timelinePlayer = new Player({
    view: 'timeline', canvas: $('timelineCanvas'), engine, getProject: () => app.project,
    onFrame: (frame) => setPlayhead(frame, { from: 'play' }),
    onState: () => setIcon($('timelinePlay'), timelinePlayer.playing ? 'pause' : 'play'),
    getLoop: () => app.loop,
    getRange: () => (app.loop && app.marks.in != null && app.marks.out != null ? [app.marks.in, app.marks.out] : null),
  });
  sourcePlayer = new Player({
    view: 'source', canvas: $('sourceCanvas'), engine, getProject: () => sourceProject,
    onFrame: () => drawSourceBar(),
    onState: () => setIcon($('sourcePlay'), sourcePlayer.playing ? 'pause' : 'play'),
  });

  initTimeline({ run });
  initPanels({ run });

  on('project', () => {
    engine.send('setProject', { view: 'timeline', project: app.project });
    // a change of frame rate or of the clip in the source viewer rebuilds the source viewer's small timeline
    refreshSource({ keepFrame: true });
    if (app.playhead > 0 && timelinePlayer.frame !== app.playhead) timelinePlayer.frame = app.playhead;
    if (!timelinePlayer.playing) timelinePlayer.show();
    drawChrome();
  });
  on('file', drawChrome);
  on('options', drawChrome);
  on('selection', drawSelection);
  on('bin', () => refreshSource());
  on('media', () => { if (!sourceProject && app.binSelection) refreshSource(); if (!timelinePlayer.playing) timelinePlayer.show(); });
  on('playhead', (info) => {
    $('timelineTime').textContent = timecode(app.playhead, fps());
    if (!info || info.from !== 'play') { if (timelinePlayer.frame !== app.playhead) { timelinePlayer.frame = app.playhead; if (!timelinePlayer.playing) timelinePlayer.show(); } }
  });
  on('notice', showNotice);
  $('noticeClose').addEventListener('click', () => showNotice(null));

  // buttons, menus, keys
  document.addEventListener('click', (e) => {
    const m = e.target.closest('[data-menu]');
    if (m) { showMenu(m, MENUS[m.dataset.menu]()); return; }
    const b = e.target.closest('[data-action]');
    if (b && !b.disabled) run(b.dataset.action);
  });
  document.addEventListener('keydown', onKey);
  // the loudspeaker is got ready at the first click or key, so that the first Play starts at once
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, () => engine.prepareSound(), { once: true, capture: true });
  for (const v of document.querySelectorAll('.viewer')) v.addEventListener('pointerdown', () => run('focus', v.dataset.view));
  $('timelineTime').addEventListener('click', () => run('goto'));
  $('volume').addEventListener('input', (e) => engine.setVolume(Number(e.target.value) / 100));
  // the bar under the source viewer: click or drag to move through the clip
  $('sourceScrub').addEventListener('pointerdown', (e) => {
    if (!sourceProject) return;
    const bar = $('sourceScrub');
    const to = (ev) => { const r = bar.getBoundingClientRect(); sourcePlayer.seek(Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * Math.max(0, sourcePlayer.end() - 1))); };
    bar.setPointerCapture(e.pointerId);
    to(e);
    bar.onpointermove = to;
    bar.onpointerup = () => { bar.onpointermove = null; };
  });
  // how loud: a small bar that follows the sound while it plays
  const meter = $('meter').getContext('2d');
  let level = 0;
  engine.on('heard', (m) => { level = Math.max(m.peak || 0, level * 0.9); });
  setInterval(() => {
    const w = 54, hgt = 16, css = getComputedStyle(document.documentElement);
    meter.clearRect(0, 0, w, hgt);
    if (!timelinePlayer.playing && !sourcePlayer.playing) level *= 0.6;
    const db = level > 0 ? Math.max(-48, 20 * Math.log10(level)) : -48;
    meter.fillStyle = level >= 0.99 ? css.getPropertyValue('--crit') : css.getPropertyValue('--accent');
    meter.fillRect(0, 4, Math.round(((db + 48) / 48) * w), hgt - 8);
  }, 60);
  // the bar between the viewers and the timeline
  const tl = $('timeline');
  const kept = store.get('timelineHeight', 0);
  if (kept > 0) tl.style.flexBasis = `${kept}px`;
  $('splitter').addEventListener('pointerdown', (e) => {
    const bar = $('splitter'), startY = e.clientY, startH = tl.getBoundingClientRect().height;
    bar.setPointerCapture(e.pointerId);
    bar.onpointermove = (ev) => { const hgt = Math.max(150, Math.min(window.innerHeight - 260, startH - (ev.clientY - startY))); tl.style.flexBasis = `${hgt}px`; };
    bar.onpointerup = () => { bar.onpointermove = null; store.set('timelineHeight', Math.round(tl.getBoundingClientRect().height)); timelinePlayer.show(); sourcePlayer.show(); };
  });
  new ResizeObserver(() => { if (!timelinePlayer.playing) timelinePlayer.show(); if (!sourcePlayer.playing) sourcePlayer.show(); }).observe($('viewers'));
  // names of the tools, beside the rail
  let tip = null;
  $('rail').addEventListener('pointerover', (e) => {
    const b = e.target.closest('.tool');
    if (tip) { tip.remove(); tip = null; }
    if (!b) return;
    const r = b.getBoundingClientRect();
    tip = h('div', { class: 'ix-tip', style: { left: `${r.right + 8}px`, top: `${r.top + 4}px` } }, h('b', {}, b.dataset.tip), h('span', {}, b.dataset.key));
    document.body.append(tip);
  });
  $('rail').addEventListener('pointerleave', () => { if (tip) { tip.remove(); tip = null; } });

  // files dropped on the window
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer ? e.dataTransfer.types : [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; $('dropHint').hidden = false; } });
  window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $('dropHint').hidden = true; } });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; $('dropHint').hidden = true;
    const dropped = [...e.dataTransfer.files];
    const projectFile = dropped.find((f) => /\.insysvideo$/i.test(f.name));
    if (projectFile) { if (await files.settleChanges('opening another project')) await files.openBytes({ path: null, name: projectFile.name, data: await projectFile.arrayBuffer() }); return; }
    await files.importDropped(dropped);
  });
  window.addEventListener('beforeunload', (e) => { if (!native && app.history.dirty && !window.insysNoDownload) { e.preventDefault(); e.returnValue = ''; } });

  if (native) {
    native.onMenu((action) => { closeMenu(); run(action); });
    native.onOpenFile(async (file) => { if (await files.settleChanges('opening another project')) files.openBytes(file); });
  }
  setInterval(() => files.recoveryTick(), 30000);

  window.insysApp = { app, run, engine, files, ops, players: { timeline: timelinePlayer, source: sourcePlayer }, dialogs, seek, setZoom, edit, version: boot.version };
  projectChanged();
  emit('file'); emit('selection'); emit('playhead', {});
  drawToggles();
  document.body.dataset.ready = '1';
  status('Ready');

  if (boot.file) await files.openBytes(boot.file);
  else if (boot.recovery) {
    const keep = await dialog({
      title: 'Bring back unsaved work?',
      content: h('p', {}, `InSys Video was closed before the last changes to "${boot.recovery.name}" were saved. A copy from ${new Date(boot.recovery.time).toLocaleString()} was kept.`),
      buttons: [{ label: 'Throw It Away', value: false }, { label: 'Bring It Back', value: true, primary: true }],
    });
    if (keep) { try { await files.loadProject(new Uint8Array(boot.recovery.data), { path: boot.recovery.path, name: boot.recovery.name, dirty: true }); } catch (err) { toast(`The copy could not be read: ${err.message}`, { error: true }); } } else native.recoveryClear().catch(() => {});
  }
}
start();
