// The project file: what is in it, what a new one looks like, and reading one back safely.
// A project is plain data, saved as JSON with the ending .isproj.
import { parseMoment, iso, nowMoment, DAY, dayOf, isoDay } from './time.js';
import { standardWeek, allDayWeek, nightWeek, tidyHours, Calendar } from './calendar.js';

export const EXT = 'isproj';
export const FORMAT = 'insys-projects';
export const VERSION = 1;
export const BASELINES = 11; // baseline 0 to 10

export const CONSTRAINTS = {
  asap: 'As soon as possible', alap: 'As late as possible',
  snet: 'Start no earlier than', snlt: 'Start no later than',
  fnet: 'Finish no earlier than', fnlt: 'Finish no later than',
  mso: 'Must start on', mfo: 'Must finish on',
};
export const TASK_TYPES = { units: 'Fixed units', duration: 'Fixed duration', work: 'Fixed work' };
export const ACCRUALS = { start: 'Start', prorated: 'Prorated', end: 'End' };
export const RESOURCE_TYPES = { work: 'Work', material: 'Material', cost: 'Cost' };

let counter = 0;
/** A short id that is new in this file. */
export function newId(prefix = 'x') {
  counter = (counter + 1) % 1679616;
  const rand = Math.floor(Math.random() * 2176782336).toString(36).padStart(6, '0');
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${rand}`;
}
export const nowStamp = () => new Date().toISOString();

export function newCalendar(input = {}) {
  return { id: input.id || newId('c'), name: input.name || 'Calendar', base: input.base || null, week: input.week || (input.base ? Array(7).fill(null) : standardWeek()), exceptions: input.exceptions || [] };
}
export function newTask(input = {}) {
  return {
    id: input.id || newId('t'), name: input.name ?? '', level: input.level || 0,
    duration: input.duration ?? 480, unit: input.unit || 'd', elapsed: !!input.elapsed, estimated: input.estimated ?? false,
    milestone: !!input.milestone, manual: !!input.manual, manualStart: input.manualStart || null,
    constraint: input.constraint || 'asap', constraintDate: input.constraintDate || null, deadline: input.deadline || null,
    calendar: input.calendar || null, ignoreResCal: !!input.ignoreResCal,
    type: input.type || 'units', effort: !!input.effort, priority: input.priority ?? 500,
    percent: input.percent || 0, actualStart: input.actualStart || null, actualFinish: input.actualFinish || null, resume: input.resume || null,
    fixedCost: input.fixedCost || 0, fixedAccrual: input.fixedAccrual || 'end',
    notes: input.notes || '', wbs: input.wbs || null, code: input.code || '', collapsed: !!input.collapsed, levelDelay: input.levelDelay || 0,
    baselines: input.baselines || {},
  };
}
export function newLink(input) {
  return { id: input.id || newId('l'), from: input.from, to: input.to, type: input.type || 'FS', lag: input.lag || 0, lagUnit: input.lagUnit || 'd', lagElapsed: !!input.lagElapsed, lagPercent: input.lagPercent ?? null };
}
export function newResource(input = {}) {
  const type = input.type || 'work';
  return {
    id: input.id || newId('r'), name: input.name || 'Resource', type, initials: input.initials ?? initialsOf(input.name || 'Resource'), group: input.group || '', code: input.code || '',
    max: type === 'work' ? input.max ?? 1 : 0, rate: input.rate || 0, overtime: input.overtime || 0, perUse: input.perUse || 0,
    accrual: input.accrual || 'prorated', calendar: input.calendar || null, unitLabel: input.unitLabel || '', email: input.email || '', notes: input.notes || '',
  };
}
export const initialsOf = (name) => String(name).trim().split(/\s+/).map((w) => w[0] || '').join('').slice(0, 3).toUpperCase();
export function newAssignment(input) {
  return { id: input.id || newId('a'), task: input.task, resource: input.resource, units: input.units ?? 1, work: input.work || 0, cost: input.cost || 0 };
}

/** A new, empty project that starts on the next working morning. */
export function newProject({ name = 'New project', start = null, author = '' } = {}) {
  const standard = newCalendar({ name: 'Standard' });
  const cal = new Calendar(standard);
  const startAt = start != null ? start : cal.nextStart(dayOf(nowMoment()) * DAY);
  return {
    format: FORMAT, version: VERSION, id: newId('p'), name, createdAt: nowStamp(), updatedAt: nowStamp(),
    settings: {
      start: iso(startAt), statusDate: null, calendar: standard.id,
      minutesPerDay: 480, minutesPerWeek: 2400, daysPerMonth: 20, dayStart: 480, dayEnd: 1020,
      currency: '$', currencyCode: 'USD', criticalSlack: 0, weekStart: 1, author, company: '', manager: '', notes: '',
    },
    calendars: [standard, newCalendar({ name: '24 hours', week: allDayWeek() }), newCalendar({ name: 'Night shift', week: nightWeek() })],
    tasks: [], links: [], resources: [], assignments: [], baselineInfo: {},
  };
}

// ---- reading a file back -------------------------------------------------------------
const str = (v, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v, fallback = 0, lo = -Infinity, hi = Infinity) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const moment = (v) => { const m = parseMoment(v); return m == null ? null : iso(m); };
const oneOf = (v, table, fallback) => (typeof v === 'string' && Object.prototype.hasOwnProperty.call(table, v) ? v : fallback);

function cleanCalendar(c, ids) {
  const week = Array.from({ length: 7 }, (_, d) => (Array.isArray(c.week) && Array.isArray(c.week[d]) ? tidyHours(c.week[d].filter((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) : null));
  const exceptions = (Array.isArray(c.exceptions) ? c.exceptions : []).slice(0, 5000).map((e) => {
    const from = moment(e && e.from), to = moment(e && (e.to ?? e.from));
    if (!from || !to || to < from) return null;
    return { name: str(e.name, 200), from: from.slice(0, 10), to: to.slice(0, 10), hours: tidyHours((Array.isArray(e.hours) ? e.hours : []).filter((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) };
  }).filter(Boolean);
  const base = typeof c.base === 'string' && ids.has(c.base) && c.base !== c.id ? c.base : null;
  if (!base) for (let d = 0; d < 7; d++) if (!week[d]) week[d] = [];
  return { id: c.id, name: str(c.name, 200) || 'Calendar', base, week, exceptions };
}

/**
 * Checks a project read from a file and returns a clean copy. Anything missing gets its usual
 * value, anything that points at something that is not there is dropped. Throws when the text is
 * not an InSys Projects file at all.
 */
export function cleanProject(raw) {
  if (!raw || typeof raw !== 'object' || raw.format !== FORMAT) throw new Error('This is not an InSys Projects file.');
  if (typeof raw.version === 'number' && raw.version > VERSION) throw new Error('This file was saved by a newer version of InSys Projects.');
  const base = newProject({ name: str(raw.name, 300) || 'Project' });
  const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};

  const idOk = (v) => typeof v === 'string' && v.length > 0 && v.length <= 80;
  const unique = (list) => { const seen = new Set(); return (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object' && idOk(x.id) && !seen.has(x.id) && seen.add(x.id)); };

  let calendars = unique(raw.calendars);
  const calIds = new Set(calendars.map((c) => c.id));
  calendars = calendars.map((c) => cleanCalendar(c, calIds));
  // a calendar may not stand on itself through others
  const byId = new Map(calendars.map((c) => [c.id, c]));
  for (const c of calendars) {
    const seen = new Set([c.id]);
    for (let b = c.base; b; b = byId.get(b).base) { if (seen.has(b)) { c.base = null; for (let d = 0; d < 7; d++) if (!c.week[d]) c.week[d] = []; break; } seen.add(b); }
  }
  if (!calendars.length) calendars = base.calendars;
  const calOk = (id) => (typeof id === 'string' && calendars.some((c) => c.id === id) ? id : null);
  // the project calendar must have a working week, or nothing can be scheduled
  const hasWeek = (c, depth = 0) => c.week.some((h, d) => (h ? h.length > 0 : c.base && depth < 50 && hasWeek(byId.get(c.base) || { week: [], base: null }, depth + 1)));
  let projectCal = calOk(s.calendar);
  if (!projectCal || !hasWeek(calendars.find((c) => c.id === projectCal))) {
    const usable = calendars.find((c) => hasWeek(c));
    if (usable) projectCal = usable.id; else { const std = newCalendar({ name: 'Standard' }); calendars.push(std); projectCal = std.id; }
  }

  const settings = {
    start: moment(s.start) || base.settings.start, statusDate: moment(s.statusDate), calendar: projectCal,
    minutesPerDay: num(s.minutesPerDay, 480, 1, 1440), minutesPerWeek: num(s.minutesPerWeek, 2400, 1, 10080), daysPerMonth: num(s.daysPerMonth, 20, 1, 31),
    dayStart: num(s.dayStart, 480, 0, 1439), dayEnd: num(s.dayEnd, 1020, 1, 1440),
    currency: str(s.currency, 8) || '$', currencyCode: str(s.currencyCode, 8) || '', criticalSlack: num(s.criticalSlack, 0, 0, 1e7), weekStart: s.weekStart === 0 ? 0 : s.weekStart === 6 ? 6 : 1,
    author: str(s.author, 200), company: str(s.company, 200), manager: str(s.manager, 200), notes: str(s.notes, 20000),
  };

  const tasks = unique(raw.tasks).map((t) => {
    const out = newTask({
      id: t.id, name: str(t.name, 1000), level: Math.round(num(t.level, 0, 0, 50)),
      duration: Math.round(num(t.duration, 480, 0, 5256000)), unit: ['m', 'h', 'd', 'w', 'mo'].includes(t.unit) ? t.unit : 'd', elapsed: t.elapsed === true, estimated: t.estimated === true,
      milestone: t.milestone === true, manual: t.manual === true, manualStart: moment(t.manualStart),
      constraint: oneOf(t.constraint, CONSTRAINTS, 'asap'), constraintDate: moment(t.constraintDate), deadline: moment(t.deadline),
      calendar: calOk(t.calendar), ignoreResCal: t.ignoreResCal === true,
      type: oneOf(t.type, TASK_TYPES, 'units'), effort: t.effort === true, priority: Math.round(num(t.priority, 500, 0, 1000)),
      percent: num(t.percent, 0, 0, 100), actualStart: moment(t.actualStart), actualFinish: moment(t.actualFinish), resume: moment(t.resume),
      fixedCost: num(t.fixedCost, 0, 0, 1e15), fixedAccrual: oneOf(t.fixedAccrual, ACCRUALS, 'end'),
      notes: str(t.notes, 20000), wbs: str(t.wbs, 80) || null, code: str(t.code, 80).trim(), collapsed: t.collapsed === true, levelDelay: Math.round(num(t.levelDelay, 0, 0, 5256000)),
    });
    if (!['asap', 'alap'].includes(out.constraint) && !out.constraintDate) out.constraint = 'asap';
    if (['asap', 'alap'].includes(out.constraint)) out.constraintDate = null;
    if (out.manual && !out.manualStart) out.manual = false;
    // progress keeps its dates in step: something under way has started, something done has finished
    if (out.percent > 0 && !out.actualStart) out.percent = 0;
    if (out.percent >= 100 && !out.actualFinish) out.percent = 99;
    if (out.percent < 100) out.actualFinish = null;
    if (!out.actualStart) { out.actualFinish = null; out.resume = null; out.percent = 0; }
    if (t.baselines && typeof t.baselines === 'object') {
      for (let n = 0; n < BASELINES; n++) {
        const b = t.baselines[n];
        if (!b || typeof b !== 'object') continue;
        const start = moment(b.start), finish = moment(b.finish);
        if (!start || !finish) continue;
        out.baselines[n] = { start, finish, duration: Math.round(num(b.duration, 0, 0, 1e9)), work: num(b.work, 0, 0, 1e12), cost: num(b.cost, 0, 0, 1e15) };
      }
    }
    return out;
  });
  // the outline: the first row is at the top level and no row sits more than one level under the row above
  let prev = -1;
  for (const t of tasks) { t.level = Math.min(t.level, prev + 1); prev = t.level; }
  const taskIds = new Set(tasks.map((t) => t.id));

  const seenPair = new Set();
  const links = unique(raw.links).filter((l) => taskIds.has(l.from) && taskIds.has(l.to) && l.from !== l.to && !seenPair.has(`${l.from}>${l.to}`) && seenPair.add(`${l.from}>${l.to}`)).map((l) => newLink({
    id: l.id, from: l.from, to: l.to, type: ['FS', 'SS', 'FF', 'SF'].includes(l.type) ? l.type : 'FS', lag: Math.round(num(l.lag, 0, -5256000, 5256000)),
    lagUnit: ['m', 'h', 'd', 'w', 'mo'].includes(l.lagUnit) ? l.lagUnit : 'd', lagElapsed: l.lagElapsed === true, lagPercent: typeof l.lagPercent === 'number' && Number.isFinite(l.lagPercent) ? Math.max(-1000, Math.min(1000, l.lagPercent)) : null,
  }));

  const resources = unique(raw.resources).map((r) => newResource({
    id: r.id, name: str(r.name, 300) || 'Resource', type: oneOf(r.type, RESOURCE_TYPES, 'work'), initials: str(r.initials, 12), group: str(r.group, 200), code: str(r.code, 80),
    max: num(r.max, 1, 0, 1000), rate: num(r.rate, 0, 0, 1e12), overtime: num(r.overtime, 0, 0, 1e12), perUse: num(r.perUse, 0, 0, 1e12),
    accrual: oneOf(r.accrual, ACCRUALS, 'prorated'), calendar: calOk(r.calendar), unitLabel: str(r.unitLabel, 40), email: str(r.email, 200), notes: str(r.notes, 20000),
  }));
  const resIds = new Set(resources.map((r) => r.id));
  const seenAssign = new Set();
  const assignments = unique(raw.assignments).filter((a) => taskIds.has(a.task) && resIds.has(a.resource) && !seenAssign.has(`${a.task}>${a.resource}`) && seenAssign.add(`${a.task}>${a.resource}`)).map((a) => newAssignment({
    id: a.id, task: a.task, resource: a.resource, units: num(a.units, 1, 0, 100000), work: Math.round(num(a.work, 0, 0, 1e10)), cost: num(a.cost, 0, 0, 1e15),
  }));

  const baselineInfo = {};
  if (raw.baselineInfo && typeof raw.baselineInfo === 'object') for (let n = 0; n < BASELINES; n++) { const b = raw.baselineInfo[n]; if (b && typeof b.savedAt === 'string') baselineInfo[n] = { savedAt: str(b.savedAt, 40) }; }

  return {
    format: FORMAT, version: VERSION, id: idOk(raw.id) ? raw.id : base.id, name: base.name,
    createdAt: str(raw.createdAt, 40) || base.createdAt, updatedAt: str(raw.updatedAt, 40) || base.updatedAt,
    settings, calendars, tasks, links, resources, assignments, baselineInfo,
  };
}

export function parseProject(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('This file is damaged or is not an InSys Projects file.'); }
  return cleanProject(raw);
}
export const serialise = (doc) => JSON.stringify(doc);
export { isoDay };
