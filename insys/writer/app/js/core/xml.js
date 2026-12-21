// A small XML reader and writer, enough for the parts of a Word file.
// It runs the same in the app and in Node (tests), so it uses no DOM.
//
// parse() gives a tree of { name, attrs, children } with text as plain strings in
// `children`. Names keep their prefix ("w:p"); Word files always use the same prefixes
// for the namespaces this app reads, and files that do not are mapped on the way in
// (see normalizePrefixes).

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
const BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;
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

// The prefixes this app expects for the namespaces it reads.
const WELL_KNOWN = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
  'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing': 'wp',
  'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
  'http://purl.oclc.org/ooxml/drawingml/main': 'a',
  'http://schemas.openxmlformats.org/drawingml/2006/picture': 'pic',
  'http://purl.oclc.org/ooxml/drawingml/picture': 'pic',
  'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
  'http://schemas.microsoft.com/office/word/2010/wordml': 'w14',
  'http://schemas.microsoft.com/office/word/2012/wordml': 'w15',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape': 'wps',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:schemas-microsoft-com:office:office': 'o',
  'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
  'http://schemas.openxmlformats.org/package/2006/metadata/core-properties': 'cp',
  'http://purl.org/dc/elements/1.1/': 'dc',
  'http://purl.org/dc/terms/': 'dcterms',
};
/**
 * Rewrite element and attribute prefixes to the usual ones (w:, r:, a: ...), following the
 * xmlns declarations in the tree. Word always writes the usual ones; other programs
 * sometimes do not, and a default namespace (no prefix) is allowed too.
 */
export function normalizePrefixes(root) {
  const walk = (el, scope) => {
    let mine = scope;
    for (const [k, v] of Object.entries(el.attrs)) {
      if (k === 'xmlns' || k.startsWith('xmlns:')) {
        if (mine === scope) mine = { ...scope };
        mine[k === 'xmlns' ? '' : k.slice(6)] = v;
      }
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

// ---- reading helpers ------------------------------------------------------------
export const kids = (el, name) => (el ? el.children.filter((c) => typeof c !== 'string' && (!name || c.name === name)) : []);
export const kid = (el, name) => (el ? el.children.find((c) => typeof c !== 'string' && c.name === name) : undefined) || null;
/** Follow a path of child names: path(el, 'w:pPr', 'w:jc'). */
export function path(el, ...names) {
  for (const name of names) { if (!el) return null; el = kid(el, name); }
  return el || null;
}
export const attr = (el, name, dflt = null) => (el && Object.hasOwn(el.attrs, name) ? el.attrs[name] : dflt);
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
 * Build an XML string: x('w:p', { 'w:val': 1 }, child, child...). Children are strings
 * of ready-made XML (from other x() calls); use t() for text. Attributes that are null,
 * undefined or false are left out.
 */
export function x(name, attrs, ...children) {
  let s = `<${name}`;
  if (attrs) for (const k in attrs) { const v = attrs[k]; if (v !== null && v !== undefined && v !== false) s += ` ${k}="${escapeAttr(v)}"`; }
  let inner = '';
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    inner += Array.isArray(c) ? c.filter((q) => q !== null && q !== undefined && q !== false).join('') : c;
  }
  return inner ? `${s}>${inner}</${name}>` : `${s}/>`;
}
export const t = escapeText;
export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
