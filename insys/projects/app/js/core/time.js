// Moments in time. A moment is a whole number of minutes since 1970-01-01 00:00 on the
// project's own wall clock. A project has no time zone: 08:00 is 08:00 wherever the file is opened.
export const DAY = 1440;

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Day number (days since 1970-01-01) of a calendar date. */
export const dayNumber = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / 86400000);
/** { y, m, d } of a day number. */
export function ymd(day) {
  const dt = new Date(day * 86400000);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}
/** Day of the week of a day number: 0 is Sunday. */
export const weekday = (day) => (((day + 4) % 7) + 7) % 7;
export const dayOf = (moment) => Math.floor(moment / DAY);
export const timeOf = (moment) => moment - Math.floor(moment / DAY) * DAY;

/**
 * "2026-03-09", "2026-03-09T08:00" or "2026-03-09T08:00:00" (also with a space, a "Z" or fractions)
 * to a moment. Returns null for anything else. A date alone is the start of that day.
 */
export function parseMoment(text) {
  if (text == null) return null;
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?\s*$/.exec(String(text));
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3], h = m[4] ? +m[4] : 0, mi = m[5] ? +m[5] : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 24 || mi > 59) return null;
  const day = dayNumber(y, mo, d);
  const back = ymd(day);
  if (back.y !== y || back.m !== mo || back.d !== d) return null; // 31 February and the like
  return day * DAY + h * 60 + mi;
}
/** A moment as "2026-03-09T08:00". */
export function iso(moment) {
  if (moment == null) return null;
  const { y, m, d } = ymd(dayOf(moment));
  const t = timeOf(moment);
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}T${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}
/** A moment as "2026-03-09". */
export const isoDate = (moment) => (moment == null ? null : iso(moment).slice(0, 10));
/** A day number as "2026-03-09". */
export const isoDay = (day) => { const { y, m, d } = ymd(day); return `${pad(y, 4)}-${pad(m)}-${pad(d)}`; };
/** "2026-03-09" to a day number, or null. */
export const parseDay = (text) => { const m = parseMoment(String(text ?? '').slice(0, 10)); return m == null ? null : dayOf(m); };
/** "08:00" to minutes after midnight, or null. */
export function parseClock(text) {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?\s*$/i.exec(String(text ?? ''));
  if (!m) return null;
  let h = +m[1];
  const mi = m[2] ? +m[2] : 0;
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (/pm/i.test(m[3]) ? 12 : 0); }
  if (h > 24 || mi > 59 || (h === 24 && mi)) return null;
  return h * 60 + mi;
}
export const clock = (mins) => `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
/** The moment now on this computer's clock. */
export function nowMoment(date = new Date()) {
  return dayNumber(date.getFullYear(), date.getMonth() + 1, date.getDate()) * DAY + date.getHours() * 60 + date.getMinutes();
}
/** First day of the week that holds this day (weekStart: 0 Sunday, 1 Monday). */
export const weekStartOf = (day, weekStart = 1) => day - ((weekday(day) - weekStart + 7) % 7);
/** First day of the month that holds this day. */
export const monthStartOf = (day) => { const { y, m } = ymd(day); return dayNumber(y, m, 1); };
export const addMonths = (day, n) => { const { y, m } = ymd(day); return dayNumber(y, m + n, 1); };
