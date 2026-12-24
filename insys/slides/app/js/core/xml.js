// A small XML reader and writer, enough for the parts of a PowerPoint file.
// It runs the same in the app and in Node (tests), so it uses no DOM.
//
// parseXml() gives a tree of { name, attrs, children } with text as plain strings in
// `children`. Names keep their prefix ("p:sp"). PowerPoint files nearly always use the same
// prefixes for the namespaces this app reads; files that do not are mapped on the way in
// (see normalizePrefixes). serialize() turns a tree back into text, so that a piece of a file
// this app does not understand can be kept and written back as it was.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unescapeXml(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return ''; }
    }
    return Object.hasOwn(ENT, e) ? ENT[e] : m;
  });
}
// Characters XML 1.0 does not allow at all (control codes other than tab, LF, CR).
const BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
export const escapeText = (s) => String(s).replace(BAD, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const escapeAttr = (s) => String(s).replace(BAD, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');

/** Parse an XML string. Throws an Error with a short message when it is not well formed. */
export function parseXml(src) {
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  const root = { name: '#document', attrs: {}, children: [] };
  const stack = [root];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { addText(stack, src.slice(i)); break; }
    if (lt > i) addText(stack, src.slice(i, lt));
    const c = src.charCodeAt(lt + 1);
    if (c === 33) { // <!
      if (src.startsWith('<!--', lt)) {
        const end = src.indexOf('-->', lt + 4);
        if (end < 0) throw new Error('XML: comment is not closed');
        i = end + 3;
      } else if (src.startsWith('<![CDATA[', lt)) {
        const end = src.indexOf(']]>', lt + 9);
        if (end < 0) throw new Error('XML: CDATA is not closed');
        stack[stack.length - 1].children.push(src.slice(lt + 9, end));
        i = end + 3;
      } else { // DOCTYPE and friends: skip, allowing one level of [ ... ]
        let depth = 0, j = lt + 2;
        for (; j < n; j++) { const ch = src[j]; if (ch === '[') depth++; else if (ch === ']') depth--; else if (ch === '>' && depth <= 0) break; }
        i = j + 1;
      }
      continue;
    }
    if (c === 63) { // <? ... ?>
      const end = src.indexOf('?>', lt + 2);
      if (end < 0) throw new Error('XML: processing instruction is not closed');
      i = end + 2;
      continue;
    }
    if (c === 47) { // </name>
      const end = src.indexOf('>', lt + 2);
      if (end < 0) throw new Error('XML: closing tag is not closed');
      const name = src.slice(lt + 2, end).trim();
      const top = stack.pop();
      if (!top || top.name !== name || stack.length === 0) throw new Error(`XML: unexpected </${name}>`);
      i = end + 1;
      continue;
    }
    // opening tag: find its end, minding quotes
    let j = lt + 1, quote = 0;
    for (; j < n; j++) {
      const ch = src.charCodeAt(j);
      if (quote) { if (ch === quote) quote = 0; } else if (ch === 34 || ch === 39) quote = ch; else if (ch === 62) break;
    }
    if (j >= n) throw new Error('XML: tag is not closed');
    const selfClose = src.charCodeAt(j - 1) === 47;
    const body = src.slice(lt + 1, selfClose ? j - 1 : j);
    const sp = body.search(/\s/);
    const name = sp < 0 ? body : body.slice(0, sp);
    if (!name) throw new Error('XML: tag without a name');
    const attrs = {};
    if (sp >= 0) {
      const re = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let m;
      const rest = body.slice(sp);
      while ((m = re.exec(rest))) attrs[m[1]] = unescapeXml(m[2] !== undefined ? m[2] : m[3]);
    }
    const el = { name, attrs, children: [] };
    stack[stack.length - 1].children.push(el);
    if (!selfClose) stack.push(el);
    i = j + 1;
  }
  if (stack.length !== 1) throw new Error(`XML: <${stack[stack.length - 1].name}> is not closed`);
  const top = root.children.find((ch) => typeof ch !== 'string');
  if (!top) throw new Error('XML: no root element');
  return top;
}
function addText(stack, raw) {
  if (stack.length === 1) return; // whitespace around the root element
  stack[stack.length - 1].children.push(unescapeXml(raw));
}

// ---- namespaces -------------------------------------------------------------------------------
export const NS = {
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  p14: 'http://schemas.microsoft.com/office/powerpoint/2010/main',
  p15: 'http://schemas.microsoft.com/office/powerpoint/2012/main',
  a14: 'http://schemas.microsoft.com/office/drawing/2010/main',
  a16: 'http://schemas.microsoft.com/office/drawing/2014/main',
  asvg: 'http://schemas.microsoft.com/office/drawing/2016/SVG/main',
  c: 'http://schemas.openxmlformats.org/drawingml/2006/chart',
  dgm: 'http://schemas.openxmlformats.org/drawingml/2006/diagram',
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  cp: 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
  dc: 'http://purl.org/dc/elements/1.1/',
  dcterms: 'http://purl.org/dc/terms/',
  dcmitype: 'http://purl.org/dc/dcmitype/',
  xsi: 'http://www.w3.org/2001/XMLSchema-instance',
  vt: 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes',
};
// The prefixes this app expects for the namespaces it reads, and the "strict" spellings of the
// same namespaces, which are read as the usual ones.
const WELL_KNOWN = {
  [NS.p]: 'p', 'http://purl.oclc.org/ooxml/presentationml/main': 'p',
  [NS.a]: 'a', 'http://purl.oclc.org/ooxml/drawingml/main': 'a',
  [NS.r]: 'r', 'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
  [NS.mc]: 'mc', [NS.p14]: 'p14', [NS.a14]: 'a14', [NS.c]: 'c', [NS.dgm]: 'dgm', [NS.asvg]: 'asvg', 'http://schemas.microsoft.com/office/drawing/2008/diagram': 'dsp',
  'http://purl.oclc.org/ooxml/drawingml/chart': 'c', 'http://purl.oclc.org/ooxml/drawingml/diagram': 'dgm',
  [NS.cp]: 'cp', [NS.dc]: 'dc', [NS.dcterms]: 'dcterms',
};
const STRICT = {
  'http://purl.oclc.org/ooxml/presentationml/main': NS.p,
  'http://purl.oclc.org/ooxml/drawingml/main': NS.a,
  'http://purl.oclc.org/ooxml/officeDocument/relationships': NS.r,
};
/**
 * Rewrite element and attribute prefixes to the usual ones (p:, a:, r: ...), following the
 * xmlns declarations in the tree. PowerPoint always writes the usual ones; other programs
 * sometimes do not, and a default namespace (no prefix) is allowed too. The declarations
 * themselves are renamed with them, so the tree can be written back as it is.
 */
export function normalizePrefixes(root) {
  const walk = (el, scope) => {
    let mine = scope;
    for (const k of Object.keys(el.attrs)) {
      if (k !== 'xmlns' && !k.startsWith('xmlns:')) continue;
      if (mine === scope) mine = { ...scope };
      const prefix = k === 'xmlns' ? '' : k.slice(6);
      let uri = el.attrs[k];
      mine[prefix] = uri;
      const want = WELL_KNOWN[uri];
      if (STRICT[uri]) uri = STRICT[uri];
      if (want !== undefined && want !== prefix) { delete el.attrs[k]; el.attrs[`xmlns:${want}`] = uri; } else el.attrs[k] = uri;
    }
    const fix = (name, isAttr) => {
      const c = name.indexOf(':');
      const prefix = c < 0 ? '' : name.slice(0, c);
      if (prefix === 'xmlns' || prefix === 'xml' || (isAttr && c < 0)) return name;
      const want = WELL_KNOWN[mine[prefix]];
      if (want === undefined || want === prefix) return name;
      return `${want}:${c < 0 ? name : name.slice(c + 1)}`;
    };
    el.name = fix(el.name, false);
    let renamed = null;
    for (const k of Object.keys(el.attrs)) {
      const nk = fix(k, true);
      if (nk !== k) (renamed ||= []).push([k, nk]);
    }
    if (renamed) for (const [k, nk] of renamed) { el.attrs[nk] = el.attrs[k]; delete el.attrs[k]; }
    for (const ch of el.children) if (typeof ch !== 'string') walk(ch, mine);
  };
  walk(root, {});
  return root;
}
/** The namespace declarations on an element: { prefix: uri }. */
export function declared(el) {
  const out = {};
  for (const [k, v] of Object.entries(el.attrs)) { if (k.startsWith('xmlns:')) out[k.slice(6)] = v; }
  return out;
}
/**
 * Make a piece of a tree able to stand anywhere: every prefix it uses and does not declare
 * itself gets its declaration, taken from `scope` (the declarations in force where the piece
 * was found). Returns the same element.
 */
export function selfContained(el, scope) {
  const used = new Set();
  const walk = (e, known) => {
    let mine = known;
    for (const k of Object.keys(e.attrs)) if (k.startsWith('xmlns:')) { if (mine === known) mine = new Set(known); mine.add(k.slice(6)); }
    const note = (name) => { const c = name.indexOf(':'); if (c > 0) { const p = name.slice(0, c); if (p !== 'xml' && p !== 'xmlns' && !mine.has(p)) used.add(p); } };
    note(e.name);
    for (const [k, v] of Object.entries(e.attrs)) {
      note(k);
      // these two name prefixes in their values
      if (k === 'Requires' || k === 'mc:Ignorable' || k === 'Ignorable') for (const p of String(v).split(/\s+/)) if (p && !mine.has(p)) used.add(p);
    }
    for (const ch of e.children) if (typeof ch !== 'string') walk(ch, mine);
  };
  walk(el, new Set());
  for (const p of used) if (scope[p] && !Object.hasOwn(el.attrs, `xmlns:${p}`)) el.attrs[`xmlns:${p}`] = scope[p];
  return el;
}

// ---- reading helpers ------------------------------------------------------------
export const kids = (el, name) => (el ? el.children.filter((c) => typeof c !== 'string' && (!name || c.name === name)) : []);
export const kid = (el, name) => (el ? el.children.find((c) => typeof c !== 'string' && c.name === name) : undefined) || null;
/** Follow a path of child names: path(el, 'p:spPr', 'a:xfrm'). */
export function path(el, ...names) {
  for (const name of names) { if (!el) return null; el = kid(el, name); }
  return el || null;
}
export const attr = (el, name, dflt = null) => (el && Object.hasOwn(el.attrs, name) ? el.attrs[name] : dflt);
export const intAttr = (el, name, dflt = null) => { const v = attr(el, name); if (v === null) return dflt; const n = parseInt(v, 10); return Number.isFinite(n) ? n : dflt; };
export const boolAttr = (el, name, dflt = null) => { const v = attr(el, name); if (v === null) return dflt; return v === '1' || v === 'true' || v === 'on'; };
export function textOf(el) {
  if (!el) return '';
  let s = '';
  for (const c of el.children) s += typeof c === 'string' ? c : textOf(c);
  return s;
}
/** Every element below `el` with this name, in document order. */
export function descendants(el, name, out = []) {
  for (const c of el.children) {
    if (typeof c === 'string') continue;
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}

// ---- writing helpers -------------------------------------------------------------
/**
 * A tree back as text. Text that is only space between elements is kept as it was.
 * `mapAttr(name, value)` may give another value for an attribute; `extra` is added to the
 * attributes of the top element (namespace declarations, for a piece that must stand alone).
 */
export function serialize(el, mapAttr = null, extra = null) {
  if (typeof el === 'string') return escapeText(el);
  let s = `<${el.name}`;
  for (const k in el.attrs) s += ` ${k}="${escapeAttr(mapAttr ? mapAttr(k, el.attrs[k]) : el.attrs[k])}"`;
  if (extra) for (const k in extra) if (!Object.hasOwn(el.attrs, k)) s += ` ${k}="${escapeAttr(extra[k])}"`;
  if (!el.children.length) return `${s}/>`;
  s += '>';
  for (const c of el.children) s += typeof c === 'string' ? escapeText(c) : serialize(c, mapAttr);
  return `${s}</${el.name}>`;
}
/** The namespace declarations a piece of a tree needs from outside to stand alone: { 'xmlns:p': uri }. */
export function neededDeclarations(el, scope) {
  const used = new Set();
  const walk = (e, known) => {
    let mine = known;
    for (const k of Object.keys(e.attrs)) if (k.startsWith('xmlns:')) { if (mine === known) mine = new Set(known); mine.add(k.slice(6)); }
    const note = (name) => { const c = name.indexOf(':'); if (c > 0) { const p = name.slice(0, c); if (p !== 'xml' && p !== 'xmlns' && !mine.has(p)) used.add(p); } };
    note(e.name);
    for (const [k, v] of Object.entries(e.attrs)) {
      note(k);
      if (k === 'Requires' || k === 'mc:Ignorable' || k === 'Ignorable') for (const p of String(v).split(/\s+/)) if (p && !mine.has(p)) used.add(p);
    }
    for (const ch of e.children) if (typeof ch !== 'string') walk(ch, mine);
  };
  walk(el, new Set());
  const out = {};
  for (const p of used) if (scope[p]) out[`xmlns:${p}`] = scope[p];
  return out;
}
/** For every element of a tree, the namespace declarations in force above it: WeakMap(element -> { prefix: uri }). */
export function scopes(root) {
  const map = new WeakMap();
  const walk = (el, scope) => {
    map.set(el, scope);
    let mine = scope;
    for (const k of Object.keys(el.attrs)) if (k.startsWith('xmlns:')) { if (mine === scope) mine = { ...scope }; mine[k.slice(6)] = el.attrs[k]; }
    for (const ch of el.children) if (typeof ch !== 'string') walk(ch, mine);
  };
  walk(root, {});
  return map;
}
/**
 * Build an XML string: x('p:sp', { id: 1 }, child, child...). Children are strings
 * of ready-made XML (from other x() calls); use t() for text. Attributes that are null,
 * undefined or false are left out.
 */
export function x(name, attrs, ...children) {
  let s = `<${name}`;
  if (attrs) for (const k in attrs) { const v = attrs[k]; if (v !== null && v !== undefined && v !== false) s += ` ${k}="${escapeAttr(v === true ? 1 : v)}"`; }
  let inner = '';
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    inner += Array.isArray(c) ? c.filter((q) => q !== null && q !== undefined && q !== false).join('') : c;
  }
  return inner ? `${s}>${inner}</${name}>` : `${s}/>`;
}
export const t = escapeText;
export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
