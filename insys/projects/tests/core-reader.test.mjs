// Real Microsoft Project and Primavera files, opened the way the app opens them: the file reader
// (reader/README.md) converts the file, the app's own reader takes it from there, and the engine
// works out the dates. The dates must be the ones the file itself gives, which Microsoft Project or
// Primavera worked out when the file was saved. Where the files came from: tests/files/README.md.
//
// Skipped when the file reader has not been built (npm run reader); with INSYS_TEST_STRICT or
// INSYS_TEST_READER set, as in the workflow, a missing reader fails the run instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mpxj, mpxjSkip, tmpDir, schedule, figures, iso } from './helpers-core.mjs';
import { readerSkip, convert, sampleFile } from './helpers-reader.mjs';
import { fromConverted } from '../app/js/core/reader.js';
import { compareDates } from '../app/js/core/compare.js';
import { toXer, fromXer } from '../app/js/core/xer.js';
import { toMspdi } from '../app/js/core/mspdi.js';
import { parseXml } from '../app/js/core/xml.js';
import { sampleProject } from '../app/js/core/sample.js';
import * as ops from '../app/js/core/ops.js';

const skip = readerSkip();
const skipMpxj = skip || mpxjSkip();
const withTmp = (fn) => { const dir = tmpDir(); try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

/** Open a sample file as the app does: { info, doc, sched, notes, from, same: the comparison with the file's own dates }. */
function open(name, dir) {
  const src = sampleFile(name), out = path.join(dir, 'out');
  const to = /<APIBusinessObjects/.test(fs.readFileSync(src).subarray(0, 600).toString('latin1')) ? 'xer' : 'mspdi';
  const info = convert(src, out, to);
  assert.equal(info.ok, true, `${name}: ${info.error || info.code}`);
  const res = fromConverted(fs.readFileSync(out, 'utf8').replace(/^﻿/, ''), to, info);
  const sched = schedule(res.doc);
  return { info, ...res, sched, same: compareDates(res.doc, sched, res.fileDates) };
}
const rows = (doc, sched) => doc.tasks.map((t, i) => [t.name, iso(sched.rows[i].start), iso(sched.rows[i].finish)]);

test('a Microsoft Project 2003 file (.mpp) opens with the dates Project gave it', { skip }, () => withTmp((dir) => {
  const { info, doc, sched, notes, from, same } = open('tika/testPROJECT2003.mpp', dir);
  assert.deepEqual([info.type, info.mpp], ['MPP', 9]);
  assert.equal(from, 'Microsoft Project');
  assert.equal(doc.name, 'The quick brown fox jumps over the lazy dog');
  assert.deepEqual(rows(doc, sched), [
    ['Aquire fox', '2011-11-24T08:00', '2011-11-24T17:00'],
    ['Obtain Dog', '2011-11-24T08:00', '2011-11-24T17:00'],
    ['Fox does his jump', '2011-11-25T08:00', '2011-11-25T17:00'],
  ]);
  assert.equal(doc.links.length, 2);
  assert.equal(doc.resources.length, 2);
  assert.equal(doc.assignments.length, 2);
  assert.deepEqual(same, { count: 3, same: 3, differ: 0, stretched: 0 });
  assert.deepEqual(notes, []);
}));

test('the same plan saved by Project 2007 opens the same', { skip }, () => withTmp((dir) => {
  const a = open('tika/testPROJECT2003.mpp', dir), b = open('tika/testPROJECT2007.mpp', dir);
  assert.equal(b.info.mpp, 12);
  assert.deepEqual(rows(b.doc, b.sched), rows(a.doc, a.sched));
  assert.deepEqual(b.doc.resources.map((r) => r.name), a.doc.resources.map((r) => r.name));
  assert.equal(b.same.differ, 0);
}));

test('a Project 2013 file and a Project 98 file: every kind of link lands on the date in the file', { skip }, () => withTmp((dir) => {
  for (const [name, version, start] of [['mpxj/task-links-project2013-mpp14.mpp', 14, '2014-10-17T08:00'], ['mpxj/task-links-project2000-mpp8.mpp', 8, '2014-10-29T08:00']]) {
    const { info, doc, sched, same } = open(name, dir);
    assert.equal(info.mpp, version, name);
    assert.equal(doc.tasks.length, 16, name);
    assert.equal(doc.links.length, 8, name);
    assert.equal(iso(sched.projectStart), start, name);
    assert.deepEqual(new Set(doc.links.map((l) => l.type)), new Set(['FS', 'SS', 'FF', 'SF']), name);
    assert.ok(doc.links.some((l) => l.lag > 0), `${name}: links with lag`);
    assert.deepEqual(same, { count: 16, same: 16, differ: 0, stretched: 0 }, name);
  }
}));

test('a file whose tasks start before the project start date keeps them there', { skip }, () => withTmp((dir) => {
  // The project start is 28 March 2003; the first task has "start no earlier than 1 January" and the rest follow it.
  const { doc, sched, same } = open('mpxj/bug2.mpp', dir);
  assert.equal(iso(sched.projectStart), '2003-03-28T08:00');
  assert.deepEqual(rows(doc, sched).map((r) => r.slice(0, 2)), [['T1', '2003-01-01T08:00'], ['T2', '2003-01-06T08:00'], ['T3', '2003-01-09T08:00'], ['T4', '2003-01-15T08:00'], ['T5', '2003-01-21T08:00'], ['T6', '2003-01-27T08:00'], ['T7', '2003-02-03T08:00']]);
  assert.deepEqual(same, { count: 7, same: 7, differ: 0, stretched: 0 });
  assert.equal(doc.assignments.length, 7);
}));

test('a calendar with exceptions that overlap gives the finish Project worked out', { skip }, () => withTmp((dir) => {
  const { doc, sched, same } = open('mpxj/calendar-exception-precedence-weekly.mpp', dir);
  assert.deepEqual(doc.calendars.map((c) => c.name), ['Standard', 'TEST']);
  assert.deepEqual(rows(doc, sched), [['TEST', '2021-01-01T08:00', '2026-04-20T17:00']]);
  assert.equal(same.differ, 0);
}));

test('MPXJ reading the .mpp files directly finds the same tasks and dates', { skip: skipMpxj }, () => withTmp((dir) => {
  const names = ['tika/testPROJECT2003.mpp', 'tika/testPROJECT2007.mpp', 'mpxj/task-links-project2013-mpp14.mpp', 'mpxj/bug2.mpp'];
  const direct = mpxj('read', ...names.map(sampleFile));
  names.forEach((name, k) => {
    const { doc, sched } = open(name, dir);
    assert.equal(direct[k].error, undefined, name);
    const theirs = direct[k].tasks.filter((t) => t.level > 0); // (level 0 is Project's own summary row)
    assert.deepEqual(doc.tasks.map((t) => t.name), theirs.map((t) => t.name), name);
    doc.tasks.forEach((t, i) => assert.deepEqual([iso(sched.rows[i].start), iso(sched.rows[i].finish)], [theirs[i].start, theirs[i].finish], `${name}: ${t.name}`));
  });
}));

test('an MPX file, the exchange format of Project 98 and earlier, opens', { skip }, () => withTmp((dir) => {
  const { info, doc, from, same } = open('mpxj/sample.mpx', dir);
  assert.equal(info.type, 'MPX');
  assert.equal(from, 'Microsoft Project exchange (MPX)');
  assert.equal(doc.tasks.length, 19);
  assert.deepEqual(doc.calendars.map((c) => c.name), ['Standard', 'Night Shift']);
  assert.equal(doc.tasks[0].name, 'First Task');
  assert.equal(doc.tasks[1].level, 1);
  // one task differs: a milestone the file puts at midnight, where no work is done on the calendar
  assert.deepEqual([same.count, same.same], [16, 15]);
}));

test('a file with a password, and a file that is no project, are refused with the reason', { skip }, () => withTmp((dir) => {
  const out = path.join(dir, 'out');
  const locked = convert(sampleFile('mpxj/password-protected-mpp9.mpp'), out, 'mspdi');
  assert.deepEqual([locked.ok, locked.code], [false, 'password']);
  assert.ok(!fs.existsSync(out));
  const text = path.join(dir, 'notes.mpp');
  fs.writeFileSync(text, 'Buy paint. Call the electrician.');
  const not = convert(text, out, 'mspdi');
  assert.deepEqual([not.ok, not.code], [false, 'unknown']);
  const gone = convert(path.join(dir, 'missing.mpp'), out, 'mspdi');
  assert.equal(gone.ok, false);
  const usage = convert(sampleFile('tika/testPROJECT2003.mpp'), out, 'pdf');
  assert.deepEqual([usage.ok, usage.code], [false, 'usage']);
}));

test('Primavera P6 XML opens: activity IDs, the project name and the dates Primavera gave', { skip }, () => withTmp((dir) => {
  const small = open('mpxj/predecessor-calendar-p6.xml', dir);
  assert.equal(small.info.type, 'PMXML');
  assert.equal(small.from, 'Primavera P6 XML');
  assert.equal(small.doc.name, 'Test Project');
  assert.deepEqual(small.doc.tasks.map((t) => [t.code, t.name]), [['A1000', 'Test']]);
  assert.deepEqual(rows(small.doc, small.sched), [['Test', '2021-02-05T08:00', '2021-04-19T15:30']]);
  assert.deepEqual(small.same, { count: 1, same: 1, differ: 0, stretched: 0 });
  // a Primavera XER file needs no file reader: the app reads it itself, here one written by Primavera
  const xer = fromXer(fs.readFileSync(sampleFile('mpxj/predecessor-calendar.xer'), 'latin1'));
  const sx = schedule(xer.doc);
  assert.deepEqual(rows(xer.doc, sx), [['Test', '2019-06-10T08:00', '2019-06-12T17:00']]);
  assert.equal(compareDates(xer.doc, sx, xer.fileDates).differ, 0);

  const pc = open('mpxj/percent-complete-8.4.pmxml', dir);
  assert.equal(pc.doc.name, 'Percent Complete Test');
  assert.deepEqual(pc.doc.tasks.map((t) => t.code), ['A1000', 'A1010', 'A1020', 'A1030', 'A1040', 'A1050', 'A1060', 'A1070', 'A1080', 'A1090', 'A1100', 'A1110']);
  assert.equal(pc.doc.tasks[1].name, 'Duration 25%');
  // Three of the twelve are in progress with the rest of the work placed before the done part would
  // end, which the plan here cannot hold (README, "Known limits"); the app says so when it opens the file.
  assert.deepEqual([pc.same.count, pc.same.same, pc.same.differ], [12, 9, 3]);
  assert.equal(pc.doc.tasks.filter((t) => t.baselines[0]).length, 0, 'the file has no baseline, so none is made up');
}));

test('Primavera P6 XML is written, with the baseline inside, and reads back as the same plan', { skip }, () => withTmp((dir) => {
  const { doc } = sampleProject('2026-03-09');
  ops.setBaseline(doc, 0);
  const before = schedule(doc);
  const leaf = doc.tasks.findIndex((t, i) => !before.rows[i].summary && t.duration > 0 && !t.actualStart);
  ops.setTask(doc, doc.tasks[leaf].id, { duration: { minutes: doc.tasks[leaf].duration + 5 * 480, unit: 'd' } });
  const sched = schedule(doc), fig = figures(doc, sched);
  const snap = ops.baselineSnapshot(doc, 0);
  const main = path.join(dir, 'main.xer'), base = path.join(dir, 'base.xer'), xml = path.join(dir, 'out.xml'), again = path.join(dir, 'again.xer');
  fs.writeFileSync(main, toXer(doc, sched, fig).text);
  fs.writeFileSync(base, toXer(snap.doc, snap.sched, snap.fig).text);
  const wrote = convert(main, xml, 'pmxml', { baseline: base });
  assert.equal(wrote.ok, true, wrote.error);
  const text = fs.readFileSync(xml, 'utf8');
  const root = parseXml(text);
  assert.equal(root.name, 'APIBusinessObjects');
  assert.equal((text.match(/<BaselineProject>/g) || []).length, 1);
  assert.equal((text.match(/<Project>/g) || []).length, 1);

  const info = convert(xml, again, 'xer');
  assert.equal(info.ok, true, info.error);
  assert.equal(info.type, 'PMXML');
  const back = fromConverted(fs.readFileSync(again, 'utf8'), 'xer', info);
  const s2 = schedule(back.doc), f2 = figures(back.doc, s2);
  assert.deepEqual(back.doc.tasks.map((t) => [t.name, t.level]), doc.tasks.map((t) => [t.name, t.level]));
  doc.tasks.forEach((t, i) => assert.deepEqual([iso(s2.rows[i].start), iso(s2.rows[i].finish)], [iso(sched.rows[i].start), iso(sched.rows[i].finish)], t.name));
  assert.equal(back.doc.resources.length, doc.resources.length);
  assert.ok(Math.abs(f2.total.cost - fig.total.cost) < 0.5, `cost ${f2.total.cost} against ${fig.total.cost}`);
  assert.ok(back.notes.some((n) => /^The baseline in the file was kept/.test(n)), back.notes.join(' | '));
  doc.tasks.forEach((t, i) => {
    if (sched.rows[i].summary) return;
    const mine = t.baselines[0], theirs = back.doc.tasks[i].baselines[0];
    assert.deepEqual([theirs.start, theirs.finish], [mine.start, mine.finish], `${t.name}: baseline dates`);
  });
  assert.equal(compareDates(back.doc, s2, back.fileDates).differ, 0);
}));

test('Project XML written here is read by the file reader too, and comes out as the same Primavera plan', { skip }, () => withTmp((dir) => {
  // Microsoft Project to Primavera in one step: what "open an .mpp, export XER" amounts to.
  const { doc } = sampleProject('2026-03-09', { progress: false });
  const sched = schedule(doc), fig = figures(doc, sched);
  const src = path.join(dir, 'plan.xml'), out = path.join(dir, 'plan.mspdi');
  fs.writeFileSync(src, toMspdi(doc, sched, fig));
  const info = convert(src, out, 'mspdi');
  assert.deepEqual([info.ok, info.type], [true, 'MSPDI']);
  const back = fromConverted(fs.readFileSync(out, 'utf8'), 'mspdi', info);
  const s2 = schedule(back.doc);
  assert.deepEqual(rows(back.doc, s2), rows(doc, sched));
}));
