// The calendar: tasks on the days they run, a month or a week at a time. Drag a task to
// another day to move it; use the + on a day to add one.
import { h, showMenu, closeMenu } from '../ui.js';
import { iconEl } from '../icons.js';
import { app } from '../app.js';
import * as ops from '../core/ops.js';
import { addDays, diffDays, startOfWeek, startOfMonth, endOfMonth, addMonths, monthName, dayName, weekday, weekNumber, maxDate, minDate } from '../core/dates.js';
import { fmtDate, fmtFull } from '../widgets.js';
import { quickAdd, taskMenu } from './list.js';

let cursor = null; // a day inside the month or week on show
let drag = null;   // { id, grab } while a task is being dragged

const step = (n) => { cursor = app.prefs.calMode === 'week' ? addDays(cursor, 7 * n) : addMonths(startOfMonth(cursor), n); app.render(); };

function addOn(day, anchor) {
  const input = h('input', { type: 'text', placeholder: `New task due ${fmtDate(day)}`, onkeydown: (e) => { if (e.key !== 'Enter' || !input.value.trim()) return; closeMenu(); quickAdd(input.value.trim(), { due: day }); } });
  showMenu(anchor, [{ heading: fmtFull(day) }, { el: h('div', { class: 'menu-input' }, input) }]);
  input.focus();
}

export const calendar = {
  id: 'calendar', name: 'Calendar', icon: 'calendar', hint: 'Drag a task to another day to move it. Use the + on a day to add a task.',
  options(el) {
    const p = app.prefs;
    el.append(
      h('button', { class: 'tb', title: 'Earlier', dataset: { action: 'cal-prev' }, onclick: () => step(-1) }, iconEl('left')),
      h('button', { class: 'tb', dataset: { action: 'cal-today' }, onclick: () => { cursor = app.today; app.render(); } }, 'Today'),
      h('button', { class: 'tb', title: 'Later', dataset: { action: 'cal-next' }, onclick: () => step(1) }, iconEl('right')),
      h('label', { class: 'opt' }, 'Show', h('select', { id: 'optCalMode', onchange: (e) => { p.calMode = e.target.value; app.savePrefs(); app.render(); } }, [['month', 'A month'], ['week', 'A week']].map(([v, l]) => h('option', { value: v, selected: p.calMode === v }, l)))),
      h('label', { class: 'opt check' }, h('input', { type: 'checkbox', id: 'optDone', checked: p.showDone, onchange: (e) => { p.showDone = e.target.checked; app.savePrefs(); app.render(); } }), 'Show finished'));
  },
  status() { return 'Drag a task to another day to move it. Use the + on a day to add a task.'; },
  render(stage) {
    const idx = app.index, cal = idx.cal, ws = app.state.settings.weekStart, week = app.prefs.calMode === 'week';
    if (!cursor) cursor = app.today;
    const from = week ? startOfWeek(cursor, ws) : startOfWeek(startOfMonth(cursor), ws);
    const to = week ? addDays(from, 6) : addDays(startOfWeek(endOfMonth(cursor), ws), 6);
    const month = cursor.slice(0, 7);
    const holidays = new Map(app.state.settings.holidays.map((x) => [x.date, x.name]));
    // A task with subtasks is shown through its subtasks, so it is not drawn twice.
    const items = app.tasks(app.prefs.showDone ? 'all' : 'open').filter((t) => !idx.isSummary(t.id) && (t.due || t.start)).map((t) => ({ t, s: t.start || t.due, e: t.due || t.start })).filter((x) => x.e >= from && x.s <= to)
      .sort((a, b) => a.s.localeCompare(b.s) || diffDays(b.s, b.e) - diffDays(a.s, a.e) || a.t.title.localeCompare(b.t.title));
    const maxLanes = week ? 40 : 4;
    const grid = h('div', { class: `cal${week ? ' week' : ''}`, dataset: { scroll: 'cal' } },
      h('div', { class: 'cal-title' }, h('h2', { id: 'calTitle' }, week ? `${fmtDate(from)} to ${fmtDate(to)}, week ${weekNumber(from)}` : `${monthName(+month.slice(5, 7) - 1)} ${month.slice(0, 4)}`), h('span', { class: 'count' }, `${items.length} task${items.length === 1 ? '' : 's'}`)),
      h('div', { class: 'cal-head' }, Array.from({ length: 7 }, (_, i) => h('span', {}, dayName(weekday(addDays(from, i)), !week)))));
    for (let w0 = from; w0 <= to; w0 = addDays(w0, 7)) {
      const w6 = addDays(w0, 6);
      const lanes = []; // lanes[i] = the last day used in lane i
      const placed = [], more = Array(7).fill(null).map(() => []);
      for (const it of items) {
        if (it.e < w0 || it.s > w6) continue;
        const a = maxDate(it.s, w0), b = minDate(it.e, w6);
        let lane = lanes.findIndex((end) => end < a);
        if (lane < 0) lane = lanes.length;
        if (lane >= maxLanes) { for (let d = a; d <= b; d = addDays(d, 1)) more[diffDays(w0, d)].push(it.t); continue; }
        lanes[lane] = b;
        placed.push({ it, a, b, lane });
      }
      const rowsUsed = Math.max(week ? 8 : 3, Math.min(maxLanes, lanes.length));
      // A task can be dropped anywhere in the week's row, also on top of another task's bar:
      // the day is worked out from where the pointer is.
      const dayUnder = (e) => { const r = row.getBoundingClientRect(); return addDays(w0, Math.max(0, Math.min(6, Math.floor(((e.clientX - r.left) / Math.max(1, r.width)) * 7)))); };
      const mark = (day) => { for (const x of row.querySelectorAll('.cday')) x.classList.toggle('over', x.dataset.day === day); };
      const row = h('div', { class: 'cweek', style: { gridTemplateRows: `26px repeat(${rowsUsed}, 23px) minmax(${week ? 60 : 20}px, 1fr)` },
        ondragover: (e) => { if (drag) { e.preventDefault(); mark(dayUnder(e)); } },
        ondragleave: (e) => { if (!row.contains(e.relatedTarget)) mark(null); },
        ondrop: (e) => {
          e.preventDefault(); mark(null);
          if (!drag) return;
          const t = idx.task(drag.id), delta = diffDays(drag.grab, dayUnder(e));
          if (!delta) return;
          app.commit('Move task', (dr) => ops.updateTask(dr, t.id, t.start && t.due && t.type !== 'milestone' ? { start: addDays(t.start, delta), due: addDays(t.due, delta) } : t.due ? { due: addDays(t.due, delta) } : { start: addDays(t.start, delta) }));
        } });
      for (let i = 0; i < 7; i++) {
        const d = addDays(w0, i);
        const plus = h('button', { class: 'cadd', title: `Add a task due ${fmtDate(d)}`, 'aria-label': `Add a task due ${fmtFull(d)}`, onclick: (e) => { e.stopPropagation(); addOn(d, plus); } }, iconEl('plus'));
        const cell = h('div', { class: `cday${cal.isWorkday(d) ? '' : ' off'}${d === app.today ? ' today' : ''}${!week && d.slice(0, 7) !== month ? ' other' : ''}`, style: { gridColumn: String(i + 1), gridRow: '1 / -1' }, dataset: { day: d },
          ondblclick: () => addOn(d, plus),
        },
        h('div', { class: 'cnum' }, holidays.has(d) ? h('small', { class: 'ell', title: holidays.get(d) }, holidays.get(d)) : null, h('span', { class: 'grow' }), plus, h('b', {}, +d.slice(8) === 1 && !week ? `${+d.slice(8)} ${monthName(+d.slice(5, 7) - 1, true)}` : String(+d.slice(8)))));
        row.append(cell);
        if (more[i].length) row.append(h('button', { class: 'cmore', style: { gridColumn: String(i + 1), gridRow: String(rowsUsed + 2) }, onclick: (e) => showMenu(e.currentTarget, [{ heading: fmtFull(d) }, ...more[i].map((t) => ({ label: `${idx.key(t)} ${t.title}`, fn: () => app.openTask(t.id) }))]) }, `${more[i].length} more`));
      }
      for (const { it, a, b, lane } of placed) {
        const t = it.t, done = idx.done(t), p = idx.project(t.projectId), n = diffDays(a, b) + 1;
        const bar = h('button', {
          class: `cbar${done ? ' done' : ''}${t.type === 'milestone' ? ' ms' : ''}${it.e < app.today && !done ? ' late' : ''}${it.s < a ? ' cut-l' : ''}${it.e > b ? ' cut-r' : ''}${app.detailId === t.id ? ' open' : ''}`,
          style: { gridColumn: `${diffDays(w0, a) + 1} / span ${n}`, gridRow: String(lane + 2), '--c': p.colour }, draggable: true, dataset: { id: t.id, key: idx.key(t), tip: `${idx.key(t)} ${t.title}\n${it.s === it.e ? fmtFull(it.e) : `${fmtDate(it.s)} to ${fmtDate(it.e)}`}\n${(idx.person(t.assignee) || {}).name || 'Nobody assigned'}` },
          onclick: () => app.openTask(t.id), oncontextmenu: (e) => { e.preventDefault(); taskMenu(t, { x: e.clientX, y: e.clientY }); },
          ondragstart: (e) => { const r = bar.getBoundingClientRect(); drag = { id: t.id, grab: addDays(a, Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / Math.max(1, r.width)) * n)))) }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); },
          ondragend: () => { drag = null; for (const x of document.querySelectorAll('.cday.over')) x.classList.remove('over'); },
        }, t.type === 'milestone' ? iconEl('diamond') : null, h('span', { class: 'ell' }, t.title));
        row.append(bar);
      }
      grid.append(row);
    }
    stage.append(grid);
  },
};
