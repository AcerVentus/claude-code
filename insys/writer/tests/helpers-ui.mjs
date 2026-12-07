// Helpers for the tests that drive the real window in a browser (Chromium, through Playwright).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { start } from '../scripts/serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

/**
 * Start the app in a fresh browser page. `doc`: 'blank' starts a blank document, a template
 * name starts from that template, null stays on the first screen.
 * Returns { page, context, errors, close }.
 */
export async function launch({ width = 1440, height = 900, dark = false, doc = 'blank', settings = null } = {}) {
  const server = await start(0);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, colorScheme: dark ? 'dark' : 'light', locale: 'en-US', timezoneId: 'UTC', permissions: ['clipboard-read', 'clipboard-write'] });
  // every test starts from the same settings: US Letter paper, a known author
  await context.addInitScript((s) => { if (!localStorage.getItem('insys-writer-settings')) localStorage.setItem('insys-writer-settings', JSON.stringify(s)); }, { author: 'Test Writer', paper: 'Letter', units: 'in', ...(settings || {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e.stack || e.message)));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('body[data-ready="1"]');
  if (doc === 'blank') await page.click('#wNew');
  else if (doc) await page.click(`#wTemplates [data-template="${doc}"]`);
  if (doc) { await page.waitForSelector('.docscroll:not([hidden]) .ProseMirror'); await settle(page); }
  return { page, context, errors, close: async () => { await browser.close(); server.close(); } };
}

/** Wait until the window has drawn the latest change and the pages are laid out. */
export const drawn = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
export async function settle(page) {
  await drawn(page);
  await page.evaluate(() => { const ed = window.insys.mainEd(); if (ed) ed.layout.flush(); });
  await drawn(page);
}
export const ev = (page, fn, arg) => page.evaluate(fn, arg);
/** Run a named action, as a menu or a key would. */
export const act = async (page, name) => { await page.evaluate((n) => { window.insys.act(n); }, name); await drawn(page); };
/** The document as plain data. */
export const docJson = (page) => page.evaluate(() => window.insys.mainEd().getJSON());
/** The paragraphs of the document (or of the header, footer or note being edited): text, style, properties and the marks on each run. */
export const paras = (page) => page.evaluate(() => {
  const out = [];
  window.insys.target().doc.descendants((node) => {
    if (node.type.name !== 'paragraph') return node.type.name !== 'toc';
    const runs = [];
    node.forEach((n) => runs.push({ text: n.isText ? n.text : `[${n.type.name}]`, marks: Object.fromEntries(n.marks.map((m) => [m.type.name, m.attrs])) }));
    out.push({ text: node.textContent, style: node.attrs.style, pPr: node.attrs.pPr, track: node.attrs.track, runs });
    return false;
  });
  return out;
});
export const texts = async (page) => (await paras(page)).map((p) => p.text);
/** The list markers the page shows, paragraph by paragraph (null where there is none). */
export const markers = (page) => page.evaluate(() => [...window.insys.mainEd().view.dom.querySelectorAll('.flow p')].map((p) => (p.classList.contains('li') ? p.dataset.marker : null)));
/** Select the nth place where these words are (in the editor that has the cursor). `collapse`: 'start' or 'end' puts the cursor there instead. */
export const select = async (page, needle, { nth = 0, collapse = null } = {}) => {
  const ok = await page.evaluate(([needle, nth, collapse]) => {
    const ed = window.insys.target();
    let seen = 0, hit = null;
    ed.doc.descendants((node, pos) => {
      if (hit || !node.isTextblock) return !hit;
      const str = node.textBetween(0, node.content.size, undefined, '￼');
      let i = -1;
      while ((i = str.indexOf(needle, i + 1)) >= 0) { if (seen++ === nth) { hit = [pos + 1 + i, pos + 1 + i + needle.length]; break; } }
      return false;
    });
    if (!hit) return false;
    if (collapse === 'start') ed.goTo(hit[0], hit[0]); else if (collapse === 'end') ed.goTo(hit[1], hit[1]); else ed.goTo(hit[0], hit[1]);
    return true;
  }, [needle, nth, collapse]);
  if (!ok) throw new Error(`“${needle}” is not in the document`);
  await drawn(page);
};
/** Put the cursor at the very end of the document. */
export const toEnd = async (page) => { await page.evaluate(() => { const ed = window.insys.mainEd(); ed.goTo(ed.doc.content.size); }); await drawn(page); };
/** Type lines of text, pressing Enter between them. */
export async function typeLines(page, lines) {
  for (let i = 0; i < lines.length; i++) { if (i) await page.keyboard.press('Enter'); if (lines[i]) await page.keyboard.type(lines[i]); }
  await drawn(page);
}
export const mod = 'Control';
export const key = async (page, combo) => { await page.keyboard.press(combo.replace(/Mod/g, mod)); await drawn(page); };
/** Show one of the tool tabs. */
export const tab = async (page, id) => { await page.click(`#rtabs [data-tab="${id}"]`); await drawn(page); };
/** Press a tool on the strip by its id (the tab it is on must be showing). */
export const tool = async (page, id) => { await page.click(`#ribbon [data-id="${id}"]`); await drawn(page); };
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
  else if (tag === 'INPUT:color') await el.evaluate((e, v) => { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, value);
  else await el.fill(String(value));
}
/** Press the main button of the dialog on top and wait for it to go. */
export async function ok(page) {
  const n = await page.locator('#dialogs .backdrop').count();
  await page.click('#dialogs .backdrop:last-child .dlg button.primary');
  await page.waitForFunction((n) => document.querySelectorAll('#dialogs .backdrop').length < n, n);
  await drawn(page);
}
export const dialogGone = (page) => page.waitForFunction(() => !document.querySelector('#dialogs .dlg'));
/** Do something that saves a file, and return what was saved: { name, data }. */
export async function download(page, fn) {
  const [dl] = await Promise.all([page.waitForEvent('download'), fn()]);
  const file = await dl.path();
  return { name: dl.suggestedFilename(), data: fs.readFileSync(file) };
}
/** Do something that asks for a file, and answer with these files: [{ name, data }] or paths. */
export async function choose(page, fn, files) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), fn()]);
  await chooser.setFiles(files.map((f) => (typeof f === 'string' ? f : { name: f.name, mimeType: f.type || 'application/octet-stream', buffer: Buffer.from(f.data) })));
}
/** Open files through File > Open and wait until the last one is on screen. */
export async function openFiles(page, files) {
  const before = await page.evaluate(() => window.insys.app.docs.length);
  await choose(page, () => page.evaluate(() => { window.insys.act('open'); }), files);
  await page.waitForFunction((n) => window.insys.app.docs.length > n || document.querySelector('#dialogs .dlg'), before);
  await page.waitForFunction(() => document.getElementById('busy').hidden);
  await settle(page);
}
/** Facts about the pages on screen. */
export const pages = (page) => page.evaluate(() => {
  const ed = window.insys.mainEd();
  ed.layout.flush();
  return { total: ed.layout.total, sheets: ed.root.querySelectorAll('.sheet').length, sections: ed.layout.sections().map((sv) => ({ pages: sv.pages, start: sv.start, w: sv.geo.pw, h: sv.geo.ph })) };
});
/** The first words of each page on screen, by page number: { 1: 'Report title', ... }. */
export const pageStarts = (page, len = 24) => page.evaluate((len) => {
  const ed = window.insys.mainEd();
  ed.layout.flush();
  const out = {};
  for (const p of ed.view.dom.querySelectorAll('.flow p, .flow .toc-line')) {
    const t = p.textContent.trim();
    if (!t) continue;
    const pg = ed.layout.pageOf(p).physical;
    if (!out[pg]) out[pg] = t.slice(0, len);
  }
  return out;
}, len);
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC', 'base64');
/** A picture that is not a tiny dot: a 240 x 120 PNG drawn in the page. */
export const bigPng = (page) => page.evaluate(() => {
  const c = Object.assign(document.createElement('canvas'), { width: 240, height: 120 });
  const g = c.getContext('2d');
  g.fillStyle = '#1f5fb4'; g.fillRect(0, 0, 240, 120); g.fillStyle = '#ffc83d'; g.fillRect(20, 20, 60, 60);
  return c.toDataURL('image/png').split(',')[1];
}).then((b64) => Buffer.from(b64, 'base64'));
