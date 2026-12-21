// A small XML reader and helpers for writing XML. Enough for the files inside an .xlsx.
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
export function decode(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; }
    return Object.hasOwn(ENT, e) ? ENT[e] : m;
  });
}
/** Text made safe to put between tags or inside an attribute. Characters XML cannot hold are dropped. */
export function esc(s) {
  s = String(s);
  if (!/[<>&"\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/.test(s) && !/[\ud800-\udfff]/.test(s)) return s;
  return s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g, '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
function attrsOf(src) {
  const out = {};
  if (!src) return out;
  ATTR.lastIndex = 0;
  let m;
  while ((m = ATTR.exec(src))) out[m[1]] = decode(m[2] !== undefined ? m[2] : m[3]);
  return out;
}
const local = (name) => { const i = name.indexOf(':'); return i < 0 ? name : name.slice(i + 1); };

/**
 * Walk through XML text, calling h.open(name, attrs, selfClosing), h.close(name) and h.text(text).
 * Tag names are given without their namespace prefix; attribute names keep theirs.
 */
export function scanXml(xml, h) {
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) { if (h.text && i < n) h.text(decode(xml.slice(i))); break; }
    if (lt > i && h.text) h.text(decode(xml.slice(i, lt)));
    const c = xml.charCodeAt(lt + 1);
    if (c === 63) { const e = xml.indexOf('?>', lt); i = e < 0 ? n : e + 2; continue; } // <? ... ?>
    if (c === 33) { // <!
      if (xml.startsWith('<!--', lt)) { const e = xml.indexOf('-->', lt); i = e < 0 ? n : e + 3; continue; }
      if (xml.startsWith('<![CDATA[', lt)) { const e = xml.indexOf(']]>', lt); if (h.text) h.text(xml.slice(lt + 9, e < 0 ? n : e)); i = e < 0 ? n : e + 3; continue; }
      const e = xml.indexOf('>', lt); i = e < 0 ? n : e + 1; continue;
    }
    const gt = xml.indexOf('>', lt);
    if (gt < 0) break;
    if (c === 47) { h.close(local(xml.slice(lt + 2, gt).trim())); i = gt + 1; continue; } // </name>
    const self = xml.charCodeAt(gt - 1) === 47;
    const body = xml.slice(lt + 1, self ? gt - 1 : gt);
    let sp = 0;
    while (sp < body.length && body.charCodeAt(sp) > 32) sp++;
    const name = local(body.slice(0, sp));
    h.open(name, sp < body.length ? attrsOf(body.slice(sp)) : {}, self);
    if (self) h.close(name);
    i = gt + 1;
  }
}

/** The whole document as a tree of { name, attrs, kids, text }. Returns the root element. */
export function parseXml(xml) {
  const root = { name: '#root', attrs: {}, kids: [], text: '' };
  const stack = [root];
  scanXml(xml, {
    open(name, attrs) { const node = { name, attrs, kids: [], text: '' }; stack[stack.length - 1].kids.push(node); stack.push(node); },
    close() { if (stack.length > 1) stack.pop(); },
    text(t) { stack[stack.length - 1].text += t; },
  });
  return root.kids[0] || root;
}
export const kid = (node, name) => (node ? node.kids.find((k) => k.name === name) : undefined);
export const kids = (node, name) => (node ? node.kids.filter((k) => k.name === name) : []);
/** Follow a path of child names: find(node, 'a', 'b') is the first <b> inside the first <a>. */
export function find(node, ...path) { for (const p of path) { node = kid(node, p); if (!node) return undefined; } return node; }
/** Every descendant with this name, in document order. */
export function all(node, name, out = []) { if (!node) return out; for (const k of node.kids) { if (k.name === name) out.push(k); all(k, name, out); } return out; }
/** All the text inside a node. */
export function textOf(node) { if (!node) return ''; let s = node.text; for (const k of node.kids) s += textOf(k); return s; }
export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
