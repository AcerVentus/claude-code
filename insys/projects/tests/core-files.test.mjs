// Files: Microsoft Project XML and Primavera XER, out and back in, and checked with MPXJ
// (an independent reader of both formats; those tests are skipped when it is not installed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mpxj, mpxjSkip, tmpDir, schedule, figures, iso, randomProject } from './helpers-core.mjs';
import { sampleProject } from '../app/js/core/sample.js';
import { toMspdi, fromMspdi } from '../app/js/core/mspdi.js';
import { toXer, fromXer, parseCalendarData, parseXerTables } from '../app/js/core/xer.js';
import { parseXml } from '../app/js/core/xml.js';
import { parseProject, serialise } from '../app/js/core/model.js';
import { outline } from '../app/js/core/outline.js';
import * as ops from '../app/js/core/ops.js';
import { parseMoment } from '../app/js/core/time.js';

const skip = mpxjSkip();
const NOW = parseMoment('2026-03-30T09:00'); // the current time is a moment, as the window gives it
function sample(opts) {
  const { doc } = sampleProject('2026-03-09', opts);
  const sched = schedule(doc), fig = figures(doc, sched);
  return { doc, sched, fig };
}
const rowsOf = (doc, sched) => doc.tasks.map((t, i) => [t.name, t.level, iso(sched.rows[i].start), iso(sched.rows[i].finish)]);
const withTmp = (fn) => { const dir = tmpDir(); try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

test('the project file: saved and read back, nothing is lost', () => {
  const { doc } = sample();
  const back = parseProject(serialise(doc));
  assert.deepEqual(back, JSON.parse(serialise(doc)));
});

test('Microsoft Project XML: written and read back gives the same plan', () => {
  const { doc, sched, fig } = sample();
  const xml = toMspdi(doc, sched, fig, { now: NOW });
  assert.equal(parseXml(xml).name, 'Project');
  const { doc: back, notes } = fromMspdi(xml);
  assert.deepEqual(notes, []);
  const s2 = schedule(back), f2 = figures(back, s2);
  assert.deepEqual(rowsOf(back, s2), rowsOf(doc, sched));
  assert.equal(back.name, 'Office fit-out');
  assert.equal(back.links.length, doc.links.length);
  assert.equal(back.resources.length, doc.resources.length);
  assert.equal(back.assignments.length, doc.assignments.length);
  assert.ok(Math.abs(f2.total.cost - fig.total.cost) < 0.01, `cost ${f2.total.cost} against ${fig.total.cost}`);
  assert.equal(f2.total.work, fig.total.work);
  doc.tasks.forEach((t, i) => {
    const b = back.tasks[i];
    assert.deepEqual([b.percent, b.constraint, b.deadline, b.type, b.elapsed, b.fixedCost, b.priority, b.notes], [t.percent, t.constraint, t.deadline, t.type, t.elapsed, t.fixedCost, t.priority, t.notes], t.name);
    assert.deepEqual(b.baselines[0], t.baselines[0], `${t.name}: baseline`);
    assert.equal(s2.rows[i].totalSlack, sched.rows[i].totalSlack, `${t.name}: slack`);
  });
  assert.equal(back.settings.statusDate, doc.settings.statusDate);
  assert.deepEqual(back.calendars.map((c) => c.name).sort(), doc.calendars.map((c) => c.name).sort());
});

test('Microsoft Project XML: made-up projects of every shape come back with the same dates', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const doc = randomProject(seed, { resources: true, resourceCalendars: true, elapsed: true });
    const sched = schedule(doc), fig = figures(doc, sched);
    const { doc: back } = fromMspdi(toMspdi(doc, sched, fig, { now: NOW }));
    const s2 = schedule(back);
    assert.deepEqual(rowsOf(back, s2), rowsOf(doc, sched), `seed ${seed}`);
  }
});

test('Microsoft Project XML: MPXJ reads what we write', { skip }, () => withTmp((dir) => {
  const { doc, sched, fig } = sample();
  const file = path.join(dir, 'fitout.xml');
  fs.writeFileSync(file, toMspdi(doc, sched, fig, { now: NOW }));
  const [m] = mpxj('read', file);
  assert.equal(m.error, undefined);
  assert.equal(m.tasks.length, doc.tasks.length);
  assert.equal(m.start, '2026-03-09T08:00');
  assert.equal(m.calendar, 'Standard');
  doc.tasks.forEach((t, i) => {
    const x = m.tasks[i], r = sched.rows[i], f = fig.rows[i];
    assert.deepEqual([x.name, x.level, x.summary, x.start, x.finish], [t.name, t.level + 1, r.summary, iso(r.start), iso(r.finish)], t.name);
    assert.ok(Math.abs(x.percent - Math.round(f.percent)) < 1, `${t.name}: percent ${x.percent} against ${f.percent}`);
    assert.ok(Math.abs(x.cost - f.cost) < 0.01, `${t.name}: cost ${x.cost} against ${f.cost}`);
    assert.equal(x.work, f.work, `${t.name}: work`);
    if (!r.summary) assert.equal(x.duration, t.duration, `${t.name}: duration`);
    assert.equal(x.baselineStart, t.baselines[0].start, `${t.name}: baseline start`);
    assert.equal(x.actualStart, iso(r.actualStart), `${t.name}: actual start`);
    const links = doc.links.filter((l) => l.to === t.id).map((l) => [doc.tasks.findIndex((q) => q.id === l.from) + 1, { FS: 'FINISH_START', SS: 'START_START', FF: 'FINISH_FINISH', SF: 'START_FINISH' }[l.type], l.lag / 480]).sort((a, b) => a[0] - b[0]);
    assert.deepEqual(x.links.map((l) => [l[0], l[1], l[2] / ({ d: 1, h: 8, m: 480 }[l[3]] ?? NaN)]).sort((a, b) => a[0] - b[0]), links, `${t.name}: links`);
    const want = doc.assignments.filter((a) => a.task === t.id).map((a) => doc.resources.find((q) => q.id === a.resource).name).sort();
    assert.deepEqual(x.resources.map((a) => a[0]).sort(), want, `${t.name}: resources`);
  });
  assert.equal(m.tasks.find((t) => t.name === 'Final inspection').deadline, '2026-06-05T17:00');
  assert.equal(m.tasks.find((t) => t.name === 'Building permit').type, 'FIXED_DURATION');
  const res = Object.fromEntries(m.resources.map((r) => [r.name, r]));
  assert.deepEqual([res.Carpenters.type, res.Carpenters.max, res.Carpenters.rate], ['WORK', 300, 55]);
  assert.equal(res.Plasterboard.type, 'MATERIAL');
  assert.equal(res['Permit fees'].type, 'COST');
  assert.deepEqual([res.Electricians.calendar, res.Electricians.calendarParent], ['Electricians', 'Six-day week'], 'each resource has its own calendar on a base calendar');
  assert.ok(m.calendars.filter((c) => !m.resources.some((r) => r.name === c.name)).every((c) => c.parent == null), 'named calendars are base calendars');
  const six = m.calendars.find((c) => c.name === 'Six-day week');
  assert.deepEqual(six.days.SATURDAY, [['08:00', '12:00']]);
  const std = m.calendars.find((c) => c.name === 'Standard');
  assert.deepEqual(std.days.MONDAY, [['08:00', '12:00'], ['13:00', '17:00']]);
  assert.deepEqual(std.exceptions, [['2026-04-01', '2026-04-01', false]]);
}));

test('Microsoft Project XML: a file written by MPXJ reads in with the same plan', { skip }, () => withTmp((dir) => {
  const { doc, sched, fig } = sample();
  const mine = path.join(dir, 'mine.xml'), theirs = path.join(dir, 'theirs.xml');
  fs.writeFileSync(mine, toMspdi(doc, sched, fig, { now: NOW }));
  mpxj('convert', mine, theirs, 'mspdi');
  const { doc: back } = fromMspdi(fs.readFileSync(theirs, 'utf8'));
  const s2 = schedule(back), f2 = figures(back, s2);
  assert.deepEqual(rowsOf(back, s2), rowsOf(doc, sched));
  assert.equal(back.assignments.length, doc.assignments.length);
  assert.ok(Math.abs(f2.total.cost - fig.total.cost) < 0.5, `cost ${f2.total.cost} against ${fig.total.cost}`);
}));

test('Primavera XER: written and read back gives the same dates for every task', () => {
  const { doc, sched, fig } = sample();
  const { text, notes } = toXer(doc, sched, fig, { now: NOW });
  assert.ok(text.startsWith('ERMHDR\t'));
  assert.ok(notes.some((n) => /cost resource/.test(n)) && notes.some((n) => /summary tasks/.test(n)) && notes.some((n) => /elapsed/.test(n)) && notes.some((n) => /Baselines/.test(n)));
  const tables = parseXerTables(text);
  assert.equal(tables.get('TASK').length, doc.tasks.filter((t, i) => !sched.rows[i].summary).length);
  assert.equal(tables.get('PROJWBS').length, 1 + doc.tasks.filter((t, i) => sched.rows[i].summary).length);
  const { doc: back, fileDates } = fromXer(text);
  const s2 = schedule(back);
  assert.deepEqual(back.tasks.map((t) => [t.name, t.level]), doc.tasks.map((t) => [t.name, t.level]));
  doc.tasks.forEach((t, i) => {
    assert.deepEqual([iso(s2.rows[i].start), iso(s2.rows[i].finish)], [iso(sched.rows[i].start), iso(sched.rows[i].finish)], t.name);
    if (!sched.rows[i].summary) assert.deepEqual(fileDates.get(back.tasks[i].id), { start: iso(sched.rows[i].actualStart ?? sched.rows[i].es) , finish: iso(sched.rows[i].actualFinish ?? sched.rows[i].ef) }, `${t.name}: the dates the file gives`);
  });
  assert.equal(back.tasks.find((t) => t.name === 'Final inspection').deadline, '2026-06-05T17:00');
  assert.equal(back.resources.length, doc.resources.length, 'the cost resource too: it travels as an expense');
  assert.equal(figures(back, s2).total.cost, fig.total.cost);
  assert.equal(back.settings.statusDate, doc.settings.statusDate);
});

test('both writers stamp the file with the current time they are given', () => {
  const { doc, sched, fig } = sample();
  assert.match(toMspdi(doc, sched, fig, { now: NOW }), /<CurrentDate>2026-03-30T09:00:00<\/CurrentDate>/);
  const head = (text) => text.split('\r\n')[0].split('\t');
  assert.equal(head(toXer(doc, sched, fig, { now: NOW }).text)[2], '2026-03-30');
  assert.equal(head(toXer(doc, sched, fig, { now: new Date(2026, 2, 30, 9, 0) }).text)[2], '2026-03-30', 'a Date is taken too');
  assert.match(head(toXer(doc, sched, fig).text)[2], /^\d{4}-\d\d-\d\d$/, 'and without one, the clock is read');
});

test('Primavera XER: the calendar text is read and written the same', () => {
  const data = '(0||CalendarData()((0||DaysOfWeek()((0||1()())(0||2()((0||0(s|08:00|f|12:00)())(0||1(s|13:00|f|17:00)())))(0||3()((0||0(f|00:00|s|22:00)())))(0||4()())(0||5()())(0||6()())(0||7()())))(0||VIEW(ShowTotal|Y)())(0||Exceptions()((0||0(d|46093)())(0||1(d|46094)())(0||2(d|46100)((0||0(s|09:00|f|11:00)()))))))';
  const { week, exceptions } = parseCalendarData(data);
  assert.deepEqual(week, [[], [[480, 720], [780, 1020]], [[1320, 1440]], [], [], [], []]);
  assert.deepEqual(exceptions, [{ name: '', from: '2026-03-12', to: '2026-03-13', hours: [] }, { name: '', from: '2026-03-19', to: '2026-03-19', hours: [[540, 660]] }]);
  assert.throws(() => fromXer('<xml/>'), /not a Primavera XER/);
});

test('Primavera XER: MPXJ reads what we write', { skip }, () => withTmp((dir) => {
  const { doc, sched, fig } = sample();
  const file = path.join(dir, 'fitout.xer');
  fs.writeFileSync(file, toXer(doc, sched, fig, { now: NOW }).text);
  const [m] = mpxj('read', file);
  assert.equal(m.error, undefined);
  // Primavera's project is itself the top of the outline, so MPXJ shows one more row than we have
  assert.deepEqual(m.tasks.map((t) => t.name).sort(), [doc.name, ...doc.tasks.map((t) => t.name)].sort());
  doc.tasks.forEach((t, i) => assert.equal(m.tasks[i + 1].level, t.level + 2, `${t.name}: outline level`));
  for (const [i, t] of doc.tasks.entries()) {
    const r = sched.rows[i];
    if (r.summary) continue;
    const x = m.tasks.find((y) => y.name === t.name);
    assert.deepEqual([x.start, x.finish], [iso(r.start), iso(r.finish)], t.name);
    assert.equal(x.actualStart, t.actualStart, `${t.name}: actual start`);
  }
  const walls = m.tasks.find((t) => t.name === 'Partition walls');
  assert.deepEqual(walls.resources.map((a) => a[0]).sort(), ['Carpenters', 'Plasterboard']);
  assert.equal(m.tasks.find((t) => t.name === 'Ceilings').links.length, 2);
  assert.equal(m.resources.find((r) => r.name === 'Carpenters').rate, 55);
  const std = m.calendars.find((c) => c.name === 'Standard');
  assert.deepEqual(std.days.FRIDAY, [['08:00', '12:00'], ['13:00', '17:00']]);
  assert.deepEqual(std.exceptions, [['2026-04-01', '2026-04-01', false]]);
}));

test('Primavera XER: a file written by MPXJ reads in with the same dates', { skip }, () => withTmp((dir) => {
  // MPXJ turns our Project XML into XER. It writes an elapsed duration as working time and keeps links on summary
  // tasks, which a WBS cannot hold, so the plan here has neither: everything else must come back as it was.
  const { doc } = sampleProject('2026-03-09', { progress: false });
  const o = outline(doc.tasks);
  for (const l of [...doc.links]) if (o.summary[o.index.get(l.from)] || o.summary[o.index.get(l.to)]) ops.removeLink(doc, l.id);
  for (const t of doc.tasks) if (t.elapsed) ops.setTask(doc, t.id, { duration: { minutes: 1440, unit: 'd', elapsed: false } });
  const sched = schedule(doc), fig = figures(doc, sched);
  const mine = path.join(dir, 'mine.xml'), theirs = path.join(dir, 'theirs.xer');
  fs.writeFileSync(mine, toMspdi(doc, sched, fig, { now: NOW }));
  mpxj('convert', mine, theirs, 'xer');
  const { doc: back, notes } = fromXer(fs.readFileSync(theirs, 'utf8'));
  const s2 = schedule(back);
  assert.ok(notes.length >= 1);
  assert.deepEqual(back.tasks.map((t) => [t.name, t.level]), doc.tasks.map((t) => [t.name, t.level]));
  doc.tasks.forEach((t, i) => assert.deepEqual([iso(s2.rows[i].start), iso(s2.rows[i].finish)], [iso(sched.rows[i].start), iso(sched.rows[i].finish)], t.name));
  assert.deepEqual(back.calendars.map((c) => c.name), doc.calendars.map((c) => c.name), 'a resource calendar that changes nothing is not listed');
  const name = (d, id) => (id ? d.calendars.find((c) => c.id === id).name : null);
  assert.deepEqual(back.resources.map((r) => [r.name, name(back, r.calendar)]), doc.resources.map((r) => [r.name, name(doc, r.calendar)]));
  assert.equal(back.links.length, doc.links.length);
}));
