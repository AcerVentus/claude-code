// Functions: dates and times.
import { S, R, num, int, str, bool, first, arr } from './eval.js';
import { E, FErr, ymdToSerial, serialToYmd, serialWeekday, serialToHms, daysInMonth, isLeap, todaySerial, nowSerial, parseDateTime, MAX_SERIAL } from './values.js';

const day = (x) => { const n = Math.floor(num(x)); if (n < 0 || n > MAX_SERIAL) throw E.NUM; return n; };
const dateOut = (n) => { if (n < 0 || n > MAX_SERIAL) throw E.NUM; return n; };

S('TODAY', 0, 0, () => todaySerial());
S('NOW', 0, 0, () => nowSerial());
S('DATE', 3, 3, ([y, m, d]) => {
  y = int(y); m = int(m); d = int(d);
  if (y < 0 || y > 9999) throw E.NUM;
  if (y < 1900) y += 1900;
  return dateOut(ymdToSerial(y, m, d));
});
S('YEAR', 1, 1, ([x]) => serialToYmd(day(x)).y);
S('MONTH', 1, 1, ([x]) => serialToYmd(day(x)).m);
S('DAY', 1, 1, ([x]) => serialToYmd(day(x)).d);
const hms = (x) => { const n = num(x); if (n < 0) throw E.NUM; return serialToHms(n); };
S('HOUR', 1, 1, ([x]) => hms(x).h);
S('MINUTE', 1, 1, ([x]) => hms(x).mi);
S('SECOND', 1, 1, ([x]) => Math.round(hms(x).s));
S('TIME', 3, 3, ([h, m, s]) => {
  const secs = int(h) * 3600 + int(m) * 60 + int(s);
  if (secs < 0) throw E.NUM;
  return (secs % 86400) / 86400;
});
S('DATEVALUE', 1, 1, ([t]) => { const d = parseDateTime(str(t)); if (!d) throw E.VALUE; return Math.floor(d.v); });
S('TIMEVALUE', 1, 1, ([t]) => { const d = parseDateTime(str(t)); if (!d) throw E.VALUE; return d.v - Math.floor(d.v); });
S('WEEKDAY', 1, 2, ([x, type]) => {
  const wd = serialWeekday(day(x)); // 0 = Sunday
  type = type === undefined ? 1 : int(type);
  if (type === 1 || type === 17) return wd + 1;
  if (type === 2 || type === 11) return ((wd + 6) % 7) + 1;
  if (type === 3) return (wd + 6) % 7;
  if (type >= 12 && type <= 16) return ((wd - (type - 10) + 7) % 7) + 1; // 12: week starts Tuesday, ...
  throw E.NUM;
});
function isoWeek(serial) {
  const wd = (serialWeekday(serial) + 6) % 7; // 0 = Monday
  const thursday = serial - wd + 3;
  const { y } = serialToYmd(thursday);
  return Math.floor((thursday - ymdToSerial(y, 1, 1)) / 7) + 1;
}
S('ISOWEEKNUM', 1, 1, ([x]) => isoWeek(day(x)));
S('WEEKNUM', 1, 2, ([x, type]) => {
  const s = day(x);
  type = type === undefined ? 1 : int(type);
  if (type === 21) return isoWeek(s);
  const start = type === 1 || type === 17 ? 0 : type === 2 || type === 11 ? 1 : type >= 12 && type <= 16 ? type - 10 : -1; // first day of the week, 0 = Sunday
  if (start < 0) throw E.NUM;
  const jan1 = ymdToSerial(serialToYmd(s).y, 1, 1);
  const offset = (serialWeekday(jan1) - start + 7) % 7;
  return Math.floor((s - jan1 + offset) / 7) + 1;
});
function addMonths(serial, months, endOfMonth) {
  const { y, m, d } = serialToYmd(serial);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12), nm = (total % 12 + 12) % 12 + 1;
  const dim = daysInMonth(ny, nm);
  return dateOut(ymdToSerial(ny, nm, endOfMonth ? dim : Math.min(d, dim)));
}
S('EDATE', 2, 2, ([x, m]) => addMonths(day(x), int(m), false));
S('EOMONTH', 2, 2, ([x, m]) => addMonths(day(x), int(m), true));
S('DAYS', 2, 2, ([end, start]) => Math.floor(num(end)) - Math.floor(num(start)));
function days360(s, e, european) {
  let { y: y1, m: m1, d: d1 } = serialToYmd(s), { y: y2, m: m2, d: d2 } = serialToYmd(e);
  if (european) { d1 = Math.min(d1, 30); d2 = Math.min(d2, 30); } else {
    if (d1 === daysInMonth(y1, m1)) d1 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
  }
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1);
}
S('DAYS360', 2, 3, ([s, e, method]) => days360(day(s), day(e), method !== undefined && bool(method)));
S('DATEDIF', 3, 3, ([s, e, unit]) => {
  s = day(s); e = day(e);
  if (s > e) throw E.NUM;
  const a = serialToYmd(s), b = serialToYmd(e);
  const months = (b.y - a.y) * 12 + (b.m - a.m) - (b.d < a.d ? 1 : 0);
  switch (str(unit).toUpperCase()) {
    case 'Y': return Math.floor(months / 12);
    case 'M': return months;
    case 'D': return e - s;
    case 'YM': return months % 12;
    case 'MD': {
      if (b.d >= a.d) return b.d - a.d;
      const pm = b.m === 1 ? 12 : b.m - 1, py = b.m === 1 ? b.y - 1 : b.y;
      return daysInMonth(py, pm) - a.d + b.d;
    }
    case 'YD': {
      let y = b.y;
      if (a.m > b.m || (a.m === b.m && a.d > b.d)) y -= 1;
      return e - ymdToSerial(y, a.m, Math.min(a.d, daysInMonth(y, a.m)));
    }
    default: throw E.NUM;
  }
});
S('YEARFRAC', 2, 3, ([s, e, basis]) => {
  s = day(s); e = day(e);
  basis = basis === undefined ? 0 : int(basis);
  if (basis < 0 || basis > 4) throw E.NUM;
  if (s > e) [s, e] = [e, s];
  if (s === e) return 0;
  if (basis === 0 || basis === 4) {
    if (basis === 4) return days360(s, e, true) / 360;
    let { y: y1, m: m1, d: d1 } = serialToYmd(s), { y: y2, m: m2, d: d2 } = serialToYmd(e);
    const lastFeb = (y, m, d) => m === 2 && d === daysInMonth(y, 2);
    if (lastFeb(y1, m1, d1) && lastFeb(y2, m2, d2)) d2 = 30;
    if (lastFeb(y1, m1, d1)) d1 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
    if (d1 === 31) d1 = 30;
    return ((y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1)) / 360;
  }
  if (basis === 2) return (e - s) / 360;
  if (basis === 3) return (e - s) / 365;
  const a = serialToYmd(s), b = serialToYmd(e);
  const withinYear = b.y === a.y || (b.y === a.y + 1 && (b.m < a.m || (b.m === a.m && b.d <= a.d)));
  let denom;
  if (withinYear) {
    if (a.y === b.y) denom = isLeap(a.y) ? 366 : 365;
    else {
      const feb29 = (y) => isLeap(y) && ymdToSerial(y, 2, 29);
      const f1 = feb29(a.y), f2 = feb29(b.y);
      denom = (f1 && s <= f1) || (f2 && e >= f2) ? 366 : 365;
    }
  } else {
    let total = 0;
    for (let y = a.y; y <= b.y; y++) total += isLeap(y) ? 366 : 365;
    denom = total / (b.y - a.y + 1);
  }
  return (e - s) / denom;
});

// ---- working days -----------------------------------------------------------------------------------
function weekendMask(w) { // which weekdays are days off, index 0 = Sunday
  const mask = [false, false, false, false, false, false, false];
  if (w === undefined || w === null) { mask[0] = mask[6] = true; return mask; }
  w = first(w);
  if (typeof w === 'string') {
    if (!/^[01]{7}$/.test(w) || w === '1111111') throw E.VALUE;
    for (let i = 0; i < 7; i++) if (w[i] === '1') mask[(i + 1) % 7] = true; // the text starts on Monday
    return mask;
  }
  const n = int(w);
  if (n >= 1 && n <= 7) { const a = (n + 5) % 7; mask[a] = mask[(a + 1) % 7] = true; return mask; } // 1: Saturday and Sunday
  if (n >= 11 && n <= 17) { mask[(n - 11) % 7] = true; return mask; } // 11: Sunday only
  throw E.NUM;
}
function holidaySet(h) {
  const set = new Set();
  if (h === undefined || h === null) return set;
  for (const v of arr(h).data) { if (v instanceof FErr) throw v; if (v !== null) set.add(Math.floor(num(v))); }
  return set;
}
function networkDays(s, e, mask, hol) {
  const sign = s <= e ? 1 : -1;
  if (sign < 0) [s, e] = [e, s];
  let n = 0;
  const offPerWeek = mask.filter(Boolean).length, weeks = Math.floor((e - s + 1) / 7);
  n += weeks * (7 - offPerWeek);
  for (let d = s + weeks * 7; d <= e; d++) if (!mask[serialWeekday(d)]) n++;
  for (const h of hol) if (h >= s && h <= e && !mask[serialWeekday(h)]) n--;
  return sign * n;
}
function workday(s, n, mask, hol) {
  if (mask.every(Boolean)) throw E.VALUE;
  const step = n < 0 ? -1 : 1;
  let d = s, left = Math.abs(n);
  while (left > 0) { d += step; if (d < 0 || d > MAX_SERIAL) throw E.NUM; if (!mask[serialWeekday(d)] && !hol.has(d)) left--; }
  return d;
}
R('NETWORKDAYS', 2, 3, ([s, e, h]) => networkDays(day(first(s)), day(first(e)), weekendMask(), holidaySet(h)));
R('NETWORKDAYS.INTL', 2, 4, ([s, e, w, h]) => networkDays(day(first(s)), day(first(e)), weekendMask(w), holidaySet(h)));
R('WORKDAY', 2, 3, ([s, n, h]) => workday(day(first(s)), int(first(n)), weekendMask(), holidaySet(h)));
R('WORKDAY.INTL', 2, 4, ([s, n, w, h]) => workday(day(first(s)), int(first(n)), weekendMask(w), holidaySet(h)));
