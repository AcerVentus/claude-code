// A small XML reader and the escaping a writer needs. It reads elements, attributes, text and
// CDATA; it skips comments, processing instructions and DOCTYPE; it never fetches anything.
// Enough for project files, and the same code runs in the app and in the tests.

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unescapeXml(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return ENT[name.toLowerCase()] ?? all;
  });
}
/** Text made safe to put between tags or inside an attribute. Characters XML cannot hold are dropped. */
export const escapeXml = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export class XmlNode {
  constructor(name) { this.name = name; this.attrs = {}; this.children = []; this.text = ''; }
  /** The first child with this name (without any prefix), or null. */
  child(name) { for (const c of this.children) if (c.name === name) return c; return null; }
  /** Every child with this name. */
  all(name) { return this.children.filter((c) => c.name === name); }
  /** The text of a child, trimmed, or null when there is no such child. */
  val(name) { const c = this.child(name); return c ? c.text.trim() : null; }
  num(name) { const v = this.val(name); if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
  bool(name) { const v = this.val(name); return v === '1' || v === 'true'; }
}

/**
 * Text to a tree of XmlNode. Names lose their namespace prefix ("p:Task" is "Task").
 * Throws an Error with a short message when the text is not well-formed.
 */
export function parseXml(text, { maxDepth = 200 } = {}) {
  let s = String(text);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const n = s.length;
  let i = 0;
  const root = new XmlNode('#root');
  const stack = [root];
  const local = (name) => { const k = name.indexOf(':'); return k < 0 ? name : name.slice(k + 1); };
  while (i < n) {
    const lt = s.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt < 0) { top.text += unescapeXml(s.slice(i)); break; }
    if (lt > i) top.text += unescapeXml(s.slice(i, lt));
    if (s.startsWith('<!--', lt)) { const e = s.indexOf('-->', lt + 4); if (e < 0) throw new Error('The XML has a comment that never ends.'); i = e + 3; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt + 9); if (e < 0) throw new Error('The XML has a CDATA part that never ends.'); top.text += s.slice(lt + 9, e); i = e + 3; continue; }
    if (s.startsWith('<?', lt)) { const e = s.indexOf('?>', lt + 2); if (e < 0) throw new Error('The XML is cut short.'); i = e + 2; continue; }
    if (s.startsWith('<!', lt)) { // DOCTYPE, possibly with an internal subset in [ ]
      let depth = 0, e = lt + 2;
      for (; e < n; e++) { const c = s[e]; if (c === '[') depth++; else if (c === ']') depth--; else if (c === '>' && depth <= 0) break; }
      i = e + 1; continue;
    }
    if (s[lt + 1] === '/') {
      const e = s.indexOf('>', lt + 2);
      if (e < 0) throw new Error('The XML is cut short.');
      const name = local(s.slice(lt + 2, e).trim());
      if (stack.length < 2 || stack[stack.length - 1].name !== name) throw new Error(`The XML closes <${name}> where it is not open.`);
      stack.pop();
      i = e + 1; continue;
    }
    // an opening tag: name, then attributes, then > or />
    let j = lt + 1;
    while (j < n && !/[\s/>]/.test(s[j])) j++;
    const node = new XmlNode(local(s.slice(lt + 1, j)));
    if (!node.name) throw new Error('The XML has a tag without a name.');
    let closed = false, done = false;
    while (j < n) {
      while (j < n && /\s/.test(s[j])) j++;
      if (s[j] === '>') { j++; done = true; break; }
      if (s[j] === '/' && s[j + 1] === '>') { j += 2; closed = true; done = true; break; }
      let k = j;
      while (k < n && !/[\s=/>]/.test(s[k])) k++;
      const an = s.slice(j, k);
      while (k < n && /\s/.test(s[k])) k++;
      if (s[k] !== '=' || !an) throw new Error(`The XML has a broken attribute in <${node.name}>.`);
      k++;
      while (k < n && /\s/.test(s[k])) k++;
      const q = s[k];
      if (q !== '"' && q !== "'") throw new Error(`The XML has a broken attribute in <${node.name}>.`);
      const e = s.indexOf(q, k + 1);
      if (e < 0) throw new Error('The XML is cut short.');
      if (!an.startsWith('xmlns')) node.attrs[local(an)] = unescapeXml(s.slice(k + 1, e));
      j = e + 1;
    }
    if (!done) throw new Error('The XML is cut short.');
    top.children.push(node);
    if (!closed) { if (stack.length >= maxDepth) throw new Error('The XML is nested too deeply.'); stack.push(node); }
    i = j;
  }
  if (stack.length !== 1) throw new Error(`The XML never closes <${stack[stack.length - 1].name}>.`);
  const first = root.children[0];
  if (!first) throw new Error('The XML is empty.');
  return first;
}
