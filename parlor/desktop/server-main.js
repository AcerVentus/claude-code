'use strict';

/*
 * Parlor Server for desktop.
 *
 * Runs the Parlor server inside this app, opens a public link to it with the
 * bundled cloudflared, and shows that link in a small window so the host can
 * share it. Closing the window leaves the server running.
 */

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { app, BrowserWindow, Menu, Tray, clipboard, ipcMain, nativeImage, powerSaveBlocker, safeStorage, shell } = require('electron');
const { createApp, startTunnel } = require('./core/server');

app.setName('Parlor Server');
if (process.env.PARLOR_DATA_DIR) app.setPath('userData', process.env.PARLOR_DATA_DIR);

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

let win = null;
let tray = null;
let quitting = false;
let server = null;
let tunnel = null;
let retryTimer = null;
let awakeId = null;
let generation = 0; // bumps on every restart so stale callbacks are ignored

// mode: "quick"  free link that changes on each start
//       "token"  a Cloudflare tunnel with a fixed address
//       "own"    the host exposes the port some other way
let settings = {
  port: 3000,
  inviteCode: '',
  mode: 'quick',
  tunnelToken: '',
  publicUrl: '',
  keepAwake: true,
  openAtLogin: false,
};

const state = {
  running: false,
  port: 0,
  localUrl: '',
  publicUrl: '',
  tunnel: 'off', // off | starting | up | error
  message: '',
  accounts: 0,
};

const userData = () => app.getPath('userData');
const settingsFile = () => path.join(userData(), 'settings.json');

// ------------------------------------------------------------- settings

function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    if (saved.tunnelTokenEnc && safeStorage.isEncryptionAvailable()) {
      saved.tunnelToken = safeStorage.decryptString(Buffer.from(saved.tunnelTokenEnc, 'base64'));
    }
    delete saved.tunnelTokenEnc;
    settings = { ...settings, ...saved };
  } catch {
    /* first run */
  }
}

function saveSettings() {
  fs.mkdirSync(userData(), { recursive: true });
  const out = { ...settings };
  // The tunnel token is a credential: store it with the OS keychain when we can.
  if (out.tunnelToken && safeStorage.isEncryptionAvailable()) {
    out.tunnelTokenEnc = safeStorage.encryptString(out.tunnelToken).toString('base64');
    delete out.tunnelToken;
  }
  fs.writeFileSync(settingsFile(), JSON.stringify(out, null, 2), { mode: 0o600 });
}

function cleanPublicUrl(input) {
  let text = String(input || '').trim();
  if (!text) return '';
  if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
  try {
    return new URL(text).origin;
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- state

function publish() {
  state.accounts = server ? Object.keys(server.store.data.users).length : 0;
  try {
    fs.writeFileSync(path.join(userData(), 'state.json'), JSON.stringify(state));
  } catch {
    /* diagnostics only */
  }
  if (win && !win.isDestroyed()) win.webContents.send('state', viewModel());
  if (tray) tray.setToolTip(state.publicUrl ? `Parlor Server — ${state.publicUrl}` : 'Parlor Server');
}

function viewModel() {
  return {
    state,
    settings: { ...settings, tunnelToken: settings.tunnelToken ? '••••••••' : '' },
    hasToken: Boolean(settings.tunnelToken),
  };
}

// ------------------------------------------------------------ cloudflared

function cloudflaredPath() {
  const vendor = app.isPackaged ? path.join(process.resourcesPath, 'vendor') : path.join(__dirname, 'vendor');
  if (isWin) {
    const exe = path.join(vendor, 'cloudflared.exe');
    return fs.existsSync(exe) ? exe : 'cloudflared';
  }
  if (isMac) {
    const archive = path.join(vendor, `cloudflared-darwin-${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tgz`);
    if (!fs.existsSync(archive)) return 'cloudflared';
    // Unpack once per version of the archive, into our own data folder.
    const dir = path.join(userData(), 'bin');
    const bin = path.join(dir, 'cloudflared');
    const stamp = path.join(dir, 'cloudflared.stamp');
    const want = String(fs.statSync(archive).size);
    const have = fs.existsSync(stamp) && fs.existsSync(bin) ? fs.readFileSync(stamp, 'utf8') : '';
    if (have !== want) {
      fs.mkdirSync(dir, { recursive: true });
      execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', dir]);
      fs.chmodSync(bin, 0o755);
      fs.writeFileSync(stamp, want);
    }
    return bin;
  }
  return 'cloudflared';
}

// --------------------------------------------------------------- server

function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, '127.0.0.1');
  });
}

async function pickPort(preferred) {
  for (let port = preferred; port < preferred + 20; port += 1) {
    if (await portIsFree(port)) return port;
  }
  throw new Error(`Ports ${preferred}–${preferred + 19} are all in use.`);
}

function openTunnel(run) {
  if (run !== generation || !server) return;
  if (settings.mode === 'own') {
    state.tunnel = 'off';
    state.publicUrl = settings.publicUrl;
    state.message = settings.publicUrl ? '' : 'Add the address people use to reach this computer.';
    return publish();
  }
  const token = settings.mode === 'token' ? settings.tunnelToken : '';
  if (settings.mode === 'token' && !token) {
    state.tunnel = 'error';
    state.message = 'Paste your Cloudflare tunnel token in Settings.';
    return publish();
  }

  state.tunnel = 'starting';
  state.publicUrl = '';
  state.message = '';
  publish();

  let bin;
  try {
    bin = cloudflaredPath();
  } catch (err) {
    state.tunnel = 'error';
    state.message = `Couldn't prepare the tunnel program: ${err.message}`;
    return publish();
  }

  const retry = (message) => {
    if (run !== generation) return;
    tunnel = null;
    state.tunnel = 'error';
    state.publicUrl = '';
    state.message = message;
    publish();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => openTunnel(run), 8000);
  };

  tunnel = startTunnel({
    port: state.port,
    bin,
    token,
    onUrl: (url) => {
      if (run !== generation) return;
      state.tunnel = 'up';
      state.publicUrl = url || settings.publicUrl;
      state.message = url || settings.publicUrl ? '' : 'Connected. Add your tunnel\'s address in Settings so it can be shown here.';
      publish();
    },
    onError: (err) => {
      retry(err.code === 'ENOENT' ? 'The tunnel program (cloudflared) is missing.' : `The tunnel couldn't start: ${err.message}`);
    },
    onExit: () => retry('The public link dropped. Trying again…'),
  });
}

async function start() {
  const run = ++generation;
  try {
    const port = await pickPort(Number(settings.port) || 3000);
    if (run !== generation) return;
    server = createApp({
      dataDir: path.join(userData(), 'data'),
      inviteCode: settings.inviteCode,
      getPublicUrl: () => state.publicUrl,
    });
    await new Promise((resolve, reject) => {
      server.server.once('error', reject);
      server.server.listen(port, '127.0.0.1', resolve);
    });
    state.running = true;
    state.port = port;
    state.localUrl = `http://localhost:${port}`;
    state.message = '';
    publish();
    openTunnel(run);
  } catch (err) {
    state.running = false;
    state.message = `The server couldn't start: ${err.message}`;
    publish();
  }
}

async function stop() {
  generation += 1;
  clearTimeout(retryTimer);
  if (tunnel) {
    tunnel.removeAllListeners('exit');
    tunnel.kill();
    tunnel = null;
  }
  if (server) {
    const closing = server.close();
    server = null;
    await Promise.race([closing, new Promise((resolve) => setTimeout(resolve, 1500))]);
  }
  state.running = false;
  state.tunnel = 'off';
  state.publicUrl = '';
}

function applyKeepAwake() {
  if (awakeId !== null) {
    powerSaveBlocker.stop(awakeId);
    awakeId = null;
  }
  // Stops the computer sleeping (the screen may still turn off).
  if (settings.keepAwake) awakeId = powerSaveBlocker.start('prevent-app-suspension');
}

// ------------------------------------------------------------------- ui

function showWindow() {
  if (!win || win.isDestroyed()) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 520,
    height: 720,
    minWidth: 420,
    minHeight: 520,
    show: false,
    title: 'Parlor Server',
    backgroundColor: '#121412',
    icon: isMac ? undefined : path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'server-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (!process.argv.includes('--hidden')) win.once('ready-to-show', () => win.show());
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault(); // the server keeps running
    win.hide();
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(path.join(__dirname, 'server-ui', 'index.html'));
}

function quit() {
  quitting = true;
  app.quit();
}

function buildMenus() {
  if (isMac) {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { label: 'Parlor Server', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { type: 'separator' }, { role: 'quit' }] },
        { role: 'editMenu' },
        { role: 'windowMenu' },
      ]),
    );
    return;
  }
  Menu.setApplicationMenu(null);
  try {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png')));
    tray.setToolTip('Parlor Server');
    tray.on('click', showWindow);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Parlor Server', click: showWindow },
        { label: 'Copy share link', click: () => state.publicUrl && clipboard.writeText(state.publicUrl) },
        { type: 'separator' },
        { label: 'Stop server and quit', click: quit },
      ]),
    );
  } catch {
    tray = null;
  }
}

function setupIpc() {
  const fromUi = (event) => event.senderFrame.url.startsWith('file:');

  ipcMain.handle('ui:state', (event) => (fromUi(event) ? viewModel() : null));

  ipcMain.on('ui:copy-link', (event) => {
    if (fromUi(event) && state.publicUrl) clipboard.writeText(state.publicUrl);
  });

  ipcMain.on('ui:open-local', (event) => {
    if (fromUi(event) && state.localUrl) shell.openExternal(state.localUrl);
  });

  ipcMain.on('ui:open-data', (event) => {
    if (fromUi(event)) shell.openPath(path.join(userData(), 'data'));
  });

  ipcMain.handle('ui:save', async (event, input) => {
    if (!fromUi(event) || !input) return null;
    const mode = ['quick', 'token', 'own'].includes(input.mode) ? input.mode : 'quick';
    const next = {
      ...settings,
      mode,
      inviteCode: String(input.inviteCode || '').trim().slice(0, 100),
      publicUrl: mode === 'quick' ? '' : cleanPublicUrl(input.publicUrl),
      keepAwake: Boolean(input.keepAwake),
      openAtLogin: Boolean(input.openAtLogin),
    };
    // The window only ever sees a masked token, so keep the saved one unless
    // a new one was typed.
    const typed = String(input.tunnelToken || '').trim();
    if (typed && !/^•+$/.test(typed)) next.tunnelToken = typed;

    const restart = ['mode', 'inviteCode', 'publicUrl', 'tunnelToken'].some((key) => next[key] !== settings[key]);
    settings = next;
    saveSettings();
    applyKeepAwake();
    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, args: ['--hidden'] });
    if (restart) {
      await stop();
      await start();
    }
    publish();
    return viewModel();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('window-all-closed', () => {
    /* keep serving from the tray or dock */
  });
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('will-quit', () => {
    generation += 1;
    clearTimeout(retryTimer);
    if (tunnel) tunnel.kill();
    if (server && server.store.timer) server.store.flush();
  });

  app.whenReady().then(async () => {
    loadSettings();
    setupIpc();
    buildMenus();
    applyKeepAwake();
    createWindow();
    await start();
  });
}
