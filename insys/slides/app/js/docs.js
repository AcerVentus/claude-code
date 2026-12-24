// The open presentations: making, opening, saving and closing them, the row of tabs, the copies
// kept against a crash, and moving a tab to another window.
import { app, emit, on, refresh, newId, saveSettings } from './state.js';
import { native, pickFiles, saveFile } from './platform.js';
import { h, toast, busy, isBusy, showMenu, dialog, confirmBox } from './ui.js';
import { applyIcons } from './icons.js';
import { History } from './core/history.js';
import { newDeck } from './core/themes.js';
import { readPptx, FileError } from './core/pptx-read.js';
import { writePptx } from './core/pptx-write.js';
import { kindOfMainType, isMacroKind } from './core/opc.js';
import { keptNotice } from './core/kept.js';
import { findShape, titleOf } from './core/model.js';
import { ensureFonts, deckFonts, isIncluded } from './fonts.js';
import { slideImage } from './export.js';

const $ = (id) => document.getElementById(id);
const stem = (name) => String(name || 'Presentation').replace(/\.[a-z0-9]{2,5}$/i, '');
const extOf = (name) => (/\.([a-z0-9]+)$/i.exec(String(name || '')) || [])[1]?.toLowerCase() || '';
const KIND_OF_EXT = { pptx: 'pptx', potx: 'potx', ppsx: 'ppsx', pptm: 'pptm', potm: 'potm', ppsm: 'ppsm' };
export const friendly = (err) => (err instanceof FileError ? err.message : String((err && err.message) || err).replace(/^Error: /, ''));

// ---- one presentation ---------------------------------------------------------------------------
let untitled = 0;
/** Wrap a deck as an open presentation. */
export function makeDoc(deck, { name = null, path = null, kind = null } = {}) {
  const doc = {
    id: newId('d'), deck, name: name || `Presentation ${++untitled}.pptx`, path, kind: kind || deck.meta.kind || 'pptx',
    history: new History(deck),
    view: { mode: 'slides', sorter: false, slideId: deck.order[0] || null, masterRef: null, zoom: 'fit' },
    sel: [],                 // ids of the selected shapes on the slide being edited
    cell: null,              // the selected cells of a table: { id, r0, c0, r1, c1 }
    selSlides: new Set(deck.order[0] ? [deck.order[0]] : []),
    urls: new Map(),         // media id -> address of the picture, for drawing
    notice: '', noticeGone: false, recoveryId: newId('r').slice(0, 24), recovered: false, forced: false, copyVersion: -1,
  };
  doc.history.onChange((step, how) => changed(doc, step, how));
  return doc;
}
/** The address a picture of a presentation is drawn from. */
export function mediaUrl(doc, id) {
  if (doc.urls.has(id)) return doc.urls.get(id);
  const m = doc.deck.media.get(id);
  if (!m) return null;
  const url = URL.createObjectURL(new Blob([m.bytes], { type: m.type }));
  doc.urls.set(id, url);
  return url;
}
export const isDirty = (doc) => doc.history.dirty || doc.forced;

/** Keep what is selected and shown valid after any change, undo or redo, and tell the window. */
function changed(doc, step, how) {
  const deck = doc.deck;
  if (how === 'undo' || how === 'redo') {
    // go to the slide the step changed, as every editor does
    const part = (step.parts || []).find((p) => p.startsWith('slide:') && deck.slides[p.slice(6)]);
    if (part && doc.view.mode !== 'master') doc.view.slideId = part.slice(6);
  }
  fixView(doc);
  emit('deck', { doc, step, how });
  refresh();
  scheduleCopy();
}
/** Make sure the slide on screen and the selection still exist. */
export function fixView(doc) {
  const deck = doc.deck, v = doc.view;
  if (v.mode === 'master') {
    const r = v.masterRef;
    const there = r && (r.kind === 'layout' ? deck.layouts[r.id] : deck.masters[r.id]);
    if (!there) { const m = Object.values(deck.masters)[0]; v.masterRef = m ? { kind: 'master', id: m.id } : null; if (!m) v.mode = 'slides'; }
  }
  if (!deck.slides[v.slideId]) v.slideId = deck.order[Math.min(deck.order.length - 1, Math.max(0, doc.lastIndex || 0))] || deck.order[0] || null;
  doc.lastIndex = Math.max(0, deck.order.indexOf(v.slideId));
  doc.selSlides = new Set([...doc.selSlides].filter((id) => deck.slides[id]));
  if (v.slideId && !doc.selSlides.has(v.slideId)) doc.selSlides = new Set([v.slideId]);
  const c = v.mode === 'master' ? (v.masterRef ? (v.masterRef.kind === 'layout' ? deck.layouts : deck.masters)[v.masterRef.id] : null) : deck.slides[v.slideId];
  doc.sel = c ? doc.sel.filter((id) => findShape(c, id)) : [];
  if (doc.cell && !doc.sel.includes(doc.cell.id)) doc.cell = null;
}

// ---- tabs ---------------------------------------------------------------------------------------
export function activate(doc) {
  if (app.doc === doc) return;
  emit('leave', app.doc);
  app.doc = doc;
  if (doc) fixView(doc);
  emit('doc', doc);
  refresh();
}
function addDoc(doc, { show = true } = {}) {
  app.docs.push(doc);
  if (show) activate(doc);
  refresh();
  return doc;
}
export function stepTab(by) {
  if (app.docs.length < 2) return;
  const i = app.docs.indexOf(app.doc);
  activate(app.docs[(i + by + app.docs.length) % app.docs.length]);
}

// ---- new and open -------------------------------------------------------------------------------
export function newPresentation(opts = {}) {
  const deck = newDeck({ theme: opts.theme || app.settings.newTheme || 'paper', variant: opts.variant || 0, fonts: opts.fonts || null, size: opts.size || null });
  if (app.settings.author) deck.meta.author = app.settings.author;
  const doc = makeDoc(deck);
  doc.fresh = true;      // new and, until its first change, of no use to anyone
  return addDoc(doc);
}
/** Open a presentation from bytes. Returns the open presentation, or null when the file could not be read (the user is told why). */
export async function openBytes(file, { recovered = false } = {}) {
  // a file that is open already is shown, not opened twice
  if (file.path) { const have = app.docs.find((d) => d.path === file.path); if (have && !recovered) { activate(have); return have; } }
  let doc = null;
  try {
    await busy(`Opening ${file.name}…`, async () => {
      const bytes = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
      const { deck, warnings } = readPptx(bytes);
      await ensureFonts(deckFonts(deck));
      doc = makeDoc(deck, { name: file.name, path: file.path || null, kind: deck.meta.kind || KIND_OF_EXT[extOf(file.name)] || 'pptx' });
      const notes = [...warnings];
      const kept = keptNotice(deck);
      if (kept) notes.push(kept);
      const missing = deckFonts(deck).filter((n) => !isIncluded(n) && !document.fonts.check(`16px "${n.replace(/"/g, '')}"`));
      if (missing.length) notes.push(`${missing.length === 1 ? `The font ${missing[0]} is` : `The fonts ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` and ${missing.length - 3} more` : ''} are`} not on this computer. The text is shown in the nearest font the app has, and the file keeps naming ${missing.length === 1 ? 'the original' : 'the originals'}.`);
      if (recovered) { doc.recovered = true; doc.forced = true; if (file.id) doc.recoveryId = file.id; notes.unshift('This is a copy kept when the app closed without saving. Save it to keep it.'); }
      doc.notice = notes.join(' ');
      // a template opens as a new presentation made from it, as it does in PowerPoint
      if (!recovered && /^pot[xm]$/.test(doc.kind)) { doc.path = null; doc.name = `${stem(file.name)}.pptx`; doc.kind = doc.kind === 'potm' ? 'pptm' : 'pptx'; doc.forced = true; }
    });
  } catch (err) {
    if (!(err instanceof FileError)) console.error(err);
    await dialog({ title: 'This file could not be opened', content: h('p', {}, `${file.name}: ${friendly(err)}`) });
    return null;
  }
  // an untouched new presentation gives its tab to the file that was opened
  const first = app.docs[0];
  const only = app.docs.length === 1 && first.fresh && !isDirty(first) && !first.path && !first.history.done.length && !first.history.undone.length ? first : null;
  addDoc(doc);
  if (only) dropDoc(only);
  return doc;
}
export async function openDialog() {
  const files = await pickFiles({ kind: 'deck', title: 'Open a presentation', multiple: true });
  let last = null;
  for (const f of files) last = (await openBytes(f)) || last;
  return last;
}
export async function openRecent(path) {
  if (!native) return null;
  const f = await native.openPath(path);
  if (!f) { toast('That file is no longer there.', { error: true }); return null; }
  return openBytes({ ...f, data: new Uint8Array(f.data) });
}

// ---- saving -------------------------------------------------------------------------------------
const KIND_NAMES = { pptx: 'presentation', potx: 'template', ppsx: 'show', pptm: 'presentation with macros', potm: 'template with macros', ppsm: 'show with macros' };
/** The bytes of a presentation as a PowerPoint file of a kind. */
export function bytesOf(doc, kind = doc.kind, thumbnail = null) {
  emit('commit-text');
  return writePptx(doc.deck, { kind, thumbnail });
}
/** The small picture of the first slide that file managers show for the file. Saving goes on without one when it cannot be made. */
async function thumbnailOf(doc) {
  emit('commit-text');
  const id = doc.deck.order.find((s) => !doc.deck.slides[s].hidden) || doc.deck.order[0];
  if (!id) return null;
  try { return await slideImage(doc, id, { width: 256, type: 'image/jpeg', quality: 0.8 }); } catch (err) { console.warn(err); return null; }
}
/**
 * Save the presentation. `as` asks for a place; `kind` saves another kind of file (a template or
 * a show) and leaves the presentation pointing at where it was.
 */
export async function save(doc = app.doc, { as = false, kind = null } = {}) {
  if (!doc) return false;
  const hadMacros = isMacroKind(doc.deck.meta.kind || 'pptx');
  let target = kind || doc.kind;
  // a file with macros stays one with macros unless the user picks a plain kind in Save As
  if (!kind && hadMacros && !isMacroKind(target)) target = { pptx: 'pptm', potx: 'potm', ppsx: 'ppsm' }[target] || target;
  const other = !!kind && kind !== doc.kind;
  const path = !as && !other && doc.path && KIND_OF_EXT[extOf(doc.path)] === target ? doc.path : null;
  let done = null, thumb = null;
  try {
    await busy('Saving…', async () => {
      thumb = await thumbnailOf(doc);
      const data = bytesOf(doc, target, thumb);
      done = await saveFile({ data, path, defaultName: `${stem(doc.name)}.${target}`, kind: target, title: other ? `Save a ${KIND_NAMES[target]}` : 'Save the presentation', recent: !other });
    });
  } catch (err) {
    console.error(err);
    await dialog({ title: 'The presentation could not be saved', content: h('p', {}, friendly(err)) });
    return false;
  }
  if (!done) return false;
  if (other) { toast(`Saved a ${KIND_NAMES[target]}: ${done.name}`); return true; }
  // the name the user typed decides the kind when it carries one
  const typed = KIND_OF_EXT[extOf(done.name)];
  if (typed && typed !== target && native) {
    // written as `target` under another ending: write it again as what the ending says
    try { await native.writeFile(done.path, bytesOf(doc, typed, thumb), { recent: true }); target = typed; } catch (err) { console.error(err); }
  }
  if (hadMacros && !isMacroKind(target)) toast('Macros are not kept in this kind of file. Save as .pptm to keep them.', { ms: 8000 });
  doc.path = done.path; doc.name = done.name; doc.kind = target;
  doc.history.markSaved();
  doc.forced = false; doc.recovered = false;
  if (native) native.clearRecovery(doc.recoveryId).catch(() => {});
  doc.copyVersion = doc.history.version;
  emit('saved', doc);
  refresh();
  return true;
}

// ---- closing ------------------------------------------------------------------------------------
function dropDoc(doc) {
  const i = app.docs.indexOf(doc);
  if (i < 0) return;
  app.docs.splice(i, 1);
  for (const url of doc.urls.values()) URL.revokeObjectURL(url);
  doc.urls.clear();
  if (native) native.clearRecovery(doc.recoveryId).catch(() => {});
  if (app.doc === doc) { app.doc = null; activate(app.docs[Math.min(i, app.docs.length - 1)] || null); if (!app.docs.length) { emit('doc', null); } }
  refresh();
}
/** Ask about unsaved changes. Resolves true when the presentation may go. */
export async function mayClose(doc) {
  if (!isDirty(doc)) return true;
  activate(doc);
  const choice = await dialog({
    title: 'Save the changes?',
    content: h('p', {}, `"${doc.name}" has changes that are not saved. They are lost if you don't save them.`),
    buttons: [{ label: "Don't save", value: 'discard' }, { label: 'Cancel', value: 'cancel' }, { label: 'Save', value: 'save', primary: true }],
  });
  if (choice === 'save') return save(doc);
  return choice === 'discard';
}
export async function closeTab(doc = app.doc, { ask = true } = {}) {
  if (!doc || !app.docs.includes(doc)) return false;
  if (ask && !(await mayClose(doc))) return false;
  dropDoc(doc);
  return true;
}
export async function closeOthers(keep) {
  for (const d of [...app.docs]) if (d !== keep && !(await closeTab(d))) return;
}
/** The window is closing: every presentation with changes is asked about in turn. */
export async function closeWindow() {
  for (const d of [...app.docs]) {
    if (!(await mayClose(d))) { if (native) native.cancelClose(); return false; }
    d.history.markSaved(); d.forced = false;
    if (native) await native.clearRecovery(d.recoveryId).catch(() => {});
  }
  pushState();
  if (native) native.closeNow();
  return true;
}

// ---- copies against a crash ---------------------------------------------------------------------
let copyTimer = 0;
function scheduleCopy() {
  if (!native || copyTimer) return;
  copyTimer = setTimeout(async () => { copyTimer = 0; await writeCopies(); }, 4000);
}
let copying = Promise.resolve();
export function writeCopies() {
  copying = copying.then(async () => {
    if (!native) return;
    for (const d of [...app.docs]) {
      if (!isDirty(d) || d.copyVersion === d.history.version || !app.docs.includes(d)) continue;
      const version = d.history.version;
      try {
        await native.saveRecovery(d.recoveryId, { name: d.name, path: d.path }, writePptx(d.deck, { kind: d.kind, level: 1 }));
        d.copyVersion = version;
        // saved or closed while the copy was being written: the copy must not outlive that
        if (!app.docs.includes(d) || !isDirty(d)) await native.clearRecovery(d.recoveryId);
      } catch (err) { console.warn('recovery copy not written', err); }
    }
  });
  return copying;
}

// ---- what the desktop window is told ------------------------------------------------------------
let lastState = '';
export function pushState() {
  const d = app.doc;
  const state = {
    title: d ? d.name : '', dirty: d ? isDirty(d) : false, path: d ? d.path : null,
    unsaved: app.docs.filter(isDirty).length, paths: app.docs.map((x) => x.path).filter(Boolean), names: app.docs.map((x) => x.name),
  };
  document.title = d ? `${d.name}${state.dirty ? ' •' : ''} - InSys Slides` : 'InSys Slides';
  const key = JSON.stringify(state);
  if (key === lastState) return;
  lastState = key;
  if (native) native.setState(state).catch(() => {});
}

// ---- notices ------------------------------------------------------------------------------------
export function setNotice(doc, text) { if (!doc) return; doc.notice = text; doc.noticeGone = false; refresh(); }
function renderNotice() {
  const d = app.doc;
  const show = !!d && !!d.notice && !d.noticeGone;
  $('notice').hidden = !show;
  if (show) $('noticeText').textContent = d.notice;
}

// ---- the row of tabs ----------------------------------------------------------------------------
const TAB_TYPE = 'application/x-insys-slides-tab';
let tabsKey = '';
function renderTabs() {
  const bar = $('doctabs'), list = $('doctabList');
  bar.hidden = !app.docs.length;
  const key = app.docs.map((d) => [d.id, d.name, d.path || '', isDirty(d) ? 1 : 0, d === app.doc ? 1 : 0].join('\u0001')).join('\u0002');
  if (key === tabsKey) return;
  tabsKey = key;
  list.replaceChildren(...app.docs.map((d) => {
    const active = d === app.doc, dirty = isDirty(d);
    return h('div', {
      class: `ix-doctab${active ? ' active' : ''}${dirty ? ' dirty' : ''}`, role: 'tab', 'aria-selected': active ? 'true' : 'false', tabIndex: active ? 0 : -1,
      draggable: true, dataset: { id: d.id }, title: `${d.path || d.name}${dirty ? ' (not saved)' : ''}`,
    },
    h('span', { class: 'nm' }, d.name),
    h('span', { class: 'dot', 'aria-hidden': 'true' }),
    h('button', { class: 'x', type: 'button', tabIndex: -1, title: 'Close', 'aria-label': `Close ${d.name}`, dataset: { icon: 'close' } }));
  }));
  applyIcons(list);
  const cur = list.querySelector('.active');
  if (cur) cur.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
const tabDoc = (el) => (el ? app.docs.find((d) => d.id === el.dataset.id) : null);
export function moveTab(d, to) {
  const from = app.docs.indexOf(d);
  if (from < 0) return;
  app.docs.splice(from, 1);
  app.docs.splice(Math.max(0, Math.min(app.docs.length, to > from ? to - 1 : to)), 0, d);
  refresh();
}

// ---- tabs between windows (desktop app) ---------------------------------------------------------
// A tab can be taken out into a window of its own and put back into another window. The
// presentation travels whole: its unsaved changes, pictures, undo history and the slide on screen.
function packDoc(d) {
  emit('commit-text');
  const hist = d.history;
  return {
    name: d.name, path: d.path, kind: d.kind, notice: d.notice, noticeGone: d.noticeGone, forced: isDirty(d),
    // the stores of bytes travel as plain lists, which every way of sending keeps whole
    deck: { ...d.deck, media: [...d.deck.media], pkg: [...d.deck.pkg], raw: [...d.deck.raw] },
    view: d.view, done: hist.done, undone: hist.undone,
  };
}
export async function adoptDoc(p) {
  try {
    const deck = p.deck;
    const bytes = (v) => (v instanceof Uint8Array ? v : v && v.buffer ? new Uint8Array(v.buffer, v.byteOffset || 0, v.byteLength) : v);
    deck.media = new Map((deck.media || []).map(([k, m]) => [k, { ...m, bytes: bytes(m.bytes) }]));
    deck.pkg = new Map((deck.pkg || []).map(([k, v]) => [k, bytes(v)]));
    deck.raw = new Map(deck.raw || []);
    await ensureFonts(deckFonts(deck));
    const d = makeDoc(deck, { name: p.name, path: p.path || null, kind: p.kind });
    d.history.done = p.done || []; d.history.undone = p.undone || [];
    // what was unsaved in the window it came from is unsaved here
    d.history.version = 1; d.history.markSaved(); d.forced = !!p.forced;
    d.notice = p.notice || ''; d.noticeGone = !!p.noticeGone;
    if (p.view) d.view = { ...d.view, ...p.view };
    addDoc(d);
    return true;
  } catch (err) {
    console.error(err);
    toast(`"${p && p.name}" could not be moved to this window.`, { error: true });
    return false;
  }
}
/** Move a tab to a new window ('new') or to another open window (its id). */
export async function moveDocTo(d, target, at = null) {
  if (!native || !d || !app.docs.includes(d)) return false;
  if (target === 'new' && app.docs.length < 2) return false; // a window's only tab is already in a window of its own
  try {
    let ok = false;
    await busy('Moving…', async () => { ok = await native.moveDoc(packDoc(d), target, at); });
    if (!ok) { toast('That window is no longer open.', { error: true }); return false; }
  } catch (err) {
    console.error(err);
    toast(`Could not move "${d.name}": ${friendly(err)}`, { error: true });
    return false;
  }
  dropDoc(d);
  if (target !== 'new' && !app.docs.length) native.closeNow();
  return true;
}
let chain = Promise.resolve();
const calm = () => !isBusy() && !document.querySelector('#dialogs .backdrop');
const whenCalm = (fn) => { chain = chain.then(async () => { while (!calm()) await new Promise((r) => setTimeout(r, 150)); return fn(); }).catch((err) => console.error(err)); return chain; };
/** Another window asked for one of this window's presentations, or for all of them (Merge All Windows). */
export function releaseDocs({ target, docId, all }) {
  return whenCalm(async () => {
    const list = all ? [...app.docs] : app.docs.filter((d) => d.id === docId);
    for (const d of list) if (!(await moveDocTo(d, target))) return;
    if (all && !app.docs.length) native.closeNow();
  });
}
export const openWhenCalm = (file) => whenCalm(() => openBytes({ ...file, data: new Uint8Array(file.data) }));
export const adoptWhenCalm = (doc) => whenCalm(() => adoptDoc(doc));

export function wireTabs() {
  const list = $('doctabList');
  list.addEventListener('click', (e) => {
    const d = tabDoc(e.target.closest('.ix-doctab'));
    if (!d || !calm()) return;
    if (e.target.closest('.x')) closeTab(d); else activate(d);
  });
  list.addEventListener('auxclick', (e) => { // the middle button closes a tab, as in a browser
    const d = tabDoc(e.target.closest('.ix-doctab'));
    if (d && e.button === 1 && calm()) { e.preventDefault(); closeTab(d); }
  });
  list.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  list.addEventListener('keydown', (e) => {
    const d = tabDoc(e.target.closest('.ix-doctab'));
    if (!d) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); stepTab(e.key === 'ArrowRight' ? 1 : -1); renderTabs(); const cur = list.querySelector('.active'); if (cur) cur.focus(); }
    else if (e.key === 'Delete') { e.preventDefault(); e.stopPropagation(); closeTab(d); }
  });
  list.addEventListener('contextmenu', (e) => {
    const d = tabDoc(e.target.closest('.ix-doctab'));
    if (!d) return;
    e.preventDefault();
    const items = [
      { label: 'Close', id: 'tab-close', fn: () => closeTab(d) },
      { label: 'Close the other tabs', id: 'tab-close-others', disabled: app.docs.length < 2, fn: () => closeOthers(d) },
    ];
    if (!native) { showMenu({ x: e.clientX, y: e.clientY }, items); return; }
    const at = { x: e.clientX, y: e.clientY };
    native.listWindows().catch(() => []).then((others) => {
      if (!app.docs.includes(d) || !calm()) return;
      items.push('-', { label: 'Move to a new window', id: 'tab-new-window', disabled: app.docs.length < 2, fn: () => moveDocTo(d, 'new') });
      if (others.length) {
        items.push({ heading: 'Move to the window with' }, ...others.map((w) => ({ label: w.label, id: `tab-to-${w.id}`, fn: () => moveDocTo(d, w.id) })),
          '-', { label: 'Bring all windows together here', id: 'tab-merge-all', fn: () => native.mergeAllWindows() });
      }
      items.push('-', { label: 'Show in folder', id: 'tab-show', disabled: !d.path, fn: () => native.showInFolder(d.path) });
      showMenu(at, items);
    });
  });
  // drag a tab sideways to put the presentations in another order
  let dragging = null;
  const clear = () => { for (const t of list.children) t.classList.remove('drop-before', 'drop-after', 'dragging'); };
  const dropIndex = (e) => {
    const el = e.target.closest('.ix-doctab');
    if (!el) return { el: null, at: app.docs.length };
    const r = el.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    return { el, after, at: app.docs.indexOf(tabDoc(el)) + (after ? 1 : 0) };
  };
  list.addEventListener('dragstart', (e) => {
    const el = e.target.closest('.ix-doctab');
    dragging = tabDoc(el);
    if (!dragging) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragging.name);
    if (native) e.dataTransfer.setData(TAB_TYPE, JSON.stringify({ window: app.windowId, doc: dragging.id }));
    el.classList.add('dragging');
  });
  list.addEventListener('dragover', (e) => {
    if (!dragging) return;
    e.preventDefault();
    const { el, after } = dropIndex(e);
    for (const t of list.children) t.classList.remove('drop-before', 'drop-after');
    if (el) el.classList.add(after ? 'drop-after' : 'drop-before');
  });
  list.addEventListener('dragend', (e) => {
    const d = dragging;
    dragging = null;
    clear();
    // Let go outside the window: the tab becomes a window of its own, where it was dropped.
    const outside = e.clientX < 0 || e.clientY < 0 || e.clientX > innerWidth || e.clientY > innerHeight;
    if (!d || !native || !outside || app.docs.length < 2 || e.dataTransfer.dropEffect !== 'none' || (e.screenX === 0 && e.screenY === 0)) return;
    const at = { x: e.screenX, y: e.screenY };
    // If it was dropped on another window of this app, that window asks for it; give that a moment to arrive first.
    setTimeout(() => { if (app.docs.includes(d) && calm()) moveDocTo(d, 'new', at); }, 350);
  });
  list.addEventListener('drop', (e) => {
    if (!dragging) return;
    e.preventDefault();
    e.stopPropagation();
    const d = dragging;
    dragging = null;
    const { at } = dropIndex(e);
    clear();
    moveTab(d, at);
  });
  // A tab dragged here from another window of the app joins this window.
  const foreignTab = (e) => !dragging && !!native && !!e.dataTransfer && [...e.dataTransfer.types].includes(TAB_TYPE);
  let depth = 0;
  const end = () => { depth = 0; document.body.classList.remove('tabover'); };
  window.addEventListener('dragenter', (e) => { if (foreignTab(e)) { depth++; document.body.classList.add('tabover'); } });
  window.addEventListener('dragleave', (e) => { if (foreignTab(e) && --depth <= 0) end(); });
  window.addEventListener('dragover', (e) => { if (foreignTab(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } });
  window.addEventListener('drop', (e) => {
    if (!foreignTab(e)) return;
    e.preventDefault();
    end();
    let from = null;
    try { from = JSON.parse(e.dataTransfer.getData(TAB_TYPE)); } catch { /* not one of ours */ }
    if (from && from.window !== app.windowId && typeof from.doc === 'string') native.claimTab(from.window, from.doc);
  });
  $('noticeClose').addEventListener('click', () => { if (app.doc) { app.doc.noticeGone = true; renderNotice(); } });
}

on('refresh', () => { renderTabs(); renderNotice(); pushState(); });
export { stem, titleOf, confirmBox, kindOfMainType, saveSettings };
