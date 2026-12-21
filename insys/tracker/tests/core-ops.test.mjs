import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, NOW, TODAY } from './helpers-core.mjs';
import { normaliseWorkspace, parseWorkspace, serialise, newWorkspace } from '../app/js/core/model.js';
import { Store } from '../app/js/core/store.js';
import { suggestKey } from '../app/js/core/ops.js';

test('a new task gets the next number, the first status and a place at the end', () => {
  const f = fixture();
  const a = f.add({ title: 'First' }), b = f.add({ title: 'Second' });
  assert.equal(f.store.index.key(f.task(a)), 'APO-1');
  assert.equal(f.store.index.key(f.task(b)), 'APO-2');
  assert.equal(f.task(a).status, f.status('To do'));
  assert.ok(f.task(b).order > f.task(a).order);
  assert.equal(f.task(a).createdBy, f.ids.me);
  assert.throws(() => f.store.commit('x', (d) => f.ops.addTask(d, { title: 'No project' })), /Choose a project/);
});

test('project codes are made from the name and never clash', () => {
  assert.equal(suggestKey('Website relaunch'), 'WR');
  assert.equal(suggestKey('Apollo'), 'APO');
  assert.equal(suggestKey('Apollo', ['APO']), 'APO2');
  assert.equal(suggestKey('2026 plan'), 'P2P');
  const f = fixture();
  const other = f.run((d) => f.ops.addProject(d, { name: 'Apollo' }));
  assert.equal(f.store.index.project(other).key, 'APO2');
  assert.throws(() => f.run((d) => f.ops.updateProject(d, other, { key: 'apo' })), /already uses the code APO/);
});

test('finishing a task stamps it, fills its progress and reopening undoes that', () => {
  const f = fixture();
  const a = f.add({ title: 'Write the report', progress: 30 });
  f.set(a, { status: f.status('Done') }, '2026-03-10T09:00:00Z');
  assert.equal(f.task(a).completedAt, '2026-03-10T09:00:00Z');
  assert.equal(f.task(a).progress, 100);
  assert.ok(f.store.index.done(f.task(a)));
  f.set(a, { status: f.status('In progress') });
  assert.equal(f.task(a).completedAt, null);
  assert.equal(f.task(a).progress, 0);
  f.set(a, { progress: 100 });
  assert.equal(f.task(a).status, f.status('Done'), 'progress of 100 finishes the task');
  f.set(a, { progress: 60 });
  assert.equal(f.task(a).status, f.status('In progress'), 'less than 100 reopens it');
});

test('every change to a tracked field is kept in the task history, in words', () => {
  const f = fixture();
  const a = f.add({ title: 'Design' });
  f.set(a, { assignee: f.ids.ana, priority: 'high', due: '2026-03-20', status: f.status('In review') });
  const h = Object.fromEntries(f.task(a).history.map((x) => [x.field, x]));
  assert.deepEqual([h.assignee.from, h.assignee.to], ['', 'Ana Ruiz']);
  assert.deepEqual([h.priority.from, h.priority.to], ['Normal', 'High']);
  assert.deepEqual([h.status.from, h.status.to], ['To do', 'In review']);
  assert.equal(h.due.to, '2026-03-20');
  const before = f.task(a).history.length;
  f.set(a, { priority: 'high' });
  assert.equal(f.task(a).history.length, before, 'setting the same value records nothing');
  assert.ok(f.store.state.activity.some((e) => e.kind === 'assigned' && /Ana Ruiz/.test(e.text)));
});

test('dates stay in order and a milestone is always a single day', () => {
  const f = fixture();
  const a = f.add({ title: 'A', start: '2026-03-10', due: '2026-03-12' });
  f.set(a, { start: '2026-03-16' });
  assert.deepEqual([f.task(a).start, f.task(a).due], ['2026-03-16', '2026-03-16']);
  f.set(a, { due: '2026-03-11' });
  assert.deepEqual([f.task(a).start, f.task(a).due], ['2026-03-11', '2026-03-11']);
  f.set(a, { start: '2026-03-10', due: '2026-03-13' });
  f.set(a, { type: 'milestone' });
  assert.deepEqual([f.task(a).start, f.task(a).due], ['2026-03-13', '2026-03-13']);
});

test('undo and redo step through changes and share unchanged tasks', () => {
  const f = fixture();
  const a = f.add({ title: 'A' }), b = f.add({ title: 'B' });
  const bBefore = f.task(b);
  f.set(a, { title: 'A2' });
  assert.equal(f.task(b), bBefore, 'an untouched task is the very same object');
  assert.equal(f.store.undo(), 'edit');
  assert.equal(f.task(a).title, 'A');
  assert.equal(f.store.redo(), 'edit');
  assert.equal(f.task(a).title, 'A2');
  f.store.undo(); f.store.undo();
  assert.equal(f.task(b), null);
  f.add({ title: 'C' });
  assert.equal(f.store.canRedo, false, 'a new change clears redo');
});

test('a change that throws leaves the workspace exactly as it was', () => {
  const f = fixture();
  const a = f.add({ title: 'A' });
  const state = f.store.state;
  assert.throws(() => f.run((d) => { f.ops.updateTask(d, a, { title: 'B' }); throw new Error('boom'); }), /boom/);
  assert.equal(f.store.state, state);
  assert.equal(f.task(a).title, 'A');
});

test('subtasks: indent, outdent, move, and the group follows its subtasks', () => {
  const f = fixture();
  const a = f.add({ title: 'Group' }), b = f.add({ title: 'One', start: '2026-03-09', due: '2026-03-10' }), c = f.add({ title: 'Two', start: '2026-03-11', due: '2026-03-13' });
  f.run((d) => { assert.equal(f.ops.indentTask(d, b), true); });
  f.run((d) => f.ops.moveTask(d, c, { parent: a }));
  const idx = () => f.store.index;
  assert.deepEqual(idx().children(a).map((t) => t.title), ['One', 'Two']);
  assert.deepEqual(idx().outline(f.ids.project).map((r) => `${r.wbs} ${r.task.title}`), ['1 Group', '1.1 One', '1.2 Two']);
  const roll = idx().rollup(f.task(a));
  assert.deepEqual([roll.start, roll.due, roll.summary], ['2026-03-09', '2026-03-13', true]);
  f.set(b, { status: f.status('Done') });
  assert.equal(idx().rollup(f.task(a)).progress, 40, 'two of five working days are done');
  assert.equal(f.task(a).status, f.status('In progress'), 'the group is under way');
  f.set(c, { status: f.status('Done') });
  assert.equal(f.task(a).status, f.status('Done'), 'the group is done when all subtasks are');
  f.set(c, { status: f.status('To do') });
  assert.equal(f.task(a).status, f.status('In progress'));
  assert.throws(() => f.run((d) => f.ops.moveTask(d, a, { parent: c })), /own subtasks/);
  f.run((d) => { assert.equal(f.ops.outdentTask(d, c), true); });
  assert.deepEqual(idx().roots(f.ids.project).map((t) => t.title), ['Group', 'Two']);
  f.run((d) => f.ops.moveTask(d, c, { parent: null, index: 0 }));
  assert.deepEqual(idx().roots(f.ids.project).map((t) => t.title), ['Two', 'Group']);
});

test('deleting puts a task and its subtasks in the bin; restoring brings them back together', () => {
  const f = fixture();
  const a = f.add({ title: 'Group' }), b = f.add({ title: 'Child', parent: a }), c = f.add({ title: 'Other' });
  f.run((d) => f.ops.addDependency(d, c, b));
  assert.equal(f.run((d) => f.ops.deleteTasks(d, [a])), 2);
  assert.deepEqual(f.store.index.live.map((t) => t.title), ['Other']);
  assert.equal(f.store.index.successors.get(b), undefined, 'a binned task holds nothing up');
  f.run((d) => f.ops.restoreTask(d, a));
  assert.equal(f.store.index.live.length, 3);
  assert.equal(f.store.index.children(a).length, 1);
  f.run((d) => f.ops.deleteTasks(d, [b]));
  assert.equal(f.run((d) => f.ops.purgeTasks(d)), 1);
  assert.equal(f.task(b), null);
  assert.deepEqual(f.task(c).deps, [], 'links to a task removed for good are removed too');
});

test('a repeating task makes its next occurrence when it is finished', () => {
  const f = fixture();
  const a = f.add({ title: 'Weekly report', start: '2026-03-12', due: '2026-03-13', recur: { freq: 'weekly', interval: 1 }, assignee: f.ids.ana, checklist: [{ text: 'Numbers', done: true }] });
  f.set(a, { status: f.status('Done') }, '2026-03-13T15:00:00Z');
  const next = f.store.index.live.find((t) => t.title === 'Weekly report' && t.id !== a);
  assert.ok(next, 'a new task exists');
  assert.deepEqual([next.start, next.due, next.assignee, next.checklist[0].done], ['2026-03-19', '2026-03-20', f.ids.ana, false]);
  assert.equal(f.task(a).recur, null);
  assert.deepEqual(next.recur, { freq: 'weekly', interval: 1, weekdays: [], until: null, from: 'due' });
  // monthly from the day it is done, with an end date
  const b = f.add({ title: 'Check filters', due: '2026-03-10', recur: { freq: 'monthly', interval: 1, from: 'done', until: '2026-04-30' } });
  f.set(b, { status: f.status('Done') }, '2026-03-20T10:00:00Z');
  const b2 = f.store.index.live.find((t) => t.title === 'Check filters' && t.id !== b);
  assert.equal(b2.due, '2026-04-20');
  f.set(b2.id, { status: f.status('Done') }, '2026-04-25T10:00:00Z');
  assert.equal(f.store.index.live.filter((t) => t.title === 'Check filters').length, 2, 'nothing after the end date');
});

test('board moves change the status and keep the order of the column', () => {
  const f = fixture();
  const a = f.add({ title: 'A' }), b = f.add({ title: 'B' }), c = f.add({ title: 'C' });
  const col = (name) => f.store.index.live.filter((t) => t.status === f.status(name)).sort((x, y) => x.rank - y.rank).map((t) => t.title);
  f.run((d) => f.ops.boardMove(d, c, f.status('To do'), a));
  assert.deepEqual(col('To do'), ['C', 'A', 'B']);
  f.run((d) => f.ops.boardMove(d, a, f.status('Done')));
  assert.deepEqual(col('To do'), ['C', 'B']);
  assert.deepEqual(col('Done'), ['A']);
  assert.ok(f.task(a).completedAt);
});

test('sprints: start, complete with a carry-over, and only one at a time', () => {
  const f = fixture();
  const s1 = f.run((d) => f.ops.addSprint(d, f.ids.project, { start: '2026-03-09', end: '2026-03-20' }));
  const s2 = f.run((d) => f.ops.addSprint(d, f.ids.project, { start: '2026-03-23', end: '2026-04-03' }));
  const a = f.add({ title: 'A', sprint: s1, points: 3 }), b = f.add({ title: 'B', sprint: s1, points: 5 });
  const undated = f.run((d) => f.ops.addSprint(d, f.ids.project, {}));
  assert.throws(() => f.run((d) => f.ops.startSprint(d, undated)), /start and an end date/);
  f.run((d) => f.ops.startSprint(d, s1));
  assert.throws(() => f.run((d) => f.ops.startSprint(d, s2)), /still running/);
  f.set(a, { status: f.status('Done') });
  assert.equal(f.run((d) => f.ops.completeSprint(d, s1, s2)), 1);
  const sprint = f.store.index.sprints.get(s1);
  assert.deepEqual(sprint.scope, { tasks: 2, points: 8 });
  assert.deepEqual(sprint.result, { tasks: 2, points: 8, doneTasks: 1, donePoints: 3 });
  assert.equal(f.task(b).sprint, s2);
  assert.equal(f.task(a).sprint, s1, 'finished work stays with the sprint it was done in');
  f.run((d) => f.ops.deleteSprint(d, s2));
  assert.equal(f.task(b).sprint, null);
});

test('rules: when something happens to a task, the project can react', () => {
  const f = fixture();
  f.run((d) => f.ops.updateProject(d, f.ids.project, { rules: [
    { name: 'Review goes to Ana', when: { event: 'status', value: f.status('In review') }, then: [{ set: 'assignee', value: f.ids.ana }, { set: 'label', value: f.ids.ui }] },
    { name: 'Urgent starts now', when: { event: 'priority', value: 'urgent' }, then: [{ set: 'status', value: f.status('In progress') }, { set: 'due', value: 2 }] },
    { name: 'New tasks belong to Ben', when: { event: 'created', value: '' }, then: [{ set: 'assignee', value: f.ids.ben }] },
    { name: 'Switched off', on: false, when: { event: 'status', value: f.status('Done') }, then: [{ set: 'priority', value: 'low' }] },
  ] }));
  const a = f.add({ title: 'A' });
  assert.equal(f.task(a).assignee, f.ids.ben);
  f.set(a, { status: f.status('In review') });
  assert.equal(f.task(a).assignee, f.ids.ana);
  assert.deepEqual(f.task(a).labels, [f.ids.ui]);
  const b = f.add({ title: 'B' });
  f.set(b, { priority: 'urgent' });
  assert.equal(f.task(b).status, f.status('In progress'));
  assert.equal(f.task(b).due, '2026-03-11');
  f.set(b, { status: f.status('Done') });
  assert.equal(f.task(b).priority, 'urgent', 'a rule that is switched off does nothing');
});

test('changing the workflow moves tasks out of statuses that were removed', () => {
  const f = fixture();
  const a = f.add({ title: 'A', status: f.status('In review') });
  const p = f.store.index.project(f.ids.project);
  const keep = p.statuses.filter((s) => s.name !== 'In review');
  f.run((d) => f.ops.setStatuses(d, f.ids.project, keep));
  assert.equal(f.task(a).status, f.status('In progress'), 'moved to the first status of the same kind');
  f.run((d) => f.ops.setStatuses(d, f.ids.project, [{ name: 'Only one', category: 'todo' }]));
  const names = f.store.index.project(f.ids.project).statuses.map((s) => s.name);
  assert.deepEqual(names, ['Only one', 'Done'], 'a workflow always keeps a way to finish');
});

test('removing a person or a label cleans up every task that used them', () => {
  const f = fixture();
  const a = f.add({ title: 'A', assignee: f.ids.ana, labels: [f.ids.bug, f.ids.ui] });
  f.run((d) => { f.ops.removePerson(d, f.ids.ana); f.ops.removeLabel(d, f.ids.bug); });
  assert.equal(f.task(a).assignee, null);
  assert.deepEqual(f.task(a).labels, [f.ids.ui]);
  assert.equal(f.run((d) => f.ops.addLabel(d, { name: 'UI' })), f.ids.ui, 'a label with the same name is reused');
});

test('moving a task to another project renumbers it and maps its status', () => {
  const f = fixture();
  const other = f.run((d) => f.ops.addProject(d, { name: 'Borealis', statuses: [{ name: 'Open', category: 'todo' }, { name: 'In progress', category: 'doing' }, { name: 'Closed', category: 'done' }] }));
  const a = f.add({ title: 'Group' }), b = f.add({ title: 'Child', parent: a, status: f.status('In review') });
  f.run((d) => f.ops.moveToProject(d, a, other));
  assert.equal(f.store.index.key(f.task(a)), 'BOR-1');
  assert.equal(f.store.index.key(f.task(b)), 'BOR-2');
  assert.equal(f.task(b).parent, a);
  const p = f.store.index.project(other);
  assert.equal(p.statuses.find((s) => s.id === f.task(a).status).name, 'In progress', 'same name');
  assert.equal(p.statuses.find((s) => s.id === f.task(b).status).name, 'In progress', 'no status of that name: the first of the same kind');
  const c = f.add({ title: 'Finished', status: f.status('Done') });
  f.run((d) => f.ops.moveToProject(d, c, other));
  assert.equal(p.statuses.find((s) => s.id === f.task(c).status).name, 'Closed');
});

test('duplicating copies subtasks but not comments or logged time', () => {
  const f = fixture();
  const a = f.add({ title: 'Group' }), b = f.add({ title: 'Child', parent: a });
  f.run((d) => { f.ops.addComment(d, a, 'hello'); f.ops.logTime(d, b, { date: TODAY, hours: 2 }); });
  const copy = f.run((d) => f.ops.duplicateTask(d, a));
  assert.equal(f.task(copy).title, 'Group (copy)');
  assert.equal(f.task(copy).comments.length, 0);
  const kids = f.store.index.children(copy);
  assert.deepEqual(kids.map((k) => [k.title, k.time.length]), [['Child', 0]]);
  assert.deepEqual(f.store.index.roots(f.ids.project).map((t) => t.title), ['Group', 'Group (copy)']);
});

test('a workspace survives being saved and opened again', () => {
  const f = fixture();
  const a = f.add({ title: 'A', due: '2026-03-12', labels: [f.ids.bug], checklist: [{ text: 'x', done: true }] });
  f.run((d) => f.ops.addComment(d, a, 'note'));
  const again = parseWorkspace(serialise(f.store.state));
  const strip = (w) => ({ ...w, updatedAt: '' });
  assert.deepEqual(strip(again), strip(f.store.state));
});

test('a damaged or hand-edited file is repaired on opening, not trusted', () => {
  const ws = normaliseWorkspace({
    format: 'insys-tracker', version: 1, name: 5,
    projects: [{ id: 'p1', name: 'P', key: 'x y!', statuses: [{ id: 's1', name: 'Open', category: 'weird' }] }, { id: 'p1', name: 'Duplicate id' }],
    tasks: [
      { id: 't1', projectId: 'p1', title: 'T', status: 'nope', assignee: 'ghost', labels: ['ghost'], parent: 't2', deps: [{ id: 't1' }, { id: 'ghost' }, { id: 't2', type: 'XX', lag: 'a' }], start: '2026-02-30', due: '2026-03-01', progress: 400, priority: 'mega' },
      { id: 't2', projectId: 'p1', title: 'U', parent: 't1' },
      { id: 't3', projectId: 'missing', title: 'Orphan' },
      'rubbish', null,
    ],
    people: 'nobody', settings: { workdays: [9], hoursPerDay: -3, me: 'ghost' },
  });
  assert.equal(ws.name, 'My workspace');
  assert.equal(ws.projects.length, 1);
  assert.equal(ws.projects[0].key, 'XY');
  assert.deepEqual(ws.projects[0].statuses.map((s) => s.category), ['todo', 'done']);
  assert.equal(ws.tasks.length, 2);
  const t1 = ws.tasks[0];
  assert.equal(t1.status, 's1'); assert.equal(t1.assignee, null); assert.deepEqual(t1.labels, []);
  assert.deepEqual(t1.deps, [{ id: 't2', type: 'FS', lag: 0 }]);
  assert.equal(t1.start, null); assert.equal(t1.progress, 100); assert.equal(t1.priority, 'normal');
  assert.ok(!(ws.tasks[0].parent && ws.tasks[1].parent), 'a loop of parents is broken');
  assert.deepEqual(ws.settings.workdays, [1, 2, 3, 4, 5]);
  assert.equal(ws.settings.hoursPerDay, 1);
  assert.equal(ws.settings.me, null);
  assert.throws(() => parseWorkspace('{"format":"something-else"}'), /not an InSys Tracker workspace/);
  assert.throws(() => parseWorkspace('not json'), /could not be read/);
  assert.throws(() => normaliseWorkspace({ format: 'insys-tracker', version: 99 }), /newer version/);
  assert.ok(new Store(newWorkspace()).state.people.length === 1);
});
