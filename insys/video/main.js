// InSys Video: Electron main process.
// Everything that touches the disk or the operating system lives here. The page (app/) runs
// sandboxed. It may read only the footage the person brought in (through a file dialog, by
// dropping it on the window, or through a project they opened) and write only the files they
// named in a save dialog, plus this app's own recovery and proxy files.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pathToFileURL } = require('node:url');

const APP_DIR = path.join(__dirname, 'app');
const isMac = process.platform === 'darwin';
const MAX_RECENT = 10;
const EXT = 'insysvideo';
const NAME = 'InSys Video';
const MEDIA_EXT = {
  video: ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'ts', 'mts', 'm2ts'],
  audio: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'mka'],
  image: ['png', 'jpg', 'jpeg', 'webp'],
};
const ALL_MEDIA = [...MEDIA_EXT.video, ...MEDIA_EXT.audio, ...MEDIA_EXT.image];

// Tests point the app at a throwaway folder so they never touch real projects.
const TEST_HOME = process.env.INSYS_VIDEO_DATA || '';
if (TEST_HOME) app.setPath('userData', path.join(TEST_HOME, 'data'));

// This app makes no network requests. The engine is given no way to find a server by name, and the
// word lists its spelling checker would otherwise fetch (Windows and Linux) come from inside the
// app: see insys/design/js/offline.cjs.
const offline = require('./app/vendor/suite/offline.cjs');
offline.beforeReady(app, path.join(APP_DIR, 'vendor', 'dictionaries'));

// Pictures are drawn on the graphics card through WebGPU. On Linux the engine keeps that behind a
// switch. INSYS_VIDEO_GPU=off makes the page draw without it (the slow, exact way); tests use that.
const GPU_MODE = ['off', 'auto'].includes(process.env.INSYS_VIDEO_GPU) ? process.env.INSYS_VIDEO_GPU : 'auto';
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-unsafe-webgpu');

protocol.registerSchemesAsPrivileged([
  { scheme: 'insys', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

// ---- what the app remembers between runs ------------------------------------------
const stateFile = () => path.join(app.getPath('userData'), 'state.json');
function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    return { recent: Array.isArray(s.recent) ? s.recent.filter((p) => typeof p === 'string') : [] };
  } catch { return { recent: [] }; }
}
function writeState(s) {
  try { fs.mkdirSync(path.dirname(stateFile()), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s)); } catch { /* not fatal */ }
}
function remember(p) {
  const s = readState();
  if (s.recent[0] === p) return;
  writeState({ recent: [p, ...s.recent.filter((x) => x !== p)].slice(0, MAX_RECENT) });
  try { app.addRecentDocument(p); } catch { /* not on every platform */ }
  buildMenu();
}
function clearRecent() {
  writeState({ recent: [] });
  try { app.clearRecentDocuments(); } catch { /* ignore */ }
  buildMenu();
}

// ---- footage ----------------------------------------------------------------------
// The page never sees the disk. Each file it may read gets a token here, and the page reads the
// file's bytes, in pieces, from insys://app/__media__/<token>.
const mediaByToken = new Map();   // token -> absolute path
const tokenByPath = new Map();
function tokenFor(filePath) {
  let token = tokenByPath.get(filePath);
  if (!token) { token = crypto.randomBytes(12).toString('hex'); tokenByPath.set(filePath, token); mediaByToken.set(token, filePath); }
  return token;
}
const kindOf = (filePath) => {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return MEDIA_EXT.video.includes(ext) ? 'video' : MEDIA_EXT.audio.includes(ext) ? 'audio' : MEDIA_EXT.image.includes(ext) ? 'image' : null;
};
async function describeMedia(filePath) {
  filePath = path.resolve(filePath);
  let stat;
  try { stat = await fsp.stat(filePath); } catch { return null; }
  if (!stat.isFile()) return null;
  // a file with a name the app does not know is still handed over ("unknown"): the page looks inside
  // it and says plainly when it cannot be read, rather than dropping it without a word
  return { token: tokenFor(filePath), path: filePath, name: path.basename(filePath), size: stat.size, modified: Math.round(stat.mtimeMs), kind: kindOf(filePath) || 'unknown' };
}

/** One piece of a file, as the page asked for it with a Range header. */
async function serveMedia(request, token) {
  const filePath = mediaByToken.get(token);
  if (!filePath) return new Response('Not found', { status: 404 });
  let stat;
  try { stat = await fsp.stat(filePath); } catch { return new Response('Not found', { status: 404 }); }
  const size = stat.size;
  const base = { 'Accept-Ranges': 'bytes', 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers: { ...base, 'Content-Length': String(size) } });
  let start = 0, end = size - 1, status = 200;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); } else { start = Math.max(0, size - Number(m[2])); }
    if (!(start <= end) || start >= size) return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } });
    status = 206;
  }
  if (size === 0) return new Response(null, { status: 200, headers: { ...base, 'Content-Length': '0' } });
  const headers = { ...base, 'Content-Length': String(end - start + 1) };
  if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  return new Response(Readable.toWeb(fs.createReadStream(filePath, { start, end })), { status, headers });
}

// ---- the window -----------------------------------------------------------------
let mainWindow = null;
const allowed = new Set();   // files the page may write: chosen in a save or open dialog
const backedUp = new Set();  // project files already copied to .bak in this run
let win = { dirty: false, closing: false, pendingFile: null };

// The colour of the window behind the page: the colour of the app bar in the theme in use, so a
// hair of it showing between the menu bar and the page (Windows) is never a dark or light line.
function windowBackground() { return nativeTheme.shouldUseDarkColors ? '#222221' : '#ffffff'; }
function paintWindows() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.setBackgroundColor(windowBackground());
}
nativeTheme.on('updated', paintWindows);

function createWindow(fileToOpen) {
  win = { dirty: false, closing: false, pendingFile: fileToOpen || null };
  mainWindow = new BrowserWindow({
    width: 1440, height: 900, minWidth: 960, minHeight: 600,
    title: NAME,
    backgroundColor: windowBackground(),
    show: false,
    // A Mac makes no window taller than its screen unless the app allows it. The tests work the window at
    // one size on any screen (a Mac of GitHub's can have a screen 720 high), so with a test home it is allowed.
    enableLargerThanScreen: Boolean(TEST_HOME),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true, backgroundThrottling: false },
  });
  const w = mainWindow, wc = w.webContents, st = win;
  w.once('ready-to-show', () => w.show());
  w.loadURL('insys://app/index.html');
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  // With unsaved changes the page asks first (Save, Don't Save, Cancel) and then closes the window itself.
  w.on('close', (e) => {
    if (!st.dirty || st.closing) return;
    e.preventDefault();
    wc.send('menu', 'close');
  });
  w.on('closed', () => { if (mainWindow === w) mainWindow = null; closeStreams(); });
  return w;
}

async function readProject(filePath) {
  const data = await fsp.readFile(filePath);
  allowed.add(filePath);
  return { path: filePath, name: path.basename(filePath), data };
}
async function openPath(filePath) {
  filePath = path.resolve(filePath);
  let stat;
  try { stat = await fsp.stat(filePath); } catch { dialog.showErrorBox('Could not open the project', `${filePath} is no longer there.`); return; }
  if (!stat.isFile()) return;
  if (!mainWindow) { createWindow(filePath); return; }
  try {
    mainWindow.webContents.send('open-file', await readProject(filePath));
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } catch (err) { dialog.showErrorBox('Could not open the project', String(err.message || err)); }
}
const fileArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && new RegExp(`\\.${EXT}$`, 'i').test(a));

// ---- unsaved work ---------------------------------------------------------------
// While a project has changes that are not saved, the page hands over a copy every half minute.
// It is removed when the project is saved or closed on purpose, so finding one at the start means
// the app did not get to close properly, and the page offers it back.
const recoveryDir = () => path.join(app.getPath('userData'), 'recovery');
const recoveryFile = () => path.join(recoveryDir(), `unsaved.${EXT}`);
const recoveryNote = () => path.join(recoveryDir(), 'unsaved.json');
async function readRecovery() {
  try {
    const note = JSON.parse(await fsp.readFile(recoveryNote(), 'utf8'));
    const data = await fsp.readFile(recoveryFile());
    // The copy remembers which project it belongs to, so that Save goes back to that file. The note is
    // written only by this app, and only with a path the person had chosen (see 'recovery-write').
    const file = typeof note.path === 'string' && new RegExp(`\\.${EXT}$`, 'i').test(note.path) && fs.existsSync(note.path) ? note.path : null;
    if (file) allowed.add(file);
    return { data, name: String(note.name || 'Untitled').slice(0, 200), path: file, time: Number(note.time) || 0 };
  } catch { return null; }
}
async function clearRecovery() {
  await fsp.rm(recoveryFile(), { force: true }).catch(() => {});
  await fsp.rm(recoveryNote(), { force: true }).catch(() => {});
}

// ---- files written a piece at a time (exports and proxies) -------------------------
const streams = new Map();   // id -> { handle, part, target, proxy }
let nextStream = 1;
const proxyDir = () => path.join(app.getPath('userData'), 'proxies');
const proxyFile = (key) => path.join(proxyDir(), `${String(key).replace(/[^a-z0-9]/gi, '').slice(0, 64) || 'x'}.mp4`);
function closeStreams() {
  for (const [id, s] of streams) { streams.delete(id); s.handle.close().catch(() => {}).then(() => fsp.rm(s.part, { force: true }).catch(() => {})); }
}

// ---- menu -----------------------------------------------------------------------
const send = (action) => () => {
  if (mainWindow) mainWindow.webContents.send('menu', action);
  else if (action === 'open' || action === 'new') createWindow();
};
function buildMenu() {
  const recent = readState().recent.filter((p) => fs.existsSync(p));
  const recentItems = recent.length
    ? [...recent.map((p) => ({ label: path.basename(p), sublabel: p, toolTip: p, click: () => openPath(p) })), { type: 'separator' }, { label: 'Clear Recent', click: clearRecent }]
    : [{ label: 'No recent projects', enabled: false }];
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: send('new') },
        { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Open Recent', submenu: recentItems },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-as') },
        { type: 'separator' },
        { label: 'Import Media…', accelerator: 'CmdOrCtrl+I', click: send('import') },
        { label: 'Export…', accelerator: 'CmdOrCtrl+E', click: send('export') },
        { type: 'separator' },
        { label: 'Project Settings…', click: send('settings') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // In a text box these act on the text; anywhere else on the timeline (the page decides).
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: send('undo') },
        { label: 'Redo', accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y', click: send('redo') },
        { type: 'separator' },
        { label: 'Cut', accelerator: 'CmdOrCtrl+X', click: send('cut') },
        { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: send('copy') },
        { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: send('paste') },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: send('select-all') },
        { type: 'separator' },
        { label: 'Delete', click: send('delete') },
        { label: 'Ripple Delete', click: send('ripple-delete') },
        { label: 'Split at Playhead', accelerator: 'CmdOrCtrl+B', click: send('split') },
      ],
    },
    {
      label: 'Timeline',
      submenu: [
        { label: 'Insert from Source', click: send('insert') },
        { label: 'Overwrite from Source', click: send('overwrite') },
        { label: 'Replace Clip with Source', click: send('replace') },
        { type: 'separator' },
        { label: 'Add Marker', click: send('marker') },
        { label: 'Add Title', accelerator: 'CmdOrCtrl+T', click: send('title') },
        { label: 'Add Transition to Selection', accelerator: 'CmdOrCtrl+D', click: send('transition') },
        { type: 'separator' },
        { label: 'Add Video Track', click: send('add-video-track') },
        { label: 'Add Audio Track', click: send('add-audio-track') },
        { type: 'separator' },
        { label: 'Link Clips', click: send('link') },
        { label: 'Unlink Clips', click: send('unlink') },
        { label: 'Snapping', click: send('snap') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Zoom Timeline In', accelerator: 'CmdOrCtrl+=', click: send('zoom-in') },
        { label: 'Zoom Timeline Out', accelerator: 'CmdOrCtrl+-', click: send('zoom-out') },
        { label: 'Fit Timeline to Window', accelerator: 'Shift+Z', click: send('zoom-fit') },
        { type: 'separator' },
        { label: 'Use Proxies for Playback', click: send('proxies') },
        { label: 'Performance Check…', click: send('performance') },
        { type: 'separator' },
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
        { label: `About ${NAME}`, click: send('about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC ------------------------------------------------------------------------
const FILTERS = {
  project: [{ name: 'InSys Video project', extensions: [EXT] }],
  media: [{ name: 'Video, sound and pictures', extensions: ALL_MEDIA }, { name: 'All files', extensions: ['*'] }],
  mp4: [{ name: 'MP4 video', extensions: ['mp4'] }],
  webm: [{ name: 'WebM video', extensions: ['webm'] }],
  wav: [{ name: 'WAV sound', extensions: ['wav'] }],
  png: [{ name: 'PNG picture', extensions: ['png'] }],
};
const filtersFor = (kind) => FILTERS[kind] || FILTERS.project;
const cleanName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 120).trim() || 'Untitled';
const bytesOf = (data) => Buffer.from(data.buffer, data.byteOffset, data.byteLength);

/** Writes to a temporary file first, then renames it over the target, so a crash or a full disk cannot leave half a file. */
async function writeAtomic(filePath, buffer) {
  const tmp = `${filePath}.insys-${process.pid}-${Date.now()}.tmp`;
  try { await fsp.writeFile(tmp, buffer); await fsp.rename(tmp, filePath); } catch (err) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw err; }
}

function registerIpc() {
  const fromMain = (e) => mainWindow && e.sender === mainWindow.webContents;
  const guard = (e) => { if (!fromMain(e)) throw new Error('Not allowed.'); };

  ipcMain.handle('ready', async () => {
    const pending = win.pendingFile;
    win.pendingFile = null;
    let file = null;
    if (pending) {
      try { file = await readProject(pending); } catch (err) { file = { error: String(err.message || err), name: path.basename(pending) }; }
    }
    return { platform: process.platform, version: app.getVersion(), file, recovery: file ? null : await readRecovery(), gpu: GPU_MODE, test: !!TEST_HOME };
  });

  ipcMain.handle('open-dialog', async (e, opts = {}) => {
    if (!fromMain(e)) return [];
    const kind = opts.kind === 'media' ? 'media' : 'project';
    const res = await dialog.showOpenDialog(mainWindow, { title: opts.title || 'Open', properties: kind === 'media' ? ['openFile', 'multiSelections'] : ['openFile'], filters: filtersFor(kind) });
    if (res.canceled) return [];
    if (kind === 'media') return (await Promise.all(res.filePaths.map(describeMedia))).filter(Boolean);
    return [await readProject(res.filePaths[0])];
  });
  // Files dropped on the window, and footage a project names. Only files of a kind this app reads get a token.
  ipcMain.handle('media-from-paths', async (e, paths) => {
    guard(e);
    if (!Array.isArray(paths)) return [];
    return Promise.all(paths.slice(0, 5000).map((p) => (typeof p === 'string' && p ? describeMedia(p) : null)));
  });
  /**
   * Find the footage of a project again. Each entry names where the file was when the project was
   * saved (path) and where that was as seen from the project file (rel); if the project and its
   * footage were moved together, the second one still finds it.
   */
  ipcMain.handle('media-resolve', async (e, entries, projectPath) => {
    guard(e);
    const dir = typeof projectPath === 'string' && projectPath ? path.dirname(projectPath) : null;
    const out = [];
    for (const entry of Array.isArray(entries) ? entries.slice(0, 5000) : []) {
      let found = null;
      if (entry && typeof entry.path === 'string' && entry.path) found = await describeMedia(entry.path);
      // the place as seen from the project is written with "/", whichever computer saved it
      if (!found && dir && entry && typeof entry.rel === 'string' && entry.rel) found = await describeMedia(path.resolve(dir, ...entry.rel.split(/[\\/]/)));
      out.push(found);
    }
    return out;
  });
  ipcMain.handle('relative-path', (e, from, to) => {
    guard(e);
    try { return typeof from === 'string' && typeof to === 'string' && from && to ? path.relative(path.dirname(from), to).split(path.sep).join('/') : ''; } catch { return ''; }
  });
  /** Look for a missing file by its name in a folder the person points at (and the folders inside it, three deep). */
  ipcMain.handle('media-search', async (e, names) => {
    guard(e);
    const res = await dialog.showOpenDialog(mainWindow, { title: 'Choose the folder that holds the missing files', properties: ['openDirectory'] });
    if (res.canceled || !res.filePaths[0]) return null;
    const wanted = new Set((Array.isArray(names) ? names : []).map((n) => String(n).toLowerCase()));
    const found = {};
    let seen = 0;
    const walk = async (dir, depth) => {
      let entries;
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (++seen > 50000) return;
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) { if (depth < 3 && !ent.name.startsWith('.')) await walk(p, depth + 1); } else if (wanted.has(ent.name.toLowerCase()) && !found[ent.name.toLowerCase()]) {
          const d = await describeMedia(p);
          if (d) found[ent.name.toLowerCase()] = d;
        }
      }
    };
    await walk(res.filePaths[0], 0);
    return found;
  });

  ipcMain.handle('save-dialog', async (e, opts = {}) => {
    if (!fromMain(e)) return null;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: opts.title || 'Save',
      defaultPath: opts.defaultPath ? path.join(app.getPath(opts.kind === 'project' || !opts.kind ? 'documents' : 'videos'), cleanName(opts.defaultPath)) : undefined,
      filters: filtersFor(opts.kind),
    });
    if (res.canceled || !res.filePath) return null;
    allowed.add(res.filePath);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });

  ipcMain.handle('write-file', async (e, filePath, data, opts = {}) => {
    guard(e);
    if (typeof filePath !== 'string' || !allowed.has(filePath)) throw new Error('This file was not chosen in a file dialog.');
    const isProject = new RegExp(`\\.${EXT}$`, 'i').test(filePath);
    // Before the first save of a run, keep the project as it was: one step back if anything goes wrong.
    if (isProject && !backedUp.has(filePath)) {
      backedUp.add(filePath);
      try { if ((await fsp.stat(filePath)).size > 0) await fsp.copyFile(filePath, `${filePath}.bak`); } catch { /* nothing to back up */ }
    }
    await writeAtomic(filePath, bytesOf(data));
    if (isProject && opts.recent) remember(filePath);
    return true;
  });
  ipcMain.handle('remember', (e, filePath) => { if (fromMain(e) && typeof filePath === 'string' && allowed.has(filePath)) remember(filePath); });

  ipcMain.handle('recovery-write', async (e, data, note = {}) => {
    guard(e);
    await fsp.mkdir(recoveryDir(), { recursive: true });
    await writeAtomic(recoveryFile(), bytesOf(data));
    await writeAtomic(recoveryNote(), Buffer.from(JSON.stringify({ name: String(note.name || 'Untitled').slice(0, 200), path: typeof note.path === 'string' && allowed.has(note.path) ? note.path : null, time: Date.now() })));
    return true;
  });
  ipcMain.handle('recovery-clear', async (e) => { guard(e); await clearRecovery(); return true; });

  // A file written a piece at a time. It grows beside its target under another name and takes the
  // target's name only when it is complete, so a stopped export never leaves a broken film behind.
  ipcMain.handle('stream-open', async (e, target) => {
    guard(e);
    let filePath, proxy = null;
    if (target && typeof target.proxy === 'string') { await fsp.mkdir(proxyDir(), { recursive: true }); filePath = proxyFile(target.proxy); proxy = target.proxy; } else if (target && typeof target.path === 'string' && allowed.has(target.path)) filePath = target.path;
    else throw new Error('This file was not chosen in a file dialog.');
    const part = `${filePath}.insys-${process.pid}-${Date.now()}.part`;
    const handle = await fsp.open(part, 'w');
    const id = nextStream++;
    streams.set(id, { handle, part, target: filePath, proxy });
    return id;
  });
  ipcMain.handle('stream-write', async (e, id, position, data) => {
    guard(e);
    const s = streams.get(id);
    if (!s) throw new Error('This file is no longer open.');
    if (!(Number.isSafeInteger(position) && position >= 0)) throw new Error('Bad position.');
    const buffer = bytesOf(data);
    await s.handle.write(buffer, 0, buffer.length, position);
    return true;
  });
  ipcMain.handle('stream-close', async (e, id, keep) => {
    guard(e);
    const s = streams.get(id);
    if (!s) return null;
    streams.delete(id);
    await s.handle.close();
    if (!keep) { await fsp.rm(s.part, { force: true }); return null; }
    await fsp.rename(s.part, s.target);
    const stat = await fsp.stat(s.target);
    return s.proxy ? await describeMedia(s.target) : { path: s.target, name: path.basename(s.target), size: stat.size };
  });
  ipcMain.handle('proxy-find', async (e, key) => { guard(e); return typeof key === 'string' ? describeMedia(proxyFile(key)) : null; });
  ipcMain.handle('proxy-clear', async (e) => { guard(e); await fsp.rm(proxyDir(), { recursive: true, force: true }); return true; });

  ipcMain.handle('set-state', (e, s = {}) => {
    if (!fromMain(e)) return;
    win.dirty = !!s.dirty;
    mainWindow.setTitle(s.title ? `${String(s.title).slice(0, 120)}${s.dirty && !isMac ? ' •' : ''} - ${NAME}` : NAME);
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
  ipcMain.handle('show-in-folder', (e, p) => { if (fromMain(e) && typeof p === 'string' && (allowed.has(p) || tokenByPath.has(p))) shell.showItemInFolder(p); });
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
      const media = /^\/__media__\/([0-9a-f]{24})$/.exec(url.pathname);
      if (media) return serveMedia(request, media[1]);
      const file = path.normalize(path.join(APP_DIR, decodeURIComponent(url.pathname)));
      if (!file.startsWith(APP_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    if (process.platform === 'win32') app.setAppUserModelId('com.insys.video');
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
    contents.session.setPermissionCheckHandler(() => false);
  });
}
