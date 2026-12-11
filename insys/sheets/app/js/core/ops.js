// Things a person does to a workbook: insert and delete rows, format, sort, filter, fill, copy and paste,
// find and replace, manage sheets and names. Every function here is one undo step.
import { Workbook } from './model.js';
import { MAX_ROWS, MAX_COLS, rangesOverlap, quoteSheet, parseCellName } from './refs.js';
import { adjustFormula, shiftFormula, renameSheetInFormula, moveRefsInFormula, parseFormula } from './formula.js';
import { FErr, MONTHS, DAYS } from './values.js';
import { compare, criteria } from './eval.js';
import { formatValue, isDateFormat } from './numfmt.js';

const key = (r, c) => r * MAX_COLS + c;
export class OpError extends Error {}
const area = (g) => (g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1);
const isFullRows = (g) => g.c1 === 0 && g.c2 === MAX_COLS - 1;
const isFullCols = (g) => g.r1 === 0 && g.r2 === MAX_ROWS - 1;
/** The part of a range that can hold cells: whole rows and columns are cut down to the used area. */
export function clipToUsed(wb, sheet, g) {
  const b = wb.bounds(sheet);
  return { r1: g.r1, c1: g.c1, r2: Math.min(g.r2, Math.max(b.rows - 1, g.r1)), c2: Math.min(g.c2, Math.max(b.cols - 1, g.c1)) };
}

// ---- rows and columns --------------------------------------------------------------------------------------------
function shiftIndex(i, at, n, del) { // where index i ends up, or -1 when it is deleted
  if (del) return i < at ? i : i < at + n ? -1 : i - n;
  return i < at ? i : i + n;
}
function shiftSpan(a, b, at, n, del, max) { // a range of indexes [a, b]; returns [a, b] or null
  if (del) {
    const end = at + n;
    if (a >= at && b < end) return null;
    return [a >= end ? a - n : a >= at ? at : a, b >= end ? b - n : b >= at ? at - 1 : b];
  }
  if (b < at) return [a, b];
  const na = a >= at ? a + n : a, nb = b + n;
  if (na >= max) return null;
  return [na, Math.min(nb, max - 1)];
}
function shiftRange(g, rows, at, n, del) {
  if (rows) { if (isFullCols(g)) return g; const s = shiftSpan(g.r1, g.r2, at, n, del, MAX_ROWS); return s ? { ...g, r1: s[0], r2: s[1] } : null; }
  if (isFullRows(g)) return g;
  const s = shiftSpan(g.c1, g.c2, at, n, del, MAX_COLS);
  return s ? { ...g, c1: s[0], c2: s[1] } : null;
}
function shiftMap(map, at, n, del) {
  const out = new Map();
  for (const [k, v] of map) { const i = shiftIndex(k, at, n, del); if (i >= 0) out.set(i, v); }
  return out;
}
/** Rewrite every formula in the workbook (cells, rules, charts, names) with `fn(formula, ownSheetName)`. */
function rewriteAllFormulas(wb, fn, onlySheet = null) {
  for (const sheet of wb.sheets) {
    const own = sheet.name;
    for (let r = 0; r < sheet.rows.length; r++) {
      const row = sheet.rows[r];
      if (!row) continue;
      for (let c = 0; c < row.length; c++) {
        const cell = row[c];
        if (!cell || cell.f === undefined) continue;
        if (onlySheet && sheet !== onlySheet && !cell.f.includes('!')) continue;
        const f = fn(cell.f, own);
        if (f !== cell.f) wb.setCell(sheet, r, c, { v: null, f, s: cell.s });
      }
    }
    // rules, charts and pivot tables keep their formulas as text too
    const before = JSON.stringify([sheet.condFormats, sheet.validations, sheet.charts, sheet.pivots]);
    const fx = (f) => (typeof f === 'string' && f ? fn(f, own) : f);
    const cf = sheet.condFormats.map((x) => ({ ...x, f1: fx(x.f1), f2: fx(x.f2) }));
    const dv = sheet.validations.map((x) => ({ ...x, f1: fx(x.f1), f2: fx(x.f2) }));
    const charts = sheet.charts.map((ch) => ({ ...ch, series: ch.series.map((s) => ({ ...s, nameRef: fx(s.nameRef), cats: fx(s.cats), vals: fx(s.vals) })) }));
    const pivots = sheet.pivots.map((p) => ({ ...p, source: fx(p.source) }));
    if (JSON.stringify([cf, dv, charts, pivots]) !== before) { wb.touchMeta(sheet); sheet.condFormats = cf; sheet.validations = dv; sheet.charts = charts; sheet.pivots = pivots; }
  }
  let namesChanged = false;
  const names = [...wb.names.values()].map((n) => { const ref = fn(n.ref, wb.sheets[0].name); if (ref !== n.ref) namesChanged = true; return { ...n, ref, ast: undefined }; });
  if (namesChanged) { wb.touchBook(); wb.names = new Map(names.map((n) => [n.name.toLowerCase(), n])); }
}
function structure(wb, sheet, type, at, n) {
  const rows = type === 'insRows' || type === 'delRows', del = type === 'delRows' || type === 'delCols';
  const max = rows ? MAX_ROWS : MAX_COLS;
  if (n < 1 || at < 0 || at >= max) return;
  if (del) n = Math.min(n, max - at);
  if (!del) {
    // refuse to push content off the edge of the sheet
    const b = wb.bounds(sheet);
    if ((rows ? b.rows : b.cols) + n > max) throw new OpError(`There is no room to insert ${rows ? 'rows' : 'columns'}: the last ones are in use.`);
  }
  wb.touchMeta(sheet);
  if (rows) wb.spliceRows(sheet, at, del ? n : 0, del ? 0 : n);
  else wb.spliceCols(sheet, at, del ? n : 0, del ? 0 : n);
  const op = { type, sheet: sheet.name, at, n };
  rewriteAllFormulas(wb, (f, own) => adjustFormula(f, op, own), sheet);
  // widths, heights, hidden rows, formats of whole rows and columns
  if (rows) { sheet.rowHeights = shiftMap(sheet.rowHeights, at, n, del); sheet.hiddenRows = shiftMap(sheet.hiddenRows, at, n, del); sheet.rowStyles = shiftMap(sheet.rowStyles, at, n, del); }
  else {
    sheet.colWidths = shiftMap(sheet.colWidths, at, n, del); sheet.colStyles = shiftMap(sheet.colStyles, at, n, del);
    sheet.hiddenCols = new Set([...sheet.hiddenCols].map((i) => shiftIndex(i, at, n, del)).filter((i) => i >= 0));
  }
  const links = new Map();
  for (const [k, url] of sheet.links) {
    let r = Math.floor(k / MAX_COLS), c = k % MAX_COLS;
    if (rows) r = shiftIndex(r, at, n, del); else c = shiftIndex(c, at, n, del);
    if (r >= 0 && c >= 0 && r < MAX_ROWS && c < MAX_COLS) links.set(key(r, c), url);
  }
  sheet.links = links;
  const sr = (g) => shiftRange(g, rows, at, n, del);
  sheet.merges = sheet.merges.map(sr).filter((m) => m && (m.r1 !== m.r2 || m.c1 !== m.c2));
  const many = (list) => list.map((x) => ({ ...x, ranges: x.ranges.map(sr).filter(Boolean) })).filter((x) => x.ranges.length);
  sheet.condFormats = many(sheet.condFormats);
  sheet.validations = many(sheet.validations);
  if (sheet.filter) { const g = sr(sheet.filter.range); if (!g || (rows && del && sheet.filter.range.r1 >= at && sheet.filter.range.r1 < at + n)) sheet.filter = null; else sheet.filter = { ...sheet.filter, range: g }; }
  sheet.charts = sheet.charts.map((ch) => { const i = shiftIndex(rows ? ch.r : ch.c, at, n, del); return rows ? { ...ch, r: i < 0 ? at : i } : { ...ch, c: i < 0 ? at : i }; });
  sheet.pivots = sheet.pivots.map((p) => { const i = shiftIndex(rows ? p.r : p.c, at, n, del); return i < 0 ? null : rows ? { ...p, r: i } : { ...p, c: i }; }).filter(Boolean);
  if (rows) { if (sheet.freeze.rows > at) sheet.freeze = { ...sheet.freeze, rows: Math.max(del ? at : 0, sheet.freeze.rows + (del ? -Math.min(n, sheet.freeze.rows - at) : n)) }; }
  else if (sheet.freeze.cols > at) sheet.freeze = { ...sheet.freeze, cols: Math.max(del ? at : 0, sheet.freeze.cols + (del ? -Math.min(n, sheet.freeze.cols - at) : n)) };
  if (!del && at > 0) {
    // new rows and columns take the look of the one before them
    if (rows) {
      const rs = sheet.rowStyles.get(at - 1);
      const src = sheet.rows[at - 1];
      for (let i = 0; i < n; i++) {
        if (rs !== undefined) sheet.rowStyles.set(at + i, rs);
        if (src) for (let c = 0; c < src.length; c++) if (src[c] && src[c].s) wb.setCell(sheet, at + i, c, { v: null, s: src[c].s });
      }
      const h = sheet.rowHeights.get(at - 1);
      if (h !== undefined && !sheet.hiddenRows.has(at - 1)) for (let i = 0; i < n; i++) sheet.rowHeights.set(at + i, h);
    } else {
      const cs = sheet.colStyles.get(at - 1), w = sheet.colWidths.get(at - 1);
      for (let i = 0; i < n; i++) { if (cs !== undefined) sheet.colStyles.set(at + i, cs); if (w !== undefined) sheet.colWidths.set(at + i, w); }
      for (let r = 0; r < sheet.rows.length; r++) { const x = sheet.rows[r] && sheet.rows[r][at - 1]; if (x && x.s) for (let i = 0; i < n; i++) wb.setCell(sheet, r, at + i, { v: null, s: x.s }); }
    }
  }
}
export const insertRows = (wb, sheet, at, n = 1) => wb.transact(n === 1 ? 'Insert row' : 'Insert rows', () => structure(wb, sheet, 'insRows', at, n));
export const deleteRows = (wb, sheet, at, n = 1) => wb.transact(n === 1 ? 'Delete row' : 'Delete rows', () => structure(wb, sheet, 'delRows', at, n));
export const insertCols = (wb, sheet, at, n = 1) => wb.transact(n === 1 ? 'Insert column' : 'Insert columns', () => structure(wb, sheet, 'insCols', at, n));
export const deleteCols = (wb, sheet, at, n = 1) => wb.transact(n === 1 ? 'Delete column' : 'Delete columns', () => structure(wb, sheet, 'delCols', at, n));
/** Delete several blocks of rows or columns as one step (one Undo brings them all back).
 *  `blocks` are [first, last] pairs, zero-based, that do not overlap. */
export function deleteBlocks(wb, sheet, kind, blocks) {
  const rows = kind === 'rows';
  const fromTheEnd = [...blocks].sort((a, b) => b[0] - a[0]); // so that the numbers of the earlier blocks stay true
  const count = blocks.reduce((n, [a, b]) => n + b - a + 1, 0);
  return wb.transact(`Delete ${rows ? 'row' : 'column'}${count === 1 ? '' : 's'}`, () => { for (const [a, b] of fromTheEnd) structure(wb, sheet, rows ? 'delRows' : 'delCols', a, b - a + 1); });
}

export function setColWidths(wb, sheet, cols, width) {
  wb.transact('Column width', () => { wb.touchMeta(sheet); for (const c of cols) { if (width == null) sheet.colWidths.delete(c); else sheet.colWidths.set(c, Math.max(0, Math.min(2000, Math.round(width)))); sheet.hiddenCols.delete(c); } });
}
export function setRowHeights(wb, sheet, rows, height) {
  wb.transact('Row height', () => { wb.touchMeta(sheet); for (const r of rows) { if (height == null) sheet.rowHeights.delete(r); else sheet.rowHeights.set(r, Math.max(0, Math.min(2000, Math.round(height)))); if (sheet.hiddenRows.get(r) === 1) sheet.hiddenRows.delete(r); } });
}
export function setHidden(wb, sheet, kind, from, to, hidden) {
  wb.transact(hidden ? `Hide ${kind}` : `Show ${kind}`, () => {
    wb.touchMeta(sheet);
    for (let i = from; i <= to; i++) {
      if (kind === 'rows') { if (hidden) { if (!sheet.hiddenRows.has(i)) sheet.hiddenRows.set(i, 1); } else if (sheet.hiddenRows.get(i) === 1) sheet.hiddenRows.delete(i); }
      else if (hidden) sheet.hiddenCols.add(i); else sheet.hiddenCols.delete(i);
    }
  });
}
export function setFreeze(wb, sheet, rows, cols) { wb.transact('Freeze panes', () => { wb.touchMeta(sheet); sheet.freeze = { rows: Math.max(0, rows), cols: Math.max(0, cols) }; }); }

// ---- formats ----------------------------------------------------------------------------------------------------
/** Apply a style patch to a range. A patch value of null removes that property. Whole rows and columns are handled without touching a million cells. */
export function formatRange(wb, sheet, g, patch, label = 'Format') {
  const pk = JSON.stringify(patch);
  wb.transact(label, () => {
    const b = wb.bounds(sheet);
    if (isFullCols(g)) {
      wb.touchMeta(sheet);
      for (let c = g.c1; c <= g.c2; c++) {
        const id = wb.mergeStyle(sheet.colStyles.get(c) || 0, patch, pk);
        if (id) sheet.colStyles.set(c, id); else sheet.colStyles.delete(c);
      }
      for (let r = 0; r < sheet.rows.length; r++) {
        const row = sheet.rows[r], rs = sheet.rowStyles.get(r);
        if (!row && rs === undefined) continue;
        for (let c = g.c1; c <= Math.min(g.c2, MAX_COLS - 1); c++) {
          const cell = row && row[c];
          if (cell) wb.setStyleId(sheet, r, c, wb.mergeStyle(cell.s, patch, pk));
          else if (rs !== undefined) wb.setCell(sheet, r, c, { v: null, s: wb.mergeStyle(rs, patch, pk) });
          if (!row && rs === undefined) break;
        }
      }
      for (const [r, rs] of sheet.rowStyles) if (r >= sheet.rows.length) for (let c = g.c1; c <= g.c2; c++) wb.setCell(sheet, r, c, { v: null, s: wb.mergeStyle(rs, patch, pk) });
      return;
    }
    if (isFullRows(g)) {
      wb.touchMeta(sheet);
      for (let r = g.r1; r <= g.r2; r++) {
        const old = sheet.rowStyles.get(r);
        const row = sheet.rows[r];
        if (row) for (let c = 0; c < row.length; c++) if (row[c]) wb.setStyleId(sheet, r, c, wb.mergeStyle(row[c].s, patch, pk));
        for (const [c, cs] of sheet.colStyles) if (!(row && row[c])) wb.setCell(sheet, r, c, { v: null, s: wb.mergeStyle(old !== undefined ? old : cs, patch, pk) });
        const id = wb.mergeStyle(old || 0, patch, pk);
        if (id) sheet.rowStyles.set(r, id); else sheet.rowStyles.delete(r);
      }
      return;
    }
    if (area(g) > 5e6) throw new OpError('This selection is too large to format cell by cell. Select whole rows or columns instead.');
    void b;
    for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) wb.setStyleId(sheet, r, c, wb.mergeStyle(sheet.styleIdAt(r, c), patch, pk));
  });
}
/** Draw or remove borders. kind: all, outer, inner, top, bottom, left, right, horizontal, vertical, none. */
export function setBorders(wb, sheet, g0, kind, line = { style: 'thin', color: '#000000' }) {
  wb.transact('Borders', () => {
    const g = clipToUsed(wb, sheet, g0);
    if (isFullCols(g0)) g.r2 = Math.max(g.r2, g.r1 + 199);
    if (isFullRows(g0)) g.c2 = Math.max(g.c2, g.c1 + 51);
    if (area(g) > 2e6) throw new OpError('This selection is too large for borders.');
    for (let r = g.r1; r <= g.r2; r++) {
      for (let c = g.c1; c <= g.c2; c++) {
        const b = {};
        const top = r === g.r1, bottom = r === g.r2, left = c === g.c1, right = c === g.c2;
        if (kind === 'none') { b.t = b.r = b.b = b.l = null; }
        if (kind === 'all') { b.t = b.r = b.b = b.l = line; }
        if (kind === 'outer' || kind === 'top') { if (top) b.t = line; }
        if (kind === 'outer' || kind === 'bottom') { if (bottom) b.b = line; }
        if (kind === 'outer' || kind === 'left') { if (left) b.l = line; }
        if (kind === 'outer' || kind === 'right') { if (right) b.r = line; }
        if (kind === 'inner' || kind === 'horizontal') { if (!top) b.t = line; if (!bottom) b.b = line; }
        if (kind === 'inner' || kind === 'vertical') { if (!left) b.l = line; if (!right) b.r = line; }
        if (!Object.keys(b).length) continue;
        const patch = { border: b };
        wb.setStyleId(sheet, r, c, wb.mergeStyle(sheet.styleIdAt(r, c), patch, JSON.stringify(patch)));
      }
    }
    if (kind === 'none') { // the neighbours' touching edges go too
      const strip = (r, c, side) => { if (r < 0 || c < 0 || r >= MAX_ROWS || c >= MAX_COLS) return; const st = sheet.styleAt(r, c); if (st.border && st.border[side]) { const patch = { border: { [side]: null } }; wb.setStyleId(sheet, r, c, wb.mergeStyle(sheet.styleIdAt(r, c), patch, JSON.stringify(patch))); } };
      for (let c = g.c1; c <= g.c2; c++) { strip(g.r1 - 1, c, 'b'); strip(g.r2 + 1, c, 't'); }
      for (let r = g.r1; r <= g.r2; r++) { strip(r, g.c1 - 1, 'r'); strip(r, g.c2 + 1, 'l'); }
    }
  });
}
/** what: 'contents', 'formats' or 'all'. */
export function clearRange(wb, sheet, g0, what = 'contents') {
  wb.transact(what === 'formats' ? 'Clear formats' : 'Clear', () => {
    const g = clipToUsed(wb, sheet, g0);
    if (what !== 'contents') {
      wb.touchMeta(sheet);
      if (isFullCols(g0)) for (let c = g0.c1; c <= g0.c2; c++) sheet.colStyles.delete(c);
      if (isFullRows(g0)) for (let r = g0.r1; r <= g0.r2; r++) sheet.rowStyles.delete(r);
      sheet.merges = sheet.merges.filter((m) => !rangesOverlap(m, g0));
      for (const k of [...sheet.links.keys()]) { const r = Math.floor(k / MAX_COLS), c = k % MAX_COLS; if (r >= g0.r1 && r <= g0.r2 && c >= g0.c1 && c <= g0.c2) sheet.links.delete(k); }
    }
    for (let r = g.r1; r <= g.r2; r++) {
      const row = sheet.rows[r];
      if (!row) continue;
      for (let c = g.c1; c <= Math.min(g.c2, row.length - 1); c++) {
        const cell = row[c];
        if (!cell) continue;
        if (what === 'contents') { if (cell.f !== undefined || cell.v !== null) wb.setCell(sheet, r, c, { v: null, s: cell.s }); }
        else if (what === 'formats') { if (cell.s) wb.setCell(sheet, r, c, { v: cell.v, f: cell.f, s: 0 }); }
        else wb.setCell(sheet, r, c, null);
      }
    }
  });
}
export function mergeCells(wb, sheet, g) {
  if (g.r1 === g.r2 && g.c1 === g.c2) return;
  if (isFullCols(g) || isFullRows(g)) throw new OpError('Whole rows and columns cannot be merged.');
  wb.transact('Merge cells', () => {
    wb.touchMeta(sheet);
    sheet.merges = sheet.merges.filter((m) => !rangesOverlap(m, g));
    // the first cell that holds something keeps its content; the rest is emptied
    let keep = null;
    for (let r = g.r1; r <= g.r2 && !keep; r++) for (let c = g.c1; c <= g.c2; c++) { const x = sheet.cell(r, c); if (x && (x.f !== undefined || x.v !== null)) { keep = { v: x.v, f: x.f && (r !== g.r1 || c !== g.c1) ? shiftFormula(x.f, g.r1 - r, g.c1 - c) : x.f }; break; } }
    const sid = sheet.styleIdAt(g.r1, g.c1);
    for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) { const x = sheet.cell(r, c); if (x && (x.f !== undefined || x.v !== null)) wb.setCell(sheet, r, c, { v: null, s: x.s }); }
    if (keep) wb.setCell(sheet, g.r1, g.c1, { v: keep.f !== undefined ? null : keep.v, f: keep.f, s: sid });
    sheet.merges.push({ r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2 });
  });
}
export function unmergeCells(wb, sheet, g) {
  wb.transact('Unmerge cells', () => { wb.touchMeta(sheet); sheet.merges = sheet.merges.filter((m) => !rangesOverlap(m, g)); });
}

// ---- sort ---------------------------------------------------------------------------------------------------------
const sortRank = (v) => (v === null || v === undefined || v === '' ? 9 : v instanceof FErr ? 4 : 0);
/** Order two values for sorting: numbers, then text, then TRUE/FALSE, then errors; empty cells always go last. */
export function sortOrder(a, b, desc) {
  const ra = sortRank(a), rb = sortRank(b);
  if (ra === 9 || rb === 9) return ra - rb;
  if (ra || rb) return desc ? rb - ra : ra - rb;
  const c = compare(a, b);
  return desc ? -c : c;
}
/**
 * Sort the rows of a range. keys: [{ col (absolute column number), desc }]. With hasHeader the first row stays.
 */
export function sortRange(wb, sheet, g0, keys, hasHeader = false) {
  const g = clipToUsed(wb, sheet, g0);
  const first = g.r1 + (hasHeader ? 1 : 0);
  if (first >= g.r2) return false;
  if (sheet.merges.some((m) => rangesOverlap(m, { ...g, r1: first }))) throw new OpError('A range with merged cells cannot be sorted. Unmerge the cells first.');
  const order = [];
  for (let r = first; r <= g.r2; r++) order.push(r);
  const vals = keys.map((k) => order.map((r) => wb.valueAt(sheet, r, k.col)));
  const idx = order.map((_, i) => i).sort((i, j) => { for (let k = 0; k < keys.length; k++) { const c = sortOrder(vals[k][i], vals[k][j], keys[k].desc); if (c) return c; } return i - j; });
  if (idx.every((v, i) => v === i)) return false;
  wb.transact('Sort', () => {
    wb.touchMeta(sheet);
    const snaps = order.map((r) => { const out = []; for (let c = g.c1; c <= g.c2; c++) out.push(Workbook.snap(sheet.cell(r, c))); return out; });
    const heights = order.map((r) => sheet.rowHeights.get(r));
    const links = order.map((r) => { const out = []; for (let c = g.c1; c <= g.c2; c++) out.push(sheet.links.get(key(r, c))); return out; });
    idx.forEach((from, to) => {
      if (from === to) return;
      const dr = to - from;
      for (let c = g.c1; c <= g.c2; c++) {
        const s = snaps[from][c - g.c1];
        wb.setCell(sheet, first + to, c, s ? { v: s.f !== undefined ? null : s.v, f: s.f !== undefined ? shiftFormula(s.f, dr, 0) : undefined, s: s.s } : null);
        const url = links[from][c - g.c1];
        if (url) sheet.links.set(key(first + to, c), url); else sheet.links.delete(key(first + to, c));
      }
      if (isFullRows(g0) || (g.c1 === 0 && g.c2 >= wb.bounds(sheet).cols - 1)) { if (heights[from] === undefined) sheet.rowHeights.delete(first + to); else sheet.rowHeights.set(first + to, heights[from]); }
    });
  });
  return true;
}

// ---- filter -------------------------------------------------------------------------------------------------------
/** The text a cell shows, as used by filters and by find. */
export function displayText(wb, sheet, r, c) {
  const v = wb.valueAt(sheet, r, c);
  if (v === null) return '';
  return formatValue(v, sheet.styleAt(r, c).fmt).text;
}
function customTest(t) {
  const op = { equal: '=', notEqual: '<>', greaterThan: '>', greaterThanOrEqual: '>=', lessThan: '<', lessThanOrEqual: '<=' }[t.op] || '=';
  if (t.val === '' || t.val === null || t.val === undefined) return op === '<>' ? (v) => v !== null && v !== '' : (v) => v === null || v === '';
  return criteria(`${op}${t.val}`);
}
function passes(wb, sheet, r, c, crit) {
  if (!crit) return true;
  if (crit.kind === 'values') {
    const text = displayText(wb, sheet, r, c);
    if (text === '') return !!crit.blanks;
    return crit.set ? crit.set.has(text) : crit.values.includes(text);
  }
  if (crit.kind === 'custom') {
    const v = wb.valueAt(sheet, r, c);
    const res = crit.tests.map((t) => customTest(t)(v));
    return crit.and ? res.every(Boolean) : res.some(Boolean);
  }
  return true;
}
/** The data rows of the filter: it grows downwards while the rows directly below hold data. */
export function filterExtent(wb, sheet) {
  const f = sheet.filter;
  if (!f) return null;
  const g = { ...f.range };
  const b = wb.bounds(sheet);
  const rowHasData = (r) => { for (let c = g.c1; c <= g.c2; c++) if (wb.valueAt(sheet, r, c) !== null) return true; return false; };
  while (g.r2 + 1 < b.rows && rowHasData(g.r2 + 1)) g.r2++;
  return g;
}
/** Hide the rows the filter rejects. Call inside a transaction, after touchMeta(sheet). */
export function applyFilter(wb, sheet) {
  for (const [r, kind] of [...sheet.hiddenRows]) if (kind === 2) sheet.hiddenRows.delete(r);
  const f = sheet.filter;
  if (!f) return;
  const g = filterExtent(wb, sheet);
  f.range = g;
  const active = Object.entries(f.cols || {}).filter(([, crit]) => crit).map(([off, crit]) => {
    let c2 = crit;
    if (crit.kind === 'values') c2 = { ...crit, set: new Set(crit.values) };
    if (crit.kind === 'top') {
      const col = g.c1 + Number(off), nums = [];
      for (let r = g.r1 + 1; r <= g.r2; r++) { const v = wb.valueAt(sheet, r, col); if (typeof v === 'number') nums.push(v); }
      nums.sort((a, b) => (crit.top ? b - a : a - b));
      const n = Math.max(1, crit.percent ? Math.floor((nums.length * crit.val) / 100) : crit.val);
      const limit = nums[Math.min(n, nums.length) - 1];
      c2 = { kind: 'custom', and: true, tests: [{ op: crit.top ? 'greaterThanOrEqual' : 'lessThanOrEqual', val: limit }], numbersOnly: true };
      if (limit === undefined) c2 = { kind: 'custom', and: true, tests: [] };
    }
    return [g.c1 + Number(off), c2];
  });
  if (!active.length) return;
  for (let r = g.r1 + 1; r <= g.r2; r++) {
    if (sheet.hiddenRows.get(r) === 1) continue;
    for (const [c, crit] of active) if (!passes(wb, sheet, r, c, crit)) { sheet.hiddenRows.set(r, 2); break; }
  }
}
/** Turn the filter on for a range (its first row holds the headings), or off with null. */
export function setFilter(wb, sheet, g) {
  wb.transact(g ? 'Filter' : 'Remove filter', () => {
    wb.touchMeta(sheet);
    sheet.filter = g ? { range: { r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c2 }, cols: {} } : null;
    applyFilter(wb, sheet);
  });
}
/** Set (or with null clear) what one column of the filter lets through. */
export function setFilterColumn(wb, sheet, offset, crit) {
  if (!sheet.filter) return;
  wb.transact('Filter', () => {
    wb.touchMeta(sheet);
    const cols = { ...sheet.filter.cols };
    if (crit) cols[offset] = crit; else delete cols[offset];
    sheet.filter = { ...sheet.filter, cols };
    applyFilter(wb, sheet);
  });
}
export function reapplyFilter(wb, sheet) { if (sheet.filter) wb.transact('Filter', () => { wb.touchMeta(sheet); applyFilter(wb, sheet); }); }
/** The distinct texts shown in one filter column, in sorted order, each with a count. */
export function filterValues(wb, sheet, offset) {
  const g = filterExtent(wb, sheet);
  if (!g) return [];
  const c = g.c1 + offset, seen = new Map();
  const others = Object.entries(sheet.filter.cols || {}).filter(([off, crit]) => crit && Number(off) !== offset).map(([off, crit]) => [g.c1 + Number(off), crit.kind === 'values' ? { ...crit, set: new Set(crit.values) } : crit]);
  for (let r = g.r1 + 1; r <= g.r2; r++) {
    if (others.some(([oc, crit]) => !passes(wb, sheet, r, oc, crit))) continue;
    const v = wb.valueAt(sheet, r, c), text = v === null ? '' : formatValue(v, sheet.styleAt(r, c).fmt).text;
    const e = seen.get(text);
    if (e) e.n++; else seen.set(text, { text, v, n: 1 });
  }
  return [...seen.values()].sort((a, b) => sortOrder(a.v, b.v, false));
}

// ---- copy, paste, fill ---------------------------------------------------------------------------------------------
/** A copy of a block of cells that can be pasted later. */
export function copyCells(wb, sheet, g0, cut = false) {
  const g = clipToUsed(wb, sheet, g0);
  const cells = [];
  for (let r = g.r1; r <= g.r2; r++) {
    const line = [];
    for (let c = g.c1; c <= g.c2; c++) {
      const x = sheet.cell(r, c);
      const sid = sheet.styleIdAt(r, c);
      line.push({ v: wb.valueAt(sheet, r, c), f: x ? x.f : undefined, s: sid, link: sheet.links.get(key(r, c)) });
    }
    cells.push(line);
  }
  return {
    cells, rows: g.r2 - g.r1 + 1, cols: g.c2 - g.c1 + 1, r1: g.r1, c1: g.c1, sheetId: sheet.id, sheetName: sheet.name, cut, range: g,
    merges: sheet.merges.filter((m) => m.r1 >= g.r1 && m.r2 <= g.r2 && m.c1 >= g.c1 && m.c2 <= g.c2).map((m) => ({ r1: m.r1 - g.r1, c1: m.c1 - g.c1, r2: m.r2 - g.r1, c2: m.c2 - g.c1 })),
    text: cells.map((line, i) => line.map((x, j) => tsvCell(displayText(wb, sheet, g.r1 + i, g.c1 + j))).join('\t')).join('\n'),
  };
}
const tsvCell = (t) => (/[\t\n"]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
/** Text copied from somewhere else (tabs between cells, new lines between rows) as a grid of texts. */
export function parseTsv(text) {
  const rows = [[]];
  let i = 0, cur = '';
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '"' && cur === '') {
      // a quoted cell may hold tabs and line breaks
      let j = i + 1, s = '', closed = false;
      while (j < n) { if (text[j] === '"') { if (text[j + 1] === '"') { s += '"'; j += 2; continue; } closed = true; j++; break; } s += text[j++]; }
      if (closed && (j >= n || text[j] === '\t' || text[j] === '\n' || text[j] === '\r')) { cur = s; i = j; rows[rows.length - 1].push(cur); cur = null; continue; }
    }
    if (ch === '\t') { if (cur !== null) rows[rows.length - 1].push(cur); cur = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') { if (cur !== null) rows[rows.length - 1].push(cur); cur = ''; if (ch === '\r' && text[i + 1] === '\n') i++; i++; if (i < n) rows.push([]); else cur = null; continue; }
    cur = (cur === null ? '' : cur) + ch; i++;
  }
  if (cur !== null && (cur !== '' || rows[rows.length - 1].length)) rows[rows.length - 1].push(cur);
  if (rows.length && !rows[rows.length - 1].length) rows.pop();
  return rows;
}
/**
 * Paste a copied block. mode: 'all', 'values', 'formulas', 'formats'. opts.transpose swaps rows and columns.
 * Returns the range that was filled.
 */
export function pasteCells(wb, sheet, target, clip, { mode = 'all', transpose = false } = {}) {
  let { rows, cols, cells } = clip;
  if (transpose) { cells = Array.from({ length: cols }, (_, c) => Array.from({ length: rows }, (__, r) => clip.cells[r][c])); [rows, cols] = [cols, rows]; }
  const th = target.r2 - target.r1 + 1, tw = target.c2 - target.c1 + 1;
  const h = th % rows === 0 && !clip.cut ? th : rows, w = tw % cols === 0 && !clip.cut ? tw : cols;
  const dest = { r1: target.r1, c1: target.c1, r2: target.r1 + h - 1, c2: target.c1 + w - 1 };
  if (dest.r2 >= MAX_ROWS || dest.c2 >= MAX_COLS) throw new OpError('There is not enough room to paste here.');
  if (h * w > 5e6) throw new OpError('This is too much to paste in one go.');
  const src = wb.sheetById(clip.sheetId);
  const moving = clip.cut && mode === 'all' && !transpose && src;
  wb.transact(moving ? 'Move' : 'Paste', () => {
    wb.touchMeta(sheet);
    if (mode === 'all' || mode === 'formats') sheet.merges = sheet.merges.filter((m) => !rangesOverlap(m, dest));
    else if (sheet.merges.some((m) => rangesOverlap(m, dest) && !(m.r1 >= dest.r1 && m.r2 <= dest.r2 && m.c1 >= dest.c1 && m.c2 <= dest.c2))) throw new OpError('Pasting here would split merged cells.');
    if (moving) {
      // empty the old place first (the two may overlap)
      wb.touchMeta(src);
      for (let r = clip.range.r1; r <= clip.range.r2; r++) for (let c = clip.range.c1; c <= clip.range.c2; c++) { if (src.cell(r, c)) wb.setCell(src, r, c, null); src.links.delete(key(r, c)); }
      src.merges = src.merges.filter((m) => !(m.r1 >= clip.range.r1 && m.r2 <= clip.range.r2 && m.c1 >= clip.range.c1 && m.c2 <= clip.range.c2));
    }
    for (let i = 0; i < h; i++) {
      for (let j = 0; j < w; j++) {
        const x = cells[i % rows][j % cols];
        const r = dest.r1 + i, c = dest.c1 + j;
        const cur = sheet.cell(r, c), curS = sheet.styleIdAt(r, c);
        if (mode === 'formats') { wb.setCell(sheet, r, c, { v: cur ? cur.v : null, f: cur ? cur.f : undefined, s: x.s }); continue; }
        let f;
        if (x.f !== undefined && mode !== 'values') {
          f = moving || transpose ? x.f : shiftFormula(x.f, r - (clip.r1 + (i % rows)), c - (clip.c1 + (j % cols)));
        }
        const v = f !== undefined ? null : x.v instanceof FErr || x.v === undefined ? (x.v === undefined ? null : x.v) : x.v;
        let s = mode === 'all' ? x.s : curS;
        if (mode === 'values' && typeof v === 'number') { const sf = wb.styles[x.s].fmt, df = wb.styles[curS].fmt; if (sf && !df && isDateFormat(sf)) s = wb.mergeStyle(curS, { fmt: sf }, `fmt:${sf}`); }
        wb.setCell(sheet, r, c, { v, f, s });
        if (mode === 'all') { if (x.link) sheet.links.set(key(r, c), x.link); else sheet.links.delete(key(r, c)); }
      }
    }
    if ((mode === 'all' || mode === 'formats') && !transpose) {
      for (let i = 0; i + rows <= h; i += rows) for (let j = 0; j + cols <= w; j += cols) for (const m of clip.merges) sheet.merges.push({ r1: dest.r1 + i + m.r1, c1: dest.c1 + j + m.c1, r2: dest.r1 + i + m.r2, c2: dest.c1 + j + m.c2 });
    }
    if (moving && src === sheet) {
      const dr = dest.r1 - clip.r1, dc = dest.c1 - clip.c1;
      if (dr || dc) rewriteAllFormulas(wb, (f, own) => moveRefsInFormula(f, clip.sheetName, clip.range, dr, dc, own));
    }
    if (sheet.filter) applyFilter(wb, sheet);
  });
  return dest;
}
/** Paste plain text (from another program) starting at a cell. Returns the range filled. */
export function pasteText(wb, sheet, r0, c0, text) {
  const grid = parseTsv(text);
  if (!grid.length) return null;
  const w = Math.max(...grid.map((g) => g.length));
  if (r0 + grid.length > MAX_ROWS || c0 + w > MAX_COLS) throw new OpError('There is not enough room to paste here.');
  wb.transact('Paste', () => {
    grid.forEach((line, i) => line.forEach((t, j) => {
      const res = wb.enter(sheet, r0 + i, c0 + j, t);
      if (!res.ok) wb.setContent(sheet, r0 + i, c0 + j, t);
    }));
  });
  return { r1: r0, c1: c0, r2: r0 + grid.length - 1, c2: c0 + Math.max(1, w) - 1 };
}

const NAME_LISTS = [DAYS, DAYS.map((d) => d.slice(0, 3)), MONTHS, MONTHS.map((m) => m.slice(0, 3))];
function nameSeries(text) {
  const low = text.toLowerCase();
  for (const list of NAME_LISTS) {
    const i = list.findIndex((x) => x.toLowerCase() === low);
    if (i >= 0) {
      const style = text === text.toUpperCase() ? 'upper' : text === low ? 'lower' : 'title';
      return { list, i, fmt: (s) => (style === 'upper' ? s.toUpperCase() : style === 'lower' ? s.toLowerCase() : s) };
    }
  }
  return null;
}
/** Given the cells a fill starts from (one line of them), a function giving the cell for position p (p >= n going on, p < 0 going back). */
function seriesOf(wb, line) {
  const n = line.length;
  const copy = (p) => { const j = ((p % n) + n) % n, x = line[j]; return { ...x, f: x.f !== undefined ? { src: x.f, from: j } : undefined }; };
  const plain = line.every((x) => x.f === undefined);
  if (!plain) return copy;
  const vals = line.map((x) => x.v);
  if (vals.every((v) => typeof v === 'number')) {
    const isDate = isDateFormat(wb.styles[line[0].s].fmt || '');
    if (n === 1) return isDate ? (p) => ({ ...line[0], v: vals[0] + p }) : copy;
    // a straight line through the values (least squares, as Excel does)
    const mx = (n - 1) / 2, my = vals.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0;
    vals.forEach((v, i) => { sxy += (i - mx) * (v - my); sxx += (i - mx) ** 2; });
    const b = sxy / sxx, a = my - b * mx;
    return (p) => ({ ...line[((p % n) + n) % n], v: Number((a + b * p).toPrecision(15)) });
  }
  if (vals.every((v) => typeof v === 'string')) {
    const named = vals.map(nameSeries);
    if (named.every(Boolean) && named.every((x) => x.list === named[0].list)) {
      const len = named[0].list.length;
      const step = n === 1 ? 1 : (((named[1].i - named[0].i) % len) + len) % len || len;
      if (named.every((x, i) => x.i === (named[0].i + i * step) % len)) return (p) => ({ ...line[((p % n) + n) % n], v: named[0].fmt(named[0].list[(((named[0].i + p * step) % len) + len) % len]) });
    }
    const parts = vals.map((v) => /^(.*?)(\d+)$/.exec(v));
    if (parts.every(Boolean) && parts.every((m) => m[1] === parts[0][1])) {
      const nums = parts.map((m) => Number(m[2]));
      const step = n === 1 ? 1 : nums[1] - nums[0];
      if (nums.every((v, i) => v === nums[0] + i * step)) {
        const width = parts[0][2].startsWith('0') ? parts[0][2].length : 0;
        return (p) => { const k = nums[0] + p * step; return k < 0 ? copy(p) : { ...line[((p % n) + n) % n], v: parts[0][1] + String(k).padStart(width, '0') }; };
      }
    }
  }
  return copy;
}
/**
 * Fill from `src` into the larger range `dest` (which contains src and extends it in one direction),
 * continuing number series, dates, weekdays and months, and copying formulas.
 */
export function fillRange(wb, sheet, src, dest, { copyOnly = false } = {}) {
  const down = dest.r2 > src.r2, up = dest.r1 < src.r1, right = dest.c2 > src.c2, left = dest.c1 < src.c1;
  if (!down && !up && !right && !left) return;
  const vertical = down || up;
  if (area(dest) > 5e6) throw new OpError('This is too much to fill in one go.');
  wb.transact('Fill', () => {
    wb.touchMeta(sheet);
    const lines = vertical ? src.c2 - src.c1 + 1 : src.r2 - src.r1 + 1;
    const n = vertical ? src.r2 - src.r1 + 1 : src.c2 - src.c1 + 1;
    sheet.merges = sheet.merges.filter((m) => !rangesOverlap(m, dest) || rangesOverlap(m, src));
    for (let k = 0; k < lines; k++) {
      const line = [];
      for (let i = 0; i < n; i++) { const r = vertical ? src.r1 + i : src.r1 + k, c = vertical ? src.c1 + k : src.c1 + i; const x = sheet.cell(r, c); line.push({ v: x && x.f === undefined ? x.v : null, f: x ? x.f : undefined, s: sheet.styleIdAt(r, c) }); }
      const gen = copyOnly ? (p) => { const j = ((p % n) + n) % n, x = line[j]; return { ...x, f: x.f !== undefined ? { src: x.f, from: j } : undefined }; } : seriesOf(wb, line);
      const from = vertical ? (down ? src.r2 + 1 : dest.r1) : right ? src.c2 + 1 : dest.c1;
      const to = vertical ? (down ? dest.r2 : src.r1 - 1) : right ? dest.c2 : src.c1 - 1;
      for (let pos = from; pos <= to; pos++) {
        const p = pos - (vertical ? src.r1 : src.c1);
        const x = gen(p);
        const r = vertical ? pos : src.r1 + k, c = vertical ? src.c1 + k : pos;
        let f;
        if (x.f) f = vertical ? shiftFormula(x.f.src, p - x.f.from, 0) : shiftFormula(x.f.src, 0, p - x.f.from);
        wb.setCell(sheet, r, c, { v: f !== undefined ? null : x.v, f, s: x.s });
      }
    }
  });
}

// ---- find and replace -----------------------------------------------------------------------------------------------
/**
 * Every cell that matches. opts: { text, matchCase, wholeCell, inFormulas, allSheets, regex }.
 * Returns [{ sheet, r, c }] in reading order.
 */
export function findAll(wb, opts, fromSheet = wb.sheet) {
  const out = [];
  if (!opts.text) return out;
  const sheets = opts.allSheets ? wb.sheets : [fromSheet];
  const needle = opts.matchCase ? opts.text : opts.text.toLowerCase();
  for (const sheet of sheets) {
    const b = wb.bounds(sheet);
    for (let r = 0; r < b.rows; r++) {
      const row = sheet.rows[r];
      if (!row && !sheet.spill.size) continue;
      for (let c = 0; c < b.cols; c++) {
        const cell = row && row[c];
        let text;
        if (opts.inFormulas && cell && cell.f !== undefined) text = `=${cell.f}`;
        else { const v = wb.valueAt(sheet, r, c); if (v === null) continue; text = displayText(wb, sheet, r, c); }
        const hay = opts.matchCase ? text : text.toLowerCase();
        if (opts.wholeCell ? hay === needle : hay.includes(needle)) out.push({ sheet, r, c });
      }
    }
  }
  return out;
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Replace in the given cells (as found by findAll). Returns how many cells changed. */
export function replaceIn(wb, cells, opts, replacement) {
  let count = 0;
  const re = new RegExp(opts.wholeCell ? `^${escapeRe(opts.text)}$` : escapeRe(opts.text), opts.matchCase ? 'g' : 'gi');
  wb.transact('Replace', () => {
    for (const { sheet, r, c } of cells) {
      const cell = sheet.cell(r, c);
      if (!cell) continue;
      if (cell.f !== undefined) {
        if (!opts.inFormulas) continue;
        const f = cell.f.replace(re, () => replacement);
        if (f === cell.f) continue;
        try { parseFormula(f); } catch { continue; }
        wb.setCell(sheet, r, c, { v: null, f, s: cell.s });
        count++;
      } else if (typeof cell.v === 'string') {
        const t = cell.v.replace(re, () => replacement);
        if (t === cell.v) continue;
        const res = wb.enter(sheet, r, c, t);
        if (!res.ok) wb.setContent(sheet, r, c, t);
        count++;
      } else if (cell.v !== null) {
        const shown = displayText(wb, sheet, r, c);
        const t = shown.replace(re, () => replacement);
        if (t === shown) continue;
        const res = wb.enter(sheet, r, c, t);
        if (!res.ok) wb.setContent(sheet, r, c, t);
        count++;
      }
    }
  });
  return count;
}

// ---- sheets and names -------------------------------------------------------------------------------------------------
export function addSheet(wb, name = wb.freeSheetName(), index = wb.sheets.length) {
  return wb.transact('Add sheet', () => { wb.touchBook(); const s = wb.addSheetRaw(name, index); wb.active = wb.sheets.indexOf(s); return s; });
}
export function deleteSheet(wb, sheet) {
  if (wb.sheets.length < 2) throw new OpError('A workbook needs at least one sheet.');
  wb.transact('Delete sheet', () => {
    wb.touchBook();
    const i = wb.sheets.indexOf(sheet);
    wb.sheets.splice(i, 1);
    wb.active = Math.min(wb.active > i ? wb.active - 1 : wb.active, wb.sheets.length - 1);
  });
}
export function renameSheet(wb, sheet, name) {
  const problem = wb.sheetNameProblem(name, sheet);
  if (problem) throw new OpError(problem);
  if (name === sheet.name) return;
  wb.transact('Rename sheet', () => {
    wb.touchBook();
    const old = sheet.name;
    rewriteAllFormulas(wb, (f) => (f.includes('!') ? renameSheetInFormula(f, old, name) : f));
    sheet.name = name;
  });
}
export function moveSheet(wb, sheet, toIndex) {
  const from = wb.sheets.indexOf(sheet);
  toIndex = Math.max(0, Math.min(wb.sheets.length - 1, toIndex));
  if (from === toIndex) return;
  wb.transact('Move sheet', () => {
    wb.touchBook();
    const activeSheet = wb.sheet;
    wb.sheets.splice(from, 1);
    wb.sheets.splice(toIndex, 0, sheet);
    wb.active = wb.sheets.indexOf(activeSheet);
  });
}
export function duplicateSheet(wb, sheet) {
  return wb.transact('Duplicate sheet', () => {
    wb.touchBook();
    const copy = wb.addSheetRaw(wb.freeSheetName(`${sheet.name} copy`.slice(0, 27)), wb.sheets.indexOf(sheet) + 1);
    wb.touchMeta(copy);
    copy.restoreMeta(sheet.snapshotMeta());
    copy.pivots = copy.pivots.map((p) => ({ ...p }));
    for (let r = 0; r < sheet.rows.length; r++) { const row = sheet.rows[r]; if (row) for (let c = 0; c < row.length; c++) if (row[c]) wb.setCell(copy, r, c, Workbook.snap(row[c])); }
    wb.active = wb.sheets.indexOf(copy);
    return copy;
  });
}
export function setTabColor(wb, sheet, color) { wb.transact('Tab colour', () => { wb.touchMeta(sheet); sheet.tabColor = color || null; }); }
export function setShowGrid(wb, sheet, show) { wb.transact('Gridlines', () => { wb.touchMeta(sheet); sheet.showGrid = !!show; }); }

/** Why a name cannot be used for a named range, or null. */
export function nameProblem(wb, name, except = null) {
  if (!/^[A-Za-z_\\¡-￿][\w.¡-￿]*$/.test(name)) return 'A name starts with a letter or an underscore and has no spaces.';
  if (parseCellName(name) || /^[rc]$/i.test(name) || /^(true|false)$/i.test(name)) return 'This name looks like a cell reference. Choose another one.';
  if (name.length > 255) return 'This name is too long.';
  const other = wb.names.get(name.toLowerCase());
  if (other && other.name.toLowerCase() !== (except || '').toLowerCase()) return 'This name is already in use.';
  return null;
}
/** Create or change a name. `ref` is a formula without "=", usually a range such as Sheet1!$A$1:$B$9. */
export function defineName(wb, name, ref, oldName = null) {
  const problem = nameProblem(wb, name, oldName);
  if (problem) throw new OpError(problem);
  try { parseFormula(ref); } catch (e) { throw new OpError(`What the name refers to cannot be read. ${e.message}`); }
  wb.transact('Define name', () => {
    wb.touchBook();
    if (oldName) wb.names.delete(oldName.toLowerCase());
    wb.names.set(name.toLowerCase(), { name, ref });
  });
}
export function deleteName(wb, name) { wb.transact('Delete name', () => { wb.touchBook(); wb.names.delete(name.toLowerCase()); }); }

// ---- data tools --------------------------------------------------------------------------------------------------------
/** Delete rows that repeat an earlier row in the given columns (absolute column numbers). Returns how many went. */
export function removeDuplicates(wb, sheet, g0, cols, hasHeader) {
  const g = clipToUsed(wb, sheet, g0);
  const first = g.r1 + (hasHeader ? 1 : 0);
  const seen = new Set(), keep = [];
  let removed = 0;
  for (let r = first; r <= g.r2; r++) {
    const k = cols.map((c) => { const v = wb.valueAt(sheet, r, c); return v instanceof FErr ? `e:${v.code}` : v === null ? '' : `${typeof v}:${typeof v === 'string' ? v.toLowerCase() : v}`; }).join('\u0001');
    if (seen.has(k)) removed++; else { seen.add(k); keep.push(r); }
  }
  if (!removed) return 0;
  wb.transact('Remove duplicates', () => {
    const snaps = keep.map((r) => { const out = []; for (let c = g.c1; c <= g.c2; c++) out.push(Workbook.snap(sheet.cell(r, c))); return out; });
    for (let i = 0; first + i <= g.r2; i++) {
      for (let c = g.c1; c <= g.c2; c++) {
        const s = i < keep.length ? snaps[i][c - g.c1] : null;
        wb.setCell(sheet, first + i, c, s ? { v: s.f !== undefined ? null : s.v, f: s.f !== undefined ? shiftFormula(s.f, first + i - keep[i], 0) : undefined, s: s.s } : null);
      }
    }
  });
  return removed;
}
/** Split the texts of one column into the columns to its right at each delimiter. */
export function textToColumns(wb, sheet, g0, delimiter) {
  const g = clipToUsed(wb, sheet, g0);
  let count = 0;
  wb.transact('Text to columns', () => {
    for (let r = g.r1; r <= g.r2; r++) {
      const v = wb.valueAt(sheet, r, g.c1);
      if (typeof v !== 'string' || !v.includes(delimiter)) continue;
      v.split(delimiter).forEach((part, i) => { if (g.c1 + i < MAX_COLS) { const res = wb.enter(sheet, r, g.c1 + i, part.trim()); if (!res.ok) wb.setContent(sheet, r, g.c1 + i, part.trim()); } });
      count++;
    }
  });
  return count;
}
export { quoteSheet };

// ---- lists kept on a sheet -------------------------------------------------------------------------------------------
/** Replace one of a sheet's lists (charts, condFormats, validations) as one step the user can undo. */
export function setSheetList(wb, sheet, key, list, label) {
  if (!['charts', 'condFormats', 'validations'].includes(key)) throw new Error(`Not a sheet list: ${key}`);
  wb.transact(label, () => { wb.touchMeta(sheet); sheet[key] = list; });
}
/** Put a link on a cell, or take it off with an empty address. */
export function setLink(wb, sheet, r, c, url) {
  wb.transact(url ? 'Link' : 'Remove link', () => {
    wb.touchMeta(sheet);
    if (url) sheet.links.set(r * MAX_COLS + c, String(url)); else sheet.links.delete(r * MAX_COLS + c);
  });
}
