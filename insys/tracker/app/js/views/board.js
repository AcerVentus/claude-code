// The board: tasks as cards in columns. Drag a card to change its status (or its
// assignee or priority, depending on what the columns stand for).
import { h } from '../ui.js';
import { iconEl } from '../icons.js';
import { app } from '../app.js';
import * as ops from '../core/ops.js';
import { PRIORITIES, statusOf } from '../core/model.js';
import { avatar, prioFlag, labelChips, dueText, typeIcon, progressBar, CAT_COLOUR } from '../widgets.js';
import { quickAdd, taskMenu } from './list.js';

let dragId = null;

/** The columns for the current scope: [{ id, name, colour, wip, accepts(t), drop(d, id, beforeId), add }]. */
function columns(tasks) {
  const idx = app.index, by = app.prefs.boardBy;
  if (by === 'assignee') {
    const people = app.state.people.filter((p) => p.active || tasks.some((t) => t.assignee === p.id));
    return [...people.map((p) => ({ id: p.id, name: p.name, person: p, has: (t) => t.assignee === p.id, drop: (d, id) => ops.updateTask(d, id, { assignee: p.id }), add: { assignee: p.id } })),
      { id: 'none', name: 'Unassigned', person: null, has: (t) => !t.assignee || !idx.person(t.assignee), drop: (d, id) => ops.updateTask(d, id, { assignee: null }), add: { assignee: null } }];
  }
  if (by === 'priority') return PRIORITIES.map((p) => ({ id: p.id, name: p.name, colour: p.colour, has: (t) => t.priority === p.id, drop: (d, id) => ops.updateTask(d, id, { priority: p.id }), add: { priority: p.id } }));
  if (app.project) return app.project.statuses.map((s) => ({ id: s.id, name: s.name, colour: CAT_COLOUR[s.category], wip: s.wip, has: (t) => t.status === s.id, drop: (d, id, before) => ops.boardMove(d, id, s.id, before), add: { status: s.id } }));
  // Several projects: one column per status name, in workflow order.
  const names = new Map();
  for (const p of app.state.projects) p.statuses.forEach((s, i) => { const k = s.name.toLowerCase(); if (!names.has(k)) names.set(k, { name: s.name, category: s.category, rank: ['todo', 'doing', 'done'].indexOf(s.category) * 100 + i }); });
  const used = new Set(tasks.map((t) => statusOf(idx.project(t.projectId), t).name.toLowerCase()));
  return [...names.entries()].filter(([k, v]) => used.has(k) || ['to do', 'in progress', 'done'].includes(k) || v.rank % 100 === 0).sort((a, b) => a[1].rank - b[1].rank).map(([k, v]) => ({
    id: k, name: v.name, colour: CAT_COLOUR[v.category], has: (t) => statusOf(idx.project(t.projectId), t).name.toLowerCase() === k,
    drop: (d, id, before) => {
      const p = d.project(d.task(id).projectId);
      const s = p.statuses.find((x) => x.name.toLowerCase() === k) || p.statuses.find((x) => x.category === v.category);
      if (!s) throw new Error(`${p.name} has no "${v.name}" status.`);
      ops.boardMove(d, id, s.id, before && d.task(before) && d.task(before).projectId === p.id ? before : null);
    },
    add: { statusName: v.name },
  }));
}

function card(t) {
  const idx = app.index, done = idx.done(t), parent = idx.parentOf(t);
  const wait = !done && t.deps.some((d) => { const p = idx.task(d.id); return p && !p.deletedAt && !idx.done(p); });
  const el = h('div', {
    class: `kcard${done ? ' done' : ''}${app.detailId === t.id ? ' open' : ''}`, tabindex: 0, draggable: true, dataset: { id: t.id, key: idx.key(t) },
    onclick: () => app.openTask(t.id), onkeydown: (e) => { if (e.key === 'Enter') app.openTask(t.id); },
    oncontextmenu: (e) => { e.preventDefault(); taskMenu(t, { x: e.clientX, y: e.clientY }); },
    ondragstart: (e) => { dragId = t.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); requestAnimationFrame(() => el.classList.add('dragging')); },
    ondragend: () => { dragId = null; el.classList.remove('dragging'); for (const x of document.querySelectorAll('.kcol.over, .kcard.before')) x.classList.remove('over', 'before'); },
  },
  t.labels.length ? h('div', { class: 'klabels' }, labelChips(t)) : null,
  parent ? h('small', { class: 'kparent ell' }, parent.title) : null,
  h('div', { class: 'ktitle' }, t.title),
  t.progress > 0 && !done ? progressBar(t.progress, 'wide thin') : null,
  h('div', { class: 'kfoot' }, typeIcon(t), h('span', { class: 'key' }, idx.key(t)), prioFlag(t),
    wait ? h('span', { class: 'meta wait', title: 'Waiting for another task' }, iconEl('clock')) : null,
    t.checklist.length ? h('span', { class: 'meta', title: 'Checklist' }, iconEl('checklist'), `${t.checklist.filter((c) => c.done).length}/${t.checklist.length}`) : null,
    t.comments.length ? h('span', { class: 'meta', title: 'Comments' }, iconEl('comment'), String(t.comments.length)) : null,
    t.points != null ? h('span', { class: 'pts', title: 'Points' }, String(t.points)) : null,
    h('span', { class: 'grow' }), dueText(t), avatar(idx.person(t.assignee), 'sm')));
  return el;
}

function column(col, tasks, lane = null) {
  const idx = app.index;
  const mine = tasks.filter(col.has).sort((a, b) => a.rank - b.rank || a.order - b.order);
  const over = col.wip && mine.length > col.wip;
  const body = h('div', { class: 'kbody' }, mine.map(card));
  const input = h('input', { type: 'text', class: 'adder', placeholder: 'Add a card', 'aria-label': `Add a card to ${col.name}`, dataset: { adder: `col-${col.id}${lane ? `-${lane.id}` : ''}` },
    onkeydown: (e) => { if (e.key === 'Escape') { input.value = ''; input.blur(); } if (e.key !== 'Enter' || !input.value.trim()) return; app.focusAfter = `.adder[data-adder="${input.dataset.adder}"]`; quickAdd(input.value.trim(), { ...col.add, ...(lane ? lane.add : {}) }); } });
  const el = h('div', { class: `kcol${over ? ' overlimit' : ''}`, dataset: { column: col.name },
    ondragover: (e) => {
      if (!dragId) return;
      e.preventDefault();
      el.classList.add('over');
      for (const x of el.querySelectorAll('.kcard.before')) x.classList.remove('before');
      const after = [...body.querySelectorAll('.kcard:not(.dragging)')].find((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
      if (after) after.classList.add('before');
    },
    ondragleave: (e) => { if (!el.contains(e.relatedTarget)) { el.classList.remove('over'); for (const x of el.querySelectorAll('.kcard.before')) x.classList.remove('before'); } },
    ondrop: (e) => {
      e.preventDefault();
      const id = dragId, before = el.querySelector('.kcard.before');
      if (!id) return;
      app.commit('Move card', (d) => { col.drop(d, id, before ? before.dataset.id : null); if (lane) lane.drop(d, id); });
    },
  },
  lane ? null : h('div', { class: 'khead' }, col.person !== undefined ? avatar(col.person, 'sm') : h('span', { class: 'dot', style: { background: col.colour } }), h('b', { class: 'grow ell' }, col.name),
    h('span', { class: 'count', title: col.wip ? `Limit: ${col.wip}` : 'Cards in this column' }, col.wip ? `${mine.length} / ${col.wip}` : String(mine.length))),
  body, h('div', { class: 'addrow' }, iconEl('plus'), input));
  return el;
}

export const board = {
  id: 'board', name: 'Board', icon: 'board', hint: 'Drag a card to another column to change it.',
  options(el) {
    const p = app.prefs;
    const set = (k) => (e) => { p[k] = e.target.value; app.savePrefs(); app.render(); };
    el.append(
      h('label', { class: 'opt' }, 'Columns', h('select', { id: 'optBoardBy', onchange: set('boardBy') }, [['status', 'Status'], ['assignee', 'Assignee'], ['priority', 'Priority']].map(([v, l]) => h('option', { value: v, selected: p.boardBy === v }, l)))),
      h('label', { class: 'opt' }, 'Rows', h('select', { id: 'optLanes', onchange: set('lanes') }, [['none', 'None'], ['assignee', 'Assignee'], ['priority', 'Priority'], ['project', 'Project']].filter(([v]) => v !== p.boardBy && !(v === 'project' && app.project)).map(([v, l]) => h('option', { value: v, selected: p.lanes === v }, l)))),
      h('label', { class: 'opt check' }, h('input', { type: 'checkbox', id: 'optDone', checked: p.showDone, onchange: (e) => { p.showDone = e.target.checked; app.savePrefs(); app.render(); } }), 'Show finished'));
  },
  status() { return 'Drag a card to another column to change it. Right-click a card for more.'; },
  render(stage) {
    const idx = app.index;
    // Cards are tasks you can do: a task with subtasks is shown through its subtasks.
    let tasks = app.tasks('all').filter((t) => !idx.isSummary(t.id));
    const byStatus = app.prefs.boardBy === 'status';
    if (!app.prefs.showDone && !byStatus) tasks = tasks.filter((t) => !idx.done(t));
    let cols = columns(tasks);
    // On a status board "Show finished" off folds the done columns to their newest few cards.
    const hidden = new Map();
    if (byStatus && !app.prefs.showDone) {
      const recent = new Set(tasks.filter((t) => idx.done(t)).sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || '')).slice(0, 8).map((t) => t.id));
      const before = tasks.length;
      tasks = tasks.filter((t) => !idx.done(t) || recent.has(t.id));
      hidden.set('n', before - tasks.length);
    }
    let lanes = null;
    const lb = app.prefs.lanes === app.prefs.boardBy || (app.prefs.lanes === 'project' && app.project) ? 'none' : app.prefs.lanes;
    if (lb === 'assignee') lanes = [...app.state.people.filter((p) => tasks.some((t) => t.assignee === p.id)).map((p) => ({ id: p.id, name: p.name, person: p, has: (t) => t.assignee === p.id, drop: (d, id) => ops.updateTask(d, id, { assignee: p.id }), add: { assignee: p.id } })),
      { id: 'none', name: 'Unassigned', person: null, has: (t) => !t.assignee || !idx.person(t.assignee), drop: (d, id) => ops.updateTask(d, id, { assignee: null }), add: { assignee: null } }];
    else if (lb === 'priority') lanes = PRIORITIES.map((p) => ({ id: p.id, name: `${p.name} priority`, colour: p.colour, has: (t) => t.priority === p.id, drop: (d, id) => ops.updateTask(d, id, { priority: p.id }), add: { priority: p.id } }));
    else if (lb === 'project') lanes = app.state.projects.filter((p) => tasks.some((t) => t.projectId === p.id)).map((p) => ({ id: p.id, name: p.name, colour: p.colour, has: (t) => t.projectId === p.id, drop: (d, id) => { if (d.task(id).projectId !== p.id) throw new Error('To move a card to another project, right-click it.'); }, add: { projectId: p.id } }));
    const wrap = h('div', { class: `board${lanes ? ' lanes' : ''}`, dataset: { scroll: 'board' }, style: { '--cols': cols.length } });
    if (!lanes) wrap.append(h('div', { class: 'krow' }, cols.map((c) => column(c, tasks))));
    else {
      wrap.append(h('div', { class: 'krow heads' }, cols.map((c) => { const n = tasks.filter(c.has).length; return h('div', { class: `khead${c.wip && n > c.wip ? ' overlimit' : ''}` }, c.person !== undefined ? avatar(c.person, 'sm') : h('span', { class: 'dot', style: { background: c.colour } }), h('b', { class: 'grow ell' }, c.name), h('span', { class: 'count' }, c.wip ? `${n} / ${c.wip}` : String(n))); })));
      for (const lane of lanes) {
        const mine = tasks.filter(lane.has);
        if (!mine.length && lane.id === 'none') continue;
        wrap.append(h('div', { class: 'klane', dataset: { lane: lane.name } }, lane.person !== undefined ? avatar(lane.person, 'sm') : h('span', { class: 'dot', style: { background: lane.colour } }), h('b', {}, lane.name), h('span', { class: 'count' }, String(mine.length))),
          h('div', { class: 'krow' }, cols.map((c) => column(c, mine, lane))));
      }
    }
    stage.append(wrap);
    if (hidden.get('n')) stage.append(h('div', { class: 'board-note' }, `${hidden.get('n')} older finished task${hidden.get('n') === 1 ? ' is' : 's are'} hidden. Tick "Show finished" to see ${hidden.get('n') === 1 ? 'it' : 'them'}.`));
  },
};
