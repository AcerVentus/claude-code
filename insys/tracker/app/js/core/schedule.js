// Scheduling: keeping tasks in step with what they depend on, and finding the
// critical path. All counting is in working days, through the workspace calendar.
import { Index } from './store.js';
import { minDate, maxDate } from './dates.js';

const isMs = (t) => t.type === 'milestone';

/**
 * A milestone marks a moment, not a day of work. One that waits for other work sits at the
 * end of its day: it may share the last day of that work, and what follows it starts the next
 * working day. One that waits for nothing (a kick-off) sits at the start of its day, and what
 * follows it may start that same day.
 */
const opensDay = (index, t) => isMs(t) && !t.deps.some((d) => { const p = index.task(d.id); return p && !p.deletedAt; });

/** The earliest day a task may start, given one thing it depends on. `gap` is 0 when both may share a day, otherwise 1. */
export function earliestStart(cal, pred, gap, days, selfMs, type, lag) {
  switch (type) {
    case 'SS': return cal.add(pred.start, lag);
    case 'FF': { const due = cal.add(pred.due, lag); return selfMs ? due : cal.begin(due, days); }
    case 'SF': { const due = cal.add(pred.start, lag); return selfMs ? due : cal.begin(due, days); }
    default: return cal.add(pred.due, gap + lag);
  }
}
/** The latest day a task may finish without pushing the one that depends on it past its own latest dates. */
function latestFinish(cal, succLate, gap, days, selfMs, type, lag) {
  switch (type) {
    case 'SS': { const start = cal.add(succLate.start, -lag); return selfMs ? start : cal.end(start, days); }
    case 'FF': return cal.add(cal.snap(succLate.due, -1), -lag);
    case 'SF': { const start = cal.add(cal.snap(succLate.due, -1), -lag); return selfMs ? start : cal.end(start, days); }
    default: return cal.add(cal.snap(succLate.start, -1), -(gap + lag));
  }
}

/**
 * Would making `succId` depend on `predId` be a mistake? Returns the reason in words, or null when it is fine.
 */
export function dependencyProblem(index, succId, predId) {
  if (succId === predId) return 'A task cannot depend on itself.';
  const succ = index.task(succId), pred = index.task(predId);
  if (!succ || !pred) return 'That task no longer exists.';
  if (index.ancestors(succ).some((a) => a.id === predId) || index.ancestors(pred).some((a) => a.id === succId)) return 'A task cannot depend on its own subtask or parent.';
  // Walk everything the other task already depends on; meeting this task there would close a loop.
  // A group stands for its subtasks, so the walk also follows parents and subtasks.
  const seen = new Set(), stack = [pred];
  while (stack.length) {
    const t = stack.pop();
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    if (t.id === succId) return 'That would make a loop: these tasks would end up waiting for each other.';
    for (const d of t.deps) { const p = index.task(d.id); if (p && !p.deletedAt) stack.push(p); }
    for (const a of index.ancestors(t)) for (const d of a.deps) { const p = index.task(d.id); if (p && !p.deletedAt) stack.push(p); }
    for (const c of index.children(t.id)) stack.push(c);
  }
  if (index.descendants(succId).some((c) => seen.has(c.id))) return 'That would make a loop: these tasks would end up waiting for each other.';
  return null;
}

/**
 * Works out which tasks of a project must move so that every dependency holds.
 * mode 'push' only moves tasks later, and only those that start too early.
 * mode 'tighten' also pulls tasks earlier, so each starts as soon as it is allowed to.
 * Finished tasks never move. Returns a Map of task id -> { start, due }.
 */
export function planSchedule(state, projectId, mode = 'push') {
  const index = new Index(state);
  const cal = index.cal;
  const tasks = index.tasksOf(projectId);
  const cur = new Map(); // changed leaf spans
  const leafSpan = (t) => cur.get(t.id) || { start: t.start || t.due, due: t.due || t.start };
  const span = (t) => {
    const kids = index.children(t.id);
    if (!kids.length) return leafSpan(t);
    let start = null, due = null;
    for (const k of kids) { const s = span(k); start = minDate(start, s.start); due = maxDate(due, s.due); }
    return start || due ? { start: start || due, due: due || start } : leafSpan(t);
  };
  const shiftLeaf = (t, to) => {
    const s = leafSpan(t);
    if (!s.start || index.done(t)) return;
    const days = isMs(t) ? 1 : cal.count(cal.snap(s.start), cal.snap(s.due, -1) < cal.snap(s.start) ? cal.snap(s.start) : s.due) || 1;
    const start = cal.snap(to);
    cur.set(t.id, { start, due: isMs(t) ? start : cal.end(start, days) });
  };
  const withDeps = tasks.filter((t) => t.deps.length);
  for (let round = 0; round < tasks.length + 3; round++) {
    let moved = false;
    for (const t of withDeps) {
      const s = span(t);
      if (!s.start) continue;
      const kids = index.children(t.id);
      if (!kids.length && index.done(t)) continue;
      const days = Math.max(1, cal.count(s.start, s.due));
      let need = null;
      for (const dep of t.deps) {
        const p = index.task(dep.id);
        if (!p || p.deletedAt) continue;
        const ps = p.projectId === projectId ? span(p) : index.rollup(p);
        if (!ps.start) continue;
        need = maxDate(need, earliestStart(cal, ps, isMs(t) || opensDay(index, p) ? 0 : 1, days, isMs(t), dep.type, dep.lag));
      }
      if (!need || (mode === 'push' ? cal.snap(s.start) >= need : cal.snap(s.start) === need)) continue;
      if (!kids.length) shiftLeaf(t, need);
      else {
        const delta = cal.between(cal.snap(s.start), need);
        for (const leaf of index.descendants(t.id)) if (!index.isSummary(leaf.id)) { const ls = leafSpan(leaf); if (ls.start) shiftLeaf(leaf, cal.add(ls.start, delta)); }
      }
      moved = true;
    }
    if (!moved) break;
  }
  for (const [id, s] of [...cur]) { const t = index.task(id); if ((t.start || t.due) === s.start && (t.due || t.start) === s.due) cur.delete(id); }
  return cur;
}

/** Applies planSchedule inside a draft. Returns how many tasks moved. */
export function applySchedule(d, projectId, mode = 'push') {
  const plan = planSchedule(d.s, projectId, mode);
  for (const [id, s] of plan) {
    const t = d.edit('tasks', id);
    // A task that only had a due date (or only a start) still has only that after it moves.
    if (t.start || !t.due) t.start = s.start;
    if (t.due || !t.start) t.due = s.due;
    t.updatedAt = d.now;
  }
  return plan.size;
}

/**
 * The critical path of a project: the chain of tasks that decides when the project ends.
 * Returns { end, slack: Map(id -> spare working days), critical: Set(id) }.
 * A task is critical when it has no spare days: any delay to it delays the end of the project.
 */
export function criticalPath(index, projectId) {
  const cal = index.cal;
  const tasks = index.tasksOf(projectId).filter((t) => index.rollup(t).start);
  let end = null;
  for (const t of tasks) end = maxDate(end, index.rollup(t).due);
  const late = new Map();
  const visiting = new Set();
  const lateOf = (t) => {
    if (late.has(t.id)) return late.get(t.id);
    if (visiting.has(t.id)) return { start: end, due: end }; // a loop in old data: do not hang
    visiting.add(t.id);
    const s = index.rollup(t);
    const days = Math.max(1, cal.count(s.start, s.due));
    let due = end;
    for (const next of index.successors.get(t.id) || []) {
      if (next.task.projectId !== projectId || !index.rollup(next.task).start) continue;
      const nl = lateOf(next.task);
      due = minDate(due, latestFinish(cal, nl, isMs(next.task) || opensDay(index, t) ? 0 : 1, days, isMs(t), next.type, next.lag));
    }
    const parent = index.parentOf(t);
    if (parent && index.rollup(parent).start) due = minDate(due, lateOf(parent).due);
    const res = { due, start: isMs(t) ? due : cal.begin(due, days) };
    visiting.delete(t.id);
    late.set(t.id, res);
    return res;
  };
  const slack = new Map(), critical = new Set();
  for (const t of tasks) {
    if (index.isSummary(t.id)) continue;
    const s = index.rollup(t);
    slack.set(t.id, cal.between(cal.snap(s.due, -1), cal.snap(lateOf(t).due, -1)));
  }
  // A group has as much room as its tightest subtask.
  const groupSlack = (t) => {
    if (slack.has(t.id)) return slack.get(t.id);
    let least = null;
    for (const k of index.children(t.id)) { const v = groupSlack(k); if (v != null && (least == null || v < least)) least = v; }
    if (least != null) slack.set(t.id, least);
    return least;
  };
  for (const t of tasks) { const v = groupSlack(t); if (v != null && v <= 0) critical.add(t.id); }
  return { end, slack, critical };
}
