// The ProseMirror schema: which nodes and marks a document may hold, how each is drawn,
// and how pasted HTML is read. The JSON shape is described in core/model.js.
import { Schema, Node as PMNode } from '../../vendor/prosemirror.js';
import { defaultSection, defaultStyles, defaultDefaults, defaultSettings, defaultMeta, normColor, TABLE_LOOK } from '../core/model.js';
import { pPrDecls, rPrDecls, css, cssId, fontCss, lineRatio, borderCss } from '../core/css.js';
import { FIELD_LABELS } from '../core/fields.js';

// The document the clipboard was last read for: list numbers only mean something inside one document.
export const clip = { docUid: null };

const sec0 = defaultSection();
const sectionAttrs = Object.fromEntries(Object.entries(sec0).map(([k, v]) => [k, { default: v }]));

const px = (v) => { const m = /^(-?[\d.]+)(px|pt|in|cm|mm|em)?$/.exec(String(v || '').trim()); if (!m) return null; const n = Number(m[1]); return { pt: n, in: n * 72, cm: n * 28.35, mm: n * 2.835, em: n * 11, px: n * 0.75 }[m[2] || 'px']; };
const cssColor = (v) => {
  if (!v) return null;
  const hex = normColor(v);
  if (hex) return hex;
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,/\s]+([\d.]+%?))?\s*\)$/.exec(String(v).trim());
  if (!m) return null;
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;
  return `#${[m[1], m[2], m[3]].map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
};

/** Paragraph attrs from a pasted element that this app did not write. */
function foreignPara(dom, style = null) {
  const pPr = {};
  const st = dom.style;
  const align = st.textAlign || dom.getAttribute('align');
  if (['center', 'right', 'justify'].includes(align)) pPr.align = align;
  const ml = px(st.marginLeft);
  if (ml && ml > 0 && ml < 400 && !dom.dataset.list) pPr.indentLeft = Math.round(ml);
  const ti = px(st.textIndent);
  if (ti && Math.abs(ti) < 200 && !dom.dataset.list) pPr.indentFirst = Math.round(ti);
  if (dom.dataset.list) pPr.listHint = { kind: dom.dataset.list, level: Number(dom.dataset.level) || 0, start: dom.dataset.start === '1' };
  if (dom.dataset.list === 'check' && dom.dataset.checked === '1') pPr.checked = true;
  return { style: style || 'Normal', pPr, track: null };
}
function ownPara(dom) {
  let pPr = {};
  try { pPr = JSON.parse(dom.dataset.ppr || '{}') || {}; } catch { pPr = {}; }
  if (pPr.numbering && dom.dataset.doc !== clip.docUid) {
    // from another document: its list numbers do not exist here, so only the kind of list is kept
    pPr = { ...pPr, listHint: { kind: dom.dataset.listKind || 'bullet', level: pPr.numbering.level || 0, start: false } };
    delete pPr.numbering;
  }
  return { style: dom.dataset.style || 'Normal', pPr, track: null };
}

const nodes = {
  doc: {
    content: 'section+',
    attrs: {
      styles: { default: defaultStyles() }, defaults: { default: defaultDefaults() }, numbering: { default: {} },
      settings: { default: defaultSettings() }, meta: { default: defaultMeta() }, comments: { default: {} },
    },
  },
  section: {
    content: 'block+',
    attrs: sectionAttrs,
    defining: true,
    isolating: false,
    parseDOM: [{ tag: 'div.sec', getAttrs: (dom) => { try { return { ...defaultSection(), ...JSON.parse(dom.dataset.sec || '{}') }; } catch { return defaultSection(); } } }],
    toDOM: (node) => ['div', { class: 'sec', 'data-sec': JSON.stringify({ page: node.attrs.page, margins: node.attrs.margins, cols: node.attrs.cols }) }, 0],
  },
  paragraph: {
    content: 'inline*',
    group: 'block cellblock',
    // pasted into an empty line, a paragraph keeps its own style (a heading stays a heading)
    definingForContent: true,
    attrs: { style: { default: 'Normal' }, pPr: { default: {} }, track: { default: null } },
    parseDOM: [
      { tag: 'p[data-style], h1[data-style], h2[data-style], h3[data-style], h4[data-style], h5[data-style], h6[data-style]', priority: 60, getAttrs: ownPara },
      { tag: 'span[data-marker]', ignore: true },
      { tag: 'p', getAttrs: (dom) => foreignPara(dom) },
      ...[1, 2, 3, 4, 5, 6].map((n) => ({ tag: `h${n}`, getAttrs: (dom) => foreignPara(dom, `Heading${n}`) })),
      { tag: 'pre', preserveWhitespace: 'full', getAttrs: (dom) => foreignPara(dom, 'Code') },
      { tag: 'blockquote > p', priority: 60, getAttrs: (dom) => foreignPara(dom, 'Quote') },
      { tag: 'li', getAttrs: (dom) => foreignPara(dom) },
      { tag: 'div', priority: 20, getAttrs: (dom) => (dom.querySelector('p, div, table, ul, ol, h1, h2, h3, h4, h5, h6, pre, blockquote') ? false : foreignPara(dom)) },
    ],
    toDOM(node) {
      const { style, pPr, track } = node.attrs;
      const decls = pPrDecls(pPr);
      const a = { class: `s-${cssId(style)}`, 'data-style': style };
      if (decls.length) a.style = css(decls);
      if (pPr && Object.keys(pPr).length) a['data-ppr'] = JSON.stringify(pPr);
      if (pPr && pPr.checked) a['data-checked'] = '1';
      if (track) a['data-track'] = track.type;
      return ['p', a, 0];
    },
  },
  page_break: {
    group: 'block',
    atom: true,
    selectable: true,
    attrs: { kind: { default: 'page' } },
    parseDOM: [{ tag: 'div.pb', getAttrs: (dom) => ({ kind: dom.dataset.kind === 'column' ? 'column' : 'page' }) }],
    toDOM: (node) => ['div', { class: 'pb', 'data-kind': node.attrs.kind, contenteditable: 'false' }, ['span', {}, node.attrs.kind === 'column' ? 'Column break' : 'Page break']],
  },
  toc: {
    group: 'block',
    atom: true,
    selectable: true,
    attrs: { min: { default: 1 }, max: { default: 3 }, title: { default: 'Contents' }, entries: { default: [] } },
    parseDOM: [{ tag: 'div.toc', getAttrs: (dom) => { try { return JSON.parse(dom.dataset.toc || '{}'); } catch { return {}; } } }],
    toDOM: (node) => ['div', { class: 'toc', 'data-toc': JSON.stringify(node.attrs), contenteditable: 'false' },
      ...(node.attrs.title ? [['p', { class: 's-TOCHeading' }, node.attrs.title]] : []),
      ...(node.attrs.entries.length ? node.attrs.entries.map((e) => ['p', { class: `s-TOC${Math.max(1, e.level - node.attrs.min + 1)} toc-line` }, ['span', { class: 'toc-text' }, e.text], ['span', { class: 'toc-dots' }], ['span', { class: 'toc-page' }, String(e.page ?? '')]])
        : [['p', { class: 'toc-empty' }, 'Headings in the document will be listed here.']])],
  },
  table: {
    content: 'table_row+',
    group: 'block cellblock',
    tableRole: 'table',
    isolating: true,
    attrs: { style: { default: 'TableGrid' }, align: { default: null }, width: { default: null }, indent: { default: 0 }, borders: { default: null }, look: { default: { ...TABLE_LOOK } } },
    parseDOM: [{
      tag: 'table',
      getAttrs(dom) {
        if (dom.dataset.tbl) { try { return JSON.parse(dom.dataset.tbl); } catch { /* fall through */ } }
        return { style: 'TableGrid' };
      },
    }],
    toDOM: (node) => ['table', tableDomAttrs(node), ['tbody', 0]],
  },
  table_row: {
    content: 'table_cell+',
    tableRole: 'row',
    attrs: { height: { default: null }, heightRule: { default: 'atLeast' }, header: { default: false }, cantSplit: { default: false } },
    parseDOM: [{ tag: 'tr', getAttrs: (dom) => ({ height: Number(dom.dataset.h) || null, header: dom.dataset.header === '1', cantSplit: dom.dataset.keep === '1' }) }],
    toDOM(node) {
      const a = {};
      const st = [];
      if (node.attrs.height) { a['data-h'] = node.attrs.height; st.push(`height: ${node.attrs.height}pt`); }
      if (node.attrs.header) a['data-header'] = '1';
      if (node.attrs.cantSplit) { a['data-keep'] = '1'; st.push('break-inside: avoid'); }
      if (st.length) a.style = st.join('; ');
      return ['tr', a, 0];
    },
  },
  table_cell: {
    content: 'cellblock+',
    tableRole: 'cell',
    isolating: true,
    attrs: { colspan: { default: 1 }, rowspan: { default: 1 }, colwidth: { default: null }, bg: { default: null }, borders: { default: null }, valign: { default: 'top' } },
    parseDOM: [{ tag: 'td', getAttrs: cellAttrs }, { tag: 'th', getAttrs: cellAttrs }],
    toDOM(node) {
      const { colspan, rowspan, colwidth, bg, borders, valign } = node.attrs;
      const a = {};
      if (colspan !== 1) a.colspan = colspan;
      if (rowspan !== 1) a.rowspan = rowspan;
      if (colwidth) a['data-colwidth'] = colwidth.join(',');
      const st = [];
      if (bg) st.push(`background-color: ${bg}`);
      if (valign && valign !== 'top') st.push(`vertical-align: ${valign}`);
      if (borders) {
        for (const side of ['top', 'right', 'bottom', 'left']) if (borders[side]) st.push(`border-${side}: ${borderCss(borders[side])}`);
        a['data-borders'] = JSON.stringify(borders);
      }
      if (st.length) a.style = st.join('; ');
      return ['td', a, 0];
    },
  },
  text: { group: 'inline' },
  hard_break: {
    inline: true,
    group: 'inline',
    selectable: false,
    attrs: { kind: { default: 'line' } },
    parseDOM: [{ tag: 'br' }],
    toDOM: () => ['br'],
  },
  tab: {
    inline: true,
    group: 'inline',
    selectable: false,
    parseDOM: [{ tag: 'span.tab' }],
    toDOM: () => ['span', { class: 'tab' }, '\t'],
  },
  image: {
    inline: true,
    group: 'inline',
    atom: true,
    draggable: true,
    attrs: { src: {}, w: { default: 72 }, h: { default: 72 }, alt: { default: '' }, title: { default: '' }, name: { default: '' }, wrap: { default: 'inline' }, rot: { default: 0 }, border: { default: null } },
    parseDOM: [{
      tag: 'img[src]',
      getAttrs(dom) {
        const src = dom.getAttribute('src') || '';
        if (!/^data:image\//i.test(src)) return false; // pictures that live on the web are not fetched
        const w = Number(dom.dataset.w) || px(dom.style.width) || (Number(dom.getAttribute('width')) || 0) * 0.75 || 144;
        const h = Number(dom.dataset.h) || px(dom.style.height) || (Number(dom.getAttribute('height')) || 0) * 0.75 || w;
        return { src, w, h, alt: dom.getAttribute('alt') || '', title: dom.getAttribute('title') || '', wrap: ['left', 'right'].includes(dom.dataset.wrap) ? dom.dataset.wrap : 'inline', rot: Number(dom.dataset.rot) || 0, border: dom.dataset.border || null };
      },
    }],
    toDOM: (node) => ['img', imageDomAttrs(node.attrs)],
  },
  field: {
    inline: true,
    group: 'inline',
    atom: true,
    attrs: { kind: { default: 'other' }, fmt: { default: null }, name: { default: null }, instr: { default: null }, text: { default: '' } },
    parseDOM: [{ tag: 'span.field', getAttrs: (dom) => ({ kind: dom.dataset.kind || 'other', fmt: dom.dataset.fmt || null, name: dom.dataset.name || null, instr: dom.dataset.instr || null, text: dom.textContent || '' }) }],
    toDOM: (node) => ['span', { class: 'field', 'data-kind': node.attrs.kind, 'data-fmt': node.attrs.fmt, 'data-name': node.attrs.name, 'data-instr': node.attrs.instr, title: FIELD_LABELS[node.attrs.kind] || 'Field' }, node.attrs.text || (node.attrs.kind === 'other' ? '' : '#')],
  },
  note: {
    inline: true,
    group: 'inline',
    atom: true,
    attrs: { kind: { default: 'footnote' }, content: { default: [] } },
    parseDOM: [{ tag: 'sup.note', getAttrs: (dom) => { let content = []; try { content = JSON.parse(dom.dataset.content || '[]'); } catch { content = []; } return { kind: dom.dataset.kind === 'endnote' ? 'endnote' : 'footnote', content }; } }],
    toDOM: (node) => ['sup', { class: 'note', 'data-kind': node.attrs.kind, 'data-content': JSON.stringify(node.attrs.content) }],
  },
  bookmark: {
    inline: true,
    group: 'inline',
    atom: true,
    attrs: { name: { default: '' } },
    parseDOM: [{ tag: 'a.bookmark', getAttrs: (dom) => ({ name: dom.getAttribute('name') || dom.id || '' }) }],
    toDOM: (node) => ['a', { class: 'bookmark', name: node.attrs.name, title: `Bookmark: ${node.attrs.name}` }],
  },
};

export function tableDomAttrs(node) {
  const { style, align, width, indent, look } = node.attrs;
  const lk = { ...TABLE_LOOK, ...(look || {}) };
  const cls = [`ts-${cssId(style || 'TableNormal')}`];
  if (lk.firstRow) cls.push('lk-fr');
  if (lk.lastRow) cls.push('lk-lr');
  if (lk.firstCol) cls.push('lk-fc');
  if (lk.lastCol) cls.push('lk-lc');
  if (lk.bandRow) cls.push('lk-br');
  const st = [];
  if (align === 'center') st.push('margin-left: auto', 'margin-right: auto');
  else if (align === 'right') st.push('margin-left: auto', 'margin-right: 0');
  else if (indent) st.push(`margin-left: ${indent}pt`);
  if (width && width.type === 'pct') st.push(`width: ${Math.max(5, Math.min(100, width.value))}%`);
  const a = { class: cls.join(' '), 'data-tbl': JSON.stringify(node.attrs) };
  if (st.length) a.style = st.join('; ');
  return a;
}
function cellAttrs(dom) {
  const widths = (dom.dataset.colwidth || '').split(',').map(Number).filter((n) => n > 0);
  const colspan = Math.max(1, Number(dom.getAttribute('colspan')) || 1);
  let borders = null;
  try { borders = dom.dataset.borders ? JSON.parse(dom.dataset.borders) : null; } catch { borders = null; }
  const va = dom.style.verticalAlign;
  return {
    colspan, rowspan: Math.max(1, Number(dom.getAttribute('rowspan')) || 1),
    colwidth: widths.length === colspan ? widths : null,
    bg: cssColor(dom.style.backgroundColor) || null, borders,
    valign: va === 'middle' || va === 'bottom' ? va : 'top',
  };
}
export function imageDomAttrs(a) {
  const st = [`width: ${a.w}pt`, `height: ${a.h}pt`];
  if (a.rot) st.push(`transform: rotate(${a.rot}deg)`);
  if (a.border) st.push(`outline: 0.75pt solid ${a.border}`);
  return { src: a.src, alt: a.alt || '', title: a.title || null, class: `img wrap-${a.wrap || 'inline'}`, style: st.join('; '), 'data-w': a.w, 'data-h': a.h, 'data-wrap': a.wrap || 'inline', 'data-rot': a.rot || null, 'data-border': a.border || null, draggable: 'false' };
}

const styleMark = (decls, extra = {}) => ['span', { style: css(decls), ...extra }, 0];
const weight = (v) => (/^(bold|bolder|[6-9]00)$/.test(v) ? { on: true } : /^(normal|lighter|[1-4]00)$/.test(v) ? null : false);

const marks = {
  link: {
    attrs: { href: {}, title: { default: null } },
    inclusive: false,
    parseDOM: [{ tag: 'a[href]', getAttrs: (dom) => { const href = dom.getAttribute('href') || ''; return /^(https?:|mailto:|tel:|#)/i.test(href) ? { href, title: dom.getAttribute('title') } : false; } }],
    toDOM: (m) => ['a', { href: m.attrs.href, title: m.attrs.title || m.attrs.href, rel: 'noopener noreferrer' }, 0],
  },
  comment: {
    attrs: { id: {} },
    inclusive: false,
    excludes: '',
    parseDOM: [{ tag: 'span[data-comment]', getAttrs: (dom) => (dom.dataset.doc === clip.docUid ? { id: dom.dataset.comment } : false) }],
    toDOM: (m) => ['span', { class: 'cmt', 'data-comment': m.attrs.id }, 0],
  },
  ins: {
    attrs: { author: { default: '' }, date: { default: null } },
    inclusive: false,
    parseDOM: [{ tag: 'ins[data-author]', getAttrs: (dom) => ({ author: dom.dataset.author, date: dom.dataset.date || null }) }],
    toDOM: (m) => ['ins', { class: 'trk', 'data-author': m.attrs.author, 'data-date': m.attrs.date }, 0],
  },
  del: {
    attrs: { author: { default: '' }, date: { default: null } },
    inclusive: false,
    parseDOM: [{ tag: 'del[data-author]', getAttrs: (dom) => ({ author: dom.dataset.author, date: dom.dataset.date || null }) }],
    toDOM: (m) => ['del', { class: 'trk', 'data-author': m.attrs.author, 'data-date': m.attrs.date }, 0],
  },
  charStyle: {
    attrs: { id: {} },
    parseDOM: [{ tag: 'span[data-cs]', getAttrs: (dom) => ({ id: dom.dataset.cs }) }, { tag: 'code', getAttrs: () => ({ id: 'CodeChar' }) }, { tag: 'kbd', getAttrs: () => ({ id: 'CodeChar' }) }],
    toDOM: (m) => ['span', { class: `cs-${cssId(m.attrs.id)}`, 'data-cs': m.attrs.id }, 0],
  },
  font: {
    attrs: { family: {} },
    parseDOM: [{ style: 'font-family', getAttrs: (v) => { const first = String(v).split(',')[0].trim().replace(/^["']|["']$/g, ''); return first && !/^(inherit|initial|serif|sans-serif|monospace|system-ui|-apple-system|ui-)/i.test(first) && first.length < 60 ? { family: first } : false; } }],
    toDOM: (m) => styleMark([`font-family: ${fontCss(m.attrs.family)}`, `--lr: ${lineRatio(m.attrs.family)}`, 'line-height: calc(var(--lm) * var(--lr))']),
  },
  size: {
    attrs: { pt: {} },
    parseDOM: [{ style: 'font-size', getAttrs: (v) => { const p = px(v); return p && p >= 4 && p <= 400 && !/em$|%$/.test(String(v)) ? { pt: Math.round(p * 2) / 2 } : false; } }],
    toDOM: (m) => styleMark([`font-size: ${m.attrs.pt}pt`]),
  },
  bold: {
    attrs: { on: { default: true } },
    parseDOM: [{ tag: 'strong' }, { tag: 'b', getAttrs: (dom) => dom.style.fontWeight !== 'normal' && null }, { style: 'font-weight', getAttrs: weight }],
    toDOM: (m) => (m.attrs.on === false ? styleMark(['font-weight: normal']) : ['strong', 0]),
  },
  italic: {
    attrs: { on: { default: true } },
    parseDOM: [{ tag: 'em' }, { tag: 'i', getAttrs: (dom) => dom.style.fontStyle !== 'normal' && null }, { style: 'font-style=italic' }, { style: 'font-style=normal', getAttrs: () => false }],
    toDOM: (m) => (m.attrs.on === false ? styleMark(['font-style: normal']) : ['em', 0]),
  },
  underline: {
    attrs: { style: { default: 'single' }, color: { default: null } },
    parseDOM: [{ tag: 'u', getAttrs: (dom) => ({ style: dom.dataset.u || 'single', color: dom.dataset.uc || null }) }, { style: 'text-decoration-line', getAttrs: (v) => (/underline/.test(v) ? {} : false) }, { style: 'text-decoration', getAttrs: (v) => (/underline/.test(v) ? {} : false) }],
    toDOM: (m) => ['u', { style: css(rPrDecls({ underline: m.attrs.style, underlineColor: m.attrs.color })), 'data-u': m.attrs.style, 'data-uc': m.attrs.color }, 0],
  },
  strike: {
    attrs: { double: { default: false } },
    parseDOM: [{ tag: 's', getAttrs: (dom) => ({ double: dom.dataset.double === '1' }) }, { tag: 'strike' }, { style: 'text-decoration-line', getAttrs: (v) => (/line-through/.test(v) ? {} : false) }, { style: 'text-decoration', getAttrs: (v) => (/line-through/.test(v) ? {} : false) }],
    toDOM: (m) => ['s', { style: m.attrs.double ? 'text-decoration-style: double' : null, 'data-double': m.attrs.double ? '1' : null }, 0],
  },
  vert: {
    attrs: { v: { default: 'sup' } },
    parseDOM: [{ tag: 'sup:not(.note)', getAttrs: () => ({ v: 'sup' }) }, { tag: 'sub', getAttrs: () => ({ v: 'sub' }) }],
    toDOM: (m) => [m.attrs.v === 'sub' ? 'sub' : 'sup', 0],
  },
  color: {
    attrs: { c: {} },
    parseDOM: [{ style: 'color', getAttrs: (v) => { const c = cssColor(v); return c && c !== '#000000' ? { c } : false; } }],
    toDOM: (m) => styleMark([`color: ${m.attrs.c}`]),
  },
  highlight: {
    attrs: { c: {}, shade: { default: false } },
    parseDOM: [{ tag: 'mark', getAttrs: (dom) => ({ c: cssColor(dom.style.backgroundColor) || '#FFFF00', shade: dom.dataset.shade === '1' }) }, { style: 'background-color', getAttrs: (v) => { const c = cssColor(v); return c && c !== '#FFFFFF' ? { c } : false; } }],
    toDOM: (m) => ['mark', { style: `background-color: ${m.attrs.c}`, 'data-shade': m.attrs.shade ? '1' : null }, 0],
  },
  caps: {
    attrs: { small: { default: false } },
    parseDOM: [{ style: 'text-transform=uppercase', getAttrs: () => ({ small: false }) }, { style: 'font-variant-caps=small-caps', getAttrs: () => ({ small: true }) }, { style: 'font-variant=small-caps', getAttrs: () => ({ small: true }) }],
    toDOM: (m) => styleMark([m.attrs.small ? 'font-variant-caps: small-caps' : 'text-transform: uppercase']),
  },
  spacing: {
    attrs: { pt: {} },
    parseDOM: [{ style: 'letter-spacing', getAttrs: (v) => { const p = px(v); return p ? { pt: Math.round(p * 20) / 20 } : false; } }],
    toDOM: (m) => styleMark([`letter-spacing: ${m.attrs.pt}pt`]),
  },
  hidden: {
    parseDOM: [{ tag: 'span.hid' }],
    toDOM: () => ['span', { class: 'hid' }, 0],
  },
};

export const schema = new Schema({ nodes, marks });

// The document node carries the styles, list definitions, comments and settings as attributes.
// The editor redraws a node from scratch when its "markup" changes, and for the document node
// that would mean drawing every page again each time a comment is added or a list is started.
// So, for the drawing code only, two document nodes always count as having the same markup;
// comparing documents for equality still looks at the attributes.
if (!PMNode.prototype.exactSameMarkup) {
  const exact = PMNode.prototype.sameMarkup;
  PMNode.prototype.exactSameMarkup = exact;
  PMNode.prototype.sameMarkup = function sameMarkup(other) {
    if (this.type === schema.nodes.doc && other.type === this.type) return true;
    return exact.call(this, other);
  };
  PMNode.prototype.eq = function eq(other) {
    return this === other || (exact.call(this, other) && this.content.eq(other.content));
  };
}
/** Marks that are formatting (what "clear formatting" removes), as opposed to links, comments and tracked changes. */
export const FORMAT_MARKS = ['charStyle', 'font', 'size', 'bold', 'italic', 'underline', 'strike', 'vert', 'color', 'highlight', 'caps', 'spacing', 'hidden'];
