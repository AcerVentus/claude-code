// Plugins that keep the page in step with the document: list numbers and bullets, note
// numbers, caption numbers, the notes list at the end, pasted lists, and Find.
import { Plugin, PluginKey, Decoration, DecorationSet } from '../../vendor/prosemirror.js';
import { listCounter, paraNumbering, formatNumber } from '../core/numbering.js';
import { LIST_PRESETS, nextNumId, defaultParaStyle } from '../core/model.js';
import { renderBlocks } from './pages.js';

export const markersKey = new PluginKey('markers');

/** The list kind a paragraph is in ('bullet', 'number', 'check') or null. */
export function listKind(doc, node) {
  const n = paraNumbering(doc, node.attrs);
  const def = n && doc.attrs.numbering[n.numId];
  return def ? def.kind || 'bullet' : null;
}

function buildMarkers(doc) {
  const counter = listCounter(doc.attrs.numbering || {});
  const decos = [];
  const count = { footnote: 0, endnote: 0 };
  const seq = {};
  const notes = [];
  const byNode = new Map(); // paragraph node -> the marker shown in front of it
  doc.descendants((node, pos) => {
    const name = node.type.name;
    if (name === 'toc' || name === 'page_break') return false;
    if (name !== 'paragraph') return true;
    const n = paraNumbering(doc, node.attrs);
    if (n) {
      const m = counter.next(n.numId, n.level || 0);
      if (m) {
        const def = doc.attrs.numbering[n.numId];
        const pPr = node.attrs.pPr || {};
        const L = m.def;
        const left = pPr.indentLeft ?? L.indentLeft ?? 36;
        const hang = pPr.indentFirst !== undefined ? -pPr.indentFirst : L.hanging ?? 18;
        const check = def.kind === 'check';
        const label = check ? (pPr.checked ? '☑' : '☐') : m.text;
        byNode.set(node, label);
        const style = [`--li: ${left}pt`, `--lh: ${Math.max(0, hang)}pt`];
        if (L.rPr && L.rPr.bold) style.push('--mw: bold');
        if (L.rPr && L.rPr.color) style.push(`--mc: ${L.rPr.color}`);
        const cls = ['li'];
        if (check) cls.push('li-check');
        if (L.suff === 'space' || (L.suff !== 'nothing' && hang <= 0)) cls.push('suff-space');
        decos.push(Decoration.node(pos, pos + node.nodeSize, { class: cls.join(' '), 'data-marker': label, style: style.join('; ') }));
      }
    }
    node.forEach((child, offset) => {
      const cn = child.type.name;
      if (cn === 'note') {
        const kind = child.attrs.kind === 'endnote' ? 'endnote' : 'footnote';
        const num = ++count[kind];
        const label = kind === 'endnote' ? formatNumber(num, 'lowerRoman') : String(num);
        decos.push(Decoration.node(pos + 1 + offset, pos + 2 + offset, { 'data-n': label }));
        notes.push({ kind, label, content: child.attrs.content, pos: pos + 1 + offset });
      } else if (cn === 'field' && child.attrs.kind === 'seq') {
        const key = child.attrs.name || 'Figure';
        seq[key] = (seq[key] || 0) + 1;
        decos.push(Decoration.node(pos + 1 + offset, pos + 2 + offset, { 'data-seq': String(seq[key]) }));
      }
    });
    return false;
  });
  if (notes.length) {
    const key = `notes:${notes.length}:${hash(JSON.stringify(notes.map((x) => [x.kind, x.label, x.content])))}`;
    decos.push(Decoration.widget(doc.content.size - 1, () => notesDom(notes), { side: 1, key, ignoreSelection: true }));
  }
  return { set: DecorationSet.create(doc, decos), notes, byNode };
}
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h.toString(36); }

/** The list of footnotes and endnotes shown after the last paragraph of the document. */
function notesDom(notes) {
  const box = document.createElement('div');
  box.className = 'notes';
  box.contentEditable = 'false';
  for (const kind of ['footnote', 'endnote']) {
    const list = notes.filter((n) => n.kind === kind);
    if (!list.length) continue;
    const group = document.createElement('div');
    group.className = `notes-group notes-${kind}`;
    const rule = document.createElement('div');
    rule.className = 'notes-rule';
    group.append(rule);
    for (const n of list) {
      const item = document.createElement('div');
      item.className = 'note-item';
      item.dataset.pos = String(n.pos);
      const num = document.createElement('sup');
      num.className = 'note-num';
      num.textContent = n.label;
      const body = document.createElement('div');
      body.className = 'note-body';
      body.append(renderBlocks(n.content && n.content.length ? n.content : [{ type: 'paragraph', attrs: { style: 'FootnoteText', pPr: {}, track: null } }]));
      item.append(num, body);
      group.append(item);
    }
    box.append(group);
  }
  return box;
}

export function markersPlugin() {
  return new Plugin({
    key: markersKey,
    state: {
      init: (_c, state) => buildMarkers(state.doc),
      apply: (tr, value, _old, state) => (tr.docChanged ? buildMarkers(state.doc) : value),
    },
    props: { decorations(state) { return markersKey.getState(state).set; } },
  });
}

/**
 * Tidying up after a change: paragraphs that came in as "a list item of this kind"
 * (pasted from a web page, another program or another document) are put into a real list.
 */
export function fixupsPlugin() {
  return new Plugin({
    appendTransaction(trs, _old, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      const hits = [];
      state.doc.descendants((node, pos) => {
        if (node.type.name === 'paragraph') { if (node.attrs.pPr && node.attrs.pPr.listHint) hits.push({ node, pos }); return false; }
        return node.type.name !== 'toc';
      });
      if (!hits.length) return null;
      const tr = state.tr;
      let numbering = state.doc.attrs.numbering;
      const dflt = defaultParaStyle(state.doc.attrs.styles);
      let last = null; // { kind, numId, end } of the hinted paragraph just before
      for (const { node, pos } of hits) {
        const hint = node.attrs.pPr.listHint;
        const kind = ['bullet', 'number', 'check'].includes(hint.kind) ? hint.kind : 'bullet';
        let numId = null;
        if (last && last.kind === kind && last.end === pos && !hint.start) numId = last.numId;
        if (!numId && !hint.start) {
          // carry on the list of the paragraph just above, when it is the same kind
          const $pos = state.doc.resolve(pos);
          const before = $pos.nodeBefore;
          if (before && before.type.name === 'paragraph' && !(before.attrs.pPr && before.attrs.pPr.listHint)) {
            const n = paraNumbering(state.doc, before.attrs);
            if (n && numbering[n.numId] && (numbering[n.numId].kind || 'bullet') === kind) numId = n.numId;
          }
        }
        if (!numId) {
          numId = nextNumId(numbering);
          numbering = { ...numbering, [numId]: LIST_PRESETS[kind]() };
        }
        const pPr = { ...node.attrs.pPr, numbering: { numId, level: Math.max(0, Math.min(8, hint.level || 0)) } };
        delete pPr.listHint; delete pPr.indentLeft; delete pPr.indentFirst;
        const style = node.attrs.style === dflt && state.doc.attrs.styles.ListParagraph ? 'ListParagraph' : node.attrs.style;
        tr.setNodeMarkup(pos, null, { ...node.attrs, style, pPr });
        last = { kind, numId, end: pos + node.nodeSize };
      }
      if (numbering !== state.doc.attrs.numbering) tr.setDocAttribute('numbering', numbering);
      return tr.setMeta('skipTrack', true);
    },
  });
}

// ---- Find -----------------------------------------------------------------------
export const searchKey = new PluginKey('search');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function searchRegex(query, opts = {}) {
  if (!query) return null;
  let src = opts.regex ? query : esc(query);
  if (opts.word) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
  try { return new RegExp(src, `gu${opts.matchCase ? '' : 'i'}`); } catch { return null; }
}
export function findMatches(doc, query, opts) {
  const re = searchRegex(query, opts);
  const out = [];
  if (!re) return out;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return node.type.name !== 'toc';
    const str = node.textBetween(0, node.content.size, undefined, '￼');
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(str))) {
      if (!m[0].length) { re.lastIndex++; continue; }
      out.push({ from: pos + 1 + m.index, to: pos + 1 + m.index + m[0].length });
      if (out.length >= 5000) return false;
    }
    return false;
  });
  return out;
}
function searchState(doc, query, opts, index) {
  const matches = findMatches(doc, query, opts);
  const i = matches.length ? Math.max(0, Math.min(matches.length - 1, index)) : -1;
  const decos = matches.map((m, k) => Decoration.inline(m.from, m.to, { class: k === i ? 'find-hit find-current' : 'find-hit' }));
  return { query, opts, matches, index: i, set: DecorationSet.create(doc, decos) };
}
export function searchPlugin() {
  return new Plugin({
    key: searchKey,
    state: {
      init: (_c, state) => searchState(state.doc, '', {}, -1),
      apply(tr, value, _old, state) {
        const meta = tr.getMeta(searchKey);
        if (meta) return searchState(state.doc, meta.query ?? value.query, meta.opts ?? value.opts, meta.index ?? value.index);
        if (tr.docChanged && value.query) return searchState(state.doc, value.query, value.opts, value.index);
        return value;
      },
    },
    props: { decorations(state) { return searchKey.getState(state).set; } },
  });
}
