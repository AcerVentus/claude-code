// The scheduling engine on small projects whose dates were worked out by hand.
// The standard calendar is Monday to Friday, 08:00 to 12:00 and 13:00 to 17:00. Monday is 9 March 2026.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plan, dates, D, H, blank } from './helpers-core.mjs';
import { schedule, findCycle, CycleError } from '../app/js/core/schedule.js';
import { newTask, newLink, newCalendar, newResource, newAssignment } from '../app/js/core/model.js';
import { iso } from '../app/js/core/time.js';

const span = (d, n) => [d[n].start, d[n].finish];

test('finish to start: a chain, a side task with slack, and a closing milestone', () => {
  const { doc } = plan([{ n: 'A', d: 3 }, { n: 'B', d: 2, after: 'A' }, { n: 'C', d: 1, after: 'A' }, { n: 'M', d: 0, after: ['B', 'C'] }]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'A'), ['2026-03-09T08:00', '2026-03-11T17:00']);
  assert.deepEqual(span(d, 'B'), ['2026-03-12T08:00', '2026-03-13T17:00']);
  assert.deepEqual(span(d, 'C'), ['2026-03-12T08:00', '2026-03-12T17:00']);
  assert.deepEqual(span(d, 'M'), ['2026-03-13T17:00', '2026-03-13T17:00'], 'a milestone sits at the end of the day its last task ends');
  assert.deepEqual([d.A.slack, d.B.slack, d.C.slack, d.M.slack], [0, 0, D, 0]);
  assert.deepEqual([d.C.ls, d.C.lf], ['2026-03-13T08:00', '2026-03-13T17:00']);
  assert.deepEqual([d.A.critical, d.B.critical, d.C.critical, d.M.critical], [true, true, false, true]);
  assert.equal(d.C.free, D, 'C can slip a day before it moves the milestone');
  const s = schedule(doc);
  assert.equal(iso(s.finish), '2026-03-13T17:00');
});

test('a task that ends mid-morning: the next one carries on from there, across lunch and the weekend', () => {
  const { doc } = plan([{ n: 'A', duration: 3 * H }, { n: 'B', duration: 6 * H, after: 'A' }, { n: 'C', duration: 2 * D + 4 * H, after: 'B' }]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'A'), ['2026-03-09T08:00', '2026-03-09T11:00']);
  assert.deepEqual(span(d, 'B'), ['2026-03-09T11:00', '2026-03-10T09:00'], 'one hour before lunch, four after, one the next morning');
  assert.deepEqual(span(d, 'C'), ['2026-03-10T09:00', '2026-03-12T14:00']);
});

test('the four kinds of link', () => {
  const { doc } = plan([
    { n: 'A', d: 2, constraint: 'snet', constraintDate: '2026-03-11T08:00' },
    { n: 'SS', d: 2, after: { n: 'A', type: 'SS' } },
    { n: 'FF', d: 1, after: { n: 'A', type: 'FF' } },
    { n: 'SF', d: 1, after: { n: 'A', type: 'SF' } },
    { n: 'FS', d: 1, after: 'A' },
  ]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'A'), ['2026-03-11T08:00', '2026-03-12T17:00']);
  assert.deepEqual(span(d, 'SS'), ['2026-03-11T08:00', '2026-03-12T17:00'], 'starts when A starts');
  assert.deepEqual(span(d, 'FF'), ['2026-03-12T08:00', '2026-03-12T17:00'], 'finishes when A finishes');
  assert.deepEqual(span(d, 'SF'), ['2026-03-10T08:00', '2026-03-10T17:00'], 'finishes when A starts: the day before');
  assert.deepEqual(span(d, 'FS'), ['2026-03-13T08:00', '2026-03-13T17:00']);
});

test('waiting time on a link: working days, a lead, elapsed time and a share of the task before', () => {
  const { doc } = plan([
    { n: 'A', d: 2, constraint: 'snet', constraintDate: '2026-03-11T08:00' }, // Wednesday and Thursday
    { n: 'Lag', d: 1, after: { n: 'A', lag: 2 * D } },
    { n: 'Lead', d: 1, after: { n: 'A', lag: -D } },
    { n: 'Elapsed', d: 1, after: { n: 'A', lag: 1440, lagElapsed: true } },
    { n: 'Half', d: 1, after: { n: 'A', lagPercent: 50 } },
    { n: 'SSlag', d: 1, after: { n: 'A', type: 'SS', lag: D } },
    { n: 'FFlag', d: 1, after: { n: 'A', type: 'FF', lag: D } },
  ]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'Lag'), ['2026-03-17T08:00', '2026-03-17T17:00'], 'Friday and Monday are the two days of waiting');
  assert.deepEqual(span(d, 'Lead'), ['2026-03-12T08:00', '2026-03-12T17:00'], 'starts a working day before A ends');
  assert.deepEqual(span(d, 'Elapsed'), ['2026-03-16T08:00', '2026-03-16T17:00'], '24 hours after Thursday 17:00 is Friday 17:00, so Monday morning');
  assert.deepEqual(span(d, 'Half'), ['2026-03-16T08:00', '2026-03-16T17:00'], 'half of two days is one working day of waiting: all of Friday');
  assert.deepEqual(span(d, 'SSlag'), ['2026-03-12T08:00', '2026-03-12T17:00']);
  assert.deepEqual(span(d, 'FFlag'), ['2026-03-13T08:00', '2026-03-13T17:00']);
});

test('dated constraints that hold a task back', () => {
  const { doc } = plan([
    { n: 'SNET', d: 1, constraint: 'snet', constraintDate: '2026-03-12T08:00' },
    { n: 'FNET', d: 2, constraint: 'fnet', constraintDate: '2026-03-13T17:00' },
    { n: 'Weekend', d: 1, constraint: 'snet', constraintDate: '2026-03-14T08:00' },
    { n: 'After', d: 1, after: 'SNET' },
  ]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'SNET'), ['2026-03-12T08:00', '2026-03-12T17:00']);
  assert.deepEqual(span(d, 'FNET'), ['2026-03-12T08:00', '2026-03-13T17:00'], 'placed so that it ends on the date');
  assert.deepEqual(span(d, 'Weekend'), ['2026-03-16T08:00', '2026-03-16T17:00'], 'a date on a Saturday means the next working time');
  assert.deepEqual(span(d, 'After'), ['2026-03-13T08:00', '2026-03-13T17:00']);
});

test('dated constraints that win over links, and the negative slack they cause', () => {
  const { doc } = plan([
    { n: 'A', d: 5 },
    { n: 'MSO', d: 1, after: 'A', constraint: 'mso', constraintDate: '2026-03-11T08:00' },
    { n: 'MFO', d: 1, after: 'A', constraint: 'mfo', constraintDate: '2026-03-12T17:00' },
    { n: 'SNLT', d: 1, after: 'A', constraint: 'snlt', constraintDate: '2026-03-13T08:00' },
    { n: 'FNLT', d: 1, after: 'A', constraint: 'fnlt', constraintDate: '2026-03-20T17:00' },
  ]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'A'), ['2026-03-09T08:00', '2026-03-13T17:00']);
  assert.deepEqual(span(d, 'MSO'), ['2026-03-11T08:00', '2026-03-11T17:00'], 'the date wins over the link');
  assert.deepEqual(span(d, 'MFO'), ['2026-03-12T08:00', '2026-03-12T17:00']);
  assert.deepEqual(span(d, 'SNLT'), ['2026-03-13T08:00', '2026-03-13T17:00']);
  assert.deepEqual(span(d, 'FNLT'), ['2026-03-16T08:00', '2026-03-16T17:00'], 'not yet late, so the link places it');
  // A would have to end on Tuesday for MSO to start on Wednesday: three working days too late
  assert.equal(d.A.slack, -3 * D);
  assert.deepEqual([d.A.ls, d.A.lf], ['2026-03-04T08:00', '2026-03-10T17:00']);
  assert.equal(d.A.critical, true);
  assert.equal(d.FNLT.slack, 0, 'it is the last task of the project, so it has no slack though its date is four days on');
  assert.equal(d.SNLT.slack, 0);
});

test('a deadline does not move a task but takes its slack', () => {
  const { doc } = plan([{ n: 'A', d: 3 }, { n: 'B', d: 2, after: 'A', deadline: '2026-03-12T17:00' }, { n: 'C', d: 10 }]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'B'), ['2026-03-12T08:00', '2026-03-13T17:00']);
  assert.equal(d.B.slack, -D, 'one day past its deadline');
  assert.equal(d.A.slack, -D);
  assert.equal(d.C.slack, 0);
});

test('as late as possible: the task sits at its late dates and the task before it keeps its slack', () => {
  const { doc } = plan([{ n: 'A', d: 1 }, { n: 'Late', d: 1, after: 'A', constraint: 'alap' }, { n: 'Long', d: 5 }, { n: 'End', d: 0, after: ['Late', 'Long'] }]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'Late'), ['2026-03-13T08:00', '2026-03-13T17:00']);
  assert.equal(d.Late.slack, 0);
  assert.deepEqual(span(d, 'A'), ['2026-03-09T08:00', '2026-03-09T17:00']);
  assert.equal(d.A.slack, 3 * D);
});

test('calendars: a holiday, a worked Saturday, and a task with its own calendar', () => {
  const { doc } = plan([{ n: 'A', d: 5 }, { n: 'B', d: 2, after: 'A' }, { n: 'Cure', duration: 30 * H, after: 'A' }, { n: 'Night', d: 1, after: 'A' }], {
    setup(p, by) {
      p.calendars[0].exceptions.push({ name: 'Holiday', from: '2026-03-11', to: '2026-03-11', hours: [] }, { name: 'Catch up', from: '2026-03-14', to: '2026-03-14', hours: [[480, 720]] });
      by.get('Cure').calendar = p.calendars.find((c) => c.name === '24 hours').id;
      by.get('Night').calendar = p.calendars.find((c) => c.name === 'Night shift').id;
    },
  });
  const d = dates(doc);
  // Monday, Tuesday, (holiday), Thursday, Friday, four hours on Saturday, then four on Monday
  assert.deepEqual(span(d, 'A'), ['2026-03-09T08:00', '2026-03-16T12:00']);
  assert.deepEqual(span(d, 'B'), ['2026-03-16T13:00', '2026-03-18T12:00']);
  assert.deepEqual(span(d, 'Cure'), ['2026-03-16T12:00', '2026-03-17T18:00'], '30 hours round the clock');
  assert.deepEqual(span(d, 'Night'), ['2026-03-16T23:00', '2026-03-17T08:00'], 'the night shift: 23:00 to 08:00 with an hour off at 03:00');
});

test('elapsed durations run through nights and weekends', () => {
  const { doc } = plan([{ n: 'Pour', d: 1, constraint: 'snet', constraintDate: '2026-03-13T08:00' }, { n: 'Cure', duration: 3 * 1440, elapsed: true, after: 'Pour' }, { n: 'Strip', d: 1, after: 'Cure' }]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'Cure'), ['2026-03-13T17:00', '2026-03-16T17:00'], 'starts the moment the pour ends, on Friday evening');
  assert.deepEqual(span(d, 'Strip'), ['2026-03-17T08:00', '2026-03-17T17:00']);
});

test('summary tasks take their dates from the tasks under them', () => {
  const { doc } = plan([{ n: 'Phase', level: 0 }, { n: 'A', d: 2, level: 1 }, { n: 'B', d: 3, level: 1, after: 'A' }, { n: 'Sub', level: 1 }, { n: 'C', d: 1, level: 2 }, { n: 'After', d: 1, level: 0, after: 'Phase' }]);
  const s = schedule(doc);
  const d = dates(doc);
  assert.deepEqual(span(d, 'Phase'), ['2026-03-09T08:00', '2026-03-13T17:00']);
  assert.equal(d.Phase.duration, 5 * D);
  assert.deepEqual(span(d, 'Sub'), ['2026-03-09T08:00', '2026-03-09T17:00']);
  assert.deepEqual(span(d, 'After'), ['2026-03-16T08:00', '2026-03-16T17:00'], 'a link from a summary waits for everything under it');
  assert.equal(d.Phase.critical, true, 'a summary is critical when a task under it is');
  assert.equal(d.Sub.critical, false);
  assert.equal(d.C.slack, 4 * D);
  assert.equal(s.rows[0].summary, true);
});

test('links on summary tasks: into a summary holds every task under it; a start link out follows the summary\'s start', () => {
  const { doc } = plan([
    { n: 'Prep', d: 2 },
    { n: 'Phase', level: 0, after: 'Prep' }, { n: 'X', d: 1, level: 1 }, { n: 'Y', d: 3, level: 1 },
    { n: 'Hold', d: 4 },
    { n: 'Phase 2', level: 0 }, { n: 'P', d: 1, level: 1, after: 'Hold' }, { n: 'Q', d: 1, level: 1, constraint: 'snet', constraintDate: '2026-03-11T08:00' },
    { n: 'Follows', d: 1, after: { n: 'Phase 2', type: 'SS', lag: D } },
  ]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'X'), ['2026-03-11T08:00', '2026-03-11T17:00']);
  assert.deepEqual(span(d, 'Y'), ['2026-03-11T08:00', '2026-03-13T17:00']);
  assert.deepEqual(span(d, 'P'), ['2026-03-13T08:00', '2026-03-13T17:00']);
  assert.deepEqual(span(d, 'Phase 2'), ['2026-03-11T08:00', '2026-03-13T17:00'], 'Q starts first, on Wednesday');
  assert.deepEqual(span(d, 'Follows'), ['2026-03-12T08:00', '2026-03-12T17:00'], 'a day after the summary starts, whichever task under it that is');
});

test('progress: a started task keeps its actual start, and what is left is scheduled after the work done', () => {
  const { doc } = plan([
    { n: 'Done', d: 2, actualStart: '2026-03-10T08:00', actualFinish: '2026-03-12T17:00', percent: 100 },
    { n: 'Half', d: 4, actualStart: '2026-03-10T08:00', percent: 50 },
    { n: 'Split', d: 4, actualStart: '2026-03-09T08:00', percent: 25, resume: '2026-03-16T08:00' },
    { n: 'Next', d: 1, after: 'Done' },
  ]);
  const s = schedule(doc);
  const d = dates(doc);
  assert.deepEqual(span(d, 'Done'), ['2026-03-10T08:00', '2026-03-12T17:00'], 'actual dates stand, though the project starts on the 9th');
  assert.deepEqual(span(d, 'Half'), ['2026-03-10T08:00', '2026-03-13T17:00']);
  assert.deepEqual(span(d, 'Split'), ['2026-03-09T08:00', '2026-03-18T17:00'], 'one day done on Monday, three more from the day work takes up again');
  const split = s.tasks.get(doc.tasks[2].id);
  assert.deepEqual(split.parts.map((p) => p.map(iso)), [['2026-03-09T08:00', '2026-03-09T17:00'], ['2026-03-16T08:00', '2026-03-18T17:00']]);
  assert.equal(iso(s.tasks.get(doc.tasks[1].id).stop), '2026-03-11T17:00');
  assert.deepEqual(span(d, 'Next'), ['2026-03-13T08:00', '2026-03-13T17:00']);
  assert.equal(d.Done.critical, false, 'a finished task is never critical');
});

test('progress: a weekend between stopping and taking up again is not a break in the bar', () => {
  // a day is done by Friday evening, and work is said to take up again on Monday morning
  const { doc } = plan([{ n: 'Over the weekend', d: 3, actualStart: '2026-03-13T08:00', percent: 100 / 3, resume: '2026-03-16T08:00' }, { n: 'Really split', d: 3, actualStart: '2026-03-13T08:00', percent: 100 / 3, resume: '2026-03-17T08:00' }]);
  const s = schedule(doc);
  const parts = (i) => s.tasks.get(doc.tasks[i].id).parts.map((p) => p.map(iso));
  assert.deepEqual(parts(0), [['2026-03-13T08:00', '2026-03-17T17:00']], 'one bar');
  assert.deepEqual(parts(1), [['2026-03-13T08:00', '2026-03-13T17:00'], ['2026-03-17T08:00', '2026-03-18T17:00']], 'a working day lies between: two bars');
});

test('a person with their own calendar: the task is worked when they work', () => {
  const doc = blank();
  const own = newCalendar({ name: 'Ana', base: doc.calendars[0].id });
  own.exceptions.push({ name: 'Leave', from: '2026-03-10', to: '2026-03-11', hours: [] });
  doc.calendars.push(own);
  const ana = newResource({ name: 'Ana', calendar: own.id }), ben = newResource({ name: 'Ben' });
  doc.resources.push(ana, ben);
  const a = newTask({ name: 'A', duration: 3 * D }), b = newTask({ name: 'B', duration: 3 * D }), c = newTask({ name: 'C', duration: 3 * D, ignoreResCal: true }), f = newTask({ name: 'Fixed', duration: 3 * D, type: 'duration' });
  doc.tasks.push(a, b, c, f);
  doc.assignments.push(newAssignment({ task: a.id, resource: ana.id, units: 1, work: 3 * D }), newAssignment({ task: b.id, resource: ana.id, units: 1, work: 3 * D }), newAssignment({ task: b.id, resource: ben.id, units: 1, work: 3 * D }),
    newAssignment({ task: c.id, resource: ana.id, units: 1, work: 3 * D }), newAssignment({ task: f.id, resource: ana.id, units: 1, work: 3 * D }));
  const d = dates(doc);
  assert.deepEqual(span(d, 'A'), ['2026-03-09T08:00', '2026-03-13T17:00'], 'Monday, then Thursday and Friday after her leave');
  assert.deepEqual(span(d, 'B'), ['2026-03-09T08:00', '2026-03-13T17:00'], 'ends when the last person ends');
  assert.deepEqual(span(d, 'C'), ['2026-03-09T08:00', '2026-03-11T17:00'], 'told to ignore resource calendars');
  assert.deepEqual(span(d, 'Fixed'), ['2026-03-09T08:00', '2026-03-11T17:00'], 'a fixed-duration task keeps its dates');
});

test('a task placed by hand stays where it is put, and a leveling delay pushes a task on', () => {
  const { doc } = plan([{ n: 'A', d: 2 }, { n: 'Hand', d: 1, after: 'A', manual: true, manualStart: '2026-03-09T08:00' }, { n: 'Delayed', d: 1, levelDelay: 2 * 1440 }, { n: 'Next', d: 1, after: 'Hand' }]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'Hand'), ['2026-03-09T08:00', '2026-03-09T17:00'], 'links do not move it');
  assert.deepEqual(span(d, 'Delayed'), ['2026-03-11T08:00', '2026-03-11T17:00'], 'two days later, counted on the clock');
  assert.deepEqual(span(d, 'Next'), ['2026-03-10T08:00', '2026-03-10T17:00']);
  const moved = dates(doc, { delays: new Map([[doc.tasks[2].id, 1440]]) });
  assert.deepEqual(span(moved, 'Delayed'), ['2026-03-10T08:00', '2026-03-10T17:00'], 'delays can be tried without storing them');
});

test('nothing is pulled to before the project starts', () => {
  const { doc } = plan([{ n: 'A', d: 1 }, { n: 'Before', d: 3, after: { n: 'A', type: 'SF' } }, { n: 'Lead', d: 1, after: { n: 'A', lag: -3 * D } }]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'Before'), ['2026-03-09T08:00', '2026-03-11T17:00']);
  assert.deepEqual(span(d, 'Lead'), ['2026-03-09T08:00', '2026-03-09T17:00']);
});

test('links in a circle are found, also through a summary', () => {
  const { doc, id } = plan([{ n: 'A', d: 1 }, { n: 'B', d: 1, after: 'A' }, { n: 'C', d: 1, after: 'B' }, { n: 'S' }, { n: 'K', level: 1, after: 'C' }]);
  assert.equal(findCycle(doc), null);
  assert.deepEqual(new Set(findCycle(doc, [newLink({ from: id('C'), to: id('A') })])), new Set([id('A'), id('B'), id('C')]));
  assert.ok(findCycle(doc, [newLink({ from: id('S'), to: id('A') })]), 'S stands for K, which already follows A');
  doc.links.push(newLink({ from: id('C'), to: id('A') }));
  assert.throws(() => schedule(doc), CycleError);
});

test('an empty project and a project of one milestone', () => {
  const doc = blank();
  const s = schedule(doc);
  assert.equal(iso(s.start), '2026-03-09T08:00');
  assert.equal(iso(s.finish), '2026-03-09T08:00');
  doc.tasks.push(newTask({ name: 'Go', duration: 0 }));
  const d = dates(doc);
  assert.deepEqual(span(d, 'Go'), ['2026-03-09T08:00', '2026-03-09T08:00']);
});

test('late dates across a weekend read as the end of Friday for a finish and Monday morning for a start', () => {
  const { doc } = plan([{ n: 'A', d: 5 }, { n: 'B', d: 5, after: 'A' }, { n: 'Side', d: 2, after: 'A' }, { n: 'Mark', d: 0, after: 'Side' }]);
  const d = dates(doc);
  assert.deepEqual([d.Side.ls, d.Side.lf], ['2026-03-19T08:00', '2026-03-20T17:00']);
  assert.deepEqual([d.Mark.ls, d.Mark.lf], ['2026-03-20T17:00', '2026-03-20T17:00']);
  assert.equal(d.Side.slack, 3 * D);
  assert.equal(d.Side.free, 0, 'the milestone after it moves as soon as it slips');
  assert.equal(d.Mark.free, 3 * D);
});
