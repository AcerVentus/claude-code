// What the whole window shares: the open presentations, the settings, and a small notice
// board that lets the parts of the window tell each other that something changed.
import { native } from './platform.js';
import { containerOf } from './core/model.js';

const KEY = 'insys-slides-settings';
const usLetter = () => /^(en-US|en-CA|es-MX|es-US|fr-CA|en-PH)$/i.test(navigator.language || '');
const defaults = () => ({
  theme: 'system', side: true, sideTab: 'slides', notes: false, panel: false, grid: false, guides: false, snap: true,
  units: usLetter() ? 'in' : 'cm', paper: usLetter() ? 'Letter' : 'A4', author: '',
  guideLines: { v: [0.5], h: [0.5] },      // where the guides are, as parts of the slide's width and height
  pen: '#e5322d', highlighter: '#ffd43b', newTheme: 'paper', recentColors: [],
});
function load() {
  const d = defaults();
  try { return { ...d, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return d; }
}

export const app = {
  docs: [],          // every open presentation
  doc: null,         // the one on screen
  settings: load(),
  native,
  platform: 'web',
  version: '',
  windowId: 0,
  tool: 'select',    // the tool in use: select, hand, text, shape, line, connector, table
  toolArg: null,     // which shape or line the tool draws
  clip: null,        // what was copied inside the app: { kind: 'shapes' | 'slides', ... }
  painter: null,     // formatting picked up by the format painter
  show: null,        // the show that is running
};
export function saveSettings(patch = {}) {
  Object.assign(app.settings, patch);
  try { localStorage.setItem(KEY, JSON.stringify(app.settings)); } catch { /* private window: settings last for this run only */ }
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
export const newId = (p = 'd') => `${p}${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
export const isMac = () => app.platform === 'darwin' || (app.platform === 'web' && /Mac|iPhone|iPad/.test(navigator.platform || ''));
export const modKey = () => (isMac() ? '⌘' : 'Ctrl+');

// ---- the presentation on screen -----------------------------------------------------------------
/** What is being edited: { kind: 'slide' | 'layout' | 'master', id }. */
export const refNow = (doc = app.doc) => (!doc ? null : doc.view.mode === 'master' ? doc.view.masterRef : { kind: 'slide', id: doc.view.slideId });
/** The slide (or layout, or master) on the editing surface. */
export const containerNow = (doc = app.doc) => (doc ? containerOf(doc.deck, refNow(doc)) : null);
export const partNow = (doc = app.doc) => { const r = refNow(doc); return r ? `${r.kind}:${r.id}` : null; };
/** The number of the slide on screen, counted from 1 (0 in the master view). */
export const slideNumber = (doc = app.doc) => (doc && doc.view.mode !== 'master' ? doc.deck.order.indexOf(doc.view.slideId) + 1 : 0);

/**
 * Change the presentation on screen as one step that can be undone. `parts` defaults to the slide
 * being edited. Everything on screen that shows the changed parts redraws by itself (see docs.js).
 */
export function edit(label, fn, { parts = null, merge = null, doc = app.doc } = {}) {
  if (!doc) return undefined;
  return doc.history.edit(label, parts || [partNow(doc)], fn, { merge });
}
