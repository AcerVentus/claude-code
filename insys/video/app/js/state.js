// What the window knows: the project and its history, what is selected, where the playhead is,
// and what is known about each piece of footage on this computer (which the project file does not hold).
import { newProject, EditError, findClip, withLinked, allClips } from './core/model.js';
import { History } from './core/history.js';
import { toast } from './ui.js';

export const app = {
  history: new History(newProject()),
  get project() { return this.history.current; },
  file: { path: null, name: 'Untitled' },
  selection: new Set(),          // ids of the clips selected on the timeline
  binSelection: null,            // id of the media selected in the bin
  playhead: 0,                   // frame of the timeline
  marks: { in: null, out: null },
  sourceMarks: new Map(),        // media id -> { in, out } in frames of the source viewer
  tool: 'select',
  snapping: true,
  linked: true,
  loop: false,
  zoom: 2,                       // pixels per frame on the timeline
  focus: 'timeline',             // the viewer the keys act on
  runtime: new Map(),            // media id -> { status, record, thumbUrl, thumbBytes, peaks, proxy, problems }
  options: { proxies: false },
  engine: null,
  about: null,
};

const listeners = new Map();
export function on(event, fn) { if (!listeners.has(event)) listeners.set(event, []); listeners.get(event).push(fn); }
export function emit(event, data) { for (const fn of listeners.get(event) || []) fn(data); }

/**
 * Make an edit: `fn` takes the project and returns the changed one (see core/ops.js). An edit that
 * cannot be made says why in a short message and changes nothing. `key` groups quick changes of
 * one setting into a single undo step.
 */
export function edit(label, fn, { key = null, quiet = false } = {}) {
  let next;
  try { next = fn(app.project); } catch (err) {
    if (err instanceof EditError) { if (!quiet) toast(err.message); return false; }
    throw err;
  }
  if (!next || next === app.project) return false;
  app.history.push(next, label, key);
  projectChanged();
  return true;
}
/** Take a project made elsewhere (a drag on the timeline that has been shown as it went) as one edit. */
export function commit(label, next) {
  if (!next || next === app.project) return false;
  app.history.push(next, label);
  projectChanged();
  return true;
}
export function projectChanged() {
  // clips that no longer exist cannot stay selected
  const alive = new Set(allClips(app.project).map((c) => c.id));
  let changed = false;
  for (const id of app.selection) if (!alive.has(id)) { app.selection.delete(id); changed = true; }
  emit('project');
  if (changed) emit('selection');
}
export function undo() { const label = app.history.undo(); if (label) { projectChanged(); toast(`Undid: ${label}`, { ms: 1800 }); } }
export function redo() { const label = app.history.redo(); if (label) { projectChanged(); toast(`Redid: ${label}`, { ms: 1800 }); } }

/** Select clips. With linked selection on, the picture and the sound of a clip go together. */
export function select(ids, { add = false, toggle = false } = {}) {
  const list = app.linked ? withLinked(app.project, ids) : [...ids];
  if (toggle) { const on = list.every((id) => app.selection.has(id)); for (const id of list) { if (on) app.selection.delete(id); else app.selection.add(id); } } else {
    if (!add) app.selection.clear();
    for (const id of list) app.selection.add(id);
  }
  emit('selection');
}
export const selectedClips = () => [...app.selection].map((id) => findClip(app.project, id)).filter(Boolean);
export function setPlayhead(frame, { from = null } = {}) {
  frame = Math.max(0, Math.round(frame));
  if (frame === app.playhead) return;
  app.playhead = frame;
  emit('playhead', { from });
}
export function status(text) { const el = document.getElementById('statusText'); if (el) el.textContent = text; }
