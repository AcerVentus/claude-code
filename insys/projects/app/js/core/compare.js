// How the dates worked out here compare with the dates a file gave.
//
// Two moments with no working time between them (Friday 17:00 and Monday 08:00) are the same
// point in a task, and programs differ in which of the two they write, so they count as the same
// date. A file that gives days without times (old Microsoft Project exchange files) is compared
// by day.
import { parseMoment, iso } from './time.js';

/**
 * @param {object} doc
 * @param {object} sched       the schedule worked out here
 * @param {Map<string, {start: string, finish: string}>} fileDates  by task id
 * @returns {{ count: number, same: number, differ: number, stretched: number }}  `stretched` counts the tasks
 *   that differ because the file gives them more time than their duration (a task split into parts, or
 *   work spread unevenly), which is not kept here.
 */
export function compareDates(doc, sched, fileDates) {
  const out = { count: 0, same: 0, differ: 0, stretched: 0 };
  if (!fileDates || !fileDates.size) return out;
  const dayOnly = [...fileDates.values()].every((d) => d.start.endsWith('T00:00') && d.finish.endsWith('T00:00'));
  doc.tasks.forEach((t, i) => {
    const want = fileDates.get(t.id);
    if (!want) return;
    out.count++;
    const r = sched.rows[i], cal = sched.scheduler.p[i].cal;
    const fs = parseMoment(want.start), ff = parseMoment(want.finish);
    const gap = (a, b) => { try { return cal.work(Math.min(a, b), Math.max(a, b)); } catch { return Math.abs(a - b); } };
    const same = (a, b) => a === b || gap(a, b) === 0;
    const ok = dayOnly ? iso(r.start).slice(0, 10) === want.start.slice(0, 10) && iso(r.finish).slice(0, 10) === want.finish.slice(0, 10) : same(r.start, fs) && same(r.finish, ff);
    if (ok) { out.same++; return; }
    out.differ++;
    if (!dayOnly && !t.elapsed && r.actualStart == null && same(r.start, fs) && ff > r.finish && gap(fs, ff) > t.duration + 1) out.stretched++;
  });
  return out;
}

/** The same in a sentence for the notice bar, or '' when the file gave no dates. */
export function datesSentence(c) {
  if (!c.count) return '';
  if (!c.differ) return `All ${c.count} ${c.count === 1 ? 'task has' : 'tasks have'} the same dates here as in the file.`;
  const first = `${c.differ} of ${c.count} tasks ${c.differ === 1 ? 'has' : 'have'} dates here that differ from the dates in the file`;
  if (!c.stretched) return `${first}.`;
  return `${first}; ${c.stretched === c.differ ? (c.differ === 1 ? 'it is' : 'they are') : `${c.stretched} of them ${c.stretched === 1 ? 'is' : 'are'}`} split into parts or stretched in the file, which is not kept here.`;
}
