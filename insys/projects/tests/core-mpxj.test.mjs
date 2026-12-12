// The engine against MPXJ, an independent library with its own implementation of Microsoft
// Project's scheduling rules. Each made-up project is written as Microsoft Project XML, MPXJ reads
// it and works out the schedule itself, and the two sets of dates, slack and critical tasks are
// compared. Skipped when MPXJ (Python package `mpxj`, needs Java) is not installed.
//
// Where the two differ on purpose, the project is left out and counted, or the field is not compared:
//  - A lead, or a link to a task's finish, would put a task before the project's start. MPXJ holds the
//    task at the project's start only for a finish-to-finish link; here every kind of link is held,
//    unless the task before it itself sits before the project's start (a task with a date of its own
//    there, and what follows it, are scheduled the same by both, as the real files in
//    reader.test.mjs show).
//  - A start link out of a summary: MPXJ ties it to the task that starts first before links on
//    summaries are counted; here it follows the summary's real start.
//  - A summary is critical here when a task under it is.
//  - Free slack: MPXJ can report more than the total slack, and does not count links on summaries.
//  - With lags in elapsed time or tasks on different calendars, MPXJ's late dates are not kept to
//    the minute (starting at them can delay the project; core-slack.test.mjs checks ours cannot),
//    so only the early dates are compared there (and no as-late-as-possible tasks, which sit at their late dates).
//  - MPXJ's calendar sums go wrong at midnight (six working hours before 00:00 Tuesday gives Monday
//    18:00), so projects that mix calendars are compared on day shifts that stay clear of midnight.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomProject, mpxj, mpxjSkip, tmpDir, schedule, figures, iso, plan, D } from './helpers-core.mjs';
import { parseMoment } from '../app/js/core/time.js';
import { leavesNearestFirst } from '../app/js/core/outline.js';
import { toMspdi } from '../app/js/core/mspdi.js';

const skip = mpxjSkip();
const EARLY = ['start', 'finish', 'es', 'ef'];

function compare(from, to, features, only = null) {
  const dir = tmpDir();
  const files = [], docs = [], scheds = [];
  for (let seed = from; seed <= to; seed++) {
    const doc = randomProject(seed, features);
    const s = schedule(doc);
    const file = path.join(dir, `p${seed}.xml`);
    fs.writeFileSync(file, toMspdi(doc, s, figures(doc, s)));
    files.push(file); docs.push(doc); scheds.push(s);
  }
  const res = mpxj('schedule', ...files);
  fs.rmSync(dir, { recursive: true, force: true });
  const out = { projects: 0, tasks: 0, beforeStart: 0, summaryStart: 0, differences: [] };
  res.forEach((m, k) => {
    const doc = docs[k], s = scheds[k], seed = from + k;
    if (m.error) { out.differences.push(`seed ${seed}: MPXJ could not schedule it: ${m.error.slice(0, 200)}`); return; }
    if (m.tasks.some((x) => x.es < iso(s.projectStart))) { out.beforeStart++; return; }
    const o = s.outline, isSummary = (id) => o.summary[o.index.get(id)];
    const summaryLinks = doc.links.some((l) => isSummary(l.from) || isSummary(l.to));
    const outs = doc.links.filter((l) => isSummary(l.from) && (l.type === 'SS' || l.type === 'SF'));
    if (outs.length) {
      // which task MPXJ ties the link to: the first to start when links on summaries are left out
      const d1 = structuredClone(doc); d1.links = d1.links.filter((l) => !isSummary(l.from) && !isSummary(l.to));
      const s1 = schedule(d1);
      const other = outs.some((l) => {
        const kids = leavesNearestFirst(o, o.index.get(l.from));
        const min1 = Math.min(...kids.map((i) => s1.rows[i].es)), min = Math.min(...kids.map((i) => s.rows[i].es));
        const firsts = kids.filter((i) => s1.rows[i].es === min1);
        return firsts.length !== 1 || firsts[0] !== kids.find((i) => s.rows[i].es === min);
      });
      if (other) { out.summaryStart++; return; }
    }
    out.projects++;
    doc.tasks.forEach((t, i) => {
      const r = s.rows[i], x = m.tasks.find((y) => y.id === i + 1);
      out.tasks++;
      const mine = { start: iso(r.start), finish: iso(r.finish), es: iso(r.es), ef: iso(r.ef), ls: iso(r.ls), lf: iso(r.lf), totalSlack: r.totalSlack, freeSlack: r.freeSlack, critical: r.critical };
      for (const key of only || Object.keys(mine)) {
        if ((key === 'critical' || key === 'freeSlack') && r.summary) continue;
        const a = mine[key]; let b = x[key];
        if (key === 'freeSlack') {
          if (summaryLinks || doc.links.some((l) => l.from === t.id && (l.lagElapsed || l.lagPercent != null))) continue;
          b = Math.max(0, Math.min(b, x.totalSlack));
        }
        let same = typeof a === 'number' ? Math.abs(a - b) < 1.5 : a === b;
        // the end of one working day and the start of the next are the same moment of work: either may be shown for a late finish, a milestone or a summary
        if (!same && typeof a === 'string' && (key === 'lf' || t.duration === 0 || r.summary) && s.scheduler.p[i].cal.work(parseMoment(a), parseMoment(b)) === 0) same = true;
        if (!same) out.differences.push(`seed ${seed} ${t.name}${r.summary ? ' (summary)' : ''} ${key}: InSys ${a}, MPXJ ${b}`);
      }
    });
  });
  return out;
}
const check = (label, features, from, to, only, least) => test(label, { skip }, () => {
  const r = compare(from, to, features, only);
  assert.deepEqual(r.differences.slice(0, 10), [], `${r.differences.length} differences in ${r.projects} projects`);
  assert.ok(r.projects >= least, `enough projects were compared: ${r.projects} (left out: ${r.beforeStart} where MPXJ starts before the project, ${r.summaryStart} for the summary start rule)`);
});

check('dates, slack and critical tasks agree: links of all kinds, lags, leads, constraints, deadlines, holidays, as late as possible', { calendars: false, elapsedLags: false, summaryLinks: false }, 1, 150, null, 80);
check('the same with links on summary tasks', { calendars: false, elapsedLags: false }, 151, 330, null, 90);
check('a project on the night-shift calendar', { constraints: false, deadlines: false, calendars: false, summaryLinks: false, projectCalendar: 'night', holidays: false, elapsedLags: false }, 1, 120, null, 60);
check('a project that works round the clock', { constraints: false, deadlines: false, calendars: false, projectCalendar: '24h' }, 1, 120, null, 60);
check('lags in elapsed time: the early dates agree', { calendars: false, summaryLinks: false, alap: false }, 1, 150, EARLY, 80);
check('tasks on early and late shifts in one project: the early dates agree', { summaryLinks: false, calendars: 'day', alap: false }, 1, 150, EARLY, 80);

test('MPXJ gets the same dates as the hand-worked example', { skip }, () => {
  const { doc } = plan([{ n: 'A', d: 3 }, { n: 'B', d: 2, after: 'A' }, { n: 'C', d: 1, after: 'A' }, { n: 'M', d: 0, after: ['B', 'C'] }]);
  const s = schedule(doc);
  const dir = tmpDir(), file = path.join(dir, 'p.xml');
  fs.writeFileSync(file, toMspdi(doc, s, figures(doc, s)));
  const [m] = mpxj('schedule', file);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(m.tasks.map((t) => [t.name, t.start, t.finish, t.totalSlack, t.critical]), [
    ['A', '2026-03-09T08:00', '2026-03-11T17:00', 0, true], ['B', '2026-03-12T08:00', '2026-03-13T17:00', 0, true],
    ['C', '2026-03-12T08:00', '2026-03-12T17:00', D, false], ['M', '2026-03-13T17:00', '2026-03-13T17:00', 0, true],
  ]);
});
