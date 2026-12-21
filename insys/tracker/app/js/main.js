// InSys Tracker: the window. Opens and saves the workspace, draws the frame
// (side panel, tool strip, status bar) and hands the stage to the chosen view.
import { h, toast, showMenu, closeMenu, menuOpen, dialog, confirmBox } from './ui.js';
import { applyIcons, iconEl } from './icons.js';
import { native, pickFiles, saveFile, text } from './platform.js';
import { app } from './app.js';
import { Store } from './core/store.js';
import { newWorkspace, parseWorkspace, serialise, EXT } from './core/model.js';
import { sampleWorkspace } from './core/templates.js';
import { today } from './core/dates.js';
import * as ops from './core/ops.js';
import { summary } from './core/reports.js';
import { avatar, fmtDate } from './widgets.js';
import { renderDetail } from './detail.js';
import * as dialogs from './dialogs.js';
import { openPalette } from './palette.js';
import { keepOneRow } from '../vendor/suite/overflow.js';
import { overview } from './views/overview.js';
import { list } from './views/list.js';
import { board } from './views/board.js';
import { timeline } from './views/timeline.js';
import { calendar } from './views/calendar.js';
import { sprints } from './views/sprints.js';
import { workload } from './views/workload.js';
import { reports } from './views/reports.js';

const VIEWS = [overview, list, board, timeline, calendar, sprints, workload, reports];
const $ = (id) => document.getElementById(id);
const LOCAL_KEY = 'insys-tracker-workspace';

// ---- theme ---------------------------------------------------------------------
const dark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  // The desktop window is told the theme too, so the system's own parts of it match what is shown.
  if (native && native.setTheme) native.setTheme(app.prefs.theme).catch(() => {});
  const t = app.prefs.theme === 'system' ? (dark.matches ? 'dark' : 'light') : app.prefs.theme;
  document.documentElement.dataset.theme = t;
}
dark.addEventListener('change', applyTheme);

// ---- saving --------------------------------------------------------------------
let saveTimer = null, saving = Promise.resolve(), dirty = false, writing = 0, saveError = null;
/**
 * True until everything is in the file: a change is waiting to be written (dirty), or a write has
 * started and not finished (writing). "Saved" is shown, and the window may close without asking,
 * only when this is false.
 */
const unsaved = () => dirty || writing > 0;
function scheduleSave() {
  dirty = true;
  if (native) native.setState({ dirty: true, title: app.state.name, path: app.path });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
  renderStatus();
}
/** Writes the workspace to its file now. Safe to call at any time; saves never overlap. */
async function saveNow() {
  clearTimeout(saveTimer);
  if (!app.store || !dirty) return saving;
  dirty = false; // a change made from here on belongs to the next write
  writing++;     // and this one is not saved until its write has finished
  const data = serialise(app.state);
  if (native) native.setState({ dirty: true, title: app.state.name, path: app.path });
  renderStatus();
  saving = saving.then(async () => {
    try {
      if (native) await native.writeFile(app.path, new TextEncoder().encode(data), { recent: true });
      else localStorage.setItem(LOCAL_KEY, data);
      saveError = null;
    } catch (err) {
      dirty = true; saveError = err.message || String(err);
      toast(`Could not save the workspace: ${saveError}`, { error: true });
    }
    writing--;
    if (native) native.setState({ dirty: unsaved(), title: app.state.name, path: app.path });
    renderStatus();
  });
  return saving;
}

// ---- opening --------------------------------------------------------------------
function show(state, path = null) {
  app.store = new Store(state);
  app.path = path;
  app.selected = new Set(); app.detailId = null; app.filterText = '';
  app.scope = state.projects.length ? { kind: 'my', id: null } : { kind: 'all', id: null };
  app.view = 'overview';
  app.store.on((info) => { if (info.kind !== 'replace') scheduleSave(); app.render(); });
  $('welcome').hidden = true;
  if (native) native.setState({ dirty: false, title: state.name, path });
  app.render();
  checkReminders(true);
}
async function startNew(sample) {
  const userName = (native && (await native.userName())) || 'Me';
  const state = sample ? sampleWorkspace(today(), userName) : newWorkspace({ userName });
  let path = null;
  if (native) path = (await native.createWorkspace(state.name)).path;
  show(state, path);
  dirty = true; await saveNow();
  if (!sample) dialogs.newProject();
}
function openBytes(file) {
  let state;
  try { state = parseWorkspace(text(file.data)); } catch (err) { toast(`${file.name}: ${err.message}`, { error: true }); return false; }
  show(state, file.path || null);
  if (!native) { dirty = true; saveNow(); }
  return true;
}
async function openWorkspace() {
  await saveNow();
  const [file] = await pickFiles({ kind: 'workspace', title: 'Open a workspace' });
  if (file) openBytes(file);
}
async function saveCopy() {
  const res = await saveFile({ data: serialise(app.state), defaultName: `${app.state.name}.${EXT}`, kind: 'workspace', title: 'Save a copy of the workspace' });
  if (res) toast(`Saved a copy${res.name ? ` as ${res.name}` : ''}.`);
}

// ---- drawing the frame ------------------------------------------------------------
let frame = 0;
app.render = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
app.toast = toast;
app.focusAfter = null;

function draw() {
  if (!app.store) { $('welcome').hidden = false; $('view').replaceChildren(); $('sidebar').hidden = true; $('detail').hidden = true; $('toolbar').hidden = true; document.body.dataset.ready = '1'; return; }
  app.today = today();
  $('toolbar').hidden = false;
  $('sidebar').hidden = !app.prefs.sidebar;
  // a scope or task that no longer exists (deleted, or undone)
  if (app.scope.kind === 'project' && !app.index.project(app.scope.id)) app.scope = { kind: 'all', id: null };
  if (app.scope.kind === 'filter' && !app.state.filters.some((f) => f.id === app.scope.id)) app.scope = { kind: 'all', id: null };
  if (app.detailId && (!app.index.task(app.detailId) || app.index.task(app.detailId).deletedAt)) app.detailId = null;
  for (const id of [...app.selected]) if (!app.index.task(id) || app.index.task(id).deletedAt) app.selected.delete(id);
  let view = VIEWS.find((v) => v.id === app.view) || overview;
  if (view.projectOnly && app.scope.kind !== 'project') { /* the view says what to do */ }
  const stage = $('view');
  const scroll = new Map([...document.querySelectorAll('[data-scroll]')].map((el) => [el.dataset.scroll, [el.scrollTop, el.scrollLeft]]));
  renderSidebar();
  renderToolbar(view);
  stage.className = `view view-${view.id}`;
  stage.replaceChildren();
  view.render(stage);
  renderDetail($('detail'));
  for (const el of document.querySelectorAll('[data-scroll]')) { const s = scroll.get(el.dataset.scroll); if (s) { el.scrollTop = s[0]; el.scrollLeft = s[1]; } }
  applyIcons(document);
  renderStatus(view);
  $('docName').textContent = app.state.name;
  $('docName').title = app.path || '';
  $('btnUndo').disabled = !app.store.canUndo; $('btnRedo').disabled = !app.store.canRedo;
  $('btnUndo').title = app.store.canUndo ? `Undo: ${app.store.undoStack[app.store.undoStack.length - 1].label}` : 'Undo';
  $('btnRedo').title = app.store.canRedo ? `Redo: ${app.store.redoStack[app.store.redoStack.length - 1].label}` : 'Redo';
  renderBell();
  if (app.focusAfter) { const el = document.querySelector(app.focusAfter); app.focusAfter = null; if (el) el.focus(); }
  document.body.dataset.ready = '1';
  document.body.dataset.rev = String(app.store.rev);
}

function scopeTitle() {
  if (app.scope.kind === 'my') return 'My work';
  if (app.scope.kind === 'all') return 'All tasks';
  if (app.scope.kind === 'project') return app.project.name;
  return (app.state.filters.find((f) => f.id === app.scope.id) || {}).name || 'Filter';
}
app.scopeTitle = scopeTitle;

function renderSidebar() {
  const idx = app.index;
  const item = (scope, icon, label, count, extra = {}) => h('button', {
    class: `nav${app.scope.kind === scope.kind && app.scope.id === scope.id ? ' active' : ''}`, dataset: { scope: scope.id || scope.kind }, onclick: () => app.setScope(scope), ...extra,
  }, icon, h('span', { class: 'grow' }, label), count ? h('span', { class: 'count' }, count) : null);
  const mine = idx.live.filter((t) => t.assignee === app.me && !idx.done(t)).length;
  const open = idx.live.filter((t) => !idx.done(t)).length;
  const active = app.state.projects.filter((p) => p.state !== 'archived');
  const archived = app.state.projects.filter((p) => p.state === 'archived');
  const projectItem = (p) => {
    const st = idx.projectStats(p.id, app.today);
    return item({ kind: 'project', id: p.id }, h('span', { class: 'dot', style: { background: p.colour } }), p.name, st.total - st.done || '', {
      title: `${p.name} (${p.key}): ${st.done} of ${st.total} done`,
      oncontextmenu: (e) => { e.preventDefault(); showMenu({ x: e.clientX, y: e.clientY }, [
        { label: 'Project settings…', fn: () => dialogs.projectSettings(p.id) }, { label: 'Save as a template…', fn: () => dialogs.saveTemplate(p.id) },
        { label: p.state === 'archived' ? 'Bring back from the archive' : 'Archive', fn: () => app.commit('Archive project', (d) => ops.updateProject(d, p.id, { state: p.state === 'archived' ? 'active' : 'archived' })) },
        '-', { label: 'Delete project…', fn: () => dialogs.deleteProject(p.id) }]); },
    });
  };
  $('pane-work').replaceChildren(h('div', { class: 'sidelist', dataset: { scroll: 'side' } },
    item({ kind: 'my', id: null }, iconEl('user'), 'My work', mine),
    item({ kind: 'all', id: null }, iconEl('inbox'), 'All tasks', open),
    h('h4', {}, 'Projects', h('button', { class: 'mini', title: 'New project', dataset: { action: 'new-project' }, onclick: () => dialogs.newProject() }, iconEl('plus'))),
    active.length ? active.map(projectItem) : h('div', { class: 'none' }, 'No projects yet.'),
    archived.length ? [h('h4', {}, 'Archived'), archived.map(projectItem)] : null,
  ));
  const quick = (label, text) => h('button', { class: `nav${app.filterText === text ? ' active' : ''}`, onclick: () => { app.filterText = app.filterText === text ? '' : text; if (app.view === 'overview') app.view = 'list'; app.render(); } }, iconEl('filter'), h('span', { class: 'grow' }, label));
  $('pane-filters').replaceChildren(h('div', { class: 'sidelist' },
    h('h4', {}, 'Saved filters'),
    app.state.filters.length ? app.state.filters.map((f) => item({ kind: 'filter', id: f.id }, iconEl('filter'), f.name, '', {
      oncontextmenu: (e) => { e.preventDefault(); showMenu({ x: e.clientX, y: e.clientY }, [{ label: 'Delete this filter', fn: () => app.commit('Delete filter', (d) => ops.deleteFilter(d, f.id)) }]); },
    })) : h('div', { class: 'none' }, 'Type in the filter box above a list, then choose "Save filter".'),
    h('h4', {}, 'Quick filters'),
    quick('Overdue', 'is:overdue'), quick('Due this week', 'due:week'), quick('Nobody assigned', 'is:unassigned'), quick('Waiting on other tasks', 'is:blocked'), quick('On a critical path', 'is:critical'), quick('Finished', 'is:done'),
    h('h4', {}, 'People'),
    app.state.people.filter((p) => p.active).map((p) => h('button', { class: `nav${app.filterText === `@"${p.name.toLowerCase()}"` ? ' active' : ''}`, onclick: () => { const t = `@"${p.name.toLowerCase()}"`; app.filterText = app.filterText === t ? '' : t; if (app.view === 'overview') app.view = 'list'; app.render(); } }, avatar(p, 'sm'), h('span', { class: 'grow' }, p.name))),
    h('h4', {}, 'Labels'),
    app.state.labels.map((l) => h('button', { class: `nav${app.filterText === `#"${l.name.toLowerCase()}"` ? ' active' : ''}`, onclick: () => { const t = `#"${l.name.toLowerCase()}"`; app.filterText = app.filterText === t ? '' : t; if (app.view === 'overview') app.view = 'list'; app.render(); } }, h('span', { class: 'dot', style: { background: l.colour } }), h('span', { class: 'grow' }, l.name))),
  ));
}

let optsRow = null;
function renderToolbar(view) {
  $('viewtools').replaceChildren(...VIEWS.map((v) => h('button', {
    class: `tool${v.id === view.id ? ' active' : ''}`, title: v.hint, dataset: { view: v.id }, onclick: () => app.setView(v.id),
  }, iconEl(v.icon), h('span', {}, v.name))));
  // The options are built aside and then handed to the row, which keeps them on one line: the ones a narrow
  // window cannot show go under "More options" at its end. The name of the place and the filter box always stay.
  if (!optsRow) optsRow = keepOneRow($('viewopts'), { more: $('optsMore'), keep: 2 });
  const opts = document.createElement('div');
  const keep = document.activeElement && document.activeElement.id === 'filterBox';
  const sel = keep ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
  opts.append(h('b', { class: 'scope-title', id: 'scopeTitle' }, scopeTitle()));
  let box = null;
  if (view.filterable !== false) {
    let timer;
    box = h('input', { type: 'search', id: 'filterBox', placeholder: 'Filter: words, @person, #label, due:week, is:overdue', value: app.filterText, title: 'Filter the tasks shown (F)',
      oninput: () => { clearTimeout(timer); timer = setTimeout(() => { app.filterText = box.value; app.render(); }, 180); } });
    opts.append(box);
    if (app.filterText) opts.append(h('button', { class: 'tb', title: 'Keep this filter in the side panel', dataset: { action: 'save-filter' }, onclick: () => dialogs.saveFilter() }, 'Save filter'));
  }
  if (view.options) view.options(opts);
  optsRow.set([...opts.children]);
  if (keep && box) { box.focus(); box.setSelectionRange(sel[0], sel[1]); }
}

function renderStatus(view) {
  if (!app.store) return;
  if (view) $('statusHint').textContent = view.status ? view.status() : view.hint;
  const s = summary(app.index, app.tasks('all'), app.today);
  $('statusFacts').textContent = `${s.open} open · ${s.overdue} overdue · ${s.done} done`;
  $('statusSaved').textContent = saveError ? 'Not saved' : unsaved() ? 'Saving…' : native ? 'Saved' : 'Saved in this browser';
  $('statusSaved').className = saveError ? 'bad' : '';
}

// ---- reminders and the bell ---------------------------------------------------------
function attention() {
  const idx = app.index;
  const mine = idx.live.filter((t) => t.assignee === app.me && !idx.done(t) && !idx.isSummary(t.id));
  return { overdue: mine.filter((t) => t.due && t.due < app.today), today: mine.filter((t) => t.due === app.today) };
}
function renderBell() {
  const a = attention();
  const n = a.overdue.length + a.today.length;
  $('bellCount').hidden = !n; $('bellCount').textContent = String(n);
}
function openBell() {
  const a = attention();
  const row = (t) => ({ el: h('button', { role: 'menuitem', onclick: () => { closeMenu(); app.openTask(t.id); } }, h('span', { class: 'key' }, app.index.key(t)), h('span', { class: 'grow' }, t.title), h('small', {}, fmtDate(t.due))) });
  showMenu($('btnBell'), [
    { heading: `Overdue (${a.overdue.length})` }, ...a.overdue.slice(0, 12).map(row),
    { heading: `Due today (${a.today.length})` }, ...a.today.slice(0, 12).map(row),
    ...(a.overdue.length + a.today.length ? [] : [{ el: h('div', { class: 'empty' }, 'Nothing needs you right now.') }]),
    '-', { label: app.state.settings.reminders ? 'Turn reminders off' : 'Turn reminders on', fn: () => app.commit('Reminders', (d) => d.settings({ reminders: !d.s.settings.reminders })) },
  ]);
}
function notify(title, body, taskId) {
  toast(`${title}: ${body}`, { ms: 9000, action: taskId ? { label: 'Open', fn: () => app.openTask(taskId) } : null });
  if (native) native.notify({ title, body, taskId });
}
/** Fires reminders whose time has come, and once a day says what is due. */
function checkReminders(startup = false) {
  if (!app.store || !app.state.settings.reminders) return;
  const now = new Date();
  const stamp = `${today(now)}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const due = app.index.live.filter((t) => t.reminder && t.reminder <= stamp && t.reminded !== t.reminder && !app.index.done(t));
  if (due.length) {
    app.store.commit('Reminder', (d) => { for (const t of due) d.edit('tasks', t.id).reminded = t.reminder; }, { silent: true });
    for (const t of due.slice(0, 5)) notify('Reminder', `${app.index.key(t)} ${t.title}`, t.id);
  }
  const a = attention();
  if ((startup || app.prefs.digestDay !== app.today) && app.prefs.digestDay !== app.today && a.overdue.length + a.today.length) {
    app.prefs.digestDay = app.today; app.savePrefs();
    notify('Today', [a.today.length ? `${a.today.length} due today` : '', a.overdue.length ? `${a.overdue.length} overdue` : ''].filter(Boolean).join(', '), null);
  }
}
setInterval(() => { if (!app.store) return; checkReminders(); if (app.today !== today()) app.render(); }, 30000);

// ---- moving around ---------------------------------------------------------------
app.setScope = (scope) => {
  app.scope = scope; app.selected = new Set();
  const remembered = app.prefs.views[app.scopeKey()];
  if (remembered) app.view = remembered;
  const v = VIEWS.find((x) => x.id === app.view);
  if (v && v.projectOnly && scope.kind !== 'project') app.view = 'list';
  app.render();
};
app.setView = (id) => { app.view = id; app.prefs.views[app.scopeKey()] = id; app.savePrefs(); app.render(); };
app.openTask = (id) => {
  const t = app.index.task(id);
  if (!t) return;
  app.detailId = id;
  app.render();
};
app.closeTask = () => { app.detailId = null; app.render(); };
/** Where a new task goes: the project on screen, the open task's project, or the first project. */
app.defaultProject = () => (app.project ? app.project.id : app.detailId ? app.index.task(app.detailId).projectId : (app.state.projects.find((p) => p.state === 'active') || app.state.projects[0] || {}).id);

// ---- actions (buttons, menus, shortcuts and the desktop menu all end up here) -------------
const exportName = () => (app.project ? app.project.name : app.state.name);
const actions = {
  'toggle-sidebar': () => { app.prefs.sidebar = !app.prefs.sidebar; app.savePrefs(); app.render(); },
  'new-task': () => dialogs.newTask(),
  'new-project': () => dialogs.newProject(),
  undo: () => { const l = app.store.undo(); if (l) toast(`Undone: ${l}`); },
  redo: () => { const l = app.store.redo(); if (l) toast(`Redone: ${l}`); },
  palette: () => openPalette(actions),
  bell: openBell,
  open: openWorkspace,
  'new-workspace': async () => { if (await confirmBox('Start a new workspace?', 'The workspace you have open stays saved where it is. A new, empty workspace opens in its place.', 'New workspace')) { await saveNow(); startNew(false); } },
  'start-sample': () => startNew(true),
  'start-empty': () => startNew(false),
  'save-copy': saveCopy,
  'save-and-close': async () => { await saveNow(); if (native) native.closeNow(); },
  'show-file': () => { if (native && app.path) native.showInFolder(app.path); else toast('In the browser the workspace is kept in the browser itself. Use "Save a copy" to get a file.'); },
  rename: () => dialogs.workspaceSettings(),
  import: () => dialogs.importFile(),
  'export-csv': () => dialogs.exportTasks('csv', exportName()),
  'export-xlsx': () => dialogs.exportTasks('xlsx', exportName()),
  'export-ics': () => dialogs.exportTasks('ics', exportName()),
  'export-mspdi': () => dialogs.exportTasks('mspdi', exportName()),
  print: () => { if (native) native.print(); else window.print(); },
  pdf: async () => { if (!native) { window.print(); return; } const res = await native.savePdf({ defaultPath: `${exportName()}.pdf` }); if (res) toast(`Saved ${res.name}.`); },
  settings: () => dialogs.workspaceSettings(),
  people: () => dialogs.people(),
  labels: () => dialogs.labels(),
  bin: () => dialogs.bin(),
  templates: () => dialogs.templates(),
  'project-settings': () => { if (app.project) dialogs.projectSettings(app.project.id); else toast('Choose a project in the side panel first.'); },
  shortcuts: () => dialogs.shortcuts(),
  about: () => dialogs.about(),
  filter: () => { const b = $('filterBox'); if (b) { b.focus(); b.select(); } },
  'theme-system': () => setTheme('system'), 'theme-light': () => setTheme('light'), 'theme-dark': () => setTheme('dark'),
};
for (const v of VIEWS) actions[`view-${v.id}`] = () => app.setView(v.id);
function setTheme(t) { app.prefs.theme = t; app.savePrefs(); applyTheme(); }
app.run = (name) => { if (!app.store && !['open', 'start-sample', 'start-empty', 'about', 'theme-system', 'theme-light', 'theme-dark'].includes(name)) return; const fn = actions[name]; if (fn) fn(); };

const MENUS = {
  file: () => [
    { label: 'New project…', id: 'new-project', fn: actions['new-project'] }, { label: 'Project templates…', id: 'templates', fn: actions.templates }, '-',
    { label: 'Bring in tasks from a file…', id: 'import', fn: actions.import },
    { heading: `Export ${app.project ? 'this project' : 'what is shown'}` },
    { label: 'As CSV…', id: 'export-csv', fn: actions['export-csv'] }, { label: 'As an Excel workbook…', id: 'export-xlsx', fn: actions['export-xlsx'] },
    { label: 'As calendar events (.ics)…', id: 'export-ics', fn: actions['export-ics'] },
    { label: 'As Microsoft Project XML…', id: 'export-mspdi', disabled: !app.project, fn: actions['export-mspdi'] },
    { label: 'Print…', id: 'print', hint: 'Ctrl+P', fn: actions.print }, { label: 'Save this view as PDF…', id: 'pdf', fn: actions.pdf },
    { heading: 'Workspace' },
    { label: 'Open a workspace…', id: 'open', fn: actions.open }, { label: 'New workspace', id: 'new-workspace', fn: actions['new-workspace'] },
    { label: 'Save a copy as…', id: 'save-copy', fn: actions['save-copy'] }, { label: 'Show the workspace file', id: 'show-file', fn: actions['show-file'] },
  ],
  view: () => [
    ...VIEWS.map((v, i) => ({ label: v.name, checked: app.view === v.id, hint: String(i + 1), fn: () => app.setView(v.id) })), '-',
    { label: 'Show the side panel', checked: app.prefs.sidebar, fn: actions['toggle-sidebar'] },
    { heading: 'Theme' },
    { label: 'Match this computer', checked: app.prefs.theme === 'system', fn: actions['theme-system'] }, { label: 'Light', checked: app.prefs.theme === 'light', fn: actions['theme-light'] }, { label: 'Dark', checked: app.prefs.theme === 'dark', id: 'theme-dark', fn: actions['theme-dark'] },
  ],
  more: () => [
    { label: 'People…', id: 'people', fn: actions.people }, { label: 'Labels…', id: 'labels', fn: actions.labels },
    { label: 'Project settings…', id: 'project-settings', disabled: !app.project, fn: actions['project-settings'] }, { label: 'Workspace settings…', id: 'settings', fn: actions.settings },
    '-', { label: 'Bin…', id: 'bin', fn: actions.bin }, '-',
    { label: 'Keyboard shortcuts', id: 'shortcuts', fn: actions.shortcuts }, { label: 'About InSys Tracker', id: 'about', fn: actions.about },
  ],
};

document.addEventListener('click', (e) => {
  const act = e.target.closest('[data-action]');
  if (act && !act.ownClick && actions[act.dataset.action]) { app.run(act.dataset.action); return; }
  const m = e.target.closest('[data-menu]');
  if (m && app.store && MENUS[m.dataset.menu]) showMenu(m, MENUS[m.dataset.menu]());
  const tab = e.target.closest('#sidebar .tab');
  if (tab) {
    for (const t of document.querySelectorAll('#sidebar .tab')) t.classList.toggle('active', t === tab);
    $('pane-work').hidden = tab.dataset.tab !== 'work'; $('pane-filters').hidden = tab.dataset.tab !== 'filters';
  }
});
// Links in descriptions and comments open in the browser, never inside the app.
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || a.hasAttribute('download')) return; // a file being saved in the browser build is left alone
  e.preventDefault();
  if (/^(https?|mailto):/i.test(a.href)) { if (native) native.openExternal(a.href); else window.open(a.href, '_blank', 'noopener'); }
});

document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); app.run('palette'); return; }
  if (mod && e.key.toLowerCase() === 'p') { e.preventDefault(); app.run('print'); return; }
  if (!app.store || document.querySelector('#dialogs .dlg')) return;
  if (mod && !typing && e.key.toLowerCase() === 'z') { e.preventDefault(); app.run(e.shiftKey ? 'redo' : 'undo'); return; }
  if (mod && !typing && e.key.toLowerCase() === 'y') { e.preventDefault(); app.run('redo'); return; }
  if (typing || mod || e.altKey) { if (e.key === 'Escape' && typing && e.target.id === 'filterBox') { e.target.blur(); } return; }
  if (e.key === 'Escape' && !menuOpen() && app.detailId) { app.closeTask(); return; }
  if (e.key === 'n' || e.key === 'N') { e.preventDefault(); app.run('new-task'); } else if (e.key === 'f' || e.key === '/') { e.preventDefault(); app.run('filter'); } else if (e.key === '?') app.run('shortcuts');
  else if (/^[1-8]$/.test(e.key)) app.setView(VIEWS[Number(e.key) - 1].id);
});

// ---- start -------------------------------------------------------------------------
async function boot() {
  applyTheme();
  applyIcons(document);
  window.insysApp = { app, ops, actions, saveNow, openBytes, show, views: VIEWS, isDirty: unsaved };
  if (native) {
    native.onMenu((action) => app.run(action));
    native.onOpenFile((file) => { saveNow().then(() => openBytes({ ...file, data: new Uint8Array(file.data) })); });
    native.onOpenTask((id) => { if (app.store) app.openTask(id); });
    const info = await native.ready();
    app.version = info.version; app.platform = info.platform;
    if (info.file && !info.file.error) { if (openBytes({ ...info.file, data: new Uint8Array(info.file.data) })) return; }
    else if (info.file && info.file.error) toast(`Could not open ${info.file.name}: ${info.file.error}`, { error: true });
  } else {
    app.version = 'browser';
    const saved = localStorage.getItem(LOCAL_KEY);
    if (saved) { try { show(parseWorkspace(saved)); return; } catch { /* fall through to the welcome card */ } }
  }
  draw();
}
window.addEventListener('beforeunload', () => { if (unsaved() && !native) { try { localStorage.setItem(LOCAL_KEY, serialise(app.state)); } catch { /* nothing more to do */ } } });
boot();
