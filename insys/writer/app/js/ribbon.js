// The tool tabs: Home, Insert, Layout, References, Review and View, plus the tabs that
// appear only when they are useful (Table, Picture, Header and footer). Each tab is a row
// of tools; this file says what is in each row and keeps the buttons in step with the text
// the cursor is in.
import { app, run, target, mainEd, on, refresh, modKey } from './state.js';
import * as C from './editor/commands.js';
import { act, applyFont, setPaper, speaking } from './actions.js';
import * as D from './dialogs.js';
import * as docs from './docs.js';
import { h, showMenu, showPopover, closeMenu, menuOpenFor } from './ui.js';
import { icon } from './icons.js';
import { openFontPicker } from './fontpicker.js';
import { PAGE_SIZES, MARGIN_PRESETS, pageSizeName, THEMES } from './core/model.js';
import { listChanges } from './editor/track.js';

// ---- small builders ---------------------------------------------------------------------------
const btn = (id, ico, title, opts = {}) => ({ t: 'btn', id, icon: ico, title, run: () => act(id), ...opts });
const menu = (id, ico, title, items, opts = {}) => ({ t: 'menu', id, icon: ico, title, items, ...opts });
const sep = { t: 'sep' };
const key = (k) => ` (${modKey()}${k})`;

// ---- colours -------------------------------------------------------------------------------------
const BASE = ['#000000', '#FFFFFF', '#44546A', '#1F5FB4', '#C0392B', '#E67E22', '#F1C40F', '#27AE60', '#16A085', '#8E44AD'];
const mix = (hex, to, t) => `#${[1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - t) + to * t).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
const SHADES = [0.8, 0.6, 0.4].map((t) => BASE.map((c) => (c === '#FFFFFF' ? mix('#000000', 255, 1 - (1 - t) * 0.35) : mix(c === '#000000' ? '#7F7F7F' : c, 255, t))))
  .concat([0.25, 0.5].map((t) => BASE.map((c) => (c === '#FFFFFF' ? mix('#000000', 255, 0.5 - t * 0.4) : c === '#000000' ? mix('#7F7F7F', 0, t) : mix(c, 0, t)))));
const HILITE = ['#FFFF00', '#00FF00', '#00FFFF', '#FF00FF', '#FFC000', '#FF6B6B', '#C6E0B4', '#BDD7EE', '#F8CBAD', '#D9D9D9'];
function colorPanel(anchor, { title, noneLabel, pick, rows = [BASE, ...SHADES], current }) {
  const sw = (c) => h('button', { type: 'button', class: `sw${c === current ? ' on' : ''}`, title: c, style: { background: c }, dataset: { color: c }, onclick: () => { closeMenu(); pick(c); } });
  const custom = h('input', { type: 'color', value: current || '#1F5FB4', 'aria-label': 'Another colour' });
  custom.addEventListener('change', () => { closeMenu(); pick(custom.value.toUpperCase()); });
  const panel = h('div', { class: 'menu colormenu' }, h('div', { class: 'label' }, title),
    h('button', { type: 'button', class: 'nonebtn', dataset: { color: 'none' }, onclick: () => { closeMenu(); pick(null); } }, noneLabel),
    rows.map((r) => h('div', { class: 'swrow' }, r.map(sw))), h('label', { class: 'customrow' }, 'Another colour', custom));
  panel.addEventListener('mousedown', (e) => { if (e.target !== custom) e.preventDefault(); });
  showPopover(anchor, panel);
}
const last = { color: '#C0392B', highlight: '#FFFF00', shading: '#EEF4FC', cell: '#EEF4FC' };

// ---- the style list ---------------------------------------------------------------------------------
function stylePanel(anchor) {
  const ed = target();
  const main = mainEd();
  if (!ed || !main) return;
  const styles = main.doc.attrs.styles;
  const fmt = C.formatAt(ed.state);
  const want = ['Normal', 'NoSpacing', 'Title', 'Subtitle', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Quote', 'IntenseQuote', 'Caption', 'Code'];
  const paras = Object.values(styles).filter((s) => s.type === 'paragraph' && !s.hidden && !/^TOC|^Header$|^Footer$|Text$|^ListParagraph$/.test(s.id))
    .sort((a, b) => { const ia = want.indexOf(a.id), ib = want.indexOf(b.id); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.name.localeCompare(b.name); });
  const chars = Object.values(styles).filter((s) => s.type === 'character' && !s.hidden && !s.isDefault && s.id !== 'Hyperlink');
  const item = (s) => h('button', { type: 'button', class: `styleitem${s.id === fmt.style || s.id === fmt.charStyle ? ' on' : ''}`, dataset: { style: s.id }, onclick: () => { closeMenu(); run(C.applyStyle(s.id)); },
    oncontextmenu: (e) => { e.preventDefault(); closeMenu(); D.styleDialog(s.id); } },
  h('span', { class: `pmdoc ${main.scope.slice(1)} stylepreview` }, s.type === 'paragraph' ? h('p', { class: `s-${s.id}` }, s.name) : h('p', {}, h('span', { class: `cs-${s.id}` }, s.name))));
  const panel = h('div', { class: 'menu stylemenu' },
    h('div', { class: 'label' }, 'Paragraph styles'), h('div', { class: 'stylelist' }, paras.map(item)),
    h('div', { class: 'label' }, 'Styles for a few words'), h('div', { class: 'stylelist' }, chars.map(item)),
    h('hr'),
    h('button', { type: 'button', onclick: () => { closeMenu(); D.styleDialog(null, { pPr: {}, rPr: {} }); } }, 'New style…'),
    fmt.style && styles[fmt.style] ? h('button', { type: 'button', onclick: () => { closeMenu(); D.styleDialog(fmt.style); } }, `Change “${styles[fmt.style].name}”…`) : null,
    fmt.style && styles[fmt.style] ? h('button', { type: 'button', onclick: () => { closeMenu(); D.updateStyleFromSelection(fmt.style); } }, `Make “${styles[fmt.style].name}” look like this paragraph`) : null);
  showPopover(anchor, panel);
}

// ---- the table grid -----------------------------------------------------------------------------------
function tableGrid(anchor) {
  const label = h('div', { class: 'label' }, 'Insert a table');
  const grid = h('div', { class: 'tgrid' });
  const cells = [];
  const paint = (r, c) => { for (const x of cells) x.el.classList.toggle('on', x.r <= r && x.c <= c); label.textContent = r ? `${c} × ${r} table` : 'Insert a table'; };
  for (let r = 1; r <= 8; r++) for (let c = 1; c <= 10; c++) {
    const el = h('button', { type: 'button', 'aria-label': `${c} columns, ${r} rows`, dataset: { r, c }, onmouseenter: () => paint(r, c), onclick: () => { closeMenu(); run(C.insertTable(r, c)); } });
    cells.push({ el, r, c });
    grid.append(el);
  }
  grid.addEventListener('mouseleave', () => paint(0, 0));
  const panel = h('div', { class: 'menu tablemenu' }, label, grid, h('hr'), h('button', { type: 'button', onclick: () => { closeMenu(); act('table'); } }, 'Choose the size and look…'));
  panel.addEventListener('mousedown', (e) => e.preventDefault());
  showPopover(anchor, panel);
}

// ---- what is in each tab ----------------------------------------------------------------------------------
const LINE = [[1, 'Single'], [1.15, '1.15'], [1.5, '1.5'], [2, 'Double'], [2.5, '2.5'], [3, '3.0']];
const listMenu = (kind, presets) => (ctx) => [
  ...presets.map(([id, label]) => ({ label, fn: () => run(C.setListPreset(id)) })), '-',
  { label: 'Start numbering again here', disabled: ctx.fmt.list !== 'number', fn: () => act('restart-list') },
  { label: 'No list', disabled: !ctx.fmt.list, fn: () => run(C.toggleList(ctx.fmt.list || kind)) },
];
const LOCK_OK = new Set(['read-only', 'word-count', 'read-aloud', 'view-mode', 'show-comments', 'prev-change', 'next-change', 'spelling']);
const TABS = {
  home: () => [
    { t: 'el', id: 'style', make: () => h('button', { type: 'button', class: 'tb combo stylebtn', title: 'Style of the paragraph', onclick: (e) => stylePanel(e.currentTarget) }, h('span', { class: 'val' }, 'Normal'), h('span', { class: 'car' })),
      sync: (el, ctx) => { const st = ctx.styles[ctx.fmt.style]; el.querySelector('.val').textContent = st ? st.name : ctx.fmt.paras > 1 ? '(several)' : ctx.fmt.style || 'Normal'; } },
    { t: 'el', id: 'font', make: () => h('button', { type: 'button', class: 'tb combo fontbtn2', title: 'Font', onclick: (e) => openFontPicker(e.currentTarget, C.formatAt(target().state).rPr.font, (name) => applyFont(name), D.usedFonts(mainEd())) }, h('span', { class: 'val' }, 'Arial'), h('span', { class: 'car' })),
      sync: (el, ctx) => { el.querySelector('.val').textContent = ctx.fmt.rPr.font || 'Arial'; } },
    { t: 'el', id: 'size', make: () => {
      const input = h('input', { type: 'text', class: 'sizebox', inputmode: 'decimal', title: 'Size of the letters, in points', 'aria-label': 'Font size', spellcheck: false, autocomplete: 'off' });
      const apply = () => { const v = Number(input.value.replace(',', '.')); if (v >= 1 && v <= 400) run(C.setMark('size', { pt: Math.round(v * 2) / 2 })); else refresh(); };
      input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); apply(); } else if (e.key === 'Escape') { refresh(); target().focus(); } });
      input.addEventListener('focus', () => input.select());
      input.addEventListener('change', apply);
      const car = h('button', { type: 'button', class: 'tb mini', title: 'Sizes', 'aria-label': 'Font sizes', onclick: (e) => showMenu(e.currentTarget.parentElement, C.SIZES.map((s) => ({ label: String(s), fn: () => run(C.setMark('size', { pt: s })) }))) }, h('span', { class: 'car' }));
      return h('span', { class: 'sizewrap' }, input, car);
    }, sync: (el, ctx) => { const input = el.querySelector('input'); if (document.activeElement !== input) input.value = ctx.fmt.rPr.size ? String(ctx.fmt.rPr.size) : ''; } },
    btn('grow', 'grow', `Bigger${key(']')}`), btn('shrink', 'shrink', `Smaller${key('[')}`), sep,
    btn('bold', 'bold', `Bold${key('B')}`, { on: (c) => !!c.fmt.rPr.bold }), btn('italic', 'italic', `Italic${key('I')}`, { on: (c) => !!c.fmt.rPr.italic }),
    btn('underline', 'underline', `Underline${key('U')}`, { on: (c) => !!c.fmt.rPr.underline && c.fmt.rPr.underline !== 'none' }), btn('strike', 'strike', 'Strikethrough', { on: (c) => !!(c.fmt.rPr.strike || c.fmt.rPr.dstrike) }),
    menu('more-text', 'sup', 'Superscript, subscript and capitals', (ctx) => [
      { label: 'Superscript', hint: 'x²', checked: ctx.fmt.rPr.vert === 'sup', fn: () => act('sup') }, { label: 'Subscript', hint: 'x₂', checked: ctx.fmt.rPr.vert === 'sub', fn: () => act('sub') }, '-',
      { label: 'Small capitals', checked: !!ctx.fmt.rPr.smallCaps, fn: () => run(C.setMark('caps', ctx.fmt.rPr.smallCaps ? null : { small: true })) },
      { label: 'All capitals', checked: !!ctx.fmt.rPr.caps, fn: () => run(C.setMark('caps', ctx.fmt.rPr.caps ? null : { small: false })) },
      { label: 'Double strikethrough', checked: !!ctx.fmt.rPr.dstrike, fn: () => run(C.setMark('strike', ctx.fmt.rPr.dstrike ? null : { double: true })) }, '-',
      { label: 'Font…', hint: `${modKey()}D`, fn: () => act('font') },
    ], { on: (c) => !!(c.fmt.rPr.vert || c.fmt.rPr.caps || c.fmt.rPr.smallCaps) }),
    { t: 'split', id: 'color', icon: 'color', title: 'Text colour', bar: () => last.color, run: () => run(C.setMark('color', { c: last.color })),
      open: (a, ctx) => colorPanel(a, { title: 'Text colour', noneLabel: 'Automatic', current: ctx.fmt.rPr.color, pick: (c) => { if (c) last.color = c; run(C.setMark('color', c ? { c } : null)); refresh(); } }) },
    { t: 'split', id: 'highlight', icon: 'highlight', title: 'Highlight', bar: () => last.highlight, run: () => run(C.setMark('highlight', { c: last.highlight })),
      open: (a, ctx) => colorPanel(a, { title: 'Highlight', noneLabel: 'No highlight', rows: [HILITE], current: ctx.fmt.rPr.highlight, pick: (c) => { if (c) last.highlight = c; run(C.setMark('highlight', c ? { c } : null)); refresh(); } }) },
    menu('case', 'case', 'Change case', () => [['sentence', 'Sentence case.'], ['lower', 'lowercase'], ['upper', 'UPPERCASE'], ['title', 'Capitalise Each Word'], ['toggle', 'tOGGLE cASE']].map(([id, label]) => ({ label, fn: () => run(C.changeCase(id)) }))),
    btn('clear', 'clear', `Remove formatting${key('\\')}`), sep,
    { t: 'split', id: 'bullets', icon: 'bullets', title: 'Bulleted list', run: () => act('bullets'), on: (c) => c.fmt.list === 'bullet', open: (a, ctx) => showMenu(a, listMenu('bullet', [['bullet', '•  Round bullets'], ['dash', '–  Dashes'], ['arrow', '➤  Arrows']])(ctx)) },
    { t: 'split', id: 'numbers', icon: 'numbers', title: 'Numbered list', run: () => act('numbers'), on: (c) => c.fmt.list === 'number', open: (a, ctx) => showMenu(a, listMenu('number', [['number', '1.  2.  3.'], ['paren', '1)  2)  3)'], ['alpha', 'A.  B.  C.'], ['roman', 'I.  II.  III.'], ['outline', '1.  1.1  1.1.1  (outline)']])(ctx)) },
    btn('checklist', 'checklist', 'Check list', { on: (c) => c.fmt.list === 'check' }),
    btn('outdent', 'outdent', 'Less indent'), btn('indent', 'indent', 'More indent'), sep,
    btn('align-left', 'left', `Align left${key('L')}`, { on: (c) => c.fmt.align === 'left' }), btn('align-center', 'center', `Centre${key('E')}`, { on: (c) => c.fmt.align === 'center' }),
    btn('align-right', 'right', `Align right${key('R')}`, { on: (c) => c.fmt.align === 'right' }), btn('align-justify', 'justify', `Justify${key('J')}`, { on: (c) => c.fmt.align === 'justify' }),
    menu('spacing', 'spacing', 'Line and paragraph spacing', (ctx) => [
      ...LINE.map(([v, label]) => ({ label, checked: (ctx.fmt.pPr.lineRule || 'auto') === 'auto' && ctx.fmt.pPr.line === v, fn: () => run(C.setPara({ line: v, lineRule: 'auto' })) })), '-',
      { label: ctx.fmt.pPr.spaceBefore ? 'Remove space before the paragraph' : 'Add space before the paragraph', fn: () => run(C.setPara({ spaceBefore: ctx.fmt.pPr.spaceBefore ? 0 : 12 })) },
      { label: ctx.fmt.pPr.spaceAfter ? 'Remove space after the paragraph' : 'Add space after the paragraph', fn: () => run(C.setPara({ spaceAfter: ctx.fmt.pPr.spaceAfter ? 0 : 8 })) }, '-',
      { label: 'Paragraph…', fn: () => act('paragraph') }, { label: 'Tab stops…', fn: () => act('tabs') },
    ]),
    { t: 'split', id: 'shading', icon: 'shading', title: 'Colour behind the paragraph', bar: () => last.shading, run: () => run(C.setPara({ shading: last.shading })),
      open: (a, ctx) => colorPanel(a, { title: 'Colour behind the paragraph', noneLabel: 'No colour', current: ctx.fmt.pPr.shading, pick: (c) => { if (c) last.shading = c; run(C.setPara({ shading: c || undefined })); refresh(); } }) },
    menu('borders', 'borders', 'Borders', () => {
      const line = { style: 'single', width: 0.75, color: '#000000', space: 1 };
      const side = { ...line, space: 4 };
      return [
        { label: 'Line below', fn: () => run(C.setPara({ border: { bottom: line } })) }, { label: 'Line above', fn: () => run(C.setPara({ border: { top: line } })) },
        { label: 'Box', fn: () => run(C.setPara({ border: { top: line, bottom: line, left: side, right: side } })) }, { label: 'No border', fn: () => run(C.setPara({ border: undefined })) }, '-',
        { label: 'Borders and shading…', fn: () => act('borders') },
      ];
    }), sep,
    btn('painter', 'painter', 'Copy formatting: click, then select the text that should look the same', { on: () => !!app.painterArmed }),
  ],
  insert: () => [
    { t: 'el', id: 'table-grid', make: () => h('button', { type: 'button', class: 'tool', title: 'Table', dataset: { id: 'table-grid' }, onclick: (e) => tableGrid(e.currentTarget) }, h('span', { class: 'ico', innerHTML: icon('table') }), 'Table') },
    btn('insert-picture', 'image', 'Picture from a file', { label: 'Picture', big: true }), btn('link', 'link', `Link${key('K')}`, { label: 'Link', big: true, on: (c) => !!c.fmt.link }),
    btn('bookmark', 'bookmark', 'Bookmark: a named place that links can jump to', { label: 'Bookmark', big: true }), btn('comment', 'comment', 'Comment on the selected words', { label: 'Comment', big: true, can: (c) => !c.mini }), sep,
    btn('header', 'header', 'Header: the top of every page', { label: 'Header', big: true }), btn('footer', 'footer', 'Footer: the bottom of every page', { label: 'Footer', big: true }),
    menu('pagenum', 'pagenum', 'Page numbers', () => [
      { label: 'At the bottom of every page', fn: () => act('pagenum-bottom') }, { label: '“Page 1 of 9” at the bottom', fn: () => act('pagenum-xofy') }, { label: 'At the top of every page', fn: () => act('pagenum-top') }, '-',
      { label: 'This page’s number, at the cursor', fn: () => act('pagenum-here') }, { label: 'The number of pages, at the cursor', fn: () => act('pagecount-here') }, '-',
      { label: 'How page numbers look and where they start…', fn: () => act('page-setup') },
    ], { label: 'Page number', big: true }), sep,
    btn('date', 'date', 'Date and time', { label: 'Date', big: true }), btn('symbol', 'symbol', 'Symbols and special letters', { label: 'Symbol', big: true }),
    btn('rule', 'rule', 'Line across the page', { label: 'Line', big: true }), sep,
    btn('footnote', 'footnote', 'Footnote', { label: 'Footnote', big: true, can: (c) => !c.mini }),
    menu('break', 'pagebreak', 'Breaks', () => [
      { label: 'Page break', hint: `${modKey()}Enter`, fn: () => act('page-break') }, { label: 'Column break', fn: () => act('column-break') },
      { label: 'Section break (a new page that can have its own paper, margins, columns and headers)', fn: () => act('section-break') },
    ], { label: 'Break', big: true }),
    btn('toc', 'toc', 'A list of the headings with their page numbers', { label: 'Contents', big: true }), btn('caption', 'caption', 'Numbered caption for a picture or table', { label: 'Caption', big: true }),
  ],
  layout: () => [
    menu('margins', 'margins', 'Margins', (ctx) => [...Object.entries(MARGIN_PRESETS).map(([id, m]) => ({ label: `${m.name}`, hint: `${(m.left / 72).toFixed(2).replace(/\.?0+$/, '')}″ sides`, checked: ['top', 'bottom', 'left', 'right'].every((k) => Math.abs(ctx.sec.margins[k] - m[k]) < 0.5), fn: () => act(`margins-${id}`) })), '-', { label: 'Other margins…', fn: () => act('page-setup') }], { label: 'Margins', big: true }),
    menu('orientation', 'orientation', 'Which way up the page is', (ctx) => [{ label: 'Portrait (tall)', checked: ctx.sec.page.w <= ctx.sec.page.h, fn: () => act('portrait') }, { label: 'Landscape (wide)', checked: ctx.sec.page.w > ctx.sec.page.h, fn: () => act('landscape') }], { label: 'Orientation', big: true }),
    menu('paper', 'size', 'Paper size', (ctx) => [...Object.entries(PAGE_SIZES).map(([id, s]) => ({ label: s.name, hint: s.note, checked: pageSizeName(ctx.sec.page) === id, fn: () => setPaper(id) })), '-', { label: 'Other sizes…', fn: () => act('page-setup') }], { label: 'Size', big: true }),
    menu('columns', 'columns', 'Columns of text', (ctx) => [{ label: 'One', checked: (ctx.sec.cols.count || 1) === 1, fn: () => act('cols-1') }, { label: 'Two', checked: ctx.sec.cols.count === 2, fn: () => act('cols-2') }, { label: 'Three', checked: ctx.sec.cols.count === 3, fn: () => act('cols-3') }, '-', { label: 'More choices…', fn: () => act('page-setup') }], { label: 'Columns', big: true }),
    menu('break2', 'pagebreak', 'Breaks', () => [{ label: 'Page break', hint: `${modKey()}Enter`, fn: () => act('page-break') }, { label: 'Column break', fn: () => act('column-break') }, { label: 'Section break (new page)', fn: () => act('section-break') }], { label: 'Breaks', big: true }),
    btn('page-setup', 'settings', 'Paper, margins, columns and page numbers in one place', { label: 'Page setup', big: true }), sep,
    btn('paragraph', 'spacing', 'Indents, spacing and page breaks for the paragraph', { label: 'Paragraph', big: true }), btn('tabs', 'ruler', 'Tab stops', { label: 'Tab stops', big: true }),
    btn('hyphenate', 'rule', 'Break long words at the end of a line', { label: 'Hyphenate', big: true, on: (c) => !!c.settings.hyphenate }), sep,
    menu('theme', 'theme2', 'Fonts and colours for the whole document', (ctx) => Object.entries(THEMES).map(([id, t]) => ({ label: t.name, hint: t.body === t.head ? t.body : `${t.head} + ${t.body}`, checked: ctx.settings.theme === id, fn: () => D.setTheme(id) })), { label: 'Theme', big: true }),
    btn('watermark', 'watermark', 'Faint words behind every page', { label: 'Watermark', big: true }), btn('page-background', 'pagecolor', 'Page colour and a border round the page', { label: 'Page colour', big: true }),
  ],
  references: () => [
    btn('toc', 'toc', 'A list of the headings with their page numbers', { label: 'Contents', big: true }), btn('toc-update', 'replace', 'Bring the contents list up to date now', { label: 'Update', big: true }), sep,
    btn('footnote', 'footnote', 'Footnote', { label: 'Footnote', big: true, can: (c) => !c.mini }), btn('endnote', 'footnote', 'Endnote: a note listed at the end', { label: 'Endnote', big: true, can: (c) => !c.mini }), sep,
    btn('caption', 'caption', 'Numbered caption for a picture or table', { label: 'Caption', big: true }), btn('bookmark', 'bookmark', 'Bookmark', { label: 'Bookmark', big: true }), btn('link', 'link', 'Link to a web address or a place in the document', { label: 'Link', big: true }),
  ],
  review: () => [
    btn('spelling', 'spell', 'Underline words that look misspelt', { label: 'Spelling', big: true, on: () => app.settings.spell !== false }), btn('language', 'language', 'Language of the document', { label: 'Language', big: true }),
    btn('word-count', 'count', 'Words, characters and paragraphs', { label: 'Word count', big: true }), btn('read-aloud', 'speak', 'Read the text aloud from the cursor', { label: 'Read aloud', big: true, on: () => speaking() }), sep,
    btn('comment', 'comment', 'Comment on the selected words', { label: 'Comment', big: true, can: (c) => !c.mini }),
    btn('show-comments', 'marks', 'Show or hide the comment highlights', { label: 'Highlights', big: true, on: (c) => c.view.comments !== false }), sep,
    btn('track', 'track', `Track changes${key('Shift+E')}`, { label: 'Track changes', big: true, on: (c) => !!c.settings.track }),
    menu('view-mode', 'doc', 'How tracked changes are shown', (ctx) => [{ label: 'All changes marked', checked: ctx.view.mode === 'markup', fn: () => act('view-markup') }, { label: 'As it will be (changes applied)', checked: ctx.view.mode === 'final', fn: () => act('view-final') }, { label: 'As it was (before the changes)', checked: ctx.view.mode === 'original', fn: () => act('view-original') }], { label: 'Show', big: true }),
    { t: 'split', id: 'accept', icon: 'accept', title: 'Accept this change', label: 'Accept', big: true, run: () => act('accept'), can: (c) => c.changes > 0, open: (a) => showMenu(a, [{ label: 'Accept this change', fn: () => act('accept') }, { label: 'Accept all changes', fn: () => act('accept-all') }]) },
    { t: 'split', id: 'reject', icon: 'reject', title: 'Reject this change', label: 'Reject', big: true, run: () => act('reject'), can: (c) => c.changes > 0, open: (a) => showMenu(a, [{ label: 'Reject this change', fn: () => act('reject') }, { label: 'Reject all changes', fn: () => act('reject-all') }]) },
    btn('prev-change', 'prev', 'Previous change', { label: 'Previous', big: true, can: (c) => c.changes > 0 }), btn('next-change', 'next', 'Next change', { label: 'Next', big: true, can: (c) => c.changes > 0 }), sep,
    btn('read-only', 'doc', 'Lock the document so it cannot be changed by accident', { label: 'Lock', big: true, on: (c) => !!c.main.readOnly }),
  ],
  view: () => [
    btn('view-pages', 'pagesview', 'Pages, as they will print', { label: 'Pages', big: true, on: (c) => c.view.paged }), btn('view-web', 'webview', 'One long page, as on the web', { label: 'Web layout', big: true, on: (c) => !c.view.paged }),
    btn('focus', 'focus', 'Hide the tools and just write (Esc to come back)', { label: 'Focus', big: true, on: (c) => !!c.view.focus }), sep,
    btn('toggle-sidebar', 'sidebar', 'Show or hide the side panel', { label: 'Side panel', big: true, on: () => !!app.settings.side }),
    btn('marks', 'marks', 'Show paragraph marks, tabs and hidden text', { label: 'Marks', big: true, on: (c) => !!c.view.marks }), sep,
    btn('zoom-out', 'minus', 'Zoom out', { label: 'Smaller', big: true }), btn('zoom-100', 'zoom', 'Actual size', { label: '100%', big: true }), btn('zoom-in', 'plus', 'Zoom in', { label: 'Bigger', big: true }),
    btn('zoom-fit', 'pagesview', 'Make the page as wide as the window', { label: 'Fit width', big: true }), sep,
    menu('wtheme', 'theme', 'Light or dark window', () => [{ label: 'Match the computer', checked: app.settings.theme === 'system', fn: () => act('theme-system') }, { label: 'Light', checked: app.settings.theme === 'light', fn: () => act('theme-light') }, { label: 'Dark', checked: app.settings.theme === 'dark', fn: () => act('theme-dark') }], { label: 'Colours', big: true }),
    btn('goto', 'next', 'Go to a page', { label: 'Go to page', big: true }),
  ],
  table: () => [
    btn('row-above', 'rowabove', 'Add a row above', { label: 'Row above', big: true }), btn('row-below', 'rowbelow', 'Add a row below', { label: 'Row below', big: true }),
    btn('col-left', 'colleft', 'Add a column to the left', { label: 'Column left', big: true }), btn('col-right', 'colright', 'Add a column to the right', { label: 'Column right', big: true }),
    menu('delete', 'trash', 'Delete', () => [{ label: 'Delete this row', fn: () => act('delete-row') }, { label: 'Delete this column', fn: () => act('delete-col') }, { label: 'Delete the table', fn: () => act('delete-table') }], { label: 'Delete', big: true }), sep,
    btn('merge-cells', 'merge', 'Join the selected cells into one', { label: 'Join cells', big: true }), btn('split-cell', 'split', 'Split a joined cell again', { label: 'Split cell', big: true }),
    btn('distribute-cols', 'columns', 'Make all columns the same width', { label: 'Even widths', big: true }), sep,
    menu('table-style', 'gallery', 'How the table looks', (ctx) => Object.values(ctx.styles).filter((s) => s.type === 'table' && !s.hidden).map((s) => ({ label: s.name, checked: ctx.fmt.table && ctx.fmt.table.attrs.style === s.id, fn: () => run(C.setTable({ style: s.id })) })), { label: 'Look', big: true }),
    btn('heading-row', 'header', 'Make the first row stand out', { label: 'Heading row', big: true, on: (c) => !!(c.fmt.table && c.fmt.table.attrs.look && c.fmt.table.attrs.look.firstRow) }),
    { t: 'split', id: 'cell-fill', icon: 'shading', title: 'Fill colour of the cells', label: 'Fill', big: true, bar: () => last.cell, run: () => run(C.setCells({ bg: last.cell })),
      open: (a) => colorPanel(a, { title: 'Fill colour', noneLabel: 'No fill', pick: (c) => { if (c) last.cell = c; run(C.setCells({ bg: c })); refresh(); } }) },
    menu('cell-align', 'center', 'Where text sits in the cell', () => [{ label: 'Top', fn: () => run(C.setCells({ valign: 'top' })) }, { label: 'Middle', fn: () => run(C.setCells({ valign: 'middle' })) }, { label: 'Bottom', fn: () => run(C.setCells({ valign: 'bottom' })) }], { label: 'Cell align', big: true }), sep,
    btn('caption', 'caption', 'Numbered caption', { label: 'Caption', big: true }), btn('table-props', 'settings', 'Everything about the table', { label: 'Table…', big: true }),
  ],
  picture: () => [
    btn('wrap-inline', 'justify', 'The picture sits in the line of text', { label: 'In line', big: true, on: (c) => c.fmt.image && (c.fmt.image.attrs.wrap || 'inline') === 'inline' }),
    btn('wrap-left', 'left', 'Picture on the left, text flows beside it', { label: 'Left', big: true, on: (c) => c.fmt.image && c.fmt.image.attrs.wrap === 'left' }),
    btn('wrap-right', 'right', 'Picture on the right, text flows beside it', { label: 'Right', big: true, on: (c) => c.fmt.image && c.fmt.image.attrs.wrap === 'right' }), sep,
    btn('picture-fit', 'pagesview', 'Make the picture as wide as the text', { label: 'Full width', big: true }), btn('caption', 'caption', 'Numbered caption', { label: 'Caption', big: true }),
    btn('picture-props', 'settings', 'Size, outline and description', { label: 'Picture…', big: true }),
  ],
  hf: () => {
    const field = (id, kind, ico, label, title) => ({ t: 'btn', id, icon: ico, title, label, big: true, run: () => run(C.insertField({ kind, text: '' })) });
    // the header being written stays open: it becomes the first page's own, or the even pages' own
    const flip = (patch, doc) => {
      const ed = mainEd();
      const where = app.session && app.session.hf ? { ...app.session.hf } : null;
      docs.closeSession();
      if (doc) ed.exec(C.patchSettings(patch), false); else ed.exec(C.setSection(patch, false, where ? where.sec : null), false);
      if (where) docs.reopenHF(where);
    };
    return [
      field('hf-page', 'page', 'pagenum', 'Page number', 'The number of the page'), field('hf-pages', 'numpages', 'count', 'Page count', 'How many pages the document has'),
      { t: 'btn', id: 'hf-date', icon: 'date', title: 'Today’s date, kept up to date', label: 'Date', big: true, run: () => run(C.insertField({ kind: 'date', fmt: 'd MMMM yyyy', text: '' })) },
      field('hf-title', 'title', 'doc', 'Title', 'The document’s title (File, Document details)'), field('hf-author', 'author', 'comment', 'Author', 'The author’s name'), field('hf-file', 'filename', 'save', 'File name', 'The name of the file'),
      btn('insert-picture', 'image', 'Picture, such as a logo', { label: 'Picture', big: true }), sep,
      { t: 'btn', id: 'hf-first', icon: 'doc', title: 'Give the first page its own header and footer', label: 'First page differs', big: true, on: (c) => !!c.sec.titlePage, run: () => flip((a) => ({ titlePage: !a.titlePage })) },
      { t: 'btn', id: 'hf-even', icon: 'columns', title: 'Give odd and even pages their own headers and footers', label: 'Odd and even differ', big: true, on: (c) => !!c.settings.evenOdd, run: () => flip({ evenOdd: !mainEd().doc.attrs.settings.evenOdd }, true) }, sep,
      { t: 'btn', id: 'hf-close', icon: 'close', title: 'Go back to the text (Esc)', label: 'Close', big: true, run: () => docs.closeSession() },
    ];
  },
};
const TAB_NAMES = [['home', 'Home'], ['insert', 'Insert'], ['layout', 'Layout'], ['references', 'References'], ['review', 'Review'], ['view', 'View'], ['table', 'Table'], ['picture', 'Picture'], ['hf', 'Header and footer']];
const CONTEXT = { table: (c) => !!c.fmt.table, picture: (c) => !!c.fmt.image, hf: () => !!(app.session && !app.session.closed && app.session.kind === 'hf') };

// ---- drawing ----------------------------------------------------------------------------------------------
let strip, tabsEl, synced = [];
let backTab = 'home';   // the tab to return to when a tab that came with the selection goes away
function context() {
  const ed = target(), main = mainEd();
  if (!ed || !main) return null;
  const fmt = C.formatAt(ed.state);
  const a = main.doc.attrs;
  return { ed, main, mini: ed.mini, fmt, styles: a.styles, settings: a.settings, sec: C.currentSection(main.state).node.attrs, view: app.doc.view, changes: a.settings.track || app.tab === 'review' ? listChanges(main.doc).length : 0 };
}
function make(item) {
  if (item.t === 'sep') return h('span', { class: 'sep' });
  if (item.t === 'el') { const el = item.make(); el.dataset.id = item.id; if (item.sync) synced.push((ctx) => item.sync(el, ctx)); return el; }
  const cls = item.big ? 'tool' : 'tb';
  const face = (el) => { el.insertAdjacentHTML('afterbegin', icon(item.icon)); if (item.label) el.append(h('span', {}, item.label)); if (item.t === 'menu' && !item.big) el.append(h('span', { class: 'car' })); };
  if (item.t === 'split') {
    const main = h('button', { type: 'button', class: `${cls} splitmain`, title: item.title, 'aria-label': item.title, dataset: { id: item.id }, onclick: () => item.run() });
    face(main);
    const bar = item.bar ? h('i', { class: 'bar' }) : null;
    if (bar) main.append(bar);
    const car = h('button', { type: 'button', class: 'tb mini splitcar', title: `${item.title}: more`, 'aria-label': `${item.title}: more choices`, dataset: { id: `${item.id}-more` }, onclick: (e) => { const wrapEl = e.currentTarget.parentElement; if (menuOpenFor(wrapEl)) { closeMenu(); return; } const ctx = context(); if (ctx) item.open(wrapEl, ctx); } }, h('span', { class: 'car' }));
    const wrap = h('span', { class: `split${item.big ? ' big' : ''}` }, main, car);
    synced.push((ctx) => { if (bar) bar.style.background = item.bar(); main.classList.toggle('on', !!(item.on && item.on(ctx))); const ok = !item.can || item.can(ctx); main.disabled = !ok; car.disabled = !ok; });
    return wrap;
  }
  const el = h('button', { type: 'button', class: cls, title: item.title, 'aria-label': item.label || item.title, dataset: { id: item.id },
    onclick: (e) => {
      if (item.t === 'menu') { const a = e.currentTarget; if (menuOpenFor(a)) { closeMenu(); return; } const ctx = context(); if (ctx) showMenu(a, item.items(ctx)); } else item.run();
    } });
  face(el);
  synced.push((ctx) => {
    if (item.on) { const on = !!item.on(ctx); el.classList.toggle('on', on); el.classList.toggle('active', on && cls === 'tool'); el.setAttribute('aria-pressed', String(on)); }
    if (item.can) el.disabled = !item.can(ctx);
  });
  return el;
}
function drawStrip() {
  synced = [];
  strip.replaceChildren(...TABS[app.tab]().map(make));
  strip.dataset.tab = app.tab;
  strip.scrollLeft = 0;
  overflow();
}
/** On a narrow window the row of tools scrolls sideways; arrows at its ends say so. */
function overflow() {
  const left = document.getElementById('ribL'), right = document.getElementById('ribR');
  left.hidden = strip.scrollLeft < 3;
  right.hidden = strip.scrollLeft + strip.clientWidth > strip.scrollWidth - 3;
}
function sync() {
  const has = !!app.doc;
  document.getElementById('ribbon').classList.toggle('off', !has);
  const ctx = has ? context() : null;
  // tabs that come and go with what is selected
  let autoTab = null;
  for (const [id] of TAB_NAMES) {
    const b = tabsEl.querySelector(`[data-tab="${id}"]`);
    if (CONTEXT[id]) {
      const show = !!ctx && CONTEXT[id](ctx);
      if (show && b.hidden) autoTab = id;       // it has just appeared: show its tools
      if (!show && app.tab === id) autoTab = autoTab || backTab || 'home'; // it has gone: back to where the user was
      b.hidden = !show;
    }
  }
  if (autoTab && autoTab !== app.tab && (autoTab === 'hf' || !CONTEXT[autoTab] || app.tab === 'home' || CONTEXT[app.tab])) {
    if (!CONTEXT[app.tab]) backTab = app.tab;
    app.tab = autoTab;
    drawStrip();
  }
  if (!CONTEXT[app.tab]) backTab = app.tab;
  for (const b of tabsEl.children) { const on = b.dataset.tab === app.tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); }
  if (strip.dataset.tab !== app.tab) drawStrip();
  for (const el of strip.querySelectorAll('button, input')) if (!has) el.disabled = true;
  if (!ctx) return;
  for (const el of strip.querySelectorAll('button, input')) el.disabled = false;
  for (const fn of synced) { try { fn(ctx); } catch (err) { console.error(err); } }
  const locked = !!ctx.main.readOnly;
  // a locked document: only the tools that look, count, read and move stay
  if (locked && app.tab !== 'view') for (const el of strip.querySelectorAll('button, input')) { const holder = el.closest('[data-id]'); if (!holder || !LOCK_OK.has(holder.dataset.id.replace(/-more$/, ''))) el.disabled = true; }
  const undoB = document.getElementById('btnUndo'), redoB = document.getElementById('btnRedo');
  undoB.disabled = locked || !ctx.ed.canUndo(); redoB.disabled = locked || !ctx.ed.canRedo();
  document.getElementById('btnSave').disabled = false;
}

export function initRibbon() {
  strip = document.getElementById('ribbon');
  tabsEl = document.getElementById('rtabs');
  tabsEl.replaceChildren(...TAB_NAMES.map(([id, name]) => h('button', { type: 'button', class: `rtab${CONTEXT[id] ? ' ctx' : ''}`, role: 'tab', hidden: !!CONTEXT[id], dataset: { tab: id }, onclick: () => { app.tab = id; drawStrip(); sync(); } }, name)));
  // a click on a tool must not take the typing cursor out of the document
  for (const el of [strip, document.getElementById('mainbar')]) el.addEventListener('mousedown', (e) => { if (!/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) e.preventDefault(); });
  strip.addEventListener('scroll', overflow, { passive: true });
  strip.addEventListener('wheel', (e) => { if (strip.scrollWidth > strip.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { strip.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
  window.addEventListener('resize', overflow);
  document.getElementById('ribL').onclick = () => strip.scrollBy({ left: -strip.clientWidth * 0.6, behavior: 'smooth' });
  document.getElementById('ribR').onclick = () => strip.scrollBy({ left: strip.clientWidth * 0.6, behavior: 'smooth' });
  drawStrip();
  on('refresh', sync);
  on('side', () => requestAnimationFrame(overflow));
  on('doc', sync);
  sync();
}
export function fileMenu(anchor) {
  const has = !!app.doc;
  const m = modKey();
  showMenu(anchor, [
    { label: 'New document', hint: `${m}N`, fn: () => act('new') }, { label: 'New from a template…', fn: () => act('new-template') }, { label: 'Open…', hint: `${m}O`, fn: () => act('open') }, '-',
    { label: 'Save', hint: `${m}S`, disabled: !has, fn: () => act('save') }, { label: 'Save as…', hint: `${m}Shift+S`, disabled: !has, fn: () => act('save-as') }, { label: 'Save as a template…', disabled: !has, fn: () => act('save-template') }, '-',
    { heading: 'Export' },
    { label: 'PDF…', disabled: !has, fn: () => act('export-pdf') }, { label: 'PDF of a range of pages…', disabled: !has, fn: () => act('export-pdf-pages') }, { label: 'Web page (.html)…', disabled: !has, fn: () => act('export-html') }, { label: 'Markdown (.md)…', disabled: !has, fn: () => act('export-md') }, { label: 'Plain text (.txt)…', disabled: !has, fn: () => act('export-txt') }, '-',
    { label: 'Print…', hint: `${m}P`, disabled: !has, fn: () => act('print') }, { label: 'Document details…', disabled: !has, fn: () => act('properties') }, '-',
    { label: 'Options…', fn: () => act('options') }, { label: 'Keyboard shortcuts', fn: () => act('shortcuts') }, { label: 'About InSys Writer', fn: () => act('about') }, '-',
    { label: 'Close this document', hint: `${m}W`, disabled: !has, fn: () => act('close-doc') },
  ]);
}
