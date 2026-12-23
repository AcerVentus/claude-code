// Starts the window: loads the fonts, wires the bars, the tools, the keyboard, dropped files
// and the desktop app's menus to the actions, and keeps the buttons in step with what is open.
import { app, on, emit, refresh, containerNow, saveSettings, isMac, modKey, slideNumber } from './state.js';
import * as docs from './docs.js';
import { native } from './platform.js';
import { h, toast, showMenu, closeMenu, isBusy, installTips } from './ui.js';
import { applyIcons } from './icons.js';
import { keepOneRow } from '../vendor/suite/overflow.js';
import { initFonts, loadSystemFonts, onFontsChanged } from './fonts.js';
import { run, can, where, inMaster, addPictures } from './actions.js';
import * as stage from './stage.js';
import { wireGestures, nudge, cancelDrag, dragging } from './gestures.js';
import { initSlideList } from './slidelist.js';
import { initFloatBar, arrangeMenu } from './floatbar.js';
import { initPanel } from './panel.js';
import { wireClipboard } from './clipboard.js';
import { wireFind, closeFind } from './find.js';
import { applyWindowTheme } from './dialogs.js';
import { editing } from './textedit.js';
import * as F from './format.js';
import { shapeName } from './pickers.js';
import { formatLength } from './core/units.js';
import { findShape, boxOf } from './core/model.js';
import { sniff, canDraw } from './core/media.js';
import { stop as stopShow, openOutside } from './show.js';

const $ = (id) => document.getElementById(id);
const dialogOpen = () => $('dialogs').childElementCount > 0;
const showing = () => !!app.show;

// ---- menus ----------------------------------------------------------------------------------------
const item = (label, action, hint = '', extra = {}) => ({ label, hint, id: action, disabled: !can(action), fn: () => run(action), ...extra });
const MENUS = {
  async newMenu(anchor) {
    const items = [item('New presentation', 'new', `${modKey()}N`), item('Open…', 'open', `${modKey()}O`)];
    let recent = [];
    try { recent = native && native.recent ? await native.recent() : []; } catch { recent = []; }
    if (recent.length) items.push('-', { heading: 'Opened lately' }, ...recent.slice(0, 8).map((r) => ({ label: r.name, fn: () => docs.openRecent(r.path) })));
    showMenu(anchor, items);
  },
  moreMenu(anchor) {
    const s = app.settings;
    showMenu(anchor, [
      item('New presentation', 'new', `${modKey()}N`), item('Save as…', 'save-as', `${modKey()}Shift+S`), item('Save as a template…', 'save-template'), item('Save as a show…', 'save-show'), '-',
      item('Export a PDF…', 'export-pdf'), item('Export pictures of the slides…', 'export-images'), item('Print…', 'print', `${modKey()}P`), '-',
      item('Slide size…', 'slide-size'), item('About this presentation…', 'properties'), item('Make the pictures smaller…', 'compress-pictures'), '-',
      item(inMaster() ? 'Close master view' : 'Master and layouts', 'view-master'), { ...item('Outline', 'view-outline'), checked: s.side && s.sideTab === 'outline' },
      { ...item('Grid', 'toggle-grid', 'Shift+F9'), checked: !!s.grid }, { ...item('Guides', 'toggle-guides', `${isMac() ? '⌥' : 'Alt+'}F9`), checked: !!s.guides },
      item('Add a guide across', 'add-guide-h'), item('Add a guide down', 'add-guide-v'),
      { ...item('Snap to guides and other items', 'toggle-snap'), checked: !!s.snap }, '-',
      { heading: 'Look of the window' },
      { ...item('Match this computer', 'theme-system'), checked: s.theme === 'system' }, { ...item('Light', 'theme-light'), checked: s.theme === 'light' }, { ...item('Dark', 'theme-dark'), checked: s.theme === 'dark' },
      { heading: 'Measure in' },
      { label: 'Centimetres', checked: s.units === 'cm', fn: () => { saveSettings({ units: 'cm' }); emit('panel'); refresh(); } }, { label: 'Inches', checked: s.units === 'in', fn: () => { saveSettings({ units: 'in' }); emit('panel'); refresh(); } }, '-',
      item('Keyboard shortcuts', 'shortcuts', `${modKey()}/`), item('About InSys Slides', 'about'),
    ]);
  },
  showMenu(anchor) {
    showMenu(anchor, [item('From the first slide', 'show-start', 'F5'), item('From this slide', 'show-here', 'Shift+F5'), item('In a window', 'show-window'), item('With the presenter view', 'show-presenter', `${isMac() ? '⌥' : 'Alt+'}F5`), '-', item('Transition into this slide…', 'transition')]);
  },
};

/** What a right-click offers. The desktop app turns this list into its own menu while text is being typed (it adds spelling). */
function contextItems() {
  const doc = app.doc;
  if (!doc) return [];
  const ed = editing();
  const out = [];
  if (ed) {
    out.push({ label: 'Cut', role: 'cut', disabled: !ed.hasSelection() }, { label: 'Copy', role: 'copy', disabled: !ed.hasSelection() }, { label: 'Paste', role: 'paste' }, '-',
      { label: 'Link…', action: 'link' }, { label: 'Bullets', action: 'bullets' }, { label: 'Numbering', action: 'numbers' }, { label: 'Take the formatting off', action: 'clear-format' });
    if (ed.cell) out.push('-', { label: 'Add a row below', action: 'row-below' }, { label: 'Add a column to the right', action: 'col-right' }, { label: 'Delete the row', action: 'delete-row' }, { label: 'Delete the column', action: 'delete-col' });
    return out;
  }
  const shapes = F.selShapes(doc);
  if (!shapes.length) {
    return [{ label: 'Paste', action: 'paste' }, '-', { label: 'New slide', action: 'new-slide' }, { label: 'Layout…', action: 'layout', disabled: inMaster() }, { label: 'Slide background…', action: 'open-panel' }, '-',
      { label: app.settings.grid ? 'Hide the grid' : 'Show the grid', action: 'toggle-grid' }, { label: app.settings.guides ? 'Hide the guides' : 'Show the guides', action: 'toggle-guides' }];
  }
  out.push({ label: 'Cut', action: 'cut' }, { label: 'Copy', action: 'copy' }, { label: 'Paste', action: 'paste' }, { label: 'Duplicate', action: 'duplicate' }, { label: 'Delete', action: 'delete' }, '-');
  const first = shapes[0];
  if (first.kind === 'tbl' && shapes.length === 1) out.push({ label: 'Add a row above', action: 'row-above' }, { label: 'Add a row below', action: 'row-below' }, { label: 'Add a column to the left', action: 'col-left' }, { label: 'Add a column to the right', action: 'col-right' }, { label: 'Delete the rows', action: 'delete-row' }, { label: 'Delete the columns', action: 'delete-col' }, { label: 'Join the selected cells', action: 'merge-cells' }, { label: 'Split the cell', action: 'split-cell' }, '-');
  if (first.kind === 'pic' && shapes.length === 1) out.push({ label: 'Crop', action: 'crop' }, { label: 'Replace the picture…', action: 'replace-picture' }, { label: 'Save the picture…', action: 'save-picture' }, '-');
  out.push({ label: 'Bring to the front', action: 'front' }, { label: 'Send to the back', action: 'back' }, { label: 'Bring forward', action: 'forward' }, { label: 'Send backward', action: 'backward' });
  if (shapes.length > 1) out.push({ label: 'Group', action: 'group' });
  if (can('ungroup')) out.push({ label: 'Ungroup', action: 'ungroup' });
  out.push('-', { label: 'Link…', action: 'link' }, { label: 'Alt text…', action: 'alt-text' }, { label: 'Format…', action: 'open-panel' });
  return out;
}
function showContext(e) {
  const at = { x: e.clientX, y: e.clientY };
  showMenu(at, contextItems().map((it) => (it === '-' ? '-' : { label: it.label, disabled: it.disabled, fn: () => (it.role ? run(it.role) : it.action === 'open-panel' ? openPanel() : run(it.action)) })));
}
const openPanel = () => { if (!app.settings.panel) run('toggle-panel'); };

// ---- keyboard -------------------------------------------------------------------------------------
const KEYS = {
  'mod+n': 'new', 'mod+o': 'open', 'mod+s': 'save', 'mod+shift+s': 'save-as', 'mod+p': 'print', 'mod+w': 'close-tab',
  'mod+f': 'find', 'mod+h': 'find', 'mod+m': 'new-slide', 'mod+d': 'duplicate', 'mod+g': 'group', 'mod+shift+g': 'ungroup', 'mod+k': 'link',
  'mod+=': 'zoom-in', 'mod+-': 'zoom-out', 'mod+0': 'zoom-fit', 'mod+/': 'shortcuts',
  'mod+b': 'bold', 'mod+i': 'italic', 'mod+u': 'underline', 'mod+l': 'align-text-l', 'mod+e': 'align-text-c', 'mod+r': 'align-text-r', 'mod+j': 'align-text-j',
  'mod+shift+.': 'grow', 'mod+shift+,': 'shrink', 'mod+shift+c': 'painter',
  f5: 'show-start', 'shift+f5': 'show-here', 'alt+f5': 'show-presenter', 'shift+f9': 'toggle-grid', 'alt+f9': 'toggle-guides',
};
if (isMac()) { delete KEYS['mod+h']; KEYS['mod+shift+h'] = 'find'; }
const CODES = { Equal: '=', Minus: '-', Slash: '/', Period: '.', Comma: ',', NumpadAdd: '=', NumpadSubtract: '-' };
let lastKey = { name: '', at: 0 };   // the desktop menu shows the same keys: one press must not act twice
function keyName(e) {
  const mod = isMac() ? e.metaKey : e.ctrlKey;
  if (isMac() ? e.ctrlKey : e.metaKey) return '';
  let k = e.key.toLowerCase();
  if (/^(Key|Digit)/.test(e.code) && (e.altKey || e.shiftKey || mod)) k = e.code.replace(/^(Key|Digit)/, '').toLowerCase();
  else if (CODES[e.code] && (mod || e.altKey)) k = CODES[e.code];
  return `${mod ? 'mod+' : ''}${e.altKey ? 'alt+' : ''}${e.shiftKey ? 'shift+' : ''}${k}`;
}
function onKey(e) {
  if (e.defaultPrevented || e.isComposing || showing()) return;
  const name = keyName(e);
  if (dialogOpen() || isBusy()) { if (KEYS[name] && name.startsWith('mod+')) e.preventDefault(); return; }
  const field = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || (e.target.isContentEditable && !e.target.closest('#textlayer'));
  const ed = editing();
  const doc = app.doc;
  if (name === 'mod+tab' || name === 'mod+shift+tab' || (e.ctrlKey && e.key === 'Tab')) { e.preventDefault(); run(e.shiftKey ? 'prev-tab' : 'next-tab'); return; }
  if (name === 'mod+z' || name === 'mod+y' || name === 'mod+shift+z') {
    if (field) return;                      // a text field has its own undo
    e.preventDefault();
    lastKey = { name: name === 'mod+z' ? 'undo' : 'redo', at: performance.now() };
    run(name === 'mod+z' ? 'undo' : 'redo');
    return;
  }
  const action = KEYS[name];
  if (action) {
    // keys for the look of text go to the text field they were typed in
    if (field && /^(bold|italic|underline|align-text-.|grow|shrink|duplicate|group|ungroup|new-slide|link|painter)$/.test(action)) return;
    e.preventDefault();
    closeMenu();
    lastKey = { name: action, at: performance.now() };
    run(action);
    return;
  }
  if (field || !doc) return;
  if (name === 'mod+a' && !ed) { e.preventDefault(); run('select-all'); return; }
  if (ed) return;                            // the rest is typing
  const mod = isMac() ? e.metaKey : e.ctrlKey;
  if (mod) return;
  const inList = where() === 'slides';
  const c = containerNow(doc);
  if (e.key === ' ' && !inList) { app.space = true; $('viewport').style.cursor = 'grab'; e.preventDefault(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { if (inList && e.key === 'Backspace') return; e.preventDefault(); run('delete'); return; }
  if (inList) return;                        // the list of slides has its own arrow keys
  if (/^Arrow/.test(e.key) && doc.sel.length) {
    e.preventDefault();
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    nudge(d[0], d[1], e.altKey || (e.ctrlKey && isMac()));
    return;
  }
  if (e.key === 'PageDown' || (e.key === 'ArrowDown' && !doc.sel.length)) { e.preventDefault(); run('slide-next'); return; }
  if (e.key === 'PageUp' || (e.key === 'ArrowUp' && !doc.sel.length)) { e.preventDefault(); run('slide-prev'); return; }
  if (e.key === 'Home' && !doc.sel.length) { e.preventDefault(); run('slide-first'); return; }
  if (e.key === 'End' && !doc.sel.length) { e.preventDefault(); run('slide-last'); return; }
  if (e.key === 'Tab') { e.preventDefault(); stage.selectNext(e.shiftKey ? -1 : 1); return; }
  const one = doc.sel.length === 1 && c ? findShape(c, doc.sel[0]) : null;
  if ((e.key === 'Enter' || e.key === 'F2') && one && stage.takesText(doc, c, one.shape)) { e.preventDefault(); stage.startEdit(one.shape.id, one.shape.kind === 'tbl' ? { cell: doc.cell ? [doc.cell.r0, doc.cell.c0] : [0, 0], all: true } : { all: e.key === 'F2', end: e.key === 'Enter' }); return; }
  if (e.key.length === 1 && !e.altKey) {
    // typing with one shape selected goes into that shape, after what it holds
    if (one && stage.takesText(doc, c, one.shape) && one.shape.kind !== 'tbl') { e.preventDefault(); const s = stage.startEdit(one.shape.id, { end: true }); if (s) s.insertText(e.key); return; }
    if (one && one.shape.kind === 'tbl' && doc.cell) { e.preventDefault(); const s = stage.startEdit(one.shape.id, { cell: [doc.cell.r0, doc.cell.c0], all: true }); if (s) s.insertText(e.key); return; }
    if (!doc.sel.length) { const tool = { v: 'select', h: 'hand', t: 'text' }[e.key.toLowerCase()]; if (tool) { e.preventDefault(); run(`tool-${tool}`); } }
  }
}
function onKeyUp(e) { if (e.key === ' ' && app.space) { app.space = false; $('viewport').style.cursor = ''; $('viewport').dataset.cur = 'x'; } }
function onEscape(e) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || dialogOpen() || showing()) return;
  if ($('menus').childElementCount) return;
  const doc = app.doc;
  if (dragging()) { cancelDrag(); e.preventDefault(); return; }
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && !e.target.closest('#findbar')) { $('viewport').focus(); e.preventDefault(); return; }
  if (editing()) { stage.stopEdit(); $('viewport').focus({ preventScroll: true }); e.preventDefault(); return; }
  if (app.painter) { app.painter = null; refresh(); e.preventDefault(); return; }
  if (app.tool !== 'select') { app.setTool('select'); e.preventDefault(); return; }
  if (doc && doc.crop) { doc.crop = null; stage.drawOverlay(); refresh(); e.preventDefault(); return; }
  if (closeFind()) { e.preventDefault(); return; }
  if (doc && doc.sel.length) {
    // out of a group's member to the group, then to nothing
    const c = containerNow(doc), f = c && findShape(c, doc.sel[0]);
    if (f && f.group && doc.sel.length === 1) { let top = f.group; for (;;) { const up = findShape(c, top.id); if (up && up.group) top = up.group; else break; } stage.select([top.id]); } else stage.select([]);
    e.preventDefault();
  }
}

// ---- dropped files -----------------------------------------------------------------------------------
const DECK_FILE = /\.(pptx|ppsx|potx|pptm|ppsm|potm)$/i;
function initDrop() {
  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  let depth = 0;
  const end = () => { depth = 0; document.body.classList.remove('dropping'); };
  window.addEventListener('dragenter', (e) => { if (hasFiles(e) && !dialogOpen() && !showing()) { depth++; if (!app.doc) document.body.classList.add('dropping'); } });
  window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) end(); });
  window.addEventListener('dragover', (e) => { if (hasFiles(e) && !dialogOpen() && !showing()) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }, true);
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e) || dialogOpen() || showing()) return;
    e.preventDefault(); e.stopPropagation();
    end();
    const files = [...e.dataTransfer.files];
    const decks = files.filter((f) => DECK_FILE.test(f.name));
    const at = app.doc && e.target.closest && e.target.closest('#viewport') ? stage.toSlide(e) : null;
    for (const f of decks) {
      const path = native && native.pathOf ? native.pathOf(f) : null;
      await docs.openBytes({ name: f.name, path: path || null, data: new Uint8Array(await f.arrayBuffer()) });
    }
    if (decks.length) return;
    const pics = [];
    for (const f of files) { const data = new Uint8Array(await f.arrayBuffer()); const k = sniff(data); if (k && canDraw(k.type)) pics.push({ name: f.name, data }); }
    if (pics.length && app.doc && !app.doc.view.sorter) await addPictures(pics, at);
    else if (files.length) toast(pics.length ? 'Open a slide first, then drop the picture on it.' : 'Slides opens PowerPoint files (.pptx, .ppsx, .potx) and takes pictures dropped on a slide.', { error: !pics.length });
  }, true);
}

// ---- the first screen --------------------------------------------------------------------------------
async function drawWelcome() {
  let recent = [];
  try { recent = native && native.recent ? await native.recent() : []; } catch { recent = []; }
  $('recentList').replaceChildren(...(recent.length ? [h('div', { class: 'label' }, 'Opened lately')] : []), ...recent.slice(0, 6).map((r) => h('button', { type: 'button', title: r.path, onclick: () => docs.openRecent(r.path) }, h('b', {}, r.name), h('small', {}, r.folder || r.path || ''))));
}

// ---- the tool column ---------------------------------------------------------------------------------
function initRail() {
  const rail = $('toolbar');
  for (const b of rail.querySelectorAll('.tool')) {
    const name = b.querySelector('span').textContent;
    b.dataset.name = name;
    b.dataset.tip = b.title;
    b.setAttribute('aria-label', b.title && b.title.toLowerCase() !== name.toLowerCase() ? `${name}: ${b.title}` : name);
    b.removeAttribute('title');           // the name shown beside the column replaces the slow system tooltip
  }
  installTips(rail);
  rail.addEventListener('click', (e) => {
    const b = e.target.closest('.tool');
    if (!b || b.id === 'railMore' || !app.doc) return;
    if (b.dataset.tool) run(`tool-${b.dataset.tool}`, b); else run(b.dataset.action, b);
  });
  $('railMore').addEventListener('click', (e) => {
    e.stopPropagation();
    const away = [...rail.querySelectorAll('.tool:not(.more)')].filter((b) => b.hidden);
    const r = $('railMore').getBoundingClientRect();
    showMenu({ x: r.right + 2, y: r.top - 4 }, away.map((b) => ({ label: b.dataset.name, id: b.dataset.tool || b.dataset.action, fn: () => { if (b.dataset.tool) run(`tool-${b.dataset.tool}`, $('railMore')); else run(b.dataset.action, $('railMore')); } })));
  });
  const watch = new ResizeObserver(fitRail);
  watch.observe($('workspace'));
  watch.observe(rail);
}
/** The tools always stand in one column, which never grows wider. When the window is too short for them the
 *  buttons are made smaller, and if that is not enough the last ones move under "More tools". */
function fitRail() {
  const rail = $('toolbar');
  if (!rail.offsetParent) return;
  const tools = [...rail.querySelectorAll('.tool:not(.more)')];
  const more = $('railMore');
  const fits = () => rail.scrollHeight <= rail.clientHeight + 1;
  for (const b of tools) b.hidden = false;
  more.hidden = true;
  rail.classList.remove('tight');
  if (!fits()) {
    rail.classList.add('tight');
    if (!fits()) { more.hidden = false; for (let i = tools.length - 1; i > 0 && !fits(); i--) tools[i].hidden = true; }
  }
  more.classList.toggle('active', !more.hidden && !!rail.querySelector('.tool.active[hidden]'));
}

// ---- keeping the window in step ----------------------------------------------------------------------
const TOOL_HINTS = {
  hand: 'Drag to move around the slide. Escape goes back to selecting.', text: 'Drag out a text box, or click where the text should start.',
  shape: (a) => `Drag on the slide to draw: ${shapeName((a && a.prst) || 'rect')}. Hold Shift for equal sides. A click gives the usual size.`,
  line: 'Drag on the slide to draw the line. Hold Shift for a straight one.', connector: 'Drag from one shape to another. The green dots are where the line attaches.',
};
function drawState() {
  const doc = app.doc;
  const has = !!doc;
  document.body.classList.toggle('nodoc', !has);
  for (const el of document.querySelectorAll('.needs-doc')) { if ('disabled' in el) el.disabled = !has; else el.classList.toggle('off', !has); for (const b of el.querySelectorAll ? el.querySelectorAll('button') : []) b.disabled = !has; }
  $('toolbar').hidden = !has;
  if (!has) { $('statusHint').textContent = 'Make a new presentation or open one to begin'; for (const id of ['statusSel', 'statusSlide', 'statusSize', 'statusZoom']) $(id).textContent = ''; $('props').hidden = true; return; }
  const c = containerNow(doc);
  const master = doc.view.mode === 'master', sorter = doc.view.sorter;
  $('btnUndo').disabled = !doc.history.canUndo(); $('btnRedo').disabled = !doc.history.canRedo();
  $('btnUndo').title = doc.history.canUndo() ? `Undo: ${doc.history.undoLabel()} (${modKey()}Z)` : `Undo (${modKey()}Z)`;
  $('btnRedo').title = doc.history.canRedo() ? `Redo: ${doc.history.redoLabel()} (${modKey()}${isMac() ? 'Shift+Z' : 'Y'})` : `Redo (${modKey()}${isMac() ? 'Shift+Z' : 'Y'})`;
  for (const [id, onNow] of [['btnSorter', sorter], ['btnNotes', app.settings.notes && !master && !sorter], ['btnPanel', app.settings.panel]]) { $(id).classList.toggle('on', !!onNow); $(id).setAttribute('aria-pressed', String(!!onNow)); }
  $('btnLayout').disabled = master || !doc.deck.order.length; $('btnNotes').disabled = master || sorter;
  $('btnNewSlide').title = master ? 'Add a layout to this master' : `Add a slide after this one (${modKey()}M)`;
  for (const id of ['btnPresent', 'btnPresentMore']) $(id).disabled = !can('show-start');
  // zoom
  const zs = $('zoomSelect');
  const z = doc.view.zoom;
  const custom = zs.querySelector('option[value="custom"]');
  if (z === 'fit') { zs.value = 'fit'; custom.hidden = true; } else if ([...zs.options].some((o) => o.value === String(z))) { zs.value = String(z); custom.hidden = true; } else { custom.hidden = false; custom.textContent = `${Math.round(z * 100)}%`; zs.value = 'custom'; }
  for (const el of [zs, ...document.querySelectorAll('#mainbar [data-action^="zoom-"]')]) el.disabled = sorter;
  // tools
  for (const b of $('toolbar').querySelectorAll('.tool')) {
    const onNow = b.dataset.tool ? app.tool === b.dataset.tool : b.dataset.action === 'painter' ? !!app.painter : false;
    b.classList.toggle('active', onNow);
    if (b.dataset.tool) b.setAttribute('aria-pressed', String(onNow));
    b.disabled = sorter && b.dataset.tool !== 'select';
  }
  $('railMore').classList.toggle('active', !$('railMore').hidden && !!$('toolbar').querySelector('.tool.active[hidden]'));
  document.body.classList.toggle('painting', !!app.painter);
  // the bottom line
  const hint = TOOL_HINTS[app.tool];
  const sel = F.selShapes(doc);
  let text = '';
  if (app.painter) text = 'Click the item that should get the copied look. Escape stops.';
  else if (hint) text = typeof hint === 'function' ? hint(app.toolArg) : hint;
  else if (doc.crop) text = 'Drag the black handles to crop. Escape or Done finishes.';
  else if (editing()) text = 'Escape stops typing. Tab moves a list line one level in.';
  else if (master) text = 'Master view: changes here show on every slide that uses this layout.';
  else if (sorter) text = 'Drag slides to another place. Double-click one to open it.';
  else if (sel.length === 1) text = sel[0].kind === 'tbl' ? 'Click a cell to type in it. Drag over cells to pick them.' : stage.takesText(doc, c, sel[0]) ? 'Type to add text. Drag to move, pull a handle to resize.' : 'Drag to move, pull a handle to resize.';
  else if (sel.length > 1) text = 'Drag to move them together. The bar under the slide lines them up.';
  else if (!doc.deck.order.length) text = 'This presentation has no slides. Add one with New slide.';
  else text = 'Click an item to select it, or choose a tool at the left.';
  $('statusHint').textContent = text;
  let st = '';
  if (sel.length === 1 && c) { const s = sel[0]; const b = c.shapes.includes(s) ? boxOf(doc.deck, c, s) : s; st = `${formatLength(b.w || 0, app.settings.units)} × ${formatLength(b.h || 0, app.settings.units)}`; } else if (sel.length > 1) st = `${sel.length} items`;
  $('statusSel').textContent = st;
  $('statusSlide').textContent = master ? 'Master view' : doc.deck.order.length ? `Slide ${slideNumber(doc)} of ${doc.deck.order.length}${doc.selSlides.size > 1 ? ` (${doc.selSlides.size} picked)` : ''}` : 'No slides';
  const size = doc.deck.meta.size;
  $('statusSize').textContent = `${formatLength(size.w, app.settings.units)} × ${formatLength(size.h, app.settings.units)}`;
  $('statusZoom').textContent = sorter ? '' : `${Math.round(stage.view.z * 100)}%`;
}

// ---- start --------------------------------------------------------------------------------------------
async function boot() {
  applyWindowTheme();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applyWindowTheme());
  applyIcons(document);
  let start = { platform: 'web', version: '', files: [], docs: [], recovered: [], windowId: 0 };
  if (native) { try { start = { ...start, ...(await native.ready()) }; } catch (err) { console.error(err); } }
  app.platform = start.platform; app.version = start.version; app.windowId = start.windowId || 0;
  document.documentElement.dataset.platform = isMac() ? 'mac' : app.platform === 'web' ? 'web' : 'win';
  await initFonts();
  onFontsChanged(() => { if (app.doc) stage.redraw(); });

  docs.wireTabs();
  initSlideList();
  initFloatBar();
  initPanel();
  initRail();
  wireGestures();
  wireClipboard();
  wireFind();
  initDrop();

  // buttons that name an action or a menu
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-action], [data-menu]');
    if (!b || b.closest('#toolbar') || b.disabled) return;
    if (b.dataset.menu) { const open = MENUS[b.dataset.menu]; if (open) open(b); return; }
    if (b.dataset.action === 'new-slide' && e.altKey) { run('new-slide-pick', b); return; }
    run(b.dataset.action, b);
  });
  $('btnNewSlide').addEventListener('contextmenu', (e) => { e.preventDefault(); if (app.doc) run('new-slide-pick', $('btnNewSlide')); });
  $('zoomSelect').addEventListener('change', (e) => { if (e.target.value !== 'custom') stage.setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value)); $('viewport').focus({ preventScroll: true }); });
  // the bar stays one row: what a narrow window has no room for moves under "More tools"
  const bar = $('mainbar');
  app.mainRow = keepOneRow(bar, { more: $('mainMore'), keep: 3 });
  $('viewport').addEventListener('contextmenu', (e) => {
    if (!app.doc) return;
    if (native && e.target.closest('#textlayer')) return;      // the desktop app adds spelling suggestions to its own menu
    e.preventDefault();
    showContext(e);
  });

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('keydown', onEscape, true);
  window.addEventListener('blur', () => { app.space = false; });
  on('refresh', drawState);
  on('zoom', () => { const doc = app.doc; if (doc) $('statusZoom').textContent = doc.view.sorter ? '' : `${Math.round(stage.view.z * 100)}%`; });
  on('doc', () => { if (!app.doc) drawWelcome(); app.tool = 'select'; app.painter = null; closeFind(); });
  on('saved', () => drawWelcome());
  // Ctrl+click on a link while editing: go where it leads
  app.followLink = (link) => {
    const doc = app.doc;
    if (!doc || !link) return;
    const order = doc.deck.order;
    if (link.slide) { if (doc.deck.slides[link.slide] && !inMaster()) app.goToSlide(link.slide); }
    else if (link.action) { const act = { nextslide: 'slide-next', previousslide: 'slide-prev', firstslide: 'slide-first', lastslide: 'slide-last' }[link.action]; if (act && order.length) run(act); }
    else openOutside(doc, link);
  };
  window.insysContext = () => { try { return contextItems().filter((it) => it === '-' || it.role || it.action !== 'open-panel'); } catch { return []; } };

  if (native) {
    native.onMenu((name) => {
      // the window is being closed while the show runs: the show ends first
      if (showing()) { if (name === 'close-window') stopShow(); else return; }
      if (dialogOpen() && name !== 'close-window') return;
      if (lastKey.name === name && performance.now() - lastKey.at < 400) return;
      closeMenu();
      if (name === 'layout') run('layout', $('btnLayout')); else if (name === 'theme') run('theme', $('btnTheme')); else run(name);
    });
    native.onOpenFile((file) => docs.openWhenCalm(file));
    if (native.onAdoptDoc) native.onAdoptDoc((d) => docs.adoptWhenCalm(d));
    if (native.onReleaseDocs) native.onReleaseDocs((req) => docs.releaseDocs(req));
    on('doc', () => { if (app.doc && native.setSpellLanguage) native.setSpellLanguage(app.doc.deck.meta.lang || 'en-GB'); });
  } else {
    window.addEventListener('beforeunload', (e) => { if (app.docs.some((d) => docs.isDirty(d))) { e.preventDefault(); e.returnValue = ''; } });
  }
  emit('doc', null);
  await drawWelcome();
  for (const r of start.recovered || []) await docs.openBytes({ ...r, data: new Uint8Array(r.data) }, { recovered: true });
  for (const d of start.docs || []) await docs.adoptDoc(d);
  let opened = null;
  for (const f of start.files || []) { const doc = await docs.openBytes({ ...f, data: new Uint8Array(f.data) }); if (doc && f.show) opened = doc; }
  // a show file opened from the system starts as a show, as it does in PowerPoint
  if (opened) { docs.activate(opened); run('show-start'); }
  loadSystemFonts();
  refresh();
  // for the tests and for anyone looking in the console
  window.insys = { app, run, can, docs, stage, format: F, editing, arrangeMenu };
  document.body.dataset.ready = '1';
}
boot().catch((err) => { console.error(err); document.body.dataset.ready = 'error'; });
