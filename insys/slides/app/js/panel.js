// The Format panel at the right: every setting of what is selected (fill, outline, effects,
// size and position, how the box holds its text, the picture, the table), or of the slide
// when nothing is selected. The bar under the slide has the settings used most.
import { app, on, containerNow, partNow, refresh } from './state.js';
import { h } from './ui.js';
import { iconEl } from './icons.js';
import { pickFiles } from './platform.js';
import { editing, fitShapes } from './textedit.js';
import { isLine } from './stage.js';
import * as F from './format.js';
import { colorPicker, shown, shapePicker, shapeName } from './pickers.js';
import { setLine, WIDTHS, DASHES } from './floatbar.js';
import { boxOf, backgroundOf, findShape } from './core/model.js';
import { formatLength, parseLength, alphaOf, scheme, rgb } from './core/units.js';
import { ownBox } from './core/ops.js';
import { addMedia, sniff, canDraw } from './core/media.js';
import { TABLE_STYLES } from './core/tablestyles.js';
import { patternOn, PATTERN_NAMES, patternLabel } from './render/slide.js';
import { run } from './actions.js';

const $ = (id) => document.getElementById(id);
const PT = 12700;
const solid = (c) => ({ t: 'solid', c });
/** A colour with another transparency (0 = solid, 1 = clear). */
const withAlpha = (c, clear) => { const m = (c.m || []).filter(([op]) => !/^alpha/.test(op)); if (clear > 0.001) m.push(['alpha', Math.round((1 - clear) * 100000)]); const out = { ...c }; if (m.length) out.m = m; else delete out.m; return out; };
const clearOf = (c) => 1 - alphaOf(c);

// ---- small controls ----------------------------------------------------------------------------------
const row = (label, ...controls) => h('div', { class: 'prow' }, label != null ? h('span', { class: 'lab' }, label) : null, ...controls);
function numBox(value, apply, { title = '', cls = 'num', id = null } = {}) {
  const box = h('input', { type: 'text', class: cls, value, title, 'aria-label': title, spellcheck: false, dataset: id ? { id } : {} });
  const commit = () => { if (box.value !== value) apply(box.value); };
  box.addEventListener('change', commit);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); box.blur(); } else if (e.key === 'Escape') { box.value = value; box.blur(); e.preventDefault(); e.stopPropagation(); } e.stopPropagation(); });
  return box;
}
function slider(value, min, max, step, onInput, fmt = (v) => `${Math.round(v)}`, id = null) {
  const out = h('span', { class: 'val' }, fmt(value));
  const input = h('input', { type: 'range', min, max, step, value, dataset: id ? { id } : {} });
  input.addEventListener('input', () => { out.textContent = fmt(Number(input.value)); onInput(Number(input.value)); });
  input.addEventListener('keydown', (e) => e.stopPropagation());
  return [input, out];
}
function swatch(color, onPick, { none = null, title = 'Colour', id = null } = {}) {
  const bar = h('span', { class: `bar${color ? '' : ' none'}`, style: { background: color ? shown(color) : '' } });
  return h('button', { type: 'button', class: 'tb swbtn wide', title, 'aria-label': title, dataset: id ? { id } : {}, onclick: (e) => colorPicker(e.currentTarget, { value: color, none, title, onPick }) }, iconEl('palette'), bar);
}
const select = (options, value, onChange, id = null) => { const s = h('select', { dataset: id ? { id } : {}, onchange: () => onChange(s.value) }, options.map(([v, label]) => h('option', { value: v }, label))); s.value = value; s.addEventListener('keydown', (e) => e.stopPropagation()); return s; };
const check = (label, value, onChange, id = null) => h('div', { class: 'prow check' }, h('label', {}, h('input', { type: 'checkbox', checked: !!value, dataset: id ? { id } : {}, onchange: (e) => onChange(e.target.checked) }), label));
const seg = (options, value, onChange) => h('div', { class: 'seg' }, options.map(([v, label, icon]) => h('button', { type: 'button', class: v === value ? 'on' : '', title: label, 'aria-label': label, dataset: { v }, onclick: () => onChange(v) }, icon ? iconEl(icon) : label)));
const section = (title, ...kids) => h('section', { dataset: { sec: title.toLowerCase() } }, h('h3', {}, title), ...kids.flat().filter(Boolean));
const len = (v) => formatLength(v, app.settings.units);
const pt = (emu) => `${Math.round((emu / PT) * 100) / 100} pt`;
const readPt = (text) => { const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*(pt)?\s*$/i.exec(text); return m ? Math.round(Number(m[1].replace(',', '.')) * PT) : null; };
const readLen = (text) => parseLength(text, app.settings.units);

// ---- changing the selection ---------------------------------------------------------------------------
const shapesEdit = (label, fn, opts = {}) => F.editShapes(label, fn, { merge: opts.merge || null, fit: !!opts.fit, tops: !!opts.tops });
/** Change the fill of the selected shapes (or cells); fn(oldFill) gives the new one. */
function fillEdit(fn, merge = null) {
  const range = F.cellRange();
  if (range) { const doc = app.doc; doc.history.edit('Fill', [partNow(doc)], () => F.eachCell(F.cellRange(), (cell) => { cell.fill = fn(cell.fill || null); }), { merge }); return; }
  shapesEdit('Fill', (s) => { if (s.kind === 'kept' || s.kind === 'cxn' || s.kind === 'pic') return; s.fill = fn(s.fill || null); }, { merge });
}
function fxEdit(fn, merge = null) {
  shapesEdit('Effects', (s) => { if (s.kind === 'kept' || s.kind === 'tbl') return; const fx = { ...(s.fx || {}) }; fn(fx); delete fx.x; s.fx = fx; }, { merge });
}

// ---- the sections -----------------------------------------------------------------------------------
function fillSection(look, { cells = false } = {}) {
  const f = look.fill && !look.fill.ref ? look.fill : look.fill && look.fill.ref ? { t: 'solid', c: look.fill.ref.color || scheme('accent1') } : null;
  const type = !f ? 'none' : f.t === 'grp' ? 'none' : f.t;
  const kinds = [['none', 'No fill'], ['solid', 'One colour'], ['grad', 'Gradient']];
  if (!cells) kinds.push(['pic', 'Picture'], ['patt', 'Pattern']);
  const base = f && f.t === 'solid' ? f.c : f && f.t === 'grad' && f.stops.length ? f.stops[0].c : f && f.t === 'patt' ? f.fg : scheme('accent1');
  const out = [row('Fill with', select(kinds, type, (v) => {
    if (v === 'pic') { pictureFill(); return; }
    fillEdit(() => (v === 'none' ? { t: 'none' } : v === 'solid' ? solid(base) : v === 'grad' ? { t: 'grad', stops: [{ pos: 0, c: base }, { pos: 100000, c: scheme('bg1') }], lin: { ang: 90, scaled: false } } : { t: 'patt', prst: 'ltUpDiag', fg: base, bg: scheme('bg1') }));
  }, 'fill-type'))];
  if (type === 'solid') {
    out.push(row('Colour', swatch(f.c, (c) => fillEdit(() => solid(withAlpha(c, clearOf(f.c)))), { id: 'fill-color' })));
    out.push(row('See-through', ...slider(Math.round(clearOf(f.c) * 100), 0, 100, 1, (v) => fillEdit((old) => (old && old.t === 'solid' ? solid(withAlpha(old.c, v / 100)) : solid(withAlpha(f.c, v / 100))), 'fill-alpha'), (v) => `${Math.round(v)}%`, 'fill-alpha')));
  } else if (type === 'grad') {
    const stops = f.stops;
    const setStop = (i, c) => fillEdit((old) => { const g = structuredClone(old && old.t === 'grad' ? old : f); g.stops[i].c = c; return g; });
    out.push(row('Colours', h('div', { class: 'stops' }, stops.map((s, i) => swatch(s.c, (c) => setStop(i, c), { title: `Colour ${i + 1} of the gradient`, id: `grad-${i}` })))));
    out.push(row('Kind', select([['lin', 'Straight'], ['circle', 'From the middle']], f.path ? 'circle' : 'lin', (v) => fillEdit((old) => { const g = structuredClone(old && old.t === 'grad' ? old : f); if (v === 'circle') { delete g.lin; g.path = 'circle'; g.to = { l: 50000, t: 50000, r: 50000, b: 50000 }; } else { delete g.path; delete g.to; g.lin = { ang: 90, scaled: false }; } return g; }), 'grad-kind')));
    if (!f.path) out.push(row('Angle', ...slider((f.lin && f.lin.ang) || 0, 0, 359, 1, (v) => fillEdit((old) => { const g = structuredClone(old && old.t === 'grad' ? old : f); g.lin = { ...(g.lin || {}), ang: v }; return g; }, 'grad-ang'), (v) => `${Math.round(v)}°`, 'grad-angle')));
  } else if (type === 'patt') {
    const grid = h('div', { class: 'patgrid' }, PATTERN_NAMES.map((name) => {
      const cv = Object.assign(document.createElement('canvas'), { width: 16, height: 16 });
      const g = cv.getContext('2d'); const onAt = patternOn(name);
      g.fillStyle = '#fff'; g.fillRect(0, 0, 16, 16); g.fillStyle = '#333';
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (onAt(x % 8, y % 8)) g.fillRect(x, y, 1, 1);
      return h('button', { type: 'button', class: name === f.prst ? 'on' : '', title: patternLabel(name), 'aria-label': `Pattern: ${patternLabel(name)}`, dataset: { pattern: name }, style: { backgroundImage: `url(${cv.toDataURL()})`, backgroundSize: '16px 16px', imageRendering: 'pixelated' }, onclick: () => fillEdit((old) => ({ ...(old && old.t === 'patt' ? old : f), prst: name })) });
    }));
    out.push(grid, row('Lines', swatch(f.fg, (c) => fillEdit((old) => ({ ...(old && old.t === 'patt' ? old : f), fg: c })), { id: 'patt-fg' })), row('Behind', swatch(f.bg, (c) => fillEdit((old) => ({ ...(old && old.t === 'patt' ? old : f), bg: c })), { id: 'patt-bg' })));
  } else if (type === 'pic') {
    out.push(row('Picture', h('button', { type: 'button', class: 'tb', onclick: () => pictureFill() }, iconEl('image'), h('span', {}, 'Choose another…'))));
    out.push(row('See-through', ...slider(Math.round((1 - (f.alpha != null ? f.alpha : 1)) * 100), 0, 100, 1, (v) => fillEdit((old) => ({ ...(old && old.t === 'pic' ? old : f), alpha: 1 - v / 100 }), 'fill-alpha'), (v) => `${Math.round(v)}%`)));
  }
  return section(cells ? 'Cell fill' : 'Fill', out);
}
async function pictureFill(forSlide = false) {
  const [file] = await pickFiles({ kind: 'image', title: 'Fill with a picture' });
  if (!file) return;
  const kind = sniff(file.data);
  if (!kind || !canDraw(kind.type)) { const { toast } = await import('./ui.js'); toast('That file is not a picture Slides can show.', { error: true }); return; }
  const doc = app.doc;
  if (forSlide) { doc.history.edit('Slide background', [partNow(doc)], () => { containerNow(doc).bg = { fill: { t: 'pic', media: addMedia(doc.deck, file.data, { name: file.name }) } }; }); return; }
  let media = null;
  shapesEdit('Fill', (s) => { if (s.kind !== 'sp') return; media = media || addMedia(doc.deck, file.data, { name: file.name }); s.fill = { t: 'pic', media }; });
}
function lineSection(look, isLineShape) {
  const l = look.line || {};
  const has = l.fill && l.fill.t !== 'none';
  const color = has && l.fill.t === 'solid' ? l.fill.c : null;
  const out = [
    row(isLineShape ? 'Colour' : 'Outline', swatch(color, (c) => setLine({ fill: c ? solid(c) : { t: 'none' } }), { none: isLineShape ? null : 'No outline', id: 'line-color' })),
    row('Width', select(WIDTHS.map(([v, label]) => [String(v), label]).concat(WIDTHS.some(([v]) => Math.abs(v - (l.w != null ? l.w / PT : 0.75)) < 0.01) ? [] : [[String((l.w || 9525) / PT), pt(l.w || 9525)]]), String(WIDTHS.find(([v]) => Math.abs(v - (l.w != null ? l.w / PT : 0.75)) < 0.01)?.[0] ?? (l.w || 9525) / PT), (v) => setLine({ w: Math.round(Number(v) * PT) }), 'line-width')),
    row('Dashes', select(DASHES, DASHES.some(([v]) => v === l.dash) ? l.dash : 'solid', (v) => setLine({ dash: v === 'solid' ? null : v, custDash: null }), 'line-dash')),
  ];
  if (has && color) out.push(row('See-through', ...slider(Math.round(clearOf(color) * 100), 0, 100, 1, (v) => F.editShapes('Outline', (s) => { if (s.line && s.line.fill && s.line.fill.t === 'solid') s.line = { ...s.line, fill: solid(withAlpha(s.line.fill.c, v / 100)) }; else s.line = { ...(s.line || {}), fill: solid(withAlpha(color, v / 100)) }; }, { merge: 'line-alpha' }), (v) => `${Math.round(v)}%`)));
  if (isLineShape) {
    const ENDS = [['none', 'None'], ['triangle', 'Arrow'], ['stealth', 'Sharp arrow'], ['arrow', 'Open arrow'], ['diamond', 'Diamond'], ['oval', 'Dot']];
    const SIZES = [['sm', 'Small'], ['med', 'Medium'], ['lg', 'Large']];
    const end = (key, label) => {
      const e = l[key] && l[key].type && l[key].type !== 'none' ? l[key] : null;
      return [row(label, select(ENDS, e ? e.type : 'none', (v) => setLine({ [key]: v === 'none' ? null : { type: v, w: (e && e.w) || 'med', len: (e && e.len) || 'med' } }), `line-${key}`)),
        e ? row('Its size', select(SIZES, e.w || 'med', (v) => setLine({ [key]: { ...e, w: v, len: v } }))) : null];
    };
    out.push(...end('head', 'Start'), ...end('tail', 'End'));
  }
  out.push(row('Corners', select([['', 'As usual'], ['round', 'Round'], ['bevel', 'Cut'], ['miter', 'Pointed']], l.join || '', (v) => setLine({ join: v || null }))));
  return section(isLineShape ? 'Line' : 'Outline', out);
}
function effectsSection(look) {
  const fx = look.fx || {};
  const out = [];
  const sh = fx.shadow || null;
  out.push(check('Shadow', !!sh, (onNow) => fxEdit((x) => { if (onNow) x.shadow = { blur: 50800, dist: 38100, dir: 45, c: withAlpha(rgb('000000'), 0.6), algn: 'tl', rotWithShape: false }; else delete x.shadow; }), 'fx-shadow'));
  if (sh) {
    out.push(row('Colour', swatch(sh.c, (c) => fxEdit((x) => { x.shadow = { ...x.shadow, c: withAlpha(c, clearOf(sh.c)) }; }), { id: 'shadow-color' })),
      row('See-through', ...slider(Math.round(clearOf(sh.c) * 100), 0, 100, 1, (v) => fxEdit((x) => { x.shadow = { ...(x.shadow || sh), c: withAlpha((x.shadow || sh).c, v / 100) }; }, 'sh-a'), (v) => `${Math.round(v)}%`)),
      row('Blur', ...slider(Math.round((sh.blur || 0) / PT), 0, 100, 1, (v) => fxEdit((x) => { x.shadow = { ...(x.shadow || sh), blur: v * PT }; }, 'sh-b'), (v) => `${Math.round(v)} pt`)),
      row('Distance', ...slider(Math.round((sh.dist || 0) / PT), 0, 100, 1, (v) => fxEdit((x) => { x.shadow = { ...(x.shadow || sh), dist: v * PT }; }, 'sh-d'), (v) => `${Math.round(v)} pt`)),
      row('Angle', ...slider(Math.round(sh.dir || 0), 0, 359, 1, (v) => fxEdit((x) => { x.shadow = { ...(x.shadow || sh), dir: v }; }, 'sh-g'), (v) => `${Math.round(v)}°`)));
  }
  const glow = fx.glow || null;
  out.push(check('Glow', !!glow, (onNow) => fxEdit((x) => { if (onNow) x.glow = { rad: 101600, c: withAlpha(scheme('accent1'), 0.6) }; else delete x.glow; }), 'fx-glow'));
  if (glow) out.push(row('Colour', swatch(glow.c, (c) => fxEdit((x) => { x.glow = { ...x.glow, c: withAlpha(c, clearOf(glow.c)) }; }))), row('Size', ...slider(Math.round(glow.rad / PT), 1, 60, 1, (v) => fxEdit((x) => { x.glow = { ...(x.glow || glow), rad: v * PT }; }, 'glow'), (v) => `${Math.round(v)} pt`)));
  out.push(check('Soft edges', fx.soft > 0, (onNow) => fxEdit((x) => { if (onNow) x.soft = 63500; else delete x.soft; }), 'fx-soft'));
  if (fx.soft > 0) out.push(row('Size', ...slider(Math.round(fx.soft / PT), 1, 50, 1, (v) => fxEdit((x) => { x.soft = v * PT; }, 'soft'), (v) => `${Math.round(v)} pt`)));
  out.push(check('Reflection', !!fx.refl, (onNow) => fxEdit((x) => { if (onNow) x.refl = { blurRad: 6350, stA: 52000, stPos: 0, endA: 300, endPos: 35000, dist: 0, dir: 5400000, sy: -100000, algn: 'bl', rotWithShape: false }; else delete x.refl; }), 'fx-refl'));
  if (fx.refl) out.push(row('How much', ...slider(Math.round((fx.refl.endPos != null ? fx.refl.endPos : 35000) / 1000), 5, 100, 1, (v) => fxEdit((x) => { x.refl = { ...(x.refl || fx.refl), endPos: v * 1000 }; }, 'refl'), (v) => `${Math.round(v)}%`)));
  return section('Effects', out);
}
function placeSection(shapes) {
  const doc = app.doc, c = containerNow(doc);
  const s = shapes[0];
  const top = c.shapes.includes(s);
  const b = top ? boxOf(doc.deck, c, s) : { x: s.x || 0, y: s.y || 0, w: s.w || 0, h: s.h || 0, rot: s.rot || 0 };
  const set = (key, text) => {
    const v = key === 'rot' ? Number(String(text).replace(',', '.').replace('°', '')) : readLen(text);
    if (v == null || Number.isNaN(v)) { refresh(); return; }
    shapesEdit(key === 'rot' ? 'Rotate' : key === 'x' || key === 'y' ? 'Move' : 'Resize', (x) => {
      ownBox(doc.deck, c, x);
      if (key === 'rot') { const r = ((v % 360) + 360) % 360; if (r) x.rot = r; else delete x.rot; return; }
      if ((key === 'w' || key === 'h') && v < PT) return;
      if (x.kind === 'tbl' && key === 'w') { const k = v / (x.w || 1); x.cols = x.cols.map((cw) => Math.round(cw * k)); x.w = x.cols.reduce((a, cw) => a + cw, 0); return; }
      if (x.kind === 'tbl' && key === 'h') { const k = v / (x.h || 1); for (const r of x.rows) r.h = Math.round(r.h * k); x.h = x.rows.reduce((a, r) => a + r.h, 0); return; }
      if (x.kind === 'pic' && (key === 'w' || key === 'h') && lock.checked && x.w > 0 && x.h > 0) { const k = v / x[key]; x.w = Math.round(x.w * k); x.h = Math.round(x.h * k); return; }
      x[key] = v;
    }, { fit: true, tops: true });
  };
  const two = (a, b2) => h('div', { class: 'prow two' }, a, b2);
  const cell = (label, value, key) => h('span', {}, label, numBox(value, (t) => set(key, t), { title: { x: 'From the left edge of the slide', y: 'From the top edge of the slide', w: 'Width', h: 'Height', rot: 'Turn, in degrees' }[key], cls: '', id: `place-${key}` }));
  const lock = h('input', { type: 'checkbox', checked: s.kind === 'pic' });
  const out = [two(cell('X', len(b.x), 'x'), cell('Y', len(b.y), 'y')), two(cell('W', len(b.w), 'w'), cell('H', len(b.h), 'h'))];
  if (s.kind === 'pic') out.push(h('div', { class: 'prow check' }, h('label', {}, lock, 'Keep the proportions')));
  if (s.kind !== 'tbl') out.push(two(cell('Turn', `${Math.round((b.rot || 0) * 10) / 10}°`, 'rot'), h('span', {},
    h('button', { type: 'button', class: 'tb', title: 'Flip left to right', onclick: () => run('flip-h') }, iconEl('fliph')), h('button', { type: 'button', class: 'tb', title: 'Flip top to bottom', onclick: () => run('flip-v') }, iconEl('flipv')))));
  return section('Size and position', out);
}
function textBoxSection(t) {
  const p = t.props || {};
  const inset = (key, label) => h('span', {}, label, numBox(len(p[key] != null ? p[key] : (key === 'lIns' || key === 'rIns' ? 91440 : 45720)), (text) => { const v = readLen(text); if (v != null && v >= 0) F.setBodyProps({ [key]: v }); else refresh(); }, { title: `Space inside the box: ${label.toLowerCase()}`, cls: '' }));
  const isCell = t.shape && t.shape.kind === 'tbl';
  const out = [
    row('Text sits', seg([['t', 'At the top', 'vtop'], ['ctr', 'In the middle', 'vmid'], ['b', 'At the bottom', 'vbot']], p.anchor || 't', (v) => F.setBodyProps({ anchor: v }))),
  ];
  if (!isCell) {
    out.push(row('When it is full', select([['none', 'Let the text run over'], ['norm', 'Shrink the text to fit'], ['shape', 'Grow the box with the text']], p.autofit || 'none', (v) => F.setBodyProps({ autofit: v }), 'autofit')));
    out.push(check('Wrap the text in the box', p.wrap !== false, (v) => F.setBodyProps({ wrap: v }), 'wrap'));
    out.push(row('Columns', select([['1', 'One'], ['2', 'Two'], ['3', 'Three'], ['4', 'Four']], String(p.cols || 1), (v) => F.setBodyProps({ cols: Number(v) > 1 ? Number(v) : null, colGap: Number(v) > 1 ? (p.colGap || 228600) : null }), 'cols')));
    out.push(row('Direction', select([['horz', 'Across'], ['vert', 'Turned to the right'], ['vert270', 'Turned to the left']], ['vert', 'vert270'].includes(p.vert) ? p.vert : 'horz', (v) => F.setBodyProps({ vert: v === 'horz' ? null : v }))));
  }
  out.push(h('div', { class: 'prow two' }, inset('lIns', 'Left'), inset('rIns', 'Right')), h('div', { class: 'prow two' }, inset('tIns', 'Top'), inset('bIns', 'Bottom')));
  return section(isCell ? 'Text in the cell' : 'Text box', out);
}
function textSection(t) {
  const rp = t.rp || {}, pr = t.pr || {};
  const spacing = pr.lnSpc && pr.lnSpc.pct != null ? String(pr.lnSpc.pct / 100000) : pr.lnSpc && pr.lnSpc.pts != null ? 'pts' : '1';
  const LINES = [['0.8', '0.8'], ['0.9', '0.9'], ['1', 'Single'], ['1.15', '1.15'], ['1.5', '1.5'], ['2', 'Double']];
  if (!LINES.some(([v]) => v === spacing)) LINES.push([spacing, spacing === 'pts' ? `Exactly ${pr.lnSpc.pts} pt` : spacing]);
  const space = (key, label) => h('span', {}, label, numBox(pr[key] && pr[key].pts != null ? `${pr[key].pts} pt` : pr[key] && pr[key].pct != null ? `${Math.round(pr[key].pct / 1000)}%` : '0 pt', (text) => { const m = /^\s*(\d+(?:[.,]\d+)?)\s*(pt|%)?\s*$/.exec(text); if (!m) { refresh(); return; } const v = Number(m[1].replace(',', '.')); F.setPara({ [key]: m[2] === '%' ? { pct: Math.round(v * 1000) } : { pts: v } }); }, { title: `Space ${label.toLowerCase()} each paragraph`, cls: '' }));
  return section('Text', [
    row('Align', seg([['l', 'Left', 'left'], ['ctr', 'Centre', 'center'], ['r', 'Right', 'right'], ['just', 'Justify', 'justify']], pr.algn || 'l', (v) => F.setPara({ algn: v }))),
    row('Line spacing', select(LINES, spacing, (v) => { if (v !== 'pts') F.setPara({ lnSpc: Number(v) === 1 ? null : { pct: Math.round(Number(v) * 100000) } }); }, 'line-spacing')),
    h('div', { class: 'prow two' }, space('spcBef', 'Before'), space('spcAft', 'After')),
    row('Letter spacing', select([['-1.5', 'Very tight'], ['-0.75', 'Tight'], ['0', 'Normal'], ['1.5', 'Loose'], ['3', 'Very loose']].concat([-1.5, -0.75, 0, 1.5, 3].includes(rp.spc || 0) ? [] : [[String(rp.spc), `${rp.spc} pt`]]), String(rp.spc || 0), (v) => F.setRun({ spc: Number(v) || null }, 'Letter spacing'), 'letter-spacing')),
    row('More', h('div', { class: 'seg' },
      h('button', { type: 'button', class: rp.strike && rp.strike !== 'noStrike' ? 'on' : '', title: 'Strikethrough', onclick: () => run('strike') }, iconEl('strike')),
      h('button', { type: 'button', class: rp.base > 0 ? 'on' : '', title: 'Superscript', onclick: () => run('sup') }, iconEl('sup')),
      h('button', { type: 'button', class: rp.base < 0 ? 'on' : '', title: 'Subscript', onclick: () => run('sub') }, iconEl('sub')),
      h('button', { type: 'button', class: rp.cap === 'all' ? 'on' : '', title: 'All capitals', onclick: () => F.setRun({ cap: rp.cap === 'all' ? null : 'all' }, 'Capitals') }, iconEl('case')),
      h('button', { type: 'button', title: 'Take the formatting off', onclick: () => run('clear-format') }, iconEl('clear')))),
    row('List', h('div', { class: 'seg' },
      h('button', { type: 'button', class: pr.bu && pr.bu.t === 'char' ? 'on' : '', title: 'Bullets', onclick: () => run('bullets') }, iconEl('bullets')),
      h('button', { type: 'button', class: pr.bu && pr.bu.t === 'auto' ? 'on' : '', title: 'Numbering', onclick: () => run('numbers') }, iconEl('numbers')),
      h('button', { type: 'button', title: 'One level out', onclick: () => run('outdent') }, iconEl('outdent')),
      h('button', { type: 'button', title: 'One level in', onclick: () => run('indent') }, iconEl('indent')))),
  ]);
}
function pictureSection(s) {
  const doc = app.doc;
  const picEdit = (label, fn, merge) => F.editShapes(label, (x) => { if (x.kind === 'pic') fn(x); }, { merge });
  const prst = (s.geom && s.geom.prst) || 'rect';
  return section('Picture', [
    row('Brightness', ...slider(Math.round(s.bright || 0), -100, 100, 1, (v) => picEdit('Brightness', (x) => { if (v) x.bright = v; else delete x.bright; }, 'bright'), (v) => `${v > 0 ? '+' : ''}${Math.round(v)}`, 'bright')),
    row('Contrast', ...slider(Math.round(s.contrast || 0), -100, 100, 1, (v) => picEdit('Contrast', (x) => { if (v) x.contrast = v; else delete x.contrast; }, 'contrast'), (v) => `${v > 0 ? '+' : ''}${Math.round(v)}`, 'contrast')),
    row('Shape', h('button', { type: 'button', class: 'tb', dataset: { id: 'crop-shape' }, title: 'Cut the picture to a shape', onclick: (e) => shapePicker(e.currentTarget, (p) => picEdit('Crop to a shape', (x) => { x.geom = { prst: p }; }), prst) }, h('span', {}, shapeName(prst)), h('span', { class: 'car' }))),
    row('', h('button', { type: 'button', class: 'tb', onclick: () => run('crop') }, iconEl('crop'), h('span', {}, 'Crop')), h('button', { type: 'button', class: 'tb', onclick: () => run('replace-picture') }, iconEl('swap'), h('span', {}, 'Replace'))),
    row('', h('button', { type: 'button', class: 'tb', onclick: () => run('compress-pictures') }, iconEl('compress'), h('span', {}, 'Make pictures smaller…')), h('button', { type: 'button', class: 'tb', title: 'Take the changes to this picture off again', onclick: () => run('picture-reset') }, iconEl('undo'))),
    (() => { const m = doc.deck.media.get(s.media); return m ? h('p', { class: 'hintline' }, `${m.ext.toUpperCase()}, ${m.bytes.length >= 1048576 ? `${(m.bytes.length / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(m.bytes.length / 1024))} KB`}${s.crop ? ', cropped' : ''}`) : null; })(),
  ]);
}
function altSection(s) {
  return section('Alt text', [
    h('p', { class: 'hintline', style: { margin: '0 0 6px' } }, s.descr ? s.descr : 'None yet. Screen readers read it to people who cannot see this.'),
    h('button', { type: 'button', class: 'tb', onclick: () => run('alt-text') }, iconEl('alt'), h('span', {}, s.descr ? 'Change…' : 'Describe it…')),
  ]);
}
function tableSection(t) {
  const doc = app.doc;
  const tEdit = (label, fn) => doc.history.edit(label, [partNow(doc)], () => { const f = findShape(containerNow(doc), t.id); if (f) { fn(f.shape); fitShapes(doc.deck, containerNow(doc), [t.id]); } });
  const look = t.look || {};
  const styles = h('div', { class: 'tstyles' }, TABLE_STYLES.map((st) => {
    const b = h('button', { type: 'button', class: st.id === look.styleId ? 'on' : '', title: st.name, 'aria-label': `Table style ${st.name}`, dataset: { style: st.id }, onclick: () => tEdit('Table style', (x) => { x.look = { ...(x.look || {}), styleId: st.id }; }) });
    // four rows of the style's own colours: the header, then the bands
    const col = (part) => { const f = part && part.fill; return f && f.t === 'solid' ? shown(f.c) : null; };
    const whole = col(st.parts.wholeTbl) || '#ffffff', band = col(st.parts.band1H) || whole;
    b.append(...[col(st.parts.firstRow) || whole, band, whole, band].map((cv) => h('i', { style: { background: cv } })));
    return b;
  }));
  const opt = (key, label) => check(label, !!look[key], (v) => tEdit('Table options', (x) => { x.look = { ...(x.look || {}), [key]: v }; }), `tbl-${key}`);
  const border = (which) => {
    const range = F.cellRange();
    if (!range) return;
    const ln = which === 'none' ? { fill: { t: 'none' } } : { w: 12700, fill: solid(scheme('tx1')) };
    tEdit('Borders', (x) => {
      for (let r = range.r0; r <= range.r1; r++) for (let cc = range.c0; cc <= range.c1; cc++) {
        const cell = x.rows[r].cells[cc];
        if (!cell) continue;
        cell.borders = { ...(cell.borders || {}) };
        const outer = { t: r === range.r0, b: r === range.r1, l: cc === range.c0, r: cc === range.c1 };
        for (const side of ['t', 'b', 'l', 'r']) {
          if (which === 'all' || which === 'none' || (which === 'outer' && outer[side]) || (which === 'inner' && !outer[side])) cell.borders[side] = structuredClone(ln);
        }
      }
    });
  };
  return [
    section('Table style', styles, opt('firstRow', 'Header row'), opt('bandRow', 'Banded rows'), opt('firstCol', 'First column stands out'), opt('lastRow', 'Total row'), opt('lastCol', 'Last column stands out'), opt('bandCol', 'Banded columns')),
    section('Borders', row('Selected cells', h('div', { class: 'seg' }, [['all', 'All'], ['outer', 'Outside'], ['inner', 'Inside'], ['none', 'None']].map(([v, label]) => h('button', { type: 'button', dataset: { border: v }, onclick: () => border(v) }, label)))),
      h('p', { class: 'hintline' }, 'Drag over cells to pick them first. Without a pick the whole table is changed.')),
    section('Rows and columns', row('', h('button', { type: 'button', class: 'tb', onclick: () => run('row-below') }, iconEl('rowbelow'), h('span', {}, 'Row')), h('button', { type: 'button', class: 'tb', onclick: () => run('col-right') }, iconEl('colright'), h('span', {}, 'Column')), h('button', { type: 'button', class: 'tb', title: 'Delete the rows', onclick: () => run('delete-row') }, iconEl('rowdel')), h('button', { type: 'button', class: 'tb', title: 'Delete the columns', onclick: () => run('delete-col') }, iconEl('coldel'))),
      row('', h('button', { type: 'button', class: 'tb', onclick: () => run('merge-cells') }, iconEl('merge'), h('span', {}, 'Join cells')), h('button', { type: 'button', class: 'tb', onclick: () => run('split-cell') }, iconEl('split'), h('span', {}, 'Split')))),
  ];
}
function slideSections() {
  const doc = app.doc, c = containerNow(doc);
  const master = doc.view.mode === 'master';
  const bg = backgroundOf(doc.deck, c);
  const own = !!c.bg;
  const f = bg.fill || { t: 'solid', c: scheme('bg1') };
  const setBg = (fill, merge) => doc.history.edit('Slide background', [partNow(doc)], () => { const cc = containerNow(doc); if (fill) cc.bg = { fill }; else delete cc.bg; }, { merge });
  const type = f.t === 'grad' ? 'grad' : f.t === 'pic' ? 'pic' : 'solid';
  const base = f.t === 'solid' ? f.c : f.t === 'grad' && f.stops.length ? f.stops[0].c : scheme('bg1');
  const out = [
    row('Fill with', select([['inherit', master ? 'As the master sets it' : 'As the layout sets it'], ['solid', 'One colour'], ['grad', 'Gradient'], ['pic', 'Picture']], own ? type : 'inherit', (v) => {
      if (v === 'inherit') setBg(null); else if (v === 'solid') setBg(solid(base)); else if (v === 'grad') setBg({ t: 'grad', stops: [{ pos: 0, c: base }, { pos: 100000, c: scheme('bg2') }], lin: { ang: 90, scaled: false } }); else pictureFill(true);
    }, 'bg-type')),
  ];
  if (own && type === 'solid') out.push(row('Colour', swatch(f.c, (col) => setBg(solid(col)), { id: 'bg-color' })));
  if (own && type === 'grad') { out.push(row('Colours', h('div', { class: 'stops' }, f.stops.map((s, i) => swatch(s.c, (col) => { const g = structuredClone(f); g.stops[i].c = col; setBg(g); }))))); if (!f.path) out.push(row('Angle', ...slider((f.lin && f.lin.ang) || 0, 0, 359, 1, (v) => { const g = structuredClone(f); g.lin = { ...(g.lin || {}), ang: v }; setBg(g, 'bg-ang'); }, (v) => `${Math.round(v)}°`))); }
  if (own && type === 'pic') out.push(row('Picture', h('button', { type: 'button', class: 'tb', onclick: () => pictureFill(true) }, iconEl('image'), h('span', {}, 'Choose another…'))));
  if (!master) out.push(check('Hide what the master draws behind the slide', c.showMasterSp === false, (v) => doc.history.edit('Slide background', [partNow(doc)], () => { const cc = containerNow(doc); if (v) cc.showMasterSp = false; else delete cc.showMasterSp; }), 'hide-master'));
  const res = [section(master ? 'Background' : 'Slide background', out)];
  if (!master) res.push(section('This slide', h('div', { class: 'pbtns' }, h('button', { type: 'button', class: 'tb', onclick: (e) => run('layout', e.currentTarget) }, iconEl('layout'), h('span', {}, 'Layout')), h('button', { type: 'button', class: 'tb', onclick: () => run('transition') }, iconEl('transition'), h('span', {}, 'Transition'))),
    h('div', { class: 'pbtns' }, h('button', { type: 'button', class: 'tb', onclick: () => run('reset-slide') }, iconEl('undo'), h('span', {}, 'Reset to the layout')), h('button', { type: 'button', class: 'tb', onclick: () => run('hide-slide') }, iconEl(c.hidden ? 'eye' : 'eyeoff'), h('span', {}, c.hidden ? 'Show in the show' : 'Hide in the show')))));
  return res;
}

// ---- putting it together ---------------------------------------------------------------------------
function build() {
  const doc = app.doc, c = containerNow(doc);
  if (!doc || !c) return { title: 'Format', body: [h('div', { class: 'empty' }, 'Open a presentation to see its settings here.')] };
  const shapes = F.selShapes(doc);
  if (!shapes.length) return { title: doc.view.mode === 'master' ? 'This layout' : 'Slide', body: slideSections() };
  const leaf = F.leaves(shapes);
  const first = shapes[0];
  const look = F.lookNow(doc);
  const body = [];
  const t = F.textNow(doc);
  if (first.kind === 'tbl' && shapes.length === 1) {
    body.push(...tableSection(first), fillSection(look, { cells: true }));
    if (t.has) body.push(textSection(t), textBoxSection(t));
    body.push(placeSection(shapes), altSection(first));
    return { title: 'Table', body };
  }
  if (first.kind === 'kept' && shapes.length === 1) return { title: 'Kept item', body: [h('div', { class: 'empty' }, 'Slides keeps this item as it is in the file and shows a picture of it. It can be moved, resized and deleted here; to change what is inside, open the file in PowerPoint.'), placeSection(shapes)] };
  const lineLike = leaf.every((s) => isLine(doc.deck, c, s));
  const hasText = leaf.some((s) => s.kind === 'sp' && !isLine(doc.deck, c, s));
  if (first.kind === 'pic' && shapes.length === 1) body.push(pictureSection(first));
  if (!lineLike && leaf.some((s) => s.kind === 'sp')) body.push(fillSection(look));
  body.push(lineSection(look, lineLike));
  if (leaf.some((s) => s.kind !== 'tbl' && s.kind !== 'kept')) body.push(effectsSection(look));
  if (hasText && t.has) body.push(textSection(t), textBoxSection(t));
  if (shapes.length === 1) body.push(placeSection(shapes), altSection(first));
  const title = shapes.length > 1 ? `${shapes.length} items` : first.kind === 'pic' ? 'Picture' : first.kind === 'grp' ? 'Group' : lineLike ? 'Line' : first.ph ? 'Placeholder' : first.txBox ? 'Text box' : 'Shape';
  return { title, body };
}
let lastKey = '';
function draw() {
  const panel = $('panel');
  const open = !!app.doc && !!app.settings.panel && !(app.doc.view.sorter);
  if (panel.hidden !== !open) panel.hidden = !open;
  if (!open) { lastKey = ''; return; }
  // a field of the panel that is in use is left alone, so that typing and dragging a slider are not cut short
  const a = document.activeElement;
  if (a && panel.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && a.type !== 'checkbox') return;
  const doc = app.doc;
  const key = `${doc.id}|${doc.history.version}|${doc.view.mode}|${doc.view.slideId}|${JSON.stringify(doc.view.masterRef)}|${doc.sel.join()}|${JSON.stringify(doc.cell)}|${editing() ? `e${JSON.stringify(editing().effective().own)}` : ''}|${app.settings.units}`;
  if (key === lastKey) return;
  lastKey = key;
  const top = panel.scrollTop;
  const { title, body } = build();
  panel.replaceChildren(h('div', { class: 'phead' }, h('b', {}, title), h('button', { type: 'button', class: 'tb mini', title: 'Close the Format panel', 'aria-label': 'Close the Format panel', onclick: () => run('toggle-panel') }, iconEl('close'))), ...body.flat().filter(Boolean));
  panel.scrollTop = top;
}
export function initPanel() {
  const panel = $('panel');
  // a press on a button of the panel must not take the typing cursor out of the text
  panel.addEventListener('mousedown', (e) => { if (!/^(INPUT|SELECT|TEXTAREA|OPTION)$/.test(e.target.tagName)) e.preventDefault(); });
  // when a slider is let go, or a list has been chosen from, the panel shows the new state
  panel.addEventListener('change', (e) => { if (e.target.type === 'range' || e.target.tagName === 'SELECT') { e.target.blur(); lastKey = ''; refresh(); } });
  on('refresh', draw);
  on('panel', () => { lastKey = ''; draw(); });
  on('sel', () => refresh());
  draw();
}
