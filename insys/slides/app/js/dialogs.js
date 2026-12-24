// The dialogs: slide size, transition, link, alt text, compressing pictures, properties, the
// list of keys, and about.
import { app, containerNow, partNow, refresh, saveSettings, isMac, modKey } from './state.js';
import { h, dialog, formDialog, toast, busy } from './ui.js';
import { native } from './platform.js';
import { mediaUrl } from './docs.js';
import { SLIDE_SIZES, MIN_SIZE, MAX_SIZE, findShape, titleOf, walkShapes, plainPara, slideNo } from './core/model.js';
import { resizeDeck } from './core/ops.js';
import { parseLength, formatLength } from './core/units.js';
import { addMedia } from './core/media.js';
import { slideSvg } from './render/slide.js';
import { lineRatio } from './fonts.js';
import { editing } from './textedit.js';
import { stopEdit } from './stage.js';
import * as F from './format.js';

// ---- the window's light or dark look ---------------------------------------------------------------
export function applyWindowTheme() {
  const t = app.settings.theme || 'system';
  const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (native && native.setTheme) native.setTheme(t);
}

// ---- slide size --------------------------------------------------------------------------------------
export async function slideSize() {
  const doc = app.doc, deck = doc.deck;
  const size = deck.meta.size;
  const unit = app.settings.units;
  const land = (s) => ({ w: Math.max(s.w, s.h), h: Math.min(s.w, s.h) });
  const cur = SLIDE_SIZES.find((s) => Math.abs(land(s).w - land(size).w) < 20000 && Math.abs(land(s).h - land(size).h) < 20000);
  const r = await formDialog({
    title: 'Slide size', okLabel: 'Change the size',
    fields: [
      { name: 'preset', label: 'Size', type: 'select', value: cur ? cur.id : 'custom', options: [...SLIDE_SIZES.map((s) => ({ value: s.id, label: s.label.replace(' (landscape)', '') })), { value: 'custom', label: 'Custom' }] },
      { name: 'w', label: 'Width', type: 'text', value: formatLength(size.w, unit) },
      { name: 'h', label: 'Height', type: 'text', value: formatLength(size.h, unit) },
      { name: 'portrait', label: 'Upright slides (portrait)', type: 'checkbox', value: size.h > size.w },
      { type: 'info', text: 'Everything on the slides is stretched to the new size. Pictures keep their proportions.' },
    ],
    onChange: (name, values, set) => {
      if (name === 'preset' || name === 'portrait') {
        const p = SLIDE_SIZES.find((s) => s.id === values.preset);
        if (p) { const a = values.portrait ? { w: p.h, h: p.w } : p; set('w', formatLength(a.w, unit)); set('h', formatLength(a.h, unit)); }
        else if (name === 'portrait') { const w = parseLength(values.w, unit), hh = parseLength(values.h, unit); if (w && hh && (hh > w) !== !!values.portrait) { set('w', formatLength(hh, unit)); set('h', formatLength(w, unit)); } }
      } else if (name === 'w' || name === 'h') set('preset', 'custom');
    },
    validate: (v) => {
      const w = parseLength(v.w, unit), hh = parseLength(v.h, unit);
      if (w == null || hh == null) return 'Give the width and the height as a number, such as 25.4 cm or 10 in.';
      if (w < MIN_SIZE || hh < MIN_SIZE || w > MAX_SIZE || hh > MAX_SIZE) return `A slide is between ${formatLength(MIN_SIZE, unit)} and ${formatLength(MAX_SIZE, unit)} on each side.`;
      return null;
    },
  });
  if (!r) return;
  const p = SLIDE_SIZES.find((s) => s.id === r.preset);
  let w = parseLength(r.w, unit), hh = parseLength(r.h, unit);
  // the named sizes are exact, whatever rounding the boxes show
  if (p) { w = r.portrait ? p.h : p.w; hh = r.portrait ? p.w : p.h; }
  if (w === size.w && hh === size.h) return;
  stopEdit();
  await busy('Changing the slide size…', async () => {
    const step = app.stepKey('size');
    doc.history.edit('Change the slide size', ['all'], () => resizeDeck(deck, w, hh, p && !r.portrait ? p.type : null), { merge: step });
    app.refitDeck(doc, step, 'Change the slide size');
  });
}

// ---- properties ----------------------------------------------------------------------------------------
export async function properties() {
  const doc = app.doc, deck = doc.deck;
  let words = 0, shapes = 0;
  for (const id of deck.order) walkShapes(deck.slides[id].shapes, (s) => { shapes++; const bodies = s.kind === 'tbl' ? s.rows.flatMap((r) => r.cells.map((c) => c.text)).filter(Boolean) : s.text ? [s.text] : []; for (const b of bodies) for (const p of b.paras) words += (plainPara(p).match(/\S+/g) || []).length; });
  const hidden = deck.order.filter((id) => deck.slides[id].hidden).length;
  const r = await formDialog({
    title: 'About this presentation', okLabel: 'Save',
    fields: [
      { name: 'title', label: 'Title', type: 'text', value: deck.meta.title || '' },
      { name: 'author', label: 'Author', type: 'text', value: deck.meta.author || '' },
      { type: 'info', text: `${deck.order.length} ${deck.order.length === 1 ? 'slide' : 'slides'}${hidden ? ` (${hidden} hidden)` : ''}, ${words} ${words === 1 ? 'word' : 'words'}, ${deck.media.size} ${deck.media.size === 1 ? 'picture or media file' : 'pictures and media files'}.` },
      { type: 'info', text: doc.path ? `Saved at ${doc.path}` : 'Not saved to a file yet.' },
    ],
  });
  if (!r) return;
  if ((r.title || '') === (deck.meta.title || '') && (r.author || '') === (deck.meta.author || '')) return;
  doc.history.edit('Change the properties', ['deck'], () => { deck.meta.title = r.title.trim(); deck.meta.author = r.author.trim(); });
  if (r.author.trim()) saveSettings({ author: r.author.trim() });
}

// ---- transitions ----------------------------------------------------------------------------------------
export const TRANSITIONS = [
  ['none', 'None'], ['cut', 'Cut'], ['fade', 'Fade'], ['push', 'Push'], ['wipe', 'Wipe'], ['split', 'Split'], ['cover', 'Cover'], ['uncover', 'Uncover'], ['zoom', 'Zoom'],
];
const SIDES = [['left', 'From the right'], ['right', 'From the left'], ['up', 'From the bottom'], ['down', 'From the top']];
const DIRS = {
  push: SIDES, wipe: SIDES,
  cover: [...SIDES, ['left-up', 'From the bottom right'], ['right-up', 'From the bottom left'], ['left-down', 'From the top right'], ['right-down', 'From the top left']],
  uncover: [['left', 'To the left'], ['right', 'To the right'], ['up', 'To the top'], ['down', 'To the bottom'], ['left-up', 'To the top left'], ['right-up', 'To the top right'], ['left-down', 'To the bottom left'], ['right-down', 'To the bottom right']],
  split: [['horz-out', 'Across, opening'], ['horz-in', 'Across, closing'], ['vert-out', 'Up and down, opening'], ['vert-in', 'Up and down, closing']],
  zoom: [['out', 'A box opening from the middle'], ['in', 'A box closing on the middle']], fade: [['smooth', 'Smoothly'], ['black', 'Through black']],
};
const SPEEDS = [['fast', 'Fast (half a second)', 0.5], ['med', 'Medium (three quarters of a second)', 0.75], ['slow', 'Slow (a second)', 1]];
export const transitionSeconds = (t) => (t && t.dur != null ? t.dur : (SPEEDS.find((s) => s[0] === ((t && t.speed) || 'fast')) || SPEEDS[0])[2]);
export async function transition() {
  const doc = app.doc, deck = doc.deck;
  const ids = deck.order.filter((id) => doc.selSlides.has(id));
  if (!ids.length) return;
  const slide = deck.slides[ids[0]];
  const t0 = slide.transition || { type: 'none', speed: 'fast', click: true };
  const st = { type: t0.type === 'other' ? 'fade' : t0.type, dir: t0.type === 'split' ? `${t0.orient === 'vert' ? 'vert' : 'horz'}-${t0.dir === 'in' ? 'in' : 'out'}` : t0.type === 'fade' ? (t0.black ? 'black' : 'smooth') : t0.dir || null, speed: t0.dur != null ? (t0.dur >= 0.9 ? 'slow' : t0.dur >= 0.65 ? 'med' : 'fast') : t0.speed || 'fast', click: t0.click !== false, timed: t0.after != null, after: t0.after != null ? t0.after : 5 };
  const grid = h('div', { class: 'trgrid' });
  const dirSel = h('select', { 'aria-label': 'Direction' });
  const speedSel = h('select', { 'aria-label': 'Speed' }, SPEEDS.map(([v, label]) => h('option', { value: v }, label)));
  const click = h('input', { type: 'checkbox', id: 'trClick' }), timed = h('input', { type: 'checkbox', id: 'trTimed' });
  const after = h('input', { type: 'text', style: { width: '64px', textAlign: 'right' }, 'aria-label': 'Seconds' });
  const preview = h('div', { class: 'preview' });
  const make = () => {
    const t = { type: st.type, speed: st.speed, click: st.click };
    if (st.type === 'split') { const [o, d] = (st.dir || 'horz-out').split('-'); t.orient = o; t.dir = d; }
    else if (st.type === 'fade') { if (st.dir === 'black') t.black = true; }
    else if (DIRS[st.type]) t.dir = st.dir || DIRS[st.type][0][0];
    if (st.timed) t.after = Math.max(0, Number(String(after.value).replace(',', '.')) || 0);
    return t;
  };
  let showMod = null;
  const play = async () => {
    showMod = showMod || await import('./show.js');
    showMod.previewTransition(preview, doc, ids[0], make());
  };
  const draw = () => {
    grid.replaceChildren(...TRANSITIONS.map(([id, label]) => h('button', { type: 'button', class: st.type === id ? 'on' : '', dataset: { transition: id }, onclick: () => { st.type = id; st.dir = DIRS[id] ? DIRS[id][0][0] : null; draw(); play(); } }, label)));
    const dirs = DIRS[st.type] || [];
    dirSel.replaceChildren(...dirs.map(([v, label]) => h('option', { value: v }, label)));
    dirSel.disabled = !dirs.length;
    if (dirs.length) dirSel.value = dirs.some(([v]) => v === st.dir) ? st.dir : dirs[0][0];
    speedSel.value = st.speed; speedSel.disabled = st.type === 'none' || st.type === 'cut';
    click.checked = st.click; timed.checked = st.timed; after.disabled = !st.timed;
  };
  after.value = String(st.after);
  dirSel.onchange = () => { st.dir = dirSel.value; play(); };
  speedSel.onchange = () => { st.speed = speedSel.value; play(); };
  click.onchange = () => { st.click = click.checked; };
  timed.onchange = () => { st.timed = timed.checked; draw(); };
  draw();
  const content = h('div', {},
    t0.type === 'other' || t0.approx ? h('p', { class: 'hintline', style: { marginTop: '0' } }, 'This slide has a transition from PowerPoint that Slides plays as a fade. It stays in the file unless you choose another here.') : null,
    grid,
    h('div', { class: 'grid2' }, h('label', {}, 'Direction'), dirSel, h('label', {}, 'Speed'), speedSel,
      h('span', {}, 'Go on'), h('span', {}, h('label', { for: 'trClick' }, click, ' on a click or a key')),
      h('span', {}), h('span', {}, h('label', { for: 'trTimed' }, timed, ' by itself after '), after, ' seconds')),
    h('div', { style: { marginTop: '12px' } }, preview));
  const res = await dialog({ title: ids.length > 1 ? `Transition into ${ids.length} slides` : 'Transition into this slide', content, onOpen: () => { play(); },
    buttons: [{ label: 'Cancel', value: null }, { label: 'Use on every slide', value: 'all' }, { label: 'OK', value: 'ok', primary: true }] });
  if (!res) return;
  const t = make();
  const targets = res === 'all' ? deck.order : ids;
  const unchanged = res !== 'all' && JSON.stringify({ ...t0, raw: undefined, approx: undefined }) === JSON.stringify({ ...t, raw: undefined }) ;
  if (unchanged) return;
  doc.history.edit('Change the transition', targets.map((id) => `slide:${id}`), () => {
    for (const id of targets) { if (t.type === 'none' && t.click && t.after == null) delete deck.slides[id].transition; else deck.slides[id].transition = structuredClone(t); }
  });
  toast(res === 'all' ? 'Every slide has this transition now.' : 'The transition is set.');
}

// ---- links ----------------------------------------------------------------------------------------------
const linkText = (l, deck) => (!l ? '' : l.url != null ? l.url : l.file != null ? l.file : l.slide ? `Slide ${deck.order.indexOf(l.slide) + 1}` : l.action ? ({ nextslide: 'Next slide', previousslide: 'Previous slide', firstslide: 'First slide', lastslide: 'Last slide', endshow: 'End the show' })[l.action] || l.action : '');
export { linkText };
let pickN = 0;
export async function link() {
  const doc = app.doc, deck = doc.deck, c = containerNow(doc);
  const ed = editing();
  const shapes = F.selShapes(doc);
  if (!ed && !shapes.length) { toast('Select some text or a shape to link first.'); return; }
  if (ed && !ed.hasSelection()) {
    // with only a cursor, the word it is in is linked
    if (!ed.selectWord || !ed.selectWord()) { toast('Select the words that should be the link first.'); return; }
  }
  const current = ed ? (ed.effective().rp.link || null) : (shapes[0].link || null);
  const st = { kind: current ? (current.slide ? 'slide' : current.action ? 'action' : current.file != null ? 'file' : 'web') : 'web', slide: current && current.slide ? current.slide : doc.view.slideId, action: (current && current.action) || 'nextslide' };
  const url = h('input', { type: 'text', placeholder: 'https://… or name@example.com', value: current && current.url != null ? current.url.replace(/^mailto:/, '') : '', style: { width: '100%' }, spellcheck: false });
  const file = h('input', { type: 'text', placeholder: 'A file on this computer', value: current && current.file != null ? current.file : '', style: { width: '100%' }, spellcheck: false });
  const tip = h('input', { type: 'text', placeholder: 'Shown when the pointer rests on the link (optional)', value: (current && current.tip) || '', style: { width: '100%' } });
  const pickGrid = h('div', { class: 'slidepick' });
  const actionSel = h('select', {}, [['nextslide', 'The next slide'], ['previousslide', 'The previous slide'], ['firstslide', 'The first slide'], ['lastslide', 'The last slide'], ['endshow', 'End the show']].map(([v, label]) => h('option', { value: v }, label)));
  actionSel.value = st.action;
  const seg = h('div', { class: 'seg', role: 'tablist' });
  const body = h('div', { style: { marginTop: '12px', minHeight: '120px' } });
  const draw = () => {
    seg.replaceChildren(...[['web', 'Web or email'], ['slide', 'A slide'], ['action', 'Next, previous…'], ['file', 'A file']].map(([k, label]) => h('button', { type: 'button', class: st.kind === k ? 'on' : '', dataset: { kind: k }, onclick: () => { st.kind = k; draw(); } }, label)));
    if (st.kind === 'web') body.replaceChildren(url);
    else if (st.kind === 'file') body.replaceChildren(file, h('p', { class: 'hintline' }, 'In the show, Slides shows the file in its folder. It never opens or runs a file by itself.'));
    else if (st.kind === 'action') body.replaceChildren(actionSel);
    else {
      pickGrid.replaceChildren(...deck.order.map((id, i) => { const pic = h('span', { class: 'pic' }); pic.innerHTML = slideSvg(deck, deck.slides[id], { url: (m) => mediaUrl(doc, m), id: `lk${++pickN}`, ratio: lineRatio, number: slideNo(deck, id) }); return h('button', { type: 'button', class: st.slide === id ? 'on' : '', dataset: { slide: id }, title: titleOf(deck.slides[id]) || `Slide ${i + 1}`, onclick: () => { st.slide = id; draw(); } }, pic, `${i + 1}`); }));
      body.replaceChildren(pickGrid);
    }
  };
  draw();
  const content = h('div', {}, seg, body, h('div', { style: { marginTop: '10px' } }, tip));
  const buttons = [{ label: 'Cancel', value: null }];
  if (current) buttons.push({ label: 'Remove the link', value: 'remove' });
  buttons.push({ label: current ? 'Change the link' : 'Add the link', value: 'ok', primary: true, validate: () => {
    if (st.kind === 'web' && !url.value.trim()) { toast('Type a web address or an email address.'); return false; }
    if (st.kind === 'file' && !file.value.trim()) { toast('Type the path of a file.'); return false; }
    return true;
  } });
  const res = await dialog({ title: 'Link', content, wide: true, buttons });
  if (!res) { if (ed) ed.focus(); return; }
  let l = null;
  if (res === 'ok') {
    if (st.kind === 'web') { let v = url.value.trim(); if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(v)) v = `mailto:${v}`; else if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) v = `https://${v}`; l = { url: v }; }
    else if (st.kind === 'file') l = { file: file.value.trim() };
    else if (st.kind === 'action') l = { action: actionSel.value };
    else l = { slide: st.slide };
    if (tip.value.trim()) l.tip = tip.value.trim();
  }
  if (ed) { ed.setRun({ link: l }); ed.focus(); return; }
  doc.history.edit(l ? 'Link' : 'Remove the link', [partNow(doc)], () => { for (const s of F.selShapes(doc)) { if (l) s.link = structuredClone(l); else delete s.link; } });
  void c;
}

// ---- pictures -------------------------------------------------------------------------------------------
export async function altText() {
  const doc = app.doc;
  const s = F.selShapes(doc)[0];
  if (!s) return;
  const r = await formDialog({ title: 'Alt text', okLabel: 'Save', fields: [
    { name: 'descr', label: 'What this shows, in a sentence or two', type: 'textarea', value: s.descr || '' },
    { type: 'info', text: 'Screen readers read this to people who cannot see the picture. It is saved in the file.' },
  ] });
  if (!r) return;
  const id = s.id;
  doc.history.edit('Alt text', [partNow(doc)], () => { const f = findShape(containerNow(doc), id); if (!f) return; if (r.descr.trim()) f.shape.descr = r.descr.trim(); else delete f.shape.descr; });
}
/** Where every picture of the deck is shown, and the largest it is shown: media id -> { w, h } in EMU, with the crops. */
function picturesInUse(deck) {
  const use = new Map();
  const note = (media, w, hgt, crop) => {
    if (!media) return;
    const cr = crop || {};
    const fw = w / Math.max(0.05, 1 - ((cr.l || 0) + (cr.r || 0)) / 1e5), fh = hgt / Math.max(0.05, 1 - ((cr.t || 0) + (cr.b || 0)) / 1e5);
    const u = use.get(media) || { w: 0, h: 0, cropped: false, n: 0 };
    u.w = Math.max(u.w, fw); u.h = Math.max(u.h, fh); u.n++;
    if (crop && Object.keys(crop).length) u.cropped = true;
    use.set(media, u);
  };
  const size = deck.meta.size;
  for (const table of [deck.slides, deck.layouts, deck.masters]) for (const cont of Object.values(table)) {
    if (cont.bg && cont.bg.fill && cont.bg.fill.t === 'pic') note(cont.bg.fill.media, size.w, size.h, null);
    const walk = (list, kx, ky) => { for (const s of list) {
      if (s.kind === 'grp') { walk(s.children, kx * ((s.w || 1) / (s.chW || s.w || 1)), ky * ((s.h || 1) / (s.chH || s.h || 1))); continue; }
      if (s.kind === 'pic') note(s.media, (s.w || size.w) * kx, (s.h || size.h) * ky, s.crop);
      if (s.fill && s.fill.t === 'pic') note(s.fill.media, (s.w || size.w) * kx, (s.h || size.h) * ky, null);
    } };
    walk(cont.shapes, 1, 1);
  }
  return use;
}
/** Make the pictures of the deck smaller: none is kept finer than `ppi` dots an inch at the largest it is shown. */
export async function compressPictures() {
  const doc = app.doc, deck = doc.deck;
  const use = picturesInUse(deck);
  const total = [...use.keys()].reduce((a, id) => a + ((deck.media.get(id) || {}).bytes || []).length, 0);
  if (!use.size) { toast('This presentation has no pictures.'); return; }
  const mb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const r = await formDialog({ title: 'Make the pictures smaller', okLabel: 'Compress', fields: [
    { type: 'info', text: `The ${use.size} ${use.size === 1 ? 'picture takes' : 'pictures take'} ${mb(total)} of the file.` },
    { name: 'ppi', label: 'Keep pictures sharp enough for', type: 'select', value: '220', options: [{ value: '330', label: 'Large screens and print (330 dots an inch)' }, { value: '220', label: 'Screens and projectors (220)' }, { value: '150', label: 'Sending by email (150)' }, { value: '96', label: 'The smallest file (96)' }] },
    { type: 'info', text: 'Photos become JPEG; pictures with see-through parts stay PNG. Parts cut away by a crop are kept. A picture that would not get smaller is left as it is. Undo brings the originals back.' },
  ] });
  if (!r) return;
  const ppi = Number(r.ppi);
  let saved = 0, changed = 0;
  const swaps = new Map();
  await busy('Compressing the pictures…', async (say) => {
    let i = 0;
    for (const [id, u] of use) {
      say(`Compressing picture ${++i} of ${use.size}…`);
      const m = deck.media.get(id);
      if (!m || !/^image\/(png|jpeg|webp|bmp)$/.test(m.type)) continue;
      const img = await loadImage(m.bytes, m.type);
      if (!img) continue;
      const wantW = Math.max(16, Math.round((u.w / 914400) * ppi)), wantH = Math.max(16, Math.round((u.h / 914400) * ppi));
      const k = Math.min(1, wantW / img.naturalWidth, wantH / img.naturalHeight);
      const w = Math.max(1, Math.round(img.naturalWidth * k)), hgt = Math.max(1, Math.round(img.naturalHeight * k));
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: hgt });
      const g = canvas.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, w, hgt);
      let clear = false;
      if (m.type !== 'image/jpeg') { const d = g.getImageData(0, 0, w, hgt).data; for (let p = 3; p < d.length; p += 4 * 7) if (d[p] < 250) { clear = true; break; } }
      const blob = await new Promise((res) => canvas.toBlob(res, clear ? 'image/png' : 'image/jpeg', 0.85));
      if (!blob) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (bytes.length >= m.bytes.length * 0.9) continue;
      swaps.set(id, { bytes, name: m.name });
      saved += m.bytes.length - bytes.length; changed++;
    }
  });
  if (!changed) { toast('The pictures are as small as they can be at this sharpness.'); return; }
  doc.history.edit('Compress the pictures', ['all'], () => {
    const map = new Map();
    for (const [id, s] of swaps) map.set(id, addMedia(deck, s.bytes, { name: s.name }));
    for (const table of [deck.slides, deck.layouts, deck.masters]) for (const cont of Object.values(table)) {
      let touched = false;
      if (cont.bg && cont.bg.fill && cont.bg.fill.t === 'pic' && map.has(cont.bg.fill.media)) { cont.bg.fill.media = map.get(cont.bg.fill.media); touched = true; }
      walkShapes(cont.shapes, (s) => {
        if (s.kind === 'pic' && map.has(s.media)) { s.media = map.get(s.media); delete s.blip; touched = true; }
        if (s.fill && s.fill.t === 'pic' && map.has(s.fill.media)) { s.fill.media = map.get(s.fill.media); touched = true; }
      });
      void touched;
    }
  });
  toast(`${changed} ${changed === 1 ? 'picture is' : 'pictures are'} ${mb(saved)} smaller. Save to make the file smaller.`);
  refresh();
}
function loadImage(bytes, type) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

// ---- keys and about ------------------------------------------------------------------------------------
export function shortcuts() {
  const m = modKey();
  const groups = [
    ['Presentations', [['New', `${m}N`], ['Open', `${m}O`], ['Save', `${m}S`], ['Save as', `${m}Shift+S`], ['Print or export a PDF', `${m}P`], ['Close the tab', `${m}W`], ['Next tab', 'Ctrl+Tab']]],
    ['Editing', [['Undo', `${m}Z`], ['Redo', isMac() ? '⌘Shift+Z' : 'Ctrl+Y'], ['Cut, copy, paste', `${m}X, ${m}C, ${m}V`], ['Select everything on the slide', `${m}A`], ['Duplicate', `${m}D`], ['Delete', 'Delete'], ['Copy the look of an item', `${m}Shift+C`]]],
    ['Slides', [['New slide', `${m}M`], ['Duplicate', `${m}D`], ['Next and previous slide', 'Page Down, Page Up'], ['Move the slide up or down (in the slide list)', `${m}↑, ${m}↓`], ['Delete the slide (in the slide list)', 'Delete']]],
    ['Shapes', [['Move a little', 'Arrow keys'], ['Move one pixel', `${isMac() ? '⌥' : 'Alt+'}arrow keys`], ['Copy while dragging', `${isMac() ? '⌥' : 'Ctrl+'}drag`], ['Keep straight or keep proportions', 'Shift+drag'], ['Resize from the middle', `${isMac() ? '⌥' : 'Ctrl+'}drag a handle`], ['Place freely, without lining up', `${isMac() ? '⌘' : 'Alt+'}drag`], ['Group, ungroup', `${m}G, ${m}Shift+G`], ['Next shape', 'Tab'], ['Type into the selected shape', 'Enter or F2'], ['Stop typing', 'Escape']]],
    ['Text', [['Bold, italic, underline', `${m}B, ${m}I, ${m}U`], ['Larger, smaller', `${m}Shift+>, ${m}Shift+<`], ['Left, centre, right', `${m}L, ${m}E, ${m}R`], ['One level in or out (in a list)', 'Tab, Shift+Tab'], ['Line break inside a paragraph', 'Shift+Enter'], ['Find and replace', `${m}F`], ['Link', `${m}K`]]],
    ['The show', [['From the first slide', 'F5'], ['From this slide', 'Shift+F5'], ['Presenter view', `${isMac() ? '⌥' : 'Alt+'}F5`], ['Next', 'Space, Enter, →, ↓, Page Down, N'], ['Previous', 'Backspace, ←, ↑, Page Up, P'], ['Go to a slide', 'its number, then Enter'], ['Black or white screen', 'B or W'], ['Pen, highlighter, laser pointer', `${m}P, ${m}I, ${m}L`], ['Erase the ink', 'E'], ['Zoom into a part', 'click with the zoom tool, or +'], ['End the show', 'Escape']]],
    ['View', [['Zoom in, out, fit', `${m}+, ${m}−, ${m}0`], ['Grid', 'Shift+F9'], ['Guides', `${isMac() ? '⌥' : 'Alt+'}F9`]]],
  ];
  const list = h('div', { class: 'keys' });
  for (const [title, rows] of groups) { list.append(h('h4', {}, title)); for (const [what, keys] of rows) list.append(h('span', {}, what), h('span', {}, keys.split(', ').flatMap((k, i) => [i ? ' ' : null, h('kbd', {}, k)]))); }
  return dialog({ title: 'Keyboard shortcuts', content: list, wide: true, buttons: [{ label: 'Close', value: true, primary: true }] });
}
export function about() {
  return dialog({ title: 'About InSys Slides', buttons: [{ label: 'Close', value: true, primary: true }], content: h('div', { class: 'about' },
    h('img', { src: 'vendor/suite/icon.svg', alt: '' }), h('h3', {}, `InSys Slides ${app.version || ''}`.trim()),
    h('p', {}, 'Build a presentation and present it. PowerPoint files open and save as they are, and what Slides cannot edit yet is kept in the file.'),
    h('p', {}, 'Everything stays on this computer: the app never connects to the internet.'),
    h('p', { style: { fontSize: '12px' } }, 'Shape outlines follow the Office Open XML standard (ECMA-376). Fonts are under the SIL Open Font Licence or the Apache Licence. Licences are in the app\'s licenses folder.')) });
}
