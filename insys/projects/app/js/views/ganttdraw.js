// Draws the bars of a Gantt chart as SVG. It only makes text, so the same drawing serves the
// screen (the part in view) and the printed pages (one slice of time and rows per page).
import { parseMoment } from '../core/time.js';
import { timeOff, tier } from '../timescale.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const n1 = (v) => Math.round(v * 10) / 10;

/** Where a task's bar sits in its row, and how tall it is. With a baseline shown the bar moves up to make room. */
export function barBox(rowH, withBaseline) {
  const h = withBaseline ? Math.round(rowH * 0.36) : Math.round(rowH * 0.46);
  const top = withBaseline ? Math.round(rowH * 0.16) : Math.round((rowH - h) / 2);
  return { top, h, mid: top + h / 2, baseTop: top + h + 2, baseH: Math.max(3, Math.round(rowH * 0.2)) };
}

/** True when the task is drawn as a diamond. */
export const isMilestone = (c, i) => !c.o.summary[i] && (c.doc.tasks[i].milestone || c.doc.tasks[i].duration === 0);

/**
 * @param {object} p
 *   c         what app.ctx() gives: doc, sched, fig, o
 *   rows      rows of doc.tasks in the order shown
 *   first, last   the rows of `rows` to draw
 *   scale     from makeScale
 *   zoom      the entry of ZOOMS in use
 *   x0, width the slice of the time axis to draw, in pixels of the scale
 *   y0, height  the slice of the rows to draw, in pixels from the top of the first row
 *   rowH
 *   opts      { critical, baseline: number|null, slack, links, status, today, grid: 'top'|'bottom' }
 *   label(i)  text to put after a task's bar
 *   selected  Set of task ids to mark
 * @returns {string} what goes inside the <svg>
 */
export function drawGantt(p) {
  const { c, rows, scale, zoom, x0, width, y0, height, rowH, opts } = p;
  const first = Math.max(0, p.first), last = Math.min(rows.length - 1, p.last);
  const X = (t) => n1(scale.x(t) - x0), Y = (k) => k * rowH - y0;
  const withBase = opts.baseline != null;
  const box = barBox(rowH, withBase);
  const from = scale.t(x0), to = scale.t(x0 + width);
  const out = [];

  // time off, the lines between stretches of time, and the rows
  for (const [a, b] of timeOff(c.sched.calendar, from, to, zoom)) out.push(`<rect class="gnon" x="${X(a)}" y="0" width="${n1(X(b) - X(a))}" height="${height}"/>`);
  for (const cell of tier(zoom.top === 'none' ? zoom.bottom : zoom.top, from, to, c.S.weekStart)) out.push(`<path class="ggrid" d="M${X(cell.start)} 0V${height}"/>`);
  for (let k = first; k <= last; k++) {
    if (p.selected && p.selected.has(c.doc.tasks[rows[k]].id)) out.push(`<rect class="gselrow" x="0" y="${Y(k)}" width="${width}" height="${rowH}"/>`);
    out.push(`<path class="gline" d="M0 ${Y(k) + rowH - 0.5}H${width}"/>`);
  }

  // links, under the bars
  if (opts.links !== false) {
    const place = new Map();
    rows.forEach((i, k) => place.set(i, k));
    for (const l of c.doc.links) {
      const a = c.rowOf.get(l.from), b = c.rowOf.get(l.to);
      const ka = place.get(a), kb = place.get(b);
      if (ka == null || kb == null) continue;
      if ((ka < first - 1 && kb < first - 1) || (ka > last + 1 && kb > last + 1)) continue;
      const ra = c.sched.rows[a], rb = c.sched.rows[b];
      const pad = (i) => (isMilestone(c, i) ? box.h / 2 : 0);
      const aS = X(isMilestone(c, a) ? ra.finish : ra.start) - pad(a), aF = X(ra.finish) + pad(a), bS = X(isMilestone(c, b) ? rb.finish : rb.start) - pad(b), bF = X(rb.finish) + pad(b);
      if (Math.max(aS, aF, bS, bF) < -40 || Math.min(aS, aF, bS, bF) > width + 40) continue;
      const y1 = Y(ka) + box.mid, y2 = Y(kb) + box.mid, down = kb > ka, gap = y1 + (down ? rowH / 2 : -rowH / 2);
      let d, tip, dir;
      if (l.type === 'FS') {
        if (bS + 5 >= aF + 3 && ka !== kb) { const yEnd = Y(kb) + (down ? box.top : box.top + box.h); d = `M${aF} ${y1}H${bS + 5}V${yEnd}`; tip = [bS + 5, yEnd]; dir = down ? 'd' : 'u'; }
        else { d = `M${aF} ${y1}h8V${gap}H${bS - 9}V${y2}H${bS}`; tip = [bS, y2]; dir = 'r'; }
      } else if (l.type === 'SS') { d = `M${aS} ${y1}H${Math.min(aS, bS) - 9}V${y2}H${bS}`; tip = [bS, y2]; dir = 'r'; }
      else if (l.type === 'FF') { d = `M${aF} ${y1}H${Math.max(aF, bF) + 9}V${y2}H${bF}`; tip = [bF, y2]; dir = 'l'; }
      else { d = `M${aS} ${y1}h-9V${gap}H${bF + 9}V${y2}H${bF}`; tip = [bF, y2]; dir = 'l'; }
      const [tx, ty] = tip;
      const head = dir === 'd' ? `M${tx} ${ty}l-3.5 -6h7z` : dir === 'u' ? `M${tx} ${ty}l-3.5 6h7z` : dir === 'r' ? `M${tx} ${ty}l-6 -3.5v7z` : `M${tx} ${ty}l6 -3.5v7z`;
      const crit = opts.critical && ra.critical && rb.critical;
      out.push(`<g class="glink${crit ? ' crit' : ''}" data-link="${esc(l.id)}"><path class="hit" d="${d}"/><path class="line" d="${d}"/><path class="head" d="${head}"/></g>`);
    }
  }

  // the bars
  for (let k = first; k <= last; k++) {
    const i = rows[k], t = c.doc.tasks[i], r = c.sched.rows[i], y = Y(k);
    const crit = opts.critical && r.critical && r.actualFinish == null;
    const b = withBase && t.baselines ? t.baselines[opts.baseline] : null;
    const parts = [];
    let endX = X(r.finish);
    if (b) {
      const bs = parseMoment(b.start), bf = parseMoment(b.finish);
      if (bf > bs && !isMilestone(c, i)) parts.push(`<rect class="gbase" x="${X(bs)}" y="${y + box.baseTop}" width="${Math.max(2, n1(X(bf) - X(bs)))}" height="${box.baseH}" rx="1.5"/>`);
      else { const s = box.baseH + 1; parts.push(`<path class="gbase mile" d="M${X(bf)} ${y + box.baseTop - 1}l${s / 1.4} ${s / 1.4}l${-s / 1.4} ${s / 1.4}l${-s / 1.4} ${-s / 1.4}z"/>`); }
    }
    if (c.o.summary[i]) {
      const x1 = X(r.start), x2 = Math.max(X(r.finish), x1 + 2), top = y + box.top + 1, th = Math.max(4, Math.round(box.h * 0.45));
      parts.push(`<path class="gsum${crit ? ' crit' : ''}" d="M${x1} ${top}H${x2}V${top + th + 5}l-5 -5H${x1 + 5}l-5 5z"/>`);
    } else if (isMilestone(c, i)) {
      const cx = X(r.finish), cy = y + box.mid, s = box.h / 2 + 1;
      parts.push(`<path class="gmile${crit ? ' crit' : ''}${r.actualFinish != null ? ' done' : ''}" d="M${cx} ${cy - s}l${s} ${s}l${-s} ${s}l${-s} ${-s}z"/>`);
      endX = cx + s;
    } else {
      const cls = `gbar${crit ? ' crit' : ''}${t.manual ? ' manual' : ''}`;
      r.parts.forEach(([s, e], n) => {
        const x1 = X(s), w = Math.max(2, n1(X(e) - x1));
        parts.push(`<rect class="${cls}" x="${x1}" y="${y + box.top}" width="${w}" height="${box.h}" rx="3"/>`);
        if (n > 0) parts.push(`<path class="gsplit" d="M${X(r.parts[n - 1][1])} ${y + box.mid}H${x1}"/>`);
      });
      if (r.actualStart != null && r.stop != null && r.stop > r.start) {
        const x1 = X(r.start), w = Math.max(1, n1(X(Math.min(r.stop, r.finish)) - x1)), inset = Math.max(2, Math.round(box.h * 0.28));
        parts.push(`<rect class="gprog" x="${x1}" y="${y + box.top + inset}" width="${w}" height="${box.h - inset * 2}"/>`);
      }
      if (opts.slack && r.actualFinish == null && r.totalSlack > 0 && r.lf > r.finish) parts.push(`<path class="gslack" d="M${X(r.finish)} ${y + box.mid}H${X(r.lf)}v-3v6"/>`);
      if (r.actualFinish == null) parts.push(`<rect class="ghandle" data-handle="end" x="${n1(X(r.finish) - 5)}" y="${y + box.top}" width="8" height="${box.h}"/>`);
    }
    if (t.deadline) {
      const dx = X(parseMoment(t.deadline)), top = y + box.top - 1;
      parts.push(`<path class="gdead${r.finish > parseMoment(t.deadline) ? ' missed' : ''}" d="M${dx - 4} ${top}h8l-4 6z"/>`);
      if (dx > endX) endX = dx + 4;
    }
    const text = p.label ? p.label(i) : '';
    if (text) parts.push(`<text class="glabel" x="${n1(endX + 7)}" y="${y + box.mid + 4}">${esc(text)}</text>`);
    out.push(`<g class="gtask" data-task="${esc(t.id)}" data-k="${k}">${parts.join('')}</g>`);
  }

  // today and the status date, over everything
  if (opts.today != null && opts.today >= from && opts.today <= to) out.push(`<path class="gtoday" d="M${X(opts.today)} 0V${height}"/>`);
  if (opts.status != null && opts.status >= from && opts.status <= to) out.push(`<path class="gstatus" d="M${X(opts.status)} 0V${height}"/>`);
  return out.join('');
}

/** The two rows of labels over the chart, as HTML. `x0` and `width` are the slice in view. */
export function drawTimeHead({ scale, zoom, x0, width, weekStart, rowH = 22 }) {
  const from = scale.t(x0), to = scale.t(x0 + width);
  const row = (kind, top) => tier(kind, from, to, weekStart).map((cell) => {
    let left = scale.x(cell.start) - x0, w = scale.x(cell.end) - scale.x(cell.start), label = cell.label;
    // A cell that starts off the left edge is drawn from the edge, so its label says where you are; when
    // too little of it is left for the label, the label is left out rather than shown with its start cut off.
    if (left < 0) { w += left; left = 0; if (w < label.length * 7 + 12) label = ''; }
    return `<div class="th${top ? ' top' : ''}" style="left:${n1(left)}px;width:${n1(w)}px;height:${rowH}px;">${esc(label)}</div>`;
  }).join('');
  return `<div class="th-row" style="height:${rowH}px">${row(zoom.top, true)}</div><div class="th-row" style="height:${rowH}px">${row(zoom.bottom, false)}</div>`;
}
