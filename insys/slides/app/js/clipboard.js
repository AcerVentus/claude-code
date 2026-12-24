// Cut, copy and paste of shapes and of whole slides, inside a presentation, between
// presentations and between windows. Text being typed has its own copy and paste (textedit.js).
//
// What is copied goes on the system clipboard as text (the words) and, in a format of the
// app's own, as the shapes or slides themselves with the pictures they use.
import { app, containerNow, partNow, refresh, emit } from './state.js';
import { toast } from './ui.js';
import { editing, fitShapes } from './textedit.js';
import { select, stopEdit } from './stage.js';
import { renumber, plainPara, walkShapes, masterOf, newTextBox, nextShapeId, para } from './core/model.js';
import * as O from './core/ops.js';
import { similarLayout } from './core/themes.js';
import { sniff, canDraw } from './core/media.js';

const TYPE = 'application/x-insys-slides';
const MAX_BYTES = 80 * 1024 * 1024;
const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (text) => { const s = atob(text); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; };

const inSlides = () => { const a = document.activeElement; return !!(a && (a.closest('#thumbs') || a.closest('#sorter'))) || (app.doc && app.doc.view.sorter); };
const typingElsewhere = (target) => { const el = target && target.closest ? target : document.activeElement; return !!el && !!el.closest && !!el.closest('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]') && !el.closest('#textlayer'); };

/** The media a set of shapes (or slides) uses. */
function mediaOf(deck, value) {
  const ids = new Set();
  const look = (v) => { if (!v || typeof v !== 'object') return; if (Array.isArray(v)) { v.forEach(look); return; } for (const [k, x] of Object.entries(v)) { if ((k === 'media' || k === 'svg' || k === 'preview') && typeof x === 'string') ids.add(x); else look(x); } };
  look(value);
  const out = new Map();
  for (const id of ids) { const m = deck.media.get(id); if (m) out.set(id, m); }
  return out;
}
/** What the selection is, as something that can be pasted: { kind, ... } or null. */
function take() {
  const doc = app.doc, deck = doc.deck, c = containerNow(doc);
  if (inSlides() && doc.view.mode !== 'master') {
    const ids = deck.order.filter((id) => doc.selSlides.has(id));
    if (!ids.length) return null;
    const slides = ids.map((id) => structuredClone(deck.slides[id]));
    const layouts = Object.fromEntries(slides.map((s) => { const l = deck.layouts[s.layoutId]; return [s.layoutId, l ? { type: l.type || null, name: l.name || '' } : null]; }));
    const text = slides.map((s) => { const out = []; walkShapes(s.shapes, (x) => { if (x.text) out.push(x.text.paras.map(plainPara).join('\n')); }); return out.join('\n'); }).join('\n\n');
    return { kind: 'slides', from: doc.id, size: { ...deck.meta.size }, slides, layouts, media: mediaOf(deck, slides), text };
  }
  if (!c || !doc.sel.length) return null;
  // in the order they are stacked, so that a paste keeps what is in front in front
  const order = [];
  walkShapes(c.shapes, (s) => { if (doc.sel.includes(s.id)) order.push(s); });
  const shapes = order.map((s) => O.standalone(deck, c, structuredClone(s)));
  const text = order.map((s) => (s.kind === 'tbl' ? s.rows.map((r) => r.cells.map((cell) => (cell.text ? cell.text.paras.map(plainPara).join(' ') : '')).join('\t')).join('\n') : s.text ? s.text.paras.map(plainPara).join('\n') : '')).filter(Boolean).join('\n');
  return { kind: 'shapes', from: doc.id, ref: partNow(doc), size: { ...deck.meta.size }, shapes, media: mediaOf(deck, shapes), text, pastes: 0 };
}
function wire(clip) {
  let total = 0;
  const media = {};
  for (const [id, m] of clip.media) { total += m.bytes.length; if (total > MAX_BYTES) return null; media[id] = { type: m.type, ext: m.ext, name: m.name || '', data: b64(m.bytes) }; }
  return JSON.stringify({ app: 'insys-slides', v: 1, kind: clip.kind, from: clip.from, ref: clip.ref || null, size: clip.size, shapes: clip.shapes, slides: clip.slides, layouts: clip.layouts, media });
}
function unwire(text) {
  try {
    const o = JSON.parse(text);
    if (!o || o.app !== 'insys-slides' || !['shapes', 'slides'].includes(o.kind)) return null;
    const media = new Map();
    for (const [id, m] of Object.entries(o.media || {})) media.set(id, { bytes: unb64(m.data), type: m.type, ext: m.ext, name: m.name });
    return { ...o, media, pastes: 0 };
  } catch { return null; }
}

// ---- copy and cut ----------------------------------------------------------------------------------
function onCopy(e, cut) {
  if (!app.doc || editing() || typingElsewhere(e.target)) return;
  const clip = take();
  if (!clip) return;
  e.preventDefault();
  app.clip = clip;
  const data = wire(clip);
  e.clipboardData.clearData();
  e.clipboardData.setData('text/plain', clip.text || '');
  if (data) e.clipboardData.setData(TYPE, data); else toast('This is too large for other windows; it can be pasted in this window.');
  if (cut) app.run('delete');
}
export function copy() { if (editing()) { document.execCommand('copy'); return; } if (!document.execCommand('copy')) fallbackCopy(false); }
export function cut() { if (editing()) { document.execCommand('cut'); return; } if (!document.execCommand('cut')) fallbackCopy(true); }
function fallbackCopy(isCut) { const clip = take(); if (!clip) return; app.clip = clip; if (isCut) app.run('delete'); }

// ---- paste -----------------------------------------------------------------------------------------
function pasteShapes(clip) {
  const doc = app.doc, deck = doc.deck, c = containerNow(doc);
  if (!c) return;
  stopEdit();
  const same = clip.from === doc.id;
  const here = same && clip.ref === partNow(doc);
  const shapes = structuredClone(clip.shapes);
  if (!same) O.detach(shapes);
  // on the slide it came from a paste lands a little off the original; on another slide the first
  // lands in the same place; and each further paste on the same slide lands a little further off
  const where = `${doc.id}|${partNow(doc)}`;
  clip.pastes = clip.lastAt === where ? (clip.pastes || 0) + 1 : here ? 1 : 0;
  clip.lastAt = where;
  const off = clip.pastes * 228600;
  const kx = same ? 1 : Math.min(1, deck.meta.size.w / clip.size.w, deck.meta.size.h / clip.size.h);
  let ids = [];
  doc.history.edit('Paste', [partNow(doc)], () => {
    O.adoptMedia(deck, shapes, clip.media);
    renumber(shapes, c);
    for (const s of shapes) {
      delete s.ph;
      if (kx !== 1) { s.x = Math.round((s.x || 0) * kx); s.y = Math.round((s.y || 0) * kx); s.w = Math.round((s.w || 0) * kx); s.h = Math.round((s.h || 0) * kx); if (s.kind === 'tbl') { s.cols = s.cols.map((v) => Math.round(v * kx)); for (const r of s.rows) r.h = Math.round(r.h * kx); } }
      s.x = (s.x || 0) + off; s.y = (s.y || 0) + off;
      if (s.kind === 'cxn') for (const end of ['st', 'end']) if (s[end] && !shapes.some((x) => x.id === s[end].id)) delete s[end];
    }
    O.addShapes(c, shapes);
    ids = shapes.map((s) => s.id);
    fitShapes(deck, c, ids);
    O.reroute(deck, c);
  });
  select(ids);
}
function pasteSlides(clip) {
  const doc = app.doc, deck = doc.deck;
  if (doc.view.mode === 'master') { toast('Slides are pasted in the slide list. Close the master view first.'); return; }
  stopEdit();
  const same = clip.from === doc.id;
  const at = deck.order.indexOf(doc.view.slideId) + 1;
  const made = [];
  const next = deck.meta.nextId;
  const parts = ['deck', ...clip.slides.map((_, i) => `slide:s${next + i}`)];
  doc.history.edit(clip.slides.length > 1 ? 'Paste slides' : 'Paste slide', parts, () => {
    clip.slides.forEach((src, i) => {
      const slide = O.copyOfSlide(deck, src);
      if (!same || !deck.layouts[slide.layoutId]) {
        O.detach(slide);
        O.adoptMedia(deck, slide.shapes, clip.media);
        const master = masterOf(deck, deck.slides[doc.view.slideId] || { layoutId: Object.keys(deck.layouts)[0] }) || Object.values(deck.masters)[0];
        slide.layoutId = similarLayout(deck, master, (clip.layouts || {})[src.layoutId] || null).id;
        delete slide.clrMapOvr;
        const kx = deck.meta.size.w / clip.size.w, ky = deck.meta.size.h / clip.size.h;
        if (Math.abs(kx - 1) > 0.001 || Math.abs(ky - 1) > 0.001) {
          const k = Math.min(kx, ky), dx = (deck.meta.size.w - clip.size.w * k) / 2, dy = (deck.meta.size.h - clip.size.h * k) / 2;
          for (const s of slide.shapes) if (s.x != null) { s.x = Math.round(s.x * k + dx); s.y = Math.round(s.y * k + dy); s.w = Math.round(s.w * k); s.h = Math.round(s.h * k); if (s.kind === 'tbl') { s.cols = s.cols.map((v) => Math.round(v * k)); for (const r of s.rows) r.h = Math.round(r.h * k); } }
        }
        // links to slides of the other presentation lead nowhere here
        const unlink = (v) => { if (!v || typeof v !== 'object') return; if (Array.isArray(v)) { v.forEach(unlink); return; } if (v.link && v.link.slide) delete v.link; for (const x of Object.values(v)) unlink(x); };
        unlink(slide.shapes);
      }
      if (slide.id !== `s${next + i}`) throw new Error('The slides could not be pasted.');
      deck.slides[slide.id] = slide;
      deck.order.splice(at + i, 0, slide.id);
      made.push(slide.id);
      const ids = []; walkShapes(slide.shapes, (s) => { ids.push(s.id); });
      fitShapes(deck, slide, ids);
    });
  });
  doc.view.slideId = made[0];
  doc.selSlides = new Set(made);
  doc.sel = [];
  emit('view', doc);
  refresh();
}
async function pasteText(text) {
  const doc = app.doc, deck = doc.deck, c = containerNow(doc);
  if (!c || !text.trim()) return;
  stopEdit();
  const id = nextShapeId(c);
  const size = deck.meta.size;
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n').slice(0, 400);
  doc.history.edit('Paste', [partNow(doc)], () => {
    const box = newTextBox(id, Math.round(size.w * 0.15), Math.round(size.h * 0.3), Math.round(size.w * 0.7), 369332);
    box.text.paras = lines.map((line) => para(line));
    O.addShapes(c, [box]);
    fitShapes(deck, c, [id]);
  });
  select([id]);
}
function useClip(clip) { if (clip.kind === 'slides') pasteSlides(clip); else if (inSlides() && app.doc.view.sorter) toast('Shapes are pasted onto a slide. Open a slide first.'); else pasteShapes(clip); }
function onPaste(e) {
  if (!app.doc || editing() || typingElsewhere(e.target)) return;
  const data = e.clipboardData;
  if (!data) return;
  const own = data.getData(TYPE);
  if (own) {
    const clip = unwire(own);
    if (clip) { e.preventDefault(); const mine = app.clip && app.clip.from === clip.from && app.clip.kind === clip.kind && JSON.stringify(app.clip.shapes || app.clip.slides) === JSON.stringify(clip.shapes || clip.slides) ? app.clip : clip; app.clip = mine; useClip(mine); return; }
  }
  const files = [...(data.files || [])].filter((f) => /^image\//.test(f.type));
  if (files.length) {
    e.preventDefault();
    Promise.all(files.map(async (f) => ({ name: f.name || 'Pasted picture', data: new Uint8Array(await f.arrayBuffer()) }))).then((list) => { const ok = list.filter((f) => { const k = sniff(f.data); return k && canDraw(k.type); }); if (ok.length) app.addPictures(ok); else toast('That picture is of a kind Slides cannot show.'); });
    return;
  }
  const text = data.getData('text/plain');
  if (text && app.clip && app.clip.text === text && !own) { e.preventDefault(); useClip(app.clip); return; }   // a copy too large for the clipboard
  if (text) { e.preventDefault(); pasteText(text); }
}
/** Paste asked for from a menu (the keyboard goes through the paste event). */
export async function paste({ plain = false } = {}) {
  const ed = editing();
  if (ed) {
    try { const text = await navigator.clipboard.readText(); if (text) ed.pasteText(text); } catch { toast('Press the paste key to paste here.'); }
    return;
  }
  if (!plain) {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const img = item.types.find((t) => /^image\/(png|jpeg|gif|webp)$/.test(t));
        const text = item.types.includes('text/plain') ? await (await item.getType('text/plain')).text() : '';
        if (app.clip && text === (app.clip.text || '') && (text || !img)) { useClip(app.clip); return; }
        if (img) { const blob = await item.getType(img); app.addPictures([{ name: 'Pasted picture', data: new Uint8Array(await blob.arrayBuffer()) }]); return; }
        if (text) { pasteText(text); return; }
      }
    } catch { /* the clipboard may not be read from a menu: what was copied in this window still is */ }
  }
  if (app.clip && !plain) { useClip(app.clip); return; }
  try { const text = await navigator.clipboard.readText(); if (text) pasteText(text); } catch { toast('Press the paste key to paste here.'); }
}

export function wireClipboard() {
  document.addEventListener('copy', (e) => onCopy(e, false));
  document.addEventListener('cut', (e) => onCopy(e, true));
  document.addEventListener('paste', onPaste);
}
