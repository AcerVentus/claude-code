// InSys Pdf Reader: application bootstrap.
import './styles.css';
import { h, icon } from './app/dom.js';
import { store, on, emit, isDirty, status } from './app/store.js';
import { app } from './app/app.js';
import { Viewer } from './app/viewer.js';
import { LinkService } from './app/pdfjs.js';
import { initOverlay, renderPage, finishTextEditing } from './app/overlay.js';
import { initTools } from './app/tools.js';
import { initCommands, runCommand } from './app/commands.js';
import { initSidebar } from './app/sidebar.js';
import { initSearch, onTextLayerReady } from './app/search.js';
import * as actions from './app/actions.js';
import * as platform from './app/platform.js';
import { warmFonts } from './pdf/bake.js';
import { toast, modalOpen, confirmDialog, alertDialog } from './app/ui.js';
import { signaturesDialog } from './app/dialogs.js';

const APP_NAME = 'InSys Pdf Reader';

function applyTheme() {
  const pref = store.settings.theme;
  const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

function build() {
  const root = document.getElementById('app');
  const menubar = h('div.ix-menubar', { role: 'menubar' }, h('span.ix-brand', h('img', { src: './icon.svg', alt: '' }), APP_NAME));
  const title = h('span.ix-doc-title');
  const toolbar = h('div.ix-toolbar', { role: 'toolbar', 'aria-label': 'Main toolbar' });
  const propbar = h('div.ix-propbar', { hidden: true, role: 'toolbar', 'aria-label': 'Properties' });
  const banner = h('div', { 'aria-live': 'polite' });
  const sidebar = h('aside.ix-sidebar', { 'aria-label': 'Sidebar' });
  const viewerEl = h('div.ix-viewer', { tabIndex: 0, 'aria-label': 'Document' });
  const welcome = h('div.ix-welcome',
    h('div.ix-welcome-card',
      h('img', { src: './icon.svg', alt: '' }),
      h('h1', APP_NAME),
      h('p', 'Open a PDF to read, comment, sign, organise, protect or compress it. Your documents stay on this computer.'),
      h('div.ix-welcome-actions',
        h('button.ix-btn.ix-primary', { type: 'button', onclick: () => runCommand('file.open') }, icon('open', 16), 'Open PDF…'),
        h('button.ix-btn', { type: 'button', onclick: () => runCommand('file.combine') }, icon('merge', 16), 'Combine PDFs…'),
        h('button.ix-btn', { type: 'button', onclick: () => runCommand('file.newImages') }, icon('image', 16), 'PDF from images…')),
      h('p.ix-hint', { style: { marginBottom: 0 } }, 'You can also drop a PDF anywhere in this window.')));
  const main = h('main.ix-main', viewerEl, welcome);
  const statusMsg = h('span.ix-status-msg', { role: 'status' });
  const statusInfo = h('span');
  const statusbar = h('div.ix-statusbar', statusMsg, statusInfo);
  menubar.append(title);
  root.append(menubar, toolbar, propbar, banner, h('div.ix-body', sidebar, main), statusbar);
  return { menubar, title, toolbar, propbar, banner, sidebar, viewerEl, welcome, main, statusMsg, statusInfo };
}

function initStatus(ui) {
  let timer = 0;
  on('status', ({ message, kind, timeout }) => {
    clearTimeout(timer);
    ui.statusMsg.textContent = message || '';
    ui.statusMsg.dataset.kind = kind || 'info';
    if (message && (kind === 'error' || kind === 'ok')) toast(message, kind, kind === 'error' ? 9000 : 4500);
    if (message && timeout) timer = setTimeout(() => { ui.statusMsg.textContent = ''; }, timeout);
  });
  const info = () => {
    const v = app.viewer;
    const view = store.doc ? v.views[v.current] : null;
    if (!view) { ui.statusInfo.textContent = ''; return; }
    const mm = (pt) => Math.round((pt / 72) * 25.4);
    const parts = [`${mm(view.width1)} × ${mm(view.height1)} mm`, `${Math.round(v.scale * 100)}%`];
    if (store.doc.readOnly) parts.unshift('View only');
    else if (isDirty()) parts.unshift('Unsaved changes');
    ui.statusInfo.textContent = parts.join('   ·   ');
  };
  for (const ev of ['view', 'viewer', 'dirty', 'doc']) on(ev, info);
}

function initTitle(ui) {
  const sync = () => {
    const d = store.doc;
    const dirty = isDirty();
    ui.title.textContent = d ? `${d.name}${dirty ? ' — edited' : ''}` : '';
    ui.welcome.hidden = !!d;
    platform.shell.setState({ title: d ? `${dirty ? '• ' : ''}${d.name} — ${APP_NAME}` : APP_NAME, dirty, hasDocument: !!d });
  };
  for (const ev of ['doc', 'dirty', 'title']) on(ev, sync);
  sync();
}

function initBanner(ui) {
  let dismissed = new WeakSet();
  const render = () => {
    ui.banner.replaceChildren();
    const d = store.doc;
    if (!d || dismissed.has(d)) return;
    const rows = [];
    for (const n of d.notices || []) rows.push({ text: n.text });
    const sigs = app.signatures || [];
    if (sigs.length) {
      const bad = sigs.filter((x) => x.status === 'invalid').length;
      const unknown = sigs.filter((x) => x.status === 'unknown').length;
      const summary = bad ? `${bad} of ${sigs.length} digital signature${sigs.length === 1 ? '' : 's'} ${bad === 1 ? 'is' : 'are'} not valid.`
        : unknown ? `This document carries ${sigs.length} digital signature${sigs.length === 1 ? '' : 's'}; ${unknown} could not be checked.`
          : sigs.some((x) => x.coversWholeDocument) ? `This document is digitally signed (${sigs.length} signature${sigs.length === 1 ? '' : 's'}, unchanged since signing).`
            : `This document carries ${sigs.length} digital signature${sigs.length === 1 ? '' : 's'}, but content was added to the file after signing.`;
      rows.push({ text: `${summary} Saving changes to it invalidates existing signatures.`, action: ['Details', signaturesDialog] });
    }
    if (!rows.length) return;
    for (const [i, r] of rows.entries()) {
      ui.banner.append(h('div.ix-banner', icon(r.action ? 'certificate' : 'info', 16), h('span.ix-banner-text', r.text),
        r.action ? h('button.ix-btn', { type: 'button', onclick: r.action[1] }, r.action[0]) : null,
        i === 0 ? h('button.ix-tb', { type: 'button', title: 'Dismiss', onclick: () => { dismissed.add(d); render(); } }, icon('close', 14)) : null));
    }
  };
  for (const ev of ['doc', 'signatures', 'security']) on(ev, render);
  on('doc', () => { if (!store.doc) dismissed = new WeakSet(); });
}

function initDropAndPaste(ui) {
  const hasFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  let depth = 0;
  const setOver = (v) => ui.main.classList.toggle('ix-dragover', v);
  window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; setOver(true); } });
  window.addEventListener('dragleave', (e) => { if (hasFiles(e)) { depth = Math.max(0, depth - 1); if (!depth) setOver(false); } });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = modalOpen() ? 'none' : 'copy'; } });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0; setOver(false);
    if (modalOpen()) return;
    const files = [...e.dataTransfer.files];
    const read = async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), source: null, mime: f.type });
    const pdf = files.find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    const images = files.filter((f) => /^image\//.test(f.type) || actions.guessMime(f.name));
    try {
      if (pdf) await actions.openDocument({ ...(await read(pdf)), source: await platform.droppedSource(pdf) });
      else if (images.length && actions.editable()) for (const f of images.slice(0, 10)) await actions.addImageFromFile(await read(f));
      else if (images.length && !store.doc) await actions.newFromImages(await Promise.all(images.map(read)), { pageSize: 'fit', margin: 0 });
      else if (files.length) await alertDialog('Cannot open file', 'Drop a PDF document, or an image to place on the page.');
    } catch (err) { console.error(err); status(`The dropped file could not be used: ${err?.message || err}`, 'error'); }
  });
  window.addEventListener('paste', async (e) => {
    if (modalOpen() || !actions.editable()) return;
    const t = e.target instanceof Element ? e.target : null;
    if (t && t.closest('input, textarea, select')) return;
    const item = [...(e.clipboardData?.items || [])].find((i) => i.kind === 'file' && /^image\//.test(i.type));
    if (!item) return;
    const file = item.getAsFile();
    if (!file) return;
    e.preventDefault();
    await actions.addImageFromFile({ name: file.name || 'pasted image', bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type });
  });
}

async function start() {
  applyTheme();
  on('settings', applyTheme);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  const ui = build();
  app.viewerEl = ui.viewerEl;
  app.linkService = new LinkService(
    (index, point) => app.viewer.scrollToPage(index, point),
    async (url) => {
      let shown = url;
      try { shown = new URL(url).href; } catch { return; }
      const ok = await confirmDialog('Open link', `This link leaves the document and opens in your browser:\n\n${shown.length > 300 ? `${shown.slice(0, 300)}…` : shown}`, { ok: 'Open link' });
      if (ok && !platform.openExternal(shown)) status('This kind of link cannot be opened.', 'error');
    },
  );
  app.viewer = new Viewer(ui.viewerEl, {
    linkService: app.linkService,
    onPage: () => { emit('page'); emit('view'); },
    onScale: () => { emit('view'); if (store.selection) renderPage(app.viewer.views[store.selection.page]); },
    onTextLayer: onTextLayerReady,
  });
  await warmFonts();
  actions.initDocumentSync();
  initOverlay();
  initTools();
  initSearch(ui.main);
  initCommands({ menubar: ui.menubar, toolbar: ui.toolbar, propbar: ui.propbar });
  // The document title sits after the menus.
  ui.menubar.append(ui.title);
  initSidebar(ui.sidebar);
  initStatus(ui);
  initTitle(ui);
  initBanner(ui);
  initDropAndPaste(ui);

  if (platform.isDesktop) {
    // Commands chosen in the native (macOS) menu.
    platform.shell.onCommand((id) => {
      const t = document.activeElement;
      const typing = t instanceof HTMLElement && t.matches('input, textarea, [contenteditable=""], [contenteditable="true"]');
      if (typing && (id === 'edit.undo' || id === 'edit.redo')) { document.execCommand(id === 'edit.undo' ? 'undo' : 'redo'); return; }
      if (!modalOpen()) runCommand(id);
    });
    platform.shell.onOpenFile(async (file) => {
      // In the middle of something else: the shell opens the file in a window of its own.
      if (modalOpen() || app.busy) { platform.shell.openDone(file, 'busy'); return; }
      let ok = false;
      try { ok = await actions.openDocument(file); } finally { platform.shell.openDone(file, ok ? 'opened' : 'declined'); }
    });
    platform.shell.onCloseRequest(async () => {
      if (!modalOpen()) finishTextEditing();
      if (!modalOpen() && await actions.confirmDiscard()) platform.shell.closeNow();
      else platform.shell.closeCancelled();
    });
  } else {
    window.addEventListener('beforeunload', (e) => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });
  }
  if (new URLSearchParams(window.location.search).has('e2e')) window.__insys = { store, app, actions };
  document.documentElement.dataset.ready = '1';
  platform.shell.ready();
}

start().catch((e) => {
  console.error(e);
  document.getElementById('app').textContent = `InSys Pdf Reader could not start: ${e?.message || e}`;
});
