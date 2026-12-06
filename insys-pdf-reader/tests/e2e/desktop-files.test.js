// Desktop shell, second part: several files at once, windows that are busy,
// recovery after an interrupted save, the Save As extension, closing while typing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { playwright, makePdf, pdftotext, facts } from './helpers.js';

const pw = playwright();
const require = createRequire(import.meta.url);
let electronPath = null;
try { electronPath = require('electron'); } catch { electronPath = null; }
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const noDisplay = process.platform === 'linux' && !process.env.DISPLAY;
const skip = !pw ? 'Playwright is not installed' : !electronPath ? 'Electron is not installed' : noDisplay ? 'needs a display (run under xvfb-run)' : false;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-desktop2-'));
const file = (name) => path.join(work, name);
let eapp;

const ready = async (page) => { await page.waitForSelector('html[data-ready="1"]'); return page; };
const idle = async (page) => {
  await page.waitForFunction(() => window.__insys.app.busy === 0 && !document.querySelector('.ix-busy'));
  await page.evaluate(() => window.__insys.app.ready);
};
const runCmd = (page, id) => page.evaluate((c) => window.__insys.app.run(c), id);
const docName = (page) => page.evaluate(() => window.__insys.store.doc?.name || null);
const openFromSystem = (...files) => eapp.evaluate(({ app }, list) => { for (const p of list) app.emit('open-file', { preventDefault() {} }, p); }, files);
const stubSave = (target) => eapp.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: !p, filePath: p || undefined }); }, target);
/** Answer message boxes of the shell with the given button index and record what they said. */
const stubMessage = (response) => eapp.evaluate(({ dialog }, r) => { globalThis.__boxes = []; dialog.showMessageBox = async (_w, o) => { globalThis.__boxes.push(o.message); return { response: r }; }; }, response);
const boxes = () => eapp.evaluate(() => globalThis.__boxes || []);
/** Wait until exactly these documents are open, one per window; resolves to { name: page }. */
async function windowsWith(names) {
  for (let i = 0; i < 150; i++) {
    const found = {};
    for (const page of eapp.windows()) { const n = await docName(page).catch(() => null); if (n) found[n] = page; }
    if (names.every((n) => found[n]) && Object.keys(found).length === names.length) return found;
    await new Promise((r) => { setTimeout(r, 100); });
  }
  throw new Error(`windows did not settle on ${names.join(', ')}`);
}

before(async () => {
  if (skip) return;
  for (const n of ['one', 'two', 'three', 'four']) fs.writeFileSync(file(`${n}.pdf`), await makePdf({ pages: 1, text: () => `DOC-${n.toUpperCase()}` }));
  eapp = await pw._electron.launch({
    executablePath: electronPath,
    args: [root, '--no-sandbox', `--user-data-dir=${path.join(work, 'profile')}`],
    env: { ...process.env, INSYS_E2E: '1', LC_ALL: 'C.UTF-8' },
  });
});
after(async () => { await eapp?.close().catch(() => {}); });

test('desktop shell: several files opened at once each get a window; none is dropped', { skip }, async () => {
  const first = await ready(await eapp.firstWindow());
  assert.equal(await docName(first), null);
  await openFromSystem(file('one.pdf'), file('two.pdf'), file('three.pdf'));
  const w = await windowsWith(['one.pdf', 'two.pdf', 'three.pdf']);
  assert.equal(eapp.windows().length, 3);
  assert.equal(w['one.pdf'], first, 'the empty window takes the first file');
  for (const page of Object.values(w)) { await idle(page); await page.waitForSelector('.ix-page.ix-rendered'); }
  // Close the two extra windows again.
  for (const n of ['two.pdf', 'three.pdf']) { const closed = w[n].waitForEvent('close'); await (await eapp.browserWindow(w[n])).evaluate((x) => x.close()); await closed; }
  assert.equal(eapp.windows().length, 1);
});

test('desktop shell: a window that is in the middle of something passes the file on', { skip }, async () => {
  const page = await eapp.firstWindow();
  await page.keyboard.press('Control+w'); // close the document, keep the window
  await page.waitForFunction(() => !window.__insys.store.doc);
  await runCmd(page, 'edit.preferences');
  await page.waitForSelector('.ix-dialog');
  await openFromSystem(file('four.pdf'));
  const w = await windowsWith(['four.pdf']);
  assert.notEqual(w['four.pdf'], page, 'the file went to a window of its own');
  assert.equal(await page.locator('.ix-dialog').count(), 1, 'the dialog was left alone');
  await page.locator('.ix-dialog .ix-dialog-foot button').first().click();
  const closed = w['four.pdf'].waitForEvent('close');
  await (await eapp.browserWindow(w['four.pdf'])).evaluate((x) => x.close());
  await closed;
});

test('desktop shell: offers the kept copy after an interrupted save', { skip }, async () => {
  const page = await eapp.firstWindow();
  const target = file('interrupted.pdf');
  const full = await makePdf({ pages: 2, text: (i) => `RECOVERED${i + 1}` });
  fs.writeFileSync(target, Buffer.from(full).subarray(0, 300)); // what a crash in mid-save leaves
  fs.writeFileSync(file('~interrupted.pdf.tmp'), full);
  // Answer the question with "Restore".
  await stubMessage(0);
  await openFromSystem(target);
  await page.waitForFunction(() => window.__insys.store.doc?.name === 'interrupted.pdf');
  await idle(page);
  assert.match((await boxes())[0], /saving did not finish/);
  assert.equal(await page.evaluate(() => window.__insys.app.viewer.pageCount), 2);
  assert.match(pdftotext(new Uint8Array(fs.readFileSync(target))), /RECOVERED2/, 'the file on disk is whole again');
  assert.equal(fs.existsSync(file('~interrupted.pdf.tmp')), false, 'the kept copy is gone once restored');
  await page.keyboard.press('Control+w');
  await page.waitForFunction(() => !window.__insys.store.doc);
});

test('desktop shell: Save As asks before replacing a file whose name it completed', { skip }, async () => {
  const page = await eapp.firstWindow();
  await openFromSystem(file('one.pdf'));
  await page.waitForFunction(() => window.__insys.store.doc?.name === 'one.pdf');
  await idle(page);
  const existing = file('taken.pdf');
  fs.writeFileSync(existing, 'do not lose me');
  // The dialog returned a name without extension; "taken.pdf" exists. Answer "Cancel".
  await stubSave(file('taken'));
  await stubMessage(1);
  await runCmd(page, 'file.saveAs');
  await page.waitForTimeout(400);
  assert.match((await boxes())[0], /“taken.pdf” already exists/);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'do not lose me');
  assert.equal(await docName(page), 'one.pdf');
  // Answer "Replace".
  await stubMessage(0);
  await runCmd(page, 'file.saveAs');
  await page.waitForFunction(() => window.__insys.store.doc.name === 'taken.pdf');
  assert.match(pdftotext(new Uint8Array(fs.readFileSync(existing))), /DOC-ONE/);
  // A dot in the name is not an extension.
  await stubSave(file('notes v1.5'));
  await runCmd(page, 'file.saveAs');
  await page.waitForFunction(() => window.__insys.store.doc.name === 'notes v1.5.pdf');
  assert.equal(facts(new Uint8Array(fs.readFileSync(file('notes v1.5.pdf')))).pages, 1);
  assert.equal(fs.existsSync(file('notes v1.5')), false);
});

test('desktop shell: text still being typed is asked about when the window closes', { skip }, async () => {
  const page = await eapp.firstWindow();
  await idle(page);
  await page.waitForSelector('.ix-page.ix-rendered');
  await runCmd(page, 'view.fitPage');
  await runCmd(page, 'tool.text');
  const box = await page.locator('.ix-page[data-page="0"]').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.type('not committed yet');
  const win = await eapp.browserWindow(page);
  // The window title (set by the shell) shows the unsaved mark as soon as text is typed.
  for (let i = 0; i < 50 && !(await win.evaluate((w) => w.getTitle())).startsWith('• '); i++) await page.waitForTimeout(100);
  assert.match(await win.evaluate((w) => w.getTitle()), /^• /);
  await win.evaluate((w) => w.close());
  await page.waitForSelector('.ix-dialog[aria-label="Unsaved changes"]');
  assert.equal(await page.evaluate(() => window.__insys.store.doc.pages[0].map((o) => o.text).join()), 'not committed yet', 'the text was taken into the document before asking');
  await page.locator('.ix-dialog .ix-dialog-foot').getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(300);
  assert.equal(eapp.windows().length, 1);
  // Asking again works (the first question was answered), and "Don't save" closes.
  const closed = page.waitForEvent('close');
  await win.evaluate((w) => w.close());
  await page.waitForSelector('.ix-dialog[aria-label="Unsaved changes"]');
  await page.locator('.ix-dialog .ix-dialog-foot').getByRole('button', { name: "Don't save" }).click();
  await closed;
});
