// Reading a Word file (.docx, .dotx, .docm) into the JSON document (see model.js).
// What this app has no place for (charts, shapes, equations as such) is brought in as
// its text or left out, and named in `warnings` so the user can be told.
import { unzipSync, strFromU8 } from '../../vendor/fflate.js';
import { parseXml, normalizePrefixes, kid, kids, path, attr, textOf, descendants } from './xml.js';
import { HIGHLIGHTS, normColor, rPrToMarks, defaultStyles, defaultDefaults, defaultSettings, defaultMeta, defaultSection, mark, TABLE_LOOK } from './model.js';
import { parseInstruction } from './fields.js';

const pt = (twips) => (twips === null || twips === undefined || twips === '' || Number.isNaN(Number(twips)) ? undefined : Math.round(Number(twips) / 20 * 100) / 100);
const emuPt = (v) => Math.round((Number(v) || 0) / 12700 * 100) / 100;
const round = (n) => Math.round(n * 100) / 100;
const OFF = new Set(['0', 'false', 'off']);
/** An on/off element: missing -> undefined, <w:b/> -> true, <w:b w:val="0"/> -> false. */
const toggle = (el) => (el ? !OFF.has(String(attr(el, 'w:val', '1')).toLowerCase()) : undefined);
const wval = (el, name) => attr(kid(el, name), 'w:val');

export function bytesToBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', emf: 'image/x-emf', wmf: 'image/x-wmf', svg: 'image/svg+xml', webp: 'image/webp' };

// Bullets from the old symbol fonts, as ordinary characters.
const SYMBOLS = { '': '•', '': '▪', '': '➢', '': '✓', '': '◆', '': '❖', '': '■', '': '□', '': '❑', '': '☑', '': '●', '': '◆', '': '➔', '': '→', '': '–', '': '○', '': '◊' };
function bulletChar(textIn, font) {
  if (!textIn) return '•';
  if (textIn === 'o' && /courier/i.test(font || '')) return '◦';
  let out = '';
  for (const ch of textIn) {
    const code = ch.codePointAt(0);
    if (SYMBOLS[ch]) out += SYMBOLS[ch];
    else if (code >= 0xf000 && code <= 0xf0ff) out += /symbol|wingdings|webdings/i.test(font || '') || true ? '•' : ch;
    else out += ch;
  }
  return out;
}

const BUILTIN_NAMES = {
  normal: 'Normal', 'no spacing': 'No Spacing', title: 'Title', subtitle: 'Subtitle', quote: 'Quote', 'intense quote': 'Intense Quote', 'list paragraph': 'List Paragraph',
  caption: 'Caption', header: 'Header', footer: 'Footer', 'footnote text': 'Footnote Text', 'endnote text': 'Endnote Text', 'toc heading': 'TOC Heading', hyperlink: 'Hyperlink',
  strong: 'Strong', emphasis: 'Emphasis', 'intense emphasis': 'Intense Emphasis', 'table grid': 'Grid', 'normal table': 'Normal Table', 'default paragraph font': 'Default Paragraph Font',
  'footnote reference': 'Footnote Reference', 'endnote reference': 'Endnote Reference',
};
function prettyStyleName(name) {
  const low = String(name || '').toLowerCase();
  if (BUILTIN_NAMES[low]) return BUILTIN_NAMES[low];
  let m = /^heading (\d)$/.exec(low);
  if (m) return `Heading ${m[1]}`;
  m = /^toc (\d)$/.exec(low);
  if (m) return `TOC ${m[1]}`;
  return name;
}

export function importDocx(bytes) {
  let files;
  try { files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)); } catch { throw new Error('This file is not a Word document (it could not be opened as a .docx package).'); }
  return new Reader(files).read();
}

class Reader {
  constructor(files) {
    this.files = files;
    this.warnings = new Set();
    this.xmlCache = new Map();
  }
  has(name) { return Object.hasOwn(this.files, name); }
  xml(name) {
    if (this.xmlCache.has(name)) return this.xmlCache.get(name);
    let root = null;
    if (this.has(name)) { try { root = normalizePrefixes(parseXml(strFromU8(this.files[name]))); } catch { root = null; } }
    this.xmlCache.set(name, root);
    return root;
  }
  /** The relationships of a part: id -> { type, target (package path or URL), external }. */
  rels(partName) {
    const slash = partName.lastIndexOf('/');
    const dir = slash < 0 ? '' : partName.slice(0, slash + 1);
    const root = this.xml(`${dir}_rels/${partName.slice(slash + 1)}.rels`);
    const out = {};
    for (const r of kids(root, 'Relationship')) {
      const external = attr(r, 'TargetMode') === 'External';
      let target = attr(r, 'Target', '');
      if (!external) {
        target = target.startsWith('/') ? target.slice(1) : dir + target;
        const parts = [];
        for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.' && seg !== '') parts.push(seg); }
        target = parts.join('/');
      }
      out[attr(r, 'Id')] = { type: attr(r, 'Type', ''), target, external };
    }
    return out;
  }

  read() {
    const top = this.rels('');
    const mainRel = Object.values(top).find((r) => /\/officeDocument$/.test(r.type));
    const mainName = mainRel && this.has(mainRel.target) ? mainRel.target : 'word/document.xml';
    const main = this.xml(mainName);
    if (!main || main.name !== 'w:document' || !kid(main, 'w:body')) throw new Error('This file is not a Word document (it has no document part).');
    this.mainName = mainName;
    this.mainRels = this.rels(mainName);
    const partOf = (suffix, fallback) => { const r = Object.values(this.mainRels).find((q) => q.type.endsWith(suffix) && !q.external); return r ? r.target : fallback; };

    this.readTheme(partOf('/theme', 'word/theme/theme1.xml'));
    this.settings = defaultSettings();
    this.settings.theme = null;
    this.readSettings(this.xml(partOf('/settings', 'word/settings.xml')));
    this.readStyles(this.xml(partOf('/styles', 'word/styles.xml')));
    this.readNumbering(this.xml(partOf('/numbering', 'word/numbering.xml')));
    this.comments = {};
    this.readComments(partOf('/comments', 'word/comments.xml'), partOf('/commentsExtended', 'word/commentsExtended.xml'));
    this.noteParts = { footnote: partOf('/footnotes', 'word/footnotes.xml'), endnote: partOf('/endnotes', 'word/endnotes.xml') };
    this.noteCache = { footnote: null, endnote: null };

    const bg = kid(main, 'w:background');
    if (bg && normColor(attr(bg, 'w:color'))) this.settings.pageColor = normColor(attr(bg, 'w:color'));

    const story = this.story(mainName, this.mainRels, true);
    const sections = [];
    let blocks = [];
    let prevAttrs = null;
    const close = (sectPr) => {
      const a = this.sectionAttrs(sectPr, prevAttrs, sections.length === 0);
      prevAttrs = a;
      // A paragraph that only exists to carry the section's settings after a table is not content.
      sections.push({ type: 'section', attrs: a, content: blocks.length ? blocks : [emptyPara(this.defaultPara)] });
      blocks = [];
    };
    const body = kid(main, 'w:body');
    let lastSect = null;
    this.blocksFrom(body, story, (b) => blocks.push(b), (sectPr, carrierEmpty) => {
      if (carrierEmpty && blocks.length > 1 && blocks[blocks.length - 2].type === 'table') blocks.pop();
      close(sectPr);
    }, (sectPr) => { lastSect = sectPr; });
    this.flushFields(story, (b) => blocks.push(b));
    close(lastSect);

    const meta = this.readMeta(top);
    const doc = {
      type: 'doc',
      attrs: { styles: this.styles, defaults: this.defaults, numbering: this.numbering, settings: this.settings, meta, comments: this.usedComments(sections) },
      content: sections,
    };
    if (!doc.attrs.settings.theme) delete doc.attrs.settings.theme;
    return { doc, warnings: [...this.warnings] };
  }

  usedComments(sections) {
    const used = new Set();
    const visit = (n) => { for (const m of n.marks || []) if (m.type === 'comment') used.add(m.attrs.id); if (n.content) n.content.forEach(visit); };
    sections.forEach(visit);
    const out = {};
    for (const c of Object.values(this.comments)) if (used.has(c.id) || (c.parent && used.has(c.parent))) out[c.id] = c;
    return out;
  }

  // ---- theme, settings, properties ---------------------------------------------------
  readTheme(name) {
    this.themeFonts = { major: null, minor: null };
    const root = this.xml(name);
    const fs = root && descendants(root, 'a:fontScheme')[0];
    if (!fs) return;
    for (const [key, tag] of [['major', 'a:majorFont'], ['minor', 'a:minorFont']]) {
      const face = attr(path(fs, tag, 'a:latin'), 'typeface');
      if (face) this.themeFonts[key] = face;
    }
  }
  readSettings(root) {
    const s = this.settings;
    this.checkTwins = new Map();
    if (!root) return;
    const tab = pt(wval(root, 'w:defaultTabStop'));
    if (tab) s.defaultTab = tab;
    s.evenOdd = !!toggle(kid(root, 'w:evenAndOddHeaders'));
    s.track = !!toggle(kid(root, 'w:trackRevisions'));
    s.hyphenate = !!toggle(kid(root, 'w:autoHyphenation'));
    const prot = kid(root, 'w:documentProtection');
    s.protect = !!prot && attr(prot, 'w:edit') === 'readOnly' && !OFF.has(String(attr(prot, 'w:enforcement', '0')));
    const lang = wval(root, 'w:themeFontLang');
    if (lang) s.lang = lang;
    for (const v of kids(kid(root, 'w:docVars'), 'w:docVar')) {
      const name = attr(v, 'w:name'), value = attr(v, 'w:val', '');
      if (name === 'insys.theme') s.theme = value;
      if (name === 'insys.checks') for (const pair of value.split(',')) { const [twin, base] = pair.split(':'); if (twin && base) this.checkTwins.set(twin, base); }
    }
  }
  readMeta(top) {
    const meta = defaultMeta();
    const coreRel = Object.values(top).find((r) => /core-properties$/.test(r.type));
    const core = this.xml(coreRel ? coreRel.target : 'docProps/core.xml');
    if (core) {
      const get = (name) => textOf(kid(core, name)).trim();
      meta.title = get('dc:title'); meta.author = get('dc:creator'); meta.subject = get('dc:subject');
      meta.keywords = get('cp:keywords'); meta.description = get('dc:description');
      meta.created = get('dcterms:created') || null; meta.modified = get('dcterms:modified') || null;
      meta.revision = Math.max(1, parseInt(get('cp:revision'), 10) || 1);
    }
    const appRel = Object.values(top).find((r) => /extended-properties$/.test(r.type));
    const app = this.xml(appRel ? appRel.target : 'docProps/app.xml');
    if (app) meta.company = textOf(kid(app, 'Company')).trim();
    return meta;
  }

  // ---- formatting ------------------------------------------------------------------
  fontOf(rFonts) {
    if (!rFonts) return undefined;
    const direct = attr(rFonts, 'w:ascii') || attr(rFonts, 'w:hAnsi');
    if (direct) return direct;
    const theme = attr(rFonts, 'w:asciiTheme') || attr(rFonts, 'w:hAnsiTheme');
    if (theme) return (/^major/i.test(theme) ? this.themeFonts.major : this.themeFonts.minor) || undefined;
    return attr(rFonts, 'w:cs') || attr(rFonts, 'w:eastAsia') || undefined;
  }
  rPr(el) {
    const r = {};
    if (!el) return r;
    const set = (k, v) => { if (v !== undefined && v !== null && v !== '') r[k] = v; };
    set('charStyle', wval(el, 'w:rStyle'));
    set('font', this.fontOf(kid(el, 'w:rFonts')));
    set('bold', toggle(kid(el, 'w:b')));
    set('italic', toggle(kid(el, 'w:i')));
    set('caps', toggle(kid(el, 'w:caps')) || undefined);
    set('smallCaps', toggle(kid(el, 'w:smallCaps')) || undefined);
    set('strike', toggle(kid(el, 'w:strike')) || undefined);
    set('dstrike', toggle(kid(el, 'w:dstrike')) || undefined);
    set('hidden', toggle(kid(el, 'w:vanish')) || undefined);
    set('color', normColor(wval(el, 'w:color')) || undefined);
    const sp = pt(wval(el, 'w:spacing'));
    if (sp) r.spacing = sp;
    const sz = Number(wval(el, 'w:sz'));
    if (sz > 0) r.size = sz / 2;
    const hl = wval(el, 'w:highlight');
    if (hl && hl !== 'none' && HIGHLIGHTS[hl]) r.highlight = HIGHLIGHTS[hl];
    const u = kid(el, 'w:u');
    if (u) {
      const v = attr(u, 'w:val', 'single');
      if (v !== 'none') { r.underline = v; const uc = normColor(attr(u, 'w:color')); if (uc) r.underlineColor = uc; }
    }
    const fill = normColor(attr(kid(el, 'w:shd'), 'w:fill'));
    if (fill && !r.highlight) r.shade = fill;
    const va = wval(el, 'w:vertAlign');
    if (va === 'superscript') r.vert = 'sup'; else if (va === 'subscript') r.vert = 'sub';
    return r;
  }
  border(el) {
    if (!el) return undefined;
    const style = attr(el, 'w:val', 'single');
    if (style === 'nil' || style === 'none') return { style: 'none', width: 0, color: '#000000' };
    return { style, width: Math.max(0.25, (Number(attr(el, 'w:sz')) || 4) / 8), color: normColor(attr(el, 'w:color')) || '#000000', space: Number(attr(el, 'w:space')) || 0 };
  }
  borders(el, map) {
    if (!el) return undefined;
    const out = {};
    for (const [tag, key] of map) { const b = this.border(kid(el, tag)); if (b) out[key] = b; }
    return Object.keys(out).length ? out : undefined;
  }
  pPr(el) {
    const p = {};
    if (!el) return p;
    const set = (k, v) => { if (v !== undefined && v !== null) p[k] = v; };
    set('keepNext', toggle(kid(el, 'w:keepNext')));
    set('keepLines', toggle(kid(el, 'w:keepLines')));
    set('pageBreakBefore', toggle(kid(el, 'w:pageBreakBefore')));
    set('widowControl', toggle(kid(el, 'w:widowControl')));
    const numPr = kid(el, 'w:numPr');
    if (numPr && kid(numPr, 'w:numId')) {
      const raw = wval(numPr, 'w:numId');
      const numId = this.numMap ? this.numMap.get(raw) : raw;
      const level = Math.max(0, Math.min(8, parseInt(wval(numPr, 'w:ilvl') || '0', 10) || 0));
      if (raw === '0' || !numId) p.numbering = null;
      else {
        p.numbering = { numId, level };
        if (this.checked && this.checked.has(raw)) p.checked = true;
      }
    }
    set('border', this.borders(kid(el, 'w:pBdr'), [['w:top', 'top'], ['w:left', 'left'], ['w:start', 'left'], ['w:bottom', 'bottom'], ['w:right', 'right'], ['w:end', 'right'], ['w:between', 'between']]));
    const fill = normColor(attr(kid(el, 'w:shd'), 'w:fill'));
    if (fill) p.shading = fill;
    const tabs = kids(kid(el, 'w:tabs'), 'w:tab').map((tb) => {
      const v = attr(tb, 'w:val', 'left');
      const o = { pos: pt(attr(tb, 'w:pos')) || 0, align: v === 'start' ? 'left' : v === 'end' ? 'right' : v === 'num' || v === 'bar' ? 'left' : v };
      const leader = attr(tb, 'w:leader');
      if (leader && leader !== 'none') o.leader = leader === 'middleDot' || leader === 'heavy' ? 'dot' : leader;
      return o;
    });
    if (tabs.length) p.tabs = tabs;
    if (toggle(kid(el, 'w:bidi'))) p.dir = 'rtl';
    const sp = kid(el, 'w:spacing');
    if (sp) {
      set('spaceBefore', pt(attr(sp, 'w:before')));
      set('spaceAfter', pt(attr(sp, 'w:after')));
      const line = attr(sp, 'w:line');
      if (line !== null && Number(line) > 0) {
        const rule = attr(sp, 'w:lineRule', 'auto');
        if (rule === 'exact' || rule === 'atLeast') { p.line = pt(line); p.lineRule = rule; } else { p.line = round(Number(line) / 240); p.lineRule = 'auto'; }
      }
    }
    const ind = kid(el, 'w:ind');
    if (ind) {
      set('indentLeft', pt(attr(ind, 'w:left') ?? attr(ind, 'w:start')));
      set('indentRight', pt(attr(ind, 'w:right') ?? attr(ind, 'w:end')));
      const hang = pt(attr(ind, 'w:hanging')), first = pt(attr(ind, 'w:firstLine'));
      if (hang !== undefined) p.indentFirst = -hang; else if (first !== undefined) p.indentFirst = first;
    }
    set('contextualSpacing', toggle(kid(el, 'w:contextualSpacing')));
    const jc = wval(el, 'w:jc');
    if (jc) p.align = { both: 'justify', distribute: 'justify', start: 'left', end: 'right', left: 'left', right: 'right', center: 'center' }[jc] || undefined;
    if (p.align === undefined) delete p.align;
    const ol = wval(el, 'w:outlineLvl');
    if (ol !== null && ol !== '') p.outlineLevel = Math.max(0, Math.min(9, parseInt(ol, 10) || 0));
    return p;
  }

  readStyles(root) {
    const styles = {};
    this.defaults = { rPr: {}, pPr: {} };
    this.styles = styles;
    if (!root) {
      this.styles = defaultStyles();
      this.defaults = defaultDefaults();
      this.defaultPara = 'Normal';
      return;
    }
    const dd = kid(root, 'w:docDefaults');
    this.defaults.rPr = this.rPr(path(dd, 'w:rPrDefault', 'w:rPr'));
    this.defaults.pPr = this.pPr(path(dd, 'w:pPrDefault', 'w:pPr'));
    delete this.defaults.rPr.charStyle;
    // Word's own fall-backs for a file that does not say: Times New Roman 10 pt, single spacing.
    if (!this.defaults.rPr.font) this.defaults.rPr.font = this.themeFonts.minor || 'Times New Roman';
    if (!this.defaults.rPr.size) this.defaults.rPr.size = 10;
    const pending = [];
    for (const s of kids(root, 'w:style')) {
      const id = attr(s, 'w:styleId');
      const type = attr(s, 'w:type', 'paragraph');
      if (!id || !['paragraph', 'character', 'table'].includes(type)) continue; // numbering styles are folded into the lists
      const rawName = wval(s, 'w:name') || id;
      const st = { id, name: prettyStyleName(rawName), type };
      if (toggle({ attrs: { 'w:val': attr(s, 'w:default', '0') } })) st.isDefault = true;
      if (attr(s, 'w:customStyle') === '1') st.custom = true;
      const based = wval(s, 'w:basedOn'), next = wval(s, 'w:next'), link = wval(s, 'w:link');
      if (based) st.basedOn = based;
      if (next) st.next = next;
      if (link) st.link = link;
      if (kid(s, 'w:semiHidden') || kid(s, 'w:hidden')) st.hidden = true;
      const pr = wval(s, 'w:uiPriority');
      if (pr !== null) st.uiPriority = Number(pr) || 0;
      if (type !== 'character') pending.push([st, kid(s, 'w:pPr')]);
      st.rPr = this.rPr(kid(s, 'w:rPr'));
      delete st.rPr.charStyle;
      const heading = /^heading (\d)$/i.exec(rawName);
      if (type === 'paragraph') st.headingHint = heading ? Number(heading[1]) : 0;
      if (type === 'table') {
        const tblPr = kid(s, 'w:tblPr');
        const tbl = {};
        const b = this.borders(kid(tblPr, 'w:tblBorders'), T_BORDERS);
        if (b) tbl.borders = b;
        const mar = kid(tblPr, 'w:tblCellMar');
        if (mar) tbl.cellPad = { top: pt(attr(kid(mar, 'w:top'), 'w:w')) || 0, left: pt(attr(kid(mar, 'w:left') || kid(mar, 'w:start'), 'w:w')) ?? 5.4, bottom: pt(attr(kid(mar, 'w:bottom'), 'w:w')) || 0, right: pt(attr(kid(mar, 'w:right') || kid(mar, 'w:end'), 'w:w')) ?? 5.4 };
        for (const c of kids(s, 'w:tblStylePr')) {
          const key = { firstRow: 'firstRow', lastRow: 'lastRow', firstCol: 'firstCol', lastCol: 'lastCol', band1Horz: 'bandRow' }[attr(c, 'w:type')];
          if (!key) continue;
          const cr = this.rPr(kid(c, 'w:rPr'));
          const cond = {};
          if (cr.bold !== undefined) cond.bold = cr.bold;
          if (cr.italic !== undefined) cond.italic = cr.italic;
          if (cr.color) cond.color = cr.color;
          const tcPr = kid(c, 'w:tcPr');
          const cb = this.borders(kid(tcPr, 'w:tcBorders'), T_BORDERS);
          if (cb) cond.borders = cb;
          const fill = normColor(attr(kid(tcPr, 'w:shd'), 'w:fill'));
          if (fill) cond.shading = fill;
          if (Object.keys(cond).length) tbl[key] = cond;
        }
        st.tbl = tbl;
      }
      styles[id] = st;
    }
    // Paragraph properties are read after the lists are known (they may name one): see readNumbering.
    this.pendingStylePPr = pending;
    const dflt = Object.values(styles).find((s) => s.type === 'paragraph' && s.isDefault);
    this.defaultPara = dflt ? dflt.id : (styles.Normal ? 'Normal' : null);
    if (!this.defaultPara) { styles.Normal = { id: 'Normal', name: 'Normal', type: 'paragraph', isDefault: true, pPr: {}, rPr: {} }; this.defaultPara = 'Normal'; }
  }

  finishStyles() {
    for (const [st, el] of this.pendingStylePPr || []) {
      st.pPr = this.pPr(el);
      delete st.pPr.checked;
      if (st.headingHint && st.pPr.outlineLevel === undefined) st.pPr.outlineLevel = st.headingHint - 1;
      delete st.headingHint;
    }
    this.pendingStylePPr = null;
    // The built-in styles every document offers, where the file does not bring its own.
    const have = new Set(Object.values(this.styles).map((s) => `${s.type}:${String(s.name).toLowerCase()}`));
    const fresh = defaultStyles();
    for (const s of Object.values(fresh)) {
      if (this.styles[s.id] || have.has(`${s.type}:${s.name.toLowerCase()}`)) continue;
      if (s.basedOn && !this.styles[s.basedOn]) s.basedOn = s.type === 'paragraph' ? this.defaultPara : undefined;
      if (s.next && !this.styles[s.next] && !fresh[s.next]) delete s.next;
      this.styles[s.id] = s;
    }
  }

  readNumbering(root) {
    this.numbering = {};
    this.numMap = new Map();   // numId in the file -> numId in the document
    this.checked = new Set();  // numIds in the file whose items are ticked checklist items
    if (root) {
      const abstracts = new Map();
      for (const a of kids(root, 'w:abstractNum')) abstracts.set(attr(a, 'w:abstractNumId'), a);
      const byStyleLink = new Map();
      for (const a of abstracts.values()) { const sl = wval(a, 'w:styleLink'); if (sl) byStyleLink.set(sl, a); }
      const level = (lvl, i) => {
        const fmt = wval(lvl, 'w:numFmt') || 'decimal';
        const rp = this.rPr(kid(lvl, 'w:rPr'));
        const ind = path(lvl, 'w:pPr', 'w:ind');
        const hang = pt(attr(ind, 'w:hanging')), first = pt(attr(ind, 'w:firstLine'));
        const L = {
          fmt, start: parseInt(wval(lvl, 'w:start') ?? '1', 10) || 0,
          text: fmt === 'bullet' ? bulletChar(wval(lvl, 'w:lvlText'), rp.font) : wval(lvl, 'w:lvlText') ?? '',
          indentLeft: pt(attr(ind, 'w:left') ?? attr(ind, 'w:start')) ?? 36 * (i + 1),
          hanging: hang !== undefined ? hang : first !== undefined ? -first : 18,
          align: wval(lvl, 'w:lvlJc') || 'left', suff: wval(lvl, 'w:suff') || 'tab',
        };
        if (kid(lvl, 'w:isLgl')) L.isLgl = true;
        const ps = wval(lvl, 'w:pStyle');
        if (ps) L.pStyle = ps;
        const keep = {};
        if (rp.bold !== undefined) keep.bold = rp.bold;
        if (rp.italic !== undefined) keep.italic = rp.italic;
        if (rp.color) keep.color = rp.color;
        if (rp.size) keep.size = rp.size;
        if (fmt !== 'bullet' && rp.font) keep.font = rp.font;
        if (Object.keys(keep).length) L.rPr = keep;
        return L;
      };
      const levelsOf = (a) => {
        const link = wval(a, 'w:numStyleLink');
        if (link && byStyleLink.has(link)) a = byStyleLink.get(link);
        const out = [];
        for (const lvl of kids(a, 'w:lvl')) { const i = parseInt(attr(lvl, 'w:ilvl', '0'), 10) || 0; if (i >= 0 && i < 9) out[i] = level(lvl, i); }
        for (let i = 0; i < 9; i++) if (!out[i]) out[i] = out[i - 1] ? { ...out[i - 1], indentLeft: out[i - 1].indentLeft + 36 } : { fmt: 'decimal', start: 1, text: `%${i + 1}.`, indentLeft: 36 * (i + 1), hanging: 18, align: 'left', suff: 'tab' };
        return out;
      };
      const firstOfAbstract = new Map();
      for (const num of kids(root, 'w:num')) {
        const numId = attr(num, 'w:numId');
        const absId = wval(num, 'w:abstractNumId');
        const abs = abstracts.get(absId);
        if (!numId || !abs) continue;
        const overrides = kids(num, 'w:lvlOverride');
        // Lists that share a definition and do not restart continue each other's numbers.
        if (!overrides.length && firstOfAbstract.has(absId)) { this.numMap.set(numId, firstOfAbstract.get(absId)); continue; }
        const levels = levelsOf(abs);
        for (const ov of overrides) {
          const i = parseInt(attr(ov, 'w:ilvl', '0'), 10) || 0;
          if (i < 0 || i > 8) continue;
          const lvl = kid(ov, 'w:lvl');
          if (lvl) levels[i] = level(lvl, i);
          const so = wval(ov, 'w:startOverride');
          if (so !== null) levels[i] = { ...levels[i], start: parseInt(so, 10) || 0 };
        }
        const allBullets = levels.every((L) => L.fmt === 'bullet');
        const def = { kind: allBullets ? 'bullet' : 'number', levels };
        if (allBullets && /^[☐☑☒]$/.test(levels[0].text)) def.kind = 'check';
        if (levels.some((L) => L.pStyle)) def.headings = true;
        this.numbering[numId] = def;
        this.numMap.set(numId, numId);
        if (!overrides.length) firstOfAbstract.set(absId, numId);
      }
      // Ticked checklist items were written as a twin list: fold them back into the list they belong to.
      for (const [twin, base] of this.checkTwins) {
        if (!this.numbering[twin] || !this.numbering[base]) continue;
        delete this.numbering[twin];
        this.numMap.set(twin, base);
        this.checked.add(twin);
      }
      for (const [numId, def] of Object.entries(this.numbering)) {
        if (def.kind === 'check' && def.levels[0].text !== '☐') { this.checked.add(numId); def.levels = def.levels.map((L) => ({ ...L, text: '☐' })); }
      }
    }
    this.finishStyles();
  }

  readComments(name, extName) {
    const root = this.xml(name);
    if (!root) return;
    const byPara = new Map();
    for (const c of kids(root, 'w:comment')) {
      const id = `c${attr(c, 'w:id')}`;
      const paras = descendants(c, 'w:p');
      const textOut = paras.map((p) => descendants(p, 'w:t').map(textOf).join('')).join('\n').trim();
      this.comments[id] = { id, author: attr(c, 'w:author', '') || 'Unknown', initials: attr(c, 'w:initials', ''), date: attr(c, 'w:date') || null, text: textOut, done: false, parent: null };
      for (const p of paras) { const pid = attr(p, 'w14:paraId'); if (pid) byPara.set(pid, id); }
    }
    const ext = this.xml(extName);
    for (const e of kids(ext, 'w15:commentEx')) {
      const id = byPara.get(attr(e, 'w15:paraId'));
      if (!id) continue;
      if (attr(e, 'w15:done') === '1') this.comments[id].done = true;
      const parent = byPara.get(attr(e, 'w15:paraIdParent'));
      if (parent && parent !== id) this.comments[id].parent = parent;
    }
  }

  // ---- sections ---------------------------------------------------------------------
  sectionAttrs(sectPr, prev, first) {
    const a = defaultSection();
    if (prev) { a.page = { ...prev.page }; a.margins = { ...prev.margins }; }
    if (!sectPr) return a;
    const sz = kid(sectPr, 'w:pgSz');
    if (sz) {
      const w = pt(attr(sz, 'w:w')), h = pt(attr(sz, 'w:h'));
      if (w > 20 && h > 20) a.page = { w, h };
    } else if (!prev) a.page = { w: 612, h: 792 };
    const mar = kid(sectPr, 'w:pgMar');
    if (mar) {
      for (const k of ['top', 'right', 'bottom', 'left', 'header', 'footer', 'gutter']) { const v = pt(attr(mar, `w:${k}`)); if (v !== undefined) a.margins[k] = Math.abs(v); }
    }
    const cols = kid(sectPr, 'w:cols');
    if (cols) a.cols = { count: Math.max(1, Math.min(6, parseInt(attr(cols, 'w:num', '1'), 10) || 1)), gap: pt(attr(cols, 'w:space')) ?? 36, sep: !!toggle({ attrs: { 'w:val': attr(cols, 'w:sep', '0') } }) };
    a.titlePage = !!toggle(kid(sectPr, 'w:titlePg'));
    const type = wval(sectPr, 'w:type');
    if (type && ['continuous', 'evenPage', 'oddPage', 'nextColumn'].includes(type)) a.breakType = type === 'nextColumn' ? 'nextPage' : type;
    const num = kid(sectPr, 'w:pgNumType');
    if (num) a.pageNum = { fmt: attr(num, 'w:fmt', 'decimal'), start: attr(num, 'w:start') !== null ? parseInt(attr(num, 'w:start'), 10) || 0 : null };
    const va = wval(sectPr, 'w:vAlign');
    if (va && va !== 'top') a.vAlign = va;
    for (const [tag, key] of [['w:headerReference', 'headers'], ['w:footerReference', 'footers']]) {
      for (const ref of kids(sectPr, tag)) {
        const type2 = attr(ref, 'w:type', 'default');
        const rel = this.mainRels[attr(ref, 'r:id')];
        if (!rel || !['default', 'first', 'even'].includes(type2)) continue;
        a[key][type2] = this.headerFooter(rel.target);
      }
    }
    if (first) {
      const pb = kid(sectPr, 'w:pgBorders');
      const side = pb && (kid(pb, 'w:top') || kid(pb, 'w:left') || kid(pb, 'w:bottom') || kid(pb, 'w:right'));
      const b = this.border(side);
      if (b && b.style !== 'none') this.settings.pageBorder = { style: b.style, width: b.width, color: b.color };
    }
    return a;
  }
  headerFooter(partName) {
    const root = this.xml(partName);
    if (!root) return [];
    const story = this.story(partName, this.rels(partName), false);
    const blocks = [];
    this.blocksFrom(root, story, (b) => blocks.push(b), () => {}, () => {});
    this.flushFields(story, (b) => blocks.push(b));
    return blocks;
  }
  notes(kind) {
    if (this.noteCache[kind]) return this.noteCache[kind];
    const map = new Map();
    this.noteCache[kind] = map;
    const name = this.noteParts[kind];
    const root = this.xml(name);
    if (!root) return map;
    const rels = this.rels(name);
    for (const n of kids(root, `w:${kind}`)) {
      const type = attr(n, 'w:type');
      if (type && type !== 'normal') continue;
      const story = this.story(name, rels, false);
      story.inNote = true;
      const blocks = [];
      this.blocksFrom(n, story, (b) => blocks.push(b), () => {}, () => {});
      this.flushFields(story, (b) => blocks.push(b));
      // the space Word puts after the note's own number is not part of the text
      const firstP = blocks.find((b) => b.type === 'paragraph');
      if (firstP && firstP.content && firstP.content[0] && firstP.content[0].type === 'text') {
        const t0 = firstP.content[0];
        if (/^\s/.test(t0.text)) { t0.text = t0.text.replace(/^\s+/, ''); if (!t0.text) firstP.content.shift(); }
        if (!firstP.content.length) delete firstP.content;
      }
      map.set(attr(n, 'w:id'), blocks.filter((b) => b.type === 'paragraph'));
    }
    return map;
  }

  // ---- stories: body, headers, footers, notes ---------------------------------------------
  story(partName, rels, isBody) { return { partName, rels, isBody, fields: [], comments: new Set(), inNote: false }; }

  /** Field results that were still being gathered when the story ended are put out as plain content. */
  flushFields(story, emit) {
    if (!story.fields.length) return;
    const toc = story.fields[0].toc;
    if (toc) emit(this.tocNode(story.fields[0], story));
    story.fields = [];
  }

  blocksFrom(container, story, emit, endSection, lastSection) {
    for (const el of container.children) {
      if (typeof el === 'string') continue;
      switch (el.name) {
        case 'w:p': this.paragraph(el, story, emit, endSection); break;
        case 'w:tbl': { const tbl = this.table(el, story); if (tbl) { if (story.fields.length && story.fields[0].toc) break; emit(tbl); } break; }
        case 'w:sdt': {
          const content = kid(el, 'w:sdtContent');
          if (!content) break;
          const gallery = attr(path(el, 'w:sdtPr', 'w:docPartObj', 'w:docPartGallery'), 'w:val', '');
          const wasToc = story.tocBox;
          if (/table of contents/i.test(gallery)) story.tocBox = { title: '' };
          this.blocksFrom(content, story, emit, endSection, lastSection);
          story.tocBox = wasToc;
          break;
        }
        case 'w:customXml': case 'w:smartTag': case 'w:ins': case 'w:moveTo': this.blocksFrom(el, story, emit, endSection, lastSection); break;
        case 'mc:AlternateContent': { const pick = kid(el, 'mc:Choice') || kid(el, 'mc:Fallback'); if (pick) this.blocksFrom(pick, story, emit, endSection, lastSection); break; }
        case 'w:sectPr': lastSection(el); break;
        case 'w:altChunk': this.warnings.add('Content linked from another file was left out.'); break;
        default: break;
      }
    }
  }

  paragraph(el, story, emit, endSection) {
    const pPrEl = kid(el, 'w:pPr');
    const styleRaw = wval(pPrEl, 'w:pStyle');
    const style = styleRaw && this.styles[styleRaw] && this.styles[styleRaw].type === 'paragraph' ? styleRaw : this.defaultPara;
    const pPr = this.pPr(pPrEl);
    const markPr = kid(pPrEl, 'w:rPr');
    let track = null;
    for (const kind of ['ins', 'del']) {
      const tEl = kid(markPr, `w:${kind}`);
      if (tEl) track = { type: kind, author: attr(tEl, 'w:author', '') || 'Unknown', date: attr(tEl, 'w:date') || null };
    }
    const sectPr = kid(pPrEl, 'w:sectPr');
    const ctx = { story, out: [], after: [], base: [], link: null, track: null };
    const tocBefore = story.fields.length > 0 && story.fields[0].toc;
    this.inline(el, ctx);
    const tocNow = story.fields.length > 0 && story.fields[0].toc;

    // A contents list is a field that runs over many paragraphs: its lines become one node.
    if (tocBefore || tocNow || ctx.tocEnded) {
      const frame = tocNow ? story.fields[0] : ctx.tocEnded;
      if (frame) {
        const line = this.tocLine(ctx.tocLine || [], style);
        if (line) frame.entries.push(line);
        if (ctx.tocEnded) emit(this.tocNode(frame, story));
      }
      if (sectPr) endSection(sectPr, false);
      return;
    }
    // The heading Word puts above a contents list belongs to the list.
    if (story.tocBox && !story.tocBox.done && /^toc heading$/i.test((this.styles[styleRaw] || {}).name || '')) {
      story.tocBox.title = ctx.out.map((n) => (n.type === 'text' ? n.text : '')).join('').trim();
      return;
    }
    // Results of an unfinished field (other than a contents list) stay where they were typed.
    if (story.fields.length) {
      for (const f of story.fields) { ctx.out.push(...f.result); f.result = []; f.passthrough = true; }
    }

    const make = (content) => {
      const node = { type: 'paragraph', attrs: { style, pPr: { ...pPr }, track: null } };
      if (content.length) node.content = mergeText(content);
      return node;
    };
    // Page and column breaks split the paragraph: the break becomes a block of its own.
    const parts = [[]];
    const breaks = [];
    for (const n of ctx.out) {
      if (n.type === 'hard_break' && n.attrs && (n.attrs.kind === 'page' || n.attrs.kind === 'column')) { breaks.push(n.attrs.kind); parts.push([]); } else parts[parts.length - 1].push(n);
    }
    const blocks = [];
    parts.forEach((content, i) => {
      const lastPart = i === parts.length - 1;
      if (content.length || (parts.length === 1) || (i === 0 && pPr.numbering)) {
        const node = make(content);
        if (i > 0) { delete node.attrs.pPr.pageBreakBefore; delete node.attrs.pPr.spaceBefore; }
        blocks.push(node);
      }
      if (!lastPart) blocks.push({ type: 'page_break', attrs: { kind: breaks[i] } });
    });
    const lastBlock = blocks[blocks.length - 1];
    if (lastBlock && lastBlock.type === 'paragraph') lastBlock.attrs.track = track;
    for (const b of blocks) emit(b);
    for (const b of ctx.after) emit(b);
    if (sectPr) {
      const only = blocks.length === 1 && blocks[0].type === 'paragraph' && !blocks[0].content && !ctx.after.length;
      endSection(sectPr, only && Object.keys(pPr).length === 0 && style === this.defaultPara);
    }
  }

  tocLine(nodes, style) {
    const textOut = nodes.map((n) => (n.type === 'text' ? n.text : n.type === 'tab' ? '\t' : n.type === 'field' ? n.attrs.text || '' : '')).join('');
    if (!textOut.trim()) return null;
    const cut = textOut.lastIndexOf('\t');
    const label = (cut < 0 ? textOut : textOut.slice(0, cut)).replace(/\t/g, ' ').trim();
    const page = cut < 0 ? '' : textOut.slice(cut + 1).trim();
    const m = /(\d)$/.exec(this.styles[style] ? this.styles[style].name || style : style);
    return { level: m ? Number(m[1]) : 1, text: label, page: /^\d+$/.test(page) ? Number(page) : page };
  }
  tocNode(frame, story) {
    const m = /\\o\s*"?(\d)\s*-\s*(\d)"?/.exec(frame.instr);
    const min = m ? Number(m[1]) : 1, max = m ? Number(m[2]) : 3;
    let title = '';
    if (story && story.tocBox) { title = story.tocBox.title || ''; story.tocBox.done = true; }
    return { type: 'toc', attrs: { min, max, title, entries: frame.entries.map((e) => ({ ...e, level: Math.max(1, Math.min(9, e.level + min - 1)) })) } };
  }

  /** Read inline content from `el` into ctx.out. */
  inline(el, ctx) {
    const { story } = ctx;
    for (const c of el.children) {
      if (typeof c === 'string') continue;
      switch (c.name) {
        case 'w:r': this.run(c, ctx); break;
        case 'w:hyperlink': {
          const rel = story.rels[attr(c, 'r:id')];
          const anchor = attr(c, 'w:anchor');
          const href = rel && rel.external ? rel.target : anchor ? `#${anchor}` : null;
          const prev = ctx.link;
          if (href) ctx.link = { href, title: attr(c, 'w:tooltip') || null };
          this.inline(c, ctx);
          ctx.link = prev;
          break;
        }
        case 'w:ins': case 'w:moveTo': case 'w:del': case 'w:moveFrom': {
          const kind = c.name === 'w:ins' || c.name === 'w:moveTo' ? 'ins' : 'del';
          const prev = ctx.track;
          ctx.track = { ...(prev || {}), [kind]: { author: attr(c, 'w:author', '') || 'Unknown', date: attr(c, 'w:date') || null } };
          this.inline(c, ctx);
          ctx.track = prev;
          break;
        }
        case 'w:fldSimple': {
          const sub = { ...ctx, out: [] };
          this.inline(c, sub);
          this.emitField(ctx, attr(c, 'w:instr', ''), sub.out);
          break;
        }
        case 'w:sdt': { const content = kid(c, 'w:sdtContent'); if (content) this.inline(content, ctx); break; }
        case 'w:smartTag': case 'w:customXml': case 'w:dir': case 'w:bdo': this.inline(c, ctx); break;
        case 'w:bookmarkStart': {
          const name = attr(c, 'w:name', '');
          if (name && !name.startsWith('_') && !story.inNote) this.push(ctx, { type: 'bookmark', attrs: { name } }, []);
          break;
        }
        case 'w:commentRangeStart': if (this.comments[`c${attr(c, 'w:id')}`]) story.comments.add(`c${attr(c, 'w:id')}`); break;
        case 'w:commentRangeEnd': story.comments.delete(`c${attr(c, 'w:id')}`); break;
        case 'm:oMath': case 'm:oMathPara': {
          const s = descendants(c, 'm:t').map(textOf).join('');
          if (s) { this.push(ctx, { type: 'text', text: s }, rPrToMarks({ italic: true })); this.warnings.add('Equations were brought in as plain text.'); }
          break;
        }
        case 'mc:AlternateContent': { const pick = kid(c, 'mc:Choice') || kid(c, 'mc:Fallback'); if (pick) this.inline(pick, ctx); break; }
        default: break;
      }
    }
  }

  /** Put an inline node out, with the marks that apply where it stands (link, tracked change, comments). */
  push(ctx, node, marks) {
    const { story } = ctx;
    const all = [...marks];
    if (ctx.link) all.push(mark('link', { href: ctx.link.href, title: ctx.link.title }));
    if (ctx.track && ctx.track.ins) all.push(mark('ins', ctx.track.ins));
    if (ctx.track && ctx.track.del) all.push(mark('del', ctx.track.del));
    if (story.isBody) for (const id of story.comments) all.push(mark('comment', { id }));
    const out = all.length ? { ...node, marks: all } : node;
    const top = story.fields[story.fields.length - 1];
    if (top && !top.passthrough) {
      if (top.phase === 'result') top.result.push(out);
      if (story.fields[0].toc && story.fields.length === 1) (ctx.tocLine ||= []).push(out);
      return;
    }
    ctx.out.push(out);
  }

  run(el, ctx) {
    const { story } = ctx;
    const r = this.rPr(kid(el, 'w:rPr'));
    // Links are shown as links already; their character style would only repeat that.
    if (ctx.link && r.charStyle && /hyperlink/i.test((this.styles[r.charStyle] || {}).name || r.charStyle)) delete r.charStyle;
    if (r.charStyle && !(this.styles[r.charStyle] && this.styles[r.charStyle].type === 'character')) delete r.charStyle;
    let marks = null;
    const m = () => (marks ||= rPrToMarks(r));
    for (const c of el.children) {
      if (typeof c === 'string') continue;
      const top = story.fields[story.fields.length - 1];
      switch (c.name) {
        case 'w:t': case 'w:delText': {
          const s = textOf(c);
          if (s) this.push(ctx, { type: 'text', text: s }, m());
          break;
        }
        case 'w:tab': case 'w:ptab': this.push(ctx, { type: 'tab' }, m()); break;
        case 'w:br': case 'w:cr': {
          const type = c.name === 'w:cr' ? null : attr(c, 'w:type');
          if ((type === 'page' || type === 'column') && story.isBody && !ctx.inCell) this.push(ctx, { type: 'hard_break', attrs: { kind: type } }, []);
          else if (type !== 'page' && type !== 'column') this.push(ctx, { type: 'hard_break', attrs: { kind: 'line' } }, m());
          break;
        }
        case 'w:noBreakHyphen': this.push(ctx, { type: 'text', text: '‑' }, m()); break;
        case 'w:softHyphen': this.push(ctx, { type: 'text', text: '­' }, m()); break;
        case 'w:sym': {
          const code = parseInt(attr(c, 'w:char', '0'), 16);
          const ch = String.fromCodePoint(code >= 0xf000 && code <= 0xf0ff ? code : code || 0x2022);
          this.push(ctx, { type: 'text', text: SYMBOLS[ch] || (code >= 0xf000 && code <= 0xf0ff ? String.fromCodePoint(code - 0xf000) : ch) }, m());
          break;
        }
        case 'w:fldChar': {
          const type = attr(c, 'w:fldCharType');
          if (type === 'begin') story.fields.push({ instr: '', phase: 'instr', result: [], marks: m(), entries: [], toc: false, ctxLink: ctx.link });
          else if (type === 'separate' && top) {
            top.phase = 'result';
            if (story.fields.length === 1 && /^\s*TOC\b/i.test(top.instr) && story.isBody) top.toc = true;
          } else if (type === 'end' && top) {
            story.fields.pop();
            if (top.toc) { ctx.tocEnded = top; break; }
            if (top.passthrough) break;
            if (top.phase === 'instr' && /^\s*TOC\b/i.test(top.instr) && story.isBody && !story.fields.length) { ctx.tocEnded = top; break; }
            this.emitField(ctx, top.instr, top.result, top.marks);
          }
          break;
        }
        case 'w:instrText': case 'w:delInstrText': if (top && top.phase === 'instr') top.instr += textOf(c); break;
        case 'w:footnoteReference': case 'w:endnoteReference': {
          const kind = c.name === 'w:footnoteReference' ? 'footnote' : 'endnote';
          if (story.inNote || !story.isBody) break;
          const content = this.notes(kind).get(attr(c, 'w:id'));
          if (content) {
            const keep = { ...r };
            delete keep.charStyle; delete keep.vert;
            this.push(ctx, { type: 'note', attrs: { kind, content } }, rPrToMarks(keep));
          }
          break;
        }
        case 'w:drawing': this.drawing(c, ctx, m()); break;
        case 'w:pict': case 'w:object': this.vml(c, ctx, m()); break;
        case 'mc:AlternateContent': {
          const choice = kid(c, 'mc:Choice'), fallback = kid(c, 'mc:Fallback');
          const pick = choice && descendants(choice, 'w:drawing').length ? choice : fallback || choice;
          if (pick) this.run({ name: 'w:r', attrs: {}, children: [kid(el, 'w:rPr'), ...pick.children].filter(Boolean) }, ctx);
          break;
        }
        default: break;
      }
    }
  }

  emitField(ctx, instr, result, marksIn) {
    const s = String(instr || '').trim();
    const link = /^HYPERLINK\s+(?:\\l\s+)?"([^"]*)"/i.exec(s);
    if (link) {
      const href = /^HYPERLINK\s+\\l/i.test(s) ? `#${link[1]}` : link[1];
      for (const n of result) {
        const marks = (n.marks || []).filter((mk) => mk.type !== 'link' && !(mk.type === 'charStyle' && /hyperlink/i.test(mk.attrs.id)));
        marks.push(mark('link', { href, title: null }));
        this.pushRaw(ctx, { ...n, marks });
      }
      return;
    }
    const word = (s.split(/\s+/)[0] || '').toUpperCase();
    // Fields whose result is ordinary content keep that content as it is.
    if (!s || result.some((n) => n.type === 'image' || n.type === 'note') || ['INCLUDEPICTURE', 'SHAPE', 'FORMTEXT', 'MACROBUTTON', 'QUOTE', 'EQ'].includes(word)) {
      for (const n of result) this.pushRaw(ctx, n);
      return;
    }
    const shown = result.map((n) => (n.type === 'text' ? n.text : n.type === 'tab' ? '\t' : n.type === 'field' ? n.attrs.text || '' : '')).join('');
    const firstText = result.find((n) => n.type === 'text' || n.type === 'field');
    const marks = (firstText && firstText.marks) || marksIn || [];
    const node = { type: 'field', attrs: parseInstruction(s, shown) };
    this.pushRaw(ctx, marks.length ? { ...node, marks: marks.filter((mk) => mk.type !== 'link' || ctx.link) } : node, true);
  }
  /** Put out a node that already carries its marks (from a field result). */
  pushRaw(ctx, node, addContext = false) {
    const { story } = ctx;
    let out = node;
    if (addContext) {
      const have = new Set((node.marks || []).map((mk) => mk.type));
      const extra = [];
      if (ctx.link && !have.has('link')) extra.push(mark('link', { href: ctx.link.href, title: ctx.link.title }));
      if (ctx.track && ctx.track.ins && !have.has('ins')) extra.push(mark('ins', ctx.track.ins));
      if (ctx.track && ctx.track.del && !have.has('del')) extra.push(mark('del', ctx.track.del));
      if (story.isBody && !have.has('comment')) for (const id of story.comments) extra.push(mark('comment', { id }));
      if (extra.length) out = { ...node, marks: [...(node.marks || []), ...extra] };
    }
    const top = story.fields[story.fields.length - 1];
    if (top && !top.passthrough) {
      if (top.phase === 'result') top.result.push(out);
      if (story.fields[0].toc && story.fields.length === 1) (ctx.tocLine ||= []).push(out);
      return;
    }
    ctx.out.push(out);
  }

  imageSrc(story, rid) {
    const rel = story.rels[rid];
    if (!rel || rel.external || !this.has(rel.target)) return null;
    const ext = rel.target.split('.').pop().toLowerCase();
    return `data:${MIME[ext] || 'application/octet-stream'};base64,${bytesToBase64(this.files[rel.target])}`;
  }
  drawing(el, ctx, marks) {
    const { story } = ctx;
    const box = kid(el, 'wp:inline') || kid(el, 'wp:anchor');
    if (!box) return;
    const blip = descendants(box, 'a:blip')[0];
    const ext = kid(box, 'wp:extent');
    const docPr = kid(box, 'wp:docPr');
    if (blip && attr(blip, 'r:embed')) {
      const src = this.imageSrc(story, attr(blip, 'r:embed'));
      if (!src) return;
      const a = { src, w: emuPt(attr(ext, 'cx')) || 72, h: emuPt(attr(ext, 'cy')) || 72, alt: attr(docPr, 'descr') || '', title: attr(docPr, 'title') || '', name: attr(docPr, 'name') || '', wrap: 'inline', rot: 0, border: null };
      const xfrm = descendants(box, 'a:xfrm')[0];
      if (xfrm && attr(xfrm, 'rot')) a.rot = Math.round((Number(attr(xfrm, 'rot')) || 0) / 60000);
      if (box.name === 'wp:anchor' && (kid(box, 'wp:wrapSquare') || kid(box, 'wp:wrapTight') || kid(box, 'wp:wrapThrough'))) {
        const posH = kid(box, 'wp:positionH');
        const align = textOf(kid(posH, 'wp:align')).trim();
        const off = emuPt(textOf(kid(posH, 'wp:posOffset')).trim());
        a.wrap = align === 'right' || (!align && off > 200) ? 'right' : 'left';
      }
      this.push(ctx, { type: 'image', attrs: a }, marks.filter((mk) => mk.type === 'link'));
      return;
    }
    // A text box or shape: keep its text, as paragraphs after this one.
    const txbx = descendants(box, 'w:txbxContent');
    if (txbx.length) {
      for (const tb of txbx) {
        const sub = this.story(story.partName, story.rels, false);
        this.blocksFrom(tb, sub, (b) => ctx.after.push(b), () => {}, () => {});
      }
      this.warnings.add('Text boxes were brought in as ordinary paragraphs.');
      return;
    }
    if (descendants(box, 'c:chart').length || /chart/.test(JSON.stringify(attr(descendants(box, 'a:graphicData')[0], 'uri') || ''))) this.warnings.add('Charts were left out.');
    else this.warnings.add('Shapes and diagrams were left out.');
  }
  vml(el, ctx, marks) {
    const { story } = ctx;
    const shapes = [...descendants(el, 'v:shape'), ...descendants(el, 'v:rect')];
    for (const sh of shapes) {
      const tp = kid(sh, 'v:textpath');
      if (tp && /watermark/i.test(attr(sh, 'id', ''))) {
        if (attr(tp, 'string')) this.settings.watermark = { text: attr(tp, 'string'), color: normColor(attr(sh, 'fillcolor')) || '#C0C0C0', diagonal: /rotation:\s*315/.test(attr(sh, 'style', '')) };
        continue;
      }
      const img = kid(sh, 'v:imagedata');
      if (img && attr(img, 'r:id')) {
        const src = this.imageSrc(story, attr(img, 'r:id'));
        if (!src) continue;
        const style = attr(sh, 'style', '');
        const dim = (name) => { const mm = new RegExp(`(?:^|;)\\s*${name}:\\s*([\\d.]+)(pt|in|px|cm|mm)?`).exec(style); if (!mm) return 72; const v = Number(mm[1]); return { in: v * 72, px: v * 0.75, cm: v * 28.35, mm: v * 2.835 }[mm[2]] ?? v; };
        this.push(ctx, { type: 'image', attrs: { src, w: round(dim('width')), h: round(dim('height')), alt: attr(img, 'o:title') || '', title: '', name: '', wrap: 'inline', rot: 0, border: null } }, marks.filter((mk) => mk.type === 'link'));
        continue;
      }
      for (const tb of descendants(sh, 'w:txbxContent')) {
        const sub = this.story(story.partName, story.rels, false);
        this.blocksFrom(tb, sub, (b) => ctx.after.push(b), () => {}, () => {});
        this.warnings.add('Text boxes were brought in as ordinary paragraphs.');
      }
    }
  }

  // ---- tables ---------------------------------------------------------------------
  table(el, story) {
    const tblPr = kid(el, 'w:tblPr');
    const a = { style: null, align: null, width: null, indent: 0, borders: null, look: { ...TABLE_LOOK } };
    const st = wval(tblPr, 'w:tblStyle');
    if (st && this.styles[st] && this.styles[st].type === 'table') a.style = st;
    const jc = wval(tblPr, 'w:jc');
    if (jc === 'center' || jc === 'right' || jc === 'end') a.align = jc === 'end' ? 'right' : jc;
    const tw = kid(tblPr, 'w:tblW');
    if (tw) {
      const type = attr(tw, 'w:type'), v = attr(tw, 'w:w', '0');
      if (type === 'pct') a.width = { type: 'pct', value: /%$/.test(v) ? parseFloat(v) : Number(v) / 50 };
      else if (type === 'dxa' && Number(v) > 0) a.width = { type: 'pt', value: pt(v) };
    }
    const ind = pt(attr(kid(tblPr, 'w:tblInd'), 'w:w'));
    if (ind) a.indent = ind;
    a.borders = this.borders(kid(tblPr, 'w:tblBorders'), T_BORDERS) || null;
    const look = kid(tblPr, 'w:tblLook');
    if (look) {
      const bits = parseInt(attr(look, 'w:val', '0'), 16) || 0;
      const flag = (name, bit, invert) => { const v = attr(look, name); const on = v !== null ? !OFF.has(v) : !!(bits & bit); return invert ? !on : on; };
      a.look = { firstRow: flag('w:firstRow', 0x20), lastRow: flag('w:lastRow', 0x40), firstCol: flag('w:firstColumn', 0x80), lastCol: flag('w:lastColumn', 0x100), bandRow: flag('w:noHBand', 0x200, true), bandCol: flag('w:noVBand', 0x400, true) };
    }
    const grid = kids(kid(el, 'w:tblGrid'), 'w:gridCol').map((g) => Math.max(8, Math.round((Number(attr(g, 'w:w')) || 0) / 15)));
    const rows = [];
    const open = []; // per grid column: the cell above that a merged cell continues
    for (const tr of kids(el, 'w:tr')) {
      const trPr = kid(tr, 'w:trPr');
      const ra = { height: null, heightRule: 'atLeast', header: !!toggle(kid(trPr, 'w:tblHeader')), cantSplit: !!toggle(kid(trPr, 'w:cantSplit')) };
      const hEl = kid(trPr, 'w:trHeight');
      if (hEl && pt(attr(hEl, 'w:val'))) { ra.height = pt(attr(hEl, 'w:val')); ra.heightRule = attr(hEl, 'w:hRule') === 'exact' ? 'exact' : 'atLeast'; }
      const cells = [];
      let col = parseInt(wval(trPr, 'w:gridBefore') || '0', 10) || 0;
      if (col > 0) cells.push(blankCell(col, grid, 0, this.defaultPara));
      const tcs = [];
      const collect = (parent) => { for (const c of parent.children) { if (typeof c === 'string') continue; if (c.name === 'w:tc') tcs.push(c); else if (c.name === 'w:sdt') { const cc = kid(c, 'w:sdtContent'); if (cc) collect(cc); } else if (c.name === 'w:ins' || c.name === 'w:customXml') collect(c); } };
      collect(tr);
      for (const tc of tcs) {
        const tcPr = kid(tc, 'w:tcPr');
        const span = Math.max(1, parseInt(wval(tcPr, 'w:gridSpan') || '1', 10) || 1);
        const vm = kid(tcPr, 'w:vMerge');
        const cont = vm && attr(vm, 'w:val', 'continue') !== 'restart';
        if (cont && open[col]) {
          open[col].attrs.rowspan += 1;
          for (let k = 1; k < span; k++) open[col + k] = open[col];
          col += span;
          continue;
        }
        const blocks = [];
        const sub = { ...story, fields: [], inCell: true };
        this.cellBlocks(tc, sub, blocks);
        if (!blocks.length || blocks[blocks.length - 1].type !== 'paragraph') blocks.push(emptyPara(this.defaultPara));
        const ca = { colspan: span, rowspan: 1, colwidth: null, bg: null, borders: null, valign: 'top' };
        const widths = grid.slice(col, col + span);
        if (widths.length === span && widths.every((w) => w > 0)) ca.colwidth = widths;
        else { const w = Number(attr(kid(tcPr, 'w:tcW'), 'w:w')); if (attr(kid(tcPr, 'w:tcW'), 'w:type') === 'dxa' && w > 0) ca.colwidth = new Array(span).fill(Math.max(8, Math.round(w / 15 / span))); }
        const fill = normColor(attr(kid(tcPr, 'w:shd'), 'w:fill'));
        if (fill) ca.bg = fill;
        ca.borders = this.borders(kid(tcPr, 'w:tcBorders'), T_BORDERS) || null;
        const va = wval(tcPr, 'w:vAlign');
        if (va === 'center') ca.valign = 'middle'; else if (va === 'bottom') ca.valign = 'bottom';
        const cell = { type: 'table_cell', attrs: ca, content: blocks };
        cells.push(cell);
        for (let k = 0; k < span; k++) open[col + k] = vm ? cell : null;
        col += span;
      }
      for (let k = col; k < open.length; k++) open[k] = null;
      rows.push({ type: 'table_row', attrs: ra, content: cells, width: col });
    }
    if (!rows.length) return null;
    // Every row must cover the same number of columns.
    const nCols = Math.max(grid.length, ...rows.map((r) => r.width));
    const covered = rows.map(() => new Array(nCols).fill(false));
    rows.forEach((row, r) => {
      let col = 0;
      for (const cell of row.content) {
        while (col < nCols && covered[r][col]) col++;
        cell.attrs.rowspan = Math.min(cell.attrs.rowspan, rows.length - r);
        for (let d = 0; d < cell.attrs.rowspan; d++) for (let k = 0; k < cell.attrs.colspan && col + k < nCols; k++) covered[r + d][col + k] = true;
        col += cell.attrs.colspan;
      }
    });
    rows.forEach((row, r) => {
      const missing = covered[r].filter((v) => !v).length;
      if (missing > 0) row.content.push(blankCell(missing, grid, nCols - missing, this.defaultPara));
      delete row.width;
    });
    for (let r = rows.length - 1; r >= 0; r--) if (!rows[r].content.length) rows.splice(r, 1);
    if (!rows.length) return null;
    return { type: 'table', attrs: a, content: rows };
  }
  cellBlocks(tc, story, blocks) {
    this.blocksFrom(tc, story, (b) => { if (b.type !== 'page_break' && b.type !== 'toc') blocks.push(b); }, () => {}, () => {});
  }
}

const T_BORDERS = [['w:top', 'top'], ['w:left', 'left'], ['w:start', 'left'], ['w:bottom', 'bottom'], ['w:right', 'right'], ['w:end', 'right'], ['w:insideH', 'insideH'], ['w:insideV', 'insideV']];
const emptyPara = (style) => ({ type: 'paragraph', attrs: { style: style || 'Normal', pPr: {}, track: null } });
function blankCell(span, grid, col, style) {
  const widths = grid.slice(col, col + span);
  return { type: 'table_cell', attrs: { colspan: span, rowspan: 1, colwidth: widths.length === span && widths.every((w) => w > 0) ? widths : null, bg: null, borders: null, valign: 'top' }, content: [emptyPara(style)] };
}
/** Join neighbouring text nodes that carry the same marks (Word splits runs for many reasons). */
function mergeText(nodes) {
  const out = [];
  for (const n of nodes) {
    const prev = out[out.length - 1];
    if (prev && prev.type === 'text' && n.type === 'text' && sameMarks(prev.marks, n.marks)) prev.text += n.text;
    else out.push(n.type === 'text' ? { ...n } : n);
  }
  return out;
}
function sameMarks(a, b) {
  a = a || []; b = b || [];
  if (a.length !== b.length) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
