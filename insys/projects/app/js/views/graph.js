// The resource graph: for one person or crew, how much is asked of them in each stretch of time
// against what they can give. The part over the line is drawn in red and listed in the table below.
import { app } from '../app.js';
import { h } from '../ui.js';
import { usage, buckets, SCALES } from '../core/usage.js';
import { formatNumber } from '../core/datefmt.js';
import { usageScale, stepUsageScale, groupLabel, hoursText } from './usage.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
export const GRAPH_COL = { day: 46, week: 46, month: 66, quarter: 80 };
const COL = GRAPH_COL;
export const GRAPH_SHOW = { units: 'Peak units', work: 'Work' };
export const AXIS = 132;
const TOP = 26, PLOT = 250, BASE = 44, BAR = 22;
const pct = (u) => `${formatNumber(u * 100, 0)}%`;

/** Round steps for an axis that has to reach `max`: [0, step, 2 step, …]. */
export function axisTicks(max, about = 5) {
  if (!(max > 0)) return [0, 1];
  const raw = max / about, pow = 10 ** Math.floor(Math.log10(raw)), lead = raw / pow;
  const step = (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 2.5 ? 2.5 : lead <= 5 ? 5 : 10) * pow;
  const out = [];
  for (let v = 0; v < max + step - 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

/**
 * The numbers of one resource's graph.
 * @returns {{ list, peak, work, capacity, max, over: boolean[] }} work and capacity in minutes per bucket
 */
export function graphModel(c, res, scale, from, to) {
  const list = buckets(from ?? c.sched.start, to ?? Math.max(c.sched.finish, c.sched.start + 1), scale, c.S.weekStart);
  const u = usage(c.doc, c.sched, c.fig, list).resources.get(res.id);
  return { list, peak: u.peak, work: u.work, capacity: u.capacity, max: res.max, over: u.peak.map((p) => p > res.max + 1e-9) };
}

/**
 * The picture, as SVG markup. Used on screen and on paper.
 * @param {object} m      from graphModel
 * @param {'units'|'work'} show
 * @param {number} w      width of one stretch of time
 * @param {object} [o]    first, last: the stretches to draw; scale; whole
 * @returns {{ svg: string, width: number, height: number }}
 */
export function drawGraph(m, show, w, { first = 0, last = m.list.length - 1, scale = 'week', whole = false } = {}) {
  const n = Math.max(0, last - first + 1), width = n * w, height = TOP + PLOT + BASE;
  const value = (k) => (show === 'units' ? m.peak[k] : m.work[k] / 60);
  const limit = (k) => (show === 'units' ? m.max : m.capacity[k] / 60);
  let top = 0;
  // `whole`: the axis reaches the highest value of all stretches, so that pages share one axis
  for (let k = whole ? 0 : first; k <= (whole ? m.list.length - 1 : last); k++) top = Math.max(top, value(k), limit(k));
  const ticks = axisTicks(top * 1.08 || 1), high = ticks[ticks.length - 1];
  const Y = (v) => TOP + PLOT - (v / high) * PLOT;
  const out = [];
  for (const t of ticks) out.push(`<path class="cgrid${t === 0 ? ' base' : ''}" d="M0 ${Y(t)}H${width}"/>`);
  const bw = Math.min(BAR, w - 8);
  for (let k = first; k <= last; k++) {
    const x = (k - first) * w + (w - bw) / 2, v = value(k), cap = limit(k);
    if (v > 1e-9) {
      const inside = m.over[k] ? Math.min(v, cap) : v, y0 = Y(0);
      const round = (yTop, yBottom, cls) => { const r = Math.min(4, (yBottom - yTop) / 2, bw / 2); return `<path class="${cls}" d="M${x} ${yBottom}V${yTop + r}q0 ${-r} ${r} ${-r}H${x + bw - r}q${r} 0 ${r} ${r}V${yBottom}z"/>`; };
      if (m.over[k] && v > cap + 1e-9) {
        // the part within reach, a gap, and the part over it
        if (inside > 1e-9) out.push(`<rect class="cbar" x="${x}" y="${Y(inside)}" width="${bw}" height="${Math.max(0, y0 - Y(inside))}"/>`);
        const yBottom = Y(inside) - (inside > 1e-9 ? 2 : 0), yTop = Math.min(Y(v), yBottom - 2);
        out.push(round(yTop, yBottom, 'cbar over'));
      } else out.push(round(Y(v), y0, m.over[k] ? 'cbar over' : 'cbar'));
    }
    const label = m.list[k].label;
    out.push(`<text class="ctick" x="${(k - first) * w + w / 2}" y="${TOP + PLOT + 16}" text-anchor="middle">${esc(label)}</text>`);
    if (k === first || groupLabel(scale, m.list[k]) !== groupLabel(scale, m.list[k - 1])) out.push(`<text class="ctick group" x="${(k - first) * w + 4}" y="${TOP + PLOT + 34}">${esc(groupLabel(scale, m.list[k]))}</text><path class="cgrid" d="M${(k - first) * w} ${TOP + PLOT}v${BASE - 6}"/>`);
  }
  // what the resource can give: one line for units, a stepped line for hours (holidays lower it)
  if (show === 'units') out.push(`<path class="climit" d="M0 ${Y(m.max)}H${width}"/>`);
  else {
    let d = '';
    for (let k = first; k <= last; k++) d += `${k === first ? 'M' : 'L'}${(k - first) * w} ${Y(limit(k))}H${(k - first + 1) * w}`;
    if (d) out.push(`<path class="climit" d="${d}"/>`);
  }
  return { svg: out.join(''), width, height, ticks, Y, high };
}

export const graphLimitName = (res, what) => (what === 'units' ? `Can give ${pct(res.max)}` : 'Hours available');

/**
 * The picture with its axis, and the table of numbers under it, as HTML. Used on screen and on paper.
 * @param {object} [o]  first, last: the stretches to show; whole: keep the axis of all stretches
 * @returns {{ html: string, width: number }}
 */
export function graphMarkup(res, m, what, scale, o = {}) {
  const w = COL[scale], first = o.first ?? 0, last = o.last ?? m.list.length - 1;
  const g = drawGraph(m, what, w, { scale, first, last, whole: o.whole });
  const axis = g.ticks.map((t) => `<text class="ctick" x="${AXIS - 8}" y="${g.Y(t) + 4}" text-anchor="end">${what === 'units' ? pct(t) : `${formatNumber(t, 1)}h`}</text>`).join('');
  const rowsData = [
    ['Peak units', (k) => (m.peak[k] > 1e-9 ? pct(m.peak[k]) : '')],
    ['Work', (k) => hoursText(m.work[k])],
    ['Hours available', (k) => hoursText(m.capacity[k])],
    ['Over by', (k) => (m.over[k] ? (what !== 'units' && m.work[k] > m.capacity[k] + 0.5 ? hoursText(m.work[k] - m.capacity[k]) : pct(m.peak[k] - m.max)) : '')],
  ];
  const cells = (fn, r) => { let out = ''; for (let k = first; k <= last; k++) out += `<div class="g-cell${m.over[k] && r === 3 ? ' over' : ''}" style="width:${w}px" role="cell">${esc(fn(k))}</div>`; return out; };
  const table = rowsData.map(([name, fn], r) => `<div class="g-row${r === 3 ? ' overrow' : ''}" role="row"><div class="g-label" style="width:${AXIS}px" role="rowheader">${esc(name)}</div>${cells(fn, r)}</div>`).join('');
  return {
    width: AXIS + g.width,
    html: `<div class="graph-plot" style="height:${g.height}px"><svg class="graph-axis" width="${AXIS}" height="${g.height}" aria-hidden="true">${axis}</svg><svg class="graph-svg" width="${g.width}" height="${g.height}" viewBox="0 0 ${g.width} ${g.height}" role="img" aria-label="${esc(`${GRAPH_SHOW[what]} of ${res.name} over time`)}">${g.svg}</svg></div><div class="graph-table" role="table" aria-label="The numbers behind the graph">${table}</div>`,
  };
}

export function graphView() {
  let el, listEl, mainEl, scrollEl, tip, m = null, res = null;
  const show = () => (GRAPH_SHOW[app.prefs.graphShow] ? app.prefs.graphShow : 'units');
  const workers = () => app.doc.resources.filter((r) => r.type === 'work');

  function current() {
    const c = app.ctx(), all = workers();
    let r = all.find((x) => x.id === app.prefs.graphResource);
    if (!r && app.resSel.active) r = all.find((x) => x.id === app.resSel.active);
    if (!r) r = all.find((x) => c.fig.resources.get(x.id).overallocated) || all[0] || null;
    return r;
  }
  function choose(id) {
    app.prefs.graphResource = id; app.savePrefs();
    app.resSel.rows = new Set([id]); app.resSel.active = id;
    draw(true);
    app.status();
  }

  function draw(reset = false) {
    const c = app.ctx(), all = workers();
    res = current();
    listEl.replaceChildren(h('div', { class: 'label' }, 'People and crews'), ...all.map((r) => {
      const over = c.fig.resources.get(r.id).overallocated;
      const b = h('button', { type: 'button', class: `gres${res && r.id === res.id ? ' on' : ''}`, 'data-res': r.id, 'aria-pressed': String(!!res && r.id === res.id), title: over ? `${r.name} is asked for more than there is` : r.name },
        h('span', { class: 'txt' }, r.name), over ? h('span', { class: 'badge' }, 'Over') : null);
      b.addEventListener('click', () => choose(r.id));
      return b;
    }));
    if (!res) {
      mainEl.replaceChildren(h('div', { class: 'graph-none' }, all.length ? '' : 'There are no people or crews yet. Add them in the Resource sheet, then assign them to tasks.'));
      m = null;
      return;
    }
    const scale = usageScale(), w = COL[scale], what = show();
    const keep = scrollEl && !reset ? scrollEl.scrollLeft : null;
    m = graphModel(c, res, scale);
    const g = drawGraph(m, what, w, { scale });
    const f = c.fig.resources.get(res.id);
    const overCount = m.over.filter(Boolean).length;
    const pick = h('select', { id: 'graphShow', 'aria-label': 'What the bars show' }, Object.entries(GRAPH_SHOW).map(([value, label]) => h('option', { value }, label)));
    pick.value = what;
    pick.addEventListener('change', () => { app.prefs.graphShow = pick.value; app.savePrefs(); draw(); });
    const limitName = graphLimitName(res, what);
    const canvas = h('div', { class: 'graph-canvas', style: { width: `${AXIS + g.width}px` } });
    canvas.innerHTML = graphMarkup(res, m, what, scale).html;
    scrollEl = h('div', { class: 'graph-scroll', tabIndex: 0 }, canvas);
    mainEl.replaceChildren(
      h('div', { class: 'graph-top' },
        h('div', { class: 'graph-title' }, h('h2', {}, res.name), h('p', {}, `${hoursText(f.work) || '0h'} of work  ·  ${c.money(f.cost)}  ·  ${overCount ? `over in ${overCount} ${SCALES[scale].toLowerCase().replace(/s$/, overCount === 1 ? '' : 's')}` : 'never asked for more than there is'}`)),
        h('label', { class: 'graph-pick' }, h('span', {}, 'Show'), pick)),
      h('div', { class: 'graph-legend' },
        h('span', { class: 'key' }, h('i', { class: 'sw within' }), 'Within reach'),
        h('span', { class: 'key' }, h('i', { class: 'sw overkey' }), 'Over what there is'),
        h('span', { class: 'key' }, h('i', { class: 'sw line' }), limitName)),
      scrollEl);
    const svg = canvas.querySelector('.graph-svg');
    svg.addEventListener('mousemove', (e) => {
      const box = svg.getBoundingClientRect(), k = Math.floor((e.clientX - box.left) / w);
      if (k < 0 || k >= m.list.length) { tip.hidden = true; return; }
      const b = m.list[k];
      tip.innerHTML = `<b>${esc(c.date(b.start))} to ${esc(c.date(b.end - 1))}</b><div>Peak ${esc(pct(m.peak[k]))} of ${esc(pct(m.max))}</div><div>Work ${esc(hoursText(m.work[k]) || '0h')}, available ${esc(hoursText(m.capacity[k]) || '0h')}</div>${m.over[k] ? '<div>Asked for more than there is</div>' : ''}`;
      tip.hidden = false;
      const tw = tip.offsetWidth;
      tip.style.left = `${Math.min(window.innerWidth - tw - 8, e.clientX + 14)}px`;
      tip.style.top = `${e.clientY + 16}px`;
    });
    svg.addEventListener('mouseleave', () => { tip.hidden = true; });
    if (keep != null) scrollEl.scrollLeft = keep;
    else api.gotoDate(Math.max(c.sched.start, Math.min(app.now, c.sched.finish)), true);
  }

  const api = {
    mount(host) {
      listEl = h('div', { class: 'graph-list' });
      mainEl = h('div', { class: 'graph-main' });
      el = h('div', { class: 'graph' }, listEl, mainEl);
      tip = h('div', { class: 'ix-tip gantt-tip', hidden: true });
      document.body.append(tip);
      host.append(el);
      draw(true);
    },
    update() { draw(); },
    destroy() { tip.remove(); el.remove(); },
    focus() { if (scrollEl) scrollEl.focus({ preventScroll: true }); },
    zoom(by) {
      const w = COL[usageScale()];
      const at = m && m.list.length && scrollEl ? m.list[Math.min(m.list.length - 1, Math.floor(scrollEl.scrollLeft / w))].start : null;
      if (!stepUsageScale(by)) return;
      draw(true);
      if (at != null) api.gotoDate(at, true);
      app.status();
    },
    gotoDate(moment, atLeft = false) {
      if (!m || !scrollEl) return;
      const w = COL[usageScale()];
      let k = m.list.findIndex((b) => moment < b.end);
      if (k < 0) k = m.list.length - 1;
      scrollEl.scrollLeft = Math.max(0, (atLeft ? k : k - 1) * w);
    },
    gotoToday() { api.gotoDate(app.now); },
    zoomLabel: () => SCALES[usageScale()],
    model: () => m,
    resource: () => res,
  };
  return api;
}
