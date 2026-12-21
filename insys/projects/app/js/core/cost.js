// Work and money: what each assignment, task and resource adds up to, how much of it is done,
// where resources are asked for more than they have, how the plan compares with a baseline,
// and earned value.
//
// Actual work and actual cost are always worked out from a task's percent complete; they are
// not typed in separately.
import { parseMoment } from './time.js';
import { leavesUnder } from './outline.js';

const EPS = 1e-9;

/** How much of a cost has been spent, by when it falls due. */
function accrued(amount, accrual, started, finished, frac) {
  if (accrual === 'start') return started ? amount : 0;
  if (accrual === 'end') return finished ? amount : 0;
  return amount * frac;
}

/**
 * Every figure the tables show.
 * @returns {{ tasks: Map, assignments: Map, resources: Map, total: object }}
 */
export function figures(doc, sched) {
  const S = sched.scheduler, o = sched.outline, n = doc.tasks.length;
  const resources = new Map(doc.resources.map((r) => [r.id, r]));
  const A = new Map(), T = new Map(), R = new Map();
  for (const r of doc.resources) R.set(r.id, { work: 0, actualWork: 0, cost: 0, actualCost: 0, peak: 0, overallocated: false, over: [], count: 0 });
  const rows = new Array(n);
  // leaves first
  for (let i = 0; i < n; i++) {
    const t = doc.tasks[i], r = sched.rows[i], p = S.p[i];
    const row = { work: 0, actualWork: 0, cost: 0, actualCost: 0, fixedCost: t.fixedCost || 0, percent: 0, percentWork: 0, overallocated: false, resources: [] };
    rows[i] = row; T.set(t.id, row);
    const started = r.actualStart != null, finished = r.actualFinish != null;
    if (o.summary[i]) { row.cost = row.fixedCost; row.actualCost = accrued(row.fixedCost, t.fixedAccrual, started, finished, 0); row.own = row.fixedCost; continue; }
    const frac = p.frac;
    row.percent = finished ? 100 : frac * 100;
    for (const a of S.assignsOf.get(t.id) || []) {
      const res = resources.get(a.resource);
      if (!res) continue;
      const span = p.spans.find((s) => s.a === a) || null;
      const clock = span ? span.clock : p.cal;
      const f = { task: t.id, resource: res.id, units: a.units, work: 0, actualWork: 0, cost: 0, actualCost: 0, start: r.start, finish: r.finish, parts: r.parts, clock, type: res.type };
      if (res.type === 'work') {
        f.work = a.work > 0 ? a.work : Math.round(t.duration * a.units);
        f.actualWork = finished ? f.work : Math.round(f.work * frac);
        const pay = (f.work / 60) * res.rate;
        f.cost = pay + res.perUse;
        f.actualCost = accrued(pay, res.accrual, started, finished, frac) + (started ? res.perUse : 0);
        // the stretch this person works the task in, which may be shorter than the task
        if (span && !t.elapsed) {
          const len = span.len, done = Math.round(len * frac);
          try {
            if (!started) { const s = clock.nextStart(r.start); f.parts = [[s, Math.max(s, clock.add(s, len))]]; }
            else if (!finished) {
              const stop = clock.add(r.actualStart, done), again = r.resume != null && r.resume > stop ? clock.nextStart(r.resume) : stop;
              f.parts = again > stop ? [[r.actualStart, stop], [again, clock.add(again, len - done)]] : [[r.actualStart, clock.add(stop, len - done)]];
            }
          } catch { f.parts = r.parts; }
          f.start = f.parts[0][0]; f.finish = f.parts[f.parts.length - 1][1];
        }
        row.work += f.work; row.actualWork += f.actualWork;
      } else if (res.type === 'material') {
        const buy = a.units * res.rate;
        f.cost = buy + res.perUse;
        f.actualCost = accrued(buy, res.accrual, started, finished, frac) + (started ? res.perUse : 0);
      } else {
        f.cost = a.cost || 0;
        f.actualCost = accrued(f.cost, res.accrual, started, finished, frac);
      }
      f.remainingWork = f.work - f.actualWork; f.remainingCost = f.cost - f.actualCost;
      A.set(a.id, f);
      row.cost += f.cost; row.actualCost += f.actualCost;
      row.resources.push(a);
      const rr = R.get(res.id);
      rr.work += f.work; rr.actualWork += f.actualWork; rr.cost += f.cost; rr.actualCost += f.actualCost; rr.count++;
    }
    row.own = row.fixedCost;
    row.cost += row.fixedCost;
    row.actualCost += accrued(row.fixedCost, t.fixedAccrual, started, finished, frac);
  }
  // summaries add up the tasks under them, deepest first
  for (let i = n - 1; i >= 0; i--) {
    if (!o.summary[i]) continue;
    const row = rows[i];
    let dur = 0, done = 0, count = 0, complete = 0;
    for (const k of o.children[i]) { const c = rows[k]; row.work += c.work; row.actualWork += c.actualWork; row.cost += c.cost; row.actualCost += c.actualCost; }
    for (const k of leavesUnder(o, i)) {
      const t = doc.tasks[k], pc = rows[k].percent;
      dur += t.duration; done += (t.duration * pc) / 100; count++; if (pc >= 100) complete++;
    }
    row.percent = dur > 0 ? (done / dur) * 100 : count ? (complete / count) * 100 : 0;
  }
  for (let i = 0; i < n; i++) {
    const row = rows[i];
    row.remainingWork = row.work - row.actualWork; row.remainingCost = row.cost - row.actualCost;
    row.percentWork = row.work > 0 ? (row.actualWork / row.work) * 100 : row.percent;
  }

  // where a resource is asked for more than it has
  const byRes = new Map();
  for (const [id, f] of A) {
    if (f.type !== 'work' || !(f.units > 0)) continue;
    if (!byRes.has(f.resource)) byRes.set(f.resource, []);
    for (const [s, e] of f.parts) if (e > s) byRes.get(f.resource).push({ s, e, units: f.units, id, task: f.task });
  }
  for (const [rid, list] of byRes) {
    const res = resources.get(rid), rr = R.get(rid);
    const events = [];
    for (const x of list) { events.push([x.s, 1, x]); events.push([x.e, 0, x]); }
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]); // at the same moment, what ends comes before what starts
    const open = new Set();
    let load = 0, overFrom = null;
    for (let k = 0; k < events.length; k++) {
      const [at, kind, x] = events[k];
      if (kind === 1) { open.add(x); load += x.units; } else { open.delete(x); load -= x.units; }
      const last = k === events.length - 1 || events[k + 1][0] !== at;
      if (!last) continue;
      if (load > rr.peak) rr.peak = load;
      const over = load > res.max + EPS;
      if (over) { for (const y of open) { A.get(y.id).overallocated = true; T.get(y.task).overallocated = true; } }
      if (over && overFrom == null) overFrom = at;
      if (!over && overFrom != null) { rr.over.push([overFrom, at]); overFrom = null; }
    }
    rr.overallocated = rr.over.length > 0;
  }
  for (let i = n - 1; i >= 0; i--) if (o.summary[i]) rows[i].overallocated = o.children[i].some((k) => rows[k].overallocated);

  const total = { work: 0, actualWork: 0, cost: 0, actualCost: 0, percent: 0 };
  let dur = 0, done = 0;
  for (const i of o.roots) { total.work += rows[i].work; total.actualWork += rows[i].actualWork; total.cost += rows[i].cost; total.actualCost += rows[i].actualCost; }
  for (let i = 0; i < n; i++) if (!o.summary[i]) { dur += doc.tasks[i].duration; done += (doc.tasks[i].duration * rows[i].percent) / 100; }
  total.percent = dur > 0 ? (done / dur) * 100 : 0;
  total.remainingWork = total.work - total.actualWork; total.remainingCost = total.cost - total.actualCost;
  return { tasks: T, rows, assignments: A, resources: R, total };
}

// ---- baselines ---------------------------------------------------------------------------
/** How a task differs from its baseline, or null when it has none. Lengths are working minutes. */
export function variance(doc, sched, fig, i, number = 0) {
  const t = doc.tasks[i], b = t.baselines && t.baselines[number];
  if (!b) return null;
  const r = sched.rows[i], cal = sched.scheduler.p[i].cal, row = fig.rows[i];
  const bs = parseMoment(b.start), bf = parseMoment(b.finish);
  return { start: bs, finish: bf, duration: b.duration, work: b.work, cost: b.cost,
    startVar: cal.work(bs, r.start), finishVar: cal.work(bf, r.finish), durationVar: r.duration - b.duration, workVar: row.work - b.work, costVar: row.cost - b.cost };
}

// ---- earned value ---------------------------------------------------------------------
/**
 * Earned value at a status date, against a baseline.
 *   BCWS (planned value)  the baseline cost of the work that should be done by now
 *   BCWP (earned value)   the baseline cost of the work that is done (percent complete)
 *   ACWP (actual cost)    what the work done has cost
 * The planned value of a task grows evenly over the working time of its baseline dates.
 * @returns {{ rows: object[], total: object, status: number, number: number }}  rows[i] is null for a task without that baseline
 */
export function earnedValue(doc, sched, fig, status, number = 0) {
  const o = sched.outline, n = doc.tasks.length, rows = new Array(n).fill(null);
  const finishUp = (e) => {
    e.sv = e.bcwp - e.bcws; e.cv = e.bcwp - e.acwp;
    e.spi = e.bcws > EPS ? e.bcwp / e.bcws : null; e.cpi = e.acwp > EPS ? e.bcwp / e.acwp : null;
    e.eac = e.cpi != null && e.cpi > EPS ? e.acwp + (e.bac - e.bcwp) / e.cpi : e.acwp + (e.bac - e.bcwp);
    e.vac = e.bac - e.eac;
    e.tcpi = e.bac - e.acwp > EPS ? (e.bac - e.bcwp) / (e.bac - e.acwp) : null;
    return e;
  };
  for (let i = 0; i < n; i++) {
    if (o.summary[i]) continue;
    const t = doc.tasks[i], b = t.baselines && t.baselines[number];
    if (!b) continue;
    const cal = sched.scheduler.p[i].cal, bs = parseMoment(b.start), bf = parseMoment(b.finish);
    let planned;
    if (status >= bf) planned = bf > bs || status >= bs ? 1 : 0;
    else if (status <= bs) planned = 0;
    else { const all = cal.work(bs, bf); planned = all > 0 ? cal.work(bs, status) / all : (status - bs) / (bf - bs); }
    rows[i] = finishUp({ bac: b.cost, bcws: b.cost * planned, bcwp: (b.cost * fig.rows[i].percent) / 100, acwp: fig.rows[i].actualCost, planned });
  }
  for (let i = n - 1; i >= 0; i--) {
    if (!o.summary[i]) continue;
    const e = { bac: 0, bcws: 0, bcwp: 0, acwp: 0 };
    let any = false;
    for (const k of leavesUnder(o, i)) { const c = rows[k]; if (!c) continue; any = true; e.bac += c.bac; e.bcws += c.bcws; e.bcwp += c.bcwp; e.acwp += c.acwp; }
    if (any) rows[i] = finishUp(e);
  }
  const total = { bac: 0, bcws: 0, bcwp: 0, acwp: 0 };
  for (let i = 0; i < n; i++) { const c = rows[i]; if (!c || o.summary[i]) continue; total.bac += c.bac; total.bcws += c.bcws; total.bcwp += c.bcwp; total.acwp += c.acwp; }
  return { rows, total: finishUp(total), status, number };
}
