// Shared set-up for the engine tests: small projects built by hand, projects made up at random
// (always the same ones for the same seed), and the bridge to MPXJ.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newProject, newTask, newLink, newResource, newAssignment, newCalendar } from '../app/js/core/model.js';
import { schedule, findCycle } from '../app/js/core/schedule.js';
import { figures } from '../app/js/core/cost.js';
import { parseMoment, iso, DAY } from '../app/js/core/time.js';
import { outline } from '../app/js/core/outline.js';
import { Calendar } from '../app/js/core/calendar.js';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const START = '2026-03-09T08:00'; // a Monday
export const D = 480, H = 60, W = 2400;
export const at = (text) => parseMoment(text);

/** An empty project that starts on Monday 9 March 2026 at 08:00. */
export const blank = (start = START) => newProject({ name: 'Test', start: parseMoment(start) });

/**
 * A project from a short description:
 *   plan([{ n: 'A', d: 3 }, { n: 'B', d: 2, after: 'A' }, { n: 'C', d: 1, after: ['A', { n: 'B', type: 'SS', lag: D }] }])
 * `d` is days (or give `duration` in minutes); `level` indents; any other task field may be given as it is stored.
 */
export function plan(rows, { start = START, setup } = {}) {
  const doc = blank(start);
  const byName = new Map();
  for (const row of rows) {
    const { n, d, after, ...rest } = row;
    const t = newTask({ name: n, duration: rest.duration ?? Math.round((d ?? 1) * D), ...rest });
    doc.tasks.push(t); byName.set(n, t);
  }
  for (const row of rows) {
    for (const a of [].concat(row.after || [])) {
      const spec = typeof a === 'string' ? { n: a } : a;
      doc.links.push(newLink({ from: byName.get(spec.n).id, to: byName.get(row.n).id, type: spec.type, lag: spec.lag, lagUnit: spec.lagUnit, lagElapsed: spec.lagElapsed, lagPercent: spec.lagPercent }));
    }
  }
  if (setup) setup(doc, byName);
  return { doc, t: (name) => byName.get(name), id: (name) => byName.get(name).id };
}
/** The schedule of a project as plain text dates by task name. */
export function dates(doc, opts) {
  const s = schedule(doc, opts);
  const out = {};
  for (const t of doc.tasks) { const r = s.tasks.get(t.id); out[t.name] = { start: iso(r.start), finish: iso(r.finish), es: iso(r.es), ef: iso(r.ef), ls: iso(r.ls), lf: iso(r.lf), slack: r.totalSlack, free: r.freeSlack, critical: r.critical, duration: r.duration }; }
  return out;
}

// ---- projects made up at random --------------------------------------------------------
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  next.pick = (list) => list[Math.floor(next() * list.length)];
  next.chance = (p) => next() < p;
  return next;
}

/**
 * A made-up project. Every feature can be switched off, to find which one a difference comes from.
 * @param {number} seed
 * @param {object} [f]  { size, outline, types, lags, leads, elapsedLags, percentLags, constraints, hard, alap, deadlines,
 *                        calendars (false, or 'day' for shifts clear of midnight), projectCalendar ('night' or '24h'), holidays, hours, milestones, summaryLinks, elapsed, midday, resources, resourceCalendars, progress }
 */
export function randomProject(seed, f = {}) {
  const r = rng(seed);
  const on = (name, p) => f[name] !== false && r.chance(p);
  const doc = blank(f.midday !== false && r.chance(0.2) ? '2026-03-11T10:30' : START);
  const std = doc.calendars[0], allDay = doc.calendars[1], night = doc.calendars[2];
  // calendars: 'day' gives tasks shifts that stay clear of midnight (MPXJ's calendar sums go wrong at midnight)
  let early = null, late = null;
  if (f.calendars === 'day') {
    early = newCalendar({ name: 'Early shift', week: [[], [[360, 840]], [[360, 840]], [[360, 840]], [[360, 840]], [[360, 840]], [[360, 840]]] });
    late = newCalendar({ name: 'Late shift', week: [[], [[840, 1080], [1110, 1320]], [[840, 1080], [1110, 1320]], [[840, 1080], [1110, 1320]], [[840, 1080], [1110, 1320]], [[840, 1080], [1110, 1320]], []] });
    doc.calendars.push(early, late);
  }
  if (f.projectCalendar === 'night') doc.settings.calendar = night.id;
  if (f.projectCalendar === '24h') doc.settings.calendar = allDay.id;
  if (f.holidays !== false) {
    const first = Math.floor(parseMoment(doc.settings.start) / DAY);
    const day = (n) => iso(n * DAY).slice(0, 10);
    let from = first;
    for (let k = 0; k < r.int(0, 4); k++) {
      // a few days off, never overlapping, and now and then a Saturday that is worked
      from += r.int(2, 20);
      const len = r.int(1, 3);
      if (r.chance(0.8)) { std.exceptions.push({ name: `Holiday ${k + 1}`, from: day(from), to: day(from + len - 1), hours: [] }); from += len; }
      else { const sat = from + ((6 - ((from + 4) % 7) + 7) % 7); std.exceptions.push({ name: 'Working Saturday', from: day(sat), to: day(sat), hours: [[480, 720]] }); from = sat + 1; }
    }
  }
  const n = f.size || r.int(6, 36);
  let level = 0;
  for (let i = 0; i < n; i++) {
    if (f.outline !== false && i > 0) { const step = r.pick([-2, -1, 0, 0, 0, 0, 1, 1]); level = Math.max(0, Math.min(level + step, doc.tasks[i - 1].level + 1, 4)); } else level = 0;
    let duration = r.int(1, 10) * D, unit = 'd', elapsed = false;
    if (on('hours', 0.2)) { duration = r.int(1, 30) * H; unit = 'h'; }
    else if (r.chance(0.08)) { duration = r.int(1, 3) * W; unit = 'w'; }
    if (on('milestones', 0.1)) duration = 0;
    if (f.elapsed === true && r.chance(0.1)) { duration = r.int(1, 5) * DAY; unit = 'd'; elapsed = true; }
    const t = newTask({ name: `T${i + 1}`, level, duration, unit, elapsed });
    if (on('calendars', 0.1)) t.calendar = r.pick(f.calendars === 'day' ? [early.id, late.id] : [allDay.id, night.id]);
    if (r.chance(0.3)) t.priority = r.int(1, 9) * 100;
    doc.tasks.push(t);
  }
  let o = outline(doc.tasks);
  const startDay = Math.floor(parseMoment(doc.settings.start) / DAY);
  const stdCal = new Calendar(std);
  const workDate = (clock) => { // a working day within the first eight weeks, at the given time
    for (;;) { const day = startDay + r.int(0, 56); const wd = (day + 4) % 7; if (wd !== 0 && wd !== 6 && stdCal.minutesOn(day) === 480) return iso(day * DAY + clock); }
  };
  for (let j = 1; j < n; j++) {
    const want = r.pick([0, 1, 1, 1, 2, 2, 3]);
    for (let k = 0; k < want; k++) {
      const i = r.int(0, j - 1);
      if (i === j) continue;
      const summary = o.summary[i] || o.summary[j];
      if (summary && (f.summaryLinks === false || !r.chance(0.5))) continue;
      const inside = (a, b) => b > a && b < o.end[a];
      if (inside(i, j) || inside(j, i)) continue;
      if (doc.links.some((l) => l.from === doc.tasks[i].id && l.to === doc.tasks[j].id)) continue;
      let type = f.types === false ? 'FS' : r.pick(['FS', 'FS', 'FS', 'FS', 'FS', 'FS', 'SS', 'SS', 'FF', 'FF', 'SF']);
      // Project does not take a finish link to a summary task
      if (o.summary[j] && (type === 'FF' || type === 'SF')) type = 'FS';
      const link = newLink({ from: doc.tasks[i].id, to: doc.tasks[j].id, type });
      if (on('lags', 0.3)) {
        const roll = r();
        if (roll < 0.55) { link.lag = r.int(1, 4) * D; }
        else if (roll < 0.7) { link.lag = r.int(1, 12) * H; link.lagUnit = 'h'; }
        else if (roll < 0.8 && f.elapsedLags !== false) { link.lag = r.int(1, 4) * DAY; link.lagElapsed = true; }
        else if (roll < 0.9 && f.percentLags !== false && !o.summary[i] && doc.tasks[i].duration > 0) { link.lagPercent = r.pick([25, 50, 100]); }
        else if (f.leads !== false && (type === 'FS' || type === 'FF') && !o.summary[i] && doc.tasks[i].duration >= D && !doc.tasks[i].elapsed) {
          // a lead no longer than the task before it, so that nothing is pulled to before the project's start
          link.lag = -Math.min(doc.tasks[i].duration, r.int(1, 2) * D);
        }
      }
      if (findCycle(doc, [link])) continue;
      doc.links.push(link);
    }
  }
  for (let i = 0; i < n; i++) {
    const t = doc.tasks[i];
    if (o.summary[i]) continue;
    // (a task with its own calendar gets no dated constraint: the times of day would not fit its shifts)
    if (!t.calendar && on('constraints', 0.15)) {
      const kinds = ['snet', 'snet', 'fnet'];
      if (f.hard !== false) kinds.push('snlt', 'fnlt', 'mso', 'mfo');
      if (f.alap !== false) kinds.push('alap');
      t.constraint = r.pick(kinds);
      if (t.constraint !== 'alap') t.constraintDate = workDate(t.constraint[0] === 's' || t.constraint === 'mso' ? 480 : 1020);
      if (t.constraint === 'mso') t.constraintDate = workDate(480);
      if (t.constraint === 'mfo') t.constraintDate = workDate(1020);
    }
    if (!t.calendar && on('deadlines', 0.1)) t.deadline = workDate(1020);
  }
  if (f.resources === true) {
    const people = [];
    for (let k = 0; k < r.int(2, 5); k++) {
      const res = newResource({ name: `R${k + 1}`, rate: r.int(20, 120), max: r.pick([1, 1, 1, 2]) });
      if (f.resourceCalendars === true && r.chance(0.5)) {
        const own = newCalendar({ name: `R${k + 1} days`, base: std.id });
        const from = startDay + r.int(3, 40);
        own.exceptions.push({ name: 'Leave', from: iso(from * DAY).slice(0, 10), to: iso((from + r.int(0, 4)) * DAY).slice(0, 10), hours: [] });
        if (r.chance(0.3)) own.week[5] = []; // no Fridays
        doc.calendars.push(own); res.calendar = own.id;
      }
      doc.resources.push(res); people.push(res);
    }
    for (let i = 0; i < n; i++) {
      const t = doc.tasks[i];
      if (o.summary[i] || t.duration === 0 || t.elapsed || !r.chance(0.6)) continue;
      const count = r.pick([1, 1, 1, 2]);
      const chosen = new Set();
      for (let k = 0; k < count; k++) chosen.add(r.pick(people));
      for (const res of chosen) { const units = r.pick([1, 1, 1, 0.5]); doc.assignments.push(newAssignment({ task: t.id, resource: res.id, units, work: Math.round(t.duration * units) })); }
    }
  }
  o = outline(doc.tasks);
  return doc;
}

// ---- MPXJ --------------------------------------------------------------------------------
const python = process.env.PYTHON || 'python3';
const script = path.join(here, 'check_schedule.py');
let mpxjState = null;
/** False (with the reason) when MPXJ cannot be used on this machine: the tests that need it are then skipped. */
export function mpxjSkip() {
  if (mpxjState == null) {
    try { const out = execFileSync(python, [script, 'has-mpxj'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); mpxjState = out === 'yes' ? false : `MPXJ is not available (${out.slice(0, 80)})`; }
    catch (err) { mpxjState = `MPXJ is not available (${String(err.message).slice(0, 80)})`; }
    // where the tools are meant to be there (the Linux job of the workflow), a missing one fails the run instead
    if (mpxjState && process.env.INSYS_TEST_STRICT) throw new Error(`INSYS_TEST_STRICT is set, and ${mpxjState}`);
  }
  return mpxjState;
}
export function mpxj(kind, ...args) {
  const out = execFileSync(python, [script, kind, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  return JSON.parse(out.trim().split('\n').pop());
}
export const tmpDir = (name = 'insys-projects-') => fs.mkdtempSync(path.join(os.tmpdir(), name));
export { schedule, figures, iso };
