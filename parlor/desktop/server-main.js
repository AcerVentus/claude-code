'use strict';

/*
 * Parlor Server for desktop.
 *
 * Runs the Parlor server inside this app, opens a public link to it with the
 * bundled cloudflared, and shows that link in a small window so the host can
 * share it. Closing the window leaves the server running.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { app, BrowserWindow, Menu, Tray, clipboard, ipcMain, nativeImage, net: webNet, powerSaveBlocker, safeStorage, shell } = require('electron');
const CLOUDFLARED = require('./cloudflared.lock.json');
const { createApp, startTunnel, VERSION } = require('./core/server');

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
  // Needed to create an account. Travels inside the link the host shares, so
  // invited people never type it, but someone who only knows the server's
  // address (from a call link, say) cannot sign up.
  inviteCode: '',
  // Needed to get into the room. Unlike the invite code it is not in the link,
  // so a link that got passed around is not enough to walk in. Empty: none.
  roomPassword: '',
  mode: 'quick',
  tunnelToken: '',
  publicUrl: '',
  // Public STUN servers (Google, Cloudflare) tell each device its own public
  // address so calls can connect directly. They see that address, nothing else.
  publicStun: true,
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
  wrongInvite: 0, // sign-up attempts with a wrong code since the code was set
  wrongRoomPassword: 0, // wrong tries at the room's password since it was set
  shareUrl: '', // publicUrl plus the invite code, ready to send
};

const userData = () => app.getPath('userData');
const settingsFile = () => path.join(userData(), 'settings.json');

// ------------------------------------------------------------- settings

// An invite code people can read out and type on a phone: lower case, in two
// groups, without the look-alikes (0/o, 1/l/i). The server ignores capitals,
// spaces and the dash when checking it.
function friendlyCode() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  const group = () => Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join('');
  return `${group()}-${group()}`;
}

function useInviteCode(code) {
  settings.inviteCode = code;
  saveSettings();
  if (server) server.setInviteCode(code);
  publish();
}

// The server ignores capitals, spaces and dashes in it, as with the invite code.
const roomPasswordOk = (text) =>
  typeof text === 'string' && (text === '' || (text.replace(/[\s-]/g, '').length >= 4 && text.length <= 100));

// Live at once, like the invite code. The server puts everyone out of the room
// when its password changes, so they come back in with the new one.
function useRoomPassword(password) {
  settings.roomPassword = password;
  saveSettings();
  if (server) server.setRoomPassword(password);
  publish();
}

function loadSettings() {
  let saved = null;
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {
    /* first run */
  }
  if (!saved) {
    // First run: closed to strangers from the start.
    settings.inviteCode = friendlyCode();
    settings.roomPassword = friendlyCode();
    saveSettings();
    return;
  }
  if (saved.tunnelTokenEnc) {
    // If the system keychain can't give the token back, lose only the token,
    // never the other settings (the invite code above all).
    try {
      saved.tunnelToken = safeStorage.decryptString(Buffer.from(saved.tunnelTokenEnc, 'base64'));
    } catch {
      saved.tunnelToken = '';
      state.message = 'The saved tunnel token could not be read. Paste it again in Settings.';
    }
  }
  delete saved.tunnelTokenEnc;
  settings = { ...settings, ...saved };
  // Settings saved before the room had a password (or edited into something
  // the server would refuse): the room gets one, rather than staying open.
  if (saved.roomPassword === undefined || !roomPasswordOk(settings.roomPassword)) {
    settings.roomPassword = friendlyCode();
    saveSettings();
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

function countAccounts() {
  return server ? Object.values(server.store.data.users).filter((user) => !user.guest).length : 0;
}

function publish() {
  state.accounts = countAccounts();
  state.wrongInvite = server ? server.stats.wrongInvite : 0;
  state.wrongRoomPassword = server ? server.stats.wrongRoomPassword : 0;
  state.shareUrl = state.publicUrl && settings.inviteCode
    ? `${state.publicUrl}/#invite=${encodeURIComponent(settings.inviteCode)}`
    : state.publicUrl;
  try {
    fs.writeFileSync(path.join(userData(), 'state.json'), JSON.stringify(state), { mode: 0o600 });
  } catch {
    /* diagnostics only */
  }
  if (win && !win.isDestroyed()) win.webContents.send('state', viewModel());
  if (tray) tray.setToolTip(state.publicUrl ? `Parlor Server — ${state.publicUrl}` : 'Parlor Server');
}

// New sign-ups don't announce themselves; keep the count in the window current.
function watchAccounts() {
  setInterval(() => {
    const stale = server && (server.stats.wrongInvite !== state.wrongInvite || server.stats.wrongRoomPassword !== state.wrongRoomPassword);
    if (countAccounts() !== state.accounts || stale) publish();
  }, 5000).unref();
}

function viewModel() {
  return {
    state,
    settings: { ...settings, tunnelToken: settings.tunnelToken ? '••••••••' : '' },
    hasToken: Boolean(settings.tunnelToken),
    hasAdmin: Boolean(server && server.hasAdmin()),
    version: VERSION,
  };
}

// ------------------------------------------------------------ cloudflared

const sha256Of = (data) => crypto.createHash('sha256').update(data).digest('hex');

// Where the tunnel program comes from:
//   macOS    it is inside the installer and unpacked on first start.
//   Windows  it is fetched from Cloudflare's own release page on first start.
//            (An installer that carries a tunnelling tool inside it gets
//            flagged by download scanners, however legitimate the tool.)
// Either way it is one pinned release, and on Windows nothing is run unless
// the file matches the SHA-256 recorded in cloudflared.lock.json.
async function ensureCloudflared() {
  const vendor = app.isPackaged ? path.join(process.resourcesPath, 'vendor') : path.join(__dirname, 'vendor');
  if (isWin) {
    const bundled = path.join(vendor, 'cloudflared.exe');
    if (fs.existsSync(bundled)) return bundled;
    return downloadCloudflared('cloudflared-windows-amd64.exe', 'cloudflared.exe');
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

async function downloadCloudflared(name, saveAs) {
  const want = CLOUDFLARED.sha256[name];
  if (!CLOUDFLARED.version || !want) return 'cloudflared'; // nothing pinned: use one already installed
  const dir = path.join(userData(), 'bin');
  const bin = path.join(dir, saveAs);
  // The copy from an earlier start is checked again every time before it is run.
  if (fs.existsSync(bin) && sha256Of(fs.readFileSync(bin)) === want) return bin;

  state.message = 'Getting the tunnel program from Cloudflare (about 55 MB, first start only)…';
  publish();
  const url = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED.version}/${name}`;
  const res = await webNet.fetch(url);
  if (!res.ok) throw new Error(`the download failed (HTTP ${res.status})`);
  const data = Buffer.from(await res.arrayBuffer());
  if (sha256Of(data) !== want) throw new Error('the file received did not match its expected checksum, so it was not used');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${bin}.part`, data);
  fs.renameSync(`${bin}.part`, bin);
  return bin;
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
  // A fixed address is forwarded to one particular port by something outside
  // this app. Quietly moving to another port would leave that address serving
  // whatever other program holds the port, so refuse instead.
  if (settings.mode !== 'quick') {
    if (await portIsFree(preferred)) return preferred;
    throw new Error(`Port ${preferred} is being used by another program. Close that program and start Parlor Server again.`);
  }
  for (let port = preferred; port < preferred + 20; port += 1) {
    if (await portIsFree(port)) return port;
  }
  throw new Error(`Ports ${preferred}–${preferred + 19} are all in use.`);
}

async function untilResolvable(url, run) {
  const { hostname } = new URL(url);
  for (let attempt = 0; attempt < 30 && run === generation; attempt += 1) {
    try {
      const res = await webNet.fetch(`https://cloudflare-dns.com/dns-query?name=${hostname}&type=A`, {
        headers: { accept: 'application/dns-json' },
      });
      const answers = (await res.json()).Answer || [];
      if (answers.some((record) => record.type === 1 || record.type === 28)) return;
    } catch {
      /* no answer yet, or the lookup service is unreachable: try again */
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

async function openTunnel(run) {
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

  const retry = (message) => {
    if (run !== generation) return;
    tunnel = null;
    state.tunnel = 'error';
    state.publicUrl = '';
    state.message = message;
    publish();
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => openTunnel(run).catch(() => {}), 8000);
  };

  let bin;
  try {
    bin = await ensureCloudflared();
  } catch (err) {
    return retry(`Couldn't get the tunnel program: ${err.message}. Trying again…`);
  }
  if (run !== generation || !server) return;
  state.message = '';
  publish();

  tunnel = startTunnel({
    port: state.port,
    bin,
    token,
    onUrl: async (url) => {
      // A brand-new link's name takes a few seconds to exist everywhere. A
      // phone that looks it up too early remembers "no such site" for a long
      // time, so don't show the link until the name really resolves.
      if (url) await untilResolvable(url, run);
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
      roomPassword: settings.roomPassword,
      getPublicUrl: () => state.publicUrl,
      ...(settings.publicStun ? {} : { iceServers: [] }),
    });
    await new Promise((resolve, reject) => {
      server.server.once('error', reject);
      server.server.listen(port, '127.0.0.1', resolve);
    });
    state.running = true;
    state.port = port;
    state.localUrl = `http://localhost:${port}`;
    publish();
    openTunnel(run).catch((err) => {
      state.tunnel = 'error';
      state.message = `The public link could not be opened: ${err.message}`;
      publish();
    });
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
      spellcheck: false, // Chromium would otherwise fetch dictionaries from Google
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
        { label: 'Copy share link', click: () => state.shareUrl && clipboard.writeText(state.shareUrl) },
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
    if (fromUi(event) && state.shareUrl) clipboard.writeText(state.shareUrl);
  });

  ipcMain.on('ui:open-local', (event) => {
    if (!fromUi(event) || !state.localUrl) return;
    // Carry the invite code along, so the host can create their own account.
    const invite = settings.inviteCode ? `/#invite=${encodeURIComponent(settings.inviteCode)}` : '';
    shell.openExternal(state.localUrl + invite);
  });

  // A new code is live the moment it is made: saved, applied to the running
  // server, and reflected in the link and QR code. Nothing restarts, so the
  // address stays the same.
  ipcMain.handle('ui:new-code', (event) => {
    if (!fromUi(event)) return null;
    useInviteCode(friendlyCode());
    return viewModel();
  });

  ipcMain.on('ui:copy-code', (event) => {
    if (fromUi(event) && settings.inviteCode) clipboard.writeText(settings.inviteCode);
  });

  ipcMain.handle('ui:new-room-password', (event) => {
    if (!fromUi(event)) return null;
    useRoomPassword(friendlyCode());
    return viewModel();
  });

  ipcMain.on('ui:copy-room-password', (event) => {
    if (fromUi(event) && settings.roomPassword) clipboard.writeText(settings.roomPassword);
  });

  ipcMain.on('ui:open-data', (event) => {
    if (fromUi(event)) shell.openPath(path.join(userData(), 'data'));
  });

  ipcMain.handle('ui:save', async (event, input) => {
    if (!fromUi(event) || !input) return null;
    const mode = ['quick', 'token', 'own'].includes(input.mode) ? input.mode : 'quick';
    // A room password the server would refuse is not saved; the one in use stays.
    const typedRoomPassword = String(input.roomPassword || '').trim();
    const roomError = roomPasswordOk(typedRoomPassword) ? '' : 'use 4 to 100 characters, or leave it empty for no password.';
    const next = {
      ...settings,
      mode,
      inviteCode: String(input.inviteCode || '').trim().replace(/[^\w-]/g, '').slice(0, 100),
      roomPassword: roomError ? settings.roomPassword : typedRoomPassword,
      publicUrl: mode === 'quick' ? '' : cleanPublicUrl(input.publicUrl),
      publicStun: Boolean(input.publicStun),
      keepAwake: Boolean(input.keepAwake),
      openAtLogin: Boolean(input.openAtLogin),
    };
    // The window only ever sees a masked token, so keep the saved one unless
    // a new one was typed.
    const typed = String(input.tunnelToken || '').trim();
    if (typed && !/^•+$/.test(typed)) next.tunnelToken = typed;

    // The invite code is applied to the running server; everything else here
    // needs the server (and with the free link, its address) to start over.
    const restart = ['mode', 'publicUrl', 'tunnelToken', 'publicStun'].some((key) => next[key] !== settings[key]);
    const codeChanged = next.inviteCode !== settings.inviteCode;
    const roomChanged = next.roomPassword !== settings.roomPassword;
    settings = next;
    saveSettings();
    if (codeChanged && server && !restart) server.setInviteCode(settings.inviteCode);
    if (roomChanged && server && !restart) server.setRoomPassword(settings.roomPassword);

    // The administrator's password goes straight to the server, which keeps
    // only a hash of it. It is not written to the settings file.
    let adminError = '';
    const adminPassword = String(input.adminPassword || '');
    if (adminPassword && server) {
      try {
        await server.setAdminPassword(adminPassword);
      } catch (err) {
        adminError = err.message;
      }
    }
    applyKeepAwake();
    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, args: ['--hidden'] });
    if (restart) {
      await stop();
      await start();
    }
    publish();
    return { ...viewModel(), adminError, roomError };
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
    watchAccounts();
    await start();
  });
}
