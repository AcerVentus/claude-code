'use strict';

/*
 * Parlor for desktop: a window onto a Parlor server.
 *
 * The first launch asks for the server's link and remembers it. After that the
 * app opens straight to the server, keeps running when its window is closed so
 * calls still ring, and brings itself to the front when one comes in.
 */

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, session, shell, systemPreferences } = require('electron');

app.setName('Parlor');
if (process.env.PARLOR_DATA_DIR) app.setPath('userData', process.env.PARLOR_DATA_DIR);

// Let the ringtone play without a click first.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const CONNECT_PAGE = path.join(__dirname, 'core', 'shell', 'connect.html');
const ALLOWED_PERMISSIONS = new Set(['media', 'notifications', 'fullscreen', 'screen-wake-lock', 'clipboard-sanitized-write']);
const isMac = process.platform === 'darwin';

let win = null;
let tray = null;
let quitting = false;
let settings = { serverUrl: '', openAtLogin: false };

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {
    /* first run */
  }
}

function saveSettings() {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}

// Written for troubleshooting and for the installer smoke test.
function writeState(state) {
  try {
    fs.writeFileSync(path.join(app.getPath('userData'), 'state.json'), JSON.stringify(state));
  } catch {
    /* diagnostics only */
  }
}

// Accepts what people actually paste: with or without https://, with a path.
function normalizeServerUrl(input) {
  let text = String(input || '').trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  // Cameras only work on secure pages; plain http is fine for this computer.
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return null;
  return url.origin;
}

// A pasted call link (…/j/<token>) should open that call page, not just the server.
function callLinkPath(input) {
  const match = /\/j\/[\w-]{16,64}(?=$|[?#])/.exec(String(input || '').trim());
  return match ? match[0] : '';
}

function isServerUrl(candidate) {
  if (!settings.serverUrl) return false;
  try {
    return new URL(candidate).origin === settings.serverUrl;
  } catch {
    return false;
  }
}

function isConnectPage(candidate) {
  try {
    const url = new URL(candidate);
    return url.protocol === 'file:' && path.basename(url.pathname) === 'connect.html';
  } catch {
    return false;
  }
}

function showConnect(error) {
  const query = {};
  if (settings.serverUrl) query.url = settings.serverUrl;
  if (error) query.error = error;
  win.loadFile(CONNECT_PAGE, { query });
}

function openServer() {
  if (!settings.serverUrl) return showConnect();
  win.loadURL(settings.serverUrl).catch(() => {
    /* reported by did-fail-load */
  });
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1040,
    height: 760,
    minWidth: 360,
    minHeight: 560,
    show: false,
    backgroundColor: '#121412',
    title: 'Parlor',
    icon: isMac ? undefined : path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'client-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Keep the connection to the server alive while the window is hidden.
      backgroundThrottling: false,
    },
  });

  if (!process.argv.includes('--hidden')) win.once('ready-to-show', () => win.show());

  win.on('close', (event) => {
    if (quitting) return;
    // Closing the window keeps Parlor running so calls can still ring.
    event.preventDefault();
    win.hide();
  });

  const contents = win.webContents;

  contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3: we navigated away ourselves
    writeState({ ok: false, url, error: description });
    if (isConnectPage(url)) return;
    // Wait for Chromium to finish putting up its own error page; replacing it
    // mid-flight can leave the window not repainting.
    setTimeout(() => showConnect(`Can't reach ${hostOf(url)}. Check the link, or ask the host whether the server is running.`), 150);
  });

  contents.on('did-finish-load', () => {
    writeState({ ok: true, url: contents.getURL(), title: contents.getTitle() });
  });

  // The window only ever shows the server or the connect page. Anything else
  // opens in the normal browser.
  contents.on('will-navigate', (event, url) => {
    if (isServerUrl(url) || isConnectPage(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  openServer();
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'the server';
  }
}

function setupPermissions() {
  const ses = session.defaultSession;

  ses.setPermissionCheckHandler((_contents, permission, origin) => isServerUrl(origin) && ALLOWED_PERMISSIONS.has(permission));

  ses.setPermissionRequestHandler(async (_contents, permission, callback, details) => {
    if (!isServerUrl(details.requestingUrl) || !ALLOWED_PERMISSIONS.has(permission)) return callback(false);
    if (permission === 'media' && isMac) {
      // macOS asks the person once per app; without this the camera stays black.
      const types = details.mediaTypes || [];
      try {
        if (types.includes('audio')) await systemPreferences.askForMediaAccess('microphone');
        if (types.includes('video')) await systemPreferences.askForMediaAccess('camera');
      } catch {
        /* the page reports a missing camera or microphone itself */
      }
    }
    callback(true);
  });
}

function setOpenAtLogin(enabled) {
  settings.openAtLogin = enabled;
  saveSettings();
  app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
  buildMenus();
}

function buildMenus() {
  const shared = [
    { label: 'Open Parlor', click: showWindow },
    {
      label: 'Start when I sign in',
      type: 'checkbox',
      checked: settings.openAtLogin,
      click: (item) => setOpenAtLogin(item.checked),
    },
    {
      label: 'Change Server…',
      click: () => {
        showWindow();
        showConnect();
      },
    },
  ];

  if (isMac) {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: 'Parlor',
          submenu: [{ role: 'about' }, { type: 'separator' }, ...shared.slice(1), { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { type: 'separator' }, { role: 'quit' }],
        },
        { role: 'editMenu' },
        { label: 'View', submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }] },
        { role: 'windowMenu' },
      ]),
    );
    return;
  }

  Menu.setApplicationMenu(null);
  if (!tray) {
    try {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png')));
      tray.setToolTip('Parlor');
      tray.on('click', showWindow);
    } catch {
      tray = null; // no system tray on this desktop
    }
  }
  if (tray) {
    tray.setContextMenu(
      Menu.buildFromTemplate([
        ...shared,
        { type: 'separator' },
        {
          label: 'Quit Parlor',
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]),
    );
  }
}

function setupIpc() {
  // Only the local connect page may change which server the app talks to.
  ipcMain.on('shell:connect', (event, input) => {
    if (!isConnectPage(event.senderFrame.url)) return;
    const url = normalizeServerUrl(input);
    if (!url) return showConnect('That doesn\'t look like a Parlor link. It should start with https://');
    settings.serverUrl = url;
    saveSettings();
    const path = callLinkPath(input);
    if (path) win.loadURL(url + path).catch(() => {});
    else openServer();
  });

  ipcMain.on('shell:change-server', (event) => {
    if (isServerUrl(event.senderFrame.url)) showConnect();
  });

  ipcMain.on('shell:call-state', (event, state) => {
    if (!isServerUrl(event.senderFrame.url) || !win) return;
    if (state === 'incoming') {
      showWindow();
      win.flashFrame(true);
      if (isMac && app.dock) app.dock.bounce('critical');
    } else {
      win.flashFrame(false);
    }
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('activate', showWindow);
  app.on('window-all-closed', () => {
    /* keep running in the tray or dock */
  });

  app.whenReady().then(() => {
    loadSettings();
    setupPermissions();
    setupIpc();
    buildMenus();
    createWindow();
  });
}
