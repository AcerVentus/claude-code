// The timeline (a Gantt chart): every task as a bar across the calendar. Drag a bar to
// move it, its ends to make it longer or shorter, and the dot at its end onto another
// bar to make that one wait for it.
import { h } from '../ui.js';
import { iconEl } from '../icons.js';
import { app } from '../app.js';
import * as ops from '../core/ops.js';
import { addDays, diffDays, startOfWeek, weekday, monthName, minDate, maxDate } from '../core/dates.js';
import { criticalPath } from '../core/schedule.js';
import { avatar, doneToggle, typeIcon, fmtDate, fmtFull } from '../widgets.js';
import { s } from '../charts.js';
import { taskMenu, quickAdd } from './list.js';
import * as dialogs from '../dialogs.js';

const ZOOMS = [['day', 'Days', 34], ['week', 'Weeks', 16], ['month', 'Months', 6], ['quarter', 'Quarters', 2.5]];
const ROW = 32, NAMEW = 300;
let placedFor = null; // the scope and zoom the chart was last scrolled to today for

const closed = () => new Set(app.prefs.closed);
const toggleClosed = (id) => { const c = closed(); if (c.has(id)) c.delete(id); else c.add(id); app.prefs.closed = [...c].slice(-500); app.savePrefs(); app.render(); };

function rowsFor(tasks) {
  const idx = app.index;
  const want = new Set(tasks.map((t) => t.id));
  for (const t of tasks) for (const a of idx.ancestors(t)) want.add(a.id);
  const projects = app.project ? [app.project] : app.state.projects.filter((p) => p.state !== 'archived' && tasks.some((t) => t.projectId === p.id));
  const rows = [];
  for (const p of projects) {
    if (!app.project) { rows.push({ project: p }); if (closed().has(`tl-${p.id}`)) continue; }
    for (const r of idx.outline(p.id, closed())) if (want.has(r.task.id)) rows.push({ task: r.task, depth: r.depth + (app.project ? 0 : 1), summary: r.summary });
  }
  return rows;
}

export const timeline = {
  id: 'timeline', name: 'Timeline', icon: 'timeline', hint: 'Drag a bar to move it, its ends to change its length, and the dot at its end onto another bar to link them.',
  options(el) {
    const p = app.prefs;
    const toggle = (key, label, title, disabled = false) => h('label', { class: 'opt check', title }, h('input', { type: 'checkbox', checked: !!p[key], disabled, dataset: { opt: key }, onchange: (e) => { p[key] = e.target.checked; app.savePrefs(); app.render(); } }), label);
    el.append(
      h('label', { class: 'opt' }, 'Zoom', h('select', { id: 'optZoom', onchange: (e) => { p.zoom = e.target.value; app.savePrefs(); placedFor = null; app.render(); } }, ZOOMS.map(([v, l]) => h('option', { value: v, selected: p.zoom === v }, l)))),
      h('button', { class: 'tb', dataset: { action: 'go-today' }, title: 'Scroll to today', onclick: () => { placedFor = null; app.render(); } }, 'Today'),
      toggle('critical', 'Critical path', 'Mark the tasks that decide when the project ends'),
      toggle('baseline', 'Baseline', 'Show the dates saved as the baseline', app.project ? !app.project.baseline : !app.state.projects.some((x) => x.baseline)),
      toggle('links', 'Links', 'Draw the arrows between linked tasks'),
      toggle('showDone', 'Show finished', 'Show finished tasks too'),
    );
    if (app.project) el.append(h('button', { class: 'tb', title: 'Baseline and tidying the schedule', dataset: { action: 'schedule' }, onclick: () => dialogs.projectSettings(app.project.id, 'plan') }, 'Schedule…'));
  },
  status() { return 'Drag a bar to move it, its ends to resize it. Drag the dot at a bar\'s end onto another bar to make that one wait.'; },
  render(stage) {
    const idx = app.index, cal = idx.cal, p = app.prefs;
    const zoom = ZOOMS.find((z) => z[0] === p.zoom) || ZOOMS[1];
    const w = zoom[2];
    const tasks = app.tasks(p.showDone ? 'all' : 'open');
    const rows = rowsFor(tasks);
    if (!rows.length) {
      stage.append(h('div', { class: 'empty big' }, h('p', {}, app.filterText ? 'No task matches this filter.' : 'Nothing to show on the timeline yet. Add a task and give it dates.'),
        app.defaultProject() ? h('button', { class: 'primary', onclick: () => dialogs.newTask() }, 'New task') : h('button', { class: 'primary', onclick: () => dialogs.newProject() }, 'New project')));
      return;
    }
    // ---- the span of days on show
    let lo = app.today, hi = app.today;
    for (const r of rows) if (r.task) { const ru = idx.rollup(r.task); lo = minDate(lo, ru.start); hi = maxDate(hi, ru.due); const b = (idx.project(r.task.projectId).baseline || { tasks: {} }).tasks[r.task.id]; if (p.baseline && b) { lo = minDate(lo, b.start); hi = maxDate(hi, b.due); } }
    const pad = Math.ceil(240 / w);
    let first = startOfWeek(addDays(lo, -Math.max(7, Math.ceil(pad / 3))), app.state.settings.weekStart);
    let days = diffDays(first, addDays(hi, pad)) + 1;
    if (days > 3660) days = 3660; // ten years is enough for one screen
    const width = Math.ceil(days * w);
    const x = (d) => diffDays(first, d) * w;
    const dayAt = (px) => addDays(first, Math.max(0, Math.min(days - 1, Math.floor(px / w))));

    // ---- the scale along the top
    const topRow = h('div', { class: 'gscale-row' }), botRow = h('div', { class: 'gscale-row' });
    const shade = h('div', { class: 'gshade', style: { left: `${NAMEW}px`, width: `${width}px` } });
    const seg = (row, from, n, label, cls = '') => row.append(h('span', { class: cls, style: { left: `${x(from)}px`, width: `${n * w}px` } }, label));
    let topFrom = first, botFrom = first, offFrom = null;
    const topKey = (d) => (zoom[0] === 'quarter' ? d.slice(0, 4) : d.slice(0, 7));
    const botKey = (d) => (zoom[0] === 'day' ? d : zoom[0] === 'quarter' ? d.slice(0, 7) : startOfWeek(d, app.state.settings.weekStart));
    for (let i = 0; i <= days; i++) {
      const d = addDays(first, i), end = i === days;
      if (end || topKey(d) !== topKey(topFrom)) { const n = diffDays(topFrom, d); seg(topRow, topFrom, n, n * w > 60 ? (zoom[0] === 'quarter' ? topFrom.slice(0, 4) : `${monthName(+topFrom.slice(5, 7) - 1, n * w < 110)} ${topFrom.slice(0, 4)}`) : ''); topFrom = d; }
      if (end || botKey(d) !== botKey(botFrom)) {
        const n = diffDays(botFrom, d);
        seg(botRow, botFrom, n, zoom[0] === 'day' ? `${'SMTWTFS'[weekday(botFrom)]} ${+botFrom.slice(8)}` : zoom[0] === 'quarter' ? monthName(+botFrom.slice(5, 7) - 1, true) : String(+botFrom.slice(8)), zoom[0] === 'day' && !cal.isWorkday(botFrom) ? 'off' : botFrom === app.today ? 'now' : '');
        botFrom = d;
      }
      if (zoom[0] !== 'quarter') {
        const off = !end && !cal.isWorkday(d);
        if (off && offFrom == null) offFrom = d;
        if (!off && offFrom != null) { shade.append(h('i', { style: { left: `${x(offFrom)}px`, width: `${diffDays(offFrom, d) * w}px` } })); offFrom = null; }
      }
    }
    const todayX = x(app.today) + (zoom[0] === 'day' ? w / 2 : 0);
    shade.append(h('b', { class: 'gtoday', style: { left: `${todayX}px` }, title: `Today, ${fmtFull(app.today)}` }));

    // ---- rows
    const crit = p.critical ? app.criticalSet() : new Set();
    const slack = new Map();
    if (p.critical) for (const pr of new Set(rows.filter((r) => r.task).map((r) => r.task.projectId))) for (const [id, n] of criticalPath(idx, pr).slack) slack.set(id, n);
    const body = h('div', { class: 'gbody', style: { width: `${NAMEW + width}px` } }, shade);
    const pos = new Map(); // task id -> { x1, x2, y }
    const hint = (text) => { const el = document.getElementById('statusHint'); if (el) el.textContent = text; };

    function drag(e, t, mode, bar) {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const x0 = e.clientX, ru = idx.rollup(t), s0 = ru.start, d0 = ru.due;
      let moved = false, cur = { s: s0, d: d0 };
      const move = (ev) => {
        if (Math.abs(ev.clientX - x0) > 3) moved = true;
        if (!moved) return;
        const delta = Math.round((ev.clientX - x0) / w);
        cur = mode === 'move' ? { s: addDays(s0, delta), d: addDays(d0, delta) } : mode === 'start' ? { s: minDate(addDays(s0, delta), d0), d: d0 } : { s: s0, d: maxDate(addDays(d0, delta), s0) };
        bar.classList.add('dragging');
        if (t.type === 'milestone') bar.style.left = `${x(cur.d) + w / 2 - 9}px`;
        else { bar.style.left = `${x(cur.s)}px`; bar.style.width = `${(diffDays(cur.s, cur.d) + 1) * w}px`; }
        hint(t.type === 'milestone' ? fmtFull(cur.d) : `${fmtFull(cur.s)} to ${fmtFull(cur.d)} (${cal.count(cur.s, cur.d)} working days)`);
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        if (!moved) { app.openTask(t.id); return; }
        if (cur.s === s0 && cur.d === d0) { app.render(); return; }
        let patch;
        if (t.type === 'milestone') patch = { due: cal.snap(cur.d) };
        else if (mode === 'start') patch = { start: cur.s };
        else if (mode === 'end') patch = t.start ? { due: cur.d } : { start: s0, due: cur.d };
        else if (t.start && t.due) { const ns = cal.snap(cur.s); patch = { start: ns, due: cal.end(ns, Math.max(1, cal.count(s0, d0))) }; }
        else patch = t.due ? { due: cal.snap(cur.d) } : { start: cal.snap(cur.s) };
        app.commit(mode === 'move' ? 'Move task' : 'Change dates', (d) => ops.updateTask(d, t.id, patch));
        app.render();
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    }
    function linkDrag(e, t) {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const box = svg.getBoundingClientRect(), from = pos.get(t.id);
      const line = s('path', { class: 'glinking' });
      svg.append(line);
      let target = null;
      const move = (ev) => {
        line.setAttribute('d', `M${from.x2} ${from.y}L${ev.clientX - box.left} ${ev.clientY - box.top}`);
        const el = document.elementFromPoint(ev.clientX, ev.clientY);
        const bar = el && el.closest ? el.closest('.gbar') : null;
        if (target && target !== bar) target.classList.remove('target');
        target = bar && bar.dataset.id !== t.id ? bar : null;
        if (target) target.classList.add('target');
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        line.remove();
        if (!target) return;
        const succ = target.dataset.id;
        target.classList.remove('target');
        if (app.commit('Link tasks', (d) => { ops.addDependency(d, succ, t.id); return true; })) app.toast(`${idx.key(idx.task(succ))} now waits for ${idx.key(t)}.`);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    }

    rows.forEach((r, i) => {
      const y = i * ROW + ROW / 2;
      if (r.project) {
        const pr = r.project, st = idx.projectStats(pr.id, app.today), shut = closed().has(`tl-${pr.id}`);
        body.append(h('div', { class: 'grow-row project', dataset: { project: pr.key } },
          h('div', { class: 'gname' }, h('button', { class: `twist${shut ? '' : ' open'}`, onclick: () => toggleClosed(`tl-${pr.id}`) }, iconEl('caret')), h('span', { class: 'dot', style: { background: pr.colour } }),
            h('button', { class: 'linkish gtitle', onclick: () => app.setScope({ kind: 'project', id: pr.id }) }, pr.name), h('small', {}, `${st.percent}%`)),
          h('div', { class: 'gtrack', style: { width: `${width}px` } }, st.start ? h('div', { class: 'gbar summary', style: { left: `${x(st.start)}px`, width: `${(diffDays(st.start, st.due) + 1) * w}px`, '--c': pr.colour }, dataset: { tip: `${pr.name}\n${fmtDate(st.start)} to ${fmtDate(st.due)}\n${st.done} of ${st.total} done` } }) : null)));
        return;
      }
      const t = r.task, ru = idx.rollup(t), done = idx.done(t), project = idx.project(t.projectId), who = idx.person(t.assignee);
      const kids = idx.children(t.id).length;
      const track = h('div', { class: 'gtrack', style: { width: `${width}px` } });
      const isCrit = crit.has(t.id);
      if (ru.start) {
        const left = x(ru.start), bw = (diffDays(ru.start, ru.due) + 1) * w;
        const tipText = [`${idx.key(t)} ${t.title}`, t.type === 'milestone' ? fmtFull(ru.due) : `${fmtDate(ru.start)} to ${fmtDate(ru.due)} (${cal.count(ru.start, ru.due)} working days)`, who ? who.name : 'Nobody assigned', `${ru.progress}% done`,
          p.critical && !done ? (isCrit ? 'On the critical path: a delay here delays the end' : slack.has(t.id) ? `${slack.get(t.id)} spare working day${slack.get(t.id) === 1 ? '' : 's'}` : '') : ''].filter(Boolean).join('\n');
        let bar;
        if (t.type === 'milestone') {
          bar = h('div', { class: `gbar ms${done ? ' done' : ''}${isCrit ? ' crit' : ''}`, style: { left: `${left + w / 2 - 9}px`, '--c': project.colour }, dataset: { id: t.id, key: idx.key(t), tip: tipText }, onpointerdown: (e) => drag(e, t, 'move', bar) });
          pos.set(t.id, { x1: left + w / 2 - 9, x2: left + w / 2 + 9, y });
        } else if (r.summary) {
          bar = h('div', { class: `gbar summary${done ? ' done' : ''}`, style: { left: `${left}px`, width: `${bw}px`, '--c': project.colour }, dataset: { id: t.id, key: idx.key(t), tip: tipText }, onclick: () => app.openTask(t.id) }, h('i', { style: { width: `${ru.progress}%` } }));
          pos.set(t.id, { x1: left, x2: left + bw, y });
        } else {
          bar = h('div', { class: `gbar${done ? ' done' : ''}${isCrit ? ' crit' : ''}${ru.due < app.today && !done ? ' late' : ''}`, style: { left: `${left}px`, width: `${bw}px`, '--c': project.colour }, dataset: { id: t.id, key: idx.key(t), tip: tipText }, onpointerdown: (e) => drag(e, t, 'move', bar) },
            h('i', { style: { width: `${ru.progress}%` } }),
            h('span', { class: 'gh l', title: 'Drag to change the start', onpointerdown: (e) => drag(e, t, 'start', bar) }), h('span', { class: 'gh r', title: 'Drag to change the end', onpointerdown: (e) => drag(e, t, 'end', bar) }));
          pos.set(t.id, { x1: left, x2: left + bw, y });
        }
        track.append(bar);
        if (!r.summary) track.append(h('span', { class: 'glinkdot', style: { left: `${pos.get(t.id).x2 + 3}px` }, title: 'Drag onto another bar to make that task wait for this one', dataset: { link: idx.key(t) }, onpointerdown: (e) => linkDrag(e, t) }));
        track.append(h('span', { class: 'glabel', style: { left: `${pos.get(t.id).x2 + 16}px` } }, t.type === 'milestone' ? `${t.title} · ${fmtDate(ru.due)}` : who ? who.name.split(' ')[0] : ''));
        const base = p.baseline && project.baseline ? project.baseline.tasks[t.id] : null;
        if (base && base.start) track.append(h('div', { class: 'gbase', style: { left: `${x(base.start)}px`, width: `${(diffDays(base.start, base.due) + 1) * w}px` }, dataset: { tip: `Baseline\n${fmtDate(base.start)} to ${fmtDate(base.due)}${base.due !== ru.due ? `\n${Math.abs(cal.between(base.due, ru.due))} working days ${ru.due > base.due ? 'later' : 'earlier'} now` : ''}` } }));
      } else if (!r.summary) {
        track.classList.add('unset');
        track.title = 'No dates yet. Click a day to put this task there.';
        track.addEventListener('click', (e) => { const day = cal.snap(dayAt(e.clientX - track.getBoundingClientRect().left)); app.commit('Schedule task', (d) => ops.updateTask(d, t.id, t.type === 'milestone' ? { due: day } : { start: day, due: day })); });
      }
      body.append(h('div', { class: `grow-row${done ? ' done' : ''}${app.detailId === t.id ? ' open' : ''}${r.summary ? ' group' : ''}`, dataset: { id: t.id, key: idx.key(t) }, oncontextmenu: (e) => { e.preventDefault(); taskMenu(t, { x: e.clientX, y: e.clientY }); } },
        h('div', { class: 'gname', style: { paddingLeft: `${8 + r.depth * 16}px` } },
          kids ? h('button', { class: `twist${closed().has(t.id) ? '' : ' open'}`, onclick: () => toggleClosed(t.id) }, iconEl('caret')) : h('span', { class: 'twist none' }),
          doneToggle(t), typeIcon(t), h('button', { class: 'linkish gtitle ell', onclick: () => app.openTask(t.id) }, t.title), avatar(who, 'sm')),
        track));
    });
    // ---- a row for adding a task
    if (app.project) {
      const input = h('input', { type: 'text', class: 'adder', placeholder: 'Add a task and press Enter', dataset: { adder: 'gantt' }, onkeydown: (e) => { if (e.key !== 'Enter' || !input.value.trim()) return; app.focusAfter = '.adder[data-adder="gantt"]'; quickAdd(input.value.trim(), { projectId: app.project.id, start: cal.snap(app.today), due: cal.end(cal.snap(app.today), 3) }); } });
      body.append(h('div', { class: 'grow-row add' }, h('div', { class: 'gname addrow' }, iconEl('plus'), input), h('div', { class: 'gtrack', style: { width: `${width}px` } })));
    }

    // ---- arrows between linked tasks
    const svg = s('svg', { class: 'glinks', width, height: rows.length * ROW, style: `left:${NAMEW}px` },
      s('defs', {}, s('marker', { id: 'garrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto' }, s('path', { d: 'M0 0L8 4L0 8z', class: 'ghead' })),
        s('marker', { id: 'garrow-crit', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: 'auto' }, s('path', { d: 'M0 0L8 4L0 8z', class: 'ghead crit' }))));
    if (p.links) for (const r of rows) {
      if (!r.task) continue;
      const to = pos.get(r.task.id);
      if (!to) continue;
      for (const dep of r.task.deps) {
        const from = pos.get(dep.id);
        if (!from) continue;
        const sx = dep.type === 'FS' || dep.type === 'FF' ? from.x2 : from.x1, ex = dep.type === 'FS' || dep.type === 'SS' ? to.x1 : to.x2;
        const outDir = dep.type === 'FS' || dep.type === 'FF' ? 1 : -1, inDir = dep.type === 'FS' || dep.type === 'SS' ? 1 : -1; // inDir 1: arrive from the left
        const a = sx + outDir * 8, b = ex - inDir * 10, mid = from.y + (to.y > from.y ? ROW / 2 : -ROW / 2);
        const straight = (outDir === 1 && inDir === 1 && b >= a) || (outDir === -1 && inDir === -1 && b <= a) || (outDir === 1 && inDir === -1) || (outDir === -1 && inDir === 1);
        const far = outDir === 1 ? Math.max(a, b) : Math.min(a, b);
        const d = outDir !== inDir ? `M${sx} ${from.y}H${far}V${to.y}H${ex}` : straight ? `M${sx} ${from.y}H${a}V${to.y}H${ex}` : `M${sx} ${from.y}H${a}V${mid}H${b}V${to.y}H${ex}`;
        const hot = crit.has(r.task.id) && crit.has(dep.id);
        const path = s('path', { d, class: `glink${hot ? ' crit' : ''}`, 'marker-end': `url(#garrow${hot ? '-crit' : ''})` });
        const pred = idx.task(dep.id);
        path.dataset.tip = `${idx.key(r.task)} waits for ${idx.key(pred)}\n${{ FS: 'Starts after it finishes', SS: 'Starts when it starts', FF: 'Finishes when it finishes', SF: 'Finishes when it starts' }[dep.type]}${dep.lag ? `, ${dep.lag > 0 ? 'plus' : 'minus'} ${Math.abs(dep.lag)} working day${Math.abs(dep.lag) === 1 ? '' : 's'}` : ''}`;
        path.dataset.link = `${idx.key(pred)}>${idx.key(r.task)}`;
        svg.append(path);
      }
    }
    body.append(svg);

    const wrap = h('div', { class: `gantt zoom-${zoom[0]}`, dataset: { scroll: 'gantt' } },
      h('div', { class: 'ghdr', style: { width: `${NAMEW + width}px` } }, h('div', { class: 'gname head' }, 'Task'), h('div', { class: 'gscale', style: { width: `${width}px` } }, topRow, botRow)), body);
    stage.append(wrap);
    const key = `${app.scopeKey()}|${zoom[0]}`;
    if (placedFor !== key) { placedFor = key; requestAnimationFrame(() => { wrap.scrollLeft = Math.max(0, todayX - Math.max(80, (wrap.clientWidth - NAMEW) / 4)); }); }
  },
};
