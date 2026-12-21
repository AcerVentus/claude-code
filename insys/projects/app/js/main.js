// The window: opening and saving, the bars and the rail, the keyboard, and what every command does.
// The views (js/views) draw the project; the engine (js/core) holds and schedules it.
import { app, VIEWS, isUserError } from './app.js';
import { native, pickFiles, saveFile } from './platform.js';
import { h, toast, busy, showMenu, closeMenu, menuOpen, confirmBox, alertBox } from './ui.js';
import { applyIcons } from './icons.js';
import { keepOneRow } from '../vendor/suite/overflow.js';
import { Store } from './core/store.js';
import { newProject, parseProject, serialise, EXT } from './core/model.js';
import { fromMspdi, toMspdi } from './core/mspdi.js';
import { fromXer, toXer } from './core/xer.js';
import { compareDates, datesSentence } from './core/compare.js';
import { fromConverted } from './core/reader.js';
import { sampleProject } from './core/sample.js';
import * as ops from './core/ops.js';
import { clearLeveling } from './core/level.js';
import { DAY, dayOf, iso, isoDay, nowMoment, parseMoment, weekStartOf } from './core/time.js';
import { formatDate, formatPercent } from './core/datefmt.js';
import { TASK_FILTERS } from './fields.js';
import { ganttView } from './views/gantt.js';
import { networkView } from './views/network.js';
import { usageView } from './views/usage.js';
import { resourceSheetView } from './views/resources.js';
import { graphView } from './views/graph.js';
import { reportsView } from './views/reports.js';
import * as dialogs from './dialogs.js';
import { printDialog, exportCsv } from './print.js';

const $ = (id) => document.getElementById(id);
const MAKERS = {
  gantt: () => ganttView('gantt'), tracking: () => ganttView('tracking'), network: networkView,
  'task-usage': () => usageView('tasks'), resources: resourceSheetView, 'resource-usage': () => usageView('resources'),
  graph: graphView, reports: reportsView,
};
let bar = null;       // the top row, kept to one row
let barTools = [], barSig = '';
let version = '';
let unsubscribe = null;

// ---- theme -------------------------------------------------------------------------------------
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = app.prefs.theme;
  const dark = t === 'dark' || (t === 'system' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (app.viewObj && app.viewObj.themeChanged) app.viewObj.themeChanged();
}
function setTheme(t) {
  app.prefs.theme = t; app.savePrefs();
  if (native) native.setTheme(t);
  applyTheme();
}
darkQuery.addEventListener('change', applyTheme);

// ---- messages -----------------------------------------------------------------------------------
app.toast = toast;
/** A message about the project under the top row. It stays until it is closed with its x. */
app.notice = (text) => {
  $('noticeText').textContent = text || '';
  $('notice').hidden = !text;
  if (app.viewObj && app.viewObj.resized) app.viewObj.resized();
};

// ---- the document -------------------------------------------------------------------------------
const baseName = (name) => String(name || '').replace(/\.[^.\\/]+$/, '');
function setDoc(doc, { path = null, fileName = null, foreign = null, dirty = false } = {}) {
  if (unsubscribe) unsubscribe();
  app.store = new Store(doc);
  app.path = path; app.fileName = fileName; app.foreign = foreign;
  app.resetSelection();
  app.filter = 'all'; app.filterText = '';
  $('filterText').value = '';
  app.now = nowMoment();
  if (dirty) app.store.changes++;
  unsubscribe = app.store.subscribe((kind) => { if (kind !== 'reset') app.render(); });
  app.notice('');
  $('welcome').hidden = true;
  document.body.classList.add('has-doc');
  mountView(VIEWS[app.view] ? app.view : 'gantt');
  app.render();
}

function decode(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}
/** What a file is, by how it begins: 'plan', 'xer', 'mspdi', 'pmxml', or 'other' (something for the file reader to try). */
function kindOf(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return 'other'; // Microsoft's container: an .mpp
  const head = decode(bytes.subarray(0, 4096)).replace(/^﻿/, '').trimStart();
  if (head.startsWith('ERMHDR')) return 'xer';
  if (head.startsWith('{')) return 'plan';
  if (head.startsWith('<')) {
    if (/<APIBusinessObjects[\s>]/.test(head)) return 'pmxml';
    if (/<Project[\s>]/.test(head)) return 'mspdi';
  }
  return 'other';
}
/** Read the bytes of a file this app reads by itself: { doc, foreign, notes, fileDates }. Throws with a sentence when it is not one. */
export function readProject(name, bytes) {
  const kind = kindOf(bytes);
  const text = kind === 'other' || kind === 'pmxml' ? '' : decode(bytes).replace(/^﻿/, '');
  if (kind === 'xer') { const { doc, notes, fileDates } = fromXer(text); return { doc, foreign: 'xer', from: 'Primavera XER', notes, fileDates }; }
  if (kind === 'mspdi') { const { doc, notes, fileDates } = fromMspdi(text); return { doc, foreign: 'mspdi', from: 'Microsoft Project XML', notes, fileDates }; }
  if (kind === 'plan') return { doc: parseProject(text), foreign: null, notes: [] };
  if (kind === 'pmxml') throw new Error('This is a Primavera P6 XML file. Opening it needs the InSys Projects desktop app.');
  if (/\.(mpp|mpt|mpx)$/i.test(name) || bytes[0] === 0xd0) throw new Error('This is a Microsoft Project file. Opening it needs the InSys Projects desktop app.');
  throw new Error(NOT_A_PROJECT);
}
const NOT_A_PROJECT = 'This file is not an InSys Projects plan, a Microsoft Project file or a Primavera file.';

function readerProblem(res) {
  switch (res.code) {
    case 'missing': return res.built ? 'This copy of InSys Projects is missing its file reader, which opens Microsoft Project .mpp and Primavera P6 XML files. Installing the app again puts it back.' : 'The file reader has not been built. Run "npm run reader" in the app\'s folder, then try again.';
    case 'password': return 'This file is protected with a password. Open it in Microsoft Project, save it without the password, and open that copy here.';
    case 'unknown': return NOT_A_PROJECT;
    case 'memory': return 'This file is too large to read.';
    case 'timeout': return 'Reading this file took too long and was stopped.';
    default: return `The file could not be read: it may be damaged, or of a kind that is not supported${res.error ? ` (${String(res.error).slice(0, 200)})` : ''}.`;
  }
}
/**
 * Read a file of any kind the app opens. Its own plans, Microsoft Project XML and Primavera XER are
 * read here; anything else goes to the file reader, which hands back one of those two.
 */
async function readAny(name, data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const kind = kindOf(bytes);
  if (kind !== 'other' && kind !== 'pmxml') return readProject(name, bytes);
  if (!native || !native.convert) return readProject(name, bytes); // (says that the desktop app is needed)
  const to = kind === 'pmxml' ? 'xer' : 'mspdi';
  const res = await native.convert({ name, data: bytes, to });
  // without the file reader, a file that is plainly no Microsoft Project or Primavera file is simply not a project
  if (!res.ok && res.code === 'missing' && kind === 'other' && bytes[0] !== 0xd0 && !/\.(mpp|mpt|mpx)$/i.test(name)) throw new Error(NOT_A_PROJECT);
  if (!res.ok) throw new Error(readerProblem(res));
  return fromConverted(decode(new Uint8Array(res.data)).replace(/^\uFEFF/, ''), to, res.info || {});
}

async function openFile(file) {
  if (!file) return;
  if (file.error) { await alertBox('Could not open the file', `${file.name}: ${file.error}`); return; }
  let result;
  try {
    result = await busy('Opening…', async () => readAny(file.name, file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data)));
  } catch (err) {
    await alertBox('Could not open the file', `${file.name}: ${err.message || err}`);
    return;
  }
  const { doc, foreign, from, notes, fileDates } = result;
  if (foreign && (!doc.name || doc.name === 'Project' || doc.name === 'Imported project')) doc.name = baseName(file.name) || doc.name;
  setDoc(doc, { path: foreign ? null : file.path, fileName: file.name, foreign });
  if (native && file.path) native.opened(file.path); // it is a project: it goes on the list of recent files
  const lines = [];
  if (foreign) lines.push(`Opened from a ${from} file. Save keeps it as an InSys Projects plan; use File, Export to write a Microsoft Project or Primavera file again.`);
  // say plainly how far the dates worked out here are from the ones in the file
  const told = datesSentence(compareDates(app.doc, app.sched, fileDates));
  if (told) lines.push(told);
  for (const n of notes || []) lines.push(n);
  for (const w of app.sched.warnings || []) lines.push(w.text);
  app.notice(lines.join(' '));
}

/**
 * Take a baseline from another file: a baseline schedule that came as a file of its own, as is usual
 * with Primavera. Tasks are matched by activity ID, then by name.
 */
app.baselineFromFile = async (number = 0) => {
  if (!app.store) return false;
  const [file] = await pickFiles({ kind: 'open', title: 'Take the baseline from a file' });
  if (!file) return false;
  let other;
  try { other = await busy('Reading…', async () => readAny(file.name, file.data)); } catch (err) { await alertBox('Could not read the file', `${file.name}: ${err.message || err}`); return false; }
  let res = null;
  try { app.commit(`Take ${number ? `baseline ${number}` : 'the baseline'} from a file`, (d) => { res = ops.baselineFrom(d, other.doc, number, other.fileDates); }); } catch (err) { if (!isUserError(err)) throw err; await alertBox('No baseline was taken', err.message); return false; }
  if (!res) return false;
  if (app.prefs.baseline !== number) { app.prefs.baseline = number; app.prefsChanged(); app.render(); }
  const rest = res.tasks - res.matched;
  app.notice(`${number ? `Baseline ${number}` : 'The baseline'} was taken from ${file.name}: ${res.matched} of ${res.tasks} tasks were matched by activity ID or name.${rest ? ` The other ${rest} ${rest === 1 ? 'has' : 'have'} no baseline.` : ''} The Tracking Gantt and the variance columns compare against it.`);
  return true;
};

async function open() {
  if (!(await okToLeave())) return;
  const [file] = await pickFiles({ kind: 'open', title: 'Open a project' });
  if (file) await openFile(file);
}
/** True when it is fine to replace the project in this window. */
async function okToLeave() {
  if (!app.store || !app.store.dirty) return true;
  return confirmBox('Unsaved changes', 'This project has changes that are not saved. Leave it without saving?', 'Leave without saving', 'Stay');
}
async function newDoc() {
  if (app.store && native) { native.newWindow(); return; }
  if (!(await okToLeave())) return;
  app.view = 'gantt';
  setDoc(newProject({ name: 'New project' }));
  focusView();
}
async function openSample() {
  if (!(await okToLeave())) return;
  // the sample starts three weeks back, so that some of it is done and some is still to come
  const start = isoDay(weekStartOf(dayOf(nowMoment()), 1) - 21);
  const { doc } = sampleProject(start);
  app.view = 'gantt';
  setDoc(doc, { dirty: false });
  focusView();
}
const enc = (text) => new TextEncoder().encode(text);
async function save(as = false) {
  if (!app.store) return false;
  const inPlace = !as && app.path && !app.foreign;
  try {
    const target = await saveFile({ data: enc(serialise(app.doc)), path: inPlace ? app.path : null, defaultName: `${baseName(app.fileName) || app.doc.name || 'Project'}.${EXT}`, kind: 'isproj', title: 'Save the project' });
    if (!target) return false;
    app.path = target.path; app.fileName = target.name; app.foreign = null;
    app.store.markSaved();
    app.status();
    toast(`Saved ${target.name}`);
    return true;
  } catch (err) {
    await alertBox('Could not save', String(err.message || err));
    return false;
  }
}
const EXPORTS = { mspdi: ['xml', 'Export as Microsoft Project XML', ''], xer: ['xer', 'Export as Primavera XER', ''], pmxml: ['xml', 'Export as Primavera P6 XML', ''], 'xer-baseline': ['xer', 'Export the baseline as Primavera XER', ' baseline'] };
/** The baseline to write to a Primavera file: the one the views compare against if it has been kept, else the lowest kept. */
function baselineToExport() {
  const kept = Object.keys(app.doc.baselineInfo || {}).map(Number).filter((n) => Number.isInteger(n)).sort((a, b) => a - b);
  const number = kept.includes(app.prefs.baseline) ? app.prefs.baseline : kept[0];
  const snap = number == null ? null : ops.baselineSnapshot(app.doc, number);
  return snap ? { number, name: number ? `Baseline ${number}` : 'The baseline', ...snap } : null;
}
async function exportAs(kind) {
  if (!app.store) return;
  const name = baseName(app.fileName) || app.doc.name || 'Project';
  try {
    let data, notes = [];
    if (kind === 'mspdi') data = enc(toMspdi(app.doc, app.sched, app.fig, { now: app.now }));
    else if (kind === 'xer-baseline') {
      const base = baselineToExport();
      if (!base) { await alertBox('There is no baseline to export', 'Keep a baseline first: Project, Set Baseline.'); return; }
      data = enc(toXer(base.doc, base.sched, base.fig, { now: app.now }).text);
      notes = [`${base.name} was written as a project of its own, on its baseline dates and with the same activity IDs as the project. In Primavera, import it and attach it to the project as its baseline.`];
    } else {
      const out = toXer(app.doc, app.sched, app.fig, { now: app.now });
      data = enc(out.text); notes = out.notes;
      if (kind === 'pmxml') {
        // Primavera's XML holds the same things as its XER file; the file reader writes the one from the other.
        // Unlike an XER file it can carry the project's baseline, which is a second project inside the file.
        if (!native || !native.convert) { await alertBox('Could not export', 'Writing Primavera P6 XML needs the InSys Projects desktop app. Primavera also reads XER files, which can be exported here.'); return; }
        const base = baselineToExport();
        const res = await busy('Exporting…', () => native.convert({ name: `${name}.xer`, data, to: 'pmxml', baseline: base ? enc(toXer(base.doc, base.sched, base.fig, { now: app.now }).text) : null }));
        if (!res.ok) { await alertBox('Could not export', readerProblem(res)); return; }
        data = new Uint8Array(res.data);
        notes = notes.filter((n) => !/^Baselines are not part of an XER file/.test(n));
        if (base) notes.push(`${base.name} was written into the file as the project's baseline.`);
      }
    }
    const target = await saveFile({ data, defaultName: `${name}${EXPORTS[kind][2]}.${EXPORTS[kind][0]}`, kind: kind === 'xer-baseline' ? 'xer' : kind, title: EXPORTS[kind][1], recent: false });
    if (!target) return;
    toast(`Exported ${target.name}`);
    if (notes.length) app.notice(`Exported ${target.name}. ${notes.join(' ')}`);
  } catch (err) {
    await alertBox('Could not export', String(err.message || err));
  }
}

// ---- views ----------------------------------------------------------------------------------------
function mountView(id) {
  if (app.viewObj) { app.viewObj.destroy(); app.viewObj = null; }
  app.view = id;
  $('view').replaceChildren();
  app.viewObj = MAKERS[id]();
  app.viewObj.mount($('view'));
  for (const b of document.querySelectorAll('#rail [data-view]')) { const on = b.dataset.view === id; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); }
  markRailMore();
  syncBar();
}
app.setView = (id) => {
  if (!app.store || !MAKERS[id]) return;
  if (id !== app.view || !app.viewObj) mountView(id);
  app.status();
  focusView();
};
const focusView = () => { if (app.viewObj && app.viewObj.focus) app.viewObj.focus(); };

/** Show the tools that fit the view, and bring buttons in line with the project. */
function syncBar() {
  const has = !!app.store, kind = has ? VIEWS[app.view] : null;
  const show = (sel, on) => { for (const el of document.querySelectorAll(sel)) el.hidden = !on; };
  show('.needs-doc', has);
  if (has) {
    show('.for-tasks', kind.kind === 'tasks');
    show('.for-resources', app.view === 'resources');
    show('.for-time', !!kind.time || !!kind.zoom);
    show('.for-chart', !!kind.chart);
    show('.for-filter', kind.kind === 'tasks' && app.view !== 'network');
    $('btnUndo').disabled = !app.store.canUndo; $('btnRedo').disabled = !app.store.canRedo;
    $('btnUndo').title = app.store.canUndo ? `Undo: ${app.store.undoLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)';
    $('btnRedo').title = app.store.canRedo ? `Redo: ${app.store.redoLabel} (Ctrl+Y)` : 'Redo (Ctrl+Y)';
    $('btnCritical').classList.toggle('on', !!app.prefs.critical);
    $('btnCritical').setAttribute('aria-pressed', String(!!app.prefs.critical));
    const sel = $('filterSelect'), c = app.ctx();
    const want = [...Object.entries(TASK_FILTERS).map(([value, f]) => [value, f.label]), ...c.doc.resources.map((r) => [`res:${r.id}`, `Assigned to ${r.name}`])];
    if (sel.options.length !== want.length || [...sel.options].some((o, k) => o.value !== want[k][0] || o.textContent !== want[k][1])) sel.replaceChildren(...want.map(([value, label]) => h('option', { value }, label)));
    if (![...sel.options].some((o) => o.value === app.filter)) app.filter = 'all';
    sel.value = app.filter;
  }
  // Fit the bar again only when the set of tools on show changed: fitting puts the tray away, which would
  // take the keyboard from the Find box while someone types in it there.
  if (bar) {
    const sig = `${barTools.map((el) => (el.hidden ? '0' : '1')).join('')}:${$('filterSelect').options.length}`;
    if (sig !== barSig) { barSig = sig; bar.fit(); }
  }
}

app.render = () => {
  if (!app.store) { syncBar(); app.status(); return; }
  if (app.viewObj) app.viewObj.update();
  syncBar();
  app.status();
};

/** The status bar and the window's title. */
app.status = () => {
  const has = !!app.store;
  if (!has) {
    $('statusHint').textContent = 'No project open'; $('statusFacts').textContent = ''; $('statusSaved').textContent = '';
    document.title = 'InSys Projects';
    if (native) native.setState({ title: '', dirty: false, path: null, pristine: true });
    return;
  }
  const c = app.ctx(), n = c.doc.tasks.length, picked = VIEWS[app.view].kind === 'resources' ? app.resSel.rows.size : app.sel.rows.size;
  const title = app.fileName ? baseName(app.fileName) : c.doc.name;
  $('statusHint').textContent = `${c.doc.name}  ·  ${VIEWS[app.view].title}${app.viewObj && app.viewObj.zoomLabel ? `  ·  ${app.viewObj.zoomLabel()}` : ''}${picked > 1 ? `  ·  ${picked} selected` : ''}`;
  const over = [...c.fig.resources.values()].filter((r) => r.overallocated).length;
  $('statusFacts').textContent = n
    ? `${n} ${n === 1 ? 'task' : 'tasks'}  ·  Finish ${formatDate(c.sched.finish, { style: c.style })}  ·  ${formatPercent(c.fig.total.percent / 100)} complete  ·  Cost ${c.money(c.fig.total.cost)}${over ? `  ·  ${over} overloaded` : ''}`
    : 'Type a task name in the first row to begin';
  $('statusSaved').textContent = app.store.dirty ? 'Not saved' : app.path || app.fileName ? 'Saved' : '';
  document.title = `${title}${app.store.dirty ? ' •' : ''} - InSys Projects`;
  if (native) native.setState({ title, dirty: app.store.dirty, path: app.path, pristine: !app.store.dirty && !app.path && !app.fileName && !n });
};

// ---- what the commands do -------------------------------------------------------------------------
const selectedIds = () => { const c = app.ctx(); return c.doc.tasks.filter((t) => app.sel.rows.has(t.id)).map((t) => t.id); };
const needTasks = () => { const ids = selectedIds(); if (!ids.length) toast('Select a task first.'); return ids; };
function selectTask(id, edit = false) {
  app.sel.rows = new Set([id]); app.sel.active = id; app.sel.anchor = id;
  app.render();
  const grid = app.viewObj && app.viewObj.grid ? app.viewObj.grid() : null;
  if (grid) { const k = grid.o.indexOf(id); if (k >= 0) { grid.moveTo(k, 'name'); grid.focus(); if (edit) grid.startEdit(k, 'name'); } }
}
function addTask(milestone) {
  const c = app.ctx();
  if (app.filter !== 'all' || app.filterText) { app.filter = 'all'; app.filterText = ''; $('filterText').value = ''; }
  const at = app.sel.active != null && c.rowOf.has(app.sel.active) ? c.rowOf.get(app.sel.active) : c.doc.tasks.length;
  let id = null;
  const ok = app.commit(milestone ? 'Add milestone' : 'Add task', (d) => { id = ops.addTask(d, milestone ? { name: 'New milestone', duration: 0 } : { name: 'New task' }, at); });
  if (ok === undefined) return;
  if (app.viewObj && app.viewObj.grid) selectTask(id, true);
  else { app.sel.rows = new Set([id]); app.sel.active = id; app.render(); dialogs.taskInfo(id); }
}
function moveSelected(by) {
  const ids = needTasks();
  if (!ids.length) return;
  const c = app.ctx(), o = c.o;
  const rows = ids.map((id) => c.rowOf.get(id)).sort((a, b) => a - b);
  let to;
  if (by < 0) {
    // above the task (and everything under it) that sits just before the first selected one at its level
    const first = rows[0];
    if (first === 0) return;
    let prev = first - 1;
    while (prev > 0 && c.doc.tasks[prev].level > c.doc.tasks[first].level) prev--;
    to = prev;
  } else {
    const last = rows[rows.length - 1], end = o.end[last];
    if (end >= c.doc.tasks.length) return;
    to = o.end[end]; // after the next task and everything under it
  }
  app.commit(by < 0 ? 'Move up' : 'Move down', (d) => ops.moveTasks(d, ids, to));
}
function setPercent(p) {
  const ids = needTasks();
  if (!ids.length) return;
  const c = app.ctx();
  app.commit(`Mark ${p}% complete`, (d) => {
    for (const id of ids) {
      const i = c.rowOf.get(id);
      if (c.o.summary[i] && p !== 0 && p !== 100) continue;
      if (c.o.summary[i] && ids.some((other) => other !== id && c.o.parent[c.rowOf.get(other)] === i)) continue;
      ops.setTask(d, id, { percent: p });
    }
  });
}
function addResource() {
  let id = null;
  const at = app.resSel.active != null ? app.doc.resources.findIndex((r) => r.id === app.resSel.active) : -1;
  const ok = app.commit('Add resource', (d) => { id = ops.addResource(d, { name: 'New resource' }, at >= 0 ? at : d.resources.length); });
  if (ok === undefined) return;
  if (app.view !== 'resources') app.setView('resources');
  app.resSel.rows = new Set([id]); app.resSel.active = id;
  app.render();
  const grid = app.viewObj.grid();
  const k = grid.o.indexOf(id);
  if (k >= 0) { grid.moveTo(k, 'name'); grid.focus(); grid.startEdit(k, 'name'); }
}
function deleteResources() {
  const ids = [...app.resSel.rows];
  if (!ids.length) { toast('Select a resource first.'); return; }
  const used = app.doc.assignments.filter((a) => ids.includes(a.resource)).length;
  const ok = app.commit(ids.length === 1 ? 'Delete resource' : 'Delete resources', (d) => { ops.deleteResources(d, ids); });
  if (ok === undefined) return;
  app.resSel.rows.clear(); app.resSel.active = null;
  app.render();
  toast(`${ids.length === 1 ? 'The resource was' : `${ids.length} resources were`} deleted${used ? `, and taken off ${used} ${used === 1 ? 'task' : 'tasks'}` : ''}.`, { action: { label: 'Undo', fn: () => app.run('undo') } });
}
function toggle(pref) { app.prefs[pref] = !app.prefs[pref]; app.prefsChanged(); app.render(); }

const actions = {
  new: newDoc, open, sample: openSample,
  save: () => save(false), 'save-as': () => save(true),
  'save-and-close': async () => { if (await save(false)) native.closeNow(); },
  'export-mspdi': () => exportAs('mspdi'), 'export-xer': () => exportAs('xer'), 'export-pmxml': () => exportAs('pmxml'), 'export-xer-baseline': () => exportAs('xer-baseline'),
  'export-csv': () => exportCsv(), 'export-pdf': () => printDialog({ pdf: true }), print: () => printDialog({}),
  undo: () => { if (app.store.undo()) toast(`Undid: ${app.store.redoLabel}`, { ms: 1800 }); },
  redo: () => { if (app.store.redo()) toast(`Redid: ${app.store.undoLabel}`, { ms: 1800 }); },
  'new-task': () => addTask(false), 'new-milestone': () => addTask(true),
  'delete-task': () => {
    const ids = needTasks();
    if (!ids.length) return;
    let n = 0;
    const ok = app.commit(ids.length === 1 ? 'Delete task' : 'Delete tasks', (d) => { n = ops.deleteTasks(d, ids); });
    if (ok === undefined) return;
    app.sel.rows.clear();
    app.render();
    toast(`${n === 1 ? '1 task was' : `${n} tasks were`} deleted.`, { action: { label: 'Undo', fn: () => app.run('undo') } });
  },
  indent: () => { const ids = needTasks(); if (ids.length) app.commit('Indent', (d) => ops.shiftLevel(d, ids, 1)); },
  outdent: () => { const ids = needTasks(); if (ids.length) app.commit('Outdent', (d) => ops.shiftLevel(d, ids, -1)); },
  'move-up': () => moveSelected(-1), 'move-down': () => moveSelected(1),
  link: () => { const ids = needTasks(); if (ids.length) app.commit('Link tasks', (d) => { ops.linkTasks(d, ids); }); },
  unlink: () => {
    const ids = needTasks();
    if (!ids.length) return;
    let n = 0;
    app.commit('Unlink tasks', (d) => { n = ops.unlinkTasks(d, ids); });
    if (!n) toast(ids.length === 1 ? 'This task has no links.' : 'There are no links between these tasks.');
  },
  'task-info': (tab) => { const id = app.sel.active || selectedIds()[0]; if (id) dialogs.taskInfo(id, typeof tab === 'string' ? tab : undefined); else toast('Select a task first.'); },
  'link-info': (id) => dialogs.linkInfo(id),
  assign: () => { const ids = needTasks(); if (ids.length) dialogs.assignResources(ids); },
  'scroll-to-task': () => { const id = app.sel.active || selectedIds()[0]; if (id && app.viewObj.scrollToTask) app.viewObj.scrollToTask(id); },
  'new-resource': addResource, 'delete-resource': deleteResources,
  'resource-info': () => { const id = app.resSel.active || [...app.resSel.rows][0]; if (id) dialogs.resourceInfo(id); else toast('Select a resource first.'); },
  'project-info': () => dialogs.projectInfo(), calendars: () => dialogs.calendarsDialog(), baseline: () => dialogs.baselineDialog(),
  'update-project': () => dialogs.updateProjectDialog(), level: () => dialogs.levelDialog(),
  'clear-leveling': () => {
    if (!app.doc.tasks.some((t) => t.levelDelay)) { toast('No task is delayed by leveling.'); return; }
    app.commit('Clear leveling', (d) => { clearLeveling(d); });
  },
  'zoom-in': () => app.viewObj.zoom && app.viewObj.zoom(1), 'zoom-out': () => app.viewObj.zoom && app.viewObj.zoom(-1),
  'zoom-fit': () => app.viewObj.fit && app.viewObj.fit(), 'goto-today': () => app.viewObj.gotoToday && app.viewObj.gotoToday(),
  'goto-date': () => dialogs.gotoDateDialog(), find: () => dialogs.findDialog(),
  columns: () => dialogs.columnsDialog(),
  'toggle-critical': () => toggle('critical'), 'toggle-slack': () => toggle('slack'), 'toggle-links': () => toggle('links'), 'toggle-bartext': () => toggle('barText'),
  'toggle-time': () => toggle('showTime'),
  'theme-system': () => setTheme('system'), 'theme-light': () => setTheme('light'), 'theme-dark': () => setTheme('dark'),
  shortcuts: () => dialogs.shortcutsDialog(), about: () => dialogs.aboutDialog(version),
};
for (const p of [0, 25, 50, 75, 100]) actions[`pct-${p}`] = () => setPercent(p);
for (const id of Object.keys(MAKERS)) actions[`view-${id}`] = () => app.setView(id);

/** Commands that work without a project. */
const ALWAYS = new Set(['new', 'open', 'sample', 'theme-system', 'theme-light', 'theme-dark', 'shortcuts', 'about']);
app.run = async (action, arg) => {
  const fn = actions[action];
  if (!fn) return;
  if (!app.store && !ALWAYS.has(action)) return;
  closeMenu();
  // finish typing in a cell first, so the command works on what is on screen
  const grid = app.viewObj && app.viewObj.grid ? app.viewObj.grid() : null;
  if (grid && grid.editing && !grid._finishEdit()) return;
  try { await fn(arg); } catch (err) {
    if (isUserError(err)) toast(err.message, { error: true });
    else { console.error(err); toast(`Something went wrong: ${err.message || err}`, { error: true }); }
  }
};

// ---- menus on the bar -----------------------------------------------------------------------------
function fileMenu(anchor) {
  const has = !!app.store;
  showMenu(anchor, [
    { label: 'New project', fn: () => app.run('new'), hint: 'Ctrl+N' },
    { label: 'Open…', fn: () => app.run('open'), hint: 'Ctrl+O' },
    { label: 'Open the sample project', fn: () => app.run('sample') },
    '-',
    { label: 'Save', fn: () => app.run('save'), hint: 'Ctrl+S', disabled: !has },
    { label: 'Save as…', fn: () => app.run('save-as'), disabled: !has },
    '-',
    { heading: 'Export' },
    { label: 'Microsoft Project XML…', fn: () => app.run('export-mspdi'), disabled: !has },
    { label: 'Primavera XER…', fn: () => app.run('export-xer'), disabled: !has },
    { label: 'Primavera P6 XML…', fn: () => app.run('export-pmxml'), disabled: !has },
    { label: 'Baseline as Primavera XER…', fn: () => app.run('export-xer-baseline'), disabled: !has },
    { label: 'This table as CSV…', fn: () => app.run('export-csv'), disabled: !has },
    { label: 'PDF…', fn: () => app.run('export-pdf'), disabled: !has },
    '-',
    { label: 'Print…', fn: () => app.run('print'), hint: 'Ctrl+P', disabled: !has },
  ]);
}
function viewMenu(anchor) {
  const p = app.prefs, tasks = VIEWS[app.view].kind === 'tasks' || app.view === 'resources';
  const styles = [['dmy', '9 Mar 2026'], ['mdy', 'Mar 9, 2026'], ['iso', '2026-03-09']];
  showMenu(anchor, [
    { label: 'Columns…', fn: () => app.run('columns'), disabled: !(app.viewObj && app.viewObj.table) },
    '-',
    { label: 'Critical path in red', checked: !!p.critical, fn: () => app.run('toggle-critical'), disabled: !tasks },
    { label: 'Links between bars', checked: p.links !== false, fn: () => app.run('toggle-links'), disabled: !VIEWS[app.view].chart },
    { label: 'Slack after bars', checked: !!p.slack, fn: () => app.run('toggle-slack'), disabled: !VIEWS[app.view].chart },
    { label: 'Names beside bars', checked: !!p.barText, fn: () => app.run('toggle-bartext'), disabled: !VIEWS[app.view].chart },
    '-',
    { heading: 'Dates' },
    ...styles.map(([id, label]) => ({ label, checked: p.dateStyle === id, fn: () => { p.dateStyle = id; app.prefsChanged(); app.render(); } })),
    { label: 'Show the time of day', checked: !!p.showTime, fn: () => app.run('toggle-time') },
    '-',
    { heading: 'Theme' },
    { label: 'Match the system', checked: p.theme === 'system', fn: () => setTheme('system') },
    { label: 'Light', checked: p.theme === 'light', fn: () => setTheme('light') },
    { label: 'Dark', checked: p.theme === 'dark', fn: () => setTheme('dark') },
    '-',
    { label: 'Keyboard shortcuts', fn: () => app.run('shortcuts') },
    { label: 'About InSys Projects', fn: () => app.run('about') },
  ]);
}

// ---- the rail --------------------------------------------------------------------------------------
let railTip = null;
function showRailTip(btn) {
  if (!railTip) { railTip = h('div', { class: 'ix-tip' }); document.body.append(railTip); }
  railTip.replaceChildren(h('b', {}, btn.dataset.tip), btn.dataset.key ? h('span', {}, btn.dataset.key) : null);
  railTip.hidden = false;
  const r = btn.getBoundingClientRect();
  railTip.style.left = `${r.right + 8}px`;
  railTip.style.top = `${r.top + (r.height - railTip.offsetHeight) / 2}px`;
}
/** The tools always stand in one column, which never grows wider. When the window is too short for
 *  them the buttons are made smaller, and if that is not enough the last ones move under "More tools". */
function fitRail() {
  const rail = $('rail');
  if (!rail.offsetParent) return;
  const tools = [...rail.querySelectorAll('.tool:not(.more)')];
  const more = $('railMore');
  const fits = () => rail.scrollHeight <= rail.clientHeight + 1;
  for (const b of tools) b.hidden = false;
  more.hidden = true;
  rail.classList.remove('tight');
  if (!fits()) {
    rail.classList.add('tight');
    if (!fits()) {
      more.hidden = false;
      for (let i = tools.length - 1; i > 0 && !fits(); i--) tools[i].hidden = true;
    }
  }
  markRailMore();
}
/** "More tools" is lit while the view on screen is one of those it holds. */
function markRailMore() {
  const more = $('railMore');
  more.classList.toggle('active', !more.hidden && !!document.querySelector('#rail .tool.active[hidden]'));
}
function railMoreMenu() {
  const hidden = [...document.querySelectorAll('#rail .tool[hidden]:not(.more)')];
  showMenu($('railMore'), hidden.map((b) => ({ label: b.dataset.tip, hint: b.dataset.key || '', checked: b.dataset.view ? b.classList.contains('active') : undefined, fn: () => (b.dataset.view ? app.setView(b.dataset.view) : app.run(b.dataset.action)) })));
}

// ---- the keyboard -----------------------------------------------------------------------------------
function onKey(e) {
  if (document.querySelector('#dialogs .backdrop')) return;
  const mod = e.ctrlKey || e.metaKey, key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const typing = e.target.matches && e.target.matches('input, textarea, select') && !e.target.classList.contains('grid-editor');
  const run = (action) => { e.preventDefault(); app.run(action); };
  if (mod && !e.altKey) {
    if (key === 's') return run(e.shiftKey ? 'save-as' : 'save');
    if (key === 'o') return run('open');
    if (key === 'n' && !native) return run('new');
    if (key === 'p') return run('print');
    if (typing) return undefined;
    if (key === 'z') return run(e.shiftKey ? 'redo' : 'undo');
    if (key === 'y') return run('redo');
    if (key === 'f') return run('find');
    if (key === 'l') return run(e.shiftKey ? 'unlink' : 'link');
    if (key === '=' || key === '+') return run('zoom-in');
    if (key === '-') return run('zoom-out');
    if (key === '0') return run('zoom-fit');
    if (/^[1-8]$/.test(key)) return run(`view-${Object.keys(MAKERS)[Number(key) - 1]}`);
    return undefined;
  }
  if (typing || e.target.classList.contains('grid-editor')) return undefined;
  if (e.altKey && e.shiftKey && key === 'ArrowRight') return run('indent');
  if (e.altKey && e.shiftKey && key === 'ArrowLeft') return run('outdent');
  if (key === 'Insert') return run(app.view === 'resources' ? 'new-resource' : 'new-task');
  if (key === 'F2' && e.shiftKey) return run(app.view === 'resources' ? 'resource-info' : 'task-info');
  if (key === 'Escape' && menuOpen()) closeMenu();
  return undefined;
}

// ---- copy and paste of whole tasks -------------------------------------------------------------------
let clip = null;
function onCopy(e, cut) {
  if (!app.store || VIEWS[app.view].kind !== 'tasks') return;
  if (e.target.matches && e.target.matches('input, textarea, select')) return;
  if (String(getSelection()).length) return; // text picked in a report or a dialog
  const ids = selectedIds();
  if (!ids.length) return;
  const c = app.ctx();
  clip = { data: ops.copyTasks(c.doc, ids), text: '' };
  // other programs get the rows as text: name, duration, start, finish
  clip.text = clip.data.tasks.map((t) => { const i = c.rowOf.get(t.id), r = c.sched.rows[i]; return [t.name, c.dur(r.duration, t.unit), c.date(r.start), c.date(r.finish)].join('\t'); }).join('\n');
  e.clipboardData.setData('text/plain', clip.text);
  e.preventDefault();
  if (cut) app.run('delete-task'); else toast(`${ids.length === 1 ? 'Task' : `${ids.length} tasks`} copied.`, { ms: 1500 });
}
function onPaste(e) {
  if (!app.store || VIEWS[app.view].kind !== 'tasks') return;
  if (e.target.matches && e.target.matches('input, textarea, select')) return;
  const text = e.clipboardData.getData('text/plain');
  const c = app.ctx();
  const at = app.sel.active != null && c.rowOf.has(app.sel.active) ? c.rowOf.get(app.sel.active) : c.doc.tasks.length;
  e.preventDefault();
  let ids = [];
  if (clip && clip.text === text) app.commit('Paste tasks', (d) => { ids = ops.pasteTasks(d, clip.data, at); });
  else {
    // plain text from elsewhere: one task for each line, named by its first column
    const names = text.split(/\r?\n/).map((line) => line.split('\t')[0].trim()).filter(Boolean).slice(0, 2000);
    if (!names.length) return;
    app.commit('Paste tasks', (d) => { names.forEach((name, k) => ids.push(ops.addTask(d, { name }, at + k))); });
  }
  if (ids.length) { app.sel.rows = new Set(ids); app.sel.active = ids[0]; app.render(); }
}

// ---- start ---------------------------------------------------------------------------------------------
async function showRecent() {
  if (!native || !native.recent) return;
  const list = await native.recent();
  const box = $('recent');
  box.hidden = !list.length;
  box.replaceChildren(h('div', { class: 'label' }, 'Recent'), ...list.slice(0, 6).map((f) => h('button', { class: 'recent', title: f.path, onclick: () => native.openRecent(f.path) }, f.name)));
}

async function start() {
  applyIcons();
  applyTheme();
  barTools = [...$('mainbar').children].filter((el) => el.id !== 'barMore');
  bar = keepOneRow($('mainbar'), { more: $('barMore'), keep: 2 });
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action], [data-menu], [data-view]');
    if (!el || el.disabled || el.ownClick) return;
    if (el.dataset.view) app.setView(el.dataset.view);
    else if (el.dataset.menu === 'file') fileMenu(el);
    else if (el.dataset.menu === 'view') viewMenu(el);
    else app.run(el.dataset.action);
  });
  $('railMore').addEventListener('click', (e) => { e.stopPropagation(); railMoreMenu(); });
  const rail = $('rail');
  rail.addEventListener('pointerover', (e) => { const b = e.target.closest('.tool'); if (b && b.dataset.tip) showRailTip(b); });
  rail.addEventListener('pointerout', () => { if (railTip) railTip.hidden = true; });
  rail.addEventListener('focusin', (e) => { const b = e.target.closest('.tool'); if (b && b.dataset.tip) showRailTip(b); });
  rail.addEventListener('focusout', () => { if (railTip) railTip.hidden = true; });
  const watch = new ResizeObserver(fitRail);
  watch.observe($('workspace'));
  watch.observe(rail);
  $('noticeClose').addEventListener('click', () => app.notice(''));
  $('filterSelect').addEventListener('change', (e) => { app.filter = e.target.value; app.render(); });
  $('filterText').addEventListener('input', (e) => { app.filterText = e.target.value; app.render(); });
  document.addEventListener('keydown', onKey);
  document.addEventListener('copy', (e) => onCopy(e, false));
  document.addEventListener('cut', (e) => onCopy(e, true));
  document.addEventListener('paste', onPaste);
  // a file dropped on the window is opened
  document.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  document.addEventListener('drop', async (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    e.preventDefault();
    if (!(await okToLeave())) return;
    openFile({ name: f.name, path: null, data: new Uint8Array(await f.arrayBuffer()) });
  });
  setInterval(() => { const now = nowMoment(); if (dayOf(now) !== dayOf(app.now)) { app.now = now; app.prefsStamp++; if (app.store) app.render(); } }, 60000);

  $('welcome').hidden = false;
  syncBar();
  app.status();
  if (native) {
    native.onMenu((action) => app.run(action));
    native.onOpenFile(async (file) => { if (await okToLeave()) openFile(file); });
    native.setTheme(app.prefs.theme);
    const info = await native.ready();
    version = info.version || '';
    document.documentElement.dataset.platform = info.platform;
    // the start card lists the recent files even when the file named at the start turns out not to open
    showRecent();
    if (info.file) openFile(info.file);
  }
  document.documentElement.dataset.ready = '1';
}

// what the tests and the print layout reach for
// for the tests, and for looking around from the developer tools
window.insysProjects = { app, run: (a, arg) => app.run(a, arg), setDoc, readProject, readAny, openFile, DAY, parseMoment, iso, ops, newProject, sampleProject, serialise, print: () => import('./print.js') };
start();
