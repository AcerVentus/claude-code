// The shape of a workspace: what a project, a task, a person and so on are made of.
// A workspace is one JSON file. Everything here is plain data, so it runs anywhere.
import { isDate } from './dates.js';

export const FORMAT = 'insys-tracker';
export const VERSION = 1;
export const EXT = 'istrack';

export const PRIORITIES = [
  { id: 'urgent', name: 'Urgent', colour: '#d64545', rank: 0 },
  { id: 'high', name: 'High', colour: '#e8833a', rank: 1 },
  { id: 'normal', name: 'Normal', colour: '#4a94ea', rank: 2 },
  { id: 'low', name: 'Low', colour: '#8a8f98', rank: 3 },
];
export const TYPES = [
  { id: 'task', name: 'Task' }, { id: 'milestone', name: 'Milestone' }, { id: 'bug', name: 'Bug' },
  { id: 'feature', name: 'Feature' }, { id: 'epic', name: 'Epic' },
];
export const DEP_TYPES = [
  { id: 'FS', name: 'Finish to start', hint: 'starts after the other one finishes' },
  { id: 'SS', name: 'Start to start', hint: 'starts when the other one starts' },
  { id: 'FF', name: 'Finish to finish', hint: 'finishes when the other one finishes' },
  { id: 'SF', name: 'Start to finish', hint: 'finishes when the other one starts' },
];
export const CATEGORIES = [{ id: 'todo', name: 'Not started' }, { id: 'doing', name: 'In progress' }, { id: 'done', name: 'Done' }];
export const PROJECT_STATES = [{ id: 'active', name: 'Active' }, { id: 'paused', name: 'On hold' }, { id: 'done', name: 'Completed' }, { id: 'archived', name: 'Archived' }];
export const FIELD_TYPES = [{ id: 'text', name: 'Text' }, { id: 'number', name: 'Number' }, { id: 'date', name: 'Date' }, { id: 'select', name: 'Choice' }, { id: 'checkbox', name: 'Tick box' }];
export const COLOURS = ['#4a94ea', '#3fb97a', '#f47a45', '#d768dc', '#2ec4c6', '#f3ac3a', '#7d86f5', '#d64545', '#8a8f98', '#9ccc3d', '#e0679b', '#b08456'];

let seq = 0;
/** A new id that is unique within and across workspaces, e.g. "t-m3k9x1ab2c". */
export function newId(prefix = 'x') {
  seq = (seq + 1) % 1296;
  const rnd = Math.floor(Math.random() * 36 ** 6).toString(36).padStart(6, '0');
  return `${prefix}-${Date.now().toString(36).slice(-5)}${rnd}${seq.toString(36).padStart(2, '0')}`;
}
export const nowStamp = (d = new Date()) => d.toISOString().slice(0, 19) + 'Z';

const str = (v, max = 500) => (typeof v === 'string' ? v.replace(/\u0000/g, '').slice(0, max) : '');
const num = (v, lo, hi, dflt = null) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
const date = (v) => (isDate(v) ? v : null);
const list = (v) => (Array.isArray(v) ? v : []);
const objects = (v) => list(v).filter((x) => x && typeof x === 'object' && !Array.isArray(x));
const pick = (v, options, dflt) => (options.some((o) => o.id === v) ? v : dflt);
const colour = (v, dflt) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v.toLowerCase() : dflt);

export const defaultStatuses = () => [
  { id: newId('s'), name: 'To do', category: 'todo', wip: 0 },
  { id: newId('s'), name: 'In progress', category: 'doing', wip: 0 },
  { id: newId('s'), name: 'In review', category: 'doing', wip: 0 },
  { id: newId('s'), name: 'Done', category: 'done', wip: 0 },
];

export function normaliseSettings(s = {}) {
  const workdays = list(s.workdays).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return {
    weekStart: s.weekStart === 0 || s.weekStart === 6 ? s.weekStart : 1,
    workdays: workdays.length ? [...new Set(workdays)].sort() : [1, 2, 3, 4, 5],
    hoursPerDay: num(s.hoursPerDay, 1, 24, 8),
    holidays: list(s.holidays).filter((h) => h && isDate(h.date)).map((h) => ({ date: h.date, name: str(h.name, 80) })),
    dateStyle: ['short', 'us', 'iso'].includes(s.dateStyle) ? s.dateStyle : 'short',
    me: str(s.me, 40) || null,
    reminders: s.reminders !== false,
  };
}
export function normalisePerson(p = {}) {
  return {
    id: str(p.id, 40) || newId('u'), name: str(p.name, 80) || 'Someone', email: str(p.email, 120), role: str(p.role, 80),
    colour: colour(p.colour, COLOURS[0]), capacity: num(p.capacity, 0, 24, 8), active: p.active !== false,
  };
}
export function normaliseLabel(l = {}) {
  return { id: str(l.id, 40) || newId('l'), name: str(l.name, 40) || 'Label', colour: colour(l.colour, COLOURS[8]) };
}
export function normaliseProject(p = {}) {
  let statuses = list(p.statuses).filter((s) => s && typeof s === 'object').map((s) => ({
    id: str(s.id, 40) || newId('s'), name: str(s.name, 40) || 'Status', category: pick(s.category, CATEGORIES, 'todo'), wip: num(s.wip, 0, 999, 0),
  }));
  if (!statuses.length) statuses = defaultStatuses();
  if (!statuses.some((s) => s.category === 'done')) statuses.push({ id: newId('s'), name: 'Done', category: 'done', wip: 0 });
  if (!statuses.some((s) => s.category !== 'done')) statuses.unshift({ id: newId('s'), name: 'To do', category: 'todo', wip: 0 });
  return {
    id: str(p.id, 40) || newId('p'), key: (str(p.key, 8).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'PRJ'), name: str(p.name, 120) || 'Untitled project',
    description: str(p.description, 20000), colour: colour(p.colour, COLOURS[0]), lead: str(p.lead, 40) || null,
    state: pick(p.state, PROJECT_STATES, 'active'), start: date(p.start), due: date(p.due), statuses,
    fields: list(p.fields).filter((f) => f && typeof f === 'object').map((f) => ({
      id: str(f.id, 40) || newId('f'), name: str(f.name, 40) || 'Field', type: pick(f.type, FIELD_TYPES, 'text'), options: list(f.options).map((o) => str(o, 60)).filter(Boolean),
    })),
    rules: list(p.rules).filter((r) => r && typeof r === 'object' && r.when && Array.isArray(r.then)).map((r) => ({
      id: str(r.id, 40) || newId('r'), name: str(r.name, 80), on: r.on !== false,
      when: { event: ['created', 'status', 'assigned', 'priority'].includes(r.when.event) ? r.when.event : 'status', value: str(String(r.when.value ?? ''), 40) },
      then: r.then.filter((a) => a && typeof a.set === 'string').map((a) => ({ set: str(a.set, 20), value: typeof a.value === 'number' ? a.value : str(String(a.value ?? ''), 500) })),
    })),
    nextNumber: num(p.nextNumber, 1, 1e9, 1), autoSchedule: p.autoSchedule !== false, autoParent: p.autoParent !== false,
    baseline: p.baseline && typeof p.baseline === 'object' && p.baseline.tasks ? { at: str(p.baseline.at, 30), tasks: p.baseline.tasks } : null,
    createdAt: str(p.createdAt, 30) || nowStamp(),
  };
}
export function normaliseTask(t = {}) {
  const type = pick(t.type, TYPES, 'task');
  let start = date(t.start), due = date(t.due);
  if (type === 'milestone') start = due = due || start;
  if (start && due && due < start) [start, due] = [due, start];
  return {
    id: str(t.id, 40) || newId('t'), projectId: str(t.projectId, 40), number: num(t.number, 0, 1e9, 0), title: str(t.title, 300) || 'Untitled task',
    description: str(t.description, 50000), type, status: str(t.status, 40), priority: pick(t.priority, PRIORITIES, 'normal'),
    assignee: str(t.assignee, 40) || null, labels: [...new Set(list(t.labels).map((l) => str(l, 40)).filter(Boolean))],
    start, due, estimate: num(t.estimate, 0, 1e6), progress: Math.round(num(t.progress, 0, 100, 0)), points: num(t.points, 0, 1000),
    parent: str(t.parent, 40) || null, order: num(t.order, -1e12, 1e12, 0), rank: num(t.rank, -1e12, 1e12, 0), sprint: str(t.sprint, 40) || null,
    deps: list(t.deps).filter((d) => d && typeof d.id === 'string').map((d) => ({ id: str(d.id, 40), type: pick(d.type, DEP_TYPES, 'FS'), lag: Math.round(num(d.lag, -3650, 3650, 0)) })),
    checklist: list(t.checklist).filter((c) => c && typeof c === 'object').map((c) => ({ id: str(c.id, 40) || newId('c'), text: str(c.text, 300), done: !!c.done })),
    comments: list(t.comments).filter((c) => c && typeof c === 'object').map((c) => ({ id: str(c.id, 40) || newId('m'), author: str(c.author, 40) || null, at: str(c.at, 30), text: str(c.text, 10000) })),
    links: list(t.links).filter((l) => l && typeof l === 'object' && str(l.url, 2000)).map((l) => ({ id: str(l.id, 40) || newId('k'), title: str(l.title, 200), url: str(l.url, 2000) })),
    time: list(t.time).filter((e) => e && typeof e === 'object' && isDate(e.date)).map((e) => ({ id: str(e.id, 40) || newId('h'), person: str(e.person, 40) || null, date: e.date, hours: num(e.hours, 0, 1000, 0), note: str(e.note, 300) })),
    recur: normaliseRecur(t.recur), reminder: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t.reminder || '') ? t.reminder : null, reminded: str(t.reminded, 30) || null,
    fields: t.fields && typeof t.fields === 'object' && !Array.isArray(t.fields) ? { ...t.fields } : {},
    createdAt: str(t.createdAt, 30) || nowStamp(), updatedAt: str(t.updatedAt, 30) || nowStamp(), completedAt: str(t.completedAt, 30) || null,
    createdBy: str(t.createdBy, 40) || null, deletedAt: str(t.deletedAt, 30) || null,
    history: list(t.history).filter((x) => x && typeof x === 'object').slice(-200).map((x) => ({ at: str(x.at, 30), by: str(x.by, 40) || null, field: str(x.field, 30), from: str(String(x.from ?? ''), 300), to: str(String(x.to ?? ''), 300) })),
  };
}
export function normaliseRecur(r) {
  if (!r || typeof r !== 'object' || !['daily', 'weekly', 'monthly', 'yearly'].includes(r.freq)) return null;
  return {
    freq: r.freq, interval: Math.round(num(r.interval, 1, 365, 1)), weekdays: list(r.weekdays).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
    until: date(r.until), from: r.from === 'done' ? 'done' : 'due',
  };
}
export function normaliseSprint(s = {}) {
  return {
    id: str(s.id, 40) || newId('n'), projectId: str(s.projectId, 40), name: str(s.name, 80) || 'Sprint', goal: str(s.goal, 500),
    start: date(s.start), end: date(s.end), state: ['planned', 'active', 'done'].includes(s.state) ? s.state : 'planned',
    completedAt: str(s.completedAt, 30) || null,
    // What was in the sprint when it started, and what was finished when it closed (for burndown and velocity).
    scope: s.scope && typeof s.scope === 'object' ? { tasks: num(s.scope.tasks, 0, 1e6, 0), points: num(s.scope.points, 0, 1e6, 0) } : null,
    result: s.result && typeof s.result === 'object' ? { tasks: num(s.result.tasks, 0, 1e6, 0), points: num(s.result.points, 0, 1e6, 0), doneTasks: num(s.result.doneTasks, 0, 1e6, 0), donePoints: num(s.result.donePoints, 0, 1e6, 0) } : null,
  };
}

/** A new, empty workspace with one person in it (the user). */
export function newWorkspace({ name = 'My workspace', userName = 'Me' } = {}) {
  const me = normalisePerson({ name: userName, colour: COLOURS[0] });
  return normaliseWorkspace({ name, people: [me], settings: { me: me.id } });
}

/**
 * Brings anything that claims to be a workspace into the exact shape the app expects:
 * missing parts get defaults, wrong types are dropped, and references to things that
 * do not exist are cleared. Opening a damaged or hand-edited file therefore never breaks the app.
 */
export function normaliseWorkspace(w = {}) {
  if (w.format && w.format !== FORMAT) throw new Error('This is not an InSys Tracker workspace.');
  if (typeof w.version === 'number' && w.version > VERSION) throw new Error('This workspace was saved by a newer version of InSys Tracker. Update the app to open it.');
  const unique = (items) => { const seen = new Set(); return items.filter((x) => !seen.has(x.id) && seen.add(x.id)); };
  const people = unique(objects(w.people).map(normalisePerson));
  const labels = unique(objects(w.labels).map(normaliseLabel));
  const projects = unique(objects(w.projects).map(normaliseProject));
  const sprints = unique(objects(w.sprints).map(normaliseSprint)).filter((s) => projects.some((p) => p.id === s.projectId));
  const byProject = new Map(projects.map((p) => [p.id, p]));
  const personIds = new Set(people.map((p) => p.id)), labelIds = new Set(labels.map((l) => l.id)), sprintIds = new Set(sprints.map((s) => s.id));
  let tasks = unique(objects(w.tasks).map(normaliseTask)).filter((t) => byProject.has(t.projectId));
  const taskIds = new Map(tasks.map((t) => [t.id, t]));
  const keys = new Set();
  for (const p of projects) {
    let k = p.key;
    for (let i = 2; keys.has(k); i++) k = `${p.key.slice(0, 6)}${i}`;
    keys.add(k); p.key = k;
    if (p.lead && !personIds.has(p.lead)) p.lead = null;
  }
  for (const t of tasks) {
    const p = byProject.get(t.projectId);
    if (!p.statuses.some((s) => s.id === t.status)) t.status = (t.completedAt ? p.statuses.find((s) => s.category === 'done') : p.statuses[0]).id;
    if (t.assignee && !personIds.has(t.assignee)) t.assignee = null;
    t.labels = t.labels.filter((l) => labelIds.has(l));
    if (t.sprint && !sprintIds.has(t.sprint)) t.sprint = null;
    if (t.parent && (!taskIds.has(t.parent) || taskIds.get(t.parent).projectId !== t.projectId || t.parent === t.id)) t.parent = null;
    t.deps = t.deps.filter((d) => d.id !== t.id && taskIds.has(d.id));
    if (!t.number) t.number = p.nextNumber++;
    else if (t.number >= p.nextNumber) p.nextNumber = t.number + 1;
  }
  // A task cannot be its own ancestor.
  for (const t of tasks) {
    const seen = new Set([t.id]);
    for (let a = t.parent; a; a = taskIds.get(a).parent) { if (seen.has(a)) { t.parent = null; break; } seen.add(a); }
  }
  const settings = normaliseSettings(w.settings && typeof w.settings === 'object' ? w.settings : {});
  if (settings.me && !personIds.has(settings.me)) settings.me = people[0] ? people[0].id : null;
  return {
    format: FORMAT, version: VERSION, id: str(w.id, 40) || newId('w'), name: str(w.name, 120) || 'My workspace',
    createdAt: str(w.createdAt, 30) || nowStamp(), updatedAt: str(w.updatedAt, 30) || nowStamp(),
    settings, people, labels, projects, tasks, sprints,
    filters: list(w.filters).filter((f) => f && typeof f === 'object' && f.query && typeof f.query === 'object').map((f) => ({ id: str(f.id, 40) || newId('q'), name: str(f.name, 80) || 'Filter', query: f.query })),
    activity: list(w.activity).filter((a) => a && typeof a === 'object').slice(-3000).map((a) => ({
      id: str(a.id, 40) || newId('a'), at: str(a.at, 30), by: str(a.by, 40) || null, kind: str(a.kind, 30), taskId: str(a.taskId, 40) || null, projectId: str(a.projectId, 40) || null, text: str(a.text, 400),
    })),
    templates: list(w.templates).filter((t) => t && typeof t === 'object' && t.project && Array.isArray(t.tasks)).map((t) => ({ id: str(t.id, 40) || newId('z'), name: str(t.name, 80) || 'Template', project: t.project, tasks: t.tasks })),
  };
}

/** The text of the workspace file. */
export const serialise = (state) => JSON.stringify({ ...state, updatedAt: nowStamp() });
/** Reads the text of a workspace file. Throws a plain-language error when it is not one. */
export function parseWorkspace(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not an InSys Tracker workspace (it could not be read).'); }
  if (!data || typeof data !== 'object' || data.format !== FORMAT) throw new Error('This file is not an InSys Tracker workspace.');
  return normaliseWorkspace(data);
}

// ---- small look-ups used everywhere -------------------------------------------
export const statusOf = (project, task) => project.statuses.find((s) => s.id === task.status) || project.statuses[0];
export const isDone = (project, task) => statusOf(project, task).category === 'done';
export const taskKey = (project, task) => `${project.key}-${task.number}`;
export const priorityOf = (task) => PRIORITIES.find((p) => p.id === task.priority) || PRIORITIES[2];
export const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
