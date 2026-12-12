// What slack means, checked on hundreds of made-up projects rather than taken on trust:
//  - a task that starts at its late start delays nothing: the project does not end later and no
//    other task passes its own late finish;
//  - a task that slips by its free slack moves no other task;
//  - and in both cases a day more does delay something, for nearly every task (a few may slip
//    further: where calendars differ the engine stays on the safe side).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomProject, schedule, iso } from './helpers-core.mjs';
import { parseMoment } from '../app/js/core/time.js';

const SETS = [
  ['one calendar', { alap: false, calendars: false }, 1, 120],
  ['a night-shift project', { alap: false, calendars: false, summaryLinks: false, projectCalendar: 'night', constraints: false, deadlines: false }, 1, 80],
  ['tasks on round-the-clock and night calendars', { alap: false }, 200, 320],
  ['day shifts, people with their own calendars, elapsed durations', { alap: false, calendars: 'day', resources: true, resourceCalendars: true, elapsed: true }, 1, 120],
];

for (const [label, features, from, to] of SETS) {
  test(`starting at the late start delays nothing: ${label}`, () => {
    let checked = 0, exact = 0;
    for (let seed = from; seed <= to; seed++) {
      const doc = randomProject(seed, features);
      const s = schedule(doc);
      const missed = (sch, d) => d.tasks.filter((t, i) => t.deadline && sch.rows[i].finish > parseMoment(t.deadline)).length;
      doc.tasks.forEach((t, i) => {
        const r = s.rows[i];
        if (r.summary || t.constraint !== 'asap' || r.totalSlack <= 0) return;
        checked++;
        const d2 = structuredClone(doc);
        d2.tasks[i].constraint = 'snet'; d2.tasks[i].constraintDate = iso(r.lsx);
        const s2 = schedule(d2);
        const over = d2.tasks.filter((x, k) => !s.rows[k].summary && k !== i && s.rows[k].totalSlack >= 0 && s.scheduler.p[k].cal.work(s.rows[k].lf, s2.rows[k].ef) > 0).map((x) => x.name);
        assert.deepEqual(over, [], `seed ${seed}: ${t.name} at its late start ${iso(r.lsx)} pushes these past their late finish`);
        assert.equal(s.calendar.work(s.finish, s2.finish) > 0, false, `seed ${seed}: ${t.name} at its late start ${iso(r.lsx)} moves the project's finish from ${iso(s.finish)} to ${iso(s2.finish)}`);
        const cal = s.scheduler.p[i].cal;
        d2.tasks[i].constraintDate = iso(cal.add(cal.nextStart(r.lsx), 480));
        const s3 = schedule(d2);
        if (s.calendar.work(s.finish, s3.finish) > 0 || missed(s3, d2) > missed(s, doc) || d2.tasks.some((x, k) => s3.rows[k].totalSlack < Math.min(0, s.rows[k].totalSlack))) exact++;
      });
    }
    assert.ok(checked > 300, `enough tasks with slack were checked (${checked})`);
    assert.ok(exact / checked > 0.9, `for most tasks a day more does delay something (${exact} of ${checked})`);
  });

  test(`slipping by the free slack moves no other task: ${label}`, () => {
    let checked = 0, exact = 0;
    for (let seed = from; seed <= to; seed++) {
      const doc = randomProject(seed, features);
      const s = schedule(doc);
      doc.tasks.forEach((t, i) => {
        const r = s.rows[i];
        if (r.summary || t.constraint !== 'asap' || !(r.freeSlack > 0) || r.freeStart == null) return;
        checked++;
        const cal = s.scheduler.p[i].cal;
        const calOf = (k) => s.scheduler.p[k].cal;
        const moved = (s2) => doc.tasks.filter((x, k) => k !== i && !s.rows[k].summary && (calOf(k).work(s.rows[k].start, s2.rows[k].start) > 0 || calOf(k).work(s.rows[k].finish, s2.rows[k].finish) > 0)).map((x) => x.name);
        const d2 = structuredClone(doc);
        d2.tasks[i].constraint = 'snet'; d2.tasks[i].constraintDate = iso(r.freeStart);
        assert.deepEqual(moved(schedule(d2)), [], `seed ${seed}: ${t.name} slipping to ${iso(r.freeStart)} (free slack ${r.freeSlack}) moves these`);
        d2.tasks[i].constraintDate = iso(cal.add(cal.nextStart(r.freeStart), 480));
        const s3 = schedule(d2);
        if (moved(s3).length || s.calendar.work(s.finish, s3.finish) > 0 || r.freeSlack === r.totalSlack) exact++;
      });
    }
    assert.ok(checked > 200, `enough tasks with free slack were checked (${checked})`);
    assert.ok(exact / checked > 0.95, `for most tasks a day more does move something (${exact} of ${checked})`);
  });
}

test('free slack is never more than total slack, and neither is negative for a task that is on time', () => {
  for (let seed = 1; seed <= 150; seed++) {
    const doc = randomProject(seed, { resources: true, elapsed: true });
    const s = schedule(doc);
    doc.tasks.forEach((t, i) => {
      const r = s.rows[i];
      assert.ok(r.freeSlack >= 0, `seed ${seed} ${t.name}: free slack ${r.freeSlack}`);
      if (!r.summary) assert.ok(r.freeSlack <= Math.max(0, r.totalSlack), `seed ${seed} ${t.name}: free ${r.freeSlack} total ${r.totalSlack}`);
      assert.ok(r.es <= r.ef && r.start <= r.finish, `seed ${seed} ${t.name}: starts before it ends`);
      // (a task with a date of its own can sit before the project's start, and so can the tasks that follow it)
      if (!r.summary && t.constraint === 'asap' && !t.manual && !s.scheduler.preds[i].length) assert.ok(r.start >= s.projectStart, `seed ${seed} ${t.name}: not before the project's start`);
    });
  }
});

test('the same project always gives the same schedule, whatever order the links are stored in', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const doc = randomProject(seed);
    const a = schedule(doc);
    const d2 = structuredClone(doc); d2.links.reverse();
    const b = schedule(d2);
    doc.tasks.forEach((t, i) => { for (const k of ['start', 'finish', 'ls', 'lf', 'totalSlack', 'freeSlack']) assert.equal(a.rows[i][k], b.rows[i][k], `seed ${seed} ${t.name} ${k}`); });
  }
});
