// File access. In the desktop app this goes through the Electron bridge; in a
// plain browser (development, tests) it falls back to a file input and downloads.
export const native = window.insysNative || null;

const ACCEPT = { workspace: '.istrack', csv: '.csv,.tsv,.txt', xml: '.xml', import: '.csv,.tsv,.txt,.xml' };
const MIME = { workspace: 'application/json', csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ics: 'text/calendar', xml: 'application/xml', pdf: 'application/pdf' };

/** Ask the user for a file. Returns [{ name, path, data: Uint8Array }]. */
export async function pickFiles({ kind = 'workspace', title } = {}) {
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
 * Save bytes or text. With `path` the file is overwritten in place (desktop only);
 * otherwise the user is asked where to save. Returns { path, name } or null.
 */
export async function saveFile({ data, path = null, defaultName, kind = 'workspace', title, recent = false } = {}) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (native) {
    const target = path ? { path, name: path.split(/[\\/]/).pop() } : await native.saveDialog({ defaultPath: defaultName, kind, title });
    if (!target) return null;
    await native.writeFile(target.path, bytes, { recent });
    return target;
  }
  download(defaultName, bytes, MIME[kind]);
  return { path: null, name: defaultName };
}
export const text = (bytes) => new TextDecoder('utf-8').decode(bytes);
