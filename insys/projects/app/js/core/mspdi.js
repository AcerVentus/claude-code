// Microsoft Project XML (the "MSPDI" format, which Project opens and saves as .xml):
// writing a project out in it, and reading one in.
//
// The writer puts every element in the order Project's own schema lists them, and writes the
// worked-out schedule (early and late dates, slack, cost) as well as what was typed, so that
// other programs show the same plan before they recalculate it.
import { parseMoment, iso, DAY, dayOf, weekday, ymd, dayNumber, isoDay, clock, parseClock } from './time.js';
import { parseXml, escapeXml } from './xml.js';
import { newProject, newCalendar, newTask, newLink, newResource, newAssignment, cleanProject, BASELINES, nowStamp } from './model.js';
import { standardWeek, tidyHours, flattenExceptions, wholeWeek, allExceptions } from './calendar.js';
import { outline } from './outline.js';
import { findCycle, buildCalendars } from './schedule.js';
import { variance, earnedValue } from './cost.js';

const LINK = { FF: 0, FS: 1, SF: 2, SS: 3 };
const LINK_BACK = ['FF', 'FS', 'SF', 'SS'];
const CONSTRAINT = { asap: 0, alap: 1, mso: 2, mfo: 3, snet: 4, snlt: 5, fnet: 6, fnlt: 7 };
const CONSTRAINT_BACK = ['asap', 'alap', 'mso', 'mfo', 'snet', 'snlt', 'fnet', 'fnlt'];
const TYPE = { units: 0, duration: 1, work: 2 };
const TYPE_BACK = ['units', 'duration', 'work'];
const ACCRUE = { start: 1, end: 2, prorated: 3 };
const ACCRUE_BACK = { 1: 'start', 2: 'end', 3: 'prorated' };
const UNIT_CODE = { m: 3, h: 5, d: 7, w: 9, mo: 11 };
/** A duration format number to { unit, elapsed, estimated, percent }. */
function unitOf(code) {
  let c = Number(code) || 7, estimated = false;
  if (c >= 35) { estimated = true; c -= 32; }
  if (c === 19 || c === 20) return { unit: 'd', elapsed: c === 20, estimated, percent: true };
  const elapsed = c % 2 === 0 && c >= 4 && c <= 12;
  const unit = { 3: 'm', 5: 'h', 7: 'd', 9: 'w', 11: 'mo' }[elapsed ? c - 1 : c] || 'd';
  return { unit, elapsed, estimated, percent: false };
}
const formatCode = (unit, elapsed, estimated) => (UNIT_CODE[unit] || 7) + (elapsed ? 1 : 0) + (estimated ? 32 : 0);

const pt = (minutes) => { const m = Math.max(0, Math.round(minutes || 0)); return `PT${Math.floor(m / 60)}H${m % 60}M0S`; };
const stamp = (moment) => (moment == null ? null : `${iso(moment)}:00`);
const money = (v) => (Math.round((v || 0) * 10000) / 100).toString(); // Project keeps money in hundredths
const dec = (v, places = 2) => (Math.round((v || 0) * 10 ** places) / 10 ** places).toString();

// ---- writing ---------------------------------------------------------------------------
/**
 * @param {object} doc    the project
 * @param {object} sched  its schedule (core/schedule.js)
 * @param {object} fig    its figures (core/cost.js)
 * @param {object} [opts] { now: moment written as the current date }
 */
export function toMspdi(doc, sched, fig, opts = {}) {
  const out = [];
  const tag = (name, value) => { if (value != null) out.push(`<${name}>${escapeXml(value)}</${name}>`); };
  const s = doc.settings, o = sched.outline;
  const status = parseMoment(s.statusDate);
  const ev = earnedValue(doc, sched, fig, status ?? opts.now ?? sched.projectStart, 0);

  // calendars: the project's own, then one for each work resource (Project wants every resource to have its own)
  const calUid = new Map(doc.calendars.map((c, k) => [c.id, k + 1]));
  const calById = new Map(doc.calendars.map((c) => [c.id, c]));
  const resCal = new Map(); // resource id -> uid of its own calendar
  let nextCal = doc.calendars.length + 1;
  const extra = [];
  for (const r of doc.resources) {
    if (r.type !== 'work') continue;
    const def = r.calendar ? calById.get(r.calendar) : null;
    const uid = nextCal++;
    extra.push({ uid, name: r.name, base: calUid.get(def ? def.id : s.calendar) });
    resCal.set(r.id, uid);
  }

  out.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', '<Project xmlns="http://schemas.microsoft.com/project">');
  tag('SaveVersion', 14); tag('Name', doc.name); tag('Title', doc.name);
  if (s.company) tag('Company', s.company);
  if (s.manager) tag('Manager', s.manager);
  if (s.author) tag('Author', s.author);
  tag('CreationDate', String(doc.createdAt || nowStamp()).slice(0, 19)); tag('LastSaved', String(doc.updatedAt || nowStamp()).slice(0, 19));
  tag('ScheduleFromStart', 1); tag('StartDate', stamp(sched.projectStart)); tag('FinishDate', stamp(sched.finish));
  tag('FYStartDate', 1); tag('CriticalSlackLimit', Math.round((s.criticalSlack || 0) / s.minutesPerDay));
  tag('CurrencyDigits', 2); tag('CurrencySymbol', s.currency); if (s.currencyCode) tag('CurrencyCode', s.currencyCode); tag('CurrencySymbolPosition', 0);
  tag('CalendarUID', calUid.get(s.calendar)); tag('DefaultStartTime', `${clock(s.dayStart)}:00`); tag('DefaultFinishTime', `${clock(s.dayEnd % DAY)}:00`);
  tag('MinutesPerDay', s.minutesPerDay); tag('MinutesPerWeek', s.minutesPerWeek); tag('DaysPerMonth', s.daysPerMonth);
  tag('DefaultTaskType', 0); tag('DefaultFixedCostAccrual', 2); tag('DefaultStandardRate', 0); tag('DefaultOvertimeRate', 0);
  tag('DurationFormat', 7); tag('WorkFormat', 2); tag('EditableActualCosts', 0); tag('HonorConstraints', 1); tag('EarnedValueMethod', 0);
  tag('InsertedProjectsLikeSummary', 1); tag('MultipleCriticalPaths', 0); tag('NewTasksEffortDriven', 0); tag('NewTasksEstimated', 1);
  tag('SplitsInProgressTasks', 1); tag('SpreadActualCost', 0); tag('SpreadPercentComplete', 0); tag('TaskUpdatesResource', 1);
  tag('FiscalYearStart', 0); tag('WeekStartDay', s.weekStart); tag('MoveCompletedEndsBack', 0); tag('MoveRemainingStartsBack', 0); tag('MoveRemainingStartsForward', 0); tag('MoveCompletedEndsForward', 0);
  tag('BaselineForEarnedValue', 0); tag('AutoAddNewResourcesAndTasks', 1);
  if (status != null) tag('StatusDate', stamp(status));
  if (opts.now != null) tag('CurrentDate', stamp(opts.now));
  tag('Autolink', 0); tag('NewTasksAreManual', 0);

  const times = (hours) => { out.push('<WorkingTimes>'); for (const [a, b] of hours) out.push(`<WorkingTime><FromTime>${clock(a)}:00</FromTime><ToTime>${clock(b % DAY)}:00</ToTime></WorkingTime>`); out.push('</WorkingTimes>'); };
  const writeCal = (uid, name, base, week, exceptions) => {
    out.push('<Calendar>');
    tag('UID', uid); tag('Name', name); tag('IsBaseCalendar', base ? 0 : 1); tag('IsBaselineCalendar', 0); tag('BaseCalendarUID', base || -1);
    out.push('<WeekDays>');
    for (let d = 0; d < 7; d++) {
      const hours = week[d];
      if (hours == null) continue; // this day is as the base calendar has it
      out.push('<WeekDay>'); tag('DayType', d + 1); tag('DayWorking', hours.length ? 1 : 0); if (hours.length) times(hours); out.push('</WeekDay>');
    }
    // the older way of writing a day off, which some programs still read
    for (const ex of exceptions) {
      out.push('<WeekDay>'); tag('DayType', 0); tag('DayWorking', ex.hours.length ? 1 : 0);
      out.push(`<TimePeriod><FromDate>${ex.from}T00:00:00</FromDate><ToDate>${ex.to}T23:59:00</ToDate></TimePeriod>`);
      if (ex.hours.length) times(ex.hours);
      out.push('</WeekDay>');
    }
    out.push('</WeekDays>');
    if (exceptions.length) {
      out.push('<Exceptions>');
      for (const ex of exceptions) {
        const days = dayOf(parseMoment(ex.to)) - dayOf(parseMoment(ex.from)) + 1;
        out.push('<Exception>'); tag('EnteredByOccurrences', 0);
        out.push(`<TimePeriod><FromDate>${ex.from}T00:00:00</FromDate><ToDate>${ex.to}T23:59:00</ToDate></TimePeriod>`);
        tag('Occurrences', days); tag('Name', ex.name || ''); tag('Type', 1); tag('DayWorking', ex.hours.length ? 1 : 0);
        if (ex.hours.length) times(ex.hours);
        out.push('</Exception>');
      }
      out.push('</Exceptions>');
    }
    out.push('</Calendar>');
  };
  out.push('<Calendars>');
  // Project only knows base calendars and a resource's own calendar, and a task's calendar must be a base calendar,
  // so a calendar that stands on another is written whole
  for (const c of doc.calendars) writeCal(calUid.get(c.id), c.name, null, wholeWeek(doc.calendars, c), flattenExceptions(allExceptions(doc.calendars, c)));
  for (const e of extra) writeCal(e.uid, e.name, e.base, Array(7).fill(null), []);
  out.push('</Calendars>');

  // tasks: Project's own first row, number 0, stands for the whole project
  const uid = new Map(doc.tasks.map((t, i) => [t.id, i + 1]));
  const predsOf = new Map();
  for (const l of doc.links) { if (!predsOf.has(l.to)) predsOf.set(l.to, []); predsOf.get(l.to).push(l); }
  const outlineNumber = new Array(doc.tasks.length);
  { const number = (list, prefix) => list.forEach((i, k) => { outlineNumber[i] = `${prefix}${k + 1}`; number(o.children[i], `${outlineNumber[i]}.`); }); number(o.roots, ''); }
  const created = String(doc.createdAt || nowStamp()).slice(0, 19);
  const tenths = (minutes) => Math.round((minutes || 0) * 10);

  out.push('<Tasks>');
  {
    const t = fig.total, dur = sched.calendar.work(sched.start, sched.finish);
    out.push('<Task>');
    tag('UID', 0); tag('ID', 0); tag('Name', doc.name); tag('Active', 1); tag('Manual', 0); tag('Type', 1); tag('IsNull', 0); tag('CreateDate', created);
    tag('WBS', '0'); tag('OutlineNumber', '0'); tag('OutlineLevel', 0); tag('Priority', 500); tag('Start', stamp(sched.start)); tag('Finish', stamp(sched.finish));
    tag('Duration', pt(dur)); tag('DurationFormat', 7); tag('Work', pt(t.work)); tag('ResumeValid', 0); tag('EffortDriven', 0); tag('Recurring', 0); tag('OverAllocated', 0);
    tag('Estimated', 0); tag('Milestone', 0); tag('Summary', 1); tag('Critical', doc.tasks.length ? 1 : 0); tag('IsSubproject', 0); tag('IsSubprojectReadOnly', 0); tag('ExternalTask', 0);
    tag('FixedCost', 0); tag('FixedCostAccrual', 3); tag('PercentComplete', Math.round(t.percent)); tag('PercentWorkComplete', t.work > 0 ? Math.round((t.actualWork / t.work) * 100) : Math.round(t.percent));
    tag('Cost', money(t.cost)); tag('ActualDuration', pt((dur * t.percent) / 100)); tag('ActualCost', money(t.actualCost)); tag('ActualWork', pt(t.actualWork));
    tag('RemainingDuration', pt(dur - Math.round((dur * t.percent) / 100))); tag('RemainingCost', money(t.remainingCost)); tag('RemainingWork', pt(t.remainingWork));
    tag('ConstraintType', 0); tag('CalendarUID', -1); tag('LevelAssignments', 1); tag('LevelingCanSplit', 1); tag('IgnoreResourceCalendar', 0); tag('HideBar', 0); tag('Rollup', 0);
    out.push('</Task>');
  }
  doc.tasks.forEach((t, i) => {
    const r = sched.rows[i], f = fig.rows[i], summary = o.summary[i], p = sched.scheduler.p[i];
    const percent = Math.round(f.percent);
    const length = summary ? r.duration : t.duration;
    const unit = summary ? 'd' : t.unit, elapsed = !summary && t.elapsed;
    const done = summary ? Math.round((length * f.percent) / 100) : r.actualFinish != null ? length : Math.round(length * p.frac);
    const v = variance(doc, sched, fig, i, 0), e = ev.rows[i];
    out.push('<Task>');
    tag('UID', i + 1); tag('ID', i + 1); tag('Name', t.name); tag('Active', 1); tag('Manual', !summary && t.manual ? 1 : 0); tag('Type', summary ? 1 : TYPE[t.type] ?? 0); tag('IsNull', 0); tag('CreateDate', created);
    tag('WBS', o.wbs[i]); tag('OutlineNumber', outlineNumber[i]); tag('OutlineLevel', t.level + 1); tag('Priority', t.priority);
    tag('Start', stamp(r.start)); tag('Finish', stamp(r.finish)); tag('Duration', pt(length)); tag('DurationFormat', formatCode(unit, elapsed, !summary && t.estimated)); tag('Work', pt(f.work));
    if (!summary && r.actualStart != null && r.actualFinish == null) { tag('Stop', stamp(r.stop)); tag('Resume', stamp(r.parts.length > 1 ? r.parts[1][0] : r.stop)); }
    tag('ResumeValid', 0); tag('EffortDriven', !summary && t.effort ? 1 : 0); tag('Recurring', 0); tag('OverAllocated', f.overallocated ? 1 : 0);
    tag('Estimated', !summary && t.estimated ? 1 : 0); tag('Milestone', !summary && (t.milestone || t.duration === 0) ? 1 : 0); tag('Summary', summary ? 1 : 0); tag('Critical', r.critical ? 1 : 0);
    tag('IsSubproject', 0); tag('IsSubprojectReadOnly', 0); tag('ExternalTask', 0);
    tag('EarlyStart', stamp(r.es)); tag('EarlyFinish', stamp(r.ef)); tag('LateStart', stamp(r.ls)); tag('LateFinish', stamp(r.lf));
    tag('StartVariance', tenths(v ? v.startVar : 0)); tag('FinishVariance', tenths(v ? v.finishVar : 0)); tag('WorkVariance', dec((v ? v.workVar : 0) * 1000));
    tag('FreeSlack', tenths(r.freeSlack)); tag('TotalSlack', tenths(r.totalSlack)); tag('StartSlack', tenths(r.startSlack)); tag('FinishSlack', tenths(r.finishSlack));
    tag('FixedCost', money(t.fixedCost)); tag('FixedCostAccrual', ACCRUE[t.fixedAccrual] || 2); tag('PercentComplete', percent); tag('PercentWorkComplete', Math.round(f.percentWork));
    tag('Cost', money(f.cost)); tag('OvertimeCost', 0); tag('OvertimeWork', pt(0));
    if (r.actualStart != null) tag('ActualStart', stamp(r.actualStart));
    if (r.actualFinish != null) tag('ActualFinish', stamp(r.actualFinish));
    tag('ActualDuration', pt(done)); tag('ActualCost', money(f.actualCost)); tag('ActualOvertimeCost', 0); tag('ActualWork', pt(f.actualWork)); tag('ActualOvertimeWork', pt(0)); tag('RegularWork', pt(f.work));
    tag('RemainingDuration', pt(length - done)); tag('RemainingCost', money(f.remainingCost)); tag('RemainingWork', pt(f.remainingWork)); tag('RemainingOvertimeCost', 0); tag('RemainingOvertimeWork', pt(0));
    tag('ACWP', dec(e ? e.acwp : f.actualCost)); tag('CV', dec(e ? e.cv : 0));
    const constraint = summary ? 'asap' : p.constraint;
    tag('ConstraintType', CONSTRAINT[constraint]); tag('CalendarUID', !summary && t.calendar && calUid.has(t.calendar) ? calUid.get(t.calendar) : -1);
    if (constraint !== 'asap' && constraint !== 'alap') tag('ConstraintDate', stamp(p.cdate));
    if (!summary && p.deadline != null) tag('Deadline', stamp(p.deadline));
    tag('LevelAssignments', 1); tag('LevelingCanSplit', 1); tag('LevelingDelay', tenths(summary ? 0 : t.levelDelay)); tag('LevelingDelayFormat', 8);
    tag('IgnoreResourceCalendar', !summary && t.ignoreResCal ? 1 : 0);
    if (t.notes) tag('Notes', t.notes);
    tag('HideBar', 0); tag('Rollup', 0); tag('BCWS', dec(e ? e.bcws : 0)); tag('BCWP', dec(e ? e.bcwp : 0)); tag('PhysicalPercentComplete', 0); tag('EarnedValueMethod', 0);
    for (const l of predsOf.get(t.id) || []) {
      if (!uid.has(l.from)) continue;
      out.push('<PredecessorLink>'); tag('PredecessorUID', uid.get(l.from)); tag('Type', LINK[l.type]); tag('CrossProject', 0);
      if (l.lagPercent != null) { tag('LinkLag', Math.round(l.lagPercent)); tag('LagFormat', 19); } else { tag('LinkLag', tenths(l.lag)); tag('LagFormat', formatCode(l.lagUnit, l.lagElapsed, false)); }
      out.push('</PredecessorLink>');
    }
    for (let nb = 0; nb < BASELINES; nb++) {
      const b = t.baselines && t.baselines[nb];
      if (!b) continue;
      out.push('<Baseline>'); tag('Number', nb); tag('Interim', 0); tag('Start', `${b.start}:00`); tag('Finish', `${b.finish}:00`); tag('Duration', pt(b.duration)); tag('DurationFormat', formatCode(unit, elapsed, false));
      tag('EstimatedDuration', 0); tag('Work', pt(b.work)); tag('Cost', money(b.cost)); out.push('</Baseline>');
    }
    if (!summary && t.manual) { tag('ManualStart', stamp(r.start)); tag('ManualFinish', stamp(r.finish)); tag('ManualDuration', pt(length)); }
    out.push('</Task>');
  });
  out.push('</Tasks>');

  const ruid = new Map(doc.resources.map((r, k) => [r.id, k + 1]));
  out.push('<Resources>');
  doc.resources.forEach((r, k) => {
    const f = fig.resources.get(r.id);
    out.push('<Resource>');
    tag('UID', k + 1); tag('ID', k + 1); tag('Name', r.name); tag('Type', r.type === 'work' ? 1 : 0); tag('IsNull', 0); tag('Initials', r.initials || '');
    if (r.type === 'material' && r.unitLabel) tag('MaterialLabel', r.unitLabel);
    if (r.code) tag('Code', r.code);
    if (r.group) tag('Group', r.group);
    tag('WorkGroup', 0);
    if (r.email) tag('EmailAddress', r.email);
    tag('MaxUnits', dec(r.type === 'work' ? r.max : 0)); tag('PeakUnits', dec(f.peak)); tag('OverAllocated', f.overallocated ? 1 : 0); tag('CanLevel', 1); tag('AccrueAt', ACCRUE[r.accrual] || 3);
    tag('Work', pt(f.work)); tag('RegularWork', pt(f.work)); tag('OvertimeWork', pt(0)); tag('ActualWork', pt(f.actualWork)); tag('RemainingWork', pt(f.work - f.actualWork));
    tag('ActualOvertimeWork', pt(0)); tag('RemainingOvertimeWork', pt(0)); tag('PercentWorkComplete', f.work > 0 ? Math.round((f.actualWork / f.work) * 100) : 0);
    tag('StandardRate', dec(r.rate, 4)); tag('StandardRateFormat', r.type === 'material' ? 8 : 2); tag('Cost', money(f.cost)); tag('OvertimeRate', dec(r.overtime, 4)); tag('OvertimeRateFormat', r.type === 'material' ? 8 : 2);
    tag('OvertimeCost', 0); tag('CostPerUse', money(r.perUse)); tag('ActualCost', money(f.actualCost)); tag('ActualOvertimeCost', 0); tag('RemainingCost', money(f.cost - f.actualCost)); tag('RemainingOvertimeCost', 0);
    if (resCal.has(r.id)) tag('CalendarUID', resCal.get(r.id));
    if (r.notes) tag('Notes', r.notes);
    tag('IsGeneric', 0); tag('IsInactive', 0); tag('IsEnterprise', 0); tag('BookingType', 0);
    if (r.type === 'cost') tag('IsCostResource', 1);
    tag('IsBudget', 0);
    out.push('</Resource>');
  });
  out.push('</Resources>');

  out.push('<Assignments>');
  let auid = 0;
  for (const a of doc.assignments) {
    const f = fig.assignments.get(a.id);
    if (!f || !uid.has(a.task) || !ruid.has(a.resource)) continue;
    out.push('<Assignment>');
    tag('UID', ++auid); tag('TaskUID', uid.get(a.task)); tag('ResourceUID', ruid.get(a.resource));
    tag('PercentWorkComplete', f.work > 0 ? Math.round((f.actualWork / f.work) * 100) : 0); tag('ActualCost', money(f.actualCost)); tag('ActualOvertimeCost', 0); tag('ActualOvertimeWork', pt(0));
    tag('ActualWork', pt(f.actualWork)); tag('ACWP', dec(f.actualCost)); tag('Confirmed', 0); tag('Cost', money(f.cost)); tag('CostRateTable', 0); tag('CostVariance', 0); tag('CV', 0); tag('Delay', 0);
    tag('Finish', stamp(f.finish)); tag('FinishVariance', 0); tag('WorkVariance', 0); tag('HasFixedRateUnits', 1); tag('FixedMaterial', f.type === 'material' ? 1 : 0);
    tag('LevelingDelay', 0); tag('LevelingDelayFormat', 7); tag('LinkedFields', 0); tag('Milestone', 0); tag('Overallocated', f.overallocated ? 1 : 0); tag('OvertimeCost', 0); tag('OvertimeWork', pt(0));
    tag('RegularWork', pt(f.work)); tag('RemainingCost', money(f.remainingCost)); tag('RemainingOvertimeCost', 0); tag('RemainingOvertimeWork', pt(0)); tag('RemainingWork', pt(f.remainingWork));
    tag('ResponsePending', 0); tag('Start', stamp(f.start)); tag('StartVariance', 0); tag('Units', dec(f.type === 'cost' ? 1 : a.units, 4)); tag('UpdateNeeded', 0); tag('VAC', 0); tag('Work', pt(f.work)); tag('WorkContour', 0);
    tag('BCWS', 0); tag('BCWP', 0); tag('BookingType', 0);
    out.push('</Assignment>');
  }
  out.push('</Assignments>', '</Project>');
  return out.join('\n');
}

// ---- reading ---------------------------------------------------------------------------
const isoIn = (text) => { const m = parseMoment(text); return m == null ? null : iso(m); };
/** "PT8H30M0S" (also with days, as "P1DT2H") to minutes, or null. */
export function parsePt(text) {
  const m = /^\s*(-)?P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  const mins = (Number(m[2] || 0) * 365 + Number(m[3] || 0) * 30 + Number(m[4] || 0)) * 1440 + Number(m[5] || 0) * 60 + Number(m[6] || 0) + Number(m[7] || 0) / 60;
  return Math.round(m[1] ? -mins : mins);
}
function hoursOf(node) {
  const list = [];
  const wt = node && node.child('WorkingTimes');
  for (const w of wt ? wt.all('WorkingTime') : []) {
    const a = parseClock(w.val('FromTime')), b0 = parseClock(w.val('ToTime'));
    if (a == null || b0 == null) continue;
    const b = b0 <= a ? DAY : b0; // "to 00:00" is the midnight that ends the day
    list.push([a, b]);
  }
  return tidyHours(list);
}
/** The days a repeating exception stands for, as [from, to] day numbers. */
function exceptionDays(ex, from, to) {
  const type = ex.num('Type') ?? 1, period = Math.max(1, ex.num('Period') ?? 1), max = ex.bool('EnteredByOccurrences') ? Math.max(1, ex.num('Occurrences') ?? 1) : Infinity;
  if (type <= 1 || (type === 7 && period === 1)) return [[from, to]];
  const out = [];
  const push = (d) => { if (d >= from && d <= to && out.length < max && out.length < 2000) out.push([d, d]); };
  const nth = (y, m, item, pos) => { // the first, second ... last given weekday of a month
    const want = ((item ?? 3) - 3 + 7) % 7; // 3 is Sunday
    if (pos >= 4) { const last = dayNumber(y, m + 1, 1) - 1; return last - ((weekday(last) - want + 7) % 7); }
    const first = dayNumber(y, m, 1); return first + ((want - weekday(first) + 7) % 7) + 7 * pos;
  };
  const start = ymd(from);
  if (type === 7) { for (let d = from; d <= to && out.length < max; d += period) push(d); }
  else if (type === 6) {
    const mask = ex.num('DaysOfWeek') ?? 0, week0 = from - weekday(from);
    for (let w = week0; w <= to && out.length < max; w += 7 * period) for (let k = 0; k < 7; k++) if (mask & (1 << k)) push(w + k);
  } else if (type === 4 || type === 5) {
    for (let k = 0; k < 1200 && out.length < max; k += period) {
      const y = start.y + Math.floor((start.m - 1 + k) / 12), m = ((start.m - 1 + k) % 12) + 1;
      const d = type === 4 ? dayNumber(y, m, ex.num('MonthDay') ?? 1) : nth(y, m, ex.num('MonthItem'), ex.num('MonthPosition') ?? 0);
      if (d > to) break;
      if (type === 4 && ymd(d).m !== m) continue; // the 31st of a short month
      push(d);
    }
  } else if (type === 2 || type === 3) {
    const month = (ex.num('Month') ?? 0) + 1;
    for (let y = start.y; y < start.y + 100 && out.length < max; y++) {
      const d = type === 2 ? dayNumber(y, month, ex.num('MonthDay') ?? 1) : nth(y, month, ex.num('MonthItem'), ex.num('MonthPosition') ?? 0);
      if (d > to) break;
      push(d);
    }
  } else return [[from, to]];
  return out;
}

/**
 * Reads Microsoft Project XML. Returns { doc, notes, fileDates }: the project, and what could not be
 * carried over, in plain words. Throws when the text is not a Project XML file.
 */
export function fromMspdi(text) {
  const root = parseXml(text);
  if (root.name !== 'Project' || !root.child('Tasks') && !root.child('Calendars') && !root.child('Resources')) throw new Error('This is not a Microsoft Project XML file.');
  const notes = [];
  const doc = newProject({ name: root.val('Title') || root.val('Name') || 'Imported project' });
  doc.name = String(doc.name).replace(/\.(xml|mpp)$/i, '');
  const s = doc.settings;
  s.author = root.val('Author') || ''; s.company = root.val('Company') || ''; s.manager = root.val('Manager') || '';
  s.minutesPerDay = root.num('MinutesPerDay') || 480; s.minutesPerWeek = root.num('MinutesPerWeek') || 2400; s.daysPerMonth = root.num('DaysPerMonth') || 20;
  const ds = parseClock(root.val('DefaultStartTime')), df = parseClock(root.val('DefaultFinishTime'));
  if (ds != null) s.dayStart = ds;
  if (df != null && df > 0) s.dayEnd = df;
  if (root.val('CurrencySymbol')) s.currency = root.val('CurrencySymbol');
  s.currencyCode = root.val('CurrencyCode') || '';
  if (root.num('WeekStartDay') === 0) s.weekStart = 0;
  s.criticalSlack = Math.max(0, (root.num('CriticalSlackLimit') || 0) * s.minutesPerDay);
  s.statusDate = isoIn(root.val('StatusDate'));
  if (root.val('ScheduleFromStart') === '0') notes.push('The file is scheduled back from its finish date. InSys Projects schedules from the start date, so dates may differ.');

  // calendars
  doc.calendars = [];
  const calNodes = root.child('Calendars') ? root.child('Calendars').all('Calendar') : [];
  const calId = new Map(); // uid -> our id
  const calNode = new Map();
  for (const c of calNodes) { const u = c.val('UID'); if (u != null) calNode.set(u, c); }
  const usedBy = new Set(); // calendars that only exist as a resource's own calendar
  const resNodes = root.child('Resources') ? root.child('Resources').all('Resource') : [];
  for (const r of resNodes) { const u = r.val('CalendarUID'); if (u != null && calNode.has(u) && calNode.get(u).val('IsBaseCalendar') !== '1') usedBy.add(u); }
  const readCal = (c, forResource) => {
    const baseUid = c.val('BaseCalendarUID');
    const hasBase = baseUid != null && baseUid !== '-1' && baseUid !== '0' && calNode.has(baseUid) && baseUid !== c.val('UID');
    const week = Array(7).fill(null), exceptions = [];
    const legacy = [];
    const wd = c.child('WeekDays');
    for (const d of wd ? wd.all('WeekDay') : []) {
      const type = d.num('DayType');
      const hours = d.bool('DayWorking') ? hoursOf(d) : [];
      if (type >= 1 && type <= 7) week[type - 1] = hours;
      else if (type === 0 && d.child('TimePeriod')) {
        const from = parseMoment(d.child('TimePeriod').val('FromDate')), to = parseMoment(d.child('TimePeriod').val('ToDate'));
        if (from != null && to != null && to >= from) legacy.push({ name: '', from: isoDay(dayOf(from)), to: isoDay(dayOf(to)), hours });
      }
    }
    const exs = c.child('Exceptions');
    if (exs) {
      // Where exceptions share a day, Project takes the one that repeats least: a single date first, then
      // daily, yearly, monthly and weekly ones. Here the exception further down the list wins, so they
      // are listed the other way round.
      const ranked = [];
      for (const ex of exs.all('Exception')) {
        const tp = ex.child('TimePeriod');
        const from = tp && parseMoment(tp.val('FromDate')), to = tp && parseMoment(tp.val('ToDate'));
        if (from == null || to == null || to < from) continue;
        const hours = ex.bool('DayWorking') ? hoursOf(ex) : [];
        const type = ex.num('Type') ?? 1;
        const rank = dayOf(from) === dayOf(to) ? 4 : type === 6 ? 0 : type === 4 || type === 5 ? 1 : type === 2 || type === 3 ? 2 : 3;
        for (const [a, b] of exceptionDays(ex, dayOf(from), dayOf(to))) ranked.push({ rank, ex: { name: ex.val('Name') || '', from: isoDay(a), to: isoDay(b), hours } });
      }
      ranked.sort((x, y) => x.rank - y.rank); // (a stable sort: the file's order is kept within a kind)
      for (const r of ranked) exceptions.push(r.ex);
    } else exceptions.push(...legacy);
    if (!hasBase) { const std = standardWeek(); for (let d = 0; d < 7; d++) if (week[d] == null) week[d] = std[d]; }
    return { week, exceptions, baseUid: hasBase ? baseUid : null, plain: week.every((h) => h == null) && !exceptions.length, forResource };
  };
  const parsed = new Map();
  for (const [u, c] of calNode) parsed.set(u, readCal(c, usedBy.has(u)));
  for (const [u, c] of calNode) {
    const p = parsed.get(u);
    if (p.forResource && p.plain) continue; // a resource's calendar that changes nothing: the resource simply uses its base
    const cal = newCalendar({ name: c.val('Name') || 'Calendar', week: p.week, exceptions: p.exceptions });
    calId.set(u, cal.id);
    doc.calendars.push(cal);
  }
  for (const [u] of calNode) { const p = parsed.get(u), id = calId.get(u); if (id && p.baseUid && calId.has(p.baseUid)) doc.calendars.find((c) => c.id === id).base = calId.get(p.baseUid); }
  const resolveCal = (u) => { // the calendar a uid stands for, looking through an unchanged resource calendar to its base
    for (let k = 0; k < 20 && u != null; k++) { if (calId.has(u)) return calId.get(u); const p = parsed.get(u); u = p ? p.baseUid : null; }
    return null;
  };
  if (!doc.calendars.length) doc.calendars.push(newCalendar({ name: 'Standard' }));
  s.calendar = resolveCal(root.val('CalendarUID')) || doc.calendars[0].id;
  const start = parseMoment(root.val('StartDate'));

  // tasks
  const taskNodes = root.child('Tasks') ? root.child('Tasks').all('Task') : [];
  const taskId = new Map(), fileDates = new Map();
  const pending = [];
  let blanks = 0, external = 0, earliest = null;
  const rows = taskNodes.map((n) => ({ n, id: n.num('ID') ?? 0 })).sort((a, b) => a.id - b.id);
  for (const { n } of rows) {
    const u = n.val('UID');
    if (u == null) continue;
    if (n.bool('IsNull')) { blanks++; continue; }
    const level = n.num('OutlineLevel') ?? 1;
    if (u === '0' || level <= 0) continue; // the row that stands for the whole project
    if (n.bool('ExternalTask')) { external++; continue; }
    const fmt = unitOf(n.val('DurationFormat'));
    const summary = n.bool('Summary');
    const duration = parsePt(n.val('Duration')) ?? 0;
    const percent = Math.max(0, Math.min(100, n.num('PercentComplete') ?? 0));
    const manual = n.bool('Manual');
    const constraint = CONSTRAINT_BACK[n.num('ConstraintType') ?? 0] || 'asap';
    const t = newTask({
      name: n.val('Name') || '', level: level - 1, duration, unit: fmt.unit, elapsed: fmt.elapsed, estimated: fmt.estimated || n.bool('Estimated'),
      milestone: n.bool('Milestone'), manual: manual && !summary, manualStart: manual ? isoIn(n.val('ManualStart') || n.val('Start')) : null,
      constraint, constraintDate: isoIn(n.val('ConstraintDate')), deadline: isoIn(n.val('Deadline')),
      calendar: n.val('CalendarUID') != null && n.val('CalendarUID') !== '-1' ? resolveCal(n.val('CalendarUID')) : null, ignoreResCal: n.bool('IgnoreResourceCalendar'),
      // (Project marks every summary as fixed duration; that says nothing about the task should it become a plain one again)
      type: n.bool('Summary') ? 'units' : TYPE_BACK[n.num('Type') ?? 0] || 'units', effort: n.bool('EffortDriven'), priority: n.num('Priority') ?? 500,
      percent, actualStart: isoIn(n.val('ActualStart')), actualFinish: isoIn(n.val('ActualFinish')),
      fixedCost: (n.num('FixedCost') || 0) / 100, fixedAccrual: ACCRUE_BACK[n.num('FixedCostAccrual')] || 'end', notes: n.val('Notes') || '',
      levelDelay: Math.max(0, Math.round((n.num('LevelingDelay') || 0) / 10)),
    });
    if (summary) { t.percent = 0; t.actualStart = null; t.actualFinish = null; t.constraint = 'asap'; t.constraintDate = null; }
    else {
      if (t.percent > 0 && !t.actualStart) t.actualStart = isoIn(n.val('Start'));
      if (t.percent >= 100 && !t.actualFinish) t.actualFinish = isoIn(n.val('Finish'));
      if (t.percent < 100) t.actualFinish = null;
      const stop = parseMoment(n.val('Stop')), resume = parseMoment(n.val('Resume'));
      if (t.percent > 0 && t.percent < 100 && stop != null && resume != null && resume > stop) t.resume = iso(resume);
    }
    const st = parseMoment(n.val('Start'));
    if (st != null && (earliest == null || st < earliest)) earliest = st;
    for (const b of n.all('Baseline')) {
      const nb = b.num('Number');
      const bs = isoIn(b.val('Start')), bf = isoIn(b.val('Finish'));
      if (nb == null || nb < 0 || nb >= BASELINES || !bs || !bf) continue;
      t.baselines[nb] = { start: bs, finish: bf, duration: parsePt(b.val('Duration')) ?? 0, work: parsePt(b.val('Work')) ?? 0, cost: (b.num('Cost') || 0) / 100 };
      doc.baselineInfo[nb] = doc.baselineInfo[nb] || { savedAt: nowStamp() };
    }
    taskId.set(u, t.id);
    doc.tasks.push(t);
    const fs = isoIn(n.val('Start')), ff = isoIn(n.val('Finish'));
    if (!summary && fs && ff) fileDates.set(t.id, { start: fs, finish: ff });
    for (const l of n.all('PredecessorLink')) pending.push({ to: t.id, l });
  }
  s.start = iso(start ?? earliest ?? parseMoment(s.start));
  let prev = -1;
  for (const t of doc.tasks) { t.level = Math.min(t.level, prev + 1); prev = t.level; }
  if (blanks) notes.push(`${blanks} blank ${blanks === 1 ? 'row was' : 'rows were'} left out.`);
  if (external) notes.push(`${external} ${external === 1 ? 'task that belongs' : 'tasks that belong'} to another project ${external === 1 ? 'was' : 'were'} left out.`);

  // links
  let crossed = 0, dropped = 0;
  const pairs = new Set();
  for (const { to, l } of pending) {
    if (l.bool('CrossProject')) { crossed++; continue; }
    const from = taskId.get(l.val('PredecessorUID'));
    if (!from || from === to || pairs.has(`${from}>${to}`)) { dropped++; continue; }
    pairs.add(`${from}>${to}`);
    const fmt = unitOf(l.val('LagFormat')), lag = l.num('LinkLag') || 0;
    doc.links.push(newLink({ from, to, type: LINK_BACK[l.num('Type') ?? 1] || 'FS', lag: fmt.percent ? 0 : Math.round(lag / 10), lagUnit: fmt.unit, lagElapsed: fmt.elapsed, lagPercent: fmt.percent ? lag : null }));
  }
  if (crossed) notes.push(`${crossed} ${crossed === 1 ? 'link' : 'links'} to other projects ${crossed === 1 ? 'was' : 'were'} left out.`);
  // links that this app cannot hold: between a summary and a task under it, or running in a circle
  const o = outline(doc.tasks);
  doc.links = doc.links.filter((l) => {
    const a = o.index.get(l.from), b = o.index.get(l.to);
    const inside = (a < b && b < o.end[a]) || (b < a && a < o.end[b]);
    if (inside) dropped++;
    return !inside;
  });
  for (let guard = 0; guard < 10000; guard++) {
    const loop = findCycle(doc);
    if (!loop) break;
    const ids = new Set(loop);
    const at = doc.links.findIndex((l) => ids.has(l.from) && ids.has(l.to));
    doc.links.splice(at >= 0 ? at : doc.links.length - 1, 1);
    dropped++;
  }
  if (dropped) notes.push(`${dropped} ${dropped === 1 ? 'link' : 'links'} could not be kept (they ran in a circle, were doubled, or joined a summary to its own tasks).`);

  // resources and assignments
  const resId = new Map();
  for (const n of resNodes) {
    const u = n.val('UID');
    if (u == null || n.bool('IsNull') || (u === '0' && !n.val('Name'))) continue;
    const type = n.bool('IsCostResource') ? 'cost' : n.val('Type') === '0' ? 'material' : 'work';
    let calendar = null;
    if (type === 'work' && n.val('CalendarUID') != null) { calendar = resolveCal(n.val('CalendarUID')); if (calendar === s.calendar) calendar = null; }
    const r = newResource({
      name: n.val('Name') || 'Resource', type, initials: n.val('Initials') || undefined, group: n.val('Group') || '', code: n.val('Code') || '',
      max: n.num('MaxUnits') ?? 1, rate: n.num('StandardRate') || 0, overtime: n.num('OvertimeRate') || 0, perUse: (n.num('CostPerUse') || 0) / 100,
      accrual: ACCRUE_BACK[n.num('AccrueAt')] || 'prorated', calendar, unitLabel: n.val('MaterialLabel') || '', email: n.val('EmailAddress') || '', notes: n.val('Notes') || '',
    });
    resId.set(u, r.id);
    doc.resources.push(r);
  }
  const summaryIds = new Set(doc.tasks.filter((_, i) => o.summary[i]).map((t) => t.id));
  let onSummary = 0;
  const seen = new Set(), asgDates = new Map(); // (the start and finish the file gives each assignment)
  const resById = new Map(doc.resources.map((r) => [r.id, r]));
  for (const n of root.child('Assignments') ? root.child('Assignments').all('Assignment') : []) {
    const task = taskId.get(n.val('TaskUID')), resource = resId.get(n.val('ResourceUID'));
    if (!task || !resource || seen.has(`${task}>${resource}`)) continue;
    if (summaryIds.has(task)) { onSummary++; continue; }
    seen.add(`${task}>${resource}`);
    const type = resById.get(resource).type;
    const asg = newAssignment({ task, resource, units: n.num('Units') ?? 1, work: type === 'work' ? parsePt(n.val('Work')) ?? 0 : 0, cost: type === 'cost' ? (n.num('Cost') || 0) / 100 : 0 });
    doc.assignments.push(asg);
    const from = parseMoment(n.val('Start')), to = parseMoment(n.val('Finish'));
    if (from != null && to != null && to > from) asgDates.set(asg.id, [from, to]);
  }
  if (onSummary) notes.push(`${onSummary} ${onSummary === 1 ? 'assignment' : 'assignments'} on summary tasks ${onSummary === 1 ? 'was' : 'were'} left out: here only the tasks under a summary carry resources.`);
  // In Project the work of an assignment need not be spread evenly: it can follow a contour, or hours can
  // be typed into single days, and the assignment then lasts longer than its work divided by its units.
  // Here work is spread evenly, so such an assignment is read at its average units over the time the
  // file gives it: the dates, the work and the cost stay as they are in the file.
  const cals = buildCalendars(doc);
  const taskById = new Map(doc.tasks.map((t) => [t.id, t]));
  let uneven = 0;
  for (const a of doc.assignments) {
    const res = resById.get(a.resource), t = taskById.get(a.task), d = asgDates.get(a.id);
    if (res.type !== 'work' || !(a.units > 0) || !(a.work > 0) || !d || t.elapsed || t.type === 'duration' || t.percent > 0) continue;
    const clock = (!t.ignoreResCal && res.calendar && cals.get(res.calendar)) || (t.calendar && cals.get(t.calendar)) || cals.get(s.calendar);
    let time = 0;
    try { time = clock.work(d[0], d[1]); } catch { continue; } // (a calendar with no working time)
    if (time - a.work / a.units <= 1) continue;
    a.units = a.work / time; uneven++;
  }
  if (uneven) notes.push(`${uneven} ${uneven === 1 ? 'assignment has' : 'assignments have'} work that is not spread evenly (a work contour, or hours typed into single days). Here ${uneven === 1 ? 'it is' : 'they are'} spread evenly at the average units, which keeps the dates, the work and the cost of the file.`);
  return { doc: cleanProject(doc), notes, fileDates };
}
