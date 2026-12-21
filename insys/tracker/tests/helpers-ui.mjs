// Helpers for the tests that drive the real window in a browser (Chromium, through Playwright).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from '../scripts/serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

/**
 * Start the app in a fresh browser page. `sample: true` starts the sample workspace,
 * `sample: false` an empty one (the new-project dialog is closed), `sample: null` stays on the welcome card.
 * Returns { page, errors, close }.
 */
export async function launch({ width = 1440, height = 900, dark = false, sample = true } = {}) {
  const server = await start(0);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, colorScheme: dark ? 'dark' : 'light' });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e.stack || e.message)));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('body[data-ready="1"]');
  if (sample === true) { await page.click('[data-action="start-sample"]'); await page.waitForSelector('#pane-work .nav'); }
  if (sample === false) { await page.click('[data-action="start-empty"]'); await page.waitForSelector('#npName'); await page.keyboard.press('Escape'); await dialogGone(page); }
  return { page, context, errors, close: async () => { await browser.close(); server.close(); } };
}

/** Wait until the window has drawn the latest change. */
export const drawn = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** A task by its number, such as "WEB-7", as plain data (plus `statusName`, `done`, `assigneeName`, `labelNames`). */
export const task = (page, key) => page.evaluate((key) => {
  const { app } = window.insysApp, idx = app.index;
  const t = idx.live.find((x) => idx.key(x) === key);
  if (!t) return null;
  const p = idx.project(t.projectId);
  return { ...JSON.parse(JSON.stringify(t)), key, statusName: p.statuses.find((s) => s.id === t.status).name, done: idx.done(t),
    assigneeName: (app.state.people.find((x) => x.id === t.assignee) || {}).name || null, labelNames: t.labels.map((id) => app.state.labels.find((l) => l.id === id).name),
    parentKey: t.parent ? idx.key(idx.task(t.parent)) : null, depKeys: t.deps.map((d) => idx.key(idx.task(d.id))) };
}, key);
/** The task with this exact name. */
export const taskNamed = (page, title) => page.evaluate((title) => { const { app } = window.insysApp, idx = app.index; const t = idx.live.find((x) => x.title === title); return t ? idx.key(t) : null; }, title).then((key) => (key ? task(page, key) : null));
export const liveCount = (page) => page.evaluate(() => window.insysApp.app.index.live.length);
export const stateOf = (page, fn, arg) => page.evaluate(fn, arg);
/** Go to a place in the side panel: "my", "all", or a project's name. */
export async function scope(page, name) {
  if (await page.isHidden('#pane-work')) await page.click('#sidebar .tab[data-tab="work"]');
  if (name === 'my' || name === 'all') await page.click(`#pane-work .nav[data-scope="${name}"]`);
  else await page.locator('#pane-work .nav', { hasText: name }).first().click();
  await drawn(page);
}
export const view = async (page, id) => { await page.click(`#viewtools [data-view="${id}"]`); await drawn(page); };
export const menu = async (page, name, id) => { await page.click(`[data-menu="${name}"]`); await page.click(`.menu [data-id="${id}"]`); };
/** Choose an entry of the menu that is open, by its text. */
export const pick = async (page, label) => { await page.locator('#menus .menu [role="menuitem"]', { hasText: label }).first().click(); await drawn(page); };
/** Press the main button of the dialog on top. */
export const ok = (page) => page.click('#dialogs .backdrop:last-child .dlg button.primary');
export const dialogGone = (page) => page.waitForFunction(() => !document.querySelector('#dialogs .dlg'));
export const toastText = (page) => page.evaluate(() => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent).join(' | '));
/** Run an action that downloads a file; returns its suggested name and bytes. */
export async function download(page, fn) {
  const [d] = await Promise.all([page.waitForEvent('download'), fn()]);
  // kept under its own name, because other programs go by the ending
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-tracker-dl-'));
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
  await drawn(page);
}
export const centre = async (locator) => { const b = await locator.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b }; };
/** Days between two ISO dates. */
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
export const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** Take the cursor out of any box, so single-key shortcuts go to the window. */
export const rest = (page) => page.evaluate(() => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); });
/** Open a task's details by clicking its name in the list, and wait until the panel shows it. */
export async function openTask(page, key) {
  await page.locator(`.row[data-key="${key}"] .title`).click();
  await page.waitForFunction((key) => { const k = document.querySelector('#detail:not([hidden]) .dhead .key'); return k && k.textContent === key; }, key);
  await drawn(page);
}
