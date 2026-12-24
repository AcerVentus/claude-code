// Helpers for the tests that drive the real window in a browser (Chromium, through Playwright).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { start } from '../scripts/serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

/**
 * Start the app in a fresh browser page. `deck`: 'new' starts a new presentation, null stays
 * on the first screen. Returns { page, context, errors, close }.
 */
export async function launch({ width = 1440, height = 900, dark = false, deck = 'new', settings = null } = {}) {
  const server = await start(0);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, colorScheme: dark ? 'dark' : 'light', locale: 'en-GB', timezoneId: 'UTC', permissions: ['clipboard-read', 'clipboard-write'] });
  // every test starts from the same settings
  await context.addInitScript((s) => { if (!localStorage.getItem('insys-slides-settings')) localStorage.setItem('insys-slides-settings', JSON.stringify(s)); }, { author: 'Test Presenter', units: 'cm', paper: 'A4', ...(settings || {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e.stack || e.message)));
  const url = `http://127.0.0.1:${server.address().port}/`;
  await page.goto(url);
  await page.waitForSelector('body[data-ready="1"]');
  if (deck === 'new') { await page.click('#welcome [data-action="new"]'); await page.waitForFunction(() => window.insys.app.doc); await drawn(page); }
  return { page, context, browser, errors, url, close: async () => { await browser.close(); server.close(); } };
}

/** Wait until the window has drawn the latest change. */
export const drawn = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
export const ev = (page, fn, arg) => page.evaluate(fn, arg);
/** Run a named action, as a menu or a key would. */
export const act = async (page, name, arg) => { await page.evaluate(([n, a]) => { window.insys.run(n, a); }, [name, arg]); await drawn(page); };
export const mod = 'Control';
export const key = async (page, combo) => { await page.keyboard.press(combo.replace(/Mod/g, mod)); await drawn(page); };

/** The slide on screen as plain data: its shapes with their boxes (EMU) and text. */
export const slide = (page) => page.evaluate(() => {
  const { app } = window.insys;
  const doc = app.doc, deck = doc.deck;
  const c = doc.view.mode === 'master' ? (doc.view.masterRef.kind === 'layout' ? deck.layouts : deck.masters)[doc.view.masterRef.id] : deck.slides[doc.view.slideId];
  const text = (body) => (body ? body.paras.map((p) => p.runs.map((r) => (r.t === 'br' ? '\n' : r.text || '')).join('')).join('\n') : null);
  const one = (s) => ({ id: s.id, kind: s.kind, name: s.name, ph: s.ph ? s.ph.type || 'body' : null, x: s.x, y: s.y, w: s.w, h: s.h, rot: s.rot || 0, prst: s.geom && s.geom.prst, text: text(s.text), fill: s.fill, line: s.line, children: s.children ? s.children.map(one) : undefined, rows: s.rows ? s.rows.map((r) => r.cells.map((cell) => text(cell.text))) : undefined, link: s.link, media: s.media });
  return { id: c.id, layoutId: c.layoutId, hidden: !!c.hidden, shapes: c.shapes.map(one), sel: [...doc.sel], notes: text(c.notes), transition: c.transition || null };
});
export const deckInfo = (page) => page.evaluate(() => {
  const { app } = window.insys;
  const doc = app.doc, deck = doc.deck;
  return { order: [...deck.order], at: doc.view.slideId, mode: doc.view.mode, sorter: !!doc.view.sorter, picked: [...doc.selSlides], size: { ...deck.meta.size }, undo: doc.history.done.length, redo: doc.history.undone.length, dirty: doc.history.dirty, name: doc.name };
});
/** The box of a shape of the slide on screen, as the page draws it: { x, y, w, h, cx, cy } in window pixels. */
export const boxOf = (page, id) => page.evaluate((id) => {
  const el = document.querySelector(`#slide g.sl-sh[data-id="${id}"]`);
  if (!el) {
    // a group has no drawing of its own: its box is the box around its members
    const rs = [...document.querySelectorAll(`#slide g.sl-sh[data-top="${id}"]`)].map((m) => m.getBoundingClientRect());
    if (!rs.length) return null;
    const l = Math.min(...rs.map((r) => r.left)), t = Math.min(...rs.map((r) => r.top)), rr = Math.max(...rs.map((r) => r.right)), bb = Math.max(...rs.map((r) => r.bottom));
    return { x: l, y: t, w: rr - l, h: bb - t, cx: (l + rr) / 2, cy: (t + bb) / 2 };
  }
  const hit = el.querySelector('.sl-hit') || el;
  const r = hit.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
}, id);
/** A place on the slide (0 to 1 across and down) in window pixels. */
export const at = (page, fx, fy) => page.evaluate(([fx, fy]) => { const r = document.querySelector('#slide svg').getBoundingClientRect(); return { x: r.left + r.width * fx, y: r.top + r.height * fy }; }, [fx, fy]);
/** Drag the mouse from one place to another at a person's speed. */
export async function drag(page, from, to, { steps = 8, keys = [] } = {}) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (const k of keys) await page.keyboard.down(k);
  for (let i = 1; i <= steps; i++) { await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps); await drawn(page); }
  await page.mouse.up();
  for (const k of keys) await page.keyboard.up(k);
  await drawn(page);
}
/** Click a place on the slide given as parts of its width and height. */
export async function clickSlide(page, fx, fy, opts = {}) { const p = await at(page, fx, fy); await page.mouse.click(p.x, p.y, opts); await drawn(page); }
/** Choose an entry of the menu that is open, by its text. */
export const pick = async (page, label) => { await page.locator('#menus .menu button', { hasText: label }).first().click(); await drawn(page); };
/** The dialog on top. */
export const dlg = (page) => page.locator('#dialogs .backdrop:last-child .dlg');
export const dialogTitle = (page) => page.evaluate(() => { const b = document.querySelector('#dialogs .backdrop:last-child .dlg h2'); return b ? b.textContent : null; });
/** Fill a field of the dialog on top by its name. */
export async function field(page, name, value) {
  const el = dlg(page).locator(`[name="${name}"]`).first();
  const tag = await el.evaluate((e) => `${e.tagName}:${e.type}`);
  if (tag.startsWith('SELECT')) await el.selectOption(String(value));
  else if (tag === 'INPUT:checkbox') await el.setChecked(!!value);
  else if (tag === 'INPUT:radio') await dlg(page).locator(`[name="${name}"][value="${value}"]`).check();
  else await el.fill(String(value));
}
/** Press the main button of the dialog on top and wait for it to go. */
export async function ok(page) {
  const n = await page.locator('#dialogs .backdrop').count();
  await page.click('#dialogs .backdrop:last-child .dlg button.primary');
  await page.waitForFunction((n) => document.querySelectorAll('#dialogs .backdrop').length < n, n);
  await drawn(page);
}
/** Do something that saves a file, and return what was saved: { name, data }. */
export async function download(page, fn) {
  const [dl] = await Promise.all([page.waitForEvent('download'), fn()]);
  const file = await dl.path();
  // the file leaves a moment before the save is over: wait for the end of it and for the window to show it
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  await drawn(page); await drawn(page);
  return { name: dl.suggestedFilename(), data: fs.readFileSync(file) };
}
/** Do something that asks for a file, and answer with these files: [{ name, data }] or paths. */
export async function choose(page, fn, files) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), fn()]);
  await chooser.setFiles(files.map((f) => (typeof f === 'string' ? f : { name: f.name, mimeType: f.type || 'application/octet-stream', buffer: Buffer.from(f.data) })));
}
/** Open files through Open and wait until the last one is on screen. */
export async function openFiles(page, files) {
  const before = await page.evaluate(() => window.insys.app.docs.length);
  await choose(page, () => page.evaluate(() => { window.insys.run('open'); }), files);
  await page.waitForFunction((n) => window.insys.app.docs.length > n || document.querySelector('#dialogs .dlg'), before);
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  await drawn(page);
}
/** A 240 x 120 PNG drawn in the page. */
export const bigPng = (page) => page.evaluate(() => {
  const c = Object.assign(document.createElement('canvas'), { width: 240, height: 120 });
  const g = c.getContext('2d');
  g.fillStyle = '#1f5fb4'; g.fillRect(0, 0, 240, 120); g.fillStyle = '#ffc83d'; g.fillRect(20, 20, 60, 60);
  return c.toDataURL('image/png').split(',')[1];
}).then((b64) => Buffer.from(b64, 'base64'));
/** Type into the title of the slide on screen, as a person does: click it, type, Escape twice. */
export async function typeTitle(page, text) {
  const s = await slide(page);
  const t = s.shapes.find((x) => /title/i.test(x.ph || ''));
  const b = await boxOf(page, t.id);
  await page.mouse.click(b.cx, b.cy);
  await drawn(page);
  await page.keyboard.type(text);
  await key(page, 'Escape');
  await key(page, 'Escape');
}
/** A shape of the slide on screen exactly as the presentation holds it. */
export const raw = (page, id) => page.evaluate((id) => {
  const { app } = window.insys;
  const doc = app.doc, deck = doc.deck;
  const c = doc.view.mode === 'master' ? (doc.view.masterRef.kind === 'layout' ? deck.layouts : deck.masters)[doc.view.masterRef.id] : deck.slides[doc.view.slideId];
  const find = (list) => { for (const s of list) { if (s.id === id) return s; if (s.children) { const f = find(s.children); if (f) return f; } } return null; };
  return JSON.parse(JSON.stringify(find(c.shapes), (k, v) => (k === 'src' ? undefined : v)));
}, id);
/** The titles of all slides in order, with "(hidden)" after a hidden one. */
export const titles = (page) => page.evaluate(() => {
  const d = window.insys.app.doc.deck;
  return d.order.map((id) => { const s = d.slides[id]; const t = s.shapes.find((x) => x.ph && /title/i.test(x.ph.type || '')); return (t && t.text ? t.text.paras.map((p) => p.runs.map((r) => r.text || '').join('')).join(' ') : '') + (s.hidden ? ' (hidden)' : ''); });
});
/** The handles around the selection: { name: { x, y } } in window pixels. */
export const handles = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#overlay [data-h]')].map((h) => { const r = h.getBoundingClientRect(); return [h.dataset.h, { x: r.left + r.width / 2, y: r.top + r.height / 2 }]; })));
/** Draw a preset shape on the slide from one place to another (parts of the slide's width and height). */
export async function drawShape(page, prst, from, to) {
  await page.click('#toolShape');
  await page.click(`#menus [data-prst="${prst}"]`);
  await drawn(page);
  await drag(page, await at(page, from[0], from[1]), await at(page, to[0], to[1]));
  return (await slide(page)).sel[0];
}
export const toastText = (page) => page.evaluate(() => document.getElementById('toasts').innerText);
export const px = (emu) => Math.round(emu / 9525);
