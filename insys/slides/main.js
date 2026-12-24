// InSys Slides: Electron main process.
// Everything that touches the disk or the operating system lives here. The page
// (app/) runs sandboxed and may only read and write files the user picked.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme, session, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const APP_DIR = path.join(__dirname, 'app');
const isMac = process.platform === 'darwin';
const MAX_RECENT = 12;
const DECK_EXT = ['pptx', 'ppsx', 'potx', 'pptm', 'ppsm', 'potm'];
const isDeckFile = (p) => new RegExp(`\\.(${DECK_EXT.join('|')})$`, 'i').test(p);
const isShowFile = (p) => /\.pps[xm]$/i.test(p);

// Tests point the app at a throwaway folder so they never touch real settings or presentations.
const TEST_HOME = process.env.INSYS_SLIDES_DATA || '';
if (TEST_HOME) app.setPath('userData', path.join(TEST_HOME, 'data'));

// This app makes no network requests. The engine is given no way to find a server by name, and the
// word lists its spelling checker would otherwise fetch from a Google server (Windows and Linux)
// come from inside the app: see insys/design/js/offline.cjs.
const offline = require('./app/vendor/suite/offline.cjs');
offline.beforeReady(app, path.join(APP_DIR, 'vendor', 'dictionaries'));

protocol.registerSchemesAsPrivileged([
  { scheme: 'insys', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);

// ---- what the app remembers between runs ------------------------------------------
const stateFile = () => path.join(app.getPath('userData'), 'state.json');
function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    return { recent: Array.isArray(s.recent) ? s.recent.filter((p) => typeof p === 'string') : [], bounds: s.bounds && typeof s.bounds === 'object' ? s.bounds : null };
  } catch { return { recent: [], bounds: null }; }
}
function writeState(s) {
  try { fs.mkdirSync(path.dirname(stateFile()), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s)); } catch { /* not fatal */ }
}
function remember(p) {
  const s = readState();
  if (s.recent[0] === p) return;
  writeState({ ...s, recent: [p, ...s.recent.filter((x) => x !== p)].slice(0, MAX_RECENT) });
  try { app.addRecentDocument(p); } catch { /* not on every platform */ }
  buildMenu();
}
function clearRecent() {
  writeState({ ...readState(), recent: [] });
  try { app.clearRecentDocuments(); } catch { /* ignore */ }
  buildMenu();
}
const recentList = () => readState().recent.filter((p) => fs.existsSync(p));

// Copies of presentations with unsaved changes, kept so that a crash or a power cut loses little.
// One file per presentation: four bytes saying how long the facts about it are, the facts as JSON,
// then the presentation itself. One file, written in one go, so a copy is never half there.
const recoveryDir = () => path.join(app.getPath('userData'), 'recovery');
const safeId = (id) => (typeof id === 'string' && /^[a-z0-9]{4,40}$/i.test(id) ? id : null);
async function readRecovered() {
  const out = [];
  let names = [];
  try { names = await fsp.readdir(recoveryDir()); } catch { return out; }
  for (const n of names.filter((x) => x.endsWith('.insysrec'))) {
    try {
      const id = safeId(n.slice(0, -9));
      if (!id) continue;
      const buf = await fsp.readFile(path.join(recoveryDir(), n));
      const len = buf.readUInt32LE(0);
      if (len > 4096 || len + 4 > buf.length) continue;
      const meta = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'));
      const file = typeof meta.path === 'string' && meta.path && fs.existsSync(meta.path) ? meta.path : null;
      out.push({ id, name: String(meta.name || 'Presentation').slice(0, 120), path: file, data: buf.subarray(4 + len) });
    } catch { /* a copy that cannot be read is skipped */ }
  }
  return out;
}

// ---- per-window state -------------------------------------------------------
// A window holds any number of presentations, one per tab. The page tells this process how many
// have unsaved changes and which files they are (see 'set-state').
const winState = new Map(); // webContents.id -> state
const stateOf = (wc) => {
  if (!winState.has(wc.id)) {
    winState.set(wc.id, {
      allowed: new Set(), folders: new Set(),   // files and folders the user chose in a dialog
      pending: [], ready: false,                // files waiting for the page to finish loading
      incoming: [],                             // presentations moved here from another window, waiting likewise
      unsaved: 0, paths: [], names: [], closing: false, first: false,
    });
  }
  return winState.get(wc.id);
};
let lastFocused = null;
let quitting = false;

// The colour of the window behind the page. On Windows a hair of it can show between the menu bar and
// the page, so it is the colour of the row of document tabs (--surface in the suite stylesheet) in the
// theme in use, and it changes with the theme.
function windowBackground() { return nativeTheme.shouldUseDarkColors ? '#1a1a19' : '#f4f4f1'; }
function paintWindows() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && winState.has(w.webContents.id)) w.setBackgroundColor(windowBackground());
}
nativeTheme.on('updated', paintWindows);

/** Where a window made by dragging a tab out should appear: under the mouse, kept on that screen. */
function placeNear(at) {
  const area = screen.getDisplayNearestPoint({ x: Math.round(at.x), y: Math.round(at.y) }).workArea;
  const width = Math.min(1440, area.width), height = Math.min(920, area.height);
  return {
    width, height,
    x: Math.round(Math.max(area.x, Math.min(at.x - 120, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(at.y - 20, area.y + area.height - height))),
  };
}

function createWindow(filesToOpen = [], { docs = [], at = null } = {}) {
  const b = TEST_HOME ? null : readState().bounds;
  const win = new BrowserWindow({
    width: (b && b.width) || 1440, height: (b && b.height) || 920, minWidth: 900, minHeight: 560,
    ...(at ? placeNear(at) : {}),
    title: 'InSys Slides',
    backgroundColor: windowBackground(),
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  });
  const wc = win.webContents;
  const st = stateOf(wc);
  st.pending = [...filesToOpen];
  st.incoming = [...docs];
  st.first = BrowserWindow.getAllWindows().filter((w) => winState.has(w.webContents.id)).length === 1;
  const id = wc.id;
  lastFocused = win;
  win.on('focus', () => { lastFocused = win; });
  win.once('ready-to-show', () => win.show());
  win.loadURL('insys://app/index.html');

  // The page never navigates anywhere. The one window it may open is the show (the slides as the
  // audience sees them), on the screen the presenter chose.
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    const u = showUrl(url);
    if (!u) return { action: 'deny' };
    const want = Number(u.searchParams.get('display'));
    const full = u.searchParams.get('full') === '1';
    const displays = screen.getAllDisplays();
    const display = displays.find((d) => d.id === want) || screen.getDisplayMatching(win.getBounds());
    const area = display.bounds;
    const opts = full
      // On a Mac the window is put into the plain kind of full screen once it exists (see fillScreen).
      ? { x: area.x, y: area.y, width: area.width, height: area.height, frame: false, ...(isMac ? {} : { fullscreen: true }) }
      : { x: area.x + Math.round(area.width * 0.1), y: area.y + Math.round(area.height * 0.1), width: Math.round(area.width * 0.8), height: Math.round(area.height * 0.8) };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        ...opts, title: 'InSys Slides: show', backgroundColor: '#000000', autoHideMenuBar: true, show: true,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
      },
    };
  });
  wc.on('did-create-window', (child, details) => {
    child.setMenuBarVisibility(false);
    // the window loads the show's own page and nothing else
    child.webContents.on('will-navigate', (e, url) => { if (!showUrl(url)) e.preventDefault(); });
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    if (isMac) {
      const u = showUrl(details && details.url);
      if (u && u.searchParams.get('full') === '1') {
        // This window fills its screen after the presenter's own window does (the page asks for
        // that next, see 'set-full-screen'), or at once when that window fills its screen already.
        showWindows.set(win, child);
        if (isFull(win)) fillScreen(child);
        child.on('close', () => { leaveScreen(child); });
        child.once('closed', () => { if (showWindows.get(win) === child) showWindows.delete(win); });
      }
    }
    win.once('closed', () => { if (!child.isDestroyed()) { if (isMac) leaveScreen(child); child.destroy(); } });
  });
  wc.on('context-menu', (_e, params) => { showContextMenu(win, params).catch(() => {}); });

  // With unsaved changes the page asks, presentation by presentation, before the window goes.
  win.on('close', (e) => {
    if (!TEST_HOME && !win.isMaximized() && !isFull(win)) { const s = readState(); const [width, height] = win.getSize(); writeState({ ...s, bounds: { width, height } }); }
    if (st.unsaved && !st.closing) {
      e.preventDefault();
      wc.send('menu', 'close-window');
      return;
    }
    if (isMac) leaveScreen(win); // a window that goes during a show gives the Dock and menu bar back
  });
  win.on('closed', () => {
    winState.delete(id);
    if (lastFocused === win) lastFocused = null;
    if (quitting && !mainWindows().length) app.quit();
  });
  return win;
}
/**
 * Whether a window fills its screen. On a Mac the show uses the plain kind of full screen: it is
 * there at once, with no slide into a space of its own, and a window on a second screen stays
 * as it is (with "Displays have separate Spaces" turned off, the system's own full screen blanks
 * every other screen, which would blank the presenter's).
 */
const isFull = (win) => win.isFullScreen() || (isMac && win.isSimpleFullScreen());
/**
 * The Mac's plain full screen, for one window or for two (the presenter's and the audience's).
 * A window that enters it notes how the Dock and menu bar were and puts that back when it leaves,
 * so windows have to leave in the reverse of the order they entered: otherwise the last one to
 * leave puts back "hidden", and the Dock and menu bar stay away after the show. `filling` keeps
 * that order, and leaveScreen keeps to it whichever window is asked to leave first.
 */
const filling = [];
const showWindows = new Map(); // a presenter's window -> its audience window that is to fill a screen
function fillScreen(win) {
  if (win.isDestroyed() || win.isSimpleFullScreen()) return;
  win.setSimpleFullScreen(true);
  filling.push(win);
}
function leaveScreen(win) {
  const at = filling.indexOf(win);
  const later = at < 0 ? [] : filling.splice(at).slice(1).filter((w) => !w.isDestroyed() && w.isSimpleFullScreen());
  for (const w of [...later].reverse()) w.setSimpleFullScreen(false);
  if (!win.isDestroyed() && win.isSimpleFullScreen()) win.setSimpleFullScreen(false);
  for (const w of later) fillScreen(w); // windows that entered later, and are staying, fill their screens again
}
/** The address of the show's page inside the app, or null for any other address. */
function showUrl(url) {
  let u = null;
  try { u = new URL(url); } catch { return null; }
  return u.protocol === 'insys:' && u.host === 'app' && u.pathname === '/show.html' ? u : null;
}
const mainWindows = () => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && winState.has(w.webContents.id));

// ---- moving presentations between windows -------------------------------------------------
// A tab can be taken out into a window of its own and put back into another window. The page
// that has the presentation packs it up (with unsaved changes and undo history) and hands it to
// 'move-doc'; this process passes it to the page of the window it is going to.
function otherWindows(win) { return mainWindows().filter((w) => w !== win); }
function windowLabel(win) {
  const names = stateOf(win.webContents).names;
  if (!names.length) return 'Empty window';
  return names.length === 1 ? names[0] : `${names[0]} and ${names.length - 1} more`;
}
function requestDocs(from, to, docId = null) {
  if (!from || !to || from === to || from.isDestroyed() || to.isDestroyed()) return false;
  from.webContents.send('release-docs', { target: to.id, docId, all: docId == null });
  return true;
}
function mergeAllWindows(into) {
  const win = into || BrowserWindow.getFocusedWindow() || lastFocused;
  if (!win || win.isDestroyed() || !winState.has(win.webContents.id)) return;
  for (const w of otherWindows(win)) requestDocs(w, win);
  win.focus();
}
/** The window a newly opened file gets a tab in: the one that has it already, the one in front, or the one used last. */
function windowForOpen(filePath) {
  const all = mainWindows();
  const holder = all.find((w) => { const st = winState.get(w.webContents.id); return st && (st.paths.includes(filePath) || st.pending.includes(filePath)); });
  const focused = BrowserWindow.getFocusedWindow();
  return holder || (focused && winState.has(focused.webContents.id) ? focused : null) || (lastFocused && !lastFocused.isDestroyed() ? lastFocused : null) || all[0] || null;
}

async function readDeckFor(wc, filePath, { fromSystem = false } = {}) {
  const data = await fsp.readFile(filePath);
  stateOf(wc).allowed.add(filePath);
  remember(filePath);
  // a PowerPoint Show opened from the system goes straight to the show, as it does in PowerPoint
  return { path: filePath, name: path.basename(filePath), data, show: fromSystem && isShowFile(filePath) };
}
async function openPath(filePath, opts = {}) {
  filePath = path.resolve(filePath);
  let stat;
  try { stat = await fsp.stat(filePath); } catch { dialog.showErrorBox('Could not open the presentation', `${filePath} is no longer there.`); return; }
  if (!stat.isFile()) return;
  const win = windowForOpen(filePath);
  if (!win) { createWindow([filePath]); return; }
  const st = stateOf(win.webContents);
  if (!st.ready) {
    if (!st.pending.includes(filePath)) st.pending.push(filePath);
  } else {
    try { win.webContents.send('open-file', await readDeckFor(win.webContents, filePath, { fromSystem: opts.fromSystem !== false })); }
    catch (err) { dialog.showErrorBox('Could not open the presentation', String(err.message || err)); return; }
  }
  if (win.isMinimized()) win.restore();
  win.focus();
}
const fileArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && isDeckFile(a));

// ---- right-click: spelling first, then what the page offers for the place clicked -------------------
async function showContextMenu(w, params) {
  const wc = w.webContents;
  const items = [];
  if (params.misspelledWord) {
    const list = (params.dictionarySuggestions || []).slice(0, 6);
    if (list.length) for (const s of list) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    else items.push({ label: 'No spelling suggestions', enabled: false });
    items.push({ label: `Add “${params.misspelledWord.slice(0, 40)}” to the dictionary`, click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord) }, { type: 'separator' });
  }
  const inField = params.isEditable && params.formControlType && params.formControlType !== 'none';
  if (inField) {
    items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' });
  } else {
    let offered = [];
    try { offered = await wc.executeJavaScript('window.insysContext ? window.insysContext() : []', true); } catch { offered = []; }
    for (const it of Array.isArray(offered) ? offered.slice(0, 40) : []) {
      if (it === '-') items.push({ type: 'separator' });
      else if (it && it.role && ['cut', 'copy', 'paste'].includes(it.role)) items.push({ role: it.role, label: String(it.label).slice(0, 80), enabled: !it.disabled });
      else if (it && typeof it.action === 'string' && /^[a-z0-9-]{1,40}$/.test(it.action)) items.push({ label: String(it.label).slice(0, 80), enabled: !it.disabled, click: () => wc.send('menu', it.action) });
    }
  }
  while (items.length && items[items.length - 1].type === 'separator') items.pop();
  if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
}

// ---- menu ---------------------------------------------------------------------
const send = (action) => (_item, fromWindow) => {
  const win = (fromWindow && winState.has(fromWindow.webContents.id) ? fromWindow : null) || lastFocused || mainWindows()[0];
  if (win && !win.isDestroyed()) win.webContents.send('menu', action);
  else if (action === 'open' || action === 'new') createWindow();
};
function buildMenu() {
  const recent = recentList();
  const recentItems = recent.length
    ? [...recent.map((p) => ({ label: path.basename(p), sublabel: p, toolTip: p, click: () => openPath(p, { fromSystem: false }) })), { type: 'separator' }, { label: 'Clear Recent', click: clearRecent }]
    : [{ label: 'No recent presentations', enabled: false }];
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Presentation', accelerator: 'CmdOrCtrl+N', click: send('new') },
        { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow() },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: send('open') },
        { label: 'Open Recent', submenu: recentItems },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: send('close-tab') },
        { label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W', click: (_item, win) => { const w = win || BrowserWindow.getFocusedWindow(); if (w) w.close(); } },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: send('save-as') },
        { label: 'Save as Template…', click: send('save-template') },
        { label: 'Save as Show…', click: send('save-show') },
        { type: 'separator' },
        { label: 'Export as PDF…', click: send('export-pdf') },
        { label: 'Export Slides as Pictures…', click: send('export-images') },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: send('print') },
        { type: 'separator' },
        { label: 'Slide Size…', click: send('slide-size') },
        { label: 'Presentation Properties…', click: send('properties') },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: send('undo') },
        { label: 'Redo', accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y', click: send('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
        { label: 'Duplicate', accelerator: 'CmdOrCtrl+D', click: send('duplicate') },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', click: send('select-all') },
        { type: 'separator' },
        { label: 'Find and Replace…', accelerator: 'CmdOrCtrl+F', click: send('find') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Slides', click: send('view-normal') },
        { label: 'All Slides', click: send('view-sorter') },
        { label: 'Outline', click: send('view-outline') },
        { label: 'Masters and Layouts', click: send('view-master') },
        { label: 'Speaker Notes', click: send('toggle-notes') },
        { type: 'separator' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: send('zoom-in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: send('zoom-out') },
        { label: 'Fit Slide to Window', accelerator: 'CmdOrCtrl+0', click: send('zoom-fit') },
        { type: 'separator' },
        { label: 'Grid', click: send('toggle-grid') },
        { label: 'Guides', click: send('toggle-guides') },
        { label: 'Show or Hide Slide List', accelerator: 'CmdOrCtrl+B', click: send('toggle-sidebar') },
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
    {
      label: 'Slide',
      submenu: [
        { label: 'New Slide', accelerator: 'CmdOrCtrl+M', click: send('new-slide') },
        { label: 'Duplicate Slide', accelerator: 'CmdOrCtrl+Shift+D', click: send('duplicate-slide') },
        { label: 'Delete Slide', click: send('delete-slide') },
        { label: 'Hide or Show Slide', click: send('hide-slide') },
        { type: 'separator' },
        { label: 'Layout…', click: send('layout') },
        { label: 'Theme…', click: send('theme') },
        { label: 'Transition…', click: send('transition') },
        { label: 'Reset Slide', click: send('reset-slide') },
      ],
    },
    {
      label: 'Show',
      submenu: [
        { label: 'From the First Slide', accelerator: 'F5', click: send('show-start') },
        { label: 'From This Slide', accelerator: 'Shift+F5', click: send('show-here') },
        { label: 'In a Window', click: send('show-window') },
        { label: 'Presenter View', accelerator: 'Alt+F5', click: send('show-presenter') },
      ],
    },
    {
      label: 'Window', role: 'window',
      submenu: [
        { role: 'minimize' }, { role: 'zoom' },
        { type: 'separator' },
        { label: 'Show Next Tab', accelerator: 'Ctrl+Tab', click: send('next-tab') },
        { label: 'Show Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: send('prev-tab') },
        { type: 'separator' },
        { label: 'Move Tab to New Window', click: send('detach-tab') },
        { label: 'Merge All Windows', click: (_item, win) => mergeAllWindows(win) },
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : []),
      ],
    },
    { role: 'help', submenu: [{ label: 'Keyboard Shortcuts', click: send('shortcuts') }, { label: 'About InSys Slides', click: send('about') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC ------------------------------------------------------------------------
const winOf = (e) => BrowserWindow.fromWebContents(e.sender);
const known = (e) => winState.has(e.sender.id);
const FILTERS = {
  deck: [{ name: 'Presentations', extensions: DECK_EXT }],
  pptx: [{ name: 'PowerPoint presentation', extensions: ['pptx'] }],
  potx: [{ name: 'PowerPoint template', extensions: ['potx'] }],
  ppsx: [{ name: 'PowerPoint show', extensions: ['ppsx'] }],
  pptm: [{ name: 'PowerPoint presentation with macros', extensions: ['pptm'] }],
  potm: [{ name: 'PowerPoint template with macros', extensions: ['potm'] }],
  ppsm: [{ name: 'PowerPoint show with macros', extensions: ['ppsm'] }],
  theme: [{ name: 'Presentations and templates', extensions: DECK_EXT }],
  pdf: [{ name: 'PDF document', extensions: ['pdf'] }],
  png: [{ name: 'PNG picture', extensions: ['png'] }],
  jpeg: [{ name: 'JPEG picture', extensions: ['jpg', 'jpeg'] }],
  image: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'] }],
};
const filtersFor = (kind) => FILTERS[kind] || FILTERS.pptx;
const cleanName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 120).trim() || 'Presentation';
let lastDir = null;
const startDir = () => { if (lastDir && fs.existsSync(lastDir)) return lastDir; try { return app.getPath('documents'); } catch { return app.getPath('home'); } };

/** Writes to a temporary file first, then renames it over the target, so a crash or a full disk cannot leave half a file. */
async function writeAtomic(filePath, buffer) {
  const tmp = `${filePath}.insys-${process.pid}-${Date.now()}.tmp`;
  try { await fsp.writeFile(tmp, buffer); await fsp.rename(tmp, filePath); } catch (err) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw err; }
}
const toBuffer = (data) => Buffer.from(data.buffer, data.byteOffset, data.byteLength);
const PAGE_SIZES = { A4: { width: 210000, height: 297000 }, Letter: { width: 215900, height: 279400 } };

function registerIpc() {
  ipcMain.handle('ready', async (e) => {
    if (!known(e)) return {};
    const st = stateOf(e.sender);
    const files = [];
    for (const p of st.pending.splice(0)) {
      try { files.push(await readDeckFor(e.sender, p, { fromSystem: true })); } catch (err) { files.push({ error: String(err.message || err), name: path.basename(p) }); }
    }
    st.ready = true;
    const docs = st.incoming.splice(0);
    const win = winOf(e);
    // copies kept after a crash are offered once, in the first window
    const recovered = st.first && !docs.length ? await readRecovered() : [];
    for (const r of recovered) if (r.path) st.allowed.add(r.path);
    return { platform: process.platform, version: app.getVersion(), files, docs, recovered, windowId: win ? win.id : 0, test: !!TEST_HOME };
  });

  ipcMain.handle('open-dialog', async (e, opts = {}) => {
    if (!known(e)) return [];
    const kind = ['image', 'theme'].includes(opts.kind) ? opts.kind : 'deck';
    const res = await dialog.showOpenDialog(winOf(e), { title: String(opts.title || 'Open').slice(0, 80), properties: opts.multiple ? ['openFile', 'multiSelections'] : ['openFile'], filters: filtersFor(kind), defaultPath: startDir() });
    if (res.canceled) return [];
    const out = [];
    for (const p of res.filePaths) {
      lastDir = path.dirname(p);
      if (kind === 'deck') out.push(await readDeckFor(e.sender, p));
      else out.push({ path: null, name: path.basename(p), data: await fsp.readFile(p) }); // pictures and themes are only read
    }
    return out;
  });
  // Only presentations on the recent list can be opened by path.
  ipcMain.handle('open-path', async (e, p) => {
    if (!known(e) || typeof p !== 'string' || !readState().recent.includes(p)) return null;
    try { return await readDeckFor(e.sender, p); } catch { return null; }
  });
  ipcMain.handle('recent', (e) => (known(e) ? recentList().map((p) => ({ path: p, name: path.basename(p), folder: path.dirname(p) })) : []));
  ipcMain.handle('dropped-file', async (e, p) => {
    if (!known(e) || typeof p !== 'string' || !isDeckFile(p)) return false;
    try { if ((await fsp.stat(p)).isFile()) { stateOf(e.sender).allowed.add(p); remember(p); return true; } } catch { /* not a file we can reach */ }
    return false;
  });

  ipcMain.handle('save-dialog', async (e, opts = {}) => {
    if (!known(e)) return null;
    const res = await dialog.showSaveDialog(winOf(e), {
      title: String(opts.title || 'Save').slice(0, 80),
      defaultPath: path.join(startDir(), cleanName(opts.defaultPath || 'Presentation.pptx')),
      filters: filtersFor(opts.kind),
    });
    if (res.canceled || !res.filePath) return null;
    lastDir = path.dirname(res.filePath);
    stateOf(e.sender).allowed.add(res.filePath);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });
  ipcMain.handle('write-file', async (e, filePath, data, opts = {}) => {
    if (!known(e)) throw new Error('Not allowed.');
    if (typeof filePath !== 'string' || !stateOf(e.sender).allowed.has(filePath)) throw new Error('This file was not chosen in a file dialog.');
    await writeAtomic(filePath, toBuffer(data));
    if (opts.recent && isDeckFile(filePath)) remember(filePath);
    return true;
  });
  ipcMain.handle('choose-folder', async (e, opts = {}) => {
    if (!known(e)) return null;
    const res = await dialog.showOpenDialog(winOf(e), { title: String(opts.title || 'Choose a folder').slice(0, 80), properties: ['openDirectory', 'createDirectory'], defaultPath: startDir() });
    if (res.canceled) return null;
    stateOf(e.sender).folders.add(res.filePaths[0]);
    return res.filePaths[0];
  });
  ipcMain.handle('write-in-folder', async (e, folder, name, data) => {
    if (!known(e)) throw new Error('Not allowed.');
    if (!stateOf(e.sender).folders.has(folder)) throw new Error('This folder was not chosen in a folder dialog.');
    const base = cleanName(name);
    const ext = path.extname(base);
    const stem = base.slice(0, base.length - ext.length);
    let target = path.join(folder, base);
    for (let i = 2; fs.existsSync(target); i++) target = path.join(folder, `${stem} (${i})${ext}`);
    await fsp.writeFile(target, toBuffer(data));
    stateOf(e.sender).allowed.add(target);     // so that "Show in folder" may point at it
    return target;
  });

  ipcMain.handle('save-recovery', async (e, id, meta, data) => {
    if (!known(e) || !safeId(id)) return false;
    await fsp.mkdir(recoveryDir(), { recursive: true });
    const st = stateOf(e.sender);
    const facts = Buffer.from(JSON.stringify({ name: String((meta && meta.name) || 'Presentation').slice(0, 120), path: meta && typeof meta.path === 'string' && st.allowed.has(meta.path) ? meta.path : null, saved: Date.now() }));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(facts.length, 0);
    await writeAtomic(path.join(recoveryDir(), `${id}.insysrec`), Buffer.concat([head, facts, toBuffer(data)]));
    return true;
  });
  ipcMain.handle('clear-recovery', async (e, id) => {
    if (!known(e) || !safeId(id)) return false;
    await fsp.rm(path.join(recoveryDir(), `${id}.insysrec`), { force: true }).catch(() => {});
    return true;
  });

  ipcMain.handle('set-state', (e, s = {}) => {
    const win = winOf(e);
    if (!win || !known(e)) return;
    const st = stateOf(e.sender);
    st.unsaved = Math.max(0, Number(s.unsaved) || 0);
    st.paths = Array.isArray(s.paths) ? s.paths.filter((p) => typeof p === 'string' && st.allowed.has(p)) : [];
    st.names = Array.isArray(s.names) ? s.names.filter((n) => typeof n === 'string').slice(0, 200).map((n) => n.slice(0, 200)) : [];
    win.setTitle(s.title ? `${String(s.title).slice(0, 120)}${s.dirty && !isMac ? ' •' : ''} - InSys Slides` : 'InSys Slides');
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
  ipcMain.handle('close-now', (e) => { const win = winOf(e); if (win && known(e)) { stateOf(e.sender).closing = true; win.close(); } });
  ipcMain.handle('cancel-close', () => { quitting = false; });
  ipcMain.handle('show-in-folder', (e, p) => { if (known(e) && typeof p === 'string' && stateOf(e.sender).allowed.has(p)) shell.showItemInFolder(p); });

  // Printing and PDF: the page lays the sheets out (see app/js/export.js) and says what paper they are for.
  const paperOf = (opts) => {
    if (opts && opts.page && Number.isFinite(opts.page.width) && Number.isFinite(opts.page.height)) {
      return { width: Math.max(10000, Math.min(2000000, Math.round(opts.page.width))), height: Math.max(10000, Math.min(2000000, Math.round(opts.page.height))) }; // microns
    }
    return PAGE_SIZES[opts && opts.paper] || PAGE_SIZES.A4;
  };
  ipcMain.handle('print', (e, opts = {}) => new Promise((resolve) => {
    if (!known(e)) { resolve({ ok: false }); return; }
    e.sender.print({ printBackground: true, margins: { marginType: 'none' }, pageSize: paperOf(opts), landscape: false }, (ok, reason) => resolve({ ok, reason }));
  }));
  ipcMain.handle('save-pdf', async (e, opts = {}) => {
    if (!known(e)) return null;
    const res = await dialog.showSaveDialog(winOf(e), { title: 'Export a PDF', defaultPath: path.join(startDir(), cleanName(opts.defaultPath || 'Presentation.pdf')), filters: FILTERS.pdf });
    if (res.canceled || !res.filePath) return null;
    lastDir = path.dirname(res.filePath);
    const size = paperOf(opts);
    // the page sizes come from the sheets themselves (an @page rule); the size here is what a viewer is told
    const pdf = await e.sender.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 }, pageSize: { width: size.width / 25400, height: size.height / 25400 } });
    await writeAtomic(res.filePath, pdf);
    stateOf(e.sender).allowed.add(res.filePath);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });

  // The screens of this computer, for choosing where the show goes.
  ipcMain.handle('displays', (e) => {
    const win = winOf(e);
    const here = win ? screen.getDisplayMatching(win.getBounds()).id : null;
    const primary = screen.getPrimaryDisplay().id;
    return screen.getAllDisplays().map((d, i) => ({ id: d.id, label: d.label || `Screen ${i + 1}`, width: d.size.width, height: d.size.height, primary: d.id === primary, here: d.id === here }));
  });
  // Full screen for the show. Answers whether the window was full screen already, so that the end of the show leaves it as it was.
  ipcMain.handle('set-full-screen', (e, on) => {
    const win = winOf(e);
    if (!win || !known(e)) return false;
    const was = isFull(win);
    if (!isMac) {
      if (was !== !!on) win.setFullScreen(!!on);
      return was;
    }
    const audience = showWindows.get(win);
    if (on) {
      if (!was) fillScreen(win);
      if (audience) fillScreen(audience); // after the presenter's window, so that it leaves first
    } else {
      if (audience) leaveScreen(audience); // the show is over: its window is closing
      if (win.isSimpleFullScreen()) leaveScreen(win);
      else if (win.isFullScreen()) win.setFullScreen(false);
    }
    return was;
  });

  // The spelling checker follows the language of the presentation where the system lets an app choose (not on a Mac).
  ipcMain.handle('set-spell-language', (e, lang) => {
    if (!known(e) || isMac || typeof lang !== 'string') return false;
    return !!offline.setLanguage(e.sender.session, lang);
  });
  // A link in a slide: a web or mail address goes to the system's browser or mail program, and only after the user said yes.
  ipcMain.handle('open-external', async (e, url) => {
    if (!known(e) || typeof url !== 'string' || !/^(https?|mailto|tel):/i.test(url) || url.length > 2000) return false;
    const choice = await dialog.showMessageBox(winOf(e), { type: 'question', buttons: ['Open', 'Cancel'], defaultId: 0, cancelId: 1, message: 'Open this link outside InSys Slides?', detail: url });
    if (choice.response !== 0) return false;
    await shell.openExternal(url);
    return true;
  });
  // A link to a file: the file is shown in its folder, never opened or run from here.
  ipcMain.handle('reveal-linked-file', async (e, target, base) => {
    if (!known(e) || typeof target !== 'string' || target.length > 1000) return false;
    const st = stateOf(e.sender);
    let p = target.replace(/^file:\/+/i, process.platform === 'win32' ? '' : '/');
    try { p = decodeURIComponent(p); } catch { /* as it is */ }
    if (!path.isAbsolute(p)) { if (typeof base !== 'string' || !st.allowed.has(base)) return false; p = path.resolve(path.dirname(base), p); }
    if (!fs.existsSync(p)) { dialog.showMessageBox(winOf(e), { type: 'info', message: 'The linked file was not found.', detail: p }); return false; }
    shell.showItemInFolder(p);
    return true;
  });

  // ---- tabs between windows ----
  ipcMain.handle('list-windows', (e) => otherWindows(winOf(e)).map((w) => ({ id: w.id, label: windowLabel(w) })));
  // Hand a packed-up presentation to a new window (target 'new') or to another open window (its id).
  // The right to write to its file travels with it, and only if the sending window had that right.
  ipcMain.handle('move-doc', (e, doc, target, at) => {
    const from = winOf(e);
    if (!from || !known(e) || !doc || typeof doc !== 'object' || !doc.deck) return false;
    const mayWrite = typeof doc.path === 'string' && stateOf(e.sender).allowed.has(doc.path);
    if (!mayWrite) doc.path = null;
    if (target === 'new') {
      const pos = at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { x: at.x, y: at.y } : null;
      const win = createWindow([], { docs: [doc], at: pos });
      if (mayWrite) stateOf(win.webContents).allowed.add(doc.path);
      return true;
    }
    const to = otherWindows(from).find((w) => w.id === target);
    if (!to) return false;
    const st = stateOf(to.webContents);
    if (mayWrite) st.allowed.add(doc.path);
    if (st.ready) to.webContents.send('adopt-doc', doc); else st.incoming.push(doc);
    if (to.isMinimized()) to.restore();
    to.focus();
    return true;
  });
  // A tab was dropped on this window from another one: ask that window to hand it over.
  ipcMain.handle('claim-tab', (e, fromId, docId) => {
    const to = winOf(e);
    if (!to || !known(e) || typeof docId !== 'string') return false;
    return requestDocs(otherWindows(to).find((w) => w.id === fromId), to, docId);
  });
  ipcMain.handle('merge-all-windows', (e) => { if (known(e)) mergeAllWindows(winOf(e)); });
}

// ---- app lifecycle ------------------------------------------------------------
let queuedFiles = [];
app.on('open-file', (e, filePath) => { // macOS: double-click in Finder, drag to the Dock
  e.preventDefault();
  if (app.isReady()) openPath(filePath); else queuedFiles.push(filePath);
});
app.on('before-quit', () => { quitting = true; });

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    const files = fileArgs(argv).map((a) => path.resolve(cwd, a));
    if (files.length) { for (const f of files) openPath(f); } else {
      const w = mainWindows()[0] || createWindow();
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
    if (process.platform === 'win32') app.setAppUserModelId('com.insys.slides');
    registerIpc();
    buildMenu();
    const files = [...queuedFiles, ...fileArgs(process.argv).map((a) => path.resolve(a))];
    queuedFiles = [];
    createWindow(files); // several files named at once open as tabs of one window
    app.on('activate', () => { if (!mainWindows().length) createWindow(); });
  });

  app.on('window-all-closed', () => { if (!isMac || quitting) app.quit(); });
  // The page may list the computer's fonts for the font menu, go full screen for the show, and ask where the
  // screens are; nothing else (camera, microphone, location and so on) is ever allowed.
  const ALLOWED = new Set(['local-fonts', 'fullscreen', 'window-management', 'clipboard-sanitized-write', 'clipboard-read']);
  const ours = (origin) => /^insys:\/\/app(\/|$)/.test(String(origin || ''));
  app.on('web-contents-created', (_e, contents) => {
    contents.session.setPermissionRequestHandler((wc, perm, cb, details) => cb(ALLOWED.has(perm) && ours((details && details.requestingUrl) || (wc && wc.getURL()))));
    contents.session.setPermissionCheckHandler((_wc, perm, origin) => ALLOWED.has(perm) && ours(origin));
  });
}
