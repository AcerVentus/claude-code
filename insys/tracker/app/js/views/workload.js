// Workload: who has how much on their plate, week by week or day by day, against the
// hours each person works.
import { h, showMenu } from '../ui.js';
import { iconEl } from '../icons.js';
import { app } from '../app.js';
import { workload as compute } from '../core/reports.js';
import { addDays, startOfWeek, weekNumber, dayName, weekday } from '../core/dates.js';
import { avatar, fmtDate, hoursText } from '../widgets.js';

let from = null;
const unit = () => (app.prefs.loadUnit === 'day' ? 'day' : 'week');
const span = () => (unit() === 'day' ? 14 : 56);
const step = (n) => { from = addDays(from, n * (unit() === 'day' ? 7 : 28)); app.render(); };

export const workload = {
  id: 'workload', name: 'Workload', icon: 'people', hint: 'Who has how much to do. Estimates are spread over each task\'s working days.',
  options(el) {
    el.append(
      h('button', { class: 'tb', title: 'Earlier', onclick: () => step(-1) }, iconEl('left')),
      h('button', { class: 'tb', onclick: () => { from = null; app.render(); } }, 'Today'),
      h('button', { class: 'tb', title: 'Later', dataset: { action: 'load-next' }, onclick: () => step(1) }, iconEl('right')),
      h('label', { class: 'opt' }, 'By', h('select', { id: 'optLoadUnit', onchange: (e) => { app.prefs.loadUnit = e.target.value; app.savePrefs(); from = null; app.render(); } }, [['week', 'Week'], ['day', 'Day']].map(([v, l]) => h('option', { value: v, selected: unit() === v }, l)))));
  },
  status() { return 'Click a cell to see the tasks behind it. A task with no estimate counts as a full day for each of its working days.'; },
  render(stage) {
    const idx = app.index, ws = app.state.settings.weekStart;
    if (!from) from = startOfWeek(app.today, ws);
    const to = addDays(from, span() - 1);
    const tasks = app.tasks('open');
    const data = compute(idx, tasks, from, to, { unit: unit(), weekStart: ws });
    const undated = tasks.filter((t) => !idx.isSummary(t.id) && !t.start && !t.due).length;
    const cell = (c, person) => {
      const cap = c.capacity, ratio = cap ? c.hours / cap : c.hours ? 2 : 0;
      const state = !c.hours ? 'free' : person.id === 'none' ? 'ok' : ratio > 1.001 ? 'over' : ratio > 0.85 ? 'full' : 'ok';
      return h('td', {}, h('button', {
        class: `load ${state}`, disabled: !c.tasks.length, dataset: { tip: `${person.name}\n${hoursText(c.hours)} planned${cap ? ` of ${hoursText(cap)} available` : ''}${state === 'over' ? `\nOver by ${hoursText(c.hours - cap)}` : ''}\n${c.tasks.length} task${c.tasks.length === 1 ? '' : 's'}` },
        onclick: (e) => showMenu(e.currentTarget, [{ heading: `${person.name}: ${hoursText(c.hours)}` }, ...c.tasks.map((id) => idx.task(id)).map((t) => ({ label: `${idx.key(t)} ${t.title}`, hint: t.due ? fmtDate(t.due) : '', fn: () => app.openTask(t.id) }))]),
      }, h('i', { style: { height: `${person.id === 'none' ? 100 : Math.min(100, Math.round(ratio * 100))}%` } }), h('span', {}, c.hours ? hoursText(c.hours) : ''), state === 'over' ? h('em', { title: 'More than this person has time for' }, '!') : null));
    };
    const totals = data.buckets.map((_, i) => data.rows.reduce((n, r) => n + r.cells[i].hours, 0));
    const caps = data.buckets.map((_, i) => data.rows.reduce((n, r) => n + r.cells[i].capacity, 0));
    stage.append(h('div', { class: 'workload', dataset: { scroll: 'workload' } },
      h('table', { class: 'loadgrid' },
        h('thead', {}, h('tr', {}, h('th', { class: 'who' }, 'Person'), data.buckets.map((b) => h('th', { class: b.start <= app.today && app.today <= b.end ? 'now' : '' }, unit() === 'day' ? [h('small', {}, dayName(weekday(b.start), true)), h('b', {}, fmtDate(b.start))] : [h('small', {}, `Week ${weekNumber(b.start)}`), h('b', {}, fmtDate(b.start))])), h('th', { class: 'num' }, 'Total'))),
        h('tbody', {}, data.rows.map((r) => h('tr', { dataset: { person: r.person.name } },
          h('th', { class: 'who' }, h('button', { class: 'linkish', title: 'Show their tasks in the list', onclick: () => { app.filterText = r.person.id === 'none' ? 'is:unassigned' : `@"${r.person.name.toLowerCase()}"`; app.setView('list'); } }, avatar(r.person.id === 'none' ? null : r.person, 'sm'), h('span', { class: 'ell' }, r.person.name)), r.person.capacity ? h('small', {}, `${hoursText(r.person.capacity)} a day`) : null),
          r.cells.map((c) => cell(c, r.person)), h('td', { class: 'num' }, hoursText(r.total))))),
        h('tfoot', {}, h('tr', {}, h('th', { class: 'who' }, 'Everyone'), totals.map((t, i) => h('td', { class: 'num' }, h('b', {}, hoursText(Math.round(t * 10) / 10)), caps[i] ? h('small', {}, ` of ${hoursText(caps[i])}`) : null)), h('td', { class: 'num' }, hoursText(Math.round(totals.reduce((a, b) => a + b, 0) * 10) / 10))))),
      h('div', { class: 'loadkey' }, h('span', {}, h('i', { class: 'ok' }), 'Has room'), h('span', {}, h('i', { class: 'full' }), 'Nearly full'), h('span', {}, h('i', { class: 'over' }), 'Too much (marked !)'),
        undated ? h('button', { class: 'linkish', onclick: () => { app.filterText = 'is:unscheduled'; app.setView('list'); } }, `${undated} open task${undated === 1 ? ' has' : 's have'} no dates and ${undated === 1 ? 'is' : 'are'} not counted`) : null)));
  },
};
