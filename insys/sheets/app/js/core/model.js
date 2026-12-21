// The workbook: sheets, cells, styles, recalculation, and undo.
// Nothing in here knows about the screen; the same code runs in the app and in the tests.
import { E, FErr, FArr, RefVal, parseInput } from './values.js';
import { parseFormula, tidyFormula } from './formula.js';
import { ev, finish } from './eval.js';
import { MAX_ROWS, MAX_COLS } from './refs.js';
import { parseFormat } from './numfmt.js';
import './fn-math.js';
import './fn-stat.js';
import './fn-text.js';
import './fn-date.js';
import './fn-lookup.js';
import './fn-fin.js';

const DEPTH_LIMIT = 120;
class Deep { constructor(sheet, r, c, cell) { this.sheet = sheet; this.r = r; this.c = c; this.cell = cell; } }
const spillKey = (r, c) => r * MAX_COLS + c;

export const DEFAULT_COL_WIDTH = 88;
export const DEFAULT_ROW_HEIGHT = 21;

export class Sheet {
  constructor(wb, name) {
    this.wb = wb;
    this.id = wb.nextSheetId++;
    this.name = name;
    this.rows = [];            // rows[r][c] = { v, f, s } ; holes where there is nothing
    this.maxCol = 0;           // no cell sits at or beyond this column
    this.spill = new Map();    // cells filled by an array formula elsewhere: key -> { cell, r, c } of that formula
    this.anchors = new Set();  // the array formulas that currently spill: { cell, r, c }
    this._b = null;
    // everything below is "meta": saved and restored as a whole by undo
    this.colWidths = new Map();
    this.rowHeights = new Map();
    this.hiddenRows = new Map(); // row -> 1 hidden by hand, 2 hidden by the filter
    this.hiddenCols = new Set();
    this.colStyles = new Map();
    this.rowStyles = new Map();
    this.merges = [];
    this.freeze = { rows: 0, cols: 0 };
    this.filter = null;        // { range, cols: { [offset]: criteria } }
    this.condFormats = [];
    this.validations = [];
    this.charts = [];
    this.pivots = [];
    this.links = new Map();    // spillKey -> url
    this.showGrid = true;
    this.defColW = DEFAULT_COL_WIDTH;
    this.defRowH = DEFAULT_ROW_HEIGHT;
    this.tabColor = null;
    this.zoom = 1;
    this.view = { r: 0, c: 0, sel: null }; // where the user was; not part of undo
  }
  cell(r, c) { const row = this.rows[r]; return row ? row[c] : undefined; }
  styleIdAt(r, c) {
    const row = this.rows[r], cell = row && row[c];
    if (cell) return cell.s;
    const rs = this.rowStyles.get(r);
    if (rs !== undefined) return rs;
    return this.colStyles.get(c) || 0;
  }
  styleAt(r, c) { return this.wb.styles[this.styleIdAt(r, c)]; }
  colWidth(c) { return this.hiddenCols.has(c) ? 0 : this.colWidths.get(c) ?? this.defColW; }
  rowHeight(r) { return this.hiddenRows.has(r) ? 0 : this.rowHeights.get(r) ?? this.defRowH; }
  mergeAt(r, c) { for (const m of this.merges) if (r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2) return m; return null; }
  /** The rectangle that holds every cell with content (not formats alone), or null for an empty sheet. */
  usedRange() {
    let r1 = -1, r2 = -1, c1 = Infinity, c2 = -1;
    for (let r = 0; r < this.rows.length; r++) {
      const row = this.rows[r];
      if (!row) continue;
      let any = false;
      for (let c = 0; c < row.length; c++) { const x = row[c]; if (x && (x.f !== undefined || x.v !== null)) { any = true; if (c < c1) c1 = c; if (c > c2) c2 = c; } }
      if (any) { if (r1 < 0) r1 = r; r2 = r; }
    }
    for (const a of this.anchors) { if (!a.cell.sp) continue; if (r1 < 0 || a.r < r1) r1 = a.r; r2 = Math.max(r2, a.r + a.cell.sp.rows - 1); c1 = Math.min(c1, a.c); c2 = Math.max(c2, a.c + a.cell.sp.cols - 1); }
    return r1 < 0 ? null : { r1, c1, r2, c2 };
  }
  snapshotMeta() {
    return {
      colWidths: new Map(this.colWidths), rowHeights: new Map(this.rowHeights), hiddenRows: new Map(this.hiddenRows), hiddenCols: new Set(this.hiddenCols),
      colStyles: new Map(this.colStyles), rowStyles: new Map(this.rowStyles), links: new Map(this.links),
      json: JSON.stringify({ merges: this.merges, freeze: this.freeze, filter: this.filter, condFormats: this.condFormats, validations: this.validations, charts: this.charts, pivots: this.pivots, showGrid: this.showGrid, tabColor: this.tabColor, defColW: this.defColW, defRowH: this.defRowH }),
    };
  }
  restoreMeta(m) {
    this.colWidths = new Map(m.colWidths); this.rowHeights = new Map(m.rowHeights); this.hiddenRows = new Map(m.hiddenRows); this.hiddenCols = new Set(m.hiddenCols);
    this.colStyles = new Map(m.colStyles); this.rowStyles = new Map(m.rowStyles); this.links = new Map(m.links);
    Object.assign(this, JSON.parse(m.json));
  }
}

const STYLE_KEYS = ['bold', 'italic', 'underline', 'strike', 'font', 'size', 'color', 'fill', 'align', 'valign', 'wrap', 'indent', 'rotate', 'fmt', 'border', 'unlocked'];
function cleanStyle(st) {
  const out = {};
  for (const k of STYLE_KEYS) {
    let v = st[k];
    if (v === undefined || v === null || v === false || v === '' || (k === 'fmt' && v === 'General') || (k === 'indent' && !v) || (k === 'rotate' && !v)) continue;
    if (k === 'border') {
      const b = {};
      for (const side of ['t', 'r', 'b', 'l']) if (v[side] && v[side].style && v[side].style !== 'none') b[side] = { style: v[side].style, color: v[side].color || '#000000' };
      if (!Object.keys(b).length) continue;
      v = b;
    }
    out[k] = v;
  }
  return out;
}

export class Workbook {
  constructor() {
    this.nextSheetId = 1;
    this.sheets = [];
    this.styles = [Object.freeze({})];
    this.styleIds = new Map([['{}', 0]]);
    this.mergeCache = new Map();
    this.names = new Map();     // lower-case name -> { name, ref, comment }
    this.gen = 1;
    this.depth = 0;
    this.lookupCache = new Map();
    this.caches = new Map();    // anything worked out from values, thrown away on every recalculation
    this.circular = false;
    this.tx = null;
    this.undoStack = [];
    this.redoStack = [];
    this.listeners = new Set();
    this.dirty = false;
    this.calcMs = 0;
    this.fileLabel = '';
    this.addSheetRaw('Sheet1');
    this.active = 0;
  }
  static blank() { return new Workbook(); }
  get sheet() { return this.sheets[this.active] || this.sheets[0]; }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(what = {}) { for (const fn of this.listeners) fn(what); }

  // ---- sheets ---------------------------------------------------------------------------------------
  addSheetRaw(name, index = this.sheets.length) {
    const sheet = new Sheet(this, name);
    this.sheets.splice(index, 0, sheet);
    return sheet;
  }
  sheetByName(name) { const n = String(name).toLowerCase(); return this.sheets.find((s) => s.name.toLowerCase() === n); }
  sheetById(id) { return this.sheets.find((s) => s.id === id); }
  freeSheetName(base = 'Sheet') {
    for (let i = this.sheets.length + (base === 'Sheet' ? 1 : 0), first = true; ; i++, first = false) {
      const name = base === 'Sheet' ? `Sheet${i}` : first ? base : `${base} (${i - this.sheets.length + 1})`;
      if (!this.sheetByName(name)) return name;
    }
  }
  /** Why a sheet name cannot be used, or null when it is fine. */
  sheetNameProblem(name, except = null) {
    if (!name || !name.trim()) return 'Type a name for the sheet.';
    if (name.length > 31) return 'A sheet name can have 31 characters at most.';
    if (/[\\/?*[\]:]/.test(name)) return 'A sheet name cannot contain  \\ / ? * [ ] or :';
    if (name.startsWith("'") || name.endsWith("'")) return "A sheet name cannot begin or end with an apostrophe.";
    const other = this.sheetByName(name);
    if (other && other !== except) return 'Another sheet already has this name.';
    return null;
  }

  // ---- styles ----------------------------------------------------------------------------------------
  styleId(style) {
    const clean = cleanStyle(style);
    const key = JSON.stringify(clean, STYLE_KEYS.concat(['t', 'r', 'b', 'l', 'style']));
    let id = this.styleIds.get(key);
    if (id === undefined) { id = this.styles.length; this.styles.push(Object.freeze(clean)); this.styleIds.set(key, id); }
    return id;
  }
  /** The style `id` with `patch` laid over it. A patch value of null removes that property. */
  mergeStyle(id, patch, patchKey) {
    const ck = `${id}|${patchKey}`;
    let out = this.mergeCache.get(ck);
    if (out !== undefined) return out;
    const base = this.styles[id], st = { ...base };
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'border') {
        if (v === null) delete st.border;
        else { const b = { ...(base.border || {}) }; for (const [side, val] of Object.entries(v)) { if (val === null) delete b[side]; else b[side] = val; } st.border = b; }
      } else if (v === null) delete st[k]; else st[k] = v;
    }
    out = this.styleId(st);
    if (this.mergeCache.size > 20000) this.mergeCache.clear();
    this.mergeCache.set(ck, out);
    return out;
  }

  // ---- reading values ------------------------------------------------------------------------------------
  /** The value of a cell: a number, text, TRUE/FALSE, an error object, or null when it is empty. */
  valueAt(sheet, r, c) {
    const row = sheet.rows[r], cell = row && row[c];
    if (cell) {
      if (cell.f !== undefined) {
        if (cell.g !== this.gen) { if (cell.busy) { this.circular = true; return E.CIRC; } this.compute(sheet, r, c, cell); }
        return cell.v;
      }
      if (cell.v !== null) return cell.v;
    }
    return sheet.spill.size ? this.spillValue(sheet, r, c) : null;
  }
  spillValue(sheet, r, c) {
    const key = spillKey(r, c);
    const e = sheet.spill.get(key);
    if (!e) return null;
    const a = e.cell;
    if (a.g !== this.gen) {
      if (a.busy) { this.circular = true; return E.CIRC; }
      this.compute(sheet, e.r, e.c, a);
      const again = sheet.spill.get(key);
      if (!again || again.cell !== a) return again ? this.spillValue(sheet, r, c) : null;
    }
    if (!a.arr) return null;
    const v = a.arr.get(r - e.r, c - e.c);
    return v === null || v === undefined ? 0 : v;
  }
  formulaAt(sheet, r, c) { const cell = sheet.cell(r, c); return cell && cell.f !== undefined ? cell.f : null; }
  rowHiddenKind(sheet, r) { return sheet.hiddenRows.get(r) || 0; }
  /** How far the sheet's content reaches: { rows, cols } counts. */
  bounds(sheet) {
    if (sheet._b) return sheet._b;
    let rows = sheet.rows.length, cols = sheet.maxCol;
    for (const a of sheet.anchors) { if (!a.cell.sp) continue; rows = Math.max(rows, a.r + a.cell.sp.rows); cols = Math.max(cols, a.c + a.cell.sp.cols); }
    return (sheet._b = { rows, cols });
  }
  /** Call cb(value, r, c) for each value in a reference that is not empty. Stops when cb returns something truthy. */
  scan(ref, cb) {
    const sheet = ref.sheet, rows = sheet.rows, gen = this.gen;
    const b = this.bounds(sheet);
    const r2 = Math.min(ref.r2, b.rows - 1), c2 = Math.min(ref.c2, b.cols - 1);
    const hasSpill = sheet.spill.size > 0;
    for (let r = ref.r1; r <= r2; r++) {
      const row = rows[r];
      if (!row && !hasSpill) continue;
      const end = hasSpill ? c2 : Math.min(c2, row.length - 1);
      for (let c = ref.c1; c <= end; c++) {
        const cell = row && row[c];
        let v;
        if (cell && cell.f !== undefined) {
          if (cell.g !== gen) { if (cell.busy) { this.circular = true; v = E.CIRC; } else { this.compute(sheet, r, c, cell); v = cell.v; } } else v = cell.v;
        } else if (cell && cell.v !== null) v = cell.v;
        else if (hasSpill) v = this.spillValue(sheet, r, c);
        else continue;
        if (v === null || v === undefined) continue;
        const stop = cb(v, r, c);
        if (stop) return stop;
      }
    }
    return undefined;
  }
  spillRange(sheet, r, c) {
    const cell = sheet.cell(r, c);
    if (cell && cell.f !== undefined && cell.g !== this.gen && !cell.busy) this.compute(sheet, r, c, cell);
    return cell && cell.sp ? { r1: r, c1: c, r2: r + cell.sp.rows - 1, c2: c + cell.sp.cols - 1 } : null;
  }
  /** The value of a defined name. */
  evalName(name, sheetName, ctx) {
    const def = this.names.get(name.toLowerCase());
    if (!def) return E.NAME;
    if (def.ast === undefined) { try { def.ast = parseFormula(def.ref); } catch { def.ast = null; } }
    if (!def.ast) return E.NAME;
    if ((ctx.nameDepth || 0) > 20) return E.CIRC;
    const sheet = sheetName ? this.sheetByName(sheetName) : ctx.sheet;
    if (!sheet) return E.REF;
    return ev(def.ast, { wb: this, sheet, r: ctx.r, c: ctx.c, scope: null, nameDepth: (ctx.nameDepth || 0) + 1 });
  }
  /** Work out a formula given as text, as if it stood in cell (r, c) of `sheet`. Used by rules and charts. */
  evalText(src, sheet, r = 0, c = 0) {
    let ast = this.caches.get(`ast:${src}`);
    if (ast === undefined) { try { ast = parseFormula(src); } catch { ast = null; } this.caches.set(`ast:${src}`, ast); }
    if (!ast) return E.NAME;
    try { this.depth = 0; return ev(ast, { wb: this, sheet, r, c, scope: null }); } catch (e) { if (e instanceof FErr) return e; if (e instanceof Deep) return E.CIRC; throw e; }
  }

  // ---- recalculation ---------------------------------------------------------------------------------------
  compute(sheet, r, c, cell) {
    let ast = cell.ast;
    if (ast === undefined) { try { ast = parseFormula(cell.f); } catch { ast = null; } cell.ast = ast; }
    if (ast === null) { cell.g = this.gen; if (cell.v === null || cell.v === undefined) cell.v = E.NAME; return; }
    if (this.depth >= DEPTH_LIMIT) throw new Deep(sheet, r, c, cell);
    cell.busy = true;
    this.depth++;
    let v;
    try { v = finish(ev(ast, { wb: this, sheet, r, c, scope: null })); } finally { cell.busy = false; this.depth--; }
    cell.g = this.gen;
    if (v instanceof FArr) v = this.setSpill(sheet, r, c, cell, v);
    else if (cell.sp) this.clearSpill(sheet, cell);
    cell.v = v;
  }
  setSpill(sheet, r, c, cell, a) {
    const { rows, cols } = a;
    let blocked = r + rows > MAX_ROWS || c + cols > MAX_COLS;
    for (let i = 0; i < rows && !blocked; i++) {
      const row = sheet.rows[r + i];
      for (let j = 0; j < cols; j++) {
        if (i === 0 && j === 0) continue;
        const x = row && row[c + j];
        if (x && (x.f !== undefined || x.v !== null)) { blocked = true; break; }
        const e = sheet.spill.get(spillKey(r + i, c + j));
        if (e && e.cell !== cell) { blocked = true; break; }
      }
    }
    if (blocked) { if (cell.sp) this.clearSpill(sheet, cell); cell.arr = null; return E.SPILL; }
    if (!cell.sp || cell.sp.rows !== rows || cell.sp.cols !== cols || cell.anchor.r !== r || cell.anchor.c !== c) {
      if (cell.sp) this.clearSpill(sheet, cell);
      const anchor = { cell, r, c };
      cell.anchor = anchor;
      cell.sp = { rows, cols };
      sheet.anchors.add(anchor);
      for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) if (i || j) sheet.spill.set(spillKey(r + i, c + j), anchor);
      sheet._b = null;
      this.spillChanged = true;
    }
    cell.arr = a;
    const v = a.data[0];
    return v === null || v === undefined ? 0 : v;
  }
  clearSpill(sheet, cell) {
    const a = cell.anchor;
    if (a && cell.sp) {
      for (let i = 0; i < cell.sp.rows; i++) for (let j = 0; j < cell.sp.cols; j++) { const k = spillKey(a.r + i, a.c + j); if (sheet.spill.get(k) === a) sheet.spill.delete(k); }
      sheet.anchors.delete(a);
    }
    cell.sp = null; cell.arr = null; cell.anchor = null;
    sheet._b = null;
    this.spillChanged = true;
  }
  /** Work out one cell from the top, without running out of stack on very long chains of formulas. */
  ensureTop(sheet, r, c, cell) {
    const stack = [[sheet, r, c, cell]], waiting = new Set([cell]);
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top[3].g === this.gen) { waiting.delete(top[3]); stack.pop(); continue; }
      this.depth = 0;
      try { this.compute(top[0], top[1], top[2], top[3]); waiting.delete(top[3]); stack.pop(); } catch (e) {
        if (!(e instanceof Deep)) throw e;
        if (waiting.has(e.cell) || stack.length > 200000) { e.cell.v = E.CIRC; e.cell.g = this.gen; this.circular = true; } else { waiting.add(e.cell); stack.push([e.sheet, e.r, e.c, e.cell]); }
      }
    }
  }
  recalc() {
    const t0 = Date.now();
    this.circular = false;
    this.caches.clear();
    // forget the spill areas of array formulas that are gone or have moved
    for (const sheet of this.sheets) {
      while (sheet.rows.length && (!sheet.rows[sheet.rows.length - 1] || !sheet.rows[sheet.rows.length - 1].length)) sheet.rows.length--;
      let mc = 0;
      for (let r = 0; r < sheet.rows.length; r++) { const row = sheet.rows[r]; if (row && row.length > mc) mc = row.length; }
      sheet.maxCol = mc;
      for (const a of [...sheet.anchors]) if (sheet.cell(a.r, a.c) !== a.cell || a.cell.f === undefined) this.clearSpill(sheet, a.cell);
      sheet._b = null;
    }
    for (let pass = 0; pass < 8; pass++) {
      this.gen++;
      this.lookupCache.clear();
      this.spillChanged = false;
      for (const sheet of this.sheets) {
        const rows = sheet.rows;
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          if (!row) continue;
          for (let c = 0; c < row.length; c++) { const cell = row[c]; if (cell && cell.f !== undefined && cell.g !== this.gen) this.ensureTop(sheet, r, c, cell); }
        }
      }
      if (!this.spillChanged) break;
    }
    this.depth = 0;
    this.calcMs = Date.now() - t0;
  }

  // ---- changing things, with undo ---------------------------------------------------------------------------
  /**
   * Run `fn` as one step the user can undo. Everything changed through the methods below is recorded.
   * Returns what fn returns. If fn throws, the changes made so far are taken back.
   */
  transact(label, fn, opts = {}) {
    if (this.tx) return fn(this.tx); // already inside a step: join it
    const tx = { label, steps: [], metaBefore: new Map(), metaAfter: new Map(), bookBefore: null, bookAfter: null, selBefore: opts.sel || null, selAfter: null };
    this.tx = tx;
    let result;
    try { result = fn(tx); } catch (e) {
      this.tx = null;
      this.revert(tx);
      this.recalc();
      throw e;
    }
    this.tx = null;
    for (const id of tx.metaBefore.keys()) { const s = this.sheetById(id) || tx.sheetRefs?.get(id); if (s) tx.metaAfter.set(id, s.snapshotMeta()); }
    if (tx.bookBefore) tx.bookAfter = this.snapshotBook();
    const changed = tx.steps.length || tx.metaBefore.size || tx.bookBefore;
    if (changed) {
      if (!opts.noUndo) { this.undoStack.push(tx); if (this.undoStack.length > 200) this.undoStack.shift(); this.redoStack.length = 0; }
      this.dirty = true;
      this.recalc();
      this.emit({ type: 'change', label });
    }
    return result;
  }
  snapshotBook() { return { sheets: this.sheets.slice(), sheetNames: this.sheets.map((s) => s.name), names: [...this.names.values()].map((n) => ({ name: n.name, ref: n.ref, comment: n.comment })), active: this.active }; }
  restoreBook(b) {
    this.sheets = b.sheets.slice();
    this.sheets.forEach((s, i) => { s.name = b.sheetNames[i]; });
    this.names = new Map(b.names.map((n) => [n.name.toLowerCase(), { ...n }]));
    this.active = Math.min(b.active, this.sheets.length - 1);
  }
  /** Call before changing a sheet's widths, merges, filter, charts and so on. */
  touchMeta(sheet) {
    if (!this.tx) throw new Error('touchMeta outside a transaction');
    if (!this.tx.metaBefore.has(sheet.id)) { this.tx.metaBefore.set(sheet.id, sheet.snapshotMeta()); (this.tx.sheetRefs ||= new Map()).set(sheet.id, sheet); }
  }
  /** Call before adding, removing, renaming or reordering sheets, or changing defined names. */
  touchBook() {
    if (!this.tx) throw new Error('touchBook outside a transaction');
    if (!this.tx.bookBefore) this.tx.bookBefore = this.snapshotBook();
  }
  static snap(cell) { return cell ? { v: cell.v, f: cell.f, s: cell.s } : null; }
  put(sheet, r, c, snap) {
    let row = sheet.rows[r];
    if (!snap || (snap.f === undefined && (snap.v === null || snap.v === undefined) && !snap.s && !sheet.rowStyles.has(r) && !sheet.colStyles.has(c))) {
      if (row && row[c] !== undefined) {
        row[c] = undefined;
        let n = row.length;
        while (n && row[n - 1] === undefined) n--;
        row.length = n;
      }
    } else {
      if (!row) row = sheet.rows[r] = [];
      row[c] = { v: snap.v === undefined ? null : snap.v, f: snap.f, s: snap.s || 0 };
      if (c >= sheet.maxCol) sheet.maxCol = c + 1;
    }
    sheet._b = null;
  }
  /** Replace a cell. `next` is { v, f, s } or null for no cell. */
  setCell(sheet, r, c, next) {
    if (!this.tx) throw new Error('setCell outside a transaction');
    if (r < 0 || c < 0 || r >= MAX_ROWS || c >= MAX_COLS) return;
    const before = Workbook.snap(sheet.cell(r, c));
    this.put(sheet, r, c, next);
    const after = Workbook.snap(sheet.cell(r, c));
    if (before === null && after === null) return;
    this.tx.steps.push({ t: 'cell', sheet, r, c, b: before, a: after });
  }
  /** Keep the style, change the content. */
  setContent(sheet, r, c, v, f) {
    this.setCell(sheet, r, c, { v: f !== undefined ? null : v, f, s: sheet.styleIdAt(r, c) });
  }
  setStyleId(sheet, r, c, s) {
    const cell = sheet.cell(r, c);
    if (cell) { if (cell.s !== s) this.setCell(sheet, r, c, { v: cell.v, f: cell.f, s }); } else this.setCell(sheet, r, c, { v: null, s });
  }
  // raw moves of whole rows and columns (the callers also fix formulas and meta)
  spliceRows(sheet, at, del, ins) {
    const rows = sheet.rows;
    if (rows.length < at + del) rows.length = at + del;
    const saved = rows.splice(at, del, ...new Array(ins));
    this.tx.steps.push({ t: 'rows', sheet, at, del, ins, saved });
    sheet._b = null;
  }
  spliceCols(sheet, at, del, ins) {
    const saved = new Map();
    const rows = sheet.rows;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (!row || row.length <= at) continue;
      const gone = row.splice(at, del, ...new Array(ins));
      if (gone.some((x) => x !== undefined)) saved.set(r, gone);
      let n = row.length;
      while (n && row[n - 1] === undefined) n--;
      row.length = n;
    }
    sheet.maxCol = Math.min(MAX_COLS, sheet.maxCol + ins);
    this.tx.steps.push({ t: 'cols', sheet, at, del, ins, saved });
    sheet._b = null;
  }
  revert(tx) {
    for (let i = tx.steps.length - 1; i >= 0; i--) {
      const s = tx.steps[i];
      if (s.t === 'cell') this.put(s.sheet, s.r, s.c, s.b);
      else if (s.t === 'rows') { if (s.sheet.rows.length < s.at + s.ins) s.sheet.rows.length = s.at + s.ins; s.sheet.rows.splice(s.at, s.ins, ...s.saved); s.sheet._b = null; }
      else if (s.t === 'cols') {
        const rows = s.sheet.rows;
        const trim = (row) => { let n = row.length; while (n && row[n - 1] === undefined) n--; row.length = n; };
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          if (!row || row.length <= s.at) continue;
          row.splice(s.at, s.ins, ...(s.saved.get(r) || new Array(s.del)));
          trim(row);
        }
        for (const [r, gone] of s.saved) { // rows that ended up with nothing from this column onwards
          let row = rows[r];
          if (row && row.length > s.at && row.slice(s.at, s.at + s.del).some((x, i) => x !== undefined && x === gone[i])) continue;
          if (!row) row = rows[r] = [];
          if (row.length < s.at) row.length = s.at;
          if (row.length === s.at) { row.push(...gone); trim(row); }
        }
        s.sheet._b = null;
      }
    }
    if (tx.bookBefore) this.restoreBook(tx.bookBefore);
    for (const [id, m] of tx.metaBefore) { const sh = tx.sheetRefs && tx.sheetRefs.get(id); if (sh) sh.restoreMeta(m); }
  }
  replay(tx) {
    for (const s of tx.steps) {
      if (s.t === 'cell') this.put(s.sheet, s.r, s.c, s.a);
      else if (s.t === 'rows') { if (s.sheet.rows.length < s.at + s.del) s.sheet.rows.length = s.at + s.del; s.sheet.rows.splice(s.at, s.del, ...new Array(s.ins)); s.sheet._b = null; }
      else if (s.t === 'cols') {
        for (const row of s.sheet.rows) { if (row && row.length > s.at) { row.splice(s.at, s.del, ...new Array(s.ins)); let n = row.length; while (n && row[n - 1] === undefined) n--; row.length = n; } }
        s.sheet.maxCol = Math.min(MAX_COLS, s.sheet.maxCol + s.ins);
        s.sheet._b = null;
      }
    }
    if (tx.bookAfter) this.restoreBook(tx.bookAfter);
    for (const [id, m] of tx.metaAfter) { const sh = tx.sheetRefs.get(id); if (sh) sh.restoreMeta(m); }
  }
  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  undo() {
    const tx = this.undoStack.pop();
    if (!tx) return null;
    this.revert(tx);
    this.redoStack.push(tx);
    this.afterHistory(tx, 'undo');
    return tx;
  }
  redo() {
    const tx = this.redoStack.pop();
    if (!tx) return null;
    this.replay(tx);
    this.undoStack.push(tx);
    this.afterHistory(tx, 'redo');
    return tx;
  }
  afterHistory(tx, type) {
    this.dirty = true;
    this.recalc();
    this.emit({ type, label: tx.label, tx });
  }

  // ---- typing into a cell ---------------------------------------------------------------------------------------
  /**
   * Put what a person typed into a cell. Returns { ok: true } or { ok: false, message } when a formula cannot be read.
   * Must be called inside transact().
   */
  enter(sheet, r, c, text) {
    const sid = sheet.styleIdAt(r, c), st = this.styles[sid];
    if (text === '' || text === null || text === undefined) { this.setCell(sheet, r, c, { v: null, s: sid }); return { ok: true }; }
    if (st.fmt === '@') { this.setCell(sheet, r, c, { v: String(text), s: sid }); return { ok: true }; }
    const p = parseInput(String(text));
    if (p.f !== undefined) {
      try { parseFormula(p.f); } catch (e) { return { ok: false, message: e.message || 'This formula cannot be read.' }; }
      this.setCell(sheet, r, c, { v: null, f: tidyFormula(p.f), s: sid });
      return { ok: true };
    }
    let { v } = p, s = sid;
    if (typeof v === 'number') {
      const isPct = st.fmt && /%/.test(st.fmt) && parseFormat(st.fmt).sections[0].pct;
      if (isPct && !p.fmt) v /= 100;
      if (p.fmt && (!st.fmt || st.fmt === 'General')) s = this.mergeStyle(sid, { fmt: p.fmt }, `fmt:${p.fmt}`);
    }
    this.setCell(sheet, r, c, { v, s });
    return { ok: true };
  }
}
export { RefVal, FArr, E };
