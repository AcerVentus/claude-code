// Working with Microsoft Project and Primavera: the rules the engine follows so that a file opened
// from either program shows the dates that program showed, and the things that travel in the files
// (activity IDs, expenses, baselines). The real files are opened in core-reader.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { plan, dates, mpxj, mpxjSkip, tmpDir, schedule, figures, iso, D, H } from './helpers-core.mjs';
import { newResource, newAssignment, parseProject, serialise } from '../app/js/core/model.js';
import { toMspdi, fromMspdi } from '../app/js/core/mspdi.js';
import { toXer, fromXer, parseXerTables } from '../app/js/core/xer.js';
import { compareDates, datesSentence } from '../app/js/core/compare.js';
import { fromConverted } from '../app/js/core/reader.js';
import { sampleProject } from '../app/js/core/sample.js';
import * as ops from '../app/js/core/ops.js';
import { parseMoment } from '../app/js/core/time.js';

const skip = mpxjSkip();
const span = (d, n) => [d[n].start, d[n].finish];
const withTmp = (fn) => { const dir = tmpDir(); try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

// ---- dates before the project's start ---------------------------------------------------------
// The project starts on Monday 9 March 2026. Some tasks have a date of their own three weeks before.
const early = () => plan([
  { n: 'A', d: 3, constraint: 'snet', constraintDate: '2026-02-16T08:00' },
  { n: 'B', d: 2, after: 'A' },
  { n: 'C', d: 2, constraint: 'fnet', constraintDate: '2026-02-18T17:00' },
  { n: 'D', d: 1 },
  { n: 'E', d: 2, after: { n: 'B', type: 'SS' } },
  { n: 'F', d: 1, after: ['B', 'D'] },
  { n: 'G', d: 1, after: 'C', constraint: 'snet', constraintDate: '2026-02-20T08:00' },
]);

test('a task with a date of its own before the project starts sits there, and what follows it follows it', () => {
  const d = dates(early().doc);
  assert.deepEqual(span(d, 'A'), ['2026-02-16T08:00', '2026-02-18T17:00'], 'start no earlier than a date before the project start');
  assert.deepEqual(span(d, 'B'), ['2026-02-19T08:00', '2026-02-20T17:00'], 'after A');
  assert.deepEqual(span(d, 'C'), ['2026-02-17T08:00', '2026-02-18T17:00'], 'finish no earlier than');
  assert.deepEqual(span(d, 'D'), ['2026-03-09T08:00', '2026-03-09T17:00'], 'a task with nothing before it and no date starts with the project');
  assert.deepEqual(span(d, 'E'), ['2026-02-19T08:00', '2026-02-20T17:00'], 'starts with B');
  assert.deepEqual(span(d, 'F'), ['2026-03-10T08:00', '2026-03-10T17:00'], 'the later of the two before it');
  assert.deepEqual(span(d, 'G'), ['2026-02-20T08:00', '2026-02-20T17:00'], 'its own date, which is after C');
});

test('MPXJ, which follows Microsoft Project, puts those tasks on the same dates', { skip }, () => withTmp((dir) => {
  const { doc } = early();
  const s = schedule(doc);
  const file = path.join(dir, 'early.xml');
  fs.writeFileSync(file, toMspdi(doc, s, figures(doc, s)));
  const [m] = mpxj('schedule', file);
  assert.equal(m.error, undefined);
  doc.tasks.forEach((t, i) => {
    const x = m.tasks.find((y) => y.name === t.name);
    assert.deepEqual([x.es, x.ef], [iso(s.rows[i].es), iso(s.rows[i].ef)], t.name);
  });
}));

test('a lead from a task inside the project still does not pull a task to before its start', () => {
  const { doc } = plan([{ n: 'A', d: 1 }, { n: 'Lead', d: 1, after: { n: 'A', lag: -3 * D } }, { n: 'Early', d: 1, constraint: 'snet', constraintDate: '2026-03-02T08:00' }, { n: 'After early', d: 1, after: { n: 'Early', lag: -2 * D } }]);
  const d = dates(doc);
  assert.deepEqual(span(d, 'Lead'), ['2026-03-09T08:00', '2026-03-09T17:00']);
  assert.deepEqual(span(d, 'After early'), ['2026-02-27T08:00', '2026-02-27T17:00'], 'but a task after one that is itself before the start follows it, lead and all');
});

// ---- Microsoft Project XML ----------------------------------------------------------------------
test('Project XML: work that is not spread evenly is read at its average units, which keeps dates, work and cost', () => {
  const { doc } = plan([{ n: 'Paint', d: 2 }], { setup(doc, t) {
    const r = newResource({ name: 'Painter', rate: 40 });
    doc.resources.push(r);
    doc.assignments.push(newAssignment({ task: t.get('Paint').id, resource: r.id, units: 1, work: 2 * D }));
  } });
  const s = schedule(doc);
  let xml = toMspdi(doc, s, figures(doc, s));
  assert.deepEqual(fromMspdi(xml).notes, [], 'as written, the work is even');
  // What Project writes when the same 16 hours are spread over four days (a contour): the task and the
  // assignment last four days, and the units still say 100%.
  const count = (xml.match(/<Finish>2026-03-10T17:00:00<\/Finish>/g) || []).length;
  assert.ok(count >= 2, 'the task and its assignment both end on the 10th');
  const at = xml.indexOf('<Name>Paint</Name>');
  xml = xml.slice(0, at) + xml.slice(at)
    .replace(/<Finish>2026-03-10T17:00:00<\/Finish>/g, '<Finish>2026-03-12T17:00:00</Finish>')
    .replace('<Duration>PT16H0M0S</Duration>', '<Duration>PT32H0M0S</Duration>')
    .replace('<RemainingDuration>PT16H0M0S</RemainingDuration>', '<RemainingDuration>PT32H0M0S</RemainingDuration>');
  const { doc: back, notes, fileDates } = fromMspdi(xml);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^1 assignment has work that is not spread evenly/);
  assert.equal(back.assignments[0].units, 0.5);
  assert.equal(back.assignments[0].work, 2 * D);
  const s2 = schedule(back), f2 = figures(back, s2);
  assert.deepEqual([iso(s2.rows[0].start), iso(s2.rows[0].finish)], ['2026-03-09T08:00', '2026-03-12T17:00']);
  assert.equal(f2.total.cost, 640, 'sixteen hours at 40');
  assert.equal(fileDates.get(back.tasks[0].id).finish, '2026-03-12T17:00');
  assert.equal(compareDates(back, s2, fileDates).differ, 0);
});

test('Project XML: of two calendar exceptions on one day, the one Project lets win is the one that counts', () => {
  const { doc } = plan([{ n: 'A', d: 10 }]);
  const s = schedule(doc);
  let xml = toMspdi(doc, s, figures(doc, s));
  // Every Tuesday is a day off (a weekly exception), but Tuesday 10 March itself is named as a working day.
  const exceptions = `<Exceptions>
    <Exception><EnteredByOccurrences>1</EnteredByOccurrences><TimePeriod><FromDate>2026-03-10T00:00:00</FromDate><ToDate>2026-03-10T23:59:00</ToDate></TimePeriod><Occurrences>1</Occurrences><Name>Catch-up day</Name><Type>1</Type><DayWorking>1</DayWorking><WorkingTimes><WorkingTime><FromTime>08:00:00</FromTime><ToTime>12:00:00</ToTime></WorkingTime><WorkingTime><FromTime>13:00:00</FromTime><ToTime>17:00:00</ToTime></WorkingTime></WorkingTimes></Exception>
    <Exception><EnteredByOccurrences>0</EnteredByOccurrences><TimePeriod><FromDate>2026-03-09T00:00:00</FromDate><ToDate>2026-03-31T23:59:00</ToDate></TimePeriod><Occurrences>4</Occurrences><Name>Tuesdays off</Name><Type>6</Type><Period>1</Period><DaysOfWeek>4</DaysOfWeek><DayWorking>0</DayWorking></Exception>
  </Exceptions>`;
  const at = xml.indexOf('</WeekDays>') + '</WeekDays>'.length;
  assert.ok(at > 20 && !/<Exceptions>/.test(xml), 'the calendar has no exceptions of its own');
  for (const text of [exceptions, exceptions.replace(/(<Exception>.*Catch-up day.*<\/Exception>)\s*(<Exception>.*Tuesdays off.*<\/Exception>)/, '$2\n$1')]) {
    const { doc: back } = fromMspdi(xml.slice(0, at) + text + xml.slice(at));
    const d = dates(back);
    // ten working days from Monday the 9th with the 17th and the 24th off, but not the 10th
    assert.deepEqual(span(d, 'A'), ['2026-03-09T08:00', '2026-03-23T17:00'], 'whichever order the file lists them in');
  }
});

// ---- Primavera XER ------------------------------------------------------------------------------
function costed() {
  const { doc, id } = plan([{ n: 'Design', d: 3, code: 'A0500' }, { n: 'Build', d: 5, after: 'Design', fixedCost: 1200, fixedAccrual: 'start' }, { n: 'Handover', d: 1, after: 'Build', code: 'A0500' }], { setup(doc, t) {
    const crew = newResource({ name: 'Crew', rate: 50 }), permit = newResource({ name: 'Permits', type: 'cost' }), travel = newResource({ name: 'Travel', type: 'cost' });
    doc.resources.push(crew, permit, travel);
    doc.assignments.push(newAssignment({ task: t.get('Build').id, resource: crew.id, units: 1, work: 5 * D }));
    doc.assignments.push(newAssignment({ task: t.get('Build').id, resource: permit.id, cost: 300 }));
    doc.assignments.push(newAssignment({ task: t.get('Design').id, resource: permit.id, cost: 80 }));
    doc.assignments.push(newAssignment({ task: t.get('Handover').id, resource: travel.id, cost: 45.5 }));
  } });
  const sched = schedule(doc), fig = figures(doc, sched);
  return { doc, id, sched, fig };
}

test('Primavera XER: fixed costs and cost resources travel as expenses and come back as they were', () => {
  const { doc, sched, fig } = costed();
  assert.equal(fig.total.cost, 1200 + 5 * 8 * 50 + 300 + 80 + 45.5);
  const { text, notes } = toXer(doc, sched, fig);
  assert.ok(notes.some((n) => /written as expenses/.test(n)));
  const tables = parseXerTables(text);
  assert.deepEqual(tables.get('COSTTYPE').map((r) => r.cost_type).sort(), ['Permits', 'Travel']);
  const rows = tables.get('PROJCOST').map((r) => [r.cost_name, Number(r.target_cost), r.cost_load_type]);
  assert.deepEqual(rows.sort(), [['Fixed cost', 1200, 'CL_Start'], ['Permits', 300, 'CL_Uniform'], ['Permits', 80, 'CL_Uniform'], ['Travel', 45.5, 'CL_Uniform']].sort());
  assert.ok(!tables.get('RSRC').some((r) => r.rsrc_name === 'Permits'), 'a cost resource is not a Primavera resource');

  const { doc: back, notes: readNotes } = fromXer(text);
  assert.ok(readNotes.some((n) => /3 expenses were read as cost resources/.test(n)), readNotes.join(' | '));
  const s2 = schedule(back), f2 = figures(back, s2);
  assert.equal(f2.total.cost, fig.total.cost);
  const build = back.tasks.find((t) => t.name === 'Build');
  assert.deepEqual([build.fixedCost, build.fixedAccrual], [1200, 'start']);
  assert.deepEqual(back.resources.map((r) => [r.name, r.type]).sort(), [['Crew', 'work'], ['Permits', 'cost'], ['Travel', 'cost']]);
  const costOf = (task, res) => back.assignments.filter((a) => a.task === back.tasks.find((t) => t.name === task).id && a.resource === back.resources.find((r) => r.name === res).id).map((a) => a.cost);
  assert.deepEqual([costOf('Build', 'Permits'), costOf('Design', 'Permits'), costOf('Handover', 'Travel')], [[300], [80], [45.5]]);
  doc.tasks.forEach((t, i) => assert.deepEqual([iso(s2.rows[i].start), iso(s2.rows[i].finish)], [iso(sched.rows[i].start), iso(sched.rows[i].finish)], t.name));
});

test('Primavera XER: MPXJ reads the file with its expenses', { skip }, () => withTmp((dir) => {
  const { doc, sched, fig } = costed();
  const file = path.join(dir, 'costed.xer');
  fs.writeFileSync(file, toXer(doc, sched, fig).text);
  const [m] = mpxj('read', file);
  assert.equal(m.error, undefined);
  assert.deepEqual(m.tasks.map((t) => t.name).filter((n) => n !== doc.name), ['Design', 'Build', 'Handover']);
}));

test('Primavera XER: every activity has an ID of its own, and a task keeps the one it came with', () => {
  const { doc, sched, fig } = costed(); // two tasks share "A0500", one has none
  const { text } = toXer(doc, sched, fig);
  const codes = parseXerTables(text).get('TASK').map((r) => r.task_code);
  assert.equal(new Set(codes).size, 3);
  assert.equal(codes[0], 'A0500', 'the first keeps it');
  assert.ok(codes.slice(1).every((c) => /^A\d{4}$/.test(c)), `the others are numbered: ${codes}`);
  const { doc: back } = fromXer(text);
  assert.deepEqual(back.tasks.map((t) => t.code), codes);
  // and written again, the IDs stay
  const s2 = schedule(back);
  assert.deepEqual(parseXerTables(toXer(back, s2, figures(back, s2)).text).get('TASK').map((r) => r.task_code), codes);
  // Primavera lists activities by their ID, and so does a file read from it
  const { doc: mixed } = plan([{ n: 'First', d: 1, code: 'Z-9' }, { n: 'Second', d: 1, code: 'B-2' }, { n: 'Third', d: 1, code: 'B-10' }]);
  const s3 = schedule(mixed);
  assert.deepEqual(fromXer(toXer(mixed, s3, figures(mixed, s3)).text).doc.tasks.map((t) => t.name), ['Second', 'Third', 'First']);
  // the ID is part of the plan file and can be changed like any other field
  ops.setTask(back, back.tasks[1].id, { code: '  B-200 ' });
  assert.equal(parseProject(serialise(back)).tasks[1].code, 'B-200');
});

test('Primavera XER: work that stopped starts again where the file says the rest starts', () => {
  const { doc, id } = plan([{ n: 'Dig', d: 10 }]);
  ops.setTask(doc, id('Dig'), { actualStart: '2026-03-09T08:00', percent: 40 });
  const s = schedule(doc);
  const text = toXer(doc, s, figures(doc, s)).text;
  const head = text.split('\r\n').find((l) => l.startsWith('%F\ttask_id')).split('\t');
  const col = head.indexOf('restart_date');
  assert.ok(col > 0);
  // Primavera moved the rest of the work to Monday 23 March (its data date)
  const moved = text.split('\r\n').map((l) => { if (!l.startsWith('%R\t') || !l.includes('\tDig\t')) return l; const cells = l.split('\t'); cells[col] = '2026-03-23 08:00'; return cells.join('\t'); }).join('\r\n');
  assert.notEqual(moved, text);
  const { doc: back } = fromXer(moved);
  assert.equal(back.tasks[0].resume, '2026-03-23T08:00');
  const d = dates(back);
  assert.deepEqual(span(d, 'Dig'), ['2026-03-09T08:00', '2026-03-30T17:00'], 'four days done, six more from the 23rd');
});

// ---- baselines --------------------------------------------------------------------------------
test('a baseline can be taken from another file, matched by activity ID and then by name', () => {
  const { doc, id } = plan([{ n: 'Design', d: 3, code: 'A10' }, { n: 'Build', d: 5, after: 'Design', code: 'A20' }, { n: 'Test', d: 2, after: 'Build' }, { n: 'New work', d: 1, after: 'Test' }]);
  // the baseline file: the same activities as first planned (shorter, and one renamed since)
  const { doc: base } = plan([{ n: 'Design', d: 2, code: 'A10' }, { n: 'Construct', d: 4, after: 'Design', code: 'A20' }, { n: 'Test', d: 2, after: 'Construct' }]);
  const res = ops.baselineFrom(doc, base, 0);
  assert.deepEqual(res, { matched: 3, tasks: 4 });
  const b = (n) => doc.tasks.find((t) => t.name === n).baselines[0];
  assert.deepEqual([b('Design').start, b('Design').finish, b('Design').duration], ['2026-03-09T08:00', '2026-03-10T17:00', 2 * D]);
  assert.deepEqual([b('Build').start, b('Build').finish], ['2026-03-11T08:00', '2026-03-16T17:00'], 'matched by its ID although the name changed');
  assert.deepEqual([b('Test').start, b('Test').finish], ['2026-03-17T08:00', '2026-03-18T17:00'], 'matched by its name');
  assert.equal(b('New work'), undefined);
  assert.ok(doc.baselineInfo[0]);
  const s = schedule(doc);
  assert.equal(s.tasks.get(id('Test')).finish - parseMoment(b('Test').finish), 2 * 24 * 60, 'two working days late against the baseline');
  const { doc: other } = plan([{ n: 'Something else', d: 1 }]);
  assert.throws(() => ops.baselineFrom(doc, other, 1), /No task in that file has the same activity ID or the same name/);
  assert.equal(doc.baselineInfo[1], undefined);
});

test('the baseline written as a project of its own has the baseline dates and the same activity IDs', () => {
  const { doc } = sampleProject('2026-03-09'); // (work is under way, and the sample comes with a baseline)
  ops.clearBaseline(doc, 0);
  assert.ok(ops.baselineSnapshot(doc, 0) === null, 'no baseline, nothing to write');
  ops.setBaseline(doc, 0);
  const before = schedule(doc);
  const kept = doc.tasks.map((t, i) => [iso(before.rows[i].start), iso(before.rows[i].finish)]);
  const leaf = doc.tasks.findIndex((t, i) => !before.rows[i].summary && t.duration > 0 && !t.actualStart);
  ops.setTask(doc, doc.tasks[leaf].id, { duration: { minutes: doc.tasks[leaf].duration + 5 * D, unit: 'd' } });
  // and a link was dropped since, so the baseline's dates can no longer be worked out from today's links
  const link = doc.links.find((l) => l.to === doc.tasks[leaf].id);
  if (link) ops.removeLink(doc, link.id);
  const now = schedule(doc), fig = figures(doc, now);
  assert.notDeepEqual(doc.tasks.map((t, i) => [iso(now.rows[i].start), iso(now.rows[i].finish)]), kept, 'the plan has slipped');
  const snap = ops.baselineSnapshot(doc, 0);
  assert.deepEqual(snap.doc.tasks.map((t, i) => [iso(snap.sched.rows[i].start), iso(snap.sched.rows[i].finish)]), kept);
  const live = parseXerTables(toXer(doc, now, fig).text).get('TASK'), base = parseXerTables(toXer(snap.doc, snap.sched, snap.fig).text).get('TASK');
  assert.deepEqual(base.map((r) => r.task_code), live.map((r) => r.task_code));
  assert.ok(base.every((r) => !r.act_start_date), 'a baseline has no progress');
  // read back as a file and taken as the baseline of a plan without one, it gives the same baseline
  const copy = parseProject(serialise(doc));
  ops.clearBaseline(copy, 0);
  assert.equal(copy.tasks.filter((t) => t.baselines[0]).length, 0);
  const { doc: fromFile, fileDates } = fromXer(toXer(snap.doc, snap.sched, snap.fig).text);
  const o = now.outline;
  const leaves = doc.tasks.filter((_, i) => !o.summary[i]).length;
  // (the sample's tasks have no IDs of their own, so the file's are numbered; the names match)
  // The dates are the ones the file gives, not dates worked out again from its links.
  assert.deepEqual(ops.baselineFrom(copy, fromFile, 0, fileDates), { matched: leaves, tasks: leaves });
  copy.tasks.forEach((t, i) => { if (!o.summary[i]) assert.deepEqual([t.baselines[0].start, t.baselines[0].finish], [doc.tasks[i].baselines[0].start, doc.tasks[i].baselines[0].finish], t.name); });
});

// ---- the sentence about dates, and what the file reader hands back -----------------------------------
test('opening a file says how many tasks have other dates here than in the file', () => {
  const { doc } = plan([{ n: 'A', d: 2 }, { n: 'B', d: 1, after: 'A' }, { n: 'C', d: 1, after: 'B' }]);
  const s = schedule(doc);
  const ids = doc.tasks.map((t) => t.id);
  const same = new Map([[ids[0], { start: '2026-03-09T08:00', finish: '2026-03-10T17:00' }], [ids[1], { start: '2026-03-11T08:00', finish: '2026-03-11T17:00' }], [ids[2], { start: '2026-03-12T08:00', finish: '2026-03-12T17:00' }]]);
  assert.deepEqual(compareDates(doc, s, same), { count: 3, same: 3, differ: 0, stretched: 0 });
  assert.equal(datesSentence(compareDates(doc, s, same)), 'All 3 tasks have the same dates here as in the file.');
  // 17:00 on one day and 08:00 on the next are the same moment of work
  const edge = new Map(same); edge.set(ids[1], { start: '2026-03-10T17:00', finish: '2026-03-12T08:00' });
  assert.equal(compareDates(doc, s, edge).differ, 0);
  // a file that gives days without hours is compared by the day
  const days = new Map(ids.map((id, i) => [id, { start: `${same.get(id).start.slice(0, 10)}T00:00`, finish: `${same.get(id).finish.slice(0, 10)}T00:00` }]));
  assert.equal(compareDates(doc, s, days).differ, 0);
  const off = new Map(same); off.set(ids[2], { start: '2026-03-13T08:00', finish: '2026-03-13T17:00' });
  const c = compareDates(doc, s, off);
  assert.deepEqual([c.count, c.same, c.differ], [3, 2, 1]);
  assert.match(datesSentence(c), /^1 of 3 tasks has dates here that differ from the dates in the file/);
  assert.equal(datesSentence(compareDates(doc, s, null)), '');
});

test('a converted Primavera XML file: its name, its own dates and its baseline are put on the project', () => {
  const { doc } = plan([{ n: 'Design', d: 3 }, { n: 'Build', d: 5, after: 'Design' }]);
  const s = schedule(doc);
  const text = toXer(doc, s, figures(doc, s)).text;
  const codes = parseXerTables(text).get('TASK').map((r) => r.task_code);
  const info = { ok: true, type: 'PMXML', name: 'Harbour Road', projects: 2,
    dates: [{ id: codes[0], start: '2026-03-09T08:00', finish: '2026-03-11T17:00' }, { id: codes[1], start: '2026-03-13T08:00', finish: '2026-03-19T17:00' }, { id: 'ZZ', start: 'x', finish: 'y' }],
    baseline: [{ id: codes[0], start: '2026-03-02T08:00', finish: '2026-03-03T17:00', hours: 16, work: 16, cost: 800 }, { id: codes[1], start: '2026-03-04T08:00', finish: '2026-03-10T17:00', hours: 40, work: 0, cost: 0 }] };
  const res = fromConverted(text, 'xer', info);
  assert.equal(res.doc.name, 'Harbour Road');
  assert.equal(res.from, 'Primavera P6 XML');
  assert.equal(res.foreign, 'pmxml');
  assert.match(res.notes[0], /holds 2 projects/);
  assert.ok(res.notes.some((n) => /^The baseline in the file was kept as the baseline of 2 tasks\./.test(n)));
  assert.deepEqual(res.doc.tasks[0].baselines[0], { start: '2026-03-02T08:00', finish: '2026-03-03T17:00', duration: 16 * H, work: 16 * H, cost: 800 });
  const c = compareDates(res.doc, schedule(res.doc), res.fileDates);
  assert.deepEqual([c.count, c.same, c.differ], [2, 1, 1], 'the dates the original file gave, not the converted one');
  // Microsoft Project files come back as Project XML and need none of that
  const viaXml = fromConverted(toMspdi(doc, s, figures(doc, s)), 'mspdi', { type: 'MPP', name: 'ignored', projects: 1 });
  assert.equal(viaXml.from, 'Microsoft Project');
  assert.equal(viaXml.doc.name, doc.name);
  assert.deepEqual(viaXml.notes, []);
});
