// Starts the window: loads the fonts, draws the tools, and wires the keyboard, the mouse,
// dropped files and the desktop app's menu bar to the actions.
import { app, on, refresh, target, mainEd, run, isMac, modKey } from './state.js';
import { act } from './actions.js';
import * as C from './editor/commands.js';
import * as docs from './docs.js';
import * as D from './dialogs.js';
import { initRibbon, fileMenu } from './ribbon.js';
import { keepOneRow } from '../vendor/suite/overflow.js';
import { initPanels, closeFind } from './panels.js';
import { initFonts, loadSystemFonts } from './fonts.js';
import { h, toast, showMenu, closeMenu, isBusy } from './ui.js';
import { applyIcons } from './icons.js';
import { TEMPLATES } from './templates.js';
import { changeNear, resolveChanges } from './editor/track.js';
import { native } from './platform.js';

const $ = (id) => document.getElementById(id);
const dialogOpen = () => $('dialogs').childElementCount > 0;

// ---- keyboard ---------------------------------------------------------------------------------
// Keys that mean the same wherever the typing cursor is. Keys for the text itself (bold,
// lists, Enter and so on) belong to the editor.
const KEYS = {
  'mod+n': 'new', 'mod+o': 'open', 'mod+s': 'save', 'mod+shift+s': 'save-as', 'mod+p': 'print', 'mod+w': 'close-doc',
  'mod+f': 'find', 'mod+h': 'replace', 'mod+g': 'goto', 'mod+k': 'link', 'mod+d': 'font',
  'mod+shift+e': 'track', 'mod+alt+m': 'comment', 'mod+alt+f': 'footnote', 'mod+alt+d': 'endnote',
  'mod+alt+=': 'zoom-in', 'mod+alt+-': 'zoom-out', 'mod+0': 'zoom-100',
  'mod+shift+g': 'word-count', f7: 'spelling', 'mod+/': 'shortcuts', f5: 'goto', f11: 'focus',
};
if (isMac()) { delete KEYS['mod+h']; KEYS['mod+shift+h'] = 'replace'; delete KEYS.f11; KEYS['mod+shift+f'] = 'focus'; }
const CODES = { Equal: '=', Minus: '-', Slash: '/', Backslash: '\\' };
let lastKey = { name: '', at: 0 };   // the desktop menu shows the same keys: one press must not act twice
function keyName(e) {
  const mod = isMac() ? e.metaKey : e.ctrlKey;
  if (isMac() ? e.ctrlKey : e.metaKey) return '';
  let k = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  // with Alt or Shift held the letter changes on some keyboards: go by the key itself
  if ((e.altKey || e.shiftKey) && /^(Key|Digit)/.test(e.code)) k = e.code.replace(/^(Key|Digit)/, '').toLowerCase();
  else if (e.altKey && CODES[e.code]) k = CODES[e.code];
  return `${mod ? 'mod+' : ''}${e.altKey ? 'alt+' : ''}${e.shiftKey ? 'shift+' : ''}${k}`;
}
function onKey(e) {
  if (e.defaultPrevented || e.isComposing) return;
  const name = keyName(e);
  if (dialogOpen() || isBusy()) {
    // the window behind a dialog does not take keys, apart from the browser's own
    if (KEYS[name] && name.startsWith('mod+')) e.preventDefault();
    return;
  }
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
  if (name === 'mod+z' || name === 'mod+y' || name === 'mod+shift+z') {
    // inside the document the editor has already dealt with it
    if (typing || e.target.closest('.ProseMirror')) return;
    e.preventDefault();
    act(name === 'mod+z' ? 'undo' : 'redo');
    return;
  }
  const action = KEYS[name];
  if (!action) return;
  if (typing && !name.startsWith('mod+') && !/^f\d+$/.test(name)) return;
  e.preventDefault();
  closeMenu();
  lastKey = { name: action, at: performance.now() };
  act(action);
}
function onEscape(e) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || dialogOpen()) return;
  if ($('menus').childElementCount) return;
  if (app.session && !app.session.closed) { app.session.close(); e.preventDefault(); return; }
  if (app.painterArmed) { app.painterArmed = false; refresh(); e.preventDefault(); return; }
  if (!$('findbar').hidden) { closeFind(); e.preventDefault(); return; }
  if (app.doc && app.doc.view.focus) { act('focus'); e.preventDefault(); }
}

// ---- right-click ----------------------------------------------------------------------------------
/** What a right-click offers at the place the cursor is. The desktop app turns this list into its own menu. */
function contextItems() {
  const ed = target();
  if (!ed) return [];
  const st = ed.state;
  const fmt = C.formatAt(st);
  const items = [{ label: 'Cut', role: 'cut', disabled: st.selection.empty }, { label: 'Copy', role: 'copy', disabled: st.selection.empty }, { label: 'Paste', role: 'paste' }, { label: 'Paste as plain text', role: 'pasteAndMatchStyle' }, '-'];
  const ch = !ed.mini && changeNear(st, 0);
  if (ch) items.push({ label: 'Accept this change', action: 'accept' }, { label: 'Reject this change', action: 'reject' }, '-');
  if (fmt.link) items.push({ label: 'Open the link', action: 'open-link' }, { label: 'Change the link…', action: 'link' }, { label: 'Remove the link', action: 'unlink' });
  else items.push({ label: 'Link…', action: 'link' });
  if (!ed.mini) items.push({ label: 'New comment', action: 'comment' });
  items.push('-', { label: 'Font…', action: 'font' }, { label: 'Paragraph…', action: 'paragraph' });
  if (fmt.list === 'number') items.push({ label: 'Start numbering again here', action: 'restart-list' });
  if (fmt.image) items.push('-', { label: 'Picture…', action: 'picture-props' }, { label: 'Add a caption…', action: 'caption' });
  if (fmt.table) {
    items.push('-', { label: 'Add a row above', action: 'row-above' }, { label: 'Add a row below', action: 'row-below' }, { label: 'Add a column to the left', action: 'col-left' }, { label: 'Add a column to the right', action: 'col-right' },
      { label: 'Delete this row', action: 'delete-row' }, { label: 'Delete this column', action: 'delete-col' }, { label: 'Join the selected cells', action: 'merge-cells' }, { label: 'Split the cell', action: 'split-cell' }, { label: 'Table…', action: 'table-props' });
  }
  if (C.ancestor(st, st.schema.nodes.toc)) items.push('-', { label: 'Update the contents list', action: 'toc-update' }, { label: 'Contents options…', action: 'toc-options' });
  return items;
}
const EXTRA = {
  'open-link': () => { const ed = target(); const f = ed && C.formatAt(ed.state); if (f && f.link && ed.hooks.openLink) ed.hooks.openLink(f.link.href); },
  unlink: () => run(C.setLink(null)),
};
function doAction(name) {
  if (EXTRA[name]) EXTRA[name](); else act(name);
}
async function pastePlain() {
  try { const text = await navigator.clipboard.readText(); if (text) run(C.insertText(text)); } catch { toast(`Press ${modKey()}V to paste.`); }
}
function onContextMenu({ ed, e }) {
  if (native) return;                       // the desktop app shows its own menu, with spelling suggestions
  e.preventDefault();
  void ed;
  const at = h('span', { style: { position: 'fixed', left: `${e.clientX}px`, top: `${e.clientY}px`, width: '1px', height: '1px' } });
  document.body.append(at);
  showMenu(at, contextItems().map((it) => (it === '-' ? '-' : {
    label: it.label, disabled: it.disabled,
    fn: () => { if (it.role === 'cut' || it.role === 'copy') document.execCommand(it.role); else if (it.role) pastePlain(); else doAction(it.action); },
  })));
  setTimeout(() => at.remove(), 0);
}

// ---- the format painter -----------------------------------------------------------------------------
function onMouseUp(e) {
  if (!app.painterArmed || !app.painter) return;
  const ed = target();
  if (!ed || !e.target.closest || !e.target.closest('.ProseMirror')) return;
  // after the editor has read the new selection
  setTimeout(() => {
    if (!app.painterArmed) return;
    app.painterArmed = false;
    ed.exec(C.pasteFormat(app.painter));
    refresh();
  }, 0);
}

// ---- dropped files -------------------------------------------------------------------------------------
const DOC_FILE = /\.(docx|dotx|docm|md|markdown|txt|html?)$/i;
function initDrop() {
  const wants = (e) => e.dataTransfer && [...e.dataTransfer.items || []].some((i) => i.kind === 'file') && ![...e.dataTransfer.items].every((i) => /^image\//.test(i.type));
  window.addEventListener('dragover', (e) => { if (wants(e) && !dialogOpen()) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; } }, true);
  window.addEventListener('drop', async (e) => {
    if (!wants(e) || dialogOpen()) return;
    const files = [...e.dataTransfer.files].filter((f) => DOC_FILE.test(f.name));
    if (!files.length) return;
    e.preventDefault(); e.stopPropagation();
    for (const f of files) {
      const path = native && native.pathOf ? native.pathOf(f) : null;
      await docs.openFile({ name: f.name, path: path || null, data: new Uint8Array(await f.arrayBuffer()) });
    }
  }, true);
}

// ---- the first screen ------------------------------------------------------------------------------------
async function drawWelcome() {
  $('wTemplates').replaceChildren(...TEMPLATES.filter((t) => t.id !== 'blank').map((t) => h('button', { type: 'button', class: 'tplcard', dataset: { template: t.id }, onclick: () => docs.newDoc(t.id) },
    h('span', { class: `tplthumb tpl-${t.id}` }, h('i'), h('i'), h('i'), h('i')), h('b', {}, t.name), h('small', {}, t.about))));
  let recent = [];
  try { recent = native && native.recent ? await native.recent() : []; } catch { recent = []; }
  $('wRecentBox').hidden = !recent.length;
  $('wRecent').replaceChildren(...recent.slice(0, 8).map((r) => h('button', { type: 'button', class: 'recentitem', title: r.path, onclick: async () => {
    const file = await native.openPath(r.path);
    if (file) docs.openFile({ ...file, data: new Uint8Array(file.data) }); else { toast('That file is no longer there.'); drawWelcome(); }
  } }, h('b', {}, r.name), h('small', {}, r.folder || ''))));
}

// ---- start ---------------------------------------------------------------------------------------------------
async function boot() {
  D.applyWindowTheme();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => D.applyWindowTheme());
  applyIcons(document);
  let start = { platform: 'web', version: '', files: [], recovered: [] };
  if (native) { try { start = { ...start, ...(await native.ready()) }; } catch (err) { console.error(err); } }
  app.platform = start.platform;
  app.version = start.version;
  document.documentElement.dataset.platform = isMac() ? 'mac' : app.platform === 'web' ? 'web' : 'win';
  await initFonts();
  initRibbon();
  initPanels();
  initDrop();

  // the bar stays one row: the tabs keep their place, and the buttons at the right go under "More" when a
  // narrow window has no room for them (the tabs for a table, a picture and headers come and go)
  const bar = $('mainbar');
  app.mainRow = keepOneRow(bar, { more: $('mainMore'), keep: [...bar.children].indexOf(bar.querySelector('.grow')) + 1, watch: [$('rtabs')] });
  $('btnFile').onclick = (e) => fileMenu(e.currentTarget);
  $('btnUndo').onclick = () => act('undo');
  $('btnRedo').onclick = () => act('redo');
  $('btnSave').onclick = () => act('save');
  $('btnFind').onclick = () => act('find');
  $('btnReplace').onclick = () => act('replace');
  $('btnFind').title = `Find (${modKey()}F)`;
  $('btnPrint').onclick = () => act('print');
  $('btnPdf').onclick = () => act('export-pdf');
  $('tabNew').onclick = () => act('new');
  $('wNew').onclick = () => act('new');
  $('wOpen').onclick = () => act('open');
  $('focusExit').onclick = () => act('focus');
  $('btnUndo').title = `Undo (${modKey()}Z)`; $('btnRedo').title = `Redo (${modKey()}${isMac() ? 'Shift+Z' : 'Y'})`; $('btnSave').title = `Save (${modKey()}S)`;
  $('btnPrint').title = `Print (${modKey()}P)`;

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keydown', onEscape, true);
  window.addEventListener('mouseup', onMouseUp, true);
  on('action', (name) => doAction(name));
  on('contextmenu', onContextMenu);
  on('doc', () => { const none = !app.doc; for (const id of ['btnPrint', 'btnPdf', 'btnSave', 'btnFind', 'btnReplace']) $(id).disabled = none; $('focusExit').hidden = !(app.doc && app.doc.view.focus); if (none) drawWelcome(); });
  on('refresh', () => { $('focusExit').hidden = !(app.doc && app.doc.view.focus); document.body.classList.toggle('painting', !!app.painterArmed); });
  // the desktop app asks what to put in its right-click menu
  window.insysContext = () => { try { return contextItems(); } catch { return []; } };

  if (native) {
    native.onMenu((name) => {
      if (dialogOpen() && name !== 'close-window') return;
      if (lastKey.name === name && performance.now() - lastKey.at < 400) return;
      closeMenu();
      doAction(name);
    });
    on('doc', () => { if (app.doc && native.setSpellLanguage) native.setSpellLanguage(app.doc.ed.doc.attrs.settings.lang || 'en-US'); });
    native.onOpenFile((file) => docs.openFile({ ...file, data: new Uint8Array(file.data) }));
  } else {
    window.addEventListener('beforeunload', (e) => { if (app.docs.some((d) => d.dirty)) { e.preventDefault(); e.returnValue = ''; } });
  }
  docs.drawTabs();
  docs.syncWindow();
  for (const id of ['btnPrint', 'btnPdf', 'btnSave', 'btnFind', 'btnReplace']) $(id).disabled = true;
  await drawWelcome();
  if (start.recovered && start.recovered.length) await docs.openRecovered(start.recovered);
  for (const f of start.files || []) await docs.openFile({ ...f, data: new Uint8Array(f.data) });
  // the computer's own fonts are listed in the background; nothing waits for them
  loadSystemFonts();
  refresh();
  // for the tests and for anyone looking in the console
  window.insys = { app, act, docs, commands: C, target, mainEd, resolveChanges };
  document.body.dataset.ready = '1';
}
boot().catch((err) => { console.error(err); document.body.dataset.ready = 'error'; });
