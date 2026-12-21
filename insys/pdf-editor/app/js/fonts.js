// Fonts for text. Three sources:
//   - the three standard PDF fonts (ids "sans", "serif", "mono"), which need no font file;
//   - the fonts that ship with the app (ids "g:<name>"), copied into vendor/fonts at install time;
//   - the fonts installed on this computer (ids "sys:<family>"), such as Times New Roman.
// This module answers both "how is this shown on screen" and "which font file goes into the
// PDF", so that what is saved matches what was typed.

export const LINE_HEIGHT = 1.2;

const STD = {
  sans: { name: 'Helvetica', css: 'Helvetica, Arial, "Liberation Sans", sans-serif', baseline: 0.945 },
  serif: { name: 'Times', css: '"Times New Roman", Times, "Liberation Serif", serif', baseline: 0.94 },
  mono: { name: 'Courier', css: '"Courier New", Courier, "Liberation Mono", monospace', baseline: 0.87 },
};
const GENERIC = { sans: 'sans-serif', serif: 'serif', mono: 'monospace', hand: 'cursive' };

const included = new Map();   // id -> { id, name, kind, like, files: { r, b, i, bi } }
const system = new Map();     // family -> { r, b, i, bi } of FontData
const screenLoads = new Map(); // "g:id|style" -> Promise
const fileLoads = new Map();   // "id|style" -> Promise<{ key, bytes, subset } | null>
const baselines = new Map();
const listeners = new Set();
let systemState = 'unknown';  // unknown | loading | ready | unavailable
let systemPromise = null;

export const onFontsChanged = (fn) => listeners.add(fn);
const changed = () => { baselines.clear(); for (const fn of listeners) { try { fn(); } catch { /* a listener must not break font loading */ } } };

export const isStandard = (id) => !id || Object.hasOwn(STD, id);
export const styleOf = (o) => `${o.bold ? 'b' : ''}${o.italic ? 'i' : ''}` || 'r';
/** The closest style a family really has: PDFs cannot fake bold or italic, so neither does the screen. */
const pick = (have, style) => ({ r: ['r'], b: ['b', 'r'], i: ['i', 'r'], bi: ['bi', 'b', 'i', 'r'] }[style].find((s) => have[s]) || Object.keys(have)[0]);

export async function initFonts() {
  try {
    const res = await fetch('vendor/fonts/fonts.json');
    for (const f of await res.json()) included.set(f.id, f);
  } catch { /* the app still works with the standard fonts */ }
  changed();
}

/** Ask the computer for its installed fonts. Safe to call often; it only asks once it has worked. */
export function loadSystemFonts() {
  if (systemState === 'ready' || systemState === 'loading') return systemPromise;
  if (typeof window.queryLocalFonts !== 'function') { systemState = 'unavailable'; return Promise.resolve(); }
  systemState = 'loading';
  systemPromise = (async () => {
    try {
      const faces = await window.queryLocalFonts();
      const plain = (s) => String(s || '').trim().toLowerCase();
      const STYLE = { '': 'r', regular: 'r', roman: 'r', normal: 'r', book: 'r', plain: 'r', bold: 'b', italic: 'i', oblique: 'i', 'bold italic': 'bi', 'bold oblique': 'bi' };
      const firsts = new Map();
      for (const face of faces) {
        if (!face.family || face.family.startsWith('.')) continue; // names starting with a dot are the system's private fonts
        if (!firsts.has(face.family)) firsts.set(face.family, face);
        const style = STYLE[plain(face.style)];
        if (!style) continue;
        if (!system.has(face.family)) system.set(face.family, {});
        system.get(face.family)[style] ||= face;
      }
      // A family with no plain style at all (only "Light", "Condensed" and so on) is offered through its first face.
      for (const [family, face] of firsts) if (!system.has(family)) system.set(family, { r: face });
      for (const [family, set] of system) if (!set.r) set.r = set.b || set.i || set.bi || firsts.get(family);
      systemState = 'ready';
    } catch {
      systemState = 'unknown'; // not allowed yet (it needs a click first): try again next time
    }
    changed();
  })();
  return systemPromise;
}
export const systemFontsState = () => systemState;

/** Every font on offer, in the groups the picker shows. */
export function fontGroups() {
  const byName = (a, b) => a.name.localeCompare(b.name);
  return [
    { label: 'Standard', fonts: Object.entries(STD).map(([id, f]) => ({ id, name: f.name })) },
    { label: 'Included with the app', fonts: [...included.values()].map((f) => ({ id: `g:${f.id}`, name: f.name, like: f.like })).sort(byName) },
    { label: 'On this computer', fonts: [...system.keys()].map((family) => ({ id: `sys:${family}`, name: family })).sort(byName) },
  ];
}
export function fontName(id) {
  if (isStandard(id)) return (STD[id] || STD.sans).name;
  if (id.startsWith('g:')) return included.get(id.slice(2))?.name || 'Helvetica';
  return id.slice(4);
}
/** Is this a font this app can show right now? (A saved choice may name a font another computer had.) */
export function fontKnown(id) {
  if (isStandard(id)) return true;
  if (id.startsWith('g:')) return included.has(id.slice(2));
  return systemState !== 'ready' || system.has(id.slice(4));
}

const quote = (family) => `"${String(family).replace(/["\\]/g, '')}"`;
export function cssFamily(id) {
  if (isStandard(id)) return (STD[id] || STD.sans).css;
  if (id.startsWith('g:')) {
    const f = included.get(id.slice(2));
    return f ? `${quote(`InSys ${f.name}`)}, ${GENERIC[f.kind] || 'sans-serif'}` : STD.sans.css;
  }
  return `${quote(id.slice(4))}, sans-serif`;
}
export const cssFont = (o, size = o.size) => `${o.italic ? 'italic ' : ''}${o.bold ? 'bold ' : ''}${size}px ${cssFamily(o.font)}`;

let measureCtx = null;
export function textContext() {
  if (!measureCtx) {
    measureCtx = new OffscreenCanvas(4, 4).getContext('2d');
    try { measureCtx.fontKerning = 'none'; } catch { /* older engines */ }
  }
  return measureCtx;
}

/** Distance from the top of a line to its baseline, as a fraction of the font size. */
export function baselineOf(o) {
  if (isStandard(o.font)) return (STD[o.font] || STD.sans).baseline;
  const font = cssFont(o, 100);
  if (!baselines.has(font)) {
    const ctx = textContext();
    ctx.font = font;
    const m = ctx.measureText('Hg');
    const up = m.fontBoundingBoxAscent, down = m.fontBoundingBoxDescent;
    // The same place a text box puts it: the font's own height, centred in the line.
    baselines.set(font, Number.isFinite(up + down) && up + down > 0 ? ((LINE_HEIGHT * 100 - (up + down)) / 2 + up) / 100 : 0.94);
  }
  return baselines.get(font);
}

/** Make sure the font for this text is ready to draw on screen. Resolves at once for fonts that need no loading. */
export function screenReady(o) {
  const id = o.font;
  if (isStandard(id) || !id.startsWith('g:')) return Promise.resolve();
  const f = included.get(id.slice(2));
  if (!f) return Promise.resolve();
  const style = pick(f.files, styleOf(o));
  const key = `${id}|${style}`;
  if (!screenLoads.has(key)) {
    const face = new FontFace(`InSys ${f.name}`, `url(vendor/fonts/${f.files[style]})`, { weight: style.includes('b') ? '700' : '400', style: style.includes('i') ? 'italic' : 'normal' });
    document.fonts.add(face);
    screenLoads.set(key, face.load().then(() => changed(), () => { /* shown in a fallback font instead */ }));
  }
  return screenLoads.get(key);
}
/** Load the regular style of every included font (used to preview them in the picker). */
export const previewAll = () => Promise.all([...included.keys()].map((id) => screenReady({ font: `g:${id}` })));

// ---- font files for saving -----------------------------------------------------------
/** Write one font as a font file of its own: out of a collection (.ttc), or leaving some tables out. */
function extractFace(font, source, skip = []) {
  const tables = Object.values(font.directory.tables).filter((t) => !skip.includes(t.tag)).sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const n = tables.length;
  let size = 12 + 16 * n;
  for (const t of tables) size += (t.length + 3) & ~3;
  const out = new Uint8Array(size), dv = new DataView(out.buffer);
  dv.setUint32(0, font.directory.tables['CFF '] ? 0x4f54544f : 0x00010000);
  const e = Math.floor(Math.log2(n));
  dv.setUint16(4, n); dv.setUint16(6, 2 ** e * 16); dv.setUint16(8, e); dv.setUint16(10, n * 16 - 2 ** e * 16);
  let pos = 12 + 16 * n;
  tables.forEach((t, i) => {
    const at = 12 + 16 * i;
    for (let c = 0; c < 4; c++) dv.setUint8(at + c, t.tag.charCodeAt(c));
    dv.setUint32(at + 4, t.checkSum >>> 0); dv.setUint32(at + 8, pos); dv.setUint32(at + 12, t.length);
    out.set(source.subarray(t.offset, t.offset + t.length), pos);
    pos += (t.length + 3) & ~3;
  });
  return out;
}

/** Small ready-made pictures of the letters, kept beside the outlines for tiny sizes on old screens. */
const BITMAP_STRIKES = ['EBLC', 'EBDT', 'EBSC'];
/** Tables that make a font draw in colour. Such letters cannot be stored as plain text and look the same. */
const COLOUR_TABLES = ['COLR', 'sbix', 'CBDT', 'CBLC', 'SVG '];

/**
 * Get a font file ready to go into a PDF, or return null when it cannot go in as it is
 * (its text is then saved as a picture, so that saving never depends on the font).
 *   - no outlines at all (a picture-only font), outlines of a kind the PDF writer cannot cut down,
 *     or letters drawn in colour: null;
 *   - the maker does not allow embedding: null;
 *   - a font with outlines that also carries small bitmaps (Calibri, Cambria, many Windows fonts):
 *     the bitmaps are left out. With them present the PDF writer reads the bitmaps instead of the
 *     outlines and saving fails with "Cannot decode glyph 0".
 */
export function prepareFontFile(bytes, { key, style = 'r', face = null } = {}) {
  const fontkit = globalThis.fontkit;
  let font = fontkit.create(bytes);
  let rebuilt = false;
  if (font.fonts) { // a collection: take the face that was asked for
    font = (face && (font.fonts.find((f) => f.postscriptName === face.postscriptName) || font.fonts.find((f) => f.fullName === face.fullName))) || font.fonts[0];
    rebuilt = true;
  }
  const tables = font.directory.tables;
  if (!tables.glyf && !tables['CFF ']) return null;
  if (tables.glyf && !tables.loca) return null;
  if (COLOUR_TABLES.some((t) => tables[t])) return null;
  const rules = (font['OS/2'] && font['OS/2'].fsType) || {};
  if (rules.noEmbedding || rules.bitmapOnly) return null; // the font's maker does not allow it inside documents
  // A "variable" font holds every weight in one file, and only its plain style can be copied out reliably.
  if (tables.fvar && style !== 'r') return null;
  const skip = BITMAP_STRIKES.filter((t) => tables[t]);
  if (rebuilt || skip.length) bytes = extractFace(font, bytes, skip);
  return { key, bytes, subset: !rules.noSubsetting };
}

async function systemFile(family, style) {
  const set = system.get(family);
  if (!set) return null;
  const used = pick(set, style);
  const face = set[used];
  const bytes = new Uint8Array(await (await face.blob()).arrayBuffer());
  return prepareFontFile(bytes, { key: `sys:${family}|${used}`, style: used, face });
}

/**
 * The font file to put into a PDF for this text, or null when there is none to use
 * (standard fonts need none; a font that cannot be embedded is saved as a picture of the text).
 */
export function fontFile(o) {
  const id = o.font;
  if (isStandard(id)) return Promise.resolve(null);
  const style = styleOf(o);
  const key = `${id}|${style}`;
  if (!fileLoads.has(key)) {
    fileLoads.set(key, (async () => {
      if (id.startsWith('g:')) {
        const f = included.get(id.slice(2));
        if (!f) return null;
        const used = pick(f.files, style);
        const res = await fetch(`vendor/fonts/${f.files[used]}`);
        if (!res.ok) return null;
        return prepareFontFile(new Uint8Array(await res.arrayBuffer()), { key: `${id}|${used}`, style: 'r' });
      }
      if (systemState !== 'ready') await loadSystemFonts();
      if (systemState !== 'ready') { queueMicrotask(() => fileLoads.delete(key)); return null; } // ask again once the list is available
      return systemFile(id.slice(4), style);
    })().catch(() => null));
  }
  return fileLoads.get(key);
}

/** Let go of the font files read so far (they are read again when next needed). */
export const forgetFontFiles = () => fileLoads.clear();

/** Writing systems whose letters join or reorder: these are saved as a picture so they stay correct. */
export const needsShaping = (text) => /[\u0590-\u08ff\u0900-\u109f\u1780-\u18af\ufb1d-\ufdff\ufe70-\ufeff]/.test(text);
