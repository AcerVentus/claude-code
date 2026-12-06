// Application state: the open document, undo history, view state and settings.

const listeners = new Map();
export function on(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
  return () => listeners.get(name).delete(fn);
}
export function emit(name, detail) {
  for (const fn of listeners.get(name) || []) {
    try { fn(detail); } catch (e) { console.error(`listener for "${name}" failed`, e); }
  }
}

const SETTINGS_KEY = 'insys.pdfreader.settings.v1';
const SIGNATURES_KEY = 'insys.pdfreader.signatures.v1';

const DEFAULT_SETTINGS = {
  author: '',
  theme: 'system',
  sidebar: 'pages',
  sidebarOpen: true,
  styles: {
    highlight: { color: '#ffe14d', opacity: 1 },
    underline: { color: '#1a9c3a', opacity: 1 },
    strikeout: { color: '#e02020', opacity: 1 },
    note: { color: '#ffd24d' },
    ink: { color: '#e02020', width: 2, opacity: 1 },
    rect: { color: '#e02020', width: 2, opacity: 1, fill: null },
    ellipse: { color: '#e02020', width: 2, opacity: 1, fill: null },
    line: { color: '#e02020', width: 2, opacity: 1 },
    arrow: { color: '#e02020', width: 2, opacity: 1 },
    text: { color: '#000000', size: 14, font: 'Helvetica', bold: false, italic: false },
    whiteout: { color: '#ffffff' },
  },
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}

function mergeSettings(saved) {
  const out = structuredClone(DEFAULT_SETTINGS);
  if (!saved || typeof saved !== 'object') return out;
  for (const k of ['author', 'theme', 'sidebar']) if (typeof saved[k] === 'string') out[k] = saved[k];
  if (typeof saved.sidebarOpen === 'boolean') out.sidebarOpen = saved.sidebarOpen;
  if (saved.styles && typeof saved.styles === 'object') {
    for (const tool of Object.keys(out.styles)) {
      if (saved.styles[tool] && typeof saved.styles[tool] === 'object') Object.assign(out.styles[tool], saved.styles[tool]);
    }
  }
  return out;
}

export const store = {
  /** @type {null | { name: string, source: any, bytes: Uint8Array, pages: any[][], security: any }} */
  doc: null,
  assets: new Map(), // id -> { bytes, mime, url, width, height }
  history: [],
  hIndex: -1,
  saved: null, // the history entry that matches what is on disk (null: nothing saved yet)
  /** Position of the saved state in the history, or -1 when it is no longer reachable. */
  get savedIndex() { return this.saved ? this.history.indexOf(this.saved) : -1; },
  formsDirty: false,
  typingDirty: false, // an on-page text editor holds text that is not in the history yet
  tool: 'select',
  selection: null, // { page, id }
  settings: mergeSettings(loadJson(SETTINGS_KEY, null)),
  signatures: Array.isArray(loadJson(SIGNATURES_KEY, [])) ? loadJson(SIGNATURES_KEY, []) : [],
};

export function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(store.settings)); } catch { /* storage unavailable */ }
  emit('settings');
}

export function saveSignatures() {
  try { localStorage.setItem(SIGNATURES_KEY, JSON.stringify(store.signatures)); return true; } catch { return false; }
}

const MAX_HISTORY = 80;
const MAX_HISTORY_BYTES = 768 * 1024 * 1024;

function snapshot(label, coalesce) {
  const d = store.doc;
  return { label, coalesce: coalesce || null, time: Date.now(), bytes: d.bytes, pages: d.pages, security: d.security };
}

function pushHistory(label, coalesce) {
  const last = store.history[store.hIndex];
  const entry = snapshot(label, coalesce);
  if (coalesce && last && last.coalesce === coalesce && Date.now() - last.time < 1500 && store.hIndex === store.history.length - 1 && last !== store.saved) {
    store.history[store.hIndex] = entry;
  } else {
    store.history.length = store.hIndex + 1;
    store.history.push(entry);
    store.hIndex = store.history.length - 1;
  }
  // Trim by count and by the memory held in distinct byte buffers.
  const trim = () => { store.history.shift(); store.hIndex--; };
  while (store.history.length > MAX_HISTORY) trim();
  for (;;) {
    const distinct = new Set(store.history.map((e) => e.bytes));
    let total = 0;
    for (const b of distinct) total += b.length;
    if (total <= MAX_HISTORY_BYTES || store.history.length <= 2) break;
    trim();
  }
  emit('history');
  emit('dirty');
}

export const currentEntry = () => store.history[store.hIndex] || null;
/** True while the document state is exactly the one that was last saved or opened. */
export const atSavedState = () => !!store.doc && currentEntry() === store.saved && !store.formsDirty;
export const isDirty = () => !!store.doc && (!atSavedState() || store.typingDirty);
export const canUndo = () => store.hIndex > 0;
export const canRedo = () => store.hIndex < store.history.length - 1;

/** Open a new document (or close with null). */
export function setDocument(doc, { saved = true } = {}) {
  store.doc = doc;
  store.history = [];
  store.hIndex = -1;
  store.saved = null;
  store.formsDirty = false;
  store.typingDirty = false;
  store.selection = null;
  if (doc) {
    store.history.push(snapshot('Open'));
    store.hIndex = 0;
    // A file opened from disk has nothing to save yet; a newly created document does.
    store.saved = saved ? store.history[0] : null;
  }
  emit('doc');
  emit('history');
  emit('dirty');
  emit('selection');
}

/** Change editable objects. `fn` receives a deep copy of the per-page lists to mutate. */
export function commitObjects(label, fn, { coalesce = null, pages: touched = null } = {}) {
  if (!store.doc) return;
  const draft = structuredClone(store.doc.pages);
  const result = fn(draft);
  if (result === false) return;
  store.doc.pages = draft;
  pushHistory(label, coalesce);
  emit('objects', { pages: touched });
}

/** Replace the base PDF bytes (structural change). `pages` remaps the editable objects. */
export function commitBytes(label, bytes, pages = null, extra = {}) {
  if (!store.doc) return;
  store.doc.bytes = bytes;
  if (pages) store.doc.pages = pages;
  if ('security' in extra) store.doc.security = extra.security;
  store.formsDirty = false;
  pushHistory(label);
  emit('bytes', { keepView: extra.keepView !== false });
}

export function commitSecurity(label, security) {
  if (!store.doc) return;
  store.doc.security = security;
  pushHistory(label);
  emit('security');
}

function restore(entry) {
  const d = store.doc;
  const bytesChanged = d.bytes !== entry.bytes;
  d.bytes = entry.bytes;
  d.pages = entry.pages;
  d.security = entry.security;
  if (store.selection && !findObject(store.selection.page, store.selection.id)) setSelection(null);
  if (bytesChanged) { store.formsDirty = false; emit('bytes', { keepView: true }); } else emit('objects', { pages: null });
  emit('security');
  emit('history');
  emit('dirty');
}

export function undo() {
  if (!canUndo()) return null;
  const label = store.history[store.hIndex].label;
  store.hIndex--;
  restore(store.history[store.hIndex]);
  return label;
}

export function redo() {
  if (!canRedo()) return null;
  store.hIndex++;
  restore(store.history[store.hIndex]);
  return store.history[store.hIndex].label;
}

/**
 * Record that `entry` (a history entry, by default the current one) is what
 * is on disk now. Edits made after that entry was captured stay unsaved.
 */
export function markSaved(source, name, entry = currentEntry()) {
  store.saved = entry;
  if (store.doc) {
    if (source !== undefined) store.doc.source = source;
    if (name) store.doc.name = name;
  }
  emit('dirty');
  emit('title');
}

export function setFormsDirty(v) {
  if (store.formsDirty === v) return;
  store.formsDirty = v;
  emit('dirty');
}

export function setTypingDirty(v) {
  if (store.typingDirty === v) return;
  store.typingDirty = v;
  emit('dirty');
}

export function findObject(page, id) {
  return store.doc?.pages[page]?.find((o) => o.id === id) || null;
}

export function setSelection(sel) {
  const prev = store.selection;
  if ((prev?.page ?? -1) === (sel?.page ?? -1) && (prev?.id ?? '') === (sel?.id ?? '')) return;
  store.selection = sel;
  emit('selection', { prev });
}

export function setTool(tool) {
  if (store.tool === tool) return;
  store.tool = tool;
  emit('tool');
}

export function addAsset(asset) {
  const id = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const url = URL.createObjectURL(new Blob([asset.bytes], { type: asset.mime }));
  store.assets.set(id, { ...asset, url });
  return id;
}

export function status(message, kind = 'info', timeout = 4000) {
  emit('status', { message, kind, timeout });
}
