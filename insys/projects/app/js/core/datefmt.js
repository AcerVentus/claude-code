// Dates and money as people read and type them.
import { DAY, dayOf, timeOf, ymd, dayNumber, weekday, parseMoment, iso, isoDay, clock, parseClock } from './time.js';

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DATE_STYLES = { dmy: '9 Mar 2026', mdy: 'Mar 9, 2026', iso: '2026-03-09' };

/**
 * A moment as text.
 * @param {number|null} moment
 * @param {object} [opts]  style: dmy | mdy | iso; time: also show the time of day; weekday: start with "Mon"
 */
export function formatDate(moment, { style = 'dmy', time = false, weekday: withDay = false } = {}) {
  if (moment == null) return '';
  const day = dayOf(moment), { y, m, d } = ymd(day);
  let text = style === 'iso' ? isoDay(day) : style === 'mdy' ? `${MONTHS[m - 1]} ${d}, ${y}` : `${d} ${MONTHS[m - 1]} ${y}`;
  if (withDay) text = `${DAYS[weekday(day)]} ${text}`;
  if (time) text += ` ${clock(timeOf(moment))}`;
  return text;
}
/** A stored date ("2026-03-09T08:00") as text. */
export const formatStamp = (stamp, opts) => formatDate(parseMoment(stamp), opts);

const MONTH_NAMES = new Map();
MONTHS_LONG.forEach((name, k) => { MONTH_NAMES.set(name.toLowerCase(), k + 1); MONTH_NAMES.set(name.slice(0, 3).toLowerCase(), k + 1); });
MONTH_NAMES.set('sept', 9);

/**
 * A date as typed to "YYYY-MM-DD" or, when a time was typed too, "YYYY-MM-DDTHH:MM". Returns null
 * when it cannot be read. Takes "2026-03-09", "9 Mar 2026", "9 March", "Mar 9, 2026", "9/3/2026"
 * (or "3/9/2026" when `style` is mdy), "9.3.2026", "today", "tomorrow", "yesterday", each with an
 * optional time: "9 Mar 14:30", "9 Mar 2pm". A date without a year is in the year of `today`.
 * @param {string} text
 * @param {object} [opts]  style: dmy | mdy; today: the moment to take the year and "today" from
 */
export function parseDateText(text, { style = 'dmy', today = null } = {}) {
  let s = String(text ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;
  const direct = parseMoment(s.replace(/^(\d{4}-\d{2}-\d{2})[ t](\d{2}:\d{2})/, '$1T$2'));
  if (direct != null && /^\d{4}-\d{2}-\d{2}/.test(s)) return /\d{2}:\d{2}/.test(s) ? iso(direct) : isoDay(dayOf(direct));
  const ref = today != null ? today : 0;
  const refDay = dayOf(ref), refYear = ymd(refDay).y;
  // a time of day at the end
  let minutes = null;
  const tm = /(?:^|[ ,])(?:at )?(\d{1,2}(?::\d{2})?\s?(?:am|pm)|\d{1,2}:\d{2})$/.exec(s);
  if (tm) {
    minutes = parseClock(tm[1]);
    if (minutes == null) return null;
    s = s.slice(0, tm.index).trim().replace(/,$/, '').trim();
  }
  let day = null;
  const year = (t) => { if (t == null || t === '') return refYear; const n = Number(t); return t.length <= 2 ? 2000 + n : n; };
  const make = (y, m, d) => {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1900 && y <= 2200)) return null;
    const n = dayNumber(y, m, d), back = ymd(n);
    return back.m === m && back.d === d ? n : null;
  };
  let m;
  if (s === 'today' || s === 'now') day = refDay;
  else if (s === 'tomorrow') day = refDay + 1;
  else if (s === 'yesterday') day = refDay - 1;
  else if ((m = /^(?:[a-z]{3,9},? )?(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3,9})\.?,?(?: (\d{2}|\d{4}))?$/.exec(s)) && MONTH_NAMES.has(m[2])) day = make(year(m[3]), MONTH_NAMES.get(m[2]), Number(m[1]));
  else if ((m = /^(?:[a-z]{3,9},? )?([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,?(?: (\d{4}))?$/.exec(s)) && MONTH_NAMES.has(m[1])) day = make(year(m[3]), MONTH_NAMES.get(m[1]), Number(m[2]));
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(s))) {
    const a = Number(m[1]), b = Number(m[2]);
    // with dots it is always day first; with slashes the chosen style decides, unless only one reading is a date
    let d = a, mo = b;
    if (!s.includes('.') && (style === 'mdy' ? a <= 12 : a <= 12 && b > 12)) { d = b; mo = a; }
    day = make(year(m[3]), mo, d);
  }
  if (day == null) return null;
  return minutes == null ? isoDay(day) : iso(day * DAY + minutes);
}

const groups = (text) => text.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/** A number with thousands separated: 1,234.5 */
export function formatNumber(n, digits = 2, fixed = false) {
  if (n == null || !Number.isFinite(n)) return '';
  let text = Math.abs(n).toFixed(digits);
  if (!fixed && digits > 0) text = text.replace(/\.?0+$/, '');
  const [whole, part] = text.split('.');
  const zero = Number(text) === 0;
  return `${n < 0 && !zero ? '-' : ''}${groups(whole)}${part ? `.${part}` : ''}`;
}
/** Money: "$1,234.50", "-$20.00". */
export function formatMoney(n, currency = '$', digits = 2) {
  if (n == null || !Number.isFinite(n)) return '';
  const text = formatNumber(Math.abs(n), digits, true);
  const zero = Number(Math.abs(n).toFixed(digits)) === 0;
  return `${n < 0 && !zero ? '-' : ''}${currency}${text}`;
}
/** Money as typed ("1,200", "$1 200.50", "1.2k") to a number, or null. */
export function parseMoney(text) {
  let s = String(text ?? '').trim().toLowerCase().replace(/[^\d.,km-]/g, '');
  if (!s) return null;
  let mult = 1;
  if (s.endsWith('k')) { mult = 1e3; s = s.slice(0, -1); } else if (s.endsWith('m')) { mult = 1e6; s = s.slice(0, -1); }
  s = s.replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
  const n = Number(s);
  return s !== '' && Number.isFinite(n) ? n * mult : null;
}
/** A share as typed ("50", "50%", "0.5x" is not taken) to a number from 0 to 1 and above: 50 is 0.5. */
export function parsePercent(text) {
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*%?\s*$/.exec(String(text ?? ''));
  return m ? Number(m[1].replace(',', '.')) / 100 : null;
}
export const formatPercent = (share, digits = 0) => (share == null || !Number.isFinite(share) ? '' : `${formatNumber(share * 100, digits)}%`);
