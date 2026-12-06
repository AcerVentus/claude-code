// Helpers for the tests that drive the real window in a browser (Chromium, through Playwright).
import { createRequire } from 'node:module';
import { start } from '../scripts/serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

/** Start the app in a fresh browser page. Returns { page, errors, close }. */
export async function launch({ width = 1360, height = 840, dark = false } = {}) {
  const server = await start(0);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, colorScheme: dark ? 'dark' : 'light' });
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

const parse = (ref) => { const m = /^([A-Z]+)(\d+)$/.exec(ref); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return { r: Number(m[2]) - 1, c: c - 1 }; };
const parseRange = (range) => { const [a, b] = range.split(':'); const p = parse(a), q = parse(b || a); return { r1: p.r, c1: p.c, r2: q.r, c2: q.c }; };

/** The value of a cell of the sheet on screen (errors as their code, such as "#DIV/0!"). */
export const val = (page, ref) => page.evaluate(({ r, c }) => { const wb = window.insysApp.wb(); const v = wb.valueAt(wb.sheet, r, c); return v && v.code ? v.code : v; }, parse(ref));
export const fx = (page, ref) => page.evaluate(({ r, c }) => { const wb = window.insysApp.wb(); return wb.formulaAt(wb.sheet, r, c); }, parse(ref));
export const style = (page, ref) => page.evaluate(({ r, c }) => { const wb = window.insysApp.wb(); return JSON.parse(JSON.stringify(wb.sheet.styleAt(r, c))); }, parse(ref));
/** What the cell shows, formatted. */
export const shown = (page, ref) => page.evaluate(({ r, c }) => { const a = window.insysApp, wb = a.wb(); return a.ops.displayText(wb, wb.sheet, r, c); }, parse(ref));
export const values = (page, range) => page.evaluate((g) => { const wb = window.insysApp.wb(), out = []; for (let r = g.r1; r <= g.r2; r++) { const row = []; for (let c = g.c1; c <= g.c2; c++) { const v = wb.valueAt(wb.sheet, r, c); row.push(v && v.code ? v.code : v); } out.push(row); } return out; }, parseRange(range));
export const activeCell = (page) => page.evaluate(() => { const a = window.insysApp.grid.sel.active; let n = a.c + 1, s = ''; while (n > 0) { s = String.fromCharCode(65 + ((n - 1) % 26)) + s; n = Math.floor((n - 1) / 26); } return `${s}${a.r + 1}`; });
export const selection = (page) => page.evaluate(() => { const g = window.insysApp.grid.primary(); return [g.r1, g.c1, g.r2, g.c2]; });

/** Where a cell is on screen (its centre), for real mouse clicks. */
export async function cellPoint(page, ref, { dx = 0, dy = 0 } = {}) {
  const b = await page.evaluate(({ r, c }) => { const g = window.insysApp.grid; g.reveal(r, c); g.layout(); const x = g.cellBox(r, c); return { left: x.left, top: x.top, width: x.width, height: x.height }; }, parse(ref));
  return { x: b.left + b.width / 2 + dx, y: b.top + b.height / 2 + dy, box: b };
}
export async function clickCell(page, ref, opts = {}) { const p = await cellPoint(page, ref); await page.mouse.click(p.x, p.y, opts); }
/** Select a range by dragging over it with the mouse. */
export async function dragSelect(page, range) {
  const [a, b] = range.split(':');
  const p = await cellPoint(page, a), q = await cellPoint(page, b);
  await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move((p.x + q.x) / 2, (p.y + q.y) / 2); await page.mouse.move(q.x, q.y); await page.mouse.up();
}
/** Select a range without the mouse (quick set-up between the steps under test). */
export const select = (page, range) => page.evaluate((g) => { const a = window.insysApp; a.grid.selectRange(g); a.focusGrid(); }, parseRange(range));
/** Type into the cells, starting at a cell: rows of texts, entered with Tab and Enter as a person would. */
export async function typeRows(page, start, rows) {
  await select(page, start);
  for (const row of rows) {
    for (let i = 0; i < row.length; i++) { if (row[i] !== '') await page.keyboard.type(String(row[i])); await page.keyboard.press(i === row.length - 1 ? 'Enter' : 'Tab'); }
  }
}
/** Fill cells quickly, as if pasted from another program. */
export const fill = (page, start, rows) => page.evaluate(({ p, text }) => { const a = window.insysApp, wb = a.wb(); a.ops.pasteText(wb, wb.sheet, p.r, p.c, text); }, { p: parse(start), text: rows.map((r) => r.join('\t')).join('\n') });
export const menu = async (page, name, id) => { await page.click(`[data-menu="${name}"]`); await page.click(`.menu [data-id="${id}"]`); };
/** Press the main button of the dialog on top. */
export const ok = (page) => page.click('#dialogs .backdrop:last-child .dlg button.primary');
export const dialogGone = (page) => page.waitForFunction(() => !document.querySelector('#dialogs .dlg'));
export const toastText = (page) => page.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | '));
/** The colour of the pixel at a point of the grid canvas, as [r, g, b]. */
export const pixel = (page, x, y) => page.evaluate(({ x, y }) => { const cv = document.getElementById('gridCanvas'), b = cv.getBoundingClientRect(), dpr = cv.width / b.width; const d = cv.getContext('2d').getImageData(Math.round((x - b.left) * dpr), Math.round((y - b.top) * dpr), 1, 1).data; return [d[0], d[1], d[2]]; }, { x, y });
/** Wait until the grid has been painted after the last change. */
export const painted = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
export const SALES = [['Region', 'Product', 'Units', 'Revenue'], ['North', 'Apples', 120, 2400], ['North', 'Pears', 80, 1800], ['South', 'Apples', 200, 4100], ['South', 'Pears', 60, 1300],
  ['East', 'Apples', 150, 3000], ['East', 'Plums', 90, 2700], ['West', 'Pears', 110, 2500], ['West', 'Plums', 40, 1250]];
