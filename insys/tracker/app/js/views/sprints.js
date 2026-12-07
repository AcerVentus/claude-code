// Sprints: plan work in short rounds. A backlog, sprints you fill from it, one running
// sprint with its burndown, and what earlier sprints got done.
import { h, showMenu, formDialog, confirmBox } from '../ui.js';
import { iconEl } from '../icons.js';
import { app } from '../app.js';
import * as ops from '../core/ops.js';
import { burndown, velocity } from '../core/reports.js';
import { isDate, diffDays } from '../core/dates.js';
import { avatar, statusPill, prioFlag, doneToggle, typeIcon, fmtDate, progressBar } from '../widgets.js';
import { lines, columns } from '../charts.js';
import { quickAdd, taskMenu } from './list.js';

let dragId = null;

async function editSprint(projectId, sprint = null) {
  const cal = app.index.cal;
  const others = app.state.sprints.filter((x) => x.projectId === projectId && x.end).map((x) => x.end).sort();
  const start = sprint ? sprint.start : cal.snap(others.length && others[others.length - 1] >= app.today ? cal.add(others[others.length - 1], 1) : app.today);
  const v = await formDialog({
    title: sprint ? `Edit ${sprint.name}` : 'New sprint', okLabel: sprint ? 'Save' : 'Add sprint',
    fields: [{ name: 'name', label: 'Name', value: sprint ? sprint.name : `Sprint ${app.state.sprints.filter((x) => x.projectId === projectId).length + 1}` },
      { name: 'start', label: 'Starts', type: 'date', value: start || '' }, { name: 'end', label: 'Ends', type: 'date', value: sprint ? sprint.end || '' : cal.end(start, 10) },
      { name: 'goal', label: 'Goal: what should be true at the end?', type: 'textarea', value: sprint ? sprint.goal : '' }],
    validate: (x) => (!x.name.trim() ? 'Give the sprint a name.' : (x.start && !isDate(x.start)) || (x.end && !isDate(x.end)) ? 'Check the dates.' : x.start && x.end && x.end < x.start ? 'The sprint ends before it starts.' : null),
  });
  if (!v) return;
  const patch = { name: v.name.trim(), start: v.start || null, end: v.end || null, goal: v.goal };
  app.commit(sprint ? 'Edit sprint' : 'New sprint', (d) => (sprint ? ops.updateSprint(d, sprint.id, patch) : ops.addSprint(d, projectId, patch)));
}
async function complete(sprint, tasks) {
  const idx = app.index;
  const open = tasks.filter((t) => !idx.done(t));
  const next = app.state.sprints.filter((x) => x.projectId === sprint.projectId && x.state === 'planned');
  let moveTo = null;
  if (open.length) {
    const v = await formDialog({ title: `Complete ${sprint.name}`, okLabel: 'Complete sprint', fields: [{ type: 'info', text: `${tasks.length - open.length} of ${tasks.length} tasks are done. ${open.length} ${open.length === 1 ? 'is' : 'are'} not finished.` },
      { name: 'to', label: 'Move the unfinished tasks to', type: 'select', value: next.length ? next[0].id : '', options: [...next.map((x) => ({ value: x.id, label: x.name })), { value: '', label: 'The backlog' }] }] });
    if (!v) return;
    moveTo = v.to || null;
  } else if (!(await confirmBox(`Complete ${sprint.name}?`, `All ${tasks.length} tasks are done. Nice work.`, 'Complete sprint'))) return;
  app.commit('Complete sprint', (d) => ops.completeSprint(d, sprint.id, moveTo));
  app.toast(`${sprint.name} is complete.`);
}

function line(t) {
  const idx = app.index;
  return h('div', { class: `tline${idx.done(t) ? ' done' : ''}${app.detailId === t.id ? ' open' : ''}`, draggable: true, dataset: { id: t.id, key: idx.key(t) }, onclick: () => app.openTask(t.id),
    oncontextmenu: (e) => { e.preventDefault(); taskMenu(t, { x: e.clientX, y: e.clientY }); },
    ondragstart: (e) => { dragId = t.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); }, ondragend: () => { dragId = null; for (const x of document.querySelectorAll('.sbox.over')) x.classList.remove('over'); } },
  doneToggle(t), typeIcon(t), h('span', { class: 'key' }, idx.key(t)), h('span', { class: 'grow ell' }, t.title), statusPill(t), prioFlag(t),
  h('span', { class: 'pts', title: 'Points' }, t.points != null ? String(t.points) : '–'), avatar(idx.person(t.assignee), 'sm'),
  h('button', { class: 'mini', title: 'Move to a sprint or the backlog', dataset: { action: 'move-sprint' }, onclick: (e) => {
    e.stopPropagation();
    showMenu(e.currentTarget, [{ heading: 'Move to' }, ...app.state.sprints.filter((x) => x.projectId === t.projectId && x.state !== 'done').map((x) => ({ label: x.name, checked: t.sprint === x.id, fn: () => app.commit('Move to sprint', (d) => ops.updateTask(d, t.id, { sprint: x.id })) })),
      { label: 'Backlog', checked: !t.sprint, fn: () => app.commit('Move to backlog', (d) => ops.updateTask(d, t.id, { sprint: null })) }]);
  } }, iconEl('right')));
}
/** A box of tasks that cards can be dropped on: a sprint or the backlog. */
function box(sprintId, head, tasks, extra = null, addKey = null) {
  const pts = tasks.reduce((n, t) => n + (t.points || 0), 0);
  const input = addKey ? h('input', { type: 'text', class: 'adder', placeholder: sprintId ? 'Add a task to this sprint' : 'Add a task to the backlog', dataset: { adder: addKey },
    onkeydown: (e) => { if (e.key !== 'Enter' || !input.value.trim()) return; app.focusAfter = `.adder[data-adder="${addKey}"]`; quickAdd(input.value.trim(), { projectId: app.project.id, sprint: sprintId }); } }) : null;
  const el = h('section', { class: 'sbox', dataset: { sprint: sprintId || 'backlog' },
    ondragover: (e) => { if (dragId) { e.preventDefault(); el.classList.add('over'); } }, ondragleave: (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('over'); },
    ondrop: (e) => { e.preventDefault(); el.classList.remove('over'); const id = dragId; if (id && (app.index.task(id).sprint || null) !== sprintId) app.commit(sprintId ? 'Move to sprint' : 'Move to backlog', (d) => ops.updateTask(d, id, { sprint: sprintId })); } },
  h('div', { class: 'shead' }, head, h('span', { class: 'count' }, `${tasks.length} task${tasks.length === 1 ? '' : 's'}${pts ? `, ${pts} points` : ''}`)),
  extra,
  h('div', { class: 'tlines' }, tasks.map(line), tasks.length ? null : h('p', { class: 'placeholder' }, sprintId ? 'Drag tasks here from the backlog, or use the arrow on a task.' : 'The backlog is empty.')),
  input ? h('div', { class: 'addrow' }, iconEl('plus'), input) : null);
  return el;
}

export const sprints = {
  id: 'sprints', name: 'Sprints', icon: 'sprint', hint: 'Plan work in short rounds: fill a sprint from the backlog, start it, and watch the burndown.', projectOnly: true,
  options(el) {
    if (app.project) el.append(h('button', { class: 'tb', dataset: { action: 'new-sprint' }, onclick: () => editSprint(app.project.id) }, iconEl('plus'), 'New sprint'));
  },
  status() { return 'Drag tasks between the backlog and a sprint. Start a sprint when it is filled.'; },
  render(stage) {
    const idx = app.index, project = app.project;
    if (!project) {
      const list = app.state.projects.filter((p) => p.state !== 'archived');
      stage.append(h('div', { class: 'empty big' }, h('p', {}, 'Sprints belong to a project. Choose one:'), h('div', { class: 'pickrow' }, list.map((p) => h('button', { onclick: () => app.setScope({ kind: 'project', id: p.id }) }, h('span', { class: 'dot', style: { background: p.colour } }), p.name))), list.length ? null : h('p', {}, 'There are no projects yet.')));
      return;
    }
    const typed = new Set(app.tasks('all').map((t) => t.id));
    const leaves = idx.tasksOf(project.id).filter((t) => !idx.isSummary(t.id) && typed.has(t.id)).sort((a, b) => a.rank - b.rank || a.order - b.order);
    const all = app.state.sprints.filter((x) => x.projectId === project.id);
    const of = (id) => leaves.filter((t) => t.sprint === id);
    const active = all.find((x) => x.state === 'active');
    const out = h('div', { class: 'sprints', dataset: { scroll: 'sprints' } });
    if (active) {
      const tasks = of(active.id), done = tasks.filter((t) => idx.done(t));
      const unit = tasks.some((t) => t.points) ? 'points' : 'tasks';
      const bd = burndown(idx, tasks, active.start, active.end, app.today, unit);
      const left = diffDays(app.today, active.end);
      out.append(box(active.id, [h('span', { class: 'health on-track' }, 'Running'), h('b', {}, active.name), h('small', {}, `${fmtDate(active.start)} to ${fmtDate(active.end)} · ${left < 0 ? `ended ${-left} day${left === -1 ? '' : 's'} ago` : left === 0 ? 'ends today' : `${idx.cal.count(app.today, active.end)} working days left`}`), h('span', { class: 'grow' }),
        h('button', { class: 'tb', onclick: () => editSprint(project.id, active) }, 'Edit'), h('button', { class: 'tb primary', dataset: { action: 'complete-sprint' }, onclick: () => complete(active, tasks) }, 'Complete sprint')], tasks,
      h('div', { class: 'sactive' },
        h('div', { class: 'sfacts' }, active.goal ? h('p', { class: 'goal' }, h('b', {}, 'Goal: '), active.goal) : null,
          h('div', { class: 'meter' }, h('div', {}, h('span', {}, 'Tasks done'), progressBar(tasks.length ? Math.round((done.length / tasks.length) * 100) : 0, 'wide'), h('b', {}, `${done.length} / ${tasks.length}`)),
            unit === 'points' ? h('div', {}, h('span', {}, 'Points done'), progressBar(bd.total ? Math.round((done.reduce((n, t) => n + (t.points || 0), 0) / bd.total) * 100) : 0, 'wide'), h('b', {}, `${done.reduce((n, t) => n + (t.points || 0), 0)} / ${bd.total}`)) : null),
          active.scope && active.scope.tasks !== tasks.length ? h('p', { class: 'note' }, `Started with ${active.scope.tasks} task${active.scope.tasks === 1 ? '' : 's'}; now ${tasks.length}.`) : null),
        h('div', { class: 'schart' }, h('h4', {}, `Burndown (${unit} left)`), lines({ labels: bd.days.map((x) => fmtDate(x.date)), height: 180, series: [{ name: 'Left to do', colour: 'var(--series-1)', values: bd.days.map((x) => x.actual) }, { name: 'Even pace', colour: 'var(--muted)', values: bd.days.map((x) => Math.round(x.ideal * 10) / 10), quiet: true }] }))), `sprint-${active.id}`));
    }
    for (const sp of all.filter((x) => x.state === 'planned')) {
      out.append(box(sp.id, [h('b', {}, sp.name), h('small', {}, sp.start && sp.end ? `${fmtDate(sp.start)} to ${fmtDate(sp.end)}` : 'No dates yet'), h('span', { class: 'grow' }),
        h('button', { class: 'tb', onclick: () => editSprint(project.id, sp) }, 'Edit'),
        h('button', { class: 'tb', title: 'Delete this sprint. Its tasks go back to the backlog', onclick: async () => { if (await confirmBox(`Delete ${sp.name}?`, 'Its tasks go back to the backlog.', 'Delete sprint')) app.commit('Delete sprint', (d) => ops.deleteSprint(d, sp.id)); } }, iconEl('trash')),
        h('button', { class: 'tb primary', dataset: { action: 'start-sprint' }, disabled: !!active, title: active ? `${active.name} is still running` : 'Start this sprint', onclick: () => { if (app.commit('Start sprint', (d) => { ops.startSprint(d, sp.id); return true; })) app.toast(`${sp.name} has started.`); } }, 'Start sprint')],
      of(sp.id), sp.goal ? h('p', { class: 'goal' }, h('b', {}, 'Goal: '), sp.goal) : null, `sprint-${sp.id}`));
    }
    const backlog = leaves.filter((t) => (!t.sprint || !idx.sprints.get(t.sprint)) && !idx.done(t));
    out.append(box(null, [h('b', {}, 'Backlog'), h('small', {}, 'Open tasks that are not in a sprint'), h('span', { class: 'grow' }), all.some((x) => x.state !== 'done') ? null : h('button', { class: 'tb primary', onclick: () => editSprint(project.id) }, 'New sprint')], backlog, null, 'backlog'));
    const past = all.filter((x) => x.state === 'done').sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));
    if (past.length) {
      const vel = velocity(idx, project.id);
      const pointsUsed = vel.sprints.some((r) => r.plannedPoints || r.donePoints);
      out.append(h('section', { class: 'sbox past' }, h('div', { class: 'shead' }, h('b', {}, 'Finished sprints'), h('small', {}, `On average ${pointsUsed ? `${vel.averagePoints} points` : `${vel.averageTasks} tasks`} a sprint over the last ${Math.min(3, vel.sprints.length)}`)),
        h('div', { class: 'sactive' },
          h('table', { class: 'tbl' }, h('tr', {}, h('th', {}, 'Sprint'), h('th', {}, 'Dates'), h('th', { class: 'num' }, 'Tasks done'), h('th', { class: 'num' }, 'Points done')),
            past.map((sp) => h('tr', {}, h('td', {}, sp.name), h('td', {}, sp.start ? `${fmtDate(sp.start)} to ${fmtDate(sp.end)}` : ''), h('td', { class: 'num' }, sp.result ? `${sp.result.doneTasks} of ${sp.result.tasks}` : ''), h('td', { class: 'num' }, sp.result ? `${sp.result.donePoints} of ${sp.result.points}` : '')))),
          vel.sprints.length ? h('div', { class: 'schart' }, h('h4', {}, `Velocity (${pointsUsed ? 'points' : 'tasks'})`), columns({ labels: vel.sprints.map((r) => r.name), height: 180, series: [{ name: 'Planned', colour: 'var(--series-quiet)', values: vel.sprints.map((r) => (pointsUsed ? r.plannedPoints : r.plannedTasks)) }, { name: 'Done', colour: 'var(--series-1)', values: vel.sprints.map((r) => (pointsUsed ? r.donePoints : r.doneTasks)) }] })) : null)));
    }
    stage.append(out);
  },
};
