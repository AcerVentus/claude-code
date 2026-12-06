// Command registry, menu bar, toolbar, properties bar and keyboard shortcuts.
import { h, icon, clear } from './dom.js';
import { store, on, setTool, setSelection, undo, redo, canUndo, canRedo, saveSettings, status } from './store.js';
import { app } from './app.js';
import * as platform from './platform.js';
import { modalOpen } from './ui.js';
import { showMenu, closeMenu, menuOpen } from './menu.js';
import * as actions from './actions.js';
import * as dialogs from './dialogs.js';
import {
  selectedObject, updateSelected, deleteSelection, copySelection, pasteObject, hasClipboard, duplicateSelection, nudgeSelection,
  openComment, editText, isEditingText, textEditor, finishTextEditing, labelOf, TYPE_LABELS,
} from './overlay.js';
import { ANNOT_TYPES, FONT_FAMILIES } from '../model.js';
import { openFind, findNext, findPrev } from './search.js';

const mod = platform.isMac ? '⌘' : 'Ctrl+';
const shift = platform.isMac ? '⇧' : 'Shift+';
const hasDoc = () => !!store.doc;
const canEdit = () => actions.editable();
const targetPages = () => (app.targetPages ? app.targetPages() : [app.viewer.current]);
const selectedPages = () => (app.selectedPages ? app.selectedPages() : []);

const toolCmd = (id, label, iconName, key, extra = {}) => [`tool.${id}`, { label, icon: iconName, key, enabled: canEdit, checked: () => store.tool === id, run: () => setTool(store.tool === id && id !== 'select' ? 'select' : id), ...extra }];

async function undoRedo(fn) {
  if (!hasDoc() || app.busy) return;
  finishTextEditing();
  if (store.formsDirty) await actions.flushFormsNow();
  const label = fn();
  if (label) status(`${fn === undo ? 'Undid' : 'Redid'}: ${label}`);
}

async function pickImage() {
  const [f] = await platform.openFiles('image');
  if (f) await actions.addImageFromFile(f);
}

function toggleTheme() {
  const dark = document.documentElement.dataset.theme === 'dark';
  store.settings.theme = dark ? 'light' : 'dark';
  saveSettings();
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => {});
}

export const commands = new Map([
  ['file.new', { label: 'New blank document', icon: 'plus', run: () => actions.newBlankDocument('letter') }],
  ['file.newImages', { label: 'Create PDF from images…', icon: 'image', run: () => dialogs.imagesToPdfDialog() }],
  ['file.combine', { label: 'Combine PDF files…', icon: 'merge', run: () => dialogs.combineDialog() }],
  ['file.open', { label: 'Open…', icon: 'open', key: `${mod}O`, run: () => actions.openWithPicker() }],
  ['file.save', { label: 'Save', icon: 'save', key: `${mod}S`, enabled: () => hasDoc() && (canEdit()), run: () => actions.save() }],
  ['file.saveAs', { label: 'Save as…', key: `${shift}${mod}S`, enabled: hasDoc, run: () => actions.save({ as: true }) }],
  ['file.exportImages', { label: 'Export pages as images…', icon: 'image', enabled: hasDoc, run: () => dialogs.exportImagesDialog(selectedPages()) }],
  ['file.exportText', { label: 'Export text…', icon: 'text', enabled: hasDoc, run: () => actions.exportText() }],
  ['file.print', { label: 'Print…', icon: 'print', key: `${mod}P`, enabled: hasDoc, run: () => actions.printDocument() }],
  ['file.properties', { label: 'Document properties…', icon: 'info', key: `${mod}D`, enabled: hasDoc, run: () => dialogs.propertiesDialog() }],
  ['file.close', { label: 'Close document', icon: 'close', key: platform.isDesktop ? `${mod}W` : '', enabled: hasDoc, run: () => actions.closeDocument() }],

  ['edit.undo', { label: 'Undo', icon: 'undo', key: `${mod}Z`, enabled: () => canEdit() && (canUndo() || store.formsDirty), run: () => undoRedo(undo) }],
  ['edit.redo', { label: 'Redo', icon: 'redo', key: platform.isMac ? '⇧⌘Z' : 'Ctrl+Y', enabled: () => canEdit() && canRedo(), run: () => undoRedo(redo) }],
  ['edit.copy', { label: 'Copy object', icon: 'copy', key: `${mod}C`, enabled: () => !!selectedObject(), run: () => copySelection() }],
  ['edit.paste', { label: 'Paste object', key: `${mod}V`, enabled: () => canEdit() && hasClipboard(), run: () => pasteObject() }],
  ['edit.duplicate', { label: 'Duplicate object', icon: 'duplicate', enabled: () => !!selectedObject(), run: () => duplicateSelection() }],
  ['edit.delete', { label: 'Delete object', icon: 'trash', key: 'Del', enabled: () => !!selectedObject(), run: () => deleteSelection() }],
  ['edit.find', { label: 'Find…', icon: 'search', key: `${mod}F`, enabled: hasDoc, run: () => openFind() }],
  ['edit.findNext', { label: 'Find next', key: `${mod}G`, enabled: hasDoc, run: () => findNext() }],
  ['edit.findPrev', { label: 'Find previous', key: `${shift}${mod}G`, enabled: hasDoc, run: () => findPrev() }],
  ['edit.preferences', { label: 'Preferences…', run: () => dialogs.preferencesDialog() }],

  ['view.zoomIn', { label: 'Zoom in', icon: 'zoomIn', key: `${mod}+`, enabled: hasDoc, run: () => app.viewer.zoomBy(1.2) }],
  ['view.zoomOut', { label: 'Zoom out', icon: 'zoomOut', key: `${mod}−`, enabled: hasDoc, run: () => app.viewer.zoomBy(1 / 1.2) }],
  ['view.actual', { label: 'Actual size', key: `${mod}1`, enabled: hasDoc, run: () => app.viewer.setScale(1) }],
  ['view.fitPage', { label: 'Fit page', icon: 'fit', key: `${mod}0`, enabled: hasDoc, checked: () => app.viewer.fitMode === 'page', run: () => app.viewer.setScale('page') }],
  ['view.fitWidth', { label: 'Fit width', key: `${mod}2`, enabled: hasDoc, checked: () => app.viewer.fitMode === 'width', run: () => app.viewer.setScale('width') }],
  ['view.sidebar', { label: 'Sidebar', icon: 'sidebar', key: 'F4', checked: () => store.settings.sidebarOpen, run: () => { store.settings.sidebarOpen = !store.settings.sidebarOpen; saveSettings(); } }],
  ['view.pages', { label: 'Page thumbnails', icon: 'pages', run: () => { Object.assign(store.settings, { sidebar: 'pages', sidebarOpen: true }); saveSettings(); } }],
  ['view.bookmarks', { label: 'Bookmarks', icon: 'bookmark', run: () => { Object.assign(store.settings, { sidebar: 'bookmarks', sidebarOpen: true }); saveSettings(); } }],
  ['view.comments', { label: 'Comments', icon: 'comment', run: () => { Object.assign(store.settings, { sidebar: 'comments', sidebarOpen: true }); saveSettings(); } }],
  ['view.theme', { label: 'Dark appearance', icon: 'theme', checked: () => document.documentElement.dataset.theme === 'dark', run: toggleTheme }],
  ['view.fullscreen', { label: 'Full screen', key: 'F11', run: toggleFullscreen }],
  ['view.first', { label: 'First page', key: 'Home', enabled: hasDoc, run: () => app.viewer.scrollToPage(0) }],
  ['view.prev', { label: 'Previous page', icon: 'chevronUp', key: '←', enabled: () => hasDoc() && app.viewer.current > 0, run: () => app.viewer.scrollToPage(app.viewer.current - 1) }],
  ['view.next', { label: 'Next page', icon: 'chevronDown', key: '→', enabled: () => hasDoc() && app.viewer.current < app.viewer.pageCount - 1, run: () => app.viewer.scrollToPage(app.viewer.current + 1) }],
  ['view.last', { label: 'Last page', key: 'End', enabled: hasDoc, run: () => app.viewer.scrollToPage(app.viewer.pageCount - 1) }],

  ['page.rotateCw', { label: 'Rotate clockwise', icon: 'rotateRight', key: `${mod}]`, enabled: canEdit, run: () => actions.rotatePages(targetPages(), 90) }],
  ['page.rotateCcw', { label: 'Rotate counter-clockwise', icon: 'rotateLeft', key: `${mod}[`, enabled: canEdit, run: () => actions.rotatePages(targetPages(), -90) }],
  ['page.rotateAll', { label: 'Rotate all pages clockwise', enabled: canEdit, run: () => actions.rotatePages(store.doc.pages.map((_, i) => i), 90) }],
  ['page.insert', { label: 'Insert pages…', icon: 'plus', enabled: canEdit, run: () => dialogs.insertDialog() }],
  ['page.delete', { label: 'Delete pages…', icon: 'trash', enabled: () => canEdit() && store.doc.pages.length > 1, run: () => dialogs.deletePagesDialog(selectedPages()) }],
  ['page.deleteNow', { label: 'Delete', icon: 'trash', enabled: () => canEdit() && store.doc.pages.length > 1, run: () => actions.deletePages(targetPages()) }],
  ['page.duplicate', { label: 'Duplicate', icon: 'duplicate', enabled: canEdit, run: () => actions.duplicatePages(targetPages()) }],
  ['page.extract', { label: 'Extract pages…', icon: 'extract', enabled: hasDoc, run: () => dialogs.extractDialog(selectedPages()) }],
  ['page.split', { label: 'Split document…', icon: 'split', enabled: () => hasDoc() && store.doc.pages.length > 1, run: () => dialogs.splitDialog() }],
  ['page.crop', { label: 'Crop pages…', icon: 'crop', enabled: canEdit, run: () => dialogs.cropDialog(selectedPages()) }],
  ['page.bookmark', { label: 'Bookmark this page…', icon: 'bookmark', enabled: canEdit, run: () => app.addBookmark?.() }],

  toolCmd('select', 'Select', 'select', 'V', { enabled: hasDoc }),
  toolCmd('hand', 'Pan', 'hand', 'H', { enabled: hasDoc }),
  toolCmd('highlight', 'Highlight text', 'highlight', 'U'),
  toolCmd('underline', 'Underline text', 'underline', ''),
  toolCmd('strikeout', 'Strike through text', 'strikeout', 'K'),
  toolCmd('note', 'Sticky note', 'note', 'N'),
  toolCmd('ink', 'Draw', 'draw', 'D'),
  toolCmd('rect', 'Rectangle', 'rect', 'R'),
  toolCmd('ellipse', 'Ellipse', 'ellipse', 'O'),
  toolCmd('line', 'Line', 'line', 'L'),
  toolCmd('arrow', 'Arrow', 'arrow', 'A'),
  toolCmd('text', 'Add text', 'text', 'T'),
  toolCmd('whiteout', 'Whiteout', 'whiteout', 'E'),
  toolCmd('redact', 'Mark for redaction', 'redact', 'X'),
  ['tool.image', { label: 'Add image…', icon: 'image', key: 'I', enabled: canEdit, run: pickImage }],
  ['tool.stamp', { label: 'Add stamp…', icon: 'stamp', enabled: canEdit, run: () => dialogs.stampDialog() }],
  ['tool.applyRedactions', { label: 'Apply redactions…', icon: 'redact', enabled: () => canEdit() && store.doc.pages.some((l) => l.some((o) => o.type === 'redact')), run: () => actions.applyRedactions() }],
  ['tool.watermark', { label: 'Watermark…', enabled: canEdit, run: () => dialogs.watermarkDialog() }],
  ['tool.headerFooter', { label: 'Header, footer and page numbers…', enabled: canEdit, run: () => dialogs.headerFooterDialog() }],
  ['tool.compress', { label: 'Compress…', icon: 'compress', enabled: canEdit, run: () => dialogs.compressDialog() }],
  ['tool.flatten', { label: 'Flatten…', enabled: canEdit, run: () => dialogs.flattenDialog() }],
  ['tool.hidden', { label: 'Remove hidden information…', icon: 'eye', enabled: canEdit, run: () => dialogs.hiddenDataDialog() }],
  ['tool.protect', { label: 'Protect with password…', icon: 'lock', enabled: canEdit, run: () => dialogs.protectDialog() }],

  ['sign.signature', { label: 'Add signature…', icon: 'sign', key: 'S', enabled: canEdit, run: () => dialogs.signatureDialog() }],
  ['sign.digital', { label: 'Sign with digital ID…', icon: 'certificate', enabled: canEdit, run: () => dialogs.digitalSignDialog() }],
  ['sign.verify', { label: 'Show digital signatures…', icon: 'check', enabled: hasDoc, run: () => dialogs.signaturesDialog() }],
  ['sign.createId', { label: 'Create a digital ID…', run: () => dialogs.createDigitalIdDialog() }],

  ['help.shortcuts', { label: 'Keyboard shortcuts', run: () => dialogs.shortcutsDialog(shortcutRows()) }],
  ['help.about', { label: 'About InSys Pdf Reader', icon: 'info', run: () => dialogs.aboutDialog() }],
]);

const MENUS = [
  ['File', ['file.open', 'sep', 'file.new', 'file.newImages', 'file.combine', 'sep', 'file.save', 'file.saveAs', 'sep', 'file.exportImages', 'file.exportText', 'file.print', 'sep', 'file.properties', 'file.close']],
  ['Edit', ['edit.undo', 'edit.redo', 'sep', 'edit.copy', 'edit.paste', 'edit.duplicate', 'edit.delete', 'sep', 'edit.find', 'edit.findNext', 'edit.findPrev', 'sep', 'edit.preferences']],
  ['View', ['view.zoomIn', 'view.zoomOut', 'view.actual', 'view.fitWidth', 'view.fitPage', 'sep', 'view.first', 'view.prev', 'view.next', 'view.last', 'sep', 'view.sidebar', 'view.pages', 'view.bookmarks', 'view.comments', 'sep', 'view.theme', 'view.fullscreen']],
  ['Page', ['page.rotateCw', 'page.rotateCcw', 'page.rotateAll', 'sep', 'page.insert', 'page.duplicate', 'page.delete', 'sep', 'page.extract', 'page.split', 'page.crop', 'sep', 'page.bookmark']],
  ['Tools', ['tool.select', 'tool.hand', 'sep', 'tool.highlight', 'tool.underline', 'tool.strikeout', 'tool.note', 'sep', 'tool.ink', 'tool.rect', 'tool.ellipse', 'tool.line', 'tool.arrow', 'sep', 'tool.text', 'tool.image', 'tool.stamp', 'tool.whiteout', 'sep', 'tool.redact', 'tool.applyRedactions', 'sep', 'tool.watermark', 'tool.headerFooter', 'tool.compress', 'tool.flatten', 'tool.hidden', 'tool.protect']],
  ['Sign', ['sign.signature', 'sep', 'sign.digital', 'sign.verify', 'sign.createId']],
  ['Help', ['help.shortcuts', 'help.about']],
];

function shortcutRows() {
  const rows = [];
  for (const [, c] of commands) if (c.key) rows.push([c.label.replace(/…$/, ''), c.key.replace(/\+(?=.)/g, ' ').replace(/([⌘⇧])/g, '$1 ').trim()]);
  rows.push(['Zoom with the mouse', `${platform.isMac ? '⌘' : 'Ctrl'} Scroll`], ['Move selected object', '← ↑ → ↓'], ['Move selected object faster', `${platform.isMac ? '⇧' : 'Shift'} ← ↑ → ↓`], ['Back to the selection tool', 'Esc'], ['Finish typing text', `${platform.isMac ? '⌘' : 'Ctrl'} Enter`]);
  return rows;
}

export function runCommand(id) {
  const c = commands.get(id);
  if (!c || modalOpen()) return false;
  if (c.enabled && !c.enabled()) return false;
  closeMenu();
  try {
    const r = c.run();
    if (r && typeof r.catch === 'function') r.catch((e) => { console.error(e); status(`${c.label.replace(/…$/, '')} failed: ${e?.message || e}`, 'error', 8000); });
  } catch (e) {
    console.error(e);
    status(`${c.label.replace(/…$/, '')} failed: ${e?.message || e}`, 'error', 8000);
  }
  return true;
}
app.run = runCommand;
app.commandInfo = (id) => commands.get(id);
app.commandEnabled = (id) => { const c = commands.get(id); return !!c && (c.enabled ? !!c.enabled() : true); };

export const menuItems = (ids) => ids.map((id) => {
  if (id === 'sep') return 'sep';
  const c = commands.get(id);
  return { label: c.label, icon: c.icon, key: c.key, disabled: c.enabled ? !c.enabled() : false, checked: c.checked ? c.checked() : false, run: () => runCommand(id) };
});

/* ---------- menu bar ---------- */

function buildMenubar(bar) {
  const buttons = [];
  let openIndex = -1;
  const open = (i, focusFirst = false) => {
    openIndex = i;
    for (const [k, b] of buttons.entries()) b.classList.toggle('ix-open', k === i);
    const handle = showMenu(menuItems(MENUS[i][1]), buttons[i], {
      onClose: () => { if (openIndex === i) { openIndex = -1; buttons[i].classList.remove('ix-open'); } },
      onNavigate: (dir) => open((i + dir + MENUS.length) % MENUS.length, true),
    });
    if (focusFirst) handle.el.querySelector('.ix-menu-item:not(:disabled)')?.focus();
  };
  MENUS.forEach(([label], i) => {
    const b = h('button.ix-menu-btn', { type: 'button', 'aria-haspopup': 'menu' }, label);
    b.addEventListener('click', () => { if (openIndex === i && menuOpen()) closeMenu(); else open(i); });
    b.addEventListener('pointerenter', () => { if (openIndex !== -1 && openIndex !== i && menuOpen()) open(i); });
    b.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); open(i, true); } });
    buttons.push(b);
    bar.append(b);
  });
}

/* ---------- toolbar ---------- */

const refreshers = [];
function tb(id, { label = false } = {}) {
  const c = commands.get(id);
  const title = c.label.replace(/…$/, '') + (c.key ? ` (${c.key})` : '');
  const b = h('button.ix-tb', { type: 'button', title, 'aria-label': c.label.replace(/…$/, ''), dataset: { cmd: id }, onclick: () => runCommand(id) }, icon(c.icon || 'info'), label ? h('span.ix-tb-label', c.label.replace(/…$/, '')) : null);
  refreshers.push(() => {
    b.disabled = c.enabled ? !c.enabled() : false;
    const active = c.checked ? !!c.checked() : false;
    b.classList.toggle('ix-active', active);
    if (c.checked) b.setAttribute('aria-pressed', String(active));
  });
  return b;
}
const sep = () => h('span.ix-sep');

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

function buildToolbar(bar) {
  const pageInput = h('input.ix-input.ix-page-input', { type: 'text', inputMode: 'numeric', 'aria-label': 'Page number', title: 'Go to page' });
  const pageTotal = h('span.ix-page-total');
  const go = () => {
    const n = parseInt(pageInput.value, 10);
    if (hasDoc() && n >= 1 && n <= app.viewer.pageCount) { app.viewer.scrollToPage(n - 1); app.viewerEl.focus({ preventScroll: true }); } else pageInput.value = hasDoc() ? String(app.viewer.current + 1) : '';
  };
  pageInput.addEventListener('change', go);
  pageInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  pageInput.addEventListener('focus', () => pageInput.select());
  const zoom = h('select.ix-select.ix-zoom-select', { 'aria-label': 'Zoom', title: 'Zoom' });
  const fillZoom = () => {
    clear(zoom);
    const v = app.viewer;
    const pct = `${Math.round(v.scale * 100)}%`;
    const curValue = v.fitMode && v.fitMode !== 'auto' ? v.fitMode : `s${v.scale}`;
    zoom.append(h('option', { value: `s${v.scale}`, hidden: true }, pct));
    zoom.append(h('option', { value: 'width' }, 'Fit width'), h('option', { value: 'page' }, 'Fit page'));
    for (const z of ZOOMS) zoom.append(h('option', { value: `s${z}x` }, `${z * 100}%`));
    zoom.value = curValue;
    if (zoom.selectedIndex < 0) zoom.selectedIndex = 0;
    zoom.options[zoom.selectedIndex].textContent = v.fitMode === 'width' ? `Fit width (${pct})` : v.fitMode === 'page' ? `Fit page (${pct})` : pct;
  };
  zoom.addEventListener('change', () => {
    const val = zoom.value;
    if (val === 'width' || val === 'page') app.viewer.setScale(val); else app.viewer.setScale(parseFloat(val.slice(1)));
    app.viewerEl.focus({ preventScroll: true });
  });
  // Less essential buttons step aside on narrow windows (they stay available in the menus).
  const low = (level, el) => { el.classList.add(`ix-low${level}`); return el; };
  bar.append(
    tb('view.sidebar'), sep(), tb('file.open'), tb('file.save'), low(3, tb('file.print')), sep(), tb('edit.undo'), tb('edit.redo'), sep(),
    low(3, tb('view.prev')), pageInput, pageTotal, low(3, tb('view.next')), sep(), tb('view.zoomOut'), zoom, tb('view.zoomIn'), sep(),
    tb('tool.select'), tb('tool.hand'), sep(),
    tb('tool.highlight'), low(2, tb('tool.underline')), low(2, tb('tool.strikeout')), tb('tool.note'), sep(),
    tb('tool.ink'), tb('tool.rect'), low(2, tb('tool.ellipse')), low(2, tb('tool.line')), tb('tool.arrow'), sep(),
    tb('tool.text'), tb('tool.image'), tb('sign.signature'), low(3, tb('tool.stamp')), sep(),
    low(3, tb('tool.whiteout')), tb('tool.redact'), low(1, sep()), low(1, tb('page.rotateCcw')), low(1, tb('page.rotateCw')), h('span.ix-grow'), tb('edit.find'),
  );
  refreshers.push(() => {
    const has = hasDoc() && app.viewer.pageCount > 0;
    pageInput.disabled = !has; zoom.disabled = !has;
    if (document.activeElement !== pageInput) pageInput.value = has ? String(app.viewer.current + 1) : '';
    pageTotal.textContent = has ? `/ ${app.viewer.pageCount}` : '';
    if (has) fillZoom(); else clear(zoom);
  });
}

let refreshQueued = false;
export function refreshUi() {
  if (refreshQueued) return;
  refreshQueued = true;
  queueMicrotask(() => { refreshQueued = false; for (const fn of refreshers) fn(); });
}

/* ---------- properties bar ---------- */

const SWATCHES = ['#ffe14d', '#8ee07a', '#7fc8ff', '#ff9ecb', '#ffb347', '#e02020', '#1d4ed8', '#1b7f3b', '#111111', '#ffffff'];
const PROPS = {
  highlight: ['color', 'opacity'], underline: ['color', 'opacity'], strikeout: ['color', 'opacity'], note: ['color'],
  ink: ['color', 'width', 'opacity'], rect: ['color', 'fill', 'width', 'opacity'], ellipse: ['color', 'fill', 'width', 'opacity'],
  line: ['color', 'width', 'opacity'], arrow: ['color', 'width', 'opacity'], text: ['font', 'size', 'bold', 'italic', 'color'],
  whiteout: ['color'], image: ['opacity'], redact: [],
};
const TOOL_HINTS = {
  highlight: 'Drag across text to highlight it.', underline: 'Drag across text to underline it.', strikeout: 'Drag across text to strike it through.',
  note: 'Click where the note should go.', ink: 'Draw freely. Consecutive strokes form one drawing.', text: 'Click where the text should start.',
  whiteout: 'Drag to cover content. This hides it; use Redact to remove it for good.', redact: 'Drag over content to mark it, then apply the redactions.',
  rect: 'Drag to draw. Hold Shift for a square.', ellipse: 'Drag to draw. Hold Shift for a circle.', line: 'Drag to draw. Hold Shift for straight angles.', arrow: 'Drag from tail to head.',
  hand: 'Drag to move around the document.', sigbox: 'Drag a rectangle where the signature should appear.',
};

function buildPropbar(bar) {
  const render = () => {
    clear(bar);
    const editor = textEditor();
    const obj = editor ? editor.draft : selectedObject();
    const type = obj ? obj.type : store.tool;
    const fields = PROPS[type];
    // The bar keeps its place whenever a document is open, so that picking a
    // tool or an object never shifts the page under the pointer.
    bar.hidden = !store.doc;
    if (!store.doc) return;
    if (!obj && (store.tool === 'select' || (!fields && !TOOL_HINTS[type]))) {
      bar.append(h('span.ix-hint', store.doc.readOnly ? 'This document is open for viewing only.'
        : 'Select text to mark it up, or click an object to change it. Fill in form fields by clicking them.'));
      return;
    }
    const defaults = store.settings.styles[type];
    const value = (k) => (obj ? obj[k] : defaults?.[k]);
    const set = (patch, label) => {
      if (defaults) { for (const [k, v] of Object.entries(patch)) defaults[k] = v ?? null; saveSettings(); }
      if (editor) { editor.restyle(patch); editor.focus(); } else if (obj) updateSelected(patch, label);
      render();
    };
    bar.append(h('span.ix-prop-title', obj ? labelOf(obj) : `${TYPE_LABELS[type] || commands.get(`tool.${type}`)?.label || ''}`));
    const swatches = (key, current, { none = false } = {}) => {
      const wrap = h('span.ix-swatches');
      if (none) wrap.append(h('button.ix-swatch.ix-none', { type: 'button', title: 'No fill', class: current ? '' : 'ix-active', onclick: () => set({ [key]: null }, 'Change fill') }));
      for (const c of SWATCHES) wrap.append(h('button.ix-swatch', { type: 'button', title: c, style: { background: c }, class: String(current).toLowerCase() === c ? 'ix-active' : '', onclick: () => set({ [key]: c }, key === 'fill' ? 'Change fill' : 'Change colour') }));
      const custom = h('input.ix-color', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(current || '') ? current : '#000000', title: 'Custom colour' });
      custom.addEventListener('change', () => set({ [key]: custom.value }, key === 'fill' ? 'Change fill' : 'Change colour'));
      wrap.append(custom);
      return wrap;
    };
    for (const f of fields || []) {
      if (f === 'color') bar.append(h('label', type === 'text' ? 'Colour' : RECTISH.has(type) ? 'Outline' : 'Colour', swatches('color', value('color'))));
      else if (f === 'fill') bar.append(h('label', 'Fill', swatches('fill', value('fill') || null, { none: true })));
      else if (f === 'width') {
        const input = h('input.ix-input.ix-num', { type: 'number', min: 0.5, max: 40, step: 0.5, value: String(value('width') ?? 2), 'aria-label': 'Line width' });
        input.addEventListener('change', () => { const v = Math.min(40, Math.max(0.5, parseFloat(input.value) || 2)); set({ width: v }, 'Change line width'); });
        bar.append(h('label', 'Width', input));
      } else if (f === 'opacity') {
        const input = h('input.ix-range', { type: 'range', min: 10, max: 100, step: 5, value: String(Math.round((value('opacity') ?? 1) * 100)), 'aria-label': 'Opacity' });
        input.addEventListener('change', () => set({ opacity: Math.min(1, Math.max(0.1, parseInt(input.value, 10) / 100)) }, 'Change opacity'));
        bar.append(h('label', 'Opacity', input));
      } else if (f === 'font') {
        const sel = h('select.ix-select', { 'aria-label': 'Font' }, Object.entries(FONT_FAMILIES).map(([k, v]) => h('option', { value: k, selected: value('font') === k }, v.label)));
        sel.addEventListener('change', () => set({ font: sel.value }, 'Change font'));
        bar.append(sel);
      } else if (f === 'size') {
        const input = h('input.ix-input.ix-num', { type: 'number', min: 4, max: 200, step: 1, value: String(value('size') ?? 14), 'aria-label': 'Font size' });
        input.addEventListener('change', () => { const v = Math.min(200, Math.max(4, parseFloat(input.value) || 14)); set({ size: v }, 'Change font size'); });
        bar.append(h('label', 'Size', input));
      } else if (f === 'bold' || f === 'italic') {
        const on_ = !!value(f);
        bar.append(h(`button.ix-tb${on_ ? '.ix-active' : ''}`, { type: 'button', title: f === 'bold' ? 'Bold' : 'Italic', 'aria-pressed': String(on_), style: { fontWeight: f === 'bold' ? '700' : '400', fontStyle: f === 'italic' ? 'italic' : 'normal', fontFamily: 'serif', fontSize: '15px' }, onclick: () => set({ [f]: !on_ }, f === 'bold' ? 'Toggle bold' : 'Toggle italic') }, f === 'bold' ? 'B' : 'I'));
      }
    }
    if (obj && !editor) {
      const sel = store.selection;
      bar.append(h('span.ix-grow'));
      if (obj.type === 'text') bar.append(h('button.ix-btn', { type: 'button', onclick: () => editText(app.viewer.views[sel.page], obj) }, 'Edit text'));
      if (ANNOT_TYPES.has(obj.type)) bar.append(h('button.ix-btn', { type: 'button', onclick: () => openComment(sel.page, sel.id) }, icon('comment', 15), obj.comment ? 'Edit comment' : 'Add comment'));
      bar.append(h('button.ix-btn', { type: 'button', title: 'Duplicate', onclick: () => duplicateSelection() }, icon('duplicate', 15)),
        h('button.ix-btn.ix-danger', { type: 'button', title: 'Delete (Del)', onclick: () => deleteSelection() }, icon('trash', 15)));
    } else if (!obj) {
      if (TOOL_HINTS[type]) bar.append(h('span.ix-hint', TOOL_HINTS[type]));
      if (type === 'redact') bar.append(h('span.ix-grow'), h('button.ix-btn.ix-primary', { type: 'button', disabled: !commands.get('tool.applyRedactions').enabled(), onclick: () => runCommand('tool.applyRedactions') }, 'Apply redactions…'));
    }
  };
  for (const ev of ['tool', 'selection', 'objects', 'doc', 'editing', 'bytes']) on(ev, render);
  render();
}
const RECTISH = new Set(['rect', 'ellipse']);

/* ---------- keyboard ---------- */

const TOOL_KEYS = { v: 'tool.select', h: 'tool.hand', u: 'tool.highlight', k: 'tool.strikeout', n: 'tool.note', d: 'tool.ink', r: 'tool.rect', o: 'tool.ellipse', l: 'tool.line', a: 'tool.arrow', t: 'tool.text', e: 'tool.whiteout', x: 'tool.redact', i: 'tool.image', s: 'sign.signature' };

function onKeyDown(e) {
  if (modalOpen() || e.defaultPrevented) return;
  const t = e.target instanceof Element ? e.target : null;
  const typing = !!t && (t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null);
  const m = platform.isMac ? e.metaKey : e.ctrlKey;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const run = (id) => { if (runCommand(id) || commands.get(id)) e.preventDefault(); };
  if (m && !e.altKey) {
    if (key === 's') return run(e.shiftKey ? 'file.saveAs' : 'file.save');
    if (key === 'o') return run('file.open');
    if (key === 'p') return run('file.print');
    if (key === 'f') return run('edit.find');
    if (key === 'g') return run(e.shiftKey ? 'edit.findPrev' : 'edit.findNext');
    if (key === 'w' && platform.isDesktop) {
      // Closes the document first; with nothing open it closes the window.
      if (hasDoc()) return run('file.close');
      e.preventDefault();
      platform.shell.closeNow();
      return undefined;
    }
    if (typing) return undefined;
    if (key === 'z') return run(e.shiftKey ? 'edit.redo' : 'edit.undo');
    if (key === 'y') return run('edit.redo');
    if (key === 'd') return run('file.properties');
    if (key === '=' || key === '+') return run('view.zoomIn');
    if (key === '-') return run('view.zoomOut');
    if (key === '0') return run('view.fitPage');
    if (key === '1') return run('view.actual');
    if (key === '2') return run('view.fitWidth');
    if (key === ']') return run('page.rotateCw');
    if (key === '[') return run('page.rotateCcw');
    const textSelected = !window.getSelection()?.isCollapsed;
    if (key === 'c' && selectedObject() && !textSelected) return run('edit.copy');
    if (key === 'v' && hasClipboard() && canEdit()) return run('edit.paste');
    return undefined;
  }
  if (key === 'F3') return run(e.shiftKey ? 'edit.findPrev' : 'edit.findNext');
  if (key === 'F4') return run('view.sidebar');
  if (typing || e.altKey || e.ctrlKey || e.metaKey) return undefined;
  if (key === 'Escape') {
    if (menuOpen()) { closeMenu(); return undefined; }
    if (store.tool !== 'select') { setTool('select'); e.preventDefault(); } else if (store.selection) { setSelection(null); e.preventDefault(); }
    return undefined;
  }
  if (!hasDoc()) return undefined;
  if ((key === 'Delete' || key === 'Backspace') && selectedObject()) return run('edit.delete');
  if (key.startsWith('Arrow') && selectedObject()) {
    const step = e.shiftKey ? 10 : 1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[key];
    if (nudgeSelection(d[0], d[1])) e.preventDefault();
    return undefined;
  }
  if (t && t.closest('.ix-sidebar, .ix-toolbar, .ix-propbar, .ix-menubar, .ix-findbar')) return undefined;
  if (key === 'ArrowLeft' && !e.shiftKey) return run('view.prev');
  if (key === 'ArrowRight' && !e.shiftKey) return run('view.next');
  if (key === 'Home') return run('view.first');
  if (key === 'End') return run('view.last');
  if (e.key.length === 1 && !e.shiftKey && TOOL_KEYS[key] && !isEditingText()) return run(TOOL_KEYS[key]);
  return undefined;
}

export function initCommands({ menubar, toolbar, propbar }) {
  buildMenubar(menubar);
  buildToolbar(toolbar);
  buildPropbar(propbar);
  window.addEventListener('keydown', onKeyDown);
  for (const ev of ['doc', 'tool', 'selection', 'history', 'dirty', 'settings', 'viewer', 'objects', 'view']) on(ev, refreshUi);
  refreshUi();
}

