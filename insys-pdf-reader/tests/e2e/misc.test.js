import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { playwright, startServer, launch, launchBrowser, assertClean, richPdf, makePdf, facts, pdftotext, qpdfCheck, namedFile, near } from './helpers.js';

const pw = playwright();
let browser; let server;
before(async () => { if (!pw) return; server = await startServer(); browser = await launchBrowser(pw); });
after(async () => { await browser?.close(); await server?.close(); });
const it = (name, fn) => test(name, { skip: pw ? false : 'Playwright is not installed' }, fn);
const selected = (app) => app.state(() => { const s = window.__insys.store.selection; return s ? window.__insys.store.doc.pages[s.page].find((o) => o.id === s.id) : null; });

it('edits text boxes again, restyles them and keeps typing separate from shortcuts', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'text.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  await app.run('tool.text');
  const at = await app.toClient(0, 100, 300);
  await page.mouse.click(at[0], at[1]);
  // Letters that are tool shortcuts, Delete and Backspace are plain typing here.
  await page.keyboard.type('hvx tools');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  assert.equal(await app.state(() => window.__insys.store.tool), 'select');
  let o = await selected(app);
  assert.equal(o.text, 'hvx tool');
  // Double-click to edit again; restyle from the properties bar while editing.
  const c = await app.toClient(0, o.x + 10, o.y - 6);
  await page.mouse.dblclick(c[0], c[1]);
  await page.waitForSelector('textarea.ix-text-editor');
  await page.keyboard.press('End');
  await page.keyboard.type(' again');
  await page.locator('.ix-propbar [aria-label="Font size"]').fill('24');
  await page.locator('.ix-propbar [aria-label="Font size"]').press('Enter');
  await page.locator('.ix-propbar [aria-label="Font"]').selectOption('Times');
  await page.locator('.ix-propbar').getByTitle('Bold').click();
  assert.equal(await page.locator('textarea.ix-text-editor').count(), 1, 'changing the style keeps the editor open');
  await page.locator('textarea.ix-text-editor').press('Control+Enter');
  o = await selected(app);
  assert.deepEqual([o.text, o.size, o.font, o.bold], ['hvx tool again', 24, 'Times', true]);
  // Escape while editing discards the change; emptying the text removes the box (undoable).
  await page.mouse.dblclick(c[0], c[1]);
  await page.waitForSelector('textarea.ix-text-editor');
  await page.keyboard.type('XXXX');
  await page.keyboard.press('Escape');
  assert.equal((await app.objects(0))[0].text, 'hvx tool again');
  // Saving with the keyboard while still typing keeps what was typed.
  await page.mouse.dblclick(c[0], c[1]);
  await page.waitForSelector('textarea.ix-text-editor');
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  const viaKeyboard = await app.download(() => page.keyboard.press('Control+s'));
  assert.match(pdftotext(viaKeyboard.bytes, ['-f', '1', '-l', '1']), /hvx tool again!/);
  await app.run('edit.undo');
  assert.equal((await app.objects(0))[0].text, 'hvx tool again');
  const saved = await app.saveAs();
  assert.equal(qpdfCheck(saved.bytes), '');
  assert.match(pdftotext(saved.bytes, ['-f', '1', '-l', '1']), /hvx tool again/);
  const fonts = (await import('./helpers.js')).run('pdffonts', [namedFile('f.pdf', saved.bytes)]);
  assert.match(fonts, /Times-Bold/);

  // Typing in a form field: shortcuts stay out of the way, the selected object is not deleted.
  await page.mouse.click(c[0], c[1]);
  assert.ok(await selected(app));
  const field = page.locator('.ix-page[data-page="0"] .annotationLayer input[type=text]');
  await field.click();
  await page.keyboard.press('End');
  await page.keyboard.type('hrx');
  await page.keyboard.press('Backspace');
  assert.equal(await field.inputValue(), 'val1hr');
  assert.equal(await app.state(() => window.__insys.store.tool), 'select');
  assert.equal((await app.objects(0)).length, 1);
  assertClean(app);
  await app.close();
});

it('marks up selected text from the floating toolbar and edits a note', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'sel.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  const span = page.locator('.ix-page[data-page="0"] .textLayer span:not(.markedContent)', { hasText: 'SECRET1' }).first();
  const sb = await span.boundingBox();
  await app.drag([sb.x + 2, sb.y + sb.height / 2], [sb.x + sb.width - 2, sb.y + sb.height / 2]);
  await page.waitForSelector('.ix-seltools');
  assert.match(await page.evaluate(() => String(window.getSelection())), /Page 1 SECRET1 text/);
  await page.locator('.ix-seltools').getByTitle('Underline').click();
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  const u = (await app.objects(0))[0];
  assert.equal(u.type, 'underline');
  assert.ok(u.quads[0][0] < 80 && u.quads[0][2] > 200, JSON.stringify(u.quads));
  assert.equal(await page.locator('.ix-seltools').count(), 0);
  // Note with a comment; reopen it from the comments panel and change the text; then delete it with the keyboard.
  await app.run('tool.note');
  const p = await app.toClient(0, 450, 600);
  await page.mouse.click(p[0], p[1]);
  await page.fill('.ix-popup textarea', 'First version');
  await page.click('.ix-popup .ix-primary');
  await app.run('view.comments');
  const row = page.locator('.ix-comment', { hasText: 'First version' });
  await row.waitFor();
  await row.dblclick();
  await page.fill('.ix-popup textarea', 'Second version');
  await page.click('.ix-popup .ix-primary');
  await page.locator('.ix-comment', { hasText: 'Second version' }).waitFor();
  const saved = await app.saveAs();
  const f = facts(saved.bytes, { dump: true });
  assert.deepEqual(f.annots[0].filter((x) => x === '/Underline' || x === '/Text').sort(), ['/Text', '/Underline']);
  assert.match(f.raw, /Second version/); assert.doesNotMatch(f.raw, /First version/);
  // Reopen: both come back as editable objects, exactly once.
  await app.openFile({ name: 'sel2.pdf', bytes: saved.bytes });
  const back = await app.objects(0);
  assert.deepEqual(back.map((x) => x.type).sort(), ['note', 'underline']);
  assert.equal(back.find((x) => x.type === 'note').comment, 'Second version');
  const again = await app.saveAs();
  assert.equal(facts(again.bytes).annots[0].filter((x) => x === '/Underline' || x === '/Text').length, 2, 'saving twice does not duplicate comments');
  assertClean(app);
  await app.close();
});

it('menus, large documents and dropped files', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  // Without a document the document commands are disabled.
  await page.locator('.ix-menu-btn', { hasText: 'Tools' }).click();
  assert.equal(await page.locator('.ix-menu-item', { hasText: 'Compress…' }).isDisabled(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.ix-menu').count(), 0);
  // 300 pages: opens quickly, jumps anywhere, and only keeps canvases near the view.
  const big = await makePdf({ pages: 300, text: (i) => `BIG${i + 1}` });
  const t0 = Date.now();
  await app.openFile({ name: 'big.pdf', bytes: big });
  assert.ok(Date.now() - t0 < 15000, `opened in ${Date.now() - t0} ms`);
  await page.fill('.ix-page-input', '250');
  await page.press('.ix-page-input', 'Enter');
  await page.waitForFunction(() => window.__insys.app.viewer.current === 249);
  await page.waitForSelector('.ix-page[data-page="249"].ix-rendered');
  assert.match(await page.locator('.ix-page[data-page="249"] .textLayer').innerText(), /BIG250/);
  assert.ok(await page.locator('.ix-viewer canvas.ix-canvas').count() < 20, 'far-away pages are not kept as canvases');
  // Menu command through the keyboard: Page ▸ Rotate clockwise on the current page.
  await page.locator('.ix-menu-btn', { hasText: 'Page' }).click();
  await page.locator('.ix-menu-item', { hasText: 'Rotate clockwise' }).first().click();
  await app.idle();
  assert.deepEqual(await app.state(() => { const v = window.__insys.app.viewer.views[249]; return [v.width1, v.height1]; }), [792, 612]);
  assert.equal(await app.state(() => window.__insys.app.viewer.current), 249, 'the view stays on the page that was changed');
  // Zooming with Ctrl+wheel keeps the same page in view.
  const box = await page.locator('.ix-viewer').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const before_ = await app.state(() => window.__insys.app.viewer.scale);
  await page.keyboard.down('Control'); await page.mouse.wheel(0, -300); await page.keyboard.up('Control');
  await page.waitForFunction((s) => window.__insys.app.viewer.scale > s, before_);
  assert.equal(await app.state(() => window.__insys.app.viewer.current), 249);
  // Dropping a PDF onto the window opens it (after the unsaved-changes question).
  const other = fs.readFileSync(namedFile('dropped.pdf', richPdf())).toString('base64');
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'dropped.pdf', { type: 'application/pdf' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, other);
  await page.waitForSelector('.ix-dialog[aria-label="Unsaved changes"]');
  await app.clickDialog("Don't save");
  await page.waitForFunction(() => window.__insys.store.doc?.name === 'dropped.pdf');
  await app.idle();
  assert.equal(await app.state(() => window.__insys.store.doc.pages.length), 4);
  assertClean(app);
  await app.close();
  void near;
});
