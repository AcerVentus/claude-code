// File access. In the desktop app this goes through the Electron bridge; in a
// plain browser (development, tests) it falls back to a file input and downloads.
export const native = window.insysNative || null;

const ACCEPT = { open: '.isproj,.xml,.xer,.mpp,.mpt,.mpx,.pmxml', isproj: '.isproj', mspdi: '.xml', xer: '.xer', pmxml: '.xml', csv: '.csv' };
const MIME = { isproj: 'application/json', mspdi: 'application/xml', xer: 'text/plain', pmxml: 'application/xml', csv: 'text/csv', pdf: 'application/pdf' };

/** Ask the user for a file. Returns [{ name, path, data: Uint8Array }] (empty when they changed their mind). */
export async function pickFiles({ kind = 'open', title } = {}) {
  if (native) {
    const files = await native.openDialog({ kind, title });
    return files.map((f) => ({ ...f, data: new Uint8Array(f.data) }));
  }
  const input = document.getElementById('filePicker');
  input.accept = ACCEPT[kind] || '';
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

/**
 * Save bytes. With `path` the file is overwritten in place (desktop only); otherwise the user is
 * asked where to save. Returns { path, name } or null. An export (`recent: false`) is not put in
 * the list of recent files.
 */
export async function saveFile({ data, path = null, defaultName = 'Project.isproj', kind = 'isproj', title, recent = true } = {}) {
  if (native) {
    const target = path ? { path, name: path.split(/[\\/]/).pop() } : await native.saveDialog({ defaultPath: defaultName, kind, title });
    if (!target) return null;
    await native.writeFile(target.path, data, { recent });
    return target;
  }
  download(defaultName, data, MIME[kind]);
  return { path: null, name: defaultName };
}
