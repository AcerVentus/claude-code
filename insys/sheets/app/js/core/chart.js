// Charts as data: which cells feed a chart, and the numbers to draw.
import { RefVal, FArr, FErr } from './values.js';
import { sheetRangeName } from './refs.js';
import { formatValue } from './numfmt.js';

/**
 * Series colours, in the order they are handed out. The order is fixed: neighbours stay apart for the common
 * colour-vision differences (checked with a palette validator, in light and in dark). Files are written with the
 * light set; the window swaps in the dark set, slot for slot, on a dark background.
 */
export const PALETTE = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const PALETTE_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
export const CHART_TYPES = [
  { id: 'column', label: 'Column' }, { id: 'bar', label: 'Bar' }, { id: 'line', label: 'Line' }, { id: 'area', label: 'Area' },
  { id: 'pie', label: 'Pie' }, { id: 'doughnut', label: 'Doughnut' }, { id: 'scatter', label: 'Scatter' },
];

const isNumeric = (v) => typeof v === 'number';
/**
 * Work out the series for a chart from one block of cells, the way people usually lay data out:
 * headings in the first row, labels in the first column.
 */
export function seriesFromRange(wb, sheet, g, type = 'column') {
  const rows = g.r2 - g.r1 + 1, cols = g.c2 - g.c1 + 1;
  const val = (r, c) => wb.valueAt(sheet, r, c);
  const ref = (r1, c1, r2, c2) => sheetRangeName(sheet.name, { r1, c1, r2, c2 }, true);
  if (rows === 1 && cols === 1) return [{ name: null, nameRef: null, cats: null, vals: ref(g.r1, g.c1, g.r1, g.c1) }];
  // is the first row a row of headings, the first column a column of labels?
  let header = rows > 1, labels = cols > 1;
  if (header) { let texts = 0, nums = 0; for (let c = g.c1 + (cols > 1 ? 1 : 0); c <= g.c2; c++) { const v = val(g.r1, c); if (isNumeric(v)) nums++; else if (v !== null) texts++; } header = texts > 0 && nums === 0; }
  if (labels) { let nums = 0, other = 0; for (let r = g.r1 + (header ? 1 : 0); r <= g.r2; r++) { const v = val(r, g.c1); if (isNumeric(v)) nums++; else if (v !== null) other++; } labels = other > 0 || (type === 'scatter' && nums > 0) || (nums > 0 && cols > 1 && isDateColumn(wb, sheet, g, header)); }
  const r0 = g.r1 + (header ? 1 : 0), c0 = g.c1 + (labels ? 1 : 0);
  if (r0 > g.r2 || c0 > g.c2) return [{ name: null, nameRef: null, cats: null, vals: ref(g.r1, g.c1, g.r2, g.c2) }];
  const out = [];
  if (type === 'scatter' || g.r2 - r0 + 1 >= g.c2 - c0 + 1 || !labels) {
    for (let c = c0; c <= g.c2; c++) out.push({ name: null, nameRef: header ? ref(g.r1, c, g.r1, c) : null, cats: labels ? ref(r0, g.c1, g.r2, g.c1) : null, vals: ref(r0, c, g.r2, c) });
  } else {
    for (let r = r0; r <= g.r2; r++) out.push({ name: null, nameRef: labels ? ref(r, g.c1, r, g.c1) : null, cats: header ? ref(g.r1, c0, g.r1, g.c2) : null, vals: ref(r, c0, r, g.c2) });
  }
  return out;
}
function isDateColumn(wb, sheet, g, header) {
  const st = sheet.styleAt(g.r1 + (header ? 1 : 0), g.c1);
  return !!(st.fmt && /[ymd]/i.test(st.fmt) && !/[0#]/.test(st.fmt));
}

function listOf(wb, sheet, src, asText) {
  if (!src) return [];
  const v = wb.evalText(src, sheet);
  if (v instanceof RefVal) {
    const b = wb.bounds(v.sheet);
    const r2 = Math.min(v.r2, Math.max(b.rows - 1, v.r1)), c2 = Math.min(v.c2, Math.max(b.cols - 1, v.c1));
    const out = [];
    for (let r = v.r1; r <= r2; r++) for (let c = v.c1; c <= c2; c++) {
      const x = wb.valueAt(v.sheet, r, c);
      if (v.sheet.hiddenRows.has(r) || v.sheet.hiddenCols.has(c)) out.push(undefined); // hidden cells are left out of the chart
      else if (asText) out.push(x === null ? '' : formatValue(x, v.sheet.styleAt(r, c).fmt).text);
      else out.push(typeof x === 'number' ? x : null);
    }
    return out;
  }
  const data = v instanceof FArr ? v.data : [v];
  return data.map((x) => (asText ? (x === null || x instanceof FErr ? '' : formatValue(x, 'General').text) : typeof x === 'number' ? x : null));
}
/** The number format of the first value cell of a series, used for axis labels. */
function formatOf(wb, sheet, src) {
  const v = wb.evalText(src, sheet);
  return v instanceof RefVal ? v.sheet.styleAt(v.r1, v.c1).fmt || 'General' : 'General';
}
/**
 * The numbers a chart shows right now:
 * { categories: [text], series: [{ name, values: [number|null], xs?: [number|null], color, type }], fmt }
 */
export function chartData(wb, sheet, chart) {
  const series = chart.series.map((s, i) => {
    let name = s.name;
    if (s.nameRef) { const v = wb.evalText(s.nameRef, sheet); const x = v instanceof RefVal ? wb.valueAt(v.sheet, v.r1, v.c1) : v instanceof FArr ? v.data[0] : v; if (x !== null && !(x instanceof FErr)) name = v instanceof RefVal ? formatValue(x, v.sheet.styleAt(v.r1, v.c1).fmt).text : String(x); }
    const values = listOf(wb, sheet, s.vals, false);
    const out = { name: name || `Series ${i + 1}`, values, color: s.color || PALETTE[i % PALETTE.length], type: s.type || null };
    if (chart.type === 'scatter') out.xs = s.cats ? listOf(wb, sheet, s.cats, false) : values.map((_, k) => k + 1);
    return out;
  });
  const first = chart.series.find((s) => s.cats);
  let categories = first && chart.type !== 'scatter' ? listOf(wb, sheet, first.cats, true) : [];
  const n = Math.max(0, ...series.map((s) => s.values.length));
  if (categories.length < n) categories = categories.concat(Array.from({ length: n - categories.length }, (_, i) => String(categories.length + i + 1)));
  // drop the positions that sit in hidden rows or columns (for example rows a filter has hidden)
  const hidden = new Set();
  for (let i = 0; i < n; i++) if (categories[i] === undefined || series.some((s) => i < s.values.length && s.values[i] === undefined)) hidden.add(i);
  if (hidden.size) {
    categories = categories.filter((_, i) => !hidden.has(i));
    for (const s of series) { if (s.xs) s.xs = s.xs.filter((_, i) => !hidden.has(i)); s.values = s.values.filter((_, i) => !hidden.has(i)); }
  }
  for (const s of series) { s.values = s.values.map((v) => (v === undefined ? null : v)); if (s.xs) s.xs = s.xs.map((v) => (v === undefined ? null : v)); }
  return { categories, series, fmt: chart.series.length ? formatOf(wb, sheet, chart.series[0].vals) : 'General' };
}

let nextId = 1;
/** A new chart for a block of cells, placed next to it. */
export function newChart(wb, sheet, g, type = 'column') {
  return {
    id: `chart${Date.now().toString(36)}${nextId++}`, type, stacked: false, title: '', legend: 'right', xTitle: '', yTitle: '',
    r: g.r1, c: g.c2 + 2, dx: 0, dy: 0, w: 480, h: 300, source: sheetRangeName(sheet.name, g, true),
    series: seriesFromRange(wb, sheet, g, type),
  };
}

/** Round axis limits and tick marks for values between lo and hi. */
export function niceScale(lo, hi, maxTicks = 6, includeZero = true) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
  if (includeZero) { if (lo > 0) lo = 0; if (hi < 0) hi = 0; }
  if (lo === hi) { if (lo === 0) hi = 1; else if (lo > 0) lo = 0; else hi = 0; }
  const raw = (hi - lo) / Math.max(1, maxTicks - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const min = Math.floor(lo / step + 1e-9) * step, max = Math.ceil(hi / step - 1e-9) * step;
  const ticks = [];
  for (let v = min; v <= max + step * 1e-6; v += step) ticks.push(Number(v.toPrecision(12)));
  return { min, max: ticks[ticks.length - 1], step, ticks };
}
