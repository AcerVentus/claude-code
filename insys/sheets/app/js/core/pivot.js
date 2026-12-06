// Pivot tables: summarise a block of data by the values of some of its columns.
// A pivot table is a definition kept with the sheet. Its result is written into ordinary cells and
// is worked out again when the user asks for a refresh, as in Excel.
import { FErr, RefVal, serialToYmd, MONTHS } from './values.js';
import { formatValue, isDateFormat } from './numfmt.js';
import { MAX_ROWS, MAX_COLS, sheetRangeName } from './refs.js';
import { OpError } from './ops.js';

export const AGGREGATES = [
  ['sum', 'Sum'], ['count', 'Count'], ['average', 'Average'], ['max', 'Max'], ['min', 'Min'], ['product', 'Product'],
  ['countNums', 'Count numbers'], ['distinct', 'Distinct count'], ['stdDev', 'StdDev'], ['stdDevp', 'StdDevp'], ['var', 'Var'], ['varp', 'Varp'],
];
const AGG_LABEL = new Map(AGGREGATES);
export const SHOW_AS = [['', 'No calculation'], ['pctTotal', '% of grand total'], ['pctRow', '% of row total'], ['pctCol', '% of column total']];
export const DATE_GROUPS = [['', 'Each date'], ['years', 'Years'], ['quarters', 'Quarters'], ['months', 'Months']];
const BLANK = '(blank)';

/** The block of cells a pivot table reads, or null when it cannot be found. */
export function pivotSource(wb, sheet, pivot) {
  const v = wb.evalText(String(pivot.source || ''), sheet, 0, 0);
  if (!(v instanceof RefVal)) return null;
  const b = wb.bounds(v.sheet);
  const r2 = Math.min(v.r2, Math.max(v.r1, b.rows - 1)), c2 = Math.min(v.c2, Math.max(v.c1, b.cols - 1));
  return { sheet: v.sheet, r1: v.r1, c1: v.c1, r2, c2 };
}
/** The names of the columns of the source: the texts in its first row. Empty and repeated headings get a name of their own. */
export function pivotFields(wb, sheet, pivot) {
  const src = pivotSource(wb, sheet, pivot);
  if (!src) return [];
  const seen = new Set(), out = [];
  for (let c = src.c1; c <= src.c2; c++) {
    const v = wb.valueAt(src.sheet, src.r1, c);
    let name = v === null || v instanceof FErr ? '' : formatValue(v, src.sheet.styleAt(src.r1, c).fmt).text.trim();
    if (!name) name = `Column ${c - src.c1 + 1}`;
    const base = name;
    for (let i = 2; seen.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

class Acc {
  constructor() { this.n = 0; this.nn = 0; this.sum = 0; this.prod = 1; this.min = Infinity; this.max = -Infinity; this.mean = 0; this.m2 = 0; this.set = null; this.err = null; }
  add(v) {
    if (v === null || v === '') return;
    if (v instanceof FErr) { if (!this.err) this.err = v; return; }
    this.n++;
    (this.set ||= new Set()).add(typeof v === 'string' ? `s${v.toLowerCase()}` : `${typeof v}${v}`);
    if (typeof v !== 'number') return;
    this.nn++;
    this.sum += v; this.prod *= v;
    if (v < this.min) this.min = v;
    if (v > this.max) this.max = v;
    const d = v - this.mean;
    this.mean += d / this.nn;
    this.m2 += d * (v - this.mean);
  }
  /** The result, or null where there is nothing to show. */
  result(agg) {
    if (this.err && agg !== 'count' && agg !== 'countNums' && agg !== 'distinct') return this.err;
    switch (agg) {
      case 'count': return this.n;
      case 'countNums': return this.nn;
      case 'distinct': return this.set ? this.set.size : 0;
      case 'average': return this.nn ? this.sum / this.nn : null;
      case 'max': return this.nn ? this.max : null;
      case 'min': return this.nn ? this.min : null;
      case 'product': return this.nn ? this.prod : null;
      case 'stdDev': return this.nn > 1 ? Math.sqrt(this.m2 / (this.nn - 1)) : null;
      case 'stdDevp': return this.nn ? Math.sqrt(this.m2 / this.nn) : null;
      case 'var': return this.nn > 1 ? this.m2 / (this.nn - 1) : null;
      case 'varp': return this.nn ? this.m2 / this.nn : null;
      default: return this.nn ? Number(this.sum.toPrecision(15)) : this.n ? 0 : null;
    }
  }
}

const SEP = '\u0001';
/** Order for the items of a field: numbers first, then text without regard to case, blanks last. */
function compareKeys(a, b) {
  if (a.blank !== b.blank) return a.blank ? 1 : -1;
  const na = typeof a.sort === 'number', nb = typeof b.sort === 'number';
  if (na && nb) return a.sort - b.sort;
  if (na !== nb) return na ? -1 : 1;
  return String(a.sort).localeCompare(String(b.sort), undefined, { sensitivity: 'base', numeric: true }) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
}

/**
 * Work out a pivot table. Returns { grid, rows, cols, headerRows, labelCols } where grid[r][c] is
 * null or { v, kind, fmt }: kind is 'corner', 'colHead', 'rowHead', 'value', 'total' or 'totalHead'.
 * Throws OpError with a sentence for the user when the definition cannot be used.
 */
export function computePivot(wb, sheet, pivot) {
  const src = pivotSource(wb, sheet, pivot);
  if (!src) throw new OpError('The data for this pivot table cannot be found. Choose its range again.');
  if (src.r2 <= src.r1) throw new OpError('A pivot table needs a row of headings and at least one row of data.');
  const fields = pivotFields(wb, sheet, pivot);
  const colOf = (name) => { const i = fields.findIndex((f) => f.toLowerCase() === String(name).toLowerCase()); if (i < 0) throw new OpError(`The data has no column called "${name}". Refresh the field list.`); return src.c1 + i; };
  const groups = pivot.groups || {};
  const dims = (list) => list.map((name) => {
    const c = colOf(name), group = groups[name] || '';
    return { name, c, group, items: new Map() };
  });
  const rowDims = dims(pivot.rows || []), colDims = dims(pivot.cols || []);
  const values = (pivot.values || []).map((v) => ({ ...v, c: colOf(v.field), agg: AGG_LABEL.has(v.agg) ? v.agg : 'sum' }));
  const filters = (pivot.filters || []).map((f) => ({ c: colOf(f.field), exclude: new Set((f.exclude || []).map((s) => String(s).toLowerCase())), group: '' }));
  /** The item a cell belongs to in a field: { key, label, sort, blank }. */
  const itemOf = (dim, r) => {
    const v = wb.valueAt(src.sheet, r, dim.c);
    if (v === null || v === '') return { key: '', label: BLANK, sort: '', blank: true };
    if (v instanceof FErr) return { key: `e${v.code}`, label: v.code, sort: v.code, blank: false };
    const fmt = src.sheet.styleAt(r, dim.c).fmt;
    if (typeof v === 'number' && dim.group && isDateFormat(fmt || '') && v >= 1) {
      const d = serialToYmd(Math.floor(v));
      if (dim.group === 'years') return { key: `y${d.y}`, label: String(d.y), sort: d.y, blank: false };
      if (dim.group === 'quarters') { const q = Math.floor((d.m - 1) / 3) + 1; return { key: `q${d.y}-${q}`, label: `Q${q} ${d.y}`, sort: d.y * 10 + q, blank: false }; }
      return { key: `m${d.y}-${d.m}`, label: `${MONTHS[d.m - 1].slice(0, 3)} ${d.y}`, sort: d.y * 100 + d.m, blank: false };
    }
    if (typeof v === 'number') return { key: `n${v}`, label: formatValue(v, fmt).text, sort: v, blank: false, value: v, fmt };
    if (typeof v === 'boolean') return { key: `b${v}`, label: v ? 'TRUE' : 'FALSE', sort: v ? 'TRUE' : 'FALSE', blank: false, value: v };
    return { key: `s${v.toLowerCase()}`, label: v, sort: v, blank: false, value: v };
  };
  const intern = (dim, r) => { const it = itemOf(dim, r); let have = dim.items.get(it.key); if (!have) { dim.items.set(it.key, it); have = it; } return have; };

  // one pass over the data: every record adds to its own cell, to the subtotals above it, and to the totals
  const accs = new Map();
  const rowPaths = new Map(), colPaths = new Map();
  const R = rowDims.length, C = colDims.length, V = values.length;
  const accFor = (key) => { let a = accs.get(key); if (!a) { a = values.map(() => new Acc()); accs.set(key, a); } return a; };
  let records = 0;
  for (let r = src.r1 + 1; r <= src.r2; r++) {
    let keep = true, any = false;
    for (let c = src.c1; c <= src.c2 && !any; c++) if (wb.valueAt(src.sheet, r, c) !== null) any = true;
    if (!any) continue;
    for (const f of filters) { const it = itemOf(f, r); if (f.exclude.has(it.label.toLowerCase())) { keep = false; break; } }
    if (!keep) continue;
    records++;
    const rk = rowDims.map((d) => intern(d, r)), ck = colDims.map((d) => intern(d, r));
    const rKeys = [''], cKey = ck.map((k) => k.key).join(SEP);
    for (let i = 0; i < R; i++) rKeys.push(rKeys[i] + (i ? SEP : '') + rk[i].key);
    if (R && !rowPaths.has(rKeys[R])) rowPaths.set(rKeys[R], rk);
    if (C && !colPaths.has(cKey)) colPaths.set(cKey, ck);
    const vals = values.map((v) => wb.valueAt(src.sheet, r, v.c));
    for (let i = 0; i <= R; i++) {
      const a = accFor(`${i}|${rKeys[i]}|${cKey}`);
      for (let k = 0; k < V; k++) a[k].add(vals[k]);
      if (C) { const t = accFor(`${i}|${rKeys[i]}|\u0003`); for (let k = 0; k < V; k++) t[k].add(vals[k]); }
    }
  }
  const sortPaths = (paths) => [...paths.entries()].sort((a, b) => { for (let i = 0; i < a[1].length; i++) { const d = compareKeys(a[1][i], b[1][i]); if (d) return d; } return 0; });
  const rowList = sortPaths(rowPaths), colList = sortPaths(colPaths);
  const rowKeyAt = (path, depth) => { let k = ''; for (let i = 0; i < depth; i++) k += (i ? SEP : '') + path[i].key; return k; };

  // the value format of each value: the format of the first number in its column
  for (const v of values) {
    v.fmt = undefined;
    if (v.agg === 'count' || v.agg === 'countNums' || v.agg === 'distinct') continue;
    for (let r = src.r1 + 1; r <= Math.min(src.r2, src.r1 + 200); r++) if (typeof wb.valueAt(src.sheet, r, v.c) === 'number') { const f = src.sheet.styleAt(r, v.c).fmt; v.fmt = f && !isDateFormat(f) ? f : undefined; break; }
    if (v.show) v.fmt = '0.0%';
  }
  const valueName = (v) => v.name || `${AGG_LABEL.get(v.agg)} of ${fields[v.c - src.c1]}`;

  // ---- lay it out ----
  const labelCols = Math.max(1, R);
  const colGroups = C ? colList.map(([key, path]) => ({ key, path })) : [{ key: '', path: [] }];
  const showGrandCol = C > 0 && pivot.grandRows !== false;
  if (showGrandCol) colGroups.push({ key: '\u0003', path: null });
  const perGroup = Math.max(1, V);
  const headerRows = C ? C + (V > 1 ? 1 : 0) : 1;
  const totalCols = labelCols + (V || C ? colGroups.length * perGroup : 0);
  const subtotals = R > 1 && pivot.subtotals !== false;
  const grid = [];
  const line = () => { const row = new Array(totalCols).fill(null); grid.push(row); return row; };
  // headings
  for (let h = 0; h < headerRows; h++) {
    const row = line();
    const last = h === headerRows - 1;
    if (last) { if (R) rowDims.forEach((d, i) => { row[i] = { v: d.name, kind: 'corner' }; }); else row[0] = { v: V || C ? '' : 'Pivot table', kind: 'corner' }; }
    else if (h === 0 && C) row[0] = { v: colDims.map((d) => d.name).join(' / '), kind: 'corner' };
    if (!V && !C) continue;
    colGroups.forEach((g, gi) => {
      const at = labelCols + gi * perGroup;
      if (C && h < C) {
        if (g.path) { const it = g.path[h]; const prev = gi > 0 && colGroups[gi - 1].path ? colGroups[gi - 1].path : null; const same = prev && prev.slice(0, h + 1).every((p, i) => p.key === g.path[i].key); if (!same || h === C - 1) row[at] = { v: it.value !== undefined ? it.value : it.label, fmt: it.fmt, kind: 'colHead' }; }
        else if (h === 0) row[at] = { v: 'Grand Total', kind: 'totalHead' };
      } else if (V) values.forEach((v, k) => { row[at + k] = { v: valueName(v), kind: g.path === null ? 'totalHead' : 'colHead' }; });
      else if (!C) row[at] = null;
    });
  }
  const cellsFor = (row, depth, rowKey, kind) => {
    if (!V) return;
    colGroups.forEach((g, gi) => {
      const a = accs.get(`${depth}|${rowKey}|${g.key}`);
      values.forEach((v, k) => {
        let x = a ? a[k].result(v.agg) : null;
        if (v.show && typeof x === 'number') {
          const baseKey = v.show === 'pctTotal' ? `0||${C ? '\u0003' : ''}` : v.show === 'pctRow' ? `${depth}|${rowKey}|${C ? '\u0003' : ''}` : `0||${g.key}`;
          const b = accs.get(baseKey);
          const total = b ? b[k].result(v.agg) : null;
          x = typeof total === 'number' && total !== 0 ? x / total : null;
        }
        if (x !== null) row[labelCols + gi * perGroup + k] = { v: x, fmt: v.fmt, kind: kind === 'value' && g.path === null ? 'total' : kind };
      });
    });
  };
  // the body: one line per combination of row items, with subtotals after each outer group
  if (R) {
    let prev = null;
    const closeGroups = (from, pathBefore) => {
      for (let d = R - 1; d >= from; d--) {
        if (d === 0 || d >= R) continue;
        const row = line();
        const it = pathBefore[d - 1];
        row[d - 1] = { v: `${it.label} Total`, kind: 'totalHead' };
        cellsFor(row, d, rowKeyAt(pathBefore, d), 'total');
      }
    };
    for (const [key, path] of rowList) {
      let diff = 0;
      if (prev) { while (diff < R && prev[diff].key === path[diff].key) diff++; if (subtotals && diff < R - 1) closeGroups(diff + 1, prev); }
      const row = line();
      for (let i = prev ? diff : 0; i < R; i++) row[i] = { v: path[i].value !== undefined ? path[i].value : path[i].label, fmt: path[i].fmt, kind: 'rowHead' };
      cellsFor(row, R, key, 'value');
      prev = path;
    }
    if (prev && subtotals) closeGroups(1, prev);
  }
  if (pivot.grandCols !== false || !R) {
    const row = line();
    row[0] = { v: R ? 'Grand Total' : 'Total', kind: 'totalHead' };
    cellsFor(row, 0, '', 'total');
  }
  if (grid.length > MAX_ROWS || totalCols > MAX_COLS) throw new OpError('This pivot table would be larger than a sheet.');
  return { grid, rows: grid.length, cols: totalCols, headerRows, labelCols, records };
}

const HEAD = { bold: true, fill: '#e3f4ea', border: { b: { style: 'thin', color: '#3fb97a' } } };
const TOTAL = { bold: true, border: { t: { style: 'thin', color: '#3fb97a' } } };
/**
 * Work the pivot table out again and write it into the sheet, as one undo step.
 * `next` (optional) is a changed definition to use from now on.
 */
export function refreshPivot(wb, sheet, pivotId, next = null) {
  const old = sheet.pivots.find((p) => p.id === pivotId);
  if (!old && !next) throw new OpError('This pivot table no longer exists.');
  const pivot = { ...(old || {}), ...(next || {}), id: pivotId };
  const out = computePivot(wb, sheet, pivot);
  const was = old && old.size ? { r1: old.r, c1: old.c, r2: old.r + old.size.rows - 1, c2: old.c + old.size.cols - 1 } : null;
  if (pivot.r + out.rows > MAX_ROWS || pivot.c + out.cols > MAX_COLS) throw new OpError('There is not enough room on the sheet for this pivot table here.');
  const inOld = (r, c) => was && r >= was.r1 && r <= was.r2 && c >= was.c1 && c <= was.c2;
  const src = pivotSource(wb, sheet, pivot);
  if (src && src.sheet === sheet && pivot.r <= src.r2 && src.r1 <= pivot.r + out.rows - 1 && pivot.c <= src.c2 && src.c1 <= pivot.c + out.cols - 1) throw new OpError('The pivot table would cover its own data. Put it somewhere else.');
  for (let i = 0; i < out.rows; i++) for (let j = 0; j < out.cols; j++) {
    const r = pivot.r + i, c = pivot.c + j;
    if (inOld(r, c)) continue;
    const cell = sheet.cell(r, c);
    if ((cell && (cell.f !== undefined || cell.v !== null)) || sheet.spill.has(r * MAX_COLS + c)) throw new OpError('There is not enough room for the pivot table. It would cover cells that already hold something. Clear them or move the pivot table.');
  }
  for (const other of sheet.pivots) {
    if (other.id === pivotId || !other.size) continue;
    if (pivot.r <= other.r + other.size.rows - 1 && other.r <= pivot.r + out.rows - 1 && pivot.c <= other.c + other.size.cols - 1 && other.c <= pivot.c + out.cols - 1) throw new OpError('The pivot table would cover another pivot table.');
  }
  const ids = new Map();
  const styleFor = (cell) => {
    const key = `${cell.kind}|${cell.fmt || ''}`;
    let id = ids.get(key);
    if (id === undefined) {
      const st = cell.kind === 'corner' || cell.kind === 'colHead' ? { ...HEAD } : cell.kind === 'total' || cell.kind === 'totalHead' ? { ...TOTAL } : {};
      if (cell.fmt) st.fmt = cell.fmt;
      id = wb.styleId(st);
      ids.set(key, id);
    }
    return id;
  };
  wb.transact(old ? 'Refresh pivot table' : 'Insert pivot table', () => {
    wb.touchMeta(sheet);
    if (was) for (let r = was.r1; r <= was.r2; r++) for (let c = was.c1; c <= was.c2; c++) if (sheet.cell(r, c)) wb.setCell(sheet, r, c, null);
    const headStyle = wb.styleId({ ...HEAD });
    for (let i = 0; i < out.rows; i++) for (let j = 0; j < out.cols; j++) {
      const cell = out.grid[i][j];
      if (cell) wb.setCell(sheet, pivot.r + i, pivot.c + j, { v: cell.v === '' ? null : cell.v, s: styleFor(cell) });
      else if (i < out.headerRows) wb.setCell(sheet, pivot.r + i, pivot.c + j, { v: null, s: headStyle });
    }
    const saved = { ...pivot, size: { rows: out.rows, cols: out.cols } };
    sheet.pivots = old ? sheet.pivots.map((p) => (p.id === pivotId ? saved : p)) : [...sheet.pivots, saved];
  });
  return out;
}

/** A new pivot table definition for a block of data, placed at (r, c) of `sheet`. Nothing is written until refreshPivot. */
export function newPivot(wb, sheet, sourceSheet, g, r, c) {
  let n = 1;
  const all = wb.sheets.flatMap((s) => s.pivots);
  while (all.some((p) => p.id === n)) n++;
  return { id: n, name: `Pivot table ${n}`, source: sheetRangeName(sourceSheet.name, g, true), r, c, rows: [], cols: [], values: [], filters: [], groups: {}, grandRows: true, grandCols: true, subtotals: true, size: null };
}
/** Remove a pivot table and what it wrote. */
export function deletePivot(wb, sheet, pivotId) {
  const p = sheet.pivots.find((x) => x.id === pivotId);
  if (!p) return;
  wb.transact('Delete pivot table', () => {
    wb.touchMeta(sheet);
    if (p.size) for (let r = p.r; r < p.r + p.size.rows; r++) for (let c = p.c; c < p.c + p.size.cols; c++) if (sheet.cell(r, c)) wb.setCell(sheet, r, c, null);
    sheet.pivots = sheet.pivots.filter((x) => x.id !== pivotId);
  });
}
/** The pivot table whose output covers a cell, or null. */
export function pivotAt(sheet, r, c) {
  for (const p of sheet.pivots) if (p.size && r >= p.r && r < p.r + p.size.rows && c >= p.c && c < p.c + p.size.cols) return p;
  return null;
}
/** The different items of a field, as texts, for the filter list of the pivot builder. */
export function pivotItems(wb, sheet, pivot, field) {
  const src = pivotSource(wb, sheet, pivot);
  if (!src) return [];
  const i = pivotFields(wb, sheet, pivot).findIndex((f) => f.toLowerCase() === String(field).toLowerCase());
  if (i < 0) return [];
  const c = src.c1 + i, seen = new Map();
  for (let r = src.r1 + 1; r <= src.r2; r++) {
    const v = wb.valueAt(src.sheet, r, c);
    const label = v === null || v === '' ? BLANK : v instanceof FErr ? v.code : formatValue(v, src.sheet.styleAt(r, c).fmt).text;
    if (!seen.has(label.toLowerCase())) seen.set(label.toLowerCase(), { label, sort: typeof v === 'number' ? v : label, blank: v === null || v === '' });
  }
  return [...seen.values()].sort(compareKeys).map((x) => x.label);
}
