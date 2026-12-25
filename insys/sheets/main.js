// InSys Sheets: Electron main process.
// Everything that touches the disk or the operating system lives here. The
// page (app/) runs sandboxed and may only read and write files the user picked.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme, clipboard, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const APP_DIR = path.join(__dirname, 'app');
const isMac = process.platform === 'darwin';

// This app makes no network requests. The engine is given no way to find a server by name, and the
// word lists its spelling checker would otherwise fetch from a Google server (Windows and Linux)
// come from inside the app: see insys/design/js/offline.cjs.
const offline = require('./app/vendor/suite/offline.cjs');
const links = require('./app/vendor/suite/links.cjs');
offline.beforeReady(app, path.join(APP_DIR, 'vendor', 'dictionaries'));
const MAX_RECENT = 12;

protocol.registerSchemesAsPrivileged([
  { scheme: 'insys', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

// ---- per-window state -------------------------------------------------------
const winState = new Map(); // webContents.id -> { allowed:Set<string>, dirty, pendingFile, closing, pristine }
const stateOf = (wc) => {
  if (!winState.has(wc.id)) winState.set(wc.id, { allowed: new Set(), dirty: false, pendingFile: null, closing: false, pristine: false });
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
// The colour of the window behind the page. On Windows a hair of it can show between the menu bar and
// the page, so it is the colour of the app bar (--raised in the suite stylesheet) in the theme in use,
// and it changes with the theme. (InSys PDF Editor 1.3.2 fixed the dark line this used to draw.)
function windowBackground() { return nativeTheme.shouldUseDarkColors ? '#222221' : '#ffffff'; }
function paintWindows() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.setBackgroundColor(windowBackground());
}
nativeTheme.on('updated', paintWindows);

function createWindow(fileToOpen) {
  const win = new BrowserWindow({
    width: 1400, height: 880, minWidth: 760, minHeight: 480,
    title: 'InSys Sheets',
    backgroundColor: windowBackground(),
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

  // The page never navigates anywhere. A link in a cell opens in the browser, after the app has
  // shown where it leads and the person said yes (insys/design/js/links.cjs).
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    links.open(win, url, { name: 'InSys Sheets' });
    return { action: 'deny' };
  });

  win.on('close', (e) => {
    if (!st.dirty || st.closing) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2,
      message: 'Do you want to save the changes you made to this workbook?',
      detail: "Your changes will be lost if you don't save them.",
    });
    if (choice === 0) wc.send('menu', 'save-and-close');
    else if (choice === 1) { st.closing = true; win.close(); }
  });
  win.on('closed', () => winState.delete(id));
  return win;
}

function windowForOpen() {
  // Reuse a window that still holds an untouched new workbook; otherwise open a new one.
  for (const win of BrowserWindow.getAllWindows()) {
    const st = winState.get(win.webContents.id);
    if (st && st.pristine && !st.dirty && !st.pendingFile) return win;
  }
  return null;
}

async function readFileFor(wc, filePath) {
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
      win.webContents.send('open-file', await readFileFor(win.webContents, filePath));
      addRecent(filePath);
      win.focus();
    } catch (err) { dialog.showErrorBox('Could not open the file', String(err.message || err)); }
  } else {
    createWindow(filePath);
  }
}

const fileArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && /\.(xlsx|xlsm|csv|tsv)$/i.test(a));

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
        { label: 'New', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Open Recent', submenu: recentItems },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-as') },
        { label: 'Export Sheet as CSV…', click: send('export-csv') },
        { type: 'separator' },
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
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { label: 'Paste Values Only', click: send('paste-values') },
        { label: 'Paste Special…', click: send('paste-special') },
        { type: 'separator' },
        { label: 'Clear Contents', click: send('clear-contents') },
        { label: 'Clear Formats', click: send('clear-formats') },
        { type: 'separator' },
        { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: send('find') },
        { label: 'Replace…', accelerator: isMac ? 'Cmd+Alt+F' : 'Ctrl+H', click: send('replace') },
      ],
    },
    {
      label: 'Insert',
      submenu: [
        { label: 'Chart…', click: send('chart') },
        { label: 'Pivot Table…', click: send('pivot') },
        { label: 'Function…', click: send('insert-function') },
        { label: 'Link…', click: send('link') },
        { type: 'separator' },
        { label: 'Row Above', click: send('insert-row-above') },
        { label: 'Row Below', click: send('insert-row-below') },
        { label: 'Column Left', click: send('insert-col-left') },
        { label: 'Column Right', click: send('insert-col-right') },
        { type: 'separator' },
        { label: 'New Sheet', click: send('add-sheet') },
      ],
    },
    {
      label: 'Format',
      submenu: [
        { label: 'Format Cells…', click: send('format-cells') },
        { label: 'New Conditional Rule…', click: send('cond-new') },
        { label: 'Manage Conditional Rules…', click: send('cond-manage') },
        { type: 'separator' },
        { label: 'Row Height…', click: send('row-height') },
        { label: 'Column Width…', click: send('col-width') },
        { label: 'Fit Column Width', click: send('fit-cols') },
        { type: 'separator' },
        { label: 'Hide Rows', click: send('hide-rows') },
        { label: 'Show Hidden Rows', click: send('show-rows') },
        { label: 'Hide Columns', click: send('hide-cols') },
        { label: 'Show Hidden Columns', click: send('show-cols') },
      ],
    },
    {
      label: 'Data',
      submenu: [
        { label: 'Sort…', click: send('sort-custom') },
        { label: 'Sort A to Z', click: send('sort-az') },
        { label: 'Sort Z to A', click: send('sort-za') },
        { label: 'Filter', click: send('filter') },
        { type: 'separator' },
        { label: 'Edit Pivot Table…', click: send('pivot-edit') },
        { label: 'Refresh Pivot Tables', click: send('pivot-refresh') },
        { type: 'separator' },
        { label: 'Data Validation…', click: send('validation') },
        { label: 'Remove Duplicates…', click: send('remove-duplicates') },
        { label: 'Text to Columns…', click: send('text-to-columns') },
        { type: 'separator' },
        { label: 'Delete a Range of Rows…', click: send('delete-row-range') },
        { label: 'Delete a Range of Columns…', click: send('delete-col-range') },
        { type: 'separator' },
        { label: 'Named Ranges…', click: send('names') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: send('zoom-in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: send('zoom-out') },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: send('zoom-actual') },
        { type: 'separator' },
        { label: 'Freeze Top Row', click: send('freeze-row') },
        { label: 'Freeze First Column', click: send('freeze-col') },
        { label: 'Freeze Up to This Cell', click: send('freeze-here') },
        { label: 'Unfreeze', click: send('unfreeze') },
        { label: 'Show or Hide Gridlines', click: send('gridlines') },
        { type: 'separator' },
        { label: 'Show or Hide Side Panel', click: send('toggle-sidebar') },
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
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Keyboard Shortcuts', click: send('shortcuts') },
        { label: 'About InSys Sheets', click: send('about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC ------------------------------------------------------------------------
const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
const FILTERS = {
  sheet: [{ name: 'Spreadsheets', extensions: ['xlsx', 'xlsm', 'csv', 'tsv', 'txt'] }],
  xlsx: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
  csv: [{ name: 'CSV file', extensions: ['csv'] }],
};
const filtersFor = (kind) => FILTERS[kind] || FILTERS.sheet;
const cleanName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 200) || 'file';

function registerIpc() {
  ipcMain.handle('ready', async (e) => {
    const st = stateOf(e.sender);
    const pending = st.pendingFile;
    st.pendingFile = null;
    let file = null;
    if (pending) {
      try { file = await readFileFor(e.sender, pending); addRecent(pending); } catch (err) { file = { error: String(err.message || err), name: path.basename(pending) }; }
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
      stateOf(e.sender).allowed.add(p);
      addRecent(p);
      out.push({ path: p, name: path.basename(p), data });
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
  // so a crash or a full disk cannot leave a half-written workbook behind.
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
    if (opts.recent !== false) addRecent(filePath);
    return true;
  });

  ipcMain.handle('set-state', (e, s = {}) => {
    const win = winOf(e);
    if (!win) return;
    const st = stateOf(e.sender);
    st.dirty = !!s.dirty;
    st.pristine = !s.dirty && !s.path;
    win.setTitle(s.title ? `${s.title}${s.dirty && !isMac ? ' •' : ''} - InSys Sheets` : 'InSys Sheets');
    if (isMac) {
      win.setDocumentEdited(!!s.dirty);
      win.setRepresentedFilename(s.path && st.allowed.has(s.path) ? s.path : '');
    }
  });

  // The theme chosen in the app also sets how the system treats its windows (title bar, menus), and
  // the colour of the window behind the page, so that a light window never shows a dark edge.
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
    if (st.allowed.has(p)) shell.showItemInFolder(p);
  });
  ipcMain.handle('print', (e) => new Promise((resolve) => {
    e.sender.print({ printBackground: true }, (ok, reason) => resolve({ ok, reason }));
  }));
  ipcMain.handle('open-in-new-window', (e, p) => { if (stateOf(e.sender).allowed.has(p)) createWindow(p); });
  ipcMain.handle('new-window', () => { createWindow(); });
  // Copy and paste from the menus go through here, because the page itself is not given clipboard permission.
  ipcMain.handle('clipboard-read', () => clipboard.readText());
  ipcMain.handle('clipboard-write', (_e, text) => { clipboard.writeText(String(text ?? '').slice(0, 20000000)); return true; });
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
    const files = fileArgs(argv).map((a) => path.resolve(cwd, a));
    if (files.length) files.forEach(openPath);
    else {
      const win = BrowserWindow.getAllWindows()[0] || createWindow();
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    // requests to web addresses are cancelled, and spelling is checked with the word lists inside the app
    offline.whenReady(app, session.defaultSession);
    protocol.handle('insys', (request) => {
      const url = new URL(request.url);
      if (url.host !== 'app') return new Response('Not found', { status: 404 });
      const file = path.normalize(path.join(APP_DIR, decodeURIComponent(url.pathname)));
      if (!file.startsWith(APP_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    registerIpc();
    buildMenu();
    const files = [...queuedFiles, ...fileArgs(process.argv).map((a) => path.resolve(a))];
    queuedFiles = [];
    if (files.length) files.forEach((f) => createWindow(f)); else createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
  // No page in this app may ask for camera, microphone, location and so on.
  app.on('web-contents-created', (_e, contents) => {
    contents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    // and none may be told it already has one (devices, sensors, screens): asked or not, the answer is no
    contents.session.setPermissionCheckHandler(() => false);
  });
}
