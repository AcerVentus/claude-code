// InSys Photo: Electron main process.
// Everything that touches the disk or the operating system lives here. The
// page (app/) runs sandboxed and may only read and write files the user picked.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme, clipboard, nativeImage, ClipboardItem, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const APP_DIR = path.join(__dirname, 'app');
const isMac = process.platform === 'darwin';
const MAX_RECENT = 12;
const OPENABLE = /\.(insysphoto|psd|png|jpe?g|webp|gif|bmp|avif)$/i;
const MAX_FILE_BYTES = 1024 * 1024 * 1024;

protocol.registerSchemesAsPrivileged([
  { scheme: 'insys', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

// This app makes no network requests. As a last line of defence it is given no way to find any server
// by name, with or without a proxy, so that nothing in it can reach the internet even by mistake.
// (The spelling checker is the one part that would try: see whenReady below.)
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('no-proxy-server');

// ---- per-window state -------------------------------------------------------
const winState = new Map(); // webContents.id -> { allowed:Set<string>, dirty, pendingFile, pendingNew, closing, pristine }
const stateOf = (wc) => {
  if (!winState.has(wc.id)) winState.set(wc.id, { allowed: new Set(), dirty: false, pendingFile: null, pendingNew: null, closing: false, pristine: false });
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

function createWindow(fileToOpen, newDoc) {
  const win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 820, minHeight: 520,
    title: 'InSys Photo',
    backgroundColor: windowBackground(),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
    },
  });
  const wc = win.webContents;
  const st = stateOf(wc);
  st.pendingFile = fileToOpen || null;
  st.pendingNew = newDoc || null;
  const id = wc.id;

  win.once('ready-to-show', () => win.show());
  win.loadURL('insys://app/index.html');

  // The page never navigates anywhere and opens no windows of its own.
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.on('close', (e) => {
    if (!st.dirty || st.closing) return;
    e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2,
      message: 'Do you want to save the changes you made to this picture?',
      detail: "Your changes will be lost if you don't save them.",
    });
    if (choice === 0) wc.send('menu', 'save-and-close');
    else if (choice === 1) { st.closing = true; win.close(); }
  });
  win.on('closed', () => winState.delete(id));
  return win;
}

function windowForOpen() {
  // Reuse a window that has no picture open yet; otherwise open a new one.
  for (const win of BrowserWindow.getAllWindows()) {
    const st = winState.get(win.webContents.id);
    if (st && st.pristine && !st.dirty && !st.pendingFile && !st.pendingNew) return win;
  }
  return null;
}

async function readFileFor(wc, filePath) {
  const stat = await fsp.stat(filePath);
  if (stat.size > MAX_FILE_BYTES) throw new Error('This file is larger than 1 GB, which is more than can be opened.');
  const data = await fsp.readFile(filePath);
  stateOf(wc).allowed.add(filePath);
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

const fileArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && OPENABLE.test(a));

// ---- menu ---------------------------------------------------------------------
const send = (action) => (_item, fromWindow) => {
  const win = fromWindow || BrowserWindow.getFocusedWindow();
  if (win) win.webContents.send('menu', action);
  else if (action === 'open' || action === 'new') { createWindow(); }
};
// The lists of adjustments and filters come from the same files the window uses, so the menus cannot drift apart.
let registry = { adjustments: [], filters: [] };
async function loadRegistry() {
  try {
    const adjust = await import(pathToFileURL(path.join(APP_DIR, 'js', 'core', 'adjust.js')).toString());
    const filters = await import(pathToFileURL(path.join(APP_DIR, 'js', 'core', 'filters.js')).toString());
    registry = {
      adjustments: adjust.ADJUSTMENT_ORDER.map((t) => (t === '-' ? null : { id: t, label: adjust.ADJUSTMENTS[t].label, dots: adjust.ADJUSTMENTS[t].params.length > 0 })),
      filters: filters.FILTER_GROUPS.map((g) => ({ group: g, items: Object.keys(filters.FILTERS).filter((t) => filters.FILTERS[t].group === g).map((t) => ({ id: t, label: filters.FILTERS[t].label, dots: filters.FILTERS[t].params.some((p) => p.type !== 'hidden') })) })),
    };
  } catch (err) { console.error('The lists of adjustments and filters could not be loaded for the menu bar:', err && err.message); }
}

function buildMenu() {
  const recent = readRecent().filter((p) => fs.existsSync(p));
  const recentItems = recent.length
    ? [...recent.map((p) => ({ label: path.basename(p), sublabel: p, toolTip: p, click: () => openPath(p) })), { type: 'separator' }, { label: 'Clear Recent', click: clearRecent }]
    : [{ label: 'No recent files', enabled: false }];
  const adjustItems = (prefix) => registry.adjustments.map((a) => (a ? { label: a.label + (a.dots && prefix === 'adjust' ? '…' : ''), click: send(`${prefix}:${a.id}`) } : { type: 'separator' }));
  const filterMenus = registry.filters.map((g) => ({ label: g.group, submenu: g.items.map((f) => ({ label: f.label + (f.dots ? '…' : ''), click: send(`filter:${f.id}`) })) }));
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New…', accelerator: 'CmdOrCtrl+N', click: send('new') },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Open Recent', submenu: recentItems },
        { label: 'Add a Picture as a Layer…', click: send('place') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-as') },
        { label: 'Export…', accelerator: 'CmdOrCtrl+Alt+S', click: send('export') },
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
        { label: 'Cut', accelerator: 'CmdOrCtrl+X', click: send('cut') },
        { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: send('copy') },
        { label: 'Copy What You See', accelerator: 'CmdOrCtrl+Shift+C', click: send('copy-merged') },
        { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: send('paste') },
        { label: 'Paste in the Same Place', accelerator: 'CmdOrCtrl+Shift+V', click: send('paste-in-place') },
        { label: 'Clear', click: send('clear') },
        { type: 'separator' },
        { label: 'Fill…', accelerator: 'Shift+F5', click: send('fill') },
        { label: 'Outline the Selection…', click: send('stroke') },
        { label: 'Remove What Is Selected', click: send('heal-selection') },
        { type: 'separator' },
        { label: 'Free Transform', accelerator: 'CmdOrCtrl+T', click: send('transform') },
        { label: 'Flip Layer Left to Right', click: send('layer-flip-h') },
        { label: 'Flip Layer Top to Bottom', click: send('layer-flip-v') },
        { label: 'Rotate Layer 90° Clockwise', click: send('layer-rotate-cw') },
        { label: 'Rotate Layer 90° Anticlockwise', click: send('layer-rotate-ccw') },
      ],
    },
    {
      label: 'Image',
      submenu: [
        { label: 'Adjustments', submenu: [{ label: 'Auto Contrast', click: send('auto-contrast') }, { label: 'Auto Tone', click: send('auto-tone') }, { type: 'separator' }, ...adjustItems('adjust')] },
        { type: 'separator' },
        { label: 'Picture Size…', click: send('image-size') },
        { label: 'Canvas Size…', click: send('canvas-size') },
        { label: 'Crop to the Selection', click: send('crop-selection') },
        { label: 'Trim Transparent Edges', click: send('trim') },
        { type: 'separator' },
        { label: 'Rotate 90° Clockwise', click: send('rotate-cw') },
        { label: 'Rotate 90° Anticlockwise', click: send('rotate-ccw') },
        { label: 'Rotate 180°', click: send('rotate-180') },
        { label: 'Flip Left to Right', click: send('flip-h') },
        { label: 'Flip Top to Bottom', click: send('flip-v') },
      ],
    },
    {
      label: 'Layer',
      submenu: [
        { label: 'New Layer', accelerator: 'CmdOrCtrl+Shift+N', click: send('layer-new') },
        { label: 'New Adjustment Layer', submenu: adjustItems('adjlayer') },
        { label: 'New Layer from the Selection', accelerator: 'CmdOrCtrl+J', click: send('layer-from-copy') },
        { label: 'Duplicate Layer', click: send('layer-duplicate') },
        { label: 'Delete Layer', click: send('layer-delete') },
        { label: 'Rename Layer…', click: send('layer-rename') },
        { type: 'separator' },
        { label: 'Add a Mask', click: send('mask-add') },
        { label: 'Add a Mask That Hides Everything', click: send('mask-hide-all') },
        { label: 'Invert the Mask', click: send('mask-invert') },
        { label: 'Apply the Mask', click: send('mask-apply') },
        { label: 'Delete the Mask', click: send('mask-delete') },
        { type: 'separator' },
        { label: 'Effects…', click: send('layer-effects') },
        { label: 'Change the Text…', click: send('text-edit') },
        { label: 'Turn Text into Pixels', click: send('layer-rasterize') },
        { label: 'Lock or Unlock', click: send('layer-lock') },
        { type: 'separator' },
        { label: 'Move Up', accelerator: 'CmdOrCtrl+]', click: send('layer-up') },
        { label: 'Move Down', accelerator: 'CmdOrCtrl+[', click: send('layer-down') },
        { type: 'separator' },
        { label: 'Merge with the Layer Below', accelerator: 'CmdOrCtrl+E', click: send('merge-down') },
        { label: 'Merge the Visible Layers', accelerator: 'CmdOrCtrl+Shift+E', click: send('merge-visible') },
        { label: 'Flatten the Picture', click: send('flatten') },
      ],
    },
    {
      label: 'Select',
      submenu: [
        { label: 'All', accelerator: 'CmdOrCtrl+A', click: send('select-all') },
        { label: 'Deselect', accelerator: 'CmdOrCtrl+D', click: send('deselect') },
        { label: 'Invert', accelerator: 'CmdOrCtrl+Shift+I', click: send('select-invert') },
        { type: 'separator' },
        { label: 'What Is on This Layer', click: send('select-layer') },
        { label: 'By Colour…', click: send('select-color') },
        { type: 'separator' },
        { label: 'Feather…', click: send('feather') },
        { label: 'Grow…', click: send('grow') },
        { label: 'Shrink…', click: send('shrink') },
        { label: 'Border…', click: send('border') },
      ],
    },
    { label: 'Filter', submenu: [{ label: 'Repeat the Last Filter', accelerator: 'CmdOrCtrl+Alt+F', click: send('filter-repeat') }, { type: 'separator' }, ...filterMenus] },
    {
      label: 'View',
      submenu: [
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: send('zoom-in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: send('zoom-out') },
        { label: 'Fit the Window', accelerator: 'CmdOrCtrl+0', click: send('zoom-fit') },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+1', click: send('zoom-100') },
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
        { label: 'About InSys Photo', click: send('about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC ------------------------------------------------------------------------
const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
const FILTERS = {
  image: [{ name: 'Pictures and projects', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'psd', 'insysphoto'] }],
  project: [{ name: 'InSys Photo project', extensions: ['insysphoto'] }],
  png: [{ name: 'PNG picture', extensions: ['png'] }],
  jpeg: [{ name: 'JPEG picture', extensions: ['jpg', 'jpeg'] }],
  webp: [{ name: 'WebP picture', extensions: ['webp'] }],
  psd: [{ name: 'Photoshop file', extensions: ['psd'] }],
};
const filtersFor = (kind) => FILTERS[kind] || FILTERS.image;
const cleanName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 200) || 'file';
const EDIT_COMMANDS = { undo: 'undo', redo: 'redo', cut: 'cut', copy: 'copy', paste: 'paste', 'select-all': 'selectAll', clear: 'delete' };

function registerIpc() {
  ipcMain.handle('ready', async (e) => {
    const st = stateOf(e.sender);
    const pending = st.pendingFile, newDoc = st.pendingNew;
    st.pendingFile = null; st.pendingNew = null;
    let file = null;
    if (pending) {
      try { file = await readFileFor(e.sender, pending); addRecent(pending); } catch (err) { file = { error: String(err.message || err), name: path.basename(pending) }; }
    }
    return { platform: process.platform, version: app.getVersion(), file, newDoc };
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
      try { out.push(await readFileFor(e.sender, p)); addRecent(p); } catch (err) { out.push({ path: p, name: path.basename(p), data: new Uint8Array(0), error: String(err.message || err) }); }
    }
    return out;
  });

  ipcMain.handle('save-dialog', async (e, opts = {}) => {
    const res = await dialog.showSaveDialog(winOf(e), {
      title: opts.title || 'Save',
      defaultPath: opts.defaultPath ? (path.isAbsolute(opts.defaultPath) ? opts.defaultPath : path.join(app.getPath('pictures'), cleanName(opts.defaultPath))) : undefined,
      filters: filtersFor(opts.kind),
    });
    if (res.canceled || !res.filePath) return null;
    stateOf(e.sender).allowed.add(res.filePath);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });

  // Writes go to a temporary file first and are then renamed over the target,
  // so a crash or a full disk cannot leave a half-written picture behind.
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
    st.pristine = !s.hasDoc;
    win.setTitle(s.title ? `${s.title}${s.dirty && !isMac ? ' •' : ''} - InSys Photo` : 'InSys Photo');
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
  ipcMain.handle('open-in-new-window', (e, p) => { if (stateOf(e.sender).allowed.has(p)) createWindow(p); });
  ipcMain.handle('new-window', (_e, spec) => {
    const n = (v) => (Number.isInteger(v) && v >= 1 && v <= 16000 ? v : null);
    const ok = spec && n(spec.width) && n(spec.height);
    const bg = ok && Array.isArray(spec.background) && spec.background.length === 4 && spec.background.every((v) => Number.isInteger(v) && v >= 0 && v <= 255) ? spec.background : null;
    createWindow(null, ok ? { width: spec.width, height: spec.height, background: bg } : null);
  });
  // Copy and paste of pictures go through here, because the page itself is not given clipboard permission.
  ipcMain.handle('clipboard-read-image', async () => {
    try {
      for (const item of await clipboard.read()) {
        const type = item.types.includes('image/png') ? 'image/png' : item.types.find((t) => /^image\/(jpeg|webp|bmp|gif|tiff)$/.test(t));
        if (!type) continue;
        const bytes = Buffer.from(await (await item.getType(type)).arrayBuffer());
        if (type === 'image/png') return bytes;
        const img = nativeImage.createFromBuffer(bytes);
        if (!img.isEmpty()) return img.toPNG();
      }
    } catch { /* nothing usable on the clipboard */ }
    return null;
  });
  ipcMain.handle('clipboard-write-image', async (_e, png) => {
    if (!png || png.byteLength > 512 * 1024 * 1024) return false;
    const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
    if (nativeImage.createFromBuffer(bytes).isEmpty()) return false; // only real pictures go out
    try { await clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]); return true; } catch { return false; }
  });
  // The Edit menu inside a text box (a layer name, a number) works on that text.
  ipcMain.handle('edit-command', (e, name) => { const fn = EDIT_COMMANDS[name]; if (fn) e.sender[fn](); });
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

  app.whenReady().then(async () => {
    // This app makes no network requests. Its windows check no spelling, but on Windows and Linux the
    // spelling checker of the engine would still fetch a dictionary from a Google server each time the
    // app starts. So the place it would download from is pointed at the app itself, it is told to check
    // no language and is switched off, and any request to a web address is cancelled.
    const ses = session.defaultSession;
    ses.setSpellCheckerDictionaryDownloadURL('insys://app/no-dictionaries/');
    if (!isMac) ses.setSpellCheckerLanguages([]); // on the Mac the system checks spelling and there is nothing to download
    ses.setSpellCheckerEnabled(false);
    ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, done) => done({ cancel: true }));
    protocol.handle('insys', (request) => {
      const url = new URL(request.url);
      if (url.host !== 'app') return new Response('Not found', { status: 404 });
      const file = path.normalize(path.join(APP_DIR, decodeURIComponent(url.pathname)));
      if (!file.startsWith(APP_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    registerIpc();
    await loadRegistry();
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
