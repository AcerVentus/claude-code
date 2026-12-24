// Typing into a shape or a table cell. The text being edited is a ProseMirror editor laid exactly
// over the place the slide's drawing leaves for it, and it produces the same markup with the
// same CSS as the drawing (render/text.js), so nothing jumps when a box is opened for typing.
// Every change goes straight into the deck as a step of its history: there is one undo list.
import { EditorState, EditorView, Schema, Plugin, Decoration, DecorationSet, TextSelection, AllSelection, Slice, Fragment, keymap, pmCommands } from '../vendor/prosemirror.js';
import { app, containerNow, partNow, slideNumber } from './state.js';
import { findShape, levelDefaults, bodyPropsOf, lookOf, boxOf, isEmptyText, para as newPara, textBody } from './core/model.js';
import { placed } from './core/transform.js';
import { shapePaths } from './core/geometry.js';
import { EMU_PX } from './core/units.js';
import { styledCell } from './core/tablestyles.js';
import { originOf, tableSize, ownBox, bodiesOf } from './core/ops.js';
import { runCss, paragraphLooks, bodyShell, bodyHtml, textEnv, formatDate } from './render/text.js';
import { textPlace, cellDefaults } from './render/slide.js';
import { lineRatio } from './fonts.js';

let ENV = null;       // colours and fonts of the slide whose text is being edited
const css = (rp) => (ENV ? runCss(rp, ENV) : '');
const same = (a, b) => JSON.stringify(a || {}) === JSON.stringify(b || {});
const clean = (o) => { const out = {}; for (const [k, v] of Object.entries(o || {})) if (v !== null && v !== undefined) out[k] = v; return out; };
/** Settings laid over others: a value of null takes the setting off again. */
const patched = (base, patch) => { const out = { ...(base || {}) }; for (const [k, v] of Object.entries(patch)) { if (v === null || v === undefined) delete out[k]; else out[k] = v; } return out; };

export const schema = new Schema({
  nodes: {
    doc: { content: 'para+' },
    para: { content: 'inline*', attrs: { pr: { default: {} }, end: { default: {} }, def: { default: null } }, toDOM: () => ['p', { class: 'sl-p' }, 0] },
    text: { group: 'inline' },
    br: { group: 'inline', inline: true, selectable: false, attrs: { run: { default: { t: 'br', rp: {} } } }, toDOM: () => ['br'] },
    // a slide number or a date: shown as what it stands for, and moved or deleted as one thing
    fld: { group: 'inline', inline: true, atom: true, attrs: { run: {}, shown: { default: '' } }, toDOM: (n) => ['span', { class: 'sl-fld', contenteditable: 'false', style: css(n.attrs.run.rp) }, n.attrs.shown || ' '] },
    // something this app does not edit (an equation): kept in its place
    kept: { group: 'inline', inline: true, atom: true, attrs: { run: {} }, toDOM: () => ['span', { class: 'sl-keptrun', contenteditable: 'false' }] },
  },
  marks: {
    rp: { attrs: { rp: { default: {} } }, inclusive: true, toDOM: (m) => ['span', { style: css(m.attrs.rp), ...(m.attrs.rp.link ? { 'data-link': '1' } : {}) }, 0] },
  },
});
const RP = schema.marks.rp;
const rpOf = (marks) => { const m = (marks || []).find((x) => x.type === RP); return m ? m.attrs.rp : {}; };
const markFor = (rp) => (rp && Object.keys(rp).length ? [RP.create({ rp })] : []);

// ---- between the deck's text and the editor's ---------------------------------------------------
function fieldText(run, ctx) {
  if (run.type === 'slidenum' && ctx.number) return String(ctx.number);
  if (/^datetime/.test(run.type || '')) return formatDate(ctx.now || new Date(), run.type);
  return run.text || '';
}
export function bodyToDoc(body, ctx = {}) {
  const paras = (body && body.paras && body.paras.length ? body.paras : [{ pr: {}, runs: [], end: {} }]).map((p) => {
    const kids = [];
    for (const r of p.runs || []) {
      if (r.t === 'r') { if (r.text) kids.push(schema.text(r.text, markFor(r.rp))); }
      else if (r.t === 'br') kids.push(schema.nodes.br.create({ run: r }));
      else if (r.t === 'fld') kids.push(schema.nodes.fld.create({ run: r, shown: fieldText(r, ctx) }));
      else kids.push(schema.nodes.kept.create({ run: r }));
    }
    return schema.nodes.para.create({ pr: p.pr || {}, end: p.end || {}, def: p.def || null }, kids);
  });
  return schema.nodes.doc.create(null, paras);
}
export function docToBody(doc, base) {
  const paras = [];
  doc.forEach((node) => {
    const runs = [];
    node.forEach((child) => {
      if (child.isText) {
        const rp = rpOf(child.marks);
        const last = runs[runs.length - 1];
        if (last && last.t === 'r' && same(last.rp, rp)) last.text += child.text; else runs.push({ t: 'r', text: child.text, rp: structuredClone(rp) });
      } else runs.push(structuredClone(child.attrs.run));
    });
    const p = { pr: structuredClone(node.attrs.pr || {}), runs, end: structuredClone(node.attrs.end || {}) };
    if (node.attrs.def) p.def = structuredClone(node.attrs.def);
    paras.push(p);
  });
  return { props: (base && base.props) || {}, lst: (base && base.lst) || {}, paras };
}

// ---- making text fit ----------------------------------------------------------------------------
const measureBox = () => document.getElementById('measure');
function measure(html) {
  const box = measureBox();
  box.innerHTML = html;
  const el = box.firstElementChild;
  const flow = el.querySelector('.sl-flow');
  const out = { h: el.offsetHeight, w: el.offsetWidth, flowW: flow ? flow.offsetWidth : 0, flowH: flow ? flow.offsetHeight : 0 };
  box.textContent = '';
  return out;
}
// the steps PowerPoint shrinks text by: the size, and how much is taken off the line spacing
const SHRINK = [[1, 0], [0.925, 0.1], [0.85, 0.2], [0.775, 0.2], [0.7, 0.2], [0.625, 0.2], [0.55, 0.2], [0.475, 0.2], [0.4, 0.2], [0.325, 0.2], [0.25, 0.2]];
/**
 * Bring a shape's box or the size of its text in line with its text, as its "fit" setting asks:
 * a box that grows with its text gets the height (and, where lines do not wrap, the width) of
 * the text; text that shrinks to fit gets the largest size at which it fits. Changes the shape
 * in place; returns true when it changed anything.
 */
export function fitText(deck, container, shape) {
  if (!shape || shape.kind !== 'sp' || !shape.text) return false;
  const props = bodyPropsOf(deck, container, shape);
  if (props.autofit !== 'shape' && props.autofit !== 'norm') return false;
  if (props.vert && props.vert !== 'horz') return false;
  const box = boxOf(deck, container, shape);
  const look = lookOf(deck, container, shape);
  const rect = shapePaths(look.geom, box.w, box.h, 1 / EMU_PX).rect;
  const rw = Math.max(1, rect.r - rect.l), rh = Math.max(1, rect.b - rect.t);
  const env = textEnv(deck, container, { ratio: lineRatio });
  const empty = isEmptyText(shape.text);
  if (props.autofit === 'norm') {
    let pick = SHRINK[SHRINK.length - 1];
    if (empty) pick = SHRINK[0];
    else for (const step of SHRINK) { if (measure(bodyHtml(deck, container, shape, shape.text, rw, rh, env, { auto: true, fit: { scale: step[0], red: step[1] } })).h <= rh + 0.75) { pick = step; break; } }
    const own = shape.text.props || (shape.text.props = {});
    const was = [own.fontScale || 1, own.lnSpcRed || 0];
    if (was[0] === pick[0] && was[1] === pick[1]) return false;
    own.autofit = 'norm';
    if (pick[0] === 1) delete own.fontScale; else own.fontScale = pick[0];
    if (pick[1] === 0) delete own.lnSpcRed; else own.lnSpcRed = pick[1];
    return true;
  }
  // the box follows the text
  const m = measure(bodyHtml(deck, container, shape, shape.text, rw, rh, env, { auto: true }));
  let changed = false;
  const dh = (m.h - rh) * EMU_PX;
  if (Math.abs(dh) > 4000) {
    ownBox(deck, container, shape);
    // the edge the text is anchored to stays where it is
    if (props.anchor === 'ctr') shape.y = Math.round(shape.y - dh / 2); else if (props.anchor === 'b') shape.y = Math.round(shape.y - dh);
    shape.h = Math.max(0, Math.round(shape.h + dh));
    changed = true;
  }
  if (props.wrap === false) {
    const insets = ((props.lIns ?? 91440) + (props.rIns ?? 91440)) / EMU_PX;
    const dw = (m.flowW + insets - rw) * EMU_PX;
    if (Math.abs(dw) > 4000) {
      ownBox(deck, container, shape);
      const first = shape.text.paras[0] ? { ...levelDefaults(deck, container, shape, shape.text.paras[0].pr.lvl || 0).pr, ...shape.text.paras[0].pr }.algn : 'l';
      if (first === 'ctr') shape.x = Math.round(shape.x - dw / 2); else if (first === 'r') shape.x = Math.round(shape.x - dw);
      shape.w = Math.max(0, Math.round(shape.w + dw));
      changed = true;
    }
  }
  return changed;
}
/** Make the rows of a table at least as tall as their text. Changes the table in place. */
export function fitTableRows(deck, container, table) {
  const env = textEnv(deck, container, { ratio: lineRatio });
  const sum = table.cols.reduce((a, b) => a + b, 0) || 1;
  const kx = (table.w || sum) / sum;
  let changed = false;
  table.rows.forEach((row, r) => {
    let need = 0;
    row.cells.forEach((cell, c) => {
      if (!cell || cell.hMerge || cell.vMerge || (cell.rowSpan || 1) > 1) return;
      let cw = 0;
      for (let i = c; i < Math.min(table.cols.length, c + (cell.gridSpan || 1)); i++) cw += (table.cols[i] * kx) / EMU_PX;
      const cd = cellDefaults(cell, styledCell(deck, table, r, c));
      need = Math.max(need, measure(bodyHtml(deck, container, table, cell.text || textBody([newPara()]), cw, 0, env, { cell: cd, auto: true })).h);
    });
    const h = Math.round(need * EMU_PX);
    if (h > row.h + 2000) { row.h = h; changed = true; }
  });
  if (changed) tableSize(table);
  return changed;
}
/** Fit every text of the shapes with these ids (after a change of size or of formatting). */
export function fitShapes(deck, container, ids) {
  let any = false;
  for (const id of ids) {
    const f = findShape(container, id);
    if (!f) continue;
    if (f.shape.kind === 'tbl') any = fitTableRows(deck, container, f.shape) || any;
    else any = fitText(deck, container, f.shape) || any;
  }
  return any;
}

/** One step up or down the usual sizes of type. */
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 88, 96];
export const stepSize = (cur, dir) => (dir > 0 ? SIZES.find((v) => v > cur + 0.01) || Math.min(400, Math.round(cur * 1.1)) : [...SIZES].reverse().find((v) => v < cur - 0.01) || Math.max(1, cur - 1));

// ---- the editor ---------------------------------------------------------------------------------
let session = null;
export const editing = () => session;
// what a shape that never held text gets when it is typed into: centred, as PowerPoint's shapes are
const FIRST_TEXT = Object.freeze({ props: { anchor: 'ctr' }, lst: {}, paras: [{ pr: { algn: 'ctr' }, runs: [], end: {} }] });

class TextSession {
  constructor(doc, shapeId, cell, host) {
    this.doc = doc; this.shapeId = shapeId; this.cell = cell; this.host = host;
    this.group = 0; this.count = 0; this.applying = false; this.closed = false;
    const c = containerNow(doc);
    ENV = textEnv(doc.deck, c, { ratio: lineRatio });
    this.bodyEl = document.createElement('div');
    this.flowEl = document.createElement('div');
    this.bodyEl.append(this.flowEl);
    host.replaceChildren(this.bodyEl);
    host.hidden = false;
    const self = this;
    const looks = new Plugin({
      props: {
        decorations(state) { return self.decorate(state); },
        attributes: () => ({ class: 'sl-flow', spellcheck: 'true', style: self.flowStyle || '' }),
        handleDOMEvents: {
          copy: (view, e) => self.copy(e, false),
          cut: (view, e) => self.copy(e, true),
        },
        handlePaste: (view, e) => self.paste(e),
        handleDrop: () => true,
      },
      appendTransaction: (trs, oldState, newState) => self.keepLook(trs, oldState, newState),
    });
    this.view = new EditorView({ mount: this.flowEl }, {
      state: EditorState.create({ doc: bodyToDoc(this.body() || textBody([newPara()]), this.ctx()), plugins: [keymap(this.keys()), keymap(pmCommands.baseKeymap), looks] }),
      dispatchTransaction: (tr) => this.dispatch(tr),
    });
    this.layout();
  }
  ctx() { return { number: slideNumber(this.doc), now: new Date() }; }
  shape() { const c = containerNow(this.doc); const f = c ? findShape(c, this.shapeId) : null; return f ? f.shape : null; }
  cellObj(shape = this.shape()) { return shape && this.cell ? (shape.rows[this.cell.r] || { cells: [] }).cells[this.cell.c] || null : null; }
  body() { const s = this.shape(); if (!s) return null; return this.cell ? (this.cellObj(s) || {}).text || null : s.text || FIRST_TEXT; }
  /** The shape as the drawing code should see it: one that never held text is shown with the empty text it is about to get. */
  seen() { const s = this.shape(); return s && !this.cell && !s.text ? { ...s, text: FIRST_TEXT } : s; }

  /** The look of every paragraph, as the drawing would give it. */
  decorate(state) {
    const s = this.seen(), c = containerNow(this.doc);
    if (!s || !c) return DecorationSet.empty;
    if (this.decoDoc === state.doc && this.decoSet && this.decoKey === this.modelKey) return this.decoSet;
    const body = docToBody(state.doc, this.body());
    const cd = this.cell ? cellDefaults(this.cellObj(s) || {}, styledCell(this.doc.deck, s, this.cell.r, this.cell.c)) : null;
    const shell = this.shell || { red: 0 };
    const list = paragraphLooks(this.doc.deck, c, s, body, ENV, { cell: cd, red: shell.red });
    const decos = [];
    let i = 0;
    state.doc.forEach((node, pos) => {
      const look = list[i++];
      const empty = node.content.size === 0;
      const attrs = { style: look.style + (empty ? css(node.attrs.end) : '') + (look.bullet ? look.bullet.vars : '') };
      if (look.bullet) attrs['data-bu'] = look.bullet.text;
      decos.push(Decoration.node(pos, pos + node.nodeSize, attrs));
    });
    this.decoDoc = state.doc; this.decoKey = this.modelKey;
    this.decoSet = DecorationSet.create(state.doc, decos);
    return this.decoSet;
  }
  /** Put the editor where the drawing leaves room for the text. Called after every drawing of the slide. */
  layout() {
    const s = this.seen(), c = containerNow(this.doc);
    if (!s || !c || this.closed) return;
    ENV = textEnv(this.doc.deck, c, { ratio: lineRatio });
    const z = this.doc.zoomNow || 1;
    const body = docToBody(this.view ? this.view.state.doc : bodyToDoc(this.body()), this.body());
    let shell;
    if (!this.cell) {
      const e = placed(this.doc.deck, c).find((x) => x.shape.id === this.shapeId);
      const tp = textPlace(this.doc.deck, c, e);
      shell = bodyShell(this.doc.deck, c, s, body, tp.w, tp.h);
      this.host.style.transform = `scale(${z}) ${tp.css} translate(${tp.x}px, ${tp.y}px)`;
      this.host.style.width = `${tp.w}px`; this.host.style.height = `${tp.h}px`;
    } else {
      const td = document.querySelector(`#slide g[data-id="${this.shapeId}"] td[data-cell="${this.cell.r},${this.cell.c}"]`);
      const canvas = document.getElementById('canvas').getBoundingClientRect();
      const r = td ? td.getBoundingClientRect() : { left: canvas.left, top: canvas.top, width: 100 * z, height: 30 * z };
      const cd = cellDefaults(this.cellObj(s) || {}, styledCell(this.doc.deck, s, this.cell.r, this.cell.c));
      shell = bodyShell(this.doc.deck, c, s, body, r.width / z, 0, { cell: cd, auto: true });
      this.host.style.transform = `translate(${r.left - canvas.left}px, ${r.top - canvas.top}px) scale(${z})`;
      this.host.style.width = `${r.width / z}px`; this.host.style.height = `${r.height / z}px`;
      // the text sits in its cell as the cell's alignment says
      shell.style += `min-height:${r.height / z}px;`;
      shell.cls = shell.cls.replace(/sl-a-\w+/, `sl-a-${cd.props.anchor === 'ctr' ? 'ctr' : cd.props.anchor === 'b' ? 'b' : 't'}`);
    }
    const key = `${shell.cls}|${shell.style}|${shell.flowStyle}|${shell.red}`;
    this.modelKey = `${key}|${this.doc.history.version}`;
    this.shell = shell;
    if (key !== this.shellKey) {
      this.shellKey = key;
      this.bodyEl.className = `${shell.cls} sl-editing`;
      this.bodyEl.style.cssText = shell.style;
      this.flowStyle = shell.flowStyle || '';
    }
    // the looks depend on the deck as well as on the text: draw them again
    if (this.view) this.view.dispatch(this.view.state.tr.setMeta('look', true));
  }

  dispatch(tr) {
    if (this.closed) return;
    const state = this.view.state.apply(tr);
    this.view.updateState(state);
    if (tr.docChanged && !tr.getMeta('reload')) this.write(tr);
    if (!tr.getMeta('look')) app.onTextSelection && app.onTextSelection();
  }
  /** Put the editor's text into the deck, as a step of its history. */
  write(tr) {
    const doc = this.doc;
    const base = this.body();
    const body = docToBody(this.view.state.doc, base === FIRST_TEXT ? structuredClone(FIRST_TEXT) : base);
    // typing joins into one step until a paragraph is added or a good many letters have gone by
    const parasChanged = tr.before.childCount !== tr.doc.childCount;
    if (parasChanged || ++this.count > 60 || tr.getMeta('paste') || tr.getMeta('format')) { this.group++; this.count = 0; }
    const label = tr.getMeta('format') ? 'Format text' : tr.getMeta('paste') ? 'Paste' : 'Typing';
    this.applying = true;
    try {
      doc.history.edit(label, [partNow(doc)], () => {
        const s = this.shape();
        if (!s) return;
        if (this.cell) { const cell = this.cellObj(s); if (cell) { cell.text = body; fitTableRows(doc.deck, containerNow(doc), s); } }
        else { s.text = body; fitText(doc.deck, containerNow(doc), s); }
      }, { merge: tr.getMeta('format') || tr.getMeta('paste') ? null : `type:${this.shapeId}:${this.cell ? `${this.cell.r},${this.cell.c}` : ''}:${this.group}` });
    } finally { this.applying = false; }
  }
  /** The deck changed under the editor (undo, redo): show its text again. */
  reload() {
    const body = this.body();
    if (!body) { closeEditor(); return; }
    const doc = bodyToDoc(body, this.ctx());
    const old = this.view.state;
    if (old.doc.eq(doc)) return;
    const tr = old.tr.replaceWith(0, old.doc.content.size, doc.content).setMeta('reload', true);
    const at = Math.min(old.selection.head, tr.doc.content.size);
    tr.setSelection(TextSelection.near(tr.doc.resolve(at)));
    this.view.dispatch(tr);
  }

  // ---- keeping the look of text that is typed ----
  keepLook(trs, oldState, newState) {
    if (!trs.some((t) => t.docChanged) || trs.some((t) => t.getMeta('reload'))) return null;
    const sel = newState.selection;
    if (!sel.empty) return null;
    const node = sel.$from.parent;
    if (node.type !== schema.nodes.para || node.content.size) return null;
    // a paragraph was emptied: what is typed next looks like what was deleted
    const before = oldState.storedMarks || (oldState.selection.empty ? oldState.selection.$from.marks() : (oldState.doc.nodeAt(oldState.selection.from) || {}).marks || oldState.selection.$from.marks());
    const oldPara = oldState.selection.$from.parent;
    const rp = oldPara.content.size ? rpOf(before) : node.attrs.end;
    if (same(rp, node.attrs.end)) return null;
    return newState.tr.setNodeMarkup(sel.$from.before(), null, { ...node.attrs, end: rp });
  }

  // ---- keys ----
  keys() {
    const run = (patch) => () => { this.setRun(patch); return true; };
    return {
      Enter: (state, dispatch) => this.enter(state, dispatch),
      'Shift-Enter': (state, dispatch) => { dispatch(state.tr.replaceSelectionWith(schema.nodes.br.create({ run: { t: 'br', rp: structuredClone(this.runAt(state)) } })).scrollIntoView()); return true; },
      Tab: () => this.tab(1),
      'Shift-Tab': () => this.tab(-1),
      'Mod-b': () => { this.setRun({ b: !this.effective().rp.b }); return true; },
      'Mod-i': () => { this.setRun({ i: !this.effective().rp.i }); return true; },
      'Mod-u': () => { const u = this.effective().rp.u; this.setRun({ u: u && u !== 'none' ? 'none' : 'sng' }); return true; },
      'Mod-z': () => { app.run('undo'); return true; },
      'Mod-y': () => { app.run('redo'); return true; },
      'Shift-Mod-z': () => { app.run('redo'); return true; },
      'Mod-e': () => { this.setPara({ algn: 'ctr' }); return true; },
      'Mod-l': () => { this.setPara({ algn: 'l' }); return true; },
      'Mod-r': () => { this.setPara({ algn: 'r' }); return true; },
      'Mod-j': () => { this.setPara({ algn: 'just' }); return true; },
      'Mod-]': run({ $grow: 1 }), 'Mod-[': run({ $grow: -1 }),
      Escape: () => { closeEditor(); app.afterEdit && app.afterEdit(); return true; },
    };
  }
  /** The settings text typed at the cursor would get. */
  runAt(state = this.view.state) {
    const sel = state.selection;
    if (state.storedMarks) return rpOf(state.storedMarks);
    const node = sel.$from.parent;
    if (node.type === schema.nodes.para && !node.content.size) return node.attrs.end || {};
    return rpOf(sel.empty ? sel.$from.marks() : (state.doc.nodeAt(sel.from) || {}).marks || sel.$from.marks());
  }
  enter(state, dispatch) {
    let tr = state.tr;
    if (!state.selection.empty) tr.deleteSelection();
    const $pos = tr.selection.$from;
    const node = $pos.parent;
    if (node.type !== schema.nodes.para) return false;
    // Enter in an empty, indented list item takes it one level back, as in PowerPoint
    if (!node.content.size && (node.attrs.pr.lvl || 0) > 0) { dispatch(tr.setNodeMarkup($pos.before(), null, { ...node.attrs, pr: { ...node.attrs.pr, lvl: node.attrs.pr.lvl - 1 } })); return true; }
    const rp = structuredClone(this.runAt(state));
    const atEnd = $pos.parentOffset === node.content.size;
    tr = tr.split($pos.pos, 1, [{ type: schema.nodes.para, attrs: { pr: node.attrs.pr, end: atEnd ? rp : node.attrs.end, def: node.attrs.def } }]);
    if (atEnd && !same(node.attrs.end, rp) && node.content.size) { /* the first half keeps its own end */ }
    dispatch(tr.scrollIntoView());
    return true;
  }
  tab(by) {
    if (this.cell) { app.cellTab && app.cellTab(by); return true; }
    const state = this.view.state, sel = state.selection;
    const s = this.shape(), c = containerNow(this.doc);
    const node = sel.$from.parent;
    const eff = { ...levelDefaults(this.doc.deck, c, s, node.attrs.pr.lvl || 0).pr, ...node.attrs.pr };
    const listed = eff.bu && eff.bu.t !== 'none';
    // in a list, Tab at the start of an item (or with several items selected) moves it a level in or out
    if (listed && (sel.$from.parentOffset === 0 || !sel.empty || by < 0)) { this.level(by); return true; }
    if (by < 0) return true;
    this.view.dispatch(state.tr.insertText('\t').scrollIntoView());
    return true;
  }

  // ---- formatting ----
  /** What the settings at the selection come to, with everything they take after: { rp, pr }. */
  effective() {
    const state = this.view.state, s = this.seen(), c = containerNow(this.doc);
    const node = state.selection.$from.parent;
    const cd = this.cell ? cellDefaults(this.cellObj(s) || {}, styledCell(this.doc.deck, s, this.cell.r, this.cell.c)) : null;
    const base = levelDefaults(this.doc.deck, c, s, (node.attrs.pr && node.attrs.pr.lvl) || 0, cd);
    return { rp: { ...base.rp, ...(node.attrs.def || {}), ...this.runAt(state) }, pr: { ...base.pr, ...node.attrs.pr }, own: this.runAt(state) };
  }
  resolveRun(patch, at) {
    if (patch.$grow) return { sz: stepSize(at.sz || 18, patch.$grow) };
    return patch;
  }
  setRun(patch) {
    const state = this.view.state, sel = state.selection;
    const tr = state.tr.setMeta('format', true);
    const s = this.shape(), c = containerNow(this.doc);
    const baseOf = (node) => { const b = levelDefaults(this.doc.deck, c, s, (node.attrs.pr && node.attrs.pr.lvl) || 0); return { ...b.rp, ...(node.attrs.def || {}) }; };
    if (sel.empty) {
      const node = sel.$from.parent;
      const cur = this.runAt(state);
      const next = patched(cur, this.resolveRun(patch, { ...baseOf(node), ...cur }));
      if (!node.content.size) tr.setNodeMarkup(sel.$from.before(), null, { ...node.attrs, end: next });
      tr.setStoredMarks(markFor(next));
      this.view.dispatch(tr);
      return;
    }
    state.doc.nodesBetween(sel.from, sel.to, (node, pos) => {
      if (node.type === schema.nodes.para) {
        // a paragraph whose end is inside the selection: text added at its end follows
        const endPos = pos + node.nodeSize - 1;
        if (endPos >= sel.from && endPos <= sel.to && (sel.to > endPos || sel.from <= pos + 1)) {
          tr.setNodeMarkup(pos, null, { ...node.attrs, end: patched(node.attrs.end, this.resolveRun(patch, { ...baseOf(node), ...node.attrs.end })) });
        }
        return true;
      }
      const parent = state.doc.resolve(pos).parent;
      if (node.isText) {
        const from = Math.max(pos, sel.from), to = Math.min(pos + node.nodeSize, sel.to);
        const cur = rpOf(node.marks);
        const next = patched(cur, this.resolveRun(patch, { ...baseOf(parent), ...cur }));
        tr.removeMark(from, to, RP);
        if (Object.keys(next).length) tr.addMark(from, to, RP.create({ rp: next }));
      } else if (node.attrs.run && pos >= sel.from && pos < sel.to) {
        const cur = node.attrs.run.rp || {};
        tr.setNodeMarkup(pos, null, { ...node.attrs, run: { ...node.attrs.run, rp: patched(cur, this.resolveRun(patch, { ...baseOf(parent), ...cur })) } });
      }
      return false;
    });
    this.view.dispatch(tr);
  }
  setPara(patch, fn = null) {
    const state = this.view.state, sel = state.selection;
    const tr = state.tr.setMeta('format', true);
    state.doc.nodesBetween(sel.from, sel.to, (node, pos) => {
      if (node.type !== schema.nodes.para) return true;
      const pr = fn ? fn(node.attrs.pr) : patched(node.attrs.pr, patch);
      if (!same(pr, node.attrs.pr)) tr.setNodeMarkup(pos, null, { ...node.attrs, pr });
      return false;
    });
    if (tr.docChanged) this.view.dispatch(tr);
  }
  level(by) { this.setPara(null, (pr) => { const lvl = Math.max(0, Math.min(8, (pr.lvl || 0) + by)); const out = { ...pr }; if (lvl) out.lvl = lvl; else delete out.lvl; return out; }); }
  insertText(text) { this.view.dispatch(this.view.state.tr.insertText(text).scrollIntoView()); }
  selectAll() { this.view.dispatch(this.view.state.tr.setSelection(new AllSelection(this.view.state.doc))); }
  /** Select the letters start..end of paragraph number `para` (a match of Find). */
  selectRange(para, start, end) {
    const doc = this.view.state.doc;
    let pos = 0;
    for (let i = 0; i < para && i < doc.childCount; i++) pos += doc.child(i).nodeSize;
    const from = Math.min(doc.content.size, pos + 1 + start), to = Math.min(doc.content.size, pos + 1 + end);
    this.view.dispatch(this.view.state.tr.setSelection(TextSelection.create(doc, from, to)));
  }
  selectedText() { const s = this.view.state.selection; return this.view.state.doc.textBetween(s.from, s.to, '\n', (n) => (n.type === schema.nodes.br ? '\n' : n.attrs.shown || '')); }
  hasSelection() { return !this.view.state.selection.empty; }

  // ---- copy and paste ----
  copy(e, cut) {
    const state = this.view.state, sel = state.selection;
    if (sel.empty || !e.clipboardData) return false;
    const slice = sel.content();
    e.preventDefault();
    e.clipboardData.clearData();
    e.clipboardData.setData('text/plain', this.selectedText());
    e.clipboardData.setData('application/x-insys-slides-text', JSON.stringify(slice.toJSON()));
    if (cut) this.view.dispatch(state.tr.deleteSelection().scrollIntoView());
    return true;
  }
  paste(e) {
    const data = e.clipboardData;
    if (!data) return false;
    const state = this.view.state;
    const own = data.getData('application/x-insys-slides-text');
    if (own) {
      try { this.view.dispatch(state.tr.replaceSelection(Slice.fromJSON(schema, JSON.parse(own))).setMeta('paste', true).scrollIntoView()); return true; } catch { /* not ours after all: paste it as plain text */ }
    }
    const text = data.getData('text/plain');
    if (!text) return true;   // pictures and the like are for the slide, not for a line of text (see clipboard.js)
    this.pasteText(text);
    return true;
  }
  /** Put plain text in at the cursor: each line a paragraph like the one the cursor is in. */
  pasteText(text) {
    const state = this.view.state;
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
    const rp = structuredClone(this.runAt(state));
    const node = state.selection.$from.parent;
    const paras = lines.map((line) => schema.nodes.para.create({ pr: node.attrs.pr, end: rp, def: node.attrs.def }, line ? [schema.text(line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''), markFor(rp))] : []));
    const slice = new Slice(Fragment.from(paras), 1, 1);
    this.view.dispatch(state.tr.replaceSelection(slice).setMeta('paste', true).scrollIntoView());
  }

  focus() { this.view.focus(); }
  caretAt(x, y) {
    const hit = this.view.posAtCoords({ left: x, top: y });
    const doc = this.view.state.doc;
    const pos = hit ? hit.pos : doc.content.size;
    this.view.dispatch(this.view.state.tr.setSelection(TextSelection.near(doc.resolve(Math.max(0, Math.min(doc.content.size, pos))))));
  }
  caretEnd() { const doc = this.view.state.doc; this.view.dispatch(this.view.state.tr.setSelection(TextSelection.atEnd(doc))); }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.view.destroy();
    this.host.replaceChildren();
    this.host.hidden = true;
    this.host.style.transform = '';
  }
}

/** Open the text of a shape (or of one cell of a table) for typing. */
export function openEditor(doc, shapeId, cell = null) {
  closeEditor();
  const c = containerNow(doc);
  const f = c ? findShape(c, shapeId) : null;
  if (!f) return null;
  const s = f.shape;
  if (s.kind === 'tbl') {
    if (!cell) cell = { r: 0, c: 0 };
    const [r, cc] = originOf(s, Math.min(cell.r, s.rows.length - 1), Math.min(cell.c, s.cols.length - 1));
    cell = { r, c: cc };
  } else if (s.kind !== 'sp') return null;
  else cell = null;
  session = new TextSession(doc, shapeId, cell, document.getElementById('textlayer'));
  return session;
}
export function closeEditor() {
  if (!session) return false;
  const s = session;
  session = null;
  s.close();
  return true;
}
export { bodiesOf };
