// Regression tests for defects found in review: each one first reproduces the
// situation that went wrong and then checks the outcome with independent tools.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { playwright, startServer, launch, launchBrowser, assertClean, richPdf, makePdf, facts, pdftotext, qpdfCheck, namedFile, py, tmpFile } from './helpers.js';
import { createDigitalId, signPdf } from '../../src/pdf/sign.js';

const pw = playwright();
let browser; let server;
before(async () => { if (!pw) return; server = await startServer(); browser = await launchBrowser(pw); });
after(async () => { await browser?.close(); await server?.close(); });
const it = (name, fn) => test(name, { skip: pw ? false : 'Playwright is not installed' }, fn);

const subtypes = (bytes, password = '') => JSON.parse(py(`
import sys, json, pikepdf
pdf = pikepdf.open(sys.argv[1], password=sys.argv[2])
print(json.dumps([[str(a.Subtype) for a in p.get('/Annots', []) if str(a.Subtype) not in ('/Widget', '/Link')] for p in pdf.pages]))
`, [tmpFile('st.pdf', bytes), password]));
const dirtyTitle = (page) => page.title().then((t) => t.startsWith('• '));

async function drawShape(app, tool, a, b, count) {
  await app.run(`tool.${tool}`);
  await app.dragPdf(0, a, b);
  await app.page.waitForFunction((n) => window.__insys.store.doc.pages[0].length === n, count);
  await app.run('tool.select');
}

it('an edit made after undoing past the last save is unsaved work', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'state.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  await drawShape(app, 'rect', [300, 400], [400, 340], 1);
  await app.saveAs();
  assert.equal(await dirtyTitle(page), false);
  await app.run('edit.undo');
  await app.idle();
  assert.equal(await dirtyTitle(page), true, 'undoing a saved edit differs from the file');
  await drawShape(app, 'ellipse', [300, 300], [400, 240], 1);
  // The new edit sits at the same position in the history as the saved one did.
  assert.equal(await dirtyTitle(page), true, 'the new edit is not on disk');
  assert.equal(await app.state(() => window.__insys.store.savedIndex), -1);
  const saved = await app.saveAs();
  assert.deepEqual(subtypes(saved.bytes)[0], ['/Circle'], 'Save As writes the current state, not the earlier one');
  assert.equal(await dirtyTitle(page), false);
  // Redo back to the saved state is clean again; undo away from it is not.
  await app.run('edit.undo'); await app.idle();
  assert.equal(await dirtyTitle(page), true);
  await app.run('edit.redo'); await app.idle();
  assert.equal(await dirtyTitle(page), false);
  assertClean(app);
  await app.close();
});

it('redaction marks are kept in the saved file and every output asks about them', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'marks.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  await app.run('tool.redact');
  await app.dragPdf(0, [60, 725], [330, 690]);
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  await app.run('tool.select');
  const saved = await app.download(async () => {
    await app.run('file.saveAs');
    assert.match(await app.dialog().innerText(), /marks are saved with the document/);
    await app.clickDialog('Save with marks only');
  });
  await app.idle();
  assert.equal(qpdfCheck(saved.bytes), '');
  assert.deepEqual(subtypes(saved.bytes), [['/Redact'], [], [], []]);
  assert.match(pdftotext(saved.bytes), /SECRET1/, 'a mark alone removes nothing');
  assert.equal(await dirtyTitle(page), false);

  // Extracting, exporting and printing warn that the content is still there.
  await app.run('page.extract');
  assert.equal(await app.dialog().getByLabel('Current page (1)').isChecked(), true, 'the default choice stands when the dialog opens');
  const extracted = await app.download(async () => {
    await app.clickDialog('Extract…');
    await page.waitForSelector('.ix-dialog[aria-label="Redaction marks have not been applied"]');
    assert.match(await app.dialog().innerText(), /still be in the extracted pages/);
    await app.clickDialog('Continue without redacting');
  });
  assert.match(pdftotext(extracted.bytes), /SECRET1/);
  assert.equal(subtypes(extracted.bytes)[0][0], '/Redact', 'the mark travels with the extracted page');
  await app.idle();
  await app.run('file.print');
  await page.waitForSelector('.ix-dialog[aria-label="Redaction marks have not been applied"]');
  assert.match(await app.dialog().innerText(), /readable in the printout/);
  await app.clickDialog('Cancel');
  await app.run('file.exportText');
  await page.waitForSelector('.ix-dialog[aria-label="Redaction marks have not been applied"]');
  await app.clickDialog('Cancel');
  await app.close();

  // Reopening the saved file brings the mark back, ready to be applied.
  const again = await launch(browser, server.url);
  await again.openFile({ name: 'marks-saved.pdf', bytes: saved.bytes });
  const objs = await again.objects(0);
  assert.deepEqual(objs.map((o) => o.type), ['redact']);
  assert.equal(await again.state(() => window.__insys.app.commandEnabled('tool.applyRedactions')), true);
  // Flattening comments leaves a redaction mark what it is.
  await again.run('view.fitPage');
  await drawShape(again, 'rect', [300, 400], [400, 340], 2);
  await again.run('tool.flatten');
  await again.clickDialog('Flatten');
  await again.idle();
  assert.deepEqual((await again.objects(0)).map((o) => o.type), ['redact']);
  // Applying on save removes the content for good.
  const done = await again.download(async () => {
    await again.run('file.saveAs');
    await again.clickDialog('Apply and save');
  });
  await again.idle();
  assert.doesNotMatch(facts(done.bytes, { dump: true }).raw, /SECRET1/);
  assert.deepEqual(subtypes(done.bytes)[0], []);
  assertClean(again);
  await again.close();
});

it('restyling a text box while editing is kept, and text being typed counts as unsaved', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'typing.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  await app.run('tool.text');
  const at = await app.toClient(0, 100, 300);
  await page.mouse.click(at[0], at[1]);
  assert.equal(await dirtyTitle(page), false, 'an empty text box is nothing to save');
  await page.keyboard.type('Draft');
  assert.equal(await dirtyTitle(page), true, 'typed text is unsaved before it is committed');
  await page.keyboard.press('Escape');
  assert.equal(await dirtyTitle(page), false, 'cancelling the text box discards it');
  assert.equal((await app.objects(0)).length, 0);

  await app.run('tool.text');
  await page.mouse.click(at[0], at[1]);
  await page.keyboard.type('Keep');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  await app.saveAs();
  assert.equal(await dirtyTitle(page), false);
  const o = (await app.objects(0))[0];
  const c = await app.toClient(0, o.x + 8, o.y - 6);
  await page.mouse.dblclick(c[0], c[1]);
  await page.waitForSelector('textarea.ix-text-editor');
  await page.locator('.ix-propbar [aria-label="Font size"]').fill('30');
  await page.locator('.ix-propbar [aria-label="Font size"]').press('Enter');
  assert.equal(await dirtyTitle(page), true, 'a style change in the open editor is unsaved work');
  // Leave the editor without touching the text.
  const away = await app.toClient(0, 400, 150);
  await page.mouse.click(away[0], away[1]);
  await page.waitForFunction(() => !document.querySelector('textarea.ix-text-editor'));
  const after_ = (await app.objects(0))[0];
  assert.equal(after_.size, 30, 'the new size is kept');
  assert.equal(after_.text, 'Keep');
  assert.equal(await dirtyTitle(page), true);
  const saved = await app.saveAs();
  assert.match(pdftotext(saved.bytes, ['-f', '1', '-l', '1']), /Keep/);
  assertClean(app);
  await app.close();
});

it('page commands follow the page on screen unless pages are visibly selected', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'sel.pdf', bytes: await makePdf({ pages: 6 }) });
  const target = () => app.state(() => window.__insys.app.targetPages());
  const show = async (i) => { await app.state((n) => window.__insys.app.viewer.scrollToPage(n), i); await page.waitForFunction((n) => window.__insys.app.viewer.current === n, i); };
  await page.click('.ix-thumb[data-page="2"]');
  await page.waitForFunction(() => window.__insys.app.viewer.current === 2);
  assert.deepEqual(await target(), [2]);
  await page.waitForTimeout(700);
  await show(4);
  assert.deepEqual(await target(), [4], 'a clicked thumbnail no longer counts once another page is on screen');
  assert.equal(await page.locator('.ix-thumb.ix-selected').count(), 0);
  // An explicit multi-selection stays until it is changed.
  await page.click('.ix-thumb[data-page="0"]');
  await page.click('.ix-thumb[data-page="1"]', { modifiers: ['Control'] });
  await page.waitForTimeout(700);
  await show(5);
  assert.deepEqual(await target(), [0, 1]);
  // ...but only while the Pages panel shows it.
  await app.run('view.bookmarks');
  assert.deepEqual(await target(), [5]);
  await app.run('view.pages');
  assert.deepEqual(await target(), [0, 1]);
  // A new document starts without a selection.
  await app.openFile({ name: 'sel2.pdf', bytes: await makePdf({ pages: 3 }) });
  assert.deepEqual(await target(), [0]);
  assert.equal(await page.locator('.ix-thumb.ix-selected').count(), 0);
  assertClean(app);
  await app.close();
});

it('inserts blank pages in named sizes and in the size of the chosen page', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  // Page 1 portrait letter, page 2 a small landscape page.
  const src = tmpFile('mixed.pdf');
  py(`
import sys, pikepdf
pdf = pikepdf.new(); pdf.add_blank_page(page_size=(612, 792)); pdf.add_blank_page(page_size=(400, 300)); pdf.save(sys.argv[1])
`, [src]);
  await app.openFile(src);
  const boxes = (bytes) => JSON.parse(py(`
import sys, json, pikepdf
print(json.dumps([[round(float(x), 1) for x in p.MediaBox] for p in pikepdf.open(sys.argv[1]).pages]))
`, [tmpFile('b.pdf', bytes)]));
  for (const [label, where] of [['A4', 'After page 1'], ['US Legal', 'At the end']]) {
    await app.run('page.insert');
    await app.dialog().locator('select').first().selectOption({ label });
    await app.dialog().getByText(where).click();
    await app.clickDialog('Insert');
    await app.idle();
  }
  assert.equal(await app.state(() => window.__insys.store.doc.pages.length), 4);
  // "Same as page 2", placed at the very beginning: takes the size of page 2, not of a neighbour.
  await app.state(() => window.__insys.app.viewer.scrollToPage(2));
  await page.waitForFunction(() => window.__insys.app.viewer.current === 2);
  await app.run('page.insert');
  assert.match(await app.dialog().innerText(), /After page 3/);
  await app.dialog().getByText('At the beginning').click();
  await app.clickDialog('Insert');
  await app.idle();
  const saved = await app.saveAs();
  assert.equal(qpdfCheck(saved.bytes), '');
  assert.deepEqual(boxes(saved.bytes), [[0, 0, 400, 300], [0, 0, 612, 792], [0, 0, 595.3, 841.9], [0, 0, 400, 300], [0, 0, 612, 1008]]);
  assertClean(app);
  await app.close();
});

it('showing form fields is not a change, on any page', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'radios.pdf', bytes: richPdf() });
  for (const i of [2, 0, 2, 0]) {
    await app.state((n) => window.__insys.app.viewer.scrollToPage(n), i);
    await page.waitForSelector(`.ix-page[data-page="${i}"] .annotationLayer input[type=radio]`);
    await page.waitForTimeout(150);
  }
  assert.equal(await app.state(() => window.__insys.store.formsDirty), false);
  assert.equal(await dirtyTitle(page), false);
  // A real click still is one.
  await page.locator('.ix-page[data-page="0"] .annotationLayer input[type=text]').fill('typed');
  await page.waitForFunction(() => window.__insys.store.formsDirty === true);
  assertClean(app);
  await app.close();
});

it('says so when a signed file was extended after signing', async () => {
  const id = await createDigitalId({ commonName: 'Review Signer', password: 'pw', bits: 2048 });
  const signed = await signPdf(await makePdf(), { p12Bytes: id.p12Bytes, password: 'pw' });
  const app = await launch(browser, server.url);
  await app.openFile({ name: 'signed.pdf', bytes: signed });
  await app.page.waitForSelector('.ix-banner');
  assert.match(await app.page.locator('.ix-banner').last().innerText(), /unchanged since signing/);
  const extended = new Uint8Array(signed.length + 20);
  extended.set(signed); extended.set(new TextEncoder().encode('\n% added afterwards\n'), signed.length);
  await app.openFile({ name: 'extended.pdf', bytes: extended });
  await app.page.waitForFunction(() => /after signing/.test(document.querySelector('.ix-banner:last-of-type')?.textContent || ''));
  assert.doesNotMatch(await app.page.locator('.ix-banner').last().innerText(), /unchanged since signing/);
  await app.close();
});

it('keeps both passwords of a document that was opened with its permissions password', async () => {
  const src = tmpFile('two-src.pdf', await makePdf());
  const make = (R) => {
    const out = tmpFile(`two-${R}.pdf`);
    py(`
import sys, pikepdf
pikepdf.open(sys.argv[1]).save(sys.argv[2], encryption=pikepdf.Encryption(user='open-pw', owner='perm-pw', R=int(sys.argv[3]), allow=pikepdf.Permissions(extract=False)))
`, [src, out, String(R)]);
    return out;
  };
  const opens = (bytes, password) => { try { subtypes(bytes, password); return true; } catch { return false; } };

  // Older encryption: the open password can be read back, so it is kept.
  let app = await launch(browser, server.url);
  await app.openFile(make(4), { password: 'perm-pw' });
  assert.match(await app.page.locator('.ix-banner').first().innerText(), /same passwords/);
  let saved = await app.saveAs();
  assert.equal(opens(saved.bytes, 'open-pw'), true, 'people who know the open password can still open the copy');
  assert.equal(opens(saved.bytes, 'perm-pw'), true);
  assert.equal(opens(saved.bytes, ''), false);
  assert.match(py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1], password='open-pw'); print(pdf.allow.extract, pdf.user_password_matched, pdf.owner_password_matched)
`, [tmpFile('p.pdf', saved.bytes)]), /False True False/, 'the open password does not lift the restrictions');
  await app.close();

  // Opened with the open password: the unknown permissions password is not replaced by the open one.
  app = await launch(browser, server.url);
  await app.openFile(make(6), { password: 'open-pw' });
  saved = await app.saveAs();
  assert.match(py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1], password='open-pw'); print(pdf.allow.extract, pdf.user_password_matched, pdf.owner_password_matched)
`, [tmpFile('p.pdf', saved.bytes)]), /False True False/);
  await app.close();

  // AES-256 opened with the permissions password: the open password is unknowable; the app says what happens.
  app = await launch(browser, server.url);
  await app.openFile(make(6), { password: 'perm-pw' });
  assert.match(await app.page.locator('.ix-banner').first().innerText(), /permissions password.*will open with the password you entered/s);
  await app.close();
});

it('a page of the previous document that never finishes drawing cannot hold up the next document', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'slow.pdf', bytes: await makePdf({ pages: 6 }) });
  // Page 6 gets a text layer that never completes, as if its worker went away mid-request.
  await app.state(() => {
    const view = window.__insys.app.viewer.views[5];
    view.page.getTextContent = () => new Promise(() => {});
    window.__insys.app.viewer.scrollToPage(5);
  });
  await page.waitForFunction(() => { const v = window.__insys.app.viewer; return v.pumping && v.views[5].state === 'rendered' && !v.views[5].layersDone; });
  await app.choose(namedFile('next.pdf', await makePdf({ pages: 3, text: (i) => `NEXT${i + 1}` })), () => app.run('file.open'));
  await page.waitForFunction(() => window.__insys.store.doc?.name === 'next.pdf');
  await page.waitForSelector('.ix-page[data-page="0"].ix-rendered', { timeout: 10000 });
  await page.waitForFunction(() => /NEXT1/.test(document.querySelector('.ix-page[data-page="0"] .textLayer')?.textContent || ''));
  // The thumbnails of the new document are drawn as well.
  await page.waitForSelector('.ix-thumb[data-page="0"] canvas', { timeout: 10000 });
  await app.close();
});
