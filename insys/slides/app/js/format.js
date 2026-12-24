// What the selection looks like, and changing it. The bar of options, the Format panel, the
// keyboard and the menus all go through here, so a change is made the same way wherever it is
// asked for: to the selected text while typing, otherwise to everything that is selected.
import { app, containerNow, partNow, refresh } from './state.js';
import { editing, fitShapes, stepSize } from './textedit.js';
import { findShape, lookOf, levelDefaults, bodyPropsOf, textBody, para } from './core/model.js';
import { ownBox, reroute, refitGroups, originOf } from './core/ops.js';
import { styledCell } from './core/tablestyles.js';
import { cellDefaults } from './render/slide.js';

// ---- what is selected ---------------------------------------------------------------------------
/** The selected shapes of the slide being edited. */
export function selShapes(doc = app.doc) {
  const c = containerNow(doc);
  return doc && c ? doc.sel.map((id) => findShape(c, id)).filter(Boolean).map((f) => f.shape) : [];
}
/** Shapes with the members of groups in place of the groups. */
export function leaves(shapes) {
  const out = [];
  const walk = (list) => { for (const s of list) { if (s.kind === 'grp') walk(s.children); else out.push(s); } };
  walk(shapes);
  return out;
}
/** The selected cells of the selected table: { t, r0, c0, r1, c1 } (the whole table when no cell is picked), or null. */
export function cellRange(doc = app.doc) {
  const shapes = selShapes(doc);
  if (shapes.length !== 1 || shapes[0].kind !== 'tbl') return null;
  const t = shapes[0], cs = doc.cell && doc.cell.id === t.id ? doc.cell : null;
  if (!cs) return { t, r0: 0, c0: 0, r1: t.rows.length - 1, c1: t.cols.length - 1, all: true };
  return { t, r0: Math.min(cs.r0, cs.r1), c0: Math.min(cs.c0, cs.c1), r1: Math.max(cs.r0, cs.r1), c1: Math.max(cs.c0, cs.c1), all: false };
}
/** Call fn(cell, r, c) for every cell of a range that holds text itself (not the covered part of a joined cell). */
export function eachCell(range, fn) {
  for (let r = range.r0; r <= range.r1; r++) for (let c = range.c0; c <= range.c1; c++) {
    const cell = range.t.rows[r].cells[c];
    if (cell && !cell.hMerge && !cell.vMerge) fn(cell, r, c);
  }
}
/** Every text the selection holds: [{ shape, body, cell: [r, c] | null }]. */
export function textBodies(doc = app.doc) {
  const out = [];
  const range = cellRange(doc);
  if (range) { eachCell(range, (cell, r, c) => { if (cell.text) out.push({ shape: range.t, body: cell.text, cell: [r, c] }); }); return out; }
  for (const s of leaves(selShapes(doc))) {
    if (s.kind === 'tbl') s.rows.forEach((row, r) => row.cells.forEach((cell, c) => { if (cell.text && !cell.hMerge && !cell.vMerge) out.push({ shape: s, body: cell.text, cell: [r, c] }); }));
    else if (s.kind === 'sp' && s.text) out.push({ shape: s, body: s.text, cell: null });
  }
  return out;
}

// ---- reading -------------------------------------------------------------------------------------
/**
 * How the text at the cursor (or the first text of the selection) is set:
 * { has, rp, pr, props, editing }. `rp` and `pr` are the settings in force, after everything
 * the text takes after; `props` is how the box holds its text.
 */
export function textNow(doc = app.doc) {
  const c = containerNow(doc);
  if (!doc || !c) return { has: false };
  const ed = editing();
  if (ed) {
    const s = ed.seen();
    if (!s) return { has: false };
    const eff = ed.effective();
    return { has: true, editing: true, rp: eff.rp, pr: eff.pr, props: bodyPropsOf(doc.deck, c, s), shape: s };
  }
  const first = textBodies(doc)[0];
  if (!first) {
    // a shape that holds no text yet still shows what its text would look like
    const s = leaves(selShapes(doc)).find((x) => x.kind === 'sp');
    if (!s || s.kind !== 'sp') return { has: false };
    const base = levelDefaults(doc.deck, c, s, 0);
    return { has: true, empty: true, rp: base.rp, pr: base.pr, props: bodyPropsOf(doc.deck, c, s), shape: s };
  }
  const p = first.body.paras[0] || { pr: {}, runs: [], end: {} };
  const cd = first.cell ? cellDefaults(first.shape.rows[first.cell[0]].cells[first.cell[1]], styledCell(doc.deck, first.shape, first.cell[0], first.cell[1])) : null;
  const base = levelDefaults(doc.deck, c, first.shape, p.pr.lvl || 0, cd);
  const run = p.runs.find((r) => r.t === 'r' || r.t === 'fld');
  return {
    has: true, rp: { ...base.rp, ...(p.def || {}), ...((run ? run.rp : p.end) || {}) }, pr: { ...base.pr, ...p.pr },
    props: first.cell ? { ...(cd ? cd.props : {}) } : bodyPropsOf(doc.deck, c, first.shape), shape: first.shape,
  };
}
/** The fill, outline, effects and geometry of the first selected shape (or cell), as drawn. */
export function lookNow(doc = app.doc) {
  const c = containerNow(doc);
  const s = leaves(selShapes(doc))[0];
  if (!s || !c) return null;
  if (s.kind === 'tbl') {
    const range = cellRange(doc) || { r0: 0, c0: 0 };
    const [r, cc] = originOf(s, range.r0, range.c0);
    const cell = s.rows[r].cells[cc];
    const st = styledCell(doc.deck, s, r, cc) || {};
    return { shape: s, kind: 'tbl', fill: cell.fill || st.fill || null, line: null, fx: null, geom: null, cell };
  }
  const look = lookOf(doc.deck, c, s);
  return { shape: s, kind: s.kind, ...look };
}

// ---- changing ------------------------------------------------------------------------------------
const patchInto = (target, props) => { for (const [k, v] of Object.entries(props)) { if (v === null || v === undefined) delete target[k]; else target[k] = v; } };
/**
 * Change the selected shapes as one step. `fn(shape)` is called for every one (the members of a
 * group, not the group). With `fit`, text is fitted to its box again afterwards.
 */
export function editShapes(label, fn, { fit = false, merge = null, tops = false } = {}) {
  const doc = app.doc, c = containerNow(doc);
  if (!doc || !c || !doc.sel.length) return false;
  const ids = [...doc.sel];
  doc.history.edit(label, [partNow(doc)], () => {
    const shapes = ids.map((id) => findShape(c, id)).filter(Boolean).map((f) => f.shape);
    for (const s of tops ? shapes : leaves(shapes)) fn(s);
    if (fit) fitShapes(doc.deck, c, ids.concat(leaves(shapes).map((s) => s.id)));
    refitGroups(doc.deck, c);
    reroute(doc.deck, c);
  }, { merge });
  return true;
}
/** Give every selected text a body to hold settings (a shape that never held text gets an empty one). */
function bodiesForChange(doc, c) {
  const range = cellRange(doc);
  if (range) { const out = []; eachCell(range, (cell) => { if (!cell.text) cell.text = textBody([para()]); out.push({ shape: range.t, body: cell.text, cell }); }); return out; }
  const out = [];
  for (const s of leaves(selShapes(doc))) {
    if (s.kind === 'tbl') { for (const row of s.rows) for (const cell of row.cells) if (!cell.hMerge && !cell.vMerge) { if (!cell.text) cell.text = textBody([para()]); out.push({ shape: s, body: cell.text, cell }); } }
    else if (s.kind === 'sp') {
      if (!s.text) { if (s.ph && s.ph.type === 'pic') continue; s.text = textBody([{ pr: { algn: 'ctr' }, runs: [], end: {} }], s.txBox ? {} : { anchor: 'ctr' }); }
      out.push({ shape: s, body: s.text, cell: null });
    }
  }
  void c;
  return out;
}
/** Character settings: bold, size, colour and the rest. `{ $grow: 1 | -1 }` steps the size. A value of null takes a setting off. */
export function setRun(patch, label = 'Format text') {
  const doc = app.doc, c = containerNow(doc);
  if (!doc || !c) return;
  const ed = editing();
  if (ed) { ed.setRun(patch); ed.focus(); return; }
  if (!doc.sel.length) return;
  const ids = [...doc.sel];
  doc.history.edit(label, [partNow(doc)], () => {
    for (const { shape, body } of bodiesForChange(doc, c)) {
      for (const p of body.paras) {
        const base = { ...levelDefaults(doc.deck, c, shape, p.pr.lvl || 0).rp, ...(p.def || {}) };
        const one = (rp) => patchInto(rp, patch.$grow ? { sz: stepSize({ ...base, ...rp }.sz || 18, patch.$grow) } : patch);
        for (const r of p.runs) { if (r.t === 'x') continue; r.rp = r.rp || {}; one(r.rp); }
        p.end = p.end || {}; one(p.end);
      }
    }
    fitShapes(doc.deck, c, ids);
    refitGroups(doc.deck, c);
  }, { merge: patch.$grow ? 'grow' : null });
}
/** Paragraph settings: alignment, spacing, lists, level. `fn(pr, effective)` may work the new settings out instead. */
export function setPara(patch, fn = null, label = 'Format text') {
  const doc = app.doc, c = containerNow(doc);
  if (!doc || !c) return;
  const ed = editing();
  if (ed) {
    const s = ed.seen();
    ed.setPara(patch, fn ? (pr) => fn(pr, { ...levelDefaults(doc.deck, c, s, pr.lvl || 0).pr, ...pr }) : null);
    ed.focus();
    return;
  }
  if (!doc.sel.length) return;
  const ids = [...doc.sel];
  doc.history.edit(label, [partNow(doc)], () => {
    for (const { shape, body } of bodiesForChange(doc, c)) {
      for (const p of body.paras) {
        if (fn) p.pr = fn(p.pr, { ...levelDefaults(doc.deck, c, shape, p.pr.lvl || 0).pr, ...p.pr }); else patchInto(p.pr, patch);
      }
    }
    fitShapes(doc.deck, c, ids);
    refitGroups(doc.deck, c);
  });
}
/** How the box holds its text: anchor, insets, wrapping, fit, columns, direction. */
export function setBodyProps(patch, label = 'Format text') {
  const doc = app.doc, c = containerNow(doc);
  if (!doc || !c || !doc.sel.length) return;
  const ed = editing();
  const ids = [...doc.sel];
  const range = cellRange(doc);
  doc.history.edit(label, [partNow(doc)], () => {
    if (range) {
      // a cell keeps these with the cell
      const MAP = { anchor: 'anchor', lIns: 'marL', rIns: 'marR', tIns: 'marT', bIns: 'marB', vert: 'vert' };
      eachCell(ed && ed.cell ? { t: range.t, r0: ed.cell.r, c0: ed.cell.c, r1: ed.cell.r, c1: ed.cell.c } : range, (cell) => {
        cell.props = cell.props || {};
        for (const [k, v] of Object.entries(patch)) if (MAP[k]) { if (v == null) delete cell.props[MAP[k]]; else cell.props[MAP[k]] = v; }
      });
    } else {
      for (const s of leaves(selShapes(doc))) {
        if (s.kind !== 'sp') continue;
        if (!s.text) s.text = textBody([{ pr: { algn: 'ctr' }, runs: [], end: {} }], { anchor: 'ctr' });
        s.text.props = s.text.props || {};
        patchInto(s.text.props, patch);
        if ('autofit' in patch && patch.autofit !== 'norm') { delete s.text.props.fontScale; delete s.text.props.lnSpcRed; }
        if (patch.autofit === 'shape') ownBox(doc.deck, c, s);
      }
    }
    fitShapes(doc.deck, c, ids);
    refitGroups(doc.deck, c);
    reroute(doc.deck, c);
  });
  if (ed) { ed.layout(); ed.focus(); }
  refresh();
}

// ---- lists ---------------------------------------------------------------------------------------
const HANG = 342900;
/** Turn bullets or numbers on or off. `kind` is 'bullet' or 'number'; `value` is the marker or the numbering scheme. */
export function setList(kind, value = null) {
  const now = textNow();
  if (!now.has) return;
  const bu = now.pr.bu;
  const isBullet = !!bu && bu.t === 'char', isNumber = !!bu && bu.t === 'auto';
  const off = !value && ((kind === 'bullet' && isBullet) || (kind === 'number' && isNumber));
  setPara(null, (pr, eff) => {
    const out = { ...pr };
    if (off) {
      out.bu = { t: 'none' };
      out.marL = Math.max(0, (eff.marL || 0) + Math.min(0, eff.indent || 0));
      out.indent = 0;
      return out;
    }
    out.bu = kind === 'bullet' ? { t: 'char', char: value || '•' } : { t: 'auto', scheme: value || 'arabicPeriod' };
    if (kind === 'bullet') { delete out.buFont; }
    if (!((eff.indent || 0) < 0)) { out.marL = (eff.marL || 0) + HANG; out.indent = -HANG; }
    return out;
  }, off ? 'Remove the list' : kind === 'bullet' ? 'Bullets' : 'Numbering');
}
/** One level in or out (Tab and Shift+Tab in a list). */
export function setLevel(by) {
  const ed = editing();
  if (ed) { ed.level(by); ed.focus(); return; }
  setPara(null, (pr) => { const lvl = Math.max(0, Math.min(8, (pr.lvl || 0) + by)); const out = { ...pr }; if (lvl) out.lvl = lvl; else delete out.lvl; return out; }, by > 0 ? 'Indent' : 'Outdent');
}

// ---- toggles the keyboard and the bar share ------------------------------------------------------
export function toggleRun(key) {
  const now = textNow();
  if (!now.has) return;
  const rp = now.rp;
  if (key === 'b' || key === 'i') setRun({ [key]: !rp[key] });
  else if (key === 'u') setRun({ u: rp.u && rp.u !== 'none' ? 'none' : 'sng' });
  else if (key === 'strike') setRun({ strike: rp.strike && rp.strike !== 'noStrike' ? 'noStrike' : 'sngStrike' });
  else if (key === 'sup') setRun({ base: rp.base > 0 ? null : 30 });
  else if (key === 'sub') setRun({ base: rp.base < 0 ? null : -25 });
}
