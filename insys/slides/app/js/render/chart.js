// Draws a chart that came with a PowerPoint file, from the numbers the file keeps beside it.
// Slides 1.0 shows charts and keeps them in the file as they are; it does not edit them.
const n = (v) => Math.round(v * 100) / 100;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Round steps for an axis from lo to hi: { lo, hi, step }. */
export function niceScale(lo, hi, want = 5) {
  if (!(hi > lo)) { hi = lo + 1; }
  const raw = (hi - lo) / want;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
  return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step };
}
const fmt = (v, step) => { const d = step >= 1 ? 0 : Math.min(6, Math.ceil(-Math.log10(step))); return Number(v.toFixed(d)).toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d }); };
/**
 * A chart as SVG for a box of w x h pixels.
 *   look.color(c)  a colour of the deck as CSS; look.font the font's name; look.text the text colour
 */
export function chartSvg(chart, w, h, look) {
  const accent = (i) => look.color({ t: 'scheme', v: `accent${(i % 6) + 1}` });
  const fs = Math.max(8, Math.min(16, Math.min(w, h) / 22));
  const text = (x, y, s, anchor = 'middle', size = fs, extra = '') => `<text x="${n(x)}" y="${n(y)}" text-anchor="${anchor}" font-size="${n(size)}" fill="${look.text}"${extra}>${esc(s)}</text>`;
  let out = `<g font-family="${esc(look.font || 'Arimo')}, Arimo, sans-serif">`;
  let top = fs * 0.6, bottom = h - fs * 0.6, left = fs * 0.8, right = w - fs * 0.8;
  if (chart.title) { out += text(w / 2, top + fs * 1.2, chart.title, 'middle', fs * 1.35); top += fs * 2.2; }
  const plots = chart.plots.filter((p) => p.series.length);
  const first = plots[0];
  if (!first) return `${out}<rect x="1" y="1" width="${n(w - 2)}" height="${n(h - 2)}" fill="none" stroke="#b9b9c0" stroke-dasharray="5 4"/>${text(w / 2, h / 2, 'Chart (kept as it is)')}</g>`;
  const pieLike = first.type === 'pie' || first.type === 'doughnut';
  // legend
  const entries = pieLike ? (first.series[0].cats.length ? first.series[0].cats : first.series[0].vals.map((_, i) => `${i + 1}`)).map((name, i) => ({ name, color: first.series[0].points && first.series[0].points[i] ? look.color(first.series[0].points[i]) : accent(i) }))
    : plots.flatMap((p) => p.series.map((s) => ({ name: s.name || `Series ${s.idx + 1}`, color: seriesColor(s, p) })));
  function seriesColor(s, p) { const c = p.type === 'line' || p.type === 'scatter' || p.type === 'radar' ? s.line || s.fill : s.fill || s.line; return c ? look.color(c) : accent(s.idx); }
  if (chart.legend && entries.length) {
    const sw = fs * 0.8;
    if (chart.legend === 'b' || chart.legend === 't') {
      const widths = entries.map((e) => sw + fs * 0.4 + String(e.name).length * fs * 0.55 + fs);
      let x = Math.max(left, (w - widths.reduce((a, b) => a + b, 0)) / 2);
      const y = chart.legend === 'b' ? bottom - fs * 0.3 : top + fs;
      entries.forEach((e, i) => { out += `<rect x="${n(x)}" y="${n(y - sw * 0.85)}" width="${n(sw)}" height="${n(sw)}" fill="${e.color}"/>${text(x + sw + fs * 0.4, y, e.name, 'start')}`; x += widths[i]; });
      if (chart.legend === 'b') bottom -= fs * 1.8; else top += fs * 1.8;
    } else {
      const lw = Math.min(w * 0.3, Math.max(...entries.map((e) => String(e.name).length)) * fs * 0.55 + sw + fs * 1.4);
      const x = chart.legend === 'l' ? left : right - lw + fs * 0.4;
      let y = (top + bottom) / 2 - (entries.length * fs * 1.5) / 2 + fs;
      for (const e of entries) { out += `<rect x="${n(x)}" y="${n(y - sw * 0.85)}" width="${n(sw)}" height="${n(sw)}" fill="${e.color}"/>${text(x + sw + fs * 0.4, y, e.name, 'start')}`; y += fs * 1.5; }
      if (chart.legend === 'l') left += lw; else right -= lw;
    }
  }
  if (pieLike) {
    const s = first.series[0];
    const vals = s.vals.map((v) => Math.max(0, v || 0));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const cx = (left + right) / 2, cy = (top + bottom) / 2, r = Math.max(4, Math.min(right - left, bottom - top) / 2 - 2);
    const hole = first.type === 'doughnut' ? r * ((first.hole || 50) / 100) : 0;
    let a = -Math.PI / 2;
    vals.forEach((v, i) => {
      const b = a + (v / total) * Math.PI * 2;
      if (v > 0) {
        const big = b - a > Math.PI ? 1 : 0;
        const p = (ang, rad) => `${n(cx + rad * Math.cos(ang))} ${n(cy + rad * Math.sin(ang))}`;
        const full = v === total;
        const d = full ? `M${p(a, r)}A${n(r)} ${n(r)} 0 1 1 ${p(a + Math.PI, r)}A${n(r)} ${n(r)} 0 1 1 ${p(a, r)}Z${hole ? `M${p(a, hole)}A${n(hole)} ${n(hole)} 0 1 0 ${p(a + Math.PI, hole)}A${n(hole)} ${n(hole)} 0 1 0 ${p(a, hole)}Z` : ''}`
          : hole ? `M${p(a, r)}A${n(r)} ${n(r)} 0 ${big} 1 ${p(b, r)}L${p(b, hole)}A${n(hole)} ${n(hole)} 0 ${big} 0 ${p(a, hole)}Z` : `M${n(cx)} ${n(cy)}L${p(a, r)}A${n(r)} ${n(r)} 0 ${big} 1 ${p(b, r)}Z`;
        out += `<path d="${d}" fill="${s.points && s.points[i] ? look.color(s.points[i]) : accent(i)}" fill-rule="evenodd" stroke="#fff" stroke-width="1"/>`;
      }
      a = b;
    });
    return `${out}</g>`;
  }
  // charts with axes
  const horizontal = first.type === 'bar' && first.dir === 'bar';
  const cats = (plots.find((p) => p.series.some((s) => s.cats && s.cats.length)) || first).series.find((s) => s.cats && s.cats.length);
  const count = Math.max(1, ...plots.flatMap((p) => p.series.map((s) => s.vals.length)));
  const names = cats ? cats.cats : Array.from({ length: count }, (_, i) => String(i + 1));
  const scatter = first.type === 'scatter';
  const stackedOf = (p) => p.grouping === 'stacked' || p.grouping === 'percentStacked';
  let lo = 0, hi = 0, xlo = Infinity, xhi = -Infinity;
  for (const p of plots) {
    if (stackedOf(p) && (p.type === 'bar' || p.type === 'area')) {
      for (let i = 0; i < count; i++) {
        let pos = 0, neg = 0;
        for (const s of p.series) { const v = s.vals[i] || 0; if (v >= 0) pos += v; else neg += v; }
        if (p.grouping === 'percentStacked') { hi = Math.max(hi, 100); lo = Math.min(lo, neg < 0 ? -100 : 0); } else { hi = Math.max(hi, pos); lo = Math.min(lo, neg); }
      }
    } else for (const s of p.series) for (const v of s.vals) if (v != null) { hi = Math.max(hi, v); lo = Math.min(lo, v); }
    if (p.type === 'scatter') for (const s of p.series) for (const v of s.xs || []) if (v != null) { xlo = Math.min(xlo, v); xhi = Math.max(xhi, v); }
  }
  const ax = chart.valAxis || {};
  const scale = niceScale(ax.min != null ? ax.min : lo, ax.max != null ? ax.max : hi);
  if (ax.min != null) scale.lo = ax.min;
  if (ax.max != null) scale.hi = ax.max;
  const xs = scatter ? niceScale(xlo === Infinity ? 0 : Math.min(0, xlo), xhi === -Infinity ? 1 : xhi) : null;
  const labels = [];
  for (let v = scale.lo; v <= scale.hi + scale.step / 1000; v += scale.step) labels.push(v);
  const labelW = Math.max(...labels.map((v) => fmt(v, scale.step).length)) * fs * 0.58 + fs * 0.5;
  const catW = Math.min(w * 0.3, Math.max(...names.map((s) => String(s).length)) * fs * 0.58 + fs * 0.5);
  if (horizontal) { left += catW; bottom -= fs * 1.6; } else { left += labelW; bottom -= fs * 1.6; }
  if (ax.title) { if (horizontal) bottom -= fs * 1.4; else left += fs * 1.4; }
  const pw = Math.max(10, right - left), ph = Math.max(10, bottom - top - fs * 0.4);
  const y0 = top + fs * 0.4;
  const vy = (v) => y0 + ph - ((v - scale.lo) / (scale.hi - scale.lo || 1)) * ph;
  const vx = (v) => left + ((v - scale.lo) / (scale.hi - scale.lo || 1)) * pw;
  // grid lines and value labels
  for (const v of labels) {
    if (horizontal) { const x = vx(v); out += `<line x1="${n(x)}" y1="${n(y0)}" x2="${n(x)}" y2="${n(y0 + ph)}" stroke="${look.text}" stroke-opacity=".15"/>${text(x, y0 + ph + fs * 1.2, fmt(v, scale.step))}`; }
    else { const y = vy(v); out += `<line x1="${n(left)}" y1="${n(y)}" x2="${n(left + pw)}" y2="${n(y)}" stroke="${look.text}" stroke-opacity=".15"/>${text(left - fs * 0.4, y + fs * 0.35, fmt(v, scale.step), 'end')}`; }
  }
  if (ax.title) out += horizontal ? text(left + pw / 2, h - fs * 0.5, ax.title) : text(fs * 1.2, y0 + ph / 2, ax.title, 'middle', fs, ` transform="rotate(-90 ${n(fs * 1.2)} ${n(y0 + ph / 2)})"`);
  // category labels
  const band = (horizontal ? ph : pw) / count;
  if (!scatter) {
    const every = Math.max(1, Math.ceil((names.length * fs * 2.5) / (horizontal ? ph * 4 : pw)));
    names.forEach((name, i) => {
      if (i % every) return;
      const label = String(name).length > 14 ? `${String(name).slice(0, 13)}…` : String(name);
      out += horizontal ? text(left - fs * 0.4, y0 + ph - band * (i + 0.5) + fs * 0.35, label, 'end') : text(left + band * (i + 0.5), y0 + ph + fs * 1.2, label);
    });
  } else for (let v = xs.lo; v <= xs.hi + xs.step / 1000; v += xs.step) out += text(left + ((v - xs.lo) / (xs.hi - xs.lo || 1)) * pw, y0 + ph + fs * 1.2, fmt(v, xs.step));
  const zero = Math.min(Math.max(0, scale.lo), scale.hi);
  for (const p of plots) {
    const stacked = stackedOf(p), pct = p.grouping === 'percentStacked';
    const totals = pct ? Array.from({ length: count }, (_, i) => p.series.reduce((a, s) => a + Math.abs(s.vals[i] || 0), 0) || 1) : null;
    const val = (s, i) => (pct ? ((s.vals[i] || 0) / totals[i]) * 100 : s.vals[i]);
    if (p.type === 'bar') {
      const k = stacked ? 1 : p.series.length;
      const bw = (band * 0.68) / k;
      const basePos = new Array(count).fill(0), baseNeg = new Array(count).fill(0);
      p.series.forEach((s, si) => {
        const col = seriesColor(s, p);
        for (let i = 0; i < count; i++) {
          const v = val(s, i);
          if (v == null) continue;
          let a = zero, b = v;
          if (stacked) { if (v >= 0) { a = basePos[i]; b = a + v; basePos[i] = b; } else { a = baseNeg[i]; b = a + v; baseNeg[i] = b; } }
          const off = band * 0.16 + (stacked ? 0 : si * bw);
          const fill = s.points && s.points[i] ? look.color(s.points[i]) : col;
          if (horizontal) { const xa = vx(Math.min(a, b)), xb = vx(Math.max(a, b)); out += `<rect x="${n(xa)}" y="${n(y0 + ph - band * (i + 1) + off)}" width="${n(Math.max(0, xb - xa))}" height="${n(bw)}" fill="${fill}"/>`; }
          else { const ya = vy(Math.max(a, b)), yb = vy(Math.min(a, b)); out += `<rect x="${n(left + band * i + off)}" y="${n(ya)}" width="${n(bw)}" height="${n(Math.max(0, yb - ya))}" fill="${fill}"/>`; }
        }
      });
    } else if (p.type === 'line' || p.type === 'area' || p.type === 'radar') {
      const base = new Array(count).fill(0);
      p.series.forEach((s) => {
        const col = seriesColor(s, p);
        const pts = [];
        for (let i = 0; i < count; i++) { let v = val(s, i); if (v == null) continue; if (stacked) { v += base[i]; base[i] = v; } pts.push([left + band * (i + 0.5), vy(v), stacked ? vy(base[i] - (val(s, i) || 0)) : vy(zero)]); }
        if (!pts.length) return;
        if (p.type === 'area') out += `<path d="M${pts.map((q) => `${n(q[0])} ${n(q[1])}`).join('L')}L${pts.slice().reverse().map((q) => `${n(q[0])} ${n(q[2])}`).join('L')}Z" fill="${col}" fill-opacity=".85"/>`;
        else {
          if (!s.noLine) out += `<path d="M${pts.map((q) => `${n(q[0])} ${n(q[1])}`).join('L')}" fill="none" stroke="${col}" stroke-width="${n(Math.max(1.5, fs / 5))}" stroke-linejoin="round" stroke-linecap="round"/>`;
          if (!s.noMarker && pts.length <= 60) out += pts.map((q) => `<circle cx="${n(q[0])}" cy="${n(q[1])}" r="${n(Math.max(2, fs / 4))}" fill="${col}"/>`).join('');
        }
      });
    } else if (p.type === 'scatter') {
      p.series.forEach((s) => {
        const col = seriesColor(s, p);
        const pts = s.vals.map((v, i) => (v == null || (s.xs || [])[i] == null ? null : [left + ((s.xs[i] - xs.lo) / (xs.hi - xs.lo || 1)) * pw, vy(v)])).filter(Boolean);
        if (/line|smooth/i.test(p.style || '') && !/^lineMarker$/.test('') && p.style !== 'marker' && !s.noLine && pts.length > 1) out += `<path d="M${pts.map((q) => `${n(q[0])} ${n(q[1])}`).join('L')}" fill="none" stroke="${col}" stroke-width="${n(Math.max(1.5, fs / 5))}"/>`;
        if (!s.noMarker) out += pts.map((q) => `<circle cx="${n(q[0])}" cy="${n(q[1])}" r="${n(Math.max(2.5, fs / 3.5))}" fill="${col}"/>`).join('');
      });
    }
  }
  // the axes themselves
  out += horizontal ? `<line x1="${n(vx(zero))}" y1="${n(y0)}" x2="${n(vx(zero))}" y2="${n(y0 + ph)}" stroke="${look.text}" stroke-opacity=".6"/>` : `<line x1="${n(left)}" y1="${n(vy(zero))}" x2="${n(left + pw)}" y2="${n(vy(zero))}" stroke="${look.text}" stroke-opacity=".6"/>`;
  return `${out}</g>`;
}
