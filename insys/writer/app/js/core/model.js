// The document model: what a document is made of, the styles and lists a new one
// starts with, and the rules for working out what a paragraph finally looks like.
//
// A document is plain JSON in the shape ProseMirror uses:
//   doc      attrs: styles, defaults, numbering, settings, meta, comments
//     section  attrs: page (size, margins, columns), headers, footers, page numbers
//       paragraph  attrs: style (a style id), pPr (direct formatting), track
//       table > table_row > table_cell > paragraph ...
//       page_break, hr, toc
//   inline: text (with marks), hard_break, tab, image, field, note, bookmark
// Lengths are in points (1/72 inch) unless a name says otherwise.
// Nothing in this file needs a screen, so the Word reader and writer and the tests share it.

export const PT_PER_IN = 72;
export const PX_PER_PT = 96 / 72;
export const ptToPx = (pt) => pt * PX_PER_PT;
export const pxToPt = (px) => px / PX_PER_PT;
export const round2 = (n) => Math.round(n * 100) / 100;

export const PAGE_SIZES = {
  A4: { name: 'A4', w: 595.3, h: 841.9, note: '210 × 297 mm' },
  Letter: { name: 'Letter', w: 612, h: 792, note: '8.5 × 11 in' },
  Legal: { name: 'Legal', w: 612, h: 1008, note: '8.5 × 14 in' },
  A3: { name: 'A3', w: 841.9, h: 1190.55, note: '297 × 420 mm' },
  A5: { name: 'A5', w: 419.55, h: 595.3, note: '148 × 210 mm' },
  B5: { name: 'B5', w: 498.9, h: 708.65, note: '176 × 250 mm' },
  Executive: { name: 'Executive', w: 522, h: 756, note: '7.25 × 10.5 in' },
  Tabloid: { name: 'Tabloid', w: 792, h: 1224, note: '11 × 17 in' },
};
export const MARGIN_PRESETS = {
  normal: { name: 'Normal', top: 72, bottom: 72, left: 72, right: 72 },
  narrow: { name: 'Narrow', top: 36, bottom: 36, left: 36, right: 36 },
  moderate: { name: 'Moderate', top: 72, bottom: 72, left: 54, right: 54 },
  wide: { name: 'Wide', top: 72, bottom: 72, left: 144, right: 144 },
};
/** The name of the paper size a page has (either way up), or null for a custom size. */
export function pageSizeName(page) {
  const [a, b] = page.w <= page.h ? [page.w, page.h] : [page.h, page.w];
  for (const [id, s] of Object.entries(PAGE_SIZES)) if (Math.abs(s.w - a) < 1.5 && Math.abs(s.h - b) < 1.5) return id;
  return null;
}

export function defaultSection(paper = 'A4') {
  const s = PAGE_SIZES[paper] || PAGE_SIZES.A4;
  return {
    page: { w: s.w, h: s.h },
    margins: { top: 72, right: 72, bottom: 72, left: 72, header: 36, footer: 36, gutter: 0 },
    cols: { count: 1, gap: 36, sep: false },
    titlePage: false,
    headers: { default: null, first: null, even: null },
    footers: { default: null, first: null, even: null },
    pageNum: { fmt: 'decimal', start: null },
    breakType: 'nextPage',
    vAlign: 'top',
  };
}

/** Which special parts of a table take their look from its style. */
export const TABLE_LOOK = { firstRow: true, lastRow: false, firstCol: false, lastCol: false, bandRow: true, bandCol: false };

// ---- colours --------------------------------------------------------------------
export const ACCENT = '#1F5FB4';
/** The named highlight colours Word files use, and the app's highlighter palette. */
export const HIGHLIGHTS = {
  yellow: '#FFFF00', green: '#00FF00', cyan: '#00FFFF', magenta: '#FF00FF', blue: '#0000FF', red: '#FF0000',
  darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000',
  darkYellow: '#808000', darkGray: '#808080', lightGray: '#C0C0C0', black: '#000000', white: '#FFFFFF',
};
export function highlightName(hex) {
  const want = normColor(hex);
  if (!want) return null;
  let best = null, bestD = Infinity;
  const rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const [r, g, b] = rgb(want);
  for (const [name, h] of Object.entries(HIGHLIGHTS)) {
    const [r2, g2, b2] = rgb(h);
    const d = (r - r2) ** 2 + (g - g2) ** 2 + (b - b2) ** 2;
    if (d < bestD) { bestD = d; best = name; }
  }
  return best;
}
/** '#RRGGBB' in capitals from 'rrggbb', '#rgb' and the like; null for anything else ('auto', ''). */
export function normColor(c) {
  if (typeof c !== 'string') return null;
  let h = c.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(h)) h = h.split('').map((ch) => ch + ch).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return `#${h.toUpperCase()}`;
}

// ---- styles ---------------------------------------------------------------------
const HEAD_SIZES = [20, 16, 14, 12, 11, 11, 11, 11, 11];
function headingStyle(i) {
  const n = i + 1;
  return {
    id: `Heading${n}`, name: `Heading ${n}`, type: 'paragraph', basedOn: 'Normal', next: 'Normal',
    pPr: { keepNext: true, keepLines: true, spaceBefore: n === 1 ? 18 : n === 2 ? 14 : 10, spaceAfter: n <= 2 ? 6 : 4, outlineLevel: i },
    rPr: { size: HEAD_SIZES[i], bold: n <= 4 || undefined, italic: n >= 5 && n % 2 === 1 ? true : undefined, color: n <= 2 ? ACCENT : n <= 4 ? '#2B3A4E' : '#52514E' },
  };
}
const clean = (o) => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };

/** The styles a new document starts with. Ids are the ones Word uses for its own built-in styles. */
export function defaultStyles() {
  const list = [
    { id: 'Normal', name: 'Normal', type: 'paragraph', isDefault: true, pPr: {}, rPr: {} },
    { id: 'NoSpacing', name: 'No Spacing', type: 'paragraph', basedOn: 'Normal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto' }, rPr: {} },
    ...Array.from({ length: 6 }, (_, i) => headingStyle(i)),
    { id: 'Title', name: 'Title', type: 'paragraph', basedOn: 'Normal', next: 'Normal', pPr: { spaceAfter: 4, line: 1, lineRule: 'auto', keepNext: true }, rPr: { size: 28, bold: true, color: '#14161A', spacing: -0.4 } },
    { id: 'Subtitle', name: 'Subtitle', type: 'paragraph', basedOn: 'Normal', next: 'Normal', pPr: { spaceAfter: 14 }, rPr: { size: 14, color: '#5C6370' } },
    { id: 'Quote', name: 'Quote', type: 'paragraph', basedOn: 'Normal', next: 'Normal', pPr: { indentLeft: 28, indentRight: 28, spaceBefore: 8, spaceAfter: 10 }, rPr: { italic: true, color: '#404652' } },
    { id: 'IntenseQuote', name: 'Intense Quote', type: 'paragraph', basedOn: 'Normal', next: 'Normal', pPr: { indentLeft: 14, indentRight: 28, spaceBefore: 12, spaceAfter: 12, border: { left: { style: 'single', width: 2.25, color: ACCENT, space: 10 } } }, rPr: { italic: true, color: ACCENT } },
    { id: 'ListParagraph', name: 'List Paragraph', type: 'paragraph', basedOn: 'Normal', pPr: { indentLeft: 36, contextualSpacing: true }, rPr: {} },
    { id: 'Caption', name: 'Caption', type: 'paragraph', basedOn: 'Normal', next: 'Normal', pPr: { spaceAfter: 10, line: 1, lineRule: 'auto' }, rPr: { size: 9, italic: true, color: '#52514E' } },
    { id: 'Code', name: 'Code', type: 'paragraph', basedOn: 'Normal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto', shading: '#F2F3F5', contextualSpacing: true }, rPr: { font: 'Courier New', size: 10 } },
    { id: 'Header', name: 'Header', type: 'paragraph', basedOn: 'Normal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto', tabs: [{ pos: 234, align: 'center' }, { pos: 468, align: 'right' }] }, rPr: {} },
    { id: 'Footer', name: 'Footer', type: 'paragraph', basedOn: 'Normal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto', tabs: [{ pos: 234, align: 'center' }, { pos: 468, align: 'right' }] }, rPr: {} },
    { id: 'FootnoteText', name: 'Footnote Text', type: 'paragraph', basedOn: 'Normal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto' }, rPr: { size: 10 } },
    { id: 'EndnoteText', name: 'Endnote Text', type: 'paragraph', basedOn: 'Normal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto' }, rPr: { size: 10 } },
    { id: 'TOCHeading', name: 'TOC Heading', type: 'paragraph', basedOn: 'Heading1', next: 'Normal', pPr: { outlineLevel: 9 }, rPr: {} },
    { id: 'TOC1', name: 'TOC 1', type: 'paragraph', basedOn: 'Normal', next: 'Normal', pPr: { spaceAfter: 5 }, rPr: {} },
    { id: 'TOC2', name: 'TOC 2', type: 'paragraph', basedOn: 'Normal', next: 'Normal', pPr: { spaceAfter: 5, indentLeft: 11 }, rPr: {} },
    { id: 'TOC3', name: 'TOC 3', type: 'paragraph', basedOn: 'Normal', next: 'Normal', pPr: { spaceAfter: 5, indentLeft: 22 }, rPr: {} },
    { id: 'TOC4', name: 'TOC 4', type: 'paragraph', basedOn: 'Normal', next: 'Normal', pPr: { spaceAfter: 5, indentLeft: 33 }, rPr: {} },
    // character styles
    { id: 'DefaultParagraphFont', name: 'Default Paragraph Font', type: 'character', isDefault: true, hidden: true, rPr: {} },
    { id: 'Strong', name: 'Strong', type: 'character', rPr: { bold: true } },
    { id: 'Emphasis', name: 'Emphasis', type: 'character', rPr: { italic: true } },
    { id: 'IntenseEmphasis', name: 'Intense Emphasis', type: 'character', rPr: { italic: true, color: ACCENT } },
    { id: 'Hyperlink', name: 'Hyperlink', type: 'character', rPr: { color: '#1A5FB4', underline: 'single' } },
    { id: 'CodeChar', name: 'Code Text', type: 'character', rPr: { font: 'Courier New', shade: '#F2F3F5' } },
    { id: 'FootnoteReference', name: 'Footnote Reference', type: 'character', hidden: true, rPr: { vert: 'sup' } },
    { id: 'EndnoteReference', name: 'Endnote Reference', type: 'character', hidden: true, rPr: { vert: 'sup' } },
    // table styles
    { id: 'TableNormal', name: 'Normal Table', type: 'table', isDefault: true, hidden: true, tbl: { cellPad: { top: 0, left: 5.4, bottom: 0, right: 5.4 } } },
    { id: 'TableGrid', name: 'Grid', type: 'table', basedOn: 'TableNormal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto' }, tbl: { borders: gridBorders('#000000', 0.5) } },
    { id: 'TableLines', name: 'Lines', type: 'table', basedOn: 'TableNormal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto' },
      tbl: { borders: { top: bdr('#8A8F98', 1), bottom: bdr('#8A8F98', 1), insideH: bdr('#D5D8DD', 0.5) }, firstRow: { bold: true, borders: { bottom: bdr('#8A8F98', 1) } } } },
    { id: 'TableAccent', name: 'Accent', type: 'table', basedOn: 'TableNormal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto' },
      tbl: { borders: gridBorders('#BCD0EA', 0.5), firstRow: { bold: true, color: '#FFFFFF', shading: ACCENT }, bandRow: { shading: '#EEF4FC' } } },
    { id: 'TableStriped', name: 'Striped', type: 'table', basedOn: 'TableNormal', pPr: { spaceAfter: 0, line: 1, lineRule: 'auto' },
      tbl: { borders: { top: bdr('#C3C2B7', 0.5), bottom: bdr('#C3C2B7', 0.5) }, firstRow: { bold: true, borders: { bottom: bdr('#52514E', 1) } }, bandRow: { shading: '#F4F4F1' } } },
  ];
  const out = {};
  for (const s of list) { clean(s.rPr || {}); out[s.id] = s; }
  return out;
}
function bdr(color, width, style = 'single') { return { style, width, color }; }
function gridBorders(color, width) {
  const b = bdr(color, width);
  return { top: b, left: b, bottom: b, right: b, insideH: b, insideV: b };
}
export const defaultDefaults = () => ({ rPr: { font: 'Arial', size: 11 }, pPr: { spaceAfter: 8, line: 1.15, lineRule: 'auto' } });

/** Document themes: a pair of fonts and an accent colour, applied to the built-in styles. */
export const THEMES = {
  insys: { name: 'InSys', body: 'Arial', head: 'Arial', accent: ACCENT, ink: '#2B3A4E' },
  classic: { name: 'Classic', body: 'Times New Roman', head: 'Times New Roman', accent: '#1A1A1A', ink: '#1A1A1A' },
  modern: { name: 'Modern', body: 'Calibri', head: 'Calibri', accent: '#2E74B5', ink: '#1F4D78' },
  editorial: { name: 'Editorial', body: 'Georgia', head: 'Playfair Display', accent: '#8C2F39', ink: '#3B2A2D' },
  studio: { name: 'Studio', body: 'Inter', head: 'Montserrat', accent: '#0B7A82', ink: '#17383B' },
  manuscript: { name: 'Manuscript', body: 'EB Garamond', head: 'EB Garamond', accent: '#5A4A2F', ink: '#3A3122' },
  report: { name: 'Report', body: 'Lato', head: 'Merriweather', accent: '#B4531A', ink: '#44372F' },
};
/** A copy of `styles` and `defaults` with a theme's fonts and colours put on the built-in styles. */
export function applyTheme(styles, defaults, themeId) {
  const th = THEMES[themeId];
  if (!th) return { styles, defaults };
  const next = structuredClone(styles);
  const d = structuredClone(defaults);
  d.rPr = { ...d.rPr, font: th.body };
  const fresh = defaultStyles();
  const set = (id, rPr) => { if (next[id]) next[id].rPr = clean({ ...next[id].rPr, ...rPr }); };
  for (let n = 1; n <= 6; n++) {
    const base = fresh[`Heading${n}`].rPr;
    set(`Heading${n}`, { font: th.head === th.body ? undefined : th.head, color: n <= 2 ? th.accent : n <= 4 ? th.ink : base.color });
  }
  set('Title', { font: th.head === th.body ? undefined : th.head });
  set('IntenseQuote', { color: th.accent });
  if (next.IntenseQuote && next.IntenseQuote.pPr.border && next.IntenseQuote.pPr.border.left) next.IntenseQuote.pPr.border.left.color = th.accent;
  set('IntenseEmphasis', { color: th.accent });
  if (next.TableAccent && next.TableAccent.tbl && next.TableAccent.tbl.firstRow) next.TableAccent.tbl.firstRow.shading = th.accent;
  return { styles: next, defaults: d };
}

/** The basedOn chain of a style, oldest ancestor first. Loops in a damaged file are cut. */
export function styleChain(styles, id) {
  const chain = [];
  const seen = new Set();
  let s = styles[id];
  while (s && !seen.has(s.id)) { seen.add(s.id); chain.unshift(s); s = s.basedOn ? styles[s.basedOn] : null; }
  return chain;
}
/** What a style sets once its ancestors are folded in (document defaults are not included). */
export function resolveStyle(styles, id) {
  const pPr = {}, rPr = {};
  for (const s of styleChain(styles, id)) { Object.assign(pPr, s.pPr); Object.assign(rPr, s.rPr); }
  return { pPr, rPr };
}
export const defaultParaStyle = (styles) => (Object.values(styles).find((s) => s.type === 'paragraph' && s.isDefault) || { id: 'Normal' }).id;
/** Everything that applies to a paragraph: defaults, then its style, then its own formatting. */
export function effectivePara(doc, style, pPr) {
  const { styles, defaults } = doc.attrs;
  const st = resolveStyle(styles, styles[style] ? style : defaultParaStyle(styles));
  return { pPr: { ...defaults.pPr, ...st.pPr, ...(pPr || {}) }, rPr: { ...defaults.rPr, ...st.rPr } };
}
/** The heading level (1 to 9) of a paragraph style, or 0 for body text. */
export function headingLevel(styles, id) {
  for (const s of styleChain(styles, id).reverse()) {
    if (s.pPr && s.pPr.outlineLevel !== undefined) return s.pPr.outlineLevel >= 0 && s.pPr.outlineLevel <= 8 ? s.pPr.outlineLevel + 1 : 0;
  }
  return 0;
}
/** A style id that is free, made from a name the user typed. */
export function newStyleId(styles, name) {
  const base = String(name).replace(/[^A-Za-z0-9]/g, '') || 'Style';
  let id = base;
  for (let i = 2; styles[id]; i++) id = `${base}${i}`;
  return id;
}

// ---- lists ----------------------------------------------------------------------
const BULLETS = ['•', '◦', '▪', '•', '◦', '▪', '•', '◦', '▪'];
const NUM_FMTS = ['decimal', 'lowerLetter', 'lowerRoman', 'decimal', 'lowerLetter', 'lowerRoman', 'decimal', 'lowerLetter', 'lowerRoman'];
const level = (i, o) => ({ start: 1, indentLeft: 36 * (i + 1), hanging: 18, align: 'left', suff: 'tab', ...o });
/** Ready-made list definitions. `kind` is what the list buttons look at. */
export const LIST_PRESETS = {
  bullet: () => ({ kind: 'bullet', levels: BULLETS.map((b, i) => level(i, { fmt: 'bullet', text: b })) }),
  dash: () => ({ kind: 'bullet', levels: BULLETS.map((b, i) => level(i, { fmt: 'bullet', text: i % 2 ? '◦' : '–' })) }),
  arrow: () => ({ kind: 'bullet', levels: BULLETS.map((b, i) => level(i, { fmt: 'bullet', text: i % 2 ? '▹' : '➤' })) }),
  check: () => ({ kind: 'check', levels: BULLETS.map((b, i) => level(i, { fmt: 'bullet', text: '☐' })) }),
  number: () => ({ kind: 'number', levels: NUM_FMTS.map((f, i) => level(i, { fmt: f, text: `%${i + 1}.` })) }),
  paren: () => ({ kind: 'number', levels: NUM_FMTS.map((f, i) => level(i, { fmt: f, text: `%${i + 1})` })) }),
  alpha: () => ({ kind: 'number', levels: ['upperLetter', 'lowerLetter', 'lowerRoman', 'decimal', 'lowerLetter', 'lowerRoman', 'decimal', 'lowerLetter', 'lowerRoman'].map((f, i) => level(i, { fmt: f, text: `%${i + 1}.` })) }),
  roman: () => ({ kind: 'number', levels: ['upperRoman', 'upperLetter', 'decimal', 'lowerLetter', 'lowerRoman', 'decimal', 'lowerLetter', 'lowerRoman', 'decimal'].map((f, i) => level(i, { fmt: f, text: `%${i + 1}.` })) }),
  outline: () => ({ kind: 'number', levels: NUM_FMTS.map((f, i) => level(i, { fmt: 'decimal', text: `${Array.from({ length: i + 1 }, (_, k) => `%${k + 1}`).join('.')}${i === 0 ? '.' : ''}`, indentLeft: 18 + 24 * i + (i ? 12 * i : 0), hanging: 18 + 9 * i })) }),
  headings: () => ({ kind: 'number', headings: true, levels: NUM_FMTS.map((f, i) => level(i, { fmt: 'decimal', text: Array.from({ length: i + 1 }, (_, k) => `%${k + 1}`).join('.'), indentLeft: 0, hanging: 0, suff: 'space', pStyle: i < 6 ? `Heading${i + 1}` : undefined })) }),
};
export function nextNumId(numbering) {
  let n = 1;
  for (const k of Object.keys(numbering)) n = Math.max(n, Number(k) + 1 || 1);
  return String(n);
}

// ---- a new document ----------------------------------------------------------------
export const defaultSettings = () => ({ defaultTab: 36, evenOdd: false, track: false, hyphenate: false, lang: 'en-US', pageColor: null, watermark: null, pageBorder: null, theme: 'insys', protect: false });
export const defaultMeta = () => ({ title: '', author: '', subject: '', keywords: '', description: '', company: '', created: null, modified: null, revision: 1 });

export function docAttrs(over = {}) {
  return { styles: defaultStyles(), defaults: defaultDefaults(), numbering: {}, settings: defaultSettings(), meta: defaultMeta(), comments: {}, ...over };
}
export const text = (str, marks) => (marks && marks.length ? { type: 'text', text: str, marks } : { type: 'text', text: str });
export const mark = (type, attrs) => (attrs ? { type, attrs } : { type });
/** A paragraph node. `content` may be a string, one inline node or a list of them. */
export function para(content, style = 'Normal', pPr = {}) {
  let inline = [];
  if (typeof content === 'string') inline = content ? [text(content)] : [];
  else if (Array.isArray(content)) inline = content.filter(Boolean);
  else if (content) inline = [content];
  const node = { type: 'paragraph', attrs: { style, pPr, track: null } };
  if (inline.length) node.content = inline;
  return node;
}
export const section = (content, attrs = {}) => ({ type: 'section', attrs: { ...defaultSection(), ...attrs }, content: content && content.length ? content : [para('')] });
export function emptyDoc({ paper = 'A4', author = '' } = {}) {
  const attrs = docAttrs();
  attrs.meta.author = author;
  attrs.meta.created = new Date().toISOString();
  return { type: 'doc', attrs, content: [section([para('')], defaultSection(paper))] };
}

// ---- run formatting <-> marks -------------------------------------------------------
/** The marks that say the same as a set of run properties. */
export function rPrToMarks(rPr) {
  const m = [];
  if (!rPr) return m;
  if (rPr.charStyle) m.push(mark('charStyle', { id: rPr.charStyle }));
  if (rPr.font) m.push(mark('font', { family: rPr.font }));
  if (rPr.size) m.push(mark('size', { pt: rPr.size }));
  if (rPr.bold !== undefined) m.push(mark('bold', { on: !!rPr.bold }));
  if (rPr.italic !== undefined) m.push(mark('italic', { on: !!rPr.italic }));
  if (rPr.underline) m.push(mark('underline', { style: rPr.underline, color: rPr.underlineColor || null }));
  if (rPr.strike || rPr.dstrike) m.push(mark('strike', { double: !!rPr.dstrike }));
  if (rPr.vert) m.push(mark('vert', { v: rPr.vert }));
  if (rPr.color) m.push(mark('color', { c: rPr.color }));
  if (rPr.highlight) m.push(mark('highlight', { c: rPr.highlight }));
  else if (rPr.shade) m.push(mark('highlight', { c: rPr.shade, shade: true }));
  if (rPr.caps || rPr.smallCaps) m.push(mark('caps', { small: !rPr.caps }));
  if (rPr.spacing) m.push(mark('spacing', { pt: rPr.spacing }));
  if (rPr.hidden) m.push(mark('hidden'));
  return m;
}
/** Run properties from a list of marks (the reverse of rPrToMarks). Other marks are left for the caller. */
export function marksToRPr(marks) {
  const r = {};
  for (const m of marks || []) {
    const a = m.attrs || {};
    switch (m.type) {
      case 'charStyle': r.charStyle = a.id; break;
      case 'font': r.font = a.family; break;
      case 'size': r.size = a.pt; break;
      case 'bold': r.bold = a.on !== false; break;
      case 'italic': r.italic = a.on !== false; break;
      case 'underline': r.underline = a.style || 'single'; if (a.color) r.underlineColor = a.color; break;
      case 'strike': if (a.double) r.dstrike = true; else r.strike = true; break;
      case 'vert': r.vert = a.v; break;
      case 'color': r.color = a.c; break;
      case 'highlight': if (a.shade) r.shade = a.c; else r.highlight = a.c; break;
      case 'caps': if (a.small) r.smallCaps = true; else r.caps = true; break;
      case 'spacing': r.spacing = a.pt; break;
      case 'hidden': r.hidden = true; break;
      default: break;
    }
  }
  return r;
}

// ---- walking a document ----------------------------------------------------------
/** Call fn(node, parent) for every node in a JSON document, parents first. Return false to skip a node's children. */
export function walk(node, fn, parent = null) {
  if (fn(node, parent) === false) return;
  if (node.content) for (const c of node.content) walk(c, fn, node);
}
/** The plain text of a JSON node: tabs as tab characters, breaks as new lines, pictures as nothing. */
export function plainText(node) {
  if (node.type === 'text') return node.text;
  if (node.type === 'tab') return '\t';
  if (node.type === 'hard_break') return '\n';
  if (node.type === 'field') return node.attrs.text || '';
  if (!node.content) return '';
  const block = (n) => n.type === 'paragraph' || n.type === 'table' || n.type === 'table_row' || n.type === 'section' || n.type === 'toc';
  let out = '';
  node.content.forEach((c, i) => {
    out += plainText(c);
    if (block(c) && i < node.content.length - 1) out += c.type === 'table_cell' ? '\t' : '\n';
    else if ((c.type === 'table_cell' || c.type === 'table_header') && i < node.content.length - 1) out += '\t';
  });
  return out;
}
/** Words, characters, paragraphs: the figures the status bar and the Word Count box show. */
export function countWords(str) {
  const words = str.match(/[\p{L}\p{N}]+(?:['’\-.][\p{L}\p{N}]+)*/gu) || [];
  return { words: words.length, chars: [...str.replace(/[\n\r]/g, '')].length, charsNoSpaces: [...str.replace(/\s/g, '')].length };
}
