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
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, session, shell, systemPreferences } = require('electron');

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
// mediaAllowed: the servers this person has agreed may use the camera and microphone.
let settings = { serverUrl: '', openAtLogin: false, mediaAllowed: [] };
let failures = 0; // how many times in a row the server could not be reached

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
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), { mode: 0o600 });
}

// Written for troubleshooting and for the installer smoke test.
function writeState(state) {
  try {
    fs.writeFileSync(path.join(app.getPath('userData'), 'state.json'), JSON.stringify(state), { mode: 0o600 });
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

// A pasted call link (…/j/<token>) should open that call page, and a link that
// carries an invite code (…/#invite=CODE) should keep it, not just the server.
function landingPath(input) {
  const text = String(input || '').trim();
  const call = /\/j\/[\w-]{16,64}(?=$|[?#])/.exec(text);
  if (call) return call[0];
  const invite = /#invite=([\w-]{1,100})$/.exec(text);
  return invite ? `/#invite=${invite[1]}` : '';
}

function isServerUrl(candidate) {
  if (!settings.serverUrl) return false;
  try {
    return new URL(candidate).origin === settings.serverUrl;
  } catch {
    return false;
  }
}

// Exactly the app's own page, not any file that happens to share its name.
function isConnectPage(candidate) {
  try {
    const url = new URL(candidate);
    return url.protocol === 'file:' && url.pathname === pathToFileURL(CONNECT_PAGE).pathname;
  } catch {
    return false;
  }
}

// retrySeconds > 0 makes the page try the saved server again by itself.
function showConnect(error, retrySeconds = 0) {
  const query = {};
  if (settings.serverUrl) query.url = settings.serverUrl;
  if (error) query.error = error;
  if (retrySeconds > 0) query.retry = String(retrySeconds);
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
      // Chromium would otherwise fetch spelling dictionaries from Google.
      spellcheck: false,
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
    writeState({ ok: false, page: 'error', error: description });
    if (isConnectPage(url)) return;
    // Try again by itself, waiting longer each time (5, 10, 20, 40, 60 s), so
    // an app started before the network was up, or while the host was off,
    // comes back without anyone pressing Connect.
    failures += 1;
    const retry = Math.min(60, 5 * 2 ** Math.min(failures - 1, 4));
    // Wait for Chromium to finish putting up its own error page; replacing it
    // mid-flight can leave the window not repainting.
    setTimeout(() => showConnect(`Can't reach ${hostOf(url)}. Check the link, or ask the host whether the server is running.`, retry), 150);
  });

  contents.on('did-finish-load', () => {
    const url = contents.getURL();
    const onServer = isServerUrl(url);
    if (onServer) failures = 0;
    // For troubleshooting. Which page, never the full address: a call link's
    // address is a secret.
    writeState({
      ok: true,
      page: onServer ? 'server' : isConnectPage(url) ? 'connect' : 'other',
      server: onServer ? settings.serverUrl : '',
      title: contents.getTitle(),
    });
  });

  // The window only ever shows the server or the connect page. Anything else
  // opens in the normal browser.
  const stayHome = (event, url) => {
    if (isServerUrl(url) || isConnectPage(url)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  };
  contents.on('will-navigate', stayHome);
  // The same for a server that answers with a redirect to somewhere else.
  contents.on('will-redirect', stayHome);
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

// A browser asks before a site may use the camera and microphone; so does this
// app, once for each server. The answer is remembered.
async function mediaConsent() {
  if (settings.mediaAllowed.includes(settings.serverUrl)) return true;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Allow', "Don't allow"],
    defaultId: 0,
    cancelId: 1,
    message: `Allow ${hostOf(settings.serverUrl)} to use your camera and microphone?`,
    detail: 'Parlor needs them for calls. Only allow this for a server run by someone you trust.',
  });
  if (response !== 0) return false;
  settings.mediaAllowed = [...settings.mediaAllowed, settings.serverUrl];
  saveSettings();
  return true;
}

function setupPermissions() {
  const ses = session.defaultSession;

  ses.setPermissionCheckHandler((_contents, permission, origin) => {
    if (!isServerUrl(origin) || !ALLOWED_PERMISSIONS.has(permission)) return false;
    return permission !== 'media' || settings.mediaAllowed.includes(settings.serverUrl);
  });

  ses.setPermissionRequestHandler(async (_contents, permission, callback, details) => {
    if (!isServerUrl(details.requestingUrl) || !ALLOWED_PERMISSIONS.has(permission)) return callback(false);
    if (permission === 'media') {
      // Never behind the person's back: the window has to be on screen, and
      // they have to have said yes to this server.
      if (!win || !win.isVisible() || win.isMinimized()) return callback(false);
      if (!(await mediaConsent())) return callback(false);
    }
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
      tray.setToolTip(`Parlor v${app.getVersion().replace(/\.0$/, '')}`);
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
    const landing = landingPath(input);
    if (landing) win.loadURL(url + landing).catch(() => {});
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
