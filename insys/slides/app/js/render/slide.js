// Draws a slide (or a layout, or a master) as SVG text. One drawing serves everything: the
// editing surface, the slide list, the show, pictures and PDF. Shapes are SVG paths, text is
// HTML inside <foreignObject> (see text.js), pictures are <image>.
//
// The drawing is in CSS pixels at 96 to the inch; the file's units (EMU) are 9525 to a pixel.
import { placed, parentMatrix, mul, matrixCss, invert, applyVec } from '../core/transform.js';
import { lookOf, backgroundOf, layoutOf, masterOf, colorCtx, themeOf, isEmptyText, promptFor, PLACEHOLDERS, kindOf } from '../core/model.js';
import { shapePaths } from '../core/geometry.js';
import { resolveColor, EMU_PX } from '../core/units.js';
import { canDraw, imageSize } from '../core/media.js';
import { styledCell, tableStyle } from '../core/tablestyles.js';
import { bodyHtml, textEnv } from './text.js';
import { TEXT_CSS } from './css.js';
import { chartSvg } from './chart.js';

const n = (v) => { const r = Math.round(v * 100) / 100; return Object.is(r, -0) ? 0 : r; };
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rgb = (c) => `rgb(${c.r},${c.g},${c.b})`;
let counter = 0;

/**
 * A slide as a complete <svg> element (a string).
 *   opts.url(mediaId)   the address of a picture of the deck (required for pictures to show)
 *   opts.id             a prefix for ids inside the drawing; two drawings in one page need different ones
 *   opts.number         the slide's number, for slide-number fields
 *   opts.now            the date, for date fields
 *   opts.prompts        show "Click to add..." in empty placeholders (editing only)
 *   opts.editing        ids of shapes whose text is left out (the text editor shows it)
 *   opts.ratio(font)    line height of a font for size 1
 *   opts.standalone     add xmlns and the text CSS, so the drawing works as a file of its own
 *   opts.fontCss        @font-face rules to put inside a standalone drawing
 *   opts.attrs          extra attributes for the <svg> element
 *   opts.background     false to leave the background out
 */
export function slideSvg(deck, container, opts = {}) {
  const W = deck.meta.size.w / EMU_PX, H = deck.meta.size.h / EMU_PX;
  const C = { deck, opts, defs: [], uid: opts.id || `r${++counter}`, next: 0, cache: new Map(), envs: new Map(), ctxs: new Map(), W, H };
  const kind = kindOf(deck, container);
  const layout = layoutOf(deck, container), master = masterOf(deck, container);
  let body = '';
  if (opts.background !== false) {
    const bg = backgroundOf(deck, container);
    const p = paint(C, container, bg.fill, bg.ph, W, H);
    body += `<rect class="sl-bg" width="${n(W)}" height="${n(H)}" ${p ? fillAttr(p) : 'fill="#fff"'}/>`;
  }
  const noPh = (list) => ({ shapes: list.filter((s) => !s.ph) });
  if (kind === 'slide') {
    const show = container.showMasterSp !== false;
    if (show && layout && layout.showMasterSp !== false && master) body += `<g class="sl-from-master">${drawAll(C, master, noPh(master.shapes), false)}</g>`;
    if (show && layout) body += `<g class="sl-from-layout">${drawAll(C, layout, noPh(layout.shapes), false)}</g>`;
  } else if (kind === 'layout') {
    if (container.showMasterSp !== false && master) body += `<g class="sl-from-master">${drawAll(C, master, noPh(master.shapes), false)}</g>`;
  }
  body += `<g class="sl-own">${drawAll(C, container, container, true)}</g>`;
  const style = opts.standalone ? `<style>${TEXT_CSS}${opts.fontCss || ''}</style>` : '';
  const attrs = Object.entries(opts.attrs || {}).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  return `<svg${opts.standalone ? ' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"' : ''} viewBox="0 0 ${n(W)} ${n(H)}"${attrs}>${style}<defs>${C.defs.join('')}</defs>${body}</svg>`;
}

function drawAll(C, cont, holder, own) {
  const entries = placed(C.deck, holder === cont ? cont : { ...cont, shapes: holder.shapes });
  let out = '';
  for (const e of entries) out += drawEntry(C, cont, e, own);
  return out;
}
const envOf = (C, cont) => { if (!C.envs.has(cont)) C.envs.set(cont, textEnv(C.deck, cont, { ratio: C.opts.ratio })); return C.envs.get(cont); };
const ctxOf = (C, cont) => { if (!C.ctxs.has(cont)) C.ctxs.set(cont, colorCtx(C.deck, cont)); return C.ctxs.get(cont); };
const colour = (C, cont, c, ph) => resolveColor(c, ph ? { ...ctxOf(C, cont), ph } : ctxOf(C, cont));
const def = (C, make) => { const id = `${C.uid}d${++C.next}`; C.defs.push(make(id)); return id; };
const fillAttr = (p) => `fill="${p.paint}"${p.opacity < 1 ? ` fill-opacity="${n(p.opacity)}"` : ''}`;

// ---- fills ------------------------------------------------------------------------------------
const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];
const m8 = (v) => ((v % 8) + 8) % 8;
const PATTERNS = {
  ltHorz: (x, y) => y % 4 === 0, horz: (x, y) => y % 8 === 0, narHorz: (x, y) => y % 2 === 0, dkHorz: (x, y) => y % 4 < 2, wdHorz: (x, y) => y % 8 < 3, dashHorz: (x, y) => y % 4 === 0 && m8(x + (y % 8 ? 4 : 0)) < 4,
  ltVert: (x) => x % 4 === 0, vert: (x) => x % 8 === 0, narVert: (x) => x % 2 === 0, dkVert: (x) => x % 4 < 2, wdVert: (x) => x % 8 < 3, dashVert: (x, y) => x % 4 === 0 && m8(y + (x % 8 ? 4 : 0)) < 4,
  ltDnDiag: (x, y) => m8(x - y) % 4 === 0, dnDiag: (x, y) => m8(x - y) === 0, dkDnDiag: (x, y) => m8(x - y) % 4 < 2, wdDnDiag: (x, y) => m8(x - y) < 3, dashDnDiag: (x, y) => m8(x - y) % 4 === 0 && y % 8 < 4,
  ltUpDiag: (x, y) => m8(x + y) % 4 === 0, upDiag: (x, y) => m8(x + y) === 0, dkUpDiag: (x, y) => m8(x + y) % 4 < 2, wdUpDiag: (x, y) => m8(x + y) < 3, dashUpDiag: (x, y) => m8(x + y) % 4 === 0 && y % 8 < 4,
  cross: (x, y) => x % 8 === 0 || y % 8 === 0, smGrid: (x, y) => x % 4 === 0 || y % 4 === 0, lgGrid: (x, y) => x % 8 === 0 || y % 8 === 0, dotGrid: (x, y) => x % 4 === 0 && y % 4 === 0 || (x % 8 === 0 && y % 2 === 0) && false,
  diagCross: (x, y) => m8(x - y) === 0 || m8(x + y) === 0, openDmnd: (x, y) => m8(x - y) === 0 || m8(x + y) === 0, smCheck: (x, y) => ((x >> 1) + (y >> 1)) % 2 === 0, lgCheck: (x, y) => ((x >> 2) + (y >> 2)) % 2 === 0,
  solidDmnd: (x, y) => Math.abs(m8(x) - 3.5) + Math.abs(m8(y) - 3.5) < 3.6, dotDmnd: (x, y) => (m8(x - y) === 0 || m8(x + y) === 0) && (x + y) % 2 === 0,
  trellis: (x, y) => (y % 2 === 0) !== (x % 4 < 2 === (y % 4 < 2)), weave: (x, y) => m8(x - y) % 4 === 0 || (m8(x + y) % 8 === 2 && x % 4 < 3), zigZag: (x, y) => m8(y) === (m8(x) < 4 ? m8(x) : 7 - m8(x)) % 4 || m8(y) === 4 + ((m8(x) < 4 ? m8(x) : 7 - m8(x)) % 4),
  wave: (x, y) => (y % 4 === 1 && x % 8 < 3) || (y % 4 === 0 && x % 8 >= 3 && x % 8 < 6) || (y % 4 === 2 && x % 8 >= 6), shingle: (x, y) => m8(x + y) === 0 || (y % 8 === 4 && x % 8 < 4), plaid: (x, y) => (y % 8 < 4 ? (x + y) % 2 === 0 : x % 8 < 4),
  sphere: (x, y) => !((x % 8 === 0) || (y % 8 === 0)) && !((x % 8 === 2 || x % 8 === 3) && (y % 8 === 2 || y % 8 === 3)), divot: (x, y) => (x % 8 === 1 && y % 8 === 1) || (x % 8 === 2 && y % 8 === 2) || (x % 8 === 5 && y % 8 === 6) || (x % 8 === 6 && y % 8 === 5),
  smConfetti: (x, y) => [0, 21, 42, 63, 14, 35, 56, 7].includes(m8(y) * 8 + m8(x)) || BAYER[m8(y) * 8 + m8(x)] < 5, lgConfetti: (x, y) => ((x >> 1) * 3 + (y >> 1) * 5) % 8 < 2,
  horzBrick: (x, y) => y % 4 === 0 || (m8(x + (y % 8 < 4 ? 0 : 4)) === 0), diagBrick: (x, y) => m8(x + y) === 0 || (m8(x - y) === 0 && m8(x) < 4),
};
/** Which dots of the 8 by 8 tile of a pattern are in the front colour: on(x, y). */
export function patternOn(prst) {
  const pct = /^pct(\d+)$/.exec(prst || '');
  return pct ? (x, y) => BAYER[y * 8 + x] < (Number(pct[1]) * 64) / 100 : PATTERNS[prst] || ((x, y) => BAYER[y * 8 + x] < 32);
}
export const PATTERN_NAMES = ['pct5', 'pct10', 'pct20', 'pct25', 'pct30', 'pct40', 'pct50', 'pct60', 'pct70', 'pct75', 'pct80', 'pct90', ...Object.keys(PATTERNS)];
/** What a pattern is called in the window. */
const PATTERN_WORDS = { ltHorz: 'Lines across', ltVert: 'Lines down', ltDnDiag: 'Slanting lines, falling', ltUpDiag: 'Slanting lines, rising', cross: 'Grid', diagCross: 'Slanting grid', solidDmnd: 'Diamonds', trellis: 'Trellis', wave: 'Waves', sphere: 'Spheres', smConfetti: 'Confetti', horzBrick: 'Bricks' };
export const patternLabel = (name) => { const pct = /^pct(\d+)$/.exec(name); return pct ? `${pct[1]}% dots` : PATTERN_WORDS[name] || name; };
function patternDef(C, cont, fill, ph) {
  const fg = colour(C, cont, fill.fg, ph), bg = colour(C, cont, fill.bg, ph);
  const pct = /^pct(\d+)$/.exec(fill.prst || '');
  const on = pct ? (x, y) => BAYER[y * 8 + x] < (Number(pct[1]) * 64) / 100 : PATTERNS[fill.prst] || ((x, y) => BAYER[y * 8 + x] < 32);
  let d = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (on(x, y)) d += `M${x} ${y}h1v1h-1z`;
  return def(C, (id) => `<pattern id="${id}" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="${rgb(bg)}" fill-opacity="${n(bg.a)}"/><path d="${d}" fill="${rgb(fg)}" fill-opacity="${n(fg.a)}"/></pattern>`);
}
function gradientDef(C, cont, fill, ph, w, h) {
  const stops = (fill.stops || []).map((s) => { const c = colour(C, cont, s.c, ph); return `<stop offset="${n(s.pos / 1000)}%" stop-color="${rgb(c)}"${c.a < 1 ? ` stop-opacity="${n(c.a)}"` : ''}/>`; }).join('');
  if (fill.path) {
    const to = fill.to || { l: 50000, t: 50000, r: 50000, b: 50000 };
    const cx = w * (to.l / 1e5 + (1 - to.l / 1e5 - to.r / 1e5) / 2), cy = h * (to.t / 1e5 + (1 - to.t / 1e5 - to.b / 1e5) / 2);
    const r = Math.max(Math.hypot(cx, cy), Math.hypot(w - cx, cy), Math.hypot(cx, h - cy), Math.hypot(w - cx, h - cy)) || 1;
    // the first stop is at the middle the fill runs to, the last at the far corner
    return def(C, (id) => `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}">${stops}</radialGradient>`);
  }
  const lin = fill.lin || { ang: 90, scaled: false };
  let a = (lin.ang * Math.PI) / 180;
  if (lin.scaled && w > 0 && h > 0) a = Math.atan2(Math.sin(a) * h, Math.cos(a) * w);
  const dx = Math.cos(a), dy = Math.sin(a);
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
  return def(C, (id) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(w / 2 - dx * half)}" y1="${n(h / 2 - dy * half)}" x2="${n(w / 2 + dx * half)}" y2="${n(h / 2 + dy * half)}">${stops}</linearGradient>`);
}
/** A picture inside a box of w x h with a crop: where the whole picture goes. */
function cropBox(crop, w, h) {
  const c = crop || {};
  const l = (c.l || 0) / 1e5, t = (c.t || 0) / 1e5, r = (c.r || 0) / 1e5, b = (c.b || 0) / 1e5;
  const fw = w / Math.max(0.0001, 1 - l - r), fh = h / Math.max(0.0001, 1 - t - b);
  return { x: -fw * l, y: -fh * t, w: fw, h: fh };
}
function pictureDef(C, fill, w, h) {
  const url = C.opts.url ? C.opts.url(fill.media) : null;
  const m = C.deck.media.get(fill.media);
  if (!url || !m || !canDraw(m.type)) return null;
  const op = fill.alpha != null && fill.alpha < 1 ? ` opacity="${n(fill.alpha)}"` : '';
  if (fill.tile) {
    const size = imageSize(m.bytes) || { w: 96, h: 96 };
    const tw = (size.w * (fill.tile.sx || 100000)) / 1e5, th = (size.h * (fill.tile.sy || 100000)) / 1e5;
    return def(C, (id) => `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${n((fill.tile.tx || 0) / EMU_PX)}" y="${n((fill.tile.ty || 0) / EMU_PX)}" width="${n(tw)}" height="${n(th)}"><image href="${esc(url)}" width="${n(tw)}" height="${n(th)}" preserveAspectRatio="none"${op}/></pattern>`);
  }
  let box = cropBox(fill.crop, w, h);
  if (fill.inset) { const i = fill.inset; const x0 = (w * (i.l || 0)) / 1e5, y0 = (h * (i.t || 0)) / 1e5; box = cropBox(fill.crop, w - x0 - (w * (i.r || 0)) / 1e5, h - y0 - (h * (i.b || 0)) / 1e5); box.x += x0; box.y += y0; }
  return def(C, (id) => `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${n(Math.max(w, 1))}" height="${n(Math.max(h, 1))}"><image href="${esc(url)}" x="${n(box.x)}" y="${n(box.y)}" width="${n(box.w)}" height="${n(box.h)}" preserveAspectRatio="none"${op}/></pattern>`);
}
/** A fill as { paint, opacity } for a box of w x h pixels, or null for no fill. */
function paint(C, cont, fill, ph, w, h) {
  if (!fill) return null;
  if (fill.ref) {           // a table style pointing at one of the theme's fills
    const fmt = (themeOf(C.deck, cont) || {}).fmt || {};
    const f = fill.ref.idx >= 1001 ? (fmt.bgFills || [])[fill.ref.idx - 1001] : (fmt.fills || [])[fill.ref.idx - 1];
    return f ? paint(C, cont, f, fill.ref.color || ph, w, h) : fill.ref.color ? paint(C, cont, { t: 'solid', c: fill.ref.color }, ph, w, h) : null;
  }
  switch (fill.t) {
    case 'solid': { const c = colour(C, cont, fill.c, ph); return c ? { paint: rgb(c), opacity: c.a } : null; }
    case 'grad': return fill.stops && fill.stops.length ? { paint: `url(#${gradientDef(C, cont, fill, ph, w, h)})`, opacity: 1 } : null;
    case 'patt': return { paint: `url(#${patternDef(C, cont, fill, ph)})`, opacity: 1 };
    case 'pic': { const id = pictureDef(C, fill, w, h); return id ? { paint: `url(#${id})`, opacity: 1 } : null; }
    default: return null;
  }
}

// ---- outlines ---------------------------------------------------------------------------------
const DASHES = { dot: [1, 3], sysDot: [1, 1], dash: [4, 3], sysDash: [3, 1], dashDot: [4, 3, 1, 3], sysDashDot: [3, 1, 1, 1], lgDash: [8, 3], lgDashDot: [8, 3, 1, 3], lgDashDotDot: [8, 3, 1, 3, 1, 3], sysDashDotDot: [3, 1, 1, 1, 1, 1] };
/** An outline as SVG attributes ('' for none), and its width in pixels. */
function stroke(C, cont, line, ph, w, h) {
  if (!line || !line.fill || line.fill.t === 'none') return { attrs: '', width: 0 };
  const p = line.fill.t === 'grad' && line.fill.stops && line.fill.stops.length ? paint(C, cont, { t: 'solid', c: line.fill.stops[0].c }, ph, w, h) : paint(C, cont, line.fill, ph, w, h);
  if (!p) return { attrs: '', width: 0 };
  const width = Math.max(0.25, (line.w != null ? line.w : 9525) / EMU_PX);
  let a = `stroke="${p.paint}"${p.opacity < 1 ? ` stroke-opacity="${n(p.opacity)}"` : ''} stroke-width="${n(width)}"`;
  const dash = line.custDash ? line.custDash.flatMap(([d, sp]) => [d / 1e5, sp / 1e5]) : DASHES[line.dash];
  const cap = line.cap === 'rnd' ? 'round' : line.cap === 'sq' ? 'square' : 'butt';
  if (dash) a += ` stroke-dasharray="${dash.map((v, i) => n(Math.max(cap !== 'butt' && i % 2 === 0 ? 0.01 : 0.01, v * width))).join(' ')}"`;
  if (cap !== 'butt') a += ` stroke-linecap="${cap}"`;
  a += ` stroke-linejoin="${line.join === 'bevel' ? 'bevel' : line.join === 'miter' ? 'miter' : 'round'}"`;
  if (line.join === 'miter') a += ' stroke-miterlimit="8"';
  return { attrs: a, width };
}
const END_SIZE = { sm: 2, med: 3, lg: 5 };
/** The marker for a line end. `cut` is how far the line itself was pulled back from its end. */
function endMarker(C, end, width, cut) {
  const u = Math.max(width, 2);
  const len = (END_SIZE[end.len] || 3) * u, wid = (END_SIZE[end.w] || 3) * u;
  const key = `m|${end.type}|${n(len)}|${n(wid)}|${n(cut)}|${n(width)}`;
  if (C.cache.has(key)) return C.cache.get(key);
  let shape, refX = len - cut;
  if (end.type === 'stealth') shape = `<path d="M0 0L${n(len)} ${n(wid / 2)}L0 ${n(wid)}L${n(len * 0.35)} ${n(wid / 2)}Z" fill="context-stroke"/>`;
  else if (end.type === 'diamond') { shape = `<path d="M0 ${n(wid / 2)}L${n(len / 2)} 0L${n(len)} ${n(wid / 2)}L${n(len / 2)} ${n(wid)}Z" fill="context-stroke"/>`; refX = len / 2; }
  else if (end.type === 'oval') { shape = `<ellipse cx="${n(len / 2)}" cy="${n(wid / 2)}" rx="${n(len / 2)}" ry="${n(wid / 2)}" fill="context-stroke"/>`; refX = len / 2; }
  else if (end.type === 'arrow') { shape = `<path d="M0 0L${n(len)} ${n(wid / 2)}L0 ${n(wid)}" fill="none" stroke="context-stroke" stroke-width="${n(width)}" stroke-linecap="round" stroke-linejoin="round"/>`; refX = len; }
  else shape = `<path d="M0 0L${n(len)} ${n(wid / 2)}L0 ${n(wid)}Z" fill="context-stroke"/>`;
  const id = def(C, (i) => `<marker id="${i}" markerUnits="userSpaceOnUse" markerWidth="${n(len)}" markerHeight="${n(wid)}" refX="${n(refX)}" refY="${n(wid / 2)}" orient="auto-start-reverse" overflow="visible">${shape}</marker>`);
  C.cache.set(key, id);
  return id;
}
/** Pull the two ends of a path made of straight pieces back, so that an arrowhead's point is the end of the line. */
function shorten(d, atStart, atEnd) {
  if (!/^M[-\d. e]+(L[-\d. e]+)+$/.test(d)) return null;
  const pts = d.slice(1).split('L').map((s) => s.trim().split(/\s+/).map(Number));
  const pull = (a, b, by) => { const len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len <= by * 1.05 || !by) return null; const k = by / len; return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]; };
  let s = 0, e = 0;
  if (atStart) { const p = pull(pts[0], pts[1], atStart); if (p) { pts[0] = p; s = atStart; } }
  if (atEnd) { const p = pull(pts[pts.length - 1], pts[pts.length - 2], atEnd); if (p) { pts[pts.length - 1] = p; e = atEnd; } }
  return { d: `M${pts.map((p) => `${n(p[0])} ${n(p[1])}`).join('L')}`, s, e };
}

// ---- effects ----------------------------------------------------------------------------------
function effects(C, cont, fx, ph, e, w, h) {
  if (!fx || !(fx.shadow || fx.glow || fx.soft)) return '';
  const inv = invert(e.m);
  let prims = '', src = 'SourceGraphic', margin = 8;
  const layers = [];
  if (fx.soft) {
    const r = fx.soft / EMU_PX;
    prims += `<feMorphology in="SourceAlpha" operator="erode" radius="${n(r / 2)}"/><feGaussianBlur stdDeviation="${n(r / 2.5)}" result="sm"/><feComposite in="SourceGraphic" in2="sm" operator="in" result="soft"/>`;
    src = 'soft';
  }
  if (fx.shadow) {
    const s = fx.shadow;
    const c = colour(C, cont, s.c, ph);
    const dist = (s.dist || 0) / EMU_PX, a = ((s.dir || 0) * Math.PI) / 180;
    const v = applyVec(inv, Math.cos(a) * dist * EMU_PX, Math.sin(a) * dist * EMU_PX);      // the shadow falls the same way however the shape is turned
    const blur = (s.blur || 0) / EMU_PX;
    prims += `<feGaussianBlur in="${src === 'soft' ? 'soft' : 'SourceAlpha'}" stdDeviation="${n(blur / 2)}"/><feOffset dx="${n(v.x / EMU_PX)}" dy="${n(v.y / EMU_PX)}" result="so"/><feFlood flood-color="${rgb(c)}" flood-opacity="${n(c.a)}"/><feComposite in2="so" operator="in" result="shadow"/>`;
    layers.push('shadow');
    margin = Math.max(margin, dist + blur * 1.5 + 4);
  }
  if (fx.glow) {
    const c = colour(C, cont, fx.glow.c, ph);
    const r = (fx.glow.rad || 0) / EMU_PX;
    prims += `<feMorphology in="SourceAlpha" operator="dilate" radius="${n(r / 2.5)}"/><feGaussianBlur stdDeviation="${n(r / 2.5)}" result="gb"/><feFlood flood-color="${rgb(c)}" flood-opacity="${n(c.a)}"/><feComposite in2="gb" operator="in" result="glow"/>`;
    layers.push('glow');
    margin = Math.max(margin, r * 2 + 4);
  }
  layers.push(src);
  prims += `<feMerge>${layers.map((l) => `<feMergeNode in="${l}"/>`).join('')}</feMerge>`;
  const id = def(C, (i) => `<filter id="${i}" filterUnits="userSpaceOnUse" x="${n(-margin)}" y="${n(-margin)}" width="${n(w + 2 * margin)}" height="${n(h + 2 * margin)}" color-interpolation-filters="sRGB">${prims}</filter>`);
  return ` filter="url(#${id})"`;
}

// ---- one shape --------------------------------------------------------------------------------
const KEPT_NAMES = { chart: 'Chart', diagram: 'Diagram', equation: 'Equation', ink: 'Ink', '3D model': '3D model', object: 'Object' };
function drawEntry(C, cont, e, own) {
  const s = e.shape;
  if (s.hidden || s.kind === 'grp') return '';
  for (let p = e.parent; p; p = p.parent) if (p.shape.hidden) return '';
  const w = e.box.w / EMU_PX, h = e.box.h / EMU_PX;
  const tag = own ? ` data-id="${s.id}" data-top="${e.top.shape.id}"` : '';
  // what the item shows, for people who cannot see it (its alt text)
  const alt = s.descr ? ` role="img" aria-label="${esc(s.descr)}"` : '';
  const link = (s.link ? ` data-link="${esc(JSON.stringify(s.link))}"` : '') + alt;
  const frame = matrixCss(e.m, 1 / EMU_PX);
  let inner = '';
  if (s.kind === 'tbl') inner = drawTable(C, cont, e, w);
  else if (s.kind === 'kept') return `<g class="sl-sh sl-kept"${tag}${alt}>${drawKept(C, cont, e, w, h)}</g>`;
  else inner = drawShape(C, cont, e, w, h, own);
  if (!inner) return '';
  const look = s.kind === 'tbl' ? null : lookOf(C.deck, cont, s);
  const filter = look && look.fx ? effects(C, cont, look.fx, look.fxPh, e, w, h) : '';
  let out = `<g transform="${frame}"${filter}>${inner.geo}</g>`;
  if (look && look.fx && look.fx.refl && inner.geo) out += reflection(C, look.fx.refl, frame, inner.geo, w, h);
  if (inner.text) out += inner.text;
  return `<g class="sl-sh"${tag}${link}>${out}</g>`;
}
function reflection(C, r, frame, geo, w, h) {
  const stA = (r.stA ?? 100000) / 1e5, endA = (r.endA ?? 0) / 1e5, endPos = Math.min(1, Math.max(0.01, (r.endPos ?? 100000) / 1e5));
  const dist = (r.dist || 0) / EMU_PX;
  const gid = def(C, (i) => `<linearGradient id="${i}" gradientUnits="userSpaceOnUse" x1="0" y1="${n(h)}" x2="0" y2="${n(h * (1 - endPos))}"><stop offset="0" stop-color="#fff" stop-opacity="${n(stA)}"/><stop offset="1" stop-color="#fff" stop-opacity="${n(endA)}"/></linearGradient>`);
  const mid = def(C, (i) => `<mask id="${i}" maskUnits="userSpaceOnUse" x="${n(-w)}" y="${n(-h)}" width="${n(3 * w)}" height="${n(3 * h)}"><rect x="${n(-w)}" y="${n(-h)}" width="${n(3 * w)}" height="${n(3 * h)}" fill="url(#${gid})"/></mask>`);
  return `<g transform="${frame} translate(0 ${n(2 * h + dist)}) scale(1 -1)" mask="url(#${mid})" pointer-events="none">${geo}</g>`;
}
/** The matrix for a shape's text: text is never mirrored, so a mirrored shape has it turned back. */
function textMatrix(e) {
  const m = e.m;
  if (m[0] * m[3] - m[1] * m[2] >= 0) return m;
  return mul(m, [-1, 0, 0, 1, e.box.w, 0]);
}
/** Where the text of a placed shape goes: the CSS matrix of its frame, and the text rectangle inside that frame, in pixels. */
export function textPlace(deck, cont, e) {
  const look = lookOf(deck, cont, e.shape);
  const geo = shapePaths(look.geom, e.box.w, e.box.h, 1 / EMU_PX);
  const tm = textMatrix(e), r = geo.rect, w = e.box.w / EMU_PX;
  return { css: matrixCss(tm, 1 / EMU_PX), x: tm !== e.m ? w - r.r : r.l, y: r.t, w: Math.max(1, r.r - r.l), h: Math.max(1, r.b - r.t) };
}
function drawShape(C, cont, e, w, h, own) {
  const s = e.shape, deck = C.deck;
  const look = lookOf(deck, cont, s);
  const geo = shapePaths(look.geom, e.box.w, e.box.h, 1 / EMU_PX);
  let fill = look.fill, fillPh = look.fillPh;
  if (fill && fill.t === 'grp') { fill = null; for (let p = e.parent; p; p = p.parent) if (p.shape.fill && p.shape.fill.t !== 'grp') { fill = p.shape.fill; break; } }
  if (s.keep && s.keep.attrs && (s.keep.attrs.useBgFill === '1' || s.keep.attrs.useBgFill === 'true')) { const bg = backgroundOf(deck, cont); fill = bg.fill; fillPh = bg.ph; }
  const isPic = s.kind === 'pic';
  const p = s.kind === 'cxn' ? null : paint(C, cont, fill, fillPh, w, h);
  const st = stroke(C, cont, look.line, look.linePh, w, h);
  let out = '';
  const drawable = geo.paths.filter((g) => g.d);
  // the picture itself, clipped to the outline
  let picture = '';
  if (isPic) {
    const m = deck.media.get(s.svg && deck.media.get(s.svg) && canDraw((deck.media.get(s.svg) || {}).type) ? s.svg : s.media) || deck.media.get(s.media);
    const mid = m === deck.media.get(s.svg) ? s.svg : s.media;
    const url = m && C.opts.url ? C.opts.url(mid) : null;
    if (m && url && canDraw(m.type)) {
      const box = cropBox(s.crop, w, h);
      const clip = def(C, (id) => `<clipPath id="${id}">${drawable.length ? drawable.map((g) => `<path d="${g.d}"/>`).join('') : `<rect width="${n(w)}" height="${n(h)}"/>`}</clipPath>`);
      const filters = [];
      if (s.bright) filters.push(`brightness(${n(1 + s.bright / 100)})`);
      if (s.contrast) filters.push(`contrast(${n(1 + s.contrast / 100)})`);
      picture = `<g clip-path="url(#${clip})"><image href="${esc(url)}" x="${n(box.x)}" y="${n(box.y)}" width="${n(box.w)}" height="${n(box.h)}" preserveAspectRatio="none"${s.alpha != null && s.alpha < 1 ? ` opacity="${n(s.alpha)}"` : ''}${filters.length ? ` style="filter:${filters.join(' ')}"` : ''}/></g>`;
    } else {
      const label = m ? `Picture (${String(m.ext || '').toUpperCase()}) kept in the file` : 'Picture not in the file';
      picture = `<rect width="${n(w)}" height="${n(h)}" fill="#e9e9ec" stroke="#b9b9c0" stroke-dasharray="4 3"/><text x="${n(w / 2)}" y="${n(h / 2)}" text-anchor="middle" dominant-baseline="middle" font-family="Arimo,sans-serif" font-size="${n(Math.max(9, Math.min(14, w / 14)))}" fill="#6b6b76">${esc(label)}</text>`;
    }
    if (s.av) picture += `<g transform="translate(${n(w / 2)} ${n(h / 2)})" pointer-events="none"><circle r="${n(Math.min(26, Math.min(w, h) / 4))}" fill="#000" fill-opacity=".55"/><path d="M-7 -10L11 0L-7 10Z" fill="#fff" transform="scale(${n(Math.min(1, Math.min(w, h) / 104))})"/></g>`;
  }
  // arrowheads: only on outlines that are open lines
  const ends = st.width && look.line && ((look.line.head && look.line.head.type && look.line.head.type !== 'none') || (look.line.tail && look.line.tail.type && look.line.tail.type !== 'none'));
  for (const g of drawable) {
    let d = g.d, markers = '';
    const fillable = g.fill !== 'none' && p;
    if (ends && g.stroke && !/Z\s*$/.test(d)) {
      const u = Math.max(st.width, 2);
      const head = look.line.head && look.line.head.type !== 'none' ? look.line.head : null, tail = look.line.tail && look.line.tail.type !== 'none' ? look.line.tail : null;
      const pulls = (end) => (end && (end.type === 'triangle' || end.type === 'stealth') ? (END_SIZE[end.len] || 3) * u * 0.85 : 0);
      const cut = shorten(d, pulls(head), pulls(tail));
      if (cut) d = cut.d;
      if (head) markers += ` marker-start="url(#${endMarker(C, head, st.width, cut ? cut.s : 0)})"`;
      if (tail) markers += ` marker-end="url(#${endMarker(C, tail, st.width, cut ? cut.e : 0)})"`;
    }
    out += `<path d="${d}" ${fillable ? fillAttr(p) : 'fill="none"'}${g.stroke && st.attrs ? ` ${st.attrs}` : ''}${markers}/>`;
    if (fillable && (g.fill === 'darken' || g.fill === 'darkenLess' || g.fill === 'lighten' || g.fill === 'lightenLess')) {
      out += `<path d="${g.d}" fill="${g.fill.startsWith('darken') ? '#000' : '#fff'}" fill-opacity="${g.fill.endsWith('Less') ? 0.2 : 0.4}" pointer-events="none"/>`;
    }
  }
  if (isPic) out = (p && drawable[0] ? `<path d="${drawable[0].d}" ${fillAttr(p)}/>` : '') + picture + (st.attrs && drawable[0] ? `<path d="${drawable[0].d}" fill="none" ${st.attrs}/>` : '');
  // something to click on where nothing is painted: the whole of an empty box, the line of a thin line
  if (own) {
    if (s.kind === 'cxn' || (!p && !isPic && drawable.some((g) => !/Z\s*$/.test(g.d)))) out += drawable.map((g) => `<path d="${g.d}" fill="none" stroke="#000" stroke-opacity="0" stroke-width="${n(Math.max(12, st.width + 8))}" class="sl-hit"/>`).join('');
    else if (!p && !isPic) out += `<rect width="${n(w)}" height="${n(h)}" fill="#000" fill-opacity="0" class="sl-hit${s.text || s.ph ? ' sl-hit-all' : ' sl-hit-edge'}"/>`;
  }
  // text
  let text = '';
  const editing = C.opts.editing && C.opts.editing.has(s.id);
  if (!editing && s.kind !== 'cxn' && !isPic) {
    let body = s.text, prompt = null;
    const empty = !body || isEmptyText(body);
    if (empty && s.ph && C.opts.prompts) {
      const kind = kindOf(deck, cont);
      prompt = kind === 'slide' ? promptFor(s.ph) : PLACEHOLDERS[s.ph.type || 'obj'] || 'Text';
      body = body || { props: {}, lst: {}, paras: [{ pr: {}, runs: [], end: {} }] };
    }
    if (body && (!empty || prompt)) {
      const tm = textMatrix(e);
      const mirrored = tm !== e.m;
      const r = geo.rect;
      const rx = mirrored ? w - r.r : r.l, rw = Math.max(1, r.r - r.l), rh = Math.max(1, r.b - r.t);
      const html = bodyHtml(deck, cont, s, body, rw, rh, envOf(C, cont), { prompt, number: C.opts.number, now: C.opts.now });
      text = `<g transform="${matrixCss(tm, 1 / EMU_PX)}" class="sl-tx"><foreignObject x="${n(rx)}" y="${n(r.t)}" width="${n(rw)}" height="${n(rh)}" overflow="visible">${html}</foreignObject></g>`;
    }
  }
  if (!out && !text) return null;
  return { geo: out, text };
}

// ---- tables -----------------------------------------------------------------------------------
/** Where the columns and rows of a table are, in pixels inside its frame: { xs, ys }. */
export function tableGrid(table, boxW) {
  const sum = table.cols.reduce((a, b) => a + b, 0) || 1;
  const kx = boxW / sum;
  const xs = [0], ys = [0];
  for (const c of table.cols) xs.push(xs[xs.length - 1] + (c * kx) / EMU_PX);
  for (const r of table.rows) ys.push(ys[ys.length - 1] + (r.h || 0) / EMU_PX);
  return { xs, ys };
}
/** A fill as CSS for a table cell (tables are drawn as HTML, so that rows grow with their text). */
function cssFill(C, cont, fill) {
  if (!fill) return null;
  if (fill.ref) {
    const fmt = (themeOf(C.deck, cont) || {}).fmt || {};
    const f = fill.ref.idx >= 1001 ? (fmt.bgFills || [])[fill.ref.idx - 1001] : (fmt.fills || [])[fill.ref.idx - 1];
    if (!f && fill.ref.color) return cssFill(C, cont, { t: 'solid', c: fill.ref.color });
    if (!f) return null;
    const css = (c) => { const v = colour(C, cont, c, fill.ref.color || null); return `rgba(${v.r},${v.g},${v.b},${n(v.a)})`; };
    return f.t === 'solid' ? css(f.c) : f.t === 'grad' && f.stops.length ? `linear-gradient(${n(((f.lin && f.lin.ang) || 0) + 90)}deg,${f.stops.map((st) => `${css(st.c)} ${n(st.pos / 1000)}%`).join(',')})` : null;
  }
  const css = (c) => { const v = colour(C, cont, c, null); return `rgba(${v.r},${v.g},${v.b},${n(v.a)})`; };
  if (fill.t === 'solid') return css(fill.c);
  if (fill.t === 'grad' && fill.stops && fill.stops.length) return `linear-gradient(${n(((fill.lin && fill.lin.ang) || 0) + 90)}deg,${fill.stops.map((st) => `${css(st.c)} ${n(st.pos / 1000)}%`).join(',')})`;
  if (fill.t === 'patt') return css(fill.fg);
  return null;
}
function cssBorder(C, cont, ln) {
  if (!ln) return null;
  if (ln.ref) { const fmt = (themeOf(C.deck, cont) || {}).fmt || {}; const base = (fmt.lines || [])[ln.ref.idx - 1]; ln = base ? { ...base, fill: ln.ref.color ? { t: 'solid', c: ln.ref.color } : base.fill } : null; }
  if (!ln || !ln.fill || ln.fill.t === 'none') return 'none';
  const c = cssFill(C, cont, ln.fill.t === 'grad' ? { t: 'solid', c: ln.fill.stops[0].c } : ln.fill);
  if (!c) return 'none';
  const style = !ln.dash || ln.dash === 'solid' ? 'solid' : /dot/i.test(ln.dash) && !/dash/i.test(ln.dash) ? 'dotted' : 'dashed';
  return `${n(Math.max(0.5, (ln.w != null ? ln.w : 12700) / EMU_PX))}px ${style} ${c}`;
}
function drawTable(C, cont, e, w) {
  const t = e.shape, deck = C.deck;
  const { xs, ys } = tableGrid(t, e.box.w);
  const cols = t.cols.length, rows = t.rows.length;
  const env = envOf(C, cont);
  const style = tableStyle(deck, t.look && t.look.styleId);
  const bg = cssFill(C, cont, (t.look && t.look.fill) || (style && style.bg));
  const edit = C.opts.editingCell && C.opts.editingCell.id === t.id ? C.opts.editingCell : null;
  let html = `<table xmlns="http://www.w3.org/1999/xhtml" class="sl-table" style="width:${n(w)}px;${bg ? `background:${bg};` : ''}"><colgroup>${t.cols.map((_, c) => `<col style="width:${n(xs[c + 1] - xs[c])}px"/>`).join('')}</colgroup>`;
  for (let r = 0; r < rows; r++) {
    html += `<tr style="height:${n(ys[r + 1] - ys[r])}px">`;
    for (let c = 0; c < cols; c++) {
      const cell = t.rows[r].cells[c];
      if (!cell || cell.hMerge || cell.vMerge) continue;
      const cw = xs[Math.min(cols, c + (cell.gridSpan || 1))] - xs[c];
      const st = styledCell(deck, t, r, c);
      let css = '';
      const fill = cssFill(C, cont, cell.fill || st.fill);
      if (cell.fill && cell.fill.t === 'none') css += 'background:none;'; else if (fill) css += `background:${fill};`;
      for (const [side, name] of [['t', 'top'], ['b', 'bottom'], ['l', 'left'], ['r', 'right']]) {
        const b = cssBorder(C, cont, (cell.borders && cell.borders[side]) || st.borders[side]);
        if (b) css += `border-${name}:${b};`;
      }
      const cd = cellDefaults(cell, st);
      css += `vertical-align:${cd.props.anchor === 'ctr' ? 'middle' : cd.props.anchor === 'b' ? 'bottom' : 'top'};`;
      const hide = edit && edit.r === r && edit.c === c;
      const body = bodyHtml(deck, cont, t, cell.text || { props: {}, lst: {}, paras: [{ pr: {}, runs: [], end: {} }] }, cw, 0, env, { cell: cd, auto: true, hidden: !!(edit && edit.r === r && edit.c === c), number: C.opts.number, now: C.opts.now });
      html += `<td data-cell="${r},${c}"${cell.gridSpan > 1 ? ` colspan="${cell.gridSpan}"` : ''}${cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : ''} style="${esc(css)}">${body}</td>`;
    }
    html += '</tr>';
  }
  html += '</table>';
  return { geo: `<foreignObject width="${n(Math.max(1, w))}" height="${n(Math.max(1, ys[rows]))}" overflow="visible" class="sl-tbl">${html}</foreignObject>`, text: '' };
}
/** What the text of a table cell starts from: the cell's margins and the table style's bold and colour. */
export function cellDefaults(cell, st) {
  const p = cell.props || {};
  const props = { anchor: p.anchor || 't' };
  if (p.marL != null) props.lIns = p.marL;
  if (p.marR != null) props.rIns = p.marR;
  if (p.marT != null) props.tIns = p.marT;
  if (p.marB != null) props.bIns = p.marB;
  if (p.vert) props.vert = p.vert;
  const rp = {};
  if (st.text.b != null) rp.b = st.text.b;
  if (st.text.i != null) rp.i = st.text.i;
  if (st.text.color) rp.fill = { t: 'solid', c: st.text.color };
  if (st.text.font === 'major') rp.font = '+mj-lt';
  return { props, pr: {}, rp };
}

// ---- objects that are only kept ---------------------------------------------------------------
function drawKept(C, cont, e, w, h) {
  const s = e.shape;
  const d = s.display;
  if (!(w > 0 && h > 0)) return '';
  const hit = `<rect width="${n(w)}" height="${n(h)}" fill="#000" fill-opacity="0" class="sl-hit sl-hit-all"/>`;
  if (d && d.chart) {
    return `<g transform="${matrixCss(e.m, 1 / EMU_PX)}">${chartSvg(d.chart, w, h, { color: (c) => { const v = colour(C, cont, c, null); return v ? rgb(v) : '#888'; }, font: envOf(C, cont).font('+mn-lt'), text: rgb(colour(C, cont, { t: 'scheme', v: 'tx1' }, null) || { r: 0, g: 0, b: 0 }) })}${hit}</g>`;
  }
  if (d && d.shapes && d.shapes.length && d.box && d.box.w > 0 && d.box.h > 0) {
    // the stand-in drawing is laid over the object's box, wherever that has been moved to
    const pm = parentMatrix(e);
    const m = mul(pm, [e.box.w / d.box.w, 0, 0, e.box.h / d.box.h, e.box.x - (d.box.x * e.box.w) / d.box.w, e.box.y - (d.box.y * e.box.h) / d.box.h]);
    let inner = '';
    for (const de of placed(C.deck, { ...cont, shapes: d.shapes })) {
      const de2 = { ...de, m: mul(m, de.m) };
      const r = de.shape.kind === 'tbl' ? drawTable(C, cont, de2, de.box.w / EMU_PX) : de.shape.kind === 'grp' || de.shape.kind === 'kept' ? null : drawShape(C, cont, de2, de.box.w / EMU_PX, de.box.h / EMU_PX, false);
      if (r) inner += `<g transform="${matrixCss(de2.m, 1 / EMU_PX)}">${r.geo}</g>${r.text || ''}`;
    }
    return `${inner}<g transform="${matrixCss(e.m, 1 / EMU_PX)}">${hit}</g>`;
  }
  const label = `${KEPT_NAMES[s.what] || 'Object'} (kept as it is)`;
  return `<g transform="${matrixCss(e.m, 1 / EMU_PX)}"><rect width="${n(w)}" height="${n(h)}" fill="#f1f1f4" stroke="#b9b9c0" stroke-dasharray="5 4"/><text x="${n(w / 2)}" y="${n(h / 2)}" text-anchor="middle" dominant-baseline="middle" font-family="Arimo,sans-serif" font-size="${n(Math.max(10, Math.min(16, w / 16)))}" fill="#6b6b76">${esc(label)}</text>${hit}</g>`;
}
