// The kinds of value a cell can hold, dates as day numbers, and reading what a person typed.

/** A spreadsheet error such as #DIV/0!. There is exactly one object per kind. */
export class FErr {
  constructor(code) { this.code = code; }
  toString() { return this.code; }
}
export const E = {
  NULL: new FErr('#NULL!'), DIV0: new FErr('#DIV/0!'), VALUE: new FErr('#VALUE!'), REF: new FErr('#REF!'),
  NAME: new FErr('#NAME?'), NUM: new FErr('#NUM!'), NA: new FErr('#N/A'), SPILL: new FErr('#SPILL!'),
  CALC: new FErr('#CALC!'), CIRC: new FErr('#CIRC!'),
};
const BY_CODE = new Map(Object.values(E).map((e) => [e.code, e]));
export const errFromCode = (code) => BY_CODE.get(String(code).toUpperCase()) || null;
export const isErr = (v) => v instanceof FErr;

/** A rectangular block of values (the result of a range, an array constant or an array function). */
export class FArr {
  constructor(rows, cols, data) { this.rows = rows; this.cols = cols; this.data = data || new Array(rows * cols).fill(null); }
  get(r, c) { return this.data[r * this.cols + c]; }
  set(r, c, v) { this.data[r * this.cols + c] = v; }
  static from2D(a) {
    const rows = a.length, cols = rows ? Math.max(...a.map((x) => x.length)) : 0;
    const out = new FArr(rows, cols);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.data[r * cols + c] = a[r][c] === undefined ? null : a[r][c];
    return out;
  }
  to2D() { const out = []; for (let r = 0; r < this.rows; r++) out.push(this.data.slice(r * this.cols, (r + 1) * this.cols)); return out; }
  map(fn) { return new FArr(this.rows, this.cols, this.data.map(fn)); }
  row(r) { return this.data.slice(r * this.cols, (r + 1) * this.cols); }
  col(c) { const out = []; for (let r = 0; r < this.rows; r++) out.push(this.data[r * this.cols + c]); return out; }
}

/** A reference to cells on a sheet, before the values are looked up. */
export class RefVal {
  constructor(sheet, r1, c1, r2, c2) { this.sheet = sheet; this.r1 = r1; this.c1 = c1; this.r2 = r2; this.c2 = c2; }
  get rows() { return this.r2 - this.r1 + 1; }
  get cols() { return this.c2 - this.c1 + 1; }
  get single() { return this.r1 === this.r2 && this.c1 === this.c2; }
}

// ---- dates -----------------------------------------------------------------------
// A date is the number of days since the end of 1899, as in Excel, including its
// famous mistake of counting a 29 February 1900 that never existed (day 60).
function daysFromCivil(y, m, d) { // days since 1970-01-01, any month number
  y += Math.floor((m - 1) / 12);
  m = ((m - 1) % 12 + 12) % 12 + 1;
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400), yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}
function civilFromDays(z) {
  z += 719468;
  const era = Math.floor(z / 146097), doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1, m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d };
}
const EPOCH = daysFromCivil(1899, 12, 30);
export const MAX_SERIAL = 2958465; // 31 December 9999

/** Year, month, day to a day number. Months and days outside their range roll over, as in DATE(). */
export function ymdToSerial(y, m, d) {
  const s = daysFromCivil(y, m, d) - EPOCH;
  return s < 61 ? s - 1 : s;
}
/** Day number to { y, m, d }. Day 60 is the 29 February 1900 that Excel believes in. */
export function serialToYmd(serial) {
  const s = Math.floor(serial);
  if (s === 60) return { y: 1900, m: 2, d: 29 };
  if (s === 0) return { y: 1900, m: 1, d: 0 };
  return civilFromDays((s < 60 ? s + 1 : s) + EPOCH);
}
/** Day of week, 0 = Sunday. Matches Excel, which is one day off before March 1900. */
export const serialWeekday = (serial) => ((Math.floor(serial) - 1) % 7 + 7) % 7;
/** Day number and fraction to { h, mi, s } with the seconds rounded to `digits` decimals. */
export function serialToHms(serial, digits = 0) {
  const p = 10 ** digits;
  let secs = Math.round((serial - Math.floor(serial)) * 86400 * p) / p;
  let dayCarry = 0;
  if (secs >= 86400) { secs -= 86400; dayCarry = 1; }
  const h = Math.floor(secs / 3600), mi = Math.floor((secs - h * 3600) / 60);
  return { h, mi, s: secs - h * 3600 - mi * 60, dayCarry };
}
export const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const daysInMonth = (y, m) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
export function todaySerial(now = new Date()) { return ymdToSerial(now.getFullYear(), now.getMonth() + 1, now.getDate()); }
export function nowSerial(now = new Date()) {
  return todaySerial(now) + (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds() + now.getMilliseconds() / 1000) / 86400;
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ---- reading typed text ---------------------------------------------------------------
/** Settings for reading typed dates. `dmy` true means 3/4/2025 is the 3rd of April. */
export const locale = { dmy: false };

const NUM = /^([+-])?\s*([$€£¥₹])?\s*([+-])?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d{1,3}))?\s*(%|[$€£¥₹])?$/;
const monthIndex = (name) => {
  const n = name.toLowerCase().replace(/\.$/, '');
  if (n.length < 3) return -1;
  return MONTHS.findIndex((m) => m.toLowerCase() === n || (n.length === 3 && m.toLowerCase().startsWith(n)) || (n === 'sept' && m === 'September'));
};
const fullYear = (y, len) => (len <= 2 ? (y < 30 ? 2000 + y : 1900 + y) : y);
const validYmd = (y, m, d) => y >= 1900 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);

function parseTime(t) {
  const m = /^(\d{1,4}):(\d{1,2})(?::(\d{1,2})(\.\d+)?)?\s*([AaPp])?\.?[Mm]?\.?$/.exec(t) || null;
  if (m) {
    let h = Number(m[1]);
    const mi = Number(m[2]), s = Number(m[3] || 0) + Number(m[4] || 0);
    if (mi > 59 || s >= 60) return null;
    if (m[5]) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (/p/i.test(m[5]) ? 12 : 0);
    }
    const hasSec = m[3] !== undefined;
    const fmt = m[5] ? (hasSec ? 'h:mm:ss AM/PM' : 'h:mm AM/PM') : h >= 24 ? (hasSec ? '[h]:mm:ss' : '[h]:mm') : (hasSec ? 'h:mm:ss' : 'h:mm');
    return { v: (h * 3600 + mi * 60 + s) / 86400, fmt };
  }
  const m2 = /^(\d{1,2})\s*([AaPp])\.?[Mm]\.?$/.exec(t);
  if (m2) {
    const h = Number(m2[1]);
    if (h < 1 || h > 12) return null;
    return { v: ((h % 12) + (/p/i.test(m2[2]) ? 12 : 0)) / 24, fmt: 'h:mm AM/PM' };
  }
  return null;
}

function parseDateOnly(t) {
  let m;
  // 2025-04-03, 2025/4/3
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t))) {
    const y = +m[1], mo = +m[2], d = +m[3];
    return validYmd(y, mo, d) ? { v: ymdToSerial(y, mo, d), fmt: 'yyyy-mm-dd' } : null;
  }
  // 4/3/2025 or 3/4/2025, also with - ; dots always mean day.month.year
  if ((m = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{2}|\d{4})$/.exec(t))) {
    const dmy = m[2] === '.' || locale.dmy;
    const a = +m[1], b = +m[3], y = fullYear(+m[4], m[4].length);
    const mo = dmy ? b : a, d = dmy ? a : b;
    if (!validYmd(y, mo, d)) return null;
    return { v: ymdToSerial(y, mo, d), fmt: m[2] === '.' ? 'dd.mm.yyyy' : dmy ? 'dd/mm/yyyy' : 'm/d/yyyy' };
  }
  // 4/3 (this year)
  if ((m = /^(\d{1,2})\/(\d{1,2})$/.exec(t))) {
    const a = +m[1], b = +m[2], y = new Date().getFullYear();
    const mo = locale.dmy ? b : a, d = locale.dmy ? a : b;
    return validYmd(y, mo, d) ? { v: ymdToSerial(y, mo, d), fmt: 'd-mmm' } : null;
  }
  // 3 Apr 2025, 3-Apr-25, 3 April
  if ((m = /^(\d{1,2})[-\s/]([A-Za-z]{3,9})\.?(?:[-\s/,]+(\d{2}|\d{4}))?$/.exec(t))) {
    const mo = monthIndex(m[2]) + 1;
    if (!mo) return null;
    const y = m[3] ? fullYear(+m[3], m[3].length) : new Date().getFullYear();
    return validYmd(y, mo, +m[1]) ? { v: ymdToSerial(y, mo, +m[1]), fmt: m[3] ? 'd-mmm-yy' : 'd-mmm' } : null;
  }
  // Apr 3, 2025 ; April 3
  if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:(?:,\s*|\s+)(\d{4}))?$/.exec(t))) {
    const mo = monthIndex(m[1]) + 1;
    if (!mo) return null;
    const y = m[3] ? +m[3] : new Date().getFullYear();
    return validYmd(y, mo, +m[2]) ? { v: ymdToSerial(y, mo, +m[2]), fmt: m[3] ? 'd-mmm-yy' : 'd-mmm' } : null;
  }
  // Apr 2025, April-2025
  if ((m = /^([A-Za-z]{3,9})\.?[-\s]+(\d{4})$/.exec(t))) {
    const mo = monthIndex(m[1]) + 1;
    return mo && validYmd(+m[2], mo, 1) ? { v: ymdToSerial(+m[2], mo, 1), fmt: 'mmm-yy' } : null;
  }
  return null;
}

/** A date, a time or both, as typed. Returns { v, fmt } or null. */
export function parseDateTime(text) {
  const t = text.trim();
  if (t.length < 3 || t.length > 40 || !/\d/.test(t)) return null;
  const time = parseTime(t);
  if (time) return time;
  const date = parseDateOnly(t);
  if (date) return date;
  const m = /^(.+?)[T\s]+(\d{1,2}:\d{1,2}(?::\d{1,2}(?:\.\d+)?)?(?:\s*[AaPp]\.?[Mm]?\.?)?)$/.exec(t);
  if (m) {
    const d = parseDateOnly(m[1].trim()), tm = parseTime(m[2]);
    if (d && tm && tm.v < 1) return { v: d.v + tm.v, fmt: `${d.fmt} ${tm.fmt}` };
  }
  return null;
}

/** A number as typed: 1,234.5  -7  50%  $12.50  1e6  (5). Returns { v, fmt } (fmt may be undefined) or null. */
export function parseNumber(text) {
  let t = text.trim();
  if (!t || t.length > 60) return null;
  let neg = false;
  if (/^\(.+\)$/.test(t)) { neg = true; t = t.slice(1, -1).trim(); }
  const m = NUM.exec(t);
  if (!m) return null;
  if ((m[1] && m[3]) || (neg && (m[1] || m[3]))) return null;
  if (m[2] && m[6] && m[6] !== '%') return null;
  const digits = m[4].replace(/,/g, '');
  let v = Number(digits + (m[5] ? `e${m[5]}` : ''));
  if (!Number.isFinite(v)) return null;
  if ((m[1] || m[3]) === '-') neg = !neg;
  if (neg) v = -v;
  const decimals = (digits.split('.')[1] || '').length;
  const currency = m[2] || (m[6] && m[6] !== '%' ? m[6] : '');
  let fmt;
  if (m[6] === '%') { v /= 100; fmt = decimals ? '0.00%' : '0%'; }
  else if (currency) fmt = currency === '$' ? '$#,##0.00' : `[$${currency}]#,##0.00`;
  else if (m[4].includes(',')) fmt = decimals ? '#,##0.00' : '#,##0';
  else if (m[5] !== undefined) fmt = '0.00E+00';
  return { v, fmt };
}

/**
 * What a person typed into a cell, turned into a value.
 * Returns { f } for a formula, or { v, fmt } where fmt is a number format to apply when the cell has none.
 */
export function parseInput(text) {
  if (text == null || text === '') return { v: null };
  if (text[0] === "'") return { v: text.slice(1), quoted: true };
  if (text[0] === '=' && text.length > 1) return { f: text.slice(1) };
  const t = text.trim();
  if (/^true$/i.test(t)) return { v: true };
  if (/^false$/i.test(t)) return { v: false };
  const n = parseNumber(t);
  if (n) return n;
  const d = parseDateTime(t);
  if (d) return d;
  const e = errFromCode(t);
  if (e && e !== E.CIRC) return { v: e };
  return { v: text };
}

/** Text to a number the way formulas do it ("12" + 1, DATEVALUE and so on). Returns a number or null. */
export function textToNumber(s) {
  const t = String(s).trim();
  if (t === '') return null;
  const n = parseNumber(t);
  if (n) return n.v;
  const d = parseDateTime(t);
  return d ? d.v : null;
}
