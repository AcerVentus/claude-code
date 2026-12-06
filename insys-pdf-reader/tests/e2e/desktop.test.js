// Drives the real desktop shell (Electron) and checks what only it can do:
// file association start-up, native dialogs, saving in place, several windows,
// the unsaved-changes guard on close, and the limits of the page's bridge.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { playwright, richPdf, makePdf, facts, pdftotext, qpdfCheck } from './helpers.js';

const pw = playwright();
const require = createRequire(import.meta.url);
let electronPath = null;
try { electronPath = require('electron'); } catch { electronPath = null; }
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const noDisplay = process.platform === 'linux' && !process.env.DISPLAY;
const skip = !pw ? 'Playwright is not installed' : !electronPath ? 'Electron is not installed' : noDisplay ? 'needs a display (run under xvfb-run)' : false;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-desktop-'));
let eapp;

const ready = async (page) => { await page.waitForSelector('html[data-ready="1"]'); return page; };
const idle = async (page) => {
  await page.waitForFunction(() => window.__insys.app.busy === 0 && !document.querySelector('.ix-busy'));
  await page.evaluate(() => window.__insys.app.ready);
};
const runCmd = (page, id) => page.evaluate((c) => window.__insys.app.run(c), id);
const toClient = (page, index, x, y) => page.evaluate(([i, px, py]) => {
  const view = window.__insys.app.viewer.views[i];
  const [vx, vy] = view.toView(px, py);
  const r = view.el.getBoundingClientRect();
  return [r.left + (vx * r.width) / view.width1, r.top + (vy * r.height) / view.height1];
}, [index, x, y]);
async function drawRect(page) {
  await runCmd(page, 'view.fitPage');
  await runCmd(page, 'tool.rect');
  const a = await toClient(page, 0, 300, 400); const b = await toClient(page, 0, 400, 340);
  await page.mouse.move(a[0], a[1]); await page.mouse.down(); await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 5 }); await page.mouse.move(b[0], b[1], { steps: 5 }); await page.mouse.up();
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  await runCmd(page, 'tool.select');
}
const stubSave = (target) => eapp.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: !p, filePath: p || undefined }); }, target);
const stubOpen = (targets) => eapp.evaluate(({ dialog }, list) => { dialog.showOpenDialog = async () => ({ canceled: !list.length, filePaths: list }); }, targets);

before(async () => {
  if (skip) return;
  fs.writeFileSync(path.join(work, 'first.pdf'), richPdf());
  eapp = await pw._electron.launch({
    executablePath: electronPath,
    args: [root, '--no-sandbox', `--user-data-dir=${path.join(work, 'profile')}`, path.join(work, 'first.pdf')],
    env: { ...process.env, INSYS_E2E: '1', LC_ALL: 'C.UTF-8' },
  });
});
after(async () => { await eapp?.close().catch(() => {}); });

test('desktop shell: opens the file it was started with, saves in place and through the save dialog', { skip }, async () => {
  const page = await ready(await eapp.firstWindow());
  await page.waitForFunction(() => window.__insys.store.doc?.name === 'first.pdf');
  await idle(page);
  await page.waitForSelector('.ix-page.ix-rendered');
  assert.equal(await page.evaluate(() => window.__insys.app.viewer.pageCount), 4);
  assert.equal(await page.evaluate(() => typeof window.insysDesktop.openFiles), 'function');
  const win = await eapp.browserWindow(page);
  assert.equal(await win.evaluate((w) => w.getTitle()), 'first.pdf — InSys Pdf Reader');

  // Edit, then Save writes straight back to the file that was opened.
  await drawRect(page);
  await page.waitForFunction(() => document.querySelector('.ix-doc-title, .ix-title')?.textContent.includes('edited'));
  assert.equal(await win.evaluate((w) => w.getTitle()), '• first.pdf — InSys Pdf Reader');
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => !window.__insys.store.doc || window.__insys.store.hIndex === window.__insys.store.savedIndex);
  await idle(page);
  const onDisk = new Uint8Array(fs.readFileSync(path.join(work, 'first.pdf')));
  assert.equal(qpdfCheck(onDisk), '');
  assert.ok(facts(onDisk).annots[0].includes('/Square'), 'the saved file contains the new rectangle');
  assert.deepEqual(fs.readdirSync(work).filter((f) => f.endsWith('.tmp')), [], 'no temporary files are left behind');
  assert.equal(await win.evaluate((w) => w.getTitle()), 'first.pdf — InSys Pdf Reader');

  // Save As through the native dialog (stubbed to answer with a path; the extension is added).
  await stubSave(path.join(work, 'copy of first'));
  await runCmd(page, 'file.saveAs');
  await page.waitForFunction(() => window.__insys.store.doc.name === 'copy of first.pdf');
  assert.ok(fs.existsSync(path.join(work, 'copy of first.pdf')));
  assert.match(pdftotext(new Uint8Array(fs.readFileSync(path.join(work, 'copy of first.pdf')))), /Page 1 SECRET1 text/);
  // A cancelled dialog changes nothing.
  await stubSave(null);
  await runCmd(page, 'file.saveAs');
  assert.equal(await page.evaluate(() => window.__insys.store.doc.name), 'copy of first.pdf');
});

test('desktop shell: the page cannot reach beyond what the user chose', { skip }, async () => {
  const page = await eapp.firstWindow();
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
  assert.deepEqual(await page.evaluate(() => Object.keys(window.insysDesktop).sort()), ['closeCancelled', 'closeNow', 'droppedFile', 'onCloseRequest', 'onCommand', 'onOpenFile', 'openDone', 'openExternal', 'openFiles', 'platform', 'ready', 'saveFile', 'saveMany', 'setState', 'writeFile']);
  // Writing to a path that was never picked in a dialog is refused.
  const evil = path.join(work, 'evil.txt');
  const res = await page.evaluate(async (p) => { try { await window.insysDesktop.writeFile(p, new Uint8Array([1, 2, 3])); return 'written'; } catch (e) { return String(e.message); } }, evil);
  assert.match(res, /not opened or chosen/);
  assert.equal(fs.existsSync(evil), false);
  // Only web and mail links may be handed to the system.
  assert.equal(await page.evaluate(() => window.insysDesktop.openExternal('file:///etc/passwd')), false);
  assert.equal(await page.evaluate(() => window.insysDesktop.openExternal('javascript:alert(1)')), false);
  // The bundle cannot be used to read other files, and the page cannot navigate away or open windows.
  assert.equal(await page.evaluate(async () => (await fetch('app://insys/%2e%2e/package.json')).status), 404);
  assert.equal(await page.evaluate(async () => (await fetch('app://insys/..%2f..%2fpackage.json').catch(() => ({ status: 0 }))).status === 200), false);
  assert.equal(await page.evaluate(async () => { try { await fetch('https://example.com/'); return 'fetched'; } catch { return 'blocked'; } }), 'blocked');
  assert.equal(await page.evaluate(() => window.open('https://example.com/')), null);
  assert.equal((await eapp.windows()).length, 1);
});

test('desktop shell: open dialog, second window for another file, folder export, close guard', { skip }, async () => {
  const page = await eapp.firstWindow();
  fs.writeFileSync(path.join(work, 'second.pdf'), await makePdf({ pages: 2, text: (i) => `SECOND${i + 1}` }));
  fs.writeFileSync(path.join(work, 'third.pdf'), await makePdf({ pages: 3, text: (i) => `THIRD${i + 1}` }));
  // File ▸ Open replaces the (saved) document in this window.
  await stubOpen([path.join(work, 'second.pdf')]);
  await runCmd(page, 'file.open');
  await page.waitForFunction(() => window.__insys.store.doc?.name === 'second.pdf');
  await idle(page);
  // Opening a file from the system while this window is busy with a document uses a new window.
  const opened = eapp.waitForEvent('window');
  await eapp.evaluate(({ app }, p) => { app.emit('open-file', { preventDefault() {} }, p); }, path.join(work, 'third.pdf'));
  const page2 = await ready(await opened);
  await page2.waitForFunction(() => window.__insys.store.doc?.name === 'third.pdf');
  await idle(page2);
  assert.equal((await eapp.windows()).length, 2);
  assert.equal(await page.evaluate(() => window.__insys.store.doc.name), 'second.pdf');

  // Split writes separate files into the chosen folder and never overwrites.
  const outDir = path.join(work, 'out'); fs.mkdirSync(outDir);
  await stubOpen([outDir]);
  for (let round = 0; round < 2; round++) {
    await runCmd(page2, 'page.split');
    await page2.locator('.ix-dialog').getByText('One file per page').click();
    await page2.locator('.ix-dialog .ix-dialog-foot').getByRole('button', { name: 'Split…' }).click();
    for (let i = 0; i < 100 && fs.readdirSync(outDir).length < 3 * (round + 1); i++) await page2.waitForTimeout(100);
    await idle(page2);
  }
  assert.deepEqual(fs.readdirSync(outDir).sort(), ['third - part 1 (2).pdf', 'third - part 1.pdf', 'third - part 2 (2).pdf', 'third - part 2.pdf', 'third - part 3 (2).pdf', 'third - part 3.pdf']);
  assert.match(pdftotext(new Uint8Array(fs.readFileSync(path.join(outDir, 'third - part 2.pdf')))), /THIRD2/);

  // Closing a window with unsaved changes asks first; cancelling keeps it open.
  await page2.waitForSelector('.ix-page.ix-rendered');
  await drawRect(page2);
  const win2 = await eapp.browserWindow(page2);
  await win2.evaluate((w) => w.close());
  await page2.waitForSelector('.ix-dialog[aria-label="Unsaved changes"]');
  await page2.locator('.ix-dialog .ix-dialog-foot').getByRole('button', { name: 'Cancel' }).click();
  await page2.waitForTimeout(300);
  assert.equal((await eapp.windows()).length, 2);
  // "Don't save" closes it and leaves the file alone.
  const before_ = fs.readFileSync(path.join(work, 'third.pdf'));
  const closed = page2.waitForEvent('close');
  await win2.evaluate((w) => w.close());
  await page2.waitForSelector('.ix-dialog[aria-label="Unsaved changes"]');
  await page2.locator('.ix-dialog .ix-dialog-foot').getByRole('button', { name: "Don't save" }).click();
  await closed;
  assert.equal((await eapp.windows()).length, 1);
  assert.ok(before_.equals(fs.readFileSync(path.join(work, 'third.pdf'))));
  await page.screenshot({ path: path.join(work, 'desktop.png') });
});

test('desktop shell: Ctrl+W closes the document, then the window', { skip }, async () => {
  const page = await eapp.firstWindow();
  await page.bringToFront();
  await page.locator('.ix-viewer').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+w');
  await page.waitForFunction(() => !window.__insys.store.doc);
  assert.equal((await eapp.windows()).length, 1);
  const closed = page.waitForEvent('close');
  // The window can be gone before the key press reports back.
  await Promise.all([closed, page.keyboard.press('Control+w').catch(() => {})]);
});
