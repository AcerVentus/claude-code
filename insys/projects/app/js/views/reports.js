// Reports: pages that sum the project up. Each one is built from the same figures the tables show,
// reads top to bottom, and prints as it looks.
import { app } from '../app.js';
import { h } from '../ui.js';
import { usage, buckets, plannedCurve } from '../core/usage.js';
import { variance } from '../core/cost.js';
import { DAY, parseMoment } from '../core/time.js';
import { formatNumber, formatPercent } from '../core/datefmt.js';
import { formatWork } from '../core/duration.js';
import { resourcesText } from '../core/ops.js';
import { RESOURCE_TYPES } from '../core/model.js';
import { TASK_FILTERS } from '../fields.js';
import { axisTicks } from './graph.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export const REPORTS = {
  overview: 'Project overview',
  cost: 'Cost and cash flow',
  earned: 'Earned value',
  variance: 'Against the baseline',
  resources: 'Resources',
  critical: 'Critical tasks',
  milestones: 'Milestones',
};

const isMile = (c, i) => !c.o.summary[i] && (c.doc.tasks[i].milestone || c.doc.tasks[i].duration === 0);
const hasBaseline = (c) => c.doc.tasks.some((t) => t.baselines && t.baselines[c.baseline]);
const baselineName = (c) => (c.baseline ? `baseline ${c.baseline}` : 'the baseline');
const signedDur = (c, minutes) => (Math.abs(minutes) < 0.5 ? 'On time' : `${c.dur(Math.abs(minutes))} ${minutes > 0 ? 'late' : 'early'}`);
const signedMoney = (c, n) => (Math.abs(n) < 0.005 ? c.money(0) : `${n > 0 ? '+' : '-'}${c.money(Math.abs(n))}`);
/** Money for a tile: whole units once it is large. */
const tileMoney = (c, n) => (Math.abs(n) >= 10000 ? `${n < 0 ? '-' : ''}${c.S.currency}${formatNumber(Math.abs(n), 0)}` : c.money(n));

const tile = (label, value, note = '', tone = '') => h('div', { class: `tile${tone ? ' flag' : ''}` }, h('div', { class: 'tlabel' }, label), h('div', { class: 'tvalue' }, value), note ? h('div', { class: 'tnote' }, note) : null);
const tiles = (...list) => h('div', { class: 'tiles' }, list.filter(Boolean));
const section = (title, ...body) => h('section', {}, h('h2', {}, title), body);
const none = (text) => h('p', { class: 'rnone' }, text);

/**
 * A table. cols: [{ title, num, get(row) → text or Node, cls(row) }].
 */
function table(cols, rows, { foot = null, rowClass = null } = {}) {
  const cell = (tag, col, value, row) => { const el = h(tag, { class: `${col.num ? 'num' : ''}${row && col.cls ? ` ${col.cls(row) || ''}` : ''}`.trim() || null }); if (value instanceof Node) el.append(value); else el.textContent = value ?? ''; return el; };
  return h('div', { class: 'rtable-wrap' }, h('table', { class: 'rtable' },
    h('thead', {}, h('tr', {}, cols.map((col) => cell('th', col, col.title)))),
    h('tbody', {}, rows.map((row) => h('tr', { class: rowClass ? rowClass(row) : null }, cols.map((col) => cell('td', col, col.get(row), row))))),
    foot ? h('tfoot', {}, h('tr', {}, cols.map((col, k) => cell('td', col, foot[k] ?? '')))) : null));
}
const nameCell = (c, i) => { const el = h('span', { class: 'rname', style: { paddingLeft: `${(c.doc.tasks[i].level || 0) * 14}px` } }, c.doc.tasks[i].name); if (c.o.summary[i]) el.classList.add('sum'); return el; };
const meter = (percent) => h('span', { class: 'meter', role: 'img', 'aria-label': `${Math.round(percent)}% complete` }, h('i', { style: { width: `${Math.max(0, Math.min(100, percent))}%` } }));

/** The stretch of time that gives a curve between 8 and about 40 points. */
function curveScale(from, to) {
  const days = (to - from) / DAY;
  return days <= 28 ? 'day' : days <= 280 ? 'week' : days <= 1100 ? 'month' : 'quarter';
}

/**
 * A line chart of money over time, as an element with a legend and a hover read-out.
 * series: [{ name, cls, values }], one value at the end of each bucket.
 */
function curveChart(c, list, series, mark) {
  const W = 860, H = 300, L = 70, R = 150, T = 16, B = 34, pw = W - L - R, ph = H - T - B;
  const top = Math.max(1, ...series.flatMap((s) => s.values));
  const ticks = axisTicks(top * 1.05), high = ticks[ticks.length - 1];
  const t0 = list[0].start, t1 = list[list.length - 1].end;
  const X = (t) => L + ((t - t0) / (t1 - t0)) * pw, Y = (v) => T + ph - (v / high) * ph;
  const compact = high >= 10000;
  const money = (v) => (compact ? `${c.S.currency}${formatNumber(v / 1000, v % 1000 ? 1 : 0)}K` : `${c.S.currency}${formatNumber(v, 0)}`);
  const out = [];
  for (const t of ticks) out.push(`<path class="cgrid${t === 0 ? ' base' : ''}" d="M${L} ${Y(t)}H${L + pw}"/><text class="ctick" x="${L - 8}" y="${Y(t) + 4}" text-anchor="end">${esc(money(t))}</text>`);
  // a few dates along the foot
  const every = Math.max(1, Math.ceil(list.length / 8));
  for (let k = 0; k < list.length; k += every) out.push(`<text class="ctick" x="${X(list[k].start)}" y="${T + ph + 18}" text-anchor="${k === 0 ? 'start' : 'middle'}">${esc(list[k].label)}${every > 1 || k === 0 ? ` ${String(list[k].year).slice(2)}` : ''}</text>`);
  if (mark && mark.at > t0 && mark.at < t1) out.push(`<path class="climit" d="M${X(mark.at)} ${T}V${T + ph}"/><text class="ctick" x="${X(mark.at) + 5}" y="${T + 10}">${esc(mark.label)}</text>`);
  const ends = [];
  series.forEach((s) => {
    let d = `M${X(t0)} ${Y(0)}`;
    s.values.forEach((v, k) => { d += `L${X(list[k].end)} ${Y(v)}`; });
    out.push(`<path class="cline ${s.cls}" d="${d}"/>`);
    const last = s.values[s.values.length - 1];
    out.push(`<circle class="cdot ${s.cls}" cx="${X(t1)}" cy="${Y(last)}" r="4"/>`);
    ends.push({ y: Y(last), text: `${s.name} ${money(last)}` });
  });
  // names at the ends of the lines, moved apart when the lines end together
  ends.sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 15) ends[k].y = ends[k - 1].y + 15;
  for (const e of ends) out.push(`<text class="cend" x="${X(t1) + 9}" y="${e.y + 4}">${esc(e.text)}</text>`);
  out.push(`<path class="ccross" d="M0 ${T}V${T + ph}" visibility="hidden"/>`);
  const wrap = h('div', { class: 'chart' });
  wrap.innerHTML = `${series.length > 1 ? `<div class="graph-legend">${series.map((s) => `<span class="key"><i class="sw lkey ${s.cls}"></i>${esc(s.name)}</span>`).join('')}${mark ? `<span class="key"><i class="sw line"></i>${esc(mark.label)}</span>` : ''}</div>` : ''}<div class="chart-scroll"><svg class="chart-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(series.map((s) => s.name).join(' and '))} over time">${out.join('')}</svg></div><div class="chart-read" aria-live="off"></div>`;
  const svg = wrap.querySelector('svg'), cross = wrap.querySelector('.ccross'), read = wrap.querySelector('.chart-read');
  svg.addEventListener('mousemove', (e) => {
    const box = svg.getBoundingClientRect(), x = ((e.clientX - box.left) / box.width) * W;
    if (x < L || x > L + pw) { cross.setAttribute('visibility', 'hidden'); read.textContent = ''; return; }
    const t = t0 + ((x - L) / pw) * (t1 - t0);
    let k = list.findIndex((b) => t < b.end);
    if (k < 0) k = list.length - 1;
    cross.setAttribute('visibility', 'visible');
    cross.setAttribute('d', `M${X(list[k].end)} ${T}V${T + ph}`);
    read.textContent = `By ${c.date(list[k].end - 1)}:  ${series.map((s) => `${s.name} ${c.money(s.values[k])}`).join('  ·  ')}`;
  });
  svg.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); read.textContent = ''; });
  return wrap;
}

// ---- the reports ---------------------------------------------------------------------------------
function overview(c) {
  const n = c.doc.tasks.length, leaves = c.doc.tasks.filter((t, i) => !c.o.summary[i]).length;
  const critLeft = c.doc.tasks.filter((t, i) => !c.o.summary[i] && c.sched.rows[i].critical && c.sched.rows[i].actualFinish == null).length;
  const late = [];
  for (let i = 0; i < n; i++) if (!c.o.summary[i] && TASK_FILTERS.late.test(c, i)) late.push(i);
  const miles = [];
  for (let i = 0; i < n; i++) if (isMile(c, i) && c.sched.rows[i].actualFinish == null) miles.push(i);
  miles.sort((a, b) => c.sched.rows[a].finish - c.sched.rows[b].finish);
  let slip = null;
  if (hasBaseline(c)) {
    let bf = null;
    for (const t of c.doc.tasks) { const b = t.baselines && t.baselines[c.baseline]; if (b) bf = Math.max(bf ?? -Infinity, parseMoment(b.finish)); }
    if (bf != null) slip = c.sched.calendar.work(bf, c.sched.finish);
  }
  const span = c.sched.calendar.work(c.sched.start, c.sched.finish);
  return [
    tiles(
      tile('Start', c.date(c.sched.start)),
      tile('Finish', c.date(c.sched.finish), slip == null ? '' : `${signedDur(c, slip)} against ${baselineName(c)}`, slip > 0 ? 'bad' : ''),
      tile('Length', c.dur(span), 'working time'),
      tile('Complete', formatPercent(c.fig.total.percent / 100), `${leaves} ${leaves === 1 ? 'task' : 'tasks'}`),
      tile('Cost', tileMoney(c, c.fig.total.cost), `${tileMoney(c, c.fig.total.actualCost)} spent so far`),
      tile('Work', formatWork(c.fig.total.work), `${formatWork(c.fig.total.actualWork)} done`),
      tile('Critical tasks left', String(critLeft), 'a day lost on any of them moves the finish'),
      tile('Late or behind', String(late.length), late.length ? 'see the list below' : 'nothing is behind', late.length ? 'bad' : '')),
    section('Phases', c.o.roots.length ? table([
      { title: 'Task', get: (i) => nameCell(c, i) },
      { title: 'Start', get: (i) => c.date(c.sched.rows[i].start) },
      { title: 'Finish', get: (i) => c.date(c.sched.rows[i].finish) },
      { title: 'Complete', get: (i) => h('span', { class: 'withmeter' }, meter(c.fig.rows[i].percent), `${Math.round(c.fig.rows[i].percent)}%`) },
      { title: 'Cost', num: true, get: (i) => c.money(c.fig.rows[i].cost) },
    ], c.o.roots) : none('The project has no tasks yet.')),
    section('Milestones coming up', miles.length ? table([
      { title: 'ID', num: true, get: (i) => String(i + 1) },
      { title: 'Milestone', get: (i) => c.doc.tasks[i].name },
      { title: 'Date', get: (i) => c.date(c.sched.rows[i].finish) },
      { title: 'Critical', get: (i) => (c.sched.rows[i].critical ? 'Yes' : 'No') },
    ], miles.slice(0, 8)) : none('No milestones are still to come.')),
    section('Late or behind', late.length ? table([
      { title: 'ID', num: true, get: (i) => String(i + 1) },
      { title: 'Task', get: (i) => c.doc.tasks[i].name },
      { title: 'Start', get: (i) => c.date(c.sched.rows[i].start) },
      { title: 'Finish', get: (i) => c.date(c.sched.rows[i].finish) },
      { title: 'Complete', num: true, get: (i) => `${Math.round(c.fig.rows[i].percent)}%` },
      { title: 'Who', get: (i) => resourcesText(c.doc, c.doc.tasks[i].id) },
    ], late.slice(0, 25)) : none('Nothing is late or behind as of the status date.')),
  ];
}

function cost(c) {
  if (!c.doc.tasks.length) return [none('The project has no tasks yet.')];
  const from = c.sched.start, to = Math.max(c.sched.finish, from + DAY);
  const scale = curveScale(from, to), list = buckets(from, to, scale, c.S.weekStart);
  const u = usage(c.doc, c.sched, c.fig, list);
  const base = hasBaseline(c) ? plannedCurve(c.doc, c.sched, list, c.baseline) : null;
  const baseTotal = base ? c.doc.tasks.reduce((s, t, i) => s + (!c.o.summary[i] && t.baselines && t.baselines[c.baseline] ? t.baselines[c.baseline].cost : 0), 0) : null;
  const series = [{ name: 'Plan', cls: 's1', values: u.total.cumulative }];
  if (base && base.some((v) => v > 0)) series.push({ name: 'Baseline', cls: 's2', values: base });
  const T = c.fig.total;
  const baseOf = (i) => { const b = c.doc.tasks[i].baselines; return b && b[c.baseline] ? b[c.baseline].cost : null; };
  const stepName = { day: 'Day', week: 'Week starting', month: 'Month', quarter: 'Quarter' }[scale];
  return [
    tiles(
      tile('Cost', tileMoney(c, T.cost)),
      tile('Spent so far', tileMoney(c, T.actualCost)),
      tile('Still to spend', tileMoney(c, T.cost - T.actualCost)),
      baseTotal != null ? tile('Baseline cost', tileMoney(c, baseTotal), `${signedMoney(c, T.cost - baseTotal)} against it`, T.cost - baseTotal > 0.005 ? 'bad' : '') : tile('Baseline cost', 'None', 'set a baseline to compare')),
    section('Cost building up over time', curveChart(c, list, series, { at: c.status, label: c.S.statusDate ? 'Status date' : 'Today' })),
    section('Cost by phase', table([
      { title: 'Task', get: (i) => nameCell(c, i) },
      { title: 'Cost', num: true, get: (i) => c.money(c.fig.rows[i].cost) },
      { title: 'Spent', num: true, get: (i) => c.money(c.fig.rows[i].actualCost) },
      { title: 'To spend', num: true, get: (i) => c.money(c.fig.rows[i].cost - c.fig.rows[i].actualCost) },
      { title: 'Baseline', num: true, get: (i) => (baseOf(i) == null ? '' : c.money(baseOf(i))) },
      { title: 'Variance', num: true, get: (i) => (baseOf(i) == null ? '' : signedMoney(c, c.fig.rows[i].cost - baseOf(i))), cls: (i) => (baseOf(i) != null && c.fig.rows[i].cost - baseOf(i) > 0.005 ? 'bad' : '') },
    ], c.o.roots, { foot: ['Total', c.money(T.cost), c.money(T.actualCost), c.money(T.cost - T.actualCost), baseTotal == null ? '' : c.money(baseTotal), baseTotal == null ? '' : signedMoney(c, T.cost - baseTotal)] })),
    section('Cost in each stretch of time', table([
      { title: stepName, get: (k) => `${list[k].label}${scale === 'day' || scale === 'week' ? ` ${list[k].year}` : ''}` },
      { title: 'Cost', num: true, get: (k) => c.money(u.total.cost[k]) },
      { title: 'Running total', num: true, get: (k) => c.money(u.total.cumulative[k]) },
      ...(series.length > 1 ? [{ title: 'Baseline running total', num: true, get: (k) => c.money(base[k]) }] : []),
    ], list.map((b, k) => k))),
  ];
}

function earned(c) {
  if (!hasBaseline(c)) return [none(`Earned value measures progress against a baseline, and this project has none${c.baseline ? ` numbered ${c.baseline}` : ''} yet. Choose Baseline in the bar at the left to save one.`)];
  const ev = c.ev(), T = ev.total;
  const idx = (v) => (v == null ? 'n/a' : formatNumber(v, 2, true));
  const words = [];
  if (T.spi != null) words.push(T.sv < -0.005 ? `Less work is done than the baseline planned by now (${c.money(-T.sv)} worth).` : T.sv > 0.005 ? `More work is done than the baseline planned by now (${c.money(T.sv)} worth).` : 'The work done matches what the baseline planned by now.');
  if (T.cpi != null) words.push(T.cv < -0.005 ? `The work done has cost ${c.money(-T.cv)} more than planned.` : T.cv > 0.005 ? `The work done has cost ${c.money(T.cv)} less than planned.` : 'The work done has cost what was planned.');
  const rows = [];
  for (let i = 0; i < c.doc.tasks.length; i++) if (ev.rows[i] && (c.doc.tasks[i].level || 0) <= 1) rows.push(i);
  const m = (key) => ({ title: { bcws: 'Planned value', bcwp: 'Earned value', acwp: 'Actual cost', sv: 'SV', cv: 'CV' }[key], num: true, get: (i) => c.money(ev.rows[i][key]), cls: (i) => ((key === 'sv' || key === 'cv') && ev.rows[i][key] < -0.005 ? 'bad' : '') });
  return [
    h('p', { class: 'rlead' }, `Measured at ${c.date(ev.status)} against ${baselineName(c)}. ${words.join(' ')}`),
    tiles(
      tile('Budget (BAC)', tileMoney(c, T.bac), 'the baseline cost of everything'),
      tile('Planned value (BCWS)', tileMoney(c, T.bcws), 'should be done by now'),
      tile('Earned value (BCWP)', tileMoney(c, T.bcwp), 'is done'),
      tile('Actual cost (ACWP)', tileMoney(c, T.acwp), 'what the work done cost'),
      tile('Schedule variance (SV)', signedMoney(c, T.sv), `SPI ${idx(T.spi)}`, T.sv < -0.005 ? 'bad' : ''),
      tile('Cost variance (CV)', signedMoney(c, T.cv), `CPI ${idx(T.cpi)}`, T.cv < -0.005 ? 'bad' : ''),
      tile('Estimate at completion (EAC)', tileMoney(c, T.eac), `${signedMoney(c, -T.vac)} against the budget`, T.vac < -0.005 ? 'bad' : ''),
      tile('To-complete index (TCPI)', idx(T.tcpi), 'efficiency needed to finish on budget')),
    section('By phase', table([
      { title: 'Task', get: (i) => nameCell(c, i) }, m('bcws'), m('bcwp'), m('acwp'), m('sv'), m('cv'),
      { title: 'SPI', num: true, get: (i) => idx(ev.rows[i].spi) },
      { title: 'CPI', num: true, get: (i) => idx(ev.rows[i].cpi) },
    ], rows)),
  ];
}

function againstBaseline(c) {
  if (!hasBaseline(c)) return [none('This project has no baseline yet. Choose Baseline in the bar at the left to save one, then come back to see what has moved.')];
  const rows = [];
  for (let i = 0; i < c.doc.tasks.length; i++) if (variance(c.doc, c.sched, c.fig, i, c.baseline)) rows.push(i);
  const v = (i) => variance(c.doc, c.sched, c.fig, i, c.baseline);
  const moved = rows.filter((i) => !c.o.summary[i] && Math.abs(v(i).finishVar) >= 0.5).length, laterCount = rows.filter((i) => !c.o.summary[i] && v(i).finishVar >= 0.5).length;
  return [
    h('p', { class: 'rlead' }, `Compared with ${baselineName(c)}: ${moved ? `${moved} ${moved === 1 ? 'task finishes' : 'tasks finish'} on a different date, ${laterCount} of them later.` : 'every task finishes when the baseline said.'}`),
    table([
      { title: 'ID', num: true, get: (i) => String(i + 1) },
      { title: 'Task', get: (i) => nameCell(c, i) },
      { title: 'Baseline start', get: (i) => c.date(v(i).start) },
      { title: 'Start', get: (i) => c.date(c.sched.rows[i].start) },
      { title: 'Baseline finish', get: (i) => c.date(v(i).finish) },
      { title: 'Finish', get: (i) => c.date(c.sched.rows[i].finish) },
      { title: 'Finish moved', get: (i) => signedDur(c, v(i).finishVar), cls: (i) => (v(i).finishVar >= 0.5 ? 'bad' : '') },
      { title: 'Cost moved', num: true, get: (i) => signedMoney(c, v(i).costVar), cls: (i) => (v(i).costVar > 0.005 ? 'bad' : '') },
    ], rows),
  ];
}

function resources(c) {
  if (!c.doc.resources.length) return [none('There are no resources yet. Add people, crews, materials and costs in the Resource sheet.')];
  const f = (r) => c.fig.resources.get(r.id);
  const over = c.doc.resources.filter((r) => f(r).overallocated);
  return [
    h('p', { class: 'rlead' }, over.length ? `${over.length === 1 ? `${over[0].name} is` : `${over.length} resources are`} asked for more than there is at some point. Level resources (in the bar at the left) moves tasks so that nobody is.` : 'Nobody is asked for more than they have.'),
    table([
      { title: 'Resource', get: (r) => r.name },
      { title: 'Type', get: (r) => RESOURCE_TYPES[r.type] },
      { title: 'Group', get: (r) => r.group || '' },
      { title: 'Can give', num: true, get: (r) => (r.type === 'work' ? formatPercent(r.max) : '') },
      { title: 'Most asked', num: true, get: (r) => (r.type === 'work' ? formatPercent(f(r).peak) : ''), cls: (r) => (f(r).overallocated ? 'bad' : '') },
      { title: 'Work', num: true, get: (r) => (r.type === 'work' ? formatWork(f(r).work) : '') },
      { title: 'Done', num: true, get: (r) => (r.type === 'work' ? formatWork(f(r).actualWork) : '') },
      { title: 'Cost', num: true, get: (r) => c.money(f(r).cost) },
      { title: 'Load', get: (r) => (r.type !== 'work' ? '' : f(r).overallocated ? 'Over' : 'Fits'), cls: (r) => (f(r).overallocated ? 'bad' : '') },
    ], c.doc.resources, { foot: ['Total', '', '', '', '', formatWork(c.fig.total.work), formatWork(c.fig.total.actualWork), c.money(c.doc.resources.reduce((s, r) => s + f(r).cost, 0)), ''] }),
  ];
}

function critical(c) {
  const rows = [];
  for (let i = 0; i < c.doc.tasks.length; i++) if (!c.o.summary[i] && c.sched.rows[i].critical && c.sched.rows[i].actualFinish == null) rows.push(i);
  rows.sort((a, b) => c.sched.rows[a].start - c.sched.rows[b].start || a - b);
  if (!rows.length) return [none(c.doc.tasks.length ? 'No critical tasks are left: everything on the critical path is finished.' : 'The project has no tasks yet.')];
  return [
    h('p', { class: 'rlead' }, `These ${rows.length === 1 ? 'task has' : `${rows.length} tasks have`} no room to slip. A delay to any of them delays the finish of ${c.date(c.sched.finish)}.`),
    table([
      { title: 'ID', num: true, get: (i) => String(i + 1) },
      { title: 'Task', get: (i) => c.doc.tasks[i].name },
      { title: 'Duration', num: true, get: (i) => (isMile(c, i) ? 'Milestone' : c.dur(c.doc.tasks[i].duration, c.doc.tasks[i].unit, { elapsed: c.doc.tasks[i].elapsed })) },
      { title: 'Start', get: (i) => c.date(c.sched.rows[i].start) },
      { title: 'Finish', get: (i) => c.date(c.sched.rows[i].finish) },
      { title: 'Complete', num: true, get: (i) => `${Math.round(c.fig.rows[i].percent)}%` },
      { title: 'Who', get: (i) => resourcesText(c.doc, c.doc.tasks[i].id) },
    ], rows),
  ];
}

function milestones(c) {
  const rows = [];
  for (let i = 0; i < c.doc.tasks.length; i++) if (isMile(c, i)) rows.push(i);
  rows.sort((a, b) => c.sched.rows[a].finish - c.sched.rows[b].finish || a - b);
  if (!rows.length) return [none('The project has no milestones. A task with a duration of 0 is a milestone.')];
  const v = (i) => variance(c.doc, c.sched, c.fig, i, c.baseline);
  const state = (i) => { const r = c.sched.rows[i]; return r.actualFinish != null ? 'Done' : r.finish < c.status ? 'Overdue' : 'To come'; };
  return [table([
    { title: 'ID', num: true, get: (i) => String(i + 1) },
    { title: 'Milestone', get: (i) => c.doc.tasks[i].name },
    { title: 'Date', get: (i) => c.date(c.sched.rows[i].finish) },
    { title: 'Baseline', get: (i) => (v(i) ? c.date(v(i).finish) : '') },
    { title: 'Moved', get: (i) => (v(i) ? signedDur(c, v(i).finishVar) : ''), cls: (i) => (v(i) && v(i).finishVar >= 0.5 ? 'bad' : '') },
    { title: 'Critical', get: (i) => (c.sched.rows[i].critical ? 'Yes' : 'No') },
    { title: 'State', get: (i) => state(i), cls: (i) => (state(i) === 'Overdue' ? 'bad' : state(i) === 'Done' ? 'good' : '') },
  ], rows)];
}

const BUILD = { overview, cost, earned, variance: againstBaseline, resources, critical, milestones };

/** One report as an element, ready for the screen or for paper. */
export function buildReport(c, id) {
  const key = BUILD[id] ? id : 'overview';
  const parts = [c.S.company, c.S.manager ? `Manager: ${c.S.manager}` : '', `As of ${c.date(c.status)}`].filter(Boolean);
  return h('article', { class: 'report-page', 'data-report': key },
    h('header', {}, h('div', { class: 'rkind' }, REPORTS[key]), h('h1', {}, c.doc.name), h('p', { class: 'rsub' }, parts.join('  ·  '))),
    BUILD[key](c));
}

export function reportsView() {
  let el, listEl, pageEl;
  const current = () => (REPORTS[app.prefs.report] ? app.prefs.report : 'overview');
  function draw(keep = true) {
    const top = keep ? pageEl.scrollTop : 0;
    for (const b of listEl.querySelectorAll('button')) { const on = b.dataset.report === current(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    pageEl.replaceChildren(buildReport(app.ctx(), current()));
    pageEl.scrollTop = top;
  }
  return {
    mount(host) {
      listEl = h('div', { class: 'report-list' }, h('div', { class: 'label' }, 'Reports'), Object.entries(REPORTS).map(([id, title]) => {
        const b = h('button', { type: 'button', 'data-report': id }, title);
        b.addEventListener('click', () => { app.prefs.report = id; app.savePrefs(); draw(false); });
        return b;
      }));
      pageEl = h('div', { class: 'report-scroll', tabIndex: 0 });
      el = h('div', { class: 'reports' }, listEl, pageEl);
      host.append(el);
      draw(false);
    },
    update() { draw(); },
    destroy() { el.remove(); },
    focus() { pageEl.focus({ preventScroll: true }); },
    current,
  };
}
