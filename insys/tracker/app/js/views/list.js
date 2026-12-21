// The list: every task as a row. In a project with "My order" it is an outline
// (tasks with subtasks that open and close, and can be dragged into place).
import { h, showMenu } from '../ui.js';
import { iconEl } from '../icons.js';
import { app } from '../app.js';
import * as ops from '../core/ops.js';
import { sortTasks, groupTasks, GROUPS, SORTS, parseQuickAdd } from '../core/query.js';
import { avatar, statusPill, prioFlag, labelChips, dueText, typeIcon, progressBar, hoursText, doneToggle, fmtDate, pickStatus, pickAssignee, pickPriority, pickLabels, pickDate, pickTask } from '../widgets.js';
import * as dialogs from '../dialogs.js';

const COLS = [
  { id: 'key', name: 'Number', w: '78px' }, { id: 'status', name: 'Status', w: '124px' }, { id: 'assignee', name: 'Assignee', w: '138px' }, { id: 'priority', name: 'Priority', w: '92px' },
  { id: 'start', name: 'Start', w: '92px' }, { id: 'due', name: 'Due', w: '92px' }, { id: 'progress', name: 'Progress', w: '104px' }, { id: 'estimate', name: 'Estimate', w: '74px' },
  { id: 'logged', name: 'Logged', w: '70px' }, { id: 'points', name: 'Points', w: '62px' }, { id: 'labels', name: 'Labels', w: '160px' }, { id: 'project', name: 'Project', w: '140px' },
  { id: 'sprint', name: 'Sprint', w: '110px' }, { id: 'updated', name: 'Changed', w: '92px' },
];
const DEFAULT_COLS = ['key', 'status', 'assignee', 'priority', 'due', 'progress', 'labels'];
const DEFAULTS = { my: { group: 'due', sort: 'priority' }, all: { group: 'project', sort: 'manual' }, project: { group: 'none', sort: 'manual' }, filter: { group: 'none', sort: 'due' } };

export const settings = () => {
  const key = app.scopeKey(), d = DEFAULTS[app.scope.kind];
  return { group: app.prefs.group[key] || d.group, sort: (app.prefs.sort[key] || {}).by || d.sort, dir: (app.prefs.sort[key] || {}).dir || 1 };
};
const setGroup = (g) => { app.prefs.group[app.scopeKey()] = g; app.savePrefs(); app.render(); };
const setSort = (by, dir = 1) => { app.prefs.sort[app.scopeKey()] = { by, dir }; app.savePrefs(); app.render(); };
const columns = () => { const ids = app.prefs.columns || [...DEFAULT_COLS, ...(app.scope.kind === 'project' ? [] : ['project'])]; return COLS.filter((c) => ids.includes(c.id) && !(c.id === 'project' && app.scope.kind === 'project' && !app.prefs.columns)); };
const closed = () => new Set(app.prefs.closed);
const toggleClosed = (id) => { const s = closed(); if (s.has(id)) s.delete(id); else s.add(id); app.prefs.closed = [...s].slice(-500); app.savePrefs(); app.render(); };

/** What a task added under a group heading should start with. */
function groupDefaults(by, g) {
  if (!g || g.value === undefined) return {};
  if (by === 'assignee') return { assignee: g.value };
  if (by === 'priority') return { priority: g.value };
  if (by === 'project') return { projectId: g.value };
  if (by === 'type') return { type: g.value };
  if (by === 'sprint') return { sprint: g.value };
  if (by === 'label') return g.value ? { labels: [g.value] } : {};
  if (by === 'status') return { statusName: g.value };
  return {};
}
export function quickAdd(title, extra = {}) {
  const projectId = extra.projectId || app.defaultProject();
  if (!projectId) { dialogs.newProject(); return null; }
  const project = app.index.project(projectId);
  // "@ben #frontend !high due:fri est:4" in the name set those fields
  const quick = parseQuickAdd(title, { people: app.state.people, me: app.me, today: app.today, dayFirst: app.state.settings.dateStyle !== 'us' });
  if (!quick.title) quick.title = title;
  const input = { title: quick.title, projectId, ...extra };
  for (const k of ['assignee', 'priority', 'due', 'start', 'estimate']) if (quick[k] !== undefined) input[k] = quick[k];
  if (input.start && input.due && input.start > input.due) delete input.start;
  if (extra.statusName) { const s = project.statuses.find((x) => x.name === extra.statusName); if (s) input.status = s.id; delete input.statusName; }
  if (app.scope.kind === 'my' && input.assignee === undefined) input.assignee = app.me;
  return app.commit('Add task', (d) => { if (quick.labels.length) input.labels = [...new Set([...(input.labels || []), ...quick.labels.map((name) => ops.addLabel(d, { name }))])]; return ops.addTask(d, input); });
}

function cell(col, t) {
  const idx = app.index, r = idx.rollup(t), ids = app.selected.has(t.id) && app.selected.size > 1 ? [...app.selected] : [t.id];
  const click = (fn) => ({ onclick: (e) => { e.stopPropagation(); fn(e.currentTarget); } });
  switch (col.id) {
    case 'key': return h('span', { class: 'c key' }, idx.key(t));
    case 'status': return h('button', { class: 'c cellbtn', dataset: { cell: 'status' }, ...click((el) => pickStatus(el, ids)) }, statusPill(t));
    case 'assignee': { const u = idx.person(t.assignee); return h('button', { class: 'c cellbtn', dataset: { cell: 'assignee' }, ...click((el) => pickAssignee(el, ids)) }, avatar(u, 'sm'), h('span', { class: 'ell' }, u ? u.name : '')); }
    case 'priority': return h('button', { class: 'c cellbtn', dataset: { cell: 'priority' }, ...click((el) => pickPriority(el, ids)) }, prioFlag(t, true));
    case 'start': return h('button', { class: 'c cellbtn', dataset: { cell: 'start' }, disabled: r.summary, ...click((el) => pickDate(el, t.start, (v) => app.commit('Change start date', (d) => ops.bulkUpdate(d, ids, { start: v })), { heading: 'Start date' })) }, r.start ? fmtDate(r.start) : '');
    case 'due': return h('button', { class: 'c cellbtn', dataset: { cell: 'due' }, disabled: r.summary, ...click((el) => pickDate(el, t.due, (v) => app.commit('Change due date', (d) => ops.bulkUpdate(d, ids, { due: v })), { heading: 'Due date' })) }, dueText(t));
    case 'progress': return h('button', { class: 'c cellbtn', dataset: { cell: 'progress' }, disabled: r.summary, ...click((el) => showMenu(el, [{ heading: 'Progress' }, ...[0, 25, 50, 75, 100].map((p) => ({ label: `${p}%`, checked: r.progress === p, fn: () => app.commit('Change progress', (d) => ops.bulkUpdate(d, ids, { progress: p })) }))])) }, progressBar(r.progress), h('small', {}, `${r.progress}%`));
    case 'estimate': return h('span', { class: 'c num' }, hoursText(r.summary ? r.estimate || null : t.estimate));
    case 'logged': return h('span', { class: 'c num' }, r.logged ? hoursText(r.logged) : '');
    case 'points': return h('span', { class: 'c num' }, (r.summary ? r.points : t.points) || '');
    case 'labels': return h('button', { class: 'c cellbtn labels', dataset: { cell: 'labels' }, ...click((el) => pickLabels(el, ids)) }, labelChips(t));
    case 'project': { const p = idx.project(t.projectId); return h('span', { class: 'c ell' }, h('span', { class: 'dot', style: { background: p.colour } }), p.name); }
    case 'sprint': return h('span', { class: 'c ell' }, (idx.sprints.get(t.sprint) || {}).name || '');
    case 'updated': return h('span', { class: 'c' }, fmtDate(t.updatedAt.slice(0, 10)));
    default: return h('span', { class: 'c' });
  }
}

// The task whose name is being typed in the list. The list is drawn afresh whenever something
// changes (the clicks of a double-click open the details panel, for one), and the box must not
// vanish from under someone who is typing: row() puts it back with what was typed so far.
let renaming = null; // { id, input }
function rename(t, titleEl) {
  const before = renaming && renaming.id === t.id ? renaming.input : null;
  const input = h('input', { type: 'text', class: 'rename', value: before ? before.value : t.title });
  const mine = renaming = { id: t.id, input };
  const done = (save) => {
    if (renaming !== mine) return; // this box was replaced by a newer one, or has finished already
    renaming = null;
    if (save && input.value.trim() && input.value.trim() !== t.title) app.commit('Rename task', (d) => ops.updateTask(d, t.id, { title: input.value.trim() })); else app.render();
  };
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') input.blur(); else if (e.key === 'Escape') { input.value = t.title; input.blur(); } });
  // Leaving the box keeps the new name. A redraw also takes the focus away, just before it removes the
  // box, so wait until the redraw is over: by then row() has made a newer box and this one is void.
  input.addEventListener('blur', () => queueMicrotask(() => { if (renaming !== mine) return; if (input.isConnected) done(true); else renaming = null; }));
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('dblclick', (e) => e.stopPropagation());
  titleEl.replaceChildren(input);
  const focus = () => {
    if (renaming !== mine || !input.isConnected) return;
    input.focus();
    if (before) input.setSelectionRange(before.selectionStart, before.selectionEnd); else input.select();
  };
  if (input.isConnected) focus(); else queueMicrotask(focus); // a row being drawn is not in the window yet
}

export function taskMenu(t, at) {
  const idx = app.index;
  const ids = app.selected.has(t.id) && app.selected.size > 1 ? [...app.selected] : [t.id];
  const many = ids.length > 1;
  showMenu(at, [
    { label: 'Open', disabled: many, fn: () => app.openTask(t.id) },
    { label: 'Add a subtask', disabled: many || t.type === 'milestone', fn: () => dialogs.newTask({ parent: t.id, projectId: t.projectId }) },
    { label: 'Duplicate', disabled: many, fn: () => app.commit('Duplicate task', (d) => ops.duplicateTask(d, t.id)) },
    '-',
    { label: 'Make it a subtask of the one above', hint: 'Tab', disabled: many, fn: () => app.commit('Indent task', (d) => { if (!ops.indentTask(d, t.id)) throw new Error('There is no task above this one to put it under.'); }) },
    { label: 'Move out one level', hint: 'Shift+Tab', disabled: many || !idx.parentOf(t), fn: () => app.commit('Outdent task', (d) => ops.outdentTask(d, t.id)) },
    { label: 'Make it wait for another task…', disabled: many, fn: async () => { const pred = await pickTask({ title: `What must finish before "${t.title}" starts?`, allow: (x) => x.id !== t.id }); if (pred) app.commit('Link tasks', (d) => ops.addDependency(d, t.id, pred)); } },
    { label: 'Move to another project…', disabled: app.state.projects.length < 2, fn: () => dialogs.moveToProject(ids) },
    '-',
    { label: many ? `Delete ${ids.length} tasks` : 'Delete', hint: 'Del', fn: () => deleteTasks(ids) },
  ]);
}
export function deleteTasks(ids) {
  const n = app.commit(ids.length > 1 ? 'Delete tasks' : 'Delete task', (d) => ops.deleteTasks(d, ids));
  if (n) app.toast(`${n === 1 ? 'Task' : `${n} tasks`} moved to the bin.`, { action: { label: 'Undo', fn: () => app.store.undo() } });
}

let dragId = null, lastClicked = null;

function row(t, cols, { depth = 0, summary = false, outline = false, order }) {
  const idx = app.index;
  const done = idx.done(t);
  const kids = idx.children(t.id).length;
  const title = h('span', { class: 'title', ondblclick: (e) => { e.stopPropagation(); rename(t, title); } }, t.title);
  if (renaming && renaming.id === t.id) rename(t, title);
  const el = h('div', {
    class: `row${done ? ' done' : ''}${app.detailId === t.id ? ' open' : ''}${app.selected.has(t.id) ? ' sel' : ''}${summary ? ' group' : ''}`, tabindex: 0, role: 'row', dataset: { id: t.id, key: idx.key(t) },
    onclick: () => app.openTask(t.id),
    oncontextmenu: (e) => { e.preventDefault(); taskMenu(t, { x: e.clientX, y: e.clientY }); },
    onkeydown: (e) => {
      if (e.target !== el) return;
      const move = (dir) => { const rows = [...el.closest('.list').querySelectorAll('.row')]; const next = rows[rows.indexOf(el) + dir]; if (next) next.focus(); };
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); app.openTask(t.id); } else if (e.key === ' ') { e.preventDefault(); el.querySelector('.donebox').click(); app.focusAfter = `.row[data-id="${t.id}"]`; }
      else if (e.key === 'F2' || e.key === 'e') { e.preventDefault(); rename(t, title); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteTasks(app.selected.has(t.id) ? [...app.selected] : [t.id]); }
      else if (e.key === 'Tab' && outline) { e.preventDefault(); app.focusAfter = `.row[data-id="${t.id}"]`; app.commit(e.shiftKey ? 'Outdent task' : 'Indent task', (d) => (e.shiftKey ? ops.outdentTask(d, t.id) : ops.indentTask(d, t.id))); }
      else if (e.key === 'x') { e.preventDefault(); if (app.selected.has(t.id)) app.selected.delete(t.id); else app.selected.add(t.id); app.focusAfter = `.row[data-id="${t.id}"]`; app.render(); }
    },
  },
  h('span', { class: 'c check' }, h('input', { type: 'checkbox', checked: app.selected.has(t.id), title: 'Select', 'aria-label': `Select ${t.title}`, onclick: (e) => {
    e.stopPropagation();
    if (e.shiftKey && lastClicked != null && order) { const a = order.indexOf(lastClicked), b = order.indexOf(t.id); if (a >= 0 && b >= 0) for (const id of order.slice(Math.min(a, b), Math.max(a, b) + 1)) app.selected.add(id); }
    else if (e.target.checked) app.selected.add(t.id); else app.selected.delete(t.id);
    lastClicked = t.id; app.render();
  } })),
  h('span', { class: 'c name', style: { paddingLeft: `${depth * 20}px` } },
    outline ? (kids ? h('button', { class: `twist${closed().has(t.id) ? '' : ' open'}`, title: closed().has(t.id) ? 'Show subtasks' : 'Hide subtasks', onclick: (e) => { e.stopPropagation(); toggleClosed(t.id); } }, iconEl('caret')) : h('span', { class: 'twist none' })) : null,
    doneToggle(t), typeIcon(t), title,
    !outline && kids ? h('span', { class: 'meta', title: `${kids} subtasks` }, iconEl('subtasks'), String(kids)) : null,
    t.checklist.length ? h('span', { class: 'meta', title: 'Checklist' }, iconEl('checklist'), `${t.checklist.filter((c) => c.done).length}/${t.checklist.length}`) : null,
    t.comments.length ? h('span', { class: 'meta', title: 'Comments' }, iconEl('comment'), String(t.comments.length)) : null,
    t.recur ? h('span', { class: 'meta', title: 'Repeats' }, iconEl('repeat')) : null,
    t.deps.some((d) => { const p = idx.task(d.id); return p && !p.deletedAt && !idx.done(p); }) && !done ? h('span', { class: 'meta wait', title: 'Waiting for another task' }, iconEl('clock')) : null,
  ),
  cols.map((c) => cell(c, t)));
  if (outline) {
    el.draggable = true;
    el.addEventListener('dragstart', (e) => { dragId = t.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); el.classList.add('dragging'); });
    el.addEventListener('dragend', () => { dragId = null; el.classList.remove('dragging'); for (const x of document.querySelectorAll('.drop-before,.drop-after,.drop-into')) x.classList.remove('drop-before', 'drop-after', 'drop-into'); });
    const where = (e) => { const r = el.getBoundingClientRect(); const y = (e.clientY - r.top) / r.height; return y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'into'; };
    el.addEventListener('dragover', (e) => { if (!dragId || dragId === t.id) return; e.preventDefault(); el.classList.remove('drop-before', 'drop-after', 'drop-into'); el.classList.add(`drop-${where(e)}`); });
    el.addEventListener('dragleave', () => el.classList.remove('drop-before', 'drop-after', 'drop-into'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      const id = dragId, pos = where(e);
      if (!id || id === t.id) return;
      app.commit('Move task', (d) => {
        if (d.task(id).projectId !== t.projectId) throw new Error('Drag within one project. To move a task to another project, right-click it.');
        if (pos === 'into') { ops.moveTask(d, id, { parent: t.id }); return; }
        const sibs = d.all('tasks').filter((x) => x.projectId === t.projectId && !x.deletedAt && (x.parent || null) === (t.parent || null) && x.id !== id).sort((a, b) => a.order - b.order);
        ops.moveTask(d, id, { parent: t.parent || null, index: sibs.findIndex((x) => x.id === t.id) + (pos === 'after' ? 1 : 0) });
      });
    });
  }
  return el;
}

function adder(placeholder, extra, key) {
  const input = h('input', { type: 'text', class: 'adder', placeholder, dataset: { adder: key }, 'aria-label': placeholder,
    onkeydown: (e) => {
      if (e.key === 'Escape') { input.value = ''; input.blur(); return; }
      if (e.key !== 'Enter' || !input.value.trim()) return;
      e.preventDefault();
      app.focusAfter = `.adder[data-adder="${key}"]`;
      quickAdd(input.value.trim(), extra);
    } });
  return h('div', { class: 'addrow' }, iconEl('plus'), input);
}

function bulkBar() {
  const ids = [...app.selected];
  const btn = (label, fn, id) => h('button', { class: 'tb', dataset: { bulk: id }, onclick: (e) => fn(e.currentTarget) }, label);
  return h('div', { class: 'bulk' }, h('b', {}, `${ids.length} selected`),
    btn('Status', (el) => pickStatus(el, ids), 'status'), btn('Assignee', (el) => pickAssignee(el, ids), 'assignee'), btn('Priority', (el) => pickPriority(el, ids), 'priority'),
    btn('Due date', (el) => pickDate(el, null, (v) => app.commit('Change due date', (d) => ops.bulkUpdate(d, ids, { due: v })), { heading: 'Due date' }), 'due'),
    btn('Labels', (el) => pickLabels(el, ids), 'labels'),
    btn('Move…', () => dialogs.moveToProject(ids), 'move'), btn('Delete', () => deleteTasks(ids), 'delete'),
    h('span', { class: 'grow' }), btn('Clear', () => { app.selected.clear(); app.render(); }, 'clear'));
}

export const list = {
  id: 'list', name: 'List', icon: 'list', hint: 'Every task as a row. Click a cell to change it, double-click a name to rename.',
  options(el) {
    const s = settings();
    el.append(
      h('label', { class: 'opt' }, 'Group', h('select', { id: 'optGroup', onchange: (e) => setGroup(e.target.value) }, GROUPS.filter((g) => !(g.id === 'project' && app.scope.kind === 'project')).map((g) => h('option', { value: g.id, selected: g.id === s.group }, g.name)))),
      h('label', { class: 'opt' }, 'Sort', h('select', { id: 'optSort', onchange: (e) => setSort(e.target.value, s.dir) }, SORTS.map((x) => h('option', { value: x.id, selected: x.id === s.sort }, x.name)))),
      h('button', { class: 'tb', title: s.dir === 1 ? 'Smallest or earliest first. Click to reverse' : 'Largest or latest first. Click to reverse', disabled: s.sort === 'manual', onclick: () => setSort(s.sort, -s.dir) }, iconEl(s.dir === 1 ? 'up' : 'down')),
      h('label', { class: 'opt check' }, h('input', { type: 'checkbox', id: 'optDone', checked: app.prefs.showDone, onchange: (e) => { app.prefs.showDone = e.target.checked; app.savePrefs(); app.render(); } }), 'Show finished'),
      h('button', { class: 'tb', title: 'Choose the columns', dataset: { action: 'columns' }, onclick: (e) => {
        const on = new Set(columns().map((c) => c.id));
        showMenu(e.currentTarget, [{ heading: 'Columns' }, ...COLS.map((c) => ({ label: c.name, checked: on.has(c.id), fn: () => { if (on.has(c.id)) on.delete(c.id); else on.add(c.id); app.prefs.columns = COLS.filter((x) => on.has(x.id)).map((x) => x.id); app.savePrefs(); app.render(); } })),
          '-', { label: 'Back to the usual columns', fn: () => { app.prefs.columns = null; app.savePrefs(); app.render(); } }]);
      } }, 'Columns'),
    );
  },
  status() { return app.selected.size ? 'Choose what to change for the ticked tasks in the bar above the list.' : 'Click a cell to change it. Double-click a name to rename. Right-click a task for more.'; },
  render(stage) {
    // a task that was being renamed and is no longer in the list (finished, filtered out) is not being renamed any more
    queueMicrotask(() => { if (renaming && !renaming.input.isConnected) renaming = null; });
    const idx = app.index, s = settings(), cols = columns();
    const tasks = app.tasks(app.prefs.showDone ? 'all' : 'open');
    const outline = app.scope.kind === 'project' && s.group === 'none' && s.sort === 'manual';
    const grid = `34px minmax(0, 1fr) ${cols.map((c) => c.w).join(' ')}`;
    const minw = `${34 + 300 + cols.reduce((n, c) => n + parseInt(c.w, 10), 0)}px`;
    const head = h('div', { class: 'row head', role: 'row' },
      h('span', { class: 'c check' }, h('input', { type: 'checkbox', title: 'Select all', checked: tasks.length > 0 && tasks.every((t) => app.selected.has(t.id)), onclick: (e) => { if (e.target.checked) for (const t of tasks) app.selected.add(t.id); else app.selected.clear(); app.render(); } })),
      h('button', { class: 'c hbtn', onclick: () => setSort('title', s.sort === 'title' ? -s.dir : 1) }, 'Task', s.sort === 'title' ? iconEl(s.dir === 1 ? 'up' : 'down') : null),
      cols.map((c) => { const sortable = SORTS.some((x) => x.id === c.id); return h('button', { class: 'c hbtn', disabled: !sortable, onclick: () => setSort(c.id, s.sort === c.id ? -s.dir : 1) }, c.name, s.sort === c.id ? iconEl(s.dir === 1 ? 'up' : 'down') : null); }));
    const body = h('div', { class: 'rows', role: 'rowgroup' });
    let shown = 0;
    if (outline) {
      const want = new Set(tasks.map((t) => t.id));
      for (const t of tasks) for (const a of idx.ancestors(t)) want.add(a.id); // keep the path to every match
      const rows = idx.outline(app.scope.id, closed()).filter((r) => want.has(r.task.id));
      const order = rows.map((r) => r.task.id);
      for (const r of rows) body.append(row(r.task, cols, { depth: r.depth, summary: r.summary, outline: true, order }));
      shown = rows.length;
      body.append(adder('Add a task and press Enter', { projectId: app.scope.id }, 'end'));
    } else {
      const groups = groupTasks(idx, tasks, s.group, app.ctx());
      for (const g of groups) {
        const sorted = s.sort === 'manual' ? [...g.tasks].sort((a, b) => (a.projectId === b.projectId ? idx.outline(a.projectId).findIndex((r) => r.task.id === a.id) - idx.outline(b.projectId).findIndex((r) => r.task.id === b.id) : 0)) : sortTasks(idx, g.tasks, s.sort, s.dir);
        const key = `g-${g.id}`;
        const shut = closed().has(key);
        if (s.group !== 'none') body.append(h('div', { class: 'ghead', dataset: { group: g.name } },
          h('button', { class: `twist${shut ? '' : ' open'}`, onclick: () => toggleClosed(key) }, iconEl('caret')),
          g.colour ? h('span', { class: 'dot', style: { background: g.colour } }) : null, h('b', {}, g.name), h('span', { class: 'count' }, String(g.tasks.length))));
        if (shut) continue;
        const order = sorted.map((t) => t.id);
        for (const t of sorted.slice(0, 1500)) body.append(row(t, cols, { order }));
        shown += sorted.length;
        if (s.group !== 'due') body.append(adder(s.group === 'none' ? 'Add a task and press Enter' : `Add a task to ${g.name || 'this group'}`, groupDefaults(s.group, g), key));
      }
      if (!groups.length || (s.group !== 'none' && !tasks.length)) body.append(adder('Add a task and press Enter', {}, 'end'));
    }
    const empty = !shown ? h('div', { class: 'empty big' }, app.filterText ? 'No task matches this filter.' : app.scope.kind === 'my' ? 'Nothing is assigned to you. Enjoy the quiet, or add a task below.' : 'No tasks here yet. Type one below and press Enter.') : null;
    if (app.selected.size) stage.append(bulkBar());
    stage.append(h('div', { class: 'list', role: 'table', dataset: { scroll: 'list' }, style: { '--grid': grid, '--minw': minw } }, head, empty, body));
  },
};
