// Exact time. Every position on the timeline is a whole number of frames against the project's
// frame rate, which is a fraction (30/1, 24000/1001). Seconds and sound samples are worked out
// from frames at the last moment, so nothing drifts however long the film is.

export const SAMPLE_RATE = 48000;

/** The frame rates a project can have. */
export const RATES = [
  { num: 24000, den: 1001, label: '23.976' },
  { num: 24, den: 1, label: '24' },
  { num: 25, den: 1, label: '25' },
  { num: 30000, den: 1001, label: '29.97' },
  { num: 30, den: 1, label: '30' },
  { num: 50, den: 1, label: '50' },
  { num: 60000, den: 1001, label: '59.94' },
  { num: 60, den: 1, label: '60' },
];

export const fpsOf = (rate) => rate.num / rate.den;
export const sameRate = (a, b) => a.num * b.den === b.num * a.den;
export const rateLabel = (rate) => (RATES.find((r) => sameRate(r, rate)) || { label: String(Math.round(fpsOf(rate) * 1000) / 1000) }).label;

/** The frame rate from the list that is nearest to a measured number such as 29.97003. */
export function nearestRate(fps) {
  let best = RATES[4], gap = Infinity;
  for (const r of RATES) { const g = Math.abs(fpsOf(r) - fps); if (g < gap) { gap = g; best = r; } }
  return { num: best.num, den: best.den };
}

/** Seconds from the start for a frame (may be a fraction of a frame). */
export const framesToSeconds = (frames, rate) => (frames * rate.den) / rate.num;
/** The frame that is showing at this many seconds. */
export const secondsToFrame = (seconds, rate) => Math.floor((seconds * rate.num) / rate.den + 1e-7);
/** How many whole frames fit in this many seconds. */
export const secondsToFrameCount = (seconds, rate) => Math.max(0, Math.floor((seconds * rate.num) / rate.den + 1e-7));
/** The nearest frame to this many seconds. */
export const secondsToNearestFrame = (seconds, rate) => Math.round((seconds * rate.num) / rate.den);
/** The sound sample at which a frame starts. Whole frames give exact products, so only the last division rounds. */
export const frameToSample = (frame, rate, sampleRate = SAMPLE_RATE) => Math.round((frame * rate.den * sampleRate) / rate.num);
/** Microseconds for a frame, as the encoder wants them. */
export const frameToMicros = (frame, rate) => Math.round((frame * rate.den * 1e6) / rate.num);

/** Keep source positions to a hundredth of a frame: speeds are whole per cent, so nothing finer can arise. */
export const round2 = (x) => Math.round(x * 100) / 100;

const isDropRate = (rate) => rate.den === 1001 && (rate.num === 30000 || rate.num === 60000);
const two = (n) => String(n).padStart(2, '0');

/**
 * A frame as a timecode, hours:minutes:seconds:frames. Rates of 29.97 and 59.94 use drop-frame
 * counting (written with a semicolon), which keeps the timecode in step with the clock.
 */
export function timecode(frame, rate) {
  const neg = frame < 0;
  let f = Math.abs(Math.round(frame));
  const base = Math.round(fpsOf(rate));
  const drop = isDropRate(rate);
  if (drop) {
    const skip = base / 15;                       // 2 at 29.97, 4 at 59.94
    const per10 = base * 600 - 9 * skip;          // frames in ten minutes
    const per1 = base * 60 - skip;                // frames in a minute that drops
    const tens = Math.floor(f / per10), rest = f % per10;
    f += skip * 9 * tens + (rest > skip ? skip * Math.floor((rest - skip) / per1) : 0);
  }
  const ff = f % base, s = Math.floor(f / base);
  return `${neg ? '-' : ''}${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}${drop ? ';' : ':'}${two(ff)}`;
}

/** Read a timecode typed by a person ("1:02:03:04", "90" for frames, "12.5s" for seconds). Returns a frame, or null. */
export function parseTimecode(text, rate) {
  const t = String(text).trim();
  if (!t) return null;
  if (/^\d+(\.\d+)?s$/i.test(t)) return secondsToNearestFrame(parseFloat(t), rate);
  if (/^\d+$/.test(t)) return parseInt(t, 10);
  const parts = t.split(/[:;]/).map((x) => x.trim());
  if (parts.length < 2 || parts.length > 4 || parts.some((x) => !/^\d+$/.test(x))) return null;
  while (parts.length < 4) parts.unshift('0');
  const [h, m, s, ff] = parts.map(Number);
  const base = Math.round(fpsOf(rate));
  if (m > 59 || s > 59 || ff >= base) return null;
  let frame = ((h * 60 + m) * 60 + s) * base + ff;
  if (isDropRate(rate)) {
    const skip = base / 15, minutes = h * 60 + m;
    if (s === 0 && ff < skip && minutes % 10 !== 0) return null; // a timecode that drop-frame counting skips
    frame -= skip * (minutes - Math.floor(minutes / 10));
  }
  return frame;
}

/** A length of time for people: "1:02:03" or "2:03", with tenths when short. */
export function clock(seconds) {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = s - h * 3600 - m * 60;
  if (h) return `${h}:${two(m)}:${two(Math.floor(r))}`;
  if (s < 60) return `${m}:${String(Math.floor(r)).padStart(2, '0')}.${Math.floor((r % 1) * 10)}`;
  return `${m}:${two(Math.floor(r))}`;
}
