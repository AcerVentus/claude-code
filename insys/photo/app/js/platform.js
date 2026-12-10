// File access. In the desktop app this goes through the Electron bridge; in a
// plain browser (development, tests) it falls back to a file input and downloads.
export const native = window.insysNative || null;

const ACCEPT = {
  image: '.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.psd,.insysphoto',
  project: '.insysphoto', png: '.png', jpeg: '.jpg,.jpeg', webp: '.webp', psd: '.psd',
};
export const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', psd: 'image/vnd.adobe.photoshop', project: 'application/zip' };

/** Ask the user for files. Returns [{ name, path, data: Uint8Array }]. */
export async function pickFiles({ kind = 'image', multi = false, title } = {}) {
  if (native) {
    const files = await native.openDialog({ kind, multi, title });
    return files.map((f) => ({ ...f, data: new Uint8Array(f.data) }));
  }
  const input = document.getElementById('filePicker');
  input.accept = ACCEPT[kind] || '';
  input.multiple = multi;
  input.value = '';
  return new Promise((resolve) => {
    const finish = async () => {
      input.removeEventListener('cancel', cancel);
      const out = [];
      for (const f of input.files) out.push({ name: f.name, path: null, data: new Uint8Array(await f.arrayBuffer()) });
      resolve(out);
    };
    const cancel = () => { input.removeEventListener('change', finish); resolve([]); };
    input.addEventListener('change', finish, { once: true });
    input.addEventListener('cancel', cancel, { once: true });
    input.click();
  });
}

export function download(name, data, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Ask where to save (desktop). Returns { path, name } or null. In a browser the name is returned as it is. */
export async function chooseSavePath({ defaultName, kind, title } = {}) {
  if (native) return native.saveDialog({ defaultPath: defaultName, kind, title });
  return { path: null, name: defaultName };
}
/** Write bytes to a path chosen earlier (desktop) or download them (browser). */
export async function writeFile({ data, path = null, name, kind = 'png', recent = true } = {}) {
  if (native && path) { await native.writeFile(path, data, { recent }); return; }
  download(name, data, MIME[kind]);
}

/** A picture on the system clipboard as PNG bytes, or null. */
export async function readClipboardImage() {
  try {
    if (native && native.clipboardReadImage) { const png = await native.clipboardReadImage(); return png ? new Uint8Array(png) : null; }
    const items = await navigator.clipboard.read();
    for (const item of items) { const type = item.types.find((t) => t.startsWith('image/')); if (type) return new Uint8Array(await (await item.getType(type)).arrayBuffer()); }
  } catch { /* not allowed, or nothing there */ }
  return null;
}
export async function writeClipboardImage(png) {
  try {
    if (native && native.clipboardWriteImage) { await native.clipboardWriteImage(png); return true; }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
    return true;
  } catch { return false; }
}
