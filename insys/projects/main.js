// InSys Projects: Electron main process.
// Everything that touches the disk or the operating system lives here. The page (app/) runs
// sandboxed and may only read and write files the user picked.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');

const APP_DIR = path.join(__dirname, 'app');
const isMac = process.platform === 'darwin';
const MAX_RECENT = 12;
const NAME = 'InSys Projects';
const OPENS = /\.(isproj|xml|xer|mpp|mpt|mpx|pmxml)$/i;

// Tests point the app at a throwaway folder so they never touch the real list of recent files.
const TEST_HOME = process.env.INSYS_PROJECTS_DATA || '';
if (TEST_HOME) app.setPath('userData', path.join(TEST_HOME, 'data'));

// This app makes no network requests. The engine is given no way to find a server by name, and the
// word lists its spelling checker would otherwise fetch from a Google server (Windows and Linux)
// come from inside the app: see insys/design/js/offline.cjs.
const offline = require('./app/vendor/suite/offline.cjs');
const links = require('./app/vendor/suite/links.cjs');
offline.beforeReady(app, path.join(APP_DIR, 'vendor', 'dictionaries'));

// The app makes no network requests of its own. These stop the browser engine's background ones as well
// (it would otherwise look for updates to its own components).
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-background-networking');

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
// the page, so it is the colour of the top row (--raised in the suite stylesheet) in the theme in use,
// and it changes with the theme. (InSys PDF Editor 1.3.2 fixed the dark line this used to draw.)
function windowBackground() { return nativeTheme.shouldUseDarkColors ? '#222221' : '#ffffff'; }
function paintWindows() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.setBackgroundColor(windowBackground());
}
nativeTheme.on('updated', paintWindows);

function createWindow(fileToOpen) {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 760, minHeight: 480,
    title: NAME,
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

  // The page never navigates anywhere. A link opens in the browser, after the app has shown
  // where it leads and the person said yes (insys/design/js/links.cjs).
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    links.open(win, url, { name: 'InSys Projects' });
    return { action: 'deny' };
  });

  win.on('close', (e) => {
    if (!st.dirty || st.closing) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2,
      message: 'Do you want to save the changes you made to this project?',
      detail: "Your changes will be lost if you don't save them.",
    });
    if (choice === 0) wc.send('menu', 'save-and-close');
    else if (choice === 1) { st.closing = true; win.close(); }
  });
  win.on('closed', () => winState.delete(id));
  return win;
}

function windowForOpen() {
  // Reuse a window that still shows the start card or an untouched new project; otherwise open a new one.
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
      win.focus();
    } catch (err) { dialog.showErrorBox('Could not open the file', String(err.message || err)); }
  } else {
    createWindow(filePath);
  }
}

const fileArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && OPENS.test(a));

// ---- the file reader ----------------------------------------------------------
// Microsoft Project .mpp files and Primavera P6 XML are read by a small Java program that ships with the
// app (reader/README.md): it turns such a file into Microsoft Project XML or Primavera XER, which the page
// reads itself. It runs on its own trimmed Java runtime, so nothing needs to be installed, and it is
// started only when such a file is opened or written.
const READER_FORMATS = new Set(['mspdi', 'xer', 'pmxml']);
const READER_TIME = 180000; // milliseconds a file may take
const launch = require('./reader/launch.cjs');
const readerPaths = () => launch.readerPaths(app.isPackaged ? path.join(process.resourcesPath, 'reader') : path.join(__dirname, 'reader', 'dist'), { packaged: app.isPackaged });
function runReader(java, args, cwd) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(java, args, { cwd, env: launch.javaEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) { resolve({ ok: false, code: 'failed', error: String(err.message || err) }); return; }
    let out = '', err = '', done = false;
    const finish = (res) => { if (done) return; done = true; clearTimeout(timer); resolve(res); };
    const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } finish({ ok: false, code: 'timeout' }); }, READER_TIME);
    child.stdout.on('data', (d) => { if (out.length < 64e6) out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { if (err.length < 20000) err += d.toString('utf8'); });
    child.on('error', (e) => finish({ ok: false, code: 'failed', error: String(e.message || e) }));
    child.on('close', () => {
      finish(launch.readAnswer(out) || { ok: false, code: 'failed', error: err.trim().split(/\r?\n/).filter((l) => !/^Picked up /.test(l)).slice(0, 3).join(' ').slice(0, 400) });
    });
  });
}
/** Turn a file's bytes into another format: { ok: true, info, data } or { ok: false, code, error }. */
async function convertFile(req = {}) {
  const to = String(req.to || '');
  if (!READER_FORMATS.has(to) || !req.data) return { ok: false, code: 'usage' };
  const { lib, java } = readerPaths();
  if (!fs.existsSync(java) || !fs.existsSync(path.join(lib, 'insys-reader.jar'))) return { ok: false, code: 'missing', built: app.isPackaged };
  const dir = await fsp.mkdtemp(path.join(app.getPath('temp'), 'insys-projects-'));
  try {
    const ext = path.extname(cleanName(req.name || '')).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8);
    const src = path.join(dir, `in${ext}`), out = path.join(dir, 'out');
    await fsp.writeFile(src, Buffer.from(req.data.buffer, req.data.byteOffset, req.data.byteLength));
    // a second file: the project's baseline, to go into a Primavera XML file beside the project
    const extra = [];
    if (req.baseline && to === 'pmxml') {
      const base = path.join(dir, 'baseline.xer');
      await fsp.writeFile(base, Buffer.from(req.baseline.buffer, req.baseline.byteOffset, req.baseline.byteLength));
      extra.push('--baseline', base);
    }
    const answer = await runReader(java, launch.javaArgs(lib, ['--in', src, '--out', out, '--to', to, ...extra]), dir);
    if (!answer.ok) return { ok: false, code: String(answer.code || 'failed'), error: String(answer.error || '').slice(0, 400) };
    return { ok: true, info: answer, data: await fsp.readFile(out) };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- menu ---------------------------------------------------------------------
const send = (action) => (_item, fromWindow) => {
  const win = fromWindow || BrowserWindow.getFocusedWindow();
  if (win) win.webContents.send('menu', action);
  else if (action === 'open' || action === 'new') { createWindow(); }
};
const item = (label, action, accelerator) => ({ label, click: send(action), ...(accelerator ? { accelerator } : {}) });
const sep = { type: 'separator' };

function buildMenu() {
  const recent = readRecent().filter((p) => fs.existsSync(p));
  const recentItems = recent.length
    ? [...recent.map((p) => ({ label: path.basename(p), sublabel: p, toolTip: p, click: () => openPath(p) })), sep, { label: 'Clear Recent', click: clearRecent }]
    : [{ label: 'No recent files', enabled: false }];
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: () => createWindow() },
        item('Open…', 'open', 'CmdOrCtrl+O'),
        { label: 'Open Recent', submenu: recentItems },
        sep,
        item('Save', 'save', 'CmdOrCtrl+S'),
        item('Save As…', 'save-as', 'CmdOrCtrl+Shift+S'),
        { label: 'Export', submenu: [
          item('Microsoft Project XML…', 'export-mspdi'),
          item('Primavera XER…', 'export-xer'),
          item('Primavera P6 XML…', 'export-pmxml'),
          item('Baseline as Primavera XER…', 'export-xer-baseline'),
          item('This Table as CSV…', 'export-csv'),
          item('PDF…', 'export-pdf'),
        ] },
        sep,
        item('Print…', 'print', 'CmdOrCtrl+P'),
        sep,
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        item('Undo', 'undo', 'CmdOrCtrl+Z'),
        item('Redo', 'redo', isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y'),
        sep,
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        sep,
        item('Find a Task…', 'find', 'CmdOrCtrl+F'),
        item('Go to a Date…', 'goto-date'),
      ],
    },
    {
      label: 'Task',
      submenu: [
        item('New Task', 'new-task', 'Insert'),
        item('New Milestone', 'new-milestone'),
        item('Delete Task', 'delete-task'),
        sep,
        item('Indent', 'indent', 'Alt+Shift+Right'),
        item('Outdent', 'outdent', 'Alt+Shift+Left'),
        item('Move Up', 'move-up'),
        item('Move Down', 'move-down'),
        sep,
        item('Link Tasks', 'link', 'CmdOrCtrl+L'),
        item('Unlink Tasks', 'unlink', 'CmdOrCtrl+Shift+L'),
        sep,
        { label: 'Mark Complete', submenu: [item('0%', 'pct-0'), item('25%', 'pct-25'), item('50%', 'pct-50'), item('75%', 'pct-75'), item('100%', 'pct-100')] },
        item('Assign Resources…', 'assign'),
        item('Task Information…', 'task-info', 'Shift+F2'),
        item('Scroll to Task', 'scroll-to-task'),
      ],
    },
    {
      label: 'Project',
      submenu: [
        item('Project Information…', 'project-info'),
        item('Working Time and Calendars…', 'calendars'),
        sep,
        item('Set Baseline…', 'baseline'),
        item('Update Project…', 'update-project'),
        sep,
        item('Level Resources…', 'level'),
        item('Clear Leveling', 'clear-leveling'),
        sep,
        item('New Resource', 'new-resource'),
      ],
    },
    {
      label: 'View',
      submenu: [
        item('Gantt Chart', 'view-gantt', 'CmdOrCtrl+1'),
        item('Tracking Gantt', 'view-tracking', 'CmdOrCtrl+2'),
        item('Network Diagram', 'view-network', 'CmdOrCtrl+3'),
        item('Task Usage', 'view-task-usage', 'CmdOrCtrl+4'),
        item('Resource Sheet', 'view-resources', 'CmdOrCtrl+5'),
        item('Resource Usage', 'view-resource-usage', 'CmdOrCtrl+6'),
        item('Resource Graph', 'view-graph', 'CmdOrCtrl+7'),
        item('Reports', 'view-reports', 'CmdOrCtrl+8'),
        sep,
        item('Zoom In', 'zoom-in', 'CmdOrCtrl+='),
        item('Zoom Out', 'zoom-out', 'CmdOrCtrl+-'),
        item('Fit the Whole Project', 'zoom-fit', 'CmdOrCtrl+0'),
        item('Go to Today', 'goto-today'),
        sep,
        item('Columns…', 'columns'),
        { label: 'Theme', submenu: [item('Match System', 'theme-system'), item('Light', 'theme-light'), item('Dark', 'theme-dark')] },
        sep,
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        item('Keyboard Shortcuts', 'shortcuts'),
        item(`About ${NAME}`, 'about'),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC ------------------------------------------------------------------------
const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
const FILTERS = {
  open: [
    { name: 'Project files', extensions: ['isproj', 'mpp', 'mpt', 'mpx', 'xml', 'xer', 'pmxml'] },
    { name: 'InSys Projects plan', extensions: ['isproj'] },
    { name: 'Microsoft Project', extensions: ['mpp', 'mpt', 'mpx', 'xml'] },
    { name: 'Primavera', extensions: ['xer', 'xml', 'pmxml'] },
    { name: 'All files', extensions: ['*'] },
  ],
  isproj: [{ name: 'InSys Projects plan', extensions: ['isproj'] }],
  mspdi: [{ name: 'Microsoft Project XML', extensions: ['xml'] }],
  xer: [{ name: 'Primavera XER', extensions: ['xer'] }],
  pmxml: [{ name: 'Primavera P6 XML', extensions: ['xml'] }],
  csv: [{ name: 'CSV file', extensions: ['csv'] }],
  pdf: [{ name: 'PDF', extensions: ['pdf'] }],
};
const filtersFor = (kind) => FILTERS[kind] || FILTERS.open;
const cleanName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 200) || 'file';
const PAPER = new Set(['A4', 'A3', 'Letter', 'Legal', 'Tabloid']);

// Writes go to a temporary file first and are then renamed over the target,
// so a crash or a full disk cannot leave a half-written project behind.
async function writeAtomic(filePath, data) {
  const tmp = `${filePath}.insys-${process.pid}-${Date.now()}.tmp`;
  try {
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, filePath);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

function registerIpc() {
  ipcMain.handle('ready', async (e) => {
    const st = stateOf(e.sender);
    const pending = st.pendingFile;
    st.pendingFile = null;
    let file = null;
    if (pending) {
      try { file = await readFileFor(e.sender, pending); } catch (err) { file = { error: String(err.message || err), name: path.basename(pending) }; }
    }
    return { platform: process.platform, version: app.getVersion(), file };
  });

  ipcMain.handle('open-dialog', async (e, opts = {}) => {
    const res = await dialog.showOpenDialog(winOf(e), { title: opts.title || 'Open', properties: ['openFile'], filters: filtersFor(opts.kind) });
    if (res.canceled || !res.filePaths.length) return [];
    const p = res.filePaths[0];
    const data = await fsp.readFile(p);
    stateOf(e.sender).allowed.add(p);
    return [{ path: p, name: path.basename(p), data }];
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

  ipcMain.handle('write-file', async (e, filePath, data, opts = {}) => {
    const st = stateOf(e.sender);
    if (!st.allowed.has(filePath)) throw new Error('This file was not chosen in a file dialog.');
    await writeAtomic(filePath, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    if (opts.recent !== false) addRecent(filePath);
    return true;
  });

  // The page says so once a file it was handed turned out to be a project: only then is it a recent file.
  ipcMain.handle('opened', (e, p) => { if (typeof p === 'string' && stateOf(e.sender).allowed.has(p)) addRecent(p); });

  ipcMain.handle('set-state', (e, s = {}) => {
    const win = winOf(e);
    if (!win) return;
    const st = stateOf(e.sender);
    st.dirty = !!s.dirty;
    st.pristine = !!s.pristine;
    win.setTitle(s.title ? `${String(s.title).slice(0, 200)}${s.dirty && !isMac ? ' •' : ''} - ${NAME}` : NAME);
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
  ipcMain.handle('show-in-folder', (e, p) => { if (stateOf(e.sender).allowed.has(p)) shell.showItemInFolder(p); });
  ipcMain.handle('print', (e) => new Promise((resolve) => {
    e.sender.print({ printBackground: true }, (ok, reason) => resolve({ ok, reason }));
  }));
  // The page lays itself out for paper (see app/js/print.js); the paper size comes from its own page rule.
  ipcMain.handle('save-pdf', async (e, opts = {}) => {
    const res = await dialog.showSaveDialog(winOf(e), { title: 'Save as PDF', defaultPath: path.join(app.getPath('documents'), cleanName(opts.defaultPath || 'Project.pdf')), filters: FILTERS.pdf });
    if (res.canceled || !res.filePath) return null;
    const pdf = await e.sender.printToPDF({
      printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 },
      pageSize: PAPER.has(opts.paper) ? opts.paper : 'A4', landscape: opts.landscape !== false,
    });
    await writeAtomic(res.filePath, pdf);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });
  ipcMain.handle('convert', (_e, req) => convertFile(req));
  ipcMain.handle('new-window', () => { createWindow(); });
  ipcMain.handle('open-recent', (e, p) => { if (typeof p === 'string' && readRecent().includes(p)) openPath(p); });
  ipcMain.handle('recent', () => readRecent().filter((p) => fs.existsSync(p)).map((p) => ({ path: p, name: path.basename(p) })));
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
