// Everything the buttons, menus and keys do to a document. Each command is a function
// (state, dispatch, view) in the ProseMirror way: it returns false when it does not apply,
// and only changes anything when `dispatch` is given.
import { TextSelection, NodeSelection, AllSelection, Fragment, Slice, pmTables, pmCommands } from '../../vendor/prosemirror.js';
import { schema, FORMAT_MARKS } from './schema.js';
import { effectivePara, resolveStyle, marksToRPr, rPrToMarks, LIST_PRESETS, nextNumId, defaultParaStyle, defaultSection, headingLevel, ptToPx, TABLE_LOOK } from '../core/model.js';
import { paraNumbering } from '../core/numbering.js';
import { sectionGeometry } from './pages.js';

const N = schema.nodes, M = schema.marks;
const jsonMarks = (marks) => marks.map((m) => ({ type: m.type.name, attrs: m.attrs }));
const pmMarks = (json) => json.map((m) => schema.mark(m.type, m.attrs));

// ---- looking at the selection --------------------------------------------------------
/** Every paragraph the selection touches: [{ node, pos }]. */
export function selectedParas(state) {
  const out = [];
  const seen = new Set();
  for (const range of state.selection.ranges) {
    const from = range.$from.pos, to = range.$to.pos;
    state.doc.nodesBetween(from, Math.max(to, from), (node, pos) => {
      if (node.type === N.paragraph) { if (!seen.has(pos)) { seen.add(pos); out.push({ node, pos }); } return false; }
      return node.type !== N.toc;
    });
  }
  if (!out.length) {
    const $f = state.selection.$from;
    for (let d = $f.depth; d > 0; d--) if ($f.node(d).type === N.paragraph) out.push({ node: $f.node(d), pos: $f.before(d) });
  }
  return out;
}
export function ancestor(state, type, $pos = state.selection.$from) {
  for (let d = $pos.depth; d >= 0; d--) if ($pos.node(d).type === type) return { node: $pos.node(d), pos: d ? $pos.before(d) : 0, depth: d };
  if (state.selection instanceof NodeSelection && state.selection.node.type === type) return { node: state.selection.node, pos: state.selection.from, depth: $pos.depth + 1 };
  return null;
}
export const inTable = (state) => !!ancestor(state, N.table);
export const currentSection = (state) => ancestor(state, N.section) || { node: state.doc.firstChild, pos: 0, depth: 1 };
/** The width of the text area of the section the cursor is in, in CSS pixels. */
export function contentWidthPx(state) {
  const sec = currentSection(state).node;
  const g = sectionGeometry(sec.attrs);
  const cols = Math.max(1, sec.attrs.cols.count || 1);
  return Math.floor((g.pw - g.ml - g.mr - (cols - 1) * ptToPx(sec.attrs.cols.gap ?? 36)) / cols);
}

/** What the text at the cursor looks like once styles and direct formatting are added up. */
export function formatAt(state) {
  const sel = state.selection;
  const { $from } = sel;
  const paras = selectedParas(state);
  const para = paras[0] ? paras[0].node : null;
  const doc = state.doc;
  const eff = para ? effectivePara(doc, para.attrs.style, para.attrs.pPr) : { pPr: {}, rPr: {} };
  let marks = [];
  if (sel.empty) marks = state.storedMarks || $from.marks();
  else {
    let found = false;
    doc.nodesBetween(sel.from, sel.to, (node) => { if (!found && node.isInline) { marks = node.marks; found = true; } return !found; });
  }
  const cs = marks.find((m) => m.type === M.charStyle);
  const csPr = cs && doc.attrs.styles[cs.attrs.id] ? resolveStyle(doc.attrs.styles, cs.attrs.id).rPr : {};
  const rPr = { ...eff.rPr, ...csPr, ...marksToRPr(jsonMarks(marks)) };
  const link = marks.find((m) => m.type === M.link);
  const num = para ? paraNumbering(doc, para.attrs) : null;
  const def = num ? doc.attrs.numbering[num.numId] : null;
  const table = ancestor(state, N.table);
  // values that differ across the selected paragraphs are reported as "mixed" (null)
  const same = (fn) => { const first = paras.length ? fn(paras[0].node) : undefined; return paras.every((p) => fn(p.node) === first) ? first : null; };
  return {
    rPr, pPr: eff.pPr, para, paras: paras.length,
    style: same((n) => n.attrs.style) ?? '',
    charStyle: cs ? cs.attrs.id : null,
    align: same((n) => effectivePara(doc, n.attrs.style, n.attrs.pPr).pPr.align || 'left'),
    list: def ? def.kind || 'bullet' : null, level: num ? num.level || 0 : 0, numId: num ? num.numId : null,
    link: link ? link.attrs : null,
    table: table ? table.node : null,
    image: sel instanceof NodeSelection && sel.node.type === N.image ? sel.node : null,
    headingLevel: para ? headingLevel(doc.attrs.styles, para.attrs.style) : 0,
  };
}

// ---- character formatting ---------------------------------------------------------------
/** The ranges of text inside each selected paragraph: [{ from, to, para }]. */
function textRanges(state) {
  const out = [];
  for (const range of state.selection.ranges) {
    const from = range.$from.pos, to = range.$to.pos;
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isTextblock) { const a = Math.max(from, pos + 1), b = Math.min(to, pos + 1 + node.content.size); if (b > a) out.push({ from: a, to: b, para: node }); return false; }
      return true;
    });
  }
  return out;
}
/** Turn bold or italic on or off, minding what the paragraph's style already does. */
export function toggleBool(key) {
  const type = M[key];
  return (state, dispatch) => {
    const fmt = formatAt(state);
    const want = !fmt.rPr[key];
    const baseOf = (para) => !!effectivePara(state.doc, para.attrs.style, para.attrs.pPr).rPr[key];
    if (state.selection.empty && !(state.selection instanceof pmTables.CellSelection)) {
      if (!fmt.para) return false;
      if (dispatch) {
        const tr = state.tr;
        if (want === baseOf(fmt.para)) tr.removeStoredMark(type); else tr.addStoredMark(type.create({ on: want }));
        dispatch(tr);
      }
      return true;
    }
    const ranges = textRanges(state);
    if (!ranges.length) return false;
    if (dispatch) {
      const tr = state.tr;
      for (const r of ranges) {
        tr.removeMark(r.from, r.to, type);
        if (want !== baseOf(r.para)) tr.addMark(r.from, r.to, type.create({ on: want }));
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}
/** Put a mark on the selection (or on what is typed next); `attrs` null takes it off. */
export function setMark(name, attrs) {
  const type = M[name];
  return (state, dispatch) => {
    if (state.selection.empty && !(state.selection instanceof pmTables.CellSelection)) {
      if (!state.selection.$from.parent.isTextblock) return false;
      if (dispatch) { const tr = state.tr; if (attrs) tr.addStoredMark(type.create(attrs)); else tr.removeStoredMark(type); dispatch(tr); }
      return true;
    }
    const ranges = textRanges(state);
    if (!ranges.length) return false;
    if (dispatch) {
      const tr = state.tr;
      for (const r of ranges) { if (attrs) tr.addMark(r.from, r.to, type.create(attrs)); else tr.removeMark(r.from, r.to, type); }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}
export function hasMark(state, name) {
  const type = M[name];
  const { from, to, empty, $from } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks || $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}
export const toggleMark = (name, attrs = {}) => (state, dispatch) => setMark(name, hasMark(state, name) ? null : attrs)(state, dispatch);
/** Superscript and subscript share a mark. */
export const toggleVert = (v) => (state, dispatch) => setMark('vert', formatAt(state).rPr.vert === v ? null : { v })(state, dispatch);
export const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];
export const stepSize = (dir) => (state, dispatch) => {
  const cur = formatAt(state).rPr.size || 11;
  const next = dir > 0 ? SIZES.find((s) => s > cur) || Math.min(400, cur + 10) : [...SIZES].reverse().find((s) => s < cur) || Math.max(1, cur - 1);
  return setMark('size', { pt: next })(state, dispatch);
};
export function clearFormatting(state, dispatch) {
  if (dispatch) {
    const tr = state.tr;
    const { from, to, empty } = state.selection;
    if (!empty) for (const name of FORMAT_MARKS) tr.removeMark(from, to, M[name]);
    else tr.setStoredMarks([]);
    for (const { node, pos } of selectedParas(state)) {
      const keep = {};
      if (node.attrs.pPr.numbering !== undefined) keep.numbering = node.attrs.pPr.numbering;
      if (empty) tr.removeMark(pos + 1, pos + 1 + node.content.size, null);
      tr.setNodeMarkup(pos, null, { ...node.attrs, pPr: keep });
    }
    // tracked changes, comments and links are not formatting: put them back where they were
    if (empty) {
      for (const { node, pos } of selectedParas(state)) {
        node.forEach((child, off) => { for (const m of child.marks) if (!FORMAT_MARKS.includes(m.type.name)) tr.addMark(pos + 1 + off, pos + 1 + off + child.nodeSize, m); });
      }
    }
    dispatch(tr.scrollIntoView());
  }
  return true;
}
const CASES = {
  upper: (s) => s.toLocaleUpperCase(),
  lower: (s) => s.toLocaleLowerCase(),
  title: (s) => s.toLocaleLowerCase().replace(/(^|[\s\-–—("“‘])(\p{L})/gu, (m, a, b) => a + b.toLocaleUpperCase()),
  sentence: (s) => s.toLocaleLowerCase().replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (m, a, b) => a + b.toLocaleUpperCase()),
  toggle: (s) => [...s].map((c) => (c === c.toLocaleUpperCase() ? c.toLocaleLowerCase() : c.toLocaleUpperCase())).join(''),
};
export const changeCase = (how) => (state, dispatch) => {
  let { from, to } = state.selection;
  if (state.selection.empty) { const w = wordAt(state, from); if (!w) return false; from = w.from; to = w.to; }
  if (dispatch) {
    const tr = state.tr;
    const pieces = [];
    state.doc.nodesBetween(from, to, (node, pos) => { if (node.isText) pieces.push({ node, pos }); return true; });
    for (const { node, pos } of pieces.reverse()) {
      const a = Math.max(from, pos), b = Math.min(to, pos + node.nodeSize);
      const old = node.text.slice(a - pos, b - pos);
      // sentence case needs to know whether this piece starts a sentence
      const lead = how === 'sentence' || how === 'title' ? state.doc.textBetween(Math.max(0, a - 2), a, '\n', ' ') : '';
      let next = CASES[how](old);
      if (how === 'sentence' && lead && !/[.!?]\s*$|^\s*$|\n$/.test(lead)) next = old.toLocaleLowerCase().replace(/([.!?]\s+)(\p{L})/gu, (m, x, y) => x + y.toLocaleUpperCase());
      if (how === 'title' && lead && /[\p{L}\p{N}]$/u.test(lead)) next = old[0].toLocaleLowerCase() + CASES.title(old).slice(1);
      if (next !== old) tr.replaceWith(a, b, schema.text(next, node.marks));
    }
    tr.setSelection(TextSelection.create(tr.doc, from, to));
    dispatch(tr);
  }
  return true;
};
export function wordAt(state, pos) {
  const $pos = state.doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const text = $pos.parent.textBetween(0, $pos.parent.content.size, undefined, '￼');
  const off = $pos.parentOffset;
  const isW = (c) => !!c && /[\p{L}\p{N}_'’]/u.test(c);
  let a = off, b = off;
  while (a > 0 && isW(text[a - 1])) a--;
  while (b < text.length && isW(text[b])) b++;
  if (a === b) return null;
  return { from: $pos.start() + a, to: $pos.start() + b, text: text.slice(a, b) };
}

// ---- paragraph formatting -------------------------------------------------------------
/** Set direct paragraph formatting on the selected paragraphs. A value of undefined removes that setting. */
export const setPara = (props) => (state, dispatch) => {
  const paras = selectedParas(state);
  if (!paras.length) return false;
  if (dispatch) {
    const tr = state.tr;
    for (const { node, pos } of paras) {
      const patch = typeof props === 'function' ? props(node, effectivePara(state.doc, node.attrs.style, node.attrs.pPr).pPr) : props;
      const pPr = { ...node.attrs.pPr, ...patch };
      for (const k of Object.keys(pPr)) if (pPr[k] === undefined) delete pPr[k];
      tr.setNodeMarkup(pos, null, { ...node.attrs, pPr });
    }
    dispatch(tr);
  }
  return true;
};
export const setAlign = (align) => setPara({ align });
export const indent = (dir) => (state, dispatch) => {
  const paras = selectedParas(state);
  if (!paras.length) return false;
  if (paras.some((p) => paraNumbering(state.doc, p.node.attrs))) return listLevel(dir)(state, dispatch);
  return setPara((node, eff) => ({ indentLeft: Math.max(0, Math.round(((eff.indentLeft || 0) + dir * 36) / 36) * 36) || undefined }))(state, dispatch);
};

/** Apply a named style: a paragraph style to the selected paragraphs, a character style to the selected text. */
export const applyStyle = (id) => (state, dispatch) => {
  const st = state.doc.attrs.styles[id];
  if (!st) return false;
  if (st.type === 'character') return setMark('charStyle', st.isDefault ? null : { id })(state, dispatch);
  if (st.type !== 'paragraph') return false;
  const paras = selectedParas(state);
  if (!paras.length) return false;
  if (dispatch) {
    const tr = state.tr;
    for (const { node, pos } of paras) {
      // a list item keeps its list when it only moves between body styles
      const keep = {};
      const stNum = resolveStyle(state.doc.attrs.styles, id).pPr.numbering;
      if (node.attrs.pPr.numbering && !stNum && !headingLevel(state.doc.attrs.styles, id)) { keep.numbering = node.attrs.pPr.numbering; if (node.attrs.pPr.checked) keep.checked = true; }
      tr.setNodeMarkup(pos, null, { ...node.attrs, style: id, pPr: keep });
    }
    dispatch(tr.scrollIntoView());
  }
  return true;
};

// ---- lists ----------------------------------------------------------------------------
export const toggleList = (kind, preset = kind) => (state, dispatch) => {
  const paras = selectedParas(state);
  if (!paras.length) return false;
  const doc = state.doc;
  const kindOf = (node) => { const n = paraNumbering(doc, node.attrs); const def = n && doc.attrs.numbering[n.numId]; return def ? def.kind || 'bullet' : null; };
  const allSame = paras.every((p) => kindOf(p.node) === kind);
  if (!dispatch) return true;
  const tr = state.tr;
  const styles = doc.attrs.styles;
  const dflt = defaultParaStyle(styles);
  if (allSame) {
    for (const { node, pos } of paras) {
      const pPr = { ...node.attrs.pPr };
      const fromStyle = resolveStyle(styles, node.attrs.style).pPr.numbering;
      if (fromStyle) pPr.numbering = null; else delete pPr.numbering;
      delete pPr.checked;
      tr.setNodeMarkup(pos, null, { ...node.attrs, style: node.attrs.style === 'ListParagraph' ? dflt : node.attrs.style, pPr });
    }
    dispatch(tr);
    return true;
  }
  // join the list just above or below when it is the same kind, else start a new one
  let numId = null;
  const neighbour = (pos, before) => {
    const $p = doc.resolve(pos);
    const node = before ? $p.nodeBefore : $p.nodeAfter;
    if (!node || node.type !== N.paragraph) return null;
    const n = paraNumbering(doc, node.attrs);
    const def = n && doc.attrs.numbering[n.numId];
    return def && (def.kind || 'bullet') === kind && JSON.stringify(def.levels[0]) === JSON.stringify(LIST_PRESETS[preset]().levels[0]) ? n.numId : null;
  };
  const lastP = paras[paras.length - 1];
  numId = neighbour(paras[0].pos, true) || neighbour(lastP.pos + lastP.node.nodeSize, false);
  if (!numId) {
    numId = nextNumId(doc.attrs.numbering);
    tr.setDocAttribute('numbering', { ...doc.attrs.numbering, [numId]: LIST_PRESETS[preset]() });
  }
  for (const { node, pos } of paras) {
    if (!node.content.size && paras.length > 1) continue; // blank lines inside a selection stay blank
    const cur = paraNumbering(doc, node.attrs);
    const pPr = { ...node.attrs.pPr, numbering: { numId, level: cur ? cur.level || 0 : 0 } };
    delete pPr.indentLeft; delete pPr.indentFirst; delete pPr.checked;
    tr.setNodeMarkup(pos, null, { ...node.attrs, style: node.attrs.style === dflt && styles.ListParagraph ? 'ListParagraph' : node.attrs.style, pPr });
  }
  dispatch(tr);
  return true;
};
/** Change the look of the list the cursor is in (bullet shape, number format). */
export const setListPreset = (preset) => (state, dispatch) => {
  const def = LIST_PRESETS[preset] && LIST_PRESETS[preset]();
  if (!def) return false;
  const fmt = formatAt(state);
  if (!fmt.numId || fmt.list !== def.kind) return toggleList(def.kind, preset)(state, dispatch);
  if (dispatch) dispatch(state.tr.setDocAttribute('numbering', { ...state.doc.attrs.numbering, [fmt.numId]: def }));
  return true;
};
export const listLevel = (dir) => (state, dispatch) => {
  const paras = selectedParas(state).filter((p) => paraNumbering(state.doc, p.node.attrs));
  if (!paras.length) return false;
  if (dispatch) {
    const tr = state.tr;
    for (const { node, pos } of paras) {
      const n = paraNumbering(state.doc, node.attrs);
      const level = Math.max(0, Math.min(8, (n.level || 0) + dir));
      const pPr = { ...node.attrs.pPr, numbering: { numId: n.numId, level } };
      delete pPr.indentLeft; delete pPr.indentFirst;
      tr.setNodeMarkup(pos, null, { ...node.attrs, pPr });
    }
    dispatch(tr);
  }
  return true;
};
/** Start the numbers again at this paragraph (the rest of the list follows it). */
export function restartList(state, dispatch) {
  const fmt = formatAt(state);
  if (!fmt.numId) return false;
  if (dispatch) {
    const doc = state.doc;
    const numId = nextNumId(doc.attrs.numbering);
    const tr = state.tr.setDocAttribute('numbering', { ...doc.attrs.numbering, [numId]: structuredClone(doc.attrs.numbering[fmt.numId]) });
    const start = selectedParas(state)[0].pos;
    doc.descendants((node, pos) => {
      if (node.type !== N.paragraph) return node.type !== N.toc;
      if (pos < start) return false;
      const n = node.attrs.pPr.numbering;
      if (n && n.numId === fmt.numId) tr.setNodeMarkup(pos, null, { ...node.attrs, pPr: { ...node.attrs.pPr, numbering: { ...n, numId } } });
      return false;
    });
    dispatch(tr);
  }
  return true;
}
export const toggleChecked = (pos) => (state, dispatch) => {
  const node = state.doc.nodeAt(pos);
  if (!node || node.type !== N.paragraph) return false;
  if (dispatch) {
    const pPr = { ...node.attrs.pPr };
    if (pPr.checked) delete pPr.checked; else pPr.checked = true;
    dispatch(state.tr.setNodeMarkup(pos, null, { ...node.attrs, pPr }));
  }
  return true;
};

// ---- keys -------------------------------------------------------------------------------
export function enter(state, dispatch) {
  const sel = state.selection;
  if (sel instanceof NodeSelection && sel.node.isBlock) {
    if (dispatch) {
      const pos = sel.to;
      const tr = state.tr.insert(pos, N.paragraph.create({ style: defaultParaStyle(state.doc.attrs.styles) }));
      dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView());
    }
    return true;
  }
  const { $from, $to } = sel;
  if (!$from.parent.isTextblock || $from.parent.type !== N.paragraph) return false;
  const para = $from.parent;
  const styles = state.doc.attrs.styles;
  // Enter on an empty list item ends the list (or steps one level out)
  if (sel.empty && para.content.size === 0 && para.attrs.pPr.numbering) {
    if ((para.attrs.pPr.numbering.level || 0) > 0) return listLevel(-1)(state, dispatch);
    return toggleList(formatAt(state).list || 'bullet')(state, dispatch);
  }
  if (dispatch) {
    const atEnd = $to.parentOffset === $to.parent.content.size;
    const atStart = sel.empty && $from.parentOffset === 0 && para.content.size > 0;
    const next = atEnd && styles[para.attrs.style] && styles[para.attrs.style].next && styles[styles[para.attrs.style].next] ? styles[para.attrs.style].next : para.attrs.style;
    let pPr = { ...para.attrs.pPr };
    delete pPr.pageBreakBefore; delete pPr.checked;
    if (next !== para.attrs.style) pPr = {};
    const marks = state.storedMarks || (sel.empty ? $from.marks() : null);
    const tr = state.tr;
    if (!sel.empty) tr.deleteSelection();
    const at = tr.mapping.map($from.pos);
    if (atStart) {
      // a new empty paragraph above; this one keeps its text and all it had
      const first = { ...para.attrs.pPr };
      tr.split(at, 1, [{ type: N.paragraph, attrs: { ...para.attrs } }]);
      delete first.checked;
      tr.setNodeMarkup(tr.mapping.map($from.before()), null, { ...para.attrs, pPr: first, track: null });
    } else {
      tr.split(at, 1, [{ type: N.paragraph, attrs: { style: next, pPr, track: null } }]);
      const moved = tr.doc.nodeAt(tr.mapping.map($from.before()));
      if (moved && para.attrs.track) {
        // the paragraph break that was tracked belongs to the second half now
        tr.setNodeMarkup(tr.mapping.map($from.before()), null, { ...moved.attrs, track: null });
        const second = tr.selection.$from;
        tr.setNodeMarkup(second.before(), null, { ...second.parent.attrs, track: para.attrs.track });
      }
    }
    if (marks && next === para.attrs.style) tr.ensureMarks(marks.filter((m) => m.type !== M.link && m.type !== M.comment && m.type !== M.ins && m.type !== M.del));
    dispatch(tr.scrollIntoView());
  }
  return true;
}
export function backspace(state, dispatch) {
  const sel = state.selection;
  if (!sel.empty) return false;
  const { $from } = sel;
  if ($from.parent.type !== N.paragraph || $from.parentOffset !== 0) return false;
  const para = $from.parent;
  // at the very start of a list item: first take the bullet or number off
  if (paraNumbering(state.doc, para.attrs)) return toggleList(formatAt(state).list || 'bullet')(state, dispatch);
  const eff = effectivePara(state.doc, para.attrs.style, para.attrs.pPr).pPr;
  if (para.attrs.pPr.indentFirst > 0 || para.attrs.pPr.indentLeft > 0) return setPara(para.attrs.pPr.indentFirst > 0 ? { indentFirst: undefined } : { indentLeft: Math.max(0, (eff.indentLeft || 0) - 36) || undefined })(state, dispatch);
  return false;
}
export function insertTabOrIndent(dir) {
  return (state, dispatch, view) => {
    if (inTable(state)) {
      if (pmTables.goToNextCell(dir)(state, dispatch)) return true;
      if (dir > 0 && dispatch) { pmTables.addRowAfter(state, dispatch); if (view) pmTables.goToNextCell(1)(view.state, view.dispatch); return true; }
      return dir > 0;
    }
    const { $from, empty } = state.selection;
    const paras = selectedParas(state);
    if (paras.length > 1 || (paras.length === 1 && paraNumbering(state.doc, paras[0].node.attrs) && (!empty || $from.parentOffset === 0))) return indent(dir)(state, dispatch);
    if (dir < 0) return true;
    if (!$from.parent.isTextblock) return false;
    if (dispatch) dispatch(state.tr.replaceSelectionWith(N.tab.create(), true).scrollIntoView());
    return true;
  };
}
export function lineBreak(state, dispatch) {
  if (!state.selection.$from.parent.isTextblock) return false;
  if (dispatch) dispatch(state.tr.replaceSelectionWith(N.hard_break.create(), true).scrollIntoView());
  return true;
}
export function selectAll(state, dispatch) {
  if (dispatch) dispatch(state.tr.setSelection(new AllSelection(state.doc)));
  return true;
}

// ---- inserting ---------------------------------------------------------------------------
/** The paragraph directly inside a section that the cursor is in, or null (inside a table, say). */
function bodyPara(state) {
  const { $from } = state.selection;
  if ($from.depth === 2 && $from.parent.type === N.paragraph && $from.node(1).type === N.section) return { node: $from.parent, pos: $from.before(2) };
  return null;
}
/** Put a block (a break, a table, a contents list) at the cursor, splitting the paragraph when the cursor is inside one. */
function insertBlock(state, tr, block, { allowInCell = false } = {}) {
  const sel = tr.selection;
  if (sel instanceof NodeSelection && sel.node.isBlock) { const pos = sel.to; tr.insert(pos, block); return pos; }
  if (!sel.empty) tr.deleteSelection();
  const $from = tr.selection.$from;
  if (!$from.parent.isTextblock) return null;
  const depth = $from.depth;
  if (!allowInCell && !(depth === 2 && $from.node(1).type === N.section)) return null;
  const para = $from.parent;
  let pos;
  if (para.content.size === 0 && !para.attrs.pPr.numbering) {
    pos = $from.before(depth);
    // an empty paragraph makes way, unless a table needs one after it to type in
    tr.insert(pos, block);
    return pos;
  }
  if ($from.parentOffset === 0) { pos = $from.before(depth); tr.insert(pos, block); return pos; }
  if ($from.parentOffset === para.content.size) {
    pos = $from.after(depth);
    tr.insert(pos, block);
    const after = tr.doc.resolve(pos + block.nodeSize);
    if (!after.nodeAfter || !after.nodeAfter.isTextblock) tr.insert(pos + block.nodeSize, N.paragraph.create({ style: defaultParaStyle(state.doc.attrs.styles) }));
    tr.setSelection(TextSelection.create(tr.doc, pos + block.nodeSize + 1));
    return pos;
  }
  tr.split($from.pos, 1);
  pos = tr.selection.$from.before(depth);
  tr.insert(pos, block);
  return pos;
}
export const insertBreak = (kind = 'page') => (state, dispatch) => {
  if (!bodyPara(state) && !(state.selection instanceof NodeSelection && state.selection.$from.depth === 1)) return false;
  if (dispatch) {
    const tr = state.tr;
    if (insertBlock(state, tr, N.page_break.create({ kind })) === null) return false;
    dispatch(tr.scrollIntoView());
  }
  return true;
};
export const insertSectionBreak = (breakType = 'nextPage') => (state, dispatch) => {
  const bp = bodyPara(state);
  if (!bp) return false;
  if (dispatch) {
    const tr = state.tr;
    if (!tr.selection.empty) tr.deleteSelection();
    let $from = tr.selection.$from;
    if ($from.parentOffset > 0 && $from.parentOffset < $from.parent.content.size) { tr.split($from.pos, 1); $from = tr.selection.$from; }
    // the boundary between blocks where the section is cut
    let cut = $from.parentOffset === 0 && $from.parent.content.size > 0 ? $from.before(2) : $from.parentOffset === 0 ? $from.before(2) : $from.after(2);
    const sec = $from.node(1), secStart = $from.start(1), secEnd = $from.end(1);
    const blank = () => N.paragraph.create({ style: defaultParaStyle(state.doc.attrs.styles) });
    if (cut === secStart) { tr.insert(cut, blank()); cut += 2; }
    if (cut >= secEnd + (cut > secEnd ? 0 : 0) && cut === tr.doc.resolve(cut).end(1)) tr.insert(cut, blank());
    const attrs = { ...sec.attrs, headers: { default: null, first: null, even: null }, footers: { default: null, first: null, even: null }, titlePage: false, breakType, pageNum: { fmt: sec.attrs.pageNum.fmt, start: null } };
    tr.split(cut, 1, [{ type: N.section, attrs }]);
    tr.setSelection(TextSelection.near(tr.doc.resolve(cut + 2), 1));
    dispatch(tr.scrollIntoView());
  }
  return true;
};
const emptyPara = (state) => N.paragraph.create({ style: defaultParaStyle(state.doc.attrs.styles) });
export const insertTable = (rows, cols, style = 'TableGrid') => (state, dispatch) => {
  if (!state.selection.$from.parent.isTextblock && !(state.selection instanceof NodeSelection)) return false;
  if (dispatch) {
    let width = contentWidthPx(state);
    const cell = ancestor(state, N.table_cell);
    if (cell) width = Math.max(60, (cell.node.attrs.colwidth ? cell.node.attrs.colwidth.reduce((a, b) => a + b, 0) : Math.floor(width / 2)) - 16);
    const w = Math.max(24, Math.floor(width / cols));
    const mkRow = () => N.table_row.create(null, Array.from({ length: cols }, () => N.table_cell.create({ colwidth: [w] }, emptyPara(state))));
    const table = N.table.create({ style: state.doc.attrs.styles[style] ? style : 'TableGrid', look: { ...TABLE_LOOK } }, Array.from({ length: rows }, mkRow));
    const tr = state.tr;
    const pos = insertBlock(state, tr, table, { allowInCell: true });
    if (pos === null) return false;
    // a table at the very end needs a paragraph after it to carry on typing
    const $after = tr.doc.resolve(pos + table.nodeSize);
    if (!$after.nodeAfter) tr.insert(pos + table.nodeSize, emptyPara(state));
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 3), 1));
    dispatch(tr.scrollIntoView());
  }
  return true;
};
export const insertInline = (node) => (state, dispatch) => {
  const sel = state.selection;
  if (!sel.$from.parent.isTextblock && !(sel instanceof NodeSelection && sel.node.isInline)) return false;
  if (dispatch) {
    const marks = (state.storedMarks || sel.$from.marks()).filter((m) => m.type !== M.ins && m.type !== M.del);
    const withMarks = node.isText || node.type === N.image ? node : node.mark(marks.filter((m) => m.type !== M.link && m.type !== M.comment));
    dispatch(state.tr.replaceSelectionWith(withMarks, false).scrollIntoView());
  }
  return true;
};
export const insertText = (text) => (state, dispatch) => {
  if (!state.selection.$from.parent.isTextblock) return false;
  if (dispatch) dispatch(state.tr.insertText(text).scrollIntoView());
  return true;
};
/** Put a picture at the cursor and leave it selected, ready to be resized or wrapped. */
export const insertImage = (attrs) => (state, dispatch) => {
  const sel = state.selection;
  if (!sel.$from.parent.isTextblock && !(sel instanceof NodeSelection && sel.node.isInline)) return false;
  if (dispatch) {
    const tr = state.tr.replaceSelectionWith(N.image.create(attrs), false);
    const at = tr.selection.from - 1;
    if (at >= 0 && tr.doc.nodeAt(at) && tr.doc.nodeAt(at).type === N.image) tr.setSelection(NodeSelection.create(tr.doc, at));
    dispatch(tr.scrollIntoView());
  }
  return true;
};
export const insertField = (attrs) => insertInline(N.field.create(attrs));
export const insertNote = (kind) => (state, dispatch) => insertInline(N.note.create({ kind, content: [{ type: 'paragraph', attrs: { style: kind === 'endnote' ? 'EndnoteText' : 'FootnoteText', pPr: {}, track: null } }] }))(state, dispatch);
export const insertToc = (attrs = {}) => (state, dispatch) => {
  if (!bodyPara(state)) return false;
  if (dispatch) {
    const tr = state.tr;
    if (insertBlock(state, tr, N.toc.create({ min: 1, max: 3, title: 'Contents', entries: [], ...attrs })) === null) return false;
    dispatch(tr.scrollIntoView());
  }
  return true;
};
export function insertRule(state, dispatch) {
  const paras = selectedParas(state);
  if (!paras.length) return false;
  if (dispatch) {
    const { node, pos } = paras[paras.length - 1];
    const rule = N.paragraph.create({ style: defaultParaStyle(state.doc.attrs.styles), pPr: { border: { bottom: { style: 'single', width: 0.75, color: '#8A8F98', space: 1 } }, spaceAfter: 8, line: 1, lineRule: 'auto' } });
    const tr = state.tr;
    if (node.content.size === 0) { tr.setNodeMarkup(pos, null, rule.attrs); const end = pos + node.nodeSize; tr.insert(end, emptyPara(state)); tr.setSelection(TextSelection.create(tr.doc, end + 1)); } else {
      const at = pos + node.nodeSize;
      tr.insert(at, [rule, emptyPara(state)]);
      tr.setSelection(TextSelection.create(tr.doc, at + rule.nodeSize + 1));
    }
    dispatch(tr.scrollIntoView());
  }
  return true;
}
/** Add, change or remove a link. With no selection, `text` is inserted and linked. */
export const setLink = (href, text) => (state, dispatch) => {
  const { from, to, empty, $from } = state.selection;
  const ext = linkRange(state);
  if (!href) {
    if (!ext) return false;
    if (dispatch) dispatch(state.tr.removeMark(ext.from, ext.to, M.link));
    return true;
  }
  if (dispatch) {
    const tr = state.tr;
    const mark = M.link.create({ href, title: null });
    if (ext && empty) {
      if (text !== undefined && text !== state.doc.textBetween(ext.from, ext.to)) tr.replaceWith(ext.from, ext.to, schema.text(text || href, [...$from.marks().filter((m) => m.type !== M.link), mark]));
      else tr.removeMark(ext.from, ext.to, M.link).addMark(ext.from, ext.to, mark);
    } else if (empty) tr.replaceSelectionWith(schema.text(text || href, [...(state.storedMarks || $from.marks()).filter((m) => m.type !== M.link), mark]), false);
    else if (text !== undefined && text && text !== state.doc.textBetween(from, to)) tr.replaceWith(from, to, schema.text(text, [...$from.marksAcross(state.selection.$to) || [], mark]));
    else tr.addMark(from, to, mark);
    dispatch(tr.scrollIntoView());
  }
  return true;
};
/** The whole stretch of text that carries the link at the cursor. */
export function linkRange(state) {
  const { $from, from, to } = state.selection;
  if (!$from.parent.isTextblock) return null;
  const start = $from.start();
  let hit = null;
  let run = null;
  $from.parent.forEach((child, off) => {
    const link = child.marks.find((m) => m.type === M.link);
    const a = start + off, b = a + child.nodeSize;
    if (link && run && run.href === link.attrs.href && run.to === a) run.to = b;
    else run = link ? { from: a, to: b, href: link.attrs.href } : null;
    if (run && run.from <= from && run.to >= Math.min(to, run.to) && from <= run.to && (from < run.to || from === to)) hit = run;
  });
  return hit && hit.from <= from && hit.to >= from ? hit : null;
}

// ---- comments ---------------------------------------------------------------------------
export const addComment = (comment) => (state, dispatch) => {
  let { from, to } = state.selection;
  if (state.selection.empty) { const w = wordAt(state, from); if (!w) return false; from = w.from; to = w.to; }
  if (dispatch) {
    const tr = state.tr.setDocAttribute('comments', { ...state.doc.attrs.comments, [comment.id]: comment });
    tr.addMark(from, to, M.comment.create({ id: comment.id }));
    dispatch(tr.setMeta('skipTrack', true));
  }
  return true;
};
export const updateComments = (fn) => (state, dispatch) => {
  if (dispatch) {
    const next = fn(structuredClone(state.doc.attrs.comments));
    const tr = state.tr.setDocAttribute('comments', next);
    // marks of comments that no longer exist come off
    const gone = new Set();
    state.doc.descendants((node) => { for (const m of node.marks) if (m.type === M.comment && !next[m.attrs.id]) gone.add(m.attrs.id); return true; });
    for (const id of gone) tr.removeMark(0, state.doc.content.size, M.comment.create({ id }));
    dispatch(tr.setMeta('skipTrack', true));
  }
  return true;
};
/** Where a comment's marked text is: { from, to } or null. */
export function commentRange(doc, id) {
  let from = null, to = null;
  doc.descendants((node, pos) => {
    if (node.isInline && node.marks.some((m) => m.type === M.comment && m.attrs.id === id)) { if (from === null) from = pos; to = pos + node.nodeSize; }
    return true;
  });
  return from === null ? null : { from, to };
}

// ---- tables -----------------------------------------------------------------------------
export const tableCmd = (name) => (state, dispatch, view) => {
  if (!inTable(state)) return false;
  return pmTables[name](state, dispatch, view);
};
export const setCells = (patch) => (state, dispatch) => {
  if (!inTable(state)) return false;
  if (dispatch) {
    const tr = state.tr;
    const sel = state.selection;
    const cells = [];
    if (sel instanceof pmTables.CellSelection) sel.forEachCell((node, pos) => cells.push({ node, pos }));
    else { const c = ancestor(state, N.table_cell); if (c) cells.push(c); }
    for (const { node, pos } of cells) tr.setNodeMarkup(pos, null, { ...node.attrs, ...(typeof patch === 'function' ? patch(node.attrs) : patch) });
    dispatch(tr);
  }
  return true;
};
export const setTable = (patch) => (state, dispatch) => {
  const t = ancestor(state, N.table);
  if (!t) return false;
  if (dispatch) dispatch(state.tr.setNodeMarkup(t.pos, null, { ...t.node.attrs, ...patch }));
  return true;
};
export const setRow = (patch) => (state, dispatch) => {
  const r = ancestor(state, N.table_row);
  if (!r) return false;
  if (dispatch) dispatch(state.tr.setNodeMarkup(r.pos, null, { ...r.node.attrs, ...patch }));
  return true;
};
/** Make every column of the table the same width, filling the text area. */
export function distributeColumns(state, dispatch) {
  const t = ancestor(state, N.table);
  if (!t) return false;
  if (dispatch) {
    const map = pmTables.TableMap.get(t.node);
    const w = Math.max(24, Math.floor(contentWidthPx(state) / map.width));
    const tr = state.tr;
    t.node.descendants((node, pos) => {
      if (node.type === N.table_cell) { tr.setNodeMarkup(t.pos + 1 + pos, null, { ...node.attrs, colwidth: new Array(node.attrs.colspan).fill(w) }); return false; }
      return true;
    });
    dispatch(tr);
  }
  return true;
}
export function selectTable(state, dispatch) {
  const t = ancestor(state, N.table);
  if (!t) return false;
  if (dispatch) dispatch(state.tr.setSelection(NodeSelection.create(state.doc, t.pos)));
  return true;
}

// ---- pages, sections, the document's settings ----------------------------------------------
/** Change the page setup of the section the cursor is in, or of every section. */
/** Change the section the cursor is in (or every section, or the section with this number). */
export const setSection = (patch, all = false, index = null) => (state, dispatch) => {
  if (dispatch) {
    const tr = state.tr;
    const cur = currentSection(state);
    state.doc.forEach((node, pos, i) => {
      if (!all && (index === null ? pos !== cur.pos : i !== index)) return;
      const p = typeof patch === 'function' ? patch(node.attrs) : patch;
      tr.setNodeMarkup(pos, null, { ...defaultSection(), ...node.attrs, ...p });
    });
    dispatch(tr.setMeta('skipTrack', true));
  }
  return true;
};
export const setDocAttr = (name, value) => (state, dispatch) => {
  if (dispatch) dispatch(state.tr.setDocAttribute(name, typeof value === 'function' ? value(state.doc.attrs[name]) : value).setMeta('skipTrack', true));
  return true;
};
export const patchSettings = (patch) => setDocAttr('settings', (s) => ({ ...s, ...patch }));

// ---- format painter -----------------------------------------------------------------------
export function copyFormat(state) {
  const fmt = formatAt(state);
  const { $from, empty } = state.selection;
  let marks = empty ? (state.storedMarks || $from.marks()) : [];
  if (!empty) { let found = false; state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => { if (!found && node.isInline) { marks = node.marks; found = true; } return !found; }); }
  return { marks: jsonMarks(marks.filter((m) => FORMAT_MARKS.includes(m.type.name))), style: fmt.para ? fmt.para.attrs.style : null, pPr: fmt.para ? fmt.para.attrs.pPr : {} };
}
export const pasteFormat = (saved) => (state, dispatch) => {
  if (!saved) return false;
  if (dispatch) {
    const tr = state.tr;
    let { from, to } = state.selection;
    const paras = selectedParas(state);
    if (state.selection.empty) { const w = wordAt(state, from); if (w) { from = w.from; to = w.to; } }
    if (to > from) {
      for (const name of FORMAT_MARKS) tr.removeMark(from, to, M[name]);
      for (const m of pmMarks(saved.marks)) tr.addMark(from, to, m);
    }
    // whole paragraphs (or just a click) take the paragraph's look too
    const whole = state.selection.empty || paras.length > 1;
    if (whole && saved.style) {
      for (const { node, pos } of paras) {
        const pPr = { ...saved.pPr };
        if (node.attrs.pPr.numbering !== undefined) pPr.numbering = node.attrs.pPr.numbering; else delete pPr.numbering;
        delete pPr.checked;
        tr.setNodeMarkup(pos, null, { ...node.attrs, style: saved.style, pPr });
      }
    }
    dispatch(tr);
  }
  return true;
};

export { rPrToMarks, Fragment, Slice, pmCommands };
