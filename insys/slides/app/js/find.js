// Find and replace across every slide and the speaker notes. A match is marked on the slide
// without taking the keyboard away from the search box, so Enter goes on to the next one.
import { app, on, refresh, saveSettings, emit } from './state.js';
import { toast } from './ui.js';
import { findAll, replaceAt, bodyAt } from './core/ops.js';
import { findShape } from './core/model.js';
import { fitShapes, editing } from './textedit.js';
import { stopEdit, select } from './stage.js';

const $ = (id) => document.getElementById(id);
const st = { hits: [], at: -1, query: '' };
const opts = () => ({ matchCase: $('findCase').checked, wholeWord: $('findWord').checked, notes: true });
const sameHit = (a, b) => !!a && !!b && a.slideId === b.slideId && a.shapeId === b.shapeId && a.notes === b.notes && a.para === b.para && a.start === b.start && String(a.cell) === String(b.cell);

function search(keep = null) {
  const doc = app.doc;
  st.query = $('findInput').value;
  st.hits = doc && st.query ? findAll(doc.deck, st.query, opts()) : [];
  st.at = keep ? st.hits.findIndex((h) => sameHit(h, keep)) : -1;
  count();
}
function count() {
  $('findCount').textContent = !st.query ? '' : !st.hits.length ? 'Not found' : st.at >= 0 ? `${st.at + 1} of ${st.hits.length}` : `${st.hits.length} found`;
}
/** Mark a match on the slide (the words get a coloured background). */
function mark() {
  if (!window.CSS || !CSS.highlights) return;
  CSS.highlights.delete('insys-find');
  const hit = st.hits[st.at];
  if (!hit || hit.notes || $('findbar').hidden) return;
  const g = document.querySelector(`#slide g[data-id="${hit.shapeId}"]`);
  if (!g) return;
  const scope = hit.cell ? g.querySelector(`td[data-cell="${hit.cell[0]},${hit.cell[1]}"]`) : g;
  const p = scope ? scope.querySelectorAll('.sl-p')[hit.para] : null;
  if (!p) return;
  // walk the letters of the paragraph: a line break counts as one, as it does in the text
  const range = document.createRange();
  let pos = 0, started = false, done = false;
  const walk = (node) => {
    if (done) return;
    if (node.nodeType === 3) {
      const len = node.nodeValue.length;
      if (!started && hit.start <= pos + len) { range.setStart(node, Math.max(0, hit.start - pos)); started = true; }
      if (started && hit.end <= pos + len) { range.setEnd(node, Math.max(0, hit.end - pos)); done = true; }
      pos += len;
    } else if (node.nodeName.toLowerCase() === 'br') pos += 1;
    else for (const k of node.childNodes) walk(k);
  };
  walk(p);
  if (started && done) CSS.highlights.set('insys-find', new Highlight(range));
}
function show() {
  const doc = app.doc, hit = st.hits[st.at];
  count();
  if (!doc || !hit) { mark(); return; }
  stopEdit();
  if (doc.view.mode === 'master' || doc.view.sorter) app.run('view-normal');
  app.goToSlide(hit.slideId);
  if (hit.notes) {
    if (!app.settings.notes) { saveSettings({ notes: true }); emit('view', doc); }
    select([]);
    requestAnimationFrame(() => {
      // the match in the notes: count the letters up to its paragraph
      const body = bodyAt(doc.deck, hit);
      const box = $('notesText');
      if (!body) return;
      let off = 0;
      for (let i = 0; i < hit.para; i++) off += body.paras[i].runs.reduce((n, r) => n + (r.t === 'br' ? 1 : (r.text || '').length), 0) + 1;
      box.setSelectionRange(off + hit.start, off + hit.end);
      $('statusHint').textContent = 'The match is in the speaker notes.';
    });
  } else select([hit.shapeId]);
  requestAnimationFrame(mark);
}
export function findStep(by) {
  if ($('findbar').hidden) { openFind(); return; }
  if ($('findInput').value !== st.query) search();
  if (!st.hits.length) { count(); return; }
  if (st.at < 0) {
    // start from the slide on screen
    const doc = app.doc, from = doc.deck.order.indexOf(doc.view.slideId);
    const i = st.hits.findIndex((h) => doc.deck.order.indexOf(h.slideId) >= from);
    st.at = by > 0 ? (i < 0 ? 0 : i) : (i <= 0 ? st.hits.length - 1 : i - 1);
  } else st.at = (st.at + by + st.hits.length) % st.hits.length;
  show();
}
export function replaceOne() {
  const doc = app.doc;
  if (!doc) return;
  if ($('findInput').value !== st.query) search();
  if (st.at < 0) { findStep(1); return; }
  const hit = st.hits[st.at];
  if (!hit) return;
  const text = $('replaceInput').value;
  doc.history.edit('Replace', [`slide:${hit.slideId}`], () => {
    replaceAt(doc.deck, hit, text);
    if (!hit.notes) fitShapes(doc.deck, doc.deck.slides[hit.slideId], [hit.shapeId]);
  });
  const at = st.at;
  search();
  if (!st.hits.length) { mark(); toast('That was the last one.'); return; }
  st.at = Math.min(at, st.hits.length) - 1;
  findStep(1);
}
export function replaceEvery() {
  const doc = app.doc;
  if (!doc) return;
  search();
  if (!st.hits.length) { count(); return; }
  const text = $('replaceInput').value;
  const hits = st.hits;
  const slides = [...new Set(hits.map((h) => h.slideId))];
  stopEdit();
  doc.history.edit('Replace all', slides.map((id) => `slide:${id}`), () => {
    for (let i = hits.length - 1; i >= 0; i--) replaceAt(doc.deck, hits[i], text);   // from the end, so that earlier places stay right
    for (const id of slides) { const ids = [...new Set(hits.filter((h) => h.slideId === id && !h.notes).map((h) => h.shapeId))].filter((sid) => findShape(doc.deck.slides[id], sid)); fitShapes(doc.deck, doc.deck.slides[id], ids); }
  });
  toast(`${hits.length} ${hits.length === 1 ? 'place' : 'places'} replaced on ${slides.length} ${slides.length === 1 ? 'slide' : 'slides'}.`);
  search();
  mark();
}
export function openFind() {
  if (!app.doc) return;
  const ed = editing();
  const picked = ed && ed.hasSelection() ? ed.selectedText().split('\n')[0] : '';
  $('findbar').hidden = false;
  const input = $('findInput');
  if (picked) input.value = picked;
  input.focus();
  input.select();
  search();
  refresh();
}
export function closeFind(silent = false) {
  if ($('findbar').hidden) return false;
  if (silent) { st.at = -1; search(); mark(); return false; }
  $('findbar').hidden = true;
  st.hits = []; st.at = -1;
  if (window.CSS && CSS.highlights) CSS.highlights.delete('insys-find');
  $('viewport').focus({ preventScroll: true });
  refresh();
  return true;
}
export function wireFind() {
  const input = $('findInput');
  input.addEventListener('input', () => { search(); mark(); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); } });
  $('replaceInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); replaceOne(); } });
  for (const id of ['findCase', 'findWord']) $(id).addEventListener('change', () => { search(); mark(); });
  on('doc', () => { if (!$('findbar').hidden) { search(); mark(); } });
  on('deck', () => { if (!$('findbar').hidden) { const cur = st.hits[st.at] || null; search(cur); requestAnimationFrame(mark); } });
  on('view', () => { if (!$('findbar').hidden) requestAnimationFrame(mark); });
}
