// File access for the two environments the app runs in: the desktop shell
// (Electron, through a narrow bridge exposed by the preload script) and a
// plain browser tab.
import { h } from './dom.js';

const desktop = typeof window !== 'undefined' ? window.insysDesktop || null : null;
export const isDesktop = !!desktop;
export const isMac = desktop ? desktop.platform === 'darwin' : /Mac|iPhone|iPad/.test(navigator.platform || '');

const KINDS = {
  pdf: { description: 'PDF documents', accept: { 'application/pdf': ['.pdf'] }, extensions: ['pdf'] },
  image: { description: 'Images', accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'] }, extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
  p12: { description: 'Digital IDs', accept: { 'application/x-pkcs12': ['.p12', '.pfx'] }, extensions: ['p12', 'pfx'] },
  text: { description: 'Text files', accept: { 'text/plain': ['.txt'] }, extensions: ['txt'] },
  png: { description: 'PNG images', accept: { 'image/png': ['.png'] }, extensions: ['png'] },
  jpeg: { description: 'JPEG images', accept: { 'image/jpeg': ['.jpg'] }, extensions: ['jpg'] },
  zip: { description: 'ZIP archives', accept: { 'application/zip': ['.zip'] }, extensions: ['zip'] },
};
const MIME = { pdf: 'application/pdf', p12: 'application/x-pkcs12', text: 'text/plain', png: 'image/png', jpeg: 'image/jpeg', zip: 'application/zip' };

const hasPicker = () => typeof window.showOpenFilePicker === 'function' && typeof window.showSaveFilePicker === 'function';
const isAbort = (e) => e && (e.name === 'AbortError' || e.name === 'NotAllowedError');

function inputPick(kind, multiple) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', multiple, style: { display: 'none' } });
    input.setAttribute('accept', KINDS[kind] ? KINDS[kind].extensions.map((e) => `.${e}`).join(',') : '');
    input.dataset.ixPicker = kind;
    let settled = false;
    const done = (files) => { if (settled) return; settled = true; input.remove(); resolve(files); };
    input.addEventListener('change', () => done([...input.files]));
    input.addEventListener('cancel', () => done([]));
    document.body.append(input);
    input.click();
  });
}

/** Ask the user for files. Returns [{ name, bytes, source }]. */
export async function openFiles(kind = 'pdf', { multiple = false } = {}) {
  if (desktop) {
    const files = await desktop.openFiles({ kind, multiple });
    return files.map((f) => ({ name: f.name, bytes: new Uint8Array(f.bytes), source: kind === 'pdf' ? { kind: 'path', path: f.path, name: f.name } : null }));
  }
  if (hasPicker()) {
    let handles;
    try { handles = await window.showOpenFilePicker({ multiple, types: [{ description: KINDS[kind].description, accept: KINDS[kind].accept }] }); } catch (e) { if (isAbort(e)) return []; throw e; }
    const out = [];
    for (const handle of handles) {
      const file = await handle.getFile();
      out.push({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), source: kind === 'pdf' ? { kind: 'handle', handle, name: file.name } : null });
    }
    return out;
  }
  const files = await inputPick(kind, multiple);
  const out = [];
  for (const file of files) out.push({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), source: null });
  return out;
}

function download(name, bytes, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime || 'application/octet-stream' }));
  const a = h('a', { href: url, download: name, style: { display: 'none' } });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Can `save()` write straight back to this source? */
export const canSaveInPlace = (source) => !!source && (source.kind === 'path' || source.kind === 'handle');

/** Overwrite the file the document came from. */
export async function save(source, bytes) {
  if (source.kind === 'path') { await desktop.writeFile(source.path, bytes); return; }
  const writable = await source.handle.createWritable();
  try { await writable.write(bytes); } finally { await writable.close(); }
}

/**
 * Ask where to save and write the file. Returns { name, source } or null when cancelled.
 * In browsers without file-system access the file is downloaded and `source` is null.
 */
export async function saveAs(defaultName, bytes, kind = 'pdf') {
  if (desktop) {
    const r = await desktop.saveFile({ defaultName, kind, bytes });
    return r ? { name: r.name, source: kind === 'pdf' ? { kind: 'path', path: r.path, name: r.name } : null } : null;
  }
  if (hasPicker()) {
    let handle;
    try { handle = await window.showSaveFilePicker({ suggestedName: defaultName, types: [{ description: KINDS[kind].description, accept: KINDS[kind].accept }] }); } catch (e) { if (isAbort(e)) return null; throw e; }
    const writable = await handle.createWritable();
    try { await writable.write(bytes); } finally { await writable.close(); }
    return { name: handle.name, source: kind === 'pdf' ? { kind: 'handle', handle, name: handle.name } : null };
  }
  download(defaultName, bytes, MIME[kind]);
  return { name: defaultName, source: null, downloaded: true };
}

/** Save several files: into a folder on the desktop, as one ZIP download in a browser. */
export async function saveMany(files, zipName) {
  if (desktop) {
    const r = await desktop.saveMany({ files: files.map((f) => ({ name: f.name, bytes: f.bytes })) });
    return r ? { where: r.folder, count: r.count } : null;
  }
  if (files.length === 1) {
    const kind = Object.keys(KINDS).find((k) => KINDS[k].extensions.includes(files[0].name.split('.').pop().toLowerCase())) || 'pdf';
    const r = await saveAs(files[0].name, files[0].bytes, kind);
    return r ? { where: r.name, count: 1 } : null;
  }
  const r = await saveAs(zipName, makeZip(files), 'zip');
  return r ? { where: r.name, count: files.length } : null;
}

/** Where a file dropped onto the window lives, so Save can write back to it (desktop only). */
export async function droppedSource(file) {
  if (!desktop?.droppedFile) return null;
  try {
    const r = await desktop.droppedFile(file);
    return r ? { kind: 'path', path: r.path, name: r.name } : null;
  } catch { return null; }
}

export function openExternal(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return false;
  if (desktop) desktop.openExternal(parsed.href);
  else window.open(parsed.href, '_blank', 'noopener,noreferrer');
  return true;
}

export const shell = {
  setState(state) { if (desktop) desktop.setState(state); else document.title = state.title; },
  onCommand(fn) { if (desktop) desktop.onCommand(fn); },
  onOpenFile(fn) { if (desktop) desktop.onOpenFile((f) => fn({ name: f.name, bytes: new Uint8Array(f.bytes), source: { kind: 'path', path: f.path, name: f.name } })); },
  onCloseRequest(fn) { if (desktop) desktop.onCloseRequest(fn); },
  openDone(file, result) { if (desktop && file?.source?.path) desktop.openDone?.(file.source.path, result); },
  closeNow() { if (desktop) desktop.closeNow(); },
  closeCancelled() { if (desktop) desktop.closeCancelled?.(); },
  ready() { if (desktop) desktop.ready(); },
};

/* ---------- ZIP (stored, no compression: PDFs and images are already compressed) ---------- */

let crcTable = null;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function makeZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = []; const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name.replace(/[\\/:*?"<>|]/g, '_'));
    if (f.bytes.length > 0xfffffffe) throw new Error('A file is too large for a ZIP archive.');
    const crc = crc32(f.bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true); local.setUint16(8, 0, true);
    local.setUint16(10, time, true); local.setUint16(12, date, true); local.setUint32(14, crc, true);
    local.setUint32(18, f.bytes.length, true); local.setUint32(22, f.bytes.length, true); local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint16(10, 0, true);
    cd.setUint16(12, time, true); cd.setUint16(14, date, true); cd.setUint32(16, crc, true);
    cd.setUint32(20, f.bytes.length, true); cd.setUint32(24, f.bytes.length, true); cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, f.bytes);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + f.bytes.length;
    if (offset > 0xfffffffe) throw new Error('The files are too large for one ZIP archive.');
  }
  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of all) { out.set(p, pos); pos += p.length; }
  return out;
}
