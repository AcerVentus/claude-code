// Reports: charts and tables about the tasks in view, and an export of the numbers.
import { h, busy } from '../ui.js';
import { iconEl } from '../icons.js';
import { app } from '../app.js';
import { saveFile } from '../platform.js';
import { summary, byStatus, byPriority, byAssignee, byLabel, flow, timeReport, projectHealth, cycleTime, velocity } from '../core/reports.js';
import { addDays, startOfWeek } from '../core/dates.js';
import { writeXlsx } from '../core/xlsx.js';
import { fmtDate, hoursText, CAT_COLOUR, progressBar } from '../widgets.js';
import { hbars, hstack, splitBar, columns, lines } from '../charts.js';

const weeks = () => ([4, 8, 12, 26].includes(app.prefs.reportWeeks) ? app.prefs.reportWeeks : 8);
const card = (title, body, { wide = false, note = '', id = '' } = {}) => h('section', { class: `ocard${wide ? ' span2' : ''}`, dataset: { card: id || title } }, h('h3', {}, title, note ? h('small', {}, note) : null), body);
const none = (text = 'Nothing to show yet.') => h('p', { class: 'placeholder' }, text);

function numbers() {
  const idx = app.index, tasks = app.tasks('all'), today = app.today, ws = app.state.settings.weekStart;
  const from = startOfWeek(addDays(today, -7 * (weeks() - 1)), ws);
  return { idx, tasks, from, sm: summary(idx, tasks, today), status: byStatus(idx, tasks), prio: byPriority(idx, tasks), people: byAssignee(idx, tasks, today), labels: byLabel(idx, tasks),
    fl: flow(idx, tasks, from, today, 'week', ws), time: timeReport(idx, tasks, from, today), cycle: cycleTime(idx, tasks, today, weeks() * 7) };
}
async function exportReport() {
  const n = numbers();
  const projects = (app.project ? [app.project] : app.state.projects.filter((p) => p.state !== 'archived')).map((p) => ({ p, hl: projectHealth(n.idx, p.id, app.today) }));
  const data = await busy('Writing the workbook…', async () => writeXlsx([
    { name: 'Summary', rows: [['Measure', 'Value'], ['Report for', app.scopeTitle()], ['Made on', app.today], ['Tasks', n.sm.total], ['Open', n.sm.open], ['In progress', n.sm.doing], ['Done', n.sm.done], ['Done (%)', n.sm.percent], ['Overdue', n.sm.overdue], ['Unassigned', n.sm.unassigned], ['Estimated hours', n.sm.estimate], ['Logged hours', Math.round(n.sm.logged * 100) / 100], ['Average days to finish', n.cycle.average ?? '']] },
    { name: 'By status', rows: [['Status', 'Counts as', 'Tasks'], ...n.status.map((r) => [r.name, r.category, r.count])] },
    { name: 'By person', rows: [['Person', 'Open', 'Done', 'Overdue', 'Estimated hours open', 'Logged hours'], ...n.people.map((r) => [r.name, r.open, r.done, r.overdue, r.estimate, Math.round(r.logged * 100) / 100])] },
    { name: 'By priority', rows: [['Priority', 'Open', 'Done'], ...n.prio.map((r) => [r.name, r.open, r.done])] },
    { name: 'By label', rows: [['Label', 'Open', 'Done'], ...n.labels.map((r) => [r.name, r.open, r.done])] },
    { name: 'Weeks', rows: [['Week starting', 'Created', 'Completed', 'Open at the end'], ...n.fl.map((r) => [r.date, r.created, r.done, r.open])] },
    { name: 'Projects', rows: [['Project', 'State', 'Tasks', 'Done', 'Overdue', 'Done (%)', 'Time used (%)', 'Start', 'Due'], ...projects.map(({ p, hl }) => [p.name, hl.label, hl.total || 0, hl.done || 0, hl.overdue || 0, hl.actual, hl.expected, hl.start || '', hl.due || ''])] },
    { name: 'Time', rows: [['Date', 'Person', 'Project', 'Key', 'Task', 'Hours', 'Note'], ...n.time.entries.map((e) => [e.date, e.person, e.project, e.key, e.task, e.hours, e.note])] },
  ]));
  const res = await saveFile({ data, defaultName: `${app.scopeTitle().replace(/[\\/:*?"<>|]+/g, ' ')} report.xlsx`, kind: 'xlsx', title: 'Export the report' });
  if (res) app.toast(`Saved the report${res.name ? ` as ${res.name}` : ''}.`);
}

export const reports = {
  id: 'reports', name: 'Reports', icon: 'chart', hint: 'Charts about the tasks in view. Point at a bar or a line for its numbers.',
  options(el) {
    el.append(h('label', { class: 'opt' }, 'Look back', h('select', { id: 'optWeeks', onchange: (e) => { app.prefs.reportWeeks = Number(e.target.value); app.savePrefs(); app.render(); } }, [4, 8, 12, 26].map((w) => h('option', { value: w, selected: weeks() === w }, `${w} weeks`)))),
      h('button', { class: 'tb', dataset: { action: 'export-report' }, onclick: exportReport }, iconEl('download'), 'Export as Excel'));
  },
  status() { return 'Point at a bar or a line for its numbers. The filter box and the side panel decide which tasks are counted.'; },
  render(stage) {
    const n = numbers(), idx = n.idx, sm = n.sm;
    const stat = (label, value, note = '', cls = '') => h('div', { class: `stat ${cls}`, dataset: { stat: label } }, h('span', {}, label), h('b', {}, String(value)), h('small', {}, note));
    const doing = n.status.filter((r) => r.category === 'doing');
    const cards = [
      card('Created and completed', n.fl.some((b) => b.created || b.done) ? columns({ labels: n.fl.map((b) => fmtDate(b.date)), series: [{ name: 'Created', colour: 'var(--series-1)', values: n.fl.map((b) => b.created) }, { name: 'Completed', colour: 'var(--series-2)', values: n.fl.map((b) => b.done) }] }) : none('No task was created or completed in this time.'), { note: 'per week', id: 'flow' }),
      card('Open tasks', n.fl.length > 1 ? lines({ labels: n.fl.map((b) => fmtDate(addDays(b.date, 6) > app.today ? app.today : addDays(b.date, 6))), series: [{ name: 'Open', colour: 'var(--series-1)', values: n.fl.map((b) => b.open) }] }) : none(), { note: 'at the end of each week', id: 'open' }),
      card('By status', splitBar(n.status.map((r) => ({ name: r.name, value: r.count, colour: r.category === 'doing' && doing.indexOf(r) > 0 ? 'var(--cat-doing-2)' : CAT_COLOUR[r.category] }))), { id: 'status' }),
      card('Open tasks by priority', n.prio.some((r) => r.open) ? hbars(n.prio.map((r) => ({ label: r.name, value: r.open, colour: r.colour }))) : none('No open tasks.'), { id: 'priority' }),
      card('By person', n.people.length ? hstack(n.people.map((r) => ({ label: r.name, parts: [{ name: 'Open', value: r.open, colour: 'var(--series-1)' }, { name: 'Done', value: r.done, colour: 'var(--cat-done)' }] }))) : none(), { id: 'people' }),
      card('By label', n.labels.length ? hstack(n.labels.slice(0, 10).map((r) => ({ label: r.name, parts: [{ name: 'Open', value: r.open, colour: 'var(--series-1)' }, { name: 'Done', value: r.done, colour: 'var(--cat-done)' }] }))) : none('No task has a label.'), { id: 'labels' }),
      card('Hours logged by person', n.time.people.length ? hbars(n.time.people.map((r) => ({ label: r.name, value: Math.round(r.hours * 10) / 10 })), { unit: 'h' }) : none('No time was logged in this time.'), { note: `${hoursText(n.time.total)} in ${weeks()} weeks`, id: 'time-people' }),
      card('Hours logged by project', n.time.projects.length ? hbars(n.time.projects.map((r) => ({ label: r.name, value: Math.round(r.hours * 10) / 10 })), { unit: 'h' }) : none('No time was logged in this time.'), { id: 'time-projects' }),
    ];
    if (app.project) {
      const vel = velocity(idx, app.project.id);
      const pts = vel.sprints.some((r) => r.plannedPoints || r.donePoints);
      if (vel.sprints.length) cards.push(card('Sprint velocity', columns({ labels: vel.sprints.map((r) => r.name), series: [{ name: 'Planned', colour: 'var(--series-quiet)', values: vel.sprints.map((r) => (pts ? r.plannedPoints : r.plannedTasks)) }, { name: 'Done', colour: 'var(--series-1)', values: vel.sprints.map((r) => (pts ? r.donePoints : r.doneTasks)) }] }), { note: pts ? 'points' : 'tasks', id: 'velocity' }));
    } else {
      const projects = app.state.projects.filter((p) => p.state !== 'archived' && n.tasks.some((t) => t.projectId === p.id));
      if (projects.length) cards.push(card('Projects', h('table', { class: 'tbl' }, h('tr', {}, h('th', {}, 'Project'), h('th', {}, 'State'), h('th', {}, 'Done'), h('th', { class: 'num' }, 'Overdue'), h('th', {}, 'Due')),
        projects.map((p) => { const hl = projectHealth(idx, p.id, app.today); return h('tr', {}, h('td', {}, h('button', { class: 'linkish', onclick: () => app.setScope({ kind: 'project', id: p.id }) }, h('span', { class: 'dot', style: { background: p.colour } }), p.name)), h('td', {}, h('span', { class: `health ${hl.state}` }, hl.label)), h('td', {}, progressBar(hl.percent || 0), ` ${hl.done || 0}/${hl.total || 0}`), h('td', { class: 'num' }, String(hl.overdue || 0)), h('td', {}, hl.due ? fmtDate(p.due || hl.due) : '')); })), { wide: true, id: 'projects' }));
    }
    if (n.time.entries.length) cards.push(card('Time entries', h('table', { class: 'tbl' }, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'Person'), h('th', {}, 'Task'), h('th', { class: 'num' }, 'Hours'), h('th', {}, 'Note')),
      n.time.entries.slice(0, 12).map((e) => h('tr', {}, h('td', {}, fmtDate(e.date)), h('td', {}, e.person), h('td', {}, h('span', { class: 'key' }, e.key), ` ${e.task}`), h('td', { class: 'num' }, hoursText(e.hours)), h('td', {}, e.note)))),
    { wide: true, note: n.time.entries.length > 12 ? `the latest 12 of ${n.time.entries.length}; the export has them all` : '', id: 'entries' }));
    stage.append(h('div', { class: 'overview reports', dataset: { scroll: 'reports' } },
      h('div', { class: 'ohead' }, h('div', { class: 'grow' }, h('h2', {}, `Report: ${app.scopeTitle()}`), h('p', {}, `${fmtDate(n.from)} to ${fmtDate(app.today)}${app.filterText ? `, filtered by "${app.filterText}"` : ''}`))),
      h('div', { class: 'stats' }, stat('Tasks', sm.total, `${sm.open} open`), stat('Done', `${sm.percent}%`, `${sm.done} tasks`), stat('Overdue', sm.overdue, sm.overdue ? 'open and past their due date' : 'nothing is late', sm.overdue ? 'bad' : ''),
        stat('Days to finish', n.cycle.average ?? '–', n.cycle.count ? `average of ${n.cycle.count} finished` : 'nothing finished lately'), stat('Hours logged', hoursText(Math.round(sm.logged * 10) / 10) || '0h', sm.estimate ? `of ${hoursText(sm.estimate)} estimated` : '')),
      h('div', { class: 'ogrid' }, cards)));
  },
};
