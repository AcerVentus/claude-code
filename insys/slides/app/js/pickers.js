// The small pickers that open under a button: colours, shapes, lines, the size of a new table,
// layouts and themes.
import { app, containerNow, saveSettings } from './state.js';
import { h, showPopover, closeMenu, toast } from './ui.js';
import { iconEl } from './icons.js';
import { colorCtx, masterOf, textBody, para, isTitleType } from './core/model.js';
import { resolveColor, css, rgb, scheme, luminance, toHex } from './core/units.js';
import { presetNames, shapePaths, isConnectorPreset } from './core/geometry.js';
import { slideSvg } from './render/slide.js';
import { THEMES, FONT_PAIRS, newDeck, themeInUse, themeSpec } from './core/themes.js';
import { lineRatio } from './fonts.js';
import { mediaUrl } from './docs.js';

// ---- colours -------------------------------------------------------------------------------------
const THEME_NAMES = [['bg1', 'Background 1'], ['tx1', 'Text 1'], ['bg2', 'Background 2'], ['tx2', 'Text 2'], ['accent1', 'Accent 1'], ['accent2', 'Accent 2'], ['accent3', 'Accent 3'], ['accent4', 'Accent 4'], ['accent5', 'Accent 5'], ['accent6', 'Accent 6']];
const STANDARD = [['C00000', 'Dark red'], ['FF0000', 'Red'], ['FFC000', 'Orange'], ['FFFF00', 'Yellow'], ['92D050', 'Light green'], ['00B050', 'Green'], ['00B0F0', 'Light blue'], ['0070C0', 'Blue'], ['002060', 'Dark blue'], ['7030A0', 'Purple']];
/** The five lighter and darker tones PowerPoint offers under a theme colour, for a colour of this lightness. */
function tones(lum) {
  if (lum > 0.82) return [[['lumMod', 95000]], [['lumMod', 85000]], [['lumMod', 75000]], [['lumMod', 65000]], [['lumMod', 50000]]].map((m, i) => ({ m, name: `darker ${[5, 15, 25, 35, 50][i]}%` }));
  if (lum < 0.03) return [[50, 50], [65, 35], [75, 25], [85, 15], [95, 5]].map(([a, b]) => ({ m: [['lumMod', a * 1000], ['lumOff', b * 1000]], name: `lighter ${b}%` }));
  return [{ m: [['lumMod', 20000], ['lumOff', 80000]], name: 'lighter 80%' }, { m: [['lumMod', 40000], ['lumOff', 60000]], name: 'lighter 60%' }, { m: [['lumMod', 60000], ['lumOff', 40000]], name: 'lighter 40%' }, { m: [['lumMod', 75000]], name: 'darker 25%' }, { m: [['lumMod', 50000]], name: 'darker 50%' }];
}
const sameColor = (a, b) => !!a && !!b && a.t === b.t && a.v === b.v && JSON.stringify((a.m || []).filter((x) => !/^alpha/.test(x[0]))) === JSON.stringify((b.m || []).filter((x) => !/^alpha/.test(x[0])));
/** A colour as the page should show it: '#rrggbb'. */
export function shown(color, doc = app.doc) {
  const c = containerNow(doc);
  if (!color || !doc || !c) return null;
  const v = resolveColor(color, colorCtx(doc.deck, c));
  return v ? `#${toHex(v.r, v.g, v.b).toLowerCase()}` : null;
}
/**
 * The colour picker. `onPick(color)` gets a colour of the deck's own kind (a theme colour stays a
 * theme colour, so it follows the theme), or null for "none".
 */
export function colorPicker(anchor, { value = null, none = null, auto = null, onPick, title = 'Colour' }) {
  const doc = app.doc, c = containerNow(doc);
  const ctx = colorCtx(doc.deck, c);
  const pick = (color) => {
    closeMenu();
    if (color && color.t === 'rgb') {
      const recent = [color.v, ...(app.settings.recentColors || []).filter((v) => v !== color.v)].slice(0, 10);
      saveSettings({ recentColors: recent });
    }
    onPick(color);
  };
  const sw = (color, name) => h('button', { type: 'button', class: `sw${sameColor(color, value) ? ' on' : ''}`, title: name, 'aria-label': name, style: { background: css(resolveColor(color, ctx)) }, dataset: { color: color.t === 'scheme' ? color.v : `#${color.v}` }, onclick: () => pick(color) });
  const panel = h('div', { class: 'menu pop colormenu', role: 'dialog', 'aria-label': title });
  if (none) panel.append(h('button', { type: 'button', class: 'nonebtn', dataset: { color: 'none' }, onclick: () => pick(null) }, none));
  if (auto) panel.append(h('button', { type: 'button', class: 'nonebtn', dataset: { color: 'auto' }, onclick: () => { closeMenu(); onPick(undefined); } }, auto));
  panel.append(h('div', { class: 'label' }, 'Theme colours'));
  panel.append(h('div', { class: 'swgrid' }, THEME_NAMES.map(([v, name]) => sw(scheme(v), name))));
  const tints = h('div', { class: 'swgrid tints' });
  const cols = THEME_NAMES.map(([v, name]) => { const base = resolveColor(scheme(v), ctx); return tones(base ? luminance(base) : 0.5).map((t) => ({ color: scheme(v, t.m), name: `${name}, ${t.name}` })); });
  for (let row = 0; row < 5; row++) for (const col of cols) tints.append(sw(col[row].color, col[row].name));
  panel.append(tints);
  panel.append(h('div', { class: 'label' }, 'Standard colours'));
  panel.append(h('div', { class: 'swgrid' }, STANDARD.map(([v, name]) => sw(rgb(v), name))));
  const recent = (app.settings.recentColors || []).filter((v) => /^[0-9A-F]{6}$/.test(v));
  if (recent.length) { panel.append(h('div', { class: 'label' }, 'Used lately')); panel.append(h('div', { class: 'swgrid' }, recent.map((v) => sw(rgb(v), `#${v}`)))); }
  const cur = shown(value) || '#000000';
  const hex = h('input', { type: 'text', value: cur.toUpperCase(), maxLength: 7, 'aria-label': 'Colour as a hex number', spellcheck: false });
  const box = h('input', { type: 'color', value: cur, 'aria-label': 'Choose any colour' });
  box.addEventListener('input', () => { hex.value = box.value.toUpperCase(); });
  box.addEventListener('change', () => pick(rgb(box.value)));
  hex.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); const m = /^#?([0-9a-f]{6})$/i.exec(hex.value.trim()); if (m) pick(rgb(m[1])); else toast('A colour number looks like #1A2B3C.'); } });
  panel.append(h('div', { class: 'customrow' }, h('span', {}, 'Any colour'), hex, box));
  return showPopover(anchor, panel);
}

// ---- shapes --------------------------------------------------------------------------------------
const GROUPS = [
  ['Rectangles', (n) => /Rect$/.test(n) || n === 'rect'],
  ['Basic shapes', null],
  ['Block arrows', (n) => /Arrow/.test(n) && !/Callout/.test(n) || n === 'chevron' || n === 'homePlate'],
  ['Equation shapes', (n) => /^math/.test(n)],
  ['Flowchart', (n) => /^flowChart/.test(n)],
  ['Stars and banners', (n) => /^star|^irregularSeal|ibbon|^wave$|^doubleWave$|Scroll$/.test(n)],
  ['Callouts', (n) => /Callout/.test(n)],
  ['Action buttons', (n) => /^actionButton/.test(n)],
];
const BASIC_FIRST = ['ellipse', 'triangle', 'rtTriangle', 'parallelogram', 'trapezoid', 'diamond', 'pentagon', 'hexagon', 'heptagon', 'octagon', 'decagon', 'dodecagon', 'pie', 'chord', 'teardrop', 'frame', 'halfFrame', 'corner', 'diagStripe', 'plus', 'plaque', 'can', 'cube', 'bevel', 'donut', 'noSmoking', 'blockArc', 'foldedCorner', 'smileyFace', 'heart', 'lightningBolt', 'sun', 'moon', 'cloud', 'arc', 'bracketPair', 'bracePair', 'leftBracket', 'rightBracket', 'leftBrace', 'rightBrace'];
const RECT_ORDER = ['rect', 'roundRect', 'snip1Rect', 'snip2SameRect', 'snip2DiagRect', 'snipRoundRect', 'round1Rect', 'round2SameRect', 'round2DiagRect'];
const NAMES = { rect: 'Rectangle', roundRect: 'Rounded rectangle', ellipse: 'Oval', rtTriangle: 'Right triangle', can: 'Cylinder', homePlate: 'Pentagon arrow', noSmoking: 'No symbol', plus: 'Cross', smileyFace: 'Smiley face', lightningBolt: 'Lightning bolt', bracketPair: 'Double bracket', bracePair: 'Double brace', irregularSeal1: 'Explosion 1', irregularSeal2: 'Explosion 2', pentagon: 'Regular pentagon', lineInv: 'Line (rising)', straightConnector1: 'Straight arrow connector' };
/** The name of a preset shape in plain words. */
export const shapeName = (prst) => NAMES[prst] || String(prst).replace(/^flowChart/, 'Flowchart: ').replace(/^actionButton/, 'Action button: ').replace(/^math/, '').replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2').replace(/^./, (ch) => ch.toUpperCase()).replace(/ ([A-Z])/g, (m, ch) => ` ${ch.toLowerCase()}`);
let shapeGroups = null;
function groupsOfShapes() {
  if (shapeGroups) return shapeGroups;
  const all = presetNames().filter((n) => !isConnectorPreset(n) && n !== 'line' && n !== 'lineInv');
  const taken = new Set();
  const out = [];
  for (const [title, test] of GROUPS) {
    if (!test) { out.push([title, null]); continue; }
    const list = all.filter((n) => !taken.has(n) && test(n));
    list.forEach((n) => taken.add(n));
    out.push([title, list]);
  }
  const rest = all.filter((n) => !taken.has(n));
  const basic = out.find((g) => g[1] === null);
  basic[1] = [...BASIC_FIRST.filter((n) => rest.includes(n)), ...rest.filter((n) => !BASIC_FIRST.includes(n))];
  const rects = out.find((g) => g[0] === 'Rectangles');
  rects[1] = [...RECT_ORDER.filter((n) => rects[1].includes(n)), ...rects[1].filter((n) => !RECT_ORDER.includes(n))];
  shapeGroups = out;
  return out;
}
/** A small drawing of a preset shape. */
export function shapeIcon(prst, w = 20, hgt = 20) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `-1 -1 ${w + 2} ${hgt + 2}`);
  svg.setAttribute('aria-hidden', 'true');
  try {
    for (const p of shapePaths({ prst }, w * 9525 * 4, hgt * 9525 * 4, 1 / (9525 * 4)).paths) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', p.d);
      if (p.fill === 'none') path.setAttribute('class', 'nofill');
      svg.append(path);
    }
  } catch { /* a shape that cannot be drawn small still has its name */ }
  return svg;
}
export function shapePicker(anchor, onPick, current = null) {
  const panel = h('div', { class: 'menu pop shapemenu', role: 'dialog', 'aria-label': 'Shapes' });
  const recent = (app.settings.recentShapes || []).filter((n) => presetNames().includes(n));
  const grid = (list) => h('div', { class: 'shapegrid' }, list.map((prst) => h('button', { type: 'button', title: shapeName(prst), 'aria-label': shapeName(prst), class: prst === current ? 'on' : '', dataset: { prst }, onclick: () => {
    closeMenu();
    saveSettings({ recentShapes: [prst, ...(app.settings.recentShapes || []).filter((n) => n !== prst)].slice(0, 11) });
    onPick(prst);
  } }, shapeIcon(prst))));
  if (recent.length) panel.append(h('div', { class: 'label' }, 'Used lately'), grid(recent));
  for (const [title, list] of groupsOfShapes()) panel.append(h('div', { class: 'label' }, title), grid(list));
  return showPopover(anchor, panel);
}

// ---- lines ---------------------------------------------------------------------------------------
const lineIcon = (kind, head, tail) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 64 18');
  const d = kind === 'bent' ? 'M6 14H32V4H58' : kind === 'curved' ? 'M6 14C32 14 32 4 58 4' : 'M6 13L58 5';
  let inner = `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6"/>`;
  const arrow = (x, y, ang) => `<path d="M0 0L-7 -3.5L-7 3.5Z" fill="currentColor" transform="translate(${x} ${y}) rotate(${ang})"/>`;
  if (tail) inner += arrow(58, kind === 'straight' ? 5 : 4, kind === 'straight' ? -8.7 : 0);
  if (head) inner += arrow(6, kind === 'straight' ? 13 : 14, kind === 'straight' ? 171.3 : 180);
  svg.innerHTML = inner;
  return svg;
};
const LINES = [
  { label: 'Line', prst: 'line', kind: 'straight' },
  { label: 'Arrow', prst: 'line', kind: 'straight', tail: 'triangle' },
  { label: 'Double arrow', prst: 'line', kind: 'straight', head: 'triangle', tail: 'triangle' },
];
const CONNECTORS = [
  { label: 'Straight connector', prst: 'straightConnector1', kind: 'straight' },
  { label: 'Straight arrow connector', prst: 'straightConnector1', kind: 'straight', tail: 'triangle' },
  { label: 'Elbow connector', prst: 'bentConnector3', kind: 'bent' },
  { label: 'Elbow arrow connector', prst: 'bentConnector3', kind: 'bent', tail: 'triangle' },
  { label: 'Curved connector', prst: 'curvedConnector3', kind: 'curved' },
  { label: 'Curved arrow connector', prst: 'curvedConnector3', kind: 'curved', tail: 'triangle' },
];
export function linePicker(anchor, connectors, onPick) {
  const panel = h('div', { class: 'menu linemenu', role: 'menu' });
  for (const it of connectors ? CONNECTORS : LINES) panel.append(h('button', { type: 'button', role: 'menuitem', dataset: { id: `${it.prst}${it.head ? '-h' : ''}${it.tail ? '-t' : ''}` }, onclick: () => { closeMenu(); onPick({ prst: it.prst, head: it.head || null, tail: it.tail || null }); } }, lineIcon(it.kind, it.head, it.tail), h('span', { class: 'lbl' }, it.label)));
  if (connectors) panel.append(h('div', { class: 'fontnote' }, 'Drag from one shape to another. The line stays attached when the shapes move.'));
  return showPopover(anchor, panel);
}

// ---- a new table -----------------------------------------------------------------------------------
export function tablePicker(anchor, onPick) {
  const label = h('div', { class: 'label' }, 'Table');
  const grid = h('div', { class: 'tgrid' });
  const mark = (r, c) => { label.textContent = `${c} × ${r} table`; [...grid.children].forEach((b) => b.classList.toggle('on', Number(b.dataset.r) <= r && Number(b.dataset.c) <= c)); };
  for (let r = 1; r <= 8; r++) for (let c = 1; c <= 10; c++) grid.append(h('button', { type: 'button', dataset: { r, c }, 'aria-label': `${c} columns, ${r} rows`, onmouseenter: () => mark(r, c), onfocus: () => mark(r, c), onclick: () => { closeMenu(); onPick(r, c); } }));
  const panel = h('div', { class: 'menu pop tablemenu', role: 'dialog', 'aria-label': 'Add a table' }, label, grid);
  return showPopover(anchor, panel);
}

// ---- layouts ---------------------------------------------------------------------------------------
const picOf = (svg) => { const s = h('span', { class: 'pic' }); s.innerHTML = svg; return s; };
let pickN = 0;
export function layoutPicker(anchor, { current = null, onPick, title = 'Layout' }) {
  const doc = app.doc, deck = doc.deck;
  const c = containerNow(doc);
  const master = (c && masterOf(deck, c)) || Object.values(deck.masters)[0];
  const panel = h('div', { class: 'menu pop gallerymenu', role: 'dialog', 'aria-label': title });
  const masters = Object.values(deck.masters);
  for (const m of masters.length > 1 ? [master, ...masters.filter((x) => x !== master)] : [master]) {
    if (masters.length > 1) panel.append(h('div', { class: 'label' }, m.name || 'Master'));
    panel.append(h('div', { class: 'gallery' }, (m.layoutIds || []).map((id) => deck.layouts[id]).filter(Boolean).map((l) => h('button', { type: 'button', class: l.id === current ? 'on' : '', dataset: { layout: l.id, name: l.name || '' }, onclick: () => { closeMenu(); onPick(l.id); } },
      picOf(slideSvg(deck, l, { url: (mid) => mediaUrl(doc, mid), id: `lp${++pickN}`, prompts: true, ratio: lineRatio })), h('span', {}, l.name || 'Layout')))));
  }
  return showPopover(anchor, panel);
}

// ---- themes ----------------------------------------------------------------------------------------
const themeShots = new Map();
/** A small picture of a theme's title slide. */
function themeShot(themeId, variant, fonts, size) {
  const key = `${themeId}|${variant}|${fonts || ''}|${size.w}x${size.h}`;
  if (themeShots.has(key)) return themeShots.get(key);
  const d = newDeck({ theme: themeId, variant, fonts, size });
  const slide = d.slides[d.order[0]];
  const spec = themeSpec(themeId);
  for (const s of slide.shapes) if (s.ph) s.text = textBody([para(isTitleType(s.ph.type) ? spec.name : spec.variants[variant] ? spec.variants[variant].name : '')]);
  const svg = slideSvg(d, slide, { id: `tp${++pickN}`, ratio: lineRatio });
  themeShots.set(key, svg);
  return svg;
}
/**
 * The theme gallery. `onPick({ theme, variant, fonts })` applies one of the twelve themes;
 * `onFile()` takes the theme of a PowerPoint file instead.
 */
export function themePicker(anchor, { onPick, onFile, onMaster }) {
  const doc = app.doc, deck = doc.deck;
  const now = themeInUse(deck);
  const size = deck.meta.size;
  const state = { theme: now ? now.theme : null, variant: now ? now.variant || 0 : 0, fonts: now ? now.fonts || null : null };
  const panel = h('div', { class: 'menu pop gallerymenu', role: 'dialog', 'aria-label': 'Theme', style: { width: '516px' } });
  const variants = h('div', { class: 'variants' });
  const fontSel = h('select', { 'aria-label': 'Fonts of the theme', onchange: () => { state.fonts = fontSel.value || null; if (state.theme) onPick({ ...state }); draw(); } });
  const gallery = h('div', { class: 'gallery' });
  function draw() {
    gallery.replaceChildren(...THEMES.map((t) => h('button', { type: 'button', class: t.id === state.theme ? 'on' : '', dataset: { theme: t.id }, onclick: () => { state.theme = t.id; state.variant = 0; state.fonts = null; onPick({ ...state }); draw(); } },
      picOf(themeShot(t.id, t.id === state.theme ? state.variant : 0, t.id === state.theme ? state.fonts : null, size)), h('span', {}, t.name))));
    const spec = state.theme ? themeSpec(state.theme) : null;
    variants.replaceChildren(...(spec ? spec.variants.map((v, i) => h('button', { type: 'button', class: i === state.variant ? 'on' : '', dataset: { variant: i }, title: `${spec.name} in ${v.name}`, onclick: () => { state.variant = i; onPick({ ...state }); draw(); } },
      h('span', { class: 'dots' }, [v.colors.lt1, v.colors.dk1, v.colors.accent1, v.colors.accent2, v.colors.accent3].map((cv) => h('i', { style: { background: `#${cv}` } }))), v.name)) : [h('span', { class: 'fontnote', style: { padding: '0' } }, 'This presentation has a theme of its own, from the file it came from. Choose a theme above to change every slide to it.')]));
    fontSel.replaceChildren(h('option', { value: '' }, spec ? `The theme's own (${(FONT_PAIRS.find((p) => p.id === spec.fonts) || FONT_PAIRS[0]).name})` : "The theme's own"), ...FONT_PAIRS.map((p) => h('option', { value: p.id }, p.name)));
    fontSel.value = state.fonts || '';
    fontSel.disabled = !spec;
  }
  draw();
  panel.append(h('div', { class: 'label' }, 'Themes'), gallery, h('div', { class: 'label' }, 'Colours'), variants, h('div', { class: 'label' }, 'Fonts'), fontSel,
    h('hr'),
    h('button', { type: 'button', role: 'menuitem', dataset: { id: 'theme-file' }, onclick: () => { closeMenu(); onFile(); } }, iconEl('open'), h('span', { class: 'lbl' }, 'Use the theme of a PowerPoint file or template…')),
    h('button', { type: 'button', role: 'menuitem', dataset: { id: 'theme-master' }, onclick: () => { closeMenu(); onMaster(); } }, iconEl('master'), h('span', { class: 'lbl' }, 'Edit the master and the layouts')));
  return showPopover(anchor, panel);
}
