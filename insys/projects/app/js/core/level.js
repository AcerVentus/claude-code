// Resource leveling: where a person is asked to do more than they can at once, the less
// pressing task waits until they are free. Only delays are added (a "leveling delay" on the
// task, counted on the clock); links, constraints and assignments are left as they are, so
// clearing the delays gives the plan back exactly.
//
// The order of who goes first: a task that has started, then (when asked) the higher priority,
// then the earlier start, the smaller slack, the longer task, the higher row.
// A task with priority 1000, a task placed by hand, and a task with a "must" or "no later than"
// date are never delayed.
import { schedule } from './schedule.js';
import { figures } from './cost.js';

const FIXED = new Set(['mso', 'mfo', 'snlt', 'fnlt']);

/**
 * Work out leveling delays. Nothing is changed: the result holds the delays to store.
 * @param {object} doc
 * @param {object} [opts]
 * @param {boolean} [opts.priorityFirst]  rank by priority before dates (Project's "Priority, Standard")
 * @param {boolean} [opts.withinSlack]    never delay a task by more than its total slack
 * @param {number}  [opts.from]           only clear overloads from this moment
 * @param {number}  [opts.to]             ... up to this moment
 * @param {string[]} [opts.resources]     only these resources
 * @returns {{ delays: Map<string, number>, moved: number, unresolved: object[], before: number, after: number, steps: number }}
 */
export function level(doc, opts = {}) {
  const n = doc.tasks.length;
  const delays = new Map(doc.tasks.map((t) => [t.id, 0]));
  const plain = schedule(doc, { delays });
  const rank = new Map(); // task id -> sort key
  const o = plain.outline;
  doc.tasks.forEach((t, i) => {
    const r = plain.rows[i];
    rank.set(t.id, [t.actualStart ? 0 : 1, opts.priorityFirst ? -(t.priority ?? 500) : 0, r.start, r.totalSlack, -t.duration, i]);
  });
  const before = (a, b) => { const x = rank.get(a), y = rank.get(b); for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k] - y[k]; return 0; };
  const movable = (i) => { const t = doc.tasks[i]; return !o.summary[i] && !t.actualStart && !t.manual && !FIXED.has(t.constraint) && (t.priority ?? 500) < 1000; };
  const only = opts.resources ? new Set(opts.resources) : null;
  const givenUp = new Set();
  const resMax = new Map(doc.resources.map((r) => [r.id, r.max]));
  const limit = 50 * n + 500;
  let steps = 0, sched = plain, fig = figures(doc, sched);
  for (; steps < limit; steps++) {
    // the earliest overload still to clear
    let pick = null;
    for (const r of doc.resources) {
      if (r.type !== 'work' || (only && !only.has(r.id))) continue;
      for (const [a, b] of fig.resources.get(r.id).over) {
        if (opts.from != null && b <= opts.from) continue;
        if (opts.to != null && a >= opts.to) continue;
        if (givenUp.has(`${r.id}@${a}`)) continue;
        if (!pick || a < pick.at) pick = { res: r.id, at: a, to: b };
        break;
      }
    }
    if (!pick) break;
    // who is on at that moment
    const on = [];
    for (const [id, f] of fig.assignments) {
      if (f.resource !== pick.res || f.type !== 'work') continue;
      for (const [s, e] of f.parts) if (s <= pick.at && e > pick.at) { on.push({ id, task: f.task, units: f.units, end: e }); break; }
    }
    on.sort((x, y) => before(x.task, y.task));
    // the first in line keep going while there is room; the rest wait
    let load = 0;
    const max = resMax.get(pick.res);
    const stay = [], wait = [];
    for (const x of on) {
      const i = o.index.get(x.task);
      if (!movable(i)) { stay.push(x); load += x.units; }
    }
    for (const x of on) {
      const i = o.index.get(x.task);
      if (!movable(i)) continue;
      if (load + x.units <= max + 1e-9 || (stay.length === 0 && wait.length === 0 && load === 0)) { stay.push(x); load += x.units; } else wait.push(x);
    }
    const giveUp = () => { givenUp.add(`${pick.res}@${pick.at}`); };
    // Make `wait` wait until the first of `stay` is done. Returns the new schedule, or null when
    // nothing could be delayed, or when links tie the two together so that delaying one only
    // drags the other along (the one that stays must start or end after the one that waits).
    const attempt = (stay, wait) => {
      if (!wait.length || !stay.length) return null;
      const was = new Map();
      const free = Math.min(...stay.map((x) => x.end));
      for (const x of wait) {
        const i = o.index.get(x.task), r = sched.rows[i];
        const next = Math.max(free, r.start + 1) - r.pre;
        if (opts.withinSlack && sched.scheduler.p[i].cal.work(r.start, Math.max(free, r.start + 1)) > Math.max(0, r.totalSlack)) continue;
        if (next > delays.get(x.task)) { was.set(x.task, delays.get(x.task)); delays.set(x.task, next); }
      }
      if (!was.size) return null;
      const tried = schedule(doc, { delays });
      const dragged = stay.filter((x) => { const i = o.index.get(x.task); return tried.rows[i].start > sched.rows[i].start; });
      if (dragged.length) { for (const [id, d] of was) delays.set(id, d); return { dragged }; }
      return { sched: tried };
    };
    let res = attempt(stay, wait);
    if (res && res.dragged) {
      // the other way round: those that were dragged wait, the rest go first
      const drag = new Set(res.dragged.filter((x) => movable(o.index.get(x.task))).map((x) => x.id));
      if (drag.size) res = attempt(on.filter((x) => !drag.has(x.id)), on.filter((x) => drag.has(x.id)));
    }
    if (!res || !res.sched) { giveUp(); continue; }
    sched = res.sched;
    fig = figures(doc, sched);
  }
  let count = 0;
  for (const [id, d] of delays) if (d > 0) count++; else delays.delete(id);
  // overloads that are still there at the end (those given up on may have cleared when other tasks moved)
  const left = [];
  for (const r of doc.resources) {
    if (r.type !== 'work' || (only && !only.has(r.id))) continue;
    for (const [a, b] of fig.resources.get(r.id).over) { if (opts.from != null && b <= opts.from) continue; if (opts.to != null && a >= opts.to) continue; left.push({ resource: r.id, from: a, to: b }); }
  }
  return { delays, moved: count, unresolved: left, before: plain.finish, after: sched.finish, steps };
}

/** Store leveling delays on the tasks (inside a commit). Tasks not in the map lose their delay. */
export function applyLeveling(doc, delays) {
  for (const t of doc.tasks) t.levelDelay = delays.get(t.id) || 0;
}
export function clearLeveling(doc, ids = null) {
  const want = ids ? new Set(ids) : null;
  let count = 0;
  for (const t of doc.tasks) if ((!want || want.has(t.id)) && t.levelDelay) { t.levelDelay = 0; count++; }
  return count;
}
