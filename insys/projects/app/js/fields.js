// The columns the tables can show: what each one is called, how wide it starts, how a row's value
// reads, and what typing into it changes. A column's `set` turns what was typed into a change for
// core/ops.js (setTask or setResource), or throws an OpError that says what is wrong with it.
import { parseMoment } from './core/time.js';
import { parseDuration, formatWork, parseWork, parseRate } from './core/duration.js';
import { parseDateText, parseMoney, parsePercent, formatNumber, formatPercent } from './core/datefmt.js';
import { CONSTRAINTS, TASK_TYPES, ACCRUALS, RESOURCE_TYPES } from './core/model.js';
import { variance } from './core/cost.js';
import { OpError, linksText, resourcesText } from './core/ops.js';

const fail = (text) => { throw new OpError(text); };
const yesNo = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }];
const options = (table) => Object.entries(table).map(([value, label]) => ({ value, label }));

/** A date as typed, ready for ops: "" clears it. */
export function dateValue(c, text) {
  if (String(text ?? '').trim() === '') return '';
  const at = parseDateText(text, { style: c.style, today: c.now });
  if (!at) fail(`"${String(text).trim()}" is not a date. Type it like ${c.date(c.now)} or 2026-03-09.`);
  return at;
}
const durationValue = (c, text) => parseDuration(text, c.S) || fail('A duration looks like "5d", "2w", "4h", or "3ed" for days round the clock.');
const moneyValue = (text) => { const n = parseMoney(text); if (n == null) fail('That is not an amount of money.'); return n; };

const leaf = (c, i) => !c.o.summary[i];
const base = (c, i) => { const b = c.doc.tasks[i].baselines; return b ? b[c.baseline] || null : null; };
const vary = (c, i) => variance(c.doc, c.sched, c.fig, i, c.baseline);
const signed = (c, minutes) => (minutes == null ? '' : c.dur(minutes));
const ev = (key, money = true) => (c, i) => { const e = c.ev().rows[i]; if (!e || e[key] == null) return ''; return money ? c.money(e[key]) : formatNumber(e[key], 2, true); };

/** Small pictures in the indicator column: [{ icon, title, cls }]. */
function taskIndicators(c, i) {
  const t = c.doc.tasks[i], r = c.sched.rows[i], f = c.fig.rows[i], out = [];
  if (r.actualFinish != null) out.push({ icon: 'check', title: `Finished on ${c.date(r.actualFinish)}`, cls: 'good' });
  if (t.deadline && r.finish > parseMoment(t.deadline)) out.push({ icon: 'warn', title: `Finishes after its deadline of ${c.stamp(t.deadline)}`, cls: 'bad' });
  else if (t.deadline) out.push({ icon: 'flag', title: `Deadline: ${c.stamp(t.deadline)}` });
  if (leaf(c, i) && t.constraint !== 'asap') out.push({ icon: 'calendar', title: t.constraintDate ? `${CONSTRAINTS[t.constraint]} ${c.stamp(t.constraintDate)}` : CONSTRAINTS[t.constraint] });
  if (f.overallocated) out.push({ icon: 'user', title: 'Someone on this task is asked for more than they have', cls: 'bad' });
  if (t.notes) out.push({ icon: 'note', title: t.notes.slice(0, 300) });
  return out;
}

export const TASK_FIELDS = {
  id: { title: 'ID', head: '', width: 46, align: 'right', fixed: true, get: (c, i) => String(i + 1) },
  info: { title: 'Indicators', head: '', width: 50, icons: taskIndicators, get: () => '' },
  wbs: { title: 'WBS', width: 70, get: (c, i) => c.o.wbs[i], edit: 'text', set: (c, i, text) => ({ wbs: text }) },
  code: { title: 'Activity ID', width: 90, get: (c, i) => c.doc.tasks[i].code || '', edit: 'text', set: (c, i, text) => ({ code: text }) },
  name: { title: 'Task name', width: 250, tree: true, get: (c, i) => c.doc.tasks[i].name, edit: 'text', set: (c, i, text) => ({ name: text }) },
  duration: {
    title: 'Duration', width: 82, align: 'right',
    get: (c, i) => { const t = c.doc.tasks[i]; return leaf(c, i) ? c.dur(t.duration, t.unit, { elapsed: t.elapsed, estimated: t.estimated }) : c.dur(c.sched.rows[i].duration, 'd'); },
    edit: 'text', can: leaf, set: (c, i, text) => ({ duration: durationValue(c, text) }),
  },
  start: { title: 'Start', width: 104, get: (c, i) => c.date(c.sched.rows[i].start), edit: 'text', can: leaf, set: (c, i, text) => ({ start: dateValue(c, text) }) },
  finish: { title: 'Finish', width: 104, get: (c, i) => c.date(c.sched.rows[i].finish), edit: 'text', can: leaf, set: (c, i, text) => ({ finish: dateValue(c, text) }) },
  predecessors: { title: 'Predecessors', width: 110, get: (c, i) => linksText(c.doc, c.doc.tasks[i].id, 'into', c.rowOf), edit: 'text', set: (c, i, text) => ({ predecessors: text }) },
  successors: { title: 'Successors', width: 110, get: (c, i) => linksText(c.doc, c.doc.tasks[i].id, 'out', c.rowOf), edit: 'text', set: (c, i, text) => ({ successors: text }) },
  resources: { title: 'Resources', width: 170, get: (c, i) => resourcesText(c.doc, c.doc.tasks[i].id), edit: 'text', can: leaf, set: (c, i, text) => ({ resources: text }) },
  percent: {
    title: '% complete', width: 84, align: 'right', get: (c, i) => `${Math.round(c.fig.rows[i].percent)}%`, edit: 'text',
    set: (c, i, text) => { const p = parsePercent(text); if (p == null) fail('Percent complete is a number from 0 to 100.'); return { percent: p * 100 }; },
  },
  work: { title: 'Work', width: 84, align: 'right', get: (c, i) => formatWork(c.fig.rows[i].work), edit: 'text', can: leaf, set: (c, i, text) => { const w = parseWork(text, c.S); if (w == null) fail('Work is a number of hours, such as "40h".'); return { work: w }; } },
  cost: { title: 'Cost', width: 100, align: 'right', get: (c, i) => c.money(c.fig.rows[i].cost) },
  fixedCost: { title: 'Fixed cost', width: 100, align: 'right', get: (c, i) => c.money(c.doc.tasks[i].fixedCost || 0), edit: 'text', set: (c, i, text) => ({ fixedCost: text.trim() === '' ? 0 : moneyValue(text) }) },
  actualCost: { title: 'Actual cost', width: 100, align: 'right', get: (c, i) => c.money(c.fig.rows[i].actualCost) },
  remainingCost: { title: 'Remaining cost', width: 110, align: 'right', get: (c, i) => c.money(c.fig.rows[i].cost - c.fig.rows[i].actualCost) },
  actualWork: { title: 'Actual work', width: 96, align: 'right', get: (c, i) => formatWork(c.fig.rows[i].actualWork) },
  remainingWork: { title: 'Remaining work', width: 112, align: 'right', get: (c, i) => formatWork(c.fig.rows[i].work - c.fig.rows[i].actualWork) },
  totalSlack: { title: 'Total slack', width: 90, align: 'right', get: (c, i) => signed(c, c.sched.rows[i].totalSlack) },
  freeSlack: { title: 'Free slack', width: 90, align: 'right', get: (c, i) => signed(c, c.sched.rows[i].freeSlack) },
  critical: { title: 'Critical', width: 70, get: (c, i) => (c.sched.rows[i].critical ? 'Yes' : 'No') },
  earlyStart: { title: 'Early start', width: 104, get: (c, i) => c.date(c.sched.rows[i].es) },
  earlyFinish: { title: 'Early finish', width: 104, get: (c, i) => c.date(c.sched.rows[i].ef) },
  lateStart: { title: 'Late start', width: 104, get: (c, i) => c.date(c.sched.rows[i].ls) },
  lateFinish: { title: 'Late finish', width: 104, get: (c, i) => c.date(c.sched.rows[i].lf) },
  constraint: { title: 'Constraint', width: 160, get: (c, i) => (leaf(c, i) ? CONSTRAINTS[c.doc.tasks[i].constraint] : ''), edit: 'select', options: () => options(CONSTRAINTS), value: (c, i) => c.doc.tasks[i].constraint, can: leaf, set: (c, i, v) => ({ constraint: v }) },
  constraintDate: { title: 'Constraint date', width: 112, get: (c, i) => (leaf(c, i) ? c.stamp(c.doc.tasks[i].constraintDate) : ''), edit: 'text', can: leaf, set: (c, i, text) => ({ constraintDate: dateValue(c, text) }) },
  deadline: { title: 'Deadline', width: 104, get: (c, i) => c.stamp(c.doc.tasks[i].deadline), edit: 'text', can: leaf, set: (c, i, text) => ({ deadline: dateValue(c, text) }) },
  type: { title: 'Type', width: 110, get: (c, i) => (leaf(c, i) ? TASK_TYPES[c.doc.tasks[i].type] : ''), edit: 'select', options: () => options(TASK_TYPES), value: (c, i) => c.doc.tasks[i].type, can: leaf, set: (c, i, v) => ({ type: v }) },
  effort: { title: 'Effort driven', width: 96, get: (c, i) => (leaf(c, i) ? (c.doc.tasks[i].effort ? 'Yes' : 'No') : ''), edit: 'select', options: () => yesNo, value: (c, i) => (c.doc.tasks[i].effort ? 'yes' : 'no'), can: leaf, set: (c, i, v) => ({ effort: v === 'yes' }) },
  milestone: { title: 'Milestone', width: 82, get: (c, i) => (leaf(c, i) && (c.doc.tasks[i].milestone || c.doc.tasks[i].duration === 0) ? 'Yes' : 'No'), edit: 'select', options: () => yesNo, value: (c, i) => (c.doc.tasks[i].milestone || c.doc.tasks[i].duration === 0 ? 'yes' : 'no'), can: leaf, set: (c, i, v) => ({ milestone: v === 'yes' }) },
  priority: { title: 'Priority', width: 72, align: 'right', get: (c, i) => String(c.doc.tasks[i].priority ?? 500), edit: 'text', set: (c, i, text) => ({ priority: text.trim() === '' ? 500 : Number(text) }) },
  calendar: {
    title: 'Task calendar', width: 120, get: (c, i) => { const cal = c.calById.get(c.doc.tasks[i].calendar); return cal ? cal.name : ''; },
    edit: 'select', options: (c) => [{ value: '', label: 'None' }, ...c.doc.calendars.map((cal) => ({ value: cal.id, label: cal.name }))], value: (c, i) => c.doc.tasks[i].calendar || '', can: leaf, set: (c, i, v) => ({ calendar: v || null }),
  },
  actualStart: { title: 'Actual start', width: 104, get: (c, i) => c.date(c.sched.rows[i].actualStart), edit: 'text', can: leaf, set: (c, i, text) => ({ actualStart: dateValue(c, text) }) },
  actualFinish: { title: 'Actual finish', width: 104, get: (c, i) => c.date(c.sched.rows[i].actualFinish), edit: 'text', can: leaf, set: (c, i, text) => ({ actualFinish: dateValue(c, text) }) },
  remaining: { title: 'Remaining duration', width: 130, align: 'right', get: (c, i) => { const t = c.doc.tasks[i]; return leaf(c, i) ? c.dur(Math.round(t.duration * (1 - c.fig.rows[i].percent / 100)), t.unit, { elapsed: t.elapsed }) : ''; } },
  baselineStart: { title: 'Baseline start', width: 108, get: (c, i) => { const b = base(c, i); return b ? c.stamp(b.start) : ''; } },
  baselineFinish: { title: 'Baseline finish', width: 108, get: (c, i) => { const b = base(c, i); return b ? c.stamp(b.finish) : ''; } },
  baselineDuration: { title: 'Baseline duration', width: 120, align: 'right', get: (c, i) => { const b = base(c, i); return b ? c.dur(b.duration, c.doc.tasks[i].unit) : ''; } },
  baselineWork: { title: 'Baseline work', width: 104, align: 'right', get: (c, i) => { const b = base(c, i); return b ? formatWork(b.work) : ''; } },
  baselineCost: { title: 'Baseline cost', width: 104, align: 'right', get: (c, i) => { const b = base(c, i); return b ? c.money(b.cost) : ''; } },
  startVar: { title: 'Start variance', width: 108, align: 'right', get: (c, i) => { const v = vary(c, i); return v ? signed(c, v.startVar) : ''; }, tone: (c, i) => { const v = vary(c, i); return v && v.startVar > 0 ? 'bad' : ''; } },
  finishVar: { title: 'Finish variance', width: 112, align: 'right', get: (c, i) => { const v = vary(c, i); return v ? signed(c, v.finishVar) : ''; }, tone: (c, i) => { const v = vary(c, i); return v && v.finishVar > 0 ? 'bad' : ''; } },
  durationVar: { title: 'Duration variance', width: 124, align: 'right', get: (c, i) => { const v = vary(c, i); return v ? signed(c, v.durationVar) : ''; } },
  workVar: { title: 'Work variance', width: 108, align: 'right', get: (c, i) => { const v = vary(c, i); return v ? formatWork(v.workVar) : ''; } },
  costVar: { title: 'Cost variance', width: 108, align: 'right', get: (c, i) => { const v = vary(c, i); return v ? c.money(v.costVar) : ''; }, tone: (c, i) => { const v = vary(c, i); return v && v.costVar > 0.005 ? 'bad' : ''; } },
  bcws: { title: 'Planned value (BCWS)', width: 150, align: 'right', get: ev('bcws') },
  bcwp: { title: 'Earned value (BCWP)', width: 150, align: 'right', get: ev('bcwp') },
  acwp: { title: 'Actual cost (ACWP)', width: 140, align: 'right', get: ev('acwp') },
  sv: { title: 'Schedule variance (SV)', width: 150, align: 'right', get: ev('sv') },
  cv: { title: 'Cost variance (CV)', width: 130, align: 'right', get: ev('cv') },
  spi: { title: 'SPI', width: 60, align: 'right', get: ev('spi', false) },
  cpi: { title: 'CPI', width: 60, align: 'right', get: ev('cpi', false) },
  bac: { title: 'Budget at completion (BAC)', width: 170, align: 'right', get: ev('bac') },
  eac: { title: 'Estimate at completion (EAC)', width: 180, align: 'right', get: ev('eac') },
  vac: { title: 'Variance at completion (VAC)', width: 180, align: 'right', get: ev('vac') },
  notes: { title: 'Notes', width: 220, get: (c, i) => c.doc.tasks[i].notes.replace(/\s+/g, ' '), edit: 'text', set: (c, i, text) => ({ notes: text }) },
};

/** Columns grouped for the "Columns" dialog. */
export const TASK_FIELD_GROUPS = [
  ['Task', ['id', 'info', 'wbs', 'code', 'name', 'duration', 'start', 'finish', 'predecessors', 'successors', 'resources', 'notes']],
  ['Scheduling', ['constraint', 'constraintDate', 'deadline', 'type', 'effort', 'milestone', 'priority', 'calendar', 'critical', 'totalSlack', 'freeSlack', 'earlyStart', 'earlyFinish', 'lateStart', 'lateFinish']],
  ['Progress', ['percent', 'actualStart', 'actualFinish', 'remaining', 'work', 'actualWork', 'remainingWork']],
  ['Cost', ['cost', 'fixedCost', 'actualCost', 'remainingCost']],
  ['Baseline', ['baselineStart', 'baselineFinish', 'baselineDuration', 'baselineWork', 'baselineCost', 'startVar', 'finishVar', 'durationVar', 'workVar', 'costVar']],
  ['Earned value', ['bcws', 'bcwp', 'acwp', 'sv', 'cv', 'spi', 'cpi', 'bac', 'eac', 'vac']],
];

// ---- resources -----------------------------------------------------------------------------
const isWork = (c, k) => c.doc.resources[k].type === 'work';
function resourceIndicators(c, k) {
  const r = c.doc.resources[k], f = c.fig.resources.get(r.id), out = [];
  if (f && f.overallocated) out.push({ icon: 'warn', title: 'Asked for more than its maximum at some time. Level resources, or change who does what.', cls: 'bad' });
  if (r.notes) out.push({ icon: 'note', title: r.notes.slice(0, 300) });
  return out;
}
const rateText = (c, r, value) => (r.type === 'cost' ? '' : r.type === 'material' ? c.money(value) : `${c.money(value)}/hr`);
function rateValue(c, k, text) {
  const r = c.doc.resources[k];
  if (text.trim() === '') return 0;
  if (r.type === 'material') return moneyValue(text);
  const rate = parseRate(text, c.S);
  if (rate == null) fail('A rate looks like "50/h", "400/d" or "90000/y".');
  return rate;
}

export const RESOURCE_FIELDS = {
  id: { title: 'ID', head: '', width: 46, align: 'right', fixed: true, get: (c, k) => String(k + 1) },
  info: { title: 'Indicators', head: '', width: 40, icons: resourceIndicators, get: () => '' },
  name: { title: 'Resource name', width: 200, get: (c, k) => c.doc.resources[k].name, edit: 'text', set: (c, k, text) => ({ name: text }) },
  type: { title: 'Type', width: 90, get: (c, k) => RESOURCE_TYPES[c.doc.resources[k].type], edit: 'select', options: () => options(RESOURCE_TYPES), value: (c, k) => c.doc.resources[k].type, set: (c, k, v) => ({ type: v }) },
  unitLabel: { title: 'Material label', width: 110, get: (c, k) => c.doc.resources[k].unitLabel, edit: 'text', can: (c, k) => c.doc.resources[k].type === 'material', set: (c, k, text) => ({ unitLabel: text }) },
  initials: { title: 'Initials', width: 70, get: (c, k) => c.doc.resources[k].initials, edit: 'text', set: (c, k, text) => ({ initials: text }) },
  group: { title: 'Group', width: 110, get: (c, k) => c.doc.resources[k].group, edit: 'text', set: (c, k, text) => ({ group: text }) },
  max: {
    title: 'Max units', width: 84, align: 'right', get: (c, k) => (isWork(c, k) ? formatPercent(c.doc.resources[k].max) : ''), edit: 'text', can: isWork,
    set: (c, k, text) => { const p = parsePercent(text); if (p == null) fail('Maximum units is a share of full time, such as 100% or 300% for a crew of three.'); return { max: p }; },
  },
  rate: { title: 'Standard rate', width: 110, align: 'right', get: (c, k) => rateText(c, c.doc.resources[k], c.doc.resources[k].rate), edit: 'text', can: (c, k) => c.doc.resources[k].type !== 'cost', set: (c, k, text) => ({ rate: rateValue(c, k, text) }) },
  overtime: { title: 'Overtime rate', width: 110, align: 'right', get: (c, k) => (isWork(c, k) ? rateText(c, c.doc.resources[k], c.doc.resources[k].overtime) : ''), edit: 'text', can: isWork, set: (c, k, text) => ({ overtime: rateValue(c, k, text) }) },
  perUse: { title: 'Cost per use', width: 104, align: 'right', get: (c, k) => (c.doc.resources[k].type === 'cost' ? '' : c.money(c.doc.resources[k].perUse)), edit: 'text', can: (c, k) => c.doc.resources[k].type !== 'cost', set: (c, k, text) => ({ perUse: text.trim() === '' ? 0 : moneyValue(text) }) },
  accrual: { title: 'Accrue at', width: 92, get: (c, k) => ACCRUALS[c.doc.resources[k].accrual], edit: 'select', options: () => options(ACCRUALS), value: (c, k) => c.doc.resources[k].accrual, set: (c, k, v) => ({ accrual: v }) },
  calendar: {
    title: 'Calendar', width: 130, get: (c, k) => { const r = c.doc.resources[k]; if (r.type !== 'work') return ''; const cal = c.calById.get(r.calendar || c.S.calendar); return cal ? cal.name : ''; },
    edit: 'select', options: (c) => c.doc.calendars.map((cal) => ({ value: cal.id, label: cal.name })), value: (c, k) => c.doc.resources[k].calendar || c.S.calendar, can: isWork,
    set: (c, k, v) => ({ calendar: v === c.S.calendar ? null : v }),
  },
  code: { title: 'Code', width: 90, get: (c, k) => c.doc.resources[k].code, edit: 'text', set: (c, k, text) => ({ code: text }) },
  email: { title: 'Email', width: 170, get: (c, k) => c.doc.resources[k].email, edit: 'text', set: (c, k, text) => ({ email: text }) },
  work: { title: 'Work', width: 90, align: 'right', get: (c, k) => { const r = c.doc.resources[k]; return r.type === 'work' ? formatWork(c.fig.resources.get(r.id).work) : ''; } },
  actualWork: { title: 'Actual work', width: 96, align: 'right', get: (c, k) => { const r = c.doc.resources[k]; return r.type === 'work' ? formatWork(c.fig.resources.get(r.id).actualWork) : ''; } },
  cost: { title: 'Cost', width: 104, align: 'right', get: (c, k) => c.money(c.fig.resources.get(c.doc.resources[k].id).cost) },
  actualCost: { title: 'Actual cost', width: 104, align: 'right', get: (c, k) => c.money(c.fig.resources.get(c.doc.resources[k].id).actualCost) },
  peak: { title: 'Peak units', width: 84, align: 'right', get: (c, k) => (isWork(c, k) ? formatPercent(c.fig.resources.get(c.doc.resources[k].id).peak) : ''), tone: (c, k) => (c.fig.resources.get(c.doc.resources[k].id).overallocated ? 'bad' : '') },
  tasks: { title: 'Tasks', width: 64, align: 'right', get: (c, k) => String(c.doc.assignments.filter((a) => a.resource === c.doc.resources[k].id).length) },
  notes: { title: 'Notes', width: 220, get: (c, k) => c.doc.resources[k].notes.replace(/\s+/g, ' '), edit: 'text', set: (c, k, text) => ({ notes: text }) },
};
export const RESOURCE_FIELD_GROUPS = [
  ['Resource', ['id', 'info', 'name', 'type', 'unitLabel', 'initials', 'group', 'code', 'email', 'calendar', 'notes']],
  ['Cost', ['max', 'rate', 'overtime', 'perUse', 'accrual', 'cost', 'actualCost']],
  ['Work', ['work', 'actualWork', 'peak', 'tasks']],
];

// ---- which tasks a filter shows --------------------------------------------------------------
export const TASK_FILTERS = {
  all: { label: 'All tasks', test: () => true },
  incomplete: { label: 'Not finished', test: (c, i) => c.sched.rows[i].actualFinish == null },
  completed: { label: 'Finished', test: (c, i) => c.sched.rows[i].actualFinish != null },
  inprogress: { label: 'Under way', test: (c, i) => c.sched.rows[i].actualStart != null && c.sched.rows[i].actualFinish == null },
  critical: { label: 'Critical', test: (c, i) => c.sched.rows[i].critical },
  late: {
    label: 'Late or behind',
    test: (c, i) => { const r = c.sched.rows[i], v = vary(c, i), t = c.doc.tasks[i]; return r.actualFinish == null && ((v && v.finishVar > 0) || r.finish < c.status || (r.start < c.status && r.actualStart == null) || (t.deadline && r.finish > parseMoment(t.deadline))); },
  },
  milestones: { label: 'Milestones', test: (c, i) => !c.o.summary[i] && (c.doc.tasks[i].milestone || c.doc.tasks[i].duration === 0) },
  summaries: { label: 'Summary tasks', test: (c, i) => c.o.summary[i] },
  overallocated: { label: 'With overloaded resources', test: (c, i) => c.fig.rows[i].overallocated },
  constrained: { label: 'With a date constraint', test: (c, i) => !c.o.summary[i] && !['asap', 'alap'].includes(c.doc.tasks[i].constraint) },
  unassigned: { label: 'With nobody assigned', test: (c, i) => !c.o.summary[i] && c.doc.tasks[i].duration > 0 && !c.doc.assignments.some((a) => a.task === c.doc.tasks[i].id) },
};

/**
 * The rows of the task table: tasks under a closed summary are left out, and with a filter only
 * the tasks that pass it and the summaries above them are kept.
 * @returns {number[]} rows of doc.tasks
 */
export function visibleTasks(c, { filter = 'all', text = '', collapse = true } = {}) {
  const n = c.doc.tasks.length, o = c.o;
  let keep = null;
  const words = text.trim().toLowerCase();
  let test = null;
  if (filter.startsWith('res:')) { const rid = filter.slice(4); const on = new Set(c.doc.assignments.filter((a) => a.resource === rid).map((a) => a.task)); test = (cc, i) => on.has(c.doc.tasks[i].id); }
  else if (filter !== 'all' && TASK_FILTERS[filter]) test = TASK_FILTERS[filter].test;
  if (test || words) {
    keep = new Array(n).fill(false);
    for (let i = 0; i < n; i++) {
      if (test && !test(c, i)) continue;
      if (words && !c.doc.tasks[i].name.toLowerCase().includes(words)) continue;
      keep[i] = true;
      for (let p = o.parent[i]; p >= 0 && !keep[p]; p = o.parent[p]) keep[p] = true;
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    if (keep && !keep[i]) continue;
    out.push(i);
    // with a filter on, closed summaries still hide what is under them unless something there passed
    if (collapse && c.doc.tasks[i].collapsed && o.summary[i] && !words && !test) i = o.end[i] - 1;
  }
  return out;
}
