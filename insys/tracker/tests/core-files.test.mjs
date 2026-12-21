// Files the app writes are read back with other programs' libraries (openpyxl, icalendar,
// MPXJ), and files written by those are read by the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixture, TODAY } from './helpers-core.mjs';
import { parseCsv, toCsv, exportRows, guessMapping, importRows } from '../app/js/core/csv.js';
import { writeXlsx } from '../app/js/core/xlsx.js';
import { toIcs } from '../app/js/core/ics.js';
import { toMspdi, importMspdi, parseXml } from '../app/js/core/mspdi.js';
import { sampleWorkspace } from '../app/js/core/templates.js';
import { Index } from '../app/js/core/store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-tracker-files-'));
const python = process.env.PYTHON || 'python3';
const check = (...args) => JSON.parse(execFileSync(python, ['-W', 'ignore', path.join(here, 'check_files.py'), ...args], { stdio: ['ignore', 'pipe', 'ignore'] }).toString());
let mpxj = false;
try { mpxj = execFileSync(python, [path.join(here, 'check_files.py'), 'has-mpxj'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() === 'yes'; } catch { /* no python */ }
const noMpxj = mpxj ? false : 'MPXJ (and Java) are not installed';

function world() {
  const f = fixture();
  const a = f.add({ title: 'Design, "final" version', assignee: f.ids.ana, labels: [f.ids.ui, f.ids.bug], start: '2026-03-09', due: '2026-03-11', estimate: 12, priority: 'high', description: 'Line one\nLine two; with a semicolon' });
  const b = f.add({ title: '=SUM(A1:A9)', start: '2026-03-12', due: '2026-03-13', points: 3 });
  const g = f.add({ title: 'Launch' }), k = f.add({ title: 'Go live', parent: g, type: 'milestone', due: '2026-03-13' });
  f.run((d) => { f.ops.addDependency(d, b, a); f.ops.addDependency(d, k, b, 'FS', 1); f.ops.logTime(d, a, { date: TODAY, hours: 2.5 }); });
  f.set(a, { status: f.status('Done') }, '2026-03-11T16:00:00Z');
  return { f, a, b, g, k };
}

test('CSV: quotes, line breaks, separators and a byte-order mark', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, ""y""","line\nbreak"\r\n,\r\n'), [['a', 'b'], ['x, "y"', 'line\nbreak'], ['', '']]);
  assert.deepEqual(parseCsv('a;b;c\n1;"2;3";4'), [['a', 'b', 'c'], ['1', '2;3', '4']]);
  assert.deepEqual(parseCsv('a\tb\n1\t2\n'), [['a', 'b'], ['1', '2']]);
  const rows = [['Title', 'Note'], ['Plain', 'has "quotes", commas\nand lines'], ['=1+1', '-5'], ['@cmd', '+1']];
  const text = toCsv(rows);
  assert.ok(text.startsWith('﻿'));
  assert.deepEqual(parseCsv(text), [rows[0], rows[1], ["'=1+1", '-5'], ["'@cmd", "'+1"]], 'cells that look like formulas are made harmless, numbers are left alone');
});

test('the task export can be imported again and gives the same tasks', () => {
  const { f, a } = world();
  const rows = exportRows(f.store.index, f.store.index.outline(f.ids.project).map((r) => r.task));
  assert.deepEqual(rows[1].slice(0, 14), ['APO-1', 'Design, "final" version', 'Apollo', 'Task', 'Done', 'High', 'Ana Ruiz', 'ui, bug', '2026-03-09', '2026-03-11', 12, 2.5, 100, '']);
  assert.equal(rows[2][15], 'APO-1');
  assert.equal(rows[4][15], 'APO-2FS+1d');
  assert.equal(rows[4][14], 'APO-3', 'the parent is named by its number');
  const parsed = parseCsv(toCsv(rows));
  const mapping = guessMapping(parsed[0]);
  assert.equal(Object.keys(mapping).length, 17);
  const target = f.run((d) => f.ops.addProject(d, { name: 'Copy' }));
  const made = f.run((d) => importRows(d, target, parsed.slice(1), mapping, { today: TODAY }));
  assert.deepEqual(made, { tasks: 4, people: 0, labels: 0, statuses: 0, skipped: 0 });
  const idx = f.store.index;
  const shape = (pid) => idx.outline(pid).map((r) => { const t = r.task; return [r.wbs, t.title.replace(/^'/, ''), t.type, t.priority, t.assignee, [...t.labels].sort().join(), idx.rollup(t).start, idx.rollup(t).due, t.estimate, t.points, idx.done(t), t.description, t.deps.map((x) => `${idx.task(x.id).title.replace(/^'/, '')}${x.type}${x.lag}`).join()].join('|'); });
  assert.deepEqual(shape(target), shape(f.ids.project));
  const copy = idx.tasksOf(target).find((t) => t.title === idx.task(a).title);
  assert.equal(copy.completedAt.slice(0, 10), '2026-03-11');
});

test('files from other trackers: their column names are recognised and missing people, labels and statuses are created', () => {
  const f = fixture();
  const jira = parseCsv('Issue key,Summary,Issue Type,Status,Priority,Assignee,Due Date,Labels,Story Points,Original Estimate,Parent\nWEB-1,Checkout fails,Bug,In QA,Highest,Zoe Lund,21/03/2026,"payments, urgent",5,2d 4h,\nWEB-2,Refund flow,Story,Shipped,Low,Ana Ruiz,,payments,,,WEB-1\nWEB-3,,Task,Open,,,,,,,\n');
  const map = guessMapping(jira[0]);
  assert.deepEqual([map.key, map.title, map.type, map.status, map.assignee, map.due, map.points, map.estimate, map.parent], [0, 1, 2, 3, 5, 6, 8, 9, 10]);
  const made = f.run((d) => importRows(d, f.ids.project, jira.slice(1), map, { today: TODAY }));
  assert.deepEqual(made, { tasks: 2, people: 1, labels: 2, statuses: 2, skipped: 1 });
  const idx = f.store.index;
  const [one, two] = idx.tasksOf(f.ids.project);
  assert.deepEqual([one.type, one.priority, one.due, one.points, one.estimate, idx.person(one.assignee).name], ['bug', 'urgent', '2026-03-21', 5, 20, 'Zoe Lund']);
  assert.equal(two.parent, one.id);
  assert.ok(idx.done(two), '"Shipped" was understood as a finished status');
  assert.deepEqual(idx.project(f.ids.project).statuses.map((s) => `${s.name}:${s.category}`), ['To do:todo', 'In progress:doing', 'In review:doing', 'In QA:doing', 'Done:done', 'Shipped:done']);
  const us = parseCsv('Name,Due Date,Start Date,Section/Column,Tags\nShip it,3/4/2026,3/2/2026,Doing,\n');
  f.run((d) => importRows(d, f.ids.project, us.slice(1), guessMapping(us[0]), { today: TODAY, dayFirst: false }));
  const ship = f.store.index.live.find((t) => t.title === 'Ship it');
  assert.deepEqual([ship.start, ship.due], ['2026-03-02', '2026-03-04'], 'month first when asked');
});

test('an imported file cannot create a loop of tasks waiting for each other', () => {
  const f = fixture();
  const rows = parseCsv('Key,Title,Depends on,Parent\nA,First,B,\nB,Second,A,A\n');
  f.run((d) => importRows(d, f.ids.project, rows.slice(1), guessMapping(rows[0]), { today: TODAY }));
  const [a, b] = f.store.index.tasksOf(f.ids.project);
  assert.equal(a.deps.length + b.deps.length, 1, 'one of the two links was dropped');
});

test('Excel export: openpyxl reads the same cells, with real dates and numbers', () => {
  const { f } = world();
  const rows = exportRows(f.store.index, f.store.index.outline(f.ids.project).map((r) => r.task));
  const file = path.join(tmp, 'tasks.xlsx');
  fs.writeFileSync(file, writeXlsx([{ name: 'Tasks', rows }, { name: 'Odd: name/with*chars?', rows: [['A', 'B'], ['é ü 漢字 <&> "q"', 1.5], ['', 0]] }]));
  const seen = check('xlsx', file);
  assert.deepEqual(Object.keys(seen), ['Tasks', 'Odd  name with chars']);
  assert.deepEqual(seen.Tasks.rows[0], rows[0]);
  assert.deepEqual(seen.Tasks.rows.slice(1), rows.slice(1).map((r) => r.map((v) => (v === '' ? null : v))));
  assert.equal(typeof seen.Tasks.rows[1][10], 'number');
  assert.equal(seen.Tasks.rows[2][1], '=SUM(A1:A9)', 'a title that looks like a formula is stored as text, not run');
  assert.deepEqual([seen.Tasks.freeze, seen.Tasks.filter, seen.Tasks.bold], ['A2', `A1:T${rows.length}`, true]);
  assert.deepEqual(seen['Odd  name with chars'].rows, [['A', 'B'], ['é ü 漢字 <&> "q"', 1.5], [null, 0]]);
});

test('calendar export: icalendar reads all-day events on the right days', () => {
  const { f } = world();
  const file = path.join(tmp, 'tasks.ics');
  const text = toIcs(f.store.index, f.store.index.live, { name: 'Apollo; plans', stamp: '2026-03-09T10:00:00.000Z' });
  fs.writeFileSync(file, text);
  assert.ok(text.split('\r\n').every((line) => new TextEncoder().encode(line).length <= 75), 'no line is longer than the format allows');
  const seen = check('ics', file);
  assert.equal(seen.name, 'Apollo; plans');
  const byTitle = Object.fromEntries(seen.events.map((e) => [e.summary, e]));
  assert.deepEqual(Object.keys(byTitle).sort(), ['APO-1 Design, "final" version', 'APO-2 =SUM(A1:A9)', 'APO-3 Launch', '◆ APO-4 Go live']);
  const design = byTitle['APO-1 Design, "final" version'];
  assert.deepEqual([design.start, design.end], ['2026-03-09', '2026-03-12'], 'the end is the day after the last day, as the format wants');
  assert.match(design.description, /Project: Apollo\nAssignee: Ana Ruiz\nLine one\nLine two; with a semicolon/);
});

test('Microsoft Project XML: MPXJ reads the plan the app wrote', { skip: noMpxj }, () => {
  const ws = sampleWorkspace('2026-12-07');
  const idx = new Index(ws);
  const pid = ws.projects[0].id;
  const file = path.join(tmp, 'plan.xml');
  fs.writeFileSync(file, toMspdi(ws, pid));
  const seen = check('mspdi', file);
  assert.equal(seen.name, 'Website relaunch');
  assert.deepEqual(seen.workingDays, [1, 2, 3, 4, 5]);
  assert.deepEqual(seen.people.sort(), ws.people.map((p) => p.name).sort());
  const rows = idx.outline(pid);
  assert.equal(seen.tasks.length, rows.length);
  rows.forEach((row, i) => {
    const t = row.task, r = idx.rollup(t), s = seen.tasks[i];
    assert.equal(s.name, t.title);
    assert.equal(s.level, row.depth + 1, t.title);
    assert.deepEqual([s.start, s.finish], [r.start || null, r.due || null], `${t.title}: dates`);
    if (r.start) assert.equal(s.days, t.type === 'milestone' ? 0 : idx.cal.count(r.start, r.due), `${t.title}: working days`);
    assert.equal(s.percent, r.progress, `${t.title}: progress`);
    assert.equal(s.milestone, t.type === 'milestone');
    assert.equal(s.summary, row.summary);
    assert.deepEqual(s.links.map((l) => `${l[0]}|${l[1]}|${l[2]}`).sort(), t.deps.map((d) => `${idx.task(d.id).title}|${d.type}|${d.lag}`).sort(), `${t.title}: links`);
    assert.deepEqual(s.people, t.assignee && !row.summary ? [idx.person(t.assignee).name] : []);
  });
});

test('Microsoft Project XML: a file written by MPXJ comes in with its outline, dates, links and people', { skip: noMpxj }, () => {
  const ws = sampleWorkspace('2026-12-07');
  const idx = new Index(ws);
  const pid = ws.projects[0].id;
  const mine = path.join(tmp, 'mine.xml'), theirs = path.join(tmp, 'theirs.xml');
  fs.writeFileSync(mine, toMspdi(ws, pid));
  check('mspdi-rewrite', mine, theirs);
  const text = fs.readFileSync(theirs, 'utf8');
  assert.notEqual(text, fs.readFileSync(mine, 'utf8'));
  const f = fixture();
  const res = f.run((d) => importMspdi(d, text));
  assert.equal(res.tasks, idx.tasksOf(pid).length);
  assert.equal(res.people, 3, 'Ana and Ben were there already; three more people came with the file');
  const idx2 = f.store.index;
  const shape = (index, p) => index.outline(p).map((r) => { const t = r.task, x = index.rollup(t); return [r.wbs, t.title, t.type === 'milestone', x.start, x.due, x.progress === 100, t.deps.map((d) => `${index.task(d.id).title}${d.type}${d.lag}`).sort().join(), r.summary ? '' : (index.person(t.assignee) || {}).name || ''].join('|'); });
  assert.deepEqual(shape(idx2, res.projectId), shape(idx, pid));
  assert.equal(idx2.project(res.projectId).name, 'Website relaunch');
  assert.equal(idx2.project(res.projectId).autoSchedule, false, 'an imported plan keeps its own dates');
});

test('Microsoft Project XML: the reader copes with odd but legal XML and refuses other files', () => {
  const xml = '<?xml version="1.0"?><!-- c --><p:Project xmlns:p="http://schemas.microsoft.com/project"><p:Title>A &amp; B &#x41;&#66;</p:Title><p:MinutesPerDay>420</p:MinutesPerDay><p:Tasks>'
    + '<p:Task><p:UID>0</p:UID><p:Name>Summary of all</p:Name><p:OutlineLevel>0</p:OutlineLevel></p:Task>'
    + '<p:Task><p:UID>7</p:UID><p:Name><![CDATA[One <b>]]></p:Name><p:OutlineLevel>1</p:OutlineLevel><p:Start>2026-03-09T08:00:00</p:Start><p:Finish>2026-03-11T00:00:00</p:Finish><p:Priority>900</p:Priority><p:Work>PT12H30M0S</p:Work></p:Task>'
    + '<p:Task><p:UID>9</p:UID><p:IsNull>1</p:IsNull></p:Task>'
    + '<p:Task><p:UID>8</p:UID><p:Name>Two</p:Name><p:OutlineLevel>2</p:OutlineLevel><p:PercentComplete>100</p:PercentComplete><p:PredecessorLink><p:PredecessorUID>7</p:PredecessorUID><p:Type>3</p:Type><p:LinkLag>8400</p:LinkLag></p:PredecessorLink></p:Task>'
    + '</p:Tasks></p:Project>';
  const f = fixture();
  const res = f.run((d) => importMspdi(d, xml));
  const [one, two] = f.store.index.outline(res.projectId).map((r) => r.task);
  assert.equal(f.store.index.project(res.projectId).name, 'A & B AB');
  assert.deepEqual([one.title, one.start, one.due, one.priority, one.estimate], ['One <b>', '2026-03-09', '2026-03-10', 'urgent', 12.5]);
  assert.deepEqual([two.title, two.parent, f.store.index.done(two)], ['Two', one.id, true]);
  assert.deepEqual(two.deps, [{ id: one.id, type: 'SS', lag: 2 }], '8400 tenths of a minute are two 7-hour days');
  assert.throws(() => f.run((d) => importMspdi(d, '<html><body>no</body></html>')), /not a Microsoft Project XML file/);
  assert.equal(parseXml('<a><b/>text</a>').kids[0].text, 'text');
});

test('cleanup', () => { fs.rmSync(tmp, { recursive: true, force: true }); });
