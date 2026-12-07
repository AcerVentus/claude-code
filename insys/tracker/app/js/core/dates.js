// Dates in InSys Tracker are plain days written as "2026-03-09" (no time, no time zone).
// This file does the arithmetic on them, including working days and holidays.

const MS_DAY = 86400000;
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(toNum(s)) && fromNum(toNum(s)) === s;

/** Days since 1970-01-01, so that dates can be added to and compared as numbers. */
export function toNum(s) {
  return Math.round(Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / MS_DAY);
}
export function fromNum(n) {
  return new Date(n * MS_DAY).toISOString().slice(0, 10);
}
export const addDays = (s, n) => fromNum(toNum(s) + n);
export const diffDays = (a, b) => toNum(b) - toNum(a);
/** 0 = Sunday ... 6 = Saturday. */
export const weekday = (s) => (((toNum(s) + 4) % 7) + 7) % 7;
export const minDate = (a, b) => (!a ? b : !b ? a : a < b ? a : b);
export const maxDate = (a, b) => (!a ? b : !b ? a : a > b ? a : b);

/** Today on this computer's clock. Tests pass their own "today" instead. */
export function today(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
export function addMonths(s, n) {
  const y = +s.slice(0, 4), m = +s.slice(5, 7) - 1 + n, d = +s.slice(8, 10);
  const first = new Date(Date.UTC(y, m, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}
export const startOfMonth = (s) => `${s.slice(0, 8)}01`;
export const endOfMonth = (s) => addDays(addMonths(startOfMonth(s), 1), -1);
export function startOfWeek(s, weekStart = 1) {
  return addDays(s, -((weekday(s) - weekStart + 7) % 7));
}
/** ISO 8601 week number. */
export function weekNumber(s) {
  const thu = toNum(s) + 3 - ((weekday(s) + 6) % 7);
  const jan1 = toNum(`${fromNum(thu).slice(0, 4)}-01-01`);
  return 1 + Math.floor((thu - jan1) / 7);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const monthName = (m, short = false) => (short ? MONTHS[m].slice(0, 3) : MONTHS[m]);
export const dayName = (d, short = false) => (short ? DAYS[d].slice(0, 3) : DAYS[d]);

/** "9 Mar", or "9 Mar 2025" when the year is not `thisYear`; `style` can be 'long', 'iso' or 'us'. */
export function formatDate(s, { style = 'short', thisYear = null } = {}) {
  if (!s) return '';
  const y = +s.slice(0, 4), m = +s.slice(5, 7) - 1, d = +s.slice(8, 10);
  if (style === 'iso') return s;
  if (style === 'us') return `${monthName(m, true)} ${d}${thisYear === y ? '' : `, ${y}`}`;
  if (style === 'long') return `${dayName(weekday(s), true)} ${d} ${monthName(m)} ${y}`;
  return `${d} ${monthName(m, true)}${thisYear === y ? '' : ` ${y}`}`;
}

/** Words for a date near today: "Today", "Tomorrow", "Yesterday", otherwise the short date. */
export function relativeDate(s, now, style) {
  if (!s) return '';
  const n = diffDays(now, s);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  return formatDate(s, { style, thisYear: +now.slice(0, 4) });
}

/**
 * Reads a date a person typed: "2026-03-09", "9/3/2026", "9 Mar", "mar 9 2026", "today",
 * "tomorrow", "+3" (days), "+2w", "mon" (next Monday). Returns the ISO date or null.
 * `dayFirst` decides how "3/4/2026" is read.
 */
export function parseDate(text, now, dayFirst = true) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return null;
  if (isDate(t)) return t;
  if (t === 'today' || t === 'tod') return now;
  if (t === 'tomorrow' || t === 'tom') return addDays(now, 1);
  if (t === 'yesterday') return addDays(now, -1);
  let m = /^([+-]\d+)\s*([dwm]?)$/.exec(t);
  if (m) return m[2] === 'm' ? addMonths(now, +m[1]) : addDays(now, +m[1] * (m[2] === 'w' ? 7 : 1));
  const wd = DAYS.findIndex((d) => t === d.toLowerCase() || t === d.slice(0, 3).toLowerCase());
  if (wd >= 0) return addDays(now, ((wd - weekday(now) + 6) % 7) + 1);
  const mk = (y, mo, d) => {
    if (y < 100) y += 2000;
    const s = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    return isDate(s) ? s : null;
  };
  const year = +now.slice(0, 4);
  m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(t);
  if (m) return dayFirst ? mk(m[3] ? +m[3] : year, +m[2], +m[1]) : mk(m[3] ? +m[3] : year, +m[1], +m[2]);
  const mon = (w) => MONTHS.findIndex((x) => x.toLowerCase().startsWith(w) && w.length >= 3);
  m = /^(\d{1,2})(?:st|nd|rd|th)?\s*([a-z]{3,9})\.?(?:,?\s+(\d{4}))?$/.exec(t);
  if (m && mon(m[2]) >= 0) return mk(m[3] ? +m[3] : year, mon(m[2]) + 1, +m[1]);
  m = /^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/.exec(t);
  if (m && mon(m[1]) >= 0) return mk(m[3] ? +m[3] : year, mon(m[1]) + 1, +m[2]);
  return null;
}

/**
 * A working calendar: which weekdays are worked and which dates are holidays.
 * All scheduling counts in working days through one of these.
 */
export class Calendar {
  constructor({ workdays = [1, 2, 3, 4, 5], holidays = [] } = {}) {
    const days = workdays.filter((d) => d >= 0 && d <= 6);
    this.workdays = new Set(days.length ? days : [1, 2, 3, 4, 5]);
    this.holidays = new Set(holidays.map((h) => (typeof h === 'string' ? h : h.date)).filter(isDate));
  }
  isWorkday(s) { return this.workdays.has(weekday(s)) && !this.holidays.has(s); }
  /** The same day if it is a working day, otherwise the next (or with dir -1 the previous) one. */
  snap(s, dir = 1) {
    let n = toNum(s);
    for (let i = 0; i < 3660 && !this.isWorkday(fromNum(n)); i++) n += dir;
    return fromNum(n);
  }
  /** Move `n` working days forward (or back when negative). 0 snaps forward to a working day. */
  add(s, n) {
    let cur = toNum(this.snap(s, n < 0 ? -1 : 1));
    const step = n < 0 ? -1 : 1;
    for (let left = Math.abs(n), guard = 0; left > 0 && guard < 100000; guard++) {
      cur += step;
      if (this.isWorkday(fromNum(cur))) left--;
    }
    return fromNum(cur);
  }
  /** Working days from a to b, counting both ends: Monday to Wednesday is 3. 0 when b is before a. */
  count(a, b) {
    if (!a || !b || b < a) return 0;
    let n = 0;
    for (let d = toNum(a), e = toNum(b); d <= e; d++) if (this.isWorkday(fromNum(d))) n++;
    return n;
  }
  /** Signed working-day distance from a to b: how many working days b is after a. */
  between(a, b) {
    if (a === b) return 0;
    return b > a ? this.count(addDays(a, 1), b) : -this.count(addDays(b, 1), a);
  }
  /** The last day of a piece of work that starts on `start` and takes `days` working days. */
  end(start, days) { return this.add(this.snap(start), Math.max(1, days) - 1); }
  /** The first day of work that ends on `end` and takes `days` working days. */
  begin(end, days) { return this.add(this.snap(end, -1), -(Math.max(1, days) - 1)); }
}
