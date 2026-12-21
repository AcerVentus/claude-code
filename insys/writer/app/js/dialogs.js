// The dialogs: page setup, paragraph, font, tables, pictures, links, styles and the rest.
import { app, run, target, mainEd, saveSettings, refresh, isMac } from './state.js';
import * as C from './editor/commands.js';
import { schema } from './editor/schema.js';
import { NodeSelection } from '../vendor/prosemirror.js';
import { h, dialog, formDialog, toast, confirmBox } from './ui.js';
import { fitImage } from './editor/view.js';
import { PAGE_SIZES, MARGIN_PRESETS, pageSizeName, THEMES, applyTheme, effectivePara, resolveStyle, newStyleId, defaultStyles, TABLE_LOOK, headingLevel, round2 } from './core/model.js';
import { DATE_PICTURES, TIME_PICTURES, formatDate } from './core/fields.js';
import { NUMBER_FORMATS } from './core/numbering.js';
import { pickFiles, native } from './platform.js';
import { TEMPLATES } from './templates.js';
import { openFontPicker } from './fontpicker.js';

// ---- lengths as the user thinks of them ---------------------------------------------------
const UNIT = { cm: 28.3465, in: 72, mm: 2.83465, pt: 1 };
const unit = () => app.settings.units || 'cm';
const toU = (pt) => (pt === undefined || pt === null ? '' : Math.round((pt / UNIT[unit()]) * 100) / 100);
const fromU = (v) => (v === null || v === '' || Number.isNaN(Number(v)) ? null : round2(Number(v) * UNIT[unit()]));
const len = (name, label, pt, extra = {}) => ({ name, label: `${label} (${unit()})`, type: 'number', value: toU(pt), step: unit() === 'cm' ? 0.1 : unit() === 'in' ? 0.05 : 1, ...extra });
const ptField = (name, label, value, extra = {}) => ({ name, label: `${label} (pt)`, type: 'number', value: value ?? '', step: 1, min: 0, ...extra });
const row = (...fields) => ({ type: 'row', fields });
const heading = (text) => ({ type: 'heading', text });
const check = (name, label, value) => ({ name, label, type: 'checkbox', value: !!value });

// ---- page setup ----------------------------------------------------------------------------
export async function pageSetup() {
  const ed = mainEd();
  if (!ed) return;
  const sec = C.currentSection(ed.state).node.attrs;
  const settings = ed.doc.attrs.settings;
  const many = ed.doc.childCount > 1;
  const paper = pageSizeName(sec.page);
  const landscape = sec.page.w > sec.page.h;
  const v = await formDialog({
    title: 'Page setup', wide: true,
    fields: [
      heading('Paper'),
      row({ name: 'paper', label: 'Size', type: 'select', value: paper || 'custom', options: [...Object.entries(PAGE_SIZES).map(([id, s]) => ({ value: id, label: `${s.name} (${s.note})` })), { value: 'custom', label: 'Custom size' }] },
        { name: 'orient', label: 'Which way up', type: 'select', value: landscape ? 'landscape' : 'portrait', options: [{ value: 'portrait', label: 'Portrait (tall)' }, { value: 'landscape', label: 'Landscape (wide)' }] }),
      row(len('w', 'Width', sec.page.w), len('h', 'Height', sec.page.h)),
      heading('Margins'),
      row(len('top', 'Top', sec.margins.top), len('bottom', 'Bottom', sec.margins.bottom), len('left', 'Left', sec.margins.left), len('right', 'Right', sec.margins.right)),
      row(len('gutter', 'Extra for binding', sec.margins.gutter || 0), len('header', 'Header from the top', sec.margins.header ?? 36), len('footer', 'Footer from the bottom', sec.margins.footer ?? 36)),
      heading('Columns'),
      row({ name: 'cols', label: 'Number of columns', type: 'number', value: sec.cols.count || 1, min: 1, max: 6, step: 1 }, len('gap', 'Space between', sec.cols.gap ?? 36), check('sep', 'Line between columns', sec.cols.sep)),
      heading('Headers, footers and page numbers'),
      row(check('titlePage', 'Different on the first page', sec.titlePage), check('evenOdd', 'Different on odd and even pages', settings.evenOdd)),
      row({ name: 'fmt', label: 'Page numbers look like', type: 'select', value: sec.pageNum.fmt || 'decimal', options: NUMBER_FORMATS.map(([value, label]) => ({ value, label })) },
        { name: 'start', label: 'Start numbering at (empty: carry on)', type: 'number', value: sec.pageNum.start ?? '', min: 0, step: 1 }),
      many ? { name: 'scope', label: 'Apply to', type: 'select', value: 'section', options: [{ value: 'section', label: 'This section' }, { value: 'all', label: 'The whole document' }] } : null,
    ],
    validate(x) {
      const w = fromU(x.w), hh = fromU(x.h);
      if (!w || !hh || w < 72 || hh < 72 || w > 3600 || hh > 3600) return 'The paper has to be between 2.5 cm (1 in) and 127 cm (50 in) each way.';
      const m = ['top', 'bottom', 'left', 'right'].map((k) => fromU(x[k]));
      if (m.some((n) => n === null || n < 0)) return 'Give all four margins as numbers.';
      return null;
    },
  });
  if (!v) return;
  let page = v.paper !== 'custom' && PAGE_SIZES[v.paper] && (v.paper !== paper) ? { w: PAGE_SIZES[v.paper].w, h: PAGE_SIZES[v.paper].h } : { w: fromU(v.w), h: fromU(v.h) };
  if (v.paper !== 'custom' && v.paper === paper && Math.abs(fromU(v.w) - sec.page.w) < 0.6 && Math.abs(fromU(v.h) - sec.page.h) < 0.6) page = { ...sec.page };
  const wide = page.w > page.h;
  if ((v.orient === 'landscape') !== wide) page = { w: page.h, h: page.w };
  const patch = (a) => ({
    page,
    margins: { ...a.margins, top: fromU(v.top), bottom: fromU(v.bottom), left: fromU(v.left), right: fromU(v.right), gutter: fromU(v.gutter) || 0, header: fromU(v.header) ?? 36, footer: fromU(v.footer) ?? 36 },
    cols: { count: Math.max(1, Math.min(6, Math.round(v.cols || 1))), gap: fromU(v.gap) ?? 36, sep: !!v.sep },
    titlePage: !!v.titlePage,
    pageNum: { fmt: v.fmt, start: v.start === null || v.start === '' ? null : Math.max(0, Math.round(v.start)) },
  });
  ed.exec(C.setSection(patch, v.scope === 'all' || !many));
  if (!!v.evenOdd !== !!settings.evenOdd) ed.exec(C.patchSettings({ evenOdd: !!v.evenOdd }));
}

// ---- paragraph -----------------------------------------------------------------------------
export async function paragraphDialog() {
  const ed = target();
  if (!ed) return;
  const fmt = C.formatAt(ed.state);
  if (!fmt.para) return;
  const p = fmt.pPr;
  const first = p.indentFirst || 0;
  const rule = p.lineRule || 'auto';
  const spacing = rule === 'exact' ? 'exact' : rule === 'atLeast' ? 'atLeast' : p.line === 1 ? 'single' : p.line === 1.5 ? '1.5' : p.line === 2 ? 'double' : 'multiple';
  const v = await formDialog({
    title: 'Paragraph', wide: true,
    fields: [
      heading('Alignment and indents'),
      row({ name: 'align', label: 'Alignment', type: 'select', value: p.align || 'left', options: [{ value: 'left', label: 'Left' }, { value: 'center', label: 'Centred' }, { value: 'right', label: 'Right' }, { value: 'justify', label: 'Justified' }] },
        len('left', 'Indent left', p.indentLeft || 0), len('right', 'Indent right', p.indentRight || 0)),
      row({ name: 'special', label: 'First line', type: 'select', value: first > 0 ? 'first' : first < 0 ? 'hanging' : 'none', options: [{ value: 'none', label: 'Same as the rest' }, { value: 'first', label: 'Indented' }, { value: 'hanging', label: 'Hanging (the rest is indented)' }] },
        len('by', 'By', Math.abs(first) || 36)),
      heading('Spacing'),
      row(ptField('before', 'Space before', p.spaceBefore || 0), ptField('after', 'Space after', p.spaceAfter || 0), check('contextual', 'No space between paragraphs of the same style', p.contextualSpacing)),
      row({ name: 'spacing', label: 'Line spacing', type: 'select', value: spacing, options: [{ value: 'single', label: 'Single' }, { value: '1.5', label: '1.5 lines' }, { value: 'double', label: 'Double' }, { value: 'multiple', label: 'Multiple' }, { value: 'atLeast', label: 'At least (pt)' }, { value: 'exact', label: 'Exactly (pt)' }] },
        { name: 'at', label: 'At', type: 'number', value: p.line ?? 1, step: 0.05, min: 0.5 }),
      heading('Where it may break across pages'),
      row(check('widow', 'Keep at least two lines together at a page end', p.widowControl !== false), check('keepNext', 'Keep with the next paragraph', p.keepNext)),
      row(check('keepLines', 'Keep all lines on one page', p.keepLines), check('breakBefore', 'Start on a new page', p.pageBreakBefore)),
    ],
    validate: (x) => (x.at !== null && x.at <= 0 ? 'Line spacing has to be more than zero.' : null),
  });
  if (!v) return;
  const line = v.spacing === 'single' ? 1 : v.spacing === '1.5' ? 1.5 : v.spacing === 'double' ? 2 : Math.max(0.5, v.at || 1);
  const by = fromU(v.by) || 0;
  ed.exec(C.setPara({
    align: v.align, indentLeft: fromU(v.left) || 0, indentRight: fromU(v.right) || 0,
    indentFirst: v.special === 'first' ? by : v.special === 'hanging' ? -by : 0,
    spaceBefore: Math.max(0, v.before || 0), spaceAfter: Math.max(0, v.after || 0), contextualSpacing: !!v.contextual,
    line, lineRule: v.spacing === 'exact' ? 'exact' : v.spacing === 'atLeast' ? 'atLeast' : 'auto',
    widowControl: !!v.widow, keepNext: !!v.keepNext, keepLines: !!v.keepLines, pageBreakBefore: !!v.breakBefore,
  }));
}

// ---- tab stops --------------------------------------------------------------------------------
export async function tabsDialog() {
  const ed = target();
  if (!ed) return;
  const fmt = C.formatAt(ed.state);
  if (!fmt.para) return;
  const stops = (fmt.pPr.tabs || []).filter((t) => t.align !== 'clear').map((t) => ({ ...t }));
  const list = h('div', { class: 'tablist' });
  const draw = () => {
    list.replaceChildren(...(stops.length ? stops.sort((a, b) => a.pos - b.pos).map((t, i) => h('div', { class: 'tabrow' },
      h('span', {}, `${toU(t.pos)} ${unit()}`), h('span', {}, { left: 'Left', center: 'Centred', right: 'Right', decimal: 'Decimal' }[t.align] || 'Left'), h('span', {}, t.leader && t.leader !== 'none' ? 'with dots' : ''),
      h('button', { type: 'button', onclick: () => { stops.splice(i, 1); draw(); } }, 'Remove'))) : [h('p', { class: 'hint' }, 'No tab stops of its own: the Tab key moves to the next half inch (1.27 cm).')]));
  };
  draw();
  const pos = h('input', { type: 'number', step: unit() === 'cm' ? 0.5 : 0.25, min: 0, placeholder: unit() });
  const align = h('select', {}, h('option', { value: 'left' }, 'Left'), h('option', { value: 'center' }, 'Centred'), h('option', { value: 'right' }, 'Right'));
  const leader = h('select', {}, h('option', { value: 'none' }, 'No leader'), h('option', { value: 'dot' }, 'Dots ......'), h('option', { value: 'hyphen' }, 'Dashes ------'), h('option', { value: 'underscore' }, 'Line ______'));
  const add = h('button', { type: 'button', onclick: () => { const pt = fromU(pos.value); if (pt === null || pt <= 0) return; stops.push({ pos: pt, align: align.value, leader: leader.value === 'none' ? undefined : leader.value }); pos.value = ''; draw(); } }, 'Add');
  const ok = await dialog({
    title: 'Tab stops',
    content: h('div', {}, h('p', {}, 'A tab stop is a place across the page that the Tab key jumps to.'), list, h('div', { class: 'frow tabadd' }, h('label', { class: 'field' }, h('span', {}, `Position (${unit()})`), pos), h('label', { class: 'field' }, h('span', {}, 'Text lines up'), align), h('label', { class: 'field' }, h('span', {}, 'Filled with'), leader), add)),
    buttons: [{ label: 'Cancel', value: false }, { label: 'OK', value: true, primary: true }],
  });
  if (!ok) return;
  ed.exec(C.setPara({ tabs: stops.length ? stops : undefined }));
}

// ---- font ------------------------------------------------------------------------------------
export async function fontDialog() {
  const ed = target();
  if (!ed) return;
  const r = C.formatAt(ed.state).rPr;
  let font = r.font || 'Arial';
  const fontBtn = h('button', { type: 'button', class: 'fontbtn', onclick: () => openFontPicker(fontBtn, font, (name) => { font = name; fontBtn.textContent = name; fontBtn.style.fontFamily = `"${name}"`; }, usedFonts(ed)) }, font);
  const v = await formDialog({
    title: 'Font', wide: true,
    fields: [
      row({ type: 'custom', name: 'font', el: h('label', { class: 'field' }, h('span', {}, 'Font'), fontBtn), read: () => font }, { name: 'size', label: 'Size (pt)', type: 'number', value: r.size || 11, min: 1, max: 400, step: 0.5 }),
      row(check('bold', 'Bold', r.bold), check('italic', 'Italic', r.italic)),
      row({ name: 'underline', label: 'Underline', type: 'select', value: r.underline || 'none', options: [['none', 'None'], ['single', 'Single'], ['double', 'Double'], ['thick', 'Thick'], ['dotted', 'Dotted'], ['dash', 'Dashed'], ['wave', 'Wavy'], ['words', 'Words only']].map(([value, label]) => ({ value, label })) },
        { name: 'color', label: 'Text colour', type: 'color', value: r.color || '#000000', allowNone: true, noneLabel: 'Automatic' }),
      heading('Effects'),
      row(check('strike', 'Strikethrough', r.strike), check('dstrike', 'Double strikethrough', r.dstrike), check('sup', 'Superscript', r.vert === 'sup'), check('sub', 'Subscript', r.vert === 'sub')),
      row(check('smallCaps', 'Small capitals', r.smallCaps), check('caps', 'All capitals', r.caps), check('hidden', 'Hidden', r.hidden)),
      row({ name: 'spacing', label: 'Space between letters (pt, 0 is normal)', type: 'number', value: r.spacing || 0, step: 0.1, min: -5, max: 20 }),
    ],
    validate: (x) => (!x.size || x.size < 1 || x.size > 400 ? 'The size has to be between 1 and 400 points.' : null),
  });
  if (!v) return;
  const set = (name, attrs) => ed.exec(C.setMark(name, attrs), false);
  if (v.font !== r.font) set('font', { family: v.font });
  if (v.size !== r.size) set('size', { pt: v.size });
  if (!!v.bold !== !!r.bold) ed.exec(C.toggleBool('bold'), false);
  if (!!v.italic !== !!r.italic) ed.exec(C.toggleBool('italic'), false);
  if ((v.underline || 'none') !== (r.underline || 'none')) set('underline', v.underline === 'none' ? null : { style: v.underline, color: null });
  if ((v.color || null) !== (r.color || null)) set('color', v.color ? { c: v.color } : null);
  const strikeNow = r.dstrike ? 'd' : r.strike ? 's' : '', strikeWant = v.dstrike ? 'd' : v.strike ? 's' : '';
  if (strikeNow !== strikeWant) set('strike', strikeWant ? { double: strikeWant === 'd' } : null);
  const vertWant = v.sup ? 'sup' : v.sub ? 'sub' : null;
  if (vertWant !== (r.vert || null)) set('vert', vertWant ? { v: vertWant } : null);
  const capsNow = r.caps ? 'c' : r.smallCaps ? 's' : '', capsWant = v.caps ? 'c' : v.smallCaps ? 's' : '';
  if (capsNow !== capsWant) set('caps', capsWant ? { small: capsWant === 's' } : null);
  if (!!v.hidden !== !!r.hidden) set('hidden', v.hidden ? {} : null);
  if ((v.spacing || 0) !== (r.spacing || 0)) set('spacing', v.spacing ? { pt: v.spacing } : null);
  ed.focus();
}
export function usedFonts(ed) {
  const out = new Set();
  const a = ed.doc.attrs;
  if (a.defaults.rPr.font) out.add(a.defaults.rPr.font);
  for (const st of Object.values(a.styles)) if (st.rPr && st.rPr.font) out.add(st.rPr.font);
  ed.doc.descendants((node) => { for (const m of node.marks) if (m.type.name === 'font') out.add(m.attrs.family); return true; });
  return [...out];
}

// ---- borders and shading ------------------------------------------------------------------------
export async function bordersDialog() {
  const ed = target();
  if (!ed) return;
  const p = C.formatAt(ed.state).pPr;
  const b = p.border || {};
  const any = b.top || b.bottom || b.left || b.right;
  const sample = any || { style: 'single', width: 0.75, color: '#000000', space: 1 };
  const v = await formDialog({
    title: 'Borders and shading',
    fields: [
      heading('Border'),
      row(check('top', 'Top', b.top), check('bottom', 'Bottom', b.bottom), check('left', 'Left', b.left), check('right', 'Right', b.right)),
      row({ name: 'style', label: 'Line', type: 'select', value: sample.style || 'single', options: [['single', 'Solid'], ['double', 'Double'], ['dotted', 'Dotted'], ['dashed', 'Dashed']].map(([value, label]) => ({ value, label })) },
        { name: 'width', label: 'Thickness (pt)', type: 'number', value: sample.width || 0.75, min: 0.25, max: 6, step: 0.25 },
        { name: 'color', label: 'Colour', type: 'color', value: sample.color || '#000000' }),
      heading('Shading'),
      { name: 'shading', label: 'Colour behind the paragraph', type: 'color', value: p.shading || '#F2F3F5', allowNone: true, noneLabel: 'None' },
    ],
  });
  if (!v) return;
  const line = { style: v.style, width: Math.max(0.25, v.width || 0.75), color: v.color, space: 1 };
  const border = {};
  for (const side of ['top', 'bottom', 'left', 'right']) if (v[side]) border[side] = { ...line, space: side === 'left' || side === 'right' ? 4 : 1 };
  ed.exec(C.setPara({ border: Object.keys(border).length ? border : undefined, shading: v.shading || undefined }));
}

// ---- tables ---------------------------------------------------------------------------------------
const tableStyles = (ed) => Object.values(ed.doc.attrs.styles).filter((s) => s.type === 'table' && !s.hidden).map((s) => ({ value: s.id, label: s.name }));
export async function insertTableDialog() {
  const ed = target();
  if (!ed) return;
  const v = await formDialog({
    title: 'Insert a table',
    fields: [
      row({ name: 'cols', label: 'Columns', type: 'number', value: 3, min: 1, max: 30, step: 1 }, { name: 'rows', label: 'Rows', type: 'number', value: 3, min: 1, max: 200, step: 1 }),
      { name: 'style', label: 'Look', type: 'select', value: 'TableGrid', options: tableStyles(ed) },
    ],
    validate: (x) => (!(x.cols >= 1 && x.cols <= 30) || !(x.rows >= 1 && x.rows <= 200) ? 'A table can have 1 to 30 columns and 1 to 200 rows.' : null),
  });
  if (v) ed.exec(C.insertTable(Math.round(v.rows), Math.round(v.cols), v.style));
}
export async function tableDialog() {
  const ed = target();
  if (!ed) return;
  const t = C.ancestor(ed.state, schema.nodes.table);
  if (!t) return;
  const rowN = C.ancestor(ed.state, schema.nodes.table_row);
  const cell = C.ancestor(ed.state, schema.nodes.table_cell);
  const a = t.node.attrs;
  const look = { ...TABLE_LOOK, ...(a.look || {}) };
  const v = await formDialog({
    title: 'Table', wide: true,
    fields: [
      heading('Whole table'),
      row({ name: 'style', label: 'Look', type: 'select', value: a.style, options: tableStyles(ed) },
        { name: 'align', label: 'Position on the page', type: 'select', value: a.align || 'left', options: [{ value: 'left', label: 'Left' }, { value: 'center', label: 'Centred' }, { value: 'right', label: 'Right' }] },
        { name: 'width', label: 'Width', type: 'select', value: a.width && a.width.type === 'pct' ? String(a.width.value) : 'cols', options: [{ value: 'cols', label: 'As wide as its columns' }, { value: '100', label: 'Full width of the text' }, { value: '75', label: 'Three quarters' }, { value: '50', label: 'Half' }] }),
      row(check('firstRow', 'Heading row', look.firstRow), check('bandRow', 'Striped rows', look.bandRow), check('firstCol', 'First column stands out', look.firstCol), check('lastRow', 'Total row', look.lastRow)),
      heading('This row'),
      row(ptField('height', 'Height at least', rowN ? rowN.node.attrs.height : null), check('cantSplit', 'Keep the row on one page', rowN && rowN.node.attrs.cantSplit), check('header', 'Mark as a heading row', rowN && rowN.node.attrs.header)),
      heading('This cell (or the selected cells)'),
      row({ name: 'valign', label: 'Text sits at the', type: 'select', value: cell ? cell.node.attrs.valign || 'top' : 'top', options: [{ value: 'top', label: 'Top' }, { value: 'middle', label: 'Middle' }, { value: 'bottom', label: 'Bottom' }] },
        { name: 'bg', label: 'Fill colour', type: 'color', value: (cell && cell.node.attrs.bg) || '#EEF4FC', allowNone: true, noneLabel: 'None' }),
    ],
  });
  if (!v) return;
  ed.exec(C.setTable({ style: v.style, align: v.align === 'left' ? null : v.align, width: v.width === 'cols' ? null : { type: 'pct', value: Number(v.width) }, look: { ...look, firstRow: !!v.firstRow, bandRow: !!v.bandRow, firstCol: !!v.firstCol, lastRow: !!v.lastRow } }), false);
  if (rowN) ed.exec(C.setRow({ height: v.height ? Math.max(1, v.height) : null, cantSplit: !!v.cantSplit, header: !!v.header }), false);
  if (cell && (v.valign !== (cell.node.attrs.valign || 'top') || (v.bg || null) !== (cell.node.attrs.bg || null))) ed.exec(C.setCells({ valign: v.valign, bg: v.bg || null }), false);
  ed.focus();
}

// ---- pictures ---------------------------------------------------------------------------------------
export async function insertPicture() {
  const ed = target();
  if (!ed) return;
  const files = await pickFiles({ kind: 'image', title: 'Choose a picture', multiple: true });
  if (!files.length) return;
  const blobs = files.map((f) => new File([f.data], f.name, { type: `image/${(/\.(\w+)$/.exec(f.name) || [, 'png'])[1].toLowerCase().replace('jpg', 'jpeg').replace('svg', 'svg+xml')}` }));
  await ed.insertImages(blobs);
  ed.focus();
}
export async function pictureDialog() {
  const ed = target();
  if (!ed) return;
  const img = C.formatAt(ed.state).image;
  if (!img) { toast('Click a picture first.'); return; }
  const pos = ed.state.selection.from;
  const a = img.attrs;
  const ratio = a.h / a.w;
  const v = await formDialog({
    title: 'Picture',
    fields: [
      row(len('w', 'Width', a.w, { onInput: (val, box) => { const lock = box.querySelector('[name=lock]'); if (lock && lock.checked) box.querySelector('[name=h]').value = Math.round(Number(val) * ratio * 100) / 100; } }),
        len('h', 'Height', a.h, { onInput: (val, box) => { const lock = box.querySelector('[name=lock]'); if (lock && lock.checked) box.querySelector('[name=w]').value = Math.round((Number(val) / ratio) * 100) / 100; } })),
      check('lock', 'Keep the shape (width and height change together)', true),
      { name: 'wrap', label: 'Text around the picture', type: 'select', value: a.wrap || 'inline', options: [{ value: 'inline', label: 'In line with the text' }, { value: 'left', label: 'Picture on the left, text beside it' }, { value: 'right', label: 'Picture on the right, text beside it' }] },
      { name: 'border', label: 'Outline', type: 'color', value: a.border || '#000000', allowNone: true, noneLabel: 'None' },
      { name: 'alt', label: 'Description for people who cannot see the picture', type: 'textarea', value: a.alt || '' },
    ],
    validate: (x) => (!(fromU(x.w) >= 4) || !(fromU(x.h) >= 4) ? 'The picture needs a width and a height.' : null),
  });
  if (!v) return;
  const now = ed.doc.nodeAt(pos);
  if (!now || now.type.name !== 'image') return;
  const maxW = ed.contentWidthPt();
  let w = fromU(v.w), hh = fromU(v.h);
  if (w > maxW) { hh = round2(hh * maxW / w); w = round2(maxW); }
  const tr = ed.state.tr.setNodeMarkup(pos, null, { ...now.attrs, w, h: hh, wrap: v.wrap, border: v.border || null, alt: v.alt.trim() });
  ed.apply(tr.setSelection(NodeSelection.create(tr.doc, pos)));
  ed.focus();
}

// ---- links, bookmarks ------------------------------------------------------------------------------------
export async function linkDialog() {
  const ed = target();
  if (!ed) return;
  const { state } = ed;
  const existing = C.linkRange(state);
  const selText = existing ? state.doc.textBetween(existing.from, existing.to) : state.selection.empty ? '' : state.doc.textBetween(state.selection.from, state.selection.to, ' ');
  const places = [];
  mainEd().doc.descendants((node) => {
    if (node.type.name === 'bookmark' && node.attrs.name && !node.attrs.name.startsWith('_')) places.push({ value: `#${node.attrs.name}`, label: `Bookmark: ${node.attrs.name}` });
    else if (node.type.name === 'paragraph' && headingLevel(mainEd().doc.attrs.styles, node.attrs.style) && node.textContent.trim()) places.push({ value: `#${node.textContent.trim()}`, label: `Heading: ${node.textContent.trim().slice(0, 60)}` });
    return true;
  });
  const v = await formDialog({
    title: existing ? 'Edit link' : 'Link',
    fields: [
      { name: 'text', label: 'Text to show', value: selText },
      { name: 'href', label: 'Web address or e-mail address', value: existing && !existing.href.startsWith('#') ? existing.href : '', placeholder: 'https://' },
      places.length ? { name: 'place', label: 'Or a place in this document', type: 'select', value: existing && existing.href.startsWith('#') ? existing.href : '', options: [{ value: '', label: 'None' }, ...places] } : null,
    ],
    extraButtons: existing ? [{ label: 'Remove link', value: 'remove' }] : [],
    validate: (x) => (!x.href.trim() && !(x.place || '') ? 'Type an address, or choose a place in the document.' : null),
  });
  if (!v) return;
  if (v.$button === 'remove') { ed.exec(C.setLink(null)); return; }
  let href = (v.place || '') || v.href.trim();
  if (!href.startsWith('#')) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(href)) href = `mailto:${href}`;
    else if (!/^(https?:|mailto:|tel:)/i.test(href)) href = `https://${href}`;
  }
  ed.exec(C.setLink(href, v.text.trim() || undefined));
}
export async function bookmarkDialog() {
  const ed = mainEd();
  if (!ed || target() !== ed) { toast('Bookmarks go in the text of the document.'); return; }
  const marks = [];
  ed.doc.descendants((node, pos) => { if (node.type.name === 'bookmark' && node.attrs.name && !node.attrs.name.startsWith('_')) marks.push({ name: node.attrs.name, pos }); return true; });
  const list = h('div', { class: 'tablist' });
  let done = null;
  const draw = () => list.replaceChildren(...(marks.length ? marks.map((m, i) => h('div', { class: 'tabrow' }, h('span', { class: 'grow' }, m.name),
    h('button', { type: 'button', onclick: () => { done(false); ed.goTo(m.pos + 1); } }, 'Go to'),
    h('button', { type: 'button', onclick: () => { const now = ed.doc.nodeAt(m.pos); if (now && now.type.name === 'bookmark') ed.apply(ed.state.tr.delete(m.pos, m.pos + 1).setMeta('skipTrack', true)); marks.splice(i, 1); for (const x of marks) if (x.pos > m.pos) x.pos -= 1; draw(); } }, 'Delete'))) : [h('p', { class: 'hint' }, 'No bookmarks yet.')]));
  draw();
  const name = h('input', { type: 'text', placeholder: 'A name with no spaces, such as Summary', spellcheck: false });
  const err = h('div', { class: 'error' });
  const ok = await dialog({
    title: 'Bookmarks',
    content: h('div', {}, h('p', {}, 'A bookmark names a place in the document, so links can jump to it.'), list, h('label', { class: 'field' }, h('span', {}, 'New bookmark at the cursor'), name), err),
    buttons: [{ label: 'Close', value: false }, { label: 'Add', value: true, primary: true, validate: () => {
      const n = name.value.trim().replace(/\s+/g, '_');
      if (!/^[\p{L}_][\p{L}\p{N}_]{0,39}$/u.test(n)) { err.textContent = 'Start with a letter and use only letters, numbers and underscores (40 at most).'; return false; }
      if (marks.some((m) => m.name === n)) { err.textContent = 'There is already a bookmark with that name.'; return false; }
      return true;
    } }],
    onOpen: (box, fin) => { done = fin; },
  });
  if (ok) { ed.exec(C.insertInline(schema.nodes.bookmark.create({ name: name.value.trim().replace(/\s+/g, '_') }))); toast('Bookmark added.'); }
}

// ---- dates, symbols, captions, contents ----------------------------------------------------------------------
export async function dateDialog() {
  const ed = target();
  if (!ed) return;
  const now = new Date();
  const v = await formDialog({
    title: 'Date and time',
    fields: [
      { name: 'fmt', label: 'How it is written', type: 'select', value: DATE_PICTURES[0], options: [...DATE_PICTURES, ...TIME_PICTURES].map((p) => ({ value: p, label: formatDate(now, p) })) },
      check('live', 'Keep it up to date (shows the day the document is opened)', false),
    ],
  });
  if (!v) return;
  const isTime = TIME_PICTURES.includes(v.fmt);
  if (v.live) ed.exec(C.insertField({ kind: isTime ? 'time' : 'date', fmt: v.fmt, name: null, instr: null, text: formatDate(now, v.fmt) }));
  else ed.exec(C.insertText(formatDate(now, v.fmt)));
}
const SYMBOLS = {
  Common: '© ® ™ § ¶ † ‡ • · … – — ‘ ’ “ ” « » ‹ › ° ′ ″ № ℃ ℉ ✓ ✗ ★ ☆ ♥ ♦ ♣ ♠ ☐ ☑ ☎ ✉ ✂ ⚠',
  Money: '€ £ ¥ ¢ $ ₹ ₽ ₩ ₪ ₺ ₫ ฿ ₴ ₦ ₱ ¤',
  Maths: '± × ÷ = ≠ ≈ ≡ < > ≤ ≥ ∞ √ ∑ ∏ ∫ ∂ ∆ ∇ ∈ ∉ ∩ ∪ ⊂ ⊃ ∅ ∠ ⊥ ∥ ∴ ¬ ∧ ∨ ½ ⅓ ¼ ¾ ⅛ ‰ µ π',
  Arrows: '← ↑ → ↓ ↔ ↕ ⇐ ⇑ ⇒ ⇓ ⇔ ↩ ↪ ➜ ➤ ▲ ▼ ◀ ▶ ▸ ▹ ◆ ◇ ■ □ ● ○',
  Greek: 'α β γ δ ε ζ η θ ι κ λ μ ν ξ ο π ρ σ τ υ φ χ ψ ω Α Β Γ Δ Ε Ζ Η Θ Λ Ξ Π Σ Φ Ψ Ω',
  Letters: 'á à â ä ã å æ ç é è ê ë í ì î ï ñ ó ò ô ö õ ø œ ß ú ù û ü ý ÿ Á À Â Ä Å Æ Ç É È Ê Ë Ñ Ö Ø Ü ¿ ¡',
  Small: '⁰ ¹ ² ³ ⁴ ⁵ ⁶ ⁷ ⁸ ⁹ ⁺ ⁻ ₀ ₁ ₂ ₃ ₄ ₅ ₆ ₇ ₈ ₉ ₊ ₋ ª º',
};
export async function symbolDialog() {
  const ed = target();
  if (!ed) return;
  let done = null;
  const put = (ch) => {
    ed.exec(C.insertText(ch), false);
    saveSettings({ recentSymbols: [ch, ...(app.settings.recentSymbols || []).filter((x) => x !== ch)].slice(0, 16) });
    done(true);
  };
  const grid = (chars) => h('div', { class: 'symgrid' }, chars.map((ch) => h('button', { type: 'button', title: `U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`, onclick: () => put(ch) }, ch)));
  const recent = app.settings.recentSymbols || [];
  const content = h('div', { class: 'symbols' },
    recent.length ? [h('h3', { class: 'fhead' }, 'Used lately'), grid(recent)] : null,
    Object.entries(SYMBOLS).map(([name, chars]) => [h('h3', { class: 'fhead' }, name), grid(chars.split(' '))]));
  await dialog({ title: 'Symbol', wide: true, content, buttons: [{ label: 'Close', value: false }], onOpen: (box, fin) => { done = fin; } });
  ed.focus();
}
export async function captionDialog() {
  const ed = target();
  if (!ed) return;
  const v = await formDialog({
    title: 'Caption',
    fields: [
      { name: 'label', label: 'Label', type: 'select', value: C.inTable(ed.state) ? 'Table' : 'Figure', options: ['Figure', 'Table', 'Chart', 'Equation', 'Photo'].map((x) => ({ value: x, label: x })) },
      { name: 'text', label: 'What it shows', value: '' },
      { name: 'where', label: 'Put the caption', type: 'select', value: 'below', options: [{ value: 'below', label: 'Below' }, { value: 'above', label: 'Above' }] },
    ],
  });
  if (!v) return;
  const { state } = ed;
  const N = schema.nodes;
  // the block the cursor is in: a table, or the paragraph that holds the picture
  const tbl = C.ancestor(state, N.table);
  const block = tbl || C.selectedParas(state)[0];
  if (!block) return;
  const at = v.where === 'above' ? block.pos : block.pos + block.node.nodeSize;
  const caption = N.paragraph.create({ style: state.doc.attrs.styles.Caption ? 'Caption' : 'Normal', pPr: v.where === 'above' ? { keepNext: true } : {} },
    [schema.text(`${v.label} `), N.field.create({ kind: 'seq', name: v.label, text: '1' }), ...(v.text.trim() ? [schema.text(`: ${v.text.trim()}`)] : [])]);
  ed.apply(state.tr.insert(at, caption).scrollIntoView());
  ed.focus();
}
export async function tocDialog() {
  const ed = mainEd();
  if (!ed) return;
  const sel = ed.state.selection;
  const existing = sel.node && sel.node.type.name === 'toc' ? { node: sel.node, pos: sel.from } : ed.tocNodes()[0] || null;
  const a = existing ? existing.node.attrs : { min: 1, max: 3, title: 'Contents' };
  const v = await formDialog({
    title: existing ? 'Contents list' : 'Insert a contents list',
    fields: [
      { name: 'title', label: 'Heading above the list (empty for none)', value: a.title || '' },
      row({ name: 'min', label: 'From heading level', type: 'number', value: a.min, min: 1, max: 6, step: 1 }, { name: 'max', label: 'To heading level', type: 'number', value: a.max, min: 1, max: 6, step: 1 }),
      { type: 'info', text: 'The list is made from the paragraphs that use the Heading styles, and keeps itself up to date.' },
    ],
    extraButtons: existing ? [{ label: 'Remove the list', value: 'remove' }] : [],
    validate: (x) => (!(x.min >= 1 && x.max <= 6 && x.min <= x.max) ? 'Levels run from 1 to 6, and the first cannot be after the last.' : null),
  });
  if (!v) return;
  if (v.$button === 'remove') { ed.apply(ed.state.tr.delete(existing.pos, existing.pos + existing.node.nodeSize)); return; }
  const attrs = { min: Math.round(v.min), max: Math.round(v.max), title: v.title.trim() };
  if (existing) ed.apply(ed.state.tr.setNodeMarkup(existing.pos, null, { ...existing.node.attrs, ...attrs }));
  else if (!ed.exec(C.insertToc(attrs))) toast('Put the cursor in an ordinary paragraph first (not inside a table).');
  ed.queueToc();
}

// ---- page background --------------------------------------------------------------------------------------------
export async function watermarkDialog() {
  const ed = mainEd();
  if (!ed) return;
  const s = ed.doc.attrs.settings;
  const wm = s.watermark || {};
  const v = await formDialog({
    title: 'Watermark',
    fields: [
      { name: 'text', label: 'Words printed faintly behind every page (empty for none)', value: wm.text || '', placeholder: 'DRAFT' },
      row({ name: 'color', label: 'Colour', type: 'color', value: wm.color || '#C0C0C0' }, { name: 'dir', label: 'Direction', type: 'select', value: wm.diagonal === false ? 'flat' : 'diag', options: [{ value: 'diag', label: 'Corner to corner' }, { value: 'flat', label: 'Straight across' }] }),
    ],
    extraButtons: wm.text ? [{ label: 'Remove', value: 'remove' }] : [],
  });
  if (!v) return;
  const text = v.$button === 'remove' ? '' : v.text.trim().slice(0, 40);
  ed.exec(C.patchSettings({ watermark: text ? { text, color: v.color, diagonal: v.dir !== 'flat' } : null }));
}
export async function pageBackgroundDialog() {
  const ed = mainEd();
  if (!ed) return;
  const s = ed.doc.attrs.settings;
  const pb = s.pageBorder;
  const v = await formDialog({
    title: 'Page colour and border',
    fields: [
      { name: 'color', label: 'Page colour', type: 'color', value: s.pageColor || '#FFFFFF', allowNone: true, noneLabel: 'White (none)' },
      heading('Border round every page'),
      row({ name: 'style', label: 'Line', type: 'select', value: pb ? pb.style || 'single' : 'none', options: [['none', 'None'], ['single', 'Solid'], ['double', 'Double'], ['dotted', 'Dotted'], ['dashed', 'Dashed']].map(([value, label]) => ({ value, label })) },
        { name: 'width', label: 'Thickness (pt)', type: 'number', value: pb ? pb.width || 0.75 : 0.75, min: 0.25, max: 6, step: 0.25 }, { name: 'bcolor', label: 'Colour', type: 'color', value: (pb && pb.color) || '#000000' }),
    ],
  });
  if (!v) return;
  ed.exec(C.patchSettings({ pageColor: v.color && v.color !== '#FFFFFF' ? v.color : null, pageBorder: v.style === 'none' ? null : { style: v.style, width: Math.max(0.25, v.width || 0.75), color: v.bcolor } }));
}

// ---- styles ---------------------------------------------------------------------------------------------------------
export function setTheme(id) {
  const ed = mainEd();
  if (!ed || !THEMES[id]) return;
  const a = ed.doc.attrs;
  const t = applyTheme(a.styles, a.defaults, id);
  const tr = ed.state.tr.setDocAttribute('styles', t.styles).setDocAttribute('defaults', t.defaults).setDocAttribute('settings', { ...a.settings, theme: id });
  ed.apply(tr.setMeta('skipTrack', true));
  saveSettings({ docTheme: id });
  import('./fonts.js').then(async ({ ensureFonts }) => { await ensureFonts([THEMES[id].body, THEMES[id].head]); ed.redraw(); });
}
/** Change a style, or make a new one (id null). `from` gives a new style its starting look. */
export async function styleDialog(id = null, from = null) {
  const ed = mainEd();
  if (!ed) return;
  const styles = ed.doc.attrs.styles;
  const st = id ? styles[id] : null;
  const type = st ? st.type : 'paragraph';
  if (type === 'table') { toast('Table looks cannot be changed here yet.'); return; }
  const eff = st ? resolveStyle(styles, id) : from || { pPr: {}, rPr: {} };
  const own = st ? { pPr: st.pPr || {}, rPr: st.rPr || {} } : from || { pPr: {}, rPr: {} };
  const defaults = ed.doc.attrs.defaults;
  const r = { ...defaults.rPr, ...eff.rPr }, p = { ...defaults.pPr, ...eff.pPr };
  let font = r.font || 'Arial';
  const fontBtn = h('button', { type: 'button', class: 'fontbtn', onclick: () => openFontPicker(fontBtn, font, (name) => { font = name; fontBtn.textContent = name; }, usedFonts(ed)) }, font);
  const paraStyles = Object.values(styles).filter((s) => s.type === 'paragraph' && !s.hidden && s.id !== id).map((s) => ({ value: s.id, label: s.name }));
  const v = await formDialog({
    title: st ? `Change the style “${st.name}”` : 'New style', wide: true,
    fields: [
      row({ name: 'name', label: 'Name', value: st ? st.name : '' },
        type === 'paragraph' ? { name: 'basedOn', label: 'Starts from', type: 'select', value: st ? st.basedOn || '' : C.formatAt(ed.state).style || 'Normal', options: [{ value: '', label: '(nothing)' }, ...paraStyles] } : null,
        type === 'paragraph' ? { name: 'next', label: 'After Enter, carry on with', type: 'select', value: st ? st.next || '' : '', options: [{ value: '', label: 'The same style' }, ...paraStyles] } : null),
      heading('Text'),
      row({ type: 'custom', name: 'font', el: h('label', { class: 'field' }, h('span', {}, 'Font'), fontBtn), read: () => font }, { name: 'size', label: 'Size (pt)', type: 'number', value: r.size || 11, min: 1, max: 400, step: 0.5 }, { name: 'color', label: 'Colour', type: 'color', value: r.color || '#000000', allowNone: true, noneLabel: 'Automatic' }),
      row(check('bold', 'Bold', r.bold), check('italic', 'Italic', r.italic), check('underline', 'Underlined', r.underline && r.underline !== 'none'), check('caps', 'All capitals', r.caps)),
      ...(type === 'paragraph' ? [
        heading('Paragraph'),
        row({ name: 'align', label: 'Alignment', type: 'select', value: p.align || 'left', options: [{ value: 'left', label: 'Left' }, { value: 'center', label: 'Centred' }, { value: 'right', label: 'Right' }, { value: 'justify', label: 'Justified' }] },
          ptField('before', 'Space before', p.spaceBefore || 0), ptField('after', 'Space after', p.spaceAfter || 0), { name: 'line', label: 'Line spacing (1 is single)', type: 'number', value: p.lineRule && p.lineRule !== 'auto' ? 1 : p.line ?? 1, min: 0.5, max: 5, step: 0.05 }),
        row(len('left', 'Indent left', p.indentLeft || 0), len('first', 'First line indent', p.indentFirst || 0), check('keepNext', 'Keep with the next paragraph', p.keepNext), check('breakBefore', 'Start on a new page', p.pageBreakBefore)),
      ] : []),
    ],
    extraButtons: st && !defaultStyles()[id] ? [{ label: 'Delete style', value: 'delete' }] : [],
    validate(x) {
      const name = x.name.trim();
      if (!name) return 'Give the style a name.';
      if (Object.values(styles).some((s) => s.id !== id && s.name.toLowerCase() === name.toLowerCase())) return 'There is already a style with that name.';
      return null;
    },
  });
  if (!v) return;
  const next = structuredClone(styles);
  if (v.$button === 'delete') {
    delete next[id];
    for (const s of Object.values(next)) { if (s.basedOn === id) s.basedOn = st.basedOn || 'Normal'; if (s.next === id) delete s.next; }
    const tr = ed.state.tr.setDocAttribute('styles', next);
    ed.doc.descendants((node, pos) => { if (node.type.name === 'paragraph' && node.attrs.style === id) tr.setNodeMarkup(pos, null, { ...node.attrs, style: st.basedOn && next[st.basedOn] ? st.basedOn : 'Normal' }); return true; });
    ed.apply(tr.setMeta('skipTrack', true));
    return;
  }
  // only what differs from what the style inherits is written on the style itself
  const parent = type === 'paragraph' && v.basedOn && next[v.basedOn] ? resolveStyle(next, v.basedOn) : { pPr: {}, rPr: {} };
  const baseR = { ...defaults.rPr, ...parent.rPr }, baseP = { ...defaults.pPr, ...parent.pPr };
  const rPr = { ...own.rPr }, pPr = { ...own.pPr };
  const put = (obj, base, key, val, empty) => { if (val === (base[key] ?? empty)) delete obj[key]; else obj[key] = val; };
  put(rPr, baseR, 'font', v.font, undefined);
  put(rPr, baseR, 'size', v.size, undefined);
  put(rPr, baseR, 'color', v.color || undefined, undefined);
  put(rPr, baseR, 'bold', !!v.bold, false);
  put(rPr, baseR, 'italic', !!v.italic, false);
  put(rPr, { underline: baseR.underline && baseR.underline !== 'none' ? 'single' : 'none' }, 'underline', v.underline ? (r.underline && r.underline !== 'none' ? r.underline : 'single') : 'none', 'none');
  put(rPr, baseR, 'caps', !!v.caps, false);
  if (type === 'paragraph') {
    put(pPr, baseP, 'align', v.align, 'left');
    put(pPr, baseP, 'spaceBefore', Math.max(0, v.before || 0), 0);
    put(pPr, baseP, 'spaceAfter', Math.max(0, v.after || 0), 0);
    if ((v.line || 1) !== (baseP.lineRule && baseP.lineRule !== 'auto' ? null : baseP.line ?? 1)) { pPr.line = v.line || 1; pPr.lineRule = 'auto'; } else if (!own.pPr.lineRule || own.pPr.lineRule === 'auto') { delete pPr.line; delete pPr.lineRule; }
    put(pPr, baseP, 'indentLeft', fromU(v.left) || 0, 0);
    put(pPr, baseP, 'indentFirst', fromU(v.first) || 0, 0);
    put(pPr, baseP, 'keepNext', !!v.keepNext, false);
    put(pPr, baseP, 'pageBreakBefore', !!v.breakBefore, false);
  }
  const sid = id || newStyleId(next, v.name.trim());
  next[sid] = { ...(st || { id: sid, type }), id: sid, name: v.name.trim(), pPr, rPr };
  if (type === 'paragraph') { if (v.basedOn) next[sid].basedOn = v.basedOn; else delete next[sid].basedOn; if (v.next) next[sid].next = v.next; else delete next[sid].next; }
  ed.apply(ed.state.tr.setDocAttribute('styles', next).setMeta('skipTrack', true));
  if (!id) ed.exec(C.applyStyle(sid));
  import('./fonts.js').then(async ({ ensureFonts }) => { await ensureFonts([v.font]); ed.redraw(); });
}
/** Make the style look like the paragraph the cursor is in. */
export function updateStyleFromSelection(id) {
  const ed = mainEd();
  if (!ed) return;
  const fmt = C.formatAt(ed.state);
  const styles = ed.doc.attrs.styles;
  if (!fmt.para || !styles[id] || styles[id].type !== 'paragraph') return;
  const next = structuredClone(styles);
  const marks = C.copyFormat(ed.state).marks;
  const direct = {};
  for (const m of marks) {
    if (m.type === 'font') direct.font = m.attrs.family; else if (m.type === 'size') direct.size = m.attrs.pt; else if (m.type === 'bold') direct.bold = m.attrs.on !== false; else if (m.type === 'italic') direct.italic = m.attrs.on !== false;
    else if (m.type === 'color') direct.color = m.attrs.c; else if (m.type === 'underline') direct.underline = m.attrs.style;
  }
  const pPr = { ...fmt.para.attrs.pPr };
  delete pPr.numbering; delete pPr.checked;
  next[id].rPr = { ...next[id].rPr, ...direct };
  next[id].pPr = { ...next[id].pPr, ...pPr };
  const tr = ed.state.tr.setDocAttribute('styles', next);
  const para = C.selectedParas(ed.state)[0];
  if (para) {
    const keep = {};
    if (para.node.attrs.pPr.numbering !== undefined) keep.numbering = para.node.attrs.pPr.numbering;
    tr.setNodeMarkup(para.pos, null, { ...para.node.attrs, style: id, pPr: keep });
  }
  ed.apply(tr.setMeta('skipTrack', true));
  toast(`“${styles[id].name}” now looks like this paragraph.`);
}

// ---- facts about the document ----------------------------------------------------------------------------------------
export async function wordCountDialog() {
  const ed = target();
  if (!ed) return;
  const all = ed.stats(false);
  const sel = ed.state.selection.empty ? null : ed.stats(true);
  const n = (x) => Number(x).toLocaleString();
  const rows = [['Pages', n(mainEd().layout.total), ''], ['Words', n(all.words), sel ? n(sel.words) : ''], ['Characters without spaces', n(all.charsNoSpaces), sel ? n(sel.charsNoSpaces) : ''], ['Characters with spaces', n(all.chars), sel ? n(sel.chars) : ''], ['Paragraphs', n(all.paragraphs), sel ? n(sel.paragraphs) : '']];
  await dialog({
    title: 'Word count',
    content: h('table', { class: 'kv counts' }, sel ? h('tr', {}, h('td', {}), h('td', {}, h('b', {}, 'Document')), h('td', {}, h('b', {}, 'Selection'))) : null, rows.map(([k, a, b]) => h('tr', {}, h('td', {}, k), h('td', {}, a), sel ? h('td', {}, b) : null))),
    buttons: [{ label: 'Close', value: true, primary: true }],
  });
  ed.focus();
}
export async function propertiesDialog() {
  const ed = mainEd();
  if (!ed) return;
  const m = ed.doc.attrs.meta;
  const when = (iso) => { if (!iso) return 'not yet'; const d = new Date(iso); return Number.isNaN(d.getTime()) ? 'unknown' : d.toLocaleString(); };
  const warnings = app.doc.warnings || [];
  const v = await formDialog({
    title: 'Document details', wide: true,
    fields: [
      row({ name: 'title', label: 'Title', value: m.title || '' }, { name: 'author', label: 'Author', value: m.author || '' }),
      row({ name: 'subject', label: 'Subject', value: m.subject || '' }, { name: 'company', label: 'Organisation', value: m.company || '' }),
      { name: 'keywords', label: 'Keywords', value: m.keywords || '' },
      { name: 'description', label: 'Notes', type: 'textarea', value: m.description || '' },
      { type: 'info', text: `${app.doc.path ? `Saved at ${app.doc.path}. ` : 'Not saved to a file yet. '}Created ${when(m.created)}. Last saved ${when(m.modified)}.` },
      warnings.length ? { type: 'custom', el: h('div', { class: 'warnlist' }, h('b', {}, 'When this file was opened:'), h('ul', {}, warnings.map((w) => h('li', {}, w)))) } : null,
    ],
  });
  if (!v) return;
  ed.exec(C.setDocAttr('meta', (old) => ({ ...old, title: v.title.trim(), author: v.author.trim(), subject: v.subject.trim(), company: v.company.trim(), keywords: v.keywords.trim(), description: v.description.trim() })));
}
export async function goToDialog() {
  const ed = mainEd();
  if (!ed) return;
  const total = ed.layout.total;
  const v = await formDialog({ title: 'Go to page', fields: [{ name: 'page', label: `Page (1 to ${total})`, type: 'number', value: ed.layout.pageOfSelection().physical || 1, min: 1, max: total, step: 1 }], validate: (x) => (!(x.page >= 1 && x.page <= total) ? `Choose a page from 1 to ${total}.` : null) });
  if (!v) return;
  const sheet = ed.root.querySelector(`.sheet[data-page="${Math.round(v.page)}"]`);
  if (!sheet) return;
  sheet.scrollIntoView({ block: 'start' });
  const r = sheet.getBoundingClientRect();
  const sv = sheet.closest('.sec').sectionView;
  const z = ed.zoom;
  const hit = ed.view.posAtCoords({ left: r.left + (sv.geo.ml + 4) * z, top: r.top + (sv.geo.mt + sv.extra.top + 6) * z });
  if (hit) ed.goTo(hit.pos);
}

// ---- language, options, help -----------------------------------------------------------------------------------------
export const LANGUAGES = [['en-US', 'English (United States)'], ['en-GB', 'English (United Kingdom)'], ['en-AU', 'English (Australia)'], ['en-CA', 'English (Canada)'], ['en-IN', 'English (India)'], ['fr-FR', 'French'], ['de-DE', 'German'], ['es-ES', 'Spanish'], ['it-IT', 'Italian'], ['pt-PT', 'Portuguese (Portugal)'], ['pt-BR', 'Portuguese (Brazil)'], ['nl-NL', 'Dutch'], ['sv-SE', 'Swedish'], ['da-DK', 'Danish'], ['nb-NO', 'Norwegian'], ['fi-FI', 'Finnish'], ['pl-PL', 'Polish'], ['cs-CZ', 'Czech'], ['el-GR', 'Greek'], ['tr-TR', 'Turkish'], ['ru-RU', 'Russian'], ['uk-UA', 'Ukrainian'], ['hi-IN', 'Hindi'], ['ml-IN', 'Malayalam'], ['ta-IN', 'Tamil'], ['ar-SA', 'Arabic'], ['he-IL', 'Hebrew'], ['zh-CN', 'Chinese (Simplified)'], ['ja-JP', 'Japanese'], ['ko-KR', 'Korean']];
export async function languageDialog() {
  const ed = mainEd();
  if (!ed) return;
  const cur = ed.doc.attrs.settings.lang || 'en-US';
  const options = LANGUAGES.map(([value, label]) => ({ value, label }));
  if (!options.some((o) => o.value === cur)) options.unshift({ value: cur, label: cur });
  const v = await formDialog({
    title: 'Language of the document',
    fields: [{ name: 'lang', label: 'Check spelling in', type: 'select', value: cur, options }, check('spell', 'Underline words that look misspelt', app.settings.spell !== false),
      { type: 'info', text: isMac() ? 'On a Mac the spelling checker follows the languages chosen in System Settings.' : 'Spelling is checked in English, with American or British spelling to suit the language chosen. Words in other languages are not underlined: their word lists are not in the app, and the app fetches nothing from the internet.' }],
  });
  if (!v) return;
  ed.exec(C.patchSettings({ lang: v.lang }));
  saveSettings({ spell: !!v.spell });
  for (const d of app.docs) { d.ed.spell = !!v.spell; d.ed.view.setProps({}); }
  if (app.native && app.native.setSpellLanguage) app.native.setSpellLanguage(v.lang);
  refresh();
}
export async function optionsDialog() {
  const s = app.settings;
  const v = await formDialog({
    title: 'Options', wide: true,
    fields: [
      heading('You'),
      row({ name: 'author', label: 'Your name (on comments, tracked changes and new documents)', value: s.author || '' }, { name: 'initials', label: 'Initials', value: s.initials || '' }),
      heading('New documents'),
      row({ name: 'paper', label: 'Paper', type: 'select', value: s.paper, options: Object.entries(PAGE_SIZES).map(([id, x]) => ({ value: id, label: `${x.name} (${x.note})` })) },
        { name: 'units', label: 'Measure in', type: 'select', value: s.units, options: [{ value: 'cm', label: 'Centimetres' }, { value: 'in', label: 'Inches' }, { value: 'mm', label: 'Millimetres' }, { value: 'pt', label: 'Points' }] }),
      heading('As you type'),
      row(check('quotes', 'Curly quotes: “ ” and ’', s.auto.quotes), check('symbols', 'Dashes and symbols: -- becomes —, (c) becomes ©', s.auto.symbols)),
      row(check('lists', 'Start a list from “- ”, “1. ” or “[] ”', s.auto.lists), check('links', 'Turn web addresses into links', s.auto.links)),
      heading('Window'),
      { name: 'theme', label: 'Colours', type: 'select', value: s.theme, options: [{ value: 'system', label: 'Match the computer' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }] },
    ],
  });
  if (!v) return;
  Object.assign(s.auto, { quotes: !!v.quotes, symbols: !!v.symbols, lists: !!v.lists, links: !!v.links });
  saveSettings({ author: v.author.trim(), initials: v.initials.trim().slice(0, 4), paper: v.paper, units: v.units, theme: v.theme });
  applyWindowTheme();
  refresh();
}
export function applyWindowTheme() {
  const t = app.settings.theme;
  // The desktop window is told the theme too, so the system's own parts of it match what is shown.
  if (native && native.setTheme) native.setTheme(t).catch(() => {});
  const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
export async function shortcutsDialog() {
  const m = isMac() ? '⌘' : 'Ctrl+';
  const alt = isMac() ? '⌥' : 'Alt+';
  const rows = [
    ['Bold, italic, underline', `${m}B, ${m}I, ${m}U`], ['Bigger or smaller text', `${m}] and ${m}[`], ['Superscript, subscript', `${m}Shift+= and ${m}=`], ['Remove formatting', `${m}\\`],
    ['Align left, centre, right, justify', `${m}L, ${m}E, ${m}R, ${m}J`], ['Line spacing 1, 1.5, 2', `${m}1, ${m}5, ${m}2`], ['Heading 1, 2, 3', `${m}${alt}1, 2, 3`], ['Normal text', `${m}Shift+N`],
    ['Bulleted, numbered, check list', `${m}Shift+8, 7, 9`], ['Deeper or shallower in a list', 'Tab and Shift+Tab'], ['New line in the same paragraph', 'Shift+Enter'], ['Page break', `${m}Enter`],
    ['Link', `${m}K`], ['Comment', `${m}${alt}M`], ['Footnote', `${m}${alt}F`], ['Track changes on or off', `${m}Shift+E`],
    ['Find, replace', `${m}F, ${isMac() ? '⌘⇧H' : 'Ctrl+H'}`], ['Copy and paste formatting', `${m}Shift+C and ${m}Shift+V`], ['Change case', 'Shift+F3'], ['Save, open, new, print', `${m}S, ${m}O, ${m}N, ${m}P`],
    ['Undo, redo', `${m}Z, ${m}Y`], ['Zoom', `${m}wheel, ${m}${alt}= and ${m}${alt}−`], ['Go to a page', `${m}G`], ['Font, word count', `${m}D, ${m}Shift+G`], ['Focus (hide the tools)', isMac() ? '⌘⇧F' : 'F11'], ['Follow a link', `${m}click`], ['Leave a header, footer or note', 'Esc'],
  ];
  await dialog({ title: 'Keyboard shortcuts', wide: true, content: h('table', { class: 'kv keys' }, rows.map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, b)))), buttons: [{ label: 'Close', value: true, primary: true }] });
}
export async function aboutDialog() {
  await dialog({
    title: 'About InSys Writer',
    content: h('div', { class: 'about' }, h('img', { src: 'vendor/suite/icon.svg', alt: '', width: 64, height: 64 }),
      h('p', {}, h('b', {}, `InSys Writer ${app.version || ''}`)), h('p', {}, 'A word processor for the InSys suite. It opens and saves Word documents (.docx), and exports PDF, web pages, Markdown and plain text.'),
      h('p', {}, 'Built with ProseMirror and fflate. The included fonts are open-licence families; their licences are in the app’s fonts folder.')),
    buttons: [{ label: 'Close', value: true, primary: true }],
  });
}
/** The gallery of templates. Returns the id that was chosen, or null. */
export async function templateDialog() {
  let done = null;
  const cards = TEMPLATES.map((t) => h('button', { type: 'button', class: 'tplcard', dataset: { template: t.id }, onclick: () => done(t.id) }, h('span', { class: `tplthumb tpl-${t.id}` }, h('i'), h('i'), h('i'), h('i')), h('b', {}, t.name), h('small', {}, t.about)));
  return dialog({ title: 'New document', wide: true, content: h('div', { class: 'tplgrid' }, cards), buttons: [{ label: 'Cancel', value: null }], onOpen: (box, fin) => { done = fin; } });
}
export { confirmBox, fitImage, effectivePara, MARGIN_PRESETS, run };
