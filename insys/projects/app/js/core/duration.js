// Lengths of time as people type them: "5d", "2 weeks", "4h", "3ed" (elapsed days, round the clock),
// "5d?" (an estimate). Inside the app a length is whole minutes of working time, or of clock time
// when it is elapsed. How many minutes make a day, a week and a month is the project's choice.

export const UNITS = ['m', 'h', 'd', 'w', 'mo'];
const NAMES = {
  m: 'm', min: 'm', mins: 'm', minute: 'm', minutes: 'm',
  h: 'h', hr: 'h', hrs: 'h', hour: 'h', hours: 'h',
  d: 'd', dy: 'd', day: 'd', days: 'd',
  w: 'w', wk: 'w', wks: 'w', week: 'w', weeks: 'w',
  mo: 'mo', mon: 'mo', mons: 'mo', month: 'mo', months: 'mo',
};
const LONG = { m: ['min', 'mins'], h: ['hr', 'hrs'], d: ['day', 'days'], w: ['wk', 'wks'], mo: ['mon', 'mons'] };

/** Minutes in one unit. Elapsed units are clock time: a day is 24 hours, a week 7 days, a month 30 days. */
export function unitMinutes(unit, settings, elapsed = false) {
  if (elapsed) return { m: 1, h: 60, d: 1440, w: 10080, mo: 43200 }[unit];
  const day = settings.minutesPerDay;
  return { m: 1, h: 60, d: day, w: settings.minutesPerWeek, mo: day * settings.daysPerMonth }[unit];
}

/**
 * Text to a length. Returns { minutes, unit, elapsed, estimated } or null when it cannot be read.
 * A bare number is in `fallback` units (days unless said otherwise).
 */
export function parseDuration(text, settings, fallback = 'd') {
  const m = /^\s*([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))\s*(e?)\s*([a-z]*)\s*(\?)?\s*$/i.exec(String(text ?? ''));
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  let elapsed = !!m[2], word = m[3].toLowerCase();
  // "e" may also be the start of nothing: "5e" is not a unit
  if (elapsed && !word) return null;
  if (!elapsed && word.length > 1 && word[0] === 'e' && NAMES[word.slice(1)]) { elapsed = true; word = word.slice(1); }
  const unit = word ? NAMES[word] : fallback;
  if (!unit) return null;
  return { minutes: Math.round(n * unitMinutes(unit, settings, elapsed)), unit, elapsed, estimated: !!m[4] };
}

const trim = (n) => { const s = (Math.round(n * 100) / 100).toFixed(2).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };

/** A length as "5 days", "1.5 wks", "3 edays", "2 days?". */
export function formatDuration(minutes, unit, settings, { elapsed = false, estimated = false, short = false } = {}) {
  if (minutes == null) return '';
  const u = UNITS.includes(unit) ? unit : 'd';
  const n = minutes / unitMinutes(u, settings, elapsed);
  const text = trim(n);
  const word = short ? u : LONG[u][text === '1' ? 0 : 1];
  return `${text}${short ? '' : ' '}${elapsed ? 'e' : ''}${word}${estimated ? '?' : ''}`;
}

/** Work is always shown in hours: "40 hrs". */
export const formatWork = (minutes) => (minutes == null ? '' : `${trim(minutes / 60)} ${Math.abs(minutes - 60) < 0.5 ? 'hr' : 'hrs'}`);
/** "40h", "40", "5d" to minutes of work. A bare number is hours. */
export function parseWork(text, settings) {
  const d = parseDuration(text, settings, 'h');
  return d && !d.elapsed && d.minutes >= 0 ? d.minutes : null;
}

// ---- links between tasks, as typed in the Predecessors column -------------------------
export const LINK_TYPES = ['FS', 'SS', 'FF', 'SF'];

/**
 * "3" or "3FS+2d" or "5SS-1d" or "7FF+50%" to { row, type, lag, lagUnit, lagElapsed, lagPercent }.
 * `row` is the number in the ID column. Returns null when it cannot be read.
 */
export function parseLink(text, settings) {
  const m = /^\s*(\d+)\s*(FS|SS|FF|SF)?\s*(?:([+-])\s*([^+-]+))?\s*$/i.exec(String(text ?? ''));
  if (!m) return null;
  const link = { row: Number(m[1]), type: (m[2] || 'FS').toUpperCase(), lag: 0, lagUnit: 'd', lagElapsed: false, lagPercent: null };
  if (m[3]) {
    const sign = m[3] === '-' ? -1 : 1, body = m[4].trim();
    const pct = /^(\d+(?:[.,]\d+)?)\s*%$/.exec(body);
    if (pct) link.lagPercent = sign * Number(pct[1].replace(',', '.'));
    else {
      const d = parseDuration(body, settings);
      if (!d) return null;
      link.lag = sign * d.minutes; link.lagUnit = d.unit; link.lagElapsed = d.elapsed;
    }
  }
  return link;
}
/** "3, 5SS+1d; 7" to a list of links, or null when any part cannot be read. */
export function parseLinks(text, settings) {
  const out = [];
  for (const part of String(text ?? '').split(/[,;]+/)) {
    if (!part.trim()) continue;
    const l = parseLink(part, settings);
    if (!l) return null;
    out.push(l);
  }
  return out;
}
/** A link as it is typed: "3", "3SS", "3FS+2 days", "3FF-50%". */
export function formatLink(row, link, settings) {
  let lag = '';
  if (link.lagPercent != null && link.lagPercent !== 0) lag = `${link.lagPercent > 0 ? '+' : '-'}${trim(Math.abs(link.lagPercent))}%`;
  else if (link.lag) lag = `${link.lag > 0 ? '+' : '-'}${formatDuration(Math.abs(link.lag), link.lagUnit || 'd', settings, { elapsed: !!link.lagElapsed })}`;
  return `${row}${link.type === 'FS' && !lag ? '' : link.type}${lag}`;
}

// ---- money rates ("50/h", "400/d", "90000/y") ------------------------------------------
/** A rate as typed to money per hour, or null. A bare number is per hour. */
export function parseRate(text, settings) {
  const m = /^\s*[^\d.,-]*\s*(\d+(?:[.,]\d+)?)\s*(?:\/\s*([a-z]+))?\s*$/i.exec(String(text ?? '').replace(/(\d),(\d{3})(?!\d)/g, '$1$2'));
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  const word = (m[2] || 'h').toLowerCase();
  if (word === 'y' || word === 'yr' || word === 'year') return n / ((settings.minutesPerWeek * 52) / 60);
  const unit = NAMES[word];
  if (!unit) return null;
  return n / (unitMinutes(unit, settings) / 60);
}
