// The list of slides at the left (small pictures, or the outline), the view of all slides at
// once, and the speaker notes under the slide.
import { app, on, refresh, saveSettings, modKey } from './state.js';
import { mediaUrl } from './docs.js';
import { h, showMenu } from './ui.js';
import { iconEl } from './icons.js';
import { slideSvg } from './render/slide.js';
import { lineRatio, onFontsChanged } from './fonts.js';
import { titleOf, plainPara, isTitleType, para, slideNo, walkShapes } from './core/model.js';
import { moveSlides, setNotes } from './core/ops.js';
import { fitShapes } from './textedit.js';
import { run, goToSlide, inMaster, can } from './actions.js';

const $ = (id) => document.getElementById(id);
let uid = 0;

// ---- small pictures of slides ---------------------------------------------------------------------
/** One list of small pictures (the side list, or the view of all slides). */
class Thumbs {
  constructor(host) {
    this.host = host;
    this.items = new Map();          // key -> { el, pic, drawn, key }
    this.stale = new Set();
    this.seen = new Set();
    this.io = new IntersectionObserver((entries) => {
      for (const e of entries) { const key = e.target.dataset.key; if (e.isIntersecting) { this.seen.add(key); this.queue(); } else this.seen.delete(key); }
    }, { root: host.closest('.tabpane') || host, rootMargin: '300px 0px' });
    this.pending = 0;
  }
  queue() { if (!this.pending) this.pending = requestAnimationFrame(() => { this.pending = 0; this.paint(); }); }
  /** Draw the pictures that are in view and out of date. */
  paint() {
    const doc = app.doc;
    if (!doc) return;
    let budget = 12;
    for (const key of this.seen) {
      const it = this.items.get(key);
      if (!it || !this.stale.has(key)) continue;
      const cont = it.container();
      if (cont) it.pic.innerHTML = slideSvg(doc.deck, cont, { url: (id) => mediaUrl(doc, id), id: `th${++uid}`, ratio: lineRatio, number: it.number(), now: new Date(), prompts: it.prompts });
      this.stale.delete(key);
      if (--budget <= 0) { this.queue(); break; }
    }
  }
  /** Make the list hold exactly these rows, in order: [{ key, cls, container(), number(), label, flags, prompts }]. */
  set(rows) {
    const keep = new Set(rows.map((r) => r.key));
    for (const [key, it] of this.items) if (!keep.has(key)) { this.io.unobserve(it.el); it.el.remove(); this.items.delete(key); this.stale.delete(key); this.seen.delete(key); }
    let prev = null;
    for (const r of rows) {
      let it = this.items.get(r.key);
      if (!it) {
        const pic = h('div', { class: 'pic' });
        const no = h('span', { class: 'no' });
        const flags = h('span', { class: 'flags' });
        const el = h('div', { class: 'thumb', role: 'option', draggable: r.drag ? 'true' : null, dataset: { key: r.key } }, no, flags, pic);
        it = { el, pic, no, flags };
        this.items.set(r.key, it);
        this.stale.add(r.key);
        this.io.observe(el);
      }
      Object.assign(it, { container: r.container, number: r.number, prompts: !!r.prompts });
      const cls = `thumb ${r.cls || ''}`.trim();
      if (it.el.className !== cls) it.el.className = cls;
      if (it.no.firstChild?.nodeValue !== r.label) it.no.textContent = r.label;
      const fk = (r.flags || []).join(',');
      if (it.flagKey !== fk) { it.flagKey = fk; it.flags.replaceChildren(...(r.flags || []).map((f) => { const i = iconEl(f.icon); i.setAttribute('title', f.title); return i; })); }
      it.el.setAttribute('aria-selected', String(/\bsel\b|\bcur\b/.test(cls)));
      it.el.title = r.title || '';
      const want = prev ? prev.nextSibling : this.host.firstChild;
      if (want !== it.el) this.host.insertBefore(it.el, want);
      prev = it.el;
    }
    this.queue();
  }
  dirty(keys = null) { for (const key of keys || this.items.keys()) if (this.items.has(key)) this.stale.add(key); this.queue(); }
  show(key) { const it = this.items.get(key); if (it) it.el.scrollIntoView({ block: 'nearest' }); }
}

let side = null, sorter = null;
const slideKey = (id) => `slide:${id}`;
function slideRows(doc) {
  const deck = doc.deck;
  return deck.order.map((id, i) => {
    const s = deck.slides[id];
    const flags = [];
    if (s.hidden) flags.push({ icon: 'eyeoff', title: 'Hidden: skipped in the show' });
    if (s.transition && s.transition.type !== 'none') flags.push({ icon: 'transition', title: 'Has a transition' });
    return {
      key: slideKey(id), drag: true, label: String(i + 1), flags, title: titleOf(s) || `Slide ${i + 1}`,
      cls: `${id === doc.view.slideId ? 'cur ' : ''}${doc.selSlides.has(id) ? 'sel ' : ''}${s.hidden ? 'hiddenslide' : ''}`,
      container: () => doc.deck.slides[id] || null, number: () => slideNo(doc.deck, id),
    };
  });
}
function masterRows(doc) {
  const deck = doc.deck, ref = doc.view.masterRef || {};
  const rows = [];
  for (const m of Object.values(deck.masters)) {
    rows.push({ key: `master:${m.id}`, label: '', cls: `master ${ref.kind === 'master' && ref.id === m.id ? 'cur' : ''}`, title: `Master: ${m.name || 'Master'}. What is on it shows on every layout.`, container: () => doc.deck.masters[m.id] || null, number: () => 1, prompts: true });
    for (const lid of m.layoutIds || []) {
      const l = deck.layouts[lid];
      if (l) rows.push({ key: `layout:${lid}`, label: '', cls: `layout ${ref.kind === 'layout' && ref.id === lid ? 'cur' : ''}`, title: `Layout: ${l.name || 'Layout'}`, container: () => doc.deck.layouts[lid] || null, number: () => 1, prompts: true });
    }
  }
  return rows;
}
function drawLists() {
  const doc = app.doc;
  if (!doc) { side.set([]); sorter.set([]); return; }
  side.set(doc.view.mode === 'master' ? masterRows(doc) : slideRows(doc));
  if (doc.view.sorter && doc.view.mode !== 'master') sorter.set(slideRows(doc)); else if (sorter.items.size) sorter.set([]);
}

// ---- picking slides -------------------------------------------------------------------------------
let anchorId = null;
function pick(id, e) {
  const doc = app.doc, deck = doc.deck;
  if (e && e.shiftKey && anchorId && deck.slides[anchorId]) {
    const a = deck.order.indexOf(anchorId), b = deck.order.indexOf(id);
    doc.selSlides = new Set(deck.order.slice(Math.min(a, b), Math.max(a, b) + 1));
    goToSlide(id, { keepSel: true });
  } else if (e && (e.ctrlKey || e.metaKey)) {
    const sel = new Set(doc.selSlides);
    if (sel.has(id) && sel.size > 1) { sel.delete(id); doc.selSlides = sel; if (doc.view.slideId === id) goToSlide([...sel][sel.size - 1], { keepSel: true }); }
    else { sel.add(id); doc.selSlides = sel; goToSlide(id, { keepSel: true }); }
    anchorId = id;
  } else { anchorId = id; goToSlide(id); }
  refresh();
}
function slideMenu(at) {
  const doc = app.doc;
  if (inMaster()) {
    showMenu(at, [{ label: 'New layout', fn: () => run('master-add-layout') }, { label: 'Rename…', fn: () => run('master-rename') }, { label: 'Delete this layout', disabled: doc.view.masterRef.kind !== 'layout', fn: () => run('master-delete-layout') }, '-', { label: 'Close master view', fn: () => run('view-normal') }]);
    return;
  }
  const many = doc.selSlides.size > 1;
  const hidden = [...doc.selSlides].every((id) => doc.deck.slides[id] && doc.deck.slides[id].hidden);
  showMenu(at, [
    { label: 'New slide', hint: `${modKey()}M`, fn: () => run('new-slide') },
    { label: many ? 'Duplicate slides' : 'Duplicate slide', hint: `${modKey()}D`, fn: () => run('duplicate-slide') },
    { label: many ? 'Delete slides' : 'Delete slide', hint: 'Delete', disabled: !can('delete-slide'), fn: () => run('delete-slide') },
    '-',
    { label: 'Cut', hint: `${modKey()}X`, fn: () => { focusList(); run('cut'); } },
    { label: 'Copy', hint: `${modKey()}C`, fn: () => { focusList(); run('copy'); } },
    { label: 'Paste', hint: `${modKey()}V`, fn: () => { focusList(); run('paste'); } },
    '-',
    { label: 'Layout…', fn: () => run('layout', at instanceof Element ? at : null) },
    { label: 'Transition…', fn: () => run('transition') },
    { label: 'Reset to the layout', fn: () => run('reset-slide') },
    { label: hidden ? 'Show in the presentation' : 'Hide in the presentation', fn: () => run('hide-slide') },
  ]);
}
const focusList = () => (app.doc && app.doc.view.sorter ? $('sorter') : $('thumbs')).focus({ preventScroll: true });

function wireList(host) {
  const keyOf = (e) => { const el = e.target.closest('.thumb'); return el ? el.dataset.key : null; };
  host.addEventListener('mousedown', (e) => {
    const key = keyOf(e);
    if (!key || !app.doc) return;
    host.focus({ preventScroll: true });
    const [kind, id] = key.split(':');
    if (kind !== 'slide') { if (e.button === 0) { app.doc.view.masterRef = { kind, id }; run('view-refresh'); } return; }
    if (e.button === 2 && app.doc.selSlides.has(id)) return;
    // a press on one of several picked slides keeps them picked, so that they can be dragged together
    if (e.button === 0 && app.doc.selSlides.has(id) && app.doc.selSlides.size > 1 && !e.shiftKey && !e.ctrlKey && !e.metaKey) { host.dataset.late = id; return; }
    pick(id, e);
  });
  host.addEventListener('click', (e) => { const id = host.dataset.late; delete host.dataset.late; if (id && keyOf(e) === slideKey(id)) pick(id, e); });
  host.addEventListener('dblclick', (e) => { const key = keyOf(e); if (key && key.startsWith('slide:') && app.doc.view.sorter) { goToSlide(key.slice(6)); run('view-normal'); } });
  host.addEventListener('contextmenu', (e) => {
    if (!app.doc) return;
    e.preventDefault();
    const key = keyOf(e);
    if (key && !key.startsWith('slide:')) { const [kind, id] = key.split(':'); app.doc.view.masterRef = { kind, id }; run('view-refresh'); }
    slideMenu({ x: e.clientX, y: e.clientY });
  });
  host.addEventListener('keydown', (e) => {
    const doc = app.doc;
    if (!doc || e.defaultPrevented) return;
    const mod = e.ctrlKey || e.metaKey;
    if (inMaster()) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const rows = masterRows(doc).map((r) => r.key), ref = doc.view.masterRef;
        const i = rows.indexOf(`${ref.kind}:${ref.id}`), next = rows[Math.max(0, Math.min(rows.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) { const [kind, id] = next.split(':'); doc.view.masterRef = { kind, id }; run('view-refresh'); }
        e.preventDefault();
      }
      return;
    }
    const order = doc.deck.order, i = order.indexOf(doc.view.slideId);
    const cols = host.id === 'sorter' ? Math.max(1, Math.round(host.clientWidth / ((host.firstElementChild || host).getBoundingClientRect().width + 22))) : 1;
    const go = (to) => { const id = order[Math.max(0, Math.min(order.length - 1, to))]; if (id) pick(id, e.shiftKey ? e : null); e.preventDefault(); };
    if (mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { run(e.key === 'ArrowUp' ? 'move-slide-up' : 'move-slide-down'); e.preventDefault(); }
    else if (e.key === 'ArrowDown') go(i + cols); else if (e.key === 'ArrowUp') go(i - cols);
    else if (e.key === 'ArrowRight' && cols > 1) go(i + 1); else if (e.key === 'ArrowLeft' && cols > 1) go(i - 1);
    else if (e.key === 'Home') go(0); else if (e.key === 'End') go(order.length - 1);
    else if (e.key === 'PageDown') go(i + (cols > 1 ? 5 * cols : 1)); else if (e.key === 'PageUp') go(i - (cols > 1 ? 5 * cols : 1));   // in the list a slide, among all slides five rows
    else if (e.key === 'Enter' && !mod) { if (host.id === 'sorter') run('view-normal'); else run('new-slide'); e.preventDefault(); }
  });
  // dragging slides to another place
  let dragging = null;
  const clearMarks = () => { for (const el of host.querySelectorAll('.drop-before, .drop-after')) el.classList.remove('drop-before', 'drop-after'); };
  host.addEventListener('dragstart', (e) => {
    const key = keyOf(e);
    if (!key || !key.startsWith('slide:') || !app.doc) { e.preventDefault(); return; }
    const id = key.slice(6);
    if (!app.doc.selSlides.has(id)) pick(id, null);
    dragging = app.doc.deck.order.filter((x) => app.doc.selSlides.has(x));
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-insys-slides-move', JSON.stringify(dragging));
    for (const x of dragging) { const it = (host.id === 'sorter' ? sorter : side).items.get(slideKey(x)); if (it) it.el.classList.add('dragging'); }
  });
  const target = (e) => {
    const el = e.target.closest('.thumb');
    if (!el || !el.dataset.key.startsWith('slide:')) return null;
    const r = el.getBoundingClientRect();
    const after = host.id === 'sorter' ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
    return { el, id: el.dataset.key.slice(6), after };
  };
  host.addEventListener('dragover', (e) => {
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearMarks();
    const t = target(e);
    if (t) t.el.classList.add(t.after ? 'drop-after' : 'drop-before');
  });
  host.addEventListener('dragleave', (e) => { if (!host.contains(e.relatedTarget)) clearMarks(); });
  host.addEventListener('drop', (e) => {
    if (!dragging) return;
    e.preventDefault();
    const t = target(e);
    clearMarks();
    const doc = app.doc, ids = dragging;
    dragging = null;
    if (!t || !doc) return;
    const to = doc.deck.order.indexOf(t.id) + (t.after ? 1 : 0);
    // dropped where it was: nothing to do, and nothing to undo
    const trial = { order: [...doc.deck.order] };
    moveSlides(trial, ids, to);
    if (trial.order.join() === doc.deck.order.join()) return;
    doc.history.edit(ids.length > 1 ? 'Move slides' : 'Move slide', ['deck'], () => moveSlides(doc.deck, ids, to));
  });
  host.addEventListener('dragend', () => { dragging = null; clearMarks(); for (const el of host.querySelectorAll('.dragging')) el.classList.remove('dragging'); });
}

// ---- the outline ----------------------------------------------------------------------------------
function titleShape(slide) { let t = null; const walk = (list) => { for (const s of list) { if (t) return; if (s.kind === 'grp') walk(s.children); else if (s.ph && isTitleType(s.ph.type) && s.kind === 'sp') t = s; } }; walk(slide.shapes); return t; }
function drawOutline() {
  const doc = app.doc, host = $('outline');
  if (!doc || doc.view.mode === 'master' || $('pane-outline').hidden) { if (!doc) { host.replaceChildren(); delete host.dataset.key; } return; }
  if (host.contains(document.activeElement) && document.activeElement.isContentEditable) return;   // a title is being typed
  const deck = doc.deck;
  // When only the slide on screen changed, the list is left standing and only its mark moves: a
  // click on a title first makes its slide the current one, and the title must still be there
  // for the click to land in.
  const key = JSON.stringify(deck.order.map((id) => { const out = [id]; walkShapes(deck.slides[id].shapes, (s) => { if (s.text) out.push(s.text.paras.map(plainPara).join('\n')); }); return out; }));
  if (host.dataset.key === key && host.childElementCount === deck.order.length) { for (const el of host.children) el.classList.toggle('cur', el.dataset.slide === doc.view.slideId); return; }
  host.dataset.key = key;
  host.replaceChildren(...deck.order.map((id, i) => {
    const slide = deck.slides[id];
    const ts = titleShape(slide);
    const title = h('b', { contentEditable: ts ? 'plaintext-only' : 'false', spellcheck: true, dataset: { slide: id } }, ts && ts.text ? ts.text.paras.map(plainPara).join(' ') : '');
    const lines = [];
    const walk = (list) => { for (const s of list) { if (s.kind === 'grp') walk(s.children); else if (s.kind === 'sp' && s.text && s !== ts && s.ph && !['dt', 'ftr', 'sldNum'].includes(s.ph.type)) for (const p of s.text.paras) { const text = plainPara(p).trim(); if (text) lines.push(h('li', { style: { '--lvl': p.pr.lvl || 0 } }, text)); } } };
    walk(slide.shapes);
    return h('div', { class: `oitem${id === doc.view.slideId ? ' cur' : ''}`, dataset: { slide: id } }, h('span', { class: 'no' }, String(i + 1)), h('div', { class: 't' }, title, lines.length ? h('ul', {}, lines) : null));
  }));
}
function commitTitle(el) {
  const doc = app.doc;
  if (!doc) return;
  const id = el.dataset.slide, slide = doc.deck.slides[id];
  if (!slide) return;
  const text = el.textContent.replace(/\s+/g, ' ').trim();
  const ts = titleShape(slide);
  if (!ts) return;
  const old = ts.text ? ts.text.paras.map(plainPara).join(' ') : '';
  if (old === text) return;
  doc.history.edit('Change the title', [`slide:${id}`], () => {
    const s = titleShape(doc.deck.slides[id]);
    const first = (s.text && s.text.paras[0]) || { pr: {}, runs: [], end: {} };
    const rp = (first.runs.find((r) => r.t === 'r') || {}).rp || first.end || {};
    const p = para(text, { ...first.pr }, rp);
    if (!s.text) s.text = { props: {}, lst: {}, paras: [p] }; else s.text.paras = [p];
    fitShapes(doc.deck, doc.deck.slides[id], [s.id]);
  });
}
function wireOutline() {
  const host = $('outline');
  host.addEventListener('mousedown', (e) => { const item = e.target.closest('.oitem'); if (item && app.doc) goToSlide(item.dataset.slide); });
  host.addEventListener('focusout', (e) => { if (e.target.matches && e.target.matches('b[data-slide]')) { commitTitle(e.target); drawOutline(); } });
  host.addEventListener('keydown', (e) => {
    if (!e.target.matches || !e.target.matches('b[data-slide]')) return;
    if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); const s = app.doc.deck.slides[e.target.dataset.slide]; const ts = s && titleShape(s); e.target.textContent = ts && ts.text ? ts.text.paras.map(plainPara).join(' ') : ''; e.target.blur(); }
  });
}

// ---- speaker notes ---------------------------------------------------------------------------------
const notesOf = (slide) => (slide && slide.notes ? slide.notes.paras.map(plainPara).join('\n') : '');
function drawNotes() {
  const doc = app.doc, box = $('notesText');
  const show = !!doc && app.settings.notes && doc.view.mode !== 'master' && !doc.view.sorter;
  $('notesPane').hidden = !show;
  // the bar of options floats above the notes, not over them
  $('stage').style.setProperty('--foot', show ? `${$('notesPane').offsetHeight}px` : '0px');
  if (!show) return;
  const slide = doc.deck.slides[doc.view.slideId];
  box.disabled = !slide;
  const text = notesOf(slide);
  if (box.value !== text && !(document.activeElement === box && box.dataset.typing === '1')) box.value = text;
  box.dataset.slide = doc.view.slideId || '';
}
function wireNotes() {
  const box = $('notesText');
  box.addEventListener('input', () => {
    const doc = app.doc;
    const id = box.dataset.slide;
    if (!doc || !doc.deck.slides[id]) return;
    box.dataset.typing = '1';
    try { doc.history.edit('Speaker notes', [`slide:${id}`], () => setNotes(doc.deck.slides[id], box.value), { merge: `notes:${id}` }); } finally { box.dataset.typing = ''; }
  });
  // the notes pane can be made taller or shorter
  const pane = $('notesPane'), grip = $('notesGrip');
  if (app.settings.notesHeight) pane.style.height = `${app.settings.notesHeight}px`;
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const y0 = e.clientY, h0 = pane.offsetHeight;
    const move = (ev) => { pane.style.height = `${Math.max(60, Math.min($('stage').clientHeight * 0.6, h0 - (ev.clientY - y0)))}px`; $('stage').style.setProperty('--foot', `${pane.offsetHeight}px`); };
    const up = () => { grip.removeEventListener('pointermove', move); saveSettings({ notesHeight: pane.offsetHeight }); };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
    grip.addEventListener('pointercancel', up, { once: true });
  });
}

// ---- keeping in step ----------------------------------------------------------------------------
function drawFrame() {
  const doc = app.doc;
  const master = !!doc && doc.view.mode === 'master';
  // with all slides laid out, the list of slides beside them would say the same thing twice
  const sideOn = !!doc && app.settings.side && !(doc.view.sorter && !master);
  $('sidebar').hidden = !sideOn;
  const tab = master ? 'slides' : app.settings.sideTab;
  for (const b of $('sidebar').querySelectorAll('.tab')) { b.classList.toggle('active', b.dataset.tab === tab); b.setAttribute('aria-selected', String(b.dataset.tab === tab)); b.textContent = b.dataset.tab === 'slides' ? (master ? 'Master and layouts' : 'Slides') : 'Outline'; b.hidden = master && b.dataset.tab === 'outline'; }
  $('pane-slides').hidden = tab !== 'slides';
  $('pane-outline').hidden = tab !== 'outline';
  const sorterOn = !!doc && doc.view.sorter && !master;
  $('sorter').hidden = !sorterOn;
  $('viewport').hidden = !doc || sorterOn;
  $('masterbar').hidden = !master;
  if (master) { const ref = doc.view.masterRef, c = ref.kind === 'layout' ? doc.deck.layouts[ref.id] : doc.deck.masters[ref.id]; $('masterWhat').textContent = ref.kind === 'layout' ? `Layout: ${(c && c.name) || 'Layout'}` : `Master: ${(c && c.name) || 'Master'}. What you put here shows on every layout.`; }
}
export function initSlideList() {
  side = new Thumbs($('thumbs'));
  sorter = new Thumbs($('sorter'));
  wireList($('thumbs'));
  wireList($('sorter'));
  wireOutline();
  wireNotes();
  for (const b of $('sidebar').querySelectorAll('.tab')) b.addEventListener('click', () => { saveSettings({ sideTab: b.dataset.tab }); drawFrame(); drawOutline(); refresh(); });
  const all = () => { drawFrame(); drawLists(); drawOutline(); drawNotes(); };
  on('doc', () => { side.set([]); sorter.set([]); all(); if (app.doc) side.show(slideKey(app.doc.view.slideId)); });
  on('view', () => { all(); const doc = app.doc; if (doc) { const key = doc.view.mode === 'master' ? `${doc.view.masterRef.kind}:${doc.view.masterRef.id}` : slideKey(doc.view.slideId); side.show(key); if (doc.view.sorter) sorter.show(key); } });
  on('deck', ({ doc, step }) => {
    if (doc !== app.doc) return;
    const parts = step.parts || [];
    // a change to a layout, a master or the theme shows on every slide that takes after it
    if (parts.some((p) => !p.startsWith('slide:') && p !== 'deck')) { side.dirty(); sorter.dirty(); }
    else { const keys = parts.filter((p) => p.startsWith('slide:')); side.dirty(keys); sorter.dirty(keys); }
    if (parts.includes('deck') || parts.includes('all')) { side.dirty(); sorter.dirty(); }   // slide numbers and the slide size
    all();
    side.show(doc.view.mode === 'master' ? `${doc.view.masterRef.kind}:${doc.view.masterRef.id}` : slideKey(doc.view.slideId));
  });
  on('refresh', () => { drawLists(); });
  onFontsChanged(() => { side.dirty(); sorter.dirty(); });
  all();
}
