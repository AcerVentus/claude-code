// The time axis of the charts: how many pixels a day takes at each zoom step, and the two rows of
// labels above the chart. Runs without a window, so the print layout and the tests use it too.
import { DAY, dayOf, ymd, dayNumber, weekday, weekStartOf, monthStartOf, addMonths } from './core/time.js';
import { MONTHS, MONTHS_LONG, DAYS } from './core/datefmt.js';

/** Zoom steps, from close up to far away. `top` and `bottom` name the rows of labels. */
export const ZOOMS = [
  { id: 'hours', dayPx: 720, top: 'dayLong', bottom: 'hour2', label: 'Hours' },
  { id: 'days', dayPx: 46, top: 'weekLong', bottom: 'dayNum', label: 'Days' },
  { id: 'days-small', dayPx: 24, top: 'weekLong', bottom: 'dayLetter', label: 'Days, small' },
  { id: 'weeks', dayPx: 10, top: 'monthLong', bottom: 'week', label: 'Weeks' },
  { id: 'weeks-small', dayPx: 5, top: 'monthLong', bottom: 'weekNum', label: 'Weeks, small' },
  { id: 'months', dayPx: 2.2, top: 'year', bottom: 'month', label: 'Months' },
  { id: 'quarters', dayPx: 0.8, top: 'year', bottom: 'quarter', label: 'Quarters' },
  { id: 'years', dayPx: 0.22, top: 'none', bottom: 'year', label: 'Years' },
];

/**
 * A time axis.
 * @param {number} from     the moment at the left edge
 * @param {number} dayPx    pixels a day takes
 */
export function makeScale(from, dayPx) {
  const t0 = dayOf(from) * DAY, k = dayPx / DAY;
  return { t0, dayPx, x: (t) => (t - t0) * k, t: (x) => t0 + x / k };
}

/** The zoom step at which the stretch from `from` to `to` just fits in `width` pixels. */
export function zoomToFit(from, to, width) {
  const days = Math.max(1, (to - from) / DAY);
  for (let z = 0; z < ZOOMS.length; z++) if (days * ZOOMS[z].dayPx <= width) return z;
  return ZOOMS.length - 1;
}

/**
 * The cells of one row of labels between two moments: [{ start, end, label }].
 * @param {string} kind       one of the row names in ZOOMS
 * @param {number} weekStart  0 Sunday, 1 Monday, 6 Saturday
 */
export function tier(kind, from, to, weekStart = 1) {
  const out = [];
  if (kind === 'none') return out;
  let day = dayOf(from);
  const push = (start, end, label) => out.push({ start, end, label });
  const guard = 5000;
  if (kind === 'hour2') {
    let t = Math.floor(from / 120) * 120;
    for (; t < to && out.length < guard; t += 120) push(t, t + 120, String(Math.floor((t - dayOf(t) * DAY) / 60)).padStart(2, '0'));
    return out;
  }
  if (kind === 'dayLong' || kind === 'dayNum' || kind === 'dayLetter') {
    for (; day * DAY < to && out.length < guard; day++) {
      const { m, d, y } = ymd(day), wd = weekday(day);
      push(day * DAY, (day + 1) * DAY, kind === 'dayLong' ? `${DAYS[wd]} ${d} ${MONTHS[m - 1]} ${y}` : kind === 'dayNum' ? `${DAYS[wd][0]} ${d}` : DAYS[wd][0]);
    }
    return out;
  }
  if (kind === 'weekLong' || kind === 'week' || kind === 'weekNum') {
    day = weekStartOf(day, weekStart);
    for (; day * DAY < to && out.length < guard; day += 7) {
      const { m, d, y } = ymd(day);
      push(day * DAY, (day + 7) * DAY, kind === 'weekLong' ? `${d} ${MONTHS[m - 1]} ${y}` : kind === 'week' ? `${d} ${MONTHS[m - 1]}` : String(d));
    }
    return out;
  }
  if (kind === 'monthLong' || kind === 'month') {
    day = monthStartOf(day);
    for (; day * DAY < to && out.length < guard;) {
      const next = addMonths(day, 1), { m, y } = ymd(day);
      push(day * DAY, next * DAY, kind === 'monthLong' ? `${MONTHS_LONG[m - 1]} ${y}` : MONTHS[m - 1]);
      day = next;
    }
    return out;
  }
  if (kind === 'quarter') {
    const { y, m } = ymd(day);
    day = dayNumber(y, m - ((m - 1) % 3), 1);
    for (; day * DAY < to && out.length < guard;) {
      const next = addMonths(day, 3), q = ymd(day);
      push(day * DAY, next * DAY, `Q${Math.floor((q.m - 1) / 3) + 1}`);
      day = next;
    }
    return out;
  }
  // years
  day = dayNumber(ymd(day).y, 1, 1);
  for (; day * DAY < to && out.length < guard;) {
    const y = ymd(day).y, next = dayNumber(y + 1, 1, 1);
    push(day * DAY, next * DAY, String(y));
    day = next;
  }
  return out;
}

/**
 * The stretches without working time between two moments, for shading: [[start, end]].
 * Whole days off are shaded from a zoom of weeks inwards; hours off only when hours are shown.
 * @param {object} cal    a calendar from the schedule (core/calendar.js)
 */
export function timeOff(cal, from, to, zoom) {
  const out = [];
  if (zoom.dayPx < 5) return out;
  const first = dayOf(from), last = dayOf(to);
  const byHour = zoom.dayPx >= 200;
  let open = null;
  const shut = (start, end) => { if (open && open[1] === start) open[1] = end; else { open = [start, end]; out.push(open); } };
  for (let day = first; day <= last && day - first < 4000; day++) {
    const hours = cal.hours(day), base = day * DAY;
    if (!hours.length) { shut(base, base + DAY); continue; }
    if (!byHour) continue;
    let at = 0;
    for (const [a, b] of hours) { if (a > at) shut(base + at, base + a); at = b; }
    if (at < DAY) shut(base + at, base + DAY);
  }
  return out;
}
