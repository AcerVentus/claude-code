// Document lifecycle and every operation that changes the PDF.
import {
  store, on, emit, setDocument, commitBytes, commitObjects, commitSecurity, markSaved, isDirty, atSavedState, currentEntry, setFormsDirty,
  setSelection, setTool, addAsset, status,
} from './store.js';
import { app } from './app.js';
import { openForViewing, isPasswordError, destroyPdf } from './pdfjs.js';
import * as platform from './platform.js';
import { runBusy, confirmDialog, alertDialog, promptDialog, friendlyError } from './ui.js';
import { loadDoc, saveDoc, PdfError } from '../pdf/lib.js';
import { inspectEncryption, decryptPdf, encryptPdf, FULL_PERMISSIONS } from '../pdf/security.js';
import { importEditable, bakeObjects, removeAnnotations } from '../pdf/bake.js';
import * as P from '../pdf/pages.js';
import * as T from '../pdf/tools.js';
import { compressPdf, PRESETS } from '../pdf/compress.js';
import { verifySignatures, signPdf } from '../pdf/sign.js';
import { editBookmarks, addBookmark, renameBookmark, deleteBookmark, outlineShape } from '../pdf/outline.js';
import { newId } from '../model.js';
import { renderAll, layoutText, finishTextEditing, closeComment } from './overlay.js';
import { rasterizeText, renderPageToCanvas, canvasToBytes, releaseCanvas, recodeImage, prepareImage } from './render.js';

export const editable = () => !!store.doc && !store.doc.readOnly;
export const baseName = (name) => String(name || 'document').replace(/\.pdf$/i, '');
const pdfName = (name) => (/\.pdf$/i.test(name) ? name : `${name}.pdf`);

/** True while the document is byte-for-byte what is on disk. */
export const pristine = () => !!store.doc && !!store.doc.original && atSavedState();

/* ---------- viewer synchronisation ---------- */

let reloadToken = 0;
let pending = null; // a pdf.js document already opened for the bytes about to be shown
let formsPdf = null; // the pdf.js document that holds typed form values not yet in the bytes

function reloadViewer(keepView) {
  const token = ++reloadToken;
  const d = store.doc;
  if (!d) {
    app.viewer.close();
    app.linkService.pdfDocument = null;
    app.ready = Promise.resolve();
    emit('viewer');
    return;
  }
  const position = keepView ? app.viewer.capturePosition() : null;
  const pre = pending && pending.bytes === d.bytes ? pending.pdf : null;
  pending = null;
  app.ready = (async () => {
    try {
      const pdf = pre || await openForViewing(d.bytes);
      if (token !== reloadToken) { destroyPdf(pdf); return; }
      pdf.annotationStorage.onSetModified = () => { if (app.viewer.pdf === pdf && !d.readOnly) { formsPdf = pdf; setFormsDirty(true); } };
      app.linkService.pdfDocument = pdf;
      const ok = await app.viewer.load(pdf, { position });
      if (!ok || token !== reloadToken) return;
      renderAll();
      emit('viewer');
    } catch (e) {
      console.error(e);
      if (token === reloadToken) status(`The document could not be displayed: ${friendlyError(e)}`, 'error', 0);
    }
  })();
}

export function initDocumentSync() {
  on('doc', () => reloadViewer(false));
  on('bytes', (d) => reloadViewer(d?.keepView !== false));
}

/* ---------- opening ---------- */

const looksLikePdf = (bytes) => {
  const head = String.fromCharCode(...bytes.subarray(0, Math.min(1024, bytes.length)));
  return head.includes('%PDF-');
};

const randomPassword = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(36).padStart(2, '0')).join('');

const hasBytes = (bytes, text) => {
  const needle = new TextEncoder().encode(text);
  outer: for (let i = bytes.indexOf(needle[0]); i !== -1 && i <= bytes.length - needle.length; i = bytes.indexOf(needle[0], i + 1)) {
    for (let k = 1; k < needle.length; k++) if (bytes[i + k] !== needle[k]) continue outer;
    return true;
  }
  return false;
};

async function tryOpen(name, bytes, password) {
  let editError = null;
  try {
    const info = await inspectEncryption(bytes);
    let plain = bytes; let security = null; const notices = [];
    if (info.encrypted) {
      const r = await decryptPdf(bytes, password);
      plain = r.bytes;
      if (password) {
        const permissions = { ...(r.permissions || FULL_PERMISSIONS) };
        let text = 'This document is password-protected. It stays protected with the same password when you save it (change this under Tools ▸ Protect).';
        if (r.role === 'user') {
          // The separate permissions password is not known. The restrictions are kept under a random one.
          security = { userPassword: password, ownerPassword: randomPassword(), permissions };
        } else if (r.role === 'owner' && r.userPassword) {
          security = { userPassword: r.userPassword, ownerPassword: password, permissions };
          text = 'This document is password-protected. It stays protected with the same passwords when you save it (change this under Tools ▸ Protect).';
        } else {
          security = { userPassword: password, ownerPassword: password, permissions };
          if (r.role === 'owner') text = 'You opened this document with its permissions password. The separate password for opening it cannot be read from the file, so the document will open with the password you entered once you save it. Set the passwords under Tools ▸ Protect.';
        }
        notices.push({ id: 'protected', text });
      } else {
        notices.push({ id: 'restricted', text: 'The author restricted what may be done with this document. Those restrictions are not kept in copies you save here unless you set them again under Tools ▸ Protect.' });
      }
    }
    const imported = await importEditable(plain);
    const pdf = await openForViewing(imported.bytes);
    if (imported.pageObjects.length !== pdf.numPages) { destroyPdf(pdf); throw new PdfError('The page structure of this file is inconsistent.', 'parse'); }
    return { bytes: imported.bytes, pages: imported.pageObjects, security, notices, pdf, wasEncrypted: info.encrypted };
  } catch (e) {
    if (e?.code === 'password') return { needPassword: true };
    editError = e;
  }
  // The editing engine could not read the file; the display engine is more forgiving.
  try {
    const pdf = await openForViewing(bytes, password || undefined);
    return {
      bytes, pages: Array.from({ length: pdf.numPages }, () => []), security: null, pdf, readOnly: true, wasEncrypted: true,
      notices: [{ id: 'readonly', text: `This document is open for viewing only: it could not be prepared for editing (${friendlyError(editError)}) You can still search, print and export it.` }],
    };
  } catch (e) {
    if (isPasswordError(e)) return { needPassword: true };
    throw new PdfError(`“${name}” could not be opened. The file may be damaged or is not a PDF.\n\n${friendlyError(e)}`, 'parse');
  }
}

async function refreshSignatures() {
  const d = store.doc;
  app.signatures = [];
  if (d && d.original && hasBytes(d.original, '/ByteRange')) {
    try { app.signatures = await verifySignatures(d.original); } catch (e) { console.warn('Signature check failed', e); }
  }
  if (store.doc === d) emit('signatures');
}

/** Open a file ({ name, bytes, source }) after offering to save the current document. */
export async function openDocument(file) {
  if (app.busy) return false;
  finishTextEditing();
  if (!(await confirmDiscard())) return false;
  if (!file.bytes?.length || !looksLikePdf(file.bytes)) {
    await alertDialog('Cannot open file', `“${file.name}” is not a PDF document.`, { kind: 'error' });
    return false;
  }
  let password = '';
  let work = null;
  for (let attempt = 0; ; attempt++) {
    work = await runBusy(`Opening ${file.name}…`, () => tryOpen(file.name, file.bytes, password));
    if (!work) return false;
    if (!work.needPassword) break;
    const pw = await promptDialog(attempt ? 'Incorrect password' : 'Password required', {
      label: `Enter the password to open “${file.name}”.`, type: 'password', ok: 'Open', validate: (v) => (v ? null : 'Enter the password.'),
    });
    if (pw === null) return false;
    password = pw;
  }
  closeComment();
  setTool('select');
  pending = { bytes: work.bytes, pdf: work.pdf };
  setDocument({
    name: file.name, source: file.source || null, bytes: work.bytes, pages: work.pages, security: work.security,
    readOnly: !!work.readOnly, original: file.bytes, wasEncrypted: !!work.wasEncrypted, notices: work.notices,
  });
  await app.ready;
  await refreshSignatures();
  return true;
}

export async function openWithPicker() {
  if (app.busy) return false;
  const files = await platform.openFiles('pdf');
  return files.length ? openDocument(files[0]) : false;
}

/** Replace the current document with a newly created one (not yet saved anywhere). */
async function openNew(name, bytes) {
  if (!(await confirmDiscard())) return false;
  const imported = await runBusy('Creating document…', () => importEditable(bytes));
  if (!imported) return false;
  closeComment();
  setTool('select');
  setDocument({ name, source: null, bytes: imported.bytes, pages: imported.pageObjects, security: null, readOnly: false, original: null, wasEncrypted: false, notices: [] }, { saved: false });
  await app.ready;
  await refreshSignatures();
  return true;
}

export async function newBlankDocument(size = 'letter') {
  const bytes = await runBusy('Creating document…', () => P.newBlankPdf(size));
  return bytes ? openNew('Untitled.pdf', bytes) : false;
}

export async function newFromImages(files, options) {
  const bytes = await runBusy('Creating PDF from images…', async () => {
    const images = [];
    for (const f of files) images.push(await prepareImage(f.bytes, guessMime(f.name)));
    return P.insertImages(null, 0, images, options);
  });
  return bytes ? openNew(`${baseName(files[0].name.replace(/\.[^.]+$/, ''))}.pdf`, bytes) : false;
}

export async function newFromMerge(files) {
  const bytes = await runBusy('Combining files…', async () => {
    const list = [];
    for (const f of files) list.push({ name: baseName(f.name), bytes: await plainBytes(f) });
    return P.mergePdfs(list);
  });
  return bytes ? openNew('Combined.pdf', bytes) : false;
}

/** Bytes of another PDF ready to be inserted: decrypted if it opens without a password. */
async function plainBytes(file) {
  if (!looksLikePdf(file.bytes)) throw new PdfError(`“${file.name}” is not a PDF document.`, 'parse');
  const info = await inspectEncryption(file.bytes);
  if (!info.encrypted) return file.bytes;
  try { return (await decryptPdf(file.bytes, '')).bytes; } catch (e) {
    if (e?.code === 'password') throw new PdfError(`“${file.name}” is password-protected. Open it, remove the protection (Tools ▸ Protect), save it and try again.`, 'encrypted');
    throw e;
  }
}

export const guessMime = (name) => {
  const ext = String(name).split('.').pop().toLowerCase();
  return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' }[ext] || '';
};

export async function closeDocument() {
  if (!store.doc || app.busy) return false;
  finishTextEditing();
  if (!(await confirmDiscard())) return false;
  closeComment();
  setTool('select');
  setDocument(null);
  app.signatures = [];
  emit('signatures');
  return true;
}

/** Offer to save unsaved changes. Resolves false when the user cancels. */
export async function confirmDiscard() {
  if (!isDirty()) return true;
  const answer = await confirmDialog('Unsaved changes', `Do you want to save the changes to “${store.doc.name}”?`, { ok: 'Save', no: "Don't save" });
  if (answer === null) return false;
  if (answer === false) return true;
  return save();
}

/* ---------- producing output ---------- */

/** Bring typed form values into the document bytes (they live in the viewer until then). */
export async function flushForms() {
  const d = store.doc;
  if (!d || !store.formsDirty || d.readOnly) return false;
  // The viewer may still be switching to the current bytes (after undo, for instance).
  for (let ready = null; ready !== app.ready;) { ready = app.ready; await ready; }
  const pdf = app.viewer.pdf;
  if (store.doc !== d || !store.formsDirty) return false;
  if (!pdf || pdf !== formsPdf) { setFormsDirty(false); return false; } // typed into pages that are no longer shown
  if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.annotationLayer')) document.activeElement.blur();
  const data = await pdf.saveDocument();
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  await loadDoc(bytes); // make sure the editing engine accepts the result before adopting it
  commitBytes('Fill in form', bytes);
  return true;
}

/** Flush pending form input as its own undoable step (used before undo/redo). */
export const flushFormsNow = () => runBusy('Updating…', async () => { await flushForms(); await app.ready; return true; });

/** Base document plus every editable object written into it (no encryption). */
async function bakedBytes(pageLists = null) {
  const d = store.doc;
  const lists = pageLists || d.pages;
  if (!lists.some((l) => l.length)) return d.bytes;
  const doc = await loadDoc(d.bytes);
  const rasters = new Map();
  for (const list of lists) for (const o of list) if (o.type === 'text' && !layoutText(o).encodable) rasters.set(o.id, await rasterizeText(o));
  await bakeObjects(doc, lists, { assets: store.assets, rasters });
  return saveDoc(doc);
}

async function protectedBytes(bytes) {
  const s = store.doc.security;
  return s ? encryptPdf(bytes, s) : bytes;
}

const redactionPages = () => store.doc.pages.map((l, i) => (l.some((o) => o.type === 'redact') ? i : -1)).filter((i) => i >= 0);

/**
 * Before producing output: marks that were not applied yet do not remove
 * anything. Resolves false when the user cancels. `keep` words the choice to go on.
 */
async function settleRedactions(consequence, { apply = 'Apply redactions', keep = 'Continue without redacting' } = {}) {
  const d = store.doc;
  if (!d || d.readOnly || !redactionPages().length) return true;
  finishTextEditing();
  const n = d.pages.flat().filter((o) => o.type === 'redact').length;
  const answer = await confirmDialog('Redaction marks have not been applied',
    `This document has ${n} redaction mark${n === 1 ? '' : 's'} that ${n === 1 ? 'has' : 'have'} not been applied. ${consequence}\n\nApply the redactions now? This permanently removes the marked content.`,
    { ok: apply, no: keep });
  if (answer === null) return false;
  if (answer) return applyRedactions({ confirm: false });
  return true;
}

export async function save({ as = false } = {}) {
  const d = store.doc;
  if (!d || app.busy) return false;
  finishTextEditing();
  closeComment();
  if (d.readOnly) as = true;
  const inPlace = !as && platform.canSaveInPlace(d.source);
  if (inPlace && !isDirty()) { status('There are no changes to save.'); return true; }
  if (!(await settleRedactions('The content underneath is still in the file. The marks are saved with the document, so you can also apply them later.', { apply: 'Apply and save', keep: 'Save with marks only' }))) return false;
  if (app.signatures.length && !pristine()) {
    const ok = await confirmDialog('Document is digitally signed',
      'Saving your changes rewrites the file, so the existing digital signature(s) will no longer be valid.\n\nSave anyway?', { ok: 'Save anyway', danger: true });
    if (!ok) return false;
  }
  let entry = null; // the state the bytes below are made from; later edits stay unsaved
  const out = await runBusy('Saving…', async () => {
    await flushForms();
    entry = currentEntry();
    if (d.readOnly || pristine()) return d.original;
    return protectedBytes(await bakedBytes());
  });
  if (!out) return false;
  let target;
  try {
    if (inPlace) { await platform.save(d.source, out); target = { name: d.name, source: d.source }; } else {
      target = await platform.saveAs(pdfName(d.name), out, 'pdf');
      if (!target) return false;
    }
  } catch (e) {
    await alertDialog('The file could not be saved', `${friendlyError(e)}\n\nIf the file is open in another program, close it there or use Save As.`, { kind: 'error' });
    return false;
  }
  if (store.doc !== d) return true;
  d.original = out;
  d.wasEncrypted = !!entry.security;
  d.notices = (d.notices || []).filter((n) => n.id !== 'restricted');
  await app.ready;
  markSaved(target.source ?? null, target.name, entry);
  await refreshSignatures();
  status(target.downloaded ? `Downloaded ${target.name}` : `Saved ${target.name}`, 'ok');
  return true;
}

/* ---------- generic byte operation ---------- */

/**
 * Run `fn(bytes, progress)` on the current document bytes and record the
 * result as one undoable step. fn returns { bytes, pages?, message?, security? } or null to do nothing.
 */
export async function byteOp(label, fn) {
  if (!editable() || app.busy) return false;
  finishTextEditing();
  closeComment();
  const d = store.doc;
  const done = await runBusy(`${label}…`, async (progress) => {
    await flushForms();
    const result = await fn(d.bytes, progress);
    if (!result || store.doc !== d) return false;
    setSelection(null);
    commitBytes(label, result.bytes, result.pages || null, 'security' in result ? { security: result.security } : {});
    await app.ready;
    if (result.message) status(result.message, 'ok', 8000);
    return true;
  });
  return !!done;
}

const cloneList = (list) => list.map((o) => ({ ...structuredClone(o), id: newId() }));

/* ---------- pages ---------- */

export const rotatePages = (indices, delta) => byteOp(delta > 0 ? 'Rotate clockwise' : 'Rotate counter-clockwise', async (b) => ({ bytes: await P.rotatePages(b, indices, delta) }));

export async function deletePages(indices) {
  const d = store.doc;
  if (!editable()) return false;
  const gone = new Set(indices);
  if (gone.size >= d.pages.length) { await alertDialog('Cannot delete', 'A document needs at least one page.'); return false; }
  return byteOp(gone.size === 1 ? 'Delete page' : `Delete ${gone.size} pages`, async (b) => ({ bytes: await P.deletePages(b, [...gone]), pages: store.doc.pages.filter((_, i) => !gone.has(i)) }));
}

export const duplicatePages = (indices) => {
  const set = new Set(indices);
  return byteOp(set.size === 1 ? 'Duplicate page' : 'Duplicate pages', async (b) => ({
    bytes: await P.duplicatePages(b, [...set]),
    pages: store.doc.pages.flatMap((l, i) => (set.has(i) ? [l, cloneList(l)] : [l])),
  }));
};

/** Move the pages in `indices` so they sit before page `before` (0…pageCount). */
export function movePages(indices, before) {
  const n = store.doc.pages.length;
  const moving = [...new Set(indices)].sort((a, b) => a - b);
  const set = new Set(moving);
  const order = [];
  for (let i = 0; i <= n; i++) {
    if (i === before) order.push(...moving);
    if (i < n && !set.has(i)) order.push(i);
  }
  if (order.every((v, i) => v === i)) return Promise.resolve(false);
  return byteOp(moving.length === 1 ? 'Move page' : 'Move pages', async (b) => ({ bytes: await P.rearrangePages(b, order), pages: order.map((i) => store.doc.pages[i]) }));
}

const withInserted = (at, count) => { const pages = store.doc.pages.slice(); pages.splice(at, 0, ...Array.from({ length: count }, () => [])); return pages; };

export const insertBlankPage = (at, size = null, like = null) => byteOp('Insert blank page', async (b) => ({ bytes: await P.insertBlankPage(b, at, size, { like }), pages: withInserted(at, 1) }));

export const insertPdfFiles = (at, files) => byteOp('Insert pages', async (b) => {
  let bytes = b; let total = 0;
  for (const f of files) {
    const other = await plainBytes(f);
    const count = (await loadDoc(other)).getPageCount();
    bytes = await P.insertPdf(bytes, at + total, other, { bookmarkTitle: files.length > 1 ? baseName(f.name) : null });
    total += count;
  }
  return { bytes, pages: withInserted(at, total), message: `Inserted ${total} page${total === 1 ? '' : 's'}.` };
});

export const insertImagePages = (at, files, options) => byteOp('Insert images as pages', async (b) => {
  const images = [];
  for (const f of files) images.push(await prepareImage(f.bytes, guessMime(f.name)));
  return { bytes: await P.insertImages(b, at, images, options), pages: withInserted(at, images.length) };
});

export const cropPages = (indices, margins) => byteOp('Crop pages', async (b) => ({ bytes: await P.cropPages(b, indices, margins) }));
export const uncropPages = (indices) => byteOp('Remove cropping', async (b) => ({ bytes: await P.uncropPages(b, indices) }));

/** Save the given pages as a new file (the open document is not changed). */
export async function extractPages(indices) {
  if (!store.doc || app.busy) return false;
  if (!(await settleRedactions('The marked content will still be in the extracted pages.'))) return false;
  const d = store.doc;
  const out = await runBusy('Extracting pages…', async () => {
    await flushForms();
    return protectedBytes(await P.extractPages(await bakedBytes(), indices));
  });
  if (!out) return false;
  const label = indices.length === 1 ? `page ${indices[0] + 1}` : `${indices.length} pages`;
  const target = await saveExtra(`${baseName(d.name)} - ${label}.pdf`, out, 'pdf');
  if (target) status(`Saved ${label} as ${target.name}`, 'ok');
  return !!target;
}

/** Split into several files. groups: arrays of page indices. */
export async function splitDocument(groups) {
  if (!store.doc || app.busy) return false;
  if (!(await settleRedactions('The marked content will still be in the split files.'))) return false;
  const d = store.doc;
  const files = await runBusy('Splitting…', async (progress) => {
    await flushForms();
    const parts = await P.splitPdf(await bakedBytes(), groups);
    const width = String(parts.length).length;
    const out = [];
    for (let i = 0; i < parts.length; i++) {
      progress(i, parts.length);
      out.push({ name: `${baseName(d.name)} - part ${String(i + 1).padStart(width, '0')}.pdf`, bytes: await protectedBytes(parts[i]) });
    }
    return out;
  });
  if (!files) return false;
  const r = await saveManyGuarded(files, `${baseName(d.name)} - split.zip`);
  if (r) status(`Saved ${r.count} files to ${r.where}`, 'ok', 8000);
  return !!r;
}

async function saveExtra(name, bytes, kind) {
  try { return await platform.saveAs(name, bytes, kind); } catch (e) {
    await alertDialog('The file could not be saved', friendlyError(e), { kind: 'error' });
    return null;
  }
}
async function saveManyGuarded(files, zipName) {
  try { return await platform.saveMany(files, zipName); } catch (e) {
    await alertDialog('The files could not be saved', friendlyError(e), { kind: 'error' });
    return null;
  }
}

/* ---------- document tools ---------- */

export const addWatermark = (opts) => byteOp('Add watermark', async (b) => ({ bytes: await T.addWatermark(b, opts) }));
export const addHeaderFooter = (opts) => byteOp('Add header and footer', async (b) => ({ bytes: await T.addHeaderFooter(b, { ...opts, fileName: baseName(store.doc.name) }) }));
export const setMetadata = (values) => byteOp('Edit document properties', async (b) => ({ bytes: await T.setMetadata(b, values) }));

export async function getMetadata() {
  const d = store.doc;
  return runBusy('Reading properties…', async () => {
    await flushForms();
    return d.readOnly ? null : T.getMetadata(d.bytes);
  });
}

export const flatten = (opts) => byteOp('Flatten', async () => {
  // Redaction marks are not comments: they stay marks until they are applied.
  const marks = store.doc.pages.map((l) => l.filter((o) => o.type === 'redact'));
  const r = await T.flattenPdf(await bakedBytes(store.doc.pages.map((l) => l.filter((o) => o.type !== 'redact'))), opts);
  // Anything of ours that was not flattened becomes editable again.
  const imported = await importEditable(r.bytes);
  imported.pageObjects.forEach((l, i) => l.push(...(marks[i] || [])));
  const what = [opts.forms ? 'form fields' : null, opts.comments ? 'comments' : null].filter(Boolean).join(' and ');
  return {
    bytes: imported.bytes, pages: imported.pageObjects,
    message: r.flattened ? `Flattened ${r.flattened} item${r.flattened === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} had nothing visible to flatten)` : ''}.` : `There were no ${what} to flatten.`,
  };
});

export const removeHiddenData = (opts) => byteOp('Remove hidden information', async (b) => {
  const r = await T.removeHiddenData(b, opts);
  const names = { metadata: 'metadata entries', attachments: 'attachments', scripts: 'scripts and actions', thumbnails: 'thumbnails', privateData: 'private application data blocks' };
  const parts = Object.entries(r.removed).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${names[k] || k}`);
  return { bytes: r.bytes, message: parts.length ? `Removed ${parts.join(', ')}.` : 'No hidden information was found.' };
});

export function setSecurity(security) {
  if (!editable()) return;
  const d = store.doc;
  d.notices = (d.notices || []).filter((n) => n.id !== 'protected' && n.id !== 'restricted');
  if (security) d.notices.push({ id: 'protected', text: security.userPassword ? 'This document will be password-protected when you save it.' : 'This document will be saved with usage restrictions.' });
  commitSecurity(security ? 'Protect document' : 'Remove protection', security);
  emit('signatures');
  status(security ? 'Protection will be applied when you save.' : 'Protection will be removed when you save.', 'ok', 6000);
}

/** Compress the base document; resolves to the compressor's report (nothing is applied yet). */
export async function compressPreview(presetKey) {
  const d = store.doc;
  const preset = PRESETS[presetKey] || PRESETS.balanced;
  return runBusy('Compressing…', async (progress) => {
    await flushForms();
    return compressPdf(d.bytes, { dpi: preset.dpi, quality: preset.quality, recode: preset.quality ? recodeImage : null, onProgress: (done, total) => progress(done, total, `Compressing images… ${done}/${total}`) });
  });
}
export function applyCompressed(report) {
  if (!editable() || !report.changed) return;
  commitBytes('Compress', report.bytes);
}

export const removeForeignAnnotation = (page, num) => byteOp('Delete comment', async (b) => ({ bytes: await removeAnnotations(b, [{ page, num }]) }));

/** Bookmark edits address items by position, so first confirm the editor sees the same tree as the viewer. */
const sameTree = (doc, shape) => {
  if (JSON.stringify(outlineShape(doc)) !== JSON.stringify(shape)) throw new PdfError('The bookmarks of this document have an unusual structure and cannot be edited here.', 'bookmark');
};
export const bookmarkAdd = (shape, title, pageIndex, after = null) => byteOp('Add bookmark', async (b) => ({ bytes: await editBookmarks(b, (doc) => { sameTree(doc, shape); addBookmark(doc, { title, pageIndex, after }); }) }));
export const bookmarkRename = (shape, path, title) => byteOp('Rename bookmark', async (b) => ({ bytes: await editBookmarks(b, (doc) => { sameTree(doc, shape); renameBookmark(doc, path, undefined, title); }) }));
export const bookmarkDelete = (shape, path) => byteOp('Delete bookmark', async (b) => ({ bytes: await editBookmarks(b, (doc) => { sameTree(doc, shape); deleteBookmark(doc, path, undefined); }) }));

/* ---------- redaction ---------- */

export async function applyRedactions({ confirm = true } = {}) {
  if (!editable() || app.busy) return false;
  const affected = redactionPages();
  if (!affected.length) { status('There are no redaction marks. Use the Redact tool to mark content first.'); return false; }
  if (confirm) {
    const n = store.doc.pages.flat().filter((o) => o.type === 'redact').length;
    const ok = await confirmDialog('Apply redactions',
      `The content under ${n} mark${n === 1 ? '' : 's'} on ${affected.length} page${affected.length === 1 ? '' : 's'} will be permanently removed.\n\n`
      + 'To guarantee nothing recoverable is left behind, each affected page is converted to an image: its text can no longer be selected or searched, and comments and form fields on it become part of the image.\n\nOnce you save, this cannot be undone.',
      { ok: 'Apply redactions', danger: true });
    if (!ok) return false;
  }
  const set = new Set(affected);
  return byteOp('Apply redactions', async (bytes, progress) => {
    const d = store.doc;
    // Everything visible on the affected pages (including our own objects) is burnt into the image.
    const lists = d.pages.map((l, i) => (set.has(i) ? l.filter((o) => o.type !== 'redact') : []));
    const temp = await bakedBytes(lists);
    const pdf = await openForViewing(temp);
    const replacements = [];
    try {
      for (let k = 0; k < affected.length; k++) {
        progress(k, affected.length, `Redacting page ${affected[k] + 1}…`);
        const index = affected[k];
        const page = await pdf.getPage(index + 1);
        const { canvas, viewport } = await renderPageToCanvas(page, { dpi: 200, rotation: 0, intent: 'display', maxPixels: 36e6 });
        const ctx = canvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = '#000000';
        for (const o of d.pages[index]) {
          if (o.type !== 'redact') continue;
          const [ax, ay] = viewport.convertToViewportPoint(o.x1, o.y1); const [bx, by] = viewport.convertToViewportPoint(o.x2, o.y2);
          const x = Math.floor(Math.min(ax, bx)) - 1; const y = Math.floor(Math.min(ay, by)) - 1;
          ctx.fillRect(x, y, Math.ceil(Math.max(ax, bx)) + 1 - x, Math.ceil(Math.max(ay, by)) + 1 - y);
        }
        replacements.push({ index, bytes: await canvasToBytes(canvas, 'image/jpeg', 0.92), mime: 'image/jpeg' });
        releaseCanvas(canvas);
        page.cleanup();
      }
    } finally { destroyPdf(pdf); }
    const out = await P.rasterizePages(bytes, replacements);
    return { bytes: out, pages: d.pages.map((l, i) => (set.has(i) ? [] : l)), message: `Redacted ${affected.length} page${affected.length === 1 ? '' : 's'}. Save the document to make this permanent on disk.` };
  });
}

/* ---------- images, signatures, stamps ---------- */

/** Place an image ({ bytes, mime, width, height }) on the current page, centred in the visible area. */
export function placeImage(image, { role = null, maxWidth = null } = {}) {
  if (!editable() || !app.viewer.views.length) return null;
  const view = app.viewer.views[app.viewer.current];
  const asset = addAsset(image);
  // 96 pixels per inch by default, limited to a comfortable share of the page.
  let w = image.width * 0.75; let hgt = image.height * 0.75;
  const limitW = maxWidth || view.width1 * 0.6; const limitH = view.height1 * 0.6;
  const k = Math.min(1, limitW / w, limitH / hgt);
  w *= k; hgt *= k;
  const cr = app.viewerEl.getBoundingClientRect(); const pr = view.el.getBoundingClientRect();
  const cx = (Math.max(cr.left, pr.left) + Math.min(cr.right, pr.right)) / 2; const cy = (Math.max(cr.top, pr.top) + Math.min(cr.bottom, pr.bottom)) / 2;
  let [vx, vy] = view.clientToView(cx, cy);
  if (!(pr.right > cr.left && pr.left < cr.right && pr.bottom > cr.top && pr.top < cr.bottom)) { vx = view.width1 / 2; vy = view.height1 / 2; }
  const x = Math.min(Math.max(0, vx - w / 2), Math.max(0, view.width1 - w)); const y = Math.min(Math.max(0, vy - hgt / 2), Math.max(0, view.height1 - hgt));
  const [px, py] = view.toPdf(x, y);
  const o = { type: 'image', id: newId(), x: px, y: py, w, h: hgt, rot: view.rotation, asset };
  if (role) o.role = role;
  setTool('select');
  commitObjects(role === 'signature' ? 'Add signature' : role === 'stamp' ? 'Add stamp' : 'Add image', (pages) => { pages[view.index].push(o); }, { pages: [view.index] });
  setSelection({ page: view.index, id: o.id });
  return o;
}

export async function addImageFromFile(file) {
  const image = await runBusy('Adding image…', () => prepareImage(file.bytes, file.mime || guessMime(file.name)));
  return image ? placeImage(image) : null;
}

/* ---------- digital signatures ---------- */

/**
 * Sign and save as a new file, then continue working on the signed file.
 *  opts: { p12Bytes, password, reason, location, contact, appearance }
 */
export async function signDigitally(opts) {
  const d = store.doc;
  if (!d || app.busy) return false;
  if (d.readOnly) { await alertDialog('Cannot sign', 'This document is open for viewing only and cannot be signed here.'); return false; }
  const direct = pristine() && !d.wasEncrypted;
  let entry = null;
  const signed = await runBusy('Signing…', async () => {
    await flushForms();
    entry = currentEntry();
    const base = direct && pristine() ? d.original : await bakedBytes();
    return signPdf(base, opts);
  });
  if (!signed) return false;
  let target = null;
  for (;;) {
    target = await saveExtra(`${baseName(d.name)} - signed.pdf`, signed, 'pdf');
    if (target) break;
    const again = await confirmDialog('Signed document not saved', 'The signed document has not been saved yet. A signature only exists in the saved file.', { ok: 'Choose location…', cancel: 'Discard signature' });
    if (!again) return false;
  }
  // Continue with exactly the signed bytes so nothing invalidates the new signature by accident.
  // What was signed counts as saved; anything changed since then is asked about as usual.
  if (store.doc === d) store.saved = entry;
  const ok = await openDocument({ name: target.name, bytes: signed, source: target.source });
  if (ok) status(`Signed and saved as ${target.name}`, 'ok', 8000);
  return ok;
}

/* ---------- printing and export ---------- */

async function outputPdf() {
  const d = store.doc;
  await flushForms();
  if (d.readOnly) return { pdf: app.viewer.pdf, own: false };
  // Redaction marks are working notes, not part of what the document shows.
  const bytes = await bakedBytes(d.pages.map((l) => l.filter((o) => o.type !== 'redact')));
  if (bytes === d.bytes) { await app.ready; return { pdf: app.viewer.pdf, own: false }; }
  return { pdf: await openForViewing(bytes), own: true };
}

export async function printDocument() {
  const d = store.doc;
  if (!d || app.busy) return false;
  finishTextEditing();
  if (!(await settleRedactions('The marked content will still be readable in the printout.'))) return false;
  const root = document.getElementById('print-root');
  const urls = [];
  const ready = await runBusy('Preparing to print…', async (progress) => {
    const { pdf, own } = await outputPdf();
    try {
      const nodes = [];
      let first = null;
      for (let i = 1; i <= pdf.numPages; i++) {
        progress(i - 1, pdf.numPages, `Preparing page ${i} of ${pdf.numPages}…`);
        const page = await pdf.getPage(i);
        const vp = page.getViewport({ scale: 1 });
        if (!first) first = [vp.width, vp.height];
        const { canvas } = await renderPageToCanvas(page, { dpi: 150, intent: 'print', maxPixels: 20e6 });
        const blob = await new Promise((r) => { canvas.toBlob(r, 'image/jpeg', 0.92); });
        releaseCanvas(canvas);
        if (!blob) throw new Error(`Page ${i} could not be prepared for printing.`);
        const url = URL.createObjectURL(blob);
        urls.push(url);
        const img = new Image();
        img.src = url;
        await img.decode();
        const holder = document.createElement('div');
        holder.className = 'ix-print-page';
        holder.append(img);
        nodes.push(holder);
        if (own) page.cleanup();
      }
      const style = document.createElement('style');
      style.textContent = `@page { size: ${first[0]}pt ${first[1]}pt; margin: 0; }`;
      root.replaceChildren(style, ...nodes);
      return true;
    } finally { if (own) destroyPdf(pdf); }
  });
  const cleanup = () => { root.replaceChildren(); for (const u of urls) URL.revokeObjectURL(u); };
  if (!ready) { cleanup(); return false; }
  window.addEventListener('afterprint', () => setTimeout(cleanup, 500), { once: true });
  window.print();
  return true;
}

/** Export pages as images. opts: { indices, format: 'png'|'jpeg', dpi }. */
export async function exportImages({ indices, format, dpi }) {
  const d = store.doc;
  if (!d || app.busy) return false;
  finishTextEditing();
  if (!(await settleRedactions('The marked content will still be readable in the images.'))) return false;
  const files = await runBusy('Exporting images…', async (progress) => {
    const { pdf, own } = await outputPdf();
    try {
      const out = [];
      const width = String(pdf.numPages).length;
      for (let k = 0; k < indices.length; k++) {
        progress(k, indices.length, `Exporting page ${indices[k] + 1}…`);
        const page = await pdf.getPage(indices[k] + 1);
        const { canvas } = await renderPageToCanvas(page, { dpi, intent: 'print', maxPixels: 60e6 });
        const bytes = await canvasToBytes(canvas, format === 'png' ? 'image/png' : 'image/jpeg', 0.92);
        releaseCanvas(canvas);
        out.push({ name: `${baseName(d.name)} - page ${String(indices[k] + 1).padStart(width, '0')}.${format === 'png' ? 'png' : 'jpg'}`, bytes });
        if (own) page.cleanup();
      }
      return out;
    } finally { if (own) destroyPdf(pdf); }
  });
  if (!files) return false;
  const r = await saveManyGuarded(files, `${baseName(d.name)} - images.zip`);
  if (r) status(`Exported ${r.count} image${r.count === 1 ? '' : 's'} to ${r.where}`, 'ok', 8000);
  return !!r;
}

/** Plain text of pages, in reading order as stored in the file. */
export async function pageText(page) {
  const content = await page.getTextContent();
  let out = '';
  for (const item of content.items) {
    if (item.str === undefined) continue;
    out += item.str;
    if (item.hasEOL) out += '\n';
  }
  return out;
}

export async function exportText() {
  const d = store.doc;
  if (!d || app.busy) return false;
  if (!(await settleRedactions('Marked text will still be part of the exported text.'))) return false;
  const text = await runBusy('Extracting text…', async (progress) => {
    await app.ready;
    const pdf = app.viewer.pdf;
    const parts = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      progress(i - 1, pdf.numPages);
      parts.push(await pageText(await pdf.getPage(i)));
    }
    return parts.join('\n\f\n');
  });
  if (text === undefined) return false;
  if (!text.trim()) { await alertDialog('No text found', 'This document has no extractable text. It may consist of scanned images; text recognition (OCR) is not part of this app.'); return false; }
  const target = await saveExtra(`${baseName(d.name)}.txt`, new TextEncoder().encode(text.replace(/\n/g, '\r\n')), 'text');
  if (target) status(`Saved text as ${target.name}`, 'ok');
  return !!target;
}
