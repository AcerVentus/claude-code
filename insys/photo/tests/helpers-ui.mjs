// Helpers for the tests that drive the real window in a browser (Chromium, through Playwright).
import { createRequire } from 'node:module';
import { start } from '../scripts/serve.mjs';
import { encodePng } from '../app/js/core/png.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

/** Start the app in a fresh browser page. Returns { page, errors, close }. */
export async function launch({ width = 1360, height = 860, dark = false, scale = 1 } = {}) {
  const server = await start(0);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, colorScheme: dark ? 'dark' : 'light', deviceScaleFactor: scale });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e.stack || e.message)));
  await page.addInitScript(() => { window.insysNoPrompt = true; });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('body[data-ready="1"]');
  return { page, errors, close: async () => { await browser.close(); server.close(); } };
}

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
/** Open a picture made in the test (a Bitmap) as if it had been opened from a file. Not through the file chooser. */
export async function show(page, bmp, file = {}) {
  await page.evaluate(({ data, file }) => {
    const a = window.insysApp, bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    a.setDocument(a.core.documentFromBitmap(a.core.decodePng(bytes)), file);
    a.view.fit();
  }, { data: b64(encodePng(bmp)), file });
  await painted(page);
}
/** A new empty picture (white, or transparent with background null). */
export async function blank(page, w = 400, h = 300, background = [255, 255, 255, 255]) {
  await page.evaluate(({ w, h, background }) => { const a = window.insysApp; a.setDocument(a.core.newDocument(w, h, background), {}); a.view.fit(); }, { w, h, background });
  await painted(page);
}
/** Wait until the picture has been painted after the last change. */
export const painted = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** The state of the picture and the window, as plain data. */
export const state = (page) => page.evaluate(() => {
  const a = window.insysApp, d = a.doc;
  if (!d) return null;
  let sel = null;
  if (d.selection) { let n = 0, x0 = d.w, y0 = d.h, x1 = -1, y1 = -1; const m = d.selection.data; for (let i = 0; i < m.length; i++) if (m[i]) { n++; const x = i % d.w, y = (i / d.w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } sel = { count: n, x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }; }
  return {
    w: d.w, h: d.h, activeId: d.activeId, maskEdit: d.maskEdit, dirty: d.dirty, sel, tool: a.tool, zoom: a.view.zoom, file: a.file, fg: a.fg, bg: a.bg,
    history: d.history.map((e) => e.label), historyIndex: d.historyIndex, panel: a.busyPanel ? a.busyPanel.title : null,
    layers: d.layers.map((l) => ({ id: l.id, name: l.name, kind: l.kind, visible: l.visible, opacity: l.opacity, blend: l.blend, locked: l.locked, x: l.x, y: l.y, w: l.bmp ? l.bmp.w : 0, h: l.bmp ? l.bmp.h : 0, mask: !!l.mask, maskOn: l.maskOn, fx: l.fx, text: l.text, adjust: l.adjust })),
  };
});
/** The colour of the finished picture at a point: [r, g, b, a]. */
export const px = (page, x, y) => page.evaluate(({ x, y }) => { const a = window.insysApp; return a.core.flatten(a.doc).pixel(x, y); }, { x, y });
/** The colour of one layer's own pixels at a point of the picture (index from the bottom; default: the active layer). */
export const layerPx = (page, x, y, index = null) => page.evaluate(({ x, y, index }) => {
  const d = window.insysApp.doc, l = index == null ? d.active : d.layers[index], lx = x - l.x, ly = y - l.y;
  return !l.bmp || lx < 0 || ly < 0 || lx >= l.bmp.w || ly >= l.bmp.h ? [0, 0, 0, 0] : l.bmp.pixel(lx, ly);
}, { x, y, index });
export const maskPx = (page, x, y, index = null) => page.evaluate(({ x, y, index }) => { const d = window.insysApp.doc, l = index == null ? d.active : d.layers[index]; return l.mask ? l.mask.data[(y - l.y) * l.mask.w + (x - l.x)] : null; }, { x, y, index });
export const selAt = (page, x, y) => page.evaluate(({ x, y }) => { const d = window.insysApp.doc; return d.selection ? d.selection.data[y * d.w + x] : 0; }, { x, y });
/** A fingerprint of the finished picture, to tell "changed" from "the same". */
export const flatHash = (page) => page.evaluate(() => { const a = window.insysApp, d = a.core.flatten(a.doc).data; let h = 2166136261; for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i], 16777619); return `${a.doc.w}x${a.doc.h}:${h >>> 0}`; });
/** How many pixels of the finished picture match a test, e.g. count(page, '(r, g, b, a) => r > 200'). */
export const count = (page, test) => page.evaluate((src) => { const a = window.insysApp, d = a.core.flatten(a.doc).data, fn = (0, eval)(src); let n = 0; for (let i = 0; i < d.length; i += 4) if (fn(d[i], d[i + 1], d[i + 2], d[i + 3])) n++; return n; }, test);

/** Where a point of the picture is on screen. */
export const at = (page, x, y) => page.evaluate(({ x, y }) => { const v = window.insysApp.view, r = v.canvas.getBoundingClientRect(), p = v.toScreen(x, y); return { x: r.left + p.x, y: r.top + p.y }; }, { x, y });
/** The colour the screen shows at a point of the picture: [r, g, b]. */
export const screenPx = (page, x, y) => page.evaluate(({ x, y }) => {
  const v = window.insysApp.view, p = v.toScreen(x + 0.5, y + 0.5), k = v.canvas.width / v.canvas.getBoundingClientRect().width; // the middle of that pixel of the picture
  const d = v.canvas.getContext('2d').getImageData(Math.floor(p.x * k), Math.floor(p.y * k), 1, 1).data; return [d[0], d[1], d[2]];
}, { x, y });
/** Click a point of the picture. opts: modifiers (keys held meanwhile, such as ['Alt']), clickCount, button. */
export async function click(page, x, y, { modifiers = [], ...opts } = {}) {
  const p = await at(page, x, y);
  for (const k of modifiers) await page.keyboard.down(k);
  await page.mouse.click(p.x, p.y, opts);
  for (const k of [...modifiers].reverse()) await page.keyboard.up(k);
  await painted(page);
}
/** Press, move through the points and release, as a hand would. Points are in picture coordinates. */
export async function drag(page, points, { keys = [], steps = 4 } = {}) {
  for (const k of keys) await page.keyboard.down(k);
  const first = await at(page, ...points[0]);
  await page.mouse.move(first.x, first.y); await page.mouse.down();
  for (const p of points.slice(1)) { const q = await at(page, ...p); await page.mouse.move(q.x, q.y, { steps }); }
  await page.mouse.up();
  for (const k of [...keys].reverse()) await page.keyboard.up(k);
  await painted(page);
}
export const tool = async (page, id) => { await page.evaluate((id) => window.insysApp.setTool(id), id); };
/** Set an option of the current tool through its box in the options bar. */
export async function option(page, key, value) {
  const el = page.locator(`#toolOptions [name="opt-${key}"]`);
  const tag = await el.evaluate((e) => (e.tagName === 'SELECT' ? 'select' : e.type));
  if (tag === 'select') await el.selectOption(String(value)); else if (tag === 'checkbox') await el.setChecked(!!value); else { await el.fill(String(value)); await el.dispatchEvent('change'); }
}
export const colors = (page, fg, bg = null) => page.evaluate(({ fg, bg }) => { const a = window.insysApp; a.setColor('fg', fg); if (bg) a.setColor('bg', bg); }, { fg, bg });
export const menu = async (page, name, id) => { await page.click(`[data-menu="${name}"]`); await page.click(`.menu [data-id="${id}"]`); await settle(page); };
/** Run a command by its id, as its menu item or shortcut would. */
export const run = async (page, id) => { await page.evaluate((id) => window.insysApp.run(id), id); await settle(page); };
/** Wait until the app is no longer busy with a long step. */
export const settle = async (page) => { await page.waitForFunction(() => document.getElementById('busy').hidden); await painted(page); };
/** Press the main button of the dialog on top. */
export const ok = async (page) => { await page.click('#dialogs .backdrop:last-child .dlg button.primary'); await settle(page); };
export const dialogButton = async (page, value) => { await page.click(`#dialogs .backdrop:last-child .dlg button[data-value="${value}"]`); await settle(page); };
export const dialogGone = (page) => page.waitForFunction(() => !document.querySelector('#dialogs .dlg'));
export const dialogTitle = (page) => page.evaluate(() => { const d = document.querySelector('#dialogs .backdrop:last-child .dlg h2'); return d ? d.textContent : null; });
export const field = (page, name) => page.locator(`#dialogs .backdrop:last-child .dlg [name="${name}"]`);
/** The panel with a live preview (adjustments, filters, effects, text). */
export const panelField = (page, name) => page.locator(`#panel [name="${name}"]`);
export async function setPanel(page, name, value) { const el = panelField(page, name); await el.fill(String(value)); await el.dispatchEvent('change'); await painted(page); }
export const panelApply = async (page) => { await page.click('#panel button[data-value="apply"]'); await page.waitForFunction(() => !window.insysApp.busyPanel); await settle(page); };
export const panelCancel = async (page) => { await page.click('#panel button[data-value="cancel"]'); await page.waitForFunction(() => !window.insysApp.busyPanel); await settle(page); };
export const toastText = (page) => page.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | '));
export const clearToasts = (page) => page.evaluate(() => document.getElementById('toasts').replaceChildren());
/** Choose a file in the file chooser that an action opens. */
export async function chooseFile(page, action, files) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), action()]);
  await chooser.setFiles(files);
}
/** The file that an action downloads: { name, bytes }. */
export async function downloadOf(page, action) {
  const [dl] = await Promise.all([page.waitForEvent('download'), action()]);
  const fs = await import('node:fs');
  return { name: dl.suggestedFilename(), bytes: new Uint8Array(fs.readFileSync(await dl.path())) };
}
/** Show the picture at an exact zoom, in the middle of the window, so that picture points fall on whole screen pixels. */
export const zoom = async (page, z = 1) => { await page.evaluate((z) => { const v = window.insysApp.view; v.fit(); v.setZoom(z); v.ox = Math.round(v.ox); v.oy = Math.round(v.oy); v.changed(); }, z); await painted(page); };
/** The rows of the Layers panel, top layer first: what a person sees. */
export const layerRows = (page) => page.evaluate(() => [...document.querySelectorAll('#layerList .layer')].map((r) => ({
  id: Number(r.dataset.id), name: r.querySelector('.lname').textContent, active: r.classList.contains('active'), hidden: r.classList.contains('hiddenlayer'),
  mask: !!r.querySelector('.thumb.mask'), sub: (r.querySelector('small') || {}).textContent || '', marks: [...r.querySelectorAll('.mark')].map((m) => m.title),
})));
export const layerRow = (page, id) => page.locator(`#layerList .layer[data-id="${id}"]`);
/** Add a picture made in the test as a new layer. */
export async function addLayer(page, bmp, name = 'Layer', x = 0, y = 0) {
  return page.evaluate(({ data, name, x, y }) => { const a = window.insysApp, bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)); return a.ops.addImageLayer(a.doc, a.core.decodePng(bytes), name, x, y).id; }, { data: b64(encodePng(bmp)), name, x, y });
}
/** Wait for a message to the user that matches. */
export const waitToast = (page, re) => page.waitForFunction((src) => new RegExp(src, 'i').test(document.getElementById('toasts').textContent), re.source);
/** The finished picture as the engine sees it, brought over as a Bitmap. */
export async function flatBitmap(page) {
  const { decodePng } = await import('../app/js/core/png.js');
  const data = await page.evaluate(() => { const a = window.insysApp, b = a.core.encodePng(a.core.flatten(a.doc)); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); });
  return decodePng(new Uint8Array(Buffer.from(data, 'base64')));
}
/** Drop files on the window, as from a file manager: [{ name, bytes }]. */
export async function dropFiles(page, files) {
  await page.evaluate(async (files) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name));
    window.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, files.map((f) => ({ name: f.name, data: Buffer.from(f.bytes).toString('base64') })));
}
