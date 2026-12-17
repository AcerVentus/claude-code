// The dialogs and drop-down panels: format cells, sort, filter, names, conditional formatting,
// data validation, charts, pivot tables and the smaller ones.
import { h, dialog, formDialog, showMenu, closeMenu, toast, confirmBox } from './ui.js';
import * as ops from './core/ops.js';
import { OpError } from './core/ops.js';
import { rangeName, sheetRangeName, colName, cellName, MAX_ROWS, MAX_COLS } from './core/refs.js';
import { RefVal, FErr, parseInput } from './core/values.js';
import { formatValue } from './core/numfmt.js';
import { parseFormula } from './core/formula.js';
import { describeRule, validationAt } from './core/rules.js';
import { CHART_TYPES, newChart, seriesFromRange, chartData } from './core/chart.js';
import { renderChart } from './chartview.js';
import { AGGREGATES, SHOW_AS, DATE_GROUPS, pivotFields, pivotItems, newPivot, refreshPivot, pivotSource } from './core/pivot.js';
import { FN_INFO, FN_CATEGORIES } from './fninfo.js';

// ---- small builders -------------------------------------------------------------------------------------------------
const select = (options, value, attrs = {}) => h('select', attrs, options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(value) }, label)));
function check(label, checked, attrs = {}) { const input = h('input', { type: 'checkbox', checked: !!checked, ...attrs }); return { el: h('label', { class: 'check' }, input, label), input }; }
const text = (value, attrs = {}) => { const el = h('input', { type: 'text', spellcheck: false, autocomplete: 'off', ...attrs }); el.value = value ?? ''; return el; };
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
const quote = (s) => `"${String(s).replace(/"/g, '""')}"`;
const CANCEL_OK = (okLabel, validate) => [{ label: 'Cancel', value: false }, { label: okLabel, value: true, primary: true, validate }];

/** A range the user typed ("B2:D9" or "Sheet2!A:C") as { sheet, g }, or null. */
function readRange(app, src) {
  const wb = app.wb();
  const t = String(src || '').trim().replace(/^=/, '');
  if (!t) return null;
  try {
    const v = wb.evalText(t, wb.sheet, 0, 0);
    if (v instanceof RefVal) return { sheet: v.sheet, g: { r1: v.r1, c1: v.c1, r2: v.r2, c2: v.c2 } };
  } catch { /* not a range */ }
  return null;
}
/** Several ranges of the current sheet, separated by commas. */
function readRanges(app, src) {
  const out = [];
  for (const part of String(src || '').split(',')) {
    if (!part.trim()) continue;
    const x = readRange(app, part);
    if (!x || x.sheet !== app.wb().sheet) return null;
    out.push(x.g);
  }
  return out.length ? out : null;
}
/** What was typed in a rule box as a formula: 5 stays 5, a date becomes its number, =A1 loses the "=", other text is quoted. */
function toFormula(src) {
  const t = String(src ?? '').trim();
  if (t.startsWith('=')) return t.slice(1);
  if (t === '') return '';
  const p = parseInput(t);
  if (p.f !== undefined) return p.f;
  if (typeof p.v === 'number') return String(p.v);
  if (typeof p.v === 'boolean') return p.v ? 'TRUE' : 'FALSE';
  return quote(t);
}
function fromFormula(f) {
  const t = String(f ?? '');
  if (t === '') return '';
  if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(t)) return t;
  if (/^"(?:[^"]|"")*"$/.test(t)) return t.slice(1, -1).replace(/""/g, '"');
  return `=${t}`;
}
function formulaProblem(f) { if (f === '') return 'Fill in a value.'; try { parseFormula(f); return null; } catch (e) { return e.message || 'This formula cannot be read.'; } }
/** The heading of a column of a block, or "Column C". */
function columnLabel(app, g, c, header) {
  const wb = app.wb();
  if (header) { const v = wb.valueAt(wb.sheet, g.r1, c); if (v !== null && !(v instanceof FErr)) return formatValue(v, wb.sheet.styleAt(g.r1, c).fmt).text; }
  return `Column ${colName(c)}`;
}
/** Take the cells of `cut` out of a list of ranges. */
function subtract(ranges, cut) {
  const out = [];
  for (const g of ranges) {
    if (g.r1 > cut.r2 || g.r2 < cut.r1 || g.c1 > cut.c2 || g.c2 < cut.c1) { out.push(g); continue; }
    if (g.r1 < cut.r1) out.push({ r1: g.r1, c1: g.c1, r2: cut.r1 - 1, c2: g.c2 });
    if (g.r2 > cut.r2) out.push({ r1: cut.r2 + 1, c1: g.c1, r2: g.r2, c2: g.c2 });
    const r1 = Math.max(g.r1, cut.r1), r2 = Math.min(g.r2, cut.r2);
    if (g.c1 < cut.c1) out.push({ r1, c1: g.c1, r2, c2: cut.c1 - 1 });
    if (g.c2 > cut.c2) out.push({ r1, c1: cut.c2 + 1, r2, c2: g.c2 });
  }
  return out;
}
/** A colour box with a tick that turns it on: value() is the colour or null. */
function colorPick(label, value, fallback) {
  const on = h('input', { type: 'checkbox', checked: !!value });
  const input = h('input', { type: 'color', value: value || fallback });
  input.addEventListener('input', () => { on.checked = true; on.dispatchEvent(new Event('change', { bubbles: true })); });
  return { el: h('label', {}, on, label, input), value: () => (on.checked ? input.value : null), on, input };
}

// ---- filter drop-down -------------------------------------------------------------------------------------------------
export function filterMenu(app, anchor, offset) {
  const wb = app.wb(), sheet = wb.sheet, f = sheet.filter;
  if (!f) return;
  const col = f.range.c1 + offset;
  const cur = f.cols && f.cols[offset];
  const values = ops.filterValues(wb, sheet, offset);
  const picked = new Set(cur && cur.kind === 'values' ? cur.values : values.map((v) => v.text));
  if (cur && cur.kind === 'values' && cur.blanks) picked.add('');
  const search = h('input', { type: 'search', class: 'filtersearch', placeholder: 'Search', 'aria-label': 'Search the values' });
  const list = h('div', { class: 'filterlist' });
  const shown = () => { const q = search.value.trim().toLowerCase(); return values.filter((v) => !q || v.text.toLowerCase().includes(q)); };
  const draw = () => {
    const vis = shown();
    const all = h('input', { type: 'checkbox', checked: vis.length > 0 && vis.every((v) => picked.has(v.text)) });
    all.addEventListener('change', () => { for (const v of vis) { if (all.checked) picked.add(v.text); else picked.delete(v.text); } draw(); });
    list.replaceChildren(h('label', {}, all, h('b', {}, search.value ? '(Select all found)' : '(Select all)')), ...vis.slice(0, 2000).map((v) => {
      const box = h('input', { type: 'checkbox', checked: picked.has(v.text), dataset: { value: v.text } });
      box.addEventListener('change', () => { if (box.checked) picked.add(v.text); else picked.delete(v.text); all.checked = vis.every((x) => picked.has(x.text)); });
      return h('label', { title: v.text }, box, v.text === '' ? '(Blanks)' : v.text);
    }));
  };
  search.addEventListener('input', draw);
  search.addEventListener('keydown', (e) => e.stopPropagation());
  const sort = (desc) => { closeMenu(); app.act(() => { ops.sortRange(wb, sheet, ops.filterExtent(wb, sheet), [{ col, desc }], true); ops.reapplyFilter(wb, sheet); }); };
  const apply = () => {
    const vis = new Set(shown().map((v) => v.text));
    const keep = values.filter((v) => picked.has(v.text) && vis.has(v.text));
    closeMenu();
    if (!keep.length) { toast('Tick at least one value.'); return; }
    const crit = keep.length === values.length ? null : { kind: 'values', values: keep.filter((v) => v.text !== '').map((v) => v.text), blanks: keep.some((v) => v.text === '') };
    app.act(() => ops.setFilterColumn(wb, sheet, offset, crit));
    app.focusGrid();
  };
  const menu = showMenu(anchor, [
    { label: 'Sort A to Z, smallest first', id: 'filter-sort-az', fn: () => sort(false) },
    { label: 'Sort Z to A, largest first', id: 'filter-sort-za', fn: () => sort(true) },
    '-',
    { label: 'Filter by condition…', id: 'filter-condition', fn: () => conditionFilter(app, offset, cur) },
    { label: 'Top or bottom values…', id: 'filter-top', fn: () => topFilter(app, offset, cur) },
    { label: 'Clear this filter', id: 'filter-clear', disabled: !cur, fn: () => app.act(() => ops.setFilterColumn(wb, sheet, offset, null)) },
    '-',
    { el: search }, { el: list },
    { el: h('div', { class: 'row' }, h('button', { onclick: () => closeMenu() }, 'Cancel'), h('button', { class: 'primary', dataset: { id: 'filter-ok' }, onclick: apply }, 'OK')) },
  ]);
  menu.classList.add('filtermenu');
  draw();
}
const FILTER_OPS = [['equal', 'equals'], ['notEqual', 'does not equal'], ['greaterThan', 'is greater than'], ['greaterThanOrEqual', 'is at least'], ['lessThan', 'is less than'], ['lessThanOrEqual', 'is at most'],
  ['contains', 'contains'], ['notContains', 'does not contain'], ['begins', 'begins with'], ['ends', 'ends with']];
async function conditionFilter(app, offset, cur) {
  const wb = app.wb(), sheet = wb.sheet;
  // text tests are stored the way Excel stores them: as "equals" with * wildcards
  const unpack = (t) => {
    if (!t) return ['equal', ''];
    const v = String(t.val ?? '');
    if ((t.op === 'equal' || t.op === 'notEqual') && /^\*.*\*$/.test(v) && v.length > 1) return [t.op === 'equal' ? 'contains' : 'notContains', v.slice(1, -1)];
    if (t.op === 'equal' && /\*$/.test(v)) return ['begins', v.slice(0, -1)];
    if (t.op === 'equal' && /^\*/.test(v)) return ['ends', v.slice(1)];
    return [t.op, v];
  };
  const pack = (op, v) => ({ contains: { op: 'equal', val: `*${v}*` }, notContains: { op: 'notEqual', val: `*${v}*` }, begins: { op: 'equal', val: `${v}*` }, ends: { op: 'equal', val: `*${v}` } }[op] || { op, val: v });
  const tests = cur && cur.kind === 'custom' ? cur.tests : [];
  const [op1, v1] = unpack(tests[0]), [op2, v2] = unpack(tests[1]);
  const s1 = select(FILTER_OPS, op1), t1 = text(v1), s2 = select([['', '(no second test)'], ...FILTER_OPS], tests[1] ? op2 : ''), t2 = text(v2);
  const join = select([['and', 'And'], ['or', 'Or']], cur && cur.kind === 'custom' && cur.and === false ? 'or' : 'and');
  const ok = await dialog({
    title: 'Filter by condition', content: h('div', {}, h('p', {}, 'Show the rows where the value'), h('div', { class: 'line' }, s1, t1), h('div', { class: 'line' }, join), h('div', { class: 'line' }, s2, t2),
      h('p', { class: 'hint' }, 'In text, ? stands for one character and * for any run of characters.')),
    buttons: CANCEL_OK('OK'),
  });
  if (!ok) return;
  const list = [pack(s1.value, t1.value.trim())];
  if (s2.value) list.push(pack(s2.value, t2.value.trim()));
  app.act(() => ops.setFilterColumn(wb, sheet, offset, { kind: 'custom', and: join.value === 'and', tests: list }));
}
async function topFilter(app, offset, cur) {
  const v = await formDialog({
    title: 'Top or bottom values',
    fields: [{ name: 'top', label: 'Show', type: 'select', value: cur && cur.kind === 'top' && !cur.top ? 'bottom' : 'top', options: [{ value: 'top', label: 'The largest' }, { value: 'bottom', label: 'The smallest' }] },
      { name: 'val', label: 'How many', type: 'number', value: cur && cur.kind === 'top' ? cur.val : 10, min: 1, max: 500 },
      { name: 'percent', label: 'Count in percent of the rows', type: 'checkbox', value: !!(cur && cur.kind === 'top' && cur.percent) }],
    validate: (x) => (Number.isInteger(x.val) && x.val >= 1 && x.val <= 500 ? null : 'Type a whole number from 1 to 500.'),
  });
  if (!v) return;
  app.act(() => ops.setFilterColumn(app.wb(), app.wb().sheet, offset, { kind: 'top', top: v.top === 'top', percent: v.percent, val: v.val }));
}

// ---- sort -------------------------------------------------------------------------------------------------------------
export async function sortDialog(app) {
  const wb = app.wb(), sheet = wb.sheet, g = app.dataRange();
  if (g.r1 === g.r2) { toast('There is nothing to sort here. Select the rows to sort.'); return; }
  app.grid.selectRange(g, app.active().r >= g.r1 && app.active().r <= g.r2 && app.active().c >= g.c1 && app.active().c <= g.c2 ? app.active() : null);
  const a = app.active();
  const levels = [{ col: a.c >= g.c1 && a.c <= g.c2 ? a.c : g.c1, desc: false }];
  const header = check('The first row holds headings', app.looksLikeHeader(g));
  const body = h('div');
  const draw = () => {
    const cols = [];
    for (let c = g.c1; c <= Math.min(g.c2, g.c1 + 300); c++) cols.push([c, columnLabel(app, g, c, header.input.checked)]);
    body.replaceChildren(...levels.map((lv, i) => {
      const sc = select(cols, lv.col, { 'aria-label': 'Column' }), so = select([['asc', 'A to Z, smallest first'], ['desc', 'Z to A, largest first']], lv.desc ? 'desc' : 'asc', { 'aria-label': 'Order' });
      sc.addEventListener('change', () => { lv.col = Number(sc.value); });
      so.addEventListener('change', () => { lv.desc = so.value === 'desc'; });
      return h('div', { class: 'line' }, h('span', { style: { width: '54px' } }, i ? 'Then by' : 'Sort by'), sc, so,
        levels.length > 1 ? h('button', { class: 'mini', title: 'Remove this level', onclick: () => { levels.splice(i, 1); draw(); } }, '×') : null);
    }), levels.length < 5 ? h('button', { class: 'mini', onclick: () => { const used = new Set(levels.map((l) => l.col)); let c = g.c1; while (used.has(c) && c < g.c2) c++; levels.push({ col: c, desc: false }); draw(); } }, 'Add a level') : null);
  };
  header.input.addEventListener('change', draw);
  draw();
  const ok = await dialog({ title: `Sort ${rangeName(g)}`, wide: true, content: h('div', {}, header.el, body), buttons: CANCEL_OK('Sort') });
  if (!ok) return;
  app.act(() => { if (ops.sortRange(wb, sheet, g, levels.map((l) => ({ col: l.col, desc: l.desc })), header.input.checked) === false) toast('Already in this order.'); });
}

// ---- names ------------------------------------------------------------------------------------------------------------
export async function namesDialog(app) {
  const wb = app.wb(), sheet = wb.sheet;
  let current = null;
  const list = h('div', { class: 'listbox' });
  const name = text('', { placeholder: 'For example Sales', 'aria-label': 'Name' }), ref = text(sheetRangeName(sheet.name, app.range(), true), { 'aria-label': 'Refers to' });
  const err = h('div', { class: 'err' });
  const del = h('button', { class: 'mini', disabled: true, onclick: () => { if (current) { app.act(() => ops.deleteName(wb, current)); current = null; name.value = ''; draw(); } } }, 'Delete');
  const draw = () => {
    const names = [...wb.names.values()].sort((a, b) => a.name.localeCompare(b.name));
    list.replaceChildren(...(names.length ? names.map((n) => h('div', { class: `it${current && n.name.toLowerCase() === current.toLowerCase() ? ' on' : ''}`, onclick: () => { current = n.name; name.value = n.name; ref.value = n.ref; err.textContent = ''; draw(); } },
      h('b', {}, n.name), h('span', { class: 'grow' }, n.ref))) : [h('div', { class: 'none' }, 'No names yet.')]));
    del.disabled = !current;
    save.textContent = current ? 'Change' : 'Add';
  };
  const save = h('button', { class: 'mini primary', dataset: { id: 'name-save' }, onclick: () => {
    const n = name.value.trim(), r = ref.value.trim().replace(/^=/, '');
    const problem = ops.nameProblem(wb, n, current);
    if (problem) { err.textContent = problem; return; }
    try { ops.defineName(wb, n, r, current); } catch (e) { err.textContent = e instanceof OpError ? e.message : String(e.message || e); return; }
    err.textContent = ''; current = n; draw();
  } }, 'Add');
  draw();
  await dialog({
    title: 'Named ranges', wide: true,
    content: h('div', {}, list, h('div', { class: 'cols' }, field('Name', name), field('Refers to', ref)), err,
      h('div', { class: 'line' }, save, del, h('button', { class: 'mini', onclick: () => { current = null; name.value = ''; ref.value = sheetRangeName(sheet.name, app.range(), true); draw(); name.focus(); } }, 'New'),
        h('span', {}, 'A name can be used in formulas, for example =SUM(Sales).'))),
    buttons: [{ label: 'Close', value: null }],
  });
  app.refresh();
}

// ---- format cells -------------------------------------------------------------------------------------------------------
const LINES = [['thin', 'Thin'], ['medium', 'Medium'], ['thick', 'Thick'], ['dashed', 'Dashed'], ['dotted', 'Dotted'], ['double', 'Double']];
export async function formatCells(app) {
  const wb = app.wb(), sheet = wb.sheet, a = app.active(), st = sheet.styleAt(a.r, a.c);
  const sample = wb.valueAt(sheet, a.r, a.c);
  const fmt0 = st.fmt || 'General';
  const known = app.NUM_FORMATS.some(([, c]) => c === fmt0);
  const cat = select([...app.NUM_FORMATS.map(([label, c]) => [c, label]), ['__custom', 'Custom']], known ? fmt0 : '__custom', { 'aria-label': 'Number format' });
  const code = text(fmt0, { 'aria-label': 'Format code' });
  const preview = h('div', { class: 'preview' });
  const showPreview = () => {
    const v = typeof sample === 'number' ? sample : 1234.5;
    try { const f = formatValue(v, code.value || 'General'); preview.textContent = f.text; preview.style.color = f.color || ''; } catch { preview.textContent = 'This format code cannot be used'; }
  };
  cat.addEventListener('change', () => { if (cat.value !== '__custom') code.value = cat.value; showPreview(); });
  code.addEventListener('input', () => { cat.value = app.NUM_FORMATS.some(([, c]) => c === code.value) ? code.value : '__custom'; showPreview(); });
  showPreview();
  const font = select([['', 'Calibri (default)'], ...app.FONTS.filter((f) => f !== 'Calibri').map((f) => [f, f])], st.font || '');
  const size = h('input', { type: 'number', min: 1, max: 409, step: 1, value: st.size || 11 });
  const bold = check('Bold', st.bold), italic = check('Italic', st.italic), under = check('Underline', st.underline), strike = check('Strike through', st.strike);
  const color = colorPick('Text colour', st.color, '#d93025'), fill = colorPick('Fill colour', st.fill, '#fff2cc');
  const align = select([['', 'Automatic'], ['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], st.align || '');
  const valign = select([['', 'Bottom'], ['middle', 'Middle'], ['top', 'Top']], st.valign || '');
  const wrap = check('Wrap text', st.wrap);
  const indent = h('input', { type: 'number', min: 0, max: 15, step: 1, value: st.indent || 0 });
  const rotate = h('input', { type: 'number', min: -90, max: 90, step: 15, value: st.rotate || 0 });
  const bKind = select([['', 'Leave as they are'], ['all', 'All borders'], ['outer', 'Outside'], ['inner', 'Inside'], ['top', 'Top'], ['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right'], ['horizontal', 'Between rows'], ['vertical', 'Between columns'], ['none', 'No borders']], '');
  const bStyle = select(LINES, 'thin'), bColor = h('input', { type: 'color', value: '#000000' });
  const panes = {
    Number: h('div', {}, h('div', { class: 'cols' }, field('Kind', cat), field('Format code', code)), h('h3', {}, 'Preview'), preview,
      h('p', { class: 'hint' }, 'Format codes work as in Excel, for example 0.00, #,##0, 0%, yyyy-mm-dd or [Red]-0.0;0.0')),
    Font: h('div', {}, h('div', { class: 'cols' }, field('Font', font), field('Size', size)), h('div', { class: 'stylebar' }, bold.el, italic.el, under.el, strike.el), h('div', { class: 'stylebar', style: { marginTop: '10px' } }, color.el)),
    Alignment: h('div', {}, h('div', { class: 'cols' }, field('Across', align), field('Up and down', valign)), h('div', { class: 'cols' }, field('Indent', indent), field('Turn the text (degrees)', rotate)), wrap.el),
    'Fill and borders': h('div', {}, h('div', { class: 'stylebar' }, fill.el), h('h3', {}, 'Borders'), h('div', { class: 'line' }, bKind, bStyle, bColor)),
  };
  const seg = h('div', { class: 'seg' });
  const holder = h('div', { style: { minHeight: '210px' } });
  const show = (name) => { for (const b of seg.children) b.classList.toggle('on', b.textContent === name); holder.replaceChildren(panes[name]); };
  for (const name of Object.keys(panes)) seg.append(h('button', { onclick: () => show(name) }, name));
  show('Number');
  const err = h('div', { class: 'err' });
  const ok = await dialog({
    title: 'Format cells', wide: true, content: h('div', {}, seg, holder, err),
    buttons: CANCEL_OK('OK', () => { try { formatValue(1, code.value || 'General'); } catch { err.textContent = 'This format code cannot be used.'; show('Number'); return false; } return true; }),
  });
  if (!ok) return;
  // only what was changed in the dialog is applied, so a mixed selection keeps the rest
  const patch = {};
  const set = (key, now, was) => { if ((now ?? null) !== (was ?? null)) patch[key] = now; };
  set('fmt', code.value && code.value !== 'General' ? code.value : null, st.fmt && st.fmt !== 'General' ? st.fmt : null);
  set('font', font.value || null, st.font || null);
  set('size', Number(size.value) && Number(size.value) !== 11 ? Math.max(1, Math.min(409, Number(size.value))) : null, st.size || null);
  set('bold', bold.input.checked || null, st.bold || null); set('italic', italic.input.checked || null, st.italic || null);
  set('underline', under.input.checked || null, st.underline || null); set('strike', strike.input.checked || null, st.strike || null);
  set('color', color.value(), st.color || null); set('fill', fill.value(), st.fill || null);
  set('align', align.value || null, st.align || null); set('valign', valign.value || null, st.valign || null);
  set('wrap', wrap.input.checked || null, st.wrap || null);
  set('indent', Math.max(0, Math.min(15, Math.round(Number(indent.value) || 0))) || null, st.indent || null);
  set('rotate', Math.max(-90, Math.min(90, Math.round(Number(rotate.value) || 0))) || null, st.rotate || null);
  app.act(() => wb.transact('Format cells', () => {
    if (Object.keys(patch).length) for (const g of app.grid.sel.ranges) ops.formatRange(wb, sheet, g, patch, 'Format cells');
    if (bKind.value) for (const g of app.grid.sel.ranges) ops.setBorders(wb, sheet, g, bKind.value, { style: bStyle.value, color: bColor.value });
  }));
  app.focusGrid();
}

// ---- link, paste special, remove duplicates, text to columns -------------------------------------------------------------
export async function linkDialog(app) {
  const wb = app.wb(), sheet = wb.sheet, a = app.active();
  const cur = sheet.links.get(a.r * MAX_COLS + a.c) || '';
  const shown = wb.valueAt(sheet, a.r, a.c);
  const url = text(cur, { placeholder: 'https://example.com or mailto:someone@example.com' });
  const label = text(shown === null ? '' : formatValue(shown, sheet.styleAt(a.r, a.c).fmt).text, { placeholder: 'Leave empty to show the address' });
  const err = h('div', { class: 'err' });
  const fix = (u) => { u = u.trim(); if (!u) return ''; if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith('#')) return u; if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u)) return `mailto:${u}`; return `https://${u}`; };
  const answer = await dialog({
    title: cur ? 'Change link' : 'Add a link', content: h('div', {}, field('Address', url), field('Text in the cell', label), err),
    buttons: [{ label: 'Cancel', value: false }, ...(cur ? [{ label: 'Remove link', value: 'remove' }] : []),
      { label: 'OK', value: true, primary: true, validate: () => { const u = fix(url.value); if (!u) { err.textContent = 'Type an address.'; return false; } if (!/^(https?:|mailto:|#)/i.test(u)) { err.textContent = 'Only web addresses, mail addresses and places in this workbook (#Sheet1!A1) can be linked.'; return false; } return true; } }],
  });
  if (!answer) return;
  app.act(() => wb.transact(answer === 'remove' ? 'Remove link' : 'Link', () => {
    if (answer === 'remove') { ops.setLink(wb, sheet, a.r, a.c, ''); ops.formatRange(wb, sheet, { r1: a.r, c1: a.c, r2: a.r, c2: a.c }, { underline: null, color: null }); return; }
    const u = fix(url.value);
    ops.setLink(wb, sheet, a.r, a.c, u);
    const t = label.value.trim() || u.replace(/^mailto:/, '');
    if (wb.formulaAt(sheet, a.r, a.c) === null) wb.setCell(sheet, a.r, a.c, { v: t, s: sheet.styleIdAt(a.r, a.c) });
  }));
}
export async function pasteSpecial(app) {
  const clip = app.state.clip;
  if (!clip) { toast('Copy some cells in InSys Sheets first. Paste special works with cells copied here.'); return; }
  const v = await formDialog({
    title: 'Paste special',
    fields: [{ name: 'mode', type: 'radio', value: 'all', options: [
      { value: 'all', label: 'Everything', desc: 'Values, formulas and formats' }, { value: 'values', label: 'Values only', desc: 'What the cells show now, without formulas or formats' },
      { value: 'formulas', label: 'Formulas only', desc: 'Formulas and values, keeping the formats that are here' }, { value: 'formats', label: 'Formats only', desc: 'Colours, borders and number formats' }] },
    { name: 'transpose', label: 'Swap rows and columns', type: 'checkbox', value: false }],
    okLabel: 'Paste',
  });
  if (!v) return;
  app.pasteInto(null, { mode: v.mode, transpose: v.transpose });
}
export async function removeDuplicates(app) {
  const wb = app.wb(), sheet = wb.sheet, g = app.dataRange();
  if (g.r1 === g.r2) { toast('Select the rows to check for duplicates.'); return; }
  app.grid.selectRange(g);
  const header = check('The first row holds headings', app.looksLikeHeader(g));
  const list = h('div', { class: 'listbox checks' });
  const boxes = [];
  const draw = () => {
    const was = boxes.map((b) => b.checked);
    boxes.length = 0;
    const kids = [];
    for (let c = g.c1; c <= Math.min(g.c2, g.c1 + 200); c++) { const box = h('input', { type: 'checkbox', checked: was.length ? was[c - g.c1] : true, dataset: { col: c } }); boxes.push(box); kids.push(h('label', {}, box, columnLabel(app, g, c, header.input.checked))); }
    list.replaceChildren(...kids);
  };
  header.input.addEventListener('change', draw);
  draw();
  const err = h('div', { class: 'err' });
  const ok = await dialog({
    title: 'Remove duplicates', content: h('div', {}, h('p', {}, `Rows of ${rangeName(g)} that repeat an earlier row in every ticked column are removed.`), header.el, list, err),
    buttons: CANCEL_OK('Remove duplicates', () => { if (!boxes.some((b) => b.checked)) { err.textContent = 'Tick at least one column.'; return false; } return true; }),
  });
  if (!ok) return;
  const cols = boxes.filter((b) => b.checked).map((b) => Number(b.dataset.col));
  const n = app.act(() => ops.removeDuplicates(wb, sheet, g, cols, header.input.checked));
  if (n !== undefined) toast(n ? `${n} duplicate ${n === 1 ? 'row was' : 'rows were'} removed.` : 'No duplicates were found.');
}
export async function textToColumns(app) {
  const wb = app.wb(), sheet = wb.sheet, g0 = app.range();
  const g = ops.clipToUsed(wb, sheet, { ...g0, c2: g0.c1 });
  const v = await formDialog({
    title: 'Text to columns',
    fields: [{ type: 'info', text: `The text in ${rangeName(g)} is split into the columns to its right. What is in those columns is replaced.` },
      { name: 'delim', label: 'Split at', type: 'select', value: ',', options: [{ value: ',', label: 'Comma' }, { value: ';', label: 'Semicolon' }, { value: '\t', label: 'Tab' }, { value: ' ', label: 'Space' }, { value: 'other', label: 'Other' }] },
      { name: 'other', label: 'Other separator', type: 'text', value: '' }],
    okLabel: 'Split', validate: (x) => (x.delim === 'other' && !x.other ? 'Type the separator.' : null),
  });
  if (!v) return;
  const n = app.act(() => ops.textToColumns(wb, sheet, g, v.delim === 'other' ? v.other : v.delim));
  if (n !== undefined) toast(n ? `${n} ${n === 1 ? 'cell was' : 'cells were'} split.` : 'Nothing to split.');
}

// ---- insert function ----------------------------------------------------------------------------------------------------
export async function insertFunction(app) {
  const search = h('input', { type: 'search', placeholder: 'Search by name or by what it does', 'aria-label': 'Search functions' });
  const cat = select([['', 'All kinds'], ...FN_CATEGORIES.map((c) => [c, c])], '');
  const list = h('div', { class: 'listbox fnlist' });
  const aboutBox = h('div', { class: 'fnabout' });
  let picked = null;
  const pick = (name) => { picked = name; for (const el of list.children) el.classList.toggle('on', el.dataset.name === name); const f = FN_INFO.get(name); aboutBox.replaceChildren(h('code', {}, `${f.name}(${f.args})`), h('div', {}, f.text)); };
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const items = [...FN_INFO.values()].filter((f) => (!cat.value || f.category === cat.value) && (!q || f.name.toLowerCase().includes(q) || f.text.toLowerCase().includes(q)))
      .sort((a, b) => (q ? Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)) : 0) || a.name.localeCompare(b.name));
    list.replaceChildren(...(items.length ? items.map((f) => h('div', { class: 'it', dataset: { name: f.name }, onclick: () => pick(f.name), ondblclick: () => { pick(f.name); list.closest('.dlg').querySelector('button.primary').click(); } }, h('b', {}, f.name), h('span', { class: 'grow' }, f.text))) : [h('div', { class: 'none' }, 'No function matches.')]));
    if (items.length) pick(items.some((f) => f.name === picked) ? picked : items[0].name); else { picked = null; aboutBox.textContent = ''; }
  };
  search.addEventListener('input', draw); cat.addEventListener('change', draw);
  draw();
  const ok = await dialog({ title: 'Insert a function', wide: true, content: h('div', {}, h('div', { class: 'line' }, search, cat), list, aboutBox), buttons: CANCEL_OK('Insert', () => !!picked) });
  if (ok && picked) app.insertFunction(picked);
}

// ---- conditional formatting ---------------------------------------------------------------------------------------------
const RULE_STYLES = [
  ['red', 'Light red fill, dark red text', { fill: '#ffc7ce', color: '#9c0006' }], ['yellow', 'Yellow fill, dark yellow text', { fill: '#ffeb9c', color: '#9c5700' }],
  ['green', 'Green fill, dark green text', { fill: '#c6efce', color: '#006100' }], ['blue', 'Light blue fill', { fill: '#ddebf7' }], ['bold', 'Bold red text', { bold: true, color: '#c00000' }],
];
// kind id, label, how many value boxes, the rule it stands for
const RULE_KINDS = [
  ['gt', 'Greater than', 1, { type: 'cellIs', op: 'greaterThan' }], ['lt', 'Less than', 1, { type: 'cellIs', op: 'lessThan' }], ['between', 'Between', 2, { type: 'cellIs', op: 'between' }],
  ['notBetween', 'Not between', 2, { type: 'cellIs', op: 'notBetween' }], ['eq', 'Equal to', 1, { type: 'cellIs', op: 'equal' }], ['ne', 'Not equal to', 1, { type: 'cellIs', op: 'notEqual' }],
  ['ge', 'At least', 1, { type: 'cellIs', op: 'greaterThanOrEqual' }], ['le', 'At most', 1, { type: 'cellIs', op: 'lessThanOrEqual' }],
  ['contains', 'Text contains', 't', { type: 'text', textOp: 'contains' }], ['notContains', 'Text does not contain', 't', { type: 'text', textOp: 'notContains' }],
  ['begins', 'Text begins with', 't', { type: 'text', textOp: 'beginsWith' }], ['ends', 'Text ends with', 't', { type: 'text', textOp: 'endsWith' }],
  ['duplicate', 'Duplicate values', 0, { type: 'duplicate' }], ['unique', 'Unique values', 0, { type: 'unique' }],
  ['top', 'Top values', 'n', { type: 'top' }], ['bottom', 'Bottom values', 'n', { type: 'top', bottom: true }],
  ['above', 'Above average', 0, { type: 'average', above: true }], ['below', 'Below average', 0, { type: 'average', above: false }],
  ['blanks', 'Blank cells', 0, { type: 'blanks' }], ['noBlanks', 'Cells that are not blank', 0, { type: 'noBlanks' }], ['errors', 'Errors', 0, { type: 'errors' }],
  ['formula', 'A formula is true', 'f', { type: 'expression' }],
  ['scale2', 'Colour scale, two colours', 's2', { type: 'colorScale' }], ['scale3', 'Colour scale, three colours', 's3', { type: 'colorScale' }], ['bar', 'Data bars', 'b', { type: 'dataBar' }],
];
function kindOfRule(rule) {
  if (rule.type === 'colorScale') return rule.points.length === 3 ? 'scale3' : 'scale2';
  if (rule.type === 'dataBar') return 'bar';
  if (rule.type === 'top') return rule.bottom ? 'bottom' : 'top';
  if (rule.type === 'average') return rule.above === false ? 'below' : 'above';
  const hit = RULE_KINDS.find(([, , , r]) => r.type === rule.type && (r.op === undefined || r.op === rule.op) && (r.textOp === undefined || r.textOp === (rule.textOp || 'contains')));
  return hit ? hit[0] : 'formula';
}
const scalePoints = (colors) => (colors.length === 3
  ? [{ type: 'min', color: colors[0] }, { type: 'percentile', val: 50, color: colors[1] }, { type: 'max', color: colors[2] }]
  : [{ type: 'min', color: colors[0] }, { type: 'max', color: colors[1] }]);
function addRule(app, rule) {
  const wb = app.wb(), sheet = wb.sheet;
  app.act(() => ops.setSheetList(wb, sheet, 'condFormats', [rule, ...sheet.condFormats], 'Conditional formatting'));
}
const selectionRanges = (app) => app.grid.sel.ranges.map((g) => ops.clipToUsed(app.wb(), app.wb().sheet, g)).map((g, i) => (app.isOneCell(app.grid.sel.ranges[i]) ? app.grid.sel.ranges[i] : g));
/** The items of the Rules button on the toolbar. */
export function condMenu(app) {
  const sheet = app.wb().sheet;
  const quick = (kind) => ({ label: `${RULE_KINDS.find((k) => k[0] === kind)[1]}…`, id: `cond-${kind}`, fn: () => condRule(app, kind) });
  const scale = (label, id, colors) => ({ label, id, fn: () => addRule(app, { ranges: selectionRanges(app), type: 'colorScale', points: scalePoints(colors) }) });
  const bar = (label, id, color) => ({ label, id, fn: () => addRule(app, { ranges: selectionRanges(app), type: 'dataBar', color, min: { type: 'min' }, max: { type: 'max' } }) });
  return [{ heading: 'Highlight cells' }, quick('gt'), quick('lt'), quick('between'), quick('eq'), quick('contains'), quick('duplicate'), quick('top'), quick('above'),
    { heading: 'Colour scales' }, scale('Green, yellow, red', 'cond-scale-gyr', ['#63be7b', '#ffeb84', '#f8696b']), scale('Red, yellow, green', 'cond-scale-ryg', ['#f8696b', '#ffeb84', '#63be7b']), scale('White to green', 'cond-scale-wg', ['#ffffff', '#63be7b']),
    { heading: 'Data bars' }, bar('Blue bars', 'cond-bar-blue', '#638ec6'), bar('Green bars', 'cond-bar-green', '#63c384'), bar('Orange bars', 'cond-bar-orange', '#ffb628'),
    '-', { label: 'New rule…', id: 'cond-new', fn: () => condRule(app, null) }, { label: 'Manage rules…', id: 'cond-manage', fn: () => condManager(app) },
    { label: 'Clear rules from the selected cells', id: 'cond-clear', disabled: !sheet.condFormats.length, fn: () => {
      const cuts = app.grid.sel.ranges;
      const next = sheet.condFormats.map((r) => ({ ...r, ranges: cuts.reduce((list, cut) => subtract(list, cut), r.ranges) })).filter((r) => r.ranges.length);
      app.act(() => ops.setSheetList(app.wb(), sheet, 'condFormats', next, 'Clear rules'));
    } }];
}
/** Make a rule (kind preset or null) or change the rule at `index`. Resolves true when a rule was saved. */
export async function condRule(app, preset = null, index = null) {
  const wb = app.wb(), sheet = wb.sheet;
  const old = index !== null ? sheet.condFormats[index] : null;
  const a = app.active();
  const ranges = text(old ? old.ranges.map((g) => rangeName(g)).join(', ') : selectionRanges(app).map((g) => rangeName(g)).join(', '), { 'aria-label': 'Applies to' });
  const kind = select(RULE_KINDS.map(([id, label]) => [id, label]), old ? kindOfRule(old) : preset || 'gt', { 'aria-label': 'Rule' });
  const v1 = text(old && old.type === 'cellIs' ? fromFormula(old.f1) : '', { 'aria-label': 'Value' }), v2 = text(old && old.type === 'cellIs' ? fromFormula(old.f2) : '', { 'aria-label': 'Second value' });
  const txt = text(old && old.type === 'text' ? old.text : '', { 'aria-label': 'Text' });
  const rank = h('input', { type: 'number', min: 1, max: 1000, value: (old && old.rank) || 10, 'aria-label': 'How many' });
  const pct = check('percent of the cells', old && old.percent);
  const fml = text(old && old.type === 'expression' ? `=${old.f1}` : `=${cellName(a.r, a.c)}>0`, { 'aria-label': 'Formula' });
  const pts = old && old.type === 'colorScale' ? old.points.map((p) => p.color) : [];
  const c1 = h('input', { type: 'color', value: pts[0] || '#f8696b' }), c2 = h('input', { type: 'color', value: (pts.length === 3 ? pts[1] : null) || '#ffeb84' }), c3 = h('input', { type: 'color', value: pts[pts.length - 1] || '#63be7b' });
  const barColor = h('input', { type: 'color', value: (old && old.type === 'dataBar' && old.color) || '#638ec6' });
  const st0 = (old && old.style) || RULE_STYLES[0][2];
  const preset0 = RULE_STYLES.find(([, , s]) => JSON.stringify(s) === JSON.stringify(st0));
  const styleSel = select([...RULE_STYLES.map(([id, label]) => [id, label]), ['custom', 'Custom format']], preset0 ? preset0[0] : 'custom', { 'aria-label': 'Format' });
  const fill = colorPick('Fill', st0.fill, '#ffc7ce'), color = colorPick('Text', st0.color, '#9c0006');
  const bold = check('Bold', st0.bold), italic = check('Italic', st0.italic), under = check('Underline', st0.underline), strike = check('Strike', st0.strike);
  const customBar = h('div', { class: 'stylebar' }, fill.el, color.el, bold.el, italic.el, under.el, strike.el);
  const preview = h('div', { class: 'preview' }, 'AaBbCc 123');
  const inputs = h('div'), styleBox = h('div');
  const err = h('div', { class: 'err' });
  const styleNow = () => {
    if (styleSel.value !== 'custom') return { ...RULE_STYLES.find(([id]) => id === styleSel.value)[2] };
    const s = {};
    if (fill.value()) s.fill = fill.value();
    if (color.value()) s.color = color.value();
    if (bold.input.checked) s.bold = true;
    if (italic.input.checked) s.italic = true;
    if (under.input.checked) s.underline = true;
    if (strike.input.checked) s.strike = true;
    return s;
  };
  const draw = () => {
    const k = RULE_KINDS.find(([id]) => id === kind.value), need = k[2];
    inputs.replaceChildren(
      need === 1 ? h('div', { class: 'line' }, v1) : need === 2 ? h('div', { class: 'line' }, v1, h('span', {}, 'and'), v2) : need === 't' ? h('div', { class: 'line' }, txt)
        : need === 'n' ? h('div', { class: 'line' }, rank, pct.el) : need === 'f' ? h('div', {}, h('div', { class: 'line' }, fml), h('p', { class: 'hint' }, `Write the formula for the first cell of the range (${rangeName((readRanges(app, ranges.value) || [{ r1: a.r, c1: a.c, r2: a.r, c2: a.c }])[0]).split(':')[0]}). It is adjusted for the other cells.`))
          : need === 's2' ? h('div', { class: 'line' }, h('span', {}, 'Lowest'), c1, h('span', {}, 'Highest'), c3) : need === 's3' ? h('div', { class: 'line' }, h('span', {}, 'Lowest'), c1, h('span', {}, 'Middle'), c2, h('span', {}, 'Highest'), c3)
            : need === 'b' ? h('div', { class: 'line' }, h('span', {}, 'Bar colour'), barColor) : null);
    const plain = !['s2', 's3', 'b'].includes(need);
    styleBox.hidden = !plain;
    customBar.hidden = styleSel.value !== 'custom';
    const s = styleNow();
    Object.assign(preview.style, { background: s.fill || '', color: s.color || '', fontWeight: s.bold ? '700' : '', fontStyle: s.italic ? 'italic' : '', textDecoration: [s.underline ? 'underline' : '', s.strike ? 'line-through' : ''].join(' ').trim() });
  };
  styleBox.append(h('h3', {}, 'Format the cells that match'), h('div', { class: 'line' }, styleSel), customBar, preview);
  for (const el of [kind, styleSel, fill.on, fill.input, color.on, color.input, bold.input, italic.input, under.input, strike.input]) el.addEventListener('change', draw);
  ranges.addEventListener('change', draw);
  draw();
  let rule = null;
  const build = () => {
    err.textContent = '';
    const rg = readRanges(app, ranges.value);
    if (!rg) { err.textContent = 'The range cannot be read. Type cells of this sheet, for example B2:B20.'; return false; }
    const k = RULE_KINDS.find(([id]) => id === kind.value), need = k[2];
    const r = { ranges: rg, ...k[3] };
    if (need === 1 || need === 2) {
      r.f1 = toFormula(v1.value); const p1 = formulaProblem(r.f1); if (p1) { err.textContent = p1; return false; }
      if (need === 2) { r.f2 = toFormula(v2.value); const p2 = formulaProblem(r.f2); if (p2) { err.textContent = p2; return false; } }
    } else if (need === 't') { if (!txt.value) { err.textContent = 'Type the text to look for.'; return false; } r.text = txt.value; }
    else if (need === 'n') { const n = Number(rank.value); if (!Number.isInteger(n) || n < 1 || n > 1000) { err.textContent = 'Type a whole number from 1 to 1000.'; return false; } r.rank = n; r.percent = pct.input.checked; }
    else if (need === 'f') { r.f1 = fml.value.trim().replace(/^=/, ''); const p = formulaProblem(r.f1); if (p) { err.textContent = p; return false; } }
    else if (need === 's2') r.points = scalePoints([c1.value, c3.value]);
    else if (need === 's3') r.points = scalePoints([c1.value, c2.value, c3.value]);
    else if (need === 'b') { r.color = barColor.value; r.min = { type: 'min' }; r.max = { type: 'max' }; }
    if (!['s2', 's3', 'b'].includes(need)) { r.style = styleNow(); if (!Object.keys(r.style).length) { err.textContent = 'Choose a format for the cells that match.'; return false; } }
    if (old && old.stopIfTrue) r.stopIfTrue = true;
    rule = r;
    return true;
  };
  const ok = await dialog({
    title: old ? 'Change rule' : 'New conditional formatting rule', wide: true,
    content: h('div', {}, h('div', { class: 'cols' }, field('Applies to', ranges), field('Format cells when', kind)), inputs, styleBox, err),
    buttons: CANCEL_OK(old ? 'Change' : 'Add rule', build),
  });
  if (!ok || !rule) return false;
  const list = sheet.condFormats.slice();
  if (old) list[index] = rule; else list.unshift(rule);
  app.act(() => ops.setSheetList(wb, sheet, 'condFormats', list, 'Conditional formatting'));
  return true;
}
export async function condManager(app) {
  const wb = app.wb(), sheet = wb.sheet;
  const list = h('div', { class: 'listbox', style: { maxHeight: '320px' } });
  let reopen = null;
  const set = (next) => { app.act(() => ops.setSheetList(wb, sheet, 'condFormats', next, 'Conditional formatting')); draw(); };
  const draw = () => {
    const rules = sheet.condFormats;
    list.replaceChildren(...(rules.length ? rules.map((r, i) => {
      const s = r.style || {};
      const sw = h('span', { style: { padding: '1px 7px', borderRadius: '4px', border: '1px solid var(--line)', background: r.type === 'colorScale' ? `linear-gradient(90deg, ${r.points.map((p) => p.color).join(',')})` : r.type === 'dataBar' ? r.color : s.fill || 'transparent', color: s.color || 'inherit', fontWeight: s.bold ? '700' : '400' } }, r.type === 'colorScale' || r.type === 'dataBar' ? '   ' : 'Aa');
      return h('div', { class: 'it' }, sw, h('span', { class: 'grow', title: describeRule(r) }, describeRule(r)), h('small', {}, r.ranges.map((g) => rangeName(g)).join(', ')),
        h('button', { title: 'Higher priority', disabled: i === 0, onclick: () => { const n = rules.slice(); [n[i - 1], n[i]] = [n[i], n[i - 1]]; set(n); } }, '↑'),
        h('button', { title: 'Lower priority', disabled: i === rules.length - 1, onclick: () => { const n = rules.slice(); [n[i + 1], n[i]] = [n[i], n[i + 1]]; set(n); } }, '↓'),
        h('button', { dataset: { id: 'rule-edit' }, onclick: () => { reopen = () => condRule(app, null, i); list.closest('.backdrop').querySelector('.buttons button').click(); } }, 'Edit'),
        h('button', { dataset: { id: 'rule-delete' }, onclick: () => set(rules.filter((_, k) => k !== i)) }, 'Delete'));
    }) : [h('div', { class: 'none' }, 'This sheet has no conditional formatting rules.')]));
  };
  draw();
  await dialog({
    title: `Conditional formatting rules on ${sheet.name}`, wide: true,
    content: h('div', {}, h('p', { class: 'hint' }, 'Rules higher in the list win when two rules set the same thing.'), list,
      h('div', { class: 'line' }, h('button', { class: 'mini', onclick: () => { reopen = () => condRule(app, null); list.closest('.backdrop').querySelector('.buttons button').click(); } }, 'New rule…'))),
    buttons: [{ label: 'Close', value: null }],
  });
  if (reopen) { await reopen(); await condManager(app); }
}

// ---- data validation ------------------------------------------------------------------------------------------------------
const VALID_OPS = [['between', 'between'], ['notBetween', 'not between'], ['equal', 'equal to'], ['notEqual', 'not equal to'], ['greaterThan', 'greater than'], ['lessThan', 'less than'], ['greaterThanOrEqual', 'at least'], ['lessThanOrEqual', 'at most']];
export async function validation(app) {
  const wb = app.wb(), sheet = wb.sheet, a = app.active();
  const old = validationAt(sheet, a.r, a.c);
  const type = select([['any', 'Any value'], ['list', 'A list of choices'], ['whole', 'Whole number'], ['decimal', 'Number'], ['date', 'Date'], ['time', 'Time'], ['textLength', 'Text length'], ['custom', 'A formula is true']], old ? old.type : 'list', { 'aria-label': 'Allow' });
  const listSrc = text(old && old.type === 'list' ? (String(old.f1).startsWith('"') ? fromFormula(old.f1) : `=${old.f1}`) : '', { placeholder: 'Yes, No, Maybe   or   =A1:A10', 'aria-label': 'Choices' });
  const dropdown = check('Show a drop-down arrow in the cell', !old || old.dropdown !== false);
  const op = select(VALID_OPS, (old && old.op) || 'between', { 'aria-label': 'Condition' });
  const f1 = text(old && old.type !== 'list' && old.type !== 'custom' ? fromFormula(old.f1) : '', { 'aria-label': 'Value' }), f2 = text(old ? fromFormula(old.f2) : '', { 'aria-label': 'Second value' });
  const custom = text(old && old.type === 'custom' ? `=${old.f1}` : `=${cellName(a.r, a.c)}<>""`, { 'aria-label': 'Formula' });
  const blank = check('Empty cells are allowed', !old || old.allowBlank !== false);
  const promptTitle = text(old && old.promptTitle), prompt = text(old && old.prompt);
  const errStyle = select([['stop', 'Refuse the entry'], ['warning', 'Warn, but accept it'], ['information', 'Only tell, and accept it']], (old && old.errorStyle) || 'stop');
  const errTitle = text(old && old.errorTitle), errText = text(old && old.error);
  const inputs = h('div'), err = h('div', { class: 'err' });
  const draw = () => {
    const t = type.value;
    const two = op.value === 'between' || op.value === 'notBetween';
    inputs.replaceChildren(t === 'any' ? h('p', { class: 'hint' }, 'Anything can be typed in these cells. Choosing this removes the rule.')
      : t === 'list' ? h('div', {}, field('Choices, separated by commas, or a range that holds them', listSrc), dropdown.el)
        : t === 'custom' ? field('Formula for the first cell (it is adjusted for the others)', custom)
          : h('div', { class: 'line' }, op, f1, two ? h('span', {}, 'and') : null, two ? f2 : null));
  };
  type.addEventListener('change', draw); op.addEventListener('change', draw);
  draw();
  let rule = null;
  const build = () => {
    err.textContent = '';
    const t = type.value;
    if (t === 'any') { rule = null; return true; }
    const r = { ranges: app.grid.sel.ranges.map((g) => ({ ...g })), type: t, allowBlank: blank.input.checked, showError: true, errorStyle: errStyle.value };
    if (t === 'list') {
      const src = listSrc.value.trim();
      if (!src) { err.textContent = 'Type the choices, or a range that holds them.'; return false; }
      if (src.startsWith('=')) { r.f1 = src.slice(1); const p = formulaProblem(r.f1); if (p) { err.textContent = p; return false; } } else r.f1 = quote(src.split(',').map((s) => s.trim()).filter(Boolean).join(','));
      r.dropdown = dropdown.input.checked;
    } else if (t === 'custom') { r.f1 = custom.value.trim().replace(/^=/, ''); const p = formulaProblem(r.f1); if (p) { err.textContent = p; return false; } }
    else {
      r.op = op.value;
      r.f1 = toFormula(f1.value); const p1 = formulaProblem(r.f1); if (p1) { err.textContent = p1; return false; }
      if (r.op === 'between' || r.op === 'notBetween') { r.f2 = toFormula(f2.value); const p2 = formulaProblem(r.f2); if (p2) { err.textContent = p2; return false; } }
      if (/^"/.test(r.f1) || (r.f2 && /^"/.test(r.f2))) { err.textContent = t === 'date' ? 'Type a date such as 2026-01-31.' : t === 'time' ? 'Type a time such as 9:30.' : 'Type a number.'; return false; }
    }
    if (promptTitle.value.trim()) r.promptTitle = promptTitle.value.trim();
    if (prompt.value.trim()) r.prompt = prompt.value.trim();
    if (errTitle.value.trim()) r.errorTitle = errTitle.value.trim();
    if (errText.value.trim()) r.error = errText.value.trim();
    rule = r;
    return true;
  };
  const ok = await dialog({
    title: 'Data validation', wide: true,
    content: h('div', {}, h('p', { class: 'hint' }, `For ${app.grid.sel.ranges.map((g) => rangeName(g)).join(', ')}`), field('Allow', type), inputs, blank.el,
      h('h3', {}, 'Message shown when a cell is selected (optional)'), h('div', { class: 'cols' }, field('Title', promptTitle), field('Message', prompt)),
      h('h3', {}, 'When something else is typed'), field('What happens', errStyle), h('div', { class: 'cols' }, field('Title', errTitle), field('Message', errText)), err),
    buttons: CANCEL_OK('OK', build),
  });
  if (!ok) return;
  const cuts = app.grid.sel.ranges;
  const next = sheet.validations.map((r) => ({ ...r, ranges: cuts.reduce((list, cut) => subtract(list, cut), r.ranges) })).filter((r) => r.ranges.length);
  if (rule) next.push(rule);
  app.act(() => ops.setSheetList(wb, sheet, 'validations', next, rule ? 'Data validation' : 'Remove validation'));
  app.grid.invalidate();
}

// ---- charts -----------------------------------------------------------------------------------------------------------------
export async function chartEditor(app, existing) {
  const wb = app.wb(), sheet = wb.sheet;
  let chart;
  if (existing) chart = JSON.parse(JSON.stringify(existing));
  else {
    const g = app.dataRange();
    if (g.r1 === g.r2 && g.c1 === g.c2 && wb.valueAt(sheet, g.r1, g.c1) === null) { toast('Select the cells to chart first, headings included.'); return; }
    chart = newChart(wb, sheet, g, 'column');
    // put it where it can be seen
    const grid = app.grid, lastCol = grid.cols.length ? grid.cols[grid.cols.length - 1].c : chart.c;
    chart.r = Math.max(grid.scroll.r + 1, Math.min(chart.r, grid.scroll.r + Math.max(1, grid.pageRows - 4)));
    if (chart.c > lastCol - 2 || chart.c < grid.scroll.c) chart.c = grid.scroll.c + 1;
  }
  const types = h('div', { class: 'charttypes' });
  const source = text(chart.source || '', { 'aria-label': 'Data range' });
  const title = text(chart.title || '', { placeholder: 'No title' });
  const stacked = select([['', 'Side by side'], ['stacked', 'Stacked'], ['percent', 'Stacked to 100%']], chart.stacked === 'percent' ? 'percent' : chart.stacked ? 'stacked' : '');
  const legend = select([['right', 'Right'], ['bottom', 'Bottom'], ['top', 'Top'], ['left', 'Left'], ['', 'No legend']], chart.legend || '');
  const xTitle = text(chart.xTitle || ''), yTitle = text(chart.yTitle || '');
  const seriesBox = h('div', { class: 'listbox', style: { maxHeight: '110px' } });
  const preview = h('div', { class: 'preview', style: { position: 'relative', padding: '0', height: '250px', display: 'block' } });
  const err = h('div', { class: 'err' });
  const dark = document.documentElement.dataset.theme === 'dark';
  const draw = () => {
    for (const b of types.children) b.classList.toggle('on', b.dataset.type === chart.type);
    stacked.disabled = !['column', 'bar', 'area'].includes(chart.type);
    const combo = chart.type === 'column';
    seriesBox.replaceChildren(...chart.series.map((s, i) => {
      let data; try { data = chartData(wb, sheet, { ...chart, series: [s] }); } catch { data = null; }
      const line = check('as a line', s.type === 'line');
      line.input.addEventListener('change', () => { if (line.input.checked) s.type = 'line'; else delete s.type; draw(); });
      return h('div', { class: 'it' }, h('span', { class: 'grow' }, data ? data.series[0].name : `Series ${i + 1}`), h('small', {}, s.vals), combo && chart.series.length > 1 ? line.el : null,
        chart.series.length > 1 ? h('button', { title: 'Leave this series out', onclick: () => { chart.series.splice(i, 1); draw(); } }, '×') : null);
    }));
    let data; try { data = chartData(wb, sheet, chart); } catch { data = { categories: [], series: [], fmt: 'General' }; }
    renderChart(preview, chart, data, { dark, width: preview.clientWidth || 570, height: 250 });
  };
  for (const t of CHART_TYPES) types.append(h('button', { dataset: { type: t.id }, onclick: () => {
    const was = chart.type; chart.type = t.id;
    if ((was === 'scatter') !== (t.id === 'scatter')) reseries();
    if (t.id !== 'column') for (const s of chart.series) delete s.type;
    draw();
  } }, t.label));
  const reseries = () => {
    const x = readRange(app, source.value);
    if (!x) { err.textContent = 'The data range cannot be read. Type a range such as A1:C10.'; return false; }
    err.textContent = '';
    chart.source = sheetRangeName(x.sheet.name, x.g, true);
    chart.series = seriesFromRange(wb, x.sheet, x.g, chart.type);
    return true;
  };
  source.addEventListener('change', () => { if (reseries()) draw(); });
  title.addEventListener('input', () => { chart.title = title.value; draw(); });
  stacked.addEventListener('change', () => { chart.stacked = stacked.value === 'percent' ? 'percent' : stacked.value === 'stacked'; draw(); });
  legend.addEventListener('change', () => { chart.legend = legend.value || null; draw(); });
  xTitle.addEventListener('input', () => { chart.xTitle = xTitle.value; draw(); });
  yTitle.addEventListener('input', () => { chart.yTitle = yTitle.value; draw(); });
  const ok = await dialog({
    title: existing ? 'Edit chart' : 'Insert a chart', wide: true,
    content: h('div', {}, types, h('div', { class: 'cols', style: { marginTop: '6px' } }, field('Data range', source), field('Title', title)),
      h('div', { class: 'cols' }, field('Bars and areas', stacked), field('Legend', legend), field('Title below', xTitle), field('Title at the side', yTitle)),
      h('h3', {}, 'Series'), seriesBox, h('h3', {}, 'Preview'), preview, err),
    buttons: CANCEL_OK(existing ? 'OK' : 'Insert chart', () => { if (!chart.series.length) { err.textContent = 'The chart has no series.'; return false; } return true; }),
    onOpen: () => draw(),
  });
  if (!ok) return;
  if (!['column', 'bar', 'area'].includes(chart.type)) chart.stacked = false;
  const list = existing ? sheet.charts.map((c) => (c.id === existing.id ? chart : c)) : [...sheet.charts, chart];
  app.act(() => ops.setSheetList(wb, sheet, 'charts', list, existing ? 'Change chart' : 'Insert chart'));
  app.charts.select(chart.id);
}

// ---- pivot tables -------------------------------------------------------------------------------------------------------------
export async function pivotEditor(app, existing) {
  const wb = app.wb(), sheet = wb.sheet;
  let def;
  if (existing) def = JSON.parse(JSON.stringify(existing));
  else {
    const g = app.dataRange();
    if (g.r2 - g.r1 < 1) { toast('A pivot table needs data with a row of headings. Select a cell inside your data first.'); return; }
    def = newPivot(wb, sheet, sheet, g, 0, 0);
  }
  const source = text(def.source, { 'aria-label': 'Source data' });
  const place = select([['new', 'On a new sheet'], ['here', 'On this sheet, at']], 'new', { 'aria-label': 'Where' });
  const b = wb.bounds(sheet);
  const at = text(cellName(0, b.cols + 1), { 'aria-label': 'Cell', style: { maxWidth: '90px' } });
  at.hidden = true;
  place.addEventListener('change', () => { at.hidden = place.value !== 'here'; });
  const grandRows = check('Grand total for rows', def.grandRows !== false), grandCols = check('Grand total for columns', def.grandCols !== false), subtotals = check('Subtotals', def.subtotals !== false);
  const fieldsBox = h('div', { class: 'listbox fieldlist' });
  const boxes = { filters: h('div', { class: 'listbox' }), cols: h('div', { class: 'listbox' }), rows: h('div', { class: 'listbox' }), values: h('div', { class: 'listbox' }) };
  const err = h('div', { class: 'err' });
  const probe = () => ({ ...def, source: source.value.trim().replace(/^=/, '') });
  let fields = [];
  const isNumeric = (name) => {
    const src = pivotSource(wb, sheet, probe());
    if (!src) return false;
    const c = src.c1 + fields.indexOf(name);
    let nums = 0, other = 0;
    for (let r = src.r1 + 1; r <= Math.min(src.r2, src.r1 + 200); r++) { const v = wb.valueAt(src.sheet, r, c); if (typeof v === 'number') nums++; else if (v !== null) other++; }
    return nums > 0 && other === 0;
  };
  const isDate = (name) => {
    const src = pivotSource(wb, sheet, probe());
    if (!src) return false;
    const c = src.c1 + fields.indexOf(name);
    for (let r = src.r1 + 1; r <= Math.min(src.r2, src.r1 + 50); r++) { const v = wb.valueAt(src.sheet, r, c); if (v === null) continue; const f = src.sheet.styleAt(r, c).fmt; return typeof v === 'number' && !!f && /[ymd]/i.test(f) && !/[0#]/.test(f); }
    return false;
  };
  const add = (area, name) => {
    if (area === 'values') { const agg = isNumeric(name) ? 'sum' : 'count'; def.values.push({ field: name, agg, name: '', show: '' }); }
    else if (area === 'filters') { if (!def.filters.some((f) => f.field === name)) def.filters.push({ field: name, exclude: [] }); }
    else { def.rows = def.rows.filter((f) => f !== name); def.cols = def.cols.filter((f) => f !== name); def[area].push(name); }
    draw();
  };
  const mover = (list, i) => [
    h('button', { title: 'Move up', disabled: i === 0, onclick: () => { [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); } }, '↑'),
    h('button', { title: 'Move down', disabled: i === list.length - 1, onclick: () => { [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); } }, '↓'),
    h('button', { title: 'Remove', onclick: () => { list.splice(i, 1); draw(); } }, '×')];
  const draw = () => {
    fields = pivotFields(wb, sheet, probe());
    err.textContent = fields.length ? '' : 'The source data cannot be read. Type a range such as Sheet1!A1:D200.';
    fieldsBox.replaceChildren(...(fields.length ? fields.map((name) => h('div', { class: 'it', dataset: { field: name } }, h('span', { class: 'grow', title: name }, name),
      h('button', { title: 'Add to the rows', dataset: { to: 'rows' }, onclick: () => add('rows', name) }, 'Row'), h('button', { title: 'Add to the columns', dataset: { to: 'cols' }, onclick: () => add('cols', name) }, 'Column'),
      h('button', { title: 'Add to the values', dataset: { to: 'values' }, onclick: () => add('values', name) }, 'Value'), h('button', { title: 'Filter by this field', dataset: { to: 'filters' }, onclick: () => add('filters', name) }, 'Filter'))) : [h('div', { class: 'none' }, 'No fields.')]));
    const grouping = (name) => {
      if (!isDate(name)) return null;
      const s = select(DATE_GROUPS, (def.groups && def.groups[name]) || '', { title: 'Group the dates', style: { maxWidth: '96px' } });
      s.addEventListener('change', () => { def.groups = { ...(def.groups || {}) }; if (s.value) def.groups[name] = s.value; else delete def.groups[name]; });
      return s;
    };
    for (const area of ['rows', 'cols']) boxes[area].replaceChildren(...(def[area].length ? def[area].map((name, i) => h('div', { class: 'it' }, h('span', { class: 'grow', title: name }, name), grouping(name), mover(def[area], i))) : [h('div', { class: 'none' }, area === 'rows' ? 'Fields listed down the side' : 'Fields listed across the top')]));
    boxes.values.replaceChildren(...(def.values.length ? def.values.map((v, i) => {
      const agg = select(AGGREGATES, v.agg, { title: 'How to summarise', style: { maxWidth: '110px' } }), show = select(SHOW_AS, v.show || '', { title: 'Show the values as', style: { maxWidth: '120px' } });
      agg.addEventListener('change', () => { v.agg = agg.value; });
      show.addEventListener('change', () => { v.show = show.value; });
      return h('div', { class: 'it' }, h('span', { class: 'grow', title: v.field }, v.field), agg, show, mover(def.values, i));
    }) : [h('div', { class: 'none' }, 'Fields to add up or count')]));
    boxes.filters.replaceChildren(...(def.filters.length ? def.filters.map((f, i) => h('div', { class: 'it' }, h('span', { class: 'grow', title: f.field }, f.field),
      h('small', {}, f.exclude && f.exclude.length ? `${f.exclude.length} hidden` : 'all shown'),
      h('button', { onclick: async () => { const next = await pickItems(app, probe(), f); if (next) { f.exclude = next; draw(); } } }, 'Choose…'), mover(def.filters, i))) : [h('div', { class: 'none' }, 'Fields that limit what is counted')]));
  };
  source.addEventListener('change', draw);
  draw();
  let made = false;
  const apply = () => {
    err.textContent = '';
    const next = { ...probe(), grandRows: grandRows.input.checked, grandCols: grandCols.input.checked, subtotals: subtotals.input.checked };
    if (!pivotSource(wb, sheet, next)) { err.textContent = 'The source data cannot be read. Type a range such as Sheet1!A1:D200.'; return false; }
    if (!next.rows.length && !next.cols.length && !next.values.length) { err.textContent = 'Add at least one field to the rows, the columns or the values.'; return false; }
    // the source is written with its sheet, so the pivot table still finds it from another sheet
    const src = pivotSource(wb, sheet, next);
    next.source = sheetRangeName(src.sheet.name, { r1: src.r1, c1: src.c1, r2: readRange(app, next.source).g.r2, c2: src.c2 }, true);
    try {
      if (existing) refreshPivot(wb, sheet, existing.id, next);
      else if (place.value === 'here') {
        const cell = readRange(app, at.value);
        if (!cell || cell.sheet !== sheet) { err.textContent = 'Type the cell where the pivot table should start, for example H2.'; return false; }
        refreshPivot(wb, sheet, next.id, { ...next, r: cell.g.r1, c: cell.g.c1 });
      } else {
        app.saveView();
        wb.transact('Insert pivot table', () => {
          const at2 = wb.active + 1;
          const target = ops.addSheet(wb, wb.freeSheetName('Pivot'), at2) || wb.sheets[at2];
          refreshPivot(wb, target, next.id, { ...next, r: 0, c: 0 });
          made = at2;
        });
      }
    } catch (e) {
      if (!(e instanceof OpError)) console.error(e);
      err.textContent = e instanceof OpError ? e.message : `The pivot table could not be made: ${e.message || e}`;
      return false;
    }
    return true;
  };
  const ok = await dialog({
    title: existing ? `Edit ${def.name}` : 'Insert a pivot table', wide: true,
    content: h('div', {}, h('div', { class: 'cols' }, field('Source data (first row holds the headings)', source), existing ? null : field('Where to put it', h('div', { class: 'line', style: { margin: 0 } }, place, at))),
      h('div', { class: 'cols' }, h('div', {}, h('h3', {}, 'Fields'), fieldsBox),
        h('div', { style: { flex: '1.5 1 0' } }, h('div', { class: 'pivotgrid' }, h('div', {}, h('h3', {}, 'Filters'), boxes.filters), h('div', {}, h('h3', {}, 'Columns'), boxes.cols), h('div', {}, h('h3', {}, 'Rows'), boxes.rows), h('div', {}, h('h3', {}, 'Values'), boxes.values)))),
      h('div', { class: 'stylebar', style: { marginTop: '8px' } }, grandRows.el, grandCols.el, subtotals.el), err),
    buttons: CANCEL_OK(existing ? 'Update' : 'Insert pivot table', apply),
  });
  if (!ok) return;
  if (made !== false) app.sheetChanged(); else app.refresh();
  // make the columns of a new pivot table wide enough to read
  if (!existing) { const s = wb.sheet, p = s.pivots[s.pivots.length - 1]; if (p && p.size) app.act(() => wb.transact('Fit column width', () => { for (let c = p.c; c < p.c + Math.min(p.size.cols, 60); c++) { const w = app.grid.fitWidth(c); if (w && w > s.colWidth(c)) ops.setColWidths(wb, s, [c], w); } }, { noUndo: true })); }
}
async function pickItems(app, def, filter) {
  const wb = app.wb();
  const items = pivotItems(wb, wb.sheet, def, filter.field);
  const hidden = new Set((filter.exclude || []).map((s) => String(s).toLowerCase()));
  const boxes = items.slice(0, 3000).map((label) => h('input', { type: 'checkbox', checked: !hidden.has(label.toLowerCase()), dataset: { label } }));
  const all = h('input', { type: 'checkbox', checked: boxes.every((b) => b.checked) });
  all.addEventListener('change', () => { for (const b of boxes) b.checked = all.checked; });
  const ok = await dialog({
    title: `Show these items of ${filter.field}`,
    content: h('div', { class: 'listbox checks', style: { maxHeight: '300px' } }, h('label', {}, all, h('b', {}, '(Select all)')), boxes.map((b) => h('label', {}, b, b.dataset.label))),
    buttons: CANCEL_OK('OK', () => boxes.some((b) => b.checked)),
  });
  return ok ? boxes.filter((b) => !b.checked).map((b) => b.dataset.label) : null;
}
