import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers-core.mjs';
import { criticalPath, dependencyProblem, planSchedule } from '../app/js/core/schedule.js';
import { nextDate, nextOccurrence, describeRecur } from '../app/js/core/recur.js';

const span = (f, id) => [f.task(id).start, f.task(id).due];

test('finish to start: the next task starts the working day after, and keeps its length', () => {
  const f = fixture();
  const a = f.add({ title: 'A', start: '2026-03-09', due: '2026-03-11' }), b = f.add({ title: 'B', start: '2026-03-09', due: '2026-03-10' });
  f.run((d) => f.ops.addDependency(d, b, a));
  assert.deepEqual(span(f, b), ['2026-03-12', '2026-03-13']);
  f.set(a, { due: '2026-03-13' }); // A now ends on Friday
  assert.deepEqual(span(f, b), ['2026-03-16', '2026-03-17'], 'pushed over the weekend');
  f.set(a, { start: '2026-03-09', due: '2026-03-09' });
  assert.deepEqual(span(f, b), ['2026-03-16', '2026-03-17'], 'moving the first task earlier leaves a gap; nothing is pulled back');
  f.run((d) => { for (const [id, s] of planSchedule(d.s, f.ids.project, 'tighten')) Object.assign(d.edit('tasks', id), s); });
  assert.deepEqual(span(f, b), ['2026-03-10', '2026-03-11'], '"tighten" pulls it back to the earliest day allowed');
});

test('the other three kinds of link and waiting time between tasks', () => {
  const f = fixture();
  const a = f.add({ title: 'A', start: '2026-03-10', due: '2026-03-12' });
  const ss = f.add({ title: 'SS', start: '2026-03-02', due: '2026-03-03' }), ff = f.add({ title: 'FF', start: '2026-03-02', due: '2026-03-03' });
  const sf = f.add({ title: 'SF', start: '2026-03-02', due: '2026-03-03' }), lag = f.add({ title: 'Lag', start: '2026-03-02', due: '2026-03-02' });
  const lead = f.add({ title: 'Lead', start: '2026-03-02', due: '2026-03-03' });
  f.run((d) => {
    f.ops.addDependency(d, ss, a, 'SS'); f.ops.addDependency(d, ff, a, 'FF'); f.ops.addDependency(d, sf, a, 'SF', 1);
    f.ops.addDependency(d, lag, a, 'FS', 2); f.ops.addDependency(d, lead, a, 'FS', -1);
  });
  assert.deepEqual(span(f, ss), ['2026-03-10', '2026-03-11'], 'starts when A starts');
  assert.deepEqual(span(f, ff), ['2026-03-11', '2026-03-12'], 'finishes when A finishes');
  assert.deepEqual(span(f, sf), ['2026-03-10', '2026-03-11'], 'finishes a day after A starts');
  assert.deepEqual(span(f, lag), ['2026-03-17', '2026-03-17'], 'two working days of waiting, over the weekend');
  assert.deepEqual(span(f, lead), ['2026-03-12', '2026-03-13'], 'one day of overlap');
});

test('a chain moves as a whole, holidays are skipped and finished tasks stay put', () => {
  const f = fixture();
  f.run((d) => d.settings({ holidays: [{ date: '2026-03-12', name: 'Founders day' }] }));
  const a = f.add({ title: 'A', start: '2026-03-09', due: '2026-03-10' }), b = f.add({ title: 'B', start: '2026-03-11', due: '2026-03-11' });
  const c = f.add({ title: 'C', start: '2026-03-13', due: '2026-03-13' }), done = f.add({ title: 'Done', start: '2026-03-09', due: '2026-03-09', status: f.status('Done') });
  f.run((d) => { f.ops.addDependency(d, b, a); f.ops.addDependency(d, c, b); f.ops.addDependency(d, done, a); });
  assert.deepEqual(span(f, b), ['2026-03-11', '2026-03-11']);
  assert.deepEqual(span(f, c), ['2026-03-13', '2026-03-13'], 'the 12th is a holiday');
  f.set(a, { due: '2026-03-11' });
  assert.deepEqual(span(f, b), ['2026-03-13', '2026-03-13']);
  assert.deepEqual(span(f, c), ['2026-03-16', '2026-03-16']);
  assert.deepEqual(span(f, done), ['2026-03-09', '2026-03-09'], 'finished work is history');
});

test('milestones share a day with the work before them; a kick-off shares a day with the work after it', () => {
  const f = fixture();
  const kick = f.add({ title: 'Kick-off', type: 'milestone', due: '2026-03-09' });
  const a = f.add({ title: 'A', start: '2026-03-02', due: '2026-03-03' }), ms = f.add({ title: 'Approved', type: 'milestone', due: '2026-03-02' }), b = f.add({ title: 'B', start: '2026-03-02', due: '2026-03-02' });
  f.run((d) => { f.ops.addDependency(d, a, kick); f.ops.addDependency(d, ms, a); f.ops.addDependency(d, b, ms); });
  assert.deepEqual(span(f, a), ['2026-03-09', '2026-03-10'], 'work starts on the day of the kick-off');
  assert.deepEqual(span(f, ms), ['2026-03-10', '2026-03-10'], 'the milestone sits on the last day of the work');
  assert.deepEqual(span(f, b), ['2026-03-11', '2026-03-11'], 'what follows starts the next day');
});

test('a link to a group moves all of its subtasks together', () => {
  const f = fixture();
  const a = f.add({ title: 'A', start: '2026-03-09', due: '2026-03-10' }), g = f.add({ title: 'Group' });
  const k1 = f.add({ title: 'K1', parent: g, start: '2026-03-09', due: '2026-03-09' }), k2 = f.add({ title: 'K2', parent: g, start: '2026-03-10', due: '2026-03-12' });
  f.run((d) => f.ops.addDependency(d, g, a));
  assert.deepEqual(span(f, k1), ['2026-03-11', '2026-03-11']);
  assert.deepEqual(span(f, k2), ['2026-03-12', '2026-03-16'], 'two days later, same three working days');
});

test('loops and nonsense links are refused with a reason', () => {
  const f = fixture();
  const a = f.add({ title: 'A' }), b = f.add({ title: 'B' }), c = f.add({ title: 'C' }), g = f.add({ title: 'G' }), k = f.add({ title: 'K', parent: g });
  f.run((d) => { f.ops.addDependency(d, b, a); f.ops.addDependency(d, c, b); });
  const why = (s, p) => dependencyProblem(f.store.index, s, p);
  assert.match(why(a, a), /itself/);
  assert.match(why(a, c), /loop/);
  assert.match(why(g, k), /subtask or parent/);
  assert.match(why(k, g), /subtask or parent/);
  assert.equal(why(c, a), null);
  f.run((d) => f.ops.addDependency(d, g, c));
  assert.match(why(a, k), /loop/, 'A waits for K, K is part of G, G waits for C, C waits for A');
  assert.throws(() => f.run((d) => f.ops.addDependency(d, a, c)), /loop/);
  assert.deepEqual(f.task(a).deps, []);
});

test('a task with only a due date keeps only a due date when it is pushed', () => {
  const f = fixture();
  const a = f.add({ title: 'A', start: '2026-03-09', due: '2026-03-11' }), b = f.add({ title: 'B', due: '2026-03-10' });
  f.run((d) => f.ops.addDependency(d, b, a));
  assert.deepEqual(span(f, b), [null, '2026-03-12']);
});

test('automatic scheduling can be switched off for a project', () => {
  const f = fixture();
  f.run((d) => f.ops.updateProject(d, f.ids.project, { autoSchedule: false }));
  const a = f.add({ title: 'A', start: '2026-03-09', due: '2026-03-11' }), b = f.add({ title: 'B', start: '2026-03-09', due: '2026-03-10' });
  f.run((d) => f.ops.addDependency(d, b, a));
  assert.deepEqual(span(f, b), ['2026-03-09', '2026-03-10']);
});

test('the critical path is the chain with no room to spare', () => {
  const f = fixture();
  const a = f.add({ title: 'A', start: '2026-03-09', due: '2026-03-11' }), b = f.add({ title: 'B', start: '2026-03-12', due: '2026-03-17' });
  const c = f.add({ title: 'C', start: '2026-03-12', due: '2026-03-12' }), d = f.add({ title: 'D', start: '2026-03-18', due: '2026-03-18' });
  const loose = f.add({ title: 'Loose', start: '2026-03-09', due: '2026-03-10' });
  f.run((dr) => { f.ops.addDependency(dr, b, a); f.ops.addDependency(dr, c, a); f.ops.addDependency(dr, d, b); f.ops.addDependency(dr, d, c); });
  const cp = criticalPath(f.store.index, f.ids.project);
  assert.equal(cp.end, '2026-03-18');
  assert.deepEqual([a, b, c, d, loose].map((id) => cp.slack.get(id)), [0, 0, 3, 0, 6]);
  assert.deepEqual([...cp.critical].map((id) => f.task(id).title).sort(), ['A', 'B', 'D']);
});

test('repeating: the next date for every kind of repetition', () => {
  assert.equal(nextDate({ freq: 'daily', interval: 3, weekdays: [] }, '2026-03-09'), '2026-03-12');
  assert.equal(nextDate({ freq: 'weekly', interval: 2, weekdays: [] }, '2026-03-09'), '2026-03-23');
  assert.equal(nextDate({ freq: 'weekly', interval: 1, weekdays: [1, 3, 5] }, '2026-03-09'), '2026-03-11');
  assert.equal(nextDate({ freq: 'weekly', interval: 2, weekdays: [1, 3, 5] }, '2026-03-13'), '2026-03-23', 'after Friday comes the Monday two weeks on');
  assert.equal(nextDate({ freq: 'monthly', interval: 1, weekdays: [] }, '2026-01-31'), '2026-02-28');
  assert.equal(nextDate({ freq: 'yearly', interval: 1, weekdays: [] }, '2024-02-29'), '2025-02-28');
  const late = nextOccurrence({ start: null, due: '2026-03-02', recur: { freq: 'weekly', interval: 1, weekdays: [], until: null, from: 'due' } }, '2026-03-20');
  assert.equal(late.due, '2026-03-23', 'a task finished late skips the occurrences it missed');
  assert.equal(describeRecur({ freq: 'weekly', interval: 2, weekdays: [1, 3], until: '2026-12-31', from: 'due' }), 'Every 2 weeks on Mon, Wed until 2026-12-31');
  assert.equal(describeRecur(null), 'Does not repeat');
});
