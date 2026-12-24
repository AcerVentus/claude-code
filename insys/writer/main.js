// InSys Writer: Electron main process.
// Everything that touches the disk or the operating system lives here. The page
// (app/) runs sandboxed and may only read and write files the user picked.
'use strict';
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, shell, nativeTheme, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const APP_DIR = path.join(__dirname, 'app');
const isMac = process.platform === 'darwin';
const MAX_RECENT = 12;
const DOC_EXT = ['docx', 'dotx', 'docm', 'md', 'markdown', 'txt', 'html', 'htm'];
const isDocFile = (p) => new RegExp(`\\.(${DOC_EXT.join('|')})$`, 'i').test(p);
const isWordFile = (p) => /\.docx$/i.test(p);

// Tests point the app at a throwaway folder so they never touch real settings or documents.
const TEST_HOME = process.env.INSYS_WRITER_DATA || '';
if (TEST_HOME) app.setPath('userData', path.join(TEST_HOME, 'data'));

// This app makes no network requests. The engine is given no way to find a server by name, and the
// word lists its spelling checker would otherwise fetch from a Google server (Windows and Linux)
// come from inside the app: see insys/design/js/offline.cjs.
const offline = require('./app/vendor/suite/offline.cjs');
const links = require('./app/vendor/suite/links.cjs');
const LINKS = { name: 'InSys Writer', schemes: ['http', 'https', 'mailto', 'tel'] }; // what a link in a document may lead to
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

// Copies of documents with unsaved changes, kept so that a crash or a power cut loses little.
const recoveryDir = () => path.join(app.getPath('userData'), 'recovery');
const safeId = (id) => (typeof id === 'string' && /^[a-z0-9]{4,40}$/i.test(id) ? id : null);
async function readRecovered() {
  const out = [];
  let names = [];
  try { names = await fsp.readdir(recoveryDir()); } catch { return out; }
  for (const n of names.filter((x) => x.endsWith('.json'))) {
    try {
      const meta = JSON.parse(await fsp.readFile(path.join(recoveryDir(), n), 'utf8'));
      const id = safeId(n.slice(0, -5));
      if (!id) continue;
      out.push({ id, name: String(meta.name || 'Document').slice(0, 120), data: await fsp.readFile(path.join(recoveryDir(), `${id}.docx`)) });
    } catch { /* a copy that cannot be read is skipped */ }
  }
  return out;
}

// ---- the window -----------------------------------------------------------------
let mainWindow = null;
const allowed = new Set();   // files the page may write: chosen in a dialog, opened from the system or dropped on the window
let win = { dirty: false, closing: false, pending: [], ready: false };
let quitting = false;

// The colour of the window behind the page. On Windows a hair of it can show between the menu bar and
// the page, so it is the colour of the row of document tabs (--surface in the suite stylesheet) in the theme in use,
// and it changes with the theme. (InSys PDF Editor 1.3.2 fixed the dark line this used to draw.)
function windowBackground() { return nativeTheme.shouldUseDarkColors ? '#1a1a19' : '#f4f4f1'; }
function paintWindows() {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.setBackgroundColor(windowBackground());
}
nativeTheme.on('updated', paintWindows);

function createWindow(files = []) {
  win = { dirty: false, closing: false, pending: [...files], ready: false };
  const b = TEST_HOME ? null : readState().bounds;
  mainWindow = new BrowserWindow({
    width: (b && b.width) || 1440, height: (b && b.height) || 920, minWidth: 900, minHeight: 560,
    title: 'InSys Writer',
    backgroundColor: windowBackground(),
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true },
  });
  const w = mainWindow, wc = w.webContents, st = win;
  w.once('ready-to-show', () => w.show());
  w.loadURL('insys://app/index.html');
  // The page never navigates anywhere. A link in a document opens in the browser, after the app
  // has shown where it leads and the person said yes (insys/design/js/links.cjs).
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => { links.open(w, url, LINKS); return { action: 'deny' }; });
  wc.on('context-menu', (_e, params) => { showContextMenu(w, params).catch(() => {}); });
  // With unsaved changes the page asks, document by document, before the window goes.
  w.on('close', (e) => {
    if (!TEST_HOME && !w.isMaximized() && !w.isFullScreen()) { const s = readState(); const [width, height] = w.getSize(); writeState({ ...s, bounds: { width, height } }); }
    if (!st.dirty || st.closing) return;
    e.preventDefault();
    wc.send('menu', 'close-window');
  });
  w.on('closed', () => { if (mainWindow === w) mainWindow = null; if (quitting) app.quit(); });
  return w;
}

async function readDoc(filePath) {
  const data = await fsp.readFile(filePath);
  if (isWordFile(filePath)) { allowed.add(filePath); remember(filePath); }
  return { path: isWordFile(filePath) ? filePath : null, name: path.basename(filePath), data };
}
async function openPath(filePath) {
  filePath = path.resolve(filePath);
  let stat;
  try { stat = await fsp.stat(filePath); } catch { dialog.showErrorBox('Could not open the document', `${filePath} is no longer there.`); return; }
  if (!stat.isFile()) return;
  if (!mainWindow) { createWindow([filePath]); return; }
  if (!win.ready) { win.pending.push(filePath); return; }
  try {
    mainWindow.webContents.send('open-file', await readDoc(filePath));
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  } catch (err) { dialog.showErrorBox('Could not open the document', String(err.message || err)); }
}
const fileArgs = (argv) => argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && isDocFile(a));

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
  const inDocument = params.isEditable && (!params.formControlType || params.formControlType === 'none');
  if (inDocument) {
    let offered = [];
    try { offered = await wc.executeJavaScript('window.insysContext ? window.insysContext() : []', true); } catch { offered = []; }
    for (const it of Array.isArray(offered) ? offered.slice(0, 40) : []) {
      if (it === '-') items.push({ type: 'separator' });
      else if (it && it.role && ['cut', 'copy', 'paste', 'pasteAndMatchStyle'].includes(it.role)) items.push({ role: it.role, label: String(it.label).slice(0, 80), enabled: !it.disabled });
      else if (it && typeof it.action === 'string' && /^[a-z0-9-]{1,40}$/.test(it.action)) items.push({ label: String(it.label).slice(0, 80), enabled: !it.disabled, click: () => wc.send('menu', it.action) });
    }
  } else if (params.isEditable) {
    items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' });
  } else if (params.selectionText) {
    items.push({ role: 'copy' });
  }
  while (items.length && items[items.length - 1].type === 'separator') items.pop();
  if (items.length && !w.isDestroyed()) Menu.buildFromTemplate(items).popup({ window: w });
}

// ---- menu -----------------------------------------------------------------------
const send = (action) => () => {
  if (mainWindow) mainWindow.webContents.send('menu', action);
  else if (action === 'new' || action === 'open') createWindow();
};
// The page handles the keyboard itself (so a key means the same in the browser build and in
// the tests); the menu only shows which key does what.
const item = (label, action, accelerator) => ({ label, click: send(action), ...(accelerator ? { accelerator, registerAccelerator: false } : {}) });
function buildMenu() {
  const recent = recentList();
  const recentItems = recent.length
    ? [...recent.map((p) => ({ label: path.basename(p), sublabel: p, toolTip: p, click: () => openPath(p) })), { type: 'separator' }, { label: 'Clear Recent', click: clearRecent }]
    : [{ label: 'No recent documents', enabled: false }];
  const sep = { type: 'separator' };
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        item('New Document', 'new', 'CmdOrCtrl+N'), item('New from a Template…', 'new-template'), sep,
        item('Open…', 'open', 'CmdOrCtrl+O'), { label: 'Open Recent', submenu: recentItems }, sep,
        item('Save', 'save', 'CmdOrCtrl+S'), item('Save As…', 'save-as', 'CmdOrCtrl+Shift+S'), item('Save as a Template…', 'save-template'),
        { label: 'Export', submenu: [item('PDF…', 'export-pdf'), item('PDF of a Range of Pages…', 'export-pdf-pages'), item('Web Page (.html)…', 'export-html'), item('Markdown (.md)…', 'export-md'), item('Plain Text (.txt)…', 'export-txt')] }, sep,
        item('Page Setup…', 'page-setup'), item('Print…', 'print', 'CmdOrCtrl+P'), sep,
        item('Document Details…', 'properties'), ...(isMac ? [] : [item('Options…', 'options')]), sep,
        item('Close Document', 'close-doc', 'CmdOrCtrl+W'),
        ...(isMac ? [] : [sep, { role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        item('Undo', 'undo', 'CmdOrCtrl+Z'), item('Redo', 'redo', isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y'), sep,
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle', label: 'Paste as Plain Text' }, { role: 'selectAll' }, sep,
        item('Find…', 'find', 'CmdOrCtrl+F'), item('Find and Replace…', 'replace', isMac ? 'Cmd+Shift+H' : 'Ctrl+H'), item('Go to Page…', 'goto', 'CmdOrCtrl+G'),
        ...(isMac ? [sep, item('Options…', 'options')] : []),
      ],
    },
    {
      label: 'View',
      submenu: [
        item('Pages', 'view-pages'), item('Web Layout', 'view-web'), item('Focus', 'focus', isMac ? 'Cmd+Shift+F' : 'F11'), sep,
        item('Show or Hide Side Panel', 'toggle-sidebar'), item('Show or Hide Formatting Marks', 'marks'), sep,
        item('Zoom In', 'zoom-in', 'CmdOrCtrl+Alt+='), item('Zoom Out', 'zoom-out', 'CmdOrCtrl+Alt+-'), item('Actual Size', 'zoom-100', 'CmdOrCtrl+0'), item('Fit the Width of the Window', 'zoom-fit'), sep,
        { label: 'Window Colours', submenu: [item('Match the Computer', 'theme-system'), item('Light', 'theme-light'), item('Dark', 'theme-dark')] }, sep,
        { role: 'togglefullscreen' }, { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Insert',
      submenu: [
        item('Table…', 'table'), item('Picture…', 'insert-picture'), item('Link…', 'link', 'CmdOrCtrl+K'), item('Bookmark…', 'bookmark'), item('Comment', 'comment', 'CmdOrCtrl+Alt+M'), sep,
        item('Header', 'header'), item('Footer', 'footer'),
        { label: 'Page Numbers', submenu: [item('At the Bottom of Every Page', 'pagenum-bottom'), item('“Page 1 of 9” at the Bottom', 'pagenum-xofy'), item('At the Top of Every Page', 'pagenum-top')] }, sep,
        item('Footnote', 'footnote', 'CmdOrCtrl+Alt+F'), item('Endnote', 'endnote', 'CmdOrCtrl+Alt+D'), item('Contents List…', 'toc'), item('Caption…', 'caption'), sep,
        item('Page Break', 'page-break', 'CmdOrCtrl+Enter'), item('Column Break', 'column-break'), item('Section Break', 'section-break'), sep,
        item('Date and Time…', 'date'), item('Symbol…', 'symbol'), item('Line Across the Page', 'rule'),
      ],
    },
    {
      label: 'Format',
      submenu: [
        item('Font…', 'font', 'CmdOrCtrl+D'), item('Paragraph…', 'paragraph'), item('Tab Stops…', 'tabs'), item('Borders and Shading…', 'borders'), sep,
        item('Bold', 'bold', 'CmdOrCtrl+B'), item('Italic', 'italic', 'CmdOrCtrl+I'), item('Underline', 'underline', 'CmdOrCtrl+U'), item('Remove Formatting', 'clear', 'CmdOrCtrl+\\'), sep,
        item('Bulleted List', 'bullets', 'CmdOrCtrl+Shift+8'), item('Numbered List', 'numbers', 'CmdOrCtrl+Shift+7'), item('Check List', 'checklist', 'CmdOrCtrl+Shift+9'), sep,
        item('Columns…', 'page-setup'), item('Watermark…', 'watermark'), item('Page Colour and Border…', 'page-background'),
      ],
    },
    {
      label: 'Review',
      submenu: [
        item('Check Spelling as You Type', 'spelling', 'F7'), item('Language…', 'language'), item('Word Count…', 'word-count', 'CmdOrCtrl+Shift+G'), item('Read Aloud', 'read-aloud'), sep,
        item('Track Changes', 'track', 'CmdOrCtrl+Shift+E'), item('Accept This Change', 'accept'), item('Reject This Change', 'reject'), item('Accept All Changes', 'accept-all'), item('Reject All Changes', 'reject-all'),
        item('Next Change', 'next-change'), item('Previous Change', 'prev-change'), sep,
        item('Lock or Unlock the Document', 'read-only'),
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [item('Keyboard Shortcuts', 'shortcuts', 'CmdOrCtrl+/'), item('About InSys Writer', 'about')] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- IPC ------------------------------------------------------------------------
const FILTERS = {
  document: [{ name: 'Documents', extensions: DOC_EXT }, { name: 'Word documents', extensions: ['docx', 'dotx', 'docm'] }, { name: 'Text and web pages', extensions: ['md', 'markdown', 'txt', 'html', 'htm'] }],
  docx: [{ name: 'Word document', extensions: ['docx'] }],
  dotx: [{ name: 'Word template', extensions: ['dotx'] }],
  pdf: [{ name: 'PDF document', extensions: ['pdf'] }],
  html: [{ name: 'Web page', extensions: ['html'] }],
  md: [{ name: 'Markdown file', extensions: ['md'] }],
  txt: [{ name: 'Plain text', extensions: ['txt'] }],
  image: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'] }],
};
const filtersFor = (kind) => FILTERS[kind] || FILTERS.docx;
const cleanName = (name) => path.basename(String(name)).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').slice(0, 120).trim() || 'Document';
let lastDir = null;
const startDir = () => { if (lastDir && fs.existsSync(lastDir)) return lastDir; try { return app.getPath('documents'); } catch { return app.getPath('home'); } };

/** Writes to a temporary file first, then renames it over the target, so a crash or a full disk cannot leave half a file. */
async function writeAtomic(filePath, buffer) {
  const tmp = `${filePath}.insys-${process.pid}-${Date.now()}.tmp`;
  try { await fsp.writeFile(tmp, buffer); await fsp.rename(tmp, filePath); } catch (err) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw err; }
}
const toBuffer = (data) => Buffer.from(data.buffer, data.byteOffset, data.byteLength);

function registerIpc() {
  const fromMain = (e) => mainWindow && e.sender === mainWindow.webContents;

  ipcMain.handle('ready', async (e) => {
    if (!fromMain(e)) return {};
    const files = [];
    for (const p of win.pending.splice(0)) { try { files.push(await readDoc(p)); } catch { /* a file that cannot be read is skipped */ } }
    win.ready = true;
    return { platform: process.platform, version: app.getVersion(), files, recovered: await readRecovered() };
  });

  ipcMain.handle('open-dialog', async (e, opts = {}) => {
    if (!fromMain(e)) return [];
    const kind = opts.kind === 'image' ? 'image' : 'document';
    const res = await dialog.showOpenDialog(mainWindow, { title: String(opts.title || 'Open').slice(0, 80), properties: opts.multiple ? ['openFile', 'multiSelections'] : ['openFile'], filters: filtersFor(kind), defaultPath: startDir() });
    if (res.canceled) return [];
    const out = [];
    for (const p of res.filePaths) {
      lastDir = path.dirname(p);
      if (kind === 'document') out.push(await readDoc(p));
      else out.push({ path: null, name: path.basename(p), data: await fsp.readFile(p) }); // a picture is only read
    }
    return out;
  });
  // Only documents on the recent list can be opened by path.
  ipcMain.handle('open-path', async (e, p) => {
    if (!fromMain(e) || typeof p !== 'string' || !readState().recent.includes(p)) return null;
    try { return await readDoc(p); } catch { return null; }
  });
  ipcMain.handle('recent', (e) => (fromMain(e) ? recentList().map((p) => ({ path: p, name: path.basename(p), folder: path.dirname(p) })) : []));
  ipcMain.handle('dropped-file', async (e, p) => {
    if (!fromMain(e) || typeof p !== 'string' || !isWordFile(p)) return false;
    try { if ((await fsp.stat(p)).isFile()) { allowed.add(p); remember(p); return true; } } catch { /* not a file we can reach */ }
    return false;
  });

  ipcMain.handle('save-dialog', async (e, opts = {}) => {
    if (!fromMain(e)) return null;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: String(opts.title || 'Save').slice(0, 80),
      defaultPath: path.join(startDir(), cleanName(opts.defaultPath || 'Document.docx')),
      filters: filtersFor(opts.kind),
    });
    if (res.canceled || !res.filePath) return null;
    lastDir = path.dirname(res.filePath);
    allowed.add(res.filePath);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });

  ipcMain.handle('write-file', async (e, filePath, data, opts = {}) => {
    if (!fromMain(e)) throw new Error('Not allowed.');
    if (typeof filePath !== 'string' || !allowed.has(filePath)) throw new Error('This file was not chosen in a file dialog.');
    await writeAtomic(filePath, toBuffer(data));
    if (opts.recent && isWordFile(filePath)) remember(filePath);
    return true;
  });

  ipcMain.handle('save-recovery', async (e, id, name, data) => {
    if (!fromMain(e) || !safeId(id)) return false;
    await fsp.mkdir(recoveryDir(), { recursive: true });
    await writeAtomic(path.join(recoveryDir(), `${id}.docx`), toBuffer(data));
    await writeAtomic(path.join(recoveryDir(), `${id}.json`), Buffer.from(JSON.stringify({ name: String(name || 'Document').slice(0, 120), saved: Date.now() })));
    return true;
  });
  ipcMain.handle('clear-recovery', async (e, id) => {
    if (!fromMain(e) || !safeId(id)) return false;
    await fsp.rm(path.join(recoveryDir(), `${id}.docx`), { force: true }).catch(() => {});
    await fsp.rm(path.join(recoveryDir(), `${id}.json`), { force: true }).catch(() => {});
    return true;
  });

  ipcMain.handle('set-state', (e, s = {}) => {
    if (!fromMain(e)) return;
    win.dirty = !!s.dirty;
    mainWindow.setTitle(s.title ? `${String(s.title).slice(0, 120)}${s.edited && !isMac ? ' •' : ''} - InSys Writer` : 'InSys Writer');
    if (isMac) {
      mainWindow.setDocumentEdited(!!s.edited);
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
  ipcMain.handle('cancel-close', (e) => { if (fromMain(e)) quitting = false; });
  ipcMain.handle('print', (e) => new Promise((resolve) => {
    if (!fromMain(e)) { resolve({ ok: false }); return; }
    e.sender.print({ printBackground: true, margins: { marginType: 'none' } }, (ok, reason) => resolve({ ok, reason }));
  }));
  ipcMain.handle('save-pdf', async (e, opts = {}) => {
    if (!fromMain(e)) return null;
    const res = await dialog.showSaveDialog(mainWindow, { title: 'Export a PDF', defaultPath: path.join(startDir(), cleanName(opts.defaultPath || 'Document.pdf')), filters: FILTERS.pdf });
    if (res.canceled || !res.filePath) return null;
    lastDir = path.dirname(res.filePath);
    // the page sizes come from the document itself (see "paper" in app/doc.css)
    // `pageRanges` is a list such as "2-5, 8" for a PDF of those pages only; empty means every page
    const pageRanges = typeof opts.pageRanges === 'string' && /^\d+(-\d+)?(, \d+(-\d+)?){0,199}$/.test(opts.pageRanges) ? opts.pageRanges : '';
    const pdf = await e.sender.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 }, ...(pageRanges ? { pageRanges } : {}) });
    await writeAtomic(res.filePath, pdf);
    return { path: res.filePath, name: path.basename(res.filePath) };
  });
  // The spelling checker follows the language of the document where the system lets an app choose (not on a Mac).
  // It checks with the word lists inside the app (English, American and British spelling). A document in
  // any other language is not checked at all: nothing is fetched, and no red line goes under every word.
  ipcMain.handle('set-spell-language', (e, lang) => {
    if (!fromMain(e) || isMac || typeof lang !== 'string') return false;
    return !!offline.setLanguage(e.sender.session, lang);
  });
  ipcMain.handle('open-external', (e, url) => (fromMain(e) ? links.open(mainWindow, url, LINKS) : false));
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
    if (process.platform === 'win32') app.setAppUserModelId('com.insys.writer');
    registerIpc();
    buildMenu();
    const files = [...queuedFiles, ...fileArgs(process.argv).map((a) => path.resolve(a))];
    queuedFiles = [];
    createWindow(files);
    app.on('activate', () => { if (!mainWindow) createWindow(); });
  });

  app.on('window-all-closed', () => { if (!isMac || quitting) app.quit(); });
  // The page may list the computer's fonts for the font menu; nothing else (camera, microphone, location…) is ever allowed.
  app.on('web-contents-created', (_e, contents) => {
    contents.session.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'local-fonts'));
    contents.session.setPermissionCheckHandler((_wc, perm) => perm === 'local-fonts');
  });
}
