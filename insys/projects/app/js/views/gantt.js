// The Gantt chart and the Tracking Gantt: the task table on the left, bars over time on the right.
// The two views differ only in their columns and in whether the baseline is drawn under each bar.
import { app } from '../app.js';
import { h } from '../ui.js';
import { DAY, dayOf, isoDay, iso, parseMoment } from '../core/time.js';
import { formatDate } from '../core/datefmt.js';
import * as ops from '../core/ops.js';
import { ZOOMS, makeScale, zoomToFit } from '../timescale.js';
import { makeTaskTable } from './tasktable.js';
import { drawGantt, drawTimeHead, isMilestone } from './ganttdraw.js';

const ROW = 28, HEAD = 44;

/** Text after a bar: who is on the task, or how far along it is. */
export function barLabel(c, i, tracking) {
  const t = c.doc.tasks[i], r = c.sched.rows[i];
  if (isMilestone(c, i)) return formatDate(r.finish, { style: c.style }).replace(/,? \d{4}$/, '');
  if (tracking) return `${Math.round(c.fig.rows[i].percent)}%`;
  if (c.o.summary[i]) return '';
  return c.doc.assignments.filter((a) => a.task === t.id && c.resById.has(a.resource)).map((a) => {
    const res = c.resById.get(a.resource);
    return res.type === 'work' && Math.abs(a.units - 1) > 1e-9 ? `${res.name} [${Math.round(a.units * 100)}%]` : res.name;
  }).join(', ');
}

/** The first and last moment the chart has to hold: the plan, its baseline and its deadlines. */
export function chartSpan(c, baseline) {
  let from = c.sched.start, to = c.sched.finish;
  for (const t of c.doc.tasks) {
    const b = baseline != null && t.baselines ? t.baselines[baseline] : null;
    if (b) { from = Math.min(from, parseMoment(b.start)); to = Math.max(to, parseMoment(b.finish)); }
    if (t.deadline) to = Math.max(to, parseMoment(t.deadline));
  }
  return { from, to };
}

export function ganttView(mode) {
  const tracking = mode === 'tracking';
  let el, table, chartEl, headEl, bodyEl, svg, extent, tip, scale, zoom, frame = 0, drag = null, watch, first = true;

  const baseline = () => (tracking ? app.prefs.baseline || 0 : null);
  const zoomIndex = () => Math.max(0, Math.min(ZOOMS.length - 1, app.prefs.zoom[mode] ?? 2));

  function layout(keepMoment = null) {
    const c = app.ctx();
    zoom = ZOOMS[zoomIndex()];
    const span = chartSpan(c, baseline());
    const view = bodyEl.clientWidth || 800;
    const padDays = Math.max(7, Math.ceil(160 / zoom.dayPx));
    const from = span.from - padDays * DAY;
    let to = span.to + padDays * 3 * DAY;
    const least = from + ((view * 1.6) / zoom.dayPx) * DAY;
    if (to < least) to = least;
    const left = keepMoment != null ? keepMoment : scale ? scale.t(bodyEl.scrollLeft) : null;
    scale = makeScale(from, zoom.dayPx);
    extent.style.width = `${Math.ceil(scale.x(to))}px`;
    extent.style.height = `${table.grid.total * ROW}px`;
    if (left != null) bodyEl.scrollLeft = Math.max(0, scale.x(left));
    else bodyEl.scrollLeft = Math.max(0, scale.x(c.sched.start) - 40);
  }

  function draw() {
    frame = 0;
    if (!el.isConnected) return;
    const c = app.ctx();
    const w = bodyEl.clientWidth, hgt = bodyEl.clientHeight, x0 = bodyEl.scrollLeft, y0 = bodyEl.scrollTop;
    svg.setAttribute('width', w); svg.setAttribute('height', hgt);
    svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
    const rows = table.rows;
    svg.innerHTML = drawGantt({
      c, rows, first: Math.floor(y0 / ROW) - 1, last: Math.ceil((y0 + hgt) / ROW) + 1, scale, zoom, x0, width: w, y0, height: hgt, rowH: ROW,
      opts: { critical: app.prefs.critical, baseline: baseline(), slack: app.prefs.slack, links: app.prefs.links, today: app.now, status: parseMoment(c.S.statusDate) },
      label: app.prefs.barText ? (i) => barLabel(c, i, tracking) : null,
      selected: app.sel.rows,
    });
    headEl.innerHTML = drawTimeHead({ scale, zoom, x0, width: w, weekStart: c.S.weekStart, rowH: HEAD / 2 });
  }
  const queue = () => { if (!frame) frame = requestAnimationFrame(draw); };

  // ---- the mouse on the chart ------------------------------------------------------------------
  const taskAt = (target) => { const g = target.closest && target.closest('[data-task]'); return g ? g.dataset.task : null; };
  const rowAtY = (clientY) => Math.floor((clientY - bodyEl.getBoundingClientRect().top + bodyEl.scrollTop) / ROW);
  function showTip(e, lines) {
    if (!tip) { tip = h('div', { class: 'ix-tip gantt-tip' }); document.body.append(tip); }
    tip.replaceChildren(...lines.map((l, n) => h(n ? 'div' : 'b', {}, l)));
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = `${Math.max(6, Math.min(e.clientX + 14, innerWidth - tw - 6))}px`;
    tip.style.top = `${Math.max(6, Math.min(e.clientY + 16, innerHeight - th - 6))}px`;
  }
  const hideTip = () => { if (tip) tip.hidden = true; };
  function describe(id) {
    const c = app.ctx(), i = c.rowOf.get(id);
    if (i == null) return [];
    const t = c.doc.tasks[i], r = c.sched.rows[i], time = { style: c.style, time: true };
    const lines = [t.name || '(no name)', `${formatDate(r.start, time)} to ${formatDate(r.finish, time)}`];
    lines.push(`${c.o.summary[i] ? c.dur(r.duration) : c.dur(t.duration, t.unit, { elapsed: t.elapsed })}, ${Math.round(c.fig.rows[i].percent)}% complete`);
    if (r.actualFinish == null) lines.push(r.critical ? 'Critical: any delay moves the finish of the project' : `Can slip ${c.dur(r.totalSlack)} without delaying the project`);
    const who = barLabel(c, i, false);
    if (who && !isMilestone(c, i)) lines.push(who);
    return lines;
  }
  function onMove(e) {
    if (drag) { dragMove(e); return; }
    const link = e.target.closest && e.target.closest('[data-link]');
    const id = taskAt(e.target);
    if (id) showTip(e, describe(id));
    else if (link) {
      const c = app.ctx(), l = c.doc.links.find((x) => x.id === link.dataset.link);
      if (l) { const a = c.doc.tasks[c.rowOf.get(l.from)], b = c.doc.tasks[c.rowOf.get(l.to)]; showTip(e, [`${a.name} → ${b.name}`, `${{ FS: 'Finish to start', SS: 'Start to start', FF: 'Finish to finish', SF: 'Start to finish' }[l.type]}. Double-click to change.`]); }
    } else hideTip();
  }
  function onDown(e) {
    if (e.button !== 0) return;
    const id = taskAt(e.target);
    const k = id ? table.place(id) : rowAtY(e.clientY);
    if (k >= 0 && k < table.rows.length) table.grid.moveTo(k, null, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'one');
    if (!id) return;
    const c = app.ctx(), i = c.rowOf.get(id), r = c.sched.rows[i];
    drag = { id, i, k, x: e.clientX, y: e.clientY, mode: null, handle: !!(e.target.dataset && e.target.dataset.handle), start: r.start, finish: r.finish, pointer: e.pointerId };
  }
  function dragMove(e) {
    const c = app.ctx(), dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    const t = c.doc.tasks[drag.i], leaf = !c.o.summary[drag.i];
    if (!drag.mode) {
      // which way the hand first goes decides: along the row moves or stretches the bar, across rows links
      if (Math.hypot(dx, dy) < 5) return;
      if (Math.abs(dy) > Math.abs(dx)) drag.mode = 'link';
      else if (drag.handle && leaf) drag.mode = 'resize';
      else if (leaf && !t.actualStart) drag.mode = 'move';
      else return;
      el.classList.add('dragging');
      try { bodyEl.setPointerCapture(drag.pointer); } catch { /* the pointer is gone */ }
    }
    const g = svg.querySelector(`[data-task="${CSS.escape(drag.id)}"]`);
    const days = Math.round(dx / zoom.dayPx), fine = zoom.dayPx >= 200;
    const shift = fine ? Math.round((dx / zoom.dayPx) * 48) * 30 : days * DAY; // half hours when hours are shown, else whole days
    drag.shift = shift;
    if (drag.mode === 'move') {
      if (g) g.setAttribute('transform', `translate(${(shift / DAY) * zoom.dayPx} 0)`);
      showTip(e, [t.name, `Start: ${formatDate(drag.start + shift, { style: c.style, time: fine })}`]);
    } else if (drag.mode === 'resize') {
      const bar = g && g.querySelector('.gbar:last-of-type');
      if (bar) { if (drag.w0 == null) drag.w0 = Number(bar.getAttribute('width')); bar.setAttribute('width', Math.max(2, drag.w0 + (shift / DAY) * zoom.dayPx)); }
      showTip(e, [t.name, `Finish: ${formatDate(drag.finish + shift, { style: c.style, time: fine })}`]);
    } else {
      const box = bodyEl.getBoundingClientRect();
      let line = svg.querySelector('.grubber');
      if (!line) { line = document.createElementNS('http://www.w3.org/2000/svg', 'path'); line.setAttribute('class', 'grubber'); svg.append(line); }
      line.setAttribute('d', `M${drag.x - box.left} ${drag.y - box.top}L${e.clientX - box.left} ${e.clientY - box.top}`);
      const k2 = rowAtY(e.clientY), other = k2 >= 0 && k2 < table.rows.length && k2 !== drag.k ? c.doc.tasks[table.rows[k2]] : null;
      drag.to = other ? other.id : null;
      showTip(e, other ? [`Link to ${other.name || 'this task'}`, 'It will start when this one finishes.'] : ['Drag onto another task to link them']);
    }
  }
  function onUp(e) {
    if (!drag) return;
    const d = drag;
    drag = null;
    try { bodyEl.releasePointerCapture(d.pointer); } catch { /* already released */ }
    el.classList.remove('dragging');
    hideTip();
    if (!d.mode) return;
    const c = app.ctx(), t = c.doc.tasks[d.i], fine = zoom.dayPx >= 200;
    if (d.mode === 'move' && d.shift) {
      const at = d.start + d.shift;
      app.commit('Move task', (doc) => ops.setTask(doc, d.id, { start: fine ? iso(at) : isoDay(dayOf(at)) }));
    } else if (d.mode === 'resize' && d.shift) {
      const cal = c.sched.scheduler.p[d.i].cal;
      const end = fine ? d.finish + d.shift : (dayOf(d.finish - 1) + Math.round(d.shift / DAY)) * DAY + DAY;
      let minutes;
      try { minutes = t.elapsed ? Math.max(0, d.finish + d.shift - d.start) : Math.max(0, cal.work(d.start, end)); } catch { minutes = t.duration; }
      if (minutes !== t.duration) app.commit('Change duration', (doc) => ops.setTask(doc, d.id, { duration: { minutes, unit: t.unit, elapsed: t.elapsed, estimated: false } }));
    } else if (d.mode === 'link' && d.to) {
      app.commit('Link tasks', (doc) => { ops.addLink(doc, { from: d.id, to: d.to, type: 'FS' }); });
    }
    queue();
    e.preventDefault();
  }
  function onDbl(e) {
    const under = document.elementFromPoint(e.clientX, e.clientY) || e.target;
    const link = under.closest && under.closest('[data-link]');
    if (taskAt(under)) app.run('task-info');
    else if (link) app.run('link-info', link.dataset.link);
  }
  function onWheel(e) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const at = scale.t(bodyEl.scrollLeft + e.clientX - bodyEl.getBoundingClientRect().left);
    api.zoom(e.deltaY < 0 ? 1 : -1, at, e.clientX - bodyEl.getBoundingClientRect().left);
  }

  const api = {
    table: mode,
    mount(host) {
      el = h('div', { class: `gantt ${mode}` });
      const tableEl = h('div', { class: 'gantt-table' });
      const splitter = h('div', { class: 'splitter', title: 'Drag to give the table or the chart more room', role: 'separator', 'aria-orientation': 'vertical' });
      headEl = h('div', { class: 'gantt-head', style: { height: `${HEAD}px` } });
      svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'gantt-svg');
      extent = h('div', { class: 'gantt-extent' });
      bodyEl = h('div', { class: 'gantt-body', tabIndex: -1 }, svg, extent);
      chartEl = h('div', { class: 'gantt-chart' }, headEl, bodyEl);
      el.append(tableEl, splitter, chartEl);
      host.append(el);
      tableEl.style.width = `${Math.max(120, Math.min(app.prefs.split[mode] || 560, innerWidth - 260))}px`;
      table = makeTaskTable(tableEl, { table: mode, headerHeight: HEAD, rowHeight: ROW, onSelect: queue });
      // the two halves scroll up and down together; the chart's scroll bar drives
      const g = table.grid.el;
      bodyEl.addEventListener('scroll', () => { if (g.scrollTop !== bodyEl.scrollTop) g.scrollTop = bodyEl.scrollTop; queue(); });
      g.addEventListener('scroll', () => { if (bodyEl.scrollTop !== g.scrollTop) bodyEl.scrollTop = g.scrollTop; });
      g.addEventListener('wheel', (e) => { if (e.deltaY && !e.ctrlKey) { bodyEl.scrollTop += e.deltaY; e.preventDefault(); } }, { passive: false });
      bodyEl.addEventListener('pointermove', onMove);
      bodyEl.addEventListener('pointerleave', () => { if (!drag) hideTip(); });
      bodyEl.addEventListener('pointerdown', onDown);
      bodyEl.addEventListener('pointerup', onUp);
      bodyEl.addEventListener('pointercancel', onUp);
      bodyEl.addEventListener('dblclick', onDbl);
      bodyEl.addEventListener('wheel', onWheel, { passive: false });
      bodyEl.addEventListener('contextmenu', (e) => { const id = taskAt(e.target); if (id) { e.preventDefault(); table.grid.o.onContext(table.place(id), 'name', e); } });
      splitter.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const x = e.clientX, w = tableEl.offsetWidth;
        const move = (ev) => { tableEl.style.width = `${Math.max(120, Math.min(w + ev.clientX - x, el.clientWidth - 160))}px`; };
        const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); document.body.classList.remove('resizing'); app.prefs.split[mode] = tableEl.offsetWidth; app.savePrefs(); };
        addEventListener('mousemove', move); addEventListener('mouseup', up);
        document.body.classList.add('resizing');
      });
      watch = new ResizeObserver(() => { if (scale) { layout(); queue(); } });
      watch.observe(bodyEl);
      api.update();
    },
    update() {
      table.update();
      layout();
      if (first) { first = false; bodyEl.scrollLeft = Math.max(0, scale.x(app.sched.start) - 40); }
      // a change to the plan is drawn at once, like the table beside it; only scrolling and resizing wait for a frame
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      draw();
    },
    destroy() { if (watch) watch.disconnect(); if (tip) tip.remove(); if (frame) cancelAnimationFrame(frame); table.destroy(); el.remove(); },
    focus() { table.grid.focus(); },
    grid: () => table.grid,
    rows: () => table.rows,
    /** Zoom in (+1) or out (-1), keeping the moment under `px` (or the middle) where it is. */
    zoom(by, at = null, px = null) {
      const z = Math.max(0, Math.min(ZOOMS.length - 1, zoomIndex() - by));
      if (z === zoomIndex()) return;
      const half = bodyEl.clientWidth / 2;
      const moment = at != null ? at : scale.t(bodyEl.scrollLeft + half), offset = px != null ? px : half;
      app.prefs.zoom[mode] = z; app.savePrefs();
      layout(moment);
      bodyEl.scrollLeft = Math.max(0, scale.x(moment) - offset);
      queue();
      app.status();
    },
    fit() {
      const c = app.ctx(), span = chartSpan(c, baseline());
      app.prefs.zoom[mode] = zoomToFit(span.from, span.to, Math.max(200, bodyEl.clientWidth - 140)); app.savePrefs();
      layout(span.from);
      bodyEl.scrollLeft = Math.max(0, scale.x(span.from) - 30);
      queue();
      app.status();
    },
    gotoDate(moment) { bodyEl.scrollLeft = Math.max(0, scale.x(moment) - bodyEl.clientWidth / 3); queue(); },
    gotoToday() { api.gotoDate(app.now); },
    scrollToTask(id) {
      const k = table.place(id), c = app.ctx(), i = c.rowOf.get(id);
      if (k < 0 || i == null) return;
      table.grid.scrollTo(k);
      bodyEl.scrollLeft = Math.max(0, scale.x(c.sched.rows[i].start) - 60);
      queue();
    },
    zoomLabel: () => ZOOMS[zoomIndex()].label,
    /** For tests and the print layout. */
    state: () => ({ scale, zoom, rows: table.rows, scrollLeft: bodyEl.scrollLeft, scrollTop: bodyEl.scrollTop }),
  };
  return api;
}
