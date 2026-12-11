// InSys Photo: the window. Wires the picture view, the tools, the panels, the
// menus and the keyboard together. The picture engine itself is in core/.
import { app } from './state.js';
import { h, toast, showMenu, closeMenu, menuOpen, isBusy, alertBox } from './ui.js';
import { applyIcons } from './icons.js';
import { View } from './view.js';
import { native } from './platform.js';
import { tools, startTransform } from './tools.js';
import * as panels from './panels.js';
import * as dialogs from './dialogs.js';
import * as files from './files.js';
import * as ops from './core/ops.js';
import { ADJUSTMENTS, ADJUSTMENT_ORDER } from './core/adjust.js';
import { FILTERS, FILTER_GROUPS } from './core/filters.js';
import { newDocument, documentFromBitmap } from './core/document.js';
import { Bitmap, Mask } from './core/pixels.js';
import { flatten } from './core/render.js';
import { encodePng, decodePng } from './core/png.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(`insys.photo.${key}`); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`insys.photo.${key}`, JSON.stringify(value)); } catch { /* private mode */ } },
};
const view = new View($('viewHost'), $('view'));
app.view = view;
const canvas = $('view');
const dialogOpen = () => $('dialogs').childElementCount > 0;
const mac = () => app.platform === 'darwin';

// ---- the open picture -----------------------------------------------------------------------
let unsubscribe = null, lastSize = '';
function tellShell() {
  const d = app.doc;
  document.title = d ? `${app.file.name}${d.dirty ? ' •' : ''} - InSys Photo` : 'InSys Photo';
  if (native) native.setState({ title: d ? app.file.name : '', dirty: !!(d && d.dirty), path: app.file.path, hasDoc: !!d });
}
function refresh(what = 'change') {
  const d = app.doc;
  if (!d) return;
  if (what === 'change' && `${d.w}x${d.h}` !== lastSize) { lastSize = `${d.w}x${d.h}`; view.clampPan(); }
  view.request();
  panels.renderLayers(); panels.renderHistory(); panels.renderStatus(); panels.renderInfo();
  tellShell();
}
function setDocument(doc, file) {
  dialogs.closePanel(false);
  const t = tools[app.tool];
  if (t.cancel) t.cancel();
  if (t.leave) t.leave();
  if (app.tool === 'transform') app.tool = 'move';
  if (unsubscribe) unsubscribe();
  app.doc = doc; app.file = { path: null, name: 'Untitled', format: null, ...file };
  app.cloneSource = null; app.cloneOffset = null; app.lastStroke = null;
  lastSize = `${doc.w}x${doc.h}`;
  $('welcome').hidden = true;
  document.body.dataset.doc = '1';
  view.setDocument(doc);
  view.overlay = drawOverlay;
  unsubscribe = doc.on(refresh);
  panels.renderTools(); panels.renderToolOptions();
  app.setHint(tools[app.tool].hint || '');
  refresh();
}

// ---- tools and the pointer -------------------------------------------------------------------
let pointer = null, active = false, pan = null, space = false, lastDown = { t: 0, x: 0, y: 0, n: 0 };
function drawOverlay(ctx, v) {
  const t = tools[app.tool];
  if (t.overlay) t.overlay(ctx, v, pan || space ? null : pointer);
}
function updateCursor() {
  const t = tools[app.tool];
  let c = t.cursor || 'default';
  if (pan) c = 'grabbing';
  else if (space || app.tool === 'hand') c = 'grab';
  else if (app.busyPanel) c = 'default';
  else if (t.brushCursor) { const o = app.opts[app.tool]; c = o && o.size * view.zoom >= 4 ? 'none' : 'crosshair'; }
  else if (app.tool === 'zoom') c = 'zoom-in';
  canvas.style.cursor = c;
}
function setTool(id) {
  if (!tools[id]) return;
  const prev = tools[app.tool];
  if (prev && prev !== tools[id]) { if (prev.cancel && active) prev.cancel(); active = false; if (prev.leave) prev.leave(); }
  app.tool = id;
  panels.noteTool(id);
  panels.renderTools(); panels.renderToolOptions();
  app.setHint(tools[id].hint || '');
  updateCursor();
  view.request();
}
const report = (err) => { console.error(err); toast(`That did not work: ${err.message}`, { error: true }); };
let pointerFrame = 0;
function initPointer() {
  canvas.addEventListener('pointerdown', (e) => {
    if (!app.doc || isBusy()) return;
    if (document.activeElement && document.activeElement !== document.body && document.activeElement.blur) document.activeElement.blur();
    const p = view.toDoc(e.clientX, e.clientY);
    pointer = p;
    if (e.button === 1 || (e.button === 0 && (space || app.tool === 'hand'))) { pan = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); updateCursor(); e.preventDefault(); return; }
    if (e.button !== 0) return;
    if (app.busyPanel) { app.setHint(`Apply or cancel "${app.busyPanel.title}" first. Hold the space bar and drag to move around the picture.`); return; }
    if (app.doc.tx) return;
    const now = performance.now();
    lastDown = { t: now, x: e.clientX, y: e.clientY, n: now - lastDown.t < 400 && Math.hypot(e.clientX - lastDown.x, e.clientY - lastDown.y) < 6 ? lastDown.n + 1 : 1 };
    e.clicks = lastDown.n;
    active = true;
    canvas.setPointerCapture(e.pointerId);
    try { const t = tools[app.tool]; if (t.down) t.down(e, p); } catch (err) { active = false; report(err); }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!app.doc) return;
    const p = view.toDoc(e.clientX, e.clientY);
    pointer = p;
    if (pan) { view.panBy(e.clientX - pan.x, e.clientY - pan.y); pan = { x: e.clientX, y: e.clientY }; return; }
    const t = tools[app.tool];
    try {
      if (active) { if (t.move) t.move(e, p); }
      else if (!app.busyPanel && !e.buttons && !space && t.hover) t.hover(e, p);
    } catch (err) { report(err); }
    if (t.brushCursor) view.request();
    if (!pointerFrame) pointerFrame = requestAnimationFrame(() => { pointerFrame = 0; panels.renderPointer(pointer); });
  });
  const end = (e) => {
    if (pan) { pan = null; updateCursor(); return; }
    if (!active) return;
    active = false;
    try { const t = tools[app.tool]; if (t.up) t.up(e, view.toDoc(e.clientX, e.clientY)); } catch (err) { report(err); }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', (e) => { if (pan) { pan = null; updateCursor(); return; } if (active) { active = false; const t = tools[app.tool]; if (t.cancel) t.cancel(); else end(e); } });
  canvas.addEventListener('pointerleave', () => { if (!active) { pointer = null; view.request(); panels.renderPointer(null); } });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  $('viewHost').addEventListener('wheel', (e) => {
    if (!app.doc) return;
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey || e.altKey) view.setZoom(view.zoom * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0025)), { x: e.clientX - r.left, y: e.clientY - r.top });
    else view.panBy(e.shiftKey ? -e.deltaY : -e.deltaX, e.shiftKey ? 0 : -e.deltaY);
  }, { passive: false });
  view.onViewChange = () => { panels.renderStatus(); updateCursor(); app.emit('view'); };
}

// ---- actions -------------------------------------------------------------------------------------------
const ZOOMS = [0.02, 0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 64];
const doc = () => app.doc;
const G = (fn) => app.guard(fn);
const big = (text, fn) => dialogs.heavy(text, fn);
function brushSize(dir) {
  const o = app.opts[app.tool];
  if (!o || !('size' in o)) return;
  const s = o.size, step = s < 10 ? 1 : s < 50 ? 5 : s < 100 ? 10 : s < 300 ? 25 : 50;
  o.size = Math.max(1, Math.min(1000, dir > 0 ? s + step : s - (s - step < 10 && step > 1 ? Math.max(1, step / 5) : step)));
  o.size = Math.round(o.size);
  panels.renderToolOptions(); updateCursor(); view.request();
}
function applyTheme(theme) {
  if (theme) store.set('theme', theme);
  const t = store.get('theme', 'system');
  // The desktop window is told the theme too, so the system's own parts of it match what is shown.
  if (native && native.setTheme) native.setTheme(t).catch(() => {});
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  view.request();
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyTheme());
function toggleSidebar() { const s = $('sidebar'); s.hidden = !s.hidden; store.set('sidebarHidden', s.hidden); view.resize(); }
async function askAndRun(opts, fn) { const v = await dialogs.askNumber(opts); if (v != null) G(() => fn(v)); }
function reorder(how) {
  const d = doc(), i = d.indexOf(d.activeId), to = how === 'up' ? i + 1 : how === 'down' ? i - 1 : how === 'top' ? d.layers.length - 1 : 0;
  if (to < 0 || to >= d.layers.length || to === i) { toast(how === 'up' || how === 'top' ? 'This layer is already on top.' : 'This layer is already at the bottom.'); return; }
  G(() => ops.moveLayer(d, d.activeId, to));
}

// label, what it does, and options: key (shown in menus), doc: false (works with no picture open),
// free: true (allowed while a panel with a preview is open), on: () => whether it can be used now
const A = {};
const def = (id, label, fn, o = {}) => { A[id] = { label, fn, ...o }; };
const M = (k) => () => (mac() ? k.replace('Ctrl+', '⌘').replace('Shift+', '⇧').replace('Alt+', '⌥') : k);
def('new', 'New picture…', () => files.newPicture(), { doc: false, key: M('Ctrl+N') });
def('open', 'Open…', () => files.open(), { doc: false, key: M('Ctrl+O') });
def('place', 'Add a picture as a layer…', () => files.place());
def('save', 'Save', () => files.save(), { key: M('Ctrl+S') });
def('save-as', 'Save as…', () => files.saveAs(), { key: M('Ctrl+Shift+S') });
def('export', 'Export as PNG, JPEG or WebP…', () => files.exportPicture(), { key: M('Ctrl+Alt+S') });
def('save-and-close', 'Save and close', async () => { if (await files.save()) native.closeNow(); });
def('undo', 'Undo', () => { const l = doc().undo(); if (!l) toast('Nothing to undo.'); }, { key: M('Ctrl+Z'), on: () => doc().canUndo });
def('redo', 'Redo', () => { const l = doc().redo(); if (!l) toast('Nothing to redo.'); }, { key: () => (mac() ? '⇧⌘Z' : 'Ctrl+Y'), on: () => doc().canRedo });
def('cut', 'Cut', () => files.copy(false, true), { key: M('Ctrl+X') });
def('copy', 'Copy', () => files.copy(false), { key: M('Ctrl+C') });
def('copy-merged', 'Copy what you see (all layers)', () => files.copy(true), { key: M('Ctrl+Shift+C') });
def('paste', 'Paste as a new layer', () => files.paste(false), { key: M('Ctrl+V'), doc: false });
def('paste-in-place', 'Paste in the same place', () => files.paste(true), { key: M('Ctrl+Shift+V') });
def('clear', 'Clear the selected area', () => G(() => ops.clearPixels(doc())), { key: () => 'Delete' });
def('fill', 'Fill…', () => dialogs.fillDialog(), { key: () => 'Shift+F5' });
def('fill-fg', 'Fill with the painting colour', () => G(() => ops.fillPixels(doc(), [...app.fg, 255], 1, 'Fill')), { key: M('Alt+Backspace') });
def('fill-bg', 'Fill with the background colour', () => G(() => ops.fillPixels(doc(), [...app.bg, 255], 1, 'Fill')), { key: M('Ctrl+Backspace') });
def('stroke', 'Outline the selection…', () => dialogs.strokeDialog(), { on: () => !!doc().selection });
def('heal-selection', 'Remove what is selected (fill from around it)', () => big('Filling…', () => ops.healSelection(doc())), { on: () => !!doc().selection });
def('transform', 'Free transform', () => startTransform(), { key: M('Ctrl+T') });
def('transform-apply', 'Apply the transform', () => { if (app.tool === 'transform') tools.transform.apply(); }, { free: true });
def('crop-apply', 'Crop', () => tools.crop.apply());
def('tool-cancel', 'Cancel', () => { const t = tools[app.tool]; if (t.cancel) t.cancel(); }, { free: true });
def('layer-flip-h', 'Flip the layer left to right', () => G(() => ops.flipLayer(doc(), true)));
def('layer-flip-v', 'Flip the layer top to bottom', () => G(() => ops.flipLayer(doc(), false)));
def('layer-rotate-cw', 'Rotate the layer 90° clockwise', () => G(() => ops.rotateLayer(doc(), 1)));
def('layer-rotate-ccw', 'Rotate the layer 90° anticlockwise', () => G(() => ops.rotateLayer(doc(), 3)));
def('layer-rotate-180', 'Rotate the layer 180°', () => G(() => ops.rotateLayer(doc(), 2)));
// picture
def('image-size', 'Picture size…', () => dialogs.imageSizeDialog());
def('canvas-size', 'Canvas size…', () => dialogs.canvasSizeDialog());
def('crop-selection', 'Crop to the selection', () => { G(() => ops.cropToSelection(doc())); view.fit(); }, { on: () => !!doc().selection });
def('trim', 'Trim transparent edges', () => { G(() => ops.trimImage(doc())); view.fit(); });
def('rotate-cw', 'Rotate the picture 90° clockwise', async () => { await big('Rotating…', () => ops.rotateImage(doc(), 1)); view.fit(); });
def('rotate-ccw', 'Rotate the picture 90° anticlockwise', async () => { await big('Rotating…', () => ops.rotateImage(doc(), 3)); view.fit(); });
def('rotate-180', 'Rotate the picture 180°', () => big('Rotating…', () => ops.rotateImage(doc(), 2)));
def('flip-h', 'Flip the picture left to right', () => big('Flipping…', () => ops.flipImage(doc(), true)));
def('flip-v', 'Flip the picture top to bottom', () => big('Flipping…', () => ops.flipImage(doc(), false)));
def('auto-contrast', 'Auto contrast', () => big('Adjusting…', () => ops.autoAdjust(doc(), 'contrast')));
def('auto-tone', 'Auto tone (fixes a colour cast)', () => big('Adjusting…', () => ops.autoAdjust(doc(), 'tone')));
// layers
def('layer-new', 'New layer', () => G(() => ops.addLayer(doc(), 'Layer 1')), { key: M('Ctrl+Shift+N') });
def('layer-fill', 'New layer filled with the painting colour', () => G(() => ops.addFilledLayer(doc(), [...app.fg, 255])));
def('layer-duplicate', 'Duplicate layer', () => G(() => ops.duplicateLayer(doc(), doc().activeId)));
def('layer-delete', 'Delete layer', () => G(() => ops.deleteLayer(doc(), doc().activeId)));
def('layer-rename', 'Rename layer…', async () => {
  const d = doc(), l = d.active;
  const name = await dialogs.askText('Rename layer', 'Name', l.name);
  if (name && name !== l.name) G(() => ops.setLayerProps(d, l.id, { name }, 'Rename layer'));
});
def('layer-from-copy', 'New layer from the selection (copy)', () => G(() => ops.layerFromSelection(doc(), false)), { key: M('Ctrl+J') });
def('layer-from-cut', 'New layer from the selection (cut)', () => G(() => ops.layerFromSelection(doc(), true)), { key: M('Ctrl+Shift+J'), on: () => !!doc().selection });
def('layer-lock', 'Lock or unlock layer', () => { const l = doc().active; G(() => ops.setLayerProps(doc(), l.id, { locked: !l.locked }, l.locked ? 'Unlock layer' : 'Lock layer')); });
def('layer-rasterize', 'Turn text into pixels', () => G(() => ops.rasterizeLayer(doc(), doc().activeId)), { on: () => doc().active && doc().active.kind === 'text' });
def('layer-effects', 'Effects: shadow, glow, outline, colour…', () => dialogs.openEffectsPanel());
def('layer-up', 'Move layer up', () => reorder('up'), { key: M('Ctrl+]') });
def('layer-down', 'Move layer down', () => reorder('down'), { key: M('Ctrl+[') });
def('layer-top', 'Move layer to the top', () => reorder('top'));
def('layer-bottom', 'Move layer to the bottom', () => reorder('bottom'));
def('merge-down', 'Merge with the layer below', () => big('Merging…', () => ops.mergeDown(doc(), doc().activeId)), { key: M('Ctrl+E') });
def('merge-visible', 'Merge the visible layers', () => big('Merging…', () => ops.mergeVisible(doc())), { key: M('Ctrl+Shift+E') });
def('stamp-visible', 'New layer from everything you see', () => big('Merging…', () => ops.stampVisible(doc())));
def('flatten', 'Flatten the picture into one layer', () => big('Flattening…', () => ops.flattenImage(doc())));
def('mask-add', 'Add a mask (shows the selection, or everything)', () => G(() => ops.addMask(doc(), doc().activeId, doc().selection ? 'selection' : 'reveal')), { on: () => doc().active && !doc().active.mask });
def('mask-hide-all', 'Add a mask that hides everything', () => G(() => ops.addMask(doc(), doc().activeId, 'hide')), { on: () => doc().active && !doc().active.mask });
def('mask-toggle', 'Turn the mask on or off', () => { const l = doc().active; G(() => ops.setLayerProps(doc(), l.id, { maskOn: !l.maskOn }, l.maskOn ? 'Turn mask off' : 'Turn mask on')); });
def('mask-invert', 'Invert the mask', () => G(() => ops.invertLayerMask(doc(), doc().activeId)));
def('mask-apply', 'Apply the mask to the layer', () => G(() => ops.applyMask(doc(), doc().activeId)));
def('mask-delete', 'Delete the mask', () => G(() => ops.deleteMask(doc(), doc().activeId)));
def('text-edit', 'Change the text…', () => { const l = doc().active; if (l && l.kind === 'text') dialogs.openTextPanel({ layer: l }); else toast('Pick a text layer first, or use the Text tool to add text.'); });
// selection
def('select-all', 'Select all', () => G(() => ops.selectAll(doc())), { key: M('Ctrl+A') });
def('deselect', 'Deselect', () => G(() => ops.deselect(doc())), { key: M('Ctrl+D'), on: () => !!doc().selection });
def('select-invert', 'Invert the selection', () => G(() => ops.invertSelection(doc())), { key: M('Ctrl+Shift+I') });
def('select-layer', 'Select what is on this layer', () => G(() => ops.selectLayerPixels(doc(), doc().activeId)));
def('select-color', 'Select by colour…', async () => {
  const v = await dialogs.askNumber({ title: 'Select by colour', label: 'How alike colours must be (0 to 200)', value: 40, min: 0, max: 200, okLabel: 'Select', info: 'Selects everything in the picture that has the painting colour or a colour close to it. Tip: pick the colour with the eyedropper first.' });
  if (v != null) await big('Selecting…', () => ops.selectColorRange(doc(), app.fg, v));
});
def('feather', 'Feather (soften the edge)…', () => askAndRun({ title: 'Feather the selection', label: 'Radius (pixels)', value: 5, min: 0.5, max: 250, step: 0.5 }, (v) => ops.featherSelection(doc(), v)), { on: () => !!doc().selection });
def('grow', 'Grow…', () => askAndRun({ title: 'Grow the selection', label: 'By (pixels)', value: 5, min: 1, max: 500 }, (v) => ops.growSelection(doc(), v)), { on: () => !!doc().selection });
def('shrink', 'Shrink…', () => askAndRun({ title: 'Shrink the selection', label: 'By (pixels)', value: 5, min: 1, max: 500 }, (v) => ops.growSelection(doc(), -v)), { on: () => !!doc().selection });
def('border', 'Border (select only the edge)…', () => askAndRun({ title: 'Border', label: 'Width (pixels)', value: 5, min: 1, max: 250 }, (v) => ops.borderSelection(doc(), v)), { on: () => !!doc().selection });
// view
def('zoom-in', 'Zoom in', () => view.setZoom(ZOOMS.find((z) => z > view.zoom * 1.01) || 64), { key: M('Ctrl++'), free: true });
def('zoom-out', 'Zoom out', () => view.setZoom([...ZOOMS].reverse().find((z) => z < view.zoom * 0.99) || 0.02), { key: M('Ctrl+-'), free: true });
def('zoom-fit', 'Fit the picture in the window', () => view.fit(true), { key: M('Ctrl+0'), free: true });
def('zoom-100', 'Actual size (100%)', () => view.setZoom(1), { key: M('Ctrl+1'), free: true });
def('toggle-sidebar', 'Show or hide the side panel', toggleSidebar, { doc: false, free: true });
def('theme-system', 'Match the system', () => applyTheme('system'), { doc: false, free: true });
def('theme-light', 'Light', () => applyTheme('light'), { doc: false, free: true });
def('theme-dark', 'Dark', () => applyTheme('dark'), { doc: false, free: true });
def('shortcuts', 'Keyboard shortcuts', () => dialogs.shortcutsDialog(), { doc: false, free: true });
def('about', 'About InSys Photo', () => dialogs.aboutDialog(), { doc: false, free: true });
// colours
def('pick-fg', 'Painting colour…', async () => { const c = await dialogs.pickColor('Painting colour', app.fg); if (c) app.setColor('fg', c); }, { doc: false, free: true });
def('pick-bg', 'Background colour…', async () => { const c = await dialogs.pickColor('Background colour', app.bg); if (c) app.setColor('bg', c); }, { doc: false, free: true });
def('swap-colors', 'Swap the two colours', () => { const f = app.fg; app.fg = app.bg; app.bg = f; app.emit('colors'); }, { doc: false, free: true });
def('default-colors', 'Black and white', () => { app.fg = [0, 0, 0]; app.bg = [255, 255, 255]; app.emit('colors'); }, { doc: false, free: true });
def('brush-smaller', 'Smaller brush', () => brushSize(-1), { free: true });
def('brush-larger', 'Larger brush', () => brushSize(1), { free: true });
def('filter-repeat', 'Repeat the last filter', () => { const f = app.lastFilter; if (!f) { toast('No filter has been used yet.'); return; } return big(`${FILTERS[f.type].label}…`, () => ops.applyFilterToLayer(doc(), f.type, f.params)); }, { key: M('Ctrl+Alt+F'), on: () => !!app.lastFilter });
for (const type of Object.keys(ADJUSTMENTS)) {
  const dots = ADJUSTMENTS[type].params.length ? '…' : '';
  def(`adjust:${type}`, `${ADJUSTMENTS[type].label}${dots}`, () => dialogs.openAdjustPanel(type));
  def(`adjlayer:${type}`, ADJUSTMENTS[type].label, () => { const l = G(() => ops.addAdjustmentLayer(doc(), type)); if (l) dialogs.openAdjustLayerPanel(l, true); });
}
A['adjust:levels'].key = M('Ctrl+L'); A['adjust:curves'].key = M('Ctrl+M'); A['adjust:hue-saturation'].key = M('Ctrl+U'); A['adjust:invert'].key = M('Ctrl+I');
for (const type of Object.keys(FILTERS)) def(`filter:${type}`, `${FILTERS[type].label}${FILTERS[type].params.some((p) => p.type !== 'hidden') ? '…' : ''}`, () => dialogs.openFilterPanel(type));
for (const z of [25, 50, 100, 200, 400, 800]) def(`zoom:${z}`, `${z}%`, () => view.setZoom(z / 100), { free: true });

let lastRun = { id: '', t: 0 };
async function run(id, source = 'ui') {
  const a = A[id];
  if (!a || isBusy()) return;
  // the same command can arrive from the keyboard and from the system menu at once: do it one time
  const now = performance.now();
  if (lastRun.id === id && lastRun.source !== source && source !== 'ui' && lastRun.source !== 'ui' && now - lastRun.t < 150) return;
  lastRun = { id, t: now, source };
  if (dialogOpen() && id !== 'save-and-close') return;
  const d = app.doc;
  if (a.doc !== false && !d) { toast('Open a picture or make a new one first.'); return; }
  if (d && d.tx) return; // in the middle of a stroke
  if (app.busyPanel && !a.free) { toast(`Apply or cancel "${app.busyPanel.title}" first.`); return; }
  if (app.tool === 'transform' && !a.free) { if (id === 'undo') { tools.transform.cancel(); return; } tools.transform.apply(); }
  if (a.on && d && !a.on()) { if (id.startsWith('select') || ['stroke', 'heal-selection', 'crop-selection', 'feather', 'grow', 'shrink', 'border', 'layer-from-cut', 'deselect'].includes(id)) { if (id !== 'deselect') toast('Select an area first.'); } else if (id === 'undo') toast('Nothing to undo.'); else if (id === 'redo') toast('Nothing to redo.'); return; }
  try { await a.fn(); } catch (err) { report(err); }
}
function item(id, extra = {}) {
  const a = A[id];
  if (!a) throw new Error(`No action ${id}`);
  const d = app.doc;
  return { id, label: a.label, hint: a.key ? a.key() : '', disabled: (a.doc !== false && !d) || !!(a.on && d && !a.on()), fn: () => run(id), ...extra };
}
app.actions = { run, setTool, setDocument, item };

// ---- menus -------------------------------------------------------------------------------------------------
const MENUS = {
  edit: () => [item('undo'), item('redo'), '-', item('cut'), item('copy'), item('copy-merged'), item('paste'), item('paste-in-place'), item('clear'), '-',
    item('fill'), item('fill-fg'), item('fill-bg'), item('stroke'), item('heal-selection'), '-',
    item('transform'), item('layer-flip-h'), item('layer-flip-v'), item('layer-rotate-cw'), item('layer-rotate-ccw'), item('layer-rotate-180')],
  image: () => [item('image-size'), item('canvas-size'), '-', item('crop-selection'), item('trim'), '-', item('rotate-cw'), item('rotate-ccw'), item('rotate-180'), item('flip-h'), item('flip-v'), '-', item('place')],
  layer: () => (app.doc ? [...panels.layerMenuItems(), '-', item('text-edit'), item('layer-fill')] : [item('layer-new')]),
  select: () => [item('select-all'), item('deselect'), item('select-invert'), '-', item('select-layer'), item('select-color'), '-', item('feather'), item('grow'), item('shrink'), item('border'), '-', item('mask-add'), item('crop-selection')],
  adjust: () => [item('auto-contrast'), item('auto-tone'), '-', ...ADJUSTMENT_ORDER.map((t) => (t === '-' ? '-' : item(`adjust:${t}`))), '-', { heading: 'To change it later, add an adjustment layer in the Layers panel' }],
  filter: () => [item('filter-repeat', app.lastFilter ? { label: `Repeat: ${FILTERS[app.lastFilter.type].label}` } : {}), ...FILTER_GROUPS.flatMap((g) => [{ heading: g }, ...Object.keys(FILTERS).filter((t) => FILTERS[t].group === g).map((t) => item(`filter:${t}`))])],
  view: () => { const t = store.get('theme', 'system'); return [item('zoom-in'), item('zoom-out'), item('zoom-fit'), item('zoom-100'), '-', item('toggle-sidebar'), { heading: 'Appearance' }, item('theme-system', { checked: t === 'system' }), item('theme-light', { checked: t === 'light' }), item('theme-dark', { checked: t === 'dark' })]; },
  more: () => [item('place'), item('save-as'), item('export'), '-', item('shortcuts'), item('about')],
  'new-adjust': () => [{ heading: 'New adjustment layer' }, ...ADJUSTMENT_ORDER.map((t) => (t === '-' ? '-' : item(`adjlayer:${t}`)))],
  zoom: () => [item('zoom-fit'), '-', ...[25, 50, 100, 200, 400, 800].map((z) => item(`zoom:${z}`))],
};

// ---- keyboard -------------------------------------------------------------------------------------------------
const KEYS = {
  'mod+z': 'undo', 'mod+shift+z': 'redo', 'mod+y': 'redo', 'mod+n': 'new', 'mod+o': 'open', 'mod+s': 'save', 'mod+shift+s': 'save-as', 'mod+alt+s': 'export',
  'mod+a': 'select-all', 'mod+d': 'deselect', 'mod+shift+i': 'select-invert', 'mod+c': 'copy', 'mod+shift+c': 'copy-merged', 'mod+x': 'cut', 'mod+v': 'paste', 'mod+shift+v': 'paste-in-place',
  'mod+j': 'layer-from-copy', 'mod+shift+j': 'layer-from-cut', 'mod+t': 'transform', 'mod+shift+n': 'layer-new', 'mod+e': 'merge-down', 'mod+shift+e': 'merge-visible',
  'mod+l': 'adjust:levels', 'mod+m': 'adjust:curves', 'mod+u': 'adjust:hue-saturation', 'mod+b': 'adjust:color-balance', 'mod+i': 'adjust:invert', 'mod+shift+u': 'adjust:desaturate', 'mod+alt+f': 'filter-repeat',
  'mod+0': 'zoom-fit', 'mod+1': 'zoom-100', 'mod+=': 'zoom-in', 'mod+shift+=': 'zoom-in', 'mod+-': 'zoom-out', 'mod+]': 'layer-up', 'mod+[': 'layer-down',
  delete: 'clear', backspace: 'clear', 'alt+backspace': 'fill-fg', 'alt+delete': 'fill-fg', 'mod+backspace': 'fill-bg', 'mod+delete': 'fill-bg', 'shift+f5': 'fill',
  x: 'swap-colors', d: 'default-colors', '[': 'brush-smaller', ']': 'brush-larger',
};
function comboOf(e) {
  let key = e.key.toLowerCase();
  if (!/^[a-z]$/.test(key) && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3).toLowerCase(); // Option on a Mac turns letters into symbols
  if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  if (e.code === 'Equal') key = '='; else if (e.code === 'Minus') key = '-'; else if (e.code === 'BracketLeft') key = '['; else if (e.code === 'BracketRight') key = ']';
  return `${e.ctrlKey || e.metaKey ? 'mod+' : ''}${e.shiftKey ? 'shift+' : ''}${e.altKey ? 'alt+' : ''}${key}`;
}
const TEXT_KEYS = new Set(['mod+z', 'mod+shift+z', 'mod+y', 'mod+a', 'mod+c', 'mod+x', 'mod+v', 'mod+shift+v', 'mod+backspace', 'mod+delete']);
const typingIn = (el) => el && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable || (el.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'color', 'button'].includes(el.type)));
function initKeys() {
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || dialogOpen() || menuOpen()) return;
    // in a text or number box the keys that edit text stay with the box; other shortcuts (Ctrl+D, Ctrl+S, ...) still work
    if (typingIn(e.target)) { const c = comboOf(e); if (!c.startsWith('mod+') || TEXT_KEYS.has(c)) return; }
    if (e.key === ' ' && !e.ctrlKey && !e.metaKey) { if (e.target.tagName !== 'BUTTON' || e.target.closest('#viewHost')) { e.preventDefault(); if (!space) { space = true; updateCursor(); view.request(); } } return; }
    const combo = comboOf(e), t = tools[app.tool];
    if (app.doc && !app.busyPanel && !isBusy() && t.onKey && t.onKey(e)) { e.preventDefault(); return; }
    if (e.key === 'Escape') { if (app.doc && !app.busyPanel) { if (t.cancel) t.cancel(); active = false; } return; }
    const id = KEYS[combo];
    if (id) { e.preventDefault(); run(id, 'key'); return; }
    if (!app.doc || app.busyPanel || e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[a-z]$/.test(combo) && !active) { const tool = panels.toolForKey(combo); if (tool) { e.preventDefault(); setTool(tool); } return; }
    if (/^\d$/.test(combo)) { // 1 to 9 and 0: opacity of the brush, 10% to 100%
      const o = app.opts[app.tool], k = 'opacity' in (o || {}) ? 'opacity' : 'exposure' in (o || {}) ? 'exposure' : 'strength' in (o || {}) ? 'strength' : null;
      if (k) { o[k] = combo === '0' ? 100 : Number(combo) * 10; panels.renderToolOptions(); e.preventDefault(); }
    }
  });
  window.addEventListener('keyup', (e) => { if (e.key === ' ' && space) { space = false; updateCursor(); view.request(); } });
  window.addEventListener('blur', () => { if (space) { space = false; updateCursor(); } });
}

// ---- start --------------------------------------------------------------------------------------------------------
function boot() {
  applyTheme();
  try { app.swatches = JSON.parse(localStorage.getItem('insys-photo-swatches') || '[]').filter((s) => typeof s === 'string').slice(0, 16); } catch { app.swatches = []; }
  if (store.get('sidebarHidden', false)) $('sidebar').hidden = true;
  panels.initPanels();
  panels.renderTools(); panels.renderToolOptions(); panels.renderColors(); panels.renderStatus();
  applyIcons(document);
  initPointer(); initKeys();
  app.on((what) => {
    if (what === 'colors') { panels.renderColors(); view.request(); }
    if (what === 'panel') { updateCursor(); panels.renderStatus(); app.setHint(app.busyPanel ? 'Change the settings in the panel, then Apply or Cancel.' : tools[app.tool].hint || ''); }
    if (what === 'file') { panels.renderStatus(); tellShell(); }
    if (what === 'crop' || what === 'transform') { /* the option buttons are always there */ }
  });
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action], [data-menu]');
    if (!el || el.disabled) return;
    if (el.dataset.action) { run(el.dataset.action); return; }
    const make = MENUS[el.dataset.menu];
    if (make) { e.stopPropagation(); showMenu(el, make()); }
  });
  // files dropped on the window: the first opens when nothing is open, otherwise they become layers
  window.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    if (dialogOpen() || isBusy() || app.busyPanel) return;
    const list = [];
    for (const f of e.dataTransfer.files) list.push({ name: f.name, path: null, data: new Uint8Array(await f.arrayBuffer()) });
    if (!list.length) return;
    if (!app.doc) { const first = list.shift(); if (!(await files.openData(first))) return; }
    if (list.length) await files.addFilesAsLayers(list);
  });
  window.addEventListener('beforeunload', (e) => { if (!native && app.doc && app.doc.dirty && !window.insysNoPrompt) { e.preventDefault(); e.returnValue = ''; } });
  app.setHint('Open a picture to start.');
  tellShell();
}
boot();

// A hook for the tests and for looking around in the developer tools.
window.insysApp = Object.assign(app, { ops, files, tools, run, setTool, setDocument, panels, dialogs, core: { newDocument, documentFromBitmap, Bitmap, Mask, flatten, encodePng, decodePng } });
if (native) {
  native.onMenu((action) => {
    // in a text box, the Edit menu works on the text
    if (typingIn(document.activeElement) && ['undo', 'redo', 'cut', 'copy', 'paste', 'select-all', 'clear'].includes(action)) { native.editCommand(action); return; }
    run(action, 'menu');
  });
  native.onOpenFile(async (file) => { if (await files.okToDiscard()) files.openData(file); });
  const info = await native.ready();
  app.version = info.version;
  app.platform = info.platform;
  document.body.dataset.platform = info.platform;
  if (info.file && info.file.error) await alertBox('This file could not be opened', `${info.file.name}: ${info.file.error}`);
  else if (info.file) await files.openData(info.file);
  else if (info.newDoc) setDocument(newDocument(info.newDoc.width, info.newDoc.height, info.newDoc.background || null), {});
} else {
  app.platform = /Mac/i.test(navigator.platform) ? 'darwin' : 'browser';
}
panels.renderStatus();
document.body.dataset.ready = '1';
