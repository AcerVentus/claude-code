// Writing a document as a Word file (.docx).
// Takes the JSON document (see model.js) and returns the bytes of the zip package.
// Element order inside each property group follows the Office Open XML schema, which
// Word is strict about in places.
import { zipSync, strToU8 } from '../../vendor/fflate.js';
import { x, t, XML_HEAD } from './xml.js';
import { HIGHLIGHTS, normColor, marksToRPr, headingLevel, plainText, defaultSection, TABLE_LOOK } from './model.js';
import { paraNumbering } from './numbering.js';
import { fieldInstruction } from './fields.js';

const NS = {
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  w14: 'http://schemas.microsoft.com/office/word/2010/wordml',
  w15: 'http://schemas.microsoft.com/office/word/2012/wordml',
  mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  v: 'urn:schemas-microsoft-com:vml',
  o: 'urn:schemas-microsoft-com:office:office',
};
const ROOT_NS = { 'xmlns:w': NS.w, 'xmlns:r': NS.r, 'xmlns:wp': NS.wp, 'xmlns:a': NS.a, 'xmlns:pic': NS.pic, 'xmlns:v': NS.v, 'xmlns:o': NS.o };
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = {
  document: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  template: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml',
  styles: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml',
  numbering: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
  settings: 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml',
  header: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
  footer: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
  footnotes: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
  endnotes: 'application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml',
  comments: 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
  commentsEx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml',
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
};

const tw = (pt) => Math.round((Number(pt) || 0) * 20);
const emu = (pt) => Math.round((Number(pt) || 0) * 12700);
const half = (pt) => Math.round((Number(pt) || 0) * 2);
const hex = (c) => { const n = normColor(c); return n ? n.slice(1) : 'auto'; };
const onOff = (name, v) => (v === undefined || v === null ? null : v ? x(name) : x(name, { 'w:val': '0' }));
const val = (name, v) => (v === undefined || v === null || v === '' ? null : x(name, { 'w:val': v }));

// ---- properties -------------------------------------------------------------------
const BORDER_STYLES = new Set(['single', 'double', 'dotted', 'dashed', 'thick', 'dashSmallGap', 'dotDash', 'wave', 'none', 'nil']);
function border(name, b) {
  if (!b) return null;
  if (b.style === 'none' || b.style === 'nil' || !b.width) return x(name, { 'w:val': b.style === 'nil' ? 'nil' : 'none', 'w:sz': 0, 'w:space': 0, 'w:color': 'auto' });
  return x(name, { 'w:val': BORDER_STYLES.has(b.style) ? b.style : 'single', 'w:sz': Math.max(2, Math.min(96, Math.round(b.width * 8))), 'w:space': Math.round(b.space || 0), 'w:color': hex(b.color) });
}
const borders = (name, set, sides) => {
  if (!set) return null;
  const inner = sides.map(([key, tag]) => border(tag, set[key])).filter(Boolean);
  return inner.length ? x(name, null, inner) : null;
};
const P_SIDES = [['top', 'w:top'], ['left', 'w:left'], ['bottom', 'w:bottom'], ['right', 'w:right'], ['between', 'w:between']];
const T_SIDES = [['top', 'w:top'], ['left', 'w:left'], ['bottom', 'w:bottom'], ['right', 'w:right'], ['insideH', 'w:insideH'], ['insideV', 'w:insideV']];
const shd = (fill) => (fill ? x('w:shd', { 'w:val': 'clear', 'w:color': 'auto', 'w:fill': hex(fill) }) : null);

/** The children of a w:rPr, in schema order. `lead` goes first (tracked-change markers of a paragraph mark). */
function rPrXml(r, lead = '') {
  if (!r) return lead;
  const out = [lead];
  if (r.charStyle) out.push(val('w:rStyle', r.charStyle));
  if (r.font) out.push(x('w:rFonts', { 'w:ascii': r.font, 'w:hAnsi': r.font, 'w:eastAsia': r.font, 'w:cs': r.font }));
  if (r.bold !== undefined) out.push(onOff('w:b', r.bold), onOff('w:bCs', r.bold));
  if (r.italic !== undefined) out.push(onOff('w:i', r.italic), onOff('w:iCs', r.italic));
  if (r.caps !== undefined) out.push(onOff('w:caps', r.caps));
  if (r.smallCaps !== undefined) out.push(onOff('w:smallCaps', r.smallCaps));
  if (r.strike !== undefined) out.push(onOff('w:strike', r.strike));
  if (r.dstrike !== undefined) out.push(onOff('w:dstrike', r.dstrike));
  if (r.noProof) out.push(x('w:noProof'));
  if (r.hidden) out.push(x('w:vanish'));
  if (r.color) out.push(x('w:color', { 'w:val': hex(r.color) }));
  if (r.spacing) out.push(x('w:spacing', { 'w:val': tw(r.spacing) }));
  if (r.size) out.push(x('w:sz', { 'w:val': half(r.size) }), x('w:szCs', { 'w:val': half(r.size) }));
  let shade = r.shade;
  if (r.highlight) {
    const want = normColor(r.highlight);
    const name = Object.keys(HIGHLIGHTS).find((k) => HIGHLIGHTS[k] === want);
    if (name) out.push(x('w:highlight', { 'w:val': name })); else shade = shade || r.highlight;
  }
  if (r.underline) out.push(x('w:u', { 'w:val': r.underline, 'w:color': r.underlineColor ? hex(r.underlineColor) : null }));
  if (shade) out.push(shd(shade));
  if (r.vert) out.push(x('w:vertAlign', { 'w:val': r.vert === 'sup' ? 'superscript' : r.vert === 'sub' ? 'subscript' : 'baseline' }));
  if (r.lang) out.push(x('w:lang', { 'w:val': r.lang }));
  return out.filter(Boolean).join('');
}

/** The children of a w:pPr, in schema order (without rPr and sectPr, which the caller adds last). */
function pPrXml(p, styleId) {
  const out = [];
  if (styleId) out.push(val('w:pStyle', styleId));
  if (!p) return out.join('');
  out.push(onOff('w:keepNext', p.keepNext), onOff('w:keepLines', p.keepLines), onOff('w:pageBreakBefore', p.pageBreakBefore), onOff('w:widowControl', p.widowControl));
  if (p.numbering !== undefined) {
    const n = p.numbering;
    out.push(x('w:numPr', null, x('w:ilvl', { 'w:val': n ? n.level || 0 : 0 }), x('w:numId', { 'w:val': n ? n.numId : 0 })));
  }
  out.push(borders('w:pBdr', p.border, P_SIDES));
  if (p.shading) out.push(shd(p.shading));
  if (p.tabs && p.tabs.length) {
    out.push(x('w:tabs', null, [...p.tabs].sort((a, b) => a.pos - b.pos).map((tb) => x('w:tab', { 'w:val': tb.align === 'clear' ? 'clear' : tb.align || 'left', 'w:leader': tb.leader && tb.leader !== 'none' ? tb.leader : null, 'w:pos': tw(tb.pos) }))));
  }
  if (p.dir === 'rtl') out.push(x('w:bidi'));
  if (p.spaceBefore !== undefined || p.spaceAfter !== undefined || p.line !== undefined) {
    const rule = p.lineRule || 'auto';
    out.push(x('w:spacing', {
      'w:before': p.spaceBefore !== undefined ? tw(p.spaceBefore) : null,
      'w:after': p.spaceAfter !== undefined ? tw(p.spaceAfter) : null,
      'w:line': p.line !== undefined ? (rule === 'auto' ? Math.round(p.line * 240) : tw(p.line)) : null,
      'w:lineRule': p.line !== undefined ? rule : null,
    }));
  }
  if (p.indentLeft !== undefined || p.indentRight !== undefined || p.indentFirst !== undefined) {
    const f = p.indentFirst;
    out.push(x('w:ind', {
      'w:left': p.indentLeft !== undefined ? tw(p.indentLeft) : null,
      'w:right': p.indentRight !== undefined ? tw(p.indentRight) : null,
      'w:firstLine': f !== undefined && f >= 0 ? tw(f) : null,
      'w:hanging': f !== undefined && f < 0 ? tw(-f) : null,
    }));
  }
  out.push(onOff('w:contextualSpacing', p.contextualSpacing));
  if (p.align) out.push(val('w:jc', p.align === 'justify' ? 'both' : p.align));
  if (p.outlineLevel !== undefined && p.outlineLevel !== null) out.push(val('w:outlineLvl', Math.max(0, Math.min(9, p.outlineLevel))));
  return out.filter(Boolean).join('');
}

// ---- the writer ---------------------------------------------------------------------
export function exportDocx(doc, opts = {}) {
  const W = new Writer(doc, opts);
  return W.build();
}

class Part {
  constructor(writer, name) { this.w = writer; this.name = name; this.rels = []; this.n = 0; }
  rel(type, target, external) {
    const hit = this.rels.find((r) => r.type === type && r.target === target && !!r.external === !!external);
    if (hit) return hit.id;
    const id = `rId${++this.n}`;
    this.rels.push({ id, type, target, external });
    return id;
  }
  relsXml() {
    return XML_HEAD + x('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' },
      this.rels.map((r) => x('Relationship', { Id: r.id, Type: r.type, Target: r.target, TargetMode: r.external ? 'External' : null })));
  }
}

const IMG_EXT = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'image/x-emf': 'emf', 'image/x-wmf': 'wmf', 'image/webp': 'png', 'image/svg+xml': 'svg' };
const IMG_CT = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tiff: 'image/tiff', emf: 'image/x-emf', wmf: 'image/x-wmf', svg: 'image/svg+xml' };
function dataUrlBytes(url) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url || '');
  if (!m) return null;
  const mime = (m[1] || 'application/octet-stream').toLowerCase();
  let bytes;
  if (m[2]) {
    const bin = atob(m[3]);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else bytes = strToU8(decodeURIComponent(m[3]));
  return { mime, bytes };
}

class Writer {
  constructor(doc, opts) {
    this.doc = doc;
    this.opts = opts;
    this.files = {};
    this.overrides = [];
    this.exts = new Set();
    this.media = new Map();   // data URL -> file name under word/media
    this.ids = 100;           // ids for bookmarks, tracked changes and pictures
    this.notes = { footnote: [], endnote: [] };
    this.commentIds = new Map(); // model id -> number
    this.commentSpan = new Map(); // model id -> { first, last } run counters
    this.runCounter = 0;
    this.headings = [];       // heading paragraph nodes in order, for the contents list
    this.tocMarks = new Map(); // heading node -> bookmark name
    this.checkTwins = new Map(); // a checklist's numId -> the numId its ticked items are written with
    this.main = new Part(this, 'word/document.xml');
  }
  id() { return ++this.ids; }

  build() {
    const { doc } = this;
    this.prepare();
    this.main.rel(`${REL}/styles`, 'styles.xml');
    this.main.rel(`${REL}/settings`, 'settings.xml');
    const hasLists = Object.keys(doc.attrs.numbering || {}).length > 0;
    if (hasLists) this.main.rel(`${REL}/numbering`, 'numbering.xml');

    const body = this.bodyXml();
    const settings = doc.attrs.settings || {};
    const bg = settings.pageColor ? x('w:background', { 'w:color': hex(settings.pageColor) }) : '';
    this.add('word/document.xml', XML_HEAD + x('w:document', ROOT_NS, bg, x('w:body', null, body)), this.opts.template ? CT.template : CT.document);
    this.add('word/styles.xml', this.stylesXml(), CT.styles);
    if (hasLists) this.add('word/numbering.xml', this.numberingXml(), CT.numbering);
    for (const kind of ['footnote', 'endnote']) {
      if (!this.notes[kind].length) continue;
      const part = new Part(this, `word/${kind}s.xml`);
      this.main.rel(`${REL}/${kind}s`, `${kind}s.xml`);
      this.add(part.name, this.notesXml(kind, part), CT[`${kind}s`]);
      if (part.rels.length) this.files[`word/_rels/${kind}s.xml.rels`] = strToU8(part.relsXml());
    }
    if (this.commentIds.size) {
      this.main.rel(`${REL}/comments`, 'comments.xml');
      this.main.rel('http://schemas.microsoft.com/office/2011/relationships/commentsExtended', 'commentsExtended.xml');
      const { comments, ext } = this.commentsXml();
      this.add('word/comments.xml', comments, CT.comments);
      this.add('word/commentsExtended.xml', ext, CT.commentsEx);
    }
    this.add('word/settings.xml', this.settingsXml(), CT.settings);
    this.files['word/_rels/document.xml.rels'] = strToU8(this.main.relsXml());

    const meta = doc.attrs.meta || {};
    const now = this.opts.now || new Date().toISOString();
    const stamp = (s) => { const d = new Date(s || now); return (Number.isNaN(d.getTime()) ? new Date(now) : d).toISOString().replace(/\.\d+Z$/, 'Z'); };
    this.add('docProps/core.xml', XML_HEAD + x('cp:coreProperties', {
      'xmlns:cp': 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties', 'xmlns:dc': 'http://purl.org/dc/elements/1.1/',
      'xmlns:dcterms': 'http://purl.org/dc/terms/', 'xmlns:dcmitype': 'http://purl.org/dc/dcmitype/', 'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
    },
    x('dc:title', null, t(meta.title || '')), x('dc:subject', null, t(meta.subject || '')), x('dc:creator', null, t(meta.author || '')),
    x('cp:keywords', null, t(meta.keywords || '')), x('dc:description', null, t(meta.description || '')),
    x('cp:lastModifiedBy', null, t(this.opts.user || meta.author || '')), x('cp:revision', null, t(String(Math.max(1, Number(meta.revision) || 1)))),
    x('dcterms:created', { 'xsi:type': 'dcterms:W3CDTF' }, stamp(meta.created)), x('dcterms:modified', { 'xsi:type': 'dcterms:W3CDTF' }, stamp(now))), CT.core);
    const stats = this.opts.stats || {};
    this.add('docProps/app.xml', XML_HEAD + x('Properties', { xmlns: 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties' },
      x('Application', null, 'InSys Writer'),
      stats.pages ? x('Pages', null, String(stats.pages)) : null, stats.words !== undefined ? x('Words', null, String(stats.words)) : null,
      stats.chars !== undefined ? x('Characters', null, String(stats.chars)) : null,
      x('Company', null, t(meta.company || '')), x('AppVersion', null, '16.0000')), CT.app);

    this.files['_rels/.rels'] = strToU8(XML_HEAD + x('Relationships', { xmlns: 'http://schemas.openxmlformats.org/package/2006/relationships' },
      x('Relationship', { Id: 'rId1', Type: `${REL}/officeDocument`, Target: 'word/document.xml' }),
      x('Relationship', { Id: 'rId2', Type: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', Target: 'docProps/core.xml' }),
      x('Relationship', { Id: 'rId3', Type: `${REL}/extended-properties`, Target: 'docProps/app.xml' })));
    const types = XML_HEAD + x('Types', { xmlns: 'http://schemas.openxmlformats.org/package/2006/content-types' },
      x('Default', { Extension: 'rels', ContentType: 'application/vnd.openxmlformats-package.relationships+xml' }),
      x('Default', { Extension: 'xml', ContentType: 'application/xml' }),
      [...this.exts].sort().map((e) => x('Default', { Extension: e, ContentType: IMG_CT[e] || 'application/octet-stream' })),
      this.overrides.map(([name, type]) => x('Override', { PartName: `/${name}`, ContentType: type })));
    // [Content_Types].xml goes first in the package, as Word writes it.
    const ordered = { '[Content_Types].xml': strToU8(types) };
    for (const k of ['_rels/.rels', 'word/document.xml', 'word/_rels/document.xml.rels']) ordered[k] = this.files[k];
    for (const [k, v] of Object.entries(this.files)) if (!(k in ordered)) ordered[k] = v;
    const mtime = this.opts.mtime || new Date(now);
    const entries = {};
    for (const [k, v] of Object.entries(ordered)) entries[k] = [v, { mtime, level: /\.(png|jpe?g|gif)$/i.test(k) ? 0 : 6 }];
    return zipSync(entries);
  }
  add(name, xml, type) {
    this.files[name] = strToU8(xml);
    if (type) this.overrides.push([name, type]);
  }

  /** Things that have to be known before the body is written. */
  prepare() {
    const { doc } = this;
    const styles = doc.attrs.styles;
    // comments: which runs each one starts and ends on
    let n = 0;
    const comments = doc.attrs.comments || {};
    const visit = (node) => {
      if (node.type === 'paragraph' && headingLevel(styles, node.attrs.style)) this.headings.push(node);
      if (node.type === 'paragraph' || !node.content) {
        for (const c of node.content || []) {
          n++;
          for (const m of c.marks || []) {
            if (m.type !== 'comment' || !comments[m.attrs.id]) continue;
            const span = this.commentSpan.get(m.attrs.id);
            if (span) span.last = n; else this.commentSpan.set(m.attrs.id, { first: n, last: n });
          }
        }
        return;
      }
      for (const c of node.content) visit(c);
    };
    visit(doc);
    let cid = 0;
    for (const id of this.commentSpan.keys()) this.commentIds.set(id, cid++);
    // replies travel with the comment they answer
    for (const c of Object.values(comments)) if (c.parent && this.commentIds.has(c.parent) && !this.commentIds.has(c.id)) this.commentIds.set(c.id, cid++);
    // headings a contents list points at get a bookmark
    let hasToc = false;
    const findToc = (node) => { if (node.type === 'toc') hasToc = true; else if (node.content && node.type !== 'paragraph') node.content.forEach(findToc); };
    findToc(doc);
    if (hasToc) this.headings.forEach((h, i) => this.tocMarks.set(h, `_Toc${String(100000 + i)}`));
  }

  // ---- body ----------------------------------------------------------------------
  bodyXml() {
    const sections = this.doc.content || [];
    let out = '';
    this.hfCount = 0;
    let prev = null;
    sections.forEach((sec, i) => {
      const last = i === sections.length - 1;
      const sectPr = this.sectPrXml(sec.attrs, prev, i);
      prev = sec.attrs;
      const blocks = sec.content || [];
      blocks.forEach((b, j) => {
        const carry = !last && j === blocks.length - 1 ? sectPr : '';
        if (carry && b.type !== 'paragraph' && b.type !== 'page_break') out += this.blockXml(b, this.main, sec) + x('w:p', null, x('w:pPr', null, carry));
        else out += this.blockXml(b, this.main, sec, carry);
      });
      if (last) out += sectPr;
    });
    return out;
  }

  sectPrXml(a, prev, index) {
    a = { ...defaultSection(), ...a };
    const refs = [];
    for (const [kind, tag] of [['headers', 'w:headerReference'], ['footers', 'w:footerReference']]) {
      for (const type of ['default', 'first', 'even']) {
        const content = a[kind] && a[kind][type];
        if (!content) continue; // null: the same as the section before
        const base = kind === 'headers' ? 'header' : 'footer';
        const name = `${base}${++this.hfCount}.xml`;
        const part = new Part(this, `word/${name}`);
        const wm = kind === 'headers' ? this.watermarkXml() : '';
        const inner = this.blocksXml(content.length ? content : [{ type: 'paragraph', attrs: { style: kind === 'headers' ? 'Header' : 'Footer', pPr: {} } }], part, { attrs: a }, wm);
        this.add(part.name, XML_HEAD + x(kind === 'headers' ? 'w:hdr' : 'w:ftr', ROOT_NS, inner), CT[base]);
        if (part.rels.length) this.files[`word/_rels/${name}.rels`] = strToU8(part.relsXml());
        refs.push(x(tag, { 'w:type': type, 'r:id': this.main.rel(`${REL}/${base}`, name) }));
      }
    }
    // A watermark lives in the headers; a first section with no header of its own still needs one to carry it.
    if (index === 0 && this.doc.attrs.settings && this.doc.attrs.settings.watermark && !(a.headers && a.headers.default)) {
      const name = `header${++this.hfCount}.xml`;
      this.add(`word/${name}`, XML_HEAD + x('w:hdr', ROOT_NS, x('w:p', null, x('w:pPr', null, val('w:pStyle', 'Header')), this.watermarkXml())), CT.header);
      refs.unshift(x('w:headerReference', { 'w:type': 'default', 'r:id': this.main.rel(`${REL}/header`, name) }));
    }
    const m = a.margins, s = this.doc.attrs.settings || {};
    const pb = s.pageBorder;
    return x('w:sectPr', null, refs,
      a.breakType && a.breakType !== 'nextPage' ? val('w:type', a.breakType) : null,
      x('w:pgSz', { 'w:w': tw(a.page.w), 'w:h': tw(a.page.h), 'w:orient': a.page.w > a.page.h ? 'landscape' : null }),
      x('w:pgMar', { 'w:top': tw(m.top), 'w:right': tw(m.right), 'w:bottom': tw(m.bottom), 'w:left': tw(m.left), 'w:header': tw(m.header), 'w:footer': tw(m.footer), 'w:gutter': tw(m.gutter || 0) }),
      pb ? x('w:pgBorders', { 'w:offsetFrom': 'page' }, ['top', 'left', 'bottom', 'right'].map((side) => border(`w:${side}`, { style: pb.style || 'single', width: pb.width || 0.5, color: pb.color || '#000000', space: 24 }))) : null,
      a.pageNum && (a.pageNum.fmt !== 'decimal' || a.pageNum.start) ? x('w:pgNumType', { 'w:fmt': a.pageNum.fmt !== 'decimal' ? a.pageNum.fmt : null, 'w:start': a.pageNum.start || null }) : null,
      x('w:cols', { 'w:num': a.cols.count > 1 ? a.cols.count : null, 'w:space': tw(a.cols.gap ?? 36), 'w:sep': a.cols.sep && a.cols.count > 1 ? '1' : null }),
      a.vAlign && a.vAlign !== 'top' ? val('w:vAlign', a.vAlign) : null,
      a.titlePage ? x('w:titlePg') : null,
      x('w:docGrid', { 'w:linePitch': 360 }));
  }

  watermarkXml() {
    const wm = this.doc.attrs.settings && this.doc.attrs.settings.watermark;
    if (!wm || !wm.text) return '';
    const style = `position:absolute;margin-left:0;margin-top:0;width:${wm.diagonal === false ? 440 : 468}pt;height:${wm.diagonal === false ? 110 : 117}pt;${wm.diagonal === false ? '' : 'rotation:315;'}z-index:-251658752;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin`;
    return x('w:r', null, x('w:rPr', null, x('w:noProof')), x('w:pict', null,
      x('v:shapetype', { id: '_x0000_t136', coordsize: '21600,21600', 'o:spt': '136', adj: '10800', path: 'm@7,l@8,m@5,21600l@6,21600e' },
        x('v:formulas', null, ['sum #0 0 10800', 'prod #0 2 1', 'sum 21600 0 @1', 'sum 0 0 @2', 'sum 21600 0 @3', 'if @0 @3 0', 'if @0 21600 @1', 'if @0 0 @2', 'if @0 @4 21600', 'mid @5 @6', 'mid @8 @5', 'mid @7 @8', 'mid @6 @7', 'sum @6 0 @5'].map((eqn) => x('v:f', { eqn }))),
        x('v:path', { textpathok: 't', 'o:connecttype': 'custom', 'o:connectlocs': '@9,0;@10,10800;@11,21600;@12,10800', 'o:connectangles': '270,180,90,0' }),
        x('v:textpath', { on: 't', fitshape: 't' }), x('v:handles', null, x('v:h', { position: '#0,bottomRight', xrange: '6629,14971' })), x('o:lock', { 'v:ext': 'edit', text: 't', shapetype: 't' })),
      x('v:shape', { id: `PowerPlusWaterMarkObject${this.id()}`, 'o:spid': `_x0000_s${2049 + this.hfCount}`, type: '#_x0000_t136', style, 'o:allowincell': 'f', fillcolor: normColor(wm.color) || '#C0C0C0', stroked: 'f' },
        x('v:fill', { opacity: '.5' }), x('v:textpath', { style: `font-family:"${(wm.font || 'Arial').replace(/"/g, '')}";font-size:1pt`, string: wm.text }))));
  }

  blocksXml(blocks, part, sec, leadRuns = '') {
    let out = '';
    (blocks || []).forEach((b, i) => { out += this.blockXml(b, part, sec, '', i === 0 ? leadRuns : ''); });
    return out || x('w:p');
  }

  blockXml(node, part, sec, sectPr = '', leadRuns = '') {
    switch (node.type) {
      case 'paragraph': return this.paraXml(node, part, sectPr, leadRuns);
      case 'page_break': return x('w:p', null, sectPr ? x('w:pPr', null, sectPr) : null, x('w:r', null, x('w:br', { 'w:type': node.attrs && node.attrs.kind === 'column' ? 'column' : 'page' })));
      case 'table': return this.tableXml(node, part, sec);
      case 'toc': return this.tocXml(node, part, sec);
      default: return '';
    }
  }

  paraXml(node, part, sectPr = '', leadRuns = '') {
    const a = node.attrs || {};
    let pPr = a.pPr || {};
    const styles = this.doc.attrs.styles;
    if (pPr.checked !== undefined) {
      // A ticked checklist item is written as an item of a twin list whose bullet is the ticked box.
      const n = paraNumbering(this.doc, a);
      const twin = pPr.checked && n ? this.checkTwin(n.numId) : null;
      pPr = { ...pPr };
      delete pPr.checked;
      if (twin) pPr.numbering = { numId: twin, level: n.level || 0 };
    }
    const styleId = a.style && styles[a.style] && !(styles[a.style].isDefault && styles[a.style].type === 'paragraph') ? a.style : null;
    let markTrack = '';
    if (a.track && (a.track.type === 'ins' || a.track.type === 'del')) markTrack = x(`w:${a.track.type}`, { 'w:id': this.id(), 'w:author': a.track.author || 'Unknown', 'w:date': a.track.date || null });
    const inner = pPrXml(pPr, styleId) + (markTrack ? x('w:rPr', null, markTrack) : '') + sectPr;
    let runs = this.inlineXml(node.content || [], part);
    const bm = this.tocMarks.get(node);
    if (bm) { const id = this.id(); runs = x('w:bookmarkStart', { 'w:id': id, 'w:name': bm }) + runs + x('w:bookmarkEnd', { 'w:id': id }); }
    return x('w:p', null, inner ? x('w:pPr', null, inner) : null, leadRuns, runs);
  }

  checkTwin(numId) {
    const numbering = this.doc.attrs.numbering || {};
    const def = numbering[numId];
    if (!def || def.kind !== 'check') return null;
    if (!this.checkTwins.has(numId)) {
      let n = 1;
      for (const k of [...Object.keys(numbering), ...this.checkTwins.values()]) n = Math.max(n, (Number(k) || 0) + 1);
      this.checkTwins.set(numId, String(n));
    }
    return this.checkTwins.get(numId);
  }

  /** Inline content as runs, grouped into hyperlinks and tracked insertions and deletions. */
  inlineXml(content, part, opts = {}) {
    const atoms = [];
    if (part !== this.main) opts = { ...opts, noComments: true };
    for (const node of content) {
      const n = opts.noComments ? 0 : ++this.runCounter;
      const marks = node.marks || [];
      const link = marks.find((m) => m.type === 'link');
      const ins = marks.find((m) => m.type === 'ins');
      const del = marks.find((m) => m.type === 'del');
      const rPr = marksToRPr(marks);
      if (link && !rPr.charStyle && this.doc.attrs.styles.Hyperlink) rPr.charStyle = 'Hyperlink';
      const before = [], after = [];
      if (!opts.noComments) {
        for (const m of marks) {
          if (m.type !== 'comment') continue;
          const span = this.commentSpan.get(m.attrs.id), id = this.commentIds.get(m.attrs.id);
          if (!span || id === undefined) continue;
          if (span.first === n) before.push(x('w:commentRangeStart', { 'w:id': id }));
          if (span.last === n) after.push(x('w:commentRangeEnd', { 'w:id': id }) + x('w:r', null, x('w:commentReference', { 'w:id': id })));
        }
      }
      atoms.push({ xml: this.runXml(node, rPr, part, !!del), link: link ? link.attrs : null, ins: ins ? ins.attrs : null, del: del ? del.attrs : null, before: before.join(''), after: after.join(''), bare: node.type === 'bookmark' });
    }
    const same = (p, q) => (!p && !q) || (p && q && p.author === q.author && p.date === q.date);
    const sameLink = (p, q) => (!p && !q) || (p && q && p.href === q.href);
    const wrapTrack = (group) => {
      let out = '';
      for (let i = 0; i < group.length;) {
        const g = group[i];
        const kind = g.del ? 'del' : g.ins ? 'ins' : null;
        if (!kind || g.bare) { out += g.before + g.xml + g.after; i++; continue; }
        let j = i, inner = '';
        const pre = g.before;
        let post = '';
        while (j < group.length && !group[j].bare && same(group[j][kind], g[kind]) && !!group[j].del === !!g.del && (j === i || !group[j].before)) {
          inner += group[j].xml;
          post = group[j].after;
          j++;
          if (post) break;
        }
        const meta = g[kind];
        let xml = x(`w:${kind}`, { 'w:id': this.id(), 'w:author': meta.author || 'Unknown', 'w:date': meta.date || null }, inner);
        // text that was added and then struck out by someone else keeps both marks
        if (kind === 'del' && g.ins) xml = x('w:ins', { 'w:id': this.id(), 'w:author': g.ins.author || 'Unknown', 'w:date': g.ins.date || null }, xml);
        out += pre + xml + post;
        i = j;
      }
      return out;
    };
    let out = '';
    for (let i = 0; i < atoms.length;) {
      let j = i;
      while (j < atoms.length && sameLink(atoms[j].link, atoms[i].link)) j++;
      const group = atoms.slice(i, j);
      const link = atoms[i].link;
      if (link) {
        const href = String(link.href || '');
        if (href.startsWith('#')) out += x('w:hyperlink', { 'w:anchor': href.slice(1), 'w:tooltip': link.title || null, 'w:history': '1' }, wrapTrack(group));
        else out += x('w:hyperlink', { 'r:id': part.rel(`${REL}/hyperlink`, href, true), 'w:tooltip': link.title || null, 'w:history': '1' }, wrapTrack(group));
      } else out += wrapTrack(group);
      i = j;
    }
    return out;
  }

  runXml(node, rPr, part, deleted) {
    const props = rPrXml(rPr);
    const pr = props ? x('w:rPr', null, props) : '';
    const tTag = deleted ? 'w:delText' : 'w:t';
    const textRun = (s) => x('w:r', null, pr, x(tTag, { 'xml:space': 'preserve' }, t(s)));
    switch (node.type) {
      case 'text': {
        // a tab or line break typed or pasted as a character becomes the real thing
        if (!/[\t\n]/.test(node.text)) return textRun(node.text);
        return node.text.split(/([\t\n])/).filter((s) => s !== '').map((s) => (s === '\t' ? x('w:r', null, pr, x('w:tab')) : s === '\n' ? x('w:r', null, pr, x('w:br')) : textRun(s))).join('');
      }
      case 'tab': return x('w:r', null, pr, x('w:tab'));
      case 'hard_break': return x('w:r', null, pr, x('w:br', node.attrs && node.attrs.kind === 'column' ? { 'w:type': 'column' } : node.attrs && node.attrs.kind === 'page' ? { 'w:type': 'page' } : null));
      case 'image': return x('w:r', null, pr, this.drawingXml(node.attrs, part));
      case 'field': {
        const instr = fieldInstruction(node.attrs);
        const shown = node.attrs.text || '';
        if (deleted) return x('w:r', null, pr, x('w:delText', { 'xml:space': 'preserve' }, t(shown)));
        return x('w:fldSimple', { 'w:instr': ` ${instr} ` }, x('w:r', null, pr, x('w:t', { 'xml:space': 'preserve' }, t(shown))));
      }
      case 'note': {
        const kind = node.attrs.kind === 'endnote' ? 'endnote' : 'footnote';
        this.notes[kind].push(node.attrs.content || []);
        const id = this.notes[kind].length;
        const styled = rPrXml({ ...rPr, charStyle: rPr.charStyle || (kind === 'endnote' ? 'EndnoteReference' : 'FootnoteReference') });
        return x('w:r', null, x('w:rPr', null, styled), x(`w:${kind}Reference`, { 'w:id': id }));
      }
      case 'bookmark': {
        const id = this.id();
        return x('w:bookmarkStart', { 'w:id': id, 'w:name': String(node.attrs.name || `b${id}`).replace(/[^\p{L}\p{N}_.]/gu, '_').slice(0, 40) }) + x('w:bookmarkEnd', { 'w:id': id });
      }
      default: return '';
    }
  }

  drawingXml(a, part) {
    const img = dataUrlBytes(a.src);
    const cx = emu(a.w || 72), cy = emu(a.h || 72);
    const id = this.id();
    const name = a.name || `Picture ${id}`;
    let rid = null;
    if (img) {
      let file = this.media.get(a.src);
      if (!file) {
        const ext = IMG_EXT[img.mime] || 'png';
        file = `image${this.media.size + 1}.${ext}`;
        this.media.set(a.src, file);
        this.files[`word/media/${file}`] = img.bytes;
        this.exts.add(ext);
      }
      rid = part.rel(`${REL}/image`, `media/${file}`);
    }
    const rot = a.rot ? Math.round(a.rot * 60000) : null;
    const graphic = x('a:graphic', null, x('a:graphicData', { uri: NS.pic },
      x('pic:pic', null,
        x('pic:nvPicPr', null, x('pic:cNvPr', { id, name, descr: a.alt || null }), x('pic:cNvPicPr', null, x('a:picLocks', { noChangeAspect: '1' }))),
        x('pic:blipFill', null, x('a:blip', rid ? { 'r:embed': rid } : null), x('a:stretch', null, x('a:fillRect'))),
        x('pic:spPr', null, x('a:xfrm', { rot }, x('a:off', { x: 0, y: 0 }), x('a:ext', { cx, cy })), x('a:prstGeom', { prst: 'rect' }, x('a:avLst')),
          a.border ? x('a:ln', { w: 9525 }, x('a:solidFill', null, x('a:srgbClr', { val: hex(a.border) }))) : null))));
    const docPr = x('wp:docPr', { id, name, descr: a.alt || null, title: a.title || null });
    const frame = x('wp:cNvGraphicFramePr', null, x('a:graphicFrameLocks', { noChangeAspect: '1' }));
    if (a.wrap === 'left' || a.wrap === 'right') {
      return x('w:drawing', null, x('wp:anchor', { distT: 0, distB: 0, distL: 114300, distR: 114300, simplePos: 0, relativeHeight: 251658240 + id, behindDoc: 0, locked: 0, layoutInCell: 1, allowOverlap: 1 },
        x('wp:simplePos', { x: 0, y: 0 }),
        x('wp:positionH', { relativeFrom: 'column' }, x('wp:align', null, a.wrap)),
        x('wp:positionV', { relativeFrom: 'paragraph' }, x('wp:posOffset', null, '0')),
        x('wp:extent', { cx, cy }), x('wp:effectExtent', { l: 0, t: 0, r: 0, b: 0 }), x('wp:wrapSquare', { wrapText: 'bothSides' }), docPr, frame, graphic));
    }
    return x('w:drawing', null, x('wp:inline', { distT: 0, distB: 0, distL: 0, distR: 0 }, x('wp:extent', { cx, cy }), x('wp:effectExtent', { l: 0, t: 0, r: 0, b: 0 }), docPr, frame, graphic));
  }

  // ---- tables ---------------------------------------------------------------------
  tableXml(node, part, sec) {
    const a = node.attrs || {};
    const rows = node.content || [];
    const secA = { ...defaultSection(), ...((sec && sec.attrs) || {}) };
    const avail = secA.page.w - secA.margins.left - secA.margins.right;
    // The grid: how many columns there are, and how wide each one is.
    let nCols = 0;
    for (const row of rows) nCols = Math.max(nCols, (row.content || []).reduce((s, c) => s + ((c.attrs && c.attrs.colspan) || 1), 0));
    nCols = Math.max(1, nCols);
    const widths = new Array(nCols).fill(null);
    const occupied = []; // per row: which grid columns a cell from an earlier row still covers
    const layout = rows.map((row, r) => {
      const cells = [];
      let col = 0;
      occupied[r] = occupied[r] || [];
      for (const cell of row.content || []) {
        while (occupied[r][col]) col++;
        const span = (cell.attrs && cell.attrs.colspan) || 1, down = (cell.attrs && cell.attrs.rowspan) || 1;
        const cw = cell.attrs && cell.attrs.colwidth;
        for (let k = 0; k < span; k++) {
          if (cw && cw[k] && widths[col + k] === null) widths[col + k] = cw[k] * 0.75; // px to pt
          for (let d = 1; d < down; d++) { occupied[r + d] = occupied[r + d] || []; occupied[r + d][col + k] = { cell, first: k === 0, span }; }
        }
        cells.push({ cell, col, span, down });
        col += span;
      }
      return cells;
    });
    const known = widths.filter((w) => w !== null);
    const rest = widths.length - known.length;
    const left = Math.max(avail - known.reduce((s, w) => s + w, 0), rest * 24);
    const grid = widths.map((w) => (w === null ? left / rest : w));
    const total = grid.reduce((s, w) => s + w, 0);
    const look = { ...TABLE_LOOK, ...(a.look || {}) };
    const lookVal = (look.firstRow ? 0x20 : 0) | (look.lastRow ? 0x40 : 0) | (look.firstCol ? 0x80 : 0) | (look.lastCol ? 0x100 : 0) | (look.bandRow ? 0 : 0x200) | (look.bandCol ? 0 : 0x400);
    const tblPr = x('w:tblPr', null,
      val('w:tblStyle', a.style && this.doc.attrs.styles[a.style] ? a.style : null),
      a.width && a.width.type === 'pct' ? x('w:tblW', { 'w:w': Math.round(a.width.value * 50), 'w:type': 'pct' })
        : a.width && a.width.type === 'pt' ? x('w:tblW', { 'w:w': tw(a.width.value), 'w:type': 'dxa' })
          : known.length === widths.length ? x('w:tblW', { 'w:w': 0, 'w:type': 'auto' }) : x('w:tblW', { 'w:w': 5000, 'w:type': 'pct' }),
      a.align && a.align !== 'left' ? val('w:jc', a.align) : null,
      a.indent ? x('w:tblInd', { 'w:w': tw(a.indent), 'w:type': 'dxa' }) : null,
      borders('w:tblBorders', a.borders, T_SIDES),
      x('w:tblLayout', { 'w:type': known.length === widths.length ? 'fixed' : 'autofit' }),
      x('w:tblLook', { 'w:val': lookVal.toString(16).toUpperCase().padStart(4, '0'), 'w:firstRow': look.firstRow ? 1 : 0, 'w:lastRow': look.lastRow ? 1 : 0, 'w:firstColumn': look.firstCol ? 1 : 0, 'w:lastColumn': look.lastCol ? 1 : 0, 'w:noHBand': look.bandRow ? 0 : 1, 'w:noVBand': look.bandCol ? 0 : 1 }));
    const tblGrid = x('w:tblGrid', null, grid.map((w) => x('w:gridCol', { 'w:w': tw(w) })));
    const spanW = (col, span) => tw(grid.slice(col, col + span).reduce((s, w) => s + w, 0));
    const tcXml = (cell, col, span, merge) => {
      const ca = cell.attrs || {};
      const tcPr = x('w:tcPr', null,
        x('w:tcW', { 'w:w': spanW(col, span), 'w:type': 'dxa' }),
        span > 1 ? val('w:gridSpan', span) : null,
        merge === 'restart' ? x('w:vMerge', { 'w:val': 'restart' }) : merge === 'continue' ? x('w:vMerge') : null,
        borders('w:tcBorders', ca.borders, [['top', 'w:top'], ['left', 'w:left'], ['bottom', 'w:bottom'], ['right', 'w:right']]),
        ca.bg ? shd(ca.bg) : null,
        ca.valign && ca.valign !== 'top' ? val('w:vAlign', ca.valign === 'middle' ? 'center' : ca.valign) : null);
      const inner = merge === 'continue' ? x('w:p') : this.cellBlocksXml(cell.content || [], part, sec);
      return x('w:tc', null, tcPr, inner);
    };
    const rowsXml = rows.map((row, r) => {
      const ra = row.attrs || {};
      const trPr = [ra.cantSplit ? x('w:cantSplit') : null, ra.height ? x('w:trHeight', { 'w:val': tw(ra.height), 'w:hRule': ra.heightRule === 'exact' ? 'exact' : 'atLeast' }) : null, ra.header ? x('w:tblHeader') : null].filter(Boolean).join('');
      let cells = '';
      const here = layout[r];
      let k = 0;
      for (let col = 0; col < nCols;) {
        const occ = occupied[r] && occupied[r][col];
        if (occ) {
          if (occ.first) cells += tcXml(occ.cell, col, occ.span, 'continue');
          col += 1;
          continue;
        }
        const c = here[k];
        if (!c || c.col !== col) { col++; continue; }
        cells += tcXml(c.cell, col, c.span, c.down > 1 ? 'restart' : null);
        col += c.span;
        k++;
      }
      if (!cells) cells = x('w:tc', null, x('w:tcPr', null, x('w:tcW', { 'w:w': tw(total), 'w:type': 'dxa' })), x('w:p'));
      return x('w:tr', null, trPr ? x('w:trPr', null, trPr) : null, cells);
    }).join('');
    return x('w:tbl', null, tblPr, tblGrid, rowsXml);
  }
  /** A table cell must end with a paragraph, also when its last block is a nested table. */
  cellBlocksXml(blocks, part, sec) {
    let out = '';
    for (const b of blocks) out += this.blockXml(b, part, sec);
    const lastBlock = blocks[blocks.length - 1];
    if (!lastBlock || lastBlock.type !== 'paragraph') out += x('w:p');
    return out;
  }

  // ---- contents list -----------------------------------------------------------------
  tocXml(node, part, sec) {
    const a = node.attrs || {};
    const min = a.min || 1, max = a.max || 3;
    const styles = this.doc.attrs.styles;
    const secA = { ...defaultSection(), ...((sec && sec.attrs) || {}) };
    const right = secA.page.w - secA.margins.left - secA.margins.right;
    const cached = a.entries || [];
    const entries = [];
    for (const h of this.headings) {
      const lvl = headingLevel(styles, h.attrs.style);
      const label = plainText(h).trim();
      if (lvl < min || lvl > max || !label) continue;
      const hit = cached[entries.length];
      entries.push({ level: lvl, text: label, mark: this.tocMarks.get(h), page: hit && hit.text === label ? hit.page : (cached.find((c) => c.text === label) || {}).page });
    }
    const fld = (type) => x('w:r', null, x('w:fldChar', { 'w:fldCharType': type }));
    const instr = (s) => x('w:r', null, x('w:instrText', { 'xml:space': 'preserve' }, t(s)));
    const begin = fld('begin') + instr(` TOC \\o "${min}-${max}" \\h \\z \\u `) + fld('separate');
    let out = '';
    if (a.title) out += x('w:p', null, x('w:pPr', null, val('w:pStyle', styles.TOCHeading ? 'TOCHeading' : null)), x('w:r', null, x('w:t', { 'xml:space': 'preserve' }, t(a.title))));
    if (!entries.length) {
      out += x('w:p', null, begin, x('w:r', null, x('w:t', { 'xml:space': 'preserve' }, 'No headings yet.')), fld('end'));
    } else {
      entries.forEach((e, i) => {
        const styleId = `TOC${e.level - min + 1}`;
        const pPr = x('w:pPr', null, val('w:pStyle', styles[styleId] ? styleId : null), x('w:tabs', null, x('w:tab', { 'w:val': 'right', 'w:leader': 'dot', 'w:pos': tw(right) })));
        const link = x('w:hyperlink', { 'w:anchor': e.mark, 'w:history': '1' },
          x('w:r', null, x('w:t', { 'xml:space': 'preserve' }, t(e.text))), x('w:r', null, x('w:tab')),
          fld('begin'), instr(` PAGEREF ${e.mark} \\h `), fld('separate'), x('w:r', null, x('w:t', null, t(String(e.page ?? '')))), fld('end'));
        out += x('w:p', null, pPr, i === 0 ? begin : '', link);
      });
      out += x('w:p', null, fld('end'));
    }
    return x('w:sdt', null, x('w:sdtPr', null, x('w:docPartObj', null, x('w:docPartGallery', { 'w:val': 'Table of Contents' }), x('w:docPartUnique'))), x('w:sdtContent', null, out));
  }

  // ---- other parts ------------------------------------------------------------------
  notesXml(kind, part) {
    const root = kind === 'footnote' ? 'w:footnotes' : 'w:endnotes';
    const tag = `w:${kind}`;
    const refStyle = kind === 'footnote' ? 'FootnoteReference' : 'EndnoteReference';
    const textStyle = kind === 'footnote' ? 'FootnoteText' : 'EndnoteText';
    const sep = (id, type, el) => x(tag, { 'w:type': type, 'w:id': id }, x('w:p', null, x('w:pPr', null, x('w:spacing', { 'w:after': 0, 'w:line': 240, 'w:lineRule': 'auto' })), x('w:r', null, x(el))));
    let out = sep(-1, 'separator', 'w:separator') + sep(0, 'continuationSeparator', 'w:continuationSeparator');
    this.notes[kind].forEach((content, i) => {
      const blocks = content.length ? content : [{ type: 'paragraph', attrs: { style: textStyle, pPr: {} } }];
      const ref = x('w:r', null, x('w:rPr', null, val('w:rStyle', refStyle)), x(`w:${kind}Ref`)) + x('w:r', null, x('w:t', { 'xml:space': 'preserve' }, ' '));
      let inner = '';
      blocks.forEach((b, j) => {
        if (b.type !== 'paragraph') return;
        const node = { ...b, attrs: { ...b.attrs, style: b.attrs && b.attrs.style && b.attrs.style !== 'Normal' ? b.attrs.style : textStyle } };
        const pa = node.attrs;
        const pInner = pPrXml(pa.pPr || {}, this.doc.attrs.styles[pa.style] ? pa.style : null);
        inner += x('w:p', null, pInner ? x('w:pPr', null, pInner) : null, j === 0 ? ref : '', this.inlineXml(node.content || [], part, { noComments: true }));
      });
      out += x(tag, { 'w:id': i + 1 }, inner || x('w:p', null, ref));
    });
    return XML_HEAD + x(root, ROOT_NS, out);
  }

  commentsXml() {
    const all = this.doc.attrs.comments || {};
    const paraId = (n) => (0x10000000 + n * 7 + 1).toString(16).toUpperCase().padStart(8, '0');
    let comments = '', ext = '';
    for (const [id, n] of this.commentIds) {
      const c = all[id];
      if (!c) continue;
      const lines = String(c.text || '').split('\n');
      const paras = lines.map((line, i) => x('w:p', { 'w14:paraId': i === lines.length - 1 ? paraId(n) : null },
        i === 0 ? x('w:r', null, x('w:annotationRef')) : null, x('w:r', null, x('w:t', { 'xml:space': 'preserve' }, t(line))))).join('');
      comments += x('w:comment', { 'w:id': n, 'w:author': c.author || 'Unknown', 'w:date': c.date || null, 'w:initials': c.initials || (c.author || 'U').split(/\s+/).map((s) => s[0]).join('').slice(0, 3).toUpperCase() }, paras);
      const parent = c.parent && this.commentIds.has(c.parent) ? paraId(this.commentIds.get(c.parent)) : null;
      ext += x('w15:commentEx', { 'w15:paraId': paraId(n), 'w15:paraIdParent': parent, 'w15:done': c.done ? '1' : '0' });
    }
    return {
      comments: XML_HEAD + x('w:comments', { ...ROOT_NS, 'xmlns:w14': NS.w14 }, comments),
      ext: XML_HEAD + x('w15:commentsEx', { 'xmlns:w15': NS.w15, 'xmlns:mc': NS.mc, 'mc:Ignorable': 'w15' }, ext),
    };
  }

  stylesXml() {
    const { styles, defaults } = this.doc.attrs;
    const defs = x('w:docDefaults', null,
      x('w:rPrDefault', null, x('w:rPr', null, rPrXml({ lang: (this.doc.attrs.settings && this.doc.attrs.settings.lang) || 'en-US', ...defaults.rPr }))),
      x('w:pPrDefault', null, x('w:pPr', null, pPrXml(defaults.pPr))));
    const QUICK = new Set(['Normal', 'NoSpacing', 'Title', 'Subtitle', 'Quote', 'IntenseQuote', 'ListParagraph', 'Caption', 'Strong', 'Emphasis', 'IntenseEmphasis', 'TOCHeading']);
    const PRIORITY = { Normal: 0, NoSpacing: 1, Title: 10, Subtitle: 11, Strong: 22, Emphasis: 20, IntenseEmphasis: 21, Quote: 29, IntenseQuote: 30, ListParagraph: 34, Caption: 35, TOCHeading: 39, Hyperlink: 99, Header: 99, Footer: 99, TableGrid: 39 };
    let out = '';
    for (const s of Object.values(styles)) {
      const heading = /^Heading(\d)$/.exec(s.id);
      const toc = /^TOC\d$/.test(s.id);
      const pr = s.uiPriority ?? (heading ? 9 : toc ? 39 : PRIORITY[s.id] ?? (s.type === 'table' ? 59 : 99));
      const tbl = s.tbl || {};
      const cond = (type, c) => (c ? x('w:tblStylePr', { 'w:type': type },
        null, c.bold !== undefined || c.color || c.italic !== undefined ? x('w:rPr', null, rPrXml({ bold: c.bold, italic: c.italic, color: c.color })) : null,
        x('w:tblPr'), c.borders || c.shading ? x('w:tcPr', null, borders('w:tcBorders', c.borders, T_SIDES), shd(c.shading)) : null) : null);
      const pp = s.type !== 'character' ? pPrXml(s.pPr) : '';
      const rp = rPrXml(s.rPr);
      out += x('w:style', { 'w:type': s.type, 'w:default': s.isDefault ? '1' : null, 'w:customStyle': s.custom ? '1' : null, 'w:styleId': s.id },
        x('w:name', { 'w:val': heading ? `heading ${heading[1]}` : toc ? `toc ${s.id.slice(3)}` : s.id === 'TableNormal' ? 'Normal Table' : s.id === 'TableGrid' ? 'Table Grid' : s.name || s.id }),
        val('w:basedOn', s.basedOn && styles[s.basedOn] ? s.basedOn : null),
        val('w:next', s.next && styles[s.next] ? s.next : null),
        val('w:link', s.link && styles[s.link] ? s.link : null),
        val('w:uiPriority', pr),
        s.hidden ? x('w:semiHidden') : null, s.hidden ? x('w:unhideWhenUsed') : null,
        heading || QUICK.has(s.id) || s.custom ? x('w:qFormat') : null,
        pp ? x('w:pPr', null, pp) : null, rp ? x('w:rPr', null, rp) : null,
        s.type === 'table' ? x('w:tblPr', null,
          tbl.firstRow || tbl.bandRow ? x('w:tblStyleRowBandSize', { 'w:val': 1 }) : null,
          s.id === 'TableNormal' ? x('w:tblInd', { 'w:w': 0, 'w:type': 'dxa' }) : null,
          borders('w:tblBorders', tbl.borders, T_SIDES),
          tbl.cellPad ? x('w:tblCellMar', null, ['top', 'left', 'bottom', 'right'].map((k) => x(`w:${k}`, { 'w:w': tw(tbl.cellPad[k] || 0), 'w:type': 'dxa' }))) : null) : null,
        s.type === 'table' ? [cond('firstRow', tbl.firstRow), cond('lastRow', tbl.lastRow), cond('firstCol', tbl.firstCol), cond('lastCol', tbl.lastCol), cond('band1Horz', tbl.bandRow)] : null);
    }
    return XML_HEAD + x('w:styles', { 'xmlns:w': NS.w, 'xmlns:r': NS.r }, defs, out);
  }

  numberingXml() {
    const numbering = { ...(this.doc.attrs.numbering || {}) };
    for (const [base, twin] of this.checkTwins) numbering[twin] = { ...numbering[base], levels: numbering[base].levels.map((L) => ({ ...L, text: '☑' })) };
    let abs = '', nums = '';
    const ids = Object.keys(numbering).sort((p, q) => Number(p) - Number(q));
    ids.forEach((numId, i) => {
      const def = numbering[numId];
      const levels = (def.levels || []).slice(0, 9).map((L, lvl) => {
        const bullet = L.fmt === 'bullet';
        return x('w:lvl', { 'w:ilvl': lvl },
          x('w:start', { 'w:val': L.start ?? 1 }), x('w:numFmt', { 'w:val': bullet ? 'bullet' : L.fmt || 'decimal' }),
          L.pStyle && this.doc.attrs.styles[L.pStyle] ? val('w:pStyle', L.pStyle) : null,
          L.isLgl ? x('w:isLgl') : null,
          L.suff && L.suff !== 'tab' ? val('w:suff', L.suff) : null,
          x('w:lvlText', { 'w:val': L.text ?? '' }), x('w:lvlJc', { 'w:val': L.align || 'left' }),
          x('w:pPr', null, x('w:ind', { 'w:left': tw(L.indentLeft ?? 36 * (lvl + 1)), 'w:hanging': tw(L.hanging ?? 18) })),
          L.rPr && Object.keys(L.rPr).length ? x('w:rPr', null, rPrXml(L.rPr)) : null);
      }).join('');
      abs += x('w:abstractNum', { 'w:abstractNumId': i }, x('w:multiLevelType', { 'w:val': 'hybridMultilevel' }), levels);
      nums += x('w:num', { 'w:numId': numId }, x('w:abstractNumId', { 'w:val': i }));
    });
    return XML_HEAD + x('w:numbering', { 'xmlns:w': NS.w }, abs, nums);
  }

  settingsXml() {
    const s = this.doc.attrs.settings || {};
    const hasFoot = this.notes.footnote.length > 0, hasEnd = this.notes.endnote.length > 0;
    const vars = [];
    if (s.theme) vars.push(['insys.theme', s.theme]);
    if (this.checkTwins.size) vars.push(['insys.checks', [...this.checkTwins].map(([base, twin]) => `${twin}:${base}`).join(',')]);
    return XML_HEAD + x('w:settings', { 'xmlns:w': NS.w },
      x('w:zoom', { 'w:percent': 100 }),
      s.pageColor ? x('w:displayBackgroundShape') : null,
      s.track ? x('w:trackRevisions') : null,
      s.protect ? x('w:documentProtection', { 'w:edit': 'readOnly', 'w:enforcement': '1' }) : null,
      x('w:defaultTabStop', { 'w:val': tw(s.defaultTab || 36) }),
      s.hyphenate ? x('w:autoHyphenation') : null,
      s.evenOdd ? x('w:evenAndOddHeaders') : null,
      x('w:characterSpacingControl', { 'w:val': 'doNotCompress' }),
      hasFoot ? x('w:footnotePr', null, x('w:footnote', { 'w:id': -1 }), x('w:footnote', { 'w:id': 0 })) : null,
      hasEnd ? x('w:endnotePr', null, x('w:endnote', { 'w:id': -1 }), x('w:endnote', { 'w:id': 0 })) : null,
      x('w:compat', null,
        x('w:compatSetting', { 'w:name': 'compatibilityMode', 'w:uri': 'http://schemas.microsoft.com/office/word', 'w:val': '15' }),
        x('w:compatSetting', { 'w:name': 'overrideTableStyleFontSizeAndJustification', 'w:uri': 'http://schemas.microsoft.com/office/word', 'w:val': '1' }),
        x('w:compatSetting', { 'w:name': 'enableOpenTypeFeatures', 'w:uri': 'http://schemas.microsoft.com/office/word', 'w:val': '1' }),
        x('w:compatSetting', { 'w:name': 'doNotFlipMirrorIndents', 'w:uri': 'http://schemas.microsoft.com/office/word', 'w:val': '1' })),
      vars.length ? x('w:docVars', null, vars.map(([name, v]) => x('w:docVar', { 'w:name': name, 'w:val': v }))) : null,
      x('w:themeFontLang', { 'w:val': s.lang || 'en-US' }),
      x('w:decimalSymbol', { 'w:val': '.' }), x('w:listSeparator', { 'w:val': ',' }));
  }
}
