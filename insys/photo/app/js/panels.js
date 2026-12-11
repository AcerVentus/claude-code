// The tool strip with its options, and the side panel: layers, history, info.
import { app } from './state.js';
import { h, showMenu, toast } from './ui.js';
import { icon, applyIcons } from './icons.js';
import { tools, TOOL_GROUPS } from './tools.js';
import * as ops from './core/ops.js';
import { BLEND_MODES } from './core/blend.js';
import { GRADIENT_TYPES } from './core/paint.js';
import { thumbnail } from './core/render.js';
import { ADJUSTMENTS, histogram } from './core/adjust.js';
import { hasEffects } from './core/effects.js';
import { Bitmap } from './core/pixels.js';
import { toHex } from './core/color.js';
import { drawHistogram, openAdjustLayerPanel } from './dialogs.js';
import { keepOneRow } from '../vendor/suite/overflow.js';

const $ = (id) => document.getElementById(id);
const mac = () => app.platform === 'darwin';

// ---- tool strip -----------------------------------------------------------------------------
const groupTool = TOOL_GROUPS.map((g) => g[0]); // the tool each group shows
const groupOf = (id) => TOOL_GROUPS.findIndex((g) => g.includes(id));
export const toolForKey = (key) => {
  // the same letter again steps through the tools of the group
  const ids = TOOL_GROUPS.flat().filter((id) => tools[id].key === key);
  if (!ids.length) return null;
  const i = ids.indexOf(app.tool);
  if (i >= 0) return ids[(i + 1) % ids.length];
  return ids.find((id) => groupTool[groupOf(id)] === id) || ids[0];
};
export function renderTools() {
  const box = $('tools');
  box.replaceChildren(...TOOL_GROUPS.map((group, gi) => {
    const id = group.includes(app.tool) ? app.tool : groupTool[gi], t = tools[id], many = group.length > 1;
    const b = h('button', {
      class: `tool${app.tool === id ? ' active' : ''}${many ? ' many' : ''}`, role: 'radio', 'aria-checked': String(app.tool === id), 'aria-label': t.label,
      title: `${t.label}${t.key ? ` (${t.key.toUpperCase()})` : ''}${many ? '. Click again or right-click for more tools.' : ''}`, dataset: { tool: id },
      onclick: () => { if (many && app.tool === id) flyout(b, group); else app.actions.setTool(id); },
      oncontextmenu: (e) => { e.preventDefault(); if (many) flyout(b, group); },
    });
    b.innerHTML = icon(id);
    return b;
  }));
}
function flyout(anchor, group) {
  showMenu(anchor, group.map((id) => ({ id: `tool-${id}`, label: tools[id].label, hint: tools[id].key ? tools[id].key.toUpperCase() : '', checked: app.tool === id, fn: () => app.actions.setTool(id) })));
}
export function noteTool(id) { const g = groupOf(id); if (g >= 0) groupTool[g] = id; }

// ---- options of the current tool ---------------------------------------------------------------
const S = (key, label, min, max, unit = 'px', step = 1) => ({ key, label, type: 'range', min, max, unit, step });
const B = (key, label) => ({ key, label, type: 'bool' });
const L = (key, label, options) => ({ key, label, type: 'select', options });
const SELECT = [L('mode', 'Mode', [['replace', 'New selection'], ['add', 'Add to selection'], ['subtract', 'Take away'], ['intersect', 'Keep the overlap']]), S('feather', 'Feather', 0, 250), B('antialias', 'Smooth edges')];
const SIZE = S('size', 'Size', 1, 1000), HARD = S('hardness', 'Hardness', 0, 100, '%'), OPAC = S('opacity', 'Opacity', 1, 100, '%'), FLOW = S('flow', 'Flow', 1, 100, '%');
const RANGE = L('range', 'Works on', [['shadows', 'Shadows'], ['midtones', 'Midtones'], ['highlights', 'Highlights']]);
const SHAPE = [L('style', 'Style', [['fill', 'Filled'], ['outline', 'Outline']]), S('width', 'Line width', 1, 200)];
const OPTIONS = {
  move: { items: [B('autoSelect', 'Pick the layer under the pointer')], buttons: [['transform', 'Transform…'], ['layer-flip-h', 'Flip'], ['layer-rotate-cw', 'Rotate 90°']] },
  'select-rect': { group: 'select', items: SELECT }, 'select-ellipse': { group: 'select', items: SELECT },
  lasso: { group: 'select', items: SELECT }, 'lasso-poly': { group: 'select', items: SELECT },
  wand: { items: [S('tolerance', 'Tolerance', 0, 255, ''), B('contiguous', 'Only touching areas'), B('sampleAll', 'Look at all layers'), B('antialias', 'Smooth edges')] },
  'quick-select': { items: [S('size', 'Size', 1, 500), S('tolerance', 'Tolerance', 0, 255, '')] },
  crop: { items: [L('ratio', 'Shape', [['free', 'Free'], ['original', 'Same as the picture'], ['1:1', 'Square (1:1)'], ['4:3', '4:3'], ['3:2', '3:2'], ['16:9', '16:9'], ['3:4', '3:4'], ['2:3', '2:3'], ['9:16', '9:16']])], buttons: [['crop-apply', 'Crop', true], ['tool-cancel', 'Cancel']] },
  eyedropper: { items: [B('sampleAll', 'Look at all layers')] },
  brush: { items: [SIZE, HARD, OPAC, FLOW] },
  pencil: { items: [S('size', 'Size', 1, 200), OPAC] },
  eraser: { items: [SIZE, HARD, OPAC, FLOW] },
  bucket: { items: [S('tolerance', 'Tolerance', 0, 255, ''), OPAC, B('contiguous', 'Only touching areas'), B('sampleAll', 'Look at all layers')] },
  gradient: { items: [L('type', 'Shape', GRADIENT_TYPES), L('preset', 'Colours', [['fg-bg', 'Painting to background colour'], ['fg-transparent', 'Painting colour to transparent'], ['black-white', 'Black to white'], ['rainbow', 'Rainbow'], ['sunset', 'Sunset']]), OPAC, B('reverse', 'Reverse')] },
  clone: { items: [SIZE, HARD, OPAC, B('sampleAll', 'Copy from all layers')] },
  heal: { items: [SIZE, HARD, B('sampleAll', 'Copy from all layers')] },
  'spot-heal': { items: [SIZE] },
  redeye: { items: [S('size', 'Pupil size', 4, 400)] },
  dodge: { items: [SIZE, HARD, S('exposure', 'Strength', 1, 100, '%'), RANGE] },
  burn: { items: [SIZE, HARD, S('exposure', 'Strength', 1, 100, '%'), RANGE] },
  sponge: { items: [SIZE, HARD, FLOW, L('mode', 'Colours', [['desaturate', 'Weaker'], ['saturate', 'Stronger']])] },
  blur: { items: [SIZE, HARD, S('strength', 'Strength', 1, 100, '%')] },
  sharpen: { items: [SIZE, HARD, S('strength', 'Strength', 1, 100, '%')] },
  smudge: { items: [SIZE, HARD, S('strength', 'Strength', 1, 100, '%')] },
  text: { note: 'Click on the picture to add text. Click text that is there to change it.' },
  'shape-rect': { group: 'shape', items: [...SHAPE, S('radius', 'Round corners', 0, 500)] },
  'shape-ellipse': { group: 'shape', items: SHAPE },
  'shape-line': { group: 'shape', items: [S('width', 'Line width', 1, 200)] },
  hand: { buttons: [['zoom-fit', 'Fit the window'], ['zoom-100', 'Actual size']] },
  zoom: { buttons: [['zoom-fit', 'Fit the window'], ['zoom-100', 'Actual size'], ['zoom-in', 'Zoom in'], ['zoom-out', 'Zoom out']] },
  transform: { note: 'Drag the box on the picture.', buttons: [['transform-apply', 'Apply', true], ['tool-cancel', 'Cancel']] },
};
let optionsRow = null;
export function renderToolOptions() {
  const box = $('toolOptions'), spec = OPTIONS[app.tool] || {}, o = app.opts[spec.group || app.tool] || {};
  const kids = [h('b', { class: 'toolname' }, tools[app.tool].label)];
  for (const it of spec.items || []) {
    if (it.type === 'range') {
      const sliderMax = it.key === 'size' ? Math.min(it.max, 300) : it.max;
      const range = h('input', { type: 'range', min: it.min, max: sliderMax, step: it.step, value: Math.min(o[it.key], sliderMax), 'aria-label': it.label, tabIndex: -1 });
      const num = h('input', { type: 'number', min: it.min, max: it.max, step: it.step, value: o[it.key], name: `opt-${it.key}`, 'aria-label': it.label });
      const set = (v, from) => { v = Math.max(it.min, Math.min(it.max, v)); o[it.key] = v; if (from !== num) num.value = v; if (from !== range) range.value = Math.min(v, sliderMax); app.view.request(); };
      range.addEventListener('input', () => set(Number(range.value), range));
      num.addEventListener('input', () => { if (num.value !== '' && Number.isFinite(Number(num.value))) set(Number(num.value), num); });
      num.addEventListener('change', () => set(Number(num.value) || it.min, null));
      num.addEventListener('keydown', (e) => { if (e.key === 'Enter') num.blur(); }); // Enter hands the keyboard back to the picture
      kids.push(h('label', { class: 'opt' }, h('span', {}, it.label), range, h('span', { class: 'numbox' }, num, it.unit ? h('i', {}, it.unit) : null)));
    } else if (it.type === 'bool') {
      const c = h('input', { type: 'checkbox', checked: !!o[it.key], name: `opt-${it.key}` });
      c.addEventListener('change', () => { o[it.key] = c.checked; });
      kids.push(h('label', { class: 'opt check' }, c, h('span', {}, it.label)));
    } else if (it.type === 'select') {
      const s = h('select', { name: `opt-${it.key}`, 'aria-label': it.label }, it.options.map((op) => h('option', { value: op[0], selected: op[0] === o[it.key] }, op[1])));
      s.addEventListener('change', () => { o[it.key] = s.value; s.blur(); app.view.request(); });
      kids.push(h('label', { class: 'opt' }, h('span', {}, it.label), s));
    }
  }
  if (spec.note) kids.push(h('span', { class: 'opt note' }, spec.note));
  if (app.tool === 'clone' || app.tool === 'heal') kids.push(h('span', { class: 'opt note' }, `${mac() ? 'Option' : 'Alt'}-click sets where to copy from.`));
  for (const b of spec.buttons || []) kids.push(h('button', { class: `optbtn${b[2] ? ' primary' : ''}`, dataset: { action: b[0] } }, b[1]));
  // the row is one row: the options a narrow window cannot show go under "More options" at its end
  if (!optionsRow) optionsRow = keepOneRow(box, { more: $('optionsMore'), sep: '.none' });
  optionsRow.set(kids);
}
export function renderColors() {
  $('fgColor').style.background = toHex(app.fg); $('bgColor').style.background = toHex(app.bg);
  $('fgColor').title = `Painting colour ${toHex(app.fg)}`; $('bgColor').title = `Background colour ${toHex(app.bg)}`;
}

// ---- layers --------------------------------------------------------------------------------------
const thumbs = new Map(); // layer id -> { rev, canvas, maskCanvas }
function thumbCanvas(bmp) {
  const c = h('canvas', { width: bmp.w, height: bmp.h });
  c.getContext('2d').putImageData(new ImageData(bmp.data, bmp.w, bmp.h), 0, 0);
  return c;
}
function maskThumb(d, layer, size) {
  const m = layer.mask, scale = Math.min(size / d.w, size / d.h), tw = Math.max(1, Math.round(d.w * scale)), th = Math.max(1, Math.round(d.h * scale)), out = new Bitmap(tw, th);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    const sx = Math.floor((x + 0.5) / scale) - layer.x, sy = Math.floor((y + 0.5) / scale) - layer.y, o = (y * tw + x) * 4;
    const v = sx >= 0 && sy >= 0 && sx < m.w && sy < m.h ? m.data[sy * m.w + sx] : 0;
    out.data[o] = out.data[o + 1] = out.data[o + 2] = v; out.data[o + 3] = 255;
  }
  return out;
}
let dragId = 0;
export function renderLayers() {
  const d = app.doc, list = $('layerList');
  if (!d) { list.replaceChildren(); return; }
  const alive = new Set(d.layers.map((l) => l.id));
  for (const id of [...thumbs.keys()]) if (!alive.has(id)) thumbs.delete(id);
  const rows = [];
  for (let i = d.layers.length - 1; i >= 0; i--) {
    const l = d.layers[i], active = l.id === d.activeId;
    let t = thumbs.get(l.id);
    if (!t || t.rev !== l.rev || t.w !== d.w || t.h !== d.h) {
      t = { rev: l.rev, w: d.w, h: d.h, canvas: l.bmp ? thumbCanvas(thumbnail(d, { ...l, mask: null }, 64)) : null, maskCanvas: l.mask ? thumbCanvas(maskThumb(d, l, 64)) : null };
      thumbs.set(l.id, t);
    }
    const eye = h('button', { class: `eye${l.visible ? '' : ' off'}`, title: l.visible ? 'Hide this layer' : 'Show this layer', 'aria-label': l.visible ? 'Hide layer' : 'Show layer', 'aria-pressed': String(l.visible), dataset: { act: 'eye' } });
    eye.innerHTML = icon(l.visible ? 'eye' : 'eyeoff');
    const pic = h('span', { class: `thumb${active && !d.maskEdit ? ' on' : ''}${l.kind === 'adjust' ? ' adj' : ''}`, title: l.kind === 'adjust' ? 'Adjustment: double-click to change its settings' : l.kind === 'text' ? 'Text: double-click to change it' : 'The layer\'s pixels', dataset: { act: 'pixels' } });
    if (l.kind === 'adjust') pic.innerHTML = icon('adjust'); else if (t.canvas) pic.append(t.canvas);
    const mask = l.mask ? h('span', { class: `thumb mask${active && d.maskEdit ? ' on' : ''}${l.maskOn ? '' : ' disabled'}`, title: 'The layer\'s mask: white shows the layer, black hides it. Click to paint on the mask.', dataset: { act: 'mask' } }, t.maskCanvas) : null;
    const name = h('span', { class: 'lname', title: l.name }, l.name);
    const marks = h('span', { class: 'marks' });
    if (l.kind === 'text') marks.append(h('span', { class: 'mark', title: 'Text layer' }, 'T'));
    if (hasEffects(l)) { const m = h('span', { class: 'mark', title: 'Has effects' }); m.innerHTML = icon('fx'); marks.append(m); }
    if (l.locked) { const m = h('button', { class: 'mark', title: 'Locked. Click to unlock.', dataset: { act: 'lock' }, 'aria-label': 'Unlock layer' }); m.innerHTML = icon('lock'); marks.append(m); }
    const sub = l.blend !== 'normal' || l.opacity < 1 ? h('small', {}, [l.blend !== 'normal' ? (BLEND_MODES.find((b) => b[0] === l.blend) || [0, l.blend])[1] : null, l.opacity < 1 ? `${Math.round(l.opacity * 100)}%` : null].filter(Boolean).join(' · ')) : null;
    const row = h('div', { class: `layer${active ? ' active' : ''}${l.visible ? '' : ' hiddenlayer'}`, role: 'option', 'aria-selected': String(active), draggable: true, dataset: { id: l.id, index: i } },
      eye, pic, mask, h('span', { class: 'ltext' }, name, sub), marks);
    rows.push(row);
  }
  list.replaceChildren(...rows);
  const a = d.active;
  $('layerBlend').value = a ? a.blend : 'normal';
  $('layerBlend').disabled = !a || a.kind === 'adjust';
  $('layerOpacity').value = a ? Math.round(a.opacity * 100) : 100;
  $('layerOpacityRange').value = a ? Math.round(a.opacity * 100) : 100;
}
function startRename(row, layer) {
  const span = row.querySelector('.lname'), input = h('input', { type: 'text', value: layer.name, class: 'rename', maxLength: 80, 'aria-label': 'Layer name' });
  span.replaceWith(input);
  input.focus(); input.select();
  let done = false;
  const finish = (ok) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (ok && name && name !== layer.name) app.guard(() => ops.setLayerProps(app.doc, layer.id, { name }, 'Rename layer'));
    else renderLayers();
  };
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); });
  input.addEventListener('blur', () => finish(true));
}
export function layerMenuItems() {
  const d = app.doc, l = d.active, A = (id) => app.actions.item(id);
  return [A('layer-new'), A('layer-duplicate'), A('layer-delete'), A('layer-rename'), '-', A('layer-from-copy'), A('layer-from-cut'), '-',
    A('mask-add'), A('mask-hide-all'), ...(l && l.mask ? [A('mask-toggle'), A('mask-invert'), A('mask-apply'), A('mask-delete')] : []), '-',
    A('layer-effects'), A('layer-rasterize'), A('layer-lock'), A('select-layer'), '-', A('layer-up'), A('layer-down'), A('layer-top'), A('layer-bottom'), '-', A('merge-down'), A('merge-visible'), A('stamp-visible'), A('flatten')];
}
export function initPanels() {
  const list = $('layerList');
  $('layerBlend').replaceChildren(...BLEND_MODES.map((b) => h('option', { value: b[0] }, b[1])));
  list.addEventListener('click', (e) => {
    const row = e.target.closest('.layer'), d = app.doc;
    if (!row || !d || app.busyPanel) return;
    const id = Number(row.dataset.id), l = d.layer(id), act = (e.target.closest('[data-act]') || { dataset: {} }).dataset.act;
    if (!l) return;
    if (act === 'eye') { app.guard(() => ops.setLayerProps(d, id, { visible: !l.visible }, l.visible ? 'Hide layer' : 'Show layer')); return; }
    if (act === 'lock') { app.guard(() => ops.setLayerProps(d, id, { locked: false }, 'Unlock layer')); return; }
    d.setActive(id);
    if (act === 'mask') { if (e.shiftKey) app.guard(() => ops.setLayerProps(d, id, { maskOn: !l.maskOn }, l.maskOn ? 'Turn mask off' : 'Turn mask on')); else d.setMaskEdit(true); }
    else if (act === 'pixels' && l.kind !== 'adjust') d.setMaskEdit(false);
  });
  list.addEventListener('dblclick', (e) => {
    const row = e.target.closest('.layer'), d = app.doc;
    if (!row || !d || app.busyPanel) return;
    const l = d.layer(Number(row.dataset.id));
    if (!l || e.target.closest('.eye')) return;
    if (e.target.closest('.thumb') && l.kind === 'adjust') openAdjustLayerPanel(l);
    else if (e.target.closest('.thumb') && l.kind === 'text') app.actions.run('text-edit');
    else startRename(row, l);
  });
  list.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.layer');
    if (!row || !app.doc || app.busyPanel) return;
    e.preventDefault();
    app.doc.setActive(Number(row.dataset.id));
    showMenu({ x: e.clientX, y: e.clientY }, layerMenuItems());
  });
  // drag a layer up or down to change the order
  list.addEventListener('dragstart', (e) => { const row = e.target.closest('.layer'); if (!row || app.busyPanel) { e.preventDefault(); return; } dragId = Number(row.dataset.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(dragId)); });
  const clearMarks = () => list.querySelectorAll('.dropabove, .dropbelow').forEach((el) => el.classList.remove('dropabove', 'dropbelow'));
  list.addEventListener('dragover', (e) => {
    const row = e.target.closest('.layer');
    if (!dragId || !row) return;
    e.preventDefault();
    clearMarks();
    const r = row.getBoundingClientRect();
    row.classList.add(e.clientY < r.top + r.height / 2 ? 'dropabove' : 'dropbelow');
  });
  list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) clearMarks(); });
  list.addEventListener('drop', (e) => {
    const row = e.target.closest('.layer'), d = app.doc;
    e.preventDefault();
    const id = dragId; dragId = 0;
    const above = row && row.classList.contains('dropabove');
    clearMarks();
    if (!row || !id || !d) return;
    const from = d.indexOf(id), target = Number(row.dataset.index);
    // the list shows the top layer first, so "above a row" means a higher place in the stack
    let to = above ? target + 1 : target;
    if (from < to) to--;
    app.guard(() => ops.moveLayer(d, id, to));
  });
  list.addEventListener('dragend', () => { dragId = 0; clearMarks(); });

  $('layerBlend').addEventListener('change', (e) => { const d = app.doc; if (d && d.active) app.guard(() => ops.setLayerProps(d, d.activeId, { blend: e.target.value }, 'Blend mode')); e.target.blur(); });
  // dragging the slider shows the opacity at once; letting go makes it one step of the history
  let startOpacity = null;
  const liveOpacity = (v) => { const d = app.doc, l = d && d.active; if (!l) return; if (startOpacity === null) startOpacity = l.opacity; l.opacity = Math.max(0, Math.min(1, v / 100)); app.view.invalidate(); };
  const commitOpacity = (v) => {
    const d = app.doc, l = d && d.active;
    if (!l) return;
    const target = Math.max(0, Math.min(1, v / 100));
    if (startOpacity !== null) { l.opacity = startOpacity; startOpacity = null; }
    if (target !== l.opacity) app.guard(() => ops.setLayerProps(d, l.id, { opacity: target }, 'Layer opacity')); else app.view.invalidate();
  };
  $('layerOpacityRange').addEventListener('input', (e) => { $('layerOpacity').value = e.target.value; liveOpacity(Number(e.target.value)); });
  $('layerOpacityRange').addEventListener('change', (e) => commitOpacity(Number(e.target.value)));
  $('layerOpacity').addEventListener('change', (e) => commitOpacity(Number(e.target.value) || 0));

  $('historyList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-step]'), d = app.doc;
    if (!row || !d) return;
    if (app.busyPanel) { toast(`Finish or cancel "${app.busyPanel.title}" first.`); return; }
    d.goTo(Number(row.dataset.step));
  });
  for (const tab of document.querySelectorAll('#sidebar .tab')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('#sidebar .tab')) { const on = t === tab; t.classList.toggle('active', on); t.setAttribute('aria-selected', String(on)); $(t.dataset.pane).hidden = !on; }
      if (tab.dataset.pane === 'infoPane') renderInfo();
      if (tab.dataset.pane === 'historyPane') renderHistory();
    });
  }
  applyIcons(document);
}

// ---- history ----------------------------------------------------------------------------------------
export function renderHistory() {
  const d = app.doc, list = $('historyList');
  if (!d || $('historyPane').hidden) return;
  const rows = [h('button', { class: `hrow${d.historyIndex === 0 ? ' current' : ''}`, role: 'option', dataset: { step: 0 } }, 'Start')];
  d.history.forEach((e, i) => rows.push(h('button', { class: `hrow${d.historyIndex === i + 1 ? ' current' : ''}${i + 1 > d.historyIndex ? ' undone' : ''}`, role: 'option', 'aria-selected': String(d.historyIndex === i + 1), dataset: { step: i + 1 } }, e.label)));
  list.replaceChildren(...rows);
  const cur = list.querySelector('.current');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

// ---- info --------------------------------------------------------------------------------------------
const row = (k, v) => h('tr', {}, h('td', {}, k), h('td', {}, v));
const bytesText = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
let infoTimer = 0;
export function renderInfo() {
  if ($('infoPane').hidden) return;
  clearTimeout(infoTimer);
  infoTimer = setTimeout(() => {
    const d = app.doc, v = app.view;
    if (!d || $('infoPane').hidden) return;
    $('docTable').replaceChildren(row('Size', `${d.w} × ${d.h} pixels`), row('Megapixels', (d.w * d.h / 1e6).toFixed(2)), row('Layers', String(d.layers.length)), row('Memory', bytesText(d.bytes)),
      row('Selection', d.selection ? 'Yes' : 'None'), row('File', app.file.name));
    // the histogram of the whole picture as it looks now, from a small copy
    v.sync(); v.compose();
    const k = Math.min(1, Math.sqrt(250000 / (d.w * d.h))), w = Math.max(1, Math.round(d.w * k)), hh = Math.max(1, Math.round(d.h * k));
    const c = document.createElement('canvas'); c.width = w; c.height = hh;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(v.comp, 0, 0, w, hh);
    drawHistogram($('histogram'), histogram(new Bitmap(w, hh, g.getImageData(0, 0, w, hh).data)), 'all');
  }, 150);
}
let probe = null;
export function renderPointer(p) {
  const d = app.doc;
  $('statusPos').textContent = d && p && p.x >= 0 && p.y >= 0 && p.x < d.w && p.y < d.h ? `${Math.floor(p.x)}, ${Math.floor(p.y)}` : '';
  if ($('infoPane').hidden || !d) return;
  const t = $('infoTable'), x = p ? Math.floor(p.x) : -1, y = p ? Math.floor(p.y) : -1;
  if (x < 0 || y < 0 || x >= d.w || y >= d.h || !app.view.comp) { t.replaceChildren(row('Position', 'Outside the picture')); return; }
  if (!probe) { probe = document.createElement('canvas'); probe.width = probe.height = 1; }
  const g = probe.getContext('2d', { willReadFrequently: true });
  g.clearRect(0, 0, 1, 1); g.drawImage(app.view.comp, x, y, 1, 1, 0, 0, 1, 1);
  const c = g.getImageData(0, 0, 1, 1).data;
  t.replaceChildren(row('Position', `${x}, ${y}`), row('Red, green, blue', c[3] ? `${c[0]}, ${c[1]}, ${c[2]}` : 'Transparent'), row('Hex', c[3] ? toHex(c) : ''), row('Opacity', `${Math.round((c[3] / 255) * 100)}%`));
}

export function renderStatus() {
  const d = app.doc, v = app.view;
  $('statusSize').textContent = d ? `${d.w} × ${d.h} px` : '';
  $('zoomLabel').textContent = d ? `${v.zoom >= 0.1 ? Math.round(v.zoom * 100) : (v.zoom * 100).toFixed(1)}%` : '';
  $('btnUndo').disabled = !d || !d.canUndo; $('btnRedo').disabled = !d || !d.canRedo;
  if (d) {
    $('btnUndo').title = d.canUndo ? `Undo ${d.history[d.historyIndex - 1].label} (${mac() ? '⌘Z' : 'Ctrl+Z'})` : 'Nothing to undo';
    $('btnRedo').title = d.canRedo ? `Redo ${d.history[d.historyIndex].label} (${mac() ? '⇧⌘Z' : 'Ctrl+Y'})` : 'Nothing to redo';
  }
  const name = $('docName');
  name.textContent = d ? `${app.file.name}${d.dirty ? ' •' : ''}` : '';
  name.title = d ? (app.file.path || app.file.name) + (d.dirty ? ' (changes not saved)' : '') : '';
}
export { ADJUSTMENTS };
