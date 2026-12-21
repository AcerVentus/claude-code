// The numbers behind the reports, dashboards and the workload view.
import { addDays, diffDays, startOfWeek, toNum, minDate, maxDate } from './dates.js';
import { PRIORITIES, statusOf } from './model.js';

const day = (stamp) => (stamp ? stamp.slice(0, 10) : null);
/** The day a time stamp falls on by this computer's clock (stamps are stored in UTC). */
export function localDay(stamp) {
  if (!stamp) return null;
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return day(stamp);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const leaves = (index, tasks) => tasks.filter((t) => !index.isSummary(t.id));

/** Counts for the summary tiles: total, open, done, overdue, due this week, unassigned, percent done. */
export function summary(index, tasks, today) {
  const list = leaves(index, tasks);
  const out = { total: list.length, open: 0, done: 0, overdue: 0, dueSoon: 0, unassigned: 0, doing: 0, estimate: 0, logged: 0, points: 0, donePoints: 0 };
  for (const t of list) {
    const done = index.done(t);
    if (done) { out.done++; out.donePoints += t.points || 0; } else {
      out.open++;
      if (t.due && t.due < today) out.overdue++;
      else if (t.due && t.due <= addDays(today, 7)) out.dueSoon++;
      if (!t.assignee) out.unassigned++;
      if (statusOf(index.project(t.projectId), t).category === 'doing') out.doing++;
    }
    out.estimate += t.estimate || 0; out.points += t.points || 0;
    out.logged += t.time.reduce((n, e) => n + e.hours, 0);
  }
  out.percent = out.total ? Math.round((out.done / out.total) * 100) : 0;
  return out;
}

/** Tasks counted by status name, in workflow order: [{ name, category, count }]. */
export function byStatus(index, tasks) {
  const map = new Map();
  for (const t of leaves(index, tasks)) {
    const p = index.project(t.projectId), s = statusOf(p, t);
    const k = `${s.category}:${s.name.toLowerCase()}`;
    if (!map.has(k)) map.set(k, { name: s.name, category: s.category, count: 0, rank: ['todo', 'doing', 'done'].indexOf(s.category) * 100 + p.statuses.indexOf(s) });
    map.get(k).count++;
  }
  return [...map.values()].sort((a, b) => a.rank - b.rank);
}
export function byPriority(index, tasks) {
  return PRIORITIES.map((p) => {
    const mine = leaves(index, tasks).filter((t) => t.priority === p.id);
    return { id: p.id, name: p.name, colour: p.colour, open: mine.filter((t) => !index.done(t)).length, done: mine.filter((t) => index.done(t)).length };
  });
}
/** Per person: open, done and overdue tasks, hours estimated on open work and hours logged. */
export function byAssignee(index, tasks, today) {
  const rows = new Map();
  const row = (id) => {
    if (!rows.has(id)) { const u = index.person(id); rows.set(id, { id, name: u ? u.name : 'Unassigned', colour: u ? u.colour : '#8a8f98', open: 0, done: 0, overdue: 0, estimate: 0, logged: 0, points: 0 }); }
    return rows.get(id);
  };
  for (const t of leaves(index, tasks)) {
    const r = row(t.assignee || 'none');
    if (index.done(t)) { r.done++; r.points += t.points || 0; } else { r.open++; r.estimate += t.estimate || 0; if (t.due && t.due < today) r.overdue++; }
  }
  for (const t of tasks) for (const e of t.time) row(e.person || 'none').logged += e.hours;
  return [...rows.values()].sort((a, b) => (a.id === 'none') - (b.id === 'none') || b.open - a.open || a.name.localeCompare(b.name));
}
export function byLabel(index, tasks) {
  const rows = new Map();
  for (const t of leaves(index, tasks)) for (const l of t.labels) {
    const lab = index.labels.get(l);
    if (!lab) continue;
    if (!rows.has(l)) rows.set(l, { id: l, name: lab.name, colour: lab.colour, open: 0, done: 0 });
    rows.get(l)[index.done(t) ? 'done' : 'open']++;
  }
  return [...rows.values()].sort((a, b) => b.open + b.done - (a.open + a.done));
}

/**
 * Created and completed tasks per week (or day), with the number still open at the end of each:
 * [{ date, created, done, open }]. `date` is the first day of the bucket.
 */
export function flow(index, tasks, from, to, bucket = 'week', weekStart = 1) {
  const list = leaves(index, tasks);
  const step = bucket === 'day' ? 1 : 7;
  const first = bucket === 'day' ? from : startOfWeek(from, weekStart);
  const out = [];
  for (let d = first; d <= to; d = addDays(d, step)) out.push({ date: d, created: 0, done: 0, open: 0 });
  if (!out.length) return out;
  const slot = (dd) => Math.floor((toNum(dd) - toNum(first)) / step);
  let openBefore = 0;
  for (const t of list) {
    const c = localDay(t.createdAt), f = index.done(t) ? localDay(t.completedAt) : null;
    if (c < first) openBefore++; else if (c <= to && out[slot(c)]) out[slot(c)].created++;
    if (f) { if (f < first) openBefore--; else if (f <= to && out[slot(f)]) out[slot(f)].done++; }
  }
  let open = openBefore;
  for (const b of out) { open += b.created - b.done; b.open = open; }
  return out;
}

/**
 * Burndown for a sprint or any dated piece of work: for each day, how much was left and how
 * much should have been left on a straight line. `unit` is 'points' or 'tasks'.
 * Days after `today` have actual = null.
 */
export function burndown(index, tasks, start, end, today, unit = 'tasks') {
  const list = leaves(index, tasks);
  const size = (t) => (unit === 'points' ? t.points || 0 : 1);
  const total = list.reduce((n, t) => n + size(t), 0);
  const cal = index.cal;
  const workTotal = Math.max(1, cal.count(start, end));
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const doneBy = list.filter((t) => index.done(t) && localDay(t.completedAt) <= d).reduce((n, t) => n + size(t), 0);
    const worked = cal.count(start, d);
    out.push({ date: d, ideal: Math.max(0, total - (total * worked) / workTotal), actual: d <= today ? total - doneBy : null });
  }
  return { total, days: out };
}

/** Finished sprints of a project, oldest first: what was planned and what got done. */
export function velocity(index, projectId) {
  const rows = index.state.sprints.filter((s) => s.projectId === projectId && s.state === 'done' && s.result)
    .sort((a, b) => (a.completedAt || '').localeCompare(b.completedAt || ''))
    .map((s) => ({ id: s.id, name: s.name, plannedTasks: s.scope ? s.scope.tasks : s.result.tasks, doneTasks: s.result.doneTasks, plannedPoints: s.scope ? s.scope.points : s.result.points, donePoints: s.result.donePoints }));
  const last = rows.slice(-3);
  const avg = (k) => (last.length ? Math.round((last.reduce((n, r) => n + r[k], 0) / last.length) * 10) / 10 : 0);
  return { sprints: rows, averageTasks: avg('doneTasks'), averagePoints: avg('donePoints') };
}

/**
 * Who has how much on their plate. Each open task's hours (its estimate, or a full day per
 * working day when it has none) are spread evenly over its working days.
 * Returns { buckets: [{ start, end, workdays }], rows: [{ person, capacity, cells: [{ hours, capacity, tasks }] , total }] }.
 */
export function workload(index, tasks, from, to, { unit = 'week', weekStart = 1 } = {}) {
  const cal = index.cal;
  const hoursPerDay = index.state.settings.hoursPerDay;
  const buckets = [];
  if (unit === 'day') for (let d = from; d <= to; d = addDays(d, 1)) buckets.push({ start: d, end: d, workdays: cal.isWorkday(d) ? 1 : 0 });
  else for (let d = startOfWeek(from, weekStart); d <= to; d = addDays(d, 7)) buckets.push({ start: d, end: addDays(d, 6), workdays: cal.count(d, addDays(d, 6)) });
  const people = index.state.people.filter((p) => p.active);
  const rows = new Map([...people, { id: 'none', name: 'Unassigned', capacity: 0, colour: '#8a8f98' }].map((p) => [p.id, { person: p, cells: buckets.map((b) => ({ hours: 0, capacity: (p.capacity || 0) * b.workdays, tasks: [] })), total: 0 }]));
  for (const t of leaves(index, tasks)) {
    if (index.done(t)) continue;
    const start = t.start || t.due, due = t.due || t.start;
    if (!start) continue;
    const row = rows.get(t.assignee || 'none');
    if (!row) continue;
    const days = Math.max(1, cal.count(start, due));
    const remaining = t.estimate != null ? t.estimate * (1 - (t.progress || 0) / 100) : days * hoursPerDay;
    const perDay = remaining / days;
    buckets.forEach((b, i) => {
      const s = maxDate(start, b.start), e = minDate(due, b.end);
      if (s > e) return;
      let n = cal.count(s, e);
      if (!n && cal.count(start, due) === 0 && start >= b.start && start <= b.end) n = 1; // work planned on a day off still counts
      if (!n) return;
      row.cells[i].hours += perDay * n; row.cells[i].tasks.push(t.id); row.total += perDay * n;
    });
  }
  const out = [...rows.values()].filter((r) => r.person.id !== 'none' || r.total > 0);
  for (const r of out) { r.total = Math.round(r.total * 10) / 10; for (const c of r.cells) c.hours = Math.round(c.hours * 10) / 10; }
  return { buckets, rows: out };
}

/** Hours logged between two days, by person and by project, plus every entry. */
export function timeReport(index, tasks, from, to) {
  const people = new Map(), projects = new Map(), entries = [];
  let total = 0;
  for (const t of tasks) for (const e of t.time) {
    if ((from && e.date < from) || (to && e.date > to)) continue;
    const u = index.person(e.person), p = index.project(t.projectId);
    people.set(e.person || 'none', { name: u ? u.name : 'Nobody', colour: u ? u.colour : '#8a8f98', hours: ((people.get(e.person || 'none') || {}).hours || 0) + e.hours });
    projects.set(p.id, { name: p.name, colour: p.colour, hours: ((projects.get(p.id) || {}).hours || 0) + e.hours });
    entries.push({ date: e.date, person: u ? u.name : '', project: p.name, key: index.key(t), task: t.title, hours: e.hours, note: e.note });
    total += e.hours;
  }
  entries.sort((a, b) => b.date.localeCompare(a.date));
  const top = (m) => [...m.values()].sort((a, b) => b.hours - a.hours);
  return { total, people: top(people), projects: top(projects), entries };
}

/**
 * Is a project where it should be? Compares the share of work done with the share of
 * its time used up. Returns { state: 'none'|'done'|'on-track'|'at-risk'|'off-track', label, expected, actual }.
 */
export function projectHealth(index, projectId, today) {
  const project = index.project(projectId);
  const stats = index.projectStats(projectId, today);
  const start = project.start || stats.start, due = project.due || stats.due;
  if (!stats.total) return { state: 'none', label: 'No tasks yet', expected: 0, actual: 0, ...stats };
  if (stats.done === stats.total) return { state: 'done', label: 'Done', expected: 100, actual: 100, ...stats };
  let expected = 0;
  if (start && due && due >= start) expected = today < start ? 0 : today > due ? 100 : Math.round((index.cal.count(start, today) / Math.max(1, index.cal.count(start, due))) * 100);
  const actual = stats.percent;
  const late = due && today > due;
  const state = late || actual < expected - 25 || stats.overdue > Math.max(2, stats.total * 0.2) ? 'off-track' : actual < expected - 10 || stats.overdue > 0 ? 'at-risk' : 'on-track';
  return { state, label: { 'off-track': 'Off track', 'at-risk': 'At risk', 'on-track': 'On track' }[state], expected, actual, ...stats, start, due };
}

/** Average days from creating a task to finishing it, over tasks finished in the last `days` days. */
export function cycleTime(index, tasks, today, days = 30) {
  const since = addDays(today, -days);
  const done = leaves(index, tasks).filter((t) => index.done(t) && localDay(t.completedAt) >= since);
  if (!done.length) return { count: 0, average: null };
  const sum = done.reduce((n, t) => n + Math.max(0, diffDays(localDay(t.createdAt), localDay(t.completedAt))), 0);
  return { count: done.length, average: Math.round((sum / done.length) * 10) / 10 };
}
