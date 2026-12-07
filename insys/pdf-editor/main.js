// InSys PDF Editor: Electron main process.
// Everything that touches the disk or the operating system lives here. The
// page (app/) runs sandboxed and may only read and write files the user picked.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const APP_DIR = path.join(__dirname, 'app');
const isMac = process.platform === 'darwin';
const MAX_RECENT = 12;

protocol.registerSchemesAsPrivileged([
  { scheme: 'insys', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

// ---- per-window state -------------------------------------------------------
const winState = new Map(); // webContents.id -> { allowed:Set<string>, folders:Set<string>, dirty, pendingFile, closing }
const stateOf = (wc) => {
  if (!winState.has(wc.id)) winState.set(wc.id, { allowed: new Set(), folders: new Set(), dirty: false, pendingFile: null, closing: false, hasDoc: false });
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
function createWindow(fileToOpen) {
  const win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 720, minHeight: 480,
    title: 'InSys PDF Editor',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f2227' : '#eef0f3',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true,
    },
  });
  const wc = win.webContents;
  const st = stateOf(wc);
  st.pendingFile = fileToOpen || null;
  const id = wc.id;

  win.once('ready-to-show', () => win.show());
  win.loadURL('insys://app/index.html');

  // The page never navigates anywhere; links inside PDFs open in the browser.
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('close', (e) => {
    if (!st.dirty || st.closing) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2,
      message: 'Do you want to save the changes you made to this document?',
      detail: "Your changes will be lost if you don't save them.",
    });
    if (choice === 0) wc.send('menu', 'save-and-close');
    else if (choice === 1) { st.closing = true; win.close(); }
  });
  win.on('closed', () => winState.delete(id));
  return win;
}

function windowForOpen() {
  // Reuse a window that has no document in it; otherwise open a new one.
  for (const win of BrowserWindow.getAllWindows()) {
    const st = winState.get(win.webContents.id);
    if (st && !st.hasDoc && !st.pendingFile) return win;
  }
  return null;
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
  const win = windowForOpen();
  if (win) {
    try {
      win.webContents.send('open-file', await readPdfFor(win.webContents, filePath));
      addRecent(filePath);
      win.focus();
    } catch (err) { dialog.showErrorBox('Could not open the file', String(err.message || err)); }
  } else {
    createWindow(filePath);
  }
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
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-as') },
        { type: 'separator' },
        { label: 'Export Pages as Images…', click: send('export-images') },
        { label: 'Export Text…', click: send('export-text') },
        { type: 'separator' },
        { label: 'Document Properties…', accelerator: 'CmdOrCtrl+D', click: send('properties') },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: send('print') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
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
        { label: 'Delete Pages', click: send('delete-pages') },
        { type: 'separator' },
        { label: 'Insert Pages from File…', click: send('insert-file') },
        { label: 'Insert Blank Page', click: send('insert-blank') },
        { label: 'Extract Pages…', click: send('extract-pages') },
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
      ],
    },
    { role: 'windowMenu' },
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
    const pending = st.pendingFile;
    st.pendingFile = null;
    let file = null;
    if (pending) {
      try { file = await readPdfFor(e.sender, pending); addRecent(pending); } catch (err) { file = { error: String(err.message || err), name: path.basename(pending) }; }
    }
    return { platform: process.platform, version: app.getVersion(), file };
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
    st.dirty = !!s.dirty;
    st.hasDoc = !!s.hasDoc;
    win.setTitle(s.title ? `${s.title}${s.dirty && !isMac ? ' •' : ''} - InSys PDF Editor` : 'InSys PDF Editor');
    if (isMac) {
      win.setDocumentEdited(!!s.dirty);
      win.setRepresentedFilename(s.path && st.allowed.has(s.path) ? s.path : '');
    }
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
  ipcMain.handle('open-in-new-window', (e, p) => { if (stateOf(e.sender).allowed.has(p)) createWindow(p); });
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
    if (files.length) files.forEach((f) => createWindow(f)); else createWindow();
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
