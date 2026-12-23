// The deck in memory, and the rules by which a slide gets what it does not say itself from its
// layout, the layout from its master, and the master from the theme.
//
// A deck is plain data (it can be copied with structuredClone), apart from `media` and `pkg`,
// which hold bytes and are never changed, only added to:
//
//   deck = { meta, order: [slideId], slides: {id: slide}, layouts: {id: layout},
//            masters: {id: master}, themes: {id: theme}, media: Map, pkg: Map }
//
// Lengths are EMU, angles degrees, font sizes points (see units.js).
import { scheme, rgb, resolveColor } from './units.js';

export const SLIDE_SIZES = [
  { id: '16:9', label: 'Widescreen (16:9)', w: 12192000, h: 6858000, type: null },
  { id: '4:3', label: 'Standard (4:3)', w: 9144000, h: 6858000, type: 'screen4x3' },
  { id: '16:10', label: 'Widescreen (16:10)', w: 10972800, h: 6858000, type: 'screen16x10' },
  { id: 'A4', label: 'A4 paper (landscape)', w: 10692000, h: 7560000, type: 'A4' },
  { id: 'Letter', label: 'Letter paper (landscape)', w: 10058400, h: 7772400, type: 'letter' },
];
export const MIN_SIZE = 914400;       // one inch, the smallest slide side PowerPoint takes
export const MAX_SIZE = 51206400;     // 56 inches, the largest

/** The kinds of placeholder and what they are called on screen. */
export const PLACEHOLDERS = {
  title: 'Title', ctrTitle: 'Title', subTitle: 'Subtitle', body: 'Text', obj: 'Content', pic: 'Picture', tbl: 'Table', chart: 'Chart',
  dgm: 'Diagram', media: 'Media', clipArt: 'Picture', dt: 'Date', ftr: 'Footer', sldNum: 'Slide number', hdr: 'Header', sldImg: 'Slide image',
};
export const isTitleType = (t) => t === 'title' || t === 'ctrTitle';
const isOtherType = (t) => t === 'dt' || t === 'ftr' || t === 'sldNum' || t === 'hdr';
/** The text shown in an empty placeholder while editing. */
export function promptFor(ph) {
  const t = (ph && ph.type) || 'obj';
  if (isTitleType(t)) return 'Click to add a title';
  if (t === 'subTitle') return 'Click to add a subtitle';
  if (t === 'pic' || t === 'clipArt') return 'Drop a picture here';
  if (t === 'dt') return 'Date';
  if (t === 'ftr') return 'Footer';
  if (t === 'sldNum') return '‹#›';
  return 'Click to add text';
}

// ---- making things ----------------------------------------------------------------------------
export function emptyDeck() {
  return {
    meta: {
      size: { w: 12192000, h: 6858000, type: null }, notesSize: { w: 6858000, h: 9144000 }, firstSlideNum: 1,
      kind: 'pptx', title: '', author: '', nextId: 1, nextFileId: 256, defaultText: {}, lang: 'en-GB', rtl: false,
      tok: Math.random().toString(36).slice(2, 8) || 'k',   // marks relationship ids inside kept pieces of a file (see pptx-read.js)
    },
    order: [], slides: {}, layouts: {}, masters: {}, themes: {},
    media: new Map(),   // media id -> { bytes: Uint8Array, type: 'image/png', ext: 'png', name }
    pkg: new Map(),     // parts of the file the deck was opened from, as they were: path -> Uint8Array
    raw: new Map(),     // pieces of that file kept as text: key -> xml (see pptx-read.js)
    rels: [],           // what the @@n@@ markers in such pieces point at: { type, target, mode }
    ctypes: { defaults: {}, overrides: {} },   // the content types the file gave its parts
    tableStyles: {},    // table styles the file defines: id -> style
  };
}
export const newId = (deck, prefix) => `${prefix}${deck.meta.nextId++}`;
export const para = (text = '', pr = {}, rp = {}) => ({ pr, runs: text ? [{ t: 'r', text, rp: { ...rp } }] : [], end: { ...rp } });
export const textBody = (paras = [para()], props = {}) => ({ props, lst: {}, paras });

/** Call fn(shape, parentList, index, depth) for every shape of a list, the ones inside groups too. */
export function walkShapes(shapes, fn, depth = 0) {
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    if (fn(s, shapes, i, depth) === false) return false;
    if (s.kind === 'grp' && walkShapes(s.children, fn, depth + 1) === false) return false;
  }
  return true;
}
/** Find a shape by its id anywhere in a slide (or layout, or master). Returns { shape, list, index, group } or null. */
export function findShape(container, id) {
  let found = null;
  const look = (list, group) => {
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) { found = { shape: list[i], list, index: i, group }; return true; }
      if (list[i].kind === 'grp' && look(list[i].children, list[i])) return true;
    }
    return false;
  };
  look(container.shapes, null);
  return found;
}
export function nextShapeId(container) {
  let max = 1;
  walkShapes(container.shapes, (s) => { if (s.id > max) max = s.id; });
  return max + 1;
}
/** Give every shape of a copied list ids that are free in `container`. Returns old id -> new id. */
export function renumber(shapes, container) {
  let next = nextShapeId(container);
  const map = new Map();
  walkShapes(shapes, (s) => { map.set(s.id, next); s.id = next++; });
  walkShapes(shapes, (s) => {
    if (s.kind !== 'cxn') return;
    for (const end of ['st', 'end']) if (s[end]) { if (map.has(s[end].id)) s[end].id = map.get(s[end].id); else delete s[end]; }
  });
  return map;
}

// ---- where a thing sits -----------------------------------------------------------------------
/** { kind: 'slide' | 'layout' | 'master', id } to the object itself. */
export const containerOf = (deck, ref) => (ref ? (ref.kind === 'slide' ? deck.slides : ref.kind === 'layout' ? deck.layouts : deck.masters)[ref.id] || null : null);
export const kindOf = (deck, container) => (container.layoutId !== undefined ? 'slide' : container.masterId !== undefined ? 'layout' : 'master');
export function layoutOf(deck, container) { return container.layoutId !== undefined ? deck.layouts[container.layoutId] || null : null; }
export function masterOf(deck, container) {
  if (container.layoutId !== undefined) { const l = deck.layouts[container.layoutId]; return l ? deck.masters[l.masterId] || null : null; }
  if (container.masterId !== undefined) return deck.masters[container.masterId] || null;
  return container;
}
export function themeOf(deck, container) { const m = masterOf(deck, container); return (m && deck.themes[m.themeId]) || Object.values(deck.themes)[0] || null; }
const DEFAULT_MAP = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink' };
/** What colours mean on this slide: the theme's twelve, and the map from "text 1" and friends to them. */
export function colorCtx(deck, container) {
  const theme = themeOf(deck, container), master = masterOf(deck, container);
  const layout = layoutOf(deck, container);
  const map = container.clrMapOvr || (layout && layout.clrMapOvr) || (master && master.clrMap) || DEFAULT_MAP;
  return { colors: (theme && theme.colors) || {}, map, theme };
}
export const cssColor = (deck, container, color) => resolveColor(color, colorCtx(deck, container));

// ---- placeholders -----------------------------------------------------------------------------
const family = (t) => (isTitleType(t) ? 'title' : isOtherType(t) ? t : 'body');
/** The shape on a layout (or master) that a placeholder takes after. */
export function matchPlaceholder(shapes, ph, onMaster) {
  if (!ph) return null;
  const all = shapes.filter((s) => s.ph);
  const type = ph.type || 'obj';
  if (!onMaster) {
    if (ph.idx != null) { const byIdx = all.find((s) => s.ph.idx === ph.idx); if (byIdx) return byIdx; }
    return all.find((s) => (s.ph.type || 'obj') === type) || (isTitleType(type) ? all.find((s) => isTitleType(s.ph.type)) : null) || null;
  }
  return all.find((s) => (s.ph.type || 'obj') === type) || all.find((s) => family(s.ph.type || 'obj') === family(type)) || null;
}
/** The shapes a placeholder takes after, nearest first: its layout's, then its master's. */
export function inheritance(deck, container, shape) {
  if (!shape.ph) return [];
  const out = [];
  const layout = layoutOf(deck, container), master = masterOf(deck, container);
  if (layout) { const l = matchPlaceholder(layout.shapes, shape.ph, false); if (l) out.push(l); }
  if (master && master !== container) { const m = matchPlaceholder(master.shapes, (out[0] && out[0].ph) || shape.ph, true); if (m) out.push(m); }
  return out;
}
const firstDefined = (list, key) => { for (const o of list) if (o && o[key] !== undefined && o[key] !== null) return o[key]; return undefined; };

/** Where a shape is: its own position and size, or the one of the placeholder it takes after. */
export function boxOf(deck, container, shape) {
  const chain = [shape, ...inheritance(deck, container, shape)];
  const src = chain.find((s) => s.w != null && s.h != null) || shape;
  return { x: src.x || 0, y: src.y || 0, w: src.w || 0, h: src.h || 0, rot: shape.rot ?? src.rot ?? 0, flipH: !!(shape.flipH ?? src.flipH), flipV: !!(shape.flipV ?? src.flipV), own: src === shape };
}

// ---- how a shape is filled and outlined -------------------------------------------------------
const mergeLine = (base, over) => (over ? { ...(base || {}), ...over } : base);
/**
 * The geometry, fill, outline and effects a shape is drawn with, after its placeholder chain
 * and its theme style. `ph` in the results is the colour that stands for "placeholder colour"
 * when the fill or line comes from the theme.
 */
export function lookOf(deck, container, shape) {
  const chain = [shape, ...inheritance(deck, container, shape)];
  const theme = themeOf(deck, container);
  const fmt = (theme && theme.fmt) || {};
  const style = firstDefined(chain, 'style');
  let fill = firstDefined(chain, 'fill'), fillPh = null;
  if (fill === undefined && style && style.fill && style.fill.idx > 0) {
    const idx = style.fill.idx;
    fill = idx >= 1001 ? (fmt.bgFills || [])[idx - 1001] : (fmt.fills || [])[idx - 1];
    fillPh = style.fill.color || null;
  }
  let line, linePh = null;
  if (style && style.line && style.line.idx > 0) { line = (fmt.lines || [])[style.line.idx - 1]; linePh = style.line.color || null; }
  for (let i = chain.length - 1; i >= 0; i--) line = mergeLine(line, chain[i].line);
  let fx = firstDefined(chain, 'fx'), fxPh = null;
  if (fx === undefined && style && style.effect && style.effect.idx > 0) { fx = (fmt.effects || [])[style.effect.idx - 1]; fxPh = style.effect.color || null; }
  const geom = firstDefined(chain, 'geom') || { prst: 'rect' };
  return { geom, fill: fill || null, fillPh, line: line || null, linePh, fx: fx || null, fxPh, style: style || null };
}
/** The background of a slide: { fill, ph } from the slide, else its layout, else its master. */
export function backgroundOf(deck, container) {
  const theme = themeOf(deck, container);
  const fmt = (theme && theme.fmt) || {};
  for (const c of [container, layoutOf(deck, container), masterOf(deck, container)]) {
    if (!c || !c.bg) continue;
    if (c.bg.fill) return { fill: c.bg.fill, ph: null };
    if (c.bg.ref) {
      const idx = c.bg.ref.idx;
      const fill = idx >= 1001 ? (fmt.bgFills || [])[idx - 1001] : idx > 0 ? (fmt.fills || [])[idx - 1] : null;
      return { fill: fill || { t: 'solid', c: c.bg.ref.color || scheme('bg1') }, ph: c.bg.ref.color || null };
    }
  }
  return { fill: { t: 'solid', c: scheme('bg1') }, ph: null };
}

// ---- text -------------------------------------------------------------------------------------
const BODY_DEFAULTS = { wrap: true, anchor: 't', lIns: 91440, tIns: 45720, rIns: 91440, bIns: 45720, autofit: 'none', vert: 'horz', cols: 1, colGap: 0 };
/** How a shape's text box behaves (insets, anchor, wrapping, fit), after its placeholder chain. */
export function bodyPropsOf(deck, container, shape) {
  const chain = [shape, ...inheritance(deck, container, shape)];
  const out = { ...BODY_DEFAULTS };
  for (let i = chain.length - 1; i >= 0; i--) { const t = chain[i].text; if (t && t.props) Object.assign(out, t.props); }
  return out;
}
const mergeLevel = (out, lvl) => { if (!lvl) return; if (lvl.pr) Object.assign(out.pr, lvl.pr); if (lvl.rp) Object.assign(out.rp, lvl.rp); };
/**
 * What a paragraph at a level (0 to 8) of a shape starts from before its own settings:
 * { pr, rp }. Order, weakest first: the deck's default text, the master's title/body/other
 * style, the master placeholder, the layout placeholder, the shape's own list style.
 */
export function levelDefaults(deck, container, shape, level, cell = null) {
  const key = Math.min(9, Math.max(1, level + 1));
  const out = { pr: {}, rp: { sz: 18 } };
  mergeLevel(out, (deck.meta.defaultText || {})[key]);
  const master = masterOf(deck, container);
  const chain = [shape, ...inheritance(deck, container, shape)];
  if (shape.ph && master && master.txStyles) {
    const t = shape.ph.type || 'obj';
    mergeLevel(out, (master.txStyles[isTitleType(t) ? 'title' : isOtherType(t) ? 'other' : 'body'] || {})[key]);
  }
  const style = firstDefined(chain, 'style');
  if (style && style.font && style.font.color) out.rp.fill = { t: 'solid', c: style.font.color };
  if (style && style.font && style.font.idx === 'major') out.rp.font = '+mj-lt';
  for (let i = chain.length - 1; i >= 0; i--) { const t = chain[i].text; if (t && t.lst) mergeLevel(out, t.lst[key]); }
  if (cell) { if (cell.pr) Object.assign(out.pr, cell.pr); if (cell.rp) Object.assign(out.rp, cell.rp); }
  return out;
}
/** A typeface as written ("+mj-lt", "+mn-lt", or a name) to the name of a font. */
export function fontName(deck, container, face) {
  const theme = themeOf(deck, container);
  const fonts = (theme && theme.fonts) || { major: { latin: 'Arial' }, minor: { latin: 'Arial' } };
  if (!face || face === '+mn-lt' || face === '+mn-ea' || face === '+mn-cs') return fonts.minor.latin || 'Arial';
  if (face === '+mj-lt' || face === '+mj-ea' || face === '+mj-cs') return fonts.major.latin || 'Arial';
  return face;
}
export const plainPara = (p) => p.runs.map((r) => (r.t === 'br' ? '\n' : r.text || '')).join('');
export const plainText = (body) => (body ? body.paras.map(plainPara).join('\n') : '');
export const isEmptyText = (body) => !body || body.paras.every((p) => !p.runs.some((r) => r.t === 'br' || (r.text && r.text.length)));
/** The first title of a slide as plain text, or ''. */
/** The number a slide shows in a slide-number field: its place, counted from the presentation's first number. */
export const slideNo = (deck, id) => deck.order.indexOf(id) + (deck.meta.firstSlideNum ?? 1);
export function titleOf(slide) {
  let t = '';
  walkShapes(slide.shapes, (s) => { if (s.ph && isTitleType(s.ph.type) && s.text) { t = plainText(s.text).replace(/\s+/g, ' ').trim(); return false; } return true; });
  return t;
}

const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
const roman = (n) => { let s = ''; for (const [v, r] of ROMAN) while (n >= v) { s += r; n -= v; } return s; };
const alpha = (n) => { let s = ''; while (n > 0) { n--; s = String.fromCharCode(97 + (n % 26)) + s; n = Math.floor(n / 26); } return s; };
export const NUMBER_SCHEMES = [
  ['arabicPeriod', '1. 2. 3.'], ['arabicParenR', '1) 2) 3)'], ['arabicParenBoth', '(1) (2) (3)'], ['arabicPlain', '1 2 3'],
  ['romanUcPeriod', 'I. II. III.'], ['romanLcPeriod', 'i. ii. iii.'], ['alphaUcPeriod', 'A. B. C.'], ['alphaLcPeriod', 'a. b. c.'], ['alphaLcParenR', 'a) b) c)'], ['alphaUcParenR', 'A) B) C)'],
];
/** The marker of the n-th paragraph of a numbered list, for a numbering scheme of the file format. */
export function numberText(schemeName, n) {
  const m = /^(arabic|roman|alpha)(Uc|Lc)?(Period|ParenR|ParenBoth|Plain|Minus)?/.exec(schemeName || 'arabicPeriod') || ['', 'arabic', '', 'Period'];
  let core = m[1] === 'roman' ? roman(n) : m[1] === 'alpha' ? alpha(n) : String(n);
  if (m[2] === 'Uc') core = core.toUpperCase();
  const st = m[3] || (m[1] === 'arabic' && !m[3] ? 'Plain' : 'Period');
  return st === 'ParenR' ? `${core})` : st === 'ParenBoth' ? `(${core})` : st === 'Minus' ? `${core}-` : st === 'Plain' ? core : `${core}.`;
}
/**
 * The marker in front of each paragraph of a text: [{ text, auto }] or null per paragraph.
 * `effPr(i)` gives the paragraph's settings after everything it takes after. A numbered list
 * goes on counting at its level until a paragraph higher up, or another kind of marker, ends it.
 */
export function markers(body, effPr) {
  const counters = [];
  return body.paras.map((p, i) => {
    const pr = effPr(i);
    const lvl = pr.lvl || 0;
    counters.length = Math.min(counters.length, lvl + 1);
    const bu = pr.bu;
    if (!bu || bu.t === 'none') { counters[lvl] = null; return null; }
    if (bu.t === 'char') { counters[lvl] = null; return { text: bu.char || '•', auto: false }; }
    if (bu.t === 'auto') {
      const c = counters[lvl];
      const start = bu.startAt || 1;
      const n = c && c.scheme === bu.scheme && c.start === start ? c.n + 1 : start;
      counters[lvl] = { scheme: bu.scheme, start, n };
      return { text: numberText(bu.scheme, n), auto: true };
    }
    counters[lvl] = null;
    return { text: '•', auto: false };
  });
}

// ---- new shapes -------------------------------------------------------------------------------
/** A text box as PowerPoint makes one: no fill, no outline, the box as tall as its text. */
export function newTextBox(id, x, y, w, h, text = '') {
  return { kind: 'sp', id, name: `TextBox ${id}`, x, y, w, h, txBox: true, geom: { prst: 'rect' }, fill: { t: 'none' }, text: textBody([para(text)], { wrap: true, autofit: 'shape' }) };
}
/** A shape in the theme's first accent colour with centred light text. */
export function newShape(id, prst, x, y, w, h) {
  const base = { kind: 'sp', id, name: `${prst[0].toUpperCase()}${prst.slice(1)} ${id}`, x, y, w, h, geom: { prst } };
  if (/^(line|straightConnector1|bentConnector3|curvedConnector3|arc)$/.test(prst) || /^(left|right)(Bracket|Brace)$|^(bracket|brace)Pair$/.test(prst)) {
    return { ...base, fill: { t: 'none' }, line: { fill: { t: 'solid', c: scheme('tx1') }, w: 19050 } };
  }
  return {
    ...base, fill: { t: 'solid', c: scheme('accent1') }, line: { fill: { t: 'none' } },
    text: { props: { anchor: 'ctr' }, lst: {}, paras: [{ pr: { algn: 'ctr' }, runs: [], end: { fill: { t: 'solid', c: scheme('lt1') } } }] },
  };
}
export function newConnector(id, prst, x, y, w, h, flipH = false, flipV = false) {
  return { kind: 'cxn', id, name: `Connector ${id}`, x, y, w, h, flipH, flipV, geom: { prst }, line: { fill: { t: 'solid', c: scheme('tx1') }, w: 12700 } };
}
export function newPicture(id, media, x, y, w, h, name = '') {
  return { kind: 'pic', id, name: name || `Picture ${id}`, x, y, w, h, media, geom: { prst: 'rect' } };
}
export const BLACK = rgb('000000');
/** The table style new tables get: PowerPoint's "Medium Style 2 - Accent 1", which every version of it knows by this id. */
export const DEFAULT_TABLE_STYLE = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}';
/** A table of rows x cols, in the look PowerPoint's "medium style 2" gives. */
export function newTable(id, x, y, w, h, rows, cols) {
  const cell = () => ({ text: textBody([para()]) });
  return {
    kind: 'tbl', id, name: `Table ${id}`, x, y, w, h,
    look: { firstRow: true, bandRow: true, firstCol: false, lastRow: false, lastCol: false, bandCol: false, styleId: DEFAULT_TABLE_STYLE },
    cols: Array.from({ length: cols }, () => Math.round(w / cols)),
    rows: Array.from({ length: rows }, () => ({ h: Math.round(h / rows), cells: Array.from({ length: cols }, cell) })),
  };
}
