// Helpers for the tests that drive the real window in a browser (Chromium, through Playwright).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from '../scripts/serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

/**
 * Start the app in a fresh browser page. `sample: true` opens the sample project, `sample: false`
 * a new empty one, `sample: null` stays on the start card. `fixed` (a date such as "2026-03-09")
 * builds the sample from that Monday instead of from today, with nothing marked as done, and
 * `blank` (a date) an empty project that starts that day.
 * Returns { page, errors, close }.
 */
export async function launch({ width = 1440, height = 900, dark = false, sample = true, fixed = null, blank = null, prefs = null } = {}) {
  const server = await start(0);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, colorScheme: dark ? 'dark' : 'light' });
  if (prefs) await context.addInitScript((p) => { try { localStorage.setItem('insys-projects-prefs', JSON.stringify(p)); } catch { /* not yet on the page */ } }, prefs);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e.stack || e.message)));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('html[data-ready="1"]');
  if (fixed) {
    await page.evaluate((day) => { const P = window.insysProjects; P.setDoc(P.sampleProject(day, { progress: false, baseline: false }).doc); }, fixed);
    await page.waitForSelector('.grid-row');
  } else if (blank) {
    // an empty project that starts on that day at 08:00
    await page.evaluate((day) => { const P = window.insysProjects; P.setDoc(P.newProject({ name: 'Test', start: P.parseMoment(`${day}T08:00`) })); }, blank);
    await page.waitForSelector('.grid-row');
  } else if (sample === true) { await page.click('[data-action="sample"]'); await page.waitForSelector('.grid-row'); }
  else if (sample === false) { await page.click('[data-action="new"]'); await page.waitForSelector('.grid-row'); }
  return { page, context, errors, close: async () => { await browser.close(); server.close(); } };
}

/** Wait until the window has drawn the latest change. */
export const drawn = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** Run something in the page with the app at hand. */
export const state = (page, fn, arg) => page.evaluate(fn, arg);
/** Every task as plain data, with its scheduled dates as "YYYY-MM-DDTHH:MM". */
export const tasks = (page) => page.evaluate(() => {
  const P = window.insysProjects, c = P.app.ctx();
  return c.doc.tasks.map((t, i) => {
    const r = c.sched.rows[i], f = c.fig.rows[i];
    return { row: i + 1, id: t.id, name: t.name, level: t.level || 0, summary: c.o.summary[i], start: P.iso(r.start), finish: P.iso(r.finish), duration: r.duration, critical: r.critical,
      totalSlack: r.totalSlack, percent: Math.round(f.percent), work: f.work, cost: Math.round(f.cost * 100) / 100, preds: c.doc.links.filter((l) => l.to === t.id).sort((a, b) => c.rowOf.get(a.from) - c.rowOf.get(b.from)).map((l) => `${c.rowOf.get(l.from) + 1}${l.type}`).join(','),
      resources: c.doc.assignments.filter((a) => a.task === t.id).map((a) => c.resById.get(a.resource).name) };
  });
});
export const taskNamed = async (page, name) => (await tasks(page)).find((t) => t.name === name) || null;
export const view = async (page, id) => { await page.click(`#rail [data-view="${id}"]`); await drawn(page); };
/** Run a command by its name, as a button or a menu would. */
export const run = async (page, action, arg) => { await page.evaluate(([a, x]) => window.insysProjects.run(a, x), [action, arg]); await drawn(page); };
/** Click a cell of the table in view: row from 1, column by its id ("name", "duration"). */
export async function cell(page, row, col, opts = {}) {
  const loc = page.locator(`.grid .grid-row[data-k="${row - 1}"] .gc.c-${col}`).first();
  await loc.click(opts);
  return loc;
}
/** Type into a cell and press Enter. */
export async function typeCell(page, row, col, text) {
  await cell(page, row, col);
  await page.keyboard.press('F2');
  await page.waitForSelector('.grid-editor');
  const tag = await page.evaluate(() => document.querySelector('.grid-editor').tagName);
  if (tag === 'SELECT') await page.selectOption('.grid-editor', text);
  else { await page.fill('.grid-editor', text); await page.keyboard.press('Enter'); }
  await drawn(page);
}
export const cellText = (page, row, col) => page.locator(`.grid .grid-row[data-k="${row - 1}"] .gc.c-${col} .txt`).first().textContent();
/** Select rows of the table by their numbers. */
export async function selectRows(page, ...rows) {
  await cell(page, rows[0], 'name');
  for (const r of rows.slice(1)) await cell(page, r, 'name', { modifiers: ['ControlOrMeta'] });
}
/** Choose an entry of the menu that is open, by its text. */
export const pick = async (page, label) => { await page.locator('#menus .menu [role="menuitem"]', { hasText: label }).first().click(); await drawn(page); };
/** Press the main button of the dialog on top. */
export const ok = async (page) => { await page.click('#dialogs .backdrop:last-child .dlg button.primary'); await drawn(page); };
export const dialogOpen = (page) => page.waitForSelector('#dialogs .dlg');
export const dialogGone = (page) => page.waitForFunction(() => !document.querySelector('#dialogs .dlg'));
/** A box or list of the dialog on top, by the words above it. */
export const field = (page, label) => page.locator('#dialogs .backdrop:last-child .dlg label.field').filter({ has: page.locator('> span:first-child', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) }).locator('input, select, textarea').first();
export const dialogTab = (page, id) => page.click(`#dialogs .dlg .tabset [data-tab="${id}"]`);
export const toastText = (page) => page.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | '));
/** Run an action that downloads a file; returns its suggested name and bytes. */
export async function download(page, fn) {
  const [d] = await Promise.all([page.waitForEvent('download'), fn()]);
  // kept under its own name, because other programs go by the ending
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-projects-dl-'));
  const file = path.join(dir, d.suggestedFilename());
  await d.saveAs(file);
  return { name: d.suggestedFilename(), data: fs.readFileSync(file), path: file };
}
/** Run an action that asks for a file, and give it this one. */
export async function choose(page, fn, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), fn()]);
  await chooser.setFiles(file);
}
/** Drag with the real mouse from one point to another, in steps, as a hand would. */
export async function mouseDrag(page, from, to, steps = 8) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
  await page.mouse.up();
}
export const tmpFile = (name, data) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-projects-')); const file = path.join(dir, name); fs.writeFileSync(file, data); return file; };
