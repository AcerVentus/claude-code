// Task usage and Resource usage: work and cost laid out over time. Task usage lists every task
// with the people on it beneath; Resource usage lists every resource with its tasks beneath.
// Only the rows and the stretches of time in view are drawn.
import { app } from '../app.js';
import { h, showMenu } from '../ui.js';
import { icon } from '../icons.js';
import { usage, buckets, SCALES } from '../core/usage.js';
import { ymd, dayOf } from '../core/time.js';
import { formatNumber, MONTHS } from '../core/datefmt.js';
import { visibleTasks } from '../fields.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

/** From the widest stretches to the narrowest: zooming in moves to the right. */
export const USAGE_SCALES = ['quarter', 'month', 'week', 'day'];
export const USAGE_SHOW = { work: 'Work', actualWork: 'Actual work', cost: 'Cost' };
const COL = { day: 62, week: 70, month: 86, quarter: 86 };
const ROW = 28, HEAD = 44, NAME = 270, TOTAL = 96;

export const usageScale = () => (USAGE_SCALES.includes(app.prefs.usageScale) ? app.prefs.usageScale : 'week');
export const usageShow = () => (USAGE_SHOW[app.prefs.usageShow] ? app.prefs.usageShow : 'work');
/** Zoom in or out by one step of the time scale. Returns false at either end. */
export function stepUsageScale(by) {
  const at = USAGE_SCALES.indexOf(usageScale()), next = Math.max(0, Math.min(USAGE_SCALES.length - 1, at + by));
  if (next === at) return false;
  app.prefs.usageScale = USAGE_SCALES[next]; app.savePrefs();
  return true;
}

/** Hours for a cell: "8h", "12.5h"; nothing for none. */
export const hoursText = (minutes) => (Math.abs(minutes) < 0.5 ? '' : `${formatNumber(minutes / 60, minutes / 60 >= 100 ? 0 : 1)}h`);
/** A cell's text for what is shown. */
export const usageText = (show, value) => (show === 'cost' ? (Math.abs(value) < 0.005 ? '' : formatNumber(value, Math.abs(value) >= 1000 ? 0 : 2, Math.abs(value) < 1000)) : hoursText(value));

/**
 * The rows of a usage table and their numbers.
 * @param {object} c       app.ctx()
 * @param {'tasks'|'resources'} kind
 * @param {object} o       { scale, from, to, filter, text, closed: Set of resource ids folded shut }
 * @returns {{ list, rows, u }} rows: [{ type, key, id, name, level, caret, src, total, over }]
 *   `src` holds the arrays per bucket (work, actualWork, cost), `total` the whole amounts.
 */
export function usageModel(c, kind, o = {}) {
  const list = buckets(o.from ?? c.sched.start, o.to ?? Math.max(c.sched.finish, c.sched.start + 1), o.scale || 'week', c.S.weekStart);
  const u = usage(c.doc, c.sched, c.fig, list);
  const rows = [];
  const byTask = new Map(), byRes = new Map();
  for (const a of c.doc.assignments) {
    if (!c.fig.assignments.has(a.id)) continue;
    if (!byTask.has(a.task)) byTask.set(a.task, []);
    byTask.get(a.task).push(a);
    if (!byRes.has(a.resource)) byRes.set(a.resource, []);
    byRes.get(a.resource).push(a);
  }
  if (kind === 'tasks') {
    for (const i of visibleTasks(c, { filter: o.filter || 'all', text: o.text || '', collapse: true })) {
      const t = c.doc.tasks[i], f = c.fig.rows[i], summary = c.o.summary[i];
      rows.push({ type: 'task', key: `t:${t.id}`, id: t.id, i, name: t.name, level: t.level || 0, summary, caret: summary ? (t.collapsed ? 'closed' : 'open') : null, src: u.tasks[i], total: f, critical: c.sched.rows[i].critical });
      if (summary) continue;
      for (const a of byTask.get(t.id) || []) {
        const res = c.resById.get(a.resource);
        rows.push({ type: 'assignment', key: `a:${a.id}`, id: a.id, task: t.id, resource: a.resource, name: res ? res.name : '', level: (t.level || 0) + 1, src: u.assignments.get(a.id), total: c.fig.assignments.get(a.id) });
      }
    }
  } else {
    const closed = o.closed || new Set();
    c.doc.resources.forEach((res, k) => {
      const mine = (byRes.get(res.id) || []).slice().sort((a, b) => c.rowOf.get(a.task) - c.rowOf.get(b.task));
      const f = c.fig.resources.get(res.id), src = u.resources.get(res.id);
      const over = res.type === 'work' ? src.peak.map((p) => p > res.max + 1e-9) : null;
      rows.push({ type: 'resource', key: `r:${res.id}`, id: res.id, k, name: res.name, level: 0, summary: true, caret: mine.length ? (closed.has(res.id) ? 'closed' : 'open') : null, src, total: f, over, overallocated: f.overallocated });
      if (closed.has(res.id)) return;
      for (const a of mine) {
        const t = c.doc.tasks[c.rowOf.get(a.task)];
        rows.push({ type: 'assignment', key: `a:${a.id}`, id: a.id, task: a.task, resource: res.id, name: t ? t.name : '', level: 1, src: u.assignments.get(a.id), total: c.fig.assignments.get(a.id) });
      }
    });
  }
  rows.push({ type: 'total', key: 'total', name: 'Total', level: 0, summary: true, src: u.total, total: c.fig.total });
  return { list, rows, u };
}

/** The label over a group of columns: the month for days, the year for the rest. */
export function groupLabel(scale, bucket) {
  const { y, m } = ymd(dayOf(bucket.start));
  return scale === 'day' ? `${MONTHS[m - 1]} ${y}` : String(y);
}

export function usageView(kind) {
  let el, canvas, headEl, rowsEl, model, frame = 0, watch, showPick;
  const closed = new Set();
  const selection = () => (kind === 'tasks' ? app.sel : app.resSel);

  function build() {
    const c = app.ctx();
    model = usageModel(c, kind, { scale: usageScale(), filter: kind === 'tasks' ? app.filter : 'all', text: kind === 'tasks' ? app.filterText : '', closed });
    const w = COL[usageScale()];
    canvas.style.width = `${NAME + TOTAL + model.list.length * w}px`;
    canvas.style.height = `${HEAD + model.rows.length * ROW}px`;
  }

  function draw() {
    frame = 0;
    if (!model) return;
    const c = app.ctx(), scale = usageScale(), show = usageShow(), w = COL[scale], list = model.list, left = NAME + TOTAL;
    const sx = el.scrollLeft, sy = el.scrollTop, vw = el.clientWidth, vh = el.clientHeight;
    const c0 = Math.max(0, Math.floor(sx / w) - 1), c1 = Math.min(list.length - 1, Math.ceil((sx + vw - left) / w) + 1);
    const r0 = Math.max(0, Math.floor(sy / ROW) - 3), r1 = Math.min(model.rows.length - 1, Math.ceil((sy + vh - HEAD) / ROW) + 3);
    // the labels over the columns: a group row, and one label for each stretch
    const head = [];
    let from = c0;
    for (let k = c0; k <= c1 + 1; k++) {
      if (k <= c1 && groupLabel(scale, list[k]) === groupLabel(scale, list[from])) continue;
      // the whole group, so that its label stays put while it scrolls
      let a = from, b = k - 1;
      while (a > 0 && groupLabel(scale, list[a - 1]) === groupLabel(scale, list[from])) a--;
      while (b < list.length - 1 && groupLabel(scale, list[b + 1]) === groupLabel(scale, list[from])) b++;
      const shift = Math.max(0, Math.min(sx - a * w, (b - a + 1) * w - 70));
      head.push(`<div class="uh top" style="left:${left + a * w}px;width:${(b - a + 1) * w}px;padding-left:${shift}px"><span>${esc(groupLabel(scale, list[from]))}</span></div>`);
      from = k;
    }
    const today = c.now;
    for (let k = c0; k <= c1; k++) head.push(`<div class="uh${today >= list[k].start && today < list[k].end ? ' now' : ''}" style="left:${left + k * w}px;width:${w}px" title="${esc(c.date(list[k].start))} to ${esc(c.date(list[k].end - 1))}">${esc(list[k].label)}</div>`);
    headEl.querySelector('.uh-cells').innerHTML = head.join('');
    const sel = selection();
    const out = [];
    for (let r = r0; r <= r1; r++) {
      const row = model.rows[r];
      const picked = (row.type === 'task' || row.type === 'resource') && sel.rows.has(row.id);
      const totalText = show === 'cost' ? c.money(row.total.cost) : hoursText(row.total[show] || 0);
      const caret = `<span class="caret${row.caret ? ` ${row.caret}` : ''}"${row.caret ? ' data-caret="1"' : ''}>${row.caret ? icon('caret') : ''}</span>`;
      out.push(`<div class="u-row ${row.type}${row.summary ? ' summary' : ''}${picked ? ' sel' : ''}${row.overallocated ? ' over' : ''}" data-r="${r}" data-key="${esc(row.key)}" style="top:${HEAD + r * ROW}px;height:${ROW}px;width:${left + list.length * w}px" role="row">`
        + `<div class="u-left" style="width:${left}px"><div class="u-name" style="width:${NAME}px" title="${esc(row.name)}"><span class="ind" style="width:${row.level * 16}px"></span>${caret}<span class="txt">${esc(row.name)}</span></div><div class="u-total" style="width:${TOTAL}px">${esc(totalText)}</div></div>`);
      const arr = row.src ? row.src[show] : null;
      if (arr) {
        for (let k = c0; k <= c1; k++) {
          const text = usageText(show, arr[k]);
          const over = row.over && row.over[k];
          if (!text && !over) continue;
          out.push(`<div class="u-cell${over ? ' over' : ''}" style="left:${left + k * w}px;width:${w}px"${over ? ' title="Asked for more than there is in this stretch"' : ''}>${esc(text)}</div>`);
        }
      }
      out.push('</div>');
    }
    rowsEl.innerHTML = out.join('');
  }
  const queue = () => { if (!frame) frame = requestAnimationFrame(draw); };

  function pick(row, e) {
    const sel = selection();
    if (row.type === 'total') return;
    const id = row.type === 'assignment' ? (kind === 'tasks' ? row.task : row.resource) : row.id;
    if (e && (e.ctrlKey || e.metaKey)) { if (sel.rows.has(id)) sel.rows.delete(id); else sel.rows.add(id); }
    else { sel.rows = new Set([id]); }
    sel.active = id; sel.anchor = id;
    draw();
    app.status();
  }

  const api = {
    mount(host) {
      showPick = h('select', { id: 'usageShow', title: 'What the cells show', 'aria-label': 'What the cells show' }, Object.entries(USAGE_SHOW).map(([value, label]) => h('option', { value }, label)));
      showPick.value = usageShow();
      showPick.addEventListener('change', () => { app.prefs.usageShow = showPick.value; app.savePrefs(); draw(); });
      headEl = h('div', { class: 'usage-head', style: { height: `${HEAD}px` } },
        h('div', { class: 'uh-cells' }),
        h('div', { class: 'uh-corner', style: { width: `${NAME + TOTAL}px`, height: `${HEAD}px` } },
          h('div', { class: 'uh-name', style: { width: `${NAME}px` } }, h('span', {}, kind === 'tasks' ? 'Task name' : 'Resource name'), showPick),
          h('div', { class: 'uh-total', style: { width: `${TOTAL}px` } }, 'Total')));
      rowsEl = h('div', { class: 'usage-rows' });
      canvas = h('div', { class: 'usage-canvas' }, headEl, rowsEl);
      el = h('div', { class: 'usage', tabIndex: 0, role: 'grid', 'aria-label': kind === 'tasks' ? 'Task usage' : 'Resource usage' }, canvas);
      host.append(el);
      el.addEventListener('scroll', queue);
      rowsEl.addEventListener('mousedown', (e) => {
        const rowEl = e.target.closest('.u-row');
        if (!rowEl) return;
        const row = model.rows[Number(rowEl.dataset.r)];
        if (e.target.closest('[data-caret]')) {
          e.preventDefault();
          if (row.type === 'task') { app.doc.tasks[row.i].collapsed = !app.doc.tasks[row.i].collapsed; app.render(); }
          else if (row.type === 'resource') { if (closed.has(row.id)) closed.delete(row.id); else closed.add(row.id); api.update(); }
          return;
        }
        if (e.button === 2 && (row.type === 'task' || row.type === 'resource') && selection().rows.has(row.id)) return;
        pick(row, e);
      });
      rowsEl.addEventListener('dblclick', (e) => {
        const rowEl = e.target.closest('.u-row');
        if (!rowEl || e.target.closest('[data-caret]')) return;
        const row = model.rows[Number(rowEl.dataset.r)];
        if (row.type === 'total') return;
        app.run(kind === 'tasks' ? (row.type === 'assignment' ? 'assign' : 'task-info') : 'resource-info');
      });
      rowsEl.addEventListener('contextmenu', (e) => {
        const rowEl = e.target.closest('.u-row');
        if (!rowEl) return;
        const row = model.rows[Number(rowEl.dataset.r)];
        if (row.type === 'total') return;
        e.preventDefault();
        showMenu({ x: e.clientX, y: e.clientY }, kind === 'tasks' ? [
          { label: 'Task information…', fn: () => app.run('task-info') },
          { label: 'Assign resources…', fn: () => app.run('assign') },
          '-',
          { label: 'Show in the Gantt chart', fn: () => { app.setView('gantt'); app.run('scroll-to-task'); } },
        ] : [
          { label: 'Resource information…', fn: () => app.run('resource-info') },
          { label: 'Level resources…', fn: () => app.run('level') },
          '-',
          { label: 'Show its tasks in the Gantt chart', fn: () => { app.filter = `res:${row.type === 'assignment' ? row.resource : row.id}`; app.setView('gantt'); app.render(); } },
        ]);
      });
      watch = new ResizeObserver(queue);
      watch.observe(el);
      build();
      draw();
      // start where the work starts
      api.gotoDate(Math.max(app.ctx().sched.start, Math.min(app.now, app.ctx().sched.finish)), true);
    },
    update() { showPick.value = usageShow(); build(); draw(); },
    destroy() { if (frame) cancelAnimationFrame(frame); watch.disconnect(); el.remove(); },
    focus() { el.focus({ preventScroll: true }); },
    zoom(by) {
      const at = model.list.length ? model.list[Math.min(model.list.length - 1, Math.floor(el.scrollLeft / COL[usageScale()]))].start : null;
      if (!stepUsageScale(by)) return;
      build();
      if (at != null) api.gotoDate(at, true); else draw();
      app.status();
    },
    gotoDate(moment, atLeft = false) {
      const list = model.list, w = COL[usageScale()];
      let k = list.findIndex((b) => moment < b.end);
      if (k < 0) k = list.length - 1;
      el.scrollLeft = Math.max(0, (atLeft ? k : k - 1) * w);
      draw();
    },
    gotoToday() { api.gotoDate(app.now); },
    scrollToTask(id) {
      const r = model.rows.findIndex((row) => row.type === 'task' && row.id === id);
      if (r >= 0) { el.scrollTop = Math.max(0, r * ROW - (el.clientHeight - HEAD) / 2); draw(); }
    },
    zoomLabel: () => SCALES[usageScale()],
    model: () => model,
  };
  return api;
}
