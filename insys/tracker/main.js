// InSys Tracker: Electron main process.
// Everything that touches the disk or the operating system lives here. The page
// (app/) runs sandboxed and may only read and write files the user picked, plus
// the workspace files this app made for them.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme, Notification, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const { pathToFileURL } = require('node:url');

const APP_DIR = path.join(__dirname, 'app');
const isMac = process.platform === 'darwin';
const MAX_RECENT = 10;
const EXT = 'istrack';
const VIEWS = [['overview', 'Overview'], ['list', 'List'], ['board', 'Board'], ['timeline', 'Timeline'], ['calendar', 'Calendar'], ['sprints', 'Sprints'], ['workload', 'Workload'], ['reports', 'Reports']];

// Tests point the app at a throwaway folder so they never touch real workspaces.
const TEST_HOME = process.env.INSYS_TRACKER_DATA || '';
if (TEST_HOME) app.setPath('userData', path.join(TEST_HOME, 'data'));

// This app makes no network requests. The engine is given no way to find a server by name, and the
// word lists its spelling checker would otherwise fetch from a Google server (Windows and Linux)
// come from inside the app: see insys/design/js/offline.cjs.
const offline = require('./app/vendor/suite/offline.cjs');
const links = require('./app/vendor/suite/links.cjs');
offline.beforeReady(app, path.join(APP_DIR, 'vendor', 'dictionaries'));

protocol.registerSchemesAsPrivileged([
  { scheme: 'insys', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

// ---- what the app remembers between runs ------------------------------------------
const stateFile = () => path.join(app.getPath('userData'), 'state.json');
function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    return { last: typeof s.last === 'string' ? s.last : null, recent: Array.isArray(s.recent) ? s.recent.filter((p) => typeof p === 'string') : [] };
  } catch { return { last: null, recent: [] }; }
}
function writeState(s) {
  try { fs.mkdirSync(path.dirname(stateFile()), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s)); } catch { /* not fatal */ }
}
function remember(p) {
  const s = readState();
  if (s.last === p && s.recent[0] === p) return;
  writeState({ last: p, recent: [p, ...s.recent.filter((x) => x !== p)].slice(0, MAX_RECENT) });
  try { app.addRecentDocument(p); } catch { /* not on every platform */ }
  buildMenu();
}
function clearRecent() {
  const s = readState();
  writeState({ last: s.last, recent: s.last ? [s.last] : [] });
  try { app.clearRecentDocuments(); } catch { /* ignore */ }
  buildMenu();
}

// ---- the window -----------------------------------------------------------------
let mainWindow = null;
const allowed = new Set();   // files the page may write: chosen in a dialog or made by this app
const backedUp = new Set();  // workspace files already copied to .bak in this run
let win = { dirty: false, closing: false, pendingFile: null };

// The colour of the window behind the page. On Windows a hair of it can show between the menu bar and
// the page, so it is the colour of the app bar (--raised in the suite stylesheet) in the theme in use,
// and it changes with the theme. (InSys PDF Editor 1.3.2 fixed the dark line this used to draw.)
function windowBackground() { return nativeTheme.shouldUseDarkColors ? '#222221' : '#ffffff'; }
function paintWindows() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.setBackgroundColor(windowBackground());
}
nativeTheme.on('updated', paintWindows);

function createWindow(fileToOpen) {
  win = { dirty: false, closing: false, pendingFile: fileToOpen || null };
  mainWindow = new BrowserWindow({
    width: 1440, height: 900, minWidth: 880, minHeight: 540,
    title: 'InSys Tracker',
    backgroundColor: windowBackground(),
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  });
  const w = mainWindow, wc = w.webContents, st = win;
  w.once('ready-to-show', () => w.show());
  w.loadURL('insys://app/index.html');
  // The page never navigates anywhere. A link in a task opens in the browser, after the app has
  // shown where it leads and the person said yes (insys/design/js/links.cjs).
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => { links.open(w, url, { name: 'InSys Tracker' }); return { action: 'deny' }; });
  // The workspace saves itself. If a change is still on its way to disk when the window
  // closes, wait for it (a few seconds at most) instead of asking.
  w.on('close', (e) => {
    if (!st.dirty || st.closing) return;
    e.preventDefault();
    st.closing = true;
    wc.send('menu', 'save-and-close');
    setTimeout(() => { if (!w.isDestroyed()) w.close(); }, 4000);
  });
  w.on('closed', () => { if (mainWindow === w) mainWindow = null; });
  return w;
}

async function readWorkspace(filePath) {
  const data = await fsp.readFile(filePath);
  allowed.add(filePath);
  return { path: filePath, name: path.basename(filePath), data };
}
async function openPath(filePath) {
  filePath = path.resolve(filePath);
  let stat;
  try { stat = await fsp.stat(filePath); } catch { dialog.showErrorBox('Could not open the workspace', `${filePath} is no longer there.`); return; }
  if (!stat.isFile()) return;
  if (!mainWindow) { createWindow(filePath); return; }
  try {
    mainWindow.webContents.send('open-file', await readWorkspace(filePath));
    remember(filePath);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } catch (err) { dialog.showErrorBox('Could not open the workspace', String(err.message || err)); }
}
const fileArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && new RegExp(`\\.${EXT}$`, 'i').test(a));

/** Where new workspaces are kept: a folder in Documents, so they are easy to find and back up. */
function workspaceDir() {
  if (TEST_HOME) return path.join(TEST_HOME, 'workspaces');
  try { return path.join(app.getPath('documents'), 'InSys Tracker'); } catch { return path.join(app.getPath('userData'), 'workspaces'); }
}

// ---- menu -----------------------------------------------------------------------
const send = (action) => () => {
  if (mainWindow) mainWindow.webContents.send('menu', action);
  else if (action === 'open' || action === 'start-empty') createWindow();
};
function buildMenu() {
  const recent = readState().recent.filter((p) => fs.existsSync(p));
  const recentItems = recent.length
    ? [...recent.map((p) => ({ label: path.basename(p), sublabel: p, toolTip: p, click: () => openPath(p) })), { type: 'separator' }, { label: 'Clear Recent', click: clearRecent }]
    : [{ label: 'No recent workspaces', enabled: false }];
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Task…', accelerator: 'CmdOrCtrl+N', click: send('new-task') },
        { label: 'New Project…', accelerator: 'CmdOrCtrl+Shift+N', click: send('new-project') },
        { label: 'Project Templates…', click: send('templates') },
        { type: 'separator' },
        { label: 'Open Workspace…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Open Recent', submenu: recentItems },
        { label: 'New Workspace', click: send('new-workspace') },
        { label: 'Save a Copy As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-copy') },
        { label: isMac ? 'Show Workspace in Finder' : 'Show Workspace File', click: send('show-file') },
        { type: 'separator' },
        { label: 'Bring In Tasks from a File…', click: send('import') },
        { label: 'Export', submenu: [
          { label: 'As CSV…', click: send('export-csv') },
          { label: 'As an Excel Workbook…', click: send('export-xlsx') },
          { label: 'As Calendar Events (.ics)…', click: send('export-ics') },
          { label: 'As Microsoft Project XML…', click: send('export-mspdi') },
        ] },
        { type: 'separator' },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: send('print') },
        { label: 'Save This View as PDF…', click: send('pdf') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // Ctrl+Z undoes typing while the cursor is in a text box, and the last change to the
        // workspace otherwise (the page decides; see the keyboard handler in app/js/main.js).
        { role: 'undo' }, { role: 'redo' },
        { type: 'separator' },
        { label: 'Undo Last Change to the Workspace', click: send('undo') },
        { label: 'Redo Change to the Workspace', click: send('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Search and Commands…', accelerator: 'CmdOrCtrl+K', click: send('palette') },
        { label: 'Filter the Tasks Shown', accelerator: 'CmdOrCtrl+F', click: send('filter') },
      ],
    },
    {
      label: 'View',
      submenu: [
        ...VIEWS.map(([id, label], i) => ({ label, accelerator: `CmdOrCtrl+${i + 1}`, click: send(`view-${id}`) })),
        { type: 'separator' },
        { label: 'Show or Hide Side Panel', accelerator: 'CmdOrCtrl+\\', click: send('toggle-sidebar') },
        { label: 'Theme', submenu: [
          { label: 'Match System', click: send('theme-system') },
          { label: 'Light', click: send('theme-light') },
          { label: 'Dark', click: send('theme-dark') },
        ] },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Workspace',
      submenu: [
        { label: 'People…', click: send('people') },
        { label: 'Labels…', click: send('labels') },
        { label: 'Project Settings…', click: send('project-settings') },
        { label: 'Workspace Settings…', accelerator: 'CmdOrCtrl+,', click: send('settings') },
        { type: 'separator' },
        { label: 'Bin…', click: send('bin') },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Keyboard Shortcuts', click: send('shortcuts') },
        { label: 'About InSys Tracker', click: send('about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC ------------------------------------------------------------------------
const FILTERS = {
  workspace: [{ name: 'InSys Tracker workspace', extensions: [EXT] }],
  import: [{ name: 'Tasks (CSV or Microsoft Project XML)', extensions: ['csv', 'tsv', 'txt', 'xml'] }],
  csv: [{ name: 'CSV file', extensions: ['csv'] }],
  xlsx: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
  ics: [{ name: 'Calendar file', extensions: ['ics'] }],
  xml: [{ name: 'Microsoft Project XML', extensions: ['xml'] }],
  pdf: [{ name: 'PDF document', extensions: ['pdf'] }],
};
const filtersFor = (kind) => FILTERS[kind] || FILTERS.workspace;
const cleanName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 120).trim() || 'Workspace';

/** Writes to a temporary file first, then renames it over the target, so a crash or a full disk cannot leave half a file. */
async function writeAtomic(filePath, buffer) {
  const tmp = `${filePath}.insys-${process.pid}-${Date.now()}.tmp`;
  try { await fsp.writeFile(tmp, buffer); await fsp.rename(tmp, filePath); } catch (err) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw err; }
}

function registerIpc() {
  const fromMain = (e) => mainWindow && e.sender === mainWindow.webContents;

  ipcMain.handle('ready', async () => {
    let pending = win.pendingFile;
    win.pendingFile = null;
    // With nothing asked for, carry on with the workspace that was open last time.
    if (!pending) { const last = readState().last; if (last && fs.existsSync(last)) pending = last; }
    let file = null;
    if (pending) {
      try { file = await readWorkspace(pending); remember(pending); } catch (err) { file = { error: String(err.message || err), name: path.basename(pending) }; }
    }
    return { platform: process.platform, version: app.getVersion(), file };
  });

  ipcMain.handle('open-dialog', async (e, opts = {}) => {
    if (!fromMain(e)) return [];
    const kind = opts.kind === 'import' ? 'import' : 'workspace';
    const res = await dialog.showOpenDialog(mainWindow, { title: opts.title || 'Open', properties: ['openFile'], filters: filtersFor(kind), defaultPath: kind === 'workspace' && fs.existsSync(workspaceDir()) ? workspaceDir() : undefined });
    if (res.canceled) return [];
    const out = [];
    for (const p of res.filePaths) {
      const data = await fsp.readFile(p);
      if (kind === 'workspace') { allowed.add(p); remember(p); } // an imported file is only read
      out.push({ path: kind === 'workspace' ? p : null, name: path.basename(p), data });
    }
    return out;
  });

  ipcMain.handle('save-dialog', async (e, opts = {}) => {
    if (!fromMain(e)) return null;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: opts.title || 'Save',
      defaultPath: opts.defaultPath ? path.join(app.getPath('documents'), cleanName(opts.defaultPath)) : undefined,
      filters: filtersFor(opts.kind),
    });
    if (res.canceled || !res.filePath) return null;
    allowed.add(res.filePath);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });

  ipcMain.handle('create-workspace', async (e, name) => {
    if (!fromMain(e)) throw new Error('Not allowed.');
    const dir = workspaceDir();
    await fsp.mkdir(dir, { recursive: true });
    const base = cleanName(name);
    let p = path.join(dir, `${base}.${EXT}`);
    for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base} ${i}.${EXT}`);
    await fsp.writeFile(p, '', { flag: 'wx' }); // claim the name; the page fills it in at once
    allowed.add(p);
    backedUp.add(p);
    remember(p);
    return { path: p, name: path.basename(p) };
  });

  ipcMain.handle('write-file', async (e, filePath, data, opts = {}) => {
    if (!fromMain(e)) throw new Error('Not allowed.');
    if (typeof filePath !== 'string' || !allowed.has(filePath)) throw new Error('This file was not chosen in a file dialog.');
    const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const isWorkspace = new RegExp(`\\.${EXT}$`, 'i').test(filePath);
    // Before the first save of a run, keep the workspace as it was: one step back if anything goes wrong.
    if (isWorkspace && !backedUp.has(filePath)) {
      backedUp.add(filePath);
      try { if ((await fsp.stat(filePath)).size > 0) await fsp.copyFile(filePath, `${filePath}.bak`); } catch { /* nothing to back up */ }
    }
    await writeAtomic(filePath, buffer);
    if (isWorkspace && opts.recent) remember(filePath);
    return true;
  });

  ipcMain.handle('set-state', (e, s = {}) => {
    if (!fromMain(e)) return;
    win.dirty = !!s.dirty;
    mainWindow.setTitle(s.title ? `${String(s.title).slice(0, 120)} - InSys Tracker` : 'InSys Tracker');
    if (isMac) {
      mainWindow.setDocumentEdited(!!s.dirty);
      mainWindow.setRepresentedFilename(s.path && allowed.has(s.path) ? s.path : '');
    }
  });
  // The theme chosen in the app also sets how the system treats its windows (title bar, menus), and
  // the colour of the window behind the page, so that a light window never shows a dark edge.
  ipcMain.handle('set-theme', (_e, theme) => {
    if (!['system', 'light', 'dark'].includes(theme)) return;
    nativeTheme.themeSource = theme;
    paintWindows();
  });
  ipcMain.handle('close-now', (e) => { if (fromMain(e)) { win.closing = true; mainWindow.close(); } });
  ipcMain.handle('show-in-folder', (e, p) => { if (fromMain(e) && allowed.has(p)) shell.showItemInFolder(p); });
  ipcMain.handle('print', (e) => new Promise((resolve) => { e.sender.print({ printBackground: true }, (ok, reason) => resolve({ ok, reason })); }));
  ipcMain.handle('save-pdf', async (e, opts = {}) => {
    if (!fromMain(e)) return null;
    const res = await dialog.showSaveDialog(mainWindow, { title: 'Save as PDF', defaultPath: path.join(app.getPath('documents'), cleanName(opts.defaultPath || 'Tracker.pdf')), filters: FILTERS.pdf });
    if (res.canceled || !res.filePath) return null;
    const pdf = await e.sender.printToPDF({ printBackground: true, landscape: true, pageSize: 'A4' });
    await writeAtomic(res.filePath, pdf);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });
  ipcMain.handle('notify', (e, note = {}) => {
    if (!fromMain(e) || !Notification.isSupported()) return false;
    const n = new Notification({ title: String(note.title || 'InSys Tracker').slice(0, 80), body: String(note.body || '').slice(0, 240) });
    n.on('click', () => {
      if (!mainWindow) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show(); mainWindow.focus();
      if (typeof note.taskId === 'string') mainWindow.webContents.send('open-task', note.taskId.slice(0, 60));
    });
    n.show();
    return true;
  });
  // The name this computer knows its user by, to put on the first workspace. It never leaves the computer.
  ipcMain.handle('user-name', () => {
    try { const n = os.userInfo().username || ''; return n ? n[0].toUpperCase() + n.slice(1, 40) : ''; } catch { return ''; }
  });
  ipcMain.handle('open-external', (e, url) => (fromMain(e) ? links.open(mainWindow, url, { name: 'InSys Tracker' }) : false));
}

// ---- app lifecycle ------------------------------------------------------------
let queuedFiles = [];
app.on('open-file', (e, filePath) => { // macOS: double-click in Finder, drag to the Dock
  e.preventDefault();
  if (app.isReady()) openPath(filePath); else queuedFiles.push(filePath);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    const files = fileArgs(argv).map((a) => path.resolve(cwd, a));
    if (files.length) openPath(files[0]);
    else {
      const w = mainWindow || createWindow();
      if (w.isMinimized()) w.restore();
      w.focus();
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
    if (process.platform === 'win32') app.setAppUserModelId('com.insys.tracker'); // so notifications carry the app's name
    registerIpc();
    buildMenu();
    const files = [...queuedFiles, ...fileArgs(process.argv).map((a) => path.resolve(a))];
    queuedFiles = [];
    createWindow(files[0]);
    app.on('activate', () => { if (!mainWindow) createWindow(); });
  });

  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
  // No page in this app may ask for camera, microphone, location and so on.
  app.on('web-contents-created', (_e, contents) => {
    contents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    // and none may be told it already has one (devices, sensors, screens): asked or not, the answer is no
    contents.session.setPermissionCheckHandler(() => false);
  });
}
