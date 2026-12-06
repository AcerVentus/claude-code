// File access. In the desktop app this goes through the Electron bridge; in a
// plain browser (development, tests) it falls back to a file input and downloads.
export const native = window.insysNative || null;

const ACCEPT = {
  pdf: '.pdf,application/pdf', pdfOrImage: '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg',
  image: '.png,.jpg,.jpeg,image/png,image/jpeg', cert: '.p12,.pfx',
};

/** Ask the user for files. Returns [{ name, path, data: Uint8Array }]. */
export async function pickFiles({ kind = 'pdf', multi = false, primary = false, title } = {}) {
  if (native) {
    const files = await native.openDialog({ kind, multi, primary, title });
    return files.map((f) => ({ ...f, data: new Uint8Array(f.data) }));
  }
  const input = document.getElementById('filePicker');
  input.accept = ACCEPT[kind] || '';
  input.multiple = multi;
  input.value = '';
  return new Promise((resolve) => {
    const finish = async () => {
      input.removeEventListener('change', finish);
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

/**
 * Save bytes. With `path` the file is overwritten in place (desktop only);
 * otherwise the user is asked where to save. Returns { path, name } or null.
 */
export async function saveFile({ data, path = null, defaultName = 'document.pdf', kind = 'pdf', recent = false, title } = {}) {
  if (native) {
    let target = path ? { path, name: path.split(/[\\/]/).pop() } : await native.saveDialog({ defaultPath: defaultName, kind, title });
    if (!target) return null;
    await native.writeFile(target.path, data, { recent });
    return target;
  }
  download(defaultName, data, kind === 'pdf' ? 'application/pdf' : undefined);
  return { path: null, name: defaultName };
}

/** Save several files into a folder the user chooses. Returns the folder or null. */
export async function saveMany(files, { title } = {}) {
  if (native) {
    const folder = await native.chooseFolder({ title });
    if (!folder) return null;
    let first = null;
    for (const f of files) { const p = await native.writeInFolder(folder, f.name, f.data); first = first || p; }
    return { folder, first };
  }
  for (const f of files) download(f.name, f.data);
  return { folder: null, first: null };
}
