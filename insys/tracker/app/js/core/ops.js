// Everything that can be done to a workspace. Each function takes a Draft (see
// store.js) and changes it; the window calls them inside store.commit().
import { Index } from './store.js';
import { applySchedule, dependencyProblem } from './schedule.js';
import { nextOccurrence } from './recur.js';
import { addDays } from './dates.js';
import {
  newId, normaliseTask, normaliseProject, normalisePerson, normaliseLabel, normaliseSprint,
  PRIORITIES, TYPES, COLOURS, isDone, statusOf,
} from './model.js';

const same = (a, b) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const maxOf = (items, fn) => items.reduce((m, x) => Math.max(m, fn(x)), 0);
const TRACKED = ['title', 'type', 'status', 'priority', 'assignee', 'start', 'due', 'estimate', 'progress', 'points', 'sprint', 'labels', 'parent'];
const EDITABLE = [...TRACKED, 'description', 'recur', 'reminder', 'fields', 'checklist', 'comments', 'links', 'time'];

// ---- projects ---------------------------------------------------------------------
/** A short code for a project made from its name: "Website relaunch" -> "WR", "Apollo" -> "APO". */
export function suggestKey(name, taken = []) {
  const words = String(name || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  let key = words.length > 1 ? words.map((w) => w[0]).join('').slice(0, 5) : (words[0] || 'PRJ').slice(0, 3);
  if (!/^[A-Z]/.test(key)) key = `P${key}`.slice(0, 5);
  const base = key;
  for (let i = 2; taken.includes(key); i++) key = `${base}${i}`;
  return key;
}
export function addProject(d, input = {}) {
  const taken = d.all('projects').map((p) => p.key);
  const key = input.key && !taken.includes(String(input.key).toUpperCase()) ? input.key : suggestKey(input.key || input.name, taken);
  const p = normaliseProject({ ...input, id: undefined, key, colour: input.colour || COLOURS[d.all('projects').length % COLOURS.length], createdAt: d.now });
  d.add('projects', p);
  d.log('project', `created the project ${p.name}`, { projectId: p.id });
  return p.id;
}
export function updateProject(d, id, patch) {
  const p = d.edit('projects', id);
  if (patch.key !== undefined) {
    const key = String(patch.key).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (!key) throw new Error('The project code needs at least one letter or number.');
    if (d.all('projects').some((x) => x.id !== id && x.key === key)) throw new Error(`Another project already uses the code ${key}.`);
    p.key = key;
  }
  for (const k of ['name', 'description', 'colour', 'lead', 'state', 'start', 'due', 'autoSchedule', 'autoParent', 'fields', 'rules']) if (patch[k] !== undefined) p[k] = patch[k];
  Object.assign(p, normaliseProject(p));
  return p;
}
/**
 * Replace a project's workflow. `statuses` is the new list; tasks whose status is no longer
 * in it move to `moveTo[oldId]`, or else to the first status of the same kind.
 */
export function setStatuses(d, projectId, statuses, moveTo = {}) {
  const p = d.edit('projects', projectId);
  const old = p.statuses;
  p.statuses = statuses;
  Object.assign(p, normaliseProject(p));
  const ids = new Set(p.statuses.map((s) => s.id));
  for (const t of d.all('tasks')) {
    if (t.projectId !== projectId || ids.has(t.status)) continue;
    const was = old.find((s) => s.id === t.status);
    const target = (ids.has(moveTo[t.status]) && moveTo[t.status]) || (p.statuses.find((s) => was && s.category === was.category) || p.statuses[0]).id;
    d.edit('tasks', t.id).status = target;
  }
}
export function deleteProject(d, id) {
  const p = d.project(id);
  if (!p) return;
  const gone = new Set(d.all('tasks').filter((t) => t.projectId === id).map((t) => t.id));
  for (const t of d.all('tasks')) if (!gone.has(t.id) && t.deps.some((x) => gone.has(x.id))) d.edit('tasks', t.id).deps = t.deps.filter((x) => !gone.has(x.id));
  for (const tid of gone) d.remove('tasks', tid);
  for (const s of d.all('sprints').filter((s) => s.projectId === id)) d.remove('sprints', s.id);
  d.remove('projects', id);
  d.log('project', `deleted the project ${p.name}`);
}
export function setBaseline(d, projectId, clear = false) {
  const p = d.edit('projects', projectId);
  if (clear) { p.baseline = null; return; }
  const index = new Index(d.s);
  const tasks = {};
  for (const t of index.tasksOf(projectId)) { const r = index.rollup(t); if (r.start) tasks[t.id] = { start: r.start, due: r.due }; }
  p.baseline = { at: d.now, tasks };
}

// ---- tasks ------------------------------------------------------------------------
const label = (d, field, v) => {
  if (v == null || v === '') return '';
  if (field === 'assignee') return (d.get('people', v) || {}).name || '';
  if (field === 'sprint') return (d.get('sprints', v) || {}).name || '';
  if (field === 'priority') return (PRIORITIES.find((p) => p.id === v) || {}).name || v;
  if (field === 'type') return (TYPES.find((p) => p.id === v) || {}).name || v;
  if (field === 'labels') return v.map((l) => (d.get('labels', l) || {}).name).filter(Boolean).join(', ');
  if (field === 'parent') return (d.task(v) || {}).title || '';
  return String(v);
};

export function addTask(d, input = {}) {
  const project = d.project(input.projectId);
  if (!project) throw new Error('Choose a project for the task first.');
  const p = d.edit('projects', project.id);
  const parent = input.parent && d.task(input.parent) && d.task(input.parent).projectId === p.id ? input.parent : null;
  const siblings = d.all('tasks').filter((t) => t.projectId === p.id && (t.parent || null) === parent);
  const status = p.statuses.some((s) => s.id === input.status) ? input.status : p.statuses[0].id;
  const t = normaliseTask({
    ...input, id: undefined, projectId: p.id, number: p.nextNumber, parent, status, deps: [], history: [],
    order: input.order ?? maxOf(siblings, (x) => x.order) + 1,
    rank: input.rank ?? maxOf(d.all('tasks').filter((x) => x.projectId === p.id), (x) => x.rank) + 1,
    createdAt: d.now, updatedAt: d.now, createdBy: d.by, deletedAt: null,
    completedAt: p.statuses.find((s) => s.id === status).category === 'done' ? d.now : null,
  });
  if (t.completedAt) t.progress = 100;
  p.nextNumber += 1;
  d.add('tasks', t);
  d.log('created', `created ${p.key}-${t.number} ${t.title}`, { taskId: t.id, projectId: p.id });
  runRules(d, t.id, 'created', '');
  if (parent) syncParents(d, t.id);
  return t.id;
}

/** Change fields of a task. Keeps the history, finishes or reopens it, repeats it and runs the project's rules as needed. */
export function updateTask(d, id, patch, depth = 0) {
  const before = d.task(id);
  if (!before) return;
  const project = d.project(before.projectId);
  const changed = EDITABLE.filter((k) => patch[k] !== undefined && !same(patch[k], before[k]));
  if (!changed.length) return;
  const t = d.edit('tasks', id);
  for (const k of changed) t[k] = patch[k];
  // dates stay sensible
  if (t.type === 'milestone') { const day = (changed.includes('start') && !changed.includes('due') ? t.start : t.due) || t.start || t.due; t.start = t.due = day; }
  else if (t.start && t.due && t.due < t.start) { if (changed.includes('start') && !changed.includes('due')) t.due = t.start; else t.start = t.due; }
  // progress and status follow each other
  const wasDone = isDone(project, before);
  if (changed.includes('progress') && !changed.includes('status')) {
    if (t.progress >= 100 && !wasDone) t.status = project.statuses.find((s) => s.category === 'done').id;
    else if (t.progress < 100 && wasDone) t.status = (project.statuses.find((s) => s.category === 'doing') || project.statuses[0]).id;
  }
  const nowDone = isDone(project, t);
  if (nowDone && !wasDone) { t.completedAt = d.now; t.progress = 100; }
  if (!nowDone && wasDone) { t.completedAt = null; if (t.progress >= 100) t.progress = 0; }
  if (changed.includes('reminder')) t.reminded = null;
  const fresh = normaliseTask(t);
  for (const k of Object.keys(fresh)) t[k] = fresh[k];
  t.updatedAt = d.now;
  const entries = [];
  for (const k of TRACKED) {
    if (same(t[k], before[k])) continue;
    const from = k === 'status' ? statusOf(project, before).name : label(d, k, before[k]);
    const to = k === 'status' ? statusOf(project, t).name : label(d, k, t[k]);
    entries.push({ at: d.now, by: d.by, field: k, from, to });
  }
  if (entries.length) t.history = [...t.history, ...entries].slice(-200);
  const ref = { taskId: id, projectId: t.projectId };
  if (t.status !== before.status) d.log(nowDone && !wasDone ? 'done' : 'status', nowDone && !wasDone ? `completed ${project.key}-${t.number} ${t.title}` : `moved ${project.key}-${t.number} ${t.title} to ${statusOf(project, t).name}`, ref);
  if (t.assignee !== before.assignee && t.assignee) d.log('assigned', `assigned ${project.key}-${t.number} ${t.title} to ${label(d, 'assignee', t.assignee)}`, ref);
  if (nowDone && !wasDone && t.recur) repeatTask(d, t);
  if (t.status !== before.status && project.autoParent) syncParents(d, id);
  if (depth < 3) {
    if (t.status !== before.status) runRules(d, id, 'status', t.status, depth + 1);
    if (t.assignee !== before.assignee) runRules(d, id, 'assigned', t.assignee || '', depth + 1);
    if (t.priority !== before.priority) runRules(d, id, 'priority', t.priority, depth + 1);
  }
  if (depth === 0 && project.autoSchedule && (changed.includes('start') || changed.includes('due') || t.status !== before.status)) applySchedule(d, t.projectId);
}
export function bulkUpdate(d, ids, patch) { for (const id of ids) updateTask(d, id, patch); }

/** The next occurrence of a repeating task that has just been finished. */
function repeatTask(d, t) {
  const next = nextOccurrence(t, d.now.slice(0, 10));
  if (!next) return null;
  const project = d.project(t.projectId);
  const id = addTask(d, {
    projectId: t.projectId, title: t.title, description: t.description, type: t.type, priority: t.priority, assignee: t.assignee, labels: t.labels,
    start: next.start, due: next.due, estimate: t.estimate, points: t.points, parent: t.parent, recur: t.recur, fields: t.fields,
    checklist: t.checklist.map((c) => ({ text: c.text, done: false })), links: t.links, order: t.order + 0.5, status: project.statuses[0].id,
  });
  const done = d.edit('tasks', t.id);
  done.recur = null; // the repetition now belongs to the new one
  return id;
}

/** A group is done when all of its subtasks are done, and under way when any of them is. */
function syncParents(d, id) {
  for (let t = d.task(id), guard = 0; t && t.parent && guard < 50; guard++) {
    const parent = d.task(t.parent);
    if (!parent || parent.deletedAt) break;
    const project = d.project(parent.projectId);
    const kids = d.childrenOf(parent.id);
    const cats = kids.map((k) => statusOf(project, k).category);
    const want = cats.every((c) => c === 'done') ? 'done' : cats.some((c) => c !== 'todo') ? 'doing' : statusOf(project, parent).category === 'done' ? 'todo' : null;
    const have = statusOf(project, parent).category;
    if (want && want !== have && !(want === 'doing' && have === 'doing')) {
      const target = project.statuses.find((s) => s.category === want) || project.statuses[0];
      const p = d.edit('tasks', parent.id);
      p.history = [...p.history, { at: d.now, by: d.by, field: 'status', from: statusOf(project, parent).name, to: target.name }].slice(-200);
      p.status = target.id; p.updatedAt = d.now;
      p.completedAt = target.category === 'done' ? d.now : null;
    }
    t = d.task(parent.id);
  }
}

/** The project's own rules: "when this happens, do that". */
function runRules(d, id, event, value, depth = 1) {
  const t = d.task(id);
  const project = t && d.project(t.projectId);
  if (!project) return;
  for (const rule of project.rules) {
    if (!rule.on || rule.when.event !== event) continue;
    if (rule.when.value && rule.when.value !== value) continue;
    const patch = {};
    for (const a of rule.then) {
      if (a.set === 'status' && project.statuses.some((s) => s.id === a.value)) patch.status = a.value;
      else if (a.set === 'assignee') patch.assignee = d.get('people', a.value) ? a.value : null;
      else if (a.set === 'priority' && PRIORITIES.some((p) => p.id === a.value)) patch.priority = a.value;
      else if (a.set === 'label' && d.get('labels', a.value)) patch.labels = [...new Set([...(patch.labels || d.task(id).labels), a.value])];
      else if (a.set === 'progress') patch.progress = Number(a.value) || 0;
      else if (a.set === 'due') patch.due = addDays(d.now.slice(0, 10), Number(a.value) || 0);
      else if (a.set === 'comment' && a.value) patch.comments = [...d.task(id).comments, { id: newId('m'), author: null, at: d.now, text: String(a.value) }];
    }
    updateTask(d, id, patch, depth);
  }
}

/** Put tasks in the bin, with their subtasks. They can be restored. */
export function deleteTasks(d, ids) {
  const index = new Index(d.s);
  const all = new Set();
  for (const id of ids) { const t = index.task(id); if (t && !t.deletedAt) { all.add(id); for (const c of index.descendants(id)) all.add(c.id); } }
  for (const id of all) { const t = d.edit('tasks', id); t.deletedAt = d.now; }
  for (const id of ids) { const t = d.task(id); if (t && all.has(id)) d.log('deleted', `deleted ${index.key(t)} ${t.title}`, { taskId: id, projectId: t.projectId }); }
  return all.size;
}
export function restoreTask(d, id) {
  const t = d.task(id);
  if (!t || !t.deletedAt) return;
  const stamp = t.deletedAt;
  const back = new Set([id]);
  for (let grew = true; grew;) { grew = false; for (const x of d.all('tasks')) if (x.deletedAt === stamp && x.parent && back.has(x.parent) && !back.has(x.id)) { back.add(x.id); grew = true; } }
  for (const x of back) d.edit('tasks', x).deletedAt = null;
  const parent = t.parent && d.task(t.parent);
  if (parent && parent.deletedAt) d.edit('tasks', id).parent = null;
  d.log('restored', `restored ${t.title}`, { taskId: id, projectId: t.projectId });
}
/** Remove binned tasks for good. With no ids, empties the bin. */
export function purgeTasks(d, ids = null) {
  const gone = new Set(d.all('tasks').filter((t) => t.deletedAt && (!ids || ids.includes(t.id))).map((t) => t.id));
  if (!gone.size) return 0;
  for (const t of d.all('tasks')) {
    if (gone.has(t.id)) continue;
    if (t.deps.some((x) => gone.has(x.id))) d.edit('tasks', t.id).deps = t.deps.filter((x) => !gone.has(x.id));
    if (t.parent && gone.has(t.parent)) d.edit('tasks', t.id).parent = null;
  }
  for (const id of gone) d.remove('tasks', id);
  return gone.size;
}

function renumber(d, projectId, parent, ordered) {
  ordered.forEach((x, i) => { if (x.order !== i + 1 || (x.parent || null) !== parent) { const e = d.edit('tasks', x.id); e.order = i + 1; e.parent = parent; } });
}
/** Move a task in the outline: under `parent` (null for the top level), at position `index` among its new siblings. */
export function moveTask(d, id, { parent = null, index = null } = {}) {
  const t = d.task(id);
  if (!t) return;
  if (parent) {
    const p = d.task(parent);
    if (!p || p.projectId !== t.projectId) throw new Error('A subtask must be in the same project as its parent.');
    for (let a = p; a; a = a.parent ? d.task(a.parent) : null) if (a.id === id) throw new Error('A task cannot be moved under one of its own subtasks.');
    if (p.type === 'milestone') throw new Error('A milestone cannot have subtasks.');
  }
  const oldParent = t.parent || null;
  const siblings = d.all('tasks').filter((x) => x.projectId === t.projectId && !x.deletedAt && (x.parent || null) === parent && x.id !== id).sort((a, b) => a.order - b.order);
  const at = index == null ? siblings.length : Math.max(0, Math.min(siblings.length, index));
  siblings.splice(at, 0, t);
  renumber(d, t.projectId, parent, siblings);
  if (oldParent !== parent) {
    const e = d.edit('tasks', id);
    e.history = [...e.history, { at: d.now, by: d.by, field: 'parent', from: label(d, 'parent', oldParent), to: label(d, 'parent', parent) }].slice(-200);
    if (d.project(t.projectId).autoParent) { syncParents(d, id); }
  }
}
/** Make a task a subtask of the one above it. Returns false when there is nothing above to go under. */
export function indentTask(d, id) {
  const t = d.task(id);
  const sibs = d.all('tasks').filter((x) => x.projectId === t.projectId && !x.deletedAt && (x.parent || null) === (t.parent || null)).sort((a, b) => a.order - b.order);
  const above = sibs[sibs.findIndex((x) => x.id === id) - 1];
  if (!above || above.type === 'milestone') return false;
  moveTask(d, id, { parent: above.id });
  return true;
}
/** Move a subtask out one level, to just below its parent. */
export function outdentTask(d, id) {
  const t = d.task(id);
  const parent = t.parent && d.task(t.parent);
  if (!parent) return false;
  const sibs = d.all('tasks').filter((x) => x.projectId === t.projectId && !x.deletedAt && (x.parent || null) === (parent.parent || null) && x.id !== id).sort((a, b) => a.order - b.order);
  moveTask(d, id, { parent: parent.parent || null, index: sibs.findIndex((x) => x.id === parent.id) + 1 });
  return true;
}
/** Board: put a card in a column, just before another card (or at the end). */
export function boardMove(d, id, statusId, beforeId = null) {
  const t = d.task(id);
  if (!t) return;
  if (statusId && statusId !== t.status) updateTask(d, id, { status: statusId });
  const col = d.all('tasks').filter((x) => x.projectId === t.projectId && !x.deletedAt && x.status === d.task(id).status && x.id !== id).sort((a, b) => a.rank - b.rank);
  const at = beforeId ? col.findIndex((x) => x.id === beforeId) : -1;
  col.splice(at < 0 ? col.length : at, 0, d.task(id));
  col.forEach((x, i) => { if (x.rank !== i + 1) d.edit('tasks', x.id).rank = i + 1; });
}
export function duplicateTask(d, id, { parent, deep = true, title } = {}) {
  const t = d.task(id);
  if (!t) return null;
  const copy = addTask(d, {
    ...t, title: title || `${t.title} (copy)`, parent: parent === undefined ? t.parent : parent, order: parent === undefined ? t.order + 0.5 : undefined, rank: undefined,
    comments: [], time: [], history: [], checklist: t.checklist.map((c) => ({ ...c, id: undefined })), links: t.links.map((l) => ({ ...l, id: undefined })),
  });
  if (deep) for (const c of d.childrenOf(id)) duplicateTask(d, c.id, { parent: copy, title: c.title });
  if (parent === undefined) renumber(d, t.projectId, t.parent || null, d.all('tasks').filter((x) => x.projectId === t.projectId && !x.deletedAt && (x.parent || null) === (t.parent || null)).sort((a, b) => a.order - b.order));
  return copy;
}
/** Move a task and its subtasks to another project. They get new numbers there. */
export function moveToProject(d, id, projectId) {
  const t = d.task(id);
  const from = d.project(t.projectId), to = d.project(projectId);
  if (!to || to.id === from.id) return;
  const index = new Index(d.s);
  const group = [t, ...index.descendants(id)];
  const p = d.edit('projects', projectId);
  const top = maxOf(d.all('tasks').filter((x) => x.projectId === projectId && !x.parent), (x) => x.order);
  for (const x of group) {
    const e = d.edit('tasks', x.id);
    const was = statusOf(from, x);
    e.status = (to.statuses.find((s) => s.name.toLowerCase() === was.name.toLowerCase()) || to.statuses.find((s) => s.category === was.category) || to.statuses[0]).id;
    e.projectId = projectId; e.number = p.nextNumber++; e.sprint = null; e.fields = {};
    if (x.id === id) { e.parent = null; e.order = top + 1; }
    e.updatedAt = d.now;
  }
  d.log('moved', `moved ${t.title} from ${from.name} to ${to.name}`, { taskId: id, projectId });
}

// ---- dependencies -----------------------------------------------------------------
/** Make `succId` wait for `predId`. Throws with the reason when that is not possible. */
export function addDependency(d, succId, predId, type = 'FS', lag = 0) {
  const problem = dependencyProblem(new Index(d.s), succId, predId);
  if (problem) throw new Error(problem);
  const t = d.edit('tasks', succId);
  t.deps = [...t.deps.filter((x) => x.id !== predId), { id: predId, type, lag: Math.round(lag) || 0 }];
  t.updatedAt = d.now;
  if (d.project(t.projectId).autoSchedule) applySchedule(d, t.projectId);
}
export function removeDependency(d, succId, predId) {
  const t = d.edit('tasks', succId);
  t.deps = t.deps.filter((x) => x.id !== predId);
  t.updatedAt = d.now;
}

// ---- comments, time, checklist ------------------------------------------------------
export function addComment(d, id, text) {
  const t = d.edit('tasks', id);
  const c = { id: newId('m'), author: d.by, at: d.now, text: String(text).slice(0, 10000) };
  t.comments = [...t.comments, c]; t.updatedAt = d.now;
  d.log('comment', `commented on ${t.title}`, { taskId: id, projectId: t.projectId });
  return c.id;
}
export function logTime(d, id, { date, hours, note = '', person } = {}) {
  const t = d.edit('tasks', id);
  const e = { id: newId('h'), person: person === undefined ? d.by : person, date, hours: Math.round(Math.max(0, Number(hours) || 0) * 100) / 100, note: String(note).slice(0, 300) };
  if (!e.hours) return null;
  t.time = [...t.time, e]; t.updatedAt = d.now;
  return e.id;
}

// ---- sprints ----------------------------------------------------------------------
const sprintTotals = (d, sprint) => {
  const project = d.project(sprint.projectId);
  const tasks = d.tasksOf(sprint.projectId).filter((t) => t.sprint === sprint.id);
  const done = tasks.filter((t) => isDone(project, t));
  const pts = (list) => list.reduce((n, t) => n + (t.points || 0), 0);
  return { tasks: tasks.length, points: pts(tasks), doneTasks: done.length, donePoints: pts(done), open: tasks.filter((t) => !isDone(project, t)) };
};
export function addSprint(d, projectId, input = {}) {
  const n = d.all('sprints').filter((s) => s.projectId === projectId).length + 1;
  const s = normaliseSprint({ ...input, id: undefined, projectId, name: input.name || `Sprint ${n}`, state: 'planned' });
  d.add('sprints', s);
  return s.id;
}
export function updateSprint(d, id, patch) {
  const s = d.edit('sprints', id);
  for (const k of ['name', 'goal', 'start', 'end']) if (patch[k] !== undefined) s[k] = patch[k];
  Object.assign(s, normaliseSprint(s));
}
export function startSprint(d, id) {
  const s = d.get('sprints', id);
  if (d.all('sprints').some((x) => x.projectId === s.projectId && x.state === 'active')) throw new Error('Another sprint is still running in this project. Complete it first.');
  if (!s.start || !s.end) throw new Error('Give the sprint a start and an end date first.');
  const e = d.edit('sprints', id);
  const tot = sprintTotals(d, s);
  e.state = 'active'; e.scope = { tasks: tot.tasks, points: tot.points };
  d.log('sprint', `started ${s.name}`, { projectId: s.projectId });
}
/** Close a sprint. Unfinished tasks go to `moveTo` (another sprint's id) or back to the backlog. */
export function completeSprint(d, id, moveTo = null) {
  const s = d.get('sprints', id);
  const tot = sprintTotals(d, s);
  const e = d.edit('sprints', id);
  e.state = 'done'; e.completedAt = d.now;
  e.result = { tasks: tot.tasks, points: tot.points, doneTasks: tot.doneTasks, donePoints: tot.donePoints };
  const target = moveTo && d.get('sprints', moveTo) && d.get('sprints', moveTo).state !== 'done' ? moveTo : null;
  for (const t of tot.open) updateTask(d, t.id, { sprint: target });
  d.log('sprint', `completed ${s.name}: ${tot.doneTasks} of ${tot.tasks} tasks done`, { projectId: s.projectId });
  return tot.open.length;
}
export function deleteSprint(d, id) {
  for (const t of d.all('tasks')) if (t.sprint === id) d.edit('tasks', t.id).sprint = null;
  d.remove('sprints', id);
}

// ---- people and labels --------------------------------------------------------------
export function addPerson(d, input = {}) {
  const p = normalisePerson({ ...input, id: undefined, colour: input.colour || COLOURS[d.all('people').length % COLOURS.length] });
  d.add('people', p);
  if (!d.s.settings.me) d.settings({ me: p.id });
  return p.id;
}
export function updatePerson(d, id, patch) { Object.assign(d.edit('people', id), normalisePerson({ ...d.get('people', id), ...patch, id })); }
export function removePerson(d, id) {
  for (const t of d.all('tasks')) if (t.assignee === id) d.edit('tasks', t.id).assignee = null;
  for (const p of d.all('projects')) if (p.lead === id) d.edit('projects', p.id).lead = null;
  d.remove('people', id);
  if (d.s.settings.me === id) d.settings({ me: (d.all('people')[0] || {}).id || null });
}
export function addLabel(d, input = {}) {
  const existing = d.all('labels').find((l) => l.name.toLowerCase() === String(input.name || '').trim().toLowerCase());
  if (existing) return existing.id;
  const l = normaliseLabel({ ...input, id: undefined, colour: input.colour || COLOURS[(d.all('labels').length + 3) % COLOURS.length] });
  d.add('labels', l);
  return l.id;
}
export function updateLabel(d, id, patch) { Object.assign(d.edit('labels', id), normaliseLabel({ ...d.get('labels', id), ...patch, id })); }
export function removeLabel(d, id) {
  for (const t of d.all('tasks')) if (t.labels.includes(id)) d.edit('tasks', t.id).labels = t.labels.filter((l) => l !== id);
  d.remove('labels', id);
}

// ---- saved filters ----------------------------------------------------------------
export function saveFilter(d, name, query, id = null) {
  if (id && d.get('filters', id)) { const f = d.edit('filters', id); f.name = name; f.query = query; return id; }
  const f = { id: newId('q'), name: String(name).slice(0, 80) || 'Filter', query };
  d.add('filters', f);
  return f.id;
}
export const deleteFilter = (d, id) => d.remove('filters', id);
