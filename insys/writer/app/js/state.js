// What the whole window shares: the open documents, the settings, and a small notice
// board that lets the parts of the window tell each other that something changed.
import { native } from './platform.js';

const KEY = 'insys-writer-settings';
const usLetter = () => /^(en-US|en-CA|es-MX|es-US|fr-CA|en-PH)$/i.test(navigator.language || '');
const defaults = () => ({
  author: '', initials: '', theme: 'system', paper: usLetter() ? 'Letter' : 'A4',
  auto: { quotes: true, lists: true, links: true, symbols: true },
  spell: true, zoom: 1, side: true, sideTab: 'nav', docTheme: 'insys', units: usLetter() ? 'in' : 'cm', recentSymbols: [],
});
function load() {
  const d = defaults();
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    return { ...d, ...s, auto: { ...d.auto, ...(s.auto || {}) } };
  } catch { return d; }
}

export const app = {
  docs: [],          // every open document
  doc: null,         // the one on screen
  session: null,     // a header, footer or note that is being edited
  settings: load(),
  native,
  platform: 'web',
  version: '',
  tab: 'home',       // the tool tab that is showing
  painter: null,     // formatting picked up by the format painter
};
export function saveSettings(patch = {}) {
  Object.assign(app.settings, patch);
  try { localStorage.setItem(KEY, JSON.stringify(app.settings)); } catch { /* private window: settings last for this run only */ }
}
/** The editor that tools act on: the header, footer or note being edited, or else the document. */
export const target = () => (app.session && !app.session.closed ? app.session.ed : app.doc ? app.doc.ed : null);
export const mainEd = () => (app.doc ? app.doc.ed : null);
/** Run an editor command on the active editor. */
export function run(cmd, focus = true) {
  const ed = target();
  return ed ? ed.exec(cmd, focus) : false;
}

const listeners = new Map();
export function on(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); }
export function emit(name, data) { for (const fn of listeners.get(name) || []) { try { fn(data); } catch (err) { console.error(err); } } }

// One repaint of the tools per frame, however many things changed.
let pending = 0;
export function refresh() {
  if (pending) return;
  pending = requestAnimationFrame(() => { pending = 0; emit('refresh'); });
}
export const author = () => app.settings.author || 'Author';
export const initialsOf = (name) => (app.settings.initials || String(name || '').split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 3).toUpperCase() || 'A');
export const newId = (p = 'c') => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
export const isMac = () => app.platform === 'darwin' || (app.platform === 'web' && /Mac|iPhone|iPad/.test(navigator.platform || ''));
export const modKey = () => (isMac() ? '⌘' : 'Ctrl+');
