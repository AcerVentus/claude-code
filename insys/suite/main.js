// InSys Suite: one program that holds every InSys app.
//
// Started with nothing, it shows the home window, which starts the apps. Started with
// --insys-app=<id> (the Start menu shortcuts, the home window and the Dock menu do that), it is
// that app: the app's own main.js runs in this process, unchanged, under the app's own name,
// version, icon and data folder, so an app in the suite behaves as it does installed by itself
// and finds the same settings and recovery files. Started with a file, it starts the app the
// file belongs to and gets out of the way.
//
// Each app runs in a process of its own. They share this program (one copy of the engine on
// the disk), nothing else.
'use strict';
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const registry = require('./registry.cjs');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
const argv = process.argv.slice(app.isPackaged ? 1 : 2);
const APP_FLAG = '--insys-app=';

// Icons the system needs as files of their own (taskbar, Dock, shortcuts): beside the program
// when installed, in this folder when run from source.
const iconDir = app.isPackaged ? path.join(process.resourcesPath, 'icons') : path.join(__dirname, 'icons');
const iconFile = (id, ext) => path.join(iconDir, `${id}.${ext}`);

// Tests follow what the suite does through a file: one line for every app it starts and for
// every app that opens its first window. Nothing is written unless a test names the file.
const TRACE = process.env.INSYS_SUITE_TRACE || '';
function trace(entry) {
  if (!TRACE) return;
  try { fs.appendFileSync(TRACE, `${JSON.stringify({ ...entry, pid: process.pid })}\n`); } catch { /* a test's file; not the app's concern */ }
}

/** Start an app of the suite as a process of its own, with the files it should open. */
function launch(id, files = []) {
  const def = registry.byId(id);
  if (!def) return false;
  const args = [...(app.isPackaged ? [] : [app.getAppPath()]), `${APP_FLAG}${def.id}`];
  // a system that cannot use the engine's sandbox (some Linux setups) was told so for this process too
  if (process.argv.includes('--no-sandbox')) args.push('--no-sandbox');
  args.push(...files);
  const env = { ...process.env };
  delete env.INSYS_SUITE_APP;
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', env });
    child.on('error', () => {});
    child.unref();
    trace({ event: 'launch', id: def.id, files, child: child.pid });
    return true;
  } catch { return false; }
}

/** Files named on a command line, as full paths. Switches and names that are not files are left out. */
function filesIn(args, cwd = process.cwd()) {
  const out = [];
  for (const a of args) {
    if (!a || a.startsWith('-')) continue;
    const p = path.resolve(cwd, a);
    try { if (fs.statSync(p).isFile()) out.push(p); } catch { /* not a file */ }
  }
  return out;
}
/** Hand each file to the app it belongs to. Returns how many found one. */
function openFiles(files) {
  let n = 0;
  for (const file of files) {
    const owner = registry.forFile(file);
    if (owner && launch(owner.id, [file])) n++;
  }
  return n;
}

const named = (argv.find((a) => a.startsWith(APP_FLAG)) || '').slice(APP_FLAG.length) || process.env.INSYS_SUITE_APP || '';
const chosen = registry.byId(named);
if (chosen) runApp(chosen); else runHome();

// ---- one of the apps ------------------------------------------------------------------
function runApp(def) {
  // The app's own name decides its data folder (the same one it uses when installed by itself),
  // and with that its single-instance lock: one running copy of each app, not of the suite.
  app.setName(def.name);
  app.getVersion = () => def.version;
  if (isWin) app.setAppUserModelId(def.appId);

  // Its own icon on its windows, and on Windows its own place on the taskbar: pinned there, it
  // starts this app again, not the home window.
  app.on('browser-window-created', (_e, w) => {
    try {
      if (isWin) {
        w.setIcon(iconFile(def.id, 'ico'));
        w.setAppDetails({ appId: def.appId, appIconPath: iconFile(def.id, 'ico'), appIconIndex: 0, relaunchCommand: `"${process.execPath}" ${APP_FLAG}${def.id}`, relaunchDisplayName: def.name });
      } else if (!isMac) w.setIcon(iconFile(def.id, 'png'));
    } catch { /* an icon is not worth a failed start */ }
  });
  app.once('browser-window-created', () => trace({ event: 'window', id: def.id, name: app.getName(), version: app.getVersion(), userData: app.getPath('userData') }));
  if (isMac) app.whenReady().then(() => { try { app.dock.setIcon(iconFile(def.id, 'png')); } catch { /* keeps the suite's icon */ } });

  // macOS hands a file that was double-clicked to whichever part of the suite is running. A file
  // of another app goes on to that app; this one never sees it.
  const on = app.on.bind(app);
  const guard = (listener) => function openFile(event, file) {
    const owner = registry.forFile(file);
    if (owner && owner.id !== def.id) { event.preventDefault(); launch(owner.id, [file]); return undefined; }
    return listener.call(this, event, file);
  };
  app.on = app.addListener = (name, listener) => on(name, name === 'open-file' ? guard(listener) : listener);

  require(path.join(__dirname, 'apps', def.id, 'main.js'));
}

// ---- the home window --------------------------------------------------------------------
function runHome() {
  // Windows and Linux name a double-clicked file on the command line. Its app is started and
  // this process ends before it shows anything.
  const given = filesIn(argv);
  if (given.length && openFiles(given)) { app.exit(0); return; }

  const { BrowserWindow, Menu, ipcMain, protocol, net, nativeTheme, session } = require('electron');
  const { pathToFileURL } = require('node:url');
  const HOME_DIR = path.join(__dirname, 'home');
  const NAME = 'InSys Suite';

  // The home window makes no network requests either (see insys/design/js/offline.cjs). It has no
  // text to check, so no word lists come with it and spelling stays off.
  const offline = require('./home/vendor/offline.cjs');
  offline.beforeReady(app, path.join(HOME_DIR, 'vendor', 'dictionaries'));

  protocol.registerSchemesAsPrivileged([
    { scheme: 'insys', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);

  let win = null;
  const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#0d0d0d' : '#f9f9f7');
  nativeTheme.on('updated', () => { if (win && !win.isDestroyed()) win.setBackgroundColor(windowBackground()); });

  function createWindow() {
    win = new BrowserWindow({
      width: 980, height: 700, minWidth: 640, minHeight: 480,
      title: NAME,
      backgroundColor: windowBackground(),
      show: false,
      ...(isMac ? {} : { icon: iconFile('suite', isWin ? 'ico' : 'png') }),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
    });
    const w = win;
    w.once('ready-to-show', () => w.show());
    w.loadURL('insys://suite/index.html');
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.on('closed', () => { if (win === w) win = null; });
    return w;
  }
  function showWindow() {
    const w = win || createWindow();
    if (w.isMinimized()) w.restore();
    w.focus();
  }

  function buildMenu() {
    const apps = registry.apps();
    const start = apps.map((a) => ({ label: a.name, click: () => launch(a.id) }));
    if (!isMac) { Menu.setApplicationMenu(null); return; } // the window is the whole of it; no menu bar on Windows and Linux
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      { label: 'Apps', submenu: start },
      { role: 'windowMenu' },
    ]));
    try { app.dock.setMenu(Menu.buildFromTemplate(start)); } catch { /* no Dock */ }
  }

  // macOS: a double-click in Finder arrives as an event, possibly before the app is ready.
  const queued = [];
  app.on('open-file', (e, file) => {
    e.preventDefault();
    if (app.isReady()) openFiles([file]); else queued.push(file);
  });

  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  app.on('second-instance', (_e, args, cwd) => {
    const files = filesIn(args.slice(app.isPackaged ? 1 : 2), cwd);
    if (!(files.length && openFiles(files))) showWindow();
  });

  app.whenReady().then(() => {
    offline.whenReady(app, session.defaultSession);
    session.defaultSession.setSpellCheckerEnabled(false);
    // Started by a double-clicked file (macOS): the file's app takes over and this process ends.
    if (queued.length && openFiles(queued.splice(0))) { app.quit(); return; }

    protocol.handle('insys', (request) => {
      const url = new URL(request.url);
      if (url.host !== 'suite') return new Response('Not found', { status: 404 });
      let rel;
      try { rel = decodeURIComponent(url.pathname); } catch { return new Response('Bad request', { status: 400 }); }
      const file = path.normalize(path.join(HOME_DIR, rel));
      if (!file.startsWith(HOME_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    if (isWin) {
      app.setAppUserModelId('com.insys.suite');
      // the apps, in the menu of the suite's taskbar button
      try {
        app.setUserTasks(registry.apps().map((a) => ({ program: process.execPath, arguments: `${APP_FLAG}${a.id}`, iconPath: iconFile(a.id, 'ico'), iconIndex: 0, title: a.name, description: a.description })));
      } catch { /* the list is a convenience */ }
    }

    const fromHome = (e) => win && !win.isDestroyed() && e.sender === win.webContents;
    ipcMain.handle('apps', (e) => (fromHome(e) ? { version: app.getVersion(), platform: process.platform, apps: registry.apps().map(({ id, name, version, description }) => ({ id, name, version, description })) } : null));
    ipcMain.handle('launch', (e, id) => (fromHome(e) && typeof id === 'string' ? launch(id) : false));

    buildMenu();
    createWindow();
    app.on('activate', () => showWindow());
  });

  app.on('window-all-closed', () => { if (!isMac) app.quit(); });
  // No page in this program may ask for camera, microphone, location and so on.
  app.on('web-contents-created', (_e, contents) => {
    contents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    contents.session.setPermissionCheckHandler(() => false);
  });
}
