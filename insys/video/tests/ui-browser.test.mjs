// The same app opened as a page in a plain browser (npm run serve), which is how the suite
// overview photographs it and how it is worked on. No file paths there: footage comes through
// the browser's file picker, saving is a download. This checks that the page works without the
// desktop bridge: it opens, takes a film, edits, shows the right frames, saves and reopens.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { start } from '../scripts/serve.mjs';
import { makeFilmInPage } from './helpers-app.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
let server, browser, page, film;
const problems = [];
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-video-browser-')));
const state = (fn, arg) => page.evaluate(fn, arg);
const number = (frame) => state(async (frame) => {
  const px = await window.insysApp.engine.call('exact', { frame, width: 640, height: 360 });
  let n = 0;
  for (let b = 0; b < 16; b++) { const i = (28 * 640 + 16 + b * 24 + 12) * 4; if (px[i] + px[i + 1] + px[i + 2] > 380) n |= 1 << b; }
  return n;
}, frame);

before(async () => {
  server = await start(0);
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console error: ${m.text()}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
  // this browser has no H.264; VP9 and Opus are in every Chromium
  const b64 = await page.evaluate(makeFilmInPage, { n: 60, codec: 'vp9', container: 'webm' });
  film = path.join(tmp, 'clip.webm');
  fs.writeFileSync(film, Buffer.from(b64, 'base64'));
});
after(async () => { await browser?.close(); server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('the page opens in a browser and says how it draws', async () => {
  assert.equal(await page.textContent('#docName'), 'Untitled');
  const about = await state(() => window.insysApp.app.about);
  assert.ok(['gpu', 'cpu'].includes(about.renderer));
  assert.equal(await state(() => typeof window.insysNative), 'undefined');
});

test('a film comes in through the file picker, goes on the timeline and shows the right frames', async () => {
  const chooser = page.waitForEvent('filechooser');
  await page.click('#mediaPane [data-action="import"]');
  await (await chooser).setFiles(film);
  await page.waitForFunction(() => window.insysApp.app.project.media.length === 1 && document.querySelectorAll('#binList .binitem img').length === 1, null, { timeout: 30000 });
  await page.dblclick('#binList .binitem', { delay: 60 });
  await page.waitForFunction(() => window.insysApp.app.project.tracks[0].clips.length === 1);
  for (const f of [0, 17, 59, 30]) assert.equal(await number(f), f);
  await state(() => window.insysApp.run('seek', 25));
  await page.waitForSelector('#timelineCanvas[data-frame="25"]');
});

test('Save downloads the project, and opening that file brings the timeline back', async () => {
  await state(() => window.insysApp.run('title', 'title'));
  const download = page.waitForEvent('download');
  await page.click('#mainbar [data-action="save"]');
  const got = await download;
  const file = path.join(tmp, got.suggestedFilename());
  await got.saveAs(file);
  assert.match(got.suggestedFilename(), /\.insysvideo$/);
  assert.ok(fs.statSync(file).size > 500);
  await page.waitForFunction(() => !window.insysApp.app.history.dirty);
  await state(() => window.insysApp.run('new'));
  await page.waitForFunction(() => window.insysApp.app.project.media.length === 0);
  const chooser = page.waitForEvent('filechooser');
  state(() => window.insysApp.run('open')).catch(() => {});
  await (await chooser).setFiles(file);
  await page.waitForFunction(() => window.insysApp.app.project.media.length === 1);
  const clips = await state(() => window.insysApp.app.project.tracks.map((t) => t.clips.map((c) => c.type)));
  assert.deepEqual(clips.filter((c) => c.length), [['video'], ['title'], ['audio']]);
  // a browser never learns where a file lives, so the footage must be pointed at again
  await page.waitForSelector('#notice:not([hidden])');
  assert.match(await page.textContent('#noticeText'), /"clip\.webm" was not found/);
  page.click('#noticeAction').catch(() => {});
  await page.waitForSelector('#dialogs .dlg');
  const again = page.waitForEvent('filechooser');
  await page.click('#dialogs .dlg button:text-is("Locate…")');
  await (await again).setFiles(film);
  await page.waitForSelector('#dialogs .dlg .relink .ok');
  await page.click('#dialogs .dlg button:text-is("Done")');
  assert.equal(await number(40), 40);
  assert.deepEqual(problems, []);
});
