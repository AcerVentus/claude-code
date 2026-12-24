// Opening, saving and exporting pictures, and the clipboard.
import { app } from './state.js';
import { toast, busy, dialog, h } from './ui.js';
import { pickFiles, chooseSavePath, writeFile, native, readClipboardImage, writeClipboardImage, MIME } from './platform.js';
import { Bitmap } from './core/pixels.js';
import { documentFromBitmap, newDocument, UserError } from './core/document.js';
import { decodePng, encodePng, isPng, pngHasColorInfo } from './core/png.js';
import { isProject, loadProject, saveProject, PROJECT_EXT } from './core/project.js';
import { isPsd, readPsdDocument, writePsdDocument } from './core/psd.js';
import { flatten } from './core/render.js';
import * as ops from './core/ops.js';
import { newImageDialog, exportDialog, sizeText } from './dialogs.js';

const MAX_SIDE = 16000, MAX_PIXELS = 268000000;
const extOf = (name) => (/\.([a-z0-9]+)$/i.exec(name || '') || [0, ''])[1].toLowerCase();
const stem = (name) => String(name || 'Untitled').replace(/\.[a-z0-9]+$/i, '');
const FORMAT_OF_EXT = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', psd: 'psd', [PROJECT_EXT]: 'project' };
const EXT_OF_FORMAT = { png: 'png', jpeg: 'jpg', webp: 'webp', psd: 'psd', project: PROJECT_EXT };
const FORMAT_NAMES = { png: 'PNG', jpeg: 'JPEG', webp: 'WebP', psd: 'Photoshop', project: 'InSys Photo project' };

let psdLib = null;
/** The Photoshop library is only loaded when a Photoshop file is opened or saved. */
function loadPsdLib() {
  if (!psdLib) {
    psdLib = new Promise((resolve, reject) => {
      if (window.agPsd) { resolve(window.agPsd); return; }
      const s = document.createElement('script');
      s.src = 'vendor/ag-psd.js';
      s.onload = () => (window.agPsd ? resolve(window.agPsd) : reject(new Error('The Photoshop library did not load.')));
      s.onerror = () => reject(new Error('The Photoshop library did not load.'));
      document.head.append(s);
    });
  }
  return psdLib;
}

/** Any picture the browser can read (PNG, JPEG, WebP, GIF, BMP, AVIF) as a Bitmap. */
export async function decodeImage(bytes) {
  // a plain PNG is read by our own reader: it gives back exactly the stored values, also under transparent pixels
  if (isPng(bytes) && !pngHasColorInfo(bytes)) { try { return decodePng(bytes); } catch { /* an unusual PNG: let the browser try */ } }
  let img;
  try { img = await createImageBitmap(new Blob([bytes])); } catch { throw new UserError('This file is not a picture that can be opened here. PNG, JPEG, WebP, GIF, BMP, Photoshop (PSD) and InSys Photo projects can.'); }
  try {
    if (img.width > MAX_SIDE || img.height > MAX_SIDE || img.width * img.height > MAX_PIXELS) throw new UserError(`This picture is ${img.width} × ${img.height} pixels. The largest that can be opened is ${MAX_SIDE.toLocaleString('en')} pixels on a side.`);
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    return new Bitmap(c.width, c.height, g.getImageData(0, 0, c.width, c.height).data);
  } finally { img.close(); }
}

/** Turn the bytes of a file into a document. Returns { doc, format, notes }. */
export async function readDocument(bytes, name) {
  if (isPsd(bytes)) { const r = readPsdDocument(bytes, await loadPsdLib()); return { doc: r.doc, format: 'psd', notes: r.notes }; }
  if (isProject(bytes)) return { doc: loadProject(bytes), format: 'project', notes: [] };
  const bmp = await decodeImage(bytes), format = FORMAT_OF_EXT[extOf(name)];
  return { doc: documentFromBitmap(bmp), format: ['png', 'jpeg', 'webp'].includes(format) ? format : null, notes: [] };
}

function showNotes(title, notes) {
  if (!notes || !notes.length) return;
  dialog({ title, content: h('ul', { class: 'notes' }, notes.map((n) => h('li', {}, n))), buttons: [{ label: 'OK', value: true, primary: true }] });
}
/** Ask what to do with changes that are not saved. Resolves true when it is fine to go on. */
export async function okToDiscard(what = 'open another picture') {
  const d = app.doc;
  if (!d || !d.dirty) return true;
  const r = await dialog({
    title: 'Save your changes?', content: h('p', {}, `"${app.file.name}" has changes that are not saved. They are lost if you ${what} without saving.`),
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Don\'t save', value: 'discard' }, { label: 'Save', value: 'save', primary: true }],
  });
  if (r === 'discard') return true;
  if (r === 'save') return save();
  return false;
}

/** Open a file that was already read ({ name, path, data }). */
export async function openData(file) {
  if (file.error) { toast(`"${file.name}" could not be opened: ${file.error}`, { error: true }); return false; }
  try {
    const r = await busy(`Opening ${file.name}…`, () => readDocument(file.data, file.name));
    app.actions.setDocument(r.doc, { path: file.path || null, name: file.name, format: r.format });
    showNotes('Opened with some differences', r.notes);
    return true;
  } catch (err) {
    if (!(err instanceof UserError)) console.error(err);
    toast(err instanceof UserError ? err.message : `"${file.name}" could not be opened (${err.message}).`, { error: true });
    return false;
  }
}
export async function open() {
  const [file] = await pickFiles({ kind: 'image', title: 'Open a picture' });
  if (!file) return;
  if (app.doc) {
    // every picture has its own window in the desktop app
    if (native && file.path) { await native.openInNewWindow(file.path); return; }
    if (!(await okToDiscard())) return;
  }
  await openData(file);
}
export async function newPicture() {
  const r = await newImageDialog();
  if (!r) return;
  if (app.doc) {
    if (native) { await native.newWindow({ width: r.width, height: r.height, background: r.background }); return; }
    if (!(await okToDiscard('start a new picture'))) return;
  }
  app.actions.setDocument(newDocument(r.width, r.height, r.background), { path: null, name: 'Untitled', format: null });
}
/** Add pictures from files as new layers of the open picture. */
export async function addFilesAsLayers(files) {
  const d = app.doc;
  let added = 0;
  for (const file of files) {
    try {
      const bmp = await busy(`Adding ${file.name}…`, async () => {
        const r = await readDocument(file.data, file.name);
        return r.doc.layers.length === 1 && r.doc.layers[0].bmp && !r.doc.layers[0].mask ? r.doc.layers[0].bmp : flatten(r.doc);
      });
      app.guard(() => ops.addImageLayer(d, bmp, stem(file.name).slice(0, 60) || 'Layer'));
      added++;
    } catch (err) { toast(err instanceof UserError ? err.message : `"${file.name}" could not be added (${err.message}).`, { error: true }); }
  }
  if (added) { app.actions.setTool('move'); toast(added === 1 ? 'Added as a new layer. Drag it into place, or use Edit, Free transform to resize it.' : `Added ${added} pictures as new layers.`); }
}
export async function place() {
  const files = await pickFiles({ kind: 'image', multi: true, title: 'Add pictures as layers' });
  if (files.length) await addFilesAsLayers(files);
}

// ---- saving ---------------------------------------------------------------------------------------
async function canvasBytes(bmp, format, quality) {
  const c = document.createElement('canvas');
  c.width = bmp.w; c.height = bmp.h;
  c.getContext('2d').putImageData(new ImageData(bmp.data, bmp.w, bmp.h), 0, 0);
  const blob = await new Promise((resolve) => c.toBlob(resolve, MIME[format], quality));
  if (!blob) throw new UserError(`The picture could not be written as ${FORMAT_NAMES[format]}. It may be too large for that format.`);
  return new Uint8Array(await blob.arrayBuffer());
}
/** The bytes of the picture in a format. Returns { bytes, notes }. `flat` draws the one flat picture (the Export dialog keeps it between tries). */
export async function encode(doc, format, { quality = 0.92, matte = [255, 255, 255], flat = (opts) => flatten(doc, opts) } = {}) {
  if (format === 'project') return { bytes: saveProject(doc), notes: [] };
  if (format === 'psd') return writePsdDocument(doc, await loadPsdLib());
  if (format === 'png') return { bytes: encodePng(flat({})), notes: [] };
  if (format === 'jpeg') return { bytes: await canvasBytes(flat({ background: matte }), 'jpeg', quality), notes: [] };
  if (format === 'webp') return { bytes: await canvasBytes(flat({}), 'webp', quality), notes: [] };
  throw new Error(`Unknown format ${format}`);
}
/**
 * What the Export dialog asks while it is open: the very file Export would write for the settings
 * chosen, so the size it shows is the size on disk and not a guess. It goes through encode(), the
 * same way a save does. The flat picture is drawn once for each background, so a move of the
 * quality slider costs only the encoding.
 */
function exportEncoder(doc) {
  let kept = null; // { key, bmp }: one at a time, a large picture is large
  const flat = (opts) => {
    const key = opts.background ? opts.background.join() : '';
    if (!kept || kept.key !== key) kept = { key, bmp: flatten(doc, opts) };
    return kept.bmp;
  };
  return (format, { quality, matte }) => encode(doc, format, { quality, matte, flat });
}
/** True when saving as a flat picture would lose nothing: one plain layer that fills the canvas. */
function isFlat(doc) {
  if (doc.layers.length !== 1) return false;
  const l = doc.layers[0];
  return l.kind === 'raster' && !l.mask && !l.fx && l.visible && l.opacity === 1 && l.blend === 'normal' && l.x === 0 && l.y === 0 && l.bmp.w === doc.w && l.bmp.h === doc.h;
}
async function writeTo(target, format, options, ready = null) {
  const d = app.doc;
  try {
    // `ready`: the file the Export dialog already made for these settings, written as it is
    const out = ready || await busy(`Saving ${target.name}…`, () => encode(d, format, options));
    await writeFile({ data: out.bytes, path: target.path, name: target.name, kind: format });
    return out;
  } catch (err) {
    if (!(err instanceof UserError)) console.error(err);
    toast(err instanceof UserError ? err.message : `The file could not be saved (${err.message}).`, { error: true });
    return null;
  }
}
/** Save. Returns true when the picture is saved. */
export async function save() {
  const d = app.doc, f = app.file;
  if (!d) return false;
  // Saving over the file it came from is only done when nothing would be lost by it
  const direct = f.format === 'project' || (['png', 'jpeg', 'webp'].includes(f.format) && isFlat(d));
  if (!direct || (native && !f.path)) return saveAs(f.format && !direct ? 'layers' : null);
  if (f.format === 'jpeg' && !d.layers[0].bmp.data.every((v, i) => (i & 3) !== 3 || v === 255)) return saveAs('transparent');
  const out = await writeTo({ path: f.path, name: f.name }, f.format, { quality: 0.92 });
  if (!out) return false;
  d.markSaved();
  toast(`Saved ${f.name}`);
  return true;
}
/** Save under a new name, as a project (keeps the layers), a Photoshop file or a flat picture. */
export async function saveAs(why = null) {
  const d = app.doc, f = app.file;
  if (!d) return false;
  const flat = isFlat(d);
  const options = [
    { value: 'project', label: 'InSys Photo project', desc: 'Keeps everything: layers, masks, text, adjustments, effects and the selection. Choose this to go on working later.' },
    { value: 'psd', label: 'Photoshop file (PSD)', desc: 'Keeps layers, masks and blend modes for other programs. Text and effects become pixels; adjustment layers are left out.' },
    { value: 'png', label: 'PNG picture', desc: 'One flat picture, exact, keeps transparency.' },
    { value: 'jpeg', label: 'JPEG picture', desc: 'One flat picture, small, for photos. No transparency.' },
    { value: 'webp', label: 'WebP picture', desc: 'One flat picture, small, keeps transparency.' },
  ];
  let format = flat && ['png', 'jpeg', 'webp'].includes(f.format) ? f.format : 'project';
  const group = options.map((o) => h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'format', value: o.value, checked: o.value === format }), h('span', {}, h('b', {}, o.label), h('small', {}, o.desc))));
  const reason = why === 'layers' ? `This picture now has layers or other things that a ${FORMAT_NAMES[f.format]} file cannot hold. Save a project to keep them, or pick a flat picture.` : why === 'transparent' ? 'This picture has transparent parts, which a JPEG file cannot hold.' : null;
  const ok = await dialog({ title: 'Save as', wide: true, content: h('div', {}, reason ? h('p', {}, reason) : null, group), buttons: [{ label: 'Cancel', value: false }, { label: 'Next', value: true, primary: true }] });
  if (!ok) return false;
  format = (group.map((g) => g.querySelector('input')).find((i) => i.checked) || {}).value || 'project';
  const target = await chooseSavePath({ defaultName: `${stem(f.name)}.${EXT_OF_FORMAT[format]}`, kind: format, title: 'Save as' });
  if (!target) return false;
  // the name typed in the dialog decides, when it names another format we know
  const typed = FORMAT_OF_EXT[extOf(target.name)];
  if (typed && typed !== format) format = typed;
  const out = await writeTo(target, format, { quality: 0.92, matte: app.bg });
  if (!out) return false;
  const keepsAll = format === 'project' || (flat && format !== 'psd' && !(format === 'jpeg' && out.notes.length));
  if (keepsAll) {
    app.file = { path: target.path, name: target.name, format };
    d.markSaved();
    toast(`Saved ${target.name}`);
  } else {
    // a flat copy was written, but the open picture still holds more than that file does
    toast(`Saved a copy as ${target.name}. The open picture still has its layers: save a project to keep them.`, { ms: 8000 });
  }
  showNotes('Saved with some differences', out.notes);
  app.emit('file');
  return keepsAll;
}
export async function exportPicture() {
  const d = app.doc;
  if (!d) return;
  const o = await exportDialog(['jpeg', 'webp'].includes(app.file.format) ? app.file.format : 'png', exportEncoder(d));
  if (!o) return;
  const target = await chooseSavePath({ defaultName: `${stem(app.file.name)}.${EXT_OF_FORMAT[o.format]}`, kind: o.format, title: 'Export' });
  if (!target) return;
  const typed = FORMAT_OF_EXT[extOf(target.name)], format = ['png', 'jpeg', 'webp'].includes(typed) ? typed : o.format;
  // the file whose size the dialog showed is the file written, unless another format was typed with the name
  const out = await writeTo(target, format, o, format === o.format ? o.ready : null);
  if (out) toast(`Exported ${target.name} (${sizeText(out.bytes.length)})`);
}

// ---- clipboard --------------------------------------------------------------------------------------
export async function copy(merged = false, cut = false) {
  const d = app.doc;
  const piece = app.guard(() => (cut ? ops.cutPixels(d) : ops.copyPixels(d, merged)));
  if (!piece) return;
  app.clip = piece;
  // also hand it to other programs; if that is not allowed, pasting inside this app still works
  const ok = await writeClipboardImage(encodePng(piece.bmp));
  app.clipStamp = ok ? await clipboardStamp() : null;
  toast(cut ? 'Cut' : merged ? 'Copied what you see' : 'Copied');
}
async function clipboardStamp() {
  const png = await readClipboardImage();
  return png ? `${png.length}:${png[png.length >> 1]}:${png[png.length - 20]}` : null;
}
export async function paste(inPlace = false) {
  const d = app.doc;
  let piece = null;
  const png = await readClipboardImage();
  if (png) {
    // what is on the system clipboard wins, unless it is what this app put there itself (then the exact copy is used)
    const stamp = `${png.length}:${png[png.length >> 1]}:${png[png.length - 20]}`;
    if (app.clip && stamp === app.clipStamp) piece = app.clip;
    else { try { piece = { bmp: await decodeImage(png), x: 0, y: 0, outside: true }; } catch { /* not a picture after all */ } }
  }
  if (!piece) piece = app.clip;
  if (!piece) { toast('There is no picture on the clipboard to paste.'); return; }
  if (!d) { app.actions.setDocument(documentFromBitmap(piece.bmp.clone()), { path: null, name: 'Untitled', format: null }); return; }
  const c = app.view.center();
  app.guard(() => ops.pastePixels(d, piece, { inPlace: inPlace && !piece.outside, center: { x: Math.max(0, Math.min(d.w, c.x)), y: Math.max(0, Math.min(d.h, c.y)) } }));
  app.actions.setTool('move');
}
