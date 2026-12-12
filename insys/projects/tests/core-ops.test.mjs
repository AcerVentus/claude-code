// Editing: the rules behind every change the window makes, undo, baselines, progress, cost,
// earned value, leveling and work over time. Monday is 9 March 2026; a day is eight hours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blank, D, H, at } from './helpers-core.mjs';
import { Store } from '../app/js/core/store.js';
import * as ops from '../app/js/core/ops.js';
import { OpError } from '../app/js/core/ops.js';
import { CycleError } from '../app/js/core/schedule.js';
import { earnedValue, variance } from '../app/js/core/cost.js';
import { level, applyLeveling, clearLeveling } from '../app/js/core/level.js';
import { buckets, usage, plannedCurve } from '../app/js/core/usage.js';
import { parseProject, serialise } from '../app/js/core/model.js';
import { iso } from '../app/js/core/time.js';

/** A store with tasks A (3d), B (2d), C (1d) and helpers that go through commit, as the window does. */
function fixture(rows = [['A', 3], ['B', 2], ['C', 1]]) {
  const store = new Store(blank());
  const ids = {};
  store.commit('set up', (d) => { for (const [name, days, extra] of rows) ids[name] = ops.addTask(d, { name, duration: days * D, ...(extra || {}) }); });
  const run = (fn) => store.commit('edit', fn);
  const set = (name, patch) => run((d) => ops.setTask(d, ids[name], patch));
  const r = (name) => store.sched.tasks.get(ids[name]);
  const span = (name) => [iso(r(name).start), iso(r(name).finish)];
  const t = (name) => store.task(ids[name]);
  const fig = (name) => store.fig.tasks.get(ids[name]);
  return { store, ids, run, set, r, span, t, fig };
}
const says = (fn, pattern) => assert.throws(fn, (err) => err instanceof OpError && pattern.test(err.message), `expected a message like ${pattern}`);

test('typing predecessors links tasks, and a bad entry changes nothing', () => {
  const f = fixture();
  f.set('B', { predecessors: '1' });
  f.set('C', { predecessors: '1SS+1d, 2FF' });
  assert.deepEqual(f.span('B'), ['2026-03-12T08:00', '2026-03-13T17:00']);
  assert.deepEqual(f.span('C'), ['2026-03-13T08:00', '2026-03-13T17:00'], 'finishes with B, which is later than a day after A starts');
  assert.equal(ops.linksText(f.store.doc, f.ids.C, 'into'), '1SS+1 day, 2FF');
  assert.equal(ops.linksText(f.store.doc, f.ids.A, 'out'), '2, 3SS+1 day');
  const before = serialise(f.store.doc);
  says(() => f.set('A', { predecessors: '3' }), /circle/);
  says(() => f.set('A', { predecessors: '1' }), /itself/);
  says(() => f.set('A', { predecessors: '9' }), /no task in row 9/);
  says(() => f.set('A', { predecessors: 'soon' }), /Links look like/);
  says(() => f.set('B', { predecessors: '1, 1SS' }), /twice/);
  assert.equal(serialise(f.store.doc), before, 'a refused change leaves the project untouched');
  f.set('C', { predecessors: '' });
  assert.equal(f.store.doc.links.length, 1);
});

test('undo and redo step through whole changes', () => {
  const f = fixture();
  f.set('B', { predecessors: '1' });
  f.set('A', { duration: { minutes: 5 * D, unit: 'd' } });
  assert.deepEqual(f.span('B'), ['2026-03-16T08:00', '2026-03-17T17:00']);
  assert.equal(f.store.dirty, true);
  f.store.undo();
  assert.deepEqual(f.span('B'), ['2026-03-12T08:00', '2026-03-13T17:00']);
  f.store.undo();
  assert.deepEqual(f.span('B'), ['2026-03-09T08:00', '2026-03-10T17:00']);
  f.store.redo(); f.store.redo();
  assert.deepEqual(f.span('B'), ['2026-03-16T08:00', '2026-03-17T17:00']);
  assert.equal(f.store.canRedo, false);
  f.store.undo();
  f.set('C', { name: 'Changed' });
  assert.equal(f.store.canRedo, false, 'a new change drops what was undone');
  f.store.markSaved();
  assert.equal(f.store.dirty, false);
});

test('the outline: indent makes a summary, which gives up its own dates and people', () => {
  const f = fixture([['Phase', 1], ['A', 3], ['B', 2], ['After', 1]]);
  f.run((d) => { const ana = ops.addResource(d, { name: 'Ana', rate: 50 }); ops.assign(d, f.ids.Phase, ana); ops.addLink(d, { from: f.ids.Phase, to: f.ids.A, type: 'FS' }); ops.addLink(d, { from: f.ids.Phase, to: f.ids.After, type: 'FS' }); });
  let notes;
  f.run((d) => { notes = ops.shiftLevel(d, [f.ids.A, f.ids.B], 1); });
  assert.equal(f.r('Phase').summary, true);
  assert.deepEqual(f.span('Phase'), ['2026-03-09T08:00', '2026-03-11T17:00']);
  assert.equal(f.store.doc.assignments.length, 0, 'the person is taken off the new summary');
  assert.equal(f.store.doc.links.length, 1, 'the link from the summary to its own task is dropped; the one to After stays');
  assert.equal(notes.length, 2);
  assert.deepEqual(f.span('After'), ['2026-03-12T08:00', '2026-03-12T17:00']);
  says(() => f.set('Phase', { duration: { minutes: D, unit: 'd' } }), /summary/);
  says(() => f.run((d) => ops.addLink(d, { from: f.ids.A, to: f.ids.Phase })), /under it/);
  says(() => f.run((d) => ops.addLink(d, { from: f.ids.After, to: f.ids.Phase, type: 'FF' })), /finish-to-start or start-to-start/);
  says(() => f.run((d) => ops.shiftLevel(d, [f.ids.Phase], 1)), /cannot be indented/);
  f.run((d) => ops.shiftLevel(d, [f.ids.B], -1));
  assert.deepEqual(f.store.doc.tasks.map((t) => t.level), [0, 1, 0, 0]);
  // deleting a summary deletes what is under it
  f.run((d) => ops.deleteTasks(d, [f.ids.Phase]));
  assert.deepEqual(f.store.doc.tasks.map((t) => t.name), ['B', 'After']);
  assert.equal(f.store.doc.links.length, 0);
});

test('moving rows keeps each task with everything under it', () => {
  const f = fixture([['P', 1], ['a', 1], ['b', 1], ['Q', 1], ['c', 1]]);
  f.run((d) => { ops.shiftLevel(d, [f.ids.a, f.ids.b], 1); ops.shiftLevel(d, [f.ids.c], 1); });
  f.run((d) => ops.moveTasks(d, [f.ids.Q], 0));
  assert.deepEqual(f.store.doc.tasks.map((t) => `${t.name}${t.level}`), ['Q0', 'c1', 'P0', 'a1', 'b1'], 'Q moves with the task under it');
  f.run((d) => ops.moveTasks(d, [f.ids.b], 1));
  assert.deepEqual(f.store.doc.tasks.map((t) => `${t.name}${t.level}`), ['Q0', 'b1', 'c1', 'P0', 'a1'], 'a row dropped among the tasks of a summary joins them');
  f.run((d) => ops.moveTasks(d, [f.ids.Q], 5));
  assert.deepEqual(f.store.doc.tasks.map((t) => `${t.name}${t.level}`), ['P0', 'a1', 'Q1', 'b2', 'c2'], 'at the very end a row takes the level of the row above it');
  f.run((d) => ops.shiftLevel(d, [f.ids.Q], -1));
  assert.deepEqual(f.store.doc.tasks.map((t) => `${t.name}${t.level}`), ['P0', 'a1', 'Q0', 'b1', 'c1']);
});

test('typing a start or finish date sets a constraint; clearing it lets the links place the task again', () => {
  const f = fixture();
  f.set('B', { predecessors: '1' });
  const notes = f.set('B', { start: '2026-03-18' });
  assert.match(notes[0], /no earlier than/);
  assert.equal(f.t('B').constraint, 'snet');
  assert.deepEqual(f.span('B'), ['2026-03-18T08:00', '2026-03-19T17:00'], 'a date alone means the start of the working day');
  f.set('B', { finish: '2026-03-24' });
  assert.deepEqual([f.t('B').constraint, f.t('B').constraintDate], ['fnet', '2026-03-24T17:00']);
  assert.deepEqual(f.span('B'), ['2026-03-23T08:00', '2026-03-24T17:00']);
  f.set('B', { start: null });
  assert.equal(f.t('B').constraint, 'asap');
  assert.deepEqual(f.span('B'), ['2026-03-12T08:00', '2026-03-13T17:00']);
  f.set('B', { constraint: 'mso' });
  assert.equal(f.t('B').constraintDate, '2026-03-12T08:00', 'a dated constraint chosen without a date takes the present one');
  says(() => f.set('B', { start: 'next week' }), /not a date/);
});

test('progress: percent complete sets the actual dates, and they stay in step', () => {
  const f = fixture();
  f.set('A', { percent: 50 });
  assert.equal(f.t('A').actualStart, '2026-03-09T08:00');
  assert.equal(f.t('A').actualFinish, null);
  f.set('A', { percent: 100 });
  assert.equal(f.t('A').actualFinish, '2026-03-11T17:00');
  f.set('A', { percent: 0 });
  assert.deepEqual([f.t('A').actualStart, f.t('A').actualFinish], [null, null]);
  f.set('B', { actualFinish: '2026-03-12' });
  assert.deepEqual([f.t('B').percent, f.t('B').actualStart, f.t('B').actualFinish], [100, '2026-03-09T08:00', '2026-03-12T17:00']);
  says(() => f.set('B', { actualStart: '2026-03-20' }), /after the actual finish/);
  says(() => f.set('C', { resume: '2026-03-20' }), /has started/);
  says(() => f.set('C', { percent: 140 }), /0 to 100/);
});

test('update the project to a date, then move what is left to after it', () => {
  const f = fixture([['A', 2], ['B', 4], ['C', 2], ['Late', 1]]);
  f.set('B', { predecessors: '1' }); f.set('C', { predecessors: '2' });
  // by the end of Thursday 12 March: A is done, B is half done (Wednesday and Thursday of four days)
  f.run((d) => ops.updateAsScheduled(d, '2026-03-12'));
  assert.deepEqual([f.t('A').percent, f.t('B').percent, f.t('C').percent, f.t('Late').percent], [100, 50, 0, 100]);
  // work stops; it is taken up again on Monday 23 March
  let moved;
  f.run((d) => { moved = ops.rescheduleRemaining(d, '2026-03-23'); });
  assert.equal(moved, 2);
  assert.deepEqual(f.span('B'), ['2026-03-11T08:00', '2026-03-24T17:00'], 'two days done, the other two from the 23rd');
  assert.deepEqual(f.r('B').parts.map((p) => p.map(iso)), [['2026-03-11T08:00', '2026-03-12T17:00'], ['2026-03-23T08:00', '2026-03-24T17:00']]);
  assert.deepEqual(f.span('C'), ['2026-03-25T08:00', '2026-03-26T17:00']);
});

test('assignments: work is duration times units, and the task type decides what gives', () => {
  const f = fixture([['Units', 5], ['Fixed', 5, { type: 'duration' }], ['Work', 5, { type: 'work' }], ['Effort', 4, { effort: true }]]);
  const ids = {};
  f.run((d) => { ids.ana = ops.addResource(d, { name: 'Ana', rate: 50 }); ids.ben = ops.addResource(d, { name: 'Ben', rate: 80 }); });
  const a = {};
  f.run((d) => { for (const n of ['Units', 'Fixed', 'Work', 'Effort']) a[n] = ops.assign(d, f.ids[n], ids.ana); });
  const asg = (n) => f.store.doc.assignments.find((x) => x.id === a[n]);
  assert.equal(asg('Units').work, 40 * H);
  assert.equal(f.fig('Units').cost, 2000, '40 hours at 50');
  // half time
  f.run((d) => { for (const n of ['Units', 'Fixed', 'Work']) ops.setAssignment(d, a[n], { units: 0.5 }); });
  assert.deepEqual([f.t('Units').duration, asg('Units').work], [10 * D, 40 * H], 'fixed units: the same work takes twice as long');
  assert.deepEqual([f.t('Fixed').duration, asg('Fixed').work], [5 * D, 20 * H], 'fixed duration: the dates stay, the work halves');
  assert.deepEqual([f.t('Work').duration, asg('Work').work], [10 * D, 40 * H], 'fixed work: the same work takes twice as long');
  // a longer task
  f.set('Units', { duration: { minutes: 20 * D, unit: 'd' } });
  f.set('Work', { duration: { minutes: 5 * D, unit: 'd' } });
  assert.equal(asg('Units').work, 80 * H, 'fixed units: more days, more work');
  assert.deepEqual([asg('Work').work, asg('Work').units], [40 * H, 1], 'fixed work: fewer days, more of the person');
  // more work typed on the task
  f.set('Fixed', { work: 40 * H });
  assert.deepEqual([f.t('Fixed').duration, asg('Fixed').units], [5 * D, 1]);
  // effort-driven: a second person halves the time
  f.run((d) => { a.Effort2 = ops.assign(d, f.ids.Effort, ids.ben); });
  assert.equal(f.t('Effort').duration, 2 * D);
  assert.equal(f.fig('Effort').work, 32 * H);
  assert.equal(f.fig('Effort').cost, 16 * 50 + 16 * 80);
  f.run((d) => ops.unassign(d, a.Effort2));
  assert.equal(f.t('Effort').duration, 4 * D, 'and taking them off gives the time back');
  says(() => f.run((d) => ops.assign(d, f.ids.Effort, ids.ana)), /already on this task/);
  says(() => f.set('Units', { work: 'x' }), /hours/);
});

test('the Resource Names cell: shares, amounts, costs, and new names', () => {
  const f = fixture();
  f.run((d) => { ops.addResource(d, { name: 'Ana', rate: 50 }); ops.addResource(d, { name: 'Cement', type: 'material', rate: 12, unitLabel: 't' }); ops.addResource(d, { name: 'Travel', type: 'cost' }); });
  f.set('A', { resources: 'Ana[50%], Cement[20], Travel[$500], Ben' });
  assert.equal(f.store.doc.resources.length, 4, 'Ben is new');
  assert.equal(ops.resourcesText(f.store.doc, f.ids.A), 'Ana[50%], Cement[20 t], Travel[$500], Ben');
  // Ana: 3 days at half time = 12 h at 50 = 600; cement 20 x 12 = 240; travel 500; Ben has no rate
  assert.equal(f.fig('A').cost, 600 + 240 + 500);
  assert.equal(f.fig('A').work, 12 * H + 24 * H);
  f.set('A', { resources: 'Ana' });
  assert.equal(f.store.doc.assignments.length, 1);
  assert.equal(f.store.doc.assignments[0].units, 1);
  says(() => f.set('A', { resources: 'Ana, ana' }), /twice/);
});

test('cost: rates, cost per use, fixed cost, and when each falls due', () => {
  const f = fixture([['A', 5]]);
  f.run((d) => {
    const ana = ops.addResource(d, { name: 'Ana', rate: 100, perUse: 50 }), late = ops.addResource(d, { name: 'Sub', rate: 10, accrual: 'end' });
    ops.assign(d, f.ids.A, ana); ops.assign(d, f.ids.A, late);
    ops.setTask(d, f.ids.A, { fixedCost: 300, fixedAccrual: 'start' });
  });
  assert.equal(f.fig('A').cost, 40 * 100 + 50 + 40 * 10 + 300);
  assert.equal(f.fig('A').actualCost, 0);
  f.set('A', { percent: 25 });
  // a quarter of Ana's pay, her cost per use, the fixed cost at the start; the sub is paid at the end
  assert.equal(f.fig('A').actualCost, 1000 + 50 + 300);
  assert.equal(f.fig('A').actualWork, 20 * H);
  f.set('A', { percent: 100 });
  assert.equal(f.fig('A').actualCost, f.fig('A').cost);
  assert.equal(f.store.fig.total.cost, 4750);
});

test('baselines, variance and earned value', () => {
  const f = fixture([['A', 4], ['B', 4]]);
  f.set('B', { predecessors: '1' });
  f.run((d) => { const ana = ops.addResource(d, { name: 'Ana', rate: 100 }); ops.assign(d, f.ids.A, ana); ops.assign(d, f.ids.B, ana); });
  f.run((d) => ops.setBaseline(d, 0));
  assert.deepEqual(f.t('A').baselines[0], { start: '2026-03-09T08:00', finish: '2026-03-12T17:00', duration: 4 * D, work: 32 * H, cost: 3200 });
  assert.ok(f.store.doc.baselineInfo[0].savedAt);
  // A slips a day and is half done; the status date is the end of Tuesday (two of A's four baseline days)
  f.set('A', { start: '2026-03-10' });
  f.set('A', { percent: 50 });
  const { doc, sched, fig } = f.store;
  const v = variance(doc, sched, fig, 0, 0);
  assert.deepEqual([v.startVar, v.finishVar, v.durationVar, v.costVar], [D, D, 0, 0]);
  const ev = earnedValue(doc, sched, fig, at('2026-03-10T17:00'), 0);
  const a = ev.rows[0];
  assert.deepEqual([a.bac, a.bcws, a.bcwp, a.acwp], [3200, 1600, 1600, 1600]);
  assert.deepEqual([a.sv, a.cv, a.spi, a.cpi], [0, 0, 1, 1]);
  assert.deepEqual([ev.total.bac, ev.total.bcws, ev.total.bcwp], [6400, 1600, 1600]);
  // the rate goes up: the work done has cost more than planned
  f.run((d) => ops.setResource(d, d.resources[0].id, { rate: 125 }));
  const ev2 = earnedValue(f.store.doc, f.store.sched, f.store.fig, at('2026-03-12T17:00'), 0);
  assert.deepEqual([ev2.total.bcws, ev2.total.bcwp, ev2.total.acwp], [3200, 1600, 2000]);
  assert.equal(ev2.total.spi, 0.5);
  assert.equal(ev2.total.cpi, 0.8);
  assert.equal(ev2.total.eac, 2000 + 4800 / 0.8, 'what is left costs more at the same rate of overspend');
  f.run((d) => ops.clearBaseline(d, 0));
  assert.equal(variance(f.store.doc, f.store.sched, f.store.fig, 0, 0), null);
  assert.equal(f.store.doc.baselineInfo[0], undefined);
});

test('leveling: one person, two tasks at once; the second waits, and clearing gives the plan back', () => {
  const f = fixture([['A', 3], ['B', 2], ['C', 1, { priority: 900 }]]);
  f.run((d) => { const ana = ops.addResource(d, { name: 'Ana' }); for (const n of ['A', 'B', 'C']) ops.assign(d, f.ids[n], ana); });
  const res = [...f.store.fig.resources.values()][0];
  assert.equal(res.overallocated, true);
  assert.deepEqual(res.over.map((p) => p.map(iso)), [['2026-03-09T08:00', '2026-03-10T17:00']]);
  assert.equal(res.peak, 3);
  const out = level(f.store.doc);
  assert.equal(out.unresolved.length, 0);
  f.run((d) => applyLeveling(d, out.delays));
  assert.deepEqual([f.span('A'), f.span('B'), f.span('C')], [['2026-03-09T08:00', '2026-03-11T17:00'], ['2026-03-12T08:00', '2026-03-13T17:00'], ['2026-03-16T08:00', '2026-03-16T17:00']], 'longest first, when nothing else tells them apart');
  assert.equal([...f.store.fig.resources.values()][0].overallocated, false);
  // by priority, the pressing task goes first
  const byPriority = level(f.store.doc, { priorityFirst: true });
  f.run((d) => applyLeveling(d, byPriority.delays));
  assert.deepEqual(f.span('C'), ['2026-03-09T08:00', '2026-03-09T17:00']);
  assert.deepEqual(f.span('A'), ['2026-03-10T08:00', '2026-03-12T17:00']);
  f.run((d) => clearLeveling(d));
  assert.deepEqual([f.span('A'), f.span('B'), f.span('C')], [['2026-03-09T08:00', '2026-03-11T17:00'], ['2026-03-09T08:00', '2026-03-10T17:00'], ['2026-03-09T08:00', '2026-03-09T17:00']]);
});

test('leveling leaves alone what it may not move, and says what is still overloaded', () => {
  const f = fixture([['A', 2, { constraint: 'mso', constraintDate: '2026-03-09T08:00' }], ['B', 2, { priority: 1000 }], ['Crew', 2], ['Crew 2', 2]]);
  f.run((d) => { const ana = ops.addResource(d, { name: 'Ana' }), crew = ops.addResource(d, { name: 'Crew', max: 2 }); ops.assign(d, f.ids.A, ana); ops.assign(d, f.ids.B, ana); ops.assign(d, f.ids.Crew, crew); ops.assign(d, f.ids['Crew 2'], crew); });
  const out = level(f.store.doc);
  assert.equal(out.moved, 0, 'a must-start date and priority 1000 are never delayed; a crew of two can do two things at once');
  assert.equal(out.unresolved.length, 1);
  assert.equal(out.unresolved[0].resource, f.store.doc.resources[0].id);
});

test('work and cost over time add up to the totals', () => {
  const f = fixture([['A', 3], ['B', 4]]);
  f.set('B', { predecessors: '1' });
  f.run((d) => { const ana = ops.addResource(d, { name: 'Ana', rate: 100, perUse: 40 }); ops.assign(d, f.ids.A, ana); ops.assign(d, f.ids.B, ana, { units: 0.5 }); ops.setTask(d, f.ids.B, { fixedCost: 700, fixedAccrual: 'end' }); });
  f.set('A', { percent: 50 });
  const { doc, sched, fig } = f.store;
  const days = buckets(sched.start, sched.finish, 'day');
  assert.equal(days.length, 9, 'Monday 9 March to Tuesday 17 March');
  const u = usage(doc, sched, fig, days);
  // A: 8 hours a day for three days; B: four days at half time, from Thursday, across the weekend
  assert.deepEqual(u.tasks[0].work.map((m) => m / H), [8, 8, 8, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(u.tasks[1].work.map((m) => m / H), [0, 0, 0, 4, 4, 0, 0, 4, 4]);
  assert.deepEqual(u.tasks[0].actualWork.slice(0, 3).map((m) => m / H), [8, 4, 0], 'half of 24 hours is done: the first twelve');
  assert.deepEqual(u.tasks[0].cost.slice(0, 3), [840, 800, 800], 'the cost per use falls on the first day');
  assert.equal(u.tasks[1].cost[3], 4 * 100 + 40);
  assert.equal(u.tasks[1].cost[8], 4 * 100 + 700, 'the fixed cost falls due on the last day');
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  assert.equal(sum(u.total.work), fig.total.work);
  assert.ok(Math.abs(sum(u.total.cost) - fig.total.cost) < 1e-6);
  assert.equal(fig.total.cost, 2400 + 40 + 1600 + 40 + 700);
  assert.ok(Math.abs(u.total.cumulative[8] - fig.total.cost) < 1e-6);
  const res = u.resources.get(doc.resources[0].id);
  assert.deepEqual(res.peak.slice(0, 5), [1, 1, 1, 0.5, 0.5]);
  assert.deepEqual(res.capacity.slice(0, 7), [480, 480, 480, 480, 480, 0, 0]);
  const weeks = buckets(sched.start, sched.finish, 'week');
  assert.deepEqual(weeks.map((w) => w.label), ['9 Mar', '16 Mar']);
  assert.deepEqual(usage(doc, sched, fig, weeks).total.work.map((m) => m / H), [32, 8]);
  // the planned-value curve from a baseline
  f.run((d) => ops.setBaseline(d, 0));
  const curve = plannedCurve(f.store.doc, f.store.sched, weeks, 0);
  assert.ok(Math.abs(curve[1] - f.store.fig.total.cost) < 1e-6);
  assert.ok(curve[0] > 0 && curve[0] < curve[1]);
});

test('calendars and project settings: checked before they are taken', () => {
  const f = fixture();
  let cal;
  f.run((d) => { cal = ops.addCalendar(d, { name: 'Four days', base: d.calendars[0].id }); ops.setCalendar(d, cal, { week: [null, null, null, null, null, [], null] }); ops.setTask(d, f.ids.A, { calendar: cal }); });
  f.set('A', { start: '2026-03-12' });
  assert.deepEqual(f.span('A'), ['2026-03-12T08:00', '2026-03-17T17:00'], 'Thursday, then Monday and Tuesday: no Fridays');
  says(() => f.run((d) => ops.setCalendar(d, cal, { week: [[], [[600, 500]], [], [], [], [], []] })), /later end/);
  says(() => f.run((d) => ops.setCalendar(d, d.calendars[0].id, { week: [[], [], [], [], [], [], []] })), /at least one working day/);
  says(() => f.run((d) => ops.deleteCalendar(d, d.calendars[0].id)), /project's calendar/);
  says(() => f.run((d) => ops.setCalendar(d, d.calendars[0].id, { base: cal })), /based on itself/);
  f.run((d) => ops.deleteCalendar(d, cal));
  assert.equal(f.t('A').calendar, null);
  f.run((d) => ops.setProject(d, { name: 'Bridge', start: '2026-04-01', currency: '€', criticalSlack: D }));
  assert.equal(f.store.doc.settings.start, '2026-04-01T08:00');
  assert.deepEqual(f.span('B'), ['2026-04-01T08:00', '2026-04-02T17:00']);
  says(() => f.run((d) => ops.setProject(d, { name: '  ' })), /needs a name/);
});

test('copy and paste tasks with their links; a saved file reads back the same', () => {
  const f = fixture([['P', 1], ['a', 2], ['b', 3]]);
  f.run((d) => { ops.shiftLevel(d, [f.ids.a, f.ids.b], 1); ops.addLink(d, { from: f.ids.a, to: f.ids.b, lag: D }); ops.setTask(d, f.ids.a, { percent: 50 }); });
  const clip = ops.copyTasks(f.store.doc, [f.ids.P]);
  let pasted;
  f.run((d) => { pasted = ops.pasteTasks(d, JSON.parse(JSON.stringify(clip))); });
  const doc = f.store.doc;
  assert.deepEqual(doc.tasks.map((t) => `${t.name}${t.level}`), ['P0', 'a1', 'b1', 'P1', 'a2', 'b2'], 'pasted at the end, under the last row\'s summary');
  assert.equal(doc.links.length, 2);
  assert.equal(doc.tasks[4].percent, 0, 'progress is not copied');
  assert.equal(new Set(doc.tasks.map((t) => t.id)).size, 6);
  assert.equal(pasted.length, 3);
  const back = parseProject(serialise(doc));
  assert.deepEqual(back, JSON.parse(serialise(doc)));
  assert.throws(() => parseProject('{"format":"something else"}'), /not an InSys Projects file/);
  assert.throws(() => parseProject('not json'), /damaged/);
});

test('a link that would loop through a summary is refused by the store as well', () => {
  const f = fixture([['S', 1], ['k', 1], ['X', 1]]);
  f.run((d) => { ops.shiftLevel(d, [f.ids.k], 1); ops.addLink(d, { from: f.ids.S, to: f.ids.X }); });
  says(() => f.run((d) => ops.addLink(d, { from: f.ids.X, to: f.ids.k })), /circle/);
  assert.throws(() => f.store.commit('raw', (d) => { d.links.push({ id: 'zz', from: f.ids.X, to: f.ids.k, type: 'FS', lag: 0, lagUnit: 'd', lagElapsed: false, lagPercent: null }); }), CycleError);
  assert.equal(f.store.doc.links.length, 1);
});
