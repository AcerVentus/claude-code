// Draws a chart as SVG. Every chart kind follows the same rules: thin marks with a rounded data end,
// a hairline grid, a legend when there is more than one series, text in the text colours (never in a
// series colour), one value axis, and a tooltip on hover.
import { niceScale, PALETTE, PALETTE_DARK } from './core/chart.js';
import { formatValue } from './core/numfmt.js';

const NS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v);
  for (const kid of kids) if (kid !== null && kid !== undefined) el.append(kid);
  return el;
}
function div(cls, ...kids) { const el = document.createElement('div'); el.className = cls; for (const k of kids) el.append(k); return el; }

const FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const FONT = `11px ${FAMILY}`, TITLE_FONT = `600 13px ${FAMILY}`;
let ctx = null;
function textWidth(text, font = FONT) { ctx ||= document.createElement('canvas').getContext('2d'); ctx.font = font; return ctx.measureText(String(text)).width; }
function clip(text, max, font = FONT) {
  text = String(text);
  if (textWidth(text, font) <= max) return text;
  let s = text;
  while (s.length > 1 && textWidth(`${s}…`, font) > max) s = s.slice(0, -1);
  return `${s}…`;
}
const sum = (list) => list.reduce((a, b) => a + b, 0);

/** The colour of slot i (pie slices and series without a colour of their own). */
export function slotColor(i, dark) { return (dark ? PALETTE_DARK : PALETTE)[i % PALETTE.length]; }

/**
 * Draw `chart` with its current numbers (`data`, from chartData) into `host`.
 * Returns nothing; the host is emptied and filled again on every call.
 */
export function renderChart(host, chart, data, { dark = false, width = chart.w, height = chart.h } = {}) {
  host.textContent = '';
  const W = Math.max(140, Math.round(width)), H = Math.max(100, Math.round(height));
  const isPie = chart.type === 'pie' || chart.type === 'doughnut';
  const root = svg('svg', { class: 'chart', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': chart.title || `${chart.type} chart` });
  const tip = div('chart-tip');
  tip.hidden = true;
  host.append(root, tip);

  const themed = (c) => { const i = PALETTE.indexOf(String(c).toLowerCase()); return dark && i >= 0 ? PALETTE_DARK[i] : c; };
  const kindOf = (s) => (chart.type === 'column' ? (s.type === 'line' ? 'line' : 'bar') : chart.type === 'bar' ? 'bar' : chart.type === 'area' ? 'area' : chart.type === 'scatter' ? 'dot' : 'line');
  const series = data.series.map((s, i) => ({ ...s, color: themed(s.color), kind: kindOf(s), i }));
  const fmt = data.fmt && data.fmt !== 'General' ? data.fmt : 'General';
  const show = (v, f = fmt) => (v === null || v === undefined ? '–' : formatValue(Number(v.toPrecision(12)), f).text);

  const box = { x0: 10, y0: 10, x1: W - 10, y1: H - 10 };
  if (chart.title) { root.append(svg('text', { class: 'title', x: W / 2, y: 22, 'text-anchor': 'middle' }, clip(chart.title, W - 24, TITLE_FONT))); box.y0 = 36; }

  // ---- tooltip ----
  function showTip(e, head, rows) {
    tip.textContent = '';
    if (head) tip.append(div('head', head));
    for (const r of rows) {
      const sw = div('sw'); sw.style.background = r.color;
      const val = document.createElement('b'); val.textContent = r.value;
      tip.append(div('row', sw, div('nm', r.name), val));
    }
    tip.hidden = false;
    const rect = host.getBoundingClientRect();
    let x = e.clientX - rect.left + 14, y = e.clientY - rect.top + 14;
    if (x + tip.offsetWidth > W - 4) x = Math.max(4, e.clientX - rect.left - tip.offsetWidth - 14);
    if (y + tip.offsetHeight > H - 4) y = Math.max(4, e.clientY - rect.top - tip.offsetHeight - 14);
    tip.style.left = `${x}px`; tip.style.top = `${y}px`;
  }
  const hideTip = () => { tip.hidden = true; };

  // ---- legend ----
  const entries = isPie
    ? data.categories.map((name, i) => ({ name: name || String(i + 1), color: slotColor(i, dark), kind: 'bar' }))
    : series.map((s) => ({ name: s.name, color: s.color, kind: s.kind }));
  if (chart.legend && entries.length >= 2) {
    const swatch = (e, x, y) => (e.kind === 'line'
      ? svg('line', { x1: x, x2: x + 12, y1: y, y2: y, stroke: e.color, 'stroke-width': 2, 'stroke-linecap': 'round' })
      : e.kind === 'dot' ? svg('circle', { cx: x + 6, cy: y, r: 4, fill: e.color })
        : svg('rect', { x: x + 1, y: y - 5, width: 10, height: 10, rx: 2, fill: e.color }));
    const g = svg('g', { class: 'legend' });
    if (chart.legend === 'right' || chart.legend === 'left') {
      const maxText = Math.max(40, Math.min(W * 0.3, Math.max(...entries.map((e) => textWidth(e.name)))));
      const lw = maxText + 20, rows = Math.max(1, Math.floor((box.y1 - box.y0) / 18));
      const shown = entries.slice(0, rows);
      const x = chart.legend === 'right' ? box.x1 - lw : box.x0;
      let y = (box.y0 + box.y1) / 2 - (shown.length * 18) / 2 + 9;
      shown.forEach((e, k) => {
        const last = k === shown.length - 1 && entries.length > shown.length;
        g.append(swatch(e, x, y), svg('text', { x: x + 18, y: y + 4 }, last ? `${clip(e.name, maxText - 30)} and ${entries.length - shown.length} more` : clip(e.name, maxText)));
        y += 18;
      });
      if (chart.legend === 'right') box.x1 -= lw + 10; else box.x0 += lw + 10;
    } else {
      const maxText = Math.min(160, (box.x1 - box.x0) / 2);
      const items = entries.map((e) => ({ e, text: clip(e.name, maxText) })).map((it) => ({ ...it, w: textWidth(it.text) + 18 + 14 }));
      const lines = [[]];
      let used = 0;
      for (const it of items) {
        if (used + it.w > box.x1 - box.x0 + 14 && lines[lines.length - 1].length) { if (lines.length === 3) break; lines.push([]); used = 0; }
        lines[lines.length - 1].push(it); used += it.w;
      }
      const hgt = lines.length * 18;
      let y = chart.legend === 'top' ? box.y0 + 8 : box.y1 - hgt + 10;
      for (const line of lines) {
        let x = (box.x0 + box.x1) / 2 - (sum(line.map((it) => it.w)) - 14) / 2;
        for (const it of line) { g.append(swatch(it.e, x, y), svg('text', { x: x + 18, y: y + 4 }, it.text)); x += it.w; }
        y += 18;
      }
      if (chart.legend === 'top') box.y0 += hgt + 6; else box.y1 -= hgt + 6;
    }
    root.append(g);
  }

  const hasNumbers = series.some((s) => s.values.some((v) => v !== null));
  if (!series.length || !hasNumbers || box.x1 - box.x0 < 40 || box.y1 - box.y0 < 30) {
    root.append(svg('text', { class: 'none', x: W / 2, y: H / 2, 'text-anchor': 'middle' }, !series.length || !hasNumbers ? 'No numbers to show' : ''));
    return;
  }

  if (isPie) drawPie(); else if (chart.type === 'scatter') drawScatter(); else drawCategories(chart.type === 'bar');

  // ---- pie and doughnut ----
  function drawPie() {
    const rings = chart.type === 'doughnut' ? series : series.slice(0, 1);
    const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
    const R = Math.max(10, Math.min(box.x1 - box.x0 - 70, box.y1 - box.y0 - 30) / 2);
    const inner = chart.type === 'doughnut' ? R * 0.5 : 0;
    const band = (R - inner) / rings.length;
    const g = svg('g', { class: 'slices' });
    const at = (r, a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
    rings.forEach((s, k) => {
      const vals = s.values.map((v) => (v !== null && v > 0 ? v : 0));
      const total = sum(vals);
      if (!total) return;
      const r1 = R - k * band, r0 = chart.type === 'doughnut' ? r1 - band : 0;
      let a = 0;
      vals.forEach((v, i) => {
        if (!v) return;
        const a0 = a, a1 = a + (v / total) * Math.PI * 2;
        a = a1;
        const big = a1 - a0 > Math.PI ? 1 : 0, full = a1 - a0 >= Math.PI * 2 - 1e-9;
        const e1 = full ? a1 - 1e-4 : a1;
        const [x0, y0] = at(r1, a0), [x1, y1] = at(r1, e1), [x2, y2] = at(r0, e1), [x3, y3] = at(r0, a0);
        const d = r0 > 0
          ? `M${x0},${y0}A${r1},${r1} 0 ${big} 1 ${x1},${y1}L${x2},${y2}A${r0},${r0} 0 ${big} 0 ${x3},${y3}Z`
          : `M${cx},${cy}L${x0},${y0}A${r1},${r1} 0 ${big} 1 ${x1},${y1}Z`;
        const slice = svg('path', { d, fill: slotColor(i, dark), class: 'slice' });
        const name = data.categories[i] || String(i + 1);
        slice.addEventListener('mousemove', (e) => {
          for (const el of g.children) el.classList.toggle('dim', el !== slice);
          showTip(e, rings.length > 1 ? s.name : '', [{ color: slotColor(i, dark), name, value: `${show(v)}  (${formatValue(v / total, '0.0%').text})` }]);
        });
        slice.addEventListener('mouseleave', () => { for (const el of g.children) el.classList.remove('dim'); hideTip(); });
        g.append(slice);
        // a share label outside the slice, for the outer ring and slices wide enough to carry one
        if (k === 0 && (a1 - a0) / (Math.PI * 2) >= 0.05) {
          const mid = (a0 + a1) / 2, [lx, ly] = at(R + 10, mid);
          root.append(svg('text', { class: 'tick', x: lx, y: ly + 4, 'text-anchor': Math.abs(Math.sin(mid)) < 0.25 ? 'middle' : Math.sin(mid) > 0 ? 'start' : 'end' }, formatValue(v / total, '0%').text));
        }
      });
    });
    root.append(g);
  }

  // ---- scatter ----
  function drawScatter() {
    const pts = [];
    for (const s of series) s.values.forEach((y, i) => { const x = s.xs ? s.xs[i] : i + 1; if (y !== null && x !== null && x !== undefined) pts.push({ s, x, y }); });
    if (!pts.length) { root.append(svg('text', { class: 'none', x: W / 2, y: H / 2, 'text-anchor': 'middle' }, 'No numbers to show')); return; }
    const ext = (list) => [Math.min(...list), Math.max(...list)];
    const [xlo, xhi] = ext(pts.map((p) => p.x)), [ylo, yhi] = ext(pts.map((p) => p.y));
    const zero = (lo, hi) => lo >= 0 && lo <= (hi - lo);
    const pb = { ...box };
    if (chart.xTitle) pb.y1 -= 16;
    if (chart.yTitle) pb.x0 += 16;
    pb.y1 -= 20; pb.y0 += 6; pb.x1 -= 10;
    const ys = niceScale(ylo, yhi, Math.max(3, Math.min(7, Math.floor((pb.y1 - pb.y0) / 36))), zero(ylo, yhi));
    pb.x0 += Math.max(...ys.ticks.map((t) => textWidth(show(t)))) + 8;
    const xs = niceScale(xlo, xhi, Math.max(3, Math.min(8, Math.floor((pb.x1 - pb.x0) / 70))), zero(xlo, xhi));
    const px = (v) => pb.x0 + ((v - xs.min) / (xs.max - xs.min)) * (pb.x1 - pb.x0);
    const py = (v) => pb.y1 - ((v - ys.min) / (ys.max - ys.min)) * (pb.y1 - pb.y0);
    const grid = svg('g', { class: 'grid' });
    for (const t of ys.ticks) { grid.append(svg('line', { x1: pb.x0, x2: pb.x1, y1: py(t), y2: py(t), class: t === 0 ? 'zero' : null })); root.append(svg('text', { class: 'tick', x: pb.x0 - 6, y: py(t) + 4, 'text-anchor': 'end' }, show(t))); }
    for (const t of xs.ticks) { grid.append(svg('line', { x1: px(t), x2: px(t), y1: pb.y0, y2: pb.y1, class: t === 0 ? 'zero' : null })); root.append(svg('text', { class: 'tick', x: px(t), y: pb.y1 + 14, 'text-anchor': 'middle' }, show(t, 'General'))); }
    root.prepend(grid);
    axisTitles(pb);
    const g = svg('g', { class: 'dots' });
    for (const p of pts) { p.el = svg('circle', { cx: px(p.x), cy: py(p.y), r: 4, fill: p.s.color, class: 'dot' }); g.append(p.el); }
    root.append(g);
    const over = svg('rect', { x: pb.x0 - 6, y: pb.y0 - 6, width: pb.x1 - pb.x0 + 12, height: pb.y1 - pb.y0 + 12, class: 'hit' });
    let hot = null;
    over.addEventListener('mousemove', (e) => {
      const r = root.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      let best = null, bd = 24 * 24;
      for (const p of pts) { const d = (px(p.x) - mx) ** 2 + (py(p.y) - my) ** 2; if (d < bd) { bd = d; best = p; } }
      if (hot && hot !== best) hot.el.setAttribute('r', 4);
      hot = best;
      if (!best) { hideTip(); return; }
      best.el.setAttribute('r', 6);
      showTip(e, series.length > 1 ? best.s.name : '', [{ color: best.s.color, name: chart.xTitle || 'x', value: show(best.x, 'General') }, { color: best.s.color, name: chart.yTitle || 'y', value: show(best.y) }]);
    });
    over.addEventListener('mouseleave', () => { if (hot) hot.el.setAttribute('r', 4); hot = null; hideTip(); });
    root.append(over);
  }

  function axisTitles(pb) {
    if (chart.xTitle) root.append(svg('text', { class: 'axis-title', x: (pb.x0 + pb.x1) / 2, y: box.y1 - 2, 'text-anchor': 'middle' }, clip(chart.xTitle, pb.x1 - pb.x0)));
    if (chart.yTitle) { const y = (pb.y0 + pb.y1) / 2; root.append(svg('text', { class: 'axis-title', x: box.x0 + 10, y, 'text-anchor': 'middle', transform: `rotate(-90 ${box.x0 + 10} ${y})` }, clip(chart.yTitle, pb.y1 - pb.y0))); }
  }

  // ---- column, bar, line, area and column-with-line charts ----
  function drawCategories(horizontal) {
    const n = data.categories.length;
    const bars = series.filter((s) => s.kind === 'bar'), lines = series.filter((s) => s.kind === 'line'), areas = series.filter((s) => s.kind === 'area');
    const percent = chart.stacked === 'percent' && !lines.length;
    const stacked = !!chart.stacked && (bars.length > 1 || areas.length > 1 || percent);
    const stackSet = stacked ? (bars.length ? bars : areas) : [];
    // where each stacked value starts and ends
    const span = new Map();
    if (stacked) {
      for (let i = 0; i < n; i++) {
        let pos = 0, neg = 0;
        const total = percent ? sum(stackSet.map((s) => Math.abs(s.values[i] || 0))) || 1 : 1;
        for (const s of stackSet) {
          const v = (s.values[i] || 0) / total;
          const from = v >= 0 ? pos : neg, to = from + v;
          if (v >= 0) pos = to; else neg = to;
          if (!span.has(s)) span.set(s, []);
          span.get(s)[i] = s.values[i] === null ? null : [from, to];
        }
      }
    }
    let lo = 0, hi = 0;
    for (const s of series) {
      if (span.has(s)) for (const p of span.get(s)) { if (p) { lo = Math.min(lo, p[0], p[1]); hi = Math.max(hi, p[0], p[1]); } }
      else for (const v of s.values) if (v !== null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
    const valFmt = percent ? '0%' : fmt;
    const pb = { ...box };
    if (chart.xTitle) pb.y1 -= 16;
    if (chart.yTitle) pb.x0 += 16;
    pb.y0 += 6;
    let scale;
    if (horizontal) {
      pb.y1 -= 18; pb.x1 -= 14;
      const labelW = Math.min((box.x1 - box.x0) * 0.3, Math.max(...data.categories.map((c) => textWidth(c)), 10));
      pb.x0 += labelW + 8;
      scale = niceScale(lo, hi, Math.max(3, Math.min(8, Math.floor((pb.x1 - pb.x0) / 64))));
    } else {
      pb.y1 -= 20; pb.x1 -= 4;
      scale = niceScale(lo, hi, Math.max(3, Math.min(7, Math.floor((pb.y1 - pb.y0) / 34))));
      pb.x0 += Math.max(...scale.ticks.map((t) => textWidth(show(t, valFmt)))) + 8;
    }
    const cLen = horizontal ? pb.y1 - pb.y0 : pb.x1 - pb.x0, vLen = horizontal ? pb.x1 - pb.x0 : pb.y1 - pb.y0;
    const band = cLen / Math.max(1, n);
    const cpos = (i) => (horizontal ? pb.y0 : pb.x0) + i * band;
    const vpos = (v) => (horizontal ? pb.x0 + ((v - scale.min) / (scale.max - scale.min)) * vLen : pb.y1 - ((v - scale.min) / (scale.max - scale.min)) * vLen);
    const pt = (c, a) => (horizontal ? `${a},${c}` : `${c},${a}`);

    // grid and value labels
    const grid = svg('g', { class: 'grid' });
    for (const t of scale.ticks) {
      const a = vpos(t);
      grid.append(horizontal ? svg('line', { x1: a, x2: a, y1: pb.y0, y2: pb.y1, class: t === 0 ? 'zero' : null }) : svg('line', { x1: pb.x0, x2: pb.x1, y1: a, y2: a, class: t === 0 ? 'zero' : null }));
      root.append(horizontal ? svg('text', { class: 'tick', x: a, y: pb.y1 + 14, 'text-anchor': 'middle' }, show(t, valFmt)) : svg('text', { class: 'tick', x: pb.x0 - 6, y: a + 4, 'text-anchor': 'end' }, show(t, valFmt)));
    }
    root.append(grid);
    // category labels, thinned out when they would run into each other
    if (horizontal) {
      const every = Math.max(1, Math.ceil(14 / band));
      const maxW = pb.x0 - box.x0 - 8 - (chart.yTitle ? 16 : 0);
      for (let i = 0; i < n; i += every) root.append(svg('text', { class: 'tick', x: pb.x0 - 6, y: cpos(i) + band / 2 + 4, 'text-anchor': 'end' }, clip(data.categories[i], maxW)));
    } else {
      const widest = Math.min(90, Math.max(...data.categories.map((c) => textWidth(c)), 8));
      const every = Math.max(1, Math.ceil((widest + 10) / band));
      for (let i = 0; i < n; i += every) root.append(svg('text', { class: 'tick', x: cpos(i) + band / 2, y: pb.y1 + 14, 'text-anchor': 'middle' }, clip(data.categories[i], Math.max(band * every - 6, 24))));
    }
    axisTitles(pb);

    // hover band or crosshair, under the marks
    const hover = bars.length
      ? svg('rect', { class: 'hoverband', visibility: 'hidden', ...(horizontal ? { x: pb.x0, width: pb.x1 - pb.x0, height: band } : { y: pb.y0, height: pb.y1 - pb.y0, width: band }) })
      : svg('line', { class: 'crosshair', visibility: 'hidden', y1: pb.y0, y2: pb.y1 });
    root.append(hover);

    // bars
    if (bars.length) {
      const g = svg('g', { class: 'bars' });
      const slots = stacked ? 1 : bars.length;
      const thick = Math.max(1, Math.min(24, (band * 0.72 - 2 * (slots - 1)) / slots));
      const groupW = thick * slots + 2 * (slots - 1);
      const zero = vpos(Math.max(scale.min, Math.min(scale.max, 0)));
      for (let i = 0; i < n; i++) {
        const c0 = cpos(i) + (band - groupW) / 2;
        // the outermost stacked piece on each side carries the rounded end
        let lastPos = null, lastNeg = null;
        if (stacked) for (const s of bars) { const v = s.values[i]; if (v > 0) lastPos = s; else if (v < 0) lastNeg = s; }
        bars.forEach((s, k) => {
          const v = s.values[i];
          if (v === null || v === 0) return;
          let a0, a1, round = true;
          if (stacked) {
            const p = span.get(s)[i];
            a0 = vpos(p[0]); a1 = vpos(p[1]);
            round = s === (v > 0 ? lastPos : lastNeg);
            const d = Math.sign(a1 - a0);
            if (!round && Math.abs(a1 - a0) > 3) a1 -= d * 2; // a gap between stacked pieces
          } else { a0 = zero; a1 = vpos(v); }
          const d = Math.sign(a1 - a0) || 1, len = Math.abs(a1 - a0);
          const c = c0 + (stacked ? 0 : k * (thick + 2)), r = round ? Math.min(4, thick / 2, len) : 0;
          const path = r > 0
            ? `M${pt(c, a0)}L${pt(c, a1 - d * r)}Q${pt(c, a1)} ${pt(c + r, a1)}L${pt(c + thick - r, a1)}Q${pt(c + thick, a1)} ${pt(c + thick, a1 - d * r)}L${pt(c + thick, a0)}Z`
            : `M${pt(c, a0)}L${pt(c, a1)}L${pt(c + thick, a1)}L${pt(c + thick, a0)}Z`;
          g.append(svg('path', { d: path, fill: s.color, class: 'bar', 'data-i': i }));
        });
      }
      root.append(g);
    }
    // areas and lines
    const center = (i) => cpos(i) + band / 2;
    const marks = [];
    const drawLine = (s, top, base) => {
      let d = '', open = false;
      const runs = [];
      for (let i = 0; i < n; i++) {
        if (top[i] === null || top[i] === undefined) { open = false; continue; }
        if (!open) runs.push([]);
        runs[runs.length - 1].push(i);
        d += `${open ? 'L' : 'M'}${pt(center(i), vpos(top[i]))}`;
        open = true;
      }
      if (base) for (const run of runs) {
        let a = `M${pt(center(run[0]), vpos(base(run[0])))}`;
        for (const i of run) a += `L${pt(center(i), vpos(top[i]))}`;
        for (let k = run.length - 1; k >= 0; k--) a += `L${pt(center(run[k]), vpos(base(run[k])))}`;
        root.append(svg('path', { d: `${a}Z`, fill: s.color, class: 'area' }));
      }
      root.append(svg('path', { d, stroke: s.color, class: 'line' }));
      const always = n <= 16 || runs.some((r) => r.length === 1);
      for (let i = 0; i < n; i++) {
        if (top[i] === null || top[i] === undefined) continue;
        const dot = svg('circle', { cx: horizontal ? vpos(top[i]) : center(i), cy: horizontal ? center(i) : vpos(top[i]), r: 4, fill: s.color, class: 'dot', visibility: always ? null : 'hidden' });
        marks.push({ i, dot, always });
        root.append(dot);
      }
    };
    areas.forEach((s) => {
      if (stacked) { const p = span.get(s); drawLine(s, p.map((x) => (x ? x[1] : null)), (i) => p[i][0]); }
      else drawLine(s, s.values, () => Math.max(scale.min, Math.min(scale.max, 0)));
    });
    lines.forEach((s) => drawLine(s, s.values, null));

    // hover: everything in one category at once
    const over = svg('rect', { x: pb.x0, y: pb.y0, width: pb.x1 - pb.x0, height: pb.y1 - pb.y0, class: 'hit' });
    let hot = -1;
    const setHot = (i) => {
      if (i === hot) return;
      hot = i;
      for (const m of marks) { if (!m.always) m.dot.setAttribute('visibility', m.i === i ? 'visible' : 'hidden'); m.dot.setAttribute('r', m.i === i ? 5 : 4); }
      if (i < 0) { hover.setAttribute('visibility', 'hidden'); return; }
      hover.setAttribute('visibility', 'visible');
      if (hover.tagName === 'rect') hover.setAttribute(horizontal ? 'y' : 'x', cpos(i));
      else { hover.setAttribute('x1', center(i)); hover.setAttribute('x2', center(i)); }
    };
    over.addEventListener('mousemove', (e) => {
      const r = root.getBoundingClientRect();
      const at = horizontal ? e.clientY - r.top - pb.y0 : e.clientX - r.left - pb.x0;
      const i = Math.max(0, Math.min(n - 1, Math.floor(at / band)));
      setHot(i);
      const total = percent ? sum(stackSet.map((s) => Math.abs(s.values[i] || 0))) : 0;
      showTip(e, data.categories[i], series.map((s) => ({
        color: s.color, name: s.name,
        value: percent && total && s.values[i] !== null ? `${show(s.values[i])}  (${formatValue(Math.abs(s.values[i]) / total, '0%').text})` : show(s.values[i]),
      })));
    });
    over.addEventListener('mouseleave', () => { setHot(-1); hideTip(); });
    root.append(over);
  }
}
