// InSys PDF Editor: Electron main process.
// Everything that touches the disk or the operating system lives here. The
// page (app/) runs sandboxed and may only read and write files the user picked.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const APP_DIR = path.join(__dirname, 'app');
const links = require('./app/vendor/suite/links.cjs');
const isMac = process.platform === 'darwin';
const MAX_RECENT = 12;

protocol.registerSchemesAsPrivileged([
  { scheme: 'insys', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

// ---- per-window state -------------------------------------------------------
// A window holds any number of documents, one per tab. The page tells this process how many
// have unsaved changes and which files they are (see 'set-state').
const winState = new Map(); // webContents.id -> { allowed, folders, pending, ready, unsaved, unsavedName, paths, closing, hasDoc }
const stateOf = (wc) => {
  if (!winState.has(wc.id)) {
    winState.set(wc.id, {
      allowed: new Set(), folders: new Set(), // files and folders the user chose in a dialog
      pending: [], ready: false,              // files waiting for the page to finish loading
      incoming: [],                           // documents moved here from another window, waiting likewise
      unsaved: 0, unsavedName: '', paths: [], names: [], closing: false, hasDoc: false,
    });
  }
  return winState.get(wc.id);
};

// ---- recent files -----------------------------------------------------------
const recentFile = () => path.join(app.getPath('userData'), 'recent.json');
function readRecent() {
  try {
    const list = JSON.parse(fs.readFileSync(recentFile(), 'utf8'));
    return Array.isArray(list) ? list.filter((p) => typeof p === 'string') : [];
  } catch { return []; }
}
function addRecent(p) {
  const list = [p, ...readRecent().filter((x) => x !== p)].slice(0, MAX_RECENT);
  try { fs.mkdirSync(path.dirname(recentFile()), { recursive: true }); fs.writeFileSync(recentFile(), JSON.stringify(list)); } catch { /* not fatal */ }
  try { app.addRecentDocument(p); } catch { /* not on every platform */ }
  buildMenu();
}
function clearRecent() {
  try { fs.writeFileSync(recentFile(), '[]'); } catch { /* ignore */ }
  try { app.clearRecentDocuments(); } catch { /* ignore */ }
  buildMenu();
}

// ---- windows ----------------------------------------------------------------
let lastFocused = null;
// Spelling is checked only where the system does it itself (macOS). On Windows and Linux the
// built-in checker would fetch its dictionary from a Google server the first time it is needed,
// and this app makes no network requests.
const SPELLCHECK = process.platform === 'darwin';
// And as a last line of defence the app is given no way to find any server by name, with or without
// a proxy, so that nothing in it can reach the internet even by mistake.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('no-proxy-server');

// The colour of the window behind the page. On Windows a hair of it can show between the menu bar and
// the page, so it is the colour of the tab row (--surface in the suite stylesheet) in the theme in use,
// and it changes with the theme.
function windowBackground() { return nativeTheme.shouldUseDarkColors ? '#1a1a19' : '#f4f4f1'; }
function paintWindows() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.setBackgroundColor(windowBackground());
}
nativeTheme.on('updated', paintWindows);

function createWindow(filesToOpen = [], { docs = [], at = null } = {}) {
  const win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 720, minHeight: 480,
    ...(at ? placeNear(at) : {}),
    title: 'InSys PDF Editor',
    backgroundColor: windowBackground(),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: SPELLCHECK,
    },
  });
  const wc = win.webContents;
  const st = stateOf(wc);
  st.pending = [...filesToOpen];
  st.incoming = [...docs];
  const id = wc.id;
  lastFocused = win;
  win.on('focus', () => { lastFocused = win; });

  win.once('ready-to-show', () => win.show());
  win.loadURL('insys://app/index.html');

  // The page never navigates anywhere. A link inside a PDF opens in the browser, after the app
  // has shown where it leads and the person said yes (insys/design/js/links.cjs).
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    links.open(win, url, { name: 'InSys PDF Editor' });
    return { action: 'deny' };
  });

  win.on('close', (e) => {
    if (!st.unsaved || st.closing) return;
    e.preventDefault();
    // One document with changes: offer to save it. Several: offer to go through them one by one.
    const one = st.unsaved === 1;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: [one ? 'Save' : 'Review Changes…', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2,
      message: one
        ? `Do you want to save the changes you made to ${st.unsavedName ? `"${st.unsavedName}"` : 'this document'}?`
        : `${st.unsaved} documents in this window have changes that are not saved. Do you want to review them before closing?`,
      detail: "Your changes will be lost if you don't save them.",
    });
    if (choice === 0) wc.send('menu', one ? 'save-and-close' : 'review-and-close');
    else if (choice === 1) { st.closing = true; win.close(); }
  });
  win.on('closed', () => { winState.delete(id); if (lastFocused === win) lastFocused = null; });
  return win;
}

/** Where a window made by dragging a tab out should appear: under the mouse, kept on that screen. */
function placeNear(at) {
  const { screen } = require('electron');
  const area = screen.getDisplayNearestPoint({ x: Math.round(at.x), y: Math.round(at.y) }).workArea;
  const width = Math.min(1280, area.width), height = Math.min(860, area.height);
  return {
    width, height,
    x: Math.round(Math.max(area.x, Math.min(at.x - 120, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(at.y - 20, area.y + area.height - height))),
  };
}

// ---- moving documents between windows ---------------------------------------------------
// A tab can be taken out into a window of its own and put back into another window. The page
// that has the document packs it up (with unsaved changes and undo history) and hands it to
// 'move-doc'; this process passes it to the page of the window it is going to.
function otherWindows(win) {
  return BrowserWindow.getAllWindows().filter((w) => w !== win && !w.isDestroyed() && winState.has(w.webContents.id));
}
function windowLabel(win) {
  const names = stateOf(win.webContents).names;
  if (!names.length) return 'Empty window';
  return names.length === 1 ? names[0] : `${names[0]} and ${names.length - 1} more`;
}
/** Ask a window to hand over one of its documents (or all of them) to another window. */
function requestDocs(from, to, docId = null) {
  if (!from || !to || from === to || from.isDestroyed() || to.isDestroyed()) return false;
  from.webContents.send('release-docs', { target: to.id, docId, all: docId == null });
  return true;
}
function mergeAllWindows(into) {
  const win = into || BrowserWindow.getFocusedWindow() || lastFocused;
  if (!win || win.isDestroyed()) return;
  for (const w of otherWindows(win)) requestDocs(w, win);
  win.focus();
}

/** The window a newly opened file gets a tab in: the one in front, or the one used last. */
function windowForOpen(filePath) {
  const all = BrowserWindow.getAllWindows();
  // A file that is already open is shown where it is.
  const holder = all.find((w) => { const st = winState.get(w.webContents.id); return st && (st.paths.includes(filePath) || st.pending.includes(filePath)); });
  return holder || BrowserWindow.getFocusedWindow() || (lastFocused && !lastFocused.isDestroyed() ? lastFocused : null) || all[0] || null;
}

async function readPdfFor(wc, filePath) {
  const data = await fsp.readFile(filePath);
  const st = stateOf(wc);
  st.allowed.add(filePath);
  return { path: filePath, name: path.basename(filePath), data };
}

async function openPath(filePath) {
  filePath = path.resolve(filePath);
  let stat;
  try { stat = await fsp.stat(filePath); } catch { return; }
  if (!stat.isFile()) return;
  const win = windowForOpen(filePath);
  if (!win) { createWindow([filePath]); return; }
  const st = stateOf(win.webContents);
  if (!st.ready) {
    if (!st.pending.includes(filePath)) st.pending.push(filePath); // the page picks these up when it has loaded
  } else {
    try {
      win.webContents.send('open-file', await readPdfFor(win.webContents, filePath));
      addRecent(filePath);
    } catch (err) { dialog.showErrorBox('Could not open the file', String(err.message || err)); return; }
  }
  if (win.isMinimized()) win.restore();
  win.focus();
}

const pdfArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && /\.pdf$/i.test(a));

// ---- menu ---------------------------------------------------------------------
const send = (action) => (_item, fromWindow) => {
  const win = fromWindow || BrowserWindow.getFocusedWindow();
  if (win) win.webContents.send('menu', action);
  else if (action === 'open') { createWindow(); }
};

function buildMenu() {
  const recent = readRecent().filter((p) => fs.existsSync(p));
  const recentItems = recent.length
    ? [...recent.map((p) => ({ label: path.basename(p), sublabel: p, toolTip: p, click: () => openPath(p) })), { type: 'separator' }, { label: 'Clear Recent', click: clearRecent }]
    : [{ label: 'No recent files', enabled: false }];
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Open Recent', submenu: recentItems },
        { label: 'Create PDF from Images…', click: send('images-to-pdf') },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: send('close-tab') },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', click: (_item, win) => { const w = win || BrowserWindow.getFocusedWindow(); if (w) w.close(); } },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-as') },
        { type: 'separator' },
        { label: 'Export Pages as Images…', click: send('export-images') },
        { label: 'Export Text…', click: send('export-text') },
        { type: 'separator' },
        { label: 'Document Properties…', accelerator: 'CmdOrCtrl+D', click: send('properties') },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: send('print') },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: send('undo') },
        { label: 'Redo', accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y', click: send('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: send('find') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: send('zoom-in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: send('zoom-out') },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: send('zoom-actual') },
        { label: 'Fit Width', accelerator: 'CmdOrCtrl+1', click: send('zoom-width') },
        { label: 'Fit Page', accelerator: 'CmdOrCtrl+2', click: send('zoom-page') },
        { type: 'separator' },
        { label: 'Show or Hide Sidebar', accelerator: 'CmdOrCtrl+B', click: send('toggle-sidebar') },
        { label: 'Theme', submenu: [
          { label: 'Match System', click: send('theme-system') },
          { label: 'Light', click: send('theme-light') },
          { label: 'Dark', click: send('theme-dark') },
        ] },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Pages',
      submenu: [
        { label: 'Rotate Left', accelerator: 'CmdOrCtrl+L', click: send('rotate-left') },
        { label: 'Rotate Right', accelerator: 'CmdOrCtrl+R', click: send('rotate-right') },
        { type: 'separator' },
        { label: 'Delete Current Page', click: send('delete-pages') },
        { label: 'Delete Page Range…', click: send('delete-range') },
        { type: 'separator' },
        { label: 'Insert Pages from File…', click: send('insert-file') },
        { label: 'Insert Blank Page', click: send('insert-blank') },
        { type: 'separator' },
        { label: 'Extract Current Page…', click: send('extract-selected') },
        { label: 'Extract Page Range…', click: send('extract-pages') },
        { label: 'Split Document…', click: send('split') },
      ],
    },
    {
      label: 'Tools',
      submenu: [
        { label: 'Compress…', click: send('compress') },
        { label: 'Protect with Password…', click: send('protect') },
        { label: 'Sign with Certificate…', click: send('sign-cert') },
        { type: 'separator' },
        { label: 'Watermark…', click: send('watermark') },
        { label: 'Page Numbers…', click: send('page-numbers') },
        { label: 'Flatten Form Fields', click: send('flatten-forms') },
        { label: 'Make Edits Permanent…', click: send('flatten-edits') },
      ],
    },
    {
      label: 'Window', role: 'window',
      submenu: [
        { role: 'minimize' }, { role: 'zoom' },
        { type: 'separator' },
        { label: 'Show Next Tab', accelerator: 'Ctrl+Tab', click: send('next-tab') },
        { label: 'Show Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: send('prev-tab') },
        { type: 'separator' },
        { label: 'Move Tab to New Window', click: send('detach-tab') },
        { label: 'Merge All Windows', click: (_item, win) => mergeAllWindows(win) },
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : []),
      ],
    },
    {
      role: 'help',
      submenu: [
        { label: 'About InSys PDF Editor', click: send('about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC ------------------------------------------------------------------------
const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
const FILTERS = {
  pdf: [{ name: 'PDF documents', extensions: ['pdf'] }],
  pdfOrImage: [{ name: 'PDF documents and images', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }],
  image: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }],
  cert: [{ name: 'Digital IDs', extensions: ['p12', 'pfx'] }],
  text: [{ name: 'Text files', extensions: ['txt'] }],
};
const filtersFor = (kind) => FILTERS[kind] || FILTERS.pdf;
const cleanName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 200) || 'file';

function registerIpc() {
  ipcMain.handle('ready', async (e) => {
    const st = stateOf(e.sender);
    const pending = st.pending;
    st.pending = [];
    st.ready = true; // from here on, files are sent to the page as they arrive
    const files = [];
    for (const p of pending) {
      try { files.push(await readPdfFor(e.sender, p)); addRecent(p); } catch (err) { files.push({ error: String(err.message || err), name: path.basename(p) }); }
    }
    const docs = st.incoming;
    st.incoming = [];
    const win = winOf(e);
    return { platform: process.platform, version: app.getVersion(), files, docs, windowId: win ? win.id : 0 };
  });

  ipcMain.handle('open-dialog', async (e, opts = {}) => {
    const res = await dialog.showOpenDialog(winOf(e), {
      title: opts.title || 'Open',
      properties: ['openFile', ...(opts.multi ? ['multiSelections'] : [])],
      filters: filtersFor(opts.kind),
    });
    if (res.canceled) return [];
    const out = [];
    for (const p of res.filePaths) {
      const data = await fsp.readFile(p);
      if (opts.kind === 'pdf' && opts.primary) { stateOf(e.sender).allowed.add(p); addRecent(p); }
      out.push({ path: opts.primary ? p : null, name: path.basename(p), data });
    }
    return out;
  });

  ipcMain.handle('save-dialog', async (e, opts = {}) => {
    const res = await dialog.showSaveDialog(winOf(e), {
      title: opts.title || 'Save',
      defaultPath: opts.defaultPath ? (path.isAbsolute(opts.defaultPath) ? opts.defaultPath : path.join(app.getPath('documents'), cleanName(opts.defaultPath))) : undefined,
      filters: filtersFor(opts.kind),
    });
    if (res.canceled || !res.filePath) return null;
    stateOf(e.sender).allowed.add(res.filePath);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });

  // Writes go to a temporary file first and are then renamed over the target,
  // so a crash or a full disk cannot leave a half-written PDF behind.
  ipcMain.handle('write-file', async (e, filePath, data, opts = {}) => {
    const st = stateOf(e.sender);
    if (!st.allowed.has(filePath)) throw new Error('This file was not chosen in a file dialog.');
    const tmp = `${filePath}.insys-${process.pid}-${Date.now()}.tmp`;
    try {
      await fsp.writeFile(tmp, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
      await fsp.rename(tmp, filePath);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
    if (opts.recent) addRecent(filePath);
    return true;
  });

  ipcMain.handle('choose-folder', async (e, opts = {}) => {
    const res = await dialog.showOpenDialog(winOf(e), { title: opts.title || 'Choose a folder', properties: ['openDirectory', 'createDirectory'] });
    if (res.canceled) return null;
    stateOf(e.sender).folders.add(res.filePaths[0]);
    return res.filePaths[0];
  });

  ipcMain.handle('write-in-folder', async (e, folder, name, data) => {
    const st = stateOf(e.sender);
    if (!st.folders.has(folder)) throw new Error('This folder was not chosen in a folder dialog.');
    const base = cleanName(name);
    const ext = path.extname(base);
    const stem = base.slice(0, base.length - ext.length);
    let target = path.join(folder, base);
    for (let i = 2; fs.existsSync(target); i++) target = path.join(folder, `${stem} (${i})${ext}`);
    await fsp.writeFile(target, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    return target;
  });

  ipcMain.handle('set-state', (e, s = {}) => {
    const win = winOf(e);
    if (!win) return;
    const st = stateOf(e.sender);
    st.unsaved = Math.max(0, Number(s.unsaved) || 0);
    st.unsavedName = typeof s.unsavedName === 'string' ? s.unsavedName.slice(0, 200) : '';
    st.paths = Array.isArray(s.paths) ? s.paths.filter((p) => typeof p === 'string' && st.allowed.has(p)) : [];
    st.names = Array.isArray(s.names) ? s.names.filter((n) => typeof n === 'string').slice(0, 200).map((n) => n.slice(0, 200)) : [];
    st.hasDoc = !!s.hasDoc;
    win.setTitle(s.title ? `${s.title}${s.dirty && !isMac ? ' •' : ''} - InSys PDF Editor` : 'InSys PDF Editor');
    if (isMac) {
      win.setDocumentEdited(!!s.dirty);
      win.setRepresentedFilename(s.path && st.allowed.has(s.path) ? s.path : '');
    }
  });

  // The theme chosen in the app also sets how the system treats its windows (title bar, menus, and on
  // a Mac the colour of the text pointer), so that a light window is never given dark-window pointers.
  ipcMain.handle('set-theme', (_e, theme) => {
    if (!['system', 'light', 'dark'].includes(theme)) return;
    nativeTheme.themeSource = theme;
    paintWindows();
  });
  ipcMain.handle('close-now', (e) => {
    const win = winOf(e);
    if (win) { stateOf(e.sender).closing = true; win.close(); }
  });
  ipcMain.handle('show-in-folder', (e, p) => {
    const st = stateOf(e.sender);
    if (st.allowed.has(p) || [...st.folders].some((f) => p.startsWith(f + path.sep))) shell.showItemInFolder(p);
  });
  ipcMain.handle('print', (e) => new Promise((resolve) => {
    e.sender.print({ printBackground: true }, (ok, reason) => resolve({ ok, reason }));
  }));
  // ---- tabs between windows ----
  ipcMain.handle('list-windows', (e) => otherWindows(winOf(e)).map((w) => ({ id: w.id, label: windowLabel(w) })));
  // Hand a packed-up document to a new window (target 'new') or to another open window (its id).
  // The right to write to its file travels with it, and only if the sending window had that right.
  ipcMain.handle('move-doc', (e, doc, target, at) => {
    const from = winOf(e);
    if (!from || !doc || typeof doc !== 'object' || !Array.isArray(doc.blobs)) return false;
    const mayWrite = typeof doc.path === 'string' && stateOf(e.sender).allowed.has(doc.path);
    if (!mayWrite) doc.path = null;
    if (target === 'new') {
      const pos = at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { x: at.x, y: at.y } : null;
      const win = createWindow([], { docs: [doc], at: pos });
      if (mayWrite) stateOf(win.webContents).allowed.add(doc.path);
      return true;
    }
    const to = otherWindows(from).find((w) => w.id === target);
    if (!to) return false;
    const st = stateOf(to.webContents);
    if (mayWrite) st.allowed.add(doc.path);
    if (st.ready) to.webContents.send('adopt-doc', doc); else st.incoming.push(doc);
    if (to.isMinimized()) to.restore();
    to.focus();
    return true;
  });
  // A tab was dropped on this window from another one: ask that window to hand it over.
  ipcMain.handle('claim-tab', (e, fromId, docId) => {
    const to = winOf(e);
    if (!to || typeof docId !== 'string') return false;
    return requestDocs(otherWindows(to).find((w) => w.id === fromId), to, docId);
  });
  ipcMain.handle('merge-all-windows', (e) => { mergeAllWindows(winOf(e)); });
}

// ---- app lifecycle ------------------------------------------------------------
let queuedFiles = [];
app.on('open-file', (e, filePath) => { // macOS: double-click in Finder, drag to Dock
  e.preventDefault();
  if (app.isReady()) openPath(filePath); else queuedFiles.push(filePath);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    const files = pdfArgs(argv).map((a) => path.resolve(cwd, a));
    if (files.length) files.forEach(openPath);
    else {
      const win = BrowserWindow.getAllWindows()[0] || createWindow();
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    // This app makes no network requests. Nothing it shows may fetch from the internet, and the
    // spelling checker is kept from downloading a dictionary (see SPELLCHECK): first the place it
    // would download from is pointed at the app itself, then it is told to check no language.
    const ses = session.defaultSession;
    ses.setSpellCheckerDictionaryDownloadURL('insys://app/no-dictionaries/');
    if (!SPELLCHECK) { ses.setSpellCheckerLanguages([]); ses.setSpellCheckerEnabled(false); }
    ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, done) => done({ cancel: true }));
    protocol.handle('insys', (request) => {
      const url = new URL(request.url);
      if (url.host !== 'app') return new Response('Not found', { status: 404 });
      const file = path.normalize(path.join(APP_DIR, decodeURIComponent(url.pathname)));
      if (!file.startsWith(APP_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    registerIpc();
    buildMenu();
    const files = [...queuedFiles, ...pdfArgs(process.argv).map((a) => path.resolve(a))];
    queuedFiles = [];
    createWindow(files); // several files named at once open as tabs of one window
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
  // No page in this app may ask for camera, microphone, location and so on. The one thing the
  // app's own page may do is list the fonts installed on this computer, for the Text tool.
  const fontsOnly = (permission, origin) => permission === 'local-fonts' && /^insys:\/\/app(\/|$)/.test(String(origin || ''));
  app.on('web-contents-created', (_e, contents) => {
    contents.session.setPermissionRequestHandler((wc, permission, cb, details) => cb(fontsOnly(permission, (details && details.requestingUrl) || (wc && wc.getURL()))));
    contents.session.setPermissionCheckHandler((_wc, permission, origin) => fontsOnly(permission, origin));
  });
}
