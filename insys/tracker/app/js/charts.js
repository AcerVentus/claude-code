// Small charts drawn with plain elements and SVG: bars, stacked bars, columns and lines.
// Colours come from the stylesheet (--series-*, --cat-*), so light and dark both work.
import { h } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) el.setAttribute(k, v);
  for (const k of kids.flat()) if (k != null) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
export const fmt = (n) => (Math.abs(n) >= 10000 ? `${Math.round(n / 100) / 10}K` : String(Math.round(n * 10) / 10));

// ---- hover notes ----------------------------------------------------------------------
// Anything with data-tip shows a small note beside the pointer. Lines are separated by "\n".
let tipEl = null;
function showTip(text, x, y) {
  if (!tipEl) { tipEl = h('div', { class: 'tip', role: 'tooltip' }); document.body.append(tipEl); }
  tipEl.replaceChildren(...String(text).split('\n').map((line, i) => h(i ? 'div' : 'b', {}, line)));
  tipEl.hidden = false;
  const w = tipEl.offsetWidth, hh = tipEl.offsetHeight;
  tipEl.style.left = `${Math.max(6, Math.min(x + 14, innerWidth - w - 6))}px`;
  tipEl.style.top = `${Math.max(6, y - hh - 10 < 6 ? y + 18 : y - hh - 10)}px`;
}
export const hideTip = () => { if (tipEl) tipEl.hidden = true; };
document.addEventListener('mousemove', (e) => {
  const t = e.target instanceof Element ? e.target.closest('[data-tip]') : null;
  if (t) showTip(t.dataset.tip, e.clientX, e.clientY); else if (!(e.target instanceof Element && e.target.closest('.plot-hit'))) hideTip();
});
document.addEventListener('scroll', hideTip, true);
document.addEventListener('pointerdown', hideTip, true);

export const legend = (items) => h('div', { class: 'legend' }, items.map((i) => h('span', {}, h('i', { style: { background: i.colour } }), i.name)));

/** Horizontal bars, one number each: [{ label, value, colour, tip }]. */
export function hbars(rows, { unit = '' } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return h('div', { class: 'hbars' }, rows.map((r) => h('div', { class: 'hbar', dataset: { tip: r.tip || `${r.label}\n${fmt(r.value)}${unit}` } },
    h('span', { class: 'lab ell' }, r.label), h('span', { class: 'track' }, h('i', { style: { width: `${(r.value / max) * 100}%`, background: r.colour || 'var(--series-1)' } }), h('em', {}, `${fmt(r.value)}${unit}`)))));
}
/** Horizontal stacked bars: rows [{ label, parts: [{ name, value, colour }] }], with one legend above. */
export function hstack(rows, { unit = '' } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.parts.reduce((n, p) => n + p.value, 0)));
  const names = new Map();
  for (const r of rows) for (const p of r.parts) if (!names.has(p.name)) names.set(p.name, p.colour);
  return h('div', {}, legend([...names].map(([name, colour]) => ({ name, colour }))),
    h('div', { class: 'hbars' }, rows.map((r) => {
      const total = r.parts.reduce((n, p) => n + p.value, 0);
      return h('div', { class: 'hbar', dataset: { tip: `${r.label}\n${r.parts.map((p) => `${p.name}: ${fmt(p.value)}${unit}`).join('\n')}` } }, h('span', { class: 'lab ell' }, r.label),
        h('span', { class: 'track' }, h('span', { class: 'stack', style: { width: `${(total / max) * 100}%` } }, r.parts.filter((p) => p.value > 0).map((p) => h('i', { style: { flexGrow: p.value, background: p.colour } }))), h('em', {}, `${fmt(total)}${unit}`)));
    })));
}
/** One bar split into parts, with the names and numbers underneath: [{ name, value, colour }]. */
export function splitBar(parts) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  if (!total) return h('div', { class: 'placeholder' }, 'Nothing to show yet.');
  return h('div', { class: 'split' }, h('div', { class: 'stack big' }, parts.filter((p) => p.value > 0).map((p) => h('i', { style: { flexGrow: p.value, background: p.colour }, dataset: { tip: `${p.name}\n${fmt(p.value)} (${Math.round((p.value / total) * 100)}%)` } }))),
    h('div', { class: 'split-key' }, parts.map((p) => h('span', {}, h('i', { style: { background: p.colour } }), p.name, h('b', {}, fmt(p.value))))));
}

const niceStep = (max, ticks = 4) => { const raw = Math.max(1, max) / ticks; const pow = 10 ** Math.floor(Math.log10(raw)); const f = raw / pow; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow; };

/**
 * A plot that redraws itself to the width it is given. `draw(width)` returns the SVG's children
 * and may return a hover function (index or null) through `opts.hover`.
 */
function plot(height, draw) {
  const box = h('div', { class: 'plot', style: { height: `${height}px` } });
  let last = 0;
  const paint = () => { const w = Math.floor(box.clientWidth); if (!w || w === last) return; last = w; box.replaceChildren(draw(w)); };
  new ResizeObserver(paint).observe(box);
  requestAnimationFrame(paint);
  return box;
}
function axes(w, height, max, labels, m) {
  const step = niceStep(max), top = Math.max(step, Math.ceil(max / step) * step);
  const y = (v) => m.t + (height - m.t - m.b) * (1 - v / top);
  const g = s('g', { class: 'axis' });
  for (let v = 0; v <= top + 1e-9; v += step) g.append(s('line', { x1: m.l, x2: w - m.r, y1: y(v), y2: y(v), class: v === 0 ? 'base' : '' }), s('text', { x: m.l - 6, y: y(v) + 3.5, 'text-anchor': 'end' }, fmt(v)));
  const every = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor((w - m.l - m.r) / 64))));
  return { g, y, top, every };
}

/**
 * Lines over time. `series` is [{ name, colour, values: [number|null], quiet }]; `labels` name the points.
 * A quiet series is a reference line (such as "ideal"): thinner and without an end dot.
 */
export function lines({ labels, series, height = 220, unit = '' }) {
  const m = { l: 38, r: 16, t: 12, b: 24 };
  const body = plot(height, (w) => {
    const max = Math.max(1, ...series.flatMap((x) => x.values.filter((v) => v != null)));
    const { g, y, every } = axes(w, height, max, labels, m);
    const x = (i) => m.l + (labels.length > 1 ? ((w - m.l - m.r) * i) / (labels.length - 1) : (w - m.l - m.r) / 2);
    const svg = s('svg', { width: w, height, viewBox: `0 0 ${w} ${height}`, role: 'img', 'aria-label': series.map((x) => x.name).join(', ') }, g);
    labels.forEach((l, i) => { if (i % every === 0) svg.append(s('text', { class: 'xlab', x: x(i), y: height - 6, 'text-anchor': i === 0 ? 'start' : 'middle' }, l)); });
    for (const sr of series) {
      const pts = sr.values.map((v, i) => (v == null ? null : [x(i), y(v)])).filter(Boolean);
      if (!pts.length) continue;
      svg.append(s('path', { d: pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(''), class: `line${sr.quiet ? ' quiet' : ''}`, stroke: sr.colour }));
      if (!sr.quiet) { const e = pts[pts.length - 1]; svg.append(s('circle', { cx: e[0], cy: e[1], r: 4, fill: sr.colour, class: 'dot' })); }
    }
    const cross = s('line', { class: 'cross', y1: m.t, y2: height - m.b, visibility: 'hidden' });
    const marks = series.map((sr) => s('circle', { r: 4, fill: sr.colour, class: 'dot', visibility: 'hidden' }));
    const hit = s('rect', { class: 'plot-hit', x: m.l, y: m.t, width: Math.max(1, w - m.l - m.r), height: height - m.t - m.b, fill: 'transparent' });
    hit.addEventListener('mousemove', (e) => {
      const r = hit.getBoundingClientRect();
      const i = Math.max(0, Math.min(labels.length - 1, Math.round(((e.clientX - r.left) / Math.max(1, r.width)) * (labels.length - 1))));
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
      series.forEach((sr, k) => { const v = sr.values[i]; marks[k].setAttribute('visibility', v == null ? 'hidden' : 'visible'); if (v != null) { marks[k].setAttribute('cx', x(i)); marks[k].setAttribute('cy', y(v)); } });
      showTip([labels[i], ...series.filter((sr) => sr.values[i] != null).map((sr) => `${sr.name}: ${fmt(sr.values[i])}${unit}`)].join('\n'), e.clientX, e.clientY);
    });
    hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); for (const k of marks) k.setAttribute('visibility', 'hidden'); hideTip(); });
    svg.append(cross, ...marks, hit);
    return svg;
  });
  return h('div', { class: 'chart' }, series.length > 1 ? legend(series) : null, body);
}

/** Columns side by side for each label: `series` is [{ name, colour, values }]. */
export function columns({ labels, series, height = 220, unit = '' }) {
  const m = { l: 38, r: 10, t: 12, b: 24 };
  const body = plot(height, (w) => {
    const max = Math.max(1, ...series.flatMap((x) => x.values));
    const { g, y, every } = axes(w, height, max, labels, m);
    const band = (w - m.l - m.r) / Math.max(1, labels.length);
    const bw = Math.max(3, Math.min(24, (band - 8) / series.length - 2));
    const svg = s('svg', { width: w, height, viewBox: `0 0 ${w} ${height}`, role: 'img', 'aria-label': series.map((x) => x.name).join(', ') }, g);
    const base = y(0);
    labels.forEach((l, i) => {
      const cx = m.l + band * (i + 0.5);
      if (i % every === 0) svg.append(s('text', { class: 'xlab', x: cx, y: height - 6, 'text-anchor': 'middle' }, l));
      const left = cx - (series.length * (bw + 2) - 2) / 2;
      series.forEach((sr, k) => {
        const v = sr.values[i] || 0;
        if (!v) return;
        const x0 = left + k * (bw + 2), top = y(v), r = Math.min(4, bw / 2, base - top);
        svg.append(s('path', { d: `M${x0} ${base}V${top + r}Q${x0} ${top} ${x0 + r} ${top}H${x0 + bw - r}Q${x0 + bw} ${top} ${x0 + bw} ${top + r}V${base}Z`, fill: sr.colour }));
      });
      const hit = s('rect', { class: 'plot-hit band', x: m.l + band * i, y: m.t, width: band, height: height - m.t - m.b, fill: 'transparent' });
      hit.dataset.tip = [l, ...series.map((sr) => `${sr.name}: ${fmt(sr.values[i] || 0)}${unit}`)].join('\n');
      svg.append(hit);
    });
    return svg;
  });
  return h('div', { class: 'chart' }, series.length > 1 ? legend(series) : null, body);
}
