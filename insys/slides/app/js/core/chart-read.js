// Reads enough of a chart in a PowerPoint file to draw it. Slides 1.0 cannot edit charts: the
// chart itself stays in the file untouched, and this is only for showing it on the slide.
import { kids, kid, path, attr, intAttr, textOf, descendants } from './xml.js';
import { readColor } from './dml-read.js';

const TYPES = {
  'c:barChart': 'bar', 'c:bar3DChart': 'bar', 'c:lineChart': 'line', 'c:line3DChart': 'line', 'c:pieChart': 'pie', 'c:pie3DChart': 'pie', 'c:ofPieChart': 'pie',
  'c:doughnutChart': 'doughnut', 'c:areaChart': 'area', 'c:area3DChart': 'area', 'c:scatterChart': 'scatter', 'c:bubbleChart': 'scatter', 'c:radarChart': 'radar', 'c:stockChart': 'line',
};
const val = (el, name, dflt = null) => { const c = kid(el, name); return c ? attr(c, 'val', dflt) : dflt; };
/** The cached values of a reference (<c:cat>, <c:val>, <c:tx>...) as a list, by point index. */
function cache(el) {
  if (!el) return [];
  const lit = kid(el, 'c:v');
  if (lit) return [textOf(lit)];
  const c = descendants(el, 'c:strCache')[0] || descendants(el, 'c:numCache')[0] || descendants(el, 'c:strLit')[0] || descendants(el, 'c:numLit')[0];
  if (!c) {
    const multi = descendants(el, 'c:multiLvlStrCache')[0];
    const lvl = multi ? kids(multi, 'c:lvl')[0] : null;
    if (!lvl) return [];
    const out = [];
    for (const pt of kids(lvl, 'c:pt')) out[intAttr(pt, 'idx', out.length)] = textOf(kid(pt, 'c:v'));
    return Array.from(out, (v) => v ?? '');
  }
  const n = intAttr(kid(c, 'c:ptCount'), 'val', 0);
  const out = new Array(n).fill(null);
  for (const pt of kids(c, 'c:pt')) out[intAttr(pt, 'idx', out.length)] = textOf(kid(pt, 'c:v'));
  return Array.from(out, (v) => v ?? null);
}
const nums = (list) => list.map((v) => { if (v === null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; });
const fillOf = (spPr) => (spPr ? readColor(kid(spPr, 'a:solidFill')) : null);
const lineOf = (spPr) => (spPr ? readColor(kid(kid(spPr, 'a:ln'), 'a:solidFill')) : null);
function richText(el) {
  const rich = el ? descendants(el, 'c:rich')[0] : null;
  if (rich) return kids(rich, 'a:p').map((p) => descendants(p, 'a:t').map(textOf).join('')).join(' ').trim();
  return el ? cache(kid(el, 'c:tx') || el).filter((s) => s != null).join(' ').trim() : '';
}
/** <c:chartSpace> to { title, legend, plots: [{ type, dir, grouping, hole, series }], axes }. */
export function readChart(root) {
  const chart = kid(root, 'c:chart');
  const out = { title: '', legend: null, plots: [], valAxis: {}, catAxis: {} };
  if (!chart) return out;
  const title = kid(chart, 'c:title');
  if (title && val(chart, 'c:autoTitleDeleted') !== '1') out.title = richText(title);
  const legend = kid(chart, 'c:legend');
  if (legend) out.legend = val(legend, 'c:legendPos', 'r');
  const area = kid(chart, 'c:plotArea');
  for (const el of kids(area)) {
    const type = TYPES[el.name];
    if (!type) {
      if (el.name === 'c:valAx' && !out.valAxis.seen) {
        const sc = kid(el, 'c:scaling');
        out.valAxis = { seen: true, min: val(sc, 'c:min') !== null ? Number(val(sc, 'c:min')) : null, max: val(sc, 'c:max') !== null ? Number(val(sc, 'c:max')) : null, title: richText(kid(el, 'c:title')), hidden: val(el, 'c:delete') === '1', format: attr(kid(el, 'c:numFmt'), 'formatCode', '') };
      } else if ((el.name === 'c:catAx' || el.name === 'c:dateAx') && !out.catAxis.seen) out.catAxis = { seen: true, title: richText(kid(el, 'c:title')), hidden: val(el, 'c:delete') === '1' };
      else if (/Chart$/.test(el.name)) out.plots.push({ type: 'other', series: [] });
      continue;
    }
    const plot = { type, series: [] };
    if (type === 'bar') plot.dir = val(el, 'c:barDir', 'col');
    plot.grouping = val(el, 'c:grouping', type === 'bar' ? 'clustered' : 'standard');
    if (type === 'doughnut') plot.hole = Number(val(el, 'c:holeSize', '50'));
    if (type === 'scatter') plot.style = val(el, 'c:scatterStyle', 'lineMarker');
    if (type === 'radar') plot.style = val(el, 'c:radarStyle', 'standard');
    if (val(el, 'c:varyColors') === '1') plot.vary = true;
    for (const ser of kids(el, 'c:ser')) {
      const spPr = kid(ser, 'c:spPr');
      const s = { name: cache(kid(ser, 'c:tx')).filter((v) => v != null).join(' '), idx: Number(val(ser, 'c:idx', String(plot.series.length))) };
      if (type === 'scatter') { s.xs = nums(cache(kid(ser, 'c:xVal'))); s.vals = nums(cache(kid(ser, 'c:yVal'))); s.cats = []; }
      else { s.cats = cache(kid(ser, 'c:cat')).map((v) => v ?? ''); s.vals = nums(cache(kid(ser, 'c:val'))); }
      const fill = fillOf(spPr), line = lineOf(spPr);
      if (fill) s.fill = fill;
      if (line) s.line = line;
      if (spPr && kid(kid(spPr, 'a:ln'), 'a:noFill')) s.noLine = true;
      for (const dpt of kids(ser, 'c:dPt')) { const c = fillOf(kid(dpt, 'c:spPr')); if (c) (s.points ||= {})[intAttr(kid(dpt, 'c:idx'), 'val', 0)] = c; }
      const marker = path(ser, 'c:marker', 'c:symbol');
      if (marker && attr(marker, 'val') === 'none') s.noMarker = true;
      plot.series.push(s);
    }
    out.plots.push(plot);
  }
  delete out.valAxis.seen; delete out.catAxis.seen;
  return out;
}
