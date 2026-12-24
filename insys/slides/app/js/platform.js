// File access. In the desktop app this goes through the Electron bridge; in a
// plain browser (development, tests) it falls back to a file input and downloads.
export const native = window.insysNative || null;

const PPT = 'application/vnd.openxmlformats-officedocument.presentationml';
export const KINDS = {
  deck: { ext: ['pptx', 'ppsx', 'potx', 'pptm', 'ppsm', 'potm'], mime: `${PPT}.presentation` },
  theme: { ext: ['pptx', 'ppsx', 'potx', 'pptm', 'ppsm', 'potm'], mime: `${PPT}.presentation` },
  pptx: { ext: ['pptx'], mime: `${PPT}.presentation` },
  potx: { ext: ['potx'], mime: `${PPT}.template` },
  ppsx: { ext: ['ppsx'], mime: `${PPT}.slideshow` },
  pptm: { ext: ['pptm'], mime: 'application/vnd.ms-powerpoint.presentation.macroEnabled.12' },
  potm: { ext: ['potm'], mime: 'application/vnd.ms-powerpoint.template.macroEnabled.12' },
  ppsm: { ext: ['ppsm'], mime: 'application/vnd.ms-powerpoint.slideshow.macroEnabled.12' },
  pdf: { ext: ['pdf'], mime: 'application/pdf' },
  png: { ext: ['png'], mime: 'image/png' },
  jpeg: { ext: ['jpg', 'jpeg'], mime: 'image/jpeg' },
  image: { ext: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'], mime: 'image/*' },
};

/** Ask the user for files. Returns [{ name, path, data: Uint8Array }]. */
export async function pickFiles({ kind = 'deck', title, multiple = false } = {}) {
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
 * Save bytes. With `path` the file is overwritten in place (desktop only); otherwise the user
 * is asked where to save. Returns { path, name } or null.
 */
export async function saveFile({ data, path = null, defaultName, kind = 'pptx', title, recent = false } = {}) {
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
