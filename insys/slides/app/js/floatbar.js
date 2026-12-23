// The bar of options that floats at the foot of the slide: the settings of whatever is
// selected, or of the text being typed. It is one row; what does not fit goes under "More".
import { app, on, containerNow, partNow, refresh, modKey } from './state.js';
import { h, showMenu } from './ui.js';
import { iconEl, applyIcons } from './icons.js';
import { keepOneRow } from '../vendor/suite/overflow.js';
import { editing } from './textedit.js';
import { isLine } from './stage.js';
import * as F from './format.js';
import { colorPicker, shown } from './pickers.js';
import { openFontPicker } from './fontpicker.js';
import { fontName, NUMBER_SCHEMES, boxOf } from './core/model.js';
import { formatLength, parseLength } from './core/units.js';
import { ownBox } from './core/ops.js';
import { deckFonts } from './fonts.js';
import { run, can } from './actions.js';

const $ = (id) => document.getElementById(id);
let row = null, kindNow = '', updaters = [];

// ---- pieces ---------------------------------------------------------------------------------------
const sep = () => h('span', { class: 'sep' });
const btn = (icon, title, fn, extra = {}) => h('button', { type: 'button', class: `tb${extra.cls ? ` ${extra.cls}` : ''}`, title, 'aria-label': title, dataset: extra.id ? { id: extra.id } : {}, onclick: (e) => fn(e.currentTarget) }, iconEl(icon), extra.label ? h('span', {}, extra.label) : null, extra.caret ? h('span', { class: 'car' }) : null);
/** A button that shows whether a setting is on. */
function toggle(icon, title, action, isOn) {
  const b = btn(icon, title, () => run(action), { cls: 'toggle', id: action });
  updaters.push((st) => { const v = !!isOn(st); b.classList.toggle('on', v); b.setAttribute('aria-pressed', String(v)); });
  return b;
}
/** A button with a bar of the colour in use under its picture. */
function colorBtn(icon, title, id, get, open) {
  const bar = h('span', { class: 'bar' });
  const b = h('button', { type: 'button', class: 'tb swbtn', title, 'aria-label': title, dataset: { id }, onclick: (e) => open(e.currentTarget) }, iconEl(icon), bar);
  updaters.push((st) => { const c = get(st); bar.classList.toggle('none', !c); bar.style.background = c || ''; });
  return b;
}
const WIDTHS = [[0.25, '¼ pt'], [0.5, '½ pt'], [0.75, '¾ pt'], [1, '1 pt'], [1.5, '1½ pt'], [2.25, '2¼ pt'], [3, '3 pt'], [4.5, '4½ pt'], [6, '6 pt']];
const DASHES = [['solid', 'Solid'], ['sysDot', 'Round dots'], ['sysDash', 'Short dashes'], ['dash', 'Dashes'], ['dashDot', 'Dash, dot'], ['lgDash', 'Long dashes'], ['lgDashDot', 'Long dash, dot']];
export { WIDTHS, DASHES };

// ---- what the bar changes ---------------------------------------------------------------------------
const solid = (c) => ({ t: 'solid', c });
export function setFill(color) {
  const range = F.cellRange();
  if (range) { const doc = app.doc; doc.history.edit('Fill', [partNow(doc)], () => { F.eachCell(F.cellRange(), (cell) => { cell.fill = color ? solid(color) : { t: 'none' }; }); }); return; }
  F.editShapes('Fill', (s) => { if (s.kind === 'kept' || s.kind === 'cxn') return; s.fill = color ? solid(color) : { t: 'none' }; });
}
export function setLine(patch) {
  F.editShapes('Outline', (s) => {
    if (s.kind === 'kept' || s.kind === 'tbl') return;
    s.line = { ...(s.line || {}), ...patch };
    // a width or a dash on a shape with no outline gives it one that shows
    if (!('fill' in patch) && (!s.line.fill || s.line.fill.t === 'none')) s.line.fill = solid({ t: 'scheme', v: 'tx1' });
    for (const k of Object.keys(s.line)) if (s.line[k] === null) delete s.line[k];
  });
}
const lineOf = (st) => (st.look && st.look.line) || null;
const lineColor = (st) => { const l = lineOf(st); return l && l.fill && l.fill.t === 'solid' ? shown(l.fill.c) : l && l.fill && l.fill.t === 'grad' ? shown(l.fill.stops[0].c) : null; };
const fillColor = (st) => { const f = st.look && st.look.fill; if (!f) return null; if (f.ref) return shown(f.ref.color); return f.t === 'solid' ? shown(f.c) : f.t === 'grad' && f.stops.length ? shown(f.stops[0].c) : f.t === 'patt' ? shown(f.fg) : f.t === 'pic' ? '#888888' : null; };
const textColor = (st) => { const f = st.text.rp && st.text.rp.fill; return f && f.t === 'solid' ? shown(f.c) : f && f.t === 'grad' ? shown(f.stops[0].c) : '#000000'; };

function sizeInput(key, label) {
  const box = h('input', { type: 'text', class: 'num', 'aria-label': label, title: label, dataset: { id: `size-${key}` }, spellcheck: false });
  const apply = () => {
    const v = parseLength(box.value, app.settings.units);
    if (v == null || v < 12700) { refresh(); return; }
    const doc = app.doc, c = containerNow(doc);
    F.editShapes('Resize', (s) => {
      ownBox(doc.deck, c, s);
      const cx = s.x + s.w / 2, cy = s.y + s.h / 2;
      if (s.kind === 'pic' && s.w > 0 && s.h > 0) { const k = key === 'w' ? v / s.w : v / s.h; s.w = Math.round(s.w * k); s.h = Math.round(s.h * k); }
      else if (s.kind === 'tbl') { if (key === 'w') { const k = v / (s.w || 1); s.cols = s.cols.map((x) => Math.round(x * k)); s.w = s.cols.reduce((a, b) => a + b, 0); } else { const k = v / (s.h || 1); for (const r of s.rows) r.h = Math.round(r.h * k); s.h = s.rows.reduce((a, r) => a + r.h, 0); } return; }
      else s[key] = v;
      s.x = Math.round(cx - s.w / 2); s.y = Math.round(cy - s.h / 2);
    }, { fit: true, tops: true });
  };
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); box.select(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); refresh(); $('viewport').focus(); } e.stopPropagation(); });
  box.addEventListener('change', apply);
  updaters.push((st) => { if (document.activeElement !== box && st.box) box.value = formatLength(st.box[key], app.settings.units); });
  return [h('span', { class: 'lab' }, key === 'w' ? 'W' : 'H'), box];
}

// ---- the groups of controls ---------------------------------------------------------------------------
function textControls() {
  const fontVal = h('span', { class: 'val' });
  const font = h('button', { type: 'button', class: 'tb fontbtn', title: 'Font', 'aria-label': 'Font', dataset: { id: 'font' }, onclick: (e) => { const st = state(); openFontPicker(e.currentTarget, st.fontName, (name) => F.setRun({ font: name }, 'Font'), deckFonts(app.doc.deck)); } }, fontVal, h('span', { class: 'car' }));
  updaters.push((st) => { fontVal.textContent = st.fontName || ''; fontVal.style.fontFamily = ''; });
  const size = h('input', { type: 'text', class: 'sizebox', 'aria-label': 'Font size', title: 'Font size in points', dataset: { id: 'font-size' }, spellcheck: false });
  const applySize = () => { const v = Number(String(size.value).replace(',', '.')); if (v >= 1 && v <= 400) F.setRun({ sz: Math.round(v * 10) / 10 }, 'Font size'); else refresh(); };
  size.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applySize(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); refresh(); const ed = editing(); if (ed) ed.focus(); else $('viewport').focus(); } e.stopPropagation(); });
  size.addEventListener('change', applySize);
  updaters.push((st) => { if (document.activeElement !== size) size.value = st.text.rp.sz != null ? String(Math.round(st.text.rp.sz * (st.text.props.autofit === 'norm' && st.text.props.fontScale ? st.text.props.fontScale : 1) * 10) / 10) : ''; });
  return [
    font, size,
    btn('grow', 'Larger text', () => run('grow'), { id: 'grow' }), btn('shrink', 'Smaller text', () => run('shrink'), { id: 'shrink' }),
    sep(),
    toggle('bold', `Bold (${modKey()}B)`, 'bold', (st) => st.text.rp.b),
    toggle('italic', `Italic (${modKey()}I)`, 'italic', (st) => st.text.rp.i),
    toggle('underline', `Underline (${modKey()}U)`, 'underline', (st) => st.text.rp.u && st.text.rp.u !== 'none'),
    colorBtn('color', 'Text colour', 'text-color', textColor, (a) => colorPicker(a, { value: (state().text.rp.fill || {}).c, title: 'Text colour', auto: 'As the theme sets it', onPick: (c) => F.setRun({ fill: c === undefined ? null : solid(c) }, 'Text colour') })),
    colorBtn('highlight', 'Highlight', 'highlight', (st) => (st.text.rp.hl ? shown(st.text.rp.hl) : null), (a) => colorPicker(a, { value: state().text.rp.hl, title: 'Highlight', none: 'No highlight', onPick: (c) => F.setRun({ hl: c || null }, 'Highlight') })),
    sep(),
    toggle('left', 'Align left', 'align-text-l', (st) => (st.text.pr.algn || 'l') === 'l'),
    toggle('center', 'Centre', 'align-text-c', (st) => st.text.pr.algn === 'ctr'),
    toggle('right', 'Align right', 'align-text-r', (st) => st.text.pr.algn === 'r'),
    (() => { const b = btn('bullets', 'Bullets', () => run('bullets'), { cls: 'toggle', id: 'bullets' }); updaters.push((st) => b.classList.toggle('on', !!st.text.pr.bu && st.text.pr.bu.t === 'char')); b.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(b, ['•', '–', '▪', '○', '✓', '➔'].map((ch) => ({ label: `${ch}  bullet`, fn: () => F.setList('bullet', ch) }))); }); return b; })(),
    (() => { const b = btn('numbers', 'Numbering', () => run('numbers'), { cls: 'toggle', id: 'numbers' }); updaters.push((st) => b.classList.toggle('on', !!st.text.pr.bu && st.text.pr.bu.t === 'auto')); b.addEventListener('contextmenu', (e) => { e.preventDefault(); showMenu(b, NUMBER_SCHEMES.map(([id, label]) => ({ label, fn: () => F.setList('number', id) }))); }); return b; })(),
  ];
}
const fillBtn = () => colorBtn('fill', 'Fill colour', 'fill', fillColor, (a) => { const f = state().look && state().look.fill; colorPicker(a, { value: f && f.t === 'solid' ? f.c : null, title: 'Fill', none: 'No fill', onPick: (c) => setFill(c) }); });
const outlineBtn = (title = 'Outline colour') => colorBtn('stroke', title, 'outline', lineColor, (a) => { const l = lineOf(state()); colorPicker(a, { value: l && l.fill && l.fill.t === 'solid' ? l.fill.c : null, title, none: 'No outline', onPick: (c) => setLine({ fill: c ? solid(c) : { t: 'none' } }) }); });
function widthSelect() {
  const sel = h('select', { 'aria-label': 'Outline width', title: 'Outline width', dataset: { id: 'outline-width' }, onchange: () => setLine({ w: Math.round(Number(sel.value) * 12700) }) }, WIDTHS.map(([v, label]) => h('option', { value: v }, label)));
  updaters.push((st) => {
    const l = lineOf(st); const pt = l && l.w != null ? l.w / 12700 : 0.75;
    let opt = [...sel.options].find((o) => Math.abs(Number(o.value) - pt) < 0.01);
    const extra = sel.querySelector('option[data-extra]');
    if (!opt) { const o = extra || sel.appendChild(h('option', { dataset: { extra: '1' } })); o.value = String(pt); o.textContent = `${Math.round(pt * 100) / 100} pt`; opt = o; } else if (extra && extra !== opt) extra.remove();
    if (document.activeElement !== sel) sel.value = opt.value;
  });
  return sel;
}
function arrowsSelect() {
  const sel = h('select', { 'aria-label': 'Arrowheads', title: 'Arrowheads', dataset: { id: 'arrows' }, onchange: () => { const v = sel.value; setLine({ head: v === 'start' || v === 'both' ? { type: 'triangle' } : null, tail: v === 'end' || v === 'both' ? { type: 'triangle' } : null }); } },
    h('option', { value: 'none' }, 'No arrows'), h('option', { value: 'end' }, 'Arrow at the end'), h('option', { value: 'start' }, 'Arrow at the start'), h('option', { value: 'both' }, 'Arrows at both ends'));
  updaters.push((st) => { const l = lineOf(st) || {}; const hd = l.head && l.head.type && l.head.type !== 'none', tl = l.tail && l.tail.type && l.tail.type !== 'none'; if (document.activeElement !== sel) sel.value = hd && tl ? 'both' : hd ? 'start' : tl ? 'end' : 'none'; });
  return sel;
}
function dashSelect() {
  const sel = h('select', { 'aria-label': 'Line style', title: 'Line style', dataset: { id: 'dash' }, onchange: () => setLine({ dash: sel.value === 'solid' ? null : sel.value, custDash: null }) }, DASHES.map(([v, label]) => h('option', { value: v }, label)));
  updaters.push((st) => { const l = lineOf(st) || {}; if (document.activeElement !== sel) sel.value = DASHES.some(([v]) => v === l.dash) ? l.dash : 'solid'; });
  return sel;
}
export function arrangeMenu(anchor) {
  const item = (label, action, hint) => ({ label, hint, disabled: !can(action), fn: () => run(action) });
  showMenu(anchor, [
    item('Bring to the front', 'front'), item('Bring forward', 'forward'), item('Send backward', 'backward'), item('Send to the back', 'back'), '-',
    item('Align left', 'align-left'), item('Align centre', 'align-center'), item('Align right', 'align-right'), item('Align top', 'align-top'), item('Align middle', 'align-middle'), item('Align bottom', 'align-bottom'), '-',
    item('Space evenly across', 'dist-h'), item('Space evenly down', 'dist-v'), '-',
    item('Group', 'group', `${modKey()}G`), item('Ungroup', 'ungroup', `${modKey()}Shift+G`), '-',
    item('Rotate right 90°', 'rot-r'), item('Rotate left 90°', 'rot-l'), item('Flip left to right', 'flip-h'), item('Flip top to bottom', 'flip-v'),
  ]);
}
const arrangeBtn = () => btn('front', 'Order, align, group, rotate and flip', (a) => arrangeMenu(a), { label: 'Arrange', caret: true, id: 'arrange' });
function formatBtn() {
  const b = btn('format', 'Every setting of the selected item', () => run('toggle-panel'), { label: 'Format', cls: 'toggle', id: 'format' });
  updaters.push(() => b.classList.toggle('on', !!app.settings.panel));
  return b;
}
function tableMenu(anchor) {
  const item = (label, action) => ({ label, fn: () => run(action) });
  showMenu(anchor, [item('Add a row above', 'row-above'), item('Add a row below', 'row-below'), item('Add a column to the left', 'col-left'), item('Add a column to the right', 'col-right'), '-', item('Delete the rows', 'delete-row'), item('Delete the columns', 'delete-col'), '-', item('Join the selected cells', 'merge-cells'), item('Split the cell', 'split-cell')]);
}

const BUILD = {
  text: () => [...textControls(), sep(), fillBtn(), outlineBtn(), sep(), formatBtn()],
  shape: () => [fillBtn(), outlineBtn(), widthSelect(), sep(), ...textControls(), sep(), ...sizeInput('w', 'Width'), ...sizeInput('h', 'Height'), sep(), arrangeBtn(), formatBtn()],
  line: () => [outlineBtn('Line colour'), widthSelect(), dashSelect(), arrowsSelect(), sep(), arrangeBtn(), formatBtn()],
  pic: () => [btn('crop', 'Crop the picture', () => run('crop'), { label: 'Crop', id: 'crop' }), btn('swap', 'Use another picture in this place', () => run('replace-picture'), { label: 'Replace', id: 'replace-picture' }), btn('alt', 'Describe the picture for people who cannot see it', () => run('alt-text'), { label: 'Alt text', id: 'alt-text' }), sep(), outlineBtn(), widthSelect(), sep(), ...sizeInput('w', 'Width'), ...sizeInput('h', 'Height'), sep(), arrangeBtn(), formatBtn()],
  crop: () => [h('span', { class: 'lab' }, 'Drag the black handles to crop'), btn('check', 'Finish cropping', () => run('crop'), { label: 'Done', cls: 'primary', id: 'crop-done' }), btn('undo', 'Show the whole picture again', () => run('crop-reset'), { label: 'Remove the crop', id: 'crop-reset' })],
  table: () => [...textControls(), sep(), colorBtn('fill', 'Cell colour', 'fill', fillColor, (a) => colorPicker(a, { title: 'Cell colour', none: 'No fill', onPick: (c) => setFill(c) })), btn('table', 'Rows, columns and joined cells', (a) => tableMenu(a), { label: 'Rows and columns', caret: true, id: 'table-menu' }), sep(), formatBtn()],
  multi: () => [fillBtn(), outlineBtn(), widthSelect(), sep(), btn('alignl', 'Align left', () => run('align-left'), { id: 'align-left' }), btn('alignc', 'Align centre', () => run('align-center'), { id: 'align-center' }), btn('alignr', 'Align right', () => run('align-right'), { id: 'align-right' }), btn('alignt', 'Align top', () => run('align-top'), { id: 'align-top' }), btn('alignm', 'Align middle', () => run('align-middle'), { id: 'align-middle' }), btn('alignb', 'Align bottom', () => run('align-bottom'), { id: 'align-bottom' }), btn('disth', 'Space evenly across', () => run('dist-h'), { id: 'dist-h' }), btn('distv', 'Space evenly down', () => run('dist-v'), { id: 'dist-v' }), sep(), btn('group', `Group (${modKey()}G)`, () => run('group'), { label: 'Group', id: 'group' }), arrangeBtn(), formatBtn()],
  group: () => [btn('ungroup', `Ungroup (${modKey()}Shift+G)`, () => run('ungroup'), { label: 'Ungroup', id: 'ungroup' }), sep(), fillBtn(), outlineBtn(), sep(), ...sizeInput('w', 'Width'), ...sizeInput('h', 'Height'), sep(), arrangeBtn(), formatBtn()],
  kept: () => [h('span', { class: 'lab' }, 'This item is kept as it is in the file. It can be moved, resized and deleted.'), sep(), arrangeBtn()],
};

// ---- what is selected, for the bar ---------------------------------------------------------------------
/** The kind of thing the bar is for, and what its controls show. */
export function state() {
  const doc = app.doc, c = containerNow(doc);
  const out = { kind: '', text: { has: false, rp: {}, pr: {}, props: {} }, look: null, box: null, fontName: '' };
  if (!doc || !c || doc.view.sorter) return out;
  const shapes = F.selShapes(doc);
  const ed = editing();
  if (!shapes.length) return out;
  const first = shapes[0];
  if (doc.crop && first.kind === 'pic' && doc.crop === first.id) out.kind = 'crop';
  else if (shapes.length > 1) out.kind = 'multi';
  else if (first.kind === 'tbl') out.kind = 'table';
  else if (ed) out.kind = 'text';
  else if (first.kind === 'pic') out.kind = 'pic';
  else if (first.kind === 'grp') out.kind = 'group';
  else if (first.kind === 'kept') out.kind = 'kept';
  else if (isLine(doc.deck, c, first)) out.kind = 'line';
  else out.kind = 'shape';
  const t = F.textNow(doc);
  if (t.has) { out.text = t; out.fontName = fontName(doc.deck, c, t.rp.font); }
  out.look = F.lookNow(doc);
  // the size of a placeholder that has none of its own comes from its layout
  if (shapes.length === 1) { const b = first.w != null && first.h != null ? first : boxOf(doc.deck, c, first); out.box = { w: b.w || 0, h: b.h || 0 }; }
  return out;
}
function draw() {
  const bar = $('props');
  const st = state();
  if (st.kind !== kindNow) {
    kindNow = st.kind;
    updaters = [];
    const nodes = st.kind && BUILD[st.kind] ? BUILD[st.kind]() : [];
    bar.hidden = !nodes.length;
    row.set(nodes);
    applyIcons(bar);
    for (const fn of updaters) { try { fn(st); } catch (err) { console.error(err); } }
    row.fit();
    return;
  }
  if (!st.kind) return;
  for (const fn of updaters) { try { fn(st); } catch (err) { console.error(err); } }
}

export function initFloatBar() {
  const bar = $('props');
  const more = h('button', { type: 'button', class: 'tb', id: 'propsMore', title: 'More options', 'aria-label': 'More options' }, iconEl('more'));
  bar.append(more);
  row = keepOneRow(bar, { more, keep: 2 });
  // a press on the bar must not take the typing cursor out of the text
  bar.addEventListener('mousedown', (e) => { if (!/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) e.preventDefault(); });
  on('refresh', draw);
  on('sel', draw);
  app.onTextSelection = () => refresh();
  new ResizeObserver(() => { if (kindNow) row.fit(); }).observe($('stage'));
}
