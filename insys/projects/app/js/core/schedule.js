// The scheduling engine: the critical path method, the way Microsoft Project works it.
//
// From the project's start, a forward pass gives every task the earliest dates its links,
// constraints and calendars allow. From the project's finish, a backward pass gives the latest
// dates that do not delay the finish. The room between the two is the task's slack; tasks with
// none are critical.
//
// Rules followed (they match Microsoft Project, and were checked against MPXJ's Microsoft
// scheduler, an independent implementation; see tests/check_schedule.py):
//  - a link's lag is counted in the working time of the task it leads to (elapsed lag: clock time;
//    percent lag: a share of the earlier task's duration);
//  - "no later than" and "must" constraints win over links (the task may then have negative slack);
//  - a link on a summary task holds for every task under it; a start link from a summary comes
//    from its earliest task;
//  - a task with people assigned is worked in each person's own calendar and ends when the last
//    of them is done, unless it is a fixed duration task or is told to ignore their calendars;
//  - work that has started stays where it started; work that is finished stays where it finished.
import { parseMoment } from './time.js';
import { Calendar, Both, ELAPSED, CalendarError } from './calendar.js';
import { outline, leavesUnder, leavesNearestFirst } from './outline.js';

export class CycleError extends Error {
  constructor(ids) { super('These tasks are linked in a circle.'); this.ids = ids; }
}

/** The calendars of a project as objects that can do sums, by id. */
export function buildCalendars(doc) {
  const defs = new Map(doc.calendars.map((c) => [c.id, c]));
  const built = new Map();
  const build = (id, depth = 0) => {
    if (built.has(id)) return built.get(id);
    const def = defs.get(id);
    if (!def) return null;
    const cal = new Calendar(def, def.base && depth < 50 ? build(def.base, depth + 1) : null);
    built.set(id, cal);
    return cal;
  };
  for (const id of defs.keys()) build(id);
  return built;
}

const HARD = new Set(['mso', 'mfo', 'snlt', 'fnlt']);

export class Scheduler {
  /**
   * @param {object} doc     the project
   * @param {object} [opts]
   * @param {Map<string, number>} [opts.delays]  leveling delays to use in place of the ones stored on the tasks
   */
  constructor(doc, opts = {}) {
    this.doc = doc;
    this.tasks = doc.tasks;
    this.o = outline(doc.tasks);
    this.cals = buildCalendars(doc);
    this.projectCal = this.cals.get(doc.settings.calendar) || [...this.cals.values()][0];
    this.projectStart = parseMoment(doc.settings.start);
    this.delays = opts.delays || null;
    this.warnings = [];
    const n = this.tasks.length;
    // what each task is worked in, and for how long
    const assignsOf = new Map();
    const resources = new Map(doc.resources.map((r) => [r.id, r]));
    for (const a of doc.assignments) { if (!assignsOf.has(a.task)) assignsOf.set(a.task, []); assignsOf.get(a.task).push(a); }
    this.resources = resources; this.assignsOf = assignsOf;
    this.p = new Array(n); // per task: figures that do not change during the passes
    for (let i = 0; i < n; i++) {
      const t = this.tasks[i];
      const wcal = (t.calendar && this.cals.get(t.calendar)) || this.projectCal; // the working calendar: lags into the task are counted in it
      const cal = t.elapsed ? ELAPSED : wcal;
      const frac = Math.min(1, Math.max(0, (t.percent || 0) / 100));
      const p = { cal, wcal, frac, len: t.duration, spans: null, astart: parseMoment(t.actualStart), afinish: parseMoment(t.actualFinish), resume: parseMoment(t.resume),
        cdate: parseMoment(t.constraintDate), deadline: parseMoment(t.deadline), constraint: t.constraint || 'asap', mstart: t.manual ? parseMoment(t.manualStart) : null };
      if (p.constraint !== 'asap' && p.constraint !== 'alap' && p.cdate == null) p.constraint = 'asap';
      if (p.astart == null) { p.afinish = null; p.resume = null; p.frac = 0; }
      if (p.afinish != null) p.frac = 1;
      p.spans = this.o.summary[i] ? [{ clock: cal, len: 0, a: null }] : this._spans(t, cal);
      this.p[i] = p;
    }
    this.r = Array.from({ length: n }, () => ({ es: null, ef: null, ls: null, lf: null, lsx: null, start: null, finish: null }));
  }

  /** The clocks a task is worked in, each with the length of work done in it. */
  _spans(t, cal) {
    const whole = [{ clock: cal, len: t.duration, a: null }];
    if (t.elapsed || t.type === 'duration') return whole;
    const out = [];
    for (const a of this.assignsOf.get(t.id) || []) {
      const res = this.resources.get(a.resource);
      if (!res || res.type !== 'work' || !(a.units > 0)) continue;
      const own = !t.ignoreResCal && res.calendar ? this.cals.get(res.calendar) : null;
      const clock = own ? (t.calendar ? new Both(cal, own) : own) : cal;
      const len = a.work > 0 ? Math.round(a.work / a.units) : t.duration;
      out.push({ clock, len, a });
    }
    if (!out.length) return whole;
    // a task and a person who never work at the same time: fall back to the task's own calendar
    for (const s of out) {
      if (s.clock instanceof Both) {
        try { s.clock.nextStart(this.projectStart); } catch (err) {
          if (!(err instanceof CalendarError)) throw err;
          s.clock = cal;
          this.warnings.push({ task: t.id, text: `"${t.name}" and ${this.resources.get(s.a.resource).name} have no working time in common, so the task follows its own calendar.` });
        }
      }
    }
    return out;
  }

  // ---- sums on one task's clocks ----------------------------------------------------
  /** Finish, given a start, for a share of the work (1 is all of it). */
  fwd(i, t, share = 1) {
    let best = null;
    for (const s of this.p[i].spans) { const f = s.clock.add(t, share === 1 ? s.len : Math.round(s.len * share)); if (best == null || f > best) best = f; }
    return best;
  }
  /** Start, given a finish. */
  bwd(i, t, share = 1) {
    let best = null;
    for (const s of this.p[i].spans) { const f = s.clock.subtract(t, share === 1 ? s.len : Math.round(s.len * share)); if (best == null || f < best) best = f; }
    return best;
  }
  /** What is left to do after the share done. */
  fwdRest(i, t) { const p = this.p[i]; let best = null; for (const s of p.spans) { const f = s.clock.add(t, s.len - Math.round(s.len * p.frac)); if (best == null || f > best) best = f; } return best; }
  bwdRest(i, t) { const p = this.p[i]; let best = null; for (const s of p.spans) { const f = s.clock.subtract(t, s.len - Math.round(s.len * p.frac)); if (best == null || f < best) best = f; } return best; }
  isPoint(i) { return this.p[i].spans.every((s) => s.len === 0); }
  nextStart(i, t) {
    const point = this.isPoint(i);
    let best = null;
    for (const s of this.p[i].spans) {
      // a milestone may sit at the end of a working day
      const v = point && s.clock.isWorkEnd(t) ? t : s.clock.nextStart(t);
      if (best == null || v < best) best = v;
    }
    return best;
  }
  prevEnd(i, t) {
    let best = null;
    for (const s of this.p[i].spans) { const v = s.clock.prevEnd(t); if (best == null || v > best) best = v; }
    return best;
  }

  // ---- links ------------------------------------------------------------------------
  lagMinutes(rel) {
    const l = rel.link;
    // a lag given as a share of the task before: a summary has no length of its own to take a share of
    if (l.lagPercent != null) return rel.fromSummary ? 0 : Math.round((this.tasks[rel.from].duration * l.lagPercent) / 100);
    return l.lag || 0;
  }
  lagClock(rel) {
    const l = rel.link;
    if (l.lagPercent != null ? this.tasks[rel.from].elapsed : l.lagElapsed) return ELAPSED;
    return this.p[rel.to].wcal;
  }
  addLag(rel, t) { const lag = this.lagMinutes(rel); return lag ? this.lagClock(rel).add(t, lag) : t; }
  removeLag(rel, t) { const lag = this.lagMinutes(rel); return lag ? this.lagClock(rel).add(t, -lag) : t; }

  /**
   * Links between tasks that are not summaries. A link on a summary stands for links on the tasks
   * under it: a link into a summary holds every task under it, a finish link out of a summary waits
   * for every task under it, and a start link out of a summary follows the summary's own start,
   * which is the start of whichever task under it starts first (a "group" link: `from` is filled
   * in during the forward pass, once those tasks are placed).
   */
  _relations() {
    const o = this.o, rels = [];
    for (const link of this.doc.links) {
      const a = o.index.get(link.from), b = o.index.get(link.to);
      if (a == null || b == null || a === b) continue;
      const froms = o.summary[a] ? leavesUnder(o, a) : [a], tos = o.summary[b] ? leavesUnder(o, b) : [b];
      const fromSummary = o.summary[a];
      if (fromSummary && (link.type === 'SS' || link.type === 'SF') && froms.length > 1) {
        const group = leavesNearestFirst(o, a);
        for (const t of tos) if (!froms.includes(t)) rels.push({ link, from: group[0], group, to: t, type: link.type, fromSummary });
      } else {
        for (const f of froms) for (const t of tos) if (f !== t) rels.push({ link, from: f, to: t, type: link.type, fromSummary });
      }
    }
    return rels;
  }
  /** Which task under the summary starts first: the start link out of the summary follows that one. */
  _pickFirst(rel, late) {
    const alap = (k) => this.p[k].constraint === 'alap' && this.p[k].astart == null;
    const useLate = late && !alap(rel.to);
    let first = -1, best = Infinity;
    for (const k of rel.group) { const v = useLate && alap(k) ? this.r[k].ls : this.r[k].es; if (v < best) { best = v; first = k; } }
    rel.from = first;
  }
  _order(rels) {
    const n = this.tasks.length, o = this.o;
    const indeg = new Array(n).fill(0);
    this.preds = Array.from({ length: n }, () => []); this.succs = Array.from({ length: n }, () => []);
    for (const rel of rels) { this.preds[rel.to].push(rel); for (const f of rel.group || [rel.from]) { this.succs[f].push(rel); indeg[rel.to]++; } }
    // rows in order, each as soon as everything before it is placed: a steady, repeatable order
    const order = [];
    const ready = [];
    for (let i = n - 1; i >= 0; i--) if (!o.summary[i] && indeg[i] === 0) ready.push(i);
    while (ready.length) {
      const i = ready.pop();
      order.push(i);
      const next = [];
      for (const rel of this.succs[i]) if (--indeg[rel.to] === 0) next.push(rel.to);
      next.sort((x, y) => y - x);
      for (const k of next) ready.push(k);
    }
    const leaves = o.summary.reduce((c, s) => c + (s ? 0 : 1), 0);
    if (order.length !== leaves) throw new CycleError(this.tasks.filter((_, i) => !o.summary[i] && indeg[i] > 0).map((t) => t.id));
    return order;
  }

  // ---- forward pass --------------------------------------------------------------------
  /** Earliest start the links allow, before the task's own constraint. */
  _fromLink(rel, late) {
    const P = this.r[rel.from], i = rel.to;
    // an as-late-as-possible task hands its late dates to a task that is not one
    const useLate = late && this.p[rel.from].constraint === 'alap' && this.p[rel.to].constraint !== 'alap';
    const start = useLate ? P.ls : P.es, finish = useLate ? P.lf : P.ef;
    let v;
    switch (rel.type) {
      case 'SS': v = this.addLag(rel, start); break;
      case 'FF': v = this.addLag(rel, this.bwdRest(i, finish)); break;
      case 'SF': v = this.addLag(rel, this.bwd(i, start)); break;
      default: v = this.addLag(rel, finish);
    }
    // A link from a task inside the project never pulls a task to before the project starts (a lead, or
    // a link to a task's finish, would otherwise). A task that has a date of its own before the project
    // start sits there, as in Microsoft Project, and the tasks after it simply follow it.
    return v < this.projectStart && P.es >= this.projectStart ? this.projectStart : v;
  }
  delayOf(i) { return this.delays ? this.delays.get(this.tasks[i].id) || 0 : this.tasks[i].levelDelay || 0; }

  forwardTask(i, late = false) {
    const p = this.p[i], R = this.r[i];
    if (p.mstart != null && p.astart == null) { R.es = p.mstart; R.ef = this.fwd(i, p.mstart); return; }
    let es, ef = null;
    if (p.astart == null) {
      // A task with nothing before it starts with the project, unless it has an earliest date of its
      // own; a task with links starts where they put it.
      if (!this.preds[i].length) es = p.constraint === 'snet' ? p.cdate : p.constraint === 'fnet' ? this.bwd(i, p.cdate) : this.projectStart;
      else {
        es = -Infinity;
        for (const rel of this.preds[i]) { if (rel.group) this._pickFirst(rel, late); const v = this._fromLink(rel, late); if (v > es) es = v; }
      }
      es = this.nextStart(i, es);
      if (p.constraint === 'snet') { if (es < p.cdate) es = this.nextStart(i, p.cdate); }
      else if (p.constraint === 'fnet') { const v = this.bwd(i, p.cdate); if (es < v) es = this.nextStart(i, v); }
      R.pre = es; // where its links and dates put it, before any leveling delay
      if (!HARD.has(p.constraint)) {
        const delay = this.delayOf(i);
        if (delay > 0) es = this.nextStart(i, es + delay);
      }
      R.soft = es; // where the task would sit before a "no later than" or "must" constraint moves it
      if (p.constraint === 'snlt') { if (es > p.cdate) es = this.nextStart(i, p.cdate); }
      else if (p.constraint === 'fnlt') { const v = this.bwd(i, p.cdate); if (es > v) es = v; }
      else if (p.constraint === 'mso') es = this.nextStart(i, p.cdate);
      else if (p.constraint === 'mfo') { ef = p.cdate; es = this.bwd(i, p.cdate); }
      if (ef == null) ef = this.fwd(i, es);
    } else {
      es = p.astart;
      if (p.afinish != null) ef = p.afinish;
      else {
        const stop = this.fwd(i, es, p.frac);
        R.stop = stop;
        if (p.resume != null && p.resume > stop) { R.resume = this.nextStart(i, p.resume); ef = this.fwdRest(i, R.resume); } else { R.resume = null; ef = this.fwdRest(i, stop); }
        if (p.constraint === 'fnet' && ef < p.cdate) ef = p.cdate;
      }
      if (ef < es) ef = es;
    }
    R.es = es; R.ef = ef;
  }

  // ---- backward pass -------------------------------------------------------------------
  // The backward pass is the forward pass turned round: for every link it asks "what is the
  // latest date the earlier task may have, so that the forward pass still puts the later task no
  // later than its own late start?".
  //
  // Two moments with no working time between them (Monday 17:00 and Tuesday 08:00) are the same
  // point in a task's work, and Microsoft Project treats them as the same date. So do we, as long
  // as nothing can tell them apart ("soft" limits: the project's finish, deadlines, constraints,
  // and links between tasks that share one calendar and have a working-time lag). A lag in elapsed
  // time, or a link between tasks with different calendars, can tell them apart: a limit that came
  // through one of those is "hard" and is kept to the minute. That keeps slack honest: starting any
  // task at its late start never makes another task miss its late finish (the tests check this on
  // thousands of made-up projects).

  /** The latest moment at or before `t` at which task i can start (a milestone: can sit). */
  lastStart(i, t) {
    const point = this.isPoint(i);
    let best = null;
    for (const s of this.p[i].spans) {
      const c = s.clock;
      const v = c.nextStart(t) === t ? t : point ? c.prevEnd(t) : c.prevEnd(t) - 1;
      if (best == null || v > best) best = v;
    }
    return best;
  }
  /** The latest moment that is the same point in task i's work as `t`: the next working time, with nothing worked in between. */
  latest(i, t) {
    let best = null;
    for (const s of this.p[i].spans) { const v = s.clock.nextStart(t); if (best == null || v < best) best = v; }
    return best;
  }
  // Turning the forward sums round. Each answers: what is the latest X for which the forward sum
  // still gives a result no later than `lim`? Where the answer would fall in time off, it is the
  // last working minute before it, because the forward pass moves anything in time off to the next shift.
  /** Latest X with clock.subtract(X, w) <= lim. */
  static invSub(clock, lim, w) {
    if (!(w > 0)) return lim;
    const from = clock.nextStart(lim) === lim ? lim : clock.prevEnd(lim) - 1;
    return clock.nextStart(clock.add(from, w));
  }
  /** Latest X with addLag(X) <= lim. */
  invLag(rel, lim) {
    const lag = this.lagMinutes(rel);
    if (!lag) return lim;
    const clock = this.lagClock(rel);
    return lag > 0 ? clock.subtract(lim, lag) : Scheduler.invSub(clock, lim, -lag);
  }
  /** Latest X with bwd(i, X) <= lim (rest: only the work still to do). */
  invBwd(i, lim, rest = false) {
    const p = this.p[i];
    let best = null;
    for (const s of p.spans) { const v = Scheduler.invSub(s.clock, lim, rest ? s.len - Math.round(s.len * p.frac) : s.len); if (best == null || v > best) best = v; }
    return best;
  }
  /**
   * What a link allows the earlier task, given the latest moment `lim` at which the forward pass may
   * place the start of the later one. Returns [kind, date]: kind 'F' limits the earlier task's
   * finish, 'S' its start.
   */
  _limit(rel, lim) {
    const k = rel.to;
    switch (rel.type) {
      case 'SS': return ['S', this.invLag(rel, lim)];
      case 'FF': return ['F', this.invBwd(k, this.invLag(rel, lim), true)];
      case 'SF': return ['S', this.invBwd(k, this.invLag(rel, lim))];
      default: return ['F', this.invLag(rel, lim)];
    }
  }
  /** The one clock a task is worked in, or null when it has several. */
  clockOf(i) { const sp = this.p[i].spans; for (const x of sp) if (x.clock !== sp[0].clock) return null; return sp[0].clock; }
  /** True when the link can tell apart two moments that are the same point in a task's work. */
  _exact(rel) {
    const a = this.clockOf(rel.from), b = this.clockOf(rel.to);
    if (!a || a !== b) return true;
    return this.lagMinutes(rel) !== 0 && this.lagClock(rel) !== a;
  }
  backwardTask(i) {
    const p = this.p[i], R = this.r[i];
    if (p.afinish != null) { R.lf = p.afinish; R.ls = p.astart; R.lsx = p.astart; R.hard = true; return; }
    const point = this.isPoint(i), started = p.astart != null;
    // the latest start each limit allows; soft limits may slide over time off, hard ones may not
    let soft = Infinity, hard = Infinity;
    const startBy = (date, exact) => { if (exact) { const v = this.lastStart(i, date); if (v < hard) hard = v; } else { const v = this.latest(i, date); if (v < soft) soft = v; } };
    const finishBy = (date, exact) => startBy(started ? this.bwdRest(i, date) : this.bwd(i, date), exact);
    // the project's finish is a date on the project's calendar: a task on another calendar may not slide past it
    finishBy(this.projectFinish, this.clockOf(i) !== this.projectCal);
    for (const rel of this.succs[i]) {
      const sp = this.p[rel.to];
      if (sp.afinish != null) continue;
      if (rel.group && rel.from !== i) continue; // the summary's start link follows another task under it
      // once either end has started, a start link no longer holds the earlier task back
      if ((rel.type === 'SS' && (started || sp.astart != null)) || (rel.type === 'SF' && started)) continue;
      const S = this.r[rel.to];
      const [kind, date] = this._limit(rel, S.lsx);
      const exact = S.hard || this._exact(rel);
      if (kind === 'F') finishBy(Math.min(date, this.projectFinish), exact); else if (!started) startBy(date, exact);
    }
    if (point && started && this.succs[i].some((rel) => this.p[rel.to].afinish == null)) finishBy(p.astart, false);
    if (p.mstart == null) {
      if (p.constraint === 'mso' && !started) { soft = this.latest(i, this.nextStart(i, p.cdate)); hard = Infinity; }
      else if (p.constraint === 'mfo') { soft = Infinity; hard = Infinity; finishBy(p.cdate, false); }
      else if (p.constraint === 'snlt' && !started) startBy(p.cdate, false);
      else if (p.constraint === 'fnlt') finishBy(p.cdate, false);
    }
    if (p.deadline != null) finishBy(p.deadline, false);
    R.lsx = Math.min(soft, hard);
    R.hard = hard <= soft;
    if (started) { R.lf = this.fwdRest(i, R.lsx); R.ls = p.astart; return; } // under way: only what is left can still move
    // a milestone at the end of a day is shown there, not at the start of the next
    R.ls = point && !R.hard ? this.prevEnd(i, R.lsx) : R.lsx;
    R.lf = point ? R.ls : this.fwd(i, R.lsx);
    // A limit kept to the minute can leave "the last working minute of the day" (16:59) as the latest
    // start. The date shown is then the end of that day: the task has to be under way by then.
    // `lsx` keeps the exact minute, and an as-late-as-possible task really starts on it.
    if (!point && R.hard && p.constraint !== 'alap' && this.nextStart(i, R.lsx + 1) !== R.lsx + 1) { R.ls = R.lsx + 1; R.lf += 1; }
  }

  // ---- the whole calculation -----------------------------------------------------------
  run() {
    const o = this.o, n = this.tasks.length;
    if (!n) return this._result([]);
    const order = this._order(this._relations());
    for (const i of order) this.forwardTask(i);
    this.order = order;
    let finish = -Infinity;
    for (const i of order) if (this.r[i].ef > finish) finish = this.r[i].ef;
    this.projectFinish = finish;
    for (let k = order.length - 1; k >= 0; k--) this.backwardTask(order[k]);
    if (order.some((i) => this.p[i].constraint === 'alap')) for (const i of order) this.forwardTask(i, true);
    return this._result(order);
  }

  _slack(i) {
    const p = this.p[i], R = this.r[i];
    const cal = p.cal;
    if (p.constraint === 'alap' && p.astart == null && !this.o.summary[i]) { R.startSlack = 0; R.finishSlack = 0; R.totalSlack = 0; return; }
    R.startSlack = cal.work(R.es, R.ls);
    R.finishSlack = cal.work(R.ef, R.lf);
    R.totalSlack = p.astart != null ? R.finishSlack : Math.min(R.startSlack, R.finishSlack);
  }
  /**
   * Free slack: how far the task can slip before it moves another task. Worked out like the late
   * start, but from the early dates of the tasks after it. `freeStart` is the latest such start.
   */
  _freeSlack(i) {
    const p = this.p[i], R = this.r[i];
    R.freeStart = null;
    if (p.afinish != null) return 0;
    const alap = (k) => this.p[k].constraint === 'alap' && this.p[k].astart == null;
    const started = p.astart != null;
    let hard = Infinity, gap = null;
    for (const rel of this.succs[i]) {
      if (this.p[rel.to].afinish != null) continue;
      if (rel.group && rel.from !== i) continue;
      const S = this.r[rel.to];
      const [kind, date] = this._limit(rel, alap(rel.to) ? S.lsx : S.es);
      if (started) {
        // under way: only the finish can still slip
        if (kind === 'F') { const g = p.cal.work(R.ef, date); if (gap == null || g < gap) gap = g; }
        continue;
      }
      const v = kind === 'F' ? this.bwd(i, date) : date;
      // kept to the minute: the task after must not move at all, not even from the end of one day to the start of the next
      const x = this.lastStart(i, v); if (x < hard) hard = x;
    }
    if (!started) {
      const from = alap(i) ? R.lsx : R.es;
      let to = Math.min(hard, Math.max(R.lsx, from));
      if (to < from) to = from;
      if (to !== Infinity) {
        R.freeStart = to;
        gap = p.cal.work(alap(i) ? R.ls : R.es, to);
        // a limit kept to the minute: count to the end of the day, as the late start does
        if (to === hard && !this.isPoint(i) && this.nextStart(i, to + 1) !== to + 1) gap += 1;
      }
    }
    if (gap == null || gap > R.totalSlack) gap = R.totalSlack; // slipping past the total slack delays the project itself
    return Math.max(0, gap);
  }

  _result(order) {
    const o = this.o, n = this.tasks.length, limit = this.doc.settings.criticalSlack || 0;
    for (const i of order) {
      const p = this.p[i], R = this.r[i];
      const late = p.constraint === 'alap' && p.astart == null && p.mstart == null;
      R.start = p.astart != null ? p.astart : late ? R.ls : R.es;
      R.finish = p.afinish != null ? p.afinish : late ? R.lf : R.ef;
      if (late) R.finish = Math.max(R.finish, R.start);
      this._slack(i);
      R.freeSlack = this._freeSlack(i);
      R.critical = R.totalSlack <= limit && p.afinish == null;
      R.duration = this.tasks[i].duration;
      R.summary = false;
      R.actualStart = p.astart; R.actualFinish = p.afinish;
      R.stop = p.afinish != null ? R.finish : p.astart != null ? R.stop : null;
      // the stretches of time the task is worked in: two when work stopped and takes up again later
      // (a night or a weekend between stopping and taking up again is not a break in the work)
      R.parts = p.astart != null && p.afinish == null && R.resume != null && R.resume > R.stop && p.cal.work(R.stop, R.resume) > 0 ? [[R.start, R.stop], [R.resume, R.finish]] : [[R.start, R.finish]];
    }
    // summaries take their dates from the tasks under them, deepest first
    for (let i = n - 1; i >= 0; i--) {
      if (!o.summary[i]) continue;
      const R = this.r[i];
      let s = null, f = null, es = null, ef = null, ls = null, lf = null, crit = false, as = null, af = null, allDone = true, any = false;
      const min = (a, b) => (a == null ? b : b == null ? a : Math.min(a, b)), max = (a, b) => (a == null ? b : b == null ? a : Math.max(a, b));
      for (const k of o.children[i]) {
        const C = this.r[k];
        if (C.start == null) continue;
        any = true;
        s = min(s, C.start); f = max(f, C.finish);
        const late = !o.summary[k] && this.p[k].constraint === 'alap';
        es = min(es, late ? C.ls : C.es); ef = max(ef, late ? C.lf : C.ef);
        ls = min(ls, C.ls); lf = max(lf, C.lf);
        crit = crit || C.critical;
        as = min(as, C.actualStart); af = max(af, C.actualFinish);
        if (C.actualFinish == null) allDone = false;
      }
      if (!any) { s = f = es = ef = ls = lf = this.projectCal.nextStart(this.projectStart); }
      Object.assign(R, { start: s, finish: f, es, ef, ls, lf, critical: crit, summary: true, actualStart: as, actualFinish: any && allDone ? af : null, parts: [[s, f]], stop: null });
      R.duration = this.projectCal.work(s, f);
      R.startSlack = this.projectCal.work(es, ls); R.finishSlack = this.projectCal.work(ef, lf);
      R.totalSlack = Math.min(R.startSlack, R.finishSlack);
      R.freeSlack = Math.max(0, R.totalSlack);
    }
    const byId = new Map();
    for (let i = 0; i < n; i++) byId.set(this.tasks[i].id, this.r[i]);
    let start = null, finish = null;
    for (const i of o.roots) { const R = this.r[i]; if (R.start != null && (start == null || R.start < start)) start = R.start; if (R.finish != null && (finish == null || R.finish > finish)) finish = R.finish; }
    if (start == null) start = finish = n ? this.projectStart : this.projectCal.nextStart(this.projectStart);
    return { tasks: byId, rows: this.r, outline: o, start: Math.min(start, this.projectStart), finish, projectStart: this.projectStart, warnings: this.warnings, calendar: this.projectCal, calendars: this.cals, scheduler: this };
  }
}

/** Work out the whole schedule. Throws CycleError when links run in a circle. */
export function schedule(doc, opts) { return new Scheduler(doc, opts).run(); }

/**
 * Looks for links that run in a circle, counting a link on a summary as a link on every task
 * under it. Returns the ids of the tasks caught in one, or null.
 */
export function findCycle(doc, extraLinks = []) {
  const o = outline(doc.tasks), n = doc.tasks.length;
  const adj = Array.from({ length: n }, () => []);
  for (const link of [...doc.links, ...extraLinks]) {
    const a = o.index.get(link.from), b = o.index.get(link.to);
    if (a == null || b == null) continue;
    const froms = o.summary[a] ? leavesUnder(o, a) : [a], tos = o.summary[b] ? leavesUnder(o, b) : [b];
    for (const f of froms) for (const t of tos) { if (f === t) return [doc.tasks[f].id]; adj[f].push(t); }
  }
  const state = new Uint8Array(n); // 0 new, 1 on the path, 2 done
  for (let s = 0; s < n; s++) {
    if (state[s]) continue;
    const stack = [[s, 0]];
    state[s] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [v, k] = top;
      if (k < adj[v].length) {
        top[1]++;
        const w = adj[v][k];
        if (state[w] === 1) { const at = stack.findIndex((x) => x[0] === w); return stack.slice(at).map((x) => doc.tasks[x[0]].id); }
        if (state[w] === 0) { state[w] = 1; stack.push([w, 0]); }
      } else { state[v] = 2; stack.pop(); }
    }
  }
  return null;
}
