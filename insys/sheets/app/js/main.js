// InSys Sheets: the window. This file ties the workbook, the grid, the cell editor,
// the toolbar, the menus and the files together.
import { Workbook } from './core/model.js';
import * as ops from './core/ops.js';
import { OpError } from './core/ops.js';
import { MAX_ROWS, MAX_COLS, cellName, colName, colIndex, rangeName, parseRangeName, sheetRangeName } from './core/refs.js';
import { RefVal, FErr, todaySerial, nowSerial } from './core/values.js';
import { formatValue, changeDecimals, editText } from './core/numfmt.js';
import { shiftFormula } from './core/formula.js';
import { readXlsx, FileError } from './core/xlsx-read.js';
import { writeXlsx } from './core/xlsx-write.js';
import { readCsv, writeCsv, decodeText } from './core/csv.js';
import { validationAt, isValid, validationMessage, listItems, condFormatAt } from './core/rules.js';
import { chartData } from './core/chart.js';
import { renderChart } from './chartview.js';
import { pivotAt, refreshPivot, deletePivot } from './core/pivot.js';
import { Grid } from './grid.js';
import { Editor } from './editor.js';
import { ChartLayer } from './chartlayer.js';
import { FN_INFO, FN_CATEGORIES } from './fninfo.js';
import { h, toast, busy, isBusy, showMenu, closeMenu, menuOpen, dialog, alertBox, confirmBox, formDialog } from './ui.js';
import { applyIcons } from './icons.js';
import { native, pickFiles, saveFile, readClipboardText, writeClipboardText } from './platform.js';
import * as dlg from './dialogs.js';
import { keepOneRow } from '../vendor/suite/overflow.js';
import { parseRanges, formatRanges, toBlocks } from '../vendor/suite/ranges.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(`insys.sheets.${key}`); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`insys.sheets.${key}`, JSON.stringify(value)); } catch { /* private mode */ } },
};

export const NUM_FORMATS = [
  ['General', 'General'], ['Number', '0.00'], ['Thousands', '#,##0'], ['Currency', '$#,##0.00'],
  ['Accounting', '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)'], ['Short date', 'm/d/yyyy'], ['Long date', 'dddd, mmmm d, yyyy'],
  ['Time', 'h:mm:ss AM/PM'], ['Date and time', 'm/d/yyyy h:mm'], ['Percent', '0.00%'], ['Fraction', '# ?/?'], ['Scientific', '0.00E+00'], ['Text', '@'],
];
export const FONTS = ['Calibri', 'Arial', 'Helvetica', 'Segoe UI', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Times New Roman', 'Georgia', 'Cambria', 'Garamond', 'Courier New', 'Consolas'];
const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];
export const SWATCHES = [
  '#000000', '#434343', '#666666', '#999999', '#b7b7b7', '#cccccc', '#d9d9d9', '#efefef', '#f3f3f3', '#ffffff',
  '#980000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff', '#4a86e8', '#0000ff', '#9900ff', '#ff00ff',
  '#e6b8af', '#f4cccc', '#fce5cd', '#fff2cc', '#d9ead3', '#d0e0e3', '#c9daf8', '#cfe2f3', '#d9d2e9', '#ead1dc',
  '#cc4125', '#e06666', '#f6b26b', '#ffd966', '#93c47d', '#76a5af', '#6d9eeb', '#6fa8dc', '#8e7cc3', '#c27ba0',
  '#85200c', '#990000', '#b45f06', '#bf9000', '#38761d', '#134f5c', '#1155cc', '#0b5394', '#351c75', '#741b47',
];

const state = {
  wb: Workbook.blank(), path: null, name: 'Book1', kind: 'xlsx', delimiter: ',', bookNo: 1,
  clip: null, painter: null, warnings: [],
  lastColor: '#d93025', lastFill: '#fff2cc',
  find: { opts: { text: '', matchCase: false, wholeCell: false, inFormulas: false, allSheets: false }, hits: [], at: -1 },
};

const app = {
  state, actions: {}, grid: null, editor: null, charts: null,
  wb: () => state.wb,
  readOnlyNow: () => false,
  on: {},
};
const wb = () => state.wb;
const sheet = () => state.wb.sheet;
let grid, editor, charts;

/** Run something that changes the workbook; a refusal (for example "merged cells cannot be sorted") is shown, not thrown. */
function act(fn) {
  try { return fn(); } catch (e) {
    if (e instanceof OpError) { toast(e.message, { error: true }); return undefined; }
    console.error(e);
    toast(`Something went wrong: ${e.message || e}`, { error: true });
    return undefined;
  }
}
const range = () => grid.primary();
const active = () => grid.sel.active;
const activeStyle = () => sheet().styleAt(active().r, active().c);
const isOneCell = (g) => { const m = sheet().mergeAt(g.r1, g.c1); return (g.r1 === g.r2 && g.c1 === g.c2) || !!(m && m.r1 === g.r1 && m.c1 === g.c1 && m.r2 === g.r2 && m.c2 === g.c2); };
const fullCols = (g) => g.r1 === 0 && g.r2 === MAX_ROWS - 1;
const fullRows = (g) => g.c1 === 0 && g.c2 === MAX_COLS - 1;
const focusGrid = () => $('gridHost').focus({ preventScroll: true });
const isTyping = () => { const a = document.activeElement; return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable); };
const dialogOpen = () => !!$('dialogs').firstElementChild;
/** Finish an edit in progress. False when the entry was refused and the editor stays open. */
const settle = () => !editor.active || editor.commit({});

/** The block of filled cells around a cell: what Excel calls the current region. */
function regionAround(r, c) {
  const s = sheet(), b = wb().bounds(s);
  const g = { r1: r, c1: c, r2: r, c2: c };
  const has = (rr, cc) => rr >= 0 && cc >= 0 && rr < b.rows && cc < b.cols && wb().valueAt(s, rr, cc) !== null;
  for (let grew = true, guard = 0; grew && guard < 100000; guard++) {
    grew = false;
    const rowHas = (rr) => { for (let cc = Math.max(0, g.c1 - 1); cc <= g.c2 + 1; cc++) if (has(rr, cc)) return true; return false; };
    const colHas = (cc) => { for (let rr = Math.max(0, g.r1 - 1); rr <= g.r2 + 1; rr++) if (has(rr, cc)) return true; return false; };
    if (rowHas(g.r2 + 1)) { g.r2++; grew = true; }
    if (g.r1 > 0 && rowHas(g.r1 - 1)) { g.r1--; grew = true; }
    if (colHas(g.c2 + 1)) { g.c2++; grew = true; }
    if (g.c1 > 0 && colHas(g.c1 - 1)) { g.c1--; grew = true; }
  }
  return g;
}
/** The range a data command works on: the selection when it is more than one cell, else the region around the active cell. */
function dataRange() {
  const g = range();
  if (!isOneCell(g)) return ops.clipToUsed(wb(), sheet(), g);
  return regionAround(active().r, active().c);
}
/** Does the first row of a block look like headings (text above numbers or dates)? */
function looksLikeHeader(g) {
  const s = sheet();
  if (g.r2 <= g.r1) return false;
  let textTop = 0, differs = 0;
  for (let c = g.c1; c <= g.c2; c++) {
    const top = wb().valueAt(s, g.r1, c), next = wb().valueAt(s, g.r1 + 1, c);
    if (typeof top === 'string') textTop++;
    if (typeof top === 'string' && next !== null && typeof next !== 'string') differs++;
    if (top !== null && typeof top !== 'string') return false;
  }
  return textTop > 0 && (differs > 0 || s.styleAt(g.r1, g.c1).bold || (s.filter && s.filter.range.r1 === g.r1));
}
Object.assign(app, { act, range, active, dataRange, regionAround, looksLikeHeader, focusGrid, isOneCell, NUM_FORMATS, FONTS, SWATCHES });

// ---- the workbook in the window -------------------------------------------------------------------------------------
let unlisten = null;
function setWorkbook(book, { path = null, name, kind = 'xlsx', delimiter = ',', warnings = [] }) {
  if (editor.active) editor.cancel();
  if (unlisten) unlisten();
  Object.assign(state, { wb: book, path, name, kind, delimiter, warnings, clip: null, painter: null });
  state.find.hits = []; state.find.at = -1;
  grid.clipRange = null;
  unlisten = book.on(onChange);
  charts.selected = null;
  restoreView();
  showWarnings();
  refresh();
  focusGrid();
}
function saveView() { const s = sheet(); s.view = { r: grid.scroll.r, c: grid.scroll.c, sel: { ...grid.sel.active }, ranges: grid.sel.ranges.map((g) => ({ ...g })) }; }
function restoreView() {
  const s = sheet(), v = s.view || {};
  grid.scroll = { r: v.r || 0, c: v.c || 0 };
  const a = v.sel || { r: 0, c: 0 };
  grid.sel = { ranges: (v.ranges || [{ r1: a.r, c1: a.c, r2: a.r, c2: a.c }]).map((g) => ({ ...g })), active: { r: a.r, c: a.c }, anchor: { r: a.r, c: a.c }, focus: { r: a.r, c: a.c } };
  grid.normalize();
  grid.invalidate();
}
function activateSheet(index, { keepEditor = false } = {}) {
  const book = wb();
  if (index < 0 || index >= book.sheets.length || index === book.active) return;
  if (!keepEditor && !settle()) return;
  const typingIn = editor.active ? editor.input : null;
  saveView();
  book.active = index;
  restoreView();
  charts.selected = null;
  refresh();
  if (editor.active) {
    // on another sheet the cell's own box is out of sight, so typing carries on in the formula bar (and back)
    const now = editor.input;
    if (now !== typingIn) { now.value = typingIn.value; now.focus(); now.setSelectionRange(typingIn.selectionStart, typingIn.selectionEnd); }
    editor.place(); editor.refresh();
  } else focusGrid();
}
function onChange(what) {
  const book = wb();
  if (what.type === 'change') {
    const tx = book.undoStack[book.undoStack.length - 1];
    if (tx && !tx.ui) tx.ui = { sheetId: sheet().id, sel: JSON.parse(JSON.stringify(grid.sel)) };
  } else if (what.tx && what.tx.ui) {
    const i = book.sheets.findIndex((s) => s.id === what.tx.ui.sheetId);
    if (i >= 0 && i !== book.active) { saveView(); book.active = i; restoreView(); }
    if (i >= 0) { grid.sel = JSON.parse(JSON.stringify(what.tx.ui.sel)); grid.normalize(); grid.reveal(grid.sel.active.r, grid.sel.active.c); }
  }
  if (book.active >= book.sheets.length) book.active = book.sheets.length - 1;
  grid.normalize();
  if (state.clip && state.clip.cut && what.type !== 'change') { state.clip = null; grid.clipRange = null; }
  refresh();
}

/** Bring everything on screen in line with the workbook. */
function refresh() {
  const book = wb();
  grid.widths.clear();
  grid.invalidate();
  document.title = `${state.name}${book.dirty ? ' •' : ''} - InSys Sheets`;
  $('docName').textContent = `${state.name}${book.dirty ? ' •' : ''}`;
  $('docName').title = state.path || state.name;
  if (native) native.setState({ title: state.name, dirty: !!book.dirty, path: state.path, hasDoc: true });
  $('btnUndo').disabled = !book.canUndo; $('btnRedo').disabled = !book.canRedo;
  const u = book.undoStack[book.undoStack.length - 1], r = book.redoStack[book.redoStack.length - 1];
  $('btnUndo').title = u ? `Undo ${u.label}` : 'Undo'; $('btnRedo').title = r ? `Redo ${r.label}` : 'Redo';
  renderTabs();
  charts.render();
  updateSelectionUi();
  renderNames();
}
function updateSelectionUi() {
  const s = sheet(), a = active(), st = s.styleAt(a.r, a.c), g = range();
  const on = (id, v) => $(id).classList.toggle('on', !!v);
  on('btnBold', st.bold); on('btnItalic', st.italic); on('btnUnderline', st.underline); on('btnStrike', st.strike);
  on('btnLeft', st.align === 'left'); on('btnCenter', st.align === 'center'); on('btnRight', st.align === 'right');
  on('btnWrap', st.wrap); on('btnMerge', !!s.mergeAt(a.r, a.c)); on('btnFilter', !!s.filter); on('btnPaint', !!state.painter);
  setSelect($('fontName'), st.font || 'Calibri');
  setSelect($('fontSize'), String(st.size || 11));
  const fmt = st.fmt || 'General';
  setSelect($('numFmt'), NUM_FORMATS.some(([, code]) => code === fmt) ? fmt : '__custom', 'Custom');
  $('btnTextColor').style.setProperty('--swatch', state.lastColor);
  $('btnFill').style.setProperty('--swatch', state.lastFill);
  // name box: a defined name when the selection is exactly that range
  if (document.activeElement !== $('nameBox')) {
    let label = cellName(a.r, a.c);
    const here = sheetRangeName(s.name, g, true);
    for (const n of wb().names.values()) if (n.ref === here) { label = n.name; break; }
    $('nameBox').value = label;
  }
  if (!editor.active) {
    const f = wb().formulaAt(s, a.r, a.c);
    $('fxInput').value = f !== null ? `=${f}` : editTextOf(s, a.r, a.c);
  }
  $('zoomLabel').textContent = `${Math.round((s.zoom || 1) * 100)}%`;
  updateStatus();
}
const editTextOf = (s, r, c) => editText(wb().valueAt(s, r, c), s.styleAt(r, c).fmt);
function setSelect(el, value, customLabel) {
  let opt = [...el.options].find((o) => o.value === value);
  const custom = el.querySelector('option[data-custom]');
  if (custom && (!opt || opt !== custom)) custom.remove();
  if (!opt) { opt = h('option', { value, 'data-custom': '1' }, customLabel || value); el.prepend(opt); }
  el.value = value;
}
let statsTimer = 0;
function updateStatus() {
  const book = wb(), s = sheet();
  let hint = editor.active ? (editor.isFormula ? 'Pick cells with the mouse or the arrow keys, Enter to finish' : 'Enter to finish, Esc to cancel') : 'Ready';
  if (!editor.active && book.circular) hint = 'A formula refers to its own cell, directly or through other cells. Those cells show 0.';
  else if (!editor.active && s.filter) {
    const g = ops.filterExtent(book, s);
    let shown = 0;
    for (let r = g.r1 + 1; r <= g.r2; r++) if (!s.hiddenRows.has(r)) shown++;
    if (shown !== g.r2 - g.r1) hint = `${shown} of ${g.r2 - g.r1} rows shown by the filter`;
  }
  if (!editor.active && state.painter) hint = 'Click or drag over the cells that should get this format. Esc to stop.';
  $('statusHint').textContent = hint;
  clearTimeout(statsTimer);
  statsTimer = setTimeout(updateStats, 60);
}
function updateStats() {
  const book = wb(), s = sheet(), b = book.bounds(s), box = $('statusStats');
  let count = 0, n = 0, sum = 0, min = Infinity, max = -Infinity, cells = 0;
  const one = grid.sel.ranges.length === 1 && isOneCell(range());
  if (!one) {
    for (const g0 of grid.sel.ranges) {
      const g = { r1: g0.r1, c1: g0.c1, r2: Math.min(g0.r2, b.rows - 1), c2: Math.min(g0.c2, b.cols - 1) };
      for (let r = g.r1; r <= g.r2 && cells < 400000; r++) {
        if (s.hiddenRows.has(r)) continue;
        for (let c = g.c1; c <= g.c2; c++) {
          cells++;
          const v = book.valueAt(s, r, c);
          if (v === null) continue;
          count++;
          if (typeof v === 'number') { n++; sum += v; if (v < min) min = v; if (v > max) max = v; }
        }
      }
    }
  }
  box.textContent = '';
  if (count < 2) return;
  const a = active(), fmt = s.styleAt(a.r, a.c).fmt;
  const show = (v) => formatValue(Number(v.toPrecision(12)), fmt && !/[ymdh@]/i.test(fmt) ? fmt : 'General').text;
  const add = (label, text) => box.append(h('span', {}, `${label}: `, h('b', {}, text)));
  if (n) { add('Sum', show(sum)); add('Average', show(sum / n)); add('Min', show(min)); add('Max', show(max)); }
  add('Count', String(count));
}
/** What the file holds that InSys Sheets does not keep, in the line above the cells. Its x dismisses it,
 *  and it then stays away for as long as the workbook is open (it shows again when the file is opened again). */
function showWarnings() {
  const box = $('notice'), text = $('noticeText');
  text.textContent = '';
  box.hidden = !state.warnings.length;
  if (!state.warnings.length) return;
  text.append(state.warnings.length === 1 ? state.warnings[0] : `This file has ${state.warnings.length} things InSys Sheets does not keep or show. `,
    state.warnings.length > 1 ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); dialog({ title: 'About this file', content: h('ul', {}, state.warnings.map((w) => h('li', {}, w))) }); } }, 'Show them') : null);
}

// ---- files ----------------------------------------------------------------------------------------------------------
const friendly = (e) => (e instanceof FileError || e instanceof OpError ? e.message : (e && e.message) || String(e));
async function confirmDiscard() {
  if (!settle()) return false;
  if (!wb().dirty) return true;
  const answer = await dialog({
    title: 'Save your changes?', content: h('p', {}, `"${state.name}" has changes that are not saved.`),
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: "Don't save", value: 'discard' }, { label: 'Save', value: 'save', primary: true }],
  });
  if (answer === 'save') return save();
  return answer === 'discard';
}
function newBook() {
  state.bookNo++;
  setWorkbook(Workbook.blank(), { name: `Book${state.bookNo}`, kind: 'xlsx' });
}
/** Read a file's bytes into a workbook and show it. */
async function openFile(file) {
  const ext = (file.name.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
  try {
    const result = await busy(`Opening ${file.name}…`, async () => {
      const data = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
      const zip = data.length > 3 && data[0] === 0x50 && data[1] === 0x4b;
      if (zip) return { ...readXlsx(data), kind: 'xlsx' };
      if (data.length > 7 && data[0] === 0xd0 && data[1] === 0xcf) throw new FileError('This is an old Excel file (.xls). Save it as .xlsx in Excel first, then open that file here.');
      if (['xlsx', 'xlsm', 'xltx'].includes(ext)) throw new FileError('This file is damaged or is not a real Excel workbook.');
      const text = decodeText(data);
      const out = readCsv(text, { delimiter: ext === 'tsv' ? '\t' : undefined, name: file.name.replace(/\.[^.]+$/, '').slice(0, 31).replace(/[\\/?*[\]:]/g, ' ') || 'Sheet1' });
      return { ...out, kind: 'csv' };
    });
    let { path } = file, { name } = file, { kind } = result;
    const warnings = result.warnings.slice();
    if (kind === 'xlsx' && ext !== 'xlsx') { // .xlsm and templates are saved back as a plain workbook, never over the original
      path = null; name = name.replace(/\.[^.]+$/, '.xlsx');
    }
    setWorkbook(result.wb, { path: path || null, name, kind, delimiter: result.delimiter || ',', warnings });
    return true;
  } catch (e) {
    console.error(e);
    await alertBox('This file could not be opened', friendly(e));
    return false;
  }
}
async function openDialog() {
  if (!settle()) return;
  const files = await pickFiles({ kind: 'sheet', title: 'Open a workbook' });
  if (!files.length) return;
  if (native && files[0].path && (wb().dirty || state.path)) { native.openInNewWindow(files[0].path); return; }
  if (!(await confirmDiscard())) return;
  await openFile(files[0]);
}
function bytesFor(kind) {
  if (kind === 'csv') return new TextEncoder().encode(`\ufeff${writeCsv(wb(), sheet(), { delimiter: state.delimiter || ',' })}`);
  return writeXlsx(wb());
}
/** A number format and nothing else. Reading a CSV file gives dates, percentages and the like one, and the values are saved in full without it. */
const onlyNumberFormat = (st) => { const keys = Object.keys(st); return keys.length === 1 && keys[0] === 'fmt'; };
async function save({ as = false, kind = state.kind } = {}) {
  if (!settle()) return false;
  if (kind === 'csv') {
    const book = wb(), s = sheet();
    const loses = book.sheets.length > 1 || s.charts.length || s.pivots.length || s.condFormats.length || s.validations.length || s.merges.length || book.names.size > 0
      || s.rows.some((row) => row && row.some((cell) => cell && (cell.f !== undefined || (cell.s && !onlyNumberFormat(book.styles[cell.s])))));
    if (loses && !state.csvOk) {
      const answer = await dialog({
        title: 'Keep this as a CSV file?',
        content: h('p', {}, 'A CSV file holds only the values of one sheet. Formulas, formats, charts, pivot tables and other sheets are not saved in it.'),
        buttons: [{ label: 'Cancel', value: null }, { label: 'Save as an Excel workbook…', value: 'xlsx' }, { label: 'Keep CSV', value: 'csv', primary: true }],
      });
      if (!answer) return false;
      if (answer === 'xlsx') return save({ as: true, kind: 'xlsx' });
      state.csvOk = true;
    }
  }
  try {
    const sameKind = kind === state.kind;
    const base = state.name.replace(/\.[^.]+$/, '');
    const result = await busy('Saving…', async () => {
      const data = bytesFor(kind);
      return saveFile({ data, path: !as && sameKind ? state.path : null, defaultName: `${base}.${kind === 'csv' ? 'csv' : 'xlsx'}`, kind, title: as ? 'Save as' : 'Save' });
    });
    if (!result) return false;
    state.path = result.path; state.name = result.name; state.kind = kind;
    wb().dirty = false;
    refresh();
    toast('Saved.', native && result.path ? { action: { label: 'Show in folder', fn: () => native.showInFolder(result.path) } } : {});
    return true;
  } catch (e) {
    console.error(e);
    toast(`Could not save: ${friendly(e)}`, { error: true });
    return false;
  }
}

// ---- what the grid and the editor ask for ---------------------------------------------------------------------------
const STOP = Symbol('stop');
Object.assign(app.on, {
  focusGrid,
  scrolled: () => { editor.place(); charts.place(); hideTip(); },
  drawn: () => { charts.place(); },
  zoomBy: (d) => setZoom((sheet().zoom || 1) + d),
  selection: () => {
    if (charts.selected) charts.select(null);
    if (!state.walking) state.tabCol = null;
    updateSelectionUi();
  },
  beforeSelect: () => settle(),
  pointRef: (g) => editor.insertRef(g),
  pointDone: () => { editor.pointDone(); },
  hover: onHover,
  edit: () => { if (!pivotGuard()) editor.start({}); },
  editState: () => { updateStatus(); },
  openLink,
  resizeCol: (c, w) => act(() => {
    const cols = selectedLines('cols', c);
    if (w < 3) ops.setHidden(wb(), sheet(), 'cols', Math.min(...cols), Math.max(...cols), true); else ops.setColWidths(wb(), sheet(), cols, w);
  }),
  resizeRow: (r, hgt) => act(() => {
    const rows = selectedLines('rows', r);
    if (hgt < 3) ops.setHidden(wb(), sheet(), 'rows', Math.min(...rows), Math.max(...rows), true); else ops.setRowHeights(wb(), sheet(), rows, hgt);
  }),
  autoFitCol: (c) => act(() => wb().transact('Fit column width', () => { for (const col of selectedLines('cols', c)) { const w = grid.fitWidth(col); ops.setColWidths(wb(), sheet(), [col], w); } })),
  autoFitRow: (r) => act(() => wb().transact('Fit row height', () => { for (const row of selectedLines('rows', r)) ops.setRowHeights(wb(), sheet(), [row], grid.fitHeight(row)); })),
  fill: (src, dest) => act(() => { ops.fillRange(wb(), sheet(), src, dest); grid.selectRange(dest, { r: src.r1, c: src.c1 }); }),
  cellButton: (btn, r, c) => {
    const b = grid.cellBox(r, c);
    const anchor = { x: b.left, y: b.top + b.height };
    if (btn.kind === 'filter') dlg.filterMenu(app, anchor, btn.offset);
    else if (btn.kind === 'list') {
      const items = listItems(wb(), sheet(), btn.rule, r, c);
      showMenu(anchor, items.length ? items.slice(0, 500).map((it) => ({ label: it.text, fn: () => { enterValue(r, c, it.text); focusGrid(); } })) : [{ label: 'This list is empty', disabled: true, fn() {} }]);
    }
  },
  contextMenu: (x, y, hit) => cellMenu({ x, y }, hit),
  commit(cell, text, move) {
    const book = wb(), { sheet: s, r, c } = cell;
    if (pivotAt(s, r, c)) return { ok: false, title: 'This cell belongs to a pivot table', message: 'A pivot table works its cells out from its source data. Change the source data, or change the pivot table with Data, Edit pivot table.' };
    let res = { ok: true };
    const targets = [];
    if (move && move.all) {
      let n = 0;
      for (const g of grid.sel.ranges) { const u = ops.clipToUsed(book, s, g); const g2 = fullCols(g) || fullRows(g) ? u : g; for (let rr = g2.r1; rr <= g2.r2 && n < 200000; rr++) for (let cc = g2.c1; cc <= g2.c2 && n < 200000; cc++) { targets.push([rr, cc]); n++; } }
    } else targets.push([r, c]);
    try {
      book.transact('Typing', () => {
        for (const [rr, cc] of targets) {
          let t = text;
          if (t.startsWith('=') && t.length > 1 && (rr !== r || cc !== c)) { try { t = `=${shiftFormula(t.slice(1), rr - r, cc - c)}`; } catch { /* entered as typed */ } }
          res = book.enter(s, rr, cc, t);
          if (!res.ok) throw STOP;
        }
        // a rule on the cell can refuse what was typed
        for (const [rr, cc] of targets) {
          const rule = validationAt(s, rr, cc);
          if (!rule || rule.showError === false || isValid(book, s, rr, cc)) continue;
          const style = rule.errorStyle || 'stop';
          const msg = validationMessage(rule);
          if (style === 'stop') { res = { ok: false, title: msg.title, message: msg.text, select: true }; throw STOP; }
          res.warn = msg;
          break;
        }
      });
    } catch (e) {
      if (e !== STOP) { console.error(e); res = { ok: false, message: e instanceof OpError ? e.message : `This entry could not be used: ${e.message || e}` }; }
    }
    if (res.ok && res.warn) toast(`${res.warn.title}: ${res.warn.text}`);
    if (res.ok) autoHeight(s, targets);
    return res;
  },
  refused: (res, cb) => { alertBox(res.title || 'This entry cannot be used', res.message || 'Check what you typed.').then(cb); },
  editEnded: (s, move) => {
    const i = wb().sheets.indexOf(s);
    if (i >= 0 && i !== wb().active) activateSheet(i, { keepEditor: true });
    focusGrid();
    if (move && !move.all && (move.dr || move.dc)) walk(move.dr || 0, move.dc || 0);
    updateSelectionUi();
  },
  chartSelected: () => { grid.invalidate(); },
  chartChanged: (chart, patch) => act(() => ops.setSheetList(wb(), sheet(), 'charts', sheet().charts.map((c) => (c.id === chart.id ? { ...c, ...patch } : c)), patch.w ? 'Resize chart' : 'Move chart')),
  chartOpen: (chart) => dlg.chartEditor(app, chart),
  chartMenu: (x, y, chart) => showMenu({ x, y }, [
    { label: 'Edit chart…', fn: () => dlg.chartEditor(app, chart) },
    { label: 'Duplicate', fn: () => act(() => ops.setSheetList(wb(), sheet(), 'charts', [...sheet().charts, { ...JSON.parse(JSON.stringify(chart)), id: `chart${Date.now().toString(36)}`, dx: chart.dx + 24, dy: chart.dy + 24 }], 'Duplicate chart')) },
    '-',
    { label: 'Delete chart', fn: () => deleteChart(chart.id) },
  ]),
});
/** Enter and Tab: after a run of Tabs, Enter goes back to the column where the run began, one row down. */
function walk(dr, dc) {
  state.walking = true;
  try {
    const a = active(), one = grid.sel.ranges.length === 1 && isOneCell(range());
    if (dc && !dr && one && state.tabCol == null) state.tabCol = a.c;
    if (dr === 1 && !dc && one && state.tabCol != null) { const c = state.tabCol; state.tabCol = null; grid.select(a.r + 1, c); }
    else { if (dr) state.tabCol = null; grid.advance(dr, dc); }
  } finally { state.walking = false; }
}
function deleteChart(id) { act(() => ops.setSheetList(wb(), sheet(), 'charts', sheet().charts.filter((c) => c.id !== id), 'Delete chart')); }
/** The rows or columns a header action applies to: all the selected ones when the one acted on is among them. */
function selectedLines(kind, at) {
  const out = new Set();
  for (const g of grid.sel.ranges) {
    if (kind === 'cols' && fullCols(g)) for (let c = g.c1; c <= Math.min(g.c2, g.c1 + 4000); c++) out.add(c);
    if (kind === 'rows' && fullRows(g)) for (let r = g.r1; r <= Math.min(g.r2, g.r1 + 20000); r++) out.add(r);
  }
  return out.has(at) ? [...out] : [at];
}
/** Rows grow to show wrapped text, unless the user set their height by hand. */
function autoHeight(s, cells) {
  if (s !== sheet()) return;
  const rows = new Set(cells.slice(0, 2000).map(([r]) => r));
  const patch = [];
  for (const r of rows) {
    if (s.rowHeights.has(r) && !s.autoRows?.has(r)) continue;
    const need = grid.fitHeight(r);
    if ((need || null) !== (s.rowHeights.get(r) || null)) patch.push([r, need]);
  }
  if (!patch.length) return;
  s.autoRows ||= new Set();
  wb().transact('Row height', () => { for (const [r, need] of patch) { ops.setRowHeights(wb(), s, [r], need); s.autoRows.add(r); } }, { noUndo: true });
}
function enterValue(r, c, text) {
  act(() => wb().transact('Typing', () => { const res = wb().enter(sheet(), r, c, text); if (!res.ok) throw new OpError(res.message); }));
}
function pivotGuard() {
  const a = active();
  if (!pivotAt(sheet(), a.r, a.c)) return false;
  toast('This cell belongs to a pivot table.', { action: { label: 'Edit pivot table', fn: () => dlg.pivotEditor(app, pivotAt(sheet(), a.r, a.c)) } });
  return true;
}
function openLink(url) {
  if (/^#/.test(url)) { goTo(url.slice(1)); return; }
  if (!/^(https?:|mailto:)/i.test(url)) { toast('Only web and mail links can be opened.'); return; }
  window.open(url, '_blank', 'noopener');
}
let tipFor = '';
function hideTip() { $('cellTip').hidden = true; tipFor = ''; }
function onHover(hit, e) {
  const tip = $('cellTip');
  if (hit.area !== 'cell' || editor.active || menuOpen()) { hideTip(); return; }
  const s = sheet(), key = `${hit.r}:${hit.c}`;
  if (key === tipFor) return;
  const link = s.links.get(hit.r * MAX_COLS + hit.c);
  const rule = s.validations.length ? validationAt(s, hit.r, hit.c) : null;
  const parts = [];
  if (link) parts.push(h('b', {}, link), `${navigator.platform.startsWith('Mac') ? 'Cmd' : 'Ctrl'}+click to open`);
  else if (rule && rule.prompt && active().r === hit.r && active().c === hit.c) parts.push(rule.promptTitle ? h('b', {}, rule.promptTitle) : null, rule.prompt);
  if (!parts.length) { hideTip(); return; }
  tipFor = key;
  tip.replaceChildren(...parts.filter(Boolean));
  tip.hidden = false;
  tip.style.left = `${Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${Math.min(e.clientY + 18, innerHeight - tip.offsetHeight - 8)}px`;
}

// ---- formats ----------------------------------------------------------------------------------------------------------
function format(patch, label = 'Format') {
  if (!settle()) return;
  act(() => wb().transact(label, () => { for (const g of grid.sel.ranges) ops.formatRange(wb(), sheet(), g, patch, label); }));
  if ('wrap' in patch || 'size' in patch || 'font' in patch) { const g = ops.clipToUsed(wb(), sheet(), range()); const cells = []; for (let r = g.r1; r <= Math.min(g.r2, g.r1 + 500); r++) cells.push([r, g.c1]); autoHeight(sheet(), cells); }
}
const toggle = (key, label) => format({ [key]: activeStyle()[key] ? null : true }, label);
function setNumFmt(code) { format({ fmt: code === 'General' ? null : code }, 'Number format'); }
function decimals(delta) {
  const a = active(), st = activeStyle(), v = wb().valueAt(sheet(), a.r, a.c);
  setNumFmt(changeDecimals(st.fmt || 'General', delta, typeof v === 'number' ? v : 0));
}
function borders(kind, line) { if (!settle()) return; act(() => wb().transact('Borders', () => { for (const g of grid.sel.ranges) ops.setBorders(wb(), sheet(), g, kind, line); })); }
function toggleMerge() {
  if (!settle()) return;
  const s = sheet(), g = range();
  act(() => { if (s.mergeAt(active().r, active().c) || s.merges.some((m) => m.r1 >= g.r1 && m.r2 <= g.r2 && m.c1 >= g.c1 && m.c2 <= g.c2)) ops.unmergeCells(wb(), s, g); else if (!isOneCell(g)) ops.mergeCells(wb(), s, g); });
  grid.normalize(); grid.invalidate(); updateSelectionUi();
}
function colorMenu(anchor, kind) {
  const key = kind === 'text' ? 'color' : 'fill';
  const apply = (c) => { closeMenu(); if (c) { if (kind === 'text') state.lastColor = c; else state.lastFill = c; } format({ [key]: c }, kind === 'text' ? 'Text colour' : 'Fill colour'); updateSelectionUi(); focusGrid(); };
  const grid10 = h('div', { class: 'swatches' }, SWATCHES.map((c) => h('button', { title: c, style: { background: c }, dataset: { color: c }, onclick: () => apply(c) })));
  const custom = h('input', { type: 'color', value: (kind === 'text' ? state.lastColor : state.lastFill) });
  custom.addEventListener('change', () => apply(custom.value));
  showMenu(anchor, [
    { label: kind === 'text' ? 'Automatic' : 'No fill', id: 'none', fn: () => apply(null) },
    { el: grid10 },
    { el: h('label', { class: 'custom' }, custom, 'Another colour') },
  ]);
}
function startPainter() {
  if (state.painter) { state.painter = null; updateSelectionUi(); return; }
  if (!settle()) return;
  state.painter = ops.copyCells(wb(), sheet(), range());
  updateSelectionUi();
}
function applyPainter() {
  const clip = state.painter;
  state.painter = null;
  act(() => ops.pasteCells(wb(), sheet(), range(), clip, { mode: 'formats' }));
  updateSelectionUi();
}

// ---- data commands ------------------------------------------------------------------------------------------------
function quickSort(desc) {
  if (!settle()) return;
  const g = dataRange(), a = active();
  if (g.r1 === g.r2) { toast('There is nothing to sort here.'); return; }
  const col = a.c >= g.c1 && a.c <= g.c2 ? a.c : g.c1;
  act(() => { if (ops.sortRange(wb(), sheet(), g, [{ col, desc }], looksLikeHeader(g)) === false) toast('Already in this order.'); });
}
function toggleFilter() {
  if (!settle()) return;
  const s = sheet();
  if (s.filter) { act(() => ops.setFilter(wb(), s, null)); return; }
  const g = dataRange();
  if (wb().valueAt(s, g.r1, g.c1) === null && isOneCell(g)) { toast('Select a cell inside your data first.'); return; }
  act(() => ops.setFilter(wb(), s, g));
}
function autosum(name) {
  if (!settle()) return;
  const book = wb(), s = sheet(), g = range(), a = active();
  const isNum = (r, c) => r >= 0 && c >= 0 && typeof book.valueAt(s, r, c) === 'number';
  if (!isOneCell(g)) {
    const u = ops.clipToUsed(book, s, g);
    act(() => book.transact('AutoSum', () => {
      if (u.r1 === u.r2) book.enter(s, u.r1, u.c2 + 1, `=${name}(${rangeName(u)})`);
      else for (let c = u.c1; c <= u.c2; c++) { let any = false; for (let r = u.r1; r <= u.r2; r++) if (isNum(r, c)) { any = true; break; } if (any) book.enter(s, u.r2 + 1, c, `=${name}(${rangeName({ r1: u.r1, c1: c, r2: u.r2, c2: c })})`); }
    }));
    return;
  }
  if (pivotGuard()) return;
  let ref = null;
  if (isNum(a.r - 1, a.c)) { let r1 = a.r - 1; while (isNum(r1 - 1, a.c)) r1--; ref = { r1, c1: a.c, r2: a.r - 1, c2: a.c }; }
  else if (isNum(a.r, a.c - 1)) { let c1 = a.c - 1; while (isNum(a.r, c1 - 1)) c1--; ref = { r1: a.r, c1, r2: a.r, c2: a.c - 1 }; }
  const text = `=${name}(${ref ? rangeName(ref) : ''})`;
  editor.start({ text });
  editor.mode = 'enter';
  const el = editor.input, at = text.length - 1;
  el.setSelectionRange(ref ? text.indexOf('(') + 1 : at, at);
  if (ref) editor.span = { start: text.indexOf('(') + 1, end: at };
  editor.refresh();
}
/** Start a formula with a function, or put the function in at the caret of the formula being typed. */
function insertFunction(name) {
  const text = `${name}(`;
  if (editor.active) {
    const el = editor.input;
    if (!el.value.startsWith('=')) { el.value = `=${text}`; el.setSelectionRange(el.value.length, el.value.length); }
    else el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end');
    editor.onInput(el);
    el.focus();
    return;
  }
  if (pivotGuard()) return;
  editor.start({ text: `=${text}` });
}
app.insertFunction = insertFunction;
function setZoom(z) {
  const s = sheet();
  s.zoom = Math.max(0.5, Math.min(4, Math.round(z * 20) / 20));
  grid.widths.clear(); grid.invalidate(); charts.render(); editor.place(); updateSelectionUi();
}
function goTo(text) {
  const book = wb();
  text = String(text).trim();
  if (!text) return false;
  const n = book.names.get(text.toLowerCase());
  let target = null;
  try {
    const v = book.evalText(n ? n.ref : text, sheet(), 0, 0);
    if (v instanceof RefVal) target = { sheet: v.sheet, g: { r1: v.r1, c1: v.c1, r2: v.r2, c2: v.c2 } };
  } catch { /* not a reference */ }
  if (!target) { const g = parseRangeName(text); if (g) target = { sheet: sheet(), g }; }
  if (!target) return false;
  selectRange(target.sheet, target.g);
  return true;
}
function selectRange(s, g) {
  const i = wb().sheets.indexOf(s);
  if (i >= 0 && i !== wb().active) activateSheet(i);
  grid.selectRange(g);
  grid.reveal(g.r1, g.c1);
  focusGrid();
}
Object.assign(app, { selectRange, goTo, format, setNumFmt, activateSheet, refresh, saveView, sheetChanged: () => { restoreView(); charts.selected = null; refresh(); focusGrid(); } });

// ---- copy and paste -------------------------------------------------------------------------------------------------
const norm = (t) => String(t || '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
function htmlTable(clip) {
  const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const s = wb().sheetById(clip.sheetId) || sheet();
  let out = '<table>';
  for (let i = 0; i < clip.rows && i < 2000; i++) {
    out += '<tr>';
    for (let j = 0; j < clip.cols && j < 200; j++) {
      const st = wb().styles[clip.cells[i][j].s] || {};
      const css = `${st.bold ? 'font-weight:bold;' : ''}${st.italic ? 'font-style:italic;' : ''}${st.color ? `color:${st.color};` : ''}${st.fill ? `background:${st.fill};` : ''}${st.align ? `text-align:${st.align};` : ''}`;
      out += `<td${css ? ` style="${css}"` : ''}>${esc(ops.displayText(wb(), s, clip.r1 + i, clip.c1 + j)).replace(/\n/g, '<br>')}</td>`;
    }
    out += '</tr>';
  }
  return `${out}</table>`;
}
function takeCopy(cut) {
  if (grid.sel.ranges.length > 1) { toast('Copy works on one block of cells at a time.'); return null; }
  const g = range();
  const u = ops.clipToUsed(wb(), sheet(), g);
  if ((u.r2 - u.r1 + 1) * (u.c2 - u.c1 + 1) > 2000000) { toast('This selection is too large to copy.'); return null; }
  const clip = ops.copyCells(wb(), sheet(), g, cut);
  state.clip = clip;
  grid.clipRange = { sheet: sheet(), range: clip.range };
  grid.invalidate();
  return clip;
}
function pasteInto(text, { mode = 'all', transpose = false } = {}) {
  const clip = state.clip, s = sheet(), book = wb();
  const a = active();
  if (pivotAt(s, a.r, a.c)) { pivotGuard(); return; }
  act(() => {
    let dest;
    if (clip && (text === null || norm(text) === norm(clip.text))) {
      dest = ops.pasteCells(book, s, range(), clip, { mode, transpose });
      if (clip.cut) { state.clip = null; grid.clipRange = null; }
    } else if (text) dest = ops.pasteText(book, s, range().r1, range().c1, text);
    if (dest) { grid.selectRange(dest); const cells = []; for (let r = dest.r1; r <= Math.min(dest.r2, dest.r1 + 500); r++) cells.push([r, dest.c1]); autoHeight(s, cells); }
  });
}
app.pasteInto = pasteInto;
document.addEventListener('copy', (e) => clipEvent(e, false));
document.addEventListener('cut', (e) => clipEvent(e, true));
function clipEvent(e, cut) {
  if (isTyping() || dialogOpen() || document.activeElement !== $('gridHost')) return;
  e.preventDefault();
  if (charts.selected) return;
  const clip = takeCopy(cut);
  if (!clip) return;
  e.clipboardData.setData('text/plain', clip.text);
  e.clipboardData.setData('text/html', htmlTable(clip));
}
document.addEventListener('paste', (e) => {
  if (isTyping() || dialogOpen() || document.activeElement !== $('gridHost')) return;
  e.preventDefault();
  pasteInto(e.clipboardData.getData('text/plain'));
});
async function menuCopy(cut) {
  if (!settle()) return;
  const clip = takeCopy(cut);
  if (clip) await writeClipboardText(clip.text);
}
async function menuPaste(opts) {
  if (!settle()) return;
  const text = await readClipboardText();
  if (text === null && !state.clip) { toast(`Press ${navigator.platform.startsWith('Mac') ? 'Cmd' : 'Ctrl'}+V to paste.`); return; }
  pasteInto(text, opts);
}

// ---- rows, columns and sheets ---------------------------------------------------------------------------------------
function insertLines(kind, after) {
  if (!settle()) return;
  const g = range(), s = sheet();
  act(() => {
    if (kind === 'rows') { const n = Math.min(g.r2 - g.r1 + 1, 1000); ops.insertRows(wb(), s, after ? g.r2 + 1 : g.r1, n); }
    else { const n = Math.min(g.c2 - g.c1 + 1, 500); ops.insertCols(wb(), s, after ? g.c2 + 1 : g.c1, n); }
  });
}
function deleteLines(kind) {
  if (!settle()) return;
  const g = range(), s = sheet();
  act(() => {
    if (kind === 'rows') { if (fullCols(g)) throw new OpError('Every row cannot be deleted. Select the rows to delete.'); ops.deleteRows(wb(), s, g.r1, g.r2 - g.r1 + 1); grid.selectRange({ r1: g.r1, c1: g.c1, r2: g.r1, c2: g.c2 }); }
    else { if (fullRows(g)) throw new OpError('Every column cannot be deleted. Select the columns to delete.'); ops.deleteCols(wb(), s, g.c1, g.c2 - g.c1 + 1); grid.selectRange({ r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c1 }); }
  });
}
function hideLines(kind, hidden) {
  const g = range();
  act(() => { if (kind === 'rows') ops.setHidden(wb(), sheet(), 'rows', g.r1, fullCols(g) ? wb().bounds(sheet()).rows + 100 : g.r2, hidden); else ops.setHidden(wb(), sheet(), 'cols', g.c1, fullRows(g) ? wb().bounds(sheet()).cols + 50 : g.c2, hidden); });
}
/** Columns typed as letters ("B-D, F", "B to D", "B:D") to the same list in numbers ("2-4, 6"), or null. */
function columnNumbers(text) {
  const t = String(text).replace(/\s+to\s+/gi, '-');
  if (/\d/.test(t)) return null;
  return t.replace(/[A-Za-z]+/g, (name) => String(colIndex(name) + 1));
}
const columnList = (cols) => toBlocks(cols).map(([a, b]) => (b > a ? `${colName(a)}-${colName(b)}` : colName(a))).join(', ');
/** Delete the rows or columns typed as a range, such as 2-5, 8 or B-D, F, in one step. */
async function deleteLineRange(kind) {
  if (!settle()) return;
  const rows = kind === 'rows', s = sheet(), b = wb().bounds(s), g = range();
  const count = rows ? b.rows : b.cols;
  if (!count) { toast('This sheet is empty.'); return; }
  const last = rows ? String(count) : colName(count - 1);
  const example = rows ? '2-5, 8' : 'B-D, F';
  const read = (text) => parseRanges(rows ? text : columnNumbers(text) ?? '', count);
  // what is selected now is offered as the start, when it lies in the part of the sheet that is in use
  const from = rows ? g.r1 : g.c1, to = Math.min(rows ? g.r2 : g.c2, count - 1);
  const picked = from <= to ? Array.from({ length: to - from + 1 }, (_, k) => from + k) : [];
  const v = await formDialog({
    title: rows ? 'Delete a range of rows' : 'Delete a range of columns',
    fields: [
      { name: 'lines', label: rows ? `Rows to delete (1 to ${last}), for example ${example}` : `Columns to delete (A to ${last}), for example ${example}`, value: rows ? formatRanges(picked) : columnList(picked) },
      { type: 'info', text: rows ? 'The rows below move up. You can undo this.' : 'The columns to the right move left. You can undo this.' },
    ],
    okLabel: 'Delete',
    validate: (x) => (read(x.lines) ? null : rows ? `Type row numbers between 1 and ${last}, such as ${example}.` : `Type column letters between A and ${last}, such as ${example}.`),
  });
  if (!v) return;
  const list = read(v.lines);
  const done = act(() => { ops.deleteBlocks(wb(), s, kind, toBlocks(list)); return true; });
  if (!done) return;
  const a = active();
  grid.select(rows ? Math.min(list[0], MAX_ROWS - 1) : a.r, rows ? a.c : Math.min(list[0], MAX_COLS - 1));
  const what = rows ? formatRanges(list) : columnList(list);
  toast(list.length === 1 ? `Deleted ${rows ? 'row' : 'column'} ${what}.` : `Deleted ${list.length} ${rows ? 'rows' : 'columns'} (${what}).`);
}
async function sizeLines(kind) {
  const g = range(), s = sheet();
  const cur = kind === 'rows' ? s.rowHeights.get(g.r1) ?? s.defRowH : s.colWidths.get(g.c1) ?? s.defColW;
  const v = await formDialog({
    title: kind === 'rows' ? 'Row height' : 'Column width',
    fields: [{ name: 'size', label: kind === 'rows' ? 'Height in pixels' : 'Width in pixels', type: 'number', value: cur, min: 0, max: 1000 }],
    validate: (x) => (Number.isFinite(x.size) && x.size >= 0 && x.size <= 1000 ? null : 'Type a number from 0 to 1000.'),
  });
  if (!v) return;
  const list = [];
  if (kind === 'rows') for (let r = g.r1; r <= Math.min(g.r2, g.r1 + 20000); r++) list.push(r); else for (let c = g.c1; c <= Math.min(g.c2, g.c1 + 4000); c++) list.push(c);
  act(() => (kind === 'rows' ? ops.setRowHeights(wb(), s, list, v.size) : ops.setColWidths(wb(), s, list, v.size)));
}
function fitLines(kind) {
  const g = ops.clipToUsed(wb(), sheet(), range());
  act(() => wb().transact(kind === 'rows' ? 'Fit row height' : 'Fit column width', () => {
    if (kind === 'rows') for (let r = g.r1; r <= Math.min(g.r2, g.r1 + 5000); r++) ops.setRowHeights(wb(), sheet(), [r], grid.fitHeight(r));
    else for (let c = g.c1; c <= Math.min(g.c2, g.c1 + 500); c++) ops.setColWidths(wb(), sheet(), [c], grid.fitWidth(c));
  }));
}
function addSheet() {
  if (!settle()) return;
  saveView();
  act(() => { const at = wb().active + 1; ops.addSheet(wb(), wb().freeSheetName(), at); wb().active = at; });
  restoreView(); refresh(); focusGrid();
}
async function removeSheet(s) {
  if (wb().sheets.length < 2) { toast('A workbook needs at least one sheet.'); return; }
  const used = wb().bounds(s);
  if ((used.rows > 0 || s.charts.length) && !(await confirmBox('Delete this sheet?', `"${s.name}" and everything on it will be deleted. You can undo this.`, 'Delete'))) return;
  saveView();
  act(() => ops.deleteSheet(wb(), s));
  restoreView(); refresh();
}
function renderTabs() {
  const book = wb(), box = $('sheetTabs');
  box.replaceChildren(...book.sheets.map((s, i) => {
    const tab = h('button', { class: `sheettab${i === book.active ? ' active' : ''}`, role: 'tab', draggable: true, title: s.name, dataset: { index: i } },
      s.tabColor ? h('span', { class: 'dot', style: { background: s.tabColor } }) : null, s.name);
    tab.addEventListener('click', () => activateSheet(i, { keepEditor: editor.active && editor.isFormula }));
    tab.addEventListener('dblclick', () => renameTab(tab, s));
    tab.addEventListener('contextmenu', (e) => { e.preventDefault(); activateSheet(i); sheetMenu({ x: e.clientX, y: e.clientY }, s); });
    tab.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/x-insys-sheet', String(i)); e.dataTransfer.effectAllowed = 'move'; });
    tab.addEventListener('dragover', (e) => { if (![...e.dataTransfer.types].includes('text/x-insys-sheet')) return; e.preventDefault(); const r = tab.getBoundingClientRect(); const after = e.clientX > r.left + r.width / 2; tab.classList.toggle('drop-after', after); tab.classList.toggle('drop-before', !after); });
    tab.addEventListener('dragleave', () => tab.classList.remove('drop-after', 'drop-before'));
    tab.addEventListener('drop', (e) => {
      e.preventDefault();
      const from = Number(e.dataTransfer.getData('text/x-insys-sheet')), after = tab.classList.contains('drop-after');
      tab.classList.remove('drop-after', 'drop-before');
      let to = i + (after ? 1 : 0);
      if (from < to) to--;
      if (Number.isInteger(from) && from !== to) moveSheet(book.sheets[from], to);
    });
    return tab;
  }));
  const cur = box.querySelector('.active');
  if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function moveSheet(s, to) {
  if (!settle()) return;
  const cur = sheet();
  saveView();
  act(() => ops.moveSheet(wb(), s, to));
  wb().active = Math.max(0, wb().sheets.indexOf(cur));
  refresh();
}
function renameTab(tab, s) {
  if (!settle()) return;
  const input = h('input', { type: 'text', value: s.name, maxLength: 31, spellcheck: false });
  tab.replaceChildren(input);
  tab.draggable = false;
  input.focus(); input.select();
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (keep && name && name !== s.name) {
      const problem = wb().sheetNameProblem(name, s);
      if (problem) toast(problem, { error: true }); else act(() => ops.renameSheet(wb(), s, name));
    }
    renderTabs(); focusGrid();
  };
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('dblclick', (e) => e.stopPropagation());
}
function sheetMenu(anchor, s) {
  const book = wb(), i = book.sheets.indexOf(s);
  const colors = h('div', { class: 'swatches' }, SWATCHES.slice(10, 20).map((c) => h('button', { style: { background: c }, title: c, onclick: () => { closeMenu(); act(() => ops.setTabColor(book, s, c)); } })));
  showMenu(anchor, [
    { label: 'Rename', fn: () => { const tab = $('sheetTabs').children[book.sheets.indexOf(s)]; if (tab) renameTab(tab, s); } },
    { label: 'Duplicate', fn: () => { saveView(); act(() => { ops.duplicateSheet(book, s); book.active = i + 1; }); restoreView(); refresh(); } },
    { label: 'Insert a sheet', fn: addSheet },
    { label: 'Delete', disabled: book.sheets.length < 2, fn: () => removeSheet(s) },
    '-',
    { label: 'Move left', disabled: i === 0, fn: () => moveSheet(s, i - 1) },
    { label: 'Move right', disabled: i === book.sheets.length - 1, fn: () => moveSheet(s, i + 1) },
    '-',
    { heading: 'Tab colour' }, { el: colors },
    { label: 'No colour', disabled: !s.tabColor, fn: () => act(() => ops.setTabColor(book, s, null)) },
  ]);
}

// ---- find and replace -----------------------------------------------------------------------------------------------
function openFind(replace) {
  if (!settle()) return;
  $('findbar').hidden = false;
  const input = replace ? $('replaceInput') : $('findInput');
  if (!$('findInput').value) $('findInput').focus(); else input.focus();
  document.activeElement.select();
  runFind(false);
}
function closeFind() { $('findbar').hidden = true; state.find.hits = []; state.find.at = -1; focusGrid(); }
function runFind(jump = true) {
  const f = state.find;
  f.opts.text = $('findInput').value;
  f.hits = f.opts.text ? ops.findAll(wb(), f.opts, sheet()) : [];
  // start from the first match at or after the active cell
  const a = active(), s = sheet();
  let at = f.hits.findIndex((x) => x.sheet === s && (x.r > a.r || (x.r === a.r && x.c >= a.c)));
  if (at < 0 && f.hits.length) at = 0;
  f.at = at;
  f.fresh = !jump;
  if (jump) showHit();
  else $('findCount').textContent = f.opts.text ? (f.hits.length ? `${f.hits.length} found` : 'Not found') : '';
}
function showHit() {
  const f = state.find;
  if (!f.hits.length) { $('findCount').textContent = f.opts.text ? 'Not found' : ''; return; }
  const hit = f.hits[f.at];
  const i = wb().sheets.indexOf(hit.sheet);
  if (i >= 0 && i !== wb().active) activateSheet(i);
  grid.select(hit.r, hit.c);
  $('findCount').textContent = `${f.at + 1} of ${f.hits.length}`;
}
function stepFind(d) {
  const f = state.find;
  if ($('findInput').value !== f.opts.text || !f.hits.length) { runFind(true); return; }
  if (f.fresh) { f.fresh = false; if (d < 0) f.at = (f.at - 1 + f.hits.length) % f.hits.length; } // the first Enter shows the first match
  else f.at = (f.at + d + f.hits.length) % f.hits.length;
  showHit();
}
function replaceFound(all) {
  const f = state.find;
  if ($('findInput').value !== f.opts.text) runFind(false);
  if (!f.hits.length) { toast('Nothing to replace.'); return; }
  const cells = all ? f.hits : [f.hits[Math.max(0, f.at)]];
  const n = act(() => ops.replaceIn(wb(), cells, f.opts, $('replaceInput').value));
  if (n === undefined) return;
  const a = active();
  runFind(false);
  if (all) toast(n === 1 ? 'Replaced in 1 cell.' : `Replaced in ${n} cells.`);
  else if (f.hits.length) { const next = f.hits.findIndex((x) => x.sheet === sheet() && (x.r > a.r || (x.r === a.r && x.c > a.c))); f.at = next < 0 ? 0 : next; showHit(); }
}

// ---- side panel -----------------------------------------------------------------------------------------------------
function renderFunctions() {
  const q = $('fnSearch').value.trim().toLowerCase();
  const box = $('fnBrowser');
  const kids = [];
  for (const cat of FN_CATEGORIES) {
    const list = [...FN_INFO.values()].filter((f) => f.category === cat && (!q || f.name.toLowerCase().includes(q) || f.text.toLowerCase().includes(q)));
    if (!list.length) continue;
    kids.push(h('h4', {}, cat));
    for (const f of list) kids.push(h('button', { class: 'it', title: `${f.name}(${f.args})\n${f.text}`, dataset: { fn: f.name }, onclick: () => insertFunction(f.name) }, h('b', {}, f.name), h('small', {}, f.text)));
  }
  box.replaceChildren(...(kids.length ? kids : [h('div', { class: 'none' }, 'No function matches.')]));
}
function renderNames() {
  if ($('sidebar').hidden) return;
  const names = [...wb().names.values()].sort((a, b) => a.name.localeCompare(b.name));
  $('namesList').replaceChildren(...(names.length
    ? names.map((n) => h('button', { class: 'it', onclick: () => { if (!goTo(n.name)) toast('This name does not point at cells.'); } }, h('b', {}, n.name), h('small', {}, n.ref)))
    : [h('div', { class: 'none' }, 'No names yet. Select cells, type a name in the box left of the formula bar and press Enter.')]));
}
function toggleSidebar() {
  const side = $('sidebar');
  side.hidden = !side.hidden;
  store.set('sidebar', !side.hidden);
  if (!side.hidden) { renderFunctions(); renderNames(); }
}

// ---- printing -------------------------------------------------------------------------------------------------------
async function printSheet() {
  if (!settle()) return;
  const book = wb(), s = sheet(), b = book.bounds(s);
  if (!b.rows && !s.charts.length) { toast('This sheet is empty.'); return; }
  const g0 = isOneCell(range()) ? { r1: 0, c1: 0, r2: b.rows - 1, c2: b.cols - 1 } : ops.clipToUsed(book, s, range());
  const g = { r1: g0.r1, c1: g0.c1, r2: Math.min(g0.r2, g0.r1 + 4999), c2: Math.min(g0.c2, g0.c1 + 99) };
  if (g.r2 < g0.r2 || g.c2 < g0.c2) toast('Only the first 5,000 rows and 100 columns are printed.');
  const area = $('printArea');
  const table = h('table', { class: s.showGrid ? 'lines' : '' });
  const line = (x) => (x && x.style ? `${x.style === 'thick' ? 2 : x.style === 'medium' ? 1.5 : 1}px ${['dashed', 'dotted', 'double'].includes(x.style) ? x.style : 'solid'} ${x.color || '#000'}` : null);
  table.append(h('colgroup', {}, Array.from({ length: g.c2 - g.c1 + 1 }, (_, i) => h('col', { style: { width: `${s.colWidth(g.c1 + i)}px` } }))));
  for (let r = g.r1; r <= g.r2; r++) {
    if (s.hiddenRows.has(r)) continue;
    const tr = h('tr', { style: { height: `${s.rowHeight(r)}px` } });
    for (let c = g.c1; c <= g.c2; c++) {
      if (s.hiddenCols.has(c)) continue;
      const m = s.mergeAt(r, c);
      if (m && (m.r1 !== r || m.c1 !== c)) continue;
      const st = s.styleAt(r, c), v = book.valueAt(s, r, c), cf = s.condFormats.length ? condFormatAt(book, s, r, c) : null;
      const f = v === null ? { text: '' } : formatValue(v, st.fmt);
      const td = h('td', { class: st.wrap ? 'wrap' : '', colSpan: m ? m.c2 - m.c1 + 1 : 1, rowSpan: m ? m.r2 - m.r1 + 1 : 1 }, f.text);
      const align = st.align || (typeof v === 'number' ? 'right' : typeof v === 'boolean' || v instanceof FErr ? 'center' : 'left');
      Object.assign(td.style, {
        textAlign: align, fontWeight: st.bold || (cf && cf.bold) ? '700' : '', fontStyle: st.italic || (cf && cf.italic) ? 'italic' : '',
        textDecoration: [st.underline ? 'underline' : '', st.strike ? 'line-through' : ''].join(' ').trim(), color: (cf && cf.color) || f.color || st.color || '',
        background: (cf && cf.fill) || st.fill || '', fontFamily: st.font ? `"${st.font}"` : '', fontSize: st.size ? `${st.size}pt` : '',
        verticalAlign: st.valign === 'top' ? 'top' : st.valign === 'middle' ? 'middle' : 'bottom', maxWidth: `${s.colWidth(c)}px`,
      });
      if (st.border) for (const [k, side] of [['t', 'Top'], ['r', 'Right'], ['b', 'Bottom'], ['l', 'Left']]) { const css = line(st.border[k]); if (css) td.style[`border${side}`] = css; }
      tr.append(td);
    }
    table.append(tr);
  }
  area.replaceChildren(h('h1', {}, `${state.name.replace(/\.[^.]+$/, '')} - ${s.name}`), b.rows ? table : null);
  for (const chart of s.charts) { const box = h('div', { class: 'chartprint', style: { position: 'relative', width: `${chart.w}px`, height: `${chart.h}px` } }); area.append(box); renderChart(box, chart, chartData(book, s, chart), { dark: false }); }
  if (native && native.print) await native.print(); else window.print();
}

// ---- themes -----------------------------------------------------------------------------------------------------------
function applyTheme(theme) {
  if (theme) store.set('theme', theme);
  const t = store.get('theme', 'system');
  // The desktop window is told the theme too, so the system's own parts of it match what is shown.
  if (native && native.setTheme) native.setTheme(t).catch(() => {});
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (grid) { grid.readTheme(); charts.render(); }
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());

// ---- actions ------------------------------------------------------------------------------------------------------------
const typeNow = (serial, fmt) => { if (pivotGuard()) return; const a = active(); act(() => wb().transact('Typing', () => { wb().setCell(sheet(), a.r, a.c, { v: serial, s: wb().mergeStyle(sheet().styleIdAt(a.r, a.c), { fmt }, `fmt:${fmt}`) }); })); };
function clearCells(what) {
  if (!settle()) return;
  const s = sheet();
  if (grid.sel.ranges.some((g) => s.pivots.some((p) => p.size && g.r1 < p.r + p.size.rows && g.r2 >= p.r && g.c1 < p.c + p.size.cols && g.c2 >= p.c))) { toast('Part of a pivot table cannot be cleared. Use Data, Delete pivot table.'); return; }
  act(() => wb().transact(what === 'formats' ? 'Clear formats' : 'Clear', () => { for (const g of grid.sel.ranges) ops.clearRange(wb(), s, g, what); }));
}
function freeze(kind) {
  const a = active(), s = sheet();
  const map = { row: [1, 0], col: [0, 1], here: [a.r, a.c], none: [0, 0] }[kind];
  if (kind === 'here' && !a.r && !a.c) { toast('Select the cell below and to the right of what should stay in view.'); return; }
  if (map[0] > 200 || map[1] > 50) { toast('That is too much to freeze. Select a cell nearer the top left.'); return; }
  act(() => ops.setFreeze(wb(), s, map[0], map[1]));
  grid.scroll = { r: map[0], c: map[1] }; grid.invalidate();
}
function fillSelection(dir) {
  if (!settle()) return;
  const g = range();
  act(() => {
    if (dir === 'down') { if (g.r1 === g.r2) { if (g.r1 > 0) ops.fillRange(wb(), sheet(), { ...g, r1: g.r1 - 1, r2: g.r1 - 1 }, { ...g, r1: g.r1 - 1 }, { copyOnly: true }); } else ops.fillRange(wb(), sheet(), { ...g, r2: g.r1 }, g, { copyOnly: true }); }
    else if (g.c1 === g.c2) { if (g.c1 > 0) ops.fillRange(wb(), sheet(), { ...g, c1: g.c1 - 1, c2: g.c1 - 1 }, { ...g, c1: g.c1 - 1 }, { copyOnly: true }); } else ops.fillRange(wb(), sheet(), { ...g, c2: g.c1 }, g, { copyOnly: true });
  });
}
function editPivotHere() {
  const a = active(), p = pivotAt(sheet(), a.r, a.c) || (sheet().pivots.length === 1 ? sheet().pivots[0] : null);
  if (!p) { toast(sheet().pivots.length ? 'Select a cell of the pivot table first.' : 'There is no pivot table on this sheet. Use Insert, Pivot table.'); return; }
  dlg.pivotEditor(app, p);
}
function refreshPivots() {
  let n = 0;
  act(() => wb().transact('Refresh pivot tables', () => { for (const s of wb().sheets) for (const p of s.pivots.slice()) { refreshPivot(wb(), s, p.id); n++; } }));
  toast(n ? (n === 1 ? 'The pivot table is up to date.' : `${n} pivot tables are up to date.`) : 'There are no pivot tables in this workbook.');
}
async function about() {
  await dialog({ title: 'InSys Sheets', content: h('div', {},
    h('p', {}, `Version ${app.version || '1.1.0'}. A spreadsheet for Mac and Windows, part of the InSys suite.`),
    h('p', {}, `${FN_INFO.size} functions, pivot tables, charts, conditional formatting and data validation. Opens and saves Excel workbooks (.xlsx) and CSV files. Everything stays on this computer.`)) });
}
function shortcuts() {
  const mod = navigator.platform.startsWith('Mac') ? 'Cmd' : 'Ctrl';
  const rows = [['F2', 'Edit the cell'], ['Enter / Tab', 'Finish and move down / right'], [`${mod}+Enter`, 'Fill every selected cell'], ['Alt+Enter', 'New line inside a cell'], ['F4', 'Switch a reference between A1, $A$1, A$1 and $A1'],
    [`${mod}+Arrow`, 'Jump to the edge of the data'], [`${mod}+Shift+Arrow`, 'Select to the edge of the data'], [`${mod}+A`, 'Select the data, then everything'], [`${mod}+Space / Shift+Space`, 'Select the column / the row'],
    [`${mod}+D / ${mod}+R`, 'Fill down / right'], [`${mod}+;`, "Today's date"], ['Alt+=', 'Sum'], [`${mod}+1`, 'Format cells'], [`${mod}+B / I / U`, 'Bold, italic, underline'], [`${mod}+Shift+L`, 'Filter on or off'],
    [`${mod}+F / ${mod}+H`, 'Find / replace'], [`${mod}+K`, 'Link'], [`${mod}+Shift+V`, 'Paste values only'], [`${mod}+Page Up / Down`, 'Previous / next sheet'], [`${mod}+Z / ${mod}+Y`, 'Undo / redo']];
  dialog({ title: 'Keyboard shortcuts', wide: true, content: h('table', { class: 'kv' }, rows.map(([k, t]) => h('tr', {}, h('th', {}, k), h('td', {}, t)))) });
}
Object.assign(app.actions, {
  new: async () => { if (native && native.newWindow && (wb().dirty || state.path)) { native.newWindow(); return; } if (await confirmDiscard()) newBook(); },
  open: openDialog,
  save: () => save(), 'save-as': () => save({ as: true, kind: 'xlsx' }),
  'export-csv': async () => { if (!settle()) return; try { const base = state.name.replace(/\.[^.]+$/, ''); const r = await saveFile({ data: bytesFor('csv'), defaultName: `${base}${wb().sheets.length > 1 ? ` - ${sheet().name}` : ''}.csv`, kind: 'csv', title: 'Export this sheet as CSV', recent: false }); if (r) toast(`Exported ${r.name}.`); } catch (e) { toast(`Could not export: ${friendly(e)}`, { error: true }); } },
  'save-and-close': async () => { if (await save()) native.closeNow(); },
  print: printSheet,
  undo: () => { if (isTyping() && !editor.active) document.execCommand('undo'); else if (editor.active) editor.cancel(); else if (wb().canUndo) wb().undo(); },
  redo: () => { if (isTyping()) document.execCommand('redo'); else if (wb().canRedo) wb().redo(); },
  cut: () => menuCopy(true), copy: () => menuCopy(false), paste: () => menuPaste(), 'paste-values': () => menuPaste({ mode: 'values' }), 'paste-special': () => dlg.pasteSpecial(app),
  find: () => openFind(false), replace: () => openFind(true), 'find-next': () => stepFind(1), 'find-prev': () => stepFind(-1), 'find-close': closeFind,
  'replace-one': () => replaceFound(false), 'replace-all': () => replaceFound(true),
  bold: () => toggle('bold', 'Bold'), italic: () => toggle('italic', 'Italic'), underline: () => toggle('underline', 'Underline'), strike: () => toggle('strike', 'Strike through'),
  'align-left': () => format({ align: activeStyle().align === 'left' ? null : 'left' }, 'Align'), 'align-center': () => format({ align: activeStyle().align === 'center' ? null : 'center' }, 'Align'),
  'align-right': () => format({ align: activeStyle().align === 'right' ? null : 'right' }, 'Align'),
  wrap: () => toggle('wrap', 'Wrap text'), merge: toggleMerge, paint: startPainter,
  'fmt-currency': () => setNumFmt('$#,##0.00'), 'fmt-percent': () => setNumFmt('0%'), 'fmt-comma': () => setNumFmt('#,##0.00'),
  'dec-inc': () => decimals(1), 'dec-dec': () => decimals(-1),
  'format-cells': () => { if (settle()) dlg.formatCells(app); },
  'clear-contents': () => clearCells('contents'), 'clear-formats': () => clearCells('formats'), 'clear-all': () => clearCells('all'),
  filter: toggleFilter, 'sort-az': () => quickSort(false), 'sort-za': () => quickSort(true), 'sort-custom': () => { if (settle()) dlg.sortDialog(app); },
  chart: () => { if (settle()) dlg.chartEditor(app, null); },
  pivot: () => { if (settle()) dlg.pivotEditor(app, null); }, 'pivot-edit': () => { if (settle()) editPivotHere(); }, 'pivot-refresh': refreshPivots,
  'cond-new': () => { if (settle()) dlg.condRule(app, null); }, 'cond-manage': () => { if (settle()) dlg.condManager(app); },
  validation: () => { if (settle()) dlg.validation(app); },
  names: () => { if (settle()) dlg.namesDialog(app); },
  'insert-function': () => dlg.insertFunction(app),
  link: () => { if (settle()) dlg.linkDialog(app); },
  'remove-duplicates': () => { if (settle()) dlg.removeDuplicates(app); }, 'text-to-columns': () => { if (settle()) dlg.textToColumns(app); },
  'insert-row-above': () => insertLines('rows', false), 'insert-row-below': () => insertLines('rows', true),
  'insert-col-left': () => insertLines('cols', false), 'insert-col-right': () => insertLines('cols', true),
  'delete-rows': () => deleteLines('rows'), 'delete-cols': () => deleteLines('cols'),
  'delete-row-range': () => deleteLineRange('rows'), 'delete-col-range': () => deleteLineRange('cols'),
  'hide-rows': () => hideLines('rows', true), 'show-rows': () => hideLines('rows', false), 'hide-cols': () => hideLines('cols', true), 'show-cols': () => hideLines('cols', false),
  'row-height': () => sizeLines('rows'), 'col-width': () => sizeLines('cols'), 'fit-rows': () => fitLines('rows'), 'fit-cols': () => fitLines('cols'),
  'add-sheet': addSheet,
  'freeze-row': () => freeze('row'), 'freeze-col': () => freeze('col'), 'freeze-here': () => freeze('here'), unfreeze: () => freeze('none'),
  gridlines: () => act(() => ops.setShowGrid(wb(), sheet(), !sheet().showGrid)),
  'toggle-sidebar': toggleSidebar,
  'zoom-in': () => setZoom((sheet().zoom || 1) + 0.1), 'zoom-out': () => setZoom((sheet().zoom || 1) - 0.1), 'zoom-actual': () => setZoom(1),
  'theme-system': () => applyTheme('system'), 'theme-light': () => applyTheme('light'), 'theme-dark': () => applyTheme('dark'),
  today: () => typeNow(todaySerial(), 'm/d/yyyy'), now: () => typeNow(nowSerial() % 1, 'h:mm AM/PM'),
  'fill-down': () => fillSelection('down'), 'fill-right': () => fillSelection('right'),
  about, shortcuts,
});
async function run(name) {
  const fn = app.actions[name];
  if (!fn) { console.warn('Unknown action', name); return; }
  if (isBusy()) return;
  try { await fn(); } catch (e) { console.error(e); toast(`Something went wrong: ${friendly(e)}`, { error: true }); }
}
app.run = run;

// ---- menus --------------------------------------------------------------------------------------------------------------
const mod = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+';
const item = (label, action, extra = {}) => ({ label, fn: () => run(action), id: action, ...extra });
const MENUS = {
  insert: () => [item('Chart…', 'chart'), item('Pivot table…', 'pivot'), item('Function…', 'insert-function'), item('Link…', 'link', { hint: `${mod}K` }), '-',
    item('Row above', 'insert-row-above'), item('Row below', 'insert-row-below'), item('Column left', 'insert-col-left'), item('Column right', 'insert-col-right'), '-',
    item('New sheet', 'add-sheet'), item("Today's date", 'today', { hint: `${mod};` }), item('Current time', 'now')],
  data: () => [item('Sort…', 'sort-custom'), item('Sort A to Z', 'sort-az'), item('Sort Z to A', 'sort-za'), '-',
    item('Filter', 'filter', { checked: !!sheet().filter, hint: `${mod}Shift+L` }), '-',
    item('Pivot table…', 'pivot'), item('Edit pivot table…', 'pivot-edit', { disabled: !sheet().pivots.length }), item('Refresh pivot tables', 'pivot-refresh'), '-',
    item('Data validation…', 'validation'), item('Remove duplicates…', 'remove-duplicates'), item('Text to columns…', 'text-to-columns'), '-',
    item('Delete a range of rows…', 'delete-row-range'), item('Delete a range of columns…', 'delete-col-range'), '-',
    item('Named ranges…', 'names')],
  format: () => [item('Format cells…', 'format-cells', { hint: `${mod}1` }), item('New conditional rule…', 'cond-new'), item('Manage conditional rules…', 'cond-manage'), '-',
    item('Row height…', 'row-height'), item('Column width…', 'col-width'), item('Fit row height', 'fit-rows'), item('Fit column width', 'fit-cols'), '-',
    item('Hide rows', 'hide-rows'), item('Show hidden rows', 'show-rows'), item('Hide columns', 'hide-cols'), item('Show hidden columns', 'show-cols'), '-',
    item('Clear formats', 'clear-formats'), item('Clear everything', 'clear-all')],
  view: () => { const t = store.get('theme', 'system'); return [item('Freeze top row', 'freeze-row'), item('Freeze first column', 'freeze-col'), item('Freeze up to this cell', 'freeze-here'),
    item('Unfreeze', 'unfreeze', { disabled: !sheet().freeze.rows && !sheet().freeze.cols }), '-',
    item('Gridlines', 'gridlines', { checked: sheet().showGrid }), item('Side panel', 'toggle-sidebar', { checked: !$('sidebar').hidden }), '-',
    item('Zoom in', 'zoom-in'), item('Zoom out', 'zoom-out'), item('100%', 'zoom-actual'), '-',
    { heading: 'Appearance' }, item('Match the system', 'theme-system', { checked: t === 'system' }), item('Light', 'theme-light', { checked: t === 'light' }), item('Dark', 'theme-dark', { checked: t === 'dark' })]; },
  more: () => [item('Save as…', 'save-as', { hint: `${mod}Shift+S` }), item('Export this sheet as CSV…', 'export-csv'), item('Print…', 'print', { hint: `${mod}P` }), '-',
    item('Find and replace…', 'replace', { hint: `${mod}H` }), item('Paste special…', 'paste-special'), '-',
    item('Keyboard shortcuts', 'shortcuts'), item('About InSys Sheets', 'about')],
  autosum: () => [['Sum', 'SUM'], ['Average', 'AVERAGE'], ['Count numbers', 'COUNT'], ['Largest', 'MAX'], ['Smallest', 'MIN']].map(([label, fn]) => ({ label, id: `fn-${fn}`, fn: () => autosum(fn) })).concat(['-', item('More functions…', 'insert-function')]),
  sort: () => [item('A to Z, smallest first', 'sort-az'), item('Z to A, largest first', 'sort-za'), '-', item('Custom sort…', 'sort-custom')],
  borders: () => [['All borders', 'all'], ['Outside', 'outer'], ['Inside', 'inner'], ['Top', 'top'], ['Bottom', 'bottom'], ['Left', 'left'], ['Right', 'right']].map(([label, kind]) => ({ label, id: `border-${kind}`, fn: () => borders(kind) }))
    .concat([{ label: 'Thick outside', id: 'border-thick', fn: () => borders('outer', { style: 'medium', color: '#000000' }) }, { label: 'Double bottom', id: 'border-double', fn: () => borders('bottom', { style: 'double', color: '#000000' }) }, '-', { label: 'No borders', id: 'border-none', fn: () => borders('none') }]),
  valign: () => { const v = activeStyle().valign || 'bottom'; return [['Top', 'top'], ['Middle', 'middle'], ['Bottom', 'bottom']].map(([label, k]) => ({ label, checked: v === k, fn: () => format({ valign: k === 'bottom' ? null : k }, 'Align') })); },
  condfmt: () => dlg.condMenu(app),
  zoom: () => [50, 75, 90, 100, 125, 150, 200, 300].map((p) => ({ label: `${p}%`, checked: Math.round((sheet().zoom || 1) * 100) === p, fn: () => setZoom(p / 100) })),
  sheets: () => wb().sheets.map((s, i) => ({ label: s.name, checked: i === wb().active, fn: () => activateSheet(i) })),
  findopts: () => { const o = state.find.opts; const flip = (k) => () => { o[k] = !o[k]; runFind(false); };
    return [{ label: 'Match case', checked: o.matchCase, fn: flip('matchCase') }, { label: 'Whole cell only', checked: o.wholeCell, fn: flip('wholeCell') }, { label: 'Look in formulas', checked: o.inFormulas, fn: flip('inFormulas') }, { label: 'All sheets', checked: o.allSheets, fn: flip('allSheets') }]; },
  textcolor: (el) => { colorMenu(el, 'text'); return null; },
  fillcolor: (el) => { colorMenu(el, 'fill'); return null; },
};
function cellMenu(anchor, hit) {
  if (!settle()) return;
  const s = sheet(), a = active(), g = range();
  const p = pivotAt(s, a.r, a.c);
  const rowsN = g.r2 - g.r1 + 1, colsN = g.c2 - g.c1 + 1;
  const base = [item('Cut', 'cut', { hint: `${mod}X` }), item('Copy', 'copy', { hint: `${mod}C` }), item('Paste', 'paste', { hint: `${mod}V` }), item('Paste values only', 'paste-values'), item('Paste special…', 'paste-special'), '-'];
  let items;
  if (hit.area === 'rowHeader') {
    items = [...base, item(rowsN > 1 ? `Insert ${rowsN} rows above` : 'Insert row above', 'insert-row-above'), item(rowsN > 1 ? `Insert ${rowsN} rows below` : 'Insert row below', 'insert-row-below'), item(rowsN > 1 ? `Delete ${rowsN} rows` : 'Delete row', 'delete-rows'), item('Delete a range of rows…', 'delete-row-range'), item('Clear contents', 'clear-contents'), '-',
      item('Row height…', 'row-height'), item('Fit row height', 'fit-rows'), item('Hide', 'hide-rows'), item('Show hidden rows', 'show-rows'), '-', item('Format cells…', 'format-cells')];
  } else if (hit.area === 'colHeader') {
    items = [...base, item(colsN > 1 ? `Insert ${colsN} columns left` : 'Insert column left', 'insert-col-left'), item(colsN > 1 ? `Insert ${colsN} columns right` : 'Insert column right', 'insert-col-right'), item(colsN > 1 ? `Delete ${colsN} columns` : 'Delete column', 'delete-cols'), item('Delete a range of columns…', 'delete-col-range'), item('Clear contents', 'clear-contents'), '-',
      item('Column width…', 'col-width'), item('Fit column width', 'fit-cols'), item('Hide', 'hide-cols'), item('Show hidden columns', 'show-cols'), '-',
      item('Sort A to Z', 'sort-az'), item('Sort Z to A', 'sort-za'), '-', item('Format cells…', 'format-cells')];
  } else if (hit.area === 'cell') {
    items = [...base, item('Insert row above', 'insert-row-above'), item('Insert column left', 'insert-col-left'), item('Delete row', 'delete-rows'), item('Delete column', 'delete-cols'), item('Clear contents', 'clear-contents', { hint: 'Del' }), '-',
      item('Sort A to Z', 'sort-az'), item('Sort Z to A', 'sort-za'), item('Filter', 'filter', { checked: !!s.filter }), '-',
      item('Format cells…', 'format-cells', { hint: `${mod}1` }), item('Data validation…', 'validation'), item(s.links.has(a.r * MAX_COLS + a.c) ? 'Change link…' : 'Link…', 'link'), item('Name this range…', 'names')];
    if (p) items.push('-', item('Edit pivot table…', 'pivot-edit'), item('Refresh pivot tables', 'pivot-refresh'), { label: 'Delete pivot table', id: 'pivot-delete', fn: () => act(() => deletePivot(wb(), s, p.id)) });
  } else return;
  showMenu(anchor, items);
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action], [data-menu]');
  if (!btn || btn.disabled || btn.closest('.menu')) return;
  if (btn.dataset.action) { run(btn.dataset.action); return; }
  const build = MENUS[btn.dataset.menu];
  if (!build) return;
  const items = build(btn);
  if (items) showMenu(btn, items);
});
// buttons must not take the focus away from the cell being edited
document.addEventListener('pointerdown', (e) => { const el = e.target.closest('.tb, .tool, .sheettab, .sidelist .it'); if (el && !el.closest('#findbar') && !e.target.closest('input')) e.preventDefault(); });

// ---- keyboard -----------------------------------------------------------------------------------------------------------
function gridKey(e) {
  if (editor.active || isBusy() || (e.target !== $('gridHost') && e.target !== document.body)) return;
  const ctrl = e.ctrlKey || e.metaKey, shift = e.shiftKey, key = e.key;
  const stop = () => { e.preventDefault(); e.stopPropagation(); };
  const arrow = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[key];
  if (charts.selected) {
    if (key === 'Delete' || key === 'Backspace') { stop(); deleteChart(charts.selected); return; }
    if (key === 'Escape') { stop(); charts.select(null); return; }
    if (key === 'Enter') { stop(); dlg.chartEditor(app, sheet().charts.find((c) => c.id === charts.selected)); return; }
  }
  if (arrow) {
    stop();
    if (e.altKey && key === 'ArrowDown') { const a = active(), btn = grid.buttonAt(a.r, a.c); if (btn) app.on.cellButton(btn, a.r, a.c); return; }
    grid.move(arrow[0], arrow[1], { extend: shift, jump: ctrl });
    return;
  }
  if (ctrl && !e.altKey) {
    const k = key.toLowerCase();
    const map = { b: 'bold', i: 'italic', u: 'underline', d: 'fill-down', r: 'fill-right', k: 'link', 1: 'format-cells', ';': 'today', 5: 'strike' };
    if (shift && k === 'l') { stop(); run('filter'); return; }
    if (shift && k === 'v') { stop(); run('paste-values'); return; }
    if (!shift && map[k]) { stop(); run(map[k]); return; }
    if (k === 'a') {
      stop();
      const g = range(), reg = regionAround(active().r, active().c);
      const whole = { r1: 0, c1: 0, r2: MAX_ROWS - 1, c2: MAX_COLS - 1 };
      const same = g.r1 === reg.r1 && g.c1 === reg.c1 && g.r2 === reg.r2 && g.c2 === reg.c2;
      grid.selectRange(same || (reg.r1 === reg.r2 && reg.c1 === reg.c2) ? whole : reg, active());
      return;
    }
    if (key === ' ') { stop(); const g = range(); grid.selectRange({ r1: 0, c1: g.c1, r2: MAX_ROWS - 1, c2: g.c2 }, active()); return; }
    if (key === 'Home') { stop(); grid.select(sheet().freeze.rows, sheet().freeze.cols, { extend: shift }); return; }
    if (key === 'End') { stop(); const b = wb().bounds(sheet()); grid.select(Math.max(0, b.rows - 1), Math.max(0, b.cols - 1), { extend: shift }); return; }
    if (key === 'PageDown') { stop(); activateSheet(wb().active + 1); return; }
    if (key === 'PageUp') { stop(); activateSheet(wb().active - 1); return; }
    return;
  }
  if (e.altKey && key === '=') { stop(); autosum('SUM'); return; }
  if (e.altKey) return;
  switch (key) {
    case 'Enter': stop(); walk(shift ? -1 : 1, 0); return;
    case 'Tab': stop(); walk(0, shift ? -1 : 1); return;
    case 'PageDown': stop(); grid.move(1, 0, { page: true, extend: shift }); return;
    case 'PageUp': stop(); grid.move(-1, 0, { page: true, extend: shift }); return;
    case 'Home': stop(); grid.select(active().r, sheet().freeze.cols, { extend: shift }); return;
    case 'End': { stop(); const b = wb().bounds(sheet()); let c = b.cols - 1; while (c > 0 && wb().valueAt(sheet(), active().r, c) === null) c--; grid.select(active().r, Math.max(0, c), { extend: shift }); return; }
    case 'F2': stop(); if (!pivotGuard()) editor.start({}); return;
    case 'Delete': case 'Backspace': stop(); clearCells('contents'); return;
    case 'Escape': if (state.painter) { state.painter = null; updateSelectionUi(); } if (state.clip) { state.clip = null; grid.clipRange = null; grid.invalidate(); } return;
    case ' ': if (shift) { stop(); const g = range(); grid.selectRange({ r1: g.r1, c1: 0, r2: g.r2, c2: MAX_COLS - 1 }, active()); return; } break;
    default:
  }
  if (key.length === 1 && !ctrl) {
    // typing starts an edit that replaces what the cell holds
    if (pivotGuard()) { stop(); return; }
    stop();
    editor.start({ text: key });
    editor.onInput(editor.input);
  }
}
document.addEventListener('keydown', (e) => {
  if (dialogOpen() || isBusy()) return;
  const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (ctrl && !e.altKey) {
    const map = { s: e.shiftKey ? 'save-as' : 'save', o: 'open', n: 'new', p: 'print', f: 'find', h: 'replace' };
    if (map[k] && !(k === 'h' && navigator.platform.startsWith('Mac'))) { e.preventDefault(); run(map[k]); return; }
    if ((k === 'z' || k === 'y') && !(isTyping() && !editor.active)) {
      if (editor.active) return; // the text box has its own undo
      e.preventDefault();
      run(k === 'y' || e.shiftKey ? 'redo' : 'undo');
      return;
    }
  }
  // when nothing has the focus (a menu or a dialog just closed), the keys go to the cells
  if (e.target === document.body && !menuOpen()) { focusGrid(); gridKey(e); if (e.defaultPrevented) return; }
  if (e.key === 'F3' || (ctrl && k === 'g')) { if (!$('findbar').hidden) { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); } return; }
  if (e.key === 'Escape' && !$('findbar').hidden && $('findbar').contains(document.activeElement)) { e.preventDefault(); closeFind(); }
});

// ---- start --------------------------------------------------------------------------------------------------------------
function boot() {
  applyTheme();
  $('fontName').append(...FONTS.map((f) => h('option', { value: f }, f)));
  $('fontSize').append(...SIZES.map((n) => h('option', { value: String(n) }, String(n))));
  $('numFmt').append(...NUM_FORMATS.map(([label, code]) => h('option', { value: code }, label)), h('option', { value: '__more' }, 'More formats…'));
  applyIcons(document);
  // the tool row is always one row: what a narrow window cannot show goes under "More tools" at its end
  app.toolRow = keepOneRow($('toolbar'), { more: $('toolbarMore') });
  $('noticeClose').addEventListener('click', () => { $('notice').hidden = true; focusGrid(); });
  grid = new Grid($('gridHost'), app);
  app.grid = grid;
  editor = new Editor(app);
  app.editor = editor;
  charts = new ChartLayer(app);
  app.charts = charts;
  setWorkbook(state.wb, { name: 'Book1', kind: 'xlsx' });

  $('gridHost').addEventListener('keydown', gridKey);
  // the format painter paints when the mouse is let go, so a drag paints the whole range
  $('gridCanvas').addEventListener('pointerup', () => { if (state.painter && !editor.active) setTimeout(() => { if (state.painter) applyPainter(); }, 0); });
  $('fontName').addEventListener('change', (e) => { format({ font: e.target.value === 'Calibri' ? null : e.target.value }, 'Font'); focusGrid(); });
  $('fontSize').addEventListener('change', (e) => { format({ size: Number(e.target.value) === 11 ? null : Number(e.target.value) }, 'Font size'); focusGrid(); });
  $('numFmt').addEventListener('change', (e) => { const v = e.target.value; if (v === '__more') { updateSelectionUi(); dlg.formatCells(app); } else if (v !== '__custom') { setNumFmt(v); focusGrid(); } });
  const nameBox = $('nameBox');
  nameBox.addEventListener('focus', () => nameBox.select());
  nameBox.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { focusGrid(); updateSelectionUi(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const text = nameBox.value.trim();
    if (!text) { focusGrid(); return; }
    if (goTo(text)) return;
    const problem = ops.nameProblem(wb(), text);
    if (problem) { toast(parseRangeName(text) ? 'That cell does not exist.' : problem, { error: true }); nameBox.select(); return; }
    act(() => ops.defineName(wb(), text, sheetRangeName(sheet().name, range(), true)));
    toast(`"${text}" now names ${rangeName(range())}.`);
    focusGrid(); updateSelectionUi();
  });
  nameBox.addEventListener('blur', () => updateSelectionUi());
  $('findInput').addEventListener('input', () => runFind(false));
  $('findInput').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); $('findInput').focus(); } else if (e.key === 'Escape') closeFind(); });
  $('replaceInput').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); replaceFound(false); $('replaceInput').focus(); } else if (e.key === 'Escape') closeFind(); });
  $('fnSearch').addEventListener('input', renderFunctions);
  $('fnSearch').addEventListener('keydown', (e) => e.stopPropagation());
  for (const tab of document.querySelectorAll('#sidebar .tab')) tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll('#sidebar .tab')) { t.classList.toggle('active', t === tab); $(t.dataset.pane).hidden = t !== tab; }
    renderNames();
  });
  if (store.get('sidebar', false)) toggleSidebar();
  // files dropped on the window
  window.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (!f || dialogOpen()) return;
    if (!(await confirmDiscard())) return;
    await openFile({ name: f.name, path: null, data: new Uint8Array(await f.arrayBuffer()) });
  });
  window.addEventListener('beforeunload', (e) => { if (!native && wb().dirty && !window.insysNoPrompt) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('afterprint', () => { $('printArea').textContent = ''; });
}

boot();
// A hook for the tests and for looking around in the developer tools.
window.insysApp = Object.assign(app, { ops, openFile, save, bytesFor, setWorkbook, newBook, state, autosum, colorMenu, borders });
if (native) {
  native.onMenu((action) => run(action));
  native.onOpenFile(async (file) => { if (await confirmDiscard()) openFile(file); });
  const info = await native.ready();
  app.version = info.version;
  app.platform = info.platform;
  document.body.dataset.platform = info.platform;
  if (info.file && info.file.error) await alertBox('This file could not be opened', `${info.file.name}: ${info.file.error}`);
  else if (info.file) await openFile(info.file);
}
document.body.dataset.ready = '1';
