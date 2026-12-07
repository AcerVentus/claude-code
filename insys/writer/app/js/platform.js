// File access. In the desktop app this goes through the Electron bridge; in a
// plain browser (development, tests) it falls back to a file input and downloads.
export const native = window.insysNative || null;

export const KINDS = {
  document: { ext: ['docx', 'dotx', 'docm', 'md', 'markdown', 'txt', 'html', 'htm'], mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  docx: { ext: ['docx'], mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  dotx: { ext: ['dotx'], mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template' },
  pdf: { ext: ['pdf'], mime: 'application/pdf' },
  html: { ext: ['html'], mime: 'text/html' },
  md: { ext: ['md'], mime: 'text/markdown' },
  txt: { ext: ['txt'], mime: 'text/plain' },
  image: { ext: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'], mime: 'image/*' },
};

/** Ask the user for files. Returns [{ name, path, data: Uint8Array }]. */
export async function pickFiles({ kind = 'document', title, multiple = false } = {}) {
  if (native) {
    const files = await native.openDialog({ kind, title, multiple });
    return files.map((f) => ({ ...f, data: new Uint8Array(f.data) }));
  }
  const input = document.getElementById('filePicker');
  input.accept = KINDS[kind].ext.map((e) => `.${e}`).join(',');
  input.multiple = !!multiple;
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
export async function saveFile({ data, path = null, defaultName, kind = 'docx', title, recent = false } = {}) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (native) {
    const target = path ? { path, name: path.split(/[\\/]/).pop() } : await native.saveDialog({ defaultPath: defaultName, kind, title });
    if (!target) return null;
    await native.writeFile(target.path, bytes, { recent });
    return target;
  }
  download(defaultName, bytes, KINDS[kind] ? KINDS[kind].mime : undefined);
  return { path: null, name: defaultName };
}
export const decode = (bytes) => {
  // a text file may start with a byte order mark, and old ones are not always UTF-8
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''); } catch { return new TextDecoder('windows-1252').decode(bytes); }
};
