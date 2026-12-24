// Everything the window can be asked to do, by name. The buttons, the menus, the keyboard and
// the desktop app's menu bar all call run('name').
import { app, emit, refresh, containerNow, partNow, refNow, saveSettings } from './state.js';
import * as docs from './docs.js';
import { toast, busy, alertBox, formDialog } from './ui.js';
import { pickFiles } from './platform.js';
import { select, selectAll, stopEdit, startEdit, zoomStep, setZoom, drawOverlay, isLine } from './stage.js';
import { editing, fitShapes } from './textedit.js';
import * as F from './format.js';
import * as P from './pickers.js';
import * as O from './core/ops.js';
import { findShape, nextShapeId, newPicture, newTable, newTextBox, masterOf, layoutOf, walkShapes, lookOf, isEmptyText } from './core/model.js';
import { addMedia, imageSize, sniff, canDraw } from './core/media.js';
import { applyTheme } from './core/themes.js';
import { readPptx } from './core/pptx-read.js';
import { placed } from './core/transform.js';
import { ensureFonts, deckFonts } from './fonts.js';
import * as clip from './clipboard.js';
import * as D from './dialogs.js';
import * as show from './show.js';
import * as X from './export.js';
import { openFind, closeFind, findStep, replaceOne, replaceEvery } from './find.js';

const $ = (id) => document.getElementById(id);
const A = {};
const report = (err) => { console.error(err); toast(docs.friendly(err), { error: true }); };
/** Do something by name. Returns what the action returns (often a promise). */
export function run(name, arg) {
  const fn = A[name];
  if (!fn) { console.warn(`No action called ${name}`); return undefined; }
  if (!app.doc && !FREE.has(name)) return undefined;
  try { const r = fn(arg); if (r && typeof r.catch === 'function') return r.catch(report); return r; } catch (err) { report(err); return undefined; }
}
app.run = run;
const FREE = new Set(['new', 'open', 'theme-system', 'theme-light', 'theme-dark', 'shortcuts', 'about', 'close-window', 'next-tab', 'prev-tab', 'close-tab']);

// ---- helpers -------------------------------------------------------------------------------------
const cur = () => ({ doc: app.doc, deck: app.doc.deck, c: containerNow() });
/** Change the slide being edited as one step. */
function edit(label, fn, opts = {}) { const { doc } = cur(); return doc.history.edit(label, opts.parts || [partNow(doc)], fn, { merge: opts.merge || null }); }
/** Where the keyboard is: 'text' while typing in a shape, 'slides' in the list of slides, else 'stage'. */
export function where() {
  if (editing()) return 'text';
  const a = document.activeElement;
  if (a && (a.closest('#thumbs') || a.closest('#sorter'))) return 'slides';
  if (app.doc && app.doc.view.sorter) return 'slides';
  return 'stage';
}
export const inMaster = () => !!app.doc && app.doc.view.mode === 'master';
function setView(patch) {
  const doc = app.doc;
  stopEdit();
  Object.assign(doc.view, patch);
  docs.fixView(doc);
  doc.sel = []; doc.cell = null;
  emit('view', doc);
  refresh();
}
/** Show another slide. */
export function goToSlide(id, { keepSel = false } = {}) {
  const doc = app.doc;
  if (!doc || !doc.deck.slides[id]) return;
  if (doc.view.mode === 'master') return;
  if (doc.view.slideId === id) { if (!keepSel) { doc.selSlides = new Set([id]); refresh(); } return; }
  stopEdit();
  doc.view.slideId = id;
  if (!keepSel) doc.selSlides = new Set([id]);
  doc.sel = []; doc.cell = null;
  docs.fixView(doc);
  emit('view', doc);
  refresh();
}
app.goToSlide = goToSlide;
const stepSlide = (by) => { const { doc, deck } = cur(); if (doc.view.mode === 'master') return; const i = deck.order.indexOf(doc.view.slideId); const id = deck.order[Math.max(0, Math.min(deck.order.length - 1, i + by))]; if (id) goToSlide(id); };
app.setTool = (tool, arg = null) => { app.tool = tool; app.toolArg = arg; if (tool !== 'select') { app.painter = null; } refresh(); };

// ---- files ---------------------------------------------------------------------------------------
A.new = () => docs.newPresentation();
A.open = () => docs.openDialog();
A.save = () => docs.save(app.doc);
A['save-as'] = () => docs.save(app.doc, { as: true });
A['save-template'] = () => docs.save(app.doc, { as: true, kind: 'potx' });
A['save-show'] = () => docs.save(app.doc, { as: true, kind: 'ppsx' });
A['close-tab'] = () => (app.doc ? docs.closeTab(app.doc) : docs.closeWindow());
A['close-window'] = () => docs.closeWindow();
A['next-tab'] = () => docs.stepTab(1);
A['prev-tab'] = () => docs.stepTab(-1);
A['detach-tab'] = () => (app.native ? docs.moveDocTo(app.doc, 'new') : toast('Moving a tab to its own window works in the desktop app.'));
A.print = () => X.printDialog('print');
A['export-pdf'] = () => X.printDialog('pdf');
A['export-images'] = () => X.imagesDialog();
A['slide-size'] = () => D.slideSize();
A.properties = () => D.properties();
A.shortcuts = () => D.shortcuts();
A.about = () => D.about();

// ---- undo, and the clipboard ---------------------------------------------------------------------
A.undo = () => { const { doc } = cur(); if (!doc.history.canUndo()) return; closeFind(true); doc.history.undo(); };
A.redo = () => { const { doc } = cur(); if (!doc.history.canRedo()) return; doc.history.redo(); };
A.copy = () => clip.copy();
A.cut = () => clip.cut();
A.paste = () => clip.paste();
A['paste-plain'] = () => clip.paste({ plain: true });
A.duplicate = () => {
  const { doc, deck, c } = cur();
  if (where() === 'slides' || !doc.sel.length) return A['duplicate-slide']();
  stopEdit();
  let made = [];
  edit('Duplicate', () => { made = O.duplicateShapes(deck, c, doc.sel); O.reroute(deck, c); });
  select(made);
  return made;
};
A.delete = () => {
  const { doc, deck, c } = cur();
  if (where() === 'slides') return A['delete-slide']();
  if (!doc.sel.length) return undefined;
  const range = F.cellRange(doc);
  if (range && !range.all) {
    // Delete in a table empties the selected cells; the table itself goes when it is selected as a whole
    edit('Clear the cells', () => { F.eachCell(range, (cell) => { if (cell.text) { const first = cell.text.paras[0] || { pr: {}, end: {} }; cell.text.paras = [{ pr: first.pr, runs: [], end: first.end || {} }]; } }); fitShapes(deck, c, [range.t.id]); });
    return undefined;
  }
  stopEdit();
  const ids = [...doc.sel];
  edit('Delete', () => {
    // a placeholder with words in it is emptied first, as PowerPoint does; an empty one is removed
    const gone = [];
    for (const id of ids) {
      const f = findShape(c, id);
      if (!f) continue;
      if (f.shape.ph && !inMaster() && f.shape.kind === 'sp' && !isEmptyText(f.shape.text)) { const first = f.shape.text.paras[0]; f.shape.text.paras = [{ pr: first.pr, runs: [], end: first.end || {} }]; } else gone.push(id);
    }
    O.deleteShapes(c, gone);
    O.refitGroups(deck, c);
  });
  select(doc.sel.filter((id) => findShape(c, id)));
  return undefined;
};
A['select-all'] = () => { if (where() === 'slides') { const { doc, deck } = cur(); doc.selSlides = new Set(deck.order); refresh(); } else selectAll(); };
A.find = () => openFind();
A['find-next'] = () => findStep(1);
A['find-prev'] = () => findStep(-1);
A['find-close'] = () => closeFind();
A['replace-one'] = () => replaceOne();
A['replace-all'] = () => replaceEvery();

// ---- views ---------------------------------------------------------------------------------------
A['view-normal'] = () => setView({ mode: 'slides', sorter: false });
A['view-refresh'] = () => setView({});
A['view-sorter'] = () => setView({ mode: 'slides', sorter: !app.doc.view.sorter });
A['view-outline'] = () => { saveSettings({ side: true, sideTab: app.settings.sideTab === 'outline' && app.settings.side ? 'slides' : 'outline' }); emit('view', app.doc); refresh(); };
A['view-master'] = () => {
  const { doc, deck, c } = cur();
  if (doc.view.mode === 'master') return setView({ mode: 'slides' });
  const layout = c ? layoutOf(deck, c) : null;
  const master = (c && masterOf(deck, c)) || Object.values(deck.masters)[0];
  return setView({ mode: 'master', sorter: false, masterRef: layout ? { kind: 'layout', id: layout.id } : { kind: 'master', id: master.id } });
};
A['toggle-notes'] = () => { saveSettings({ notes: !app.settings.notes }); emit('view', app.doc); refresh(); if (app.settings.notes) setTimeout(() => $('notesText').focus(), 0); };
A['toggle-panel'] = () => { saveSettings({ panel: !app.settings.panel }); emit('panel'); refresh(); };
A['toggle-sidebar'] = () => { saveSettings({ side: !app.settings.side }); emit('view', app.doc); refresh(); };
A['zoom-in'] = () => zoomStep(1);
A['zoom-out'] = () => zoomStep(-1);
A['zoom-fit'] = () => setZoom('fit');
A['zoom-100'] = () => setZoom(1);
A['toggle-grid'] = () => { saveSettings({ grid: !app.settings.grid }); drawOverlay(); refresh(); };
A['toggle-guides'] = () => { saveSettings({ guides: !app.settings.guides }); drawOverlay(); refresh(); };
A['toggle-snap'] = () => { saveSettings({ snap: !app.settings.snap }); refresh(); };
A['add-guide-v'] = () => { const g = app.settings.guideLines; g.v.push(g.v.includes(0.5) ? 0.25 : 0.5); saveSettings({ guideLines: g, guides: true }); drawOverlay(); refresh(); };
A['add-guide-h'] = () => { const g = app.settings.guideLines; g.h.push(g.h.includes(0.5) ? 0.25 : 0.5); saveSettings({ guideLines: g, guides: true }); drawOverlay(); refresh(); };
for (const t of ['system', 'light', 'dark']) A[`theme-${t}`] = () => { saveSettings({ theme: t }); D.applyWindowTheme(); refresh(); };

// ---- slides --------------------------------------------------------------------------------------
/** The layout a new slide gets: the one of the slide before it, or "Title and content" after a title slide. */
function layoutForNew(deck, after) {
  const prev = deck.slides[after];
  const layout = prev ? deck.layouts[prev.layoutId] : null;
  const master = (prev && masterOf(deck, prev)) || Object.values(deck.masters)[0];
  const list = (master.layoutIds || []).map((id) => deck.layouts[id]).filter(Boolean);
  if (layout && layout.type !== 'title' && list.includes(layout)) return layout.id;
  return (list.find((l) => l.type === 'obj') || list[1] || list[0] || Object.values(deck.layouts)[0]).id;
}
A['new-slide'] = (layoutId) => {
  const { doc, deck } = cur();
  if (inMaster()) return A['master-add-layout']();
  stopEdit();
  const at = deck.order.indexOf(doc.view.slideId) + 1;
  // the id the new slide will get is known beforehand, so that undo takes the slide away again
  const id = `s${deck.meta.nextId}`;
  doc.history.edit('New slide', ['deck', `slide:${id}`], () => { const made = O.addSlide(deck, typeof layoutId === 'string' ? layoutId : layoutForNew(deck, doc.view.slideId), at); if (made !== id) throw new Error('The new slide could not be added.'); });
  if (doc.view.sorter) { doc.view.slideId = id; doc.selSlides = new Set([id]); emit('view', doc); refresh(); } else goToSlide(id);
  return id;
};
A['new-slide-pick'] = (anchor) => P.layoutPicker(anchor || $('btnNewSlide'), { title: 'New slide', onPick: (id) => A['new-slide'](id) });
/** The slides an action on slides is for: the ones picked in the list, in order. */
const pickedSlides = () => { const { doc, deck } = cur(); const ids = deck.order.filter((id) => doc.selSlides.has(id)); return ids.length ? ids : doc.view.slideId ? [doc.view.slideId] : []; };
A['duplicate-slide'] = () => {
  const { doc, deck } = cur();
  if (inMaster()) return undefined;
  stopEdit();
  const ids = pickedSlides();
  let made = [];
  const next = deck.meta.nextId;
  const willBe = ids.map((_, i) => `slide:s${next + i}`);
  doc.history.edit(ids.length > 1 ? 'Duplicate slides' : 'Duplicate slide', ['deck', ...willBe], () => { made = O.duplicateSlides(deck, ids); if (made.some((id, i) => `slide:${id}` !== willBe[i])) throw new Error('The slides could not be duplicated.'); });
  if (made.length) { goToSlide(made[0]); doc.selSlides = new Set(made); refresh(); }
  return made;
};
A['delete-slide'] = () => {
  const { doc, deck } = cur();
  if (inMaster()) return A['master-delete-layout']();
  stopEdit();
  const ids = pickedSlides();
  if (!ids.length) return;
  doc.lastIndex = Math.max(0, deck.order.indexOf(ids[0]) - (deck.order.indexOf(ids[0]) === deck.order.length - ids.length ? 1 : 0));
  doc.history.edit(ids.length > 1 ? 'Delete slides' : 'Delete slide', ['deck', ...ids.map((id) => `slide:${id}`)], () => { O.deleteSlides(deck, ids); });
  if (!deck.order.length) toast('The presentation has no slides now. Add one with New slide.');
  emit('view', doc);
};
A['hide-slide'] = () => {
  const { doc, deck } = cur();
  if (inMaster()) return;
  const ids = pickedSlides();
  const hide = !ids.every((id) => deck.slides[id].hidden);
  doc.history.edit(hide ? 'Hide slide' : 'Show slide', ids.map((id) => `slide:${id}`), () => { for (const id of ids) { if (hide) deck.slides[id].hidden = true; else delete deck.slides[id].hidden; } });
};
A['move-slide-up'] = () => moveSlide(-1);
A['move-slide-down'] = () => moveSlide(1);
function moveSlide(by) {
  const { doc, deck } = cur();
  if (inMaster()) return;
  const ids = pickedSlides();
  const first = deck.order.indexOf(ids[0]), last = deck.order.indexOf(ids[ids.length - 1]);
  const to = by < 0 ? first - 1 : last + 2;
  if (to < 0 || to > deck.order.length) return;
  doc.history.edit('Move slide', ['deck'], () => O.moveSlides(deck, ids, to), { merge: 'moveslide' });
}
A['slide-prev'] = () => stepSlide(-1);
A['slide-next'] = () => stepSlide(1);
A['slide-first'] = () => stepSlide(-1e6);
A['slide-last'] = () => stepSlide(1e6);
A.layout = (anchor) => {
  const { doc, deck, c } = cur();
  if (inMaster()) return;
  P.layoutPicker(anchor instanceof Element ? anchor : $('btnLayout'), { current: c ? c.layoutId : null, onPick: (layoutId) => {
    const ids = pickedSlides();
    stopEdit();
    doc.history.edit('Change the layout', ids.map((id) => `slide:${id}`), () => { for (const id of ids) { O.setLayout(deck, id, layoutId); fitAll(deck, deck.slides[id]); } });
    select([]);
  } });
};
A['reset-slide'] = () => { const { doc, deck } = cur(); if (inMaster()) return; const ids = pickedSlides(); doc.history.edit('Reset the slide', ids.map((id) => `slide:${id}`), () => { for (const id of ids) { O.resetSlide(deck, id); fitAll(deck, deck.slides[id]); } }); };
/** Fit every text of a slide to its box again (after its layout or theme changed). */
function fitAll(deck, container) { const ids = []; walkShapes(container.shapes, (s) => { ids.push(s.id); }); fitShapes(deck, container, ids); }
A.theme = (anchor) => {
  const { doc, deck } = cur();
  P.themePicker(anchor instanceof Element ? anchor : $('btnTheme'), {
    onPick: ({ theme, variant, fonts }) => {
      stopEdit();
      const fontsOf = () => ensureFonts(deckFonts(deck));
      const step = stepKey('theme');
      doc.history.edit('Change the theme', ['all'], () => { applyTheme(deck, theme, variant, fonts); }, { merge: step });
      saveSettings({ newTheme: theme });
      // the new fonts must be ready before the text is measured
      fontsOf().then(() => { refitDeck(doc, step); });
      if (doc.view.mode === 'master') setView({ mode: 'slides' });
    },
    onFile: async () => {
      const [file] = await pickFiles({ kind: 'theme', title: 'Use the theme of this file' });
      if (!file) return;
      await busy('Reading the theme…', async () => {
        const { deck: other } = readPptx(file.data);
        await ensureFonts(deckFonts(other));
        stopEdit();
        const step = stepKey('theme');
        doc.history.edit('Change the theme', ['all'], () => { O.adoptTheme(deck, other); }, { merge: step });
        refitDeck(doc, step, 'Change the theme');
      });
      if (doc.view.mode === 'master') setView({ mode: 'slides' });
      toast(`Every slide now has the theme of ${file.name}.`);
    },
    onMaster: () => A['view-master'](),
  });
};
/** A mark that joins the parts of one change into one step to undo, and nothing else with it. */
let steps = 0;
const stepKey = (what) => `${what}:${++steps}`;
app.stepKey = stepKey;
/** After a change that reaches every slide: fit all text again, as part of the same step (`merge` is that step's mark). */
function refitDeck(doc, merge, label = 'Change the theme') {
  const deck = doc.deck;
  doc.history.edit(label, ['all'], () => { for (const id of deck.order) fitAll(deck, deck.slides[id]); }, { merge });
}
app.refitDeck = refitDeck;
A.transition = () => D.transition();

// ---- the master view -------------------------------------------------------------------------------
A['master-add-layout'] = () => {
  const { doc, deck, c } = cur();
  if (!inMaster()) return;
  const master = masterOf(deck, c) || c;
  const id = `l${deck.meta.nextId++}`;
  doc.history.edit('New layout', [`master:${master.id}`, `layout:${id}`], () => {
    const title = master.shapes.find((s) => s.ph && (s.ph.type === 'title'));
    deck.layouts[id] = { id, masterId: master.id, name: 'Custom layout', type: 'cust', shapes: title ? [{ kind: 'sp', id: 2, name: 'Title 1', ph: { type: 'title' }, text: { props: {}, lst: {}, paras: [{ pr: {}, runs: [], end: {} }] } }] : [], fileId: deck.meta.nextFileId++ };
    master.layoutIds = [...(master.layoutIds || []), id];
  });
  setView({ masterRef: { kind: 'layout', id } });
};
A['master-rename'] = async () => {
  const { doc, c } = cur();
  if (!inMaster()) return;
  const r = await formDialog({ title: 'Rename', fields: [{ name: 'name', label: 'Name', type: 'text', value: c.name || '' }], okLabel: 'Rename' });
  if (!r || !r.name.trim()) return;
  doc.history.edit('Rename', [partNow(doc)], () => { containerNow(doc).name = r.name.trim(); });
};
A['master-delete-layout'] = async () => {
  const { doc, deck, c } = cur();
  const ref = refNow(doc);
  if (!inMaster() || ref.kind !== 'layout') { if (inMaster()) toast('A master cannot be deleted. Choose a layout under it.'); return; }
  const used = deck.order.filter((id) => deck.slides[id].layoutId === c.id).length;
  if (used) { await alertBox('This layout is in use', `${used === 1 ? 'One slide uses' : `${used} slides use`} this layout. Give ${used === 1 ? 'it' : 'them'} another layout first.`); return; }
  const master = deck.masters[c.masterId];
  if ((master.layoutIds || []).length <= 1) { toast('A master keeps at least one layout.'); return; }
  doc.history.edit('Delete layout', [`master:${master.id}`, `layout:${c.id}`], () => { master.layoutIds = master.layoutIds.filter((id) => id !== c.id); delete deck.layouts[c.id]; });
  setView({ masterRef: { kind: 'master', id: master.id } });
};

// ---- tools and new things ------------------------------------------------------------------------
for (const t of ['select', 'hand', 'text']) A[`tool-${t}`] = () => { stopEdit(); app.setTool(t); };
A['tool-shape'] = (anchor) => P.shapePicker(anchor instanceof Element ? anchor : $('toolShape'), (prst) => { stopEdit(); app.setTool('shape', { prst }); }, app.tool === 'shape' && app.toolArg ? app.toolArg.prst : null);
A['tool-line'] = (anchor) => P.linePicker(anchor instanceof Element ? anchor : $('toolLine'), false, (arg) => { stopEdit(); app.setTool('line', arg); });
A['tool-connector'] = (anchor) => P.linePicker(anchor instanceof Element ? anchor : $('toolConnector'), true, (arg) => { stopEdit(); app.setTool('connector', arg); });
/** Put pictures on the slide. `files` are [{ name, data }]; `at` is a place on the slide for the first one. */
export async function addPictures(files, at = null) {
  const { doc, deck, c } = cur();
  if (!c) return [];
  const made = [];
  const size = deck.meta.size;
  const items = [];
  for (const f of files) {
    const kind = sniff(f.data);
    if (!kind || !canDraw(kind.type)) { toast(`${f.name || 'That file'} is not a picture Slides can show (PNG, JPEG, GIF, WebP, SVG or BMP).`, { error: true }); continue; }
    let dim = imageSize(f.data);
    if (!dim || !(dim.w > 0 && dim.h > 0)) dim = await measurePicture(f.data, kind.type);
    items.push({ f, dim: dim && dim.w > 0 && dim.h > 0 ? dim : { w: 640, h: 480 } });
  }
  if (!items.length) return [];
  stopEdit();
  edit(items.length > 1 ? 'Add pictures' : 'Add a picture', () => {
    // an empty picture placeholder that is selected takes the first picture
    let holder = doc.sel.length === 1 ? findShape(c, doc.sel[0]) : null;
    if (holder && !(holder.shape.ph && ['pic', 'clipArt'].includes(holder.shape.ph.type) && !holder.shape.media)) holder = null;
    items.forEach(({ f, dim }, i) => {
      const media = addMedia(deck, f.data, { name: f.name || '' });
      let w = dim.w * 9525, hgt = dim.h * 9525;
      const k = Math.min(1, (size.w * 0.8) / w, (size.h * 0.8) / hgt);
      w = Math.round(w * k); hgt = Math.round(hgt * k);
      if (holder && i === 0) {
        const s = holder.shape;
        const b = placed(deck, c).find((e) => e.shape.id === s.id).box;
        // the picture fills the placeholder; what does not fit is cropped evenly
        const ra = b.w / b.h, rb = w / hgt;
        const crop = rb > ra ? { l: Math.round(((1 - ra / rb) / 2) * 1e5), r: Math.round(((1 - ra / rb) / 2) * 1e5) } : rb < ra ? { t: Math.round(((1 - rb / ra) / 2) * 1e5), b: Math.round(((1 - rb / ra) / 2) * 1e5) } : null;
        const pic = { kind: 'pic', id: s.id, name: s.name, ph: s.ph, media, geom: { prst: 'rect' } };
        if (s.x != null) Object.assign(pic, { x: s.x, y: s.y, w: s.w, h: s.h });
        if (crop) pic.crop = crop;
        holder.list[holder.index] = pic;
        made.push(pic.id);
        return;
      }
      const id = nextShapeId(c);
      const off = (made.length - (holder ? 1 : 0)) * 228600;
      const x = at ? Math.round(at.x - w / 2) : Math.round((size.w - w) / 2), y = at ? Math.round(at.y - hgt / 2) : Math.round((size.h - hgt) / 2);
      const pic = newPicture(id, media, x + off, y + off, w, hgt, (f.name || '').replace(/\.[a-z0-9]+$/i, ''));
      O.addShapes(c, [pic]);
      made.push(id);
    });
  });
  app.setTool('select');
  select(made);
  return made;
}
app.addPictures = (files, at) => addPictures(files, at);
function measurePicture(bytes, type) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 }); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}
A['add-picture'] = async () => { const files = await pickFiles({ kind: 'image', title: 'Add a picture', multiple: true }); if (files.length) await addPictures(files); };
A['add-table'] = (anchor) => P.tablePicker(anchor instanceof Element ? anchor : $('toolTable'), (rows, cols) => addTable(rows, cols));
export function addTable(rows, cols) {
  const { doc, deck, c } = cur();
  stopEdit();
  const size = deck.meta.size;
  const id = nextShapeId(c);
  const w = Math.round(size.w * 0.7), hgt = rows * 370840;
  let target = null;
  edit('Add a table', () => {
    // an empty content placeholder that is selected gives the table its place
    const f = doc.sel.length === 1 ? findShape(c, doc.sel[0]) : null;
    if (f && f.shape.ph && f.shape.kind === 'sp' && isEmptyText(f.shape.text) && !['title', 'ctrTitle', 'subTitle'].includes(f.shape.ph.type || 'obj')) {
      const b = placed(deck, c).find((e) => e.shape.id === f.shape.id).box;
      target = newTable(id, Math.round(b.x), Math.round(b.y), Math.round(b.w), hgt, rows, cols);
      f.list.splice(f.index, 1, target);
    } else {
      target = newTable(id, Math.round((size.w - w) / 2), Math.round((size.h - hgt) / 2), w, hgt, rows, cols);
      O.addShapes(c, [target]);
    }
    fitShapes(deck, c, [id]);
  });
  select([id]);
  startEdit(id, { cell: [0, 0] });
}
A['add-textbox'] = () => {
  const { deck, c } = cur();
  stopEdit();
  const id = nextShapeId(c);
  const size = deck.meta.size;
  edit('Add a text box', () => O.addShapes(c, [newTextBox(id, Math.round(size.w * 0.3), Math.round(size.h * 0.45), Math.round(size.w * 0.4), 369332)]));
  select([id]);
  startEdit(id);
};
A.link = () => D.link();
A.painter = () => {
  const { doc, deck, c } = cur();
  if (app.painter) { app.painter = null; refresh(); return; }
  const s = F.leaves(F.selShapes(doc))[0];
  if (!s) { toast('Select the item whose look you want to copy first.'); return; }
  const look = s.kind === 'tbl' ? null : lookOf(deck, c, s);
  const t = F.textNow(doc);
  app.painter = { shape: look ? { fill: look.fill, line: look.line, fx: look.fx } : null, isPic: s.kind === 'pic', rp: t.has ? pickKeys(t.rp, ['font', 'sz', 'b', 'i', 'u', 'strike', 'fill', 'hl', 'spc', 'cap']) : null, pr: t.has ? pickKeys(t.pr, ['algn', 'lnSpc', 'spcBef', 'spcAft']) : null };
  stopEdit();
  refresh();
  toast('Now click the item that should get this look. Escape stops.');
};
const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, structuredClone(o[k])]));
app.applyPainter = (id) => {
  const { doc, deck, c } = cur();
  const p = app.painter;
  app.painter = null;
  if (!p) return;
  edit('Copy the look', () => {
    const f = findShape(c, id);
    if (!f) return;
    for (const s of F.leaves([f.shape])) {
      if (p.shape && s.kind !== 'tbl' && s.kind !== 'kept') {
        if (s.kind !== 'pic' && !p.isPic && !isLine(deck, c, s)) { if (p.shape.fill) s.fill = structuredClone(p.shape.fill); }
        if (p.shape.line) s.line = structuredClone(p.shape.line);
        if (p.shape.fx) s.fx = structuredClone(p.shape.fx); else delete s.fx;
        delete s.style;
      }
      const bodies = s.kind === 'tbl' ? s.rows.flatMap((r) => r.cells.map((cell) => cell.text)).filter(Boolean) : s.text ? [s.text] : [];
      for (const body of bodies) for (const para of body.paras) {
        if (p.rp) { for (const r of para.runs) { if (r.t !== 'x') r.rp = { ...(r.rp || {}), ...structuredClone(p.rp) }; } para.end = { ...(para.end || {}), ...structuredClone(p.rp) }; }
        if (p.pr) Object.assign(para.pr, structuredClone(p.pr));
      }
    }
    fitShapes(deck, c, [id]);
  });
  select([id]);
};

// ---- arranging -----------------------------------------------------------------------------------
const arrange = (label, fn) => () => { const { doc, deck, c } = cur(); if (!doc.sel.length) return; edit(label, () => { fn(deck, c, [...doc.sel]); O.refitGroups(deck, c); O.reroute(deck, c); }); drawOverlay(); };
A.front = arrange('Bring to the front', (deck, c, ids) => O.reorder(c, ids, 'front'));
A.back = arrange('Send to the back', (deck, c, ids) => O.reorder(c, ids, 'back'));
A.forward = arrange('Bring forward', (deck, c, ids) => O.reorder(c, ids, 'forward'));
A.backward = arrange('Send backward', (deck, c, ids) => O.reorder(c, ids, 'backward'));
for (const how of ['left', 'center', 'right', 'top', 'middle', 'bottom']) A[`align-${how}`] = arrange('Align', (deck, c, ids) => O.alignShapes(deck, c, ids, how));
A['dist-h'] = arrange('Space evenly', (deck, c, ids) => O.distribute(deck, c, ids, 'h', ids.length < 3));
A['dist-v'] = arrange('Space evenly', (deck, c, ids) => O.distribute(deck, c, ids, 'v', ids.length < 3));
A['flip-h'] = arrange('Flip', (deck, c, ids) => O.flipShapes(deck, c, ids, 'h'));
A['flip-v'] = arrange('Flip', (deck, c, ids) => O.flipShapes(deck, c, ids, 'v'));
A['rot-r'] = arrange('Rotate', (deck, c, ids) => O.rotateShapes(deck, c, ids, 90));
A['rot-l'] = arrange('Rotate', (deck, c, ids) => O.rotateShapes(deck, c, ids, -90));
A.group = () => {
  const { doc, deck, c } = cur();
  const tops = doc.sel.filter((id) => c.shapes.some((s) => s.id === id));
  if (tops.length < 2) return;
  if (tops.some((id) => c.shapes.find((s) => s.id === id).ph)) { toast('A placeholder cannot go into a group.'); return; }
  stopEdit();
  let id = null;
  edit('Group', () => { id = O.group(deck, c, tops); });
  if (id) select([id]);
};
A.ungroup = () => {
  const { doc, deck, c } = cur();
  const groups = doc.sel.filter((id) => { const f = findShape(c, id); return f && f.shape.kind === 'grp'; });
  if (!groups.length) return;
  stopEdit();
  let made = [];
  edit('Ungroup', () => { for (const id of groups) made = made.concat(O.ungroup(deck, c, id)); });
  select(made);
};

// ---- text ----------------------------------------------------------------------------------------
A.bold = () => F.toggleRun('b');
A.italic = () => F.toggleRun('i');
A.underline = () => F.toggleRun('u');
A.strike = () => F.toggleRun('strike');
A.sup = () => F.toggleRun('sup');
A.sub = () => F.toggleRun('sub');
A.grow = () => F.setRun({ $grow: 1 });
A.shrink = () => F.setRun({ $grow: -1 });
for (const [name, v] of [['l', 'l'], ['c', 'ctr'], ['r', 'r'], ['j', 'just']]) A[`align-text-${name}`] = () => F.setPara({ algn: v });
A.bullets = () => F.setList('bullet');
A.numbers = () => F.setList('number');
A.indent = () => F.setLevel(1);
A.outdent = () => F.setLevel(-1);
A['clear-format'] = () => F.setRun({ b: null, i: null, u: null, strike: null, base: null, sz: null, font: null, fill: null, hl: null, spc: null, cap: null }, 'Clear the formatting');

// ---- pictures ------------------------------------------------------------------------------------
const onePicture = () => { const { doc, c } = cur(); const f = doc.sel.length === 1 ? findShape(c, doc.sel[0]) : null; return f && f.shape.kind === 'pic' ? f.shape : null; };
A.crop = () => { const { doc } = cur(); const p = onePicture(); if (!p) return; stopEdit(); doc.crop = doc.crop === p.id ? null : p.id; drawOverlay(); refresh(); };
A['crop-reset'] = () => { const p = onePicture(); if (!p || !p.crop) return; F.editShapes('Remove the crop', (s) => {
  // the frame grows back to hold the whole picture
  const cr = s.crop || {}; const l = (cr.l || 0) / 1e5, t = (cr.t || 0) / 1e5, r = (cr.r || 0) / 1e5, b = (cr.b || 0) / 1e5;
  const fw = s.w / Math.max(0.0001, 1 - l - r), fh = s.h / Math.max(0.0001, 1 - t - b);
  s.x = Math.round(s.x - fw * l); s.y = Math.round(s.y - fh * t); s.w = Math.round(fw); s.h = Math.round(fh);
  delete s.crop;
}); };
A['replace-picture'] = async () => {
  const { deck } = cur();
  const p = onePicture();
  if (!p) return;
  const [file] = await pickFiles({ kind: 'image', title: 'Replace the picture' });
  if (!file) return;
  const kind = sniff(file.data);
  if (!kind || !canDraw(kind.type)) { toast('That file is not a picture Slides can show.', { error: true }); return; }
  let dim = imageSize(file.data) || await measurePicture(file.data, kind.type) || { w: 4, h: 3 };
  if (!(dim.w > 0 && dim.h > 0)) dim = { w: 4, h: 3 };
  F.editShapes('Replace the picture', (s) => {
    s.media = addMedia(deck, file.data, { name: file.name });
    delete s.crop; delete s.blip; delete s.svg;
    // the same width and middle; the height follows the new picture
    const cy = s.y + s.h / 2;
    s.h = Math.round((s.w * dim.h) / dim.w); s.y = Math.round(cy - s.h / 2);
  });
};
A['alt-text'] = () => D.altText();
A['compress-pictures'] = () => D.compressPictures();
A['picture-reset'] = () => F.editShapes('Reset the picture', (s) => { if (s.kind === 'pic') { delete s.bright; delete s.contrast; delete s.fx; delete s.line; s.geom = { prst: 'rect' }; } });
A['save-picture'] = async () => {
  const { deck } = cur();
  const p = onePicture();
  const m = p && deck.media.get(p.media);
  if (!m) return;
  const { saveFile } = await import('./platform.js');
  await saveFile({ data: m.bytes, defaultName: `${(p.name || 'Picture').replace(/[\\/:*?"<>|]/g, ' ')}.${m.ext === 'jpeg' ? 'jpg' : m.ext}`, kind: 'image', title: 'Save the picture' });
};

// ---- tables --------------------------------------------------------------------------------------
function tableEdit(label, fn) {
  const { doc, deck, c } = cur();
  const range = F.cellRange(doc);
  if (!range) return;
  const ed = editing();
  const at = ed && ed.cell ? { r0: ed.cell.r, c0: ed.cell.c, r1: ed.cell.r, c1: ed.cell.c } : range;
  stopEdit();
  let cell = null;
  edit(label, () => { const t = findShape(c, range.t.id).shape; cell = fn(t, at) || null; fitShapes(deck, c, [t.id]); O.reroute(deck, c); });
  const t = findShape(c, range.t.id);
  if (!t || !t.shape.rows.length || !t.shape.cols.length) { edit('Delete the table', () => O.deleteShapes(c, [range.t.id])); select([]); return; }
  const r = Math.min(t.shape.rows.length - 1, cell ? cell[0] : at.r0), cc = Math.min(t.shape.cols.length - 1, cell ? cell[1] : at.c0);
  select([range.t.id], { cell: { id: range.t.id, r0: r, c0: cc, r1: r, c1: cc } });
}
A['row-above'] = () => tableEdit('Add a row', (t, at) => { O.insertRow(t, at.r0, false); return [at.r0, at.c0]; });
A['row-below'] = () => tableEdit('Add a row', (t, at) => { O.insertRow(t, at.r1, true); return [at.r1 + 1, at.c0]; });
A['col-left'] = () => tableEdit('Add a column', (t, at) => { O.insertCol(t, at.c0, false); return [at.r0, at.c0]; });
A['col-right'] = () => tableEdit('Add a column', (t, at) => { O.insertCol(t, at.c1, true); return [at.r0, at.c1 + 1]; });
A['delete-row'] = () => tableEdit('Delete rows', (t, at) => { O.deleteRows(t, at.r0, at.r1); return [Math.max(0, at.r0 - (at.r0 >= t.rows.length ? 1 : 0)), at.c0]; });
A['delete-col'] = () => tableEdit('Delete columns', (t, at) => { O.deleteCols(t, at.c0, at.c1); return [at.r0, Math.max(0, at.c0 - (at.c0 >= t.cols.length ? 1 : 0))]; });
A['merge-cells'] = () => tableEdit('Join cells', (t, at) => { O.mergeCells(t, at.r0, at.c0, at.r1, at.c1); return [at.r0, at.c0]; });
A['split-cell'] = () => tableEdit('Split the cell', (t, at) => { const [r, cc] = O.originOf(t, at.r0, at.c0); O.splitCell(t, r, cc); return [r, cc]; });
/** Tab in a table: the next cell, and a new row after the last one. */
app.cellTab = (by) => {
  const { doc, c } = cur();
  const ed = editing();
  if (!ed || !ed.cell) return false;
  const t = findShape(c, ed.shapeId).shape;
  const cells = [];
  t.rows.forEach((row, r) => row.cells.forEach((cell, cc) => { if (!cell.hMerge && !cell.vMerge) cells.push([r, cc]); }));
  const i = cells.findIndex(([r, cc]) => r === ed.cell.r && cc === ed.cell.c);
  let next = cells[i + by];
  if (!next && by > 0) { const id = t.id; stopEdit(); edit('Add a row', () => { const tt = findShape(c, id).shape; O.insertRow(tt, tt.rows.length - 1, true); fitShapes(doc.deck, c, [id]); }); next = [findShape(c, id).shape.rows.length - 1, 0]; }
  if (!next) return true;
  startEdit(t.id, { cell: next, all: true });
  return true;
};

// ---- the show ------------------------------------------------------------------------------------
A['show-start'] = () => show.start({ from: 'first' });
A['show-here'] = () => show.start({ from: 'here' });
A['show-window'] = () => show.start({ from: 'here', windowed: true });
A['show-presenter'] = () => show.start({ from: 'here', presenter: true });

// ---- what an action is called in a menu, and whether it can be done now ---------------------------
export function can(name) {
  const doc = app.doc;
  if (!doc) return FREE.has(name);
  const c = containerNow(doc);
  const n = doc.sel.length;
  switch (name) {
    case 'undo': return doc.history.canUndo();
    case 'redo': return doc.history.canRedo();
    case 'cut': case 'copy': return n > 0 || where() === 'slides' || !!editing();
    case 'delete': case 'duplicate': return n > 0 || where() === 'slides';
    case 'front': case 'back': case 'forward': case 'backward': case 'flip-h': case 'flip-v': case 'rot-r': case 'rot-l': return n > 0;
    case 'group': return n > 1;
    case 'ungroup': return doc.sel.some((id) => { const f = c && findShape(c, id); return f && f.shape.kind === 'grp'; });
    case 'dist-h': case 'dist-v': return n > 0;
    case 'crop': case 'replace-picture': case 'save-picture': return !!onePicture();
    case 'hide-slide': case 'duplicate-slide': case 'layout': case 'reset-slide': case 'transition': return !inMaster() && doc.deck.order.length > 0;
    case 'delete-slide': return inMaster() || doc.deck.order.length > 0;
    case 'show-start': case 'show-here': case 'show-window': case 'show-presenter': return doc.deck.order.some((id) => !doc.deck.slides[id].hidden);
    default: return true;
  }
}
