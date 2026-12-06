import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { playwright, startServer, launch, launchBrowser, assertClean, richPdf, makePdf, facts, pdftotext, qpdfCheck, testImage, namedFile, render, near } from './helpers.js';

const pw = playwright();
let browser; let server;
before(async () => { if (!pw) return; server = await startServer(); browser = await launchBrowser(pw); });
after(async () => { await browser?.close(); await server?.close(); });
const it = (name, fn) => test(name, { skip: pw ? false : 'Playwright is not installed' }, fn);

const pageCount = (app) => app.state(() => window.__insys.store.doc.pages.length);

it('fills in form fields, saves the values and undoes them', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'form.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  await page.waitForSelector('.ix-page[data-page="0"] .annotationLayer input[type=text]');
  assert.equal(await app.state(() => window.__insys.store.formsDirty), false, 'showing a form does not count as a change');
  assert.doesNotMatch(await page.title(), /^• /);
  // The selected radio button shows its mark (drawn from the PDF's own appearance).
  assert.equal(await page.locator('.ix-page[data-page="0"] .radioButton canvas[data-canvas-name="checked"]').isVisible(), true);

  const field = page.locator('.ix-page[data-page="0"] .annotationLayer input[type=text]');
  assert.equal(await field.inputValue(), 'val1');
  await field.fill('Hello Form');
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => window.__insys.store.formsDirty === true);
  assert.match(await page.title(), /^• /);
  // Second radio button of the group lives on page 3.
  await app.state(() => window.__insys.app.viewer.scrollToPage(2));
  const radio = page.locator('.ix-page[data-page="2"] .annotationLayer input[type=radio]');
  await radio.waitFor();
  await radio.click();
  assert.equal(await radio.isChecked(), true);

  const saved = await app.saveAs();
  qpdfCheck(saved.bytes);
  const f = facts(saved.bytes);
  const byName = Object.fromEntries(f.fields.map((x) => [x.name, x.value]));
  assert.equal(byName.name1, 'Hello Form');
  assert.equal(byName.choice, '/opt3');
  assert.equal(byName.name2, 'val2', 'untouched fields keep their value');
  assert.match(pdftotext(saved.bytes), /Hello Form/, 'the field appearance shows the new value');
  assert.equal(f.pages, 4);
  assert.equal(f.outline.length > 0, true, 'bookmarks survive a form save');
  assert.doesNotMatch(await page.title(), /^• /);

  // Editing again and undoing restores the saved value.
  await app.state(() => window.__insys.app.viewer.scrollToPage(0));
  const again = page.locator('.ix-page[data-page="0"] .annotationLayer input[type=text]');
  await again.waitFor();
  assert.equal(await again.inputValue(), 'Hello Form');
  await again.fill('Second value');
  await page.keyboard.press('Tab');
  await app.run('edit.undo');
  await app.idle();
  await page.waitForFunction(() => document.querySelector('.ix-page[data-page="0"] .annotationLayer input[type=text]')?.value === 'Hello Form');
  await app.run('edit.redo');
  await app.idle();
  await page.waitForFunction(() => document.querySelector('.ix-page[data-page="0"] .annotationLayer input[type=text]')?.value === 'Second value');
  const saved2 = await app.saveAs();
  assert.equal(Object.fromEntries(facts(saved2.bytes).fields.map((x) => [x.name, x.value])).name1, 'Second value');
  assertClean(app);
  await app.close();
});

it('rotates, duplicates, deletes, reorders and inserts pages and keeps objects on their pages', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'pages.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  await app.run('tool.rect');
  await app.dragPdf(0, [300, 400], [400, 340]);
  await app.run('tool.select');
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);

  // Rotate page 2 via thumbnail selection.
  await page.click('.ix-thumb[data-page="1"]');
  await app.run('page.rotateCw');
  await app.idle();
  const dims = await app.state(() => { const v = window.__insys.app.viewer.views[1]; return [v.width1, v.height1]; });
  assert.deepEqual(dims, [792, 612]);

  // Duplicate pages 1 and 3 together: 1 1' 2 3 3' 4
  await page.click('.ix-thumb[data-page="0"]');
  await page.click('.ix-thumb[data-page="2"]', { modifiers: ['Control'] });
  await app.run('page.duplicate');
  await app.idle();
  assert.equal(await pageCount(app), 6);
  let objs = await app.objects();
  assert.deepEqual(objs.map((l) => l.length), [1, 1, 0, 0, 0, 0]);
  assert.notEqual(objs[0][0].id, objs[1][0].id, 'the copy has its own object');

  // Delete the last page (original page 4).
  await page.click('.ix-thumb[data-page="5"]');
  await app.run('page.deleteNow');
  await app.idle();
  assert.equal(await pageCount(app), 5);

  // Drag the first page behind the last one: 1' 2 3 3' 1
  await page.click('.ix-thumb[data-page="0"]');
  const target = page.locator('.ix-thumb[data-page="4"]');
  const tb = await target.boundingBox();
  await page.locator('.ix-thumb[data-page="0"]').dragTo(target, { targetPosition: { x: tb.width - 4, y: tb.height / 2 } });
  await app.idle();
  objs = await app.objects();
  assert.deepEqual(objs.map((l) => l.length), [1, 0, 0, 0, 1]);

  // Insert a blank page at the beginning through the dialog.
  await app.run('page.insert');
  await app.dialog().getByText('At the beginning').click();
  await app.clickDialog('Insert');
  await app.idle();
  assert.equal(await pageCount(app), 6);
  objs = await app.objects();
  assert.deepEqual(objs.map((l) => l.length), [0, 1, 0, 0, 0, 1]);

  // Insert another PDF after the current (first) page.
  const other = await makePdf({ pages: 2, text: (i) => `OTHER${i + 1}` });
  await app.state(() => window.__insys.app.viewer.scrollToPage(0));
  await page.waitForFunction(() => window.__insys.app.viewer.current === 0);
  await app.run('page.insert');
  await app.dialog().getByText('Pages from PDF files…').click();
  await app.choose(namedFile('other.pdf', other), () => app.clickDialog('Insert'));
  await page.waitForFunction(() => window.__insys.store.doc.pages.length === 8);
  await app.idle();

  // And an image as a page at the end.
  await app.run('page.insert');
  await app.dialog().getByText('Images, one per page…').click();
  await app.dialog().getByText('At the end').click();
  await app.choose(namedFile('pic.png', testImage('png', 300, 150)), () => app.clickDialog('Insert'));
  await page.waitForFunction(() => window.__insys.store.doc.pages.length === 9);
  await app.idle();

  const saved = await app.saveAs();
  qpdfCheck(saved.bytes);
  const f = facts(saved.bytes);
  // blank, OTHER1, OTHER2, 1', 2(rotated), 3, 3', 1, image
  assert.equal(f.pages, 9);
  const text = (i) => pdftotext(saved.bytes, ['-f', String(i + 1), '-l', String(i + 1)]).trim();
  assert.equal(text(0), '');
  assert.match(text(1), /OTHER1/); assert.match(text(2), /OTHER2/);
  assert.match(text(3), /Page 1 SECRET1/); assert.match(text(4), /Page 2/); assert.match(text(5), /Page 3/); assert.match(text(6), /Page 3/); assert.match(text(7), /Page 1 SECRET1/);
  assert.deepEqual(f.rotate, [0, 0, 0, 0, 90, 0, 0, 0, 0]);
  assert.deepEqual(f.boxes[8].slice(2), [225, 112.5], 'image page takes the size of the image (96 pixels per inch)');
  assert.ok(f.annots[3].includes('/Square') && f.annots[7].includes('/Square'), 'both copies of page 1 carry the rectangle');
  assert.ok(!f.annots[4].includes('/Square'));
  // Every link and bookmark still points at a page of this file (or nowhere), never at a deleted one.
  for (const l of f.links.flat()) assert.ok(l === null || Number.isInteger(l), `link target ${l}`);
  const walk = (nodes) => nodes.forEach((n) => { assert.ok(n.page === null || Number.isInteger(n.page), `bookmark ${n.title} -> ${n.page}`); walk(n.children); });
  walk(f.outline);

  // Undo all the way back: the document is the original again.
  for (let i = 0; i < 20 && await app.state(() => window.__insys.store.hIndex > 0); i++) { await app.run('edit.undo'); await app.idle(); }
  assert.equal(await pageCount(app), 4);
  assert.deepEqual((await app.objects()).map((l) => l.length), [0, 0, 0, 0]);
  assertClean(app);
  await app.close();
});

it('crops, extracts and splits', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'ops.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  // Crop the current page by 1 inch on the left and top.
  await app.run('page.crop');
  const dlg = app.dialog();
  await dlg.locator('select').selectOption('in');
  await dlg.getByLabel('Top').fill('1');
  await dlg.getByLabel('Left').fill('1');
  await app.clickDialog('Crop');
  await app.idle();
  assert.deepEqual(await app.state(() => { const v = window.__insys.app.viewer.views[0]; return [v.width1, v.height1]; }), [540, 720]);
  // A rectangle drawn on the cropped page lands where it was drawn.
  await app.run('tool.rect');
  await app.dragPdf(0, [100, 100], [200, 200]);
  await app.run('tool.select');
  const o = (await app.objects(0))[0];
  assert.ok(near([o.x1, o.y1, o.x2, o.y2], [100, 100, 200, 200], 1.5), JSON.stringify(o));

  // Extract pages 1 and 3 (with the rectangle).
  await app.run('page.extract');
  await app.dialog().getByLabel('Page range').fill('1, 3');
  const ext = await app.download(() => app.clickDialog('Extract…'));
  assert.equal(ext.name, 'ops - 2 pages.pdf');
  qpdfCheck(ext.bytes);
  const ef = facts(ext.bytes);
  assert.equal(ef.pages, 2);
  assert.deepEqual(ef.boxes[0], [72, 0, 612, 720]);
  assert.ok(ef.annots[0].includes('/Square'));
  assert.match(pdftotext(ext.bytes), /Page 3/);
  assert.doesNotMatch(pdftotext(ext.bytes), /Page 2|Page 4/);

  // Split into single pages: delivered as one zip in the browser.
  await app.run('page.split');
  await app.dialog().getByText('One file per page').click();
  const zip = await app.download(() => app.clickDialog('Split…'));
  assert.equal(zip.name, 'ops - split.zip');
  const dir = fs.mkdtempSync(`${zip.path}-x`);
  const { run } = await import('./helpers.js');
  run('python3', ['-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; z.extractall(sys.argv[2])', zip.path, dir]);
  const names = fs.readdirSync(dir).sort();
  assert.deepEqual(names, ['ops - part 1.pdf', 'ops - part 2.pdf', 'ops - part 3.pdf', 'ops - part 4.pdf']);
  names.forEach((n, i) => {
    const b = new Uint8Array(fs.readFileSync(`${dir}/${n}`));
    qpdfCheck(b);
    assert.equal(facts(b).pages, 1);
    assert.match(pdftotext(b), new RegExp(`Page ${i + 1}`));
  });
  // Neither operation changed the open document beyond the crop and rectangle.
  assert.equal(await pageCount(app), 4);

  // Remove the cropping again.
  await app.run('page.crop');
  await app.clickDialog('Remove cropping');
  await app.idle();
  assert.deepEqual(await app.state(() => { const v = window.__insys.app.viewer.views[0]; return [v.width1, v.height1]; }), [612, 792]);
  const o2 = (await app.objects(0))[0];
  assert.deepEqual([o2.x1, o2.y1], [o.x1, o.y1], 'objects stay at the same place on the paper');
  const saved = await app.saveAs();
  const r = render(saved.bytes, 0, 72);
  // Rectangle outline (red by default) at user-space x=100..200, y=100..200 → top-left origin y = 792 - y.
  assert.ok(near(r.px(100, 792 - 150), [229, 30, 30], 90), `left edge colour ${r.px(100, 792 - 150)}`);
  assertClean(app);
  await app.close();
});
