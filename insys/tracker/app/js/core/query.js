// Finding tasks: the filter that every view applies, the words you can type into
// the filter box ("assignee:me due:week #bug"), sorting and grouping.
import { addDays, startOfWeek, endOfMonth, parseDate } from './dates.js';
import { PRIORITIES, TYPES, statusOf } from './model.js';

export const emptyQuery = () => ({ text: '', state: 'open', projects: [], assignees: [], priorities: [], labels: [], types: [], statuses: [], due: 'any', sprint: 'any', flags: [] });
export const isEmptyQuery = (q) => !q.text && q.state === 'open' && q.due === 'any' && q.sprint === 'any' && ['projects', 'assignees', 'priorities', 'labels', 'types', 'statuses', 'flags'].every((k) => !q[k] || !q[k].length);

const DUE_WORDS = { overdue: 'overdue', late: 'overdue', today: 'today', tomorrow: 'tomorrow', week: 'week', thisweek: 'week', nextweek: 'nextweek', month: 'month', none: 'none', nodate: 'none', next7: 'next7', next30: 'next30' };
const FLAGS = ['overdue', 'blocked', 'unassigned', 'milestone', 'recurring', 'subtask', 'group', 'mine', 'unscheduled', 'critical'];

/**
 * Turns typed filter text into its parts. Understands, with or without quotes:
 *   assignee:ana  @ana  status:"in review"  priority:high  !high  label:bug  #bug  type:bug
 *   project:WEB  due:week  sprint:active  is:overdue  is:done  is:all  WEB-12
 * Everything else is searched for in titles, descriptions, comments and numbers.
 */
export function parseFilterText(text) {
  const out = { words: [], assignee: [], status: [], priority: [], label: [], type: [], project: [], due: null, sprint: null, flags: [], state: null, keys: [] };
  const re = /(?:(\w+):|([@#]))("([^"]*)"|\S+)|"([^"]*)"|(\S+)/g;
  for (let m; (m = re.exec(String(text || '')));) {
    const key = m[1] ? m[1].toLowerCase() : m[2] === '@' ? 'assignee' : m[2] === '#' ? 'label' : null;
    const value = (m[4] ?? m[3] ?? m[5] ?? m[6] ?? '').toLowerCase();
    if (!key) { if (/^[a-z][a-z0-9]*-\d+$/.test(value)) out.keys.push(value); else if (/^!(urgent|high|normal|low)$/.test(value)) out.priority.push(value.slice(1)); else if (value) out.words.push(value); continue; }
    const values = value.split(',').filter(Boolean);
    if (key === 'assignee' || key === 'a' || key === 'who') out.assignee.push(...values);
    else if (key === 'status' || key === 's') out.status.push(...values);
    else if (key === 'priority' || key === 'p') out.priority.push(...values);
    else if (key === 'label' || key === 'tag') out.label.push(...values);
    else if (key === 'type') out.type.push(...values);
    else if (key === 'project') out.project.push(...values);
    else if (key === 'due') out.due = DUE_WORDS[value] || null;
    else if (key === 'sprint') out.sprint = value;
    else if (key === 'is') for (const v of values) { if (v === 'open' || v === 'done' || v === 'all') out.state = v; else if (FLAGS.includes(v)) out.flags.push(v); }
    else out.words.push(`${key}:${value}`);
  }
  return out;
}

/** Makes a test function for one query. `ctx` is { today, me, weekStart, critical: Set }. */
export function compileQuery(index, query, ctx) {
  const q = { ...emptyQuery(), ...query };
  const typed = parseFilterText(q.text);
  const today = ctx.today;
  const state = typed.state || q.state;
  const flags = [...new Set([...(q.flags || []), ...typed.flags])];
  const due = typed.due || q.due;
  const sprint = typed.sprint || q.sprint;
  const weekStart = startOfWeek(today, ctx.weekStart ?? 1);
  const people = [...index.people.values()], labels = [...index.labels.values()];
  const typedPeople = typed.assignee.map((a) => (a === 'me' ? ctx.me : a === 'none' || a === 'nobody' ? 'none' : (people.find((p) => p.name.toLowerCase().includes(a)) || {}).id || '?'));
  const typedLabels = typed.label.map((l) => (labels.find((x) => x.name.toLowerCase() === l) || labels.find((x) => x.name.toLowerCase().includes(l)) || {}).id || '?');
  const assignees = [...q.assignees.map((a) => (a === 'me' ? ctx.me : a)), ...typedPeople];
  const wantLabels = [...q.labels, ...typedLabels];
  const priorities = [...q.priorities, ...typed.priority.map((p) => (PRIORITIES.find((x) => x.id.startsWith(p) || x.name.toLowerCase().startsWith(p)) || {}).id || '?')];
  const types = [...q.types, ...typed.type.map((p) => (TYPES.find((x) => x.id.startsWith(p)) || {}).id || '?')];
  const projects = [...q.projects, ...typed.project.map((p) => ([...index.projects.values()].find((x) => x.key.toLowerCase() === p) || [...index.projects.values()].find((x) => x.name.toLowerCase().includes(p)) || {}).id || '?')];
  const statuses = [...(q.statuses || []).map((s) => s.toLowerCase()), ...typed.status];
  const blocked = (t) => t.deps.some((d) => { const p = index.task(d.id); return p && !p.deletedAt && !index.done(p); });
  return (t) => {
    if (t.deletedAt) return false;
    const done = index.done(t);
    if (state === 'open' && done) return false;
    if (state === 'done' && !done) return false;
    if (projects.length && !projects.includes(t.projectId)) return false;
    if (assignees.length && !assignees.includes(t.assignee || 'none')) return false;
    if (priorities.length && !priorities.includes(t.priority)) return false;
    if (types.length && !types.includes(t.type)) return false;
    if (wantLabels.length && !wantLabels.every((l) => t.labels.includes(l))) return false;
    if (statuses.length) {
      const s = statusOf(index.project(t.projectId), t);
      if (!statuses.some((x) => s.name.toLowerCase() === x || s.name.toLowerCase().replace(/\s+/g, '') === x || s.category === x || s.id === x)) return false;
    }
    if (due !== 'any') {
      const d = t.due;
      if (due === 'none') { if (d) return false; }
      else if (!d) return false;
      else if (due === 'overdue') { if (!(d < today) || done) return false; }
      else if (due === 'today') { if (d !== today) return false; }
      else if (due === 'tomorrow') { if (d !== addDays(today, 1)) return false; }
      else if (due === 'week') { if (d < weekStart || d > addDays(weekStart, 6)) return false; }
      else if (due === 'nextweek') { if (d < addDays(weekStart, 7) || d > addDays(weekStart, 13)) return false; }
      else if (due === 'month') { if (d.slice(0, 7) !== today.slice(0, 7)) return false; }
      else if (due === 'next7') { if (d < today || d > addDays(today, 7)) return false; }
      else if (due === 'next30') { if (d < today || d > addDays(today, 30)) return false; }
      else if (due && typeof due === 'object') { if ((due.from && d < due.from) || (due.to && d > due.to)) return false; }
    }
    if (sprint !== 'any') {
      if (sprint === 'none' || sprint === 'backlog') { if (t.sprint) return false; }
      else if (sprint === 'active') { const s = index.sprints.get(t.sprint); if (!s || s.state !== 'active') return false; }
      else { const s = index.sprints.get(t.sprint); if (!s || (s.id !== sprint && !s.name.toLowerCase().includes(String(sprint).toLowerCase()))) return false; }
    }
    for (const f of flags) {
      if (f === 'overdue' && !(t.due && t.due < today && !done)) return false;
      if (f === 'blocked' && !blocked(t)) return false;
      if (f === 'unassigned' && t.assignee) return false;
      if (f === 'mine' && t.assignee !== ctx.me) return false;
      if (f === 'milestone' && t.type !== 'milestone') return false;
      if (f === 'recurring' && !t.recur) return false;
      if (f === 'subtask' && !index.parentOf(t)) return false;
      if (f === 'group' && !index.isSummary(t.id)) return false;
      if (f === 'unscheduled' && (t.start || t.due)) return false;
      if (f === 'critical' && !(ctx.critical && ctx.critical.has(t.id))) return false;
    }
    if (typed.keys.length && !typed.keys.includes(index.key(t).toLowerCase())) return false;
    if (typed.words.length) {
      const hay = `${t.title}\n${index.key(t)}\n${t.description}\n${t.comments.map((c) => c.text).join('\n')}\n${t.checklist.map((c) => c.text).join('\n')}`.toLowerCase();
      if (!typed.words.every((w) => hay.includes(w))) return false;
    }
    return true;
  };
}
export const runQuery = (index, query, ctx, tasks = index.live) => tasks.filter(compileQuery(index, query, ctx));

// ---- sorting ---------------------------------------------------------------------
const text = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
export const SORTS = [
  { id: 'manual', name: 'My order' }, { id: 'title', name: 'Name' }, { id: 'key', name: 'Number' }, { id: 'status', name: 'Status' }, { id: 'priority', name: 'Priority' },
  { id: 'assignee', name: 'Assignee' }, { id: 'start', name: 'Start date' }, { id: 'due', name: 'Due date' }, { id: 'progress', name: 'Progress' },
  { id: 'estimate', name: 'Estimate' }, { id: 'points', name: 'Points' }, { id: 'created', name: 'Created' }, { id: 'updated', name: 'Last changed' }, { id: 'project', name: 'Project' },
];
/** Sorts a copy. Tasks with nothing in the sorted field always come last, whichever way the sort runs. */
export function sortTasks(index, tasks, by = 'manual', dir = 1) {
  const statusRank = (t) => { const p = index.project(t.projectId); return p.statuses.findIndex((s) => s.id === t.status); };
  const value = {
    manual: (t) => t.order, title: (t) => t.title, key: (t) => index.key(t), status: statusRank,
    priority: (t) => PRIORITIES.findIndex((p) => p.id === t.priority), assignee: (t) => (index.person(t.assignee) || {}).name || null,
    start: (t) => t.start, due: (t) => t.due, progress: (t) => index.rollup(t).progress, estimate: (t) => t.estimate, points: (t) => t.points,
    created: (t) => t.createdAt, updated: (t) => t.updatedAt, project: (t) => index.project(t.projectId).name,
  }[by] || ((t) => t.order);
  return [...tasks].map((t, i) => ({ t, i, v: value(t) })).sort((a, b) => {
    const an = a.v == null || a.v === '', bn = b.v == null || b.v === '';
    if (an || bn) return an && bn ? a.i - b.i : an ? 1 : -1;
    const c = typeof a.v === 'number' ? a.v - b.v : text(String(a.v), String(b.v));
    return c ? c * dir : a.i - b.i;
  }).map((x) => x.t);
}

// ---- grouping --------------------------------------------------------------------
export const GROUPS = [
  { id: 'none', name: 'No grouping' }, { id: 'status', name: 'Status' }, { id: 'assignee', name: 'Assignee' }, { id: 'priority', name: 'Priority' },
  { id: 'label', name: 'Label' }, { id: 'project', name: 'Project' }, { id: 'type', name: 'Type' }, { id: 'sprint', name: 'Sprint' }, { id: 'due', name: 'Due date' },
];
/** Which "when is it due" heading a task belongs under. */
export function dueBucket(t, done, today, weekStartDay = 1) {
  if (!t.due) return { id: 'none', name: 'No due date', rank: 9 };
  if (t.due < today && !done) return { id: 'overdue', name: 'Overdue', rank: 0 };
  if (t.due < today) return { id: 'past', name: 'Earlier', rank: 8 };
  if (t.due === today) return { id: 'today', name: 'Today', rank: 1 };
  if (t.due === addDays(today, 1)) return { id: 'tomorrow', name: 'Tomorrow', rank: 2 };
  const ws = startOfWeek(today, weekStartDay);
  if (t.due <= addDays(ws, 6)) return { id: 'week', name: 'This week', rank: 3 };
  if (t.due <= addDays(ws, 13)) return { id: 'nextweek', name: 'Next week', rank: 4 };
  if (t.due <= endOfMonth(today)) return { id: 'month', name: 'Later this month', rank: 5 };
  return { id: 'later', name: 'Later', rank: 6 };
}
/** Splits tasks into headed groups: [{ id, name, colour, tasks, value }]. `value` is what a task dropped there should get. */
export function groupTasks(index, tasks, by, ctx) {
  if (by === 'none' || !by) return [{ id: 'all', name: '', tasks }];
  const groups = new Map();
  const put = (id, name, rank, t, extra = {}) => {
    if (!groups.has(id)) groups.set(id, { id, name, rank, tasks: [], ...extra });
    groups.get(id).tasks.push(t);
  };
  for (const t of tasks) {
    const p = index.project(t.projectId);
    if (by === 'status') { const s = statusOf(p, t); const cat = ['todo', 'doing', 'done'].indexOf(s.category); put(`${s.category}:${s.name.toLowerCase()}`, s.name, cat * 100 + p.statuses.indexOf(s), t, { category: s.category, value: s.name }); }
    else if (by === 'assignee') { const u = index.person(t.assignee); put(u ? u.id : 'none', u ? u.name : 'Unassigned', u ? 0 : 1, t, { colour: u && u.colour, value: u ? u.id : null }); }
    else if (by === 'priority') { const pr = PRIORITIES.find((x) => x.id === t.priority); put(pr.id, pr.name, pr.rank, t, { colour: pr.colour, value: pr.id }); }
    else if (by === 'project') put(p.id, p.name, 0, t, { colour: p.colour, value: p.id });
    else if (by === 'type') { const ty = TYPES.find((x) => x.id === t.type); put(ty.id, ty.name, TYPES.indexOf(ty), t, { value: ty.id }); }
    else if (by === 'sprint') { const s = index.sprints.get(t.sprint); put(s ? s.id : 'none', s ? s.name : 'Backlog', s ? (s.state === 'active' ? 0 : s.state === 'planned' ? 1 : 3) : 2, t, { value: s ? s.id : null }); }
    else if (by === 'due') { const b = dueBucket(t, index.done(t), ctx.today, ctx.weekStart); put(b.id, b.name, b.rank, t); }
    else if (by === 'label') {
      if (!t.labels.length) put('none', 'No label', 1, t, { value: null });
      for (const l of t.labels) { const lab = index.labels.get(l); if (lab) put(lab.id, lab.name, 0, t, { colour: lab.colour, value: lab.id }); }
    }
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank || text(a.name, b.name));
}

// ---- quick add ----------------------------------------------------------------------
/**
 * Reads the shorthand people type into an "add a task" box:
 *   "Write the privacy page @ben #frontend !high due:fri est:4"
 * `@name` is a person (the start of any word of their name, or "me"), `#word` a label,
 * `!urgent|high|normal|low` the priority, `due:` and `start:` a date as parseDate reads it
 * ("fri", "+3", "9mar", "2027-01-05"), `est:` hours. A mark that matches nothing stays in
 * the name, so "Email support@acme" or "Fix issue #12" are left alone when there is no such
 * person, and a label is only made from a word that starts with a letter.
 * Returns { title, assignee?, labels: [names], priority?, due?, start?, estimate? }.
 */
export function parseQuickAdd(text, { people = [], me = null, today, dayFirst = true } = {}) {
  const out = { title: '', labels: [] };
  const kept = [];
  const person = (word) => {
    const w = word.toLowerCase();
    if (w === 'me') return me;
    const active = people.filter((p) => p.active !== false);
    const hit = active.find((p) => p.name.toLowerCase() === w) || active.find((p) => p.name.toLowerCase().split(/\s+/).some((part) => part.startsWith(w)));
    return hit ? hit.id : null;
  };
  for (const token of String(text).trim().match(/[@#]"[^"]*"|\S+/g) || []) {
    const mark = token[0], rest = token.slice(1).replace(/^"|"$/g, '');
    const lower = token.toLowerCase();
    if (mark === '@' && rest && out.assignee === undefined && person(rest)) { out.assignee = person(rest); continue; }
    if (mark === '#' && /^[\p{L}]/u.test(rest)) { if (!out.labels.some((l) => l.toLowerCase() === rest.toLowerCase())) out.labels.push(rest); continue; }
    if (mark === '!' && ['urgent', 'high', 'normal', 'low'].includes(rest.toLowerCase()) && !out.priority) { out.priority = rest.toLowerCase(); continue; }
    const m = /^(due|start):(.+)$/.exec(lower);
    if (m && today) { const d = parseDate(m[2], today, dayFirst); if (d && !out[m[1]]) { out[m[1]] = d; continue; } }
    const e = /^est:(\d+(?:[.,]\d+)?)h?$/.exec(lower);
    if (e && out.estimate === undefined) { out.estimate = Number(e[1].replace(',', '.')); continue; }
    kept.push(token);
  }
  out.title = kept.join(' ');
  if (out.start && out.due && out.start > out.due) delete out.start;
  return out;
}
