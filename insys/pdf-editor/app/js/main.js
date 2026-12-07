// InSys PDF Editor: application state, the viewer, and everything the toolbar does.
import { applyIcons } from './icons.js';
import { h, toast, busy, dialog, formDialog, confirmBox, alertBox, showMenu, closeMenu } from './ui.js';
import { native, pickFiles, saveFile } from './platform.js';
import { pdfjsLib, openPdf, renderPage } from './pdfjs.js';
import * as ops from './pdfops.js';
import { rasterisePages } from './compress.js';
import { Overlay, selectionRects, bbox, translate, rotateWithPage, newId } from './overlay.js';
import { installFeatures } from './features.js';
import { initFonts, loadSystemFonts, onFontsChanged, fontName, fontKnown, cssFamily } from './fonts.js';
import { openFontPicker } from './fontpicker.js';
import { menuOpenFor } from './ui.js';

globalThis.pdfjsLib = pdfjsLib;
const { EventBus, PDFViewer, PDFLinkService, PDFFindController, LinkTarget } = await import('../vendor/pdfjs/pdf_viewer.mjs');

const $ = (id) => document.getElementById(id);
const container = $('viewerContainer');
const MARK_TOOLS = new Set(['highlight', 'underline', 'strikeout']);
const MAX_UNDO = 60;

// ---- settings kept between sessions ---------------------------------------------
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(`insys.pdf.${key}`); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`insys.pdf.${key}`, JSON.stringify(value)); } catch { /* storage full or unavailable */ } },
};
const DEFAULTS = {
  text: { color: '#000000', font: 'sans', size: 12, bold: false, italic: false },
  highlight: { color: '#ffe066' }, underline: { color: '#1a9c3c' }, strikeout: { color: '#d32f2f' }, note: { color: '#ffd54f' },
  ink: { color: '#1a4fd6', width: 2, opacity: 1 }, rect: { color: '#d32f2f', width: 2, fill: null, opacity: 1 },
  ellipse: { color: '#d32f2f', width: 2, fill: null, opacity: 1 }, line: { color: '#d32f2f', width: 2, opacity: 1 },
  arrow: { color: '#d32f2f', width: 2, opacity: 1 }, whiteout: { color: '#ffffff' }, redact: { color: '#000000' }, image: { opacity: 1 },
};
const toolProps = { ...structuredClone(DEFAULTS), ...store.get('toolProps', {}) };
for (const k of Object.keys(DEFAULTS)) toolProps[k] = { ...DEFAULTS[k], ...(toolProps[k] || {}) };
/** Which options each kind of object has, and the name of the field on the object. */
const PROP_FIELDS = {
  text: { color: 'color', font: 'font', size: 'size', bold: 'bold', italic: 'italic' },
  highlight: { color: 'color' }, underline: { color: 'color' }, strikeout: { color: 'color' }, note: { color: 'color' },
  ink: { color: 'stroke', width: 'width', opacity: 'opacity' }, rect: { color: 'stroke', width: 'width', fill: 'fill', opacity: 'opacity' },
  ellipse: { color: 'stroke', width: 'width', fill: 'fill', opacity: 'opacity' }, line: { color: 'stroke', width: 'width', opacity: 'opacity' },
  arrow: { color: 'stroke', width: 'width', opacity: 'opacity' }, whiteout: { color: 'fill' }, image: { opacity: 'opacity' }, redact: { color: 'fill' },
};

// ---- viewer -------------------------------------------------------------------------
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer nofollow' });
const findController = new PDFFindController({ eventBus, linkService });
const viewer = new PDFViewer({
  container, viewer: $('viewer'), eventBus, linkService, findController,
  textLayerMode: 1, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS,
  annotationEditorMode: pdfjsLib.AnnotationEditorType.DISABLE,
  imageResourcesPath: 'vendor/pdfjs/images/', removePageBorders: true, enableAutoLinking: false,
});
linkService.setViewer(viewer);

const app = {
  doc: null, tool: 'select', sel: null, selPages: new Set(), viewer, eventBus, store, toolProps,
  actions: {}, version: '1.1.0', platform: 'web',
};
window.insysApp = app;

const overlay = new Overlay({
  objs: (i) => (app.doc ? app.doc.objs[i] : null),
  pageView: (n) => viewer.getPageView(n - 1),
  tool: () => app.tool,
  setTool: (t) => setTool(t),
  props: (t) => toolProps[t] || {},
  commit: (label, fn) => commit(label, fn),
  selected: () => app.sel,
  select: (id, pageIndex) => select(id, pageIndex),
  get assets() { return app.doc ? app.doc.assets : new Map(); },
  editNote: (o, pageIndex, isNew) => app.editNote(o, pageIndex, isNew),
  author: () => store.get('author', ''),
  status: () => updateStatus(),
}, container);
app.overlay = overlay;

// ---- document state -------------------------------------------------------------------
function blankDocState() {
  return { name: '', path: null, bytes: null, savedBytes: null, password: null, security: null, pdf: null, objs: [], assets: new Map(), dirty: false, undo: [], redo: [], locked: false, loadId: 0 };
}

const snapshot = () => ({ bytes: app.doc.bytes, password: app.doc.password, security: app.doc.security, objs: structuredClone(app.doc.objs) });

function pushUndo() {
  const d = app.doc;
  d.undo.push(snapshot());
  if (d.undo.length > MAX_UNDO) d.undo.shift();
  d.redo = [];
}

/** Make an undoable change to the objects on the pages. */
function commit(_label, fn) {
  if (!app.doc) return;
  pushUndo();
  fn();
  app.doc.dirty = true;
  refresh();
}
app.commit = commit;

async function restore(snap) {
  const d = app.doc;
  const structural = snap.bytes !== d.bytes;
  d.bytes = snap.bytes; d.password = snap.password; d.security = snap.security; d.objs = snap.objs;
  d.dirty = true;
  app.sel = null;
  if (structural) await busy('Working…', () => reloadPdf());
  refresh();
}
async function undo() {
  const d = app.doc;
  if (!d || !d.undo.length) return;
  overlay.finishEdit();
  const snap = d.undo.pop();
  d.redo.push(snapshot());
  await restore(snap);
}
async function redo() {
  const d = app.doc;
  if (!d || !d.redo.length) return;
  overlay.finishEdit();
  const snap = d.redo.pop();
  d.undo.push(snapshot());
  await restore(snap);
}

/** The document's bytes including anything typed into form fields. */
async function baseBytes() {
  const d = app.doc;
  if (d.pdf && d.pdf.annotationStorage && d.pdf.annotationStorage.size > 0) {
    const filled = await d.pdf.saveDocument();
    d.bytes = new Uint8Array(filled);
    await reloadPdf({ quiet: true });
  }
  return d.bytes;
}
app.baseBytes = baseBytes;

/**
 * Make an undoable change to the PDF itself (pages, pictures, metadata).
 * `fn(bytes, password)` returns { bytes, objs? }.
 */
async function structural(busyText, fn) {
  const d = app.doc;
  if (!d) return false;
  if (d.locked) { await lockedNotice(); return false; }
  overlay.finishEdit();
  try {
    await busy(busyText, async (progress) => {
      const base = await baseBytes();
      const res = await fn(base, d.password, progress);
      if (!res) return;
      pushUndo();
      d.bytes = res.bytes;
      d.password = null;
      if (res.objs) d.objs = res.objs;
      d.dirty = true;
      app.sel = null;
      await reloadPdf();
    });
    refresh();
    return true;
  } catch (err) {
    console.error(err);
    toast(friendly(err), { error: true });
    return false;
  }
}
app.structural = structural;

const friendly = (err) => {
  const msg = String((err && err.message) || err);
  if (/encrypt/i.test(msg)) return 'This PDF is protected in a way this app cannot change.';
  return msg.length > 300 ? `${msg.slice(0, 300)}…` : msg;
};
app.friendly = friendly;

const lockedNotice = () => alertBox('This PDF is locked by its author', 'The author of this PDF has not allowed changes to it. You can read, search and print it here, but changes cannot be saved.');

// ---- opening ----------------------------------------------------------------------------
function askPassword(name) {
  return async (wrong) => {
    const v = await formDialog({
      title: 'Password needed',
      fields: [{ type: 'info', text: wrong ? 'That password was not right. Try again.' : `"${name}" is protected. Enter its password to open it.` }, { name: 'password', label: 'Password', type: 'password' }],
      okLabel: 'Open',
    });
    return v ? v.password : null;
  };
}

async function confirmDiscard() {
  if (!app.doc || !app.doc.dirty) return true;
  const v = await dialog({
    title: 'Save your changes?', content: h('p', {}, `"${app.doc.name}" has changes that have not been saved.`),
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: "Don't save", value: 'discard' }, { label: 'Save', value: 'save', primary: true }],
  });
  if (v === 'save') return save();
  return v === 'discard';
}

async function openFile(file) {
  if (!file) return false;
  if (file.error) { toast(`Could not open "${file.name}": ${file.error}`, { error: true }); return false; }
  if (!(await confirmDiscard())) return false;
  const bytes = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
  if (ops.imageKind(bytes) !== 'pdf' && !/%PDF-/.test(new TextDecoder('latin1').decode(bytes.subarray(0, 1024)))) {
    toast(`"${file.name}" is not a PDF file.`, { error: true });
    return false;
  }
  try {
    await busy('Opening…', async () => {
      const { pdf, password } = await openPdf(bytes, { askPassword: askPassword(file.name) });
      await closeDoc();
      const d = blankDocState();
      Object.assign(d, { name: file.name, path: file.path || null, bytes, savedBytes: bytes, password: password || null, pdf });
      // A file opened with a password stays protected with it unless the user removes it.
      if (password) d.security = { userPassword: password };
      d.objs = Array.from({ length: pdf.numPages }, () => []);
      const perms = await pdf.getPermissions();
      d.locked = !!perms && ![...perms].includes(pdfjsLib.PermissionFlag.MODIFY_CONTENTS);
      app.doc = d;
      app.selPages = new Set();
      document.body.classList.add('has-doc');
      showDocument(pdf, { first: true });
    });
  } catch (err) {
    if (err && (err.name === 'PasswordException' || /destroy|password/i.test(String(err.message)))) return false;
    console.error(err);
    toast(`"${file.name}" could not be opened. The file may be damaged.`, { error: true });
    return false;
  }
  refresh();
  afterOpen(app.doc);
  return true;
}
app.openFile = openFile;

async function afterOpen(d) {
  const notes = [];
  if (d.locked) notes.push('The author of this PDF has not allowed changes. You can read and print it, but changes cannot be saved.');
  try {
    const meta = await d.pdf.getMetadata();
    if (meta && meta.info && meta.info.IsSignaturesPresent) notes.push('This PDF has been digitally signed. Saving changes here will make that signature invalid.');
  } catch { /* no document information */ }
  if (app.doc !== d) return;
  setNotice(notes.join(' '));
  if (!d.locked) importComments(d).catch((err) => console.warn('comment import skipped', err));
}

function setNotice(text) {
  $('notice').hidden = !text;
  $('notice').textContent = text || '';
}
app.setNotice = setNotice;

async function closeDoc() {
  overlay.finishEdit();
  overlay.cancelPending();
  const d = app.doc;
  app.doc = null;
  app.sel = null;
  if (d && d.pdf) { viewer.setDocument(null); linkService.setDocument(null); findController.setDocument(null); await d.pdf.loadingTask.destroy().catch(() => {}); }
  for (const a of (d ? d.assets.values() : [])) if (a.url.startsWith('blob:')) URL.revokeObjectURL(a.url);
  document.body.classList.remove('has-doc');
  setNotice('');
}

let pendingView = null;
function showDocument(pdf, { first = false } = {}) {
  if (!first) {
    pendingView = { page: viewer.currentPageNumber, scale: viewer.currentScaleValue, top: container.scrollTop, left: container.scrollLeft };
  } else pendingView = { page: 1, scale: store.get('zoom', 'auto') };
  viewer.setDocument(pdf);
  linkService.setDocument(pdf, null);
  findController.setDocument(pdf);
  buildThumbs();
  buildOutline();
}

/** Go to a page, also when the viewer is still loading a changed document. */
function goToPage(n) {
  if (pendingView) pendingView = { ...pendingView, page: n, top: null, left: null };
  else if (n >= 1 && n <= viewer.pagesCount) viewer.currentPageNumber = n;
}

/** Load app.doc.bytes into the viewer again after they changed. */
async function reloadPdf({ quiet = false } = {}) {
  const d = app.doc;
  const old = d.pdf;
  const { pdf } = await openPdf(d.bytes, { password: d.password });
  d.pdf = pdf;
  d.loadId++;
  // Keep one list of objects per page.
  while (d.objs.length < pdf.numPages) d.objs.push([]);
  d.objs.length = pdf.numPages;
  app.selPages = new Set([...app.selPages].filter((i) => i < pdf.numPages));
  showDocument(pdf);
  if (old) old.loadingTask.destroy().catch(() => {});
  if (!quiet) refresh();
}
app.reloadPdf = reloadPdf;

eventBus.on('pagesinit', () => {
  const v = pendingView || { page: 1, scale: 'auto' };
  pendingView = null;
  viewer.currentScaleValue = v.scale || 'auto';
  viewer.currentPageNumber = Math.min(v.page || 1, viewer.pagesCount);
  if (v.top != null) requestAnimationFrame(() => { container.scrollTop = v.top; container.scrollLeft = v.left; });
  updateNav();
});
eventBus.on('pagerendered', (e) => { overlay.render(e.pageNumber); overlay.refreshEditor(); });
eventBus.on('pagerender', (e) => { if (viewer.getPageView(e.pageNumber - 1)) overlay.render(e.pageNumber); });
eventBus.on('pagechanging', () => { updateNav(); markCurrentThumb(); updateStatus(); });
eventBus.on('scalechanging', () => { updateNav(); requestAnimationFrame(() => { overlay.renderAll(); overlay.refreshEditor(); }); });

// ---- taking over existing comments so they can be edited ----------------------------------
const toHex = (c) => (c && c.length >= 3 ? `#${[c[0], c[1], c[2]].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}` : null);
const parsePdfDate = (s) => {
  const m = /^D:(\d{4})(\d\d)?(\d\d)?(\d\d)?(\d\d)?(\d\d)?/.exec(s || '');
  if (!m) return new Date().toISOString();
  const dte = new Date(Date.UTC(+m[1], +(m[2] || 1) - 1, +(m[3] || 1), +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
  return Number.isNaN(dte.getTime()) ? new Date().toISOString() : dte.toISOString();
};
const TYPE_OF = { Highlight: 'highlight', Underline: 'underline', StrikeOut: 'strikeout', Text: 'note' };

async function importComments(d) {
  const { pdf, bytes } = d;
  const ids = {}, found = {};
  let count = 0;
  for (let n = 1; n <= pdf.numPages; n++) {
    if (app.doc !== d || d.bytes !== bytes) return;
    const page = await pdf.getPage(n);
    const annots = await page.getAnnotations({ intent: 'display' });
    const vp = page.getViewport({ scale: 1 });
    for (const a of annots) {
      const type = TYPE_OF[a.subtype];
      if (!type || a.inReplyTo || !a.id || !/^\d+R\d*$/.test(a.id)) continue;
      const common = { id: newId(), type, note: (a.contentsObj && a.contentsObj.str) || '', author: (a.titleObj && a.titleObj.str) || '', date: parsePdfDate(a.modificationDate || a.creationDate) };
      let o;
      if (type === 'note') {
        const [x, y] = vp.convertToViewportPoint(a.rect[0], a.rect[3]);
        const [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[1]);
        o = { ...common, x: Math.min(x, x2), y: Math.min(y, y2), color: toHex(a.color) || '#ffd54f' };
      } else {
        const q = a.quadPoints && a.quadPoints.length >= 8 ? a.quadPoints : [a.rect[0], a.rect[3], a.rect[2], a.rect[3], a.rect[0], a.rect[1], a.rect[2], a.rect[1]];
        const rects = [];
        for (let i = 0; i + 7 < q.length; i += 8) {
          const pts = [0, 2, 4, 6].map((k) => vp.convertToViewportPoint(q[i + k], q[i + k + 1]));
          const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
          rects.push({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
        }
        if (!rects.length) continue;
        o = { ...common, rects, color: toHex(a.color) || DEFAULTS[type].color, quote: '' };
      }
      (ids[n - 1] ||= []).push(a.id);
      (found[n - 1] ||= []).push(o);
      count++;
    }
    if (n % 20 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  if (!count || app.doc !== d || d.bytes !== bytes) return;
  const stripped = await ops.stripAnnots(bytes, d.password, ids);
  const check = await openPdf(stripped, {});
  const ok = check.pdf.numPages === pdf.numPages;
  await check.pdf.loadingTask.destroy();
  if (!ok || app.doc !== d || d.bytes !== bytes) return;
  d.bytes = stripped;
  d.password = null;
  for (const [i, list] of Object.entries(found)) d.objs[Number(i)].push(...list);
  await reloadPdf();
}

// ---- producing the finished PDF -------------------------------------------------------------
/** The document as it should be saved: edits drawn in, comments written, redactions made, password applied. */
async function buildOutput({ security = app.doc.security, progress = () => {} } = {}) {
  const d = app.doc;
  const base = await baseBytes();
  const hasObjs = d.objs.some((l) => l.length);
  const samePassword = (security ? security.userPassword || '' : '') === (d.password || '') && !(security && security.ownerPassword);
  if (!hasObjs && samePassword) return base;
  const doc = await ops.load(base, d.password);
  await ops.applyObjects(doc, d.objs, d.assets);
  const redactPages = d.objs.map((l, i) => (l.some((o) => o.type === 'redact') ? i : -1)).filter((i) => i >= 0);
  if (!redactPages.length) return ops.save(doc, { security });
  // Redacted pages are replaced by pictures of themselves, so nothing under the black boxes survives.
  const drawn = await ops.save(doc);
  const flat = await rasterisePages(drawn, null, redactPages, { dpi: 200, quality: 0.9, onProgress: progress });
  if (!security) return flat;
  return ops.save(await ops.load(flat), { security });
}
app.buildOutput = buildOutput;

const stem = () => (app.doc ? app.doc.name.replace(/\.pdf$/i, '') : 'document');
app.stem = stem;

async function writeOut(path) {
  const d = app.doc;
  overlay.finishEdit();
  if (d.locked) { await lockedNotice(); return false; }
  try {
    let result = null;
    const hadRedact = d.objs.some((l) => l.some((o) => o.type === 'redact'));
    await busy('Saving…', async (progress) => {
      const out = !d.dirty && path === d.path && d.savedBytes ? d.savedBytes : await buildOutput({ progress });
      result = await saveFile({ data: out, path, defaultName: d.path || `${stem()}${d.path ? '' : ''}.pdf`, kind: 'pdf', recent: true });
      if (result) d.savedBytes = out;
    });
    if (!result) return false;
    if (result.path) d.path = result.path;
    d.name = result.name || d.name;
    d.dirty = false;
    refresh();
    toast(hadRedact ? 'Saved. Redacted pages were turned into pictures so the hidden content is gone from the file.' : 'Saved.',
      native && result.path ? { action: { label: 'Show in folder', fn: () => native.showInFolder(result.path) } } : {});
    return true;
  } catch (err) {
    console.error(err);
    toast(`Could not save: ${friendly(err)}`, { error: true });
    return false;
  }
}
const save = () => (app.doc ? writeOut(native ? app.doc.path : null) : false);
const saveAs = () => (app.doc ? writeOut(null) : false);

// ---- tools, selection and the options strip ------------------------------------------------------
function setTool(tool) {
  overlay.finishEdit();
  overlay.cancelPending();
  app.tool = tool;
  document.body.dataset.tool = tool;
  for (const b of document.querySelectorAll('#toolbar .tool[data-tool]')) b.classList.toggle('active', b.dataset.tool === tool);
  container.classList.toggle('hand', tool === 'hand');
  if (tool !== 'select') app.sel = null;
  hideSelBar();
  updateProps();
  updateStatus();
  overlay.renderAll();
  if (tool === 'redact' && !app.redactHintShown && (app.redactHintShown = true)) toast('Drag over what you want removed. When you save, each redacted page is turned into a picture so the hidden content cannot be recovered.', { ms: 7000 });
  if (MARK_TOOLS.has(tool) && selectionRects(overlay)) applyMarkup(tool);
}
app.setTool = setTool;

function select(id, pageIndex) {
  app.sel = id ? { id, pageIndex } : null;
  updateProps();
  overlay.renderAll();
}
app.select = select;
const selectedObj = () => overlay.find(app.sel);

function updateProps() {
  const o = selectedObj();
  const type = o ? o.type : app.tool;
  const fields = PROP_FIELDS[type] || {};
  const vals = o ? Object.fromEntries(Object.entries(fields).map(([p, f]) => [p, o[f]])) : (toolProps[type] || {});
  for (const el of document.querySelectorAll('#props .prop')) {
    const p = el.dataset.prop;
    el.hidden = p === 'delete' ? !o : p === 'swatches' ? !(type === 'redact' || type === 'whiteout') : !(p in fields);
  }
  if ('color' in fields) $('propColor').value = vals.color || '#000000';
  for (const b of $('propSwatches').children) b.classList.toggle('on', 'color' in fields && b.dataset.color === String(vals.color || '').toLowerCase());
  if ('fill' in fields) { $('propFillOn').checked = !!vals.fill; $('propFill').value = vals.fill || '#ffffff'; }
  if ('width' in fields) setSelect($('propWidth'), vals.width ?? 2);
  if ('font' in fields) {
    const id = fontKnown(vals.font || 'sans') ? (vals.font || 'sans') : 'sans';
    $('propFont').dataset.font = id;
    $('propFontName').textContent = fontName(id);
    $('propFontName').style.fontFamily = cssFamily(id);
  }
  if ('size' in fields) setSelect($('propSize'), Math.round(vals.size ?? 12));
  if ('bold' in fields) $('propBold').classList.toggle('on', !!vals.bold);
  if ('italic' in fields) $('propItalic').classList.toggle('on', !!vals.italic);
  if ('opacity' in fields) setSelect($('propOpacity'), vals.opacity ?? 1);
}
function setSelect(sel, value) {
  const v = String(value);
  if (![...sel.options].some((o) => o.value === v)) sel.add(new Option(sel.id === 'propOpacity' ? `${Math.round(value * 100)}%` : v, v));
  sel.value = v;
}

function changeProp(prop, value) {
  const o = selectedObj();
  const type = o ? o.type : app.tool;
  const field = (PROP_FIELDS[type] || {})[prop];
  if (!field) return;
  if (toolProps[type]) { toolProps[type][prop] = value; store.set('toolProps', toolProps); }
  if (o) commit('Change', () => { o[field] = value; });
  if (overlay.editor) { // the text being typed follows the options too
    const e = overlay.editor.obj;
    if (e.type === 'text' && field in { color: 1, font: 1, size: 1, bold: 1, italic: 1 }) { e[field] = value; overlay.editor.fit(); }
  }
  updateProps();
}

function wireProps() {
  // Quick colours for covering things up: black, white, grey, and two that stand out.
  for (const [value, name] of [['#000000', 'Black'], ['#ffffff', 'White'], ['#7a7a7a', 'Grey'], ['#d32f2f', 'Red'], ['#1a4fd6', 'Blue']]) {
    $('propSwatches').append(h('button', { class: 'swatch', title: name, 'aria-label': name, dataset: { color: value }, style: `background:${value}`, onclick: () => changeProp('color', value) }));
  }
  $('propColor').addEventListener('change', (e) => changeProp('color', e.target.value));
  $('propFill').addEventListener('change', (e) => { $('propFillOn').checked = true; changeProp('fill', e.target.value); });
  $('propFillOn').addEventListener('change', (e) => changeProp('fill', e.target.checked ? $('propFill').value : null));
  $('propWidth').addEventListener('change', (e) => changeProp('width', Number(e.target.value)));
  // The font button opens the font list; choosing there changes the text being typed or the selected text.
  $('propFont').addEventListener('pointerdown', (e) => e.preventDefault());
  $('propFont').addEventListener('click', () => {
    if (menuOpenFor($('propFont'))) { closeMenu(); return; }
    openFontPicker($('propFont'), $('propFont').dataset.font || 'sans', (id) => changeProp('font', id));
  });
  $('propSize').addEventListener('change', (e) => changeProp('size', Number(e.target.value)));
  $('propOpacity').addEventListener('change', (e) => changeProp('opacity', Number(e.target.value)));
  // Keep the text being typed focused while its options are changed.
  for (const id of ['propBold', 'propItalic']) $(id).addEventListener('pointerdown', (e) => e.preventDefault());
  $('propBold').addEventListener('click', () => changeProp('bold', !$('propBold').classList.contains('on')));
  $('propItalic').addEventListener('click', () => changeProp('italic', !$('propItalic').classList.contains('on')));
}

function deleteSelected() {
  const o = selectedObj();
  if (!o) return;
  const list = app.doc.objs[app.sel.pageIndex];
  commit('Delete', () => list.splice(list.indexOf(o), 1));
  select(null);
}

let clipboard = null;
function copySelected() { const o = selectedObj(); if (o) clipboard = structuredClone(o); return !!o; }
function pasteObject() {
  if (!clipboard || !app.doc) return false;
  const pageIndex = viewer.currentPageNumber - 1;
  const o = structuredClone(clipboard);
  o.id = newId();
  translate(o, 12, 12);
  clipboard = structuredClone(o);
  commit('Paste', () => app.doc.objs[pageIndex].push(o));
  setTool('select');
  select(o.id, pageIndex);
  return true;
}

// ---- comments -------------------------------------------------------------------------------------
function applyMarkup(type) {
  const rects = selectionRects(overlay);
  if (!rects) return false;
  if (app.doc.locked) { lockedNotice(); return false; }
  const quote = String(getSelection()).replace(/\s+/g, ' ').trim().slice(0, 500);
  const p = toolProps[type];
  commit(`Add ${type}`, () => {
    for (const [pageNumber, list] of rects) {
      app.doc.objs[pageNumber - 1].push({ id: newId(), type, rects: list, color: p.color, note: '', quote, author: store.get('author', ''), date: new Date().toISOString() });
    }
  });
  getSelection().removeAllRanges();
  hideSelBar();
  return true;
}
app.applyMarkup = applyMarkup;

app.editNote = async (o, pageIndex, isNew) => {
  const v = await formDialog({
    title: o.type === 'note' ? (isNew ? 'Add a note' : 'Edit note') : 'Comment on this text',
    fields: [
      ...(o.quote ? [{ type: 'info', text: `“${o.quote.slice(0, 200)}”` }] : []),
      { name: 'note', label: 'Comment', type: 'textarea', value: o.note || '' },
      { name: 'author', label: 'Your name (saved with the comment)', type: 'text', value: o.author || store.get('author', '') },
    ],
    okLabel: isNew ? 'Add' : 'Save',
  });
  if (!v) return;
  if (v.author) store.set('author', v.author);
  if (isNew) {
    const n = { ...o, note: v.note, author: v.author };
    commit('Add note', () => app.doc.objs[pageIndex].push(n));
    setTool('select');
    select(n.id, pageIndex);
  } else {
    const live = overlay.find({ id: o.id, pageIndex });
    if (live) commit('Edit comment', () => { live.note = v.note; live.author = v.author; live.date = new Date().toISOString(); });
  }
};

function showSelBar(x, y) {
  const bar = $('selbar');
  bar.hidden = false;
  bar.style.left = `${Math.max(6, Math.min(innerWidth - bar.offsetWidth - 6, x - bar.offsetWidth / 2))}px`;
  bar.style.top = `${Math.max(6, y - bar.offsetHeight - 10)}px`;
}
function hideSelBar() { $('selbar').hidden = true; }

container.addEventListener('mouseup', (e) => {
  if (!app.doc || e.button !== 0) return;
  setTimeout(() => {
    const has = !!selectionRects(overlay);
    if (MARK_TOOLS.has(app.tool)) { if (has) applyMarkup(app.tool); return; }
    if (app.tool === 'select' && has) {
      const r = getSelection().getRangeAt(0).getBoundingClientRect();
      showSelBar(e.clientX, Math.min(e.clientY, r.top + 4));
    } else hideSelBar();
  }, 0);
});
document.addEventListener('selectionchange', () => { const s = getSelection(); if (!s || s.isCollapsed) hideSelBar(); });
$('selbar').addEventListener('pointerdown', (e) => e.preventDefault());
$('selbar').addEventListener('click', (e) => {
  const mark = e.target.dataset.mark;
  if (!mark) return;
  if (mark === 'copy') { navigator.clipboard.writeText(String(getSelection())).catch(() => document.execCommand('copy')); hideSelBar(); } else applyMarkup(mark);
});

// ---- changing text that is already on the page ----------------------------------------------------
const textCache = new WeakMap();
async function editTextAt(e) {
  const pageDiv = e.target.closest('.page');
  if (!pageDiv || app.doc.locked) return;
  const pageNumber = Number(pageDiv.dataset.pageNumber);
  const layer = overlay.layerFor(pageNumber);
  const pt = overlay.point(layer, e);
  const page = await app.doc.pdf.getPage(pageNumber);
  if (!textCache.has(page)) textCache.set(page, await page.getTextContent());
  const tc = textCache.get(page);
  const vp = page.getViewport({ scale: 1 });
  let best = null;
  for (const item of tc.items) {
    if (!item.str || !item.str.trim()) continue;
    const m = pdfjsLib.Util.transform(vp.transform, item.transform);
    if (Math.abs(m[1]) > 0.01 * Math.abs(m[0]) || m[0] <= 0) continue; // only text that reads left to right on screen
    const size = Math.hypot(m[2], m[3]);
    const style = tc.styles[item.fontName] || {};
    const asc = style.ascent ?? 0.9, desc = Math.abs(style.descent ?? 0.2);
    const w = item.width * (Math.hypot(m[0], m[1]) / Math.hypot(item.transform[0], item.transform[1]) || 1);
    const box = { x: m[4], y: m[5] - asc * size, w, h: (asc + desc) * size };
    if (pt.x >= box.x - 1 && pt.x <= box.x + box.w + 1 && pt.y >= box.y - 1 && pt.y <= box.y + box.h + 1) {
      if (!best || box.h < best.box.h) best = { item, box, size, baseline: m[5], style };
    }
  }
  if (!best) return;
  const fam = String(best.style.fontFamily || '');
  const font = /mono/i.test(fam) ? 'mono' : /sans/i.test(fam) ? 'sans' : /serif/i.test(fam) ? 'serif' : 'sans';
  let bold = false, italic = false;
  try { const f = page.commonObjs.get(best.item.fontName); const nm = String((f && f.name) || ''); bold = /bold|black|heavy|semibold/i.test(nm); italic = /italic|oblique/i.test(nm); } catch { /* font details not available */ }
  const colors = sampleColors(pageNumber, best.box);
  const size = Math.round(best.size * 100) / 100;
  const obj = {
    id: newId(), type: 'text', text: best.item.str, x: best.box.x, y: best.baseline - ops.baselineOf({ font }) * size,
    size, font, bold, italic, color: colors.fg,
    cover: { x: best.box.x - 1, y: best.box.y - 1, w: best.box.w + 2, h: best.box.h + 2, color: colors.bg },
  };
  overlay.startEdit(pageNumber, obj, true, best.item.str);
}

/** Read the paper colour and the ink colour of a small area from the rendered page. */
function sampleColors(pageNumber, box) {
  const fallback = { bg: '#ffffff', fg: '#000000' };
  try {
    const view = viewer.getPageView(pageNumber - 1);
    const canvas = view.canvas || view.div.querySelector('canvas');
    if (!canvas) return fallback;
    const k = canvas.width / (view.viewport.width / view.viewport.scale);
    const x = Math.max(0, Math.floor((box.x - 1) * k)), y = Math.max(0, Math.floor((box.y - 1) * k));
    const w = Math.min(canvas.width - x, Math.ceil((box.w + 2) * k)), hgt = Math.min(canvas.height - y, Math.ceil((box.h + 2) * k));
    if (w < 2 || hgt < 2) return fallback;
    const data = canvas.getContext('2d').getImageData(x, y, w, hgt).data;
    const counts = new Map();
    const step = Math.max(1, Math.floor((w * hgt) / 4000));
    for (let i = 0; i < w * hgt; i += step) {
      const key = ((data[i * 4] >> 3) << 10) | ((data[i * 4 + 1] >> 3) << 5) | (data[i * 4 + 2] >> 3);
      const c = counts.get(key) || { n: 0, r: 0, g: 0, b: 0 };
      c.n++; c.r += data[i * 4]; c.g += data[i * 4 + 1]; c.b += data[i * 4 + 2];
      counts.set(key, c);
    }
    const avg = (c) => [c.r / c.n, c.g / c.n, c.b / c.n];
    const sorted = [...counts.values()].sort((a, b) => b.n - a.n);
    const bg = avg(sorted[0]);
    let fg = null, far = 60;
    for (const c of sorted) { const v = avg(c); const dist = Math.hypot(v[0] - bg[0], v[1] - bg[1], v[2] - bg[2]); if (dist > far) { far = dist; fg = v; } }
    return { bg: toHex(bg), fg: fg ? toHex(fg) : (bg[0] + bg[1] + bg[2] > 380 ? '#000000' : '#ffffff') };
  } catch { return fallback; }
}

container.addEventListener('click', (e) => {
  if (!app.doc || app.tool !== 'edittext' || e.target.closest('.textEditor')) return;
  editTextAt(e).catch((err) => console.error(err));
});

container.addEventListener('mousedown', (e) => {
  // Creating things must not move keyboard focus to the scroll area (it would end text entry at once).
  if (!app.doc || e.button !== 0 || e.target.closest('.textEditor')) return;
  if (!['select', 'hand', 'edittext', 'highlight', 'underline', 'strikeout'].includes(app.tool) || overlay.pending) e.preventDefault();
});

// ---- hand tool ------------------------------------------------------------------------------------
let pan = null;
container.addEventListener('pointerdown', (e) => {
  if (app.tool !== 'hand' || e.button !== 0) return;
  pan = { x: e.clientX, y: e.clientY, left: container.scrollLeft, top: container.scrollTop };
  container.classList.add('grabbing');
  e.preventDefault();
});
window.addEventListener('pointermove', (e) => { if (pan) { container.scrollLeft = pan.left - (e.clientX - pan.x); container.scrollTop = pan.top - (e.clientY - pan.y); } });
window.addEventListener('pointerup', () => { pan = null; container.classList.remove('grabbing'); });

// ---- navigation and zoom --------------------------------------------------------------------------
function updateNav() {
  if (!app.doc) return;
  if (document.activeElement !== $('pageNumber')) $('pageNumber').value = viewer.currentPageNumber;
  $('pageCount').textContent = `/ ${viewer.pagesCount}`;
  const sel = $('zoomSelect');
  const value = String(viewer.currentScaleValue);
  if ([...sel.options].some((o) => o.value === value && o.value !== 'custom')) sel.value = value;
  else { const c = sel.querySelector('[value=custom]'); c.hidden = false; c.textContent = `${Math.round(viewer.currentScale * 100)}%`; sel.value = 'custom'; }
}
$('pageNumber').addEventListener('change', (e) => {
  const n = parseInt(e.target.value, 10);
  if (n >= 1 && n <= viewer.pagesCount) viewer.currentPageNumber = n;
  e.target.value = viewer.currentPageNumber;
  e.target.blur();
});
$('zoomSelect').addEventListener('change', (e) => { if (e.target.value !== 'custom') setZoom(e.target.value); });
function setZoom(value) {
  viewer.currentScaleValue = value;
  store.set('zoom', ['auto', 'page-width', 'page-fit'].includes(String(value)) ? value : 'auto');
}
const zoomBy = (f) => { viewer.currentScale = Math.max(0.1, Math.min(8, Math.round(viewer.currentScale * f * 100) / 100)); };
container.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey) || !app.doc) return;
  e.preventDefault();
  zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
}, { passive: false });

// ---- find -----------------------------------------------------------------------------------------
function doFind(type = '', previous = false) {
  eventBus.dispatch('find', { source: app, type, query: $('findInput').value, caseSensitive: $('findCase').checked, entireWord: $('findWord').checked, highlightAll: true, findPrevious: previous, matchDiacritics: false });
}
function openFind() { $('findbar').hidden = false; $('findInput').focus(); $('findInput').select(); if ($('findInput').value) doFind(); }
function closeFind() { $('findbar').hidden = true; eventBus.dispatch('findbarclose', { source: app }); $('findCount').textContent = ''; }
$('findInput').addEventListener('input', () => doFind());
$('findInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doFind('again', e.shiftKey); } else if (e.key === 'Escape') closeFind(); e.stopPropagation(); });
$('findCase').addEventListener('change', () => doFind());
$('findWord').addEventListener('change', () => doFind());
eventBus.on('updatefindmatchescount', (e) => { const m = e.matchesCount; $('findCount').textContent = m.total ? `${m.current} of ${m.total}` : ''; });
eventBus.on('updatefindcontrolstate', (e) => {
  const m = e.matchesCount || {};
  $('findCount').textContent = e.state === 1 ? 'Not found' : e.state === 3 ? 'Searching…' : m.total ? `${m.current} of ${m.total}` : '';
});

// ---- sidebar: page thumbnails ----------------------------------------------------------------------
const THUMB_W = 132;
let thumbObserver = null;
function buildThumbs() {
  const box = $('thumbs');
  const d = app.doc;
  if (thumbObserver) thumbObserver.disconnect();
  box.replaceChildren();
  if (!d) return;
  const loadId = d.loadId;
  thumbObserver = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting || en.target.dataset.done) continue;
      en.target.dataset.done = '1';
      renderThumb(en.target, d, loadId);
    }
  }, { root: box, rootMargin: '300px' });
  for (let i = 0; i < d.pdf.numPages; i++) {
    const el = h('div', { class: 'thumb', draggable: true, dataset: { index: String(i) }, title: `Page ${i + 1}` },
      h('div', { class: 'ph', style: { width: `${THUMB_W}px`, height: `${Math.round(THUMB_W * 1.33)}px` } }), h('div', { class: 'n' }, String(i + 1)));
    box.append(el);
    thumbObserver.observe(el);
  }
  markCurrentThumb();
}
async function renderThumb(el, d, loadId) {
  try {
    const n = Number(el.dataset.index) + 1;
    const page = await d.pdf.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const canvas = await renderPage(d.pdf, n, (THUMB_W / vp.width) * Math.min(2, devicePixelRatio || 1), { forms: false });
    if (app.doc !== d || d.loadId !== loadId) return;
    canvas.style.width = `${THUMB_W}px`;
    canvas.style.height = `${Math.round((THUMB_W * vp.height) / vp.width)}px`;
    el.querySelector('.ph, canvas').replaceWith(canvas);
  } catch { /* the document changed while drawing */ }
}
function markCurrentThumb() {
  const cur = viewer.currentPageNumber - 1;
  for (const el of $('thumbs').children) {
    const i = Number(el.dataset.index);
    el.classList.toggle('current', i === cur);
    el.classList.toggle('selected', app.selPages.has(i));
  }
  const curEl = $('thumbs').children[cur];
  if (curEl && !$('sidebar').hidden && !$('pane-thumbs').hidden) curEl.scrollIntoView({ block: 'nearest' });
}
/** The pages a page command applies to: the selected thumbnails, or the page in view. */
const targetPages = () => (app.selPages.size ? [...app.selPages].sort((a, b) => a - b) : [viewer.currentPageNumber - 1]);
app.targetPages = targetPages;

let lastThumb = 0;
$('thumbs').addEventListener('click', (e) => {
  const el = e.target.closest('.thumb');
  if (!el) return;
  const i = Number(el.dataset.index);
  if (e.shiftKey) { app.selPages = new Set(); for (let k = Math.min(lastThumb, i); k <= Math.max(lastThumb, i); k++) app.selPages.add(k); }
  else if (e.metaKey || e.ctrlKey) { if (app.selPages.has(i)) app.selPages.delete(i); else app.selPages.add(i); lastThumb = i; }
  else { app.selPages = new Set([i]); lastThumb = i; viewer.currentPageNumber = i + 1; }
  markCurrentThumb();
});
$('thumbs').addEventListener('contextmenu', (e) => {
  const el = e.target.closest('.thumb');
  if (!el) return;
  e.preventDefault();
  const i = Number(el.dataset.index);
  if (!app.selPages.has(i)) { app.selPages = new Set([i]); lastThumb = i; markCurrentThumb(); }
  showMenu({ x: e.clientX, y: e.clientY }, pageMenuItems());
});
let dragPages = null;
$('thumbs').addEventListener('dragstart', (e) => {
  const el = e.target.closest('.thumb');
  if (!el) return;
  const i = Number(el.dataset.index);
  if (!app.selPages.has(i)) { app.selPages = new Set([i]); markCurrentThumb(); }
  dragPages = [...app.selPages].sort((a, b) => a - b);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', 'pages');
  for (const t of $('thumbs').children) t.classList.toggle('dragging', app.selPages.has(Number(t.dataset.index)));
});
const clearDrop = () => { for (const t of $('thumbs').children) t.classList.remove('drop-before', 'drop-after', 'dragging'); };
$('thumbs').addEventListener('dragover', (e) => {
  if (!dragPages) return;
  const el = e.target.closest('.thumb');
  e.preventDefault();
  for (const t of $('thumbs').children) t.classList.remove('drop-before', 'drop-after');
  if (!el) return;
  const r = el.getBoundingClientRect();
  el.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
});
$('thumbs').addEventListener('dragend', () => { dragPages = null; clearDrop(); });
$('thumbs').addEventListener('drop', (e) => {
  if (!dragPages) return;
  e.preventDefault();
  e.stopPropagation();
  const el = e.target.closest('.thumb');
  const moving = dragPages;
  dragPages = null;
  let at = app.doc.pdf.numPages;
  if (el) { const r = el.getBoundingClientRect(); at = Number(el.dataset.index) + (e.clientY < r.top + r.height / 2 ? 0 : 1); }
  clearDrop();
  movePages(moving, at);
});

// ---- page operations -------------------------------------------------------------------------------
async function movePages(moving, at) {
  const n = app.doc.pdf.numPages;
  const rest = [];
  let insertAt = 0;
  for (let i = 0; i < n; i++) { if (i === at) insertAt = rest.length; if (!moving.includes(i)) rest.push(i); }
  if (at >= n) insertAt = rest.length;
  const order = [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)];
  if (order.every((v, i) => v === i)) return;
  const objs = app.doc.objs;
  const ok = await structural('Moving pages…', async (bytes, pw) => ({ bytes: await ops.reorderPages(bytes, pw, order), objs: order.map((i) => objs[i]) }));
  if (ok) { app.selPages = new Set(moving.map((_, k) => insertAt + k)); goToPage(insertAt + 1); markCurrentThumb(); }
}
app.movePages = movePages;

async function rotatePages(delta) {
  if (!app.doc) return;
  const indices = targetPages();
  const d = app.doc;
  await structural('Rotating…', async (bytes, pw) => {
    const objs = structuredClone(d.objs);
    for (const i of indices) {
      const page = await d.pdf.getPage(i + 1);
      let vp = page.getViewport({ scale: 1 });
      let W = vp.width, H = vp.height;
      for (let k = 0; k < ((delta / 90) % 4 + 4) % 4; k++) { for (const o of objs[i]) rotateWithPage(o, W, H); [W, H] = [H, W]; }
    }
    return { bytes: await ops.rotatePages(bytes, pw, indices, delta), objs };
  });
}

async function deletePages() {
  if (!app.doc) return;
  const indices = targetPages();
  const n = app.doc.pdf.numPages;
  if (indices.length >= n) { toast('A document needs at least one page.', { error: true }); return; }
  const label = indices.length === 1 ? `page ${indices[0] + 1}` : `${indices.length} pages`;
  if (!(await confirmBox('Delete pages', `Delete ${label}? You can undo this until you close the document.`, 'Delete'))) return;
  const order = [];
  for (let i = 0; i < n; i++) if (!indices.includes(i)) order.push(i);
  const objs = app.doc.objs;
  const ok = await structural('Deleting pages…', async (bytes, pw) => ({ bytes: await ops.reorderPages(bytes, pw, order), objs: order.map((i) => objs[i]) }));
  if (ok) { app.selPages = new Set(); markCurrentThumb(); }
}

async function insertAt(at, make, text) {
  const objs = app.doc.objs;
  let added = 0;
  const ok = await structural(text, async (bytes, pw) => {
    const res = await make(bytes, pw);
    added = res.added;
    return { bytes: res.bytes, objs: [...objs.slice(0, at), ...Array.from({ length: added }, () => []), ...objs.slice(at)] };
  });
  if (ok && added) {
    app.selPages = new Set(Array.from({ length: added }, (_, k) => at + k));
    goToPage(at + 1);
    markCurrentThumb();
    toast(added === 1 ? 'Added 1 page.' : `Added ${added} pages.`);
  }
}
app.insertAt = insertAt;

async function insertFromFiles() {
  if (!app.doc) return;
  if (app.doc.locked) { lockedNotice(); return; }
  const files = await pickFiles({ kind: 'pdfOrImage', multi: true, title: 'Insert pages from files' });
  if (!files.length) return;
  const at = Math.max(...targetPages()) + 1;
  await insertAt(at, (bytes, pw) => ops.insertSources(bytes, pw, at, files), 'Adding pages…');
}

async function insertBlank() {
  if (!app.doc) return;
  const i = Math.max(...targetPages());
  const page = await app.doc.pdf.getPage(i + 1);
  const vp = page.getViewport({ scale: 1 });
  await insertAt(i + 1, async (bytes, pw) => ({ bytes: await ops.insertBlank(bytes, pw, i + 1, [vp.width, vp.height]), added: 1 }), 'Adding a page…');
}

const pageMenuItems = () => {
  const count = targetPages().length;
  const which = count > 1 ? `${count} pages` : 'page';
  return [
    { label: `Rotate ${which} left`, fn: () => rotatePages(-90) },
    { label: `Rotate ${which} right`, fn: () => rotatePages(90) },
    { label: `Delete ${which}`, fn: deletePages },
    '-',
    { label: 'Insert pages from a file…', fn: insertFromFiles },
    { label: 'Insert a blank page', fn: insertBlank },
    { label: `Extract ${which} to a new PDF…`, fn: () => app.actions['extract-pages']() },
    { label: 'Split the document…', fn: () => app.actions.split() },
    '-',
    { label: 'Select all pages', fn: () => { app.selPages = new Set(Array.from({ length: app.doc.pdf.numPages }, (_, i) => i)); if ($('sidebar').hidden) toggleSidebar(true); markCurrentThumb(); } },
  ];
};

// ---- sidebar: bookmarks and comments ----------------------------------------------------------------
async function buildOutline() {
  const box = $('outline');
  box.replaceChildren();
  const d = app.doc;
  if (!d) return;
  let outline = null;
  try { outline = await d.pdf.getOutline(); } catch { /* none */ }
  if (app.doc !== d) return;
  if (!outline || !outline.length) { box.append(h('div', { class: 'empty' }, 'This document has no bookmarks.')); return; }
  const build = (items, depth) => items.map((it) => h('div', {},
    h('a', { class: 'ol-item', title: it.title, onclick: () => { if (it.dest) linkService.goToDestination(it.dest); else if (it.url && /^https?:/i.test(it.url)) window.open(it.url, '_blank', 'noopener'); } }, it.title || '(untitled)'),
    it.items && it.items.length && depth < 12 ? h('div', { class: 'ol-children' }, build(it.items, depth + 1)) : null));
  box.append(...build(outline, 0));
}

function buildComments() {
  const box = $('comments');
  box.replaceChildren();
  const d = app.doc;
  if (!d) return;
  const items = [];
  d.objs.forEach((list, pageIndex) => { for (const o of list) if (ops.isComment(o.type)) items.push({ o, pageIndex }); });
  if (!items.length) { box.append(h('div', { class: 'empty' }, 'No comments yet. Select some text and choose Highlight, or use the Note tool.')); return; }
  const names = { highlight: 'Highlight', underline: 'Underline', strikeout: 'Strikethrough', note: 'Note' };
  for (const { o, pageIndex } of items) {
    box.append(h('div', { class: 'cm', dataset: { id: o.id }, onclick: () => goToObject(o, pageIndex) },
      h('div', { class: 'meta' }, h('span', { class: 'dot', style: { background: o.color } }), `${names[o.type]} · page ${pageIndex + 1}`, o.author ? ` · ${o.author}` : ''),
      o.quote ? h('div', { class: 'quote' }, `“${o.quote}”`) : null,
      o.note ? h('div', { class: 'body' }, o.note) : null,
      h('div', { class: 'acts' },
        h('button', { onclick: (e) => { e.stopPropagation(); app.editNote(o, pageIndex, false); } }, o.note ? 'Edit' : 'Add comment'),
        h('button', { onclick: (e) => { e.stopPropagation(); commit('Delete comment', () => d.objs[pageIndex].splice(d.objs[pageIndex].indexOf(o), 1)); if (app.sel && app.sel.id === o.id) select(null); } }, 'Delete'))));
  }
}
function goToObject(o, pageIndex) {
  const b = bbox(o);
  const view = viewer.getPageView(pageIndex);
  const [x, y] = view.viewport.convertToPdfPoint(b.x * view.viewport.scale, Math.max(0, b.y - 60) * view.viewport.scale);
  viewer.scrollPageIntoView({ pageNumber: pageIndex + 1, destArray: [null, { name: 'XYZ' }, x, y, null] });
  setTool('select');
  select(o.id, pageIndex);
}

function toggleSidebar(show) {
  const sb = $('sidebar');
  sb.hidden = show == null ? !sb.hidden : !show;
  store.set('sidebar', !sb.hidden);
  if (!sb.hidden) markCurrentThumb();
}
for (const tab of document.querySelectorAll('#sidebar .tab')) {
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll('#sidebar .tab')) t.classList.toggle('active', t === tab);
    for (const p of document.querySelectorAll('#sidebar .tabpane')) p.hidden = p.id !== `pane-${tab.dataset.tab}`;
  });
}

// ---- keeping the window in step with the state --------------------------------------------------------
function refresh() {
  const d = app.doc;
  $('btnUndo').disabled = !d || !d.undo.length;
  $('btnRedo').disabled = !d || !d.redo.length;
  document.title = d ? `${d.name}${d.dirty ? ' •' : ''} - InSys PDF Editor` : 'InSys PDF Editor';
  if (native) native.setState({ title: d ? d.name : '', dirty: !!(d && d.dirty), path: d ? d.path : null, hasDoc: !!d });
  if (app.sel && !selectedObj()) app.sel = null;
  updateProps();
  overlay.renderAll();
  buildComments();
  if (d) updateNav();
  updateStatus();
}
app.refresh = refresh;

const TOOL_HINTS = {
  select: 'Select text to highlight or copy it. Click something you added to move or change it; click it twice to edit it.',
  hand: 'Drag the page to move around.',
  highlight: 'Drag across text to highlight it.', underline: 'Drag across text to underline it.', strikeout: 'Drag across text to strike it through.',
  note: 'Click where the note should go.', text: 'Click where you want to type.', edittext: 'Click a line of text on the page to change it.',
  ink: 'Draw with the mouse held down.', rect: 'Drag to draw a box. Hold Shift for a square.', ellipse: 'Drag to draw an ellipse. Hold Shift for a circle.',
  line: 'Drag to draw a line. Hold Shift to keep it straight.', arrow: 'Drag from the tail to the tip of the arrow.',
  whiteout: 'Drag over what you want to cover.', redact: 'Drag over what you want removed for good. It is removed from the file when you save.',
};
const fileSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function updateStatus() {
  const d = app.doc;
  $('statusHint').textContent = d ? (overlay.pending ? (overlay.pending.kind === 'image' ? 'Click on the page to place it. Press Esc to cancel.' : 'Drag a box on the page. Press Esc to cancel.') : TOOL_HINTS[app.tool] || '') : 'Open a PDF to begin';
  $('statusDoc').textContent = d ? [fileSize(d.bytes.length), d.security ? 'Password protected' : '', d.locked ? 'Read only' : '', d.dirty ? 'Not saved' : ''].filter(Boolean).join(' · ') : '';
  $('statusPage').textContent = d ? `Page ${viewer.currentPageNumber} of ${viewer.pagesCount || d.pdf.numPages}` : '';
}
app.updateStatus = updateStatus;

function applyTheme(theme) {
  if (theme) store.set('theme', theme);
  const t = store.get('theme', 'system');
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());

// ---- actions --------------------------------------------------------------------------------------------
async function openDialog() {
  const files = await pickFiles({ kind: 'pdf', primary: true, title: 'Open a PDF' });
  if (!files.length) return;
  if (native && app.doc && files[0].path) { native.openInNewWindow(files[0].path); return; }
  await openFile(files[0]);
}

Object.assign(app.actions, {
  open: openDialog,
  save, 'save-as': saveAs,
  'save-and-close': async () => { if (await save()) native.closeNow(); },
  undo: () => { if (isTyping()) document.execCommand('undo'); else undo(); },
  redo: () => { if (isTyping()) document.execCommand('redo'); else redo(); },
  'prev-page': () => { viewer.previousPage(); },
  'next-page': () => { viewer.nextPage(); },
  'zoom-in': () => zoomBy(1.2), 'zoom-out': () => zoomBy(1 / 1.2),
  'zoom-actual': () => setZoom('1'), 'zoom-width': () => setZoom('page-width'), 'zoom-page': () => setZoom('page-fit'),
  find: openFind, 'find-next': () => doFind('again', false), 'find-prev': () => doFind('again', true), 'find-close': closeFind,
  'toggle-sidebar': () => toggleSidebar(),
  'theme-system': () => applyTheme('system'), 'theme-light': () => applyTheme('light'), 'theme-dark': () => applyTheme('dark'),
  'rotate-left': () => rotatePages(-90), 'rotate-right': () => rotatePages(90),
  'delete-pages': deletePages, 'insert-file': insertFromFiles, 'insert-blank': insertBlank,
  'delete-selected': deleteSelected,
});
const DOC_FREE = new Set(['open', 'images-to-pdf', 'about', 'theme-system', 'theme-light', 'theme-dark', 'toggle-sidebar']);
async function run(action) {
  const fn = app.actions[action];
  if (!fn) return;
  if (!app.doc && !DOC_FREE.has(action)) return;
  if (document.querySelector('#dialogs .backdrop') || !$('busy').hidden) return;
  try { await fn(); } catch (err) { console.error(err); toast(friendly(err), { error: true }); }
}
app.run = run;

const isTyping = () => { const a = document.activeElement; return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable); };

document.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action], button[data-tool], button[data-menu]');
  if (!btn || btn.disabled) return;
  if (btn.dataset.action) run(btn.dataset.action);
  else if (btn.dataset.tool) { if (app.doc) setTool(btn.dataset.tool); }
  else if (btn.dataset.menu) showMenu(btn, menus[btn.dataset.menu]());
});

const menus = {
  pagesMenu: pageMenuItems,
  toolsMenu: () => [
    { label: 'Compress…', fn: () => run('compress') },
    { label: app.doc && app.doc.security ? 'Change or remove password…' : 'Protect with a password…', fn: () => run('protect') },
    { label: 'Sign with a certificate…', fn: () => run('sign-cert') },
    '-',
    { label: 'Watermark…', fn: () => run('watermark') },
    { label: 'Page numbers…', fn: () => run('page-numbers') },
    { label: 'Flatten form fields', fn: () => run('flatten-forms') },
    '-',
    { label: 'Export pages as images…', fn: () => run('export-images') },
    { label: 'Export text…', fn: () => run('export-text') },
    { label: 'Document properties…', fn: () => run('properties') },
  ],
  moreMenu: () => [
    ...(app.doc ? [{ label: 'Save as…', fn: () => run('save-as') }, '-'] : []),
    { label: 'Create a PDF from images…', fn: () => run('images-to-pdf') },
    '-',
    { heading: 'Theme' },
    { label: 'Match this computer', fn: () => applyTheme('system') },
    { label: 'Light', fn: () => applyTheme('light') },
    { label: 'Dark', fn: () => applyTheme('dark') },
    '-',
    { label: 'About InSys PDF Editor', fn: () => run('about') },
  ],
};

document.addEventListener('keydown', (e) => {
  if (document.querySelector('#dialogs .backdrop')) return;
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  if (mod && !native) { // in the desktop app the menu bar owns these shortcuts
    const map = { o: 'open', s: e.shiftKey ? 'save-as' : 'save', p: 'print', f: 'find', z: e.shiftKey ? 'redo' : 'undo', y: 'redo', '=': 'zoom-in', '+': 'zoom-in', '-': 'zoom-out', 0: 'zoom-actual' };
    if (map[key]) {
      if ((key === 'z' || key === 'y') && isTyping()) return;
      e.preventDefault(); run(map[key]); return;
    }
  }
  if (isTyping() || !app.doc) return;
  if (mod && key === 'c' && copySelected()) { e.preventDefault(); return; }
  if (mod && key === 'v' && pasteObject()) { e.preventDefault(); return; }
  if (mod && key === 'd' && copySelected()) { e.preventDefault(); pasteObject(); return; }
  if (mod && key === 'a' && document.activeElement === $('thumbs')) { e.preventDefault(); app.selPages = new Set(Array.from({ length: app.doc.pdf.numPages }, (_, i) => i)); markCurrentThumb(); return; }
  if (mod || e.altKey) return;
  if (e.key === 'Escape') {
    if (overlay.cancelPending()) return;
    if (app.sel) select(null); else if (app.tool !== 'select') setTool('select'); else if (!$('findbar').hidden) closeFind();
    return;
  }
  const o = selectedObj();
  if (o && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); deleteSelected(); return; }
  if (o && e.key.startsWith('Arrow')) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const dxy = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    commit('Nudge', () => translate(o, dxy[0], dxy[1]));
    return;
  }
  if (!o && (e.key === 'Delete') && document.activeElement === $('thumbs')) { deletePages(); return; }
  const tools = { v: 'select', h: 'hand', t: 'text' };
  if (tools[key]) { setTool(tools[key]); return; }
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { if (e.key === 'ArrowLeft') viewer.previousPage(); } else if (e.key === 'ArrowRight') viewer.nextPage();
  else if (e.key === 'Home') viewer.currentPageNumber = 1;
  else if (e.key === 'End') viewer.currentPageNumber = viewer.pagesCount;
});

// ---- drag and drop ---------------------------------------------------------------------------------------
let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; document.body.classList.add('dragover'); } });
window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragover'); } });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragover');
  const file = e.dataTransfer.files[0];
  if (!file) return;
  const data = new Uint8Array(await file.arrayBuffer());
  const kind = ops.imageKind(data);
  if (kind === 'png' || kind === 'jpg') { if (app.doc) app.addImageBytes(data); else toast('Open a PDF first, then drop a picture onto it.'); return; }
  await openFile({ name: file.name, path: null, data });
});
window.addEventListener('beforeunload', (e) => { if (!native && app.doc && app.doc.dirty) { e.preventDefault(); e.returnValue = ''; } });

// ---- start ---------------------------------------------------------------------------------------------------
installFeatures(app, { overlay, viewer, structural, buildOutput, commit, stem, lockedNotice, openFile, setTool, refresh });
applyIcons();
wireProps();
// Fonts arrive after the window is up (the included ones are files, the computer's own come from a query):
// draw text again and refresh the options whenever one does.
onFontsChanged(() => {
  if (!fontKnown(toolProps.text.font)) toolProps.text.font = 'sans';
  overlay.renderAll();
  overlay.refreshEditor();
  updateProps();
});
initFonts();
loadSystemFonts();
app.setFont = (id) => changeProp('font', id);
applyTheme();
setTool('select');
if (store.get('sidebar', true)) $('sidebar').hidden = false;
refresh();

if (native) {
  native.onMenu((action) => run(action));
  native.onOpenFile((file) => openFile(file));
  const info = await native.ready();
  app.version = info.version;
  app.platform = info.platform;
  document.body.dataset.platform = info.platform;
  if (info.file) await openFile(info.file);
}
document.body.dataset.ready = '1';
