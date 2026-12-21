// Work and cost over time: how many hours and how much money fall in each day, week or month,
// for every assignment, task and resource. Work is spread evenly over the working time of each
// assignment (a flat contour).
import { DAY, dayOf, ymd, dayNumber, weekStartOf, monthStartOf, addMonths, parseMoment } from './time.js';
import { ELAPSED } from './calendar.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const SCALES = { day: 'Days', week: 'Weeks', month: 'Months', quarter: 'Quarters' };

/**
 * The stretches of time between two moments at a scale: [{ start, end, label }].
 * Weeks start on the project's first day of the week.
 */
export function buckets(from, to, scale = 'week', weekStart = 1, max = 2000) {
  const out = [];
  let day = dayOf(from);
  if (scale === 'week') day = weekStartOf(day, weekStart);
  else if (scale === 'month') day = monthStartOf(day);
  else if (scale === 'quarter') { const { y, m } = ymd(day); day = dayNumber(y, m - ((m - 1) % 3), 1); }
  const last = Math.max(to, from + 1);
  while (day * DAY < last && out.length < max) {
    let next, label;
    const { y, m, d } = ymd(day);
    if (scale === 'day') { next = day + 1; label = `${d} ${MONTHS[m - 1]}`; }
    else if (scale === 'week') { next = day + 7; label = `${d} ${MONTHS[m - 1]}`; }
    else if (scale === 'month') { next = addMonths(day, 1); label = `${MONTHS[m - 1]} ${y}`; }
    else { next = addMonths(day, 3); label = `Q${Math.floor((m - 1) / 3) + 1} ${y}`; }
    out.push({ start: day * DAY, end: next * DAY, label, year: y });
    day = next;
  }
  return out;
}

/** Share out `total` over the buckets by how much working time of `parts` falls in each. */
export function spread(parts, clock, total, list) {
  const out = new Array(list.length).fill(0);
  if (!total || !list.length) return out;
  let all = 0;
  const lens = parts.map(([s, e]) => { const w = e > s ? clock.work(s, e) : 0; all += w; return w; });
  if (!(all > 0)) {
    // nothing is worked (a milestone, or no working time): it all falls at the start
    const at = parts.length ? parts[0][0] : null;
    const k = at == null ? -1 : list.findIndex((b) => at >= b.start && at < b.end);
    if (k >= 0) out[k] = total; else if (at != null && at >= list[list.length - 1].end) out[list.length - 1] += 0;
    return out;
  }
  parts.forEach(([s, e], p) => {
    if (!(lens[p] > 0)) return;
    // only the buckets this part touches
    let k = lowerBound(list, s);
    for (; k < list.length && list[k].start < e; k++) {
      const a = Math.max(s, list[k].start), b = Math.min(e, list[k].end);
      if (b > a) out[k] += (total * clock.work(a, b)) / all;
    }
  });
  return out;
}
/** Index of the first bucket that ends after `t`. */
function lowerBound(list, t) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].end <= t) lo = mid + 1; else hi = mid; }
  return lo;
}
const bucketAt = (list, t) => { const k = lowerBound(list, t); return k < list.length && list[k].start <= t ? k : -1; };
const addInto = (to, from) => { for (let k = 0; k < to.length; k++) to[k] += from[k]; };

/**
 * Work and cost in each bucket.
 * @returns {{ assignments: Map, tasks: object[], resources: Map, total: object }}
 *   every entry has `work`, `cost` and `actualWork` arrays, one number per bucket; a resource also
 *   has `peak` (the most units asked for at once) and `capacity` (minutes it can work) per bucket.
 */
export function usage(doc, sched, fig, list) {
  const n = doc.tasks.length, o = sched.outline, S = sched.scheduler, size = list.length;
  const zero = () => new Array(size).fill(0);
  const A = new Map(), T = Array.from({ length: n }, () => ({ work: zero(), cost: zero(), actualWork: zero() })), R = new Map();
  const resources = new Map(doc.resources.map((r) => [r.id, r]));
  for (const r of doc.resources) R.set(r.id, { work: zero(), cost: zero(), actualWork: zero(), peak: zero(), capacity: zero() });
  const lump = (arr, at, amount) => { if (!amount) return; let k = bucketAt(list, at); if (k < 0 && size && at === list[size - 1].end) k = size - 1; if (k >= 0) arr[k] += amount; };
  // the part of the plan that is done: the first hours of the work, in time order
  const doneShare = (work, actual) => {
    const out = zero();
    let left = actual;
    for (let k = 0; k < size && left > 1e-9; k++) { const take = Math.min(left, work[k]); out[k] = take; left -= take; }
    return out;
  };
  for (let i = 0; i < n; i++) {
    if (o.summary[i]) continue;
    const t = doc.tasks[i], r = sched.rows[i], p = S.p[i], row = T[i];
    for (const a of S.assignsOf.get(t.id) || []) {
      const f = fig.assignments.get(a.id);
      if (!f) continue;
      const res = resources.get(a.resource);
      const clock = t.elapsed ? ELAPSED : f.clock;
      const e = { work: zero(), cost: zero(), actualWork: zero() };
      const first = f.parts[0][0], end = f.parts[f.parts.length - 1][1];
      if (res.type === 'work') {
        e.work = spread(f.parts, clock, f.work, list);
        e.actualWork = doneShare(e.work, f.actualWork);
        const pay = (f.work / 60) * res.rate;
        if (res.accrual === 'start') lump(e.cost, first, pay); else if (res.accrual === 'end') lump(e.cost, end, pay); else e.cost = e.work.map((w) => (w / 60) * res.rate);
        lump(e.cost, first, res.perUse);
      } else {
        const amount = res.type === 'material' ? a.units * res.rate : a.cost || 0;
        if (res.accrual === 'start') lump(e.cost, first, amount); else if (res.accrual === 'end') lump(e.cost, end, amount); else e.cost = spread(f.parts, clock, amount, list);
        if (res.type === 'material') lump(e.cost, first, res.perUse);
      }
      A.set(a.id, e);
      addInto(row.work, e.work); addInto(row.cost, e.cost); addInto(row.actualWork, e.actualWork);
      const rr = R.get(res.id);
      addInto(rr.work, e.work); addInto(rr.cost, e.cost); addInto(rr.actualWork, e.actualWork);
    }
    if (t.fixedCost) {
      if (t.fixedAccrual === 'start') lump(row.cost, r.start, t.fixedCost); else if (t.fixedAccrual === 'end') lump(row.cost, r.finish, t.fixedCost);
      else addInto(row.cost, spread(r.parts, p.cal, t.fixedCost, list));
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    if (!o.summary[i]) continue;
    const row = T[i], t = doc.tasks[i], r = sched.rows[i];
    for (const k of o.children[i]) { addInto(row.work, T[k].work); addInto(row.cost, T[k].cost); addInto(row.actualWork, T[k].actualWork); }
    if (t.fixedCost) { if (t.fixedAccrual === 'start') lump(row.cost, r.start, t.fixedCost); else if (t.fixedAccrual === 'end') lump(row.cost, r.finish, t.fixedCost); else addInto(row.cost, spread([[r.start, r.finish]], sched.calendar, t.fixedCost, list)); }
  }
  // each resource: the most asked of it at once, and what it can give
  const byRes = new Map();
  for (const [, f] of fig.assignments) {
    if (f.type !== 'work' || !(f.units > 0)) continue;
    if (!byRes.has(f.resource)) byRes.set(f.resource, []);
    for (const [s, e] of f.parts) if (e > s) byRes.get(f.resource).push([s, e, f.units]);
  }
  for (const res of doc.resources) {
    if (res.type !== 'work') continue;
    const rr = R.get(res.id);
    const cal = (res.calendar && sched.calendars.get(res.calendar)) || sched.calendar;
    for (let k = 0; k < size; k++) rr.capacity[k] = cal.work(list[k].start, list[k].end) * res.max;
    const events = [];
    for (const [s, e, u] of byRes.get(res.id) || []) { events.push([s, u]); events.push([e, -u]); }
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let load = 0, k = 0;
    for (let x = 0; x < events.length; x++) {
      const [at, d] = events[x];
      load += d;
      if (x + 1 < events.length && events[x + 1][0] === at) continue;
      const until = x + 1 < events.length ? events[x + 1][0] : at;
      if (!(load > 1e-9) || until <= at) continue;
      // this load holds from `at` to `until`: only time the resource works counts
      while (k < size && list[k].end <= at) k++;
      for (let j = k; j < size && list[j].start < until; j++) {
        const a = Math.max(at, list[j].start), b = Math.min(until, list[j].end);
        if (b > a && load > rr.peak[j] && cal.work(a, b) > 0) rr.peak[j] = load;
      }
    }
  }
  const total = { work: zero(), cost: zero(), actualWork: zero(), cumulative: zero() };
  for (const i of o.roots) { addInto(total.work, T[i].work); addInto(total.cost, T[i].cost); addInto(total.actualWork, T[i].actualWork); }
  let run = 0;
  for (let k = 0; k < size; k++) { run += total.cost[k]; total.cumulative[k] = run; }
  return { assignments: A, tasks: T, resources: R, total };
}

/** The baseline cost that should have been spent by the end of each bucket (the planned-value curve). */
export function plannedCurve(doc, sched, list, number = 0) {
  const out = new Array(list.length).fill(0);
  const o = sched.outline;
  doc.tasks.forEach((t, i) => {
    if (o.summary[i]) return;
    const b = t.baselines && t.baselines[number];
    if (!b || !b.cost) return;
    const cal = sched.scheduler.p[i].cal, bs = parseMoment(b.start), bf = parseMoment(b.finish);
    const all = bf > bs ? cal.work(bs, bf) : 0;
    for (let k = 0; k < list.length; k++) {
      const at = list[k].end;
      const share = at >= bf ? 1 : at <= bs ? 0 : all > 0 ? cal.work(bs, at) / all : (at - bs) / (bf - bs);
      out[k] += b.cost * share;
    }
  });
  return out;
}
