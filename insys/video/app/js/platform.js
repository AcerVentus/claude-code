// The outside world. In the desktop app files go through the Electron bridge; in a plain browser
// (development, tests) the app falls back to a file input, downloads and memory.
export const native = window.insysNative || null;

const ACCEPT = { project: '.insysvideo', media: 'video/*,audio/*,image/*,.mkv,.mov,.m4v,.webm,.mp4,.ts,.mts,.m2ts,.wav,.mp3,.m4a,.aac,.flac,.ogg,.opus,.png,.jpg,.jpeg,.webp' };
const KINDS = { video: ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'ts', 'mts', 'm2ts'], audio: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'mka'], image: ['png', 'jpg', 'jpeg', 'webp'] };
export function kindOfName(name) {
  const ext = String(name).split('.').pop().toLowerCase();
  return KINDS.video.includes(ext) ? 'video' : KINDS.audio.includes(ext) ? 'audio' : KINDS.image.includes(ext) ? 'image' : 'unknown';
}

function pick(accept, multiple) {
  const input = document.getElementById('filePicker');
  input.accept = accept; input.multiple = multiple; input.value = '';
  return new Promise((resolve) => {
    const finish = () => { input.removeEventListener('cancel', cancel); resolve([...input.files]); };
    const cancel = () => { input.removeEventListener('change', finish); resolve([]); };
    input.addEventListener('change', finish, { once: true });
    input.addEventListener('cancel', cancel, { once: true });
    input.click();
  });
}

/** What the engine reads a piece of footage from. */
export const sourceOf = (record) => (record.file ? { blob: record.file } : { url: `insys://app/__media__/${record.token}` });

/** A browser File as a media record (no path: a browser never learns where a file lives). */
const fromFile = (f) => ({ token: null, file: f, path: null, name: f.name, size: f.size, modified: f.lastModified, kind: kindOfName(f.name) });

/** Ask for footage. Returns records: { token | file, path, name, size, modified, kind }. */
export async function pickMedia() {
  if (native) return native.openDialog({ kind: 'media', title: 'Import media' });
  return (await pick(ACCEPT.media, true)).map(fromFile).filter((r) => r.kind);
}
/** Files dropped on the window, as media records. */
export async function mediaFromDrop(files) {
  if (native) return (await native.mediaFromFiles(files)).filter(Boolean);
  return [...files].map(fromFile).filter((r) => r.kind);
}
/** Ask for a project file. Returns { path, name, data } or null. */
export async function pickProject() {
  if (native) { const [f] = await native.openDialog({ kind: 'project', title: 'Open a project' }); return f ? { ...f, data: new Uint8Array(f.data) } : null; }
  const [f] = await pick(ACCEPT.project, false);
  return f ? { path: null, name: f.name, data: new Uint8Array(await f.arrayBuffer()) } : null;
}

export function download(name, data, type = 'application/octet-stream') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Save bytes: over `path` when given (desktop), else where the person says. Returns { path, name } or null. */
export async function saveFile({ data, path = null, defaultName, kind = 'project', title, recent = false } = {}) {
  if (native) {
    const target = path ? { path, name: path.split(/[\\/]/).pop() } : await native.saveDialog({ defaultPath: defaultName, kind, title });
    if (!target) return null;
    await native.writeFile(target.path, data, { recent });
    return target;
  }
  download(defaultName, data);
  return { path: null, name: defaultName };
}

/**
 * A file written a piece at a time (an export). Returns { write(position, bytes), close(keep), name, path },
 * or null when the person cancels. In a browser the pieces are kept in memory and downloaded at the end.
 */
export async function openOutput({ defaultName, kind, title, proxy = null }) {
  if (native) {
    let target = null;
    if (!proxy) { target = await native.saveDialog({ defaultPath: defaultName, kind, title }); if (!target) return null; }
    const id = await native.streamOpen(proxy ? { proxy } : { path: target.path });
    return { name: target ? target.name : defaultName, path: target ? target.path : null, write: (position, bytes) => native.streamWrite(id, position, bytes), close: (keep) => native.streamClose(id, keep) };
  }
  let buffer = new Uint8Array(1 << 20), size = 0;
  return {
    name: defaultName, path: null,
    write(position, bytes) {
      const end = position + bytes.length;
      if (end > buffer.length) { const grown = new Uint8Array(Math.max(end, buffer.length * 2)); grown.set(buffer.subarray(0, size)); buffer = grown; }
      buffer.set(bytes, position);
      size = Math.max(size, end);
    },
    async close(keep) {
      if (!keep) return null;
      const blob = new Blob([buffer.subarray(0, size)]);
      if (proxy) return { file: new File([blob], defaultName), token: null, path: null, name: defaultName, size, kind: 'video' };
      // tests read the result here; a person gets it as a download
      window.insysLastExport = { name: defaultName, bytes: buffer.slice(0, size) };
      if (!window.insysNoDownload) download(defaultName, blob);
      return { name: defaultName, path: null, size };
    },
  };
}

/** Small settings of the app itself (theme, panel sizes), kept on this computer. */
export const store = {
  get(key, fallback) { try { const v = localStorage.getItem(`insys-video:${key}`); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`insys-video:${key}`, JSON.stringify(value)); } catch { /* not kept */ } },
};
