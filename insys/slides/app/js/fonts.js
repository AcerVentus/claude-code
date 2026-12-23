// Fonts. Two sources: the families that ship with the app (copied into vendor/fonts at
// install time), and the fonts installed on this computer. A presentation names its fonts by
// family ("Calibri"); when that family is not here, a look-alike that ships with the app is
// used (see STAND_INS in render/text.js), so lines break in the same places.
import { fontStack } from './render/text.js';
import { walkShapes } from './core/model.js';

const included = new Map();   // lower-case family -> { id, name, kind, like, files }
let system = [];              // family names on this computer
let systemState = 'unknown';  // unknown | loading | ready | unavailable
let systemPromise = null;
const listeners = new Set();
export const onFontsChanged = (fn) => listeners.add(fn);
const changed = () => { for (const fn of listeners) { try { fn(); } catch { /* a listener must not break font loading */ } } };

// How tall a single line of a font is, as a multiple of its size. Slides are drawn with this
// number, so that a line is as tall here as the font's own measures say (as PowerPoint does it).
let probe = null;
const ratios = new Map();
export function lineRatio(name) {
  const key = String(name || 'Arial');
  if (ratios.has(key)) return ratios.get(key);
  if (!probe) {
    probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:nowrap;font-size:100px;line-height:normal;padding:0;border:0;';
    probe.textContent = 'Hxg';
    document.body.append(probe);
  }
  probe.style.fontFamily = fontStack(key);
  const h = probe.getBoundingClientRect().height;
  const r = h > 50 && h < 400 ? Math.round(h) / 100 : 1.2;
  ratios.set(key, r);
  return r;
}
const forget = () => ratios.clear();

const STYLE = { r: { weight: '400', style: 'normal' }, b: { weight: '700', style: 'normal' }, i: { weight: '400', style: 'italic' }, bi: { weight: '700', style: 'italic' } };
/** Load the included fonts into a page (the main window, or the window of the show). */
export async function initFonts(doc = document, base = 'vendor/fonts/') {
  let list = [];
  try { list = await (await fetch(`${base}fonts.json`)).json(); } catch { /* the app still works with the computer's own fonts */ }
  const loads = [];
  for (const f of list) {
    if (doc === document) included.set(f.name.toLowerCase(), f);
    for (const [key, file] of Object.entries(f.files || {})) {
      if (!STYLE[key]) continue;
      const View = doc.defaultView || window;
      const face = new View.FontFace(f.name, `url("${base}${file}")`, STYLE[key]);
      doc.fonts.add(face);
      // the fonts every slide may fall back on are fetched at once; the rest when first used
      if (/^(Arimo|Tinos|Cousine|Carlito|Caladea)$/.test(f.name)) loads.push(face.load().catch(() => {}));
    }
  }
  if (doc === document) doc.fonts.addEventListener('loadingdone', () => { forget(); changed(); });
  await Promise.race([Promise.allSettled(loads), new Promise((r) => setTimeout(r, 4000))]);
  if (doc === document) { forget(); changed(); }
}
/** The @font-face rules for a set of font names, with the font files inside them: for a picture that must stand alone. */
export async function embeddedFontCss(names) {
  let css = '';
  const want = new Set();
  for (const n of names) for (const part of fontStack(n).split(',')) want.add(part.replace(/"/g, '').trim().toLowerCase());
  for (const key of want) {
    const f = included.get(key);
    if (!f) continue;
    for (const [style, file] of Object.entries(f.files || {})) {
      if (!STYLE[style]) continue;
      try {
        const buf = new Uint8Array(await (await fetch(`vendor/fonts/${file}`)).arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        css += `@font-face{font-family:"${f.name}";src:url(data:font/ttf;base64,${btoa(bin)});font-weight:${STYLE[style].weight};font-style:${STYLE[style].style}}`;
      } catch { /* a font that cannot be read is left out: the picture falls back on another */ }
    }
  }
  return css;
}

/** Make sure the fonts a presentation uses are ready before it is drawn, so its text does not shift afterwards. */
export async function ensureFonts(names, ms = 2500, doc = document) {
  const loads = [];
  for (const name of new Set(names.filter(Boolean))) {
    const family = fontStack(name);
    for (const style of ['', 'bold ', 'italic ', 'italic bold ']) { try { loads.push(doc.fonts.load(`${style}16px ${family}`)); } catch { /* a name the browser cannot parse */ } }
  }
  await Promise.race([Promise.allSettled(loads), new Promise((r) => setTimeout(r, ms))]);
  if (doc === document) forget();
}

/** Every font family a deck names: its themes' fonts and the fonts set on text. */
export function deckFonts(deck) {
  const out = new Set();
  for (const t of Object.values(deck.themes)) { if (t.fonts) { out.add(t.fonts.major.latin); out.add(t.fonts.minor.latin); } }
  const fromRp = (rp) => { if (rp && rp.font && !rp.font.startsWith('+')) out.add(rp.font); };
  const fromBody = (body) => {
    if (!body) return;
    for (const lvl of Object.values(body.lst || {})) fromRp(lvl && lvl.rp);
    for (const p of body.paras) { fromRp(p.end); fromRp(p.def); for (const r of p.runs) fromRp(r.rp); if (p.pr && p.pr.buFont && p.pr.buFont.face) out.add(p.pr.buFont.face); }
  };
  for (const table of [deck.slides, deck.layouts, deck.masters]) {
    for (const c of Object.values(table)) {
      walkShapes(c.shapes, (s) => { fromBody(s.text); if (s.kind === 'tbl') for (const r of s.rows) for (const cell of r.cells) fromBody(cell.text); });
      for (const st of Object.values(c.txStyles || {})) for (const lvl of Object.values(st || {})) fromRp(lvl && lvl.rp);
    }
  }
  out.delete(undefined); out.delete('');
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

/** Every font on offer, in the groups the picker shows. `used` are the families the open presentation names. */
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
  const m = /^"[^"]*",\s*"([^"]+)"/.exec(fontStack(name));
  return m ? m[1] : null;
}
export const isIncluded = (name) => included.has(String(name || '').toLowerCase());
export const cssFamily = (name) => fontStack(name);
