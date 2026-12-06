// InSys Pdf Reader - desktop shell.
//
// The app itself is the web bundle in ../dist. This process only provides what
// a web page cannot do: native file dialogs, reading and writing the chosen
// files, window management and the file association for .pdf.
//
// Security model: the page runs sandboxed without Node access and talks to this
// process through the narrow bridge in preload.cjs. This process only writes to
// paths the user picked in a native dialog (or opened/dropped) in that window.
'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell, session, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');

const DIST = path.join(__dirname, '..', 'dist');
const ORIGIN = 'app://insys';
// Automated tests of an unpackaged build may ask the page to expose its test hooks.
const START_URL = `${ORIGIN}/index.html${!app.isPackaged && process.env.INSYS_E2E === '1' ? '?e2e' : ''}`;
const isMac = process.platform === 'darwin';
const MAX_FILE_BYTES = 1.5 * 1024 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.gif': 'image/gif', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream', '.bcmap': 'application/octet-stream', '.icc': 'application/vnd.iccprofile',
};

const FILTERS = {
  pdf: [{ name: 'PDF documents', extensions: ['pdf'] }],
  image: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
  p12: [{ name: 'Digital IDs', extensions: ['p12', 'pfx'] }],
  text: [{ name: 'Text files', extensions: ['txt'] }],
  png: [{ name: 'PNG images', extensions: ['png'] }],
  jpeg: [{ name: 'JPEG images', extensions: ['jpg', 'jpeg'] }],
  zip: [{ name: 'ZIP archives', extensions: ['zip'] }],
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

/** Per-window bookkeeping, keyed by webContents id. */
const windows = new Map(); // id -> { win, ready, queue: [path], state: { title, dirty, hasDocument }, approved: Set<path>, closing }
let quitting = false;
let lastDir = null;
const pendingFiles = []; // files requested before the app was ready

const entryFor = (sender) => windows.get(sender.id) || null;
const norm = (p) => path.resolve(String(p));

/* ---------- small settings file (window size, last folder) ---------- */

const prefsFile = () => path.join(app.getPath('userData'), 'window.json');
let prefs = {};
function loadPrefs() {
  try { prefs = JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) || {}; } catch { prefs = {}; }
  if (typeof prefs.lastDir === 'string') lastDir = prefs.lastDir;
}
function savePrefs() {
  try { fs.writeFileSync(prefsFile(), JSON.stringify({ ...prefs, lastDir })); } catch { /* not essential */ }
}

/* ---------- files ---------- */

const { writeFileSafely, friendlyFsError, keptCopyOf, restoreKeptCopy, removeWithRetry } = require('./files.cjs');

const isPdfPath = (p) => typeof p === 'string' && /\.pdf$/i.test(p);

async function readFileChecked(file) {
  const stat = await fsp.stat(file);
  if (!stat.isFile()) throw new Error(`“${path.basename(file)}” is not a file.`);
  if (stat.size > MAX_FILE_BYTES) throw new Error(`“${path.basename(file)}” is too large to open.`);
  return fsp.readFile(file);
}

/**
 * Before opening a document: if an earlier save of it was cut short, a
 * complete copy of what was being saved is still next to it. Offer it.
 */
async function recoverInterruptedSave(win, file) {
  const kept = await keptCopyOf(file);
  if (!kept) return;
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    message: `The last time “${path.basename(file)}” was saved, saving did not finish.`,
    detail: 'A complete copy of what was being saved has been kept, so nothing is lost. Restore it to get the document as it was being saved.\n\n“Open as it is” opens the file in its current state and leaves the kept copy where it is.',
    buttons: ['Restore', 'Open as it is', 'Discard the kept copy'], defaultId: 0, cancelId: 1, noLink: true,
  });
  if (r.response === 1) return;
  if (r.response === 2) { await removeWithRetry(kept); return; }
  try { await restoreKeptCopy(file); } catch (e) {
    await dialog.showMessageBox(win, { type: 'error', message: 'The kept copy could not be restored', detail: `${e && e.message ? e.message : e}\n\nThe copy is still there as “${path.basename(kept)}”.` });
  }
}


const toBuffer = (bytes) => {
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
  throw new Error('Invalid file data.');
};

/** A name that is safe as a single path component on every platform. */
function safeName(name, fallback = 'file') {
  let s = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!s || s === '.' || s === '..') s = fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = `_${s}`;
  return s.slice(0, 200);
}

function rememberDir(file) {
  lastDir = path.dirname(file);
  savePrefs();
}

function defaultPathFor(name) {
  let dir = lastDir;
  try { if (!dir || !fs.statSync(dir).isDirectory()) dir = app.getPath('documents'); } catch { dir = app.getPath('documents'); }
  return path.join(dir, safeName(name, 'document.pdf'));
}

/* ---------- windows ---------- */

function initialBounds() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const b = prefs.bounds;
  const width = Math.min(area.width, Math.max(900, (b && b.width) || 1360));
  const height = Math.min(area.height, Math.max(600, (b && b.height) || 900));
  const out = { width, height };
  // Offset additional windows a little so they do not hide each other.
  const focused = BrowserWindow.getFocusedWindow();
  if (focused) { const [x, y] = focused.getPosition(); out.x = x + 28; out.y = y + 28; }
  return out;
}

function createWindow(filePath = null) {
  const win = new BrowserWindow({
    ...initialBounds(),
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'InSys Pdf Reader',
    backgroundColor: '#f3f4f6',
    autoHideMenuBar: true,
    icon: !isMac && fs.existsSync(path.join(__dirname, 'icon.png')) ? path.join(__dirname, 'icon.png') : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  const id = win.webContents.id;
  const entry = { win, ready: false, queue: filePath ? [filePath] : [], state: { title: 'InSys Pdf Reader', dirty: false, hasDocument: false }, approved: new Set(), commands: [], closing: false, closePending: false, loading: 0 };
  windows.set(id, entry);
  if (prefs.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());

  // The page never navigates anywhere and never opens windows of its own.
  win.webContents.on('will-navigate', (e, url) => { if (url !== START_URL) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});

  win.on('close', (e) => {
    if (!win.isMaximized() && !win.isMinimized() && !win.isFullScreen()) prefs.bounds = win.getBounds();
    prefs.maximized = win.isMaximized();
    savePrefs();
    if (entry.closing || !entry.ready || !entry.state.dirty || win.webContents.isCrashed()) return;
    // Unsaved changes: let the page ask the user; it calls back to close for real.
    e.preventDefault();
    if (entry.closePending) return; // already asking (quitting closes every window again)
    entry.closePending = true;
    if (win.isMinimized()) win.restore();
    win.focus();
    win.webContents.send('insys:close-request');
  });
  win.on('closed', () => {
    windows.delete(id);
    if (quitting && windows.size) app.quit(); // continue quitting with the next window
  });
  win.webContents.on('render-process-gone', () => { entry.state.dirty = false; entry.closePending = false; entry.loading = 0; });
  win.loadURL(START_URL);
  return entry;
}

/** Send a document on disk to a window that is free, or to a new one. */
function openPath(filePath, preferred = null) {
  const file = norm(filePath);
  if (!app.isReady()) { pendingFiles.push(file); return; }
  const free = (e) => e && !e.closing && !e.closePending && !e.state.hasDocument && !e.queue.length && !e.loading;
  let entry = free(preferred) ? preferred : null;
  if (!entry) {
    const focused = BrowserWindow.getFocusedWindow();
    const fe = focused ? windows.get(focused.webContents.id) : null;
    entry = free(fe) ? fe : [...windows.values()].find(free) || null;
  }
  if (!entry) { createWindow(file); return; }
  entry.queue.push(file);
  flushQueue(entry);
  if (entry.win.isMinimized()) entry.win.restore();
  entry.win.focus();
}

async function flushQueue(entry) {
  if (!entry.ready) return;
  while (entry.queue.length) {
    const file = entry.queue.shift();
    entry.loading++; // until the page reports what became of it ('insys:open-done')
    try {
      await recoverInterruptedSave(entry.win, file);
      const data = await readFileChecked(file);
      entry.approved.add(file);
      rememberDir(file);
      app.addRecentDocument(file);
      entry.win.webContents.send('insys:open-file', { name: path.basename(file), path: file, bytes: data });
    } catch (e) {
      entry.loading--;
      dialog.showMessageBox(entry.win, { type: 'error', message: 'The file could not be opened', detail: String(e && e.message ? e.message : e) });
    }
  }
}

const filesFromArgv = (argv, cwd) => argv.filter((a) => isPdfPath(a) && !a.startsWith('-')).map((a) => path.resolve(cwd || process.cwd(), a)).filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });

/* ---------- IPC (every call is checked to come from our own page) ---------- */

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    const entry = entryFor(event.sender);
    const frame = event.senderFrame;
    if (!entry || !frame || frame !== event.sender.mainFrame || !String(frame.url).startsWith(`${ORIGIN}/`)) throw new Error('Not allowed.');
    return fn(entry, ...args);
  });
}

handle('insys:open-files', async (entry, opts) => {
  const kind = FILTERS[opts && opts.kind] ? opts.kind : 'pdf';
  const r = await dialog.showOpenDialog(entry.win, {
    defaultPath: lastDir || undefined,
    filters: FILTERS[kind],
    properties: ['openFile', ...(opts && opts.multiple ? ['multiSelections'] : [])],
  });
  if (r.canceled || !r.filePaths.length) return [];
  const out = [];
  for (const p of r.filePaths) {
    const file = norm(p);
    if (kind === 'pdf') await recoverInterruptedSave(entry.win, file);
    const data = await readFileChecked(file);
    if (kind === 'pdf') { entry.approved.add(file); app.addRecentDocument(file); }
    out.push({ name: path.basename(file), path: file, bytes: data });
  }
  rememberDir(norm(r.filePaths[0]));
  return out;
});

handle('insys:save-file', async (entry, opts) => {
  const kind = FILTERS[opts && opts.kind] ? opts.kind : 'pdf';
  const data = toBuffer(opts.bytes);
  const r = await dialog.showSaveDialog(entry.win, { defaultPath: defaultPathFor(opts.defaultName), filters: FILTERS[kind] });
  if (r.canceled || !r.filePath) return null;
  let file = norm(r.filePath);
  const wanted = FILTERS[kind].flatMap((f) => f.extensions);
  if (!wanted.includes(path.extname(file).slice(1).toLowerCase())) {
    // The dialog did not add the extension. It asked about replacing the name as typed, not this one.
    file = `${file.replace(/\.+$/, '')}.${wanted[0]}`;
    if (fs.existsSync(file)) {
      const a = await dialog.showMessageBox(entry.win, {
        type: 'warning', message: `“${path.basename(file)}” already exists. Do you want to replace it?`,
        detail: 'Replacing it overwrites its current contents.', buttons: ['Replace', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
      });
      if (a.response !== 0) return null;
    }
  }
  await writeFileSafely(file, data);
  if (kind === 'pdf') { entry.approved.add(file); app.addRecentDocument(file); }
  rememberDir(file);
  return { path: file, name: path.basename(file) };
});

handle('insys:write-file', async (entry, filePath, bytes) => {
  const file = norm(filePath);
  if (!entry.approved.has(file)) throw new Error('This file was not opened or chosen in this window.');
  await writeFileSafely(file, toBuffer(bytes));
  return true;
});

handle('insys:save-many', async (entry, opts) => {
  const files = Array.isArray(opts && opts.files) ? opts.files : [];
  if (!files.length) return null;
  const r = await dialog.showOpenDialog(entry.win, {
    title: 'Choose a folder for the files', buttonLabel: 'Save here', defaultPath: lastDir || undefined,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const folder = norm(r.filePaths[0]);
  let count = 0;
  for (const f of files) {
    const name = safeName(f.name);
    const ext = path.extname(name); const stem = name.slice(0, name.length - ext.length);
    // Never overwrite something that is already in the folder.
    let target = path.join(folder, name);
    for (let n = 2; fs.existsSync(target); n++) target = path.join(folder, `${stem} (${n})${ext}`);
    try { await fsp.writeFile(target, toBuffer(f.bytes), { flag: 'wx' }); } catch (e) { throw new Error(friendlyFsError(e, target)); }
    count++;
  }
  lastDir = folder; savePrefs();
  return { folder, count };
});

handle('insys:open-external', async (_entry, url) => {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return false; }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return false;
  await shell.openExternal(parsed.href);
  return true;
});

/** A file dragged onto the window: the preload resolved its path from the real File object. */
handle('insys:dropped-file', async (entry, filePath) => {
  const file = norm(filePath);
  if (!isPdfPath(file)) return null;
  try { if (!(await fsp.stat(file)).isFile()) return null; } catch { return null; }
  entry.approved.add(file);
  rememberDir(file);
  app.addRecentDocument(file);
  return { path: file, name: path.basename(file) };
});

handle('insys:set-state', async (entry, state) => {
  const s = state || {};
  entry.state = { title: String(s.title || 'InSys Pdf Reader').slice(0, 300), dirty: !!s.dirty, hasDocument: !!s.hasDocument };
  entry.win.setTitle(entry.state.title);
  if (isMac) entry.win.setDocumentEdited(entry.state.dirty);
  return true;
});

handle('insys:ready', async (entry) => {
  entry.ready = true;
  await flushQueue(entry);
  for (const id of entry.commands.splice(0)) entry.win.webContents.send('insys:command', id);
  return true;
});

handle('insys:close-now', async (entry) => {
  entry.closing = true;
  entry.win.close();
  return true;
});

handle('insys:close-cancelled', async (entry) => {
  entry.closePending = false;
  quitting = false;
  return true;
});

/** The page reports what became of a file sent with 'insys:open-file'. */
handle('insys:open-done', async (entry, info) => {
  entry.loading = Math.max(0, entry.loading - 1);
  // The window was in the middle of something else: give the file its own window.
  const file = info && typeof info.path === 'string' ? norm(info.path) : '';
  if (info && info.result === 'busy' && entry.approved.has(file)) createWindow(file);
  return true;
});

/* ---------- macOS application menu (other platforms use the menus inside the window) ---------- */

/** Run an app command in the focused window; with no window open, open one first. */
function sendCommand(id) {
  const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  const entry = win ? windows.get(win.webContents.id) : createWindow();
  if (!entry) return;
  if (entry.ready) entry.win.webContents.send('insys:command', id);
  else entry.commands.push(id);
}

function buildMacMenu() {
  const cmd = (label, id, accelerator) => ({ label, accelerator, click: () => sendCommand(id) });
  return Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        cmd('About InSys Pdf Reader', 'help.about'), { type: 'separator' },
        cmd('Preferences…', 'edit.preferences', 'Cmd+,'), { type: 'separator' },
        { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'Cmd+N', click: () => createWindow() },
        cmd('Open…', 'file.open', 'Cmd+O'),
        { role: 'recentDocuments', submenu: [{ role: 'clearRecentDocuments' }] },
        { type: 'separator' },
        cmd('Save', 'file.save', 'Cmd+S'), cmd('Save As…', 'file.saveAs', 'Shift+Cmd+S'), { type: 'separator' },
        cmd('Print…', 'file.print', 'Cmd+P'), { type: 'separator' },
        cmd('Close Document', 'file.close'), { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        cmd('Undo', 'edit.undo', 'Cmd+Z'), cmd('Redo', 'edit.redo', 'Shift+Cmd+Z'), { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' },
        cmd('Find…', 'edit.find', 'Cmd+F'),
      ],
    },
    { label: 'View', submenu: [cmd('Zoom In', 'view.zoomIn'), cmd('Zoom Out', 'view.zoomOut'), cmd('Fit Page', 'view.fitPage'), cmd('Fit Width', 'view.fitWidth'), { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
    { label: 'Help', role: 'help', submenu: [cmd('Keyboard Shortcuts', 'help.shortcuts')] },
  ]);
}

/* ---------- application lifecycle ---------- */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    const files = filesFromArgv(argv.slice(1), cwd);
    if (files.length) { for (const f of files) openPath(f); return; }
    const win = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); } else if (app.isReady()) createWindow();
  });

  // macOS: files opened from Finder or dropped on the Dock icon (may arrive before the app is ready).
  app.on('open-file', (e, filePath) => { e.preventDefault(); openPath(filePath); });

  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { if (!isMac || quitting) app.quit(); });
  app.on('activate', () => { if (app.isReady() && !BrowserWindow.getAllWindows().length) createWindow(); });

  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });

  app.whenReady().then(() => {
    loadPrefs();
    // Serve the bundled app from app://insys/ (never from the network).
    protocol.handle('app', async (request) => {
      try {
        const url = new URL(request.url);
        if (url.host !== 'insys') return new Response('Not found', { status: 404 });
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/' || rel === '') rel = '/index.html';
        const file = path.normalize(path.join(DIST, rel));
        if (file !== DIST && !file.startsWith(DIST + path.sep)) return new Response('Forbidden', { status: 403 });
        const data = await fsp.readFile(file);
        return new Response(data, { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' } });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    // The app needs no web permissions (camera, location, notifications, …).
    // Only full-screen viewing is allowed.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'fullscreen'));
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');

    Menu.setApplicationMenu(isMac ? buildMacMenu() : null);

    const initial = [...pendingFiles.splice(0), ...filesFromArgv(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd())];
    if (initial.length) for (const f of new Set(initial)) createWindow(f);
    else createWindow();
  });
}
