// Every change the window can make to a project, as plain functions on the project data.
// They are called inside Store.commit(), on a copy; throwing an OpError leaves the project as it
// was and gives the window a sentence to show.
import { newTask, newLink, newResource, newAssignment, newCalendar, nowStamp, BASELINES, CONSTRAINTS, TASK_TYPES, ACCRUALS, RESOURCE_TYPES } from './model.js';
import { outline, isAbove } from './outline.js';
import { schedule, findCycle, buildCalendars } from './schedule.js';
import { figures } from './cost.js';
import { parseMoment, iso, DAY, dayOf, timeOf } from './time.js';
import { parseLinks, parseDuration, formatLink } from './duration.js';
import { tidyHours, flattenExceptions } from './calendar.js';

export class OpError extends Error {}
const fail = (text) => { throw new OpError(text); };

const rowOf = (doc, id) => { const i = doc.tasks.findIndex((t) => t.id === id); if (i < 0) fail('That task is no longer in the project.'); return i; };
const taskOf = (doc, id) => doc.tasks[rowOf(doc, id)];
const resOf = (doc, id) => doc.resources.find((r) => r.id === id) || fail('That resource is no longer in the project.');
const workResource = (doc, a) => { const r = doc.resources.find((x) => x.id === a.resource); return r && r.type === 'work'; };
const workAssignments = (doc, taskId) => doc.assignments.filter((a) => a.task === taskId && workResource(doc, a) && a.units > 0);

/** A date as typed (a day, or a day and time) to "YYYY-MM-DDTHH:MM"; a day alone gets the given time of day. */
export function stamp(value, clock) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  const m = parseMoment(text);
  if (m == null) fail(`"${text}" is not a date.`);
  return iso(/[T ]\d{2}:\d{2}/.test(text) ? m : dayOf(m) * DAY + clock);
}

// ---- the outline ---------------------------------------------------------------------------
/** Rows of the selected tasks that do not sit under another selected task, top to bottom. */
function topRows(doc, ids) {
  const o = outline(doc.tasks), want = new Set(ids);
  const rows = [];
  for (let i = 0; i < doc.tasks.length; i++) {
    if (!want.has(doc.tasks[i].id)) continue;
    let covered = false;
    for (let p = o.parent[i]; p >= 0; p = o.parent[p]) if (want.has(doc.tasks[p].id)) { covered = true; break; }
    if (!covered) rows.push(i);
  }
  return { rows, o };
}
function fixLevels(doc) {
  let prev = -1;
  for (const t of doc.tasks) { t.level = Math.max(0, Math.min(t.level, prev + 1)); prev = t.level; }
}
/**
 * After the outline changes: a task that has become a summary gives up what only a plain task can
 * have, and links that no longer make sense are dropped. Returns sentences about what was removed.
 */
export function tidyOutline(doc) {
  fixLevels(doc);
  const o = outline(doc.tasks), notes = [];
  const before = doc.assignments.length;
  doc.assignments = doc.assignments.filter((a) => { const i = o.index.get(a.task); return i != null && !o.summary[i]; });
  if (doc.assignments.length < before) notes.push('Resources were taken off a task that is now a summary: a summary adds up the tasks under it.');
  const links = doc.links.length;
  doc.links = doc.links.filter((l) => {
    const a = o.index.get(l.from), b = o.index.get(l.to);
    if (a == null || b == null) return false;
    if (isAbove(o, a, b) || isAbove(o, b, a)) return false;
    if (o.summary[b] && (l.type === 'FF' || l.type === 'SF')) return false;
    return true;
  });
  for (const l of doc.links) if (l.lagPercent != null && o.summary[o.index.get(l.from)]) { l.lagPercent = null; }
  if (doc.links.length < links) notes.push('A link was removed: a summary cannot be linked to a task under it, and a link into a summary cannot be a finish link.');
  doc.tasks.forEach((t, i) => {
    if (!o.summary[i]) return;
    t.percent = 0; t.actualStart = null; t.actualFinish = null; t.resume = null;
    t.constraint = 'asap'; t.constraintDate = null; t.manual = false; t.manualStart = null; t.milestone = false; t.levelDelay = 0;
  });
  // links that now run in a circle through a summary: drop the newest until none is left
  for (let guard = 0; guard < doc.links.length + 1; guard++) {
    const cycle = findCycle(doc);
    if (!cycle) break;
    const inCycle = new Set(cycle);
    const o2 = outline(doc.tasks);
    const touches = (id) => { const i = o2.index.get(id); if (inCycle.has(id)) return true; for (let k = i + 1; k < o2.end[i]; k++) if (inCycle.has(doc.tasks[k].id)) return true; return false; };
    let at = -1;
    for (let k = doc.links.length - 1; k >= 0; k--) if (touches(doc.links[k].from) && touches(doc.links[k].to)) { at = k; break; }
    if (at < 0) break;
    doc.links.splice(at, 1);
    if (!notes.includes(CIRCLE_NOTE)) notes.push(CIRCLE_NOTE);
  }
  return notes;
}
const CIRCLE_NOTE = 'A link was removed because the tasks would have waited for each other in a circle.';

/** Add a task at row `at` (the end when left out). Returns its id. */
export function addTask(doc, input = {}, at = doc.tasks.length) {
  at = Math.max(0, Math.min(at, doc.tasks.length));
  const above = at > 0 ? doc.tasks[at - 1] : null, here = doc.tasks[at] || null;
  // a new row joins the tasks it lands among: under the same summary as the row it pushes down
  const level = input.level ?? (here ? here.level : above ? above.level : 0);
  const t = newTask({ ...input, level });
  if (t.duration === 0) t.milestone = false;
  for (const k of ['constraintDate', 'deadline', 'manualStart']) if (t[k]) t[k] = stamp(t[k], k === 'deadline' ? doc.settings.dayEnd : doc.settings.dayStart);
  doc.tasks.splice(at, 0, t);
  tidyOutline(doc);
  return t.id;
}
/** Delete tasks, each with everything under it. */
export function deleteTasks(doc, ids) {
  const { rows, o } = topRows(doc, ids);
  const gone = new Set();
  for (const i of rows) for (let k = i; k < o.end[i]; k++) gone.add(doc.tasks[k].id);
  if (!gone.size) return 0;
  doc.tasks = doc.tasks.filter((t) => !gone.has(t.id));
  doc.links = doc.links.filter((l) => !gone.has(l.from) && !gone.has(l.to));
  doc.assignments = doc.assignments.filter((a) => !gone.has(a.task));
  tidyOutline(doc);
  return gone.size;
}
/** Indent (+1) or outdent (-1) tasks, each with everything under it. */
export function shiftLevel(doc, ids, by) {
  const { rows, o } = topRows(doc, ids);
  let moved = 0;
  for (const i of rows) {
    const t = doc.tasks[i];
    if (by > 0 && (i === 0 || t.level > doc.tasks[i - 1].level)) continue; // already as deep as it can go
    if (by < 0 && t.level === 0) continue;
    for (let k = i; k < o.end[i]; k++) doc.tasks[k].level += by;
    moved++;
  }
  if (!moved) fail(by > 0 ? 'This task cannot be indented further: there is no task above it to sit under.' : 'This task is already at the top level.');
  return tidyOutline(doc);
}
/** Move tasks (each with everything under it) so that they sit before row `to`. */
export function moveTasks(doc, ids, to) {
  const { rows, o } = topRows(doc, ids);
  if (!rows.length) return [];
  const moving = new Set();
  const blocks = rows.map((i) => { const b = doc.tasks.slice(i, o.end[i]); for (const t of b) moving.add(t.id); return b; });
  to = Math.max(0, Math.min(to, doc.tasks.length));
  // the target counts in rows that stay
  let target = 0;
  for (let k = 0; k < to; k++) if (!moving.has(doc.tasks[k].id)) target++;
  const rest = doc.tasks.filter((t) => !moving.has(t.id));
  const next = rest[target] || null, prev = target > 0 ? rest[target - 1] : null;
  const level = next ? next.level : prev ? prev.level : 0;
  for (const b of blocks) { const d = level - b[0].level; for (const t of b) t.level = Math.max(0, t.level + d); }
  rest.splice(target, 0, ...blocks.flat());
  doc.tasks = rest;
  return tidyOutline(doc);
}

// ---- one task's fields ---------------------------------------------------------------------
const SUMMARY_NO = 'A summary task takes this from the tasks under it. Change those instead.';
function setDuration(doc, t, minutes) {
  minutes = Math.max(0, Math.round(minutes));
  const list = workAssignments(doc, t.id);
  if (t.type === 'work' && minutes > 0) for (const a of list) { const work = a.work > 0 ? a.work : Math.round(t.duration * a.units); a.work = work; a.units = Math.round((work / minutes) * 10000) / 10000 || a.units; }
  else for (const a of list) a.work = Math.round(minutes * a.units);
  t.duration = minutes;
  if (minutes === 0) { t.elapsed = false; }
}
/** Keep a task's length in step with the people on it: it is as long as the longest of them needs. */
function syncDuration(doc, t) {
  if (t.type === 'duration' || t.elapsed) return;
  const list = workAssignments(doc, t.id);
  if (!list.length) return;
  let longest = 0;
  for (const a of list) { if (!(a.work > 0)) a.work = Math.round(t.duration * a.units); longest = Math.max(longest, Math.round(a.work / a.units)); }
  t.duration = longest;
}

/**
 * Change fields of a task. `patch` may hold stored fields as they are, and these typed ones:
 *   duration: { minutes, unit, elapsed, estimated }   start / finish: a date (sets a constraint, as typing a date does in any scheduler)
 *   percent, actualStart, actualFinish, resume          predecessors / successors / resources: text as shown in the table
 *   work: minutes of work in all
 */
export function setTask(doc, id, patch) {
  const i = rowOf(doc, id), t = doc.tasks[i];
  const o = outline(doc.tasks), summary = o.summary[i], S = doc.settings;
  const notes = [];
  const live = () => schedule(doc);
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case 'name': t.name = String(value ?? '').slice(0, 1000); break;
      case 'notes': t.notes = String(value ?? '').slice(0, 20000); break;
      case 'wbs': t.wbs = String(value ?? '').trim().slice(0, 80) || null; break;
      case 'code': t.code = String(value ?? '').trim().slice(0, 80); break;
      case 'collapsed': t.collapsed = !!value; break;
      case 'priority': { const n = Math.round(Number(value)); if (!Number.isFinite(n) || n < 0 || n > 1000) fail('Priority is a number from 0 to 1000.'); t.priority = n; break; }
      case 'fixedCost': { const n = Number(value); if (!Number.isFinite(n) || n < 0) fail('A cost cannot be less than nothing.'); t.fixedCost = n; break; }
      case 'fixedAccrual': if (!ACCRUALS[value]) fail('Costs fall due at the start, at the end, or evenly along the task.'); t.fixedAccrual = value; break;
      case 'calendar': if (value && !doc.calendars.some((c) => c.id === value)) fail('That calendar is no longer in the project.'); t.calendar = value || null; break;
      case 'ignoreResCal': t.ignoreResCal = !!value; break;
      case 'effort': t.effort = !!value; break;
      case 'estimated': t.estimated = !!value; break;
      case 'type': if (!TASK_TYPES[value]) fail('A task is fixed units, fixed duration or fixed work.'); if (summary) fail(SUMMARY_NO); t.type = value; if (value !== 'duration') syncDuration(doc, t); break;
      case 'milestone': if (summary) fail(SUMMARY_NO); t.milestone = !!value; break;
      case 'duration': {
        if (summary) fail(SUMMARY_NO);
        const d = value;
        if (!d || !Number.isFinite(d.minutes) || d.minutes < 0) fail('A duration looks like "5d", "2w", "4h" or "3ed" for days round the clock.');
        if (d.elapsed && workAssignments(doc, id).length && d.minutes > 0) notes.push('This task now runs round the clock; the people on it are costed for their share of that time.');
        t.unit = d.unit || t.unit; t.elapsed = !!d.elapsed && d.minutes > 0; t.estimated = !!d.estimated;
        setDuration(doc, t, d.minutes);
        break;
      }
      case 'work': {
        if (summary) fail(SUMMARY_NO);
        const list = workAssignments(doc, id);
        if (!list.length) fail('Work comes from the people on a task. Assign someone first.');
        const want = Math.max(0, Math.round(Number(value)));
        if (!Number.isFinite(want)) fail('Work is a number of hours, such as "40h".');
        const now = list.reduce((sum, a) => sum + (a.work > 0 ? a.work : Math.round(t.duration * a.units)), 0);
        if (t.type === 'duration' && t.duration > 0) {
          // the dates stay: everyone works a larger or smaller share of their time
          for (const a of list) { const share = now > 0 ? (a.work > 0 ? a.work : t.duration * a.units) / now : 1 / list.length; a.work = Math.round(want * share); a.units = Math.round((a.work / t.duration) * 10000) / 10000; }
        } else {
          for (const a of list) { const share = now > 0 ? (a.work > 0 ? a.work : t.duration * a.units) / now : 1 / list.length; a.work = Math.round(want * share); }
          t.duration = Math.max(...list.map((a) => Math.round(a.work / a.units)));
        }
        break;
      }
      case 'constraint': {
        if (summary) fail(SUMMARY_NO);
        if (!CONSTRAINTS[value]) fail('That is not a kind of constraint.');
        t.constraint = value;
        if (value === 'asap' || value === 'alap') t.constraintDate = null;
        else if (!t.constraintDate && !('constraintDate' in patch)) {
          // a dated constraint without a date takes the task's present date
          const r = live().rows[i];
          t.constraintDate = iso(value[0] === 'f' || value === 'mfo' ? r.finish : r.start);
        }
        break;
      }
      case 'constraintDate': {
        if (summary) fail(SUMMARY_NO);
        const kind = patch.constraint || t.constraint;
        if (kind === 'asap' || kind === 'alap') { if (value) fail('Choose the kind of constraint first: "as soon as possible" has no date.'); t.constraintDate = null; break; }
        const finishSide = kind === 'fnet' || kind === 'fnlt' || kind === 'mfo';
        const at = stamp(value, finishSide ? S.dayEnd : S.dayStart);
        if (!at) { t.constraint = 'asap'; t.constraintDate = null; } else t.constraintDate = at;
        break;
      }
      case 'deadline': if (summary) fail(SUMMARY_NO); t.deadline = stamp(value, S.dayEnd); break;
      case 'manual': {
        if (summary) fail(SUMMARY_NO);
        if (value) { t.manual = true; if (!t.manualStart) t.manualStart = iso(live().rows[i].start); } else { t.manual = false; t.manualStart = null; }
        break;
      }
      case 'manualStart': if (summary) fail(SUMMARY_NO); t.manualStart = stamp(value, S.dayStart); if (!t.manualStart) t.manual = false; break;
      case 'start': {
        if (summary) fail(SUMMARY_NO);
        if (t.actualStart) fail('This task has started. Change its actual start instead.');
        const at = stamp(value, S.dayStart);
        if (t.manual) { if (!at) fail('A task placed by hand needs a start date.'); t.manualStart = at; }
        else if (!at) { t.constraint = 'asap'; t.constraintDate = null; }
        else { t.constraint = 'snet'; t.constraintDate = at; notes.push('The task now starts no earlier than that date. Clear the date to let its links place it again.'); }
        break;
      }
      case 'finish': {
        if (summary) fail(SUMMARY_NO);
        if (t.actualFinish) fail('This task has finished. Change its actual finish instead.');
        const at = stamp(value, S.dayEnd);
        if (!at) { if (!t.manual) { t.constraint = 'asap'; t.constraintDate = null; } break; }
        if (t.manual) {
          // a task placed by hand: the finish sets how long it is
          const sch = live(), cal = sch.scheduler.p[i].cal;
          const len = cal.work(sch.rows[i].start, parseMoment(at));
          if (!(len >= 0)) fail('The finish cannot be before the start.');
          setDuration(doc, t, len);
        } else { t.constraint = 'fnet'; t.constraintDate = at; notes.push('The task now finishes no earlier than that date. Clear the date to let its links place it again.'); }
        break;
      }
      case 'percent': {
        const p = Number(value);
        if (!Number.isFinite(p) || p < 0 || p > 100) fail('Percent complete is a number from 0 to 100.');
        if (summary) {
          if (p !== 0 && p !== 100) fail('Set the percent complete on the tasks under this summary. A summary can only be marked 0% or 100%, which marks everything under it.');
          for (let k = i + 1; k < o.end[i]; k++) if (!o.summary[k]) setProgress(doc, k, p, live);
        } else setProgress(doc, i, p, live);
        break;
      }
      case 'actualStart': {
        if (summary) fail(SUMMARY_NO);
        const at = stamp(value, S.dayStart);
        if (!at) { t.actualStart = null; t.actualFinish = null; t.resume = null; t.percent = 0; break; }
        if (t.actualFinish && parseMoment(at) > parseMoment(t.actualFinish)) fail('The actual start cannot be after the actual finish.');
        t.actualStart = at;
        break;
      }
      case 'actualFinish': {
        if (summary) fail(SUMMARY_NO);
        const at = stamp(value, S.dayEnd);
        if (!at) { t.actualFinish = null; if (t.percent >= 100) t.percent = 99; break; }
        if (!t.actualStart) t.actualStart = iso(Math.min(live().rows[i].start, parseMoment(at)));
        if (parseMoment(at) < parseMoment(t.actualStart)) fail('The actual finish cannot be before the actual start.');
        t.actualFinish = at; t.percent = 100; t.resume = null;
        break;
      }
      case 'resume': {
        if (summary) fail(SUMMARY_NO);
        const at = stamp(value, S.dayStart);
        if (at && !t.actualStart) fail('Only a task that has started can have a date for taking work up again.');
        t.resume = at;
        break;
      }
      case 'predecessors': setLinksText(doc, id, value, 'into'); break;
      case 'successors': setLinksText(doc, id, value, 'out'); break;
      case 'resources': { if (summary) fail('Resources go on the tasks under a summary, not on the summary.'); setResourcesText(doc, id, value); break; }
      default: fail(`"${key}" cannot be changed.`);
    }
  }
  if (!['asap', 'alap'].includes(t.constraint) && !t.constraintDate) { t.constraint = 'asap'; }
  if (['asap', 'alap'].includes(t.constraint)) t.constraintDate = null;
  return notes;
}
function setProgress(doc, i, percent, live) {
  const t = doc.tasks[i];
  if (percent <= 0) { t.percent = 0; t.actualStart = null; t.actualFinish = null; t.resume = null; return; }
  if (!t.actualStart) t.actualStart = iso(live().rows[i].start);
  if (percent >= 100) {
    t.percent = 100;
    if (!t.actualFinish) {
      // done: it ends where the rest of the work would have taken it
      t.percent = 99.999; t.actualFinish = null;
      const r = live().rows[i];
      t.percent = 100; t.actualFinish = iso(Math.max(r.finish, parseMoment(t.actualStart))); t.resume = null;
    }
  } else { t.percent = percent; t.actualFinish = null; }
}

// ---- links ---------------------------------------------------------------------------------
function checkLink(doc, o, link, ignoreId = null) {
  const a = o.index.get(link.from), b = o.index.get(link.to);
  if (a == null || b == null) fail('That task is no longer in the project.');
  if (a === b) fail('A task cannot be linked to itself.');
  if (isAbove(o, a, b) || isAbove(o, b, a)) fail('A summary task cannot be linked to a task under it.');
  if (o.summary[b] && (link.type === 'FF' || link.type === 'SF')) fail('A link into a summary task has to be finish-to-start or start-to-start.');
  if (link.lagPercent != null && o.summary[a]) fail('A lag given as a percentage needs a plain task before it, not a summary.');
  const others = doc.links.filter((l) => l.id !== ignoreId && l.id !== link.id);
  if (others.some((l) => l.from === link.from && l.to === link.to)) fail('These two tasks are already linked. Change that link instead.');
  const rest = { ...doc, links: others };
  if (findCycle(rest, [link])) fail('That link would make the tasks wait for each other in a circle.');
}
export function addLink(doc, input) {
  const link = newLink({ ...input, type: ['FS', 'SS', 'FF', 'SF'].includes(input.type) ? input.type : 'FS' });
  checkLink(doc, outline(doc.tasks), link);
  doc.links.push(link);
  return link.id;
}
export function updateLink(doc, id, patch) {
  const link = doc.links.find((l) => l.id === id) || fail('That link is no longer in the project.');
  const next = newLink({ ...link, ...patch });
  if (!['FS', 'SS', 'FF', 'SF'].includes(next.type)) fail('A link is FS, SS, FF or SF.');
  checkLink(doc, outline(doc.tasks), next, id);
  Object.assign(link, next);
}
export function removeLink(doc, id) { doc.links = doc.links.filter((l) => l.id !== id); }
/** Link tasks one after another, finish to start, in the order they sit in the table. */
export function linkTasks(doc, ids) {
  const want = new Set(ids);
  const rows = doc.tasks.filter((t) => want.has(t.id));
  if (rows.length < 2) fail('Select two or more tasks to link.');
  let added = 0;
  for (let k = 1; k < rows.length; k++) {
    const from = rows[k - 1].id, to = rows[k].id;
    if (doc.links.some((l) => (l.from === from && l.to === to))) continue;
    addLink(doc, { from, to });
    added++;
  }
  if (!added) fail('These tasks are already linked.');
  return added;
}
/** Remove the links between the selected tasks; with one task selected, all of its links. */
export function unlinkTasks(doc, ids) {
  const want = new Set(ids);
  const before = doc.links.length;
  doc.links = doc.links.filter((l) => (want.size === 1 ? !want.has(l.from) && !want.has(l.to) : !(want.has(l.from) && want.has(l.to))));
  return before - doc.links.length;
}
/** The Predecessors (or Successors) cell: "3, 5SS+2d". Row numbers count from 1. */
function setLinksText(doc, id, text, side) {
  const list = parseLinks(text, doc.settings);
  if (!list) fail('Links look like "3", "3SS", "3FS+2d" or "3FF-50%", with commas between them. The number is the task\'s row.');
  const seen = new Set();
  for (const l of list) {
    if (!Number.isInteger(l.row) || l.row < 1 || l.row > doc.tasks.length) fail(`There is no task in row ${l.row}.`);
    if (seen.has(l.row)) fail(`Row ${l.row} is listed twice.`);
    seen.add(l.row);
  }
  const keep = doc.links.filter((l) => (side === 'into' ? l.to !== id : l.from !== id));
  const old = doc.links.filter((l) => (side === 'into' ? l.to === id : l.from === id));
  doc.links = keep;
  for (const l of list) {
    const other = doc.tasks[l.row - 1].id;
    const from = side === 'into' ? other : id, to = side === 'into' ? id : other;
    const was = old.find((x) => x.from === from && x.to === to);
    addLink(doc, { id: was ? was.id : undefined, from, to, type: l.type, lag: l.lag, lagUnit: l.lagUnit, lagElapsed: l.lagElapsed, lagPercent: l.lagPercent });
  }
}
/** The text for the Predecessors or Successors cell. */
export function linksText(doc, id, side, index = null) {
  const idx = index || new Map(doc.tasks.map((t, i) => [t.id, i]));
  return doc.links.filter((l) => (side === 'into' ? l.to === id : l.from === id))
    .map((l) => ({ l, row: idx.get(side === 'into' ? l.from : l.to) + 1 })).sort((a, b) => a.row - b.row)
    .map(({ l, row }) => formatLink(row, l, doc.settings)).join(', ');
}

// ---- resources and assignments -------------------------------------------------------------
export function addResource(doc, input = {}, at = doc.resources.length) {
  const name = String(input.name ?? '').trim() || 'Resource';
  const r = newResource({ ...input, name });
  if (!RESOURCE_TYPES[r.type]) fail('A resource is work, material or cost.');
  doc.resources.splice(Math.max(0, Math.min(at, doc.resources.length)), 0, r);
  return r.id;
}
export function setResource(doc, id, patch) {
  const r = resOf(doc, id);
  const money = (v, what) => { const n = Number(v); if (!Number.isFinite(n) || n < 0) fail(`${what} cannot be less than nothing.`); return n; };
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case 'name': { const name = String(value ?? '').trim(); if (!name) fail('A resource needs a name.'); r.name = name.slice(0, 300); break; }
      case 'initials': r.initials = String(value ?? '').slice(0, 12); break;
      case 'group': r.group = String(value ?? '').slice(0, 200); break;
      case 'code': r.code = String(value ?? '').slice(0, 80); break;
      case 'email': r.email = String(value ?? '').slice(0, 200); break;
      case 'notes': r.notes = String(value ?? '').slice(0, 20000); break;
      case 'unitLabel': r.unitLabel = String(value ?? '').slice(0, 40); break;
      case 'max': { const n = Number(value); if (!Number.isFinite(n) || n < 0 || n > 1000) fail('Maximum units is a share of full time, such as 100% or 300% for a crew of three.'); if (r.type === 'work') r.max = n; break; }
      case 'rate': r.rate = money(value, 'A rate'); break;
      case 'overtime': r.overtime = money(value, 'A rate'); break;
      case 'perUse': r.perUse = money(value, 'A cost per use'); break;
      case 'accrual': if (!ACCRUALS[value]) fail('Costs fall due at the start, at the end, or evenly along the task.'); r.accrual = value; break;
      case 'calendar': if (value && !doc.calendars.some((c) => c.id === value)) fail('That calendar is no longer in the project.'); r.calendar = r.type === 'work' ? value || null : null; break;
      case 'type': {
        if (!RESOURCE_TYPES[value]) fail('A resource is work, material or cost.');
        if (value === r.type) break;
        r.type = value;
        r.max = value === 'work' ? 1 : 0;
        if (value !== 'work') r.calendar = null;
        // what its assignments mean changes with it
        for (const a of doc.assignments) {
          if (a.resource !== r.id) continue;
          const t = doc.tasks.find((x) => x.id === a.task);
          if (value === 'work') { a.units = 1; a.work = Math.round((t ? t.duration : 0) * a.units); a.cost = 0; } else { a.work = 0; a.units = value === 'material' ? 1 : 0; if (value !== 'cost') a.cost = 0; }
        }
        break;
      }
      default: fail(`"${key}" cannot be changed.`);
    }
  }
}
export function deleteResources(doc, ids) {
  const gone = new Set(ids);
  const touched = new Set(doc.assignments.filter((a) => gone.has(a.resource)).map((a) => a.task));
  doc.resources = doc.resources.filter((r) => !gone.has(r.id));
  doc.assignments = doc.assignments.filter((a) => !gone.has(a.resource));
  for (const id of touched) { const t = doc.tasks.find((x) => x.id === id); if (t) syncDuration(doc, t); }
}
export function moveResources(doc, ids, to) {
  const moving = doc.resources.filter((r) => ids.includes(r.id));
  let target = 0;
  for (let k = 0; k < Math.min(to, doc.resources.length); k++) if (!ids.includes(doc.resources[k].id)) target++;
  const rest = doc.resources.filter((r) => !ids.includes(r.id));
  rest.splice(target, 0, ...moving);
  doc.resources = rest;
}

/**
 * Put a resource on a task. For a person, `units` is the share of their time (1 is full time);
 * for a material it is the amount; for a cost resource give `cost`.
 * On an effort-driven task the work already planned is shared out, so the task gets shorter.
 */
export function assign(doc, taskId, resourceId, input = {}) {
  const i = rowOf(doc, taskId), t = doc.tasks[i], r = resOf(doc, resourceId);
  if (outline(doc.tasks).summary[i]) fail('Resources go on the tasks under a summary, not on the summary.');
  if (doc.assignments.some((a) => a.task === taskId && a.resource === resourceId)) fail(`${r.name} is already on this task.`);
  const a = newAssignment({ task: taskId, resource: resourceId, units: 1 });
  if (r.type === 'work') {
    const units = input.units ?? 1;
    if (!(units > 0) || units > 1000) fail('Units are a share of the person\'s time, such as 100% or 50%.');
    a.units = units;
    const others = workAssignments(doc, taskId);
    const shared = others.length > 0 && t.duration > 0 && !t.elapsed && t.type !== 'duration' && (t.effort || t.type === 'work');
    if (shared) {
      // the same work, more hands
      const total = others.reduce((sum, x) => sum + (x.work > 0 ? x.work : Math.round(t.duration * x.units)), 0);
      const allUnits = others.reduce((sum, x) => sum + x.units, 0) + units;
      const length = Math.max(1, Math.round(total / allUnits));
      for (const x of others) x.work = Math.round(length * x.units);
      a.work = Math.round(length * units);
      t.duration = length;
    } else a.work = Math.round(t.duration * units);
  } else if (r.type === 'material') {
    const units = input.units ?? 1;
    if (!(units >= 0)) fail('The amount of a material cannot be less than nothing.');
    a.units = units;
  } else {
    a.units = 0;
    const cost = Number(input.cost ?? 0);
    if (!Number.isFinite(cost) || cost < 0) fail('A cost cannot be less than nothing.');
    a.cost = cost;
  }
  doc.assignments.push(a);
  return a.id;
}
export function unassign(doc, assignmentId) {
  const a = doc.assignments.find((x) => x.id === assignmentId);
  if (!a) return;
  const t = doc.tasks.find((x) => x.id === a.task);
  const wasWork = workResource(doc, a);
  doc.assignments = doc.assignments.filter((x) => x.id !== assignmentId);
  if (!t || !wasWork) return;
  const rest = workAssignments(doc, t.id);
  if (rest.length && t.duration > 0 && !t.elapsed && t.type !== 'duration' && (t.effort || t.type === 'work')) {
    // the same work, fewer hands
    const total = rest.reduce((sum, x) => sum + (x.work > 0 ? x.work : Math.round(t.duration * x.units)), 0) + (a.work > 0 ? a.work : Math.round(t.duration * a.units));
    const allUnits = rest.reduce((sum, x) => sum + x.units, 0);
    const length = Math.max(1, Math.round(total / allUnits));
    for (const x of rest) x.work = Math.round(length * x.units);
    t.duration = length;
  } else syncDuration(doc, t);
}
/** Change an assignment's units, work or cost. What else moves depends on the task's type. */
export function setAssignment(doc, id, patch) {
  const a = doc.assignments.find((x) => x.id === id) || fail('That assignment is no longer in the project.');
  const t = taskOf(doc, a.task), r = resOf(doc, a.resource);
  if (r.type === 'cost') {
    if ('cost' in patch) { const n = Number(patch.cost); if (!Number.isFinite(n) || n < 0) fail('A cost cannot be less than nothing.'); a.cost = n; }
    return;
  }
  if (r.type === 'material') {
    if ('units' in patch) { const n = Number(patch.units); if (!Number.isFinite(n) || n < 0) fail('The amount of a material cannot be less than nothing.'); a.units = n; }
    return;
  }
  const work = a.work > 0 ? a.work : Math.round(t.duration * a.units);
  if ('units' in patch) {
    const u = Number(patch.units);
    if (!Number.isFinite(u) || !(u > 0) || u > 1000) fail('Units are a share of the person\'s time, such as 100% or 50%.');
    // fixed duration: the dates stay and the work changes; otherwise the work stays and the time it takes changes
    a.units = u;
    a.work = t.type === 'duration' || t.elapsed ? Math.round(t.duration * u) : work;
  }
  if ('work' in patch) {
    const w = Math.round(Number(patch.work));
    if (!Number.isFinite(w) || w < 0) fail('Work is a number of hours, such as "40h".');
    if ((t.type === 'duration' || t.elapsed) && t.duration > 0) { a.work = w; a.units = Math.max(0.0001, Math.round((w / t.duration) * 10000) / 10000); } else a.work = w;
  }
  syncDuration(doc, t);
}
/** The Resource Names cell: "Ana, Ben[50%], Cement[20], Travel[$500]". A name that is not known yet becomes a new person. */
function setResourcesText(doc, taskId, text) {
  const parts = String(text ?? '').split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
  const want = [];
  for (const part of parts) {
    const m = /^(.*?)\s*(?:\[\s*([^\]]*)\s*\])?$/.exec(part);
    const name = m[1].trim();
    if (!name) fail('Resources look like "Ana, Ben[50%]", with commas between them.');
    let r = doc.resources.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!r) r = resOf(doc, addResource(doc, { name }));
    if (want.some((w) => w.r === r)) fail(`${r.name} is listed twice.`);
    const arg = (m[2] || '').trim();
    const entry = { r, units: undefined, cost: undefined };
    if (arg) {
      const n = Number(arg.replace(/[^\d.,-]/g, '').replace(',', '.'));
      if (!Number.isFinite(n) || n < 0) fail(`"${arg}" is not an amount.`);
      if (r.type === 'work') entry.units = /%/.test(arg) ? n / 100 : n > 10 ? n / 100 : n; // "[50%]" or "[0.5]"; a bare number over 10 is a percentage
      else if (r.type === 'material') entry.units = n;
      else entry.cost = n;
    }
    want.push(entry);
  }
  for (const a of doc.assignments.filter((x) => x.task === taskId)) if (!want.some((w) => w.r.id === a.resource)) unassign(doc, a.id);
  for (const w of want) {
    const a = doc.assignments.find((x) => x.task === taskId && x.resource === w.r.id);
    if (!a) assign(doc, taskId, w.r.id, { units: w.units, cost: w.cost });
    else if (w.r.type === 'cost') { if (w.cost !== undefined) setAssignment(doc, a.id, { cost: w.cost }); }
    else { const units = w.units ?? 1; if (Math.abs(units - a.units) > 1e-9) setAssignment(doc, a.id, { units }); } // a name alone means full time, or one of a material
  }
}
const trimNum = (n) => String(Math.round(n * 100) / 100);
/** The text for the Resource Names cell. */
export function resourcesText(doc, taskId, currency = doc.settings.currency) {
  const byId = new Map(doc.resources.map((r) => [r.id, r]));
  return doc.assignments.filter((a) => a.task === taskId && byId.has(a.resource)).map((a) => {
    const r = byId.get(a.resource);
    if (r.type === 'work') return Math.abs(a.units - 1) < 1e-9 ? r.name : `${r.name}[${trimNum(a.units * 100)}%]`;
    if (r.type === 'material') return `${r.name}[${trimNum(a.units)}${r.unitLabel ? ' ' + r.unitLabel : ''}]`;
    return `${r.name}[${currency}${trimNum(a.cost)}]`;
  }).join(', ');
}

// ---- calendars -----------------------------------------------------------------------------
function cleanWeek(week, hasBase) {
  if (!Array.isArray(week) || week.length !== 7) fail('A calendar has seven days.');
  return week.map((h) => {
    if (h == null) { if (!hasBase) return []; return null; }
    if (!Array.isArray(h)) fail('Working hours are pairs of times.');
    for (const p of h) if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || p[0] < 0 || p[1] > 1440 || p[1] <= p[0]) fail('Each stretch of working hours needs a start and a later end, such as 08:00 to 12:00.');
    return tidyHours(h);
  });
}
function cleanExceptions(list) {
  if (!Array.isArray(list)) fail('Exceptions are a list of dates.');
  return list.map((e) => {
    const from = parseMoment(e.from), to = parseMoment(e.to ?? e.from);
    if (from == null || to == null) fail('An exception needs a first and a last day.');
    if (to < from) fail('An exception cannot end before it starts.');
    const hours = Array.isArray(e.hours) ? e.hours : [];
    for (const p of hours) if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || p[0] < 0 || p[1] > 1440 || p[1] <= p[0]) fail('Each stretch of working hours needs a start and a later end, such as 08:00 to 12:00.');
    return { name: String(e.name ?? '').slice(0, 200), from: iso(from).slice(0, 10), to: iso(to).slice(0, 10), hours: tidyHours(hours) };
  });
}
export function addCalendar(doc, input = {}) {
  const name = String(input.name ?? '').trim() || 'Calendar';
  if (input.base && !doc.calendars.some((c) => c.id === input.base)) fail('That calendar is no longer in the project.');
  const c = newCalendar({ name, base: input.base || null });
  if (input.week) c.week = cleanWeek(input.week, !!c.base);
  if (input.exceptions) c.exceptions = cleanExceptions(input.exceptions);
  doc.calendars.push(c);
  return c.id;
}
export function setCalendar(doc, id, patch) {
  const c = doc.calendars.find((x) => x.id === id) || fail('That calendar is no longer in the project.');
  if ('name' in patch) { const name = String(patch.name ?? '').trim(); if (!name) fail('A calendar needs a name.'); c.name = name.slice(0, 200); }
  if ('base' in patch) {
    const base = patch.base || null;
    if (base) {
      if (!doc.calendars.some((x) => x.id === base)) fail('That calendar is no longer in the project.');
      for (let b = base; b; b = (doc.calendars.find((x) => x.id === b) || {}).base) if (b === id) fail('A calendar cannot be based on itself.');
    }
    c.base = base;
    if (!base) c.week = c.week.map((h) => h || []);
  }
  if ('week' in patch) c.week = cleanWeek(patch.week, !!c.base);
  if ('exceptions' in patch) c.exceptions = cleanExceptions(patch.exceptions);
  if (id === doc.settings.calendar) {
    const hasWeek = (cal, depth = 0) => cal.week.some((h) => (h ? h.length > 0 : cal.base && depth < 50 && hasWeek(doc.calendars.find((x) => x.id === cal.base), depth + 1)));
    if (!hasWeek(c)) fail('The project\'s calendar needs at least one working day in the week.');
  }
}
export function deleteCalendar(doc, id) {
  const c = doc.calendars.find((x) => x.id === id);
  if (!c) return;
  if (doc.settings.calendar === id) fail('This is the project\'s calendar. Choose another calendar for the project first.');
  const based = doc.calendars.find((x) => x.base === id);
  if (based) fail(`"${based.name}" is based on this calendar. Change that first.`);
  doc.calendars = doc.calendars.filter((x) => x.id !== id);
  for (const t of doc.tasks) if (t.calendar === id) t.calendar = null;
  for (const r of doc.resources) if (r.calendar === id) r.calendar = null;
}
export { flattenExceptions };

// ---- the project ---------------------------------------------------------------------------
export function setProject(doc, patch) {
  const S = doc.settings;
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case 'name': { const name = String(value ?? '').trim(); if (!name) fail('A project needs a name.'); doc.name = name.slice(0, 300); break; }
      case 'start': { const at = stamp(value, S.dayStart); if (!at) fail('A project needs a start date.'); S.start = at; break; }
      case 'statusDate': S.statusDate = stamp(value, S.dayEnd); break;
      case 'calendar': {
        const c = doc.calendars.find((x) => x.id === value) || fail('That calendar is no longer in the project.');
        const hasWeek = (cal, depth = 0) => cal.week.some((h) => (h ? h.length > 0 : cal.base && depth < 50 && hasWeek(doc.calendars.find((x) => x.id === cal.base), depth + 1)));
        if (!hasWeek(c)) fail('The project\'s calendar needs at least one working day in the week.');
        S.calendar = c.id; break;
      }
      case 'minutesPerDay': { const n = Math.round(Number(value)); if (!(n >= 1 && n <= 1440)) fail('Hours per day is between a minute and 24 hours.'); S.minutesPerDay = n; break; }
      case 'minutesPerWeek': { const n = Math.round(Number(value)); if (!(n >= 1 && n <= 10080)) fail('Hours per week is between a minute and 168 hours.'); S.minutesPerWeek = n; break; }
      case 'daysPerMonth': { const n = Number(value); if (!(n >= 1 && n <= 31)) fail('Days per month is between 1 and 31.'); S.daysPerMonth = n; break; }
      case 'dayStart': { const n = Math.round(Number(value)); if (!(n >= 0 && n < 1440)) fail('That is not a time of day.'); S.dayStart = n; break; }
      case 'dayEnd': { const n = Math.round(Number(value)); if (!(n > 0 && n <= 1440)) fail('That is not a time of day.'); S.dayEnd = n; break; }
      case 'currency': S.currency = String(value ?? '').slice(0, 8) || '$'; break;
      case 'currencyCode': S.currencyCode = String(value ?? '').slice(0, 8); break;
      case 'criticalSlack': { const n = Math.round(Number(value)); if (!(n >= 0)) fail('Slack cannot be less than nothing.'); S.criticalSlack = n; break; }
      case 'weekStart': S.weekStart = value === 0 || value === '0' ? 0 : value === 6 || value === '6' ? 6 : 1; break;
      case 'author': case 'company': case 'manager': S[key] = String(value ?? '').slice(0, 200); break;
      case 'notes': S.notes = String(value ?? '').slice(0, 20000); break;
      default: fail(`"${key}" cannot be changed.`);
    }
  }
}

// ---- baselines -----------------------------------------------------------------------------
/** Keep the present dates, work and cost as baseline `number` (0 to 10), for every task or the ones given. */
export function setBaseline(doc, number, ids = null) {
  if (!Number.isInteger(number) || number < 0 || number >= BASELINES) fail('Baselines are numbered 0 to 10.');
  const sched = schedule(doc), fig = figures(doc, sched);
  const want = ids ? new Set(ids) : null;
  let count = 0;
  doc.tasks.forEach((t, i) => {
    if (want && !want.has(t.id)) return;
    const r = sched.rows[i];
    t.baselines[number] = { start: iso(r.start), finish: iso(r.finish), duration: r.duration, work: fig.rows[i].work, cost: fig.rows[i].cost };
    count++;
  });
  if (!count) fail('There are no tasks to save a baseline for.');
  doc.baselineInfo[number] = { savedAt: nowStamp() };
  return count;
}
/** A summary's baseline, from the baselines of the tasks under it. */
function rollUpBaseline(doc, number) {
  const o = outline(doc.tasks);
  const cal = buildCalendars(doc).get(doc.settings.calendar);
  for (let i = doc.tasks.length - 1; i >= 0; i--) {
    if (!o.summary[i]) continue;
    let start = null, finish = null, work = 0, cost = doc.tasks[i].fixedCost || 0, any = false;
    for (const k of o.children[i]) {
      const b = doc.tasks[k].baselines[number];
      if (!b) continue;
      any = true;
      if (start == null || b.start < start) start = b.start;
      if (finish == null || b.finish > finish) finish = b.finish;
      work += b.work || 0; cost += b.cost || 0;
    }
    if (!any) { delete doc.tasks[i].baselines[number]; continue; }
    let duration = 0;
    try { duration = cal ? cal.work(parseMoment(start), parseMoment(finish)) : 0; } catch { duration = 0; }
    doc.tasks[i].baselines[number] = { start, finish, duration, work, cost };
  }
}
/**
 * Take baseline `number` from another project: a baseline schedule sent as a file of its own, as is
 * usual with Primavera. Each task here takes the dates, work and cost of the task there with the
 * same activity ID, or, failing that, the same name where that name is used once in both. Tasks
 * with no partner lose that baseline. The dates are the ones the file itself gives (`fileDates`, by
 * task id, as the file readers return them) where it gives them to the minute: they are what the
 * other program showed. Otherwise they are the dates worked out here. Returns { matched, tasks }.
 */
export function baselineFrom(doc, other, number = 0, fileDates = null) {
  if (!Number.isInteger(number) || number < 0 || number >= BASELINES) fail('Baselines are numbered 0 to 10.');
  const sched = schedule(other), fig = figures(other, sched), o2 = sched.outline, o = outline(doc.tasks);
  const key = (t) => String(t.name || '').trim().toLowerCase();
  const byCode = new Map(), byName = new Map(), twice = new Set(), mine = new Map();
  other.tasks.forEach((t, i) => {
    if (o2.summary[i]) return;
    if (t.code && !byCode.has(t.code)) byCode.set(t.code, i);
    const n = key(t);
    if (n) { if (byName.has(n)) twice.add(n); else byName.set(n, i); }
  });
  doc.tasks.forEach((t, i) => { if (!o.summary[i]) mine.set(key(t), (mine.get(key(t)) || 0) + 1); });
  let matched = 0, tasks = 0;
  const found = new Map();
  doc.tasks.forEach((t, i) => {
    if (o.summary[i]) return;
    tasks++;
    let k = t.code ? byCode.get(t.code) : undefined;
    if (k == null) { const n = key(t); if (n && !twice.has(n) && mine.get(n) === 1) k = byName.get(n); }
    if (k != null) { found.set(i, k); matched++; }
  });
  if (!matched) fail('No task in that file has the same activity ID or the same name as a task here, so no baseline was taken.');
  // a file that gives days without hours (every date at midnight) is no use to the minute
  const timed = fileDates instanceof Map && fileDates.size > 0 && [...fileDates.values()].some((d) => !/T00:00$/.test(d.start) || !/T00:00$/.test(d.finish));
  doc.tasks.forEach((t, i) => {
    const k = found.get(i);
    if (k == null) { delete t.baselines[number]; return; }
    const r = sched.rows[k];
    const given = timed ? fileDates.get(other.tasks[k].id) : null;
    const start = given ? parseMoment(given.start) : null, finish = given ? parseMoment(given.finish) : null;
    const use = start != null && finish != null && finish >= start;
    t.baselines[number] = { start: iso(use ? start : r.start), finish: iso(use ? finish : r.finish), duration: r.duration, work: fig.rows[k].work, cost: fig.rows[k].cost };
  });
  rollUpBaseline(doc, number);
  doc.baselineInfo[number] = { savedAt: nowStamp() };
  return { matched, tasks };
}
/**
 * A baseline that came inside a Primavera XML file, as rows { id, start, finish, hours, work, cost }
 * by activity ID (hours and work in hours). Returns the number of tasks that took one.
 */
export function baselineFromRows(doc, rows, number = 0) {
  const byCode = new Map();
  for (const row of Array.isArray(rows) ? rows : []) if (row && typeof row.id === 'string' && !byCode.has(row.id)) byCode.set(row.id, row);
  const o = outline(doc.tasks);
  let count = 0;
  doc.tasks.forEach((t, i) => {
    if (o.summary[i] || !t.code) return;
    const row = byCode.get(t.code);
    const start = row ? parseMoment(row.start) : null, finish = row ? parseMoment(row.finish) : null;
    if (start == null || finish == null || finish < start) return;
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
    t.baselines[number] = { start: iso(start), finish: iso(finish), duration: Math.round(n(row.hours) * 60), work: Math.round(n(row.work) * 60), cost: n(row.cost) };
    count++;
  });
  if (!count) return 0;
  rollUpBaseline(doc, number);
  doc.baselineInfo[number] = { savedAt: nowStamp() };
  return count;
}
/**
 * The project as it stood when baseline `number` was kept: a copy without progress in which every task
 * that has the baseline sits on its baseline dates. Returns { doc, sched, fig } for the file writers,
 * or null when no task has that baseline. (In Primavera a baseline is a project of its own.)
 */
export function baselineSnapshot(doc, number = 0) {
  const o = outline(doc.tasks);
  if (!doc.tasks.some((t, i) => !o.summary[i] && t.baselines && t.baselines[number])) return null;
  const copy = structuredClone(doc);
  copy.baselineInfo = {};
  copy.tasks.forEach((t, i) => {
    Object.assign(t, { percent: 0, actualStart: null, actualFinish: null, resume: null, levelDelay: 0, baselines: {} });
    const b = doc.tasks[i].baselines[number];
    if (b && !o.summary[i] && !t.elapsed && b.duration >= 0) t.duration = b.duration;
  });
  const sched = schedule(copy);
  copy.tasks.forEach((t, i) => {
    const b = doc.tasks[i].baselines[number], r = sched.rows[i];
    if (!b) return;
    const start = parseMoment(b.start), finish = parseMoment(b.finish);
    if (start == null || finish == null) return;
    Object.assign(r, { start, finish, es: start, ef: finish });
  });
  return { doc: copy, sched, fig: figures(copy, sched) };
}
export function clearBaseline(doc, number, ids = null) {
  const want = ids ? new Set(ids) : null;
  for (const t of doc.tasks) if (!want || want.has(t.id)) delete t.baselines[number];
  if (!doc.tasks.some((t) => t.baselines[number])) delete doc.baselineInfo[number];
}

// ---- progress ------------------------------------------------------------------------------
/**
 * Mark work as done up to a date, as the plan says it should be: tasks that should have ended are
 * 100%, tasks that should be under way get the share that fits the date. `ids` limits it to some tasks.
 */
export function updateAsScheduled(doc, date, ids = null) {
  const status = parseMoment(stamp(date, doc.settings.dayEnd));
  const sched = schedule(doc), o = sched.outline;
  const want = ids ? new Set(ids) : null;
  let count = 0;
  doc.tasks.forEach((t, i) => {
    if (o.summary[i] || (want && !want.has(t.id)) || t.actualFinish) return;
    const r = sched.rows[i], cal = sched.scheduler.p[i].cal;
    if (r.finish <= status) { if (!t.actualStart) t.actualStart = iso(r.start); t.actualFinish = iso(r.finish); t.percent = 100; t.resume = null; count++; }
    else if (r.start < status) {
      const all = cal.work(r.start, r.finish), done = cal.work(r.start, status);
      // the exact share, not a whole percent: the part that is done then ends on the date itself, and the earned
      // value of a plan that is followed to the letter equals its planned value
      const p = all > 0 ? Math.min(99.99, Math.max(0, (done / all) * 100)) : 0;
      if (p > t.percent) { if (!t.actualStart) t.actualStart = iso(r.start); t.percent = p; count++; }
    }
  });
  return count;
}
/**
 * Move work that is not done to start after a date: a task that has not started gets "start no
 * earlier than" the date; a task under way takes its remaining work up again on the date.
 */
export function rescheduleRemaining(doc, date, ids = null) {
  const status = parseMoment(stamp(date, doc.settings.dayStart));
  const sched = schedule(doc), o = sched.outline;
  const want = ids ? new Set(ids) : null;
  let count = 0;
  doc.tasks.forEach((t, i) => {
    if (o.summary[i] || (want && !want.has(t.id)) || t.actualFinish) return;
    const r = sched.rows[i];
    if (!t.actualStart) {
      if (r.start >= status || t.manual || ['mso', 'mfo', 'snlt', 'fnlt'].includes(t.constraint)) return;
      t.constraint = 'snet'; t.constraintDate = iso(status); count++;
    } else if (r.stop != null && r.stop < status && (r.resume == null || r.resume < status)) { t.resume = iso(status); count++; }
  });
  return count;
}

// ---- copy and paste of whole tasks ---------------------------------------------------------
/** The selected tasks (with everything under them) and the links among them, ready to paste. */
export function copyTasks(doc, ids) {
  const { rows, o } = topRows(doc, ids);
  const tasks = [];
  for (const i of rows) for (let k = i; k < o.end[i]; k++) tasks.push({ ...structuredClone(doc.tasks[k]), level: doc.tasks[k].level - doc.tasks[i].level });
  const set = new Set(tasks.map((t) => t.id));
  return {
    tasks, links: doc.links.filter((l) => set.has(l.from) && set.has(l.to)).map((l) => ({ ...l })),
    assignments: doc.assignments.filter((a) => set.has(a.task)).map((a) => ({ ...a, resourceName: (doc.resources.find((r) => r.id === a.resource) || {}).name })),
  };
}
/** Paste copied tasks before row `at`. Progress and baselines are not carried over. Returns the new ids. */
export function pasteTasks(doc, clip, at = doc.tasks.length) {
  if (!clip || !Array.isArray(clip.tasks) || !clip.tasks.length) fail('There is nothing to paste.');
  at = Math.max(0, Math.min(at, doc.tasks.length));
  const here = doc.tasks[at] || null, above = at > 0 ? doc.tasks[at - 1] : null;
  const base = here ? here.level : above ? above.level : 0;
  const ids = new Map();
  const fresh = clip.tasks.map((src) => {
    const t = newTask({ ...src, id: undefined, level: base + (src.level || 0), percent: 0, actualStart: null, actualFinish: null, resume: null, baselines: {}, levelDelay: 0 });
    if (t.calendar && !doc.calendars.some((c) => c.id === t.calendar)) t.calendar = null;
    ids.set(src.id, t.id);
    return t;
  });
  doc.tasks.splice(at, 0, ...fresh);
  for (const l of clip.links || []) if (ids.has(l.from) && ids.has(l.to)) doc.links.push(newLink({ ...l, id: undefined, from: ids.get(l.from), to: ids.get(l.to) }));
  for (const a of clip.assignments || []) {
    const r = doc.resources.find((x) => x.id === a.resource) || doc.resources.find((x) => a.resourceName && x.name === a.resourceName);
    if (r && ids.has(a.task)) doc.assignments.push(newAssignment({ ...a, id: undefined, task: ids.get(a.task), resource: r.id }));
  }
  tidyOutline(doc);
  return fresh.map((t) => t.id);
}
export { timeOf, parseDuration };
