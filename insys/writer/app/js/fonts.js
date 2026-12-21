// Fonts. Two sources: the families that ship with the app (copied into vendor/fonts at
// install time), and the fonts installed on this computer. A document names its fonts by
// family ("Arial"); when that family is not here, a look-alike that ships with the app is
// used (see STAND_INS in core/css.js), so lines and pages still break in the same places.
import { setLineMeasure, forgetLineRatios, fontCss } from './core/css.js';

const included = new Map();   // lower-case family -> { id, name, kind, like }
let system = [];              // family names on this computer
let systemState = 'unknown';  // unknown | loading | ready | unavailable
let systemPromise = null;
const listeners = new Set();
export const onFontsChanged = (fn) => listeners.add(fn);
const changed = () => { for (const fn of listeners) { try { fn(); } catch { /* a listener must not break font loading */ } } };

// How tall a single line of a font is, as a multiple of its size.
let probe = null;
function measure(cssFamily) {
  if (!probe) {
    probe = document.createElement('div');
    probe.style.cssText = 'position: absolute; left: -9999px; top: 0; visibility: hidden; white-space: nowrap; font-size: 100px; line-height: normal; padding: 0; border: 0;';
    probe.textContent = 'Hxg';
    document.body.append(probe);
  }
  probe.style.fontFamily = cssFamily;
  const h = probe.getBoundingClientRect().height;
  return h > 50 && h < 400 ? Math.round(h) / 100 : 1.15;
}

export async function initFonts() {
  setLineMeasure(measure);
  try {
    const res = await fetch('vendor/fonts/fonts.json');
    const list = await res.json();
    const STYLE = { r: { weight: '400', style: 'normal' }, b: { weight: '700', style: 'normal' }, i: { weight: '400', style: 'italic' }, bi: { weight: '700', style: 'italic' } };
    for (const f of list) {
      included.set(f.name.toLowerCase(), f);
      for (const [key, file] of Object.entries(f.files || {})) {
        if (!STYLE[key]) continue;
        document.fonts.add(new FontFace(f.name, `url("vendor/fonts/${file}")`, STYLE[key]));
      }
    }
  } catch { /* the app still works with the computer's own fonts */ }
  document.fonts.addEventListener('loadingdone', () => { forgetLineRatios(); changed(); });
  changed();
}

/** Make sure the fonts a document uses are ready before it is drawn, so its pages do not shift afterwards. */
export async function ensureFonts(names, ms = 2500) {
  const loads = [];
  for (const name of new Set(names.filter(Boolean))) {
    const family = fontCss(name);
    for (const style of ['', 'bold ', 'italic ', 'italic bold ']) { try { loads.push(document.fonts.load(`${style}16px ${family}`)); } catch { /* a name the browser cannot parse */ } }
  }
  await Promise.race([Promise.allSettled(loads), new Promise((r) => setTimeout(r, ms))]);
  forgetLineRatios();
}

/** Every font family a document (as JSON) names. */
export function docFonts(json) {
  const out = new Set();
  const a = json.attrs || {};
  if (a.defaults && a.defaults.rPr && a.defaults.rPr.font) out.add(a.defaults.rPr.font);
  for (const st of Object.values(a.styles || {})) if (st.rPr && st.rPr.font) out.add(st.rPr.font);
  const walk = (node) => {
    if (node.marks) for (const m of node.marks) if (m.type === 'font' && m.attrs && m.attrs.family) out.add(m.attrs.family);
    if (node.content) for (const c of node.content) walk(c);
    if (node.attrs) {
      for (const kind of ['headers', 'footers']) { const set = node.attrs[kind]; if (set) for (const blocks of Object.values(set)) if (Array.isArray(blocks)) blocks.forEach(walk); }
      if (node.type === 'note' && Array.isArray(node.attrs.content)) node.attrs.content.forEach(walk);
    }
  };
  walk(json);
  if (!out.size) out.add('Arial');
  return [...out];
}

/** Ask the computer for its installed fonts. Safe to call often; it only asks once it has worked. */
export function loadSystemFonts() {
  if (systemState === 'ready' || systemState === 'loading') return systemPromise;
  if (typeof window.queryLocalFonts !== 'function') { systemState = 'unavailable'; return Promise.resolve(); }
  systemState = 'loading';
  systemPromise = (async () => {
    try {
      const faces = await window.queryLocalFonts();
      const names = new Set();
      for (const face of faces) if (face.family && !face.family.startsWith('.')) names.add(face.family); // a leading dot marks the system's private fonts
      system = [...names].sort((x, y) => x.localeCompare(y));
      systemState = 'ready';
    } catch {
      systemState = 'unknown'; // not allowed yet (it needs a click first): try again next time
    }
    changed();
  })();
  return systemPromise;
}
export const systemFontsState = () => systemState;

/** Every font on offer, in the groups the picker shows. `used` are the families the open document names. */
export function fontGroups(used = []) {
  const byName = (x, y) => x.name.localeCompare(y.name);
  const inc = [...included.values()].map((f) => ({ name: f.name, like: f.like })).sort(byName);
  const known = new Set([...inc.map((f) => f.name.toLowerCase()), ...system.map((n) => n.toLowerCase())]);
  const doc = [...new Set(used)].filter((n) => n && !known.has(n.toLowerCase())).map((name) => ({ name, like: standInFor(name) })).sort(byName);
  return [
    ...(doc.length ? [{ label: 'In this document', fonts: doc }] : []),
    { label: 'Included with the app', fonts: inc },
    { label: 'On this computer', fonts: system.map((name) => ({ name })), system: true },
  ];
}
function standInFor(name) {
  const m = /^"[^"]*",\s*"([^"]+)"/.exec(fontCss(name));
  return m ? m[1] : null;
}
export const isIncluded = (name) => included.has(String(name || '').toLowerCase());
export const cssFamily = (name) => fontCss(name);
