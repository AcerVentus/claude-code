// Dialogs and the floating panel: adjustments and filters with a live preview,
// the colour picker, text, layer effects, picture and canvas size, export.
import { app } from './state.js';
import { h, dialog, formDialog, toast, busy } from './ui.js';
import * as ops from './core/ops.js';
import { ADJUSTMENTS, defaultParams, compileAdjustment, histogram, curveLut, IDENTITY_CURVE } from './core/adjust.js';
import { FILTERS, filterDefaults, applyFilter } from './core/filters.js';
import { Bitmap, intersect, RESAMPLE_METHODS } from './core/pixels.js';
import { parseHex, toHex, rgbToHsv, hsvToRgb } from './core/color.js';
import { renderText, FONTS } from './draw.js';
import { bitmapToCanvas } from './view.js';

const LARGE = 6e6; // from this many pixels on, show "working" while something is applied

/** Run a change to the picture; show the busy overlay for big pictures so the window does not seem stuck. */
export async function heavy(text, fn) {
  const d = app.doc, l = d && d.active, n = l && l.bmp ? l.bmp.w * l.bmp.h : d ? d.w * d.h : 0;
  if (n >= LARGE) return busy(text, async () => app.guard(fn));
  return app.guard(fn);
}

// ---- the floating panel ---------------------------------------------------------------------
let current = null;
export const panelOpen = () => !!current;
export function closePanel(apply = false) { if (current) current.close(apply); }
/**
 * Show a panel over the corner of the picture. The picture stays visible, so changes can be
 * previewed on it. `apply` and `cancel` run when the panel closes.
 */
export function openPanel({ title, body, apply, cancel, applyLabel = 'Apply', reset = null }) {
  if (current) current.close(false);
  const el = document.getElementById('panel');
  const me = {
    title,
    close(ok) {
      if (current !== me) return;
      current = null; app.busyPanel = null;
      el.hidden = true; el.replaceChildren();
      document.removeEventListener('keydown', onKey, true);
      Promise.resolve().then(() => (ok ? apply() : cancel && cancel())).catch((err) => { console.error(err); toast(`That did not work: ${err.message}`, { error: true }); }).finally(() => app.emit('panel'));
    },
  };
  const onKey = (e) => {
    if (document.getElementById('dialogs').childElementCount) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); me.close(false); }
    else if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'BUTTON' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); me.close(true); }
  };
  const head = h('div', { class: 'phead' }, h('b', {}, title), h('button', { class: 'tb x', title: 'Cancel', 'aria-label': 'Cancel', onclick: () => me.close(false) }, '×'));
  el.replaceChildren(head, h('div', { class: 'pbody' }, body),
    h('div', { class: 'buttons' }, reset ? h('button', { dataset: { value: 'reset' }, onclick: reset }, 'Reset') : null, h('span', { class: 'grow' }),
      h('button', { dataset: { value: 'cancel' }, onclick: () => me.close(false) }, 'Cancel'), h('button', { class: 'primary', dataset: { value: 'apply' }, onclick: () => me.close(true) }, applyLabel)));
  el.style.left = ''; el.style.top = ''; el.style.right = '';
  // the panel can be dragged by its title, out of the way of what is being judged
  head.addEventListener('pointerdown', (e) => {
    if (e.target.tagName === 'BUTTON') return;
    const r = el.getBoundingClientRect(), pr = el.parentElement.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    head.setPointerCapture(e.pointerId);
    const move = (ev) => {
      el.style.right = 'auto';
      el.style.left = `${Math.max(0, Math.min(pr.width - 60, ev.clientX - pr.left - dx))}px`;
      el.style.top = `${Math.max(0, Math.min(pr.height - 40, ev.clientY - pr.top - dy))}px`;
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', () => head.removeEventListener('pointermove', move), { once: true });
  });
  el.hidden = false;
  current = me; app.busyPanel = me;
  document.addEventListener('keydown', onKey, true);
  const first = el.querySelector('.pbody input, .pbody select, .pbody textarea');
  if (first) first.focus();
  app.emit('panel');
  return me;
}

// ---- controls for settings ---------------------------------------------------------------------
const fmt = (v, step) => (step && step < 1 ? Number(v).toFixed(step < 0.1 ? 2 : 1) : String(Math.round(v)));
/** A slider with a number box beside it. */
export function slider({ label, min, max, step = 1, value, unit = '', onInput, name }) {
  const range = h('input', { type: 'range', min, max, step, value, 'aria-label': label });
  const num = h('input', { type: 'number', min, max, step, value: fmt(value, step), 'aria-label': label, name: name || '' });
  range.addEventListener('input', () => { num.value = fmt(range.value, step); onInput(Number(range.value)); });
  num.addEventListener('input', () => { const v = Number(num.value); if (num.value === '' || !Number.isFinite(v)) return; const c = Math.max(min, Math.min(max, v)); range.value = c; onInput(c); });
  num.addEventListener('change', () => { const v = Math.max(min, Math.min(max, Number(num.value) || 0)); num.value = fmt(v, step); range.value = v; onInput(v); });
  const row = h('label', { class: 'prow slider' }, h('span', { class: 'lab' }, label), range, h('span', { class: 'numbox' }, num, unit ? h('i', {}, unit.trim()) : null));
  row.set = (v) => { range.value = v; num.value = fmt(v, step); };
  return row;
}
/** Controls for a list of settings (as the adjustments and filters describe them). Changes `values` in place. */
export function paramForm(specs, values, onChange, extra = {}) {
  const rows = [], setters = [];
  for (const p of specs) {
    if (p.type === 'hidden') continue;
    if (p.type === 'range') {
      const row = slider({ label: p.label, min: p.min, max: p.max, step: p.step, unit: p.unit, value: values[p.name], name: p.name, onInput: (v) => { values[p.name] = v; onChange(p.name); } });
      setters.push(() => row.set(values[p.name]));
      rows.push(row);
    } else if (p.type === 'select') {
      const s = h('select', { name: p.name, 'aria-label': p.label }, p.options.map((o) => h('option', { value: o[0], selected: o[0] === values[p.name] }, o[1])));
      s.addEventListener('change', () => { values[p.name] = s.value; onChange(p.name); });
      setters.push(() => { s.value = values[p.name]; });
      rows.push(h('label', { class: 'prow' }, h('span', { class: 'lab' }, p.label), s));
    } else if (p.type === 'bool') {
      const c = h('input', { type: 'checkbox', checked: !!values[p.name], name: p.name });
      c.addEventListener('change', () => { values[p.name] = c.checked; onChange(p.name); });
      setters.push(() => { c.checked = !!values[p.name]; });
      rows.push(h('label', { class: 'prow check' }, c, h('span', {}, p.label)));
    } else if (p.type === 'color') {
      const c = h('input', { type: 'color', value: values[p.name], name: p.name, 'aria-label': p.label });
      c.addEventListener('input', () => { values[p.name] = c.value; onChange(p.name); });
      setters.push(() => { c.value = values[p.name]; });
      rows.push(h('label', { class: 'prow' }, h('span', { class: 'lab' }, p.label), c));
    } else if (p.type === 'curves') {
      const ed = curvesEditor(values[p.name], extra.histogram, (v) => { values[p.name] = v; onChange(p.name); });
      setters.push(() => ed.set(values[p.name]));
      rows.push(ed);
    }
  }
  const el = h('div', { class: 'pform' }, rows);
  el.refresh = () => setters.forEach((f) => f());
  return el;
}

function drawHistogram(canvas, hist, channel = 'l', color = null) {
  const g = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
  g.clearRect(0, 0, W, H);
  if (!hist || !hist.count) return;
  const draw = (arr, style) => {
    let max = 0;
    for (let i = 1; i < 255; i++) if (arr[i] > max) max = arr[i];
    if (!max) max = Math.max(arr[0], arr[255], 1); // only pure black and white: let those two set the scale
    g.fillStyle = style;
    g.beginPath(); g.moveTo(0, H);
    for (let i = 0; i < 256; i++) g.lineTo((i / 255) * W, H - Math.min(1, arr[i] / max) * H);
    g.lineTo(W, H); g.closePath(); g.fill();
  };
  if (channel === 'all') { g.globalCompositeOperation = 'lighter'; draw(hist.r, 'rgba(230,60,60,.75)'); draw(hist.g, 'rgba(50,180,80,.75)'); draw(hist.b, 'rgba(70,110,240,.75)'); g.globalCompositeOperation = 'source-over'; }
  else draw(hist[channel], color || { l: 'rgba(128,128,128,.8)', r: 'rgba(230,60,60,.8)', g: 'rgba(50,180,80,.8)', b: 'rgba(70,110,240,.8)' }[channel]);
}
export { drawHistogram };

/** The curves box: drag points of the line to change how dark and light parts are mapped. */
function curvesEditor(value, hist, onChange) {
  const S = 232, canvas = h('canvas', { width: S * 2, height: S * 2, class: 'curves', tabIndex: 0, 'aria-label': 'Curve' });
  let v = JSON.parse(JSON.stringify(value)), channel = 'rgb', drag = -1;
  const sel = h('select', { name: 'curveChannel', 'aria-label': 'Channel' }, [['rgb', 'All colours'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue']].map((o) => h('option', { value: o[0] }, o[1])));
  const pts = () => v[channel] || (v[channel] = JSON.parse(JSON.stringify(IDENTITY_CURVE)));
  const histCanvas = document.createElement('canvas'); histCanvas.width = S * 2; histCanvas.height = S * 2;
  const paint = () => {
    const g = canvas.getContext('2d'), W = canvas.width, dark = document.documentElement.dataset.theme === 'dark';
    g.clearRect(0, 0, W, W);
    g.fillStyle = dark ? '#1f1f1e' : '#fafaf8'; g.fillRect(0, 0, W, W);
    drawHistogram(histCanvas, hist, channel === 'rgb' ? 'l' : channel); g.globalAlpha = 0.45; g.drawImage(histCanvas, 0, 0); g.globalAlpha = 1;
    g.strokeStyle = dark ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.12)'; g.lineWidth = 1; g.beginPath();
    for (let i = 1; i < 4; i++) { g.moveTo((W * i) / 4, 0); g.lineTo((W * i) / 4, W); g.moveTo(0, (W * i) / 4); g.lineTo(W, (W * i) / 4); }
    g.moveTo(0, W); g.lineTo(W, 0); g.stroke();
    const lut = curveLut(pts());
    g.strokeStyle = { rgb: dark ? '#fff' : '#111', r: '#e23c3c', g: '#2fa84f', b: '#3f6fe8' }[channel]; g.lineWidth = 3; g.beginPath();
    for (let i = 0; i < 256; i++) { const x = (i / 255) * W, y = W - (lut[i] / 255) * W; if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.stroke();
    for (const p of pts()) { g.fillStyle = dark ? '#111' : '#fff'; g.beginPath(); g.arc((p[0] / 255) * W, W - (p[1] / 255) * W, 8, 0, Math.PI * 2); g.fill(); g.stroke(); }
  };
  const at = (e) => { const r = canvas.getBoundingClientRect(); return [Math.round(((e.clientX - r.left) / r.width) * 255), Math.round((1 - (e.clientY - r.top) / r.height) * 255)]; };
  const changed = () => { paint(); onChange(JSON.parse(JSON.stringify(v))); };
  canvas.addEventListener('pointerdown', (e) => {
    const [x, y] = at(e), list = pts();
    drag = list.findIndex((p) => Math.abs(p[0] - x) <= 10 && Math.abs(p[1] - y) <= 10);
    if (drag < 0) {
      if (list.length >= 16) return;
      list.push([Math.max(1, Math.min(254, x)), Math.max(0, Math.min(255, y))]); list.sort((a, b) => a[0] - b[0]);
      drag = list.findIndex((p) => p[0] === Math.max(1, Math.min(254, x)));
    }
    canvas.setPointerCapture(e.pointerId);
    changed();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (drag < 0) return;
    const [x, y] = at(e), list = pts(), last = list.length - 1;
    // a point dragged well outside the box is taken away (the two end points stay)
    if (drag > 0 && drag < last && (x < -25 || x > 280 || y < -25 || y > 280)) { list.splice(drag, 1); drag = -1; changed(); return; }
    const lo = drag === 0 ? 0 : list[drag - 1][0] + 1, hi = drag === last ? 255 : list[drag + 1][0] - 1;
    list[drag] = [Math.max(lo, Math.min(hi, drag === 0 ? Math.min(x, hi) : drag === last ? Math.max(x, lo) : x)), Math.max(0, Math.min(255, y))];
    changed();
  });
  canvas.addEventListener('pointerup', () => { drag = -1; });
  canvas.addEventListener('dblclick', (e) => { const [x, y] = at(e), list = pts(), i = list.findIndex((p) => Math.abs(p[0] - x) <= 10 && Math.abs(p[1] - y) <= 10); if (i > 0 && i < list.length - 1) { list.splice(i, 1); changed(); } });
  sel.addEventListener('change', () => { channel = sel.value; paint(); });
  const el = h('div', { class: 'curvesbox' }, h('label', { class: 'prow' }, h('span', { class: 'lab' }, 'Channel'), sel), canvas,
    h('p', { class: 'hint' }, 'Click the line to add a point and drag it. Drag a point out of the box to remove it.'));
  el.set = (nv) => { v = JSON.parse(JSON.stringify(nv)); paint(); };
  el.setPoints = (ch, list) => { channel = ch; sel.value = ch; v[ch] = list; changed(); };
  paint();
  return el;
}

// ---- live preview on the picture -------------------------------------------------------------------
/**
 * Shows a changed copy of a layer in place of the layer while a panel is open. Only what can be
 * seen is worked out, at the size it has on screen, so that sliders answer at once.
 * `whole` is for effects that depend on the whole layer (a twirl around its middle, for example).
 */
function previewer(layer, whole) {
  const v = app.view, d = app.doc;
  let fn = null, timer = 0, off = null, on = true;
  const render = () => {
    timer = 0;
    if (!fn || !on) { if (v.override) { v.override = null; v.invalidate(); } return; }
    v.sync();
    const entry = v.cache.get(layer.id);
    if (!entry) return;
    const lw = layer.bmp.w, lh = layer.bmp.h, screen = v.zoom * v.dpr;
    let r = { x: 0, y: 0, w: lw, h: lh }, k;
    if (whole) k = Math.min(1, screen, Math.sqrt(3e6 / (lw * lh)));
    else {
      const vis = v.visibleRect();
      if (!vis) return;
      const margin = Math.ceil(64 / Math.min(1, screen));
      r = intersect({ x: vis.x - layer.x - margin, y: vis.y - layer.y - margin, w: vis.w + margin * 2, h: vis.h + margin * 2 }, r);
      if (!r) { v.override = null; v.invalidate(); return; }
      k = Math.min(1, screen, Math.sqrt(5e6 / (r.w * r.h)));
    }
    const pw = Math.max(1, Math.round(r.w * k)), ph = Math.max(1, Math.round(r.h * k));
    const c = document.createElement('canvas'); c.width = pw; c.height = ph;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.drawImage(entry.canvas, r.x, r.y, r.w, r.h, 0, 0, pw, ph);
    const img = g.getImageData(0, 0, pw, ph), src = new Bitmap(pw, ph, img.data);
    const before = d.selection ? src.clone() : null;
    let out;
    try { out = fn(src, pw / r.w); } catch (err) { console.error(err); return; }
    if (before) { // only the selected part changes
      const s = d.selection, o = out.data, b = before.data;
      for (let y = 0; y < ph; y++) {
        const sy = Math.floor(layer.y + r.y + ((y + 0.5) * r.h) / ph);
        for (let x = 0; x < pw; x++) {
          const sx = Math.floor(layer.x + r.x + ((x + 0.5) * r.w) / pw), a = sx >= 0 && sy >= 0 && sx < s.w && sy < s.h ? s.data[sy * s.w + sx] : 0;
          if (a === 255) continue;
          const i = (y * pw + x) * 4, t = a / 255;
          o[i] = b[i] + (o[i] - b[i]) * t; o[i + 1] = b[i + 1] + (o[i + 1] - b[i + 1]) * t; o[i + 2] = b[i + 2] + (o[i + 2] - b[i + 2]) * t; o[i + 3] = b[i + 3] + (o[i + 3] - b[i + 3]) * t;
        }
      }
    }
    g.putImageData(new ImageData(out.data, pw, ph), 0, 0);
    v.override = { layerId: layer.id, parts: [
      { canvas: entry.canvas, matrix: [1, 0, 0, 1, layer.x, layer.y], clipOut: { x: layer.x + r.x, y: layer.y + r.y, w: r.w, h: r.h } },
      { canvas: c, matrix: [r.w / pw, 0, 0, r.h / ph, layer.x + r.x, layer.y + r.y] },
    ] };
    v.invalidate();
  };
  const schedule = (ms = 30) => { clearTimeout(timer); timer = setTimeout(render, ms); };
  if (!whole) off = app.on((what) => { if (what === 'view') schedule(120); });
  return {
    /** fn(bitmap, scale) -> bitmap; scale is how much smaller than the layer the preview is. */
    show(f) { fn = f; schedule(); },
    toggle(v2) { on = v2; schedule(0); },
    stop() { clearTimeout(timer); fn = null; if (off) off(); v.override = null; v.invalidate(); },
  };
}
const previewToggle = (pv) => {
  const c = h('input', { type: 'checkbox', checked: true, name: 'preview' });
  c.addEventListener('change', () => pv.toggle(c.checked));
  return h('label', { class: 'prow check' }, c, h('span', {}, 'Show the change on the picture'));
};

// ---- adjustments -------------------------------------------------------------------------------------
function layerHistogram(layer) {
  if (!layer || !layer.bmp) return null;
  const b = layer.bmp;
  if (b.w * b.h <= 4e6) return histogram(b);
  // a sample is plenty for the shape of the graph
  const k = Math.sqrt(4e6 / (b.w * b.h)), w = Math.max(1, Math.round(b.w * k)), hh = Math.max(1, Math.round(b.h * k)), s = new Bitmap(w, hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) { const i = (Math.floor(y / k) * b.w + Math.floor(x / k)) * 4, o = (y * w + x) * 4; s.data[o] = b.data[i]; s.data[o + 1] = b.data[i + 1]; s.data[o + 2] = b.data[i + 2]; s.data[o + 3] = b.data[i + 3]; }
  return histogram(s);
}
function histogramRow(hist, values) {
  const c = h('canvas', { width: 464, height: 120, class: 'histo' });
  const paint = () => drawHistogram(c, hist, values.channel && values.channel !== 'rgb' ? values.channel : 'l');
  paint();
  c.repaint = paint;
  return c;
}

/** An adjustment applied to the pixels of the active layer (Adjust menu). */
export function openAdjustPanel(type) {
  const d = app.doc, def = ADJUSTMENTS[type];
  const t = app.guard(() => ops.editTarget(d));
  if (!t) return;
  if (!def.params.length) { heavy(`${def.label}…`, () => ops.applyAdjustmentToLayer(d, type, {})); return; }
  const values = defaultParams(type), onBitmap = t.kind === 'bmp';
  const hist = def.histogram && onBitmap ? layerHistogram(t.layer) : null;
  const pv = onBitmap ? previewer(t.layer, false) : null;
  const histo = type === 'levels' && hist ? histogramRow(hist, values) : null;
  const update = () => { if (histo) histo.repaint(); if (pv) pv.show((b) => { compileAdjustment(type, values)(b.data); return b; }); };
  const form = paramForm(def.params, values, update, { histogram: hist });
  openPanel({
    title: def.label,
    body: h('div', {}, histo, form, pv ? previewToggle(pv) : h('p', { class: 'hint' }, 'You are working on the layer\'s mask, so the change is shown when you apply it.')),
    reset: () => { Object.assign(values, defaultParams(type)); form.refresh(); update(); },
    apply: async () => { if (pv) pv.stop(); await heavy(`${def.label}…`, () => ops.applyAdjustmentToLayer(d, type, values)); },
    cancel: () => { if (pv) pv.stop(); },
  });
  update();
}

/** The settings of an adjustment layer. `fresh` means the layer was just added: cancelling removes it again. */
export function openAdjustLayerPanel(layer, fresh = false) {
  const d = app.doc, type = layer.adjust.type, def = ADJUSTMENTS[type], original = layer.adjust;
  if (!def.params.length) { if (!fresh) toast(`${def.label} has no settings to change.`); return; }
  const values = JSON.parse(JSON.stringify({ ...defaultParams(type), ...original.params }));
  let below = null;
  if (def.histogram) { // the graph shows what the adjustment layer gets to work on
    const lower = d.layers.slice(0, d.indexOf(layer.id)).filter((l) => l.visible && l.bmp);
    below = lower.length ? layerHistogram(lower[lower.length - 1]) : null;
  }
  const histo = type === 'levels' && below ? histogramRow(below, values) : null;
  let frame = 0;
  const live = () => { // show the settings on the picture without touching the history
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; const l = d.layer(layer.id); if (!l) return; l.adjust = { type, params: JSON.parse(JSON.stringify(values)) }; app.view.invalidate(); });
  };
  const update = () => { if (histo) histo.repaint(); live(); };
  const form = paramForm(def.params, values, update, { histogram: below });
  const restore = () => { cancelAnimationFrame(frame); frame = 0; const l = d.layer(layer.id); if (l) l.adjust = original; app.view.invalidate(); };
  openPanel({
    title: fresh ? `New layer: ${def.label}` : def.label,
    body: h('div', {}, histo, form, h('p', { class: 'hint' }, 'This is an adjustment layer: it changes how everything under it looks, and can be changed or removed at any time.')),
    reset: () => { Object.assign(values, defaultParams(type)); form.refresh(); update(); },
    apply: () => { restore(); app.guard(() => ops.setAdjustmentParams(d, layer.id, values, fresh ? `Set ${def.label.toLowerCase()}` : `Change ${def.label.toLowerCase()}`)); },
    cancel: () => { restore(); if (fresh && d.canUndo) { d.undo(); d.history.length = d.historyIndex; d.emit('change'); } },
  });
}

// ---- filters ----------------------------------------------------------------------------------------------
const WHOLE_LAYER = new Set(['zoom-blur', 'vignette', 'twirl', 'bulge', 'ripple', 'pixelate', 'halftone']);
export function openFilterPanel(type) {
  const d = app.doc, def = FILTERS[type];
  const t = app.guard(() => ops.editTarget(d));
  if (!t) return;
  const run = async (values) => { app.lastFilter = { type, params: { ...values } }; await heavy(`${def.label}…`, () => ops.applyFilterToLayer(d, type, values)); app.emit('panel'); };
  const visible = def.params.filter((p) => p.type !== 'hidden');
  if (!visible.length) { run(filterDefaults(type)); return; }
  const values = app.lastFilter && app.lastFilter.type === type ? { ...filterDefaults(type), ...app.lastFilter.params } : filterDefaults(type);
  if ('seed' in values) values.seed = 1 + Math.floor(Math.random() * 1e6);
  const pv = t.kind === 'bmp' ? previewer(t.layer, WHOLE_LAYER.has(type)) : null;
  const update = () => { if (pv) pv.show((b, scale) => applyFilter(type, values, b, scale)); };
  const form = paramForm(def.params, values, update);
  openPanel({
    title: def.label,
    body: h('div', {}, form, pv ? previewToggle(pv) : h('p', { class: 'hint' }, 'You are working on the layer\'s mask, so the change is shown when you apply it.')),
    reset: () => { Object.assign(values, filterDefaults(type)); form.refresh(); update(); },
    apply: async () => { if (pv) pv.stop(); await run(values); },
    cancel: () => { if (pv) pv.stop(); },
  });
  update();
}

// ---- layer effects ------------------------------------------------------------------------------------------
export function openEffectsPanel() {
  const d = app.doc, layer = d.active;
  if (!layer || !layer.bmp) { toast('Effects need a layer with pixels or text. Pick one in the Layers panel.', { error: true }); return; }
  const original = layer.fx, fx = { ...ops.defaultEffects(), ...JSON.parse(JSON.stringify(original || {})) };
  let frame = 0;
  const live = () => { if (frame) return; frame = requestAnimationFrame(() => { frame = 0; const l = d.layer(layer.id); if (l) { l.fx = JSON.parse(JSON.stringify(fx)); app.view.request(); } }); };
  const pct = (obj, key, label) => slider({ label, min: 0, max: 100, value: Math.round(obj[key] * 100), unit: '%', onInput: (v) => { obj[key] = v / 100; live(); } });
  const px = (obj, key, label, max) => slider({ label, min: 0, max, value: obj[key], unit: 'px', onInput: (v) => { obj[key] = v; live(); } });
  const section = (key, label, rows) => {
    const c = h('input', { type: 'checkbox', checked: fx[key].on, name: `fx-${key}` });
    const body = h('div', { class: 'fxbody', hidden: !fx[key].on }, rows);
    c.addEventListener('change', () => { fx[key].on = c.checked; body.hidden = !c.checked; live(); });
    const col = h('input', { type: 'color', value: fx[key].color, 'aria-label': `${label} colour`, name: `fx-${key}-color` });
    col.addEventListener('input', () => { fx[key].color = col.value; live(); });
    return h('div', { class: 'fxsec' }, h('label', { class: 'prow check head' }, c, h('b', {}, label), h('span', { class: 'grow' }), col), body);
  };
  const body = h('div', { class: 'pform' },
    section('shadow', 'Drop shadow', [pct(fx.shadow, 'opacity', 'Opacity'), slider({ label: 'Angle', min: -180, max: 180, value: fx.shadow.angle, unit: '°', onInput: (v) => { fx.shadow.angle = v; live(); } }), px(fx.shadow, 'distance', 'Distance', 200), px(fx.shadow, 'size', 'Softness', 100)]),
    section('glow', 'Outer glow', [pct(fx.glow, 'opacity', 'Opacity'), px(fx.glow, 'size', 'Size', 100)]),
    section('stroke', 'Outline', [pct(fx.stroke, 'opacity', 'Opacity'), px(fx.stroke, 'size', 'Width', 100)]),
    section('overlay', 'Colour overlay', [pct(fx.overlay, 'opacity', 'Opacity')]));
  const restore = () => { cancelAnimationFrame(frame); frame = 0; const l = d.layer(layer.id); if (l) l.fx = original; app.view.request(); };
  openPanel({
    title: `Effects: ${layer.name}`, body,
    apply: () => { restore(); const any = Object.values(fx).some((e) => e.on); app.guard(() => ops.setLayerEffects(d, layer.id, any || original ? fx : null)); },
    cancel: restore,
  });
}

// ---- text ---------------------------------------------------------------------------------------------------
/** Write new text at a point ({ at }) or change a text layer ({ layer }). */
export function openTextPanel({ at = null, layer = null }) {
  const d = app.doc, v = app.view, o = app.opts.text;
  const t = layer ? { ...layer.text } : { text: '', font: o.font, size: o.size, bold: o.bold, italic: o.italic, align: o.align, lineHeight: o.lineHeight, color: [...app.fg] };
  const anchor = layer ? { x: layer.x + (layer.text.padX || 0), y: layer.y + (layer.text.padY || 0) } : at;
  const area = h('textarea', { name: 'text', rows: 4, placeholder: 'Type the text here', spellcheck: false });
  area.value = t.text;
  let frame = 0;
  const show = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!t.text.trim()) { v.floating = null; if (layer) v.override = { layerId: layer.id, parts: [] }; v.invalidate(); return; }
      const r = renderText(t, anchor), part = { canvas: bitmapToCanvas(r.bmp), matrix: [1, 0, 0, 1, r.x, r.y] };
      if (layer) v.override = { layerId: layer.id, parts: [part] }; else v.floating = [part];
      v.invalidate();
    });
  };
  const clear = () => { cancelAnimationFrame(frame); frame = 0; v.floating = null; v.override = null; v.invalidate(); };
  area.addEventListener('input', () => { t.text = area.value; show(); });
  const font = h('select', { name: 'font', 'aria-label': 'Font' }, [...new Set([t.font, ...FONTS])].map((f) => h('option', { value: f, selected: f === t.font, style: { fontFamily: f } }, f)));
  font.addEventListener('change', () => { t.font = font.value; show(); });
  const toggle = (key, label, title) => { const b = h('button', { class: `tb${t[key] ? ' active' : ''}`, title, 'aria-pressed': String(!!t[key]), dataset: { value: key }, onclick: () => { t[key] = !t[key]; b.classList.toggle('active', t[key]); b.setAttribute('aria-pressed', String(t[key])); show(); } }, label); return b; };
  const align = h('select', { name: 'align', 'aria-label': 'Alignment' }, [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']].map((a) => h('option', { value: a[0], selected: a[0] === t.align }, a[1])));
  align.addEventListener('change', () => { t.align = align.value; show(); });
  const color = h('input', { type: 'color', value: toHex(t.color), name: 'color', 'aria-label': 'Text colour' });
  color.addEventListener('input', () => { t.color = parseHex(color.value); show(); });
  const body = h('div', { class: 'pform' }, area,
    h('label', { class: 'prow' }, h('span', { class: 'lab' }, 'Font'), font),
    slider({ label: 'Size', min: 4, max: 800, value: t.size, unit: 'px', name: 'size', onInput: (s) => { t.size = s; show(); } }),
    slider({ label: 'Line spacing', min: 0.6, max: 3, step: 0.05, value: t.lineHeight || 1.2, onInput: (s) => { t.lineHeight = s; show(); } }),
    h('div', { class: 'prow' }, h('span', { class: 'lab' }, 'Style'), toggle('bold', 'B', 'Bold'), toggle('italic', 'I', 'Italic'), align, color));
  openPanel({
    title: layer ? 'Change text' : 'Text', body, applyLabel: layer ? 'Apply' : 'Add text',
    apply: () => {
      clear();
      Object.assign(o, { font: t.font, size: t.size, bold: t.bold, italic: t.italic, align: t.align, lineHeight: t.lineHeight });
      if (!t.text.trim()) { if (!layer) toast('No text was typed, so nothing was added.'); return; }
      const r = renderText(t, anchor), text = { ...t, padX: r.padX, padY: r.padY };
      app.guard(() => (layer ? ops.updateTextLayer(d, layer.id, text, r) : ops.addTextLayer(d, text, r)));
    },
    cancel: clear,
  });
  area.focus();
  show();
}

// ---- colour picker --------------------------------------------------------------------------------------------
const SWATCHES = ['#000000', '#444444', '#888888', '#cccccc', '#ffffff', '#e23c3c', '#f08a24', '#f5d130', '#5cb85c', '#2aa198', '#3f6fe8', '#7b4fd6', '#d768dc', '#e83e8c', '#8b5a2b', '#f4c7a1'];
/** Ask for a colour. Resolves with [r, g, b] or null. */
export function pickColor(title, start) {
  let [hue, sat, val] = rgbToHsv(start[0], start[1], start[2]);
  const sq = h('canvas', { width: 220, height: 160, class: 'svbox', tabIndex: 0, 'aria-label': 'Saturation and brightness' });
  const hueBar = h('input', { type: 'range', min: 0, max: 359, value: Math.round(hue), class: 'huebar', 'aria-label': 'Hue', name: 'hue' });
  const hex = h('input', { type: 'text', name: 'hex', maxLength: 7, spellcheck: false, 'aria-label': 'Hex colour' });
  const ch = ['r', 'g', 'b'].map((n) => h('input', { type: 'number', min: 0, max: 255, name: n, 'aria-label': { r: 'Red', g: 'Green', b: 'Blue' }[n] }));
  const now = h('span', { class: 'swatch big' }), was = h('span', { class: 'swatch big', title: 'The colour before', style: { background: toHex(start) } });
  const rgb = () => hsvToRgb(hue, sat, val).map(Math.round);
  const paint = (skip) => {
    const g = sq.getContext('2d'), W = sq.width, H = sq.height, pure = hsvToRgb(hue, 1, 1).map(Math.round);
    const gx = g.createLinearGradient(0, 0, W, 0); gx.addColorStop(0, '#fff'); gx.addColorStop(1, `rgb(${pure.join(',')})`);
    g.fillStyle = gx; g.fillRect(0, 0, W, H);
    const gy = g.createLinearGradient(0, 0, 0, H); gy.addColorStop(0, 'rgba(0,0,0,0)'); gy.addColorStop(1, '#000');
    g.fillStyle = gy; g.fillRect(0, 0, W, H);
    g.strokeStyle = val > 0.5 ? '#000' : '#fff'; g.lineWidth = 1.5; g.beginPath(); g.arc(sat * W, (1 - val) * H, 6, 0, Math.PI * 2); g.stroke();
    const c = rgb();
    now.style.background = toHex(c);
    if (skip !== 'hex') hex.value = toHex(c);
    if (skip !== 'rgb') ch.forEach((el, i) => { el.value = c[i]; });
    if (skip !== 'hue') hueBar.value = Math.round(hue);
  };
  const setRgb = (c, skip) => { const [nh, ns, nv] = rgbToHsv(c[0], c[1], c[2]); if (ns > 0 && nv > 0) hue = nh; sat = ns; val = nv; paint(skip); };
  const dragSq = (e) => { const r = sq.getBoundingClientRect(); sat = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); val = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height)); paint(); };
  sq.addEventListener('pointerdown', (e) => { sq.setPointerCapture(e.pointerId); dragSq(e); });
  sq.addEventListener('pointermove', (e) => { if (e.buttons & 1) dragSq(e); });
  hueBar.addEventListener('input', () => { hue = Number(hueBar.value); paint('hue'); });
  hex.addEventListener('input', () => { const c = parseHex(hex.value); if (c) setRgb(c, 'hex'); });
  ch.forEach((el) => el.addEventListener('input', () => { const c = ch.map((x) => Math.max(0, Math.min(255, Math.round(Number(x.value) || 0)))); setRgb(c, 'rgb'); }));
  const recent = app.swatches.filter((s) => !SWATCHES.includes(s));
  const sw = (list) => h('div', { class: 'swatches' }, list.map((s) => h('button', { class: 'swatch', title: s, 'aria-label': `Colour ${s}`, style: { background: s }, dataset: { color: s }, onclick: () => setRgb(parseHex(s)) })));
  const content = h('div', { class: 'picker' },
    h('div', { class: 'left' }, sq, hueBar),
    h('div', { class: 'right' },
      h('div', { class: 'nowwas' }, now, was),
      h('label', { class: 'field' }, h('span', {}, 'Hex'), hex),
      h('div', { class: 'rgbrow' }, ['R', 'G', 'B'].map((n, i) => h('label', {}, h('span', {}, n), ch[i])))),
    h('div', { class: 'below' }, sw(SWATCHES), recent.length ? h('div', {}, h('small', {}, 'Used lately'), sw(recent)) : null));
  paint();
  return dialog({ title, content, buttons: [{ label: 'Cancel', value: false }, { label: 'OK', value: true, primary: true }] }).then((ok) => {
    if (!ok) return null;
    const c = rgb(), hx = toHex(c);
    app.swatches = [hx, ...app.swatches.filter((s) => s !== hx)].slice(0, 16);
    try { localStorage.setItem('insys-photo-swatches', JSON.stringify(app.swatches)); } catch { /* storage may be off */ }
    return c;
  });
}

// ---- picture size dialogs ------------------------------------------------------------------------------------------
const SIZE_PRESETS = [
  ['Screen, 1920 × 1080', 1920, 1080], ['Square, 1080 × 1080', 1080, 1080], ['Story, 1080 × 1920', 1080, 1920], ['4K, 3840 × 2160', 3840, 2160],
  ['Photo 6 × 4 in at 300 dpi', 1800, 1200], ['A4 at 300 dpi', 2480, 3508], ['US Letter at 300 dpi', 2550, 3300], ['Icon, 512 × 512', 512, 512],
];
const sizeOk = (w, hh) => (Number.isInteger(w) && Number.isInteger(hh) && w >= 1 && hh >= 1 && w <= 16000 && hh <= 16000 && w * hh <= 268000000 ? null : 'Width and height must be whole numbers from 1 to 16,000 pixels (and at most 268 million pixels together).');

/** Ask for the size and background of a new picture. Resolves with { width, height, background } or null. */
export async function newImageDialog() {
  const w = h('input', { type: 'number', name: 'width', min: 1, max: 16000, value: 1920 }), hh = h('input', { type: 'number', name: 'height', min: 1, max: 16000, value: 1080 });
  const preset = h('select', { name: 'preset' }, h('option', { value: '' }, 'Custom'), SIZE_PRESETS.map((p, i) => h('option', { value: i, selected: i === 0 }, p[0])));
  preset.addEventListener('change', () => { const p = SIZE_PRESETS[preset.value]; if (p) { w.value = p[1]; hh.value = p[2]; } });
  for (const el of [w, hh]) el.addEventListener('input', () => { preset.value = ''; });
  const bg = h('select', { name: 'background' }, [['white', 'White'], ['transparent', 'Transparent'], ['bg', 'The background colour'], ['black', 'Black']].map((o) => h('option', { value: o[0] }, o[1])));
  const err = h('div', { class: 'error' });
  const ok = await dialog({
    title: 'New picture',
    content: h('div', {}, h('label', { class: 'field' }, h('span', {}, 'Size'), preset),
      h('div', { class: 'pair' }, h('label', { class: 'field' }, h('span', {}, 'Width (pixels)'), w), h('label', { class: 'field' }, h('span', {}, 'Height (pixels)'), hh)),
      h('label', { class: 'field' }, h('span', {}, 'Background'), bg), err),
    buttons: [{ label: 'Cancel', value: false }, { label: 'Create', value: true, primary: true, validate: () => { err.textContent = sizeOk(Number(w.value), Number(hh.value)) || ''; return !err.textContent; } }],
  });
  if (!ok) return null;
  const background = { white: [255, 255, 255, 255], black: [0, 0, 0, 255], transparent: null, bg: [...app.bg, 255] }[bg.value];
  return { width: Number(w.value), height: Number(hh.value), background };
}

const METHOD_LABELS = { nearest: 'Nearest pixel (hard edges, for pixel art)', bilinear: 'Bilinear (quick, soft)', bicubic: 'Bicubic (good for photos)', lanczos: 'Lanczos (sharpest)' };
export async function imageSizeDialog() {
  const d = app.doc, ratio = d.w / d.h;
  const w = h('input', { type: 'number', name: 'width', min: 1, max: 16000, value: d.w }), hh = h('input', { type: 'number', name: 'height', min: 1, max: 16000, value: d.h });
  const pct = h('input', { type: 'number', name: 'percent', min: 1, max: 1000, value: 100 });
  const keep = h('input', { type: 'checkbox', name: 'keep', checked: true });
  const method = h('select', { name: 'method' }, RESAMPLE_METHODS.map((m) => h('option', { value: m, selected: m === 'bicubic' }, METHOD_LABELS[m] || m)));
  w.addEventListener('input', () => { if (keep.checked && Number(w.value) > 0) hh.value = Math.max(1, Math.round(Number(w.value) / ratio)); pct.value = Math.round((Number(w.value) / d.w) * 100); });
  hh.addEventListener('input', () => { if (keep.checked && Number(hh.value) > 0) w.value = Math.max(1, Math.round(Number(hh.value) * ratio)); pct.value = Math.round((Number(hh.value) / d.h) * 100); });
  pct.addEventListener('input', () => { const p = Number(pct.value); if (p > 0) { w.value = Math.max(1, Math.round((d.w * p) / 100)); hh.value = Math.max(1, Math.round((d.h * p) / 100)); } });
  const err = h('div', { class: 'error' });
  const ok = await dialog({
    title: 'Picture size',
    content: h('div', {}, h('p', {}, `The picture is ${d.w} × ${d.h} pixels now. Everything in it is scaled to the new size.`),
      h('div', { class: 'pair' }, h('label', { class: 'field' }, h('span', {}, 'Width (pixels)'), w), h('label', { class: 'field' }, h('span', {}, 'Height (pixels)'), hh), h('label', { class: 'field' }, h('span', {}, 'Percent'), pct)),
      h('label', { class: 'field inline' }, keep, h('span', {}, 'Keep the proportions')),
      h('label', { class: 'field' }, h('span', {}, 'Method'), method), err),
    buttons: [{ label: 'Cancel', value: false }, { label: 'Resize', value: true, primary: true, validate: () => { err.textContent = sizeOk(Number(w.value), Number(hh.value)) || ''; return !err.textContent; } }],
  });
  if (!ok) return;
  await busy('Resizing…', async () => app.guard(() => ops.resizeImage(d, Number(w.value), Number(hh.value), method.value)));
  app.view.fit();
}
export async function canvasSizeDialog() {
  const d = app.doc;
  const w = h('input', { type: 'number', name: 'width', min: 1, max: 16000, value: d.w }), hh = h('input', { type: 'number', name: 'height', min: 1, max: 16000, value: d.h });
  let ax = 0.5, ay = 0.5;
  const cells = [];
  const grid = h('div', { class: 'anchor', role: 'radiogroup', 'aria-label': 'Where the picture stays' }, [0, 0.5, 1].flatMap((y) => [0, 0.5, 1].map((x) => {
    const b = h('button', { class: x === 0.5 && y === 0.5 ? 'on' : '', role: 'radio', 'aria-label': `${['top', 'middle', 'bottom'][y * 2]} ${['left', 'centre', 'right'][x * 2]}`, dataset: { anchor: `${x},${y}` }, onclick: () => { ax = x; ay = y; cells.forEach((c) => c.classList.toggle('on', c === b)); } });
    cells.push(b);
    return b;
  })));
  const err = h('div', { class: 'error' });
  const ok = await dialog({
    title: 'Canvas size',
    content: h('div', {}, h('p', {}, `The canvas is ${d.w} × ${d.h} pixels now. Nothing is scaled: a bigger canvas adds empty space, a smaller one cuts the edges off.`),
      h('div', { class: 'pair' }, h('label', { class: 'field' }, h('span', {}, 'Width (pixels)'), w), h('label', { class: 'field' }, h('span', {}, 'Height (pixels)'), hh)),
      h('div', { class: 'field' }, h('span', {}, 'The picture stays at'), grid), err),
    buttons: [{ label: 'Cancel', value: false }, { label: 'Change', value: true, primary: true, validate: () => { err.textContent = sizeOk(Number(w.value), Number(hh.value)) || ''; return !err.textContent; } }],
  });
  if (!ok) return;
  app.guard(() => ops.canvasSize(d, Number(w.value), Number(hh.value), ax, ay));
  app.view.fit();
}

// ---- export ------------------------------------------------------------------------------------------------------------
/** Ask how to export. Resolves with { format, quality, matte } or null. */
/** A file size in words, as the Export dialog and its notice say it. */
export const sizeText = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

/**
 * The Export dialog. `measure(format, { quality, matte })` makes the file Export would write; the
 * dialog runs it a moment after every change and shows the size of the result ("Expected size").
 * The answer carries that file as `ready` when it belongs to the settings chosen, so what is
 * written is the file whose size was shown.
 */
export async function exportDialog(start = 'png', measure = null) {
  const format = h('select', { name: 'format' }, [['png', 'PNG (exact, keeps transparency)'], ['jpeg', 'JPEG (small, for photos, no transparency)'], ['webp', 'WebP (small, keeps transparency)']].map((o) => h('option', { value: o[0], selected: o[0] === start }, o[1])));
  let quality = 90;
  const q = slider({ label: 'Quality', min: 1, max: 100, value: quality, unit: '%', name: 'quality', onInput: (v) => { quality = v; estimate(); } });
  const matte = h('select', { name: 'matte' }, [['white', 'White'], ['black', 'Black'], ['bg', 'The background colour']].map((o) => h('option', { value: o[0] }, o[1])));
  const matteRow = h('label', { class: 'field' }, h('span', {}, 'Colour behind transparent parts'), matte);
  const chosen = () => ({ format: format.value, quality: quality / 100, matte: { white: [255, 255, 255], black: [0, 0, 0], bg: app.bg }[matte.value] });
  // what the size depends on: PNG has no settings, only JPEG has a colour behind
  const keyOf = (o) => (o.format === 'png' ? 'png' : o.format === 'jpeg' ? `jpeg ${o.quality} ${o.matte.join()}` : `webp ${o.quality}`);
  const size = h('p', { class: 'export-size', role: 'status' });
  let ready = null, turn = 0, timer = 0, open = true;
  const show = () => { size.textContent = `Expected size: ${sizeText(ready.out.bytes.length)}`; size.dataset.bytes = String(ready.out.bytes.length); };
  const work = async () => {
    const o = chosen(), key = keyOf(o), mine = ++turn;
    try {
      const out = await measure(o.format, o);
      if (!open || mine !== turn) return; // closed, or changed again meanwhile
      ready = { key, out };
      show();
    } catch {
      if (open && mine === turn) { ready = null; size.textContent = 'The size could not be worked out. Export will say why.'; }
    }
  };
  function estimate() {
    if (!measure) return;
    turn++; clearTimeout(timer);
    if (ready && ready.key === keyOf(chosen())) { show(); return; }
    delete size.dataset.bytes;
    size.textContent = 'Working out the size…';
    timer = setTimeout(work, 300); // a moment after the last change, so a slider being dragged is not followed step by step
  }
  const sync = () => { q.hidden = format.value === 'png'; matteRow.hidden = format.value !== 'jpeg'; };
  format.addEventListener('change', () => { sync(); estimate(); }); sync();
  matte.addEventListener('change', estimate);
  estimate();
  const ok = await dialog({
    title: 'Export',
    content: h('div', {}, h('p', {}, 'Exporting saves one flat picture of what you see. Your layers stay in the open picture; save a project to keep them.'), h('label', { class: 'field' }, h('span', {}, 'Format'), format), q, matteRow, measure ? size : null),
    buttons: [{ label: 'Cancel', value: false }, { label: 'Export', value: true, primary: true }],
  });
  open = false; clearTimeout(timer);
  if (!ok) return null;
  const o = chosen();
  return { ...o, ready: ready && ready.key === keyOf(o) ? ready.out : null };
}

// ---- small questions ---------------------------------------------------------------------------------------------------
export async function askNumber({ title, label, value, min, max, step = 1, okLabel = 'OK', info }) {
  const r = await formDialog({
    title, okLabel,
    fields: [...(info ? [{ type: 'info', text: info }] : []), { name: 'v', label, type: 'number', value, min, max, step }],
    validate: (v) => (Number.isFinite(v.v) && v.v >= min && v.v <= max ? null : `Type a number from ${min} to ${max}.`),
  });
  return r ? r.v : null;
}
export async function askText(title, label, value = '') {
  const r = await formDialog({ title, fields: [{ name: 'v', label, type: 'text', value }], validate: (v) => (String(v.v).trim() ? null : 'Type a name.') });
  return r ? String(r.v).trim().slice(0, 80) : null;
}
export async function fillDialog() {
  const r = await formDialog({
    title: 'Fill', okLabel: 'Fill',
    fields: [
      { name: 'what', label: 'Fill with', type: 'select', value: 'fg', options: [{ value: 'fg', label: 'The painting colour' }, { value: 'bg', label: 'The background colour' }, { value: 'black', label: 'Black' }, { value: 'white', label: 'White' }, { value: 'grey', label: '50% grey' }, { value: 'heal', label: 'What surrounds the selection (removes what is there)' }] },
      { name: 'opacity', label: 'Opacity (percent)', type: 'number', value: 100, min: 1, max: 100 },
    ],
    validate: (v) => (v.opacity >= 1 && v.opacity <= 100 ? null : 'Opacity is a number from 1 to 100.'),
  });
  if (!r) return;
  const d = app.doc;
  if (r.what === 'heal') { await heavy('Filling…', () => ops.healSelection(d)); return; }
  const c = { fg: app.fg, bg: app.bg, black: [0, 0, 0], white: [255, 255, 255], grey: [128, 128, 128] }[r.what];
  app.guard(() => ops.fillPixels(d, [...c, 255], r.opacity / 100));
}
export async function strokeDialog() {
  const r = await formDialog({
    title: 'Outline the selection', okLabel: 'Draw',
    fields: [
      { type: 'info', text: 'Draws a line in the painting colour along the edge of the selection.' },
      { name: 'width', label: 'Width (pixels)', type: 'number', value: 3, min: 1, max: 250 },
      { name: 'where', label: 'Position', type: 'select', value: 'center', options: [{ value: 'inside', label: 'Inside the edge' }, { value: 'center', label: 'On the edge' }, { value: 'outside', label: 'Outside the edge' }] },
    ],
    validate: (v) => (v.width >= 1 && v.width <= 250 ? null : 'Width is a number from 1 to 250.'),
  });
  if (r) app.guard(() => ops.strokeSelection(app.doc, [...app.fg, 255], r.width, r.where));
}

const mod = () => (app.platform === 'darwin' ? '⌘' : 'Ctrl');
export function shortcutsDialog() {
  const m = mod(), alt = app.platform === 'darwin' ? '⌥' : 'Alt';
  const rows = [
    ['Tools', ''], ['V', 'Move'], ['M', 'Rectangle and ellipse select'], ['L', 'Lasso and polygon lasso'], ['W', 'Magic wand and quick selection'], ['C', 'Crop'], ['I', 'Eyedropper'],
    ['B', 'Brush and pencil'], ['E', 'Eraser'], ['G', 'Paint bucket and gradient'], ['S', 'Clone stamp'], ['J', 'Healing tools and red eye'], ['O', 'Dodge, burn, sponge'], ['R', 'Blur, sharpen, smudge'], ['T', 'Text'], ['U', 'Shapes'], ['H', 'Hand'], ['Z', 'Zoom'],
    ['[ and ]', 'Smaller and larger brush'], ['X', 'Swap the two colours'], ['D', 'Black and white'], ['1 … 0', 'Opacity of the brush, 10% to 100%'],
    ['Picture', ''], [`${m}+Z`, 'Undo'], [`${m}+Shift+Z`, 'Redo'], [`${m}+A`, 'Select all'], [`${m}+D`, 'Deselect'], [`${m}+Shift+I`, 'Invert the selection'], [`${m}+C, X, V`, 'Copy, cut, paste'], [`${m}+J`, 'New layer from the selection'],
    [`${m}+T`, 'Free transform'], ['Delete', 'Clear the selection'], [`${alt}+Backspace`, 'Fill with the painting colour'], [`${m}+Shift+N`, 'New layer'], [`${m}+E`, 'Merge down'], [`${m}+L`, 'Levels'], [`${m}+M`, 'Curves'], [`${m}+U`, 'Hue and saturation'],
    ['View', ''], [`${m}+0`, 'Fit the picture in the window'], [`${m}+1`, 'Actual size (100%)'], [`${m}++ and ${m}+−`, 'Zoom in and out'], ['Space and drag', 'Move around the picture'], [`${m} and wheel`, 'Zoom at the pointer'],
  ];
  return dialog({ title: 'Keyboard shortcuts', wide: true, content: h('table', { class: 'keys' }, rows.map((r) => (r[1] ? h('tr', {}, h('td', {}, h('kbd', {}, r[0])), h('td', {}, r[1])) : h('tr', { class: 'head' }, h('th', { colSpan: 2 }, r[0]))))), buttons: [{ label: 'Close', value: true, primary: true }] });
}
export function aboutDialog() {
  return dialog({
    title: 'About InSys Photo',
    content: h('div', { class: 'about' }, h('img', { src: 'vendor/suite/icon.svg', alt: '', width: 72, height: 72 }),
      h('p', {}, h('b', {}, `InSys Photo ${app.version || ''}`)), h('p', {}, 'A photo editor with layers, selections, retouching tools, adjustments and filters. Part of the InSys suite.'),
      h('p', { class: 'hint' }, 'Reads and writes Photoshop files with the ag-psd library and packs project files with fflate (both MIT licensed).')),
    buttons: [{ label: 'Close', value: true, primary: true }],
  });
}
