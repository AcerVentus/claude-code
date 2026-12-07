// Track changes. While tracking is on, text that is typed is marked as inserted, and
// text that is deleted stays in the document, marked as deleted, until the change is
// accepted or rejected. A new or removed paragraph break is recorded on the paragraph
// (attrs.track). Changes to formatting and to the structure of tables are not tracked.
import { Plugin, PluginKey, ReplaceStep, Mapping, TextSelection } from '../../vendor/prosemirror.js';

export const trackKey = new PluginKey('track');
const STRUCT = new Set(['table', 'table_row', 'table_cell', 'page_break', 'toc']);

/** Is this deleted content only whole tables, rows, cells or breaks? Those go at once. */
function onlyStructure(slice) {
  if (slice.openStart || slice.openEnd || !slice.content.childCount) return false;
  let all = true;
  slice.content.forEach((n) => { if (!STRUCT.has(n.type.name)) all = false; });
  return all;
}

/**
 * A change that carries on one the same person made a moment ago, right next to it, is
 * part of that change: it takes the same time stamp, so the two are one run of text.
 */
function sameRun(doc, from, to, type, me) {
  const pick = (node) => { const m = node && node.isInline ? node.marks.find((x) => x.type.name === type && x.attrs.author === me.author) : null; return m ? m.attrs : null; };
  let found = null;
  try { found = pick(doc.resolve(from).nodeBefore) || pick(doc.resolve(to).nodeAfter); } catch { found = null; }
  if (found && found.date && Math.abs(Date.parse(me.date) - Date.parse(found.date)) < 5 * 60 * 1000) return { author: found.author, date: found.date };
  return me;
}

export function trackPlugin(getUser) {
  return new Plugin({
    key: trackKey,
    appendTransaction(trs, oldState, newState) {
      if (!newState.doc.attrs.settings.track) return null;
      const batch = trs.filter((t) => t.docChanged && !t.getMeta(trackKey) && !t.getMeta('skipTrack') && !t.getMeta('history$'));
      if (!batch.length) return null;
      const schema = newState.schema;
      const me = { author: getUser() || 'Unknown', date: new Date().toISOString().replace(/\.\d+Z$/, 'Z') };
      const tr = newState.tr;
      let cursor = null;
      // Every step of every transaction, with the mapping from "just after that step" to the document now.
      const all = [];
      trs.forEach((t) => t.steps.forEach((step, i) => all.push({ t, step, i })));
      all.forEach((entry, k) => {
        const { t, step, i } = entry;
        if (!batch.includes(t) || !(step instanceof ReplaceStep)) return;
        const rest = new Mapping();
        for (let j = k + 1; j < all.length; j++) rest.appendMap(all[j].step.getMap());
        const map = (pos, assoc) => tr.mapping.map(rest.map(pos, assoc), assoc);
        const { from, to, slice } = step;
        const before = t.docs[i];
        // what was put in
        if (slice.size > 0) {
          const s = map(from, 1), e = map(from + slice.size, -1);
          if (e > s) {
            tr.addMark(s, e, schema.marks.ins.create(sameRun(tr.doc, s, e, 'ins', me)));
            tr.removeMark(s, e, schema.marks.del);
            tr.doc.nodesBetween(s, e, (node, pos) => {
              if (node.type.name !== 'paragraph') return true;
              const close = pos + node.nodeSize - 1;
              if (close >= s && close + 1 <= e && !node.attrs.track) tr.setNodeMarkup(pos, null, { ...node.attrs, track: { type: 'ins', ...me } });
              return false;
            });
          }
        }
        // what was taken out
        if (to > from) {
          const gone = before.slice(from, to);
          if (onlyStructure(gone)) return;
          const p = map(from, -1);
          let ok = false;
          try {
            const res = tr.maybeStep(new ReplaceStep(p, p, gone));
            ok = !res.failed;
          } catch { ok = false; }
          if (!ok) { try { tr.replace(p, p, gone); ok = true; } catch { ok = false; } }
          if (!ok) return;
          const end = p + gone.size;
          const mapFrom = tr.mapping.maps.length;
          const here = (pos, assoc = 1) => tr.mapping.slice(mapFrom).map(pos, assoc);
          // text the same person had only just inserted simply goes; the rest is marked as deleted
          const drop = [];
          tr.doc.nodesBetween(p, end, (node, pos) => {
            if (!node.isInline) return true;
            const a = Math.max(pos, p), b = Math.min(pos + node.nodeSize, end);
            const ins = node.marks.find((m) => m.type.name === 'ins');
            if (ins && ins.attrs.author === me.author) drop.push([a, b]);
            return false;
          });
          const paras = [];
          tr.doc.nodesBetween(p, end, (node, pos) => {
            if (node.type.name !== 'paragraph') return true;
            const close = pos + node.nodeSize - 1;
            if (close >= p && close + 1 <= end) paras.push({ pos, node });
            return false;
          });
          if (end > p) {
            tr.doc.nodesBetween(p, end, (node, pos) => {
              if (!node.isInline) return true;
              if (!node.marks.some((m) => m.type.name === 'del')) tr.addMark(Math.max(pos, p), Math.min(pos + node.nodeSize, end), schema.marks.del.create(sameRun(tr.doc, p, end, 'del', me)));
              return false;
            });
          }
          for (const { pos, node } of paras) {
            if (node.attrs.track && node.attrs.track.type === 'del') continue;
            tr.setNodeMarkup(pos, null, { ...node.attrs, track: { type: 'del', ...me } });
          }
          // undo the person's own fresh insertions inside the deleted range
          for (const { pos, node } of [...paras].reverse()) {
            if (node.attrs.track && node.attrs.track.type === 'ins' && node.attrs.track.author === me.author) {
              const at = here(pos + node.nodeSize, -1);
              try { tr.join(at); } catch { tr.setNodeMarkup(here(pos, 1), null, { ...tr.doc.nodeAt(here(pos, 1)).attrs, track: null }); }
            }
          }
          for (const [a, b] of drop.reverse()) tr.delete(here(a, 1), here(b, -1));
          // where the cursor goes: Backspace leaves it in front of what was struck out, Delete behind it
          const sel = oldState.selection;
          const backspace = sel.empty && slice.size === 0 && to === sel.from;
          if (slice.size === 0) cursor = backspace ? here(p, -1) : here(end, 1);
        }
      });
      if (!tr.docChanged) return null;
      if (cursor !== null) {
        try { tr.setSelection(TextSelection.near(tr.doc.resolve(Math.max(0, Math.min(tr.doc.content.size, cursor))), -1)); } catch { /* keep the mapped selection */ }
      }
      return tr.setMeta(trackKey, true);
    },
  });
}

/** Every tracked change in the document, in order: runs of inserted or deleted content, and paragraph breaks. */
export function listChanges(doc) {
  const out = [];
  let run = null;
  const flush = () => { if (run) { out.push(run); run = null; } };
  doc.descendants((node, pos) => {
    if (node.type.name === 'toc') return false;
    if (node.isInline) {
      const m = node.marks.find((x) => x.type.name === 'del') || node.marks.find((x) => x.type.name === 'ins');
      if (!m) { flush(); return false; }
      const type = m.type.name;
      const piece = node.isText ? node.text : node.type.name === 'image' ? '[picture]' : node.type.name === 'tab' ? '\t' : '';
      if (run && run.type === type && run.to === pos && run.author === m.attrs.author) { run.to = pos + node.nodeSize; run.text += piece; } else {
        flush();
        run = { type, author: m.attrs.author, date: m.attrs.date, from: pos, to: pos + node.nodeSize, text: piece };
      }
      return false;
    }
    flush();
    if (node.type.name === 'paragraph' && node.attrs.track) {
      // listed after the paragraph's own text
      out.push({ type: node.attrs.track.type, author: node.attrs.track.author, date: node.attrs.track.date, from: pos + node.nodeSize - 1, to: pos + node.nodeSize, text: '¶', para: pos, defer: true });
    }
    return true;
  });
  flush();
  return out.sort((a, b) => a.from - b.from || (a.defer ? 1 : 0) - (b.defer ? 1 : 0));
}

/** Accept or reject every tracked change between two positions (the whole document by default). */
export function resolveChanges(state, accept, from = 0, to = state.doc.content.size) {
  const tr = state.tr;
  const { ins, del } = state.schema.marks;
  const kill = accept ? 'del' : 'ins';   // content carrying this mark is removed
  const keep = accept ? ins : del;        // this mark just comes off
  const ranges = [];
  const paras = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'toc') return false;
    if (node.isInline) {
      if (node.marks.some((m) => m.type.name === kill)) ranges.push([Math.max(pos, from), Math.min(pos + node.nodeSize, to)]);
      return false;
    }
    if (node.type.name === 'paragraph' && node.attrs.track) {
      const close = pos + node.nodeSize - 1;
      if (close >= from && close < to) paras.push({ pos, node });
    }
    return true;
  });
  tr.removeMark(from, to, keep);
  // from the end backwards, so earlier positions stay true
  const ops = [...ranges.map(([a, b]) => ({ at: a, kind: 'cut', a, b })), ...paras.map((p) => ({ at: p.pos + p.node.nodeSize - 1, kind: 'para', ...p }))].sort((x, y) => y.at - x.at);
  for (const op of ops) {
    if (op.kind === 'cut') { tr.delete(tr.mapping.map(op.a, 1), tr.mapping.map(op.b, -1)); continue; }
    const pos = tr.mapping.map(op.pos, 1);
    const node = tr.doc.nodeAt(pos);
    if (!node || node.type.name !== 'paragraph') continue;
    tr.setNodeMarkup(pos, null, { ...node.attrs, track: null });
    const joins = (op.node.attrs.track.type === 'del') === accept; // an accepted deletion or a rejected insertion: the break goes
    if (joins) {
      const after = pos + node.nodeSize;
      const next = tr.doc.nodeAt(after);
      if (next && next.type.name === 'paragraph') { try { tr.join(after); } catch { /* cannot be joined here: the break stays */ } }
    }
  }
  return tr.docChanged ? tr.setMeta('skipTrack', true) : null;
}

/** The tracked change at or next to the cursor, or the next/previous one from it. */
export function changeNear(state, dir = 0) {
  const list = listChanges(state.doc);
  if (!list.length) return null;
  const { from, to } = state.selection;
  if (dir === 0) return list.find((c) => c.from <= to && c.to >= from) || null;
  if (dir > 0) return list.find((c) => c.from > (state.selection.empty ? from : to - 1) && !(c.from <= from && c.to >= to && !state.selection.empty)) || list.find((c) => c.from >= to) || list[0];
  const before = list.filter((c) => c.to < from || (c.to <= from && state.selection.empty && c.to < from));
  return before[before.length - 1] || list[list.length - 1];
}
