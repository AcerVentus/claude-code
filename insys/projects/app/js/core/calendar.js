// Working time. A calendar says, for every day, which hours are worked. It is a week of working
// hours, plus exceptions (holidays, a working Saturday), and may stand on a base calendar: a
// resource's calendar is the project's calendar with that person's own days off.
//
// All sums are done in whole minutes. Two rules hold everywhere:
//  - work that ends exactly when a shift ends finishes then (17:00 today), not at the start of the next shift;
//  - work that starts when nothing is worked starts at the start of the next shift.
import { DAY, dayOf, weekday, parseDay, isoDay } from './time.js';

/** How far the sums look for working time before giving up: a calendar may have none at all. */
const HORIZON_DAYS = 366 * 30;

export class CalendarError extends Error {}

/** A list of [from, to) minute pairs, sorted, merged and clipped to one day. */
export function tidyHours(hours) {
  const list = (hours || []).map(([a, b]) => [Math.max(0, Math.round(a)), Math.min(DAY, Math.round(b))]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [a, b] of list) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}
const total = (hours) => hours.reduce((s, [a, b]) => s + b - a, 0);
function intersectHours(x, y) {
  const out = [];
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    const a = Math.max(x[i][0], y[j][0]), b = Math.min(x[i][1], y[j][1]);
    if (b > a) out.push([a, b]);
    if (x[i][1] < y[j][1]) i++; else j++;
  }
  return out;
}

/** The sums every kind of calendar shares. A subclass only says which hours a day has. */
class Clock {
  constructor() { this._days = new Map(); }
  /** The working hours of a day, as [from, to) minutes after midnight. */
  hours(day) {
    let h = this._days.get(day);
    if (!h) { h = this._hours(day); this._days.set(day, h); }
    return h;
  }
  isWorkingDay(day) { return this.hours(day).length > 0; }
  minutesOn(day) { return total(this.hours(day)); }

  /** The first working moment at or after `t`. */
  nextStart(t) {
    let day = dayOf(t);
    const time = t - day * DAY;
    for (const [a, b] of this.hours(day)) { if (time < b) return day * DAY + Math.max(a, time); }
    for (let n = 0; n < HORIZON_DAYS; n++) {
      day++;
      const h = this.hours(day);
      if (h.length) return day * DAY + h[0][0];
    }
    throw new CalendarError('This calendar has no working time.');
  }
  /** The last moment at or before `t` at which work can end. */
  prevEnd(t) {
    let day = dayOf(t);
    const time = t - day * DAY;
    const h = this.hours(day);
    for (let i = h.length - 1; i >= 0; i--) { if (time > h[i][0]) return day * DAY + Math.min(h[i][1], time); }
    for (let n = 0; n < HORIZON_DAYS; n++) {
      day--;
      const p = this.hours(day);
      if (p.length) return day * DAY + p[p.length - 1][1];
    }
    throw new CalendarError('This calendar has no working time.');
  }
  /** True when `t` is a moment at which work can be under way or can end (inside a shift, or at its end). */
  isWorkEnd(t) { return this.prevEnd(t) === t; }

  /**
   * The moment `minutes` of work after `t` (before it, when negative). Nought returns `t` as it is.
   */
  add(t, minutes) {
    if (!(minutes > 0)) return minutes < 0 ? this.subtract(t, -minutes) : t;
    let day = dayOf(t), time = t - day * DAY, left = minutes;
    for (let n = 0; n < HORIZON_DAYS; n++) {
      for (const [a, b] of this.hours(day)) {
        if (time >= b) continue;
        const from = Math.max(a, time);
        if (b - from >= left) return day * DAY + from + left;
        left -= b - from;
      }
      day++; time = 0;
    }
    throw new CalendarError('This calendar has no working time.');
  }
  /** The moment `minutes` of work before `t`. */
  subtract(t, minutes) {
    if (!(minutes > 0)) return minutes < 0 ? this.add(t, -minutes) : t;
    let day = dayOf(t), time = t - day * DAY, left = minutes;
    for (let n = 0; n < HORIZON_DAYS; n++) {
      const h = this.hours(day);
      for (let i = h.length - 1; i >= 0; i--) {
        const [a, b] = h[i];
        if (time <= a) continue;
        const to = Math.min(b, time);
        if (to - a >= left) return day * DAY + to - left;
        left -= to - a;
      }
      day--; time = DAY;
    }
    throw new CalendarError('This calendar has no working time.');
  }
  /** Working minutes from `a` to `b`; negative when `b` is before `a`. */
  work(a, b) {
    if (b < a) return -this.work(b, a);
    const d0 = dayOf(a), d1 = dayOf(b);
    let sum = 0;
    for (let day = d0; day <= d1; day++) {
      const lo = day === d0 ? a - day * DAY : 0, hi = day === d1 ? b - day * DAY : DAY;
      if (lo === 0 && hi === DAY) { sum += this.minutesOn(day); continue; }
      for (const [x, y] of this.hours(day)) { const f = Math.max(x, lo), t = Math.min(y, hi); if (t > f) sum += t - f; }
    }
    return sum;
  }
}

/** A calendar from a project file. */
export class Calendar extends Clock {
  /**
   * @param {object} def   { id, name, base, week: [hours or null] * 7 (Sunday first), exceptions: [{ name, from, to, hours }] }
   * @param {Calendar} [base]  the calendar this one stands on, for days it says nothing about
   */
  constructor(def, base = null) {
    super();
    this.id = def.id; this.name = def.name; this.def = def; this.base = base;
    this.week = Array.from({ length: 7 }, (_, d) => (def.week && def.week[d] != null ? tidyHours(def.week[d]) : null));
    this.exceptions = new Map(); // day number -> hours; a later exception wins over an earlier one
    for (const ex of def.exceptions || []) {
      const from = parseDay(ex.from), to = parseDay(ex.to ?? ex.from);
      if (from == null || to == null || to < from) continue;
      const hours = tidyHours(ex.hours);
      for (let day = from; day <= Math.min(to, from + HORIZON_DAYS); day++) this.exceptions.set(day, hours);
    }
  }
  _hours(day) {
    const ex = this.exceptions.get(day);
    if (ex) return ex;
    const own = this.week[weekday(day)];
    if (own) return own;
    return this.base ? this.base.hours(day) : [];
  }
  /** True when some day of the week is worked (looking through to the base calendar). */
  hasWorkingWeek() {
    for (let d = 0; d < 7; d++) { const own = this.week[d]; if (own ? own.length : this.base && this.base.hasWorkingWeek()) return true; }
    return false;
  }
}

/** The hours two calendars both work: a task with its own calendar done by a person with theirs. */
export class Both extends Clock {
  constructor(a, b) { super(); this.a = a; this.b = b; this.name = `${a.name} and ${b.name}`; }
  _hours(day) { return intersectHours(this.a.hours(day), this.b.hours(day)); }
}

/** Round the clock, every day: for durations given as elapsed time. */
export class AllDay extends Clock {
  constructor() { super(); this.name = '24 hours'; this._all = [[0, DAY]]; }
  hours() { return this._all; }
  nextStart(t) { return t; }
  prevEnd(t) { return t; }
  add(t, minutes) { return t + minutes; }
  subtract(t, minutes) { return t - minutes; }
  work(a, b) { return b - a; }
}
export const ELAPSED = new AllDay();

/**
 * Exceptions as a list in which no two share a day: where they overlap, the one further down the
 * list wins, as it does in the sums above. Other programs do not take overlapping exceptions.
 */
export function flattenExceptions(exceptions) {
  const days = new Map(); // day number -> the exception that holds on it
  for (const ex of exceptions || []) {
    const from = parseDay(ex.from), to = parseDay(ex.to ?? ex.from);
    if (from == null || to == null || to < from) continue;
    for (let day = from; day <= Math.min(to, from + HORIZON_DAYS); day++) days.set(day, ex);
  }
  const out = [];
  let run = null;
  for (const day of [...days.keys()].sort((a, b) => a - b)) {
    const ex = days.get(day);
    if (run && run.ex === ex && run.to === day - 1) run.to = day; else { run = { ex, from: day, to: day }; out.push(run); }
  }
  return out.map((r) => ({ name: r.ex.name || '', from: isoDay(r.from), to: isoDay(r.to), hours: tidyHours(r.ex.hours) }));
}

// ---- ready-made calendars ------------------------------------------------------------
const DAYTIME = [[480, 720], [780, 1020]]; // 08:00 to 12:00 and 13:00 to 17:00
export const standardWeek = () => [[], DAYTIME, DAYTIME, DAYTIME, DAYTIME, DAYTIME, []].map((h) => h.map((p) => [...p]));
export const allDayWeek = () => Array.from({ length: 7 }, () => [[0, DAY]]);
export const nightWeek = () => {
  // 23:00 to 08:00 with an hour's break at 03:00, Monday night to Friday night
  const eve = [1380, 1440], morn = [[0, 180], [240, 480]];
  return [[], [eve], [...morn, eve], [...morn, eve], [...morn, eve], [...morn, eve], [...morn]].map((h) => h.map((p) => [...p]));
};

/** A calendar's hours for each day of the week, with the days it leaves to its base calendar filled in. */
export function wholeWeek(calendars, cal, depth = 0) {
  const base = cal.base && depth < 50 ? calendars.find((c) => c.id === cal.base) : null;
  const under = base ? wholeWeek(calendars, base, depth + 1) : Array.from({ length: 7 }, () => []);
  return cal.week.map((h, d) => (h == null ? under[d] : h));
}

/** A calendar's exceptions with those of the calendars it stands on first, so its own win where they overlap. */
export function allExceptions(calendars, cal, depth = 0) {
  const base = cal.base && depth < 50 ? calendars.find((c) => c.id === cal.base) : null;
  return [...(base ? allExceptions(calendars, base, depth + 1) : []), ...cal.exceptions];
}
