// Primavera P6 files (.xer): writing a project out and reading one in.
//
// An XER file is tab-separated text: "%T table", "%F field names", "%R values" per row, "%E" at
// the end. Primavera has no summary tasks: the outline is its WBS, and only plain tasks
// ("activities") carry dates, links and resources. So on the way out every summary becomes a WBS
// node, and on the way in every WBS node becomes a summary.
//
// What does not carry over is listed in the notes each function returns.
import { newProject, newTask, newLink, newResource, newAssignment, newCalendar, cleanProject, newId } from './model.js';
import { parseMoment, iso, DAY, dayOf, dayNumber, weekday } from './time.js';
import { tidyHours, flattenExceptions, wholeWeek, allExceptions } from './calendar.js';
import { leavesUnder } from './outline.js';

const EXCEL_EPOCH = dayNumber(1899, 12, 30);
const pad = (n) => String(n).padStart(2, '0');
const clockText = (m) => `${pad(Math.floor((m % 1440) / 60))}:${pad(m % 60)}`;
const dateOut = (m) => (m == null ? '' : iso(m).replace('T', ' '));
const hours = (minutes) => String(Math.round((minutes / 60) * 100) / 100);
const money = (n) => (Number(n) || 0).toFixed(4);
const clean = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');

const FIXED_COST = 'Fixed cost'; // the name of the expense a task's fixed cost is written as
const CONSTRAINT_OUT = { snet: 'CS_MSOA', snlt: 'CS_MSOB', fnet: 'CS_MEOA', fnlt: 'CS_MEOB', mso: 'CS_MANDSTART', mfo: 'CS_MANDFIN', alap: 'CS_ALAP' };
const CONSTRAINT_IN = { CS_MSOA: 'snet', CS_MSOB: 'snlt', CS_MEOA: 'fnet', CS_MEOB: 'fnlt', CS_MANDSTART: 'mso', CS_MSO: 'mso', CS_MANDFIN: 'mfo', CS_MEO: 'mfo', CS_ALAP: 'alap' };

// ---- writing -------------------------------------------------------------------------------
// Each table's fields in Primavera's order, with the value a field has when we have nothing to say.
const TABLES = {
  CURRTYPE: 'curr_id decimal_digit_cnt=2 curr_symbol decimal_symbol=. digit_group_symbol=, pos_curr_fmt_type=#1.1 neg_curr_fmt_type=(#1.1) curr_type curr_short_name group_digit_cnt=3 base_exch_rate=1',
  PROJECT: 'proj_id fy_start_month_num=1 rsrc_self_add_flag=Y allow_complete_flag=Y rsrc_multi_assign_flag=Y checkout_flag=N project_flag=Y step_complete_flag=N cost_qty_recalc_flag=N batch_sum_flag=Y name_sep_char=. def_complete_pct_type=CP_Drtn proj_short_name acct_id orig_proj_id source_proj_id base_type_id clndr_id sum_base_proj_id task_code_base=1000 task_code_step=10 priority_num=10 wbs_max_sum_level=0 strgy_priority_num=100 last_checksum critical_drtn_hr_cnt=0 def_cost_per_qty=0.0000 last_recalc_date plan_start_date plan_end_date scd_end_date add_date last_tasksum_date fcst_start_date def_duration_type=DT_FixedRate task_code_prefix=A guid def_qty_type=QT_Hour add_by_name=admin web_local_root_path proj_url def_rate_type=COST_PER_QTY add_act_remain_flag=N act_this_per_link_flag=Y def_task_type=TT_Task act_pct_link_flag=N critical_path_type=CT_TotFloat task_code_prefix_flag=Y def_rollup_dates_flag=Y use_project_baseline_flag=Y rem_target_link_flag=Y reset_planned_flag=N allow_neg_act_flag=N sum_assign_level=SL_Taskrsrc last_fin_dates_id fintmpl_id last_baseline_update_date cr_external_key apply_actuals_date last_schedule_date location_id loaded_scope_level=7 export_flag=N new_fin_dates_id baselines_to_export baseline_names_to_export next_data_date close_period_flag sum_refresh_date trsrcsum_loaded sumtask_loaded',
  CALENDAR: 'clndr_id default_flag=N clndr_name proj_id base_clndr_id last_chng_date clndr_type=CA_Base day_hr_cnt week_hr_cnt month_hr_cnt year_hr_cnt rsrc_private=N clndr_data',
  PROJWBS: 'wbs_id proj_id obs_id seq_num est_wt=1 proj_node_flag=N sum_data_flag=Y status_code=WS_Open wbs_short_name wbs_name phase_id parent_wbs_id ev_user_pct=6 ev_etc_user_value=0.88 orig_cost=0.0000 indep_remain_total_cost=0.0000 ann_dscnt_rate_pct dscnt_period_type indep_remain_work_qty=0 anticip_start_date anticip_end_date ev_compute_type=EC_Cmp_pct ev_etc_compute_type=EE_PF_cpi guid tmpl_guid plan_open_state',
  RSRC: 'rsrc_id parent_rsrc_id clndr_id role_id shift_id user_id pobs_id guid rsrc_seq_num email_addr employee_code office_phone other_phone rsrc_name rsrc_short_name rsrc_title_name def_qty_per_hr=1 cost_qty_type=QT_Hour ot_factor active_flag=Y auto_compute_act_flag=Y def_cost_qty_link_flag=Y ot_flag=N curr_id=1 unit_id rsrc_type=RT_Labor location_id rsrc_notes load_tasks_flag level_flag last_checksum',
  RSRCRATE: 'rsrc_rate_id rsrc_id max_qty_per_hr=1 cost_per_qty=0.0000 start_date shift_period_id cost_per_qty2=0.0000 cost_per_qty3=0.0000 cost_per_qty4=0.0000 cost_per_qty5=0.0000',
  TASK: 'task_id proj_id wbs_id clndr_id phys_complete_pct=0 rev_fdbk_flag=N est_wt=1 lock_plan_flag=N auto_compute_act_flag=Y complete_pct_type=CP_Drtn task_type=TT_Task duration_type=DT_FixedRate status_code=TK_NotStart task_code task_name rsrc_id total_float_hr_cnt free_float_hr_cnt remain_drtn_hr_cnt=0 act_work_qty=0 remain_work_qty=0 target_work_qty=0 target_drtn_hr_cnt=0 target_equip_qty=0 act_equip_qty=0 remain_equip_qty=0 cstr_date act_start_date act_end_date late_start_date late_end_date expect_end_date early_start_date early_end_date restart_date reend_date target_start_date target_end_date rem_late_start_date rem_late_end_date cstr_type priority_type=PT_Normal suspend_date resume_date float_path float_path_order guid tmpl_guid cstr_date2 cstr_type2 driving_path_flag=N act_this_per_work_qty=0 act_this_per_equip_qty=0 external_early_start_date external_late_end_date create_date update_date create_user update_user location_id',
  TASKPRED: 'task_pred_id task_id pred_task_id proj_id pred_proj_id pred_type=PR_FS lag_hr_cnt=0 comments float_path aref arls',
  COSTTYPE: 'cost_type_id seq_num cost_type',
  PROJCOST: 'cost_item_id acct_id pobs_id cost_type_id proj_id task_id cost_name po_number vendor_name act_cost=0.0000 cost_per_qty=0.0000 remain_cost=0.0000 target_cost=0.0000 cost_load_type=CL_Uniform auto_compute_act_flag=Y target_qty=1 qty_name cost_descr contract_manager_import',
  TASKRSRC: 'taskrsrc_id task_id proj_id cost_qty_link_flag=Y role_id acct_id rsrc_id pobs_id skill_level remain_qty=0 target_qty=0 remain_qty_per_hr=0 target_lag_drtn_hr_cnt=0 target_qty_per_hr=0 act_ot_qty=0 act_reg_qty=0 relag_drtn_hr_cnt ot_factor cost_per_qty target_cost=0.0000 act_reg_cost=0.0000 act_ot_cost=0.0000 remain_cost=0.0000 act_start_date act_end_date restart_date reend_date target_start_date target_end_date rem_late_start_date rem_late_end_date rollup_dates_flag=Y target_crv remain_crv actual_crv ts_pend_act_end_flag=N guid rate_type=COST_PER_QTY act_this_per_cost=0.0000 act_this_per_qty=0 curv_id rsrc_type=RT_Labor cost_per_qty_source_type=ST_Rsrc create_user create_date has_rsrchours taskrsrc_sum_id',
};
function table(name, rows) {
  const fields = TABLES[name].split(' ').map((f) => { const k = f.indexOf('='); return k < 0 ? [f, ''] : [f.slice(0, k), f.slice(k + 1)]; });
  const out = [`%T\t${name}`, `%F\t${fields.map((f) => f[0]).join('\t')}`];
  for (const row of rows) out.push(`%R\t${fields.map(([f, d]) => clean(row[f] ?? d)).join('\t')}`);
  return out.join('\r\n');
}

function calendarData(week, exceptions) {
  const span = (h, k) => `(0||${k}(s|${clockText(h[0])}|f|${clockText(h[1])})())`;
  const days = week.map((list, d) => `(0||${d + 1}()(${list.map(span).join('')}))`).join('');
  const ex = [];
  for (const e of flattenExceptions(exceptions)) {
    const from = dayOf(parseMoment(e.from)), to = dayOf(parseMoment(e.to));
    for (let day = from; day <= to && ex.length < 20000; day++) ex.push(`(0||${ex.length}(d|${day - EXCEL_EPOCH})(${e.hours.map(span).join('')}))`);
  }
  return `(0||CalendarData()((0||DaysOfWeek()(${days}))(0||VIEW(ShowTotal|Y)())(0||Exceptions()(${ex.join('')}))))`;
}

/**
 * The project as a Primavera XER file. Returns { text, notes }.
 */
export function toXer(doc, sched, fig, opts = {}) {
  // `now` is a moment, as everywhere else in the engine; a Date is taken too
  let stampNow;
  if (typeof opts.now === 'number') stampNow = iso(opts.now).replace('T', ' ');
  else { const now = opts.now instanceof Date ? opts.now : new Date(); stampNow = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`; }
  const today = stampNow.slice(0, 10);
  const S = doc.settings, o = sched.outline, notes = [];
  const out = [`ERMHDR\t20.12\t${today}\tProject\tadmin\tadmin\tdbxDatabaseNoName\tProject Management\t${clean(S.currencyCode || 'USD')}`];
  out.push(table('CURRTYPE', [{ curr_id: 1, curr_symbol: S.currency || '$', curr_type: S.currencyCode || 'Currency', curr_short_name: S.currencyCode || 'USD' }]));

  // calendars: every one written whole, as Primavera calendars do not lean on each other
  const calNo = new Map(doc.calendars.map((c, k) => [c.id, k + 1]));
  const dayHrs = S.minutesPerDay / 60, weekHrs = S.minutesPerWeek / 60, monthHrs = dayHrs * S.daysPerMonth;
  const calRows = doc.calendars.map((c) => ({
    clndr_id: calNo.get(c.id), default_flag: c.id === S.calendar ? 'Y' : 'N', clndr_name: c.name, clndr_type: 'CA_Base',
    day_hr_cnt: hours(S.minutesPerDay), week_hr_cnt: hours(S.minutesPerWeek), month_hr_cnt: String(Math.round(monthHrs * 100) / 100), year_hr_cnt: String(Math.round(weekHrs * 52 * 100) / 100),
    clndr_data: calendarData(wholeWeek(doc.calendars, c), allExceptions(doc.calendars, c)),
  }));
  // elapsed durations: Primavera has none, so such a task goes on a round-the-clock calendar
  let roundClock = null;
  if (doc.tasks.some((t, i) => t.elapsed && !o.summary[i] && t.duration > 0)) {
    roundClock = calRows.length + 1;
    calRows.push({ clndr_id: roundClock, clndr_name: 'Round the clock (elapsed durations)', day_hr_cnt: '24', week_hr_cnt: '168', month_hr_cnt: '720', year_hr_cnt: '8760', clndr_data: calendarData(Array.from({ length: 7 }, () => [[0, 1440]]), []) });
    notes.push('Tasks with elapsed durations were put on a round-the-clock calendar, which is how Primavera expresses them.');
  }
  out.push(table('PROJECT', [{ proj_id: 1, proj_short_name: (doc.name || 'PROJECT').slice(0, 40), clndr_id: calNo.get(S.calendar), plan_start_date: dateOut(parseMoment(S.start)), last_recalc_date: dateOut(parseMoment(S.statusDate || S.start)), scd_end_date: dateOut(sched.finish), add_date: stampNow, critical_drtn_hr_cnt: hours(S.criticalSlack || 0) }]));
  out.push(table('CALENDAR', calRows));

  // the outline as a WBS
  const wbsOf = new Map(); // summary row -> wbs id
  const wbsRows = [{ wbs_id: 1, proj_id: 1, seq_num: 0, proj_node_flag: 'Y', wbs_short_name: (doc.name || 'Project').slice(0, 40), wbs_name: doc.name || 'Project' }];
  doc.tasks.forEach((t, i) => {
    if (!o.summary[i]) return;
    const id = wbsRows.length + 1;
    wbsOf.set(i, id);
    wbsRows.push({ wbs_id: id, proj_id: 1, seq_num: i + 1, wbs_short_name: o.wbs[i].split('.').pop(), wbs_name: t.name || `Summary ${i + 1}`, parent_wbs_id: o.parent[i] >= 0 ? wbsOf.get(o.parent[i]) : 1 });
  });
  out.push(table('PROJWBS', wbsRows));

  // resources
  const resNo = new Map();
  const resRows = [], rateRows = [];
  for (const r of doc.resources) {
    if (r.type === 'cost') continue; // (cost resources are written as expenses, further down)
    const id = resRows.length + 1;
    resNo.set(r.id, id);
    resRows.push({ rsrc_id: id, clndr_id: calNo.get(r.calendar || S.calendar), rsrc_seq_num: id, email_addr: r.email, employee_code: r.code, rsrc_name: r.name, rsrc_short_name: (r.initials || r.name).slice(0, 20) || `R${id}`, rsrc_type: r.type === 'material' ? 'RT_Mat' : 'RT_Labor', rsrc_notes: r.notes });
    rateRows.push({ rsrc_rate_id: id, rsrc_id: id, max_qty_per_hr: String(r.type === 'work' ? r.max : 1), cost_per_qty: money(r.rate), start_date: '1984-01-01 00:00' });
  }
  if (resRows.length) { out.push(table('RSRC', resRows)); out.push(table('RSRCRATE', rateRows)); }

  // tasks
  const taskNo = new Map();
  const taskRows = [];
  const priority = (p) => (p >= 900 ? 'PT_Top' : p >= 700 ? 'PT_High' : p >= 400 ? 'PT_Normal' : p >= 200 ? 'PT_Low' : 'PT_Lowest');
  let manual = 0;
  // Every activity needs an ID of its own. A task keeps the one it has; one that has none, or shares
  // its ID with a task further up, is given the next free one in Primavera's usual style.
  const codes = new Map(), taken = new Set();
  doc.tasks.forEach((t, i) => { const c = clean(t.code).trim().slice(0, 40); if (!o.summary[i] && c && !taken.has(c)) { taken.add(c); codes.set(i, c); } });
  let nextCode = 1000;
  const codeFor = (i) => {
    if (codes.has(i)) return codes.get(i);
    let c;
    do { nextCode += 10; c = `A${nextCode}`; } while (taken.has(c));
    taken.add(c);
    return c;
  };
  doc.tasks.forEach((t, i) => {
    if (o.summary[i]) return;
    const r = sched.rows[i], f = fig.rows[i], p = sched.scheduler.p[i];
    const id = taskRows.length + 1;
    taskNo.set(i, id);
    const started = r.actualStart != null, done = r.actualFinish != null;
    const left = done ? 0 : Math.round(t.duration * (1 - p.frac));
    const point = t.duration === 0;
    if (t.manual) manual++;
    const row = {
      task_id: id, proj_id: 1, wbs_id: o.parent[i] >= 0 ? wbsOf.get(o.parent[i]) : 1,
      clndr_id: t.elapsed && t.duration > 0 ? roundClock : calNo.get(t.calendar || S.calendar),
      phys_complete_pct: String(Math.round(f.percent * 100) / 100),
      task_type: point ? (sched.scheduler.preds[i].length ? 'TT_FinMile' : 'TT_Mile') : p.spans.some((x) => x.clock !== p.cal) ? 'TT_Rsrc' : 'TT_Task',
      duration_type: t.type === 'duration' ? 'DT_FixedDrtn' : t.type === 'work' ? 'DT_FixedQty' : 'DT_FixedRate',
      status_code: done ? 'TK_Complete' : started ? 'TK_Active' : 'TK_NotStart',
      task_code: codeFor(i), task_name: t.name || `Task ${i + 1}`,
      total_float_hr_cnt: done ? '' : hours(r.totalSlack), free_float_hr_cnt: done ? '' : hours(r.freeSlack),
      remain_drtn_hr_cnt: hours(left), target_drtn_hr_cnt: hours(t.duration),
      act_work_qty: hours(f.actualWork), remain_work_qty: hours(f.work - f.actualWork), target_work_qty: hours(f.work),
      act_start_date: dateOut(r.actualStart), act_end_date: dateOut(r.actualFinish),
      early_start_date: done ? '' : dateOut(started ? (r.resume != null ? r.resume : r.stop) : r.es), early_end_date: done ? '' : dateOut(r.ef),
      late_start_date: done ? '' : dateOut(r.ls), late_end_date: done ? '' : dateOut(r.lf),
      target_start_date: dateOut(r.start), target_end_date: dateOut(r.finish),
      priority_type: priority(t.priority ?? 500), create_date: stampNow,
    };
    if (started && !done && r.resume != null && r.resume > r.stop) { row.suspend_date = dateOut(r.stop); row.resume_date = dateOut(r.resume); }
    let kind = t.manual ? 'mso' : t.constraint, date = t.manual ? t.manualStart : t.constraintDate;
    if (kind && kind !== 'asap') { row.cstr_type = CONSTRAINT_OUT[kind]; row.cstr_date = kind === 'alap' ? '' : dateOut(parseMoment(date)); }
    if (t.deadline) {
      if (!row.cstr_type) { row.cstr_type = 'CS_MEOB'; row.cstr_date = dateOut(parseMoment(t.deadline)); } else { row.cstr_type2 = 'CS_MEOB'; row.cstr_date2 = dateOut(parseMoment(t.deadline)); }
    }
    taskRows.push(row);
  });
  if (manual) notes.push(`${manual} ${manual === 1 ? 'task placed by hand was' : 'tasks placed by hand were'} written with a mandatory start on the date ${manual === 1 ? 'it sits' : 'they sit'} on.`);
  if (doc.tasks.some((t) => t.deadline)) notes.push('Deadlines were written as "finish on or before" constraints, which work the same way in Primavera.');
  if (doc.tasks.some((t) => t.constraint === 'fnlt')) notes.push('"Finish no later than" was written as "finish on or before", which in Primavera limits the late dates but does not hold the task.');
  out.push(table('TASK', taskRows));

  // links, with those on summaries moved to the tasks under them
  const predRows = [];
  let moved = 0, elapsedLags = 0;
  const seen = new Set();
  for (let i = 0; i < doc.tasks.length; i++) {
    if (o.summary[i]) continue;
    for (const rel of sched.scheduler.preds[i]) {
      const from = rel.from, key = `${from}>${i}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (o.summary[o.index.get(rel.link.from)] || o.summary[o.index.get(rel.link.to)]) moved++;
      if (rel.link.lagElapsed && rel.link.lag) elapsedLags++;
      predRows.push({ task_pred_id: predRows.length + 1, task_id: taskNo.get(i), pred_task_id: taskNo.get(from), proj_id: 1, pred_proj_id: 1, pred_type: `PR_${rel.type}`, lag_hr_cnt: hours(sched.scheduler.lagMinutes(rel)) });
    }
  }
  if (moved) notes.push('Links on summary tasks were moved to the tasks under them: Primavera links only plain tasks.');
  if (elapsedLags) notes.push(`${elapsedLags} ${elapsedLags === 1 ? 'lag' : 'lags'} in elapsed time ${elapsedLags === 1 ? 'was' : 'were'} written as working hours.`);
  if (predRows.length) out.push(table('TASKPRED', predRows));

  // assignments
  const asgRows = [];
  for (const a of doc.assignments) {
    const i = o.index.get(a.task), f = fig.assignments.get(a.id);
    if (i == null || !f || !resNo.has(a.resource) || !taskNo.has(i)) continue;
    const labor = f.type === 'work';
    const qty = labor ? f.work / 60 : a.units, actual = labor ? f.actualWork / 60 : (a.units * sched.scheduler.p[i].frac);
    asgRows.push({
      taskrsrc_id: asgRows.length + 1, task_id: taskNo.get(i), proj_id: 1, rsrc_id: resNo.get(a.resource),
      target_qty: String(Math.round(qty * 100) / 100), remain_qty: String(Math.round((qty - actual) * 100) / 100), act_reg_qty: String(Math.round(actual * 100) / 100),
      target_qty_per_hr: labor ? String(a.units) : '0', remain_qty_per_hr: labor ? String(a.units) : '0',
      target_cost: money(f.cost), act_reg_cost: money(f.actualCost), remain_cost: money(f.cost - f.actualCost),
      target_start_date: dateOut(f.start), target_end_date: dateOut(f.finish), rsrc_type: labor ? 'RT_Labor' : 'RT_Mat',
    });
  }
  if (asgRows.length) out.push(table('TASKRSRC', asgRows));

  // Costs that are not paid by the hour. Primavera keeps them as expenses on an activity: a task's fixed
  // cost becomes one expense, and each cost resource on it another, under a category with the resource's name.
  const load = (accrual) => (accrual === 'start' ? 'CL_Start' : accrual === 'end' ? 'CL_End' : 'CL_Uniform');
  const typeRows = [], costRows = [], typeNo = new Map();
  const expense = (i, name, amount, actual, accrual, typeId) => costRows.push({
    cost_item_id: costRows.length + 1, cost_type_id: typeId || '', proj_id: 1, task_id: taskNo.get(i), cost_name: name,
    act_cost: money(actual), cost_per_qty: money(amount), remain_cost: money(amount - actual), target_cost: money(amount), cost_load_type: load(accrual),
  });
  let summaryCosts = 0;
  doc.tasks.forEach((t, i) => {
    if (!(t.fixedCost > 0)) return;
    if (o.summary[i]) { summaryCosts++; return; }
    expense(i, FIXED_COST, t.fixedCost, fig.rows[i].actualCost - fig.rows[i].resources.reduce((sum, a) => sum + (fig.assignments.get(a.id) ? fig.assignments.get(a.id).actualCost : 0), 0), t.fixedAccrual);
  });
  for (const a of doc.assignments) {
    const i = o.index.get(a.task), f = fig.assignments.get(a.id);
    if (i == null || !f || f.type !== 'cost' || !taskNo.has(i)) continue;
    const res = doc.resources.find((r) => r.id === a.resource);
    if (!typeNo.has(res.id)) { typeNo.set(res.id, typeRows.length + 1); typeRows.push({ cost_type_id: typeRows.length + 1, seq_num: typeRows.length + 1, cost_type: res.name }); }
    expense(i, res.name, f.cost, f.actualCost, res.accrual, typeNo.get(res.id));
  }
  if (typeRows.length) out.push(table('COSTTYPE', typeRows));
  if (costRows.length) { out.push(table('PROJCOST', costRows)); notes.push('Fixed costs and cost resources were written as expenses, which is how Primavera keeps costs that are not paid by the hour.'); }
  if (summaryCosts) notes.push(`${summaryCosts === 1 ? 'A fixed cost on a summary task was' : `Fixed costs on ${summaryCosts} summary tasks were`} left out: in Primavera only activities carry expenses.`);
  if (Object.keys(doc.baselineInfo || {}).length) notes.push('Baselines are not part of an XER file, which holds one project. File, Export, "Baseline as Primavera XER" writes the baseline as a file of its own, which Primavera can attach to the project as its baseline.');
  out.push('%E');
  return { text: out.join('\r\n') + '\r\n', notes };
}

// ---- reading -------------------------------------------------------------------------------
/** The tables of an XER file: Map(name -> rows), each row an object by field name. */
export function parseXerTables(text) {
  const tables = new Map();
  let fields = null, rows = null;
  if (!/^ERMHDR/.test(text.replace(/^﻿/, ''))) throw new Error('This is not a Primavera XER file.');
  for (const raw of text.split(/\r?\n/)) {
    if (!raw) continue;
    const parts = raw.split('\t');
    if (parts[0] === '%T') { rows = []; fields = null; tables.set(parts[1], rows); }
    else if (parts[0] === '%F') fields = parts.slice(1);
    else if (parts[0] === '%R' && fields && rows) { const row = {}; for (let k = 0; k < fields.length; k++) row[fields[k]] = parts[k + 1] ?? ''; rows.push(row); }
  }
  return tables;
}
/** Primavera's nested calendar text to { week, exceptions }. */
export function parseCalendarData(text) {
  // (0||Name(attributes)(children...)) nested
  let pos = 0;
  const src = String(text || '');
  const node = () => {
    if (src[pos] !== '(') return null;
    pos++; // (
    const bar = src.indexOf('||', pos);
    if (bar < 0) return null;
    pos = bar + 2;
    const open = src.indexOf('(', pos);
    if (open < 0) return null;
    const name = src.slice(pos, open).trim();
    const close = src.indexOf(')', open);
    if (close < 0) return null;
    const attrs = {};
    const parts = src.slice(open + 1, close).split('|');
    for (let k = 0; k + 1 < parts.length; k += 2) attrs[parts[k].trim()] = parts[k + 1].trim();
    pos = close + 1;
    const kids = [];
    if (src[pos] === '(') {
      pos++;
      while (pos < src.length && src[pos] !== ')') { if (src[pos] === '(') { const k = node(); if (!k) return null; kids.push(k); } else pos++; }
      pos++; // )
    }
    while (pos < src.length && src[pos] !== ')' && src[pos] !== '(') pos++;
    if (src[pos] === ')') pos++;
    return { name, attrs, kids };
  };
  const week = Array.from({ length: 7 }, () => []), exceptions = [];
  const root = node();
  if (!root) return { week, exceptions };
  const time = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
  const spans = (n) => tidyHours(n.kids.map((k) => { const s = time(k.attrs.s), f = time(k.attrs.f); if (s == null || f == null) return null; return [s, f <= s ? (f === 0 || f === s ? 1440 : null) : f]; }).filter((p) => p && p[1] != null && p[1] > p[0]));
  for (const part of root.kids) {
    if (part.name === 'DaysOfWeek') for (const d of part.kids) { const n = Number(d.name); if (n >= 1 && n <= 7) week[n - 1] = spans(d); }
    if (part.name === 'Exceptions') for (const e of part.kids) {
      const serial = Number(e.attrs.d);
      if (!Number.isFinite(serial)) continue;
      const day = iso((EXCEL_EPOCH + Math.floor(serial)) * DAY).slice(0, 10);
      exceptions.push({ name: '', from: day, to: day, hours: spans(e) });
    }
  }
  // days in a row with the same hours become one exception
  exceptions.sort((a, b) => (a.from < b.from ? -1 : 1));
  const merged = [];
  for (const e of exceptions) {
    const last = merged[merged.length - 1];
    if (last && dayOf(parseMoment(last.to)) + 1 === dayOf(parseMoment(e.from)) && JSON.stringify(last.hours) === JSON.stringify(e.hours)) last.to = e.to; else merged.push(e);
  }
  return { week, exceptions: merged };
}
const dateIn = (text) => { const m = parseMoment(String(text || '').trim().replace(' ', 'T')); return m == null ? null : iso(m); };
const numIn = (text) => { const n = Number(String(text ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };

/**
 * A Primavera XER file to a project. Returns { doc, notes, fileDates } where fileDates maps each
 * task id to the start and finish the file gave, to show how far our own schedule differs.
 */
export function fromXer(text) {
  const tables = parseXerTables(String(text));
  const notes = [];
  const projects = (tables.get('PROJECT') || []).filter((p) => p.project_flag !== 'N' || true);
  const tasksAll = tables.get('TASK') || [];
  if (!projects.length) throw new Error('This XER file holds no project.');
  // the project with the most tasks is the one to open
  const count = new Map();
  for (const t of tasksAll) count.set(t.proj_id, (count.get(t.proj_id) || 0) + 1);
  const proj = projects.slice().sort((a, b) => (count.get(b.proj_id) || 0) - (count.get(a.proj_id) || 0))[0];
  if (projects.length > 1) notes.push(`The file holds ${projects.length} projects. "${proj.proj_short_name}" was opened; the others were left out.`);
  const pid = proj.proj_id;
  const wbsAll = (tables.get('PROJWBS') || []).filter((w) => w.proj_id === pid);
  const rootWbs = wbsAll.find((w) => w.proj_node_flag === 'Y') || null;
  const doc = newProject({ name: (rootWbs && rootWbs.wbs_name) || proj.proj_short_name || 'Imported project' });
  const S = doc.settings;

  // calendars
  doc.calendars = [];
  const calId = new Map();
  const calRows = (tables.get('CALENDAR') || []).filter((c) => !c.proj_id || c.proj_id === pid);
  const parsed = new Map();
  for (const c of calRows) {
    const { week, exceptions } = parseCalendarData(c.clndr_data);
    parsed.set(c.clndr_id, newCalendar({ name: c.clndr_name || 'Calendar', week, exceptions }));
  }
  // A resource's or a person's calendar stands on a base calendar and takes its holidays from there. One that
  // changes nothing is only that base calendar under the resource's name, so it is not listed on its own.
  const sameWeek = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const c of calRows) {
    const cal = parsed.get(c.clndr_id), under = c.base_clndr_id && c.base_clndr_id !== c.clndr_id ? parsed.get(c.base_clndr_id) : null;
    const baseRow = under ? calRows.find((r) => r.clndr_id === c.base_clndr_id) : null;
    if (under && !(baseRow.base_clndr_id && parsed.has(baseRow.base_clndr_id))) {
      if (c.clndr_type !== 'CA_Base' && !cal.exceptions.length && sameWeek(cal.week, under.week)) { calId.set(c.clndr_id, under.id); continue; }
      cal.base = under.id;
    }
    calId.set(c.clndr_id, cal.id);
    doc.calendars.push(cal);
  }
  const projCal = calRows.find((c) => c.clndr_id === proj.clndr_id) || calRows.find((c) => c.default_flag === 'Y') || calRows[0];
  if (projCal) {
    S.calendar = calId.get(projCal.clndr_id);
    const day = numIn(projCal.day_hr_cnt), week = numIn(projCal.week_hr_cnt), month = numIn(projCal.month_hr_cnt);
    if (day > 0 && day <= 24) S.minutesPerDay = Math.round(day * 60);
    if (week > 0 && week <= 168) S.minutesPerWeek = Math.round(week * 60);
    if (month > 0 && day > 0) S.daysPerMonth = Math.max(1, Math.min(31, Math.round(month / day)));
  } else { const std = newCalendar({ name: 'Standard' }); doc.calendars.push(std); S.calendar = std.id; notes.push('The file has no calendar, so a standard working week was used.'); }
  // the usual start and end of a day, from the project calendar's first working day
  const first = doc.calendars.find((c) => c.id === S.calendar).week.find((h) => h && h.length);
  if (first) { S.dayStart = first[0][0]; S.dayEnd = first[first.length - 1][1]; }
  S.start = dateIn(proj.plan_start_date) || S.start;
  S.statusDate = dateIn(proj.last_recalc_date);
  const cur = (tables.get('CURRTYPE') || [])[0];
  if (cur) { S.currency = cur.curr_symbol || S.currency; S.currencyCode = cur.curr_short_name || ''; }

  // the WBS becomes summaries, activities the tasks under them
  const kids = new Map(); // parent wbs id -> wbs rows
  for (const w of wbsAll) { if (w === rootWbs) continue; const p = w.parent_wbs_id || ''; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(w); }
  for (const list of kids.values()) list.sort((a, b) => numIn(a.seq_num) - numIn(b.seq_num));
  const acts = new Map(); // wbs id -> task rows
  const mine = tasksAll.filter((t) => t.proj_id === pid);
  const natural = (a, b) => String(a.task_code).localeCompare(String(b.task_code), 'en', { numeric: true });
  for (const t of mine) { if (!acts.has(t.wbs_id)) acts.set(t.wbs_id, []); acts.get(t.wbs_id).push(t); }
  const taskId = new Map(), fileDates = new Map(), dependent = new Set();
  const perDay = S.minutesPerDay;
  let levelOfEffort = 0, softLate = 0, deadlineCount = 0;
  const addAct = (t, level) => {
    const type = t.task_type;
    const mins = Math.round(numIn(t.target_drtn_hr_cnt) * 60);
    const point = type === 'TT_Mile' || type === 'TT_FinMile' || mins === 0;
    const task = newTask({ name: t.task_name || t.task_code, code: (t.task_code || '').trim(), level, duration: point ? 0 : mins, unit: mins % perDay === 0 ? 'd' : 'h' });
    if (type === 'TT_LOE' || type === 'TT_WBS') levelOfEffort++;
    if (t.clndr_id && calId.has(t.clndr_id) && calId.get(t.clndr_id) !== S.calendar) task.calendar = calId.get(t.clndr_id);
    task.type = t.duration_type === 'DT_FixedDrtn' || t.duration_type === 'DT_FixedDUR2' ? 'duration' : t.duration_type === 'DT_FixedQty' ? 'work' : 'units';
    const as = dateIn(t.act_start_date), af = dateIn(t.act_end_date);
    if (as) {
      task.actualStart = as;
      if (af && t.status_code !== 'TK_Active') { task.actualFinish = af; task.percent = 100; }
      else {
        const left = numIn(t.remain_drtn_hr_cnt) * 60;
        const byTime = mins > 0 ? Math.max(0, Math.min(99, ((mins - left) / mins) * 100)) : 0;
        task.percent = t.complete_pct_type === 'CP_Phys' ? Math.max(0, Math.min(99, numIn(t.phys_complete_pct))) : byTime;
        const resume = dateIn(t.resume_date);
        if (resume && dateIn(t.suspend_date)) task.resume = resume;
        // Primavera puts what is left of a started activity after the data date, wherever its actual start
        // was. The file says where that is ("remaining early start"): the rest of the task is taken up there.
        else { const restart = dateIn(t.restart_date); if (restart && restart > as) task.resume = restart; }
      }
    }
    // "Finish on or before" only limits the late dates in Primavera, which is what a deadline does here
    let kind = CONSTRAINT_IN[t.cstr_type], date = dateIn(t.cstr_date);
    let kind2 = CONSTRAINT_IN[t.cstr_type2], date2 = dateIn(t.cstr_date2);
    const deadlines = [];
    if (kind === 'fnlt' && date) { deadlines.push(date); kind = null; }
    if (kind2 === 'fnlt' && date2) { deadlines.push(date2); kind2 = null; }
    if (!kind && kind2) { kind = kind2; date = date2; }
    if (kind && (kind === 'alap' || date)) { task.constraint = kind; task.constraintDate = kind === 'alap' ? null : date; if (kind === 'snlt') softLate++; }
    if (deadlines.length) { task.deadline = deadlines.sort()[0]; deadlineCount++; }
    task.priority = { PT_Top: 900, PT_High: 700, PT_Normal: 500, PT_Low: 300, PT_Lowest: 100 }[t.priority_type] ?? 500;
    doc.tasks.push(task);
    taskId.set(t.task_id, task.id);
    if (type === 'TT_Rsrc') dependent.add(task.id);
    const fs = as || dateIn(t.early_start_date) || dateIn(t.target_start_date), ff = af || dateIn(t.early_end_date) || dateIn(t.target_end_date);
    if (fs && ff) fileDates.set(task.id, { start: fs, finish: ff });
  };
  const walk = (wbsId, level) => {
    for (const t of (acts.get(wbsId) || []).sort(natural)) addAct(t, level);
    for (const w of kids.get(wbsId) || []) {
      doc.tasks.push(newTask({ name: w.wbs_name || w.wbs_short_name || 'WBS', level }));
      const at = doc.tasks.length;
      walk(w.wbs_id, level + 1);
      if (doc.tasks.length === at) doc.tasks.pop(); // a WBS node with nothing in it
    }
  };
  if (rootWbs) walk(rootWbs.wbs_id, 0);
  // anything not reached through the tree (a broken parent) goes at the end
  for (const t of mine.sort(natural)) if (!taskId.has(t.task_id)) addAct(t, 0);
  if (levelOfEffort) notes.push(`${levelOfEffort} level-of-effort or WBS-summary ${levelOfEffort === 1 ? 'activity was' : 'activities were'} read as ordinary tasks with the length the file gives.`);
  if (deadlineCount) notes.push('"Finish on or before" constraints were read as deadlines: both limit the late dates without moving the task.');
  if (softLate) notes.push('"Start on or before" in Primavera only limits the late dates; here it also holds the task itself to the date.');

  // links
  let outside = 0;
  const pairs = new Set();
  for (const l of tables.get('TASKPRED') || []) {
    if (l.proj_id !== pid) continue;
    const from = taskId.get(l.pred_task_id), to = taskId.get(l.task_id);
    if (!from || !to) { outside++; continue; }
    if (from === to || pairs.has(`${from}>${to}`)) continue;
    pairs.add(`${from}>${to}`);
    const type = { PR_FS: 'FS', PR_SS: 'SS', PR_FF: 'FF', PR_SF: 'SF' }[l.pred_type] || 'FS';
    const lag = Math.round(numIn(l.lag_hr_cnt) * 60);
    doc.links.push(newLink({ from, to, type, lag, lagUnit: lag % perDay === 0 ? 'd' : 'h' }));
  }
  if (outside) notes.push(`${outside} ${outside === 1 ? 'link' : 'links'} to other projects ${outside === 1 ? 'was' : 'were'} left out.`);

  // resources and assignments
  const resId = new Map();
  const rates = new Map();
  for (const r of tables.get('RSRCRATE') || []) if (!rates.has(r.rsrc_id)) rates.set(r.rsrc_id, r);
  const used = new Set((tables.get('TASKRSRC') || []).filter((a) => a.proj_id === pid).map((a) => a.rsrc_id));
  for (const r of tables.get('RSRC') || []) {
    if (!used.has(r.rsrc_id)) continue;
    const rate = rates.get(r.rsrc_id);
    const type = r.rsrc_type === 'RT_Mat' ? 'material' : 'work';
    const res = newResource({ name: r.rsrc_name || r.rsrc_short_name || 'Resource', type, initials: (r.rsrc_short_name || '').slice(0, 12), email: r.email_addr || '', code: r.employee_code || '', notes: r.rsrc_notes || '',
      rate: rate ? numIn(rate.cost_per_qty) : 0, max: type === 'work' ? (rate ? numIn(rate.max_qty_per_hr) || 1 : 1) : 0 });
    if (type === 'work' && r.clndr_id && calId.has(r.clndr_id) && calId.get(r.clndr_id) !== S.calendar) res.calendar = calId.get(r.clndr_id);
    resId.set(r.rsrc_id, res.id);
    doc.resources.push(res);
  }
  const seen = new Set();
  const taskOf = new Map(doc.tasks.map((t) => [t.id, t])), resOf = new Map(doc.resources.map((r) => [r.id, r]));
  for (const a of tables.get('TASKRSRC') || []) {
    if (a.proj_id !== pid) continue;
    const task = taskId.get(a.task_id), res = resId.get(a.rsrc_id);
    if (!task || !res || seen.has(`${task}>${res}`)) continue;
    seen.add(`${task}>${res}`);
    const r = resOf.get(res);
    const qty = numIn(a.target_qty);
    if (r.type === 'work') {
      const t = taskOf.get(task);
      let units = numIn(a.target_qty_per_hr);
      if (!(units > 0)) units = t.duration > 0 && qty > 0 ? (qty * 60) / t.duration : 1;
      doc.assignments.push(newAssignment({ task, resource: res, units, work: Math.round(qty * 60) }));
    } else doc.assignments.push(newAssignment({ task, resource: res, units: qty }));
  }
  // A Primavera activity keeps the length the file gives. "Resource dependent" activities are worked
  // in their resources' calendars, as tasks are here; the others ignore resource calendars. Where the
  // work does not fit the length (Primavera lets the two differ), the task is fixed-duration.
  const workOn = new Map(); // task id -> its assignments of people
  for (const a of doc.assignments) { if (resOf.get(a.resource).type !== 'work') continue; if (!workOn.has(a.task)) workOn.set(a.task, []); workOn.get(a.task).push(a); }
  for (const t of doc.tasks) {
    const list = workOn.get(t.id);
    if (!list) continue;
    if (!dependent.has(t.id)) t.ignoreResCal = true;
    if (list.some((a) => !(a.units > 0) || Math.abs(a.work / a.units - t.duration) > 1)) t.type = 'duration';
  }
  // Expenses. One written from a task's fixed cost comes back as that; any other becomes a cost resource
  // on the task, named after the expense's category, or after the expense itself where it has none.
  const accrual = (c) => (c === 'CL_Start' ? 'start' : c === 'CL_End' ? 'end' : 'prorated');
  const category = new Map((tables.get('COSTTYPE') || []).map((c) => [c.cost_type_id, (c.cost_type || '').trim()]));
  const costRes = new Map(), costAsg = new Map();
  let expenses = 0;
  for (const c of tables.get('PROJCOST') || []) {
    if (c.proj_id !== pid) continue;
    const task = taskOf.get(taskId.get(c.task_id));
    if (!task) continue;
    const amount = numIn(c.target_cost) || numIn(c.act_cost) + numIn(c.remain_cost);
    if (!(amount > 0)) continue;
    const kind = category.get(c.cost_type_id) || '', name = (c.cost_name || '').trim();
    if (!kind && name === FIXED_COST) { if (!(task.fixedCost > 0)) task.fixedAccrual = accrual(c.cost_load_type); task.fixedCost += amount; continue; }
    const label = kind || name || 'Expenses';
    let res = costRes.get(label);
    if (!res) { res = newResource({ name: label, type: 'cost', accrual: accrual(c.cost_load_type) }); costRes.set(label, res); doc.resources.push(res); }
    const key = `${task.id}>${res.id}`;
    if (costAsg.has(key)) costAsg.get(key).cost += amount;
    else { const a = newAssignment({ task: task.id, resource: res.id, units: 1, cost: amount }); costAsg.set(key, a); doc.assignments.push(a); }
    expenses++;
  }
  if (expenses) notes.push(`${expenses} ${expenses === 1 ? 'expense was' : 'expenses were'} read as cost resources on ${expenses === 1 ? 'its task' : 'their tasks'}, named after the expense category.`);
  notes.push('The dates are worked out again here. Primavera\'s own rules differ in places (for example how progress and the data date push work), so some dates can differ from the file.');
  const cleanDoc = cleanProject(doc);
  return { doc: cleanDoc, notes, fileDates };
}
export { newId, weekday, leavesUnder };
