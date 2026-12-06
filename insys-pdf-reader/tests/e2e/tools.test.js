import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { playwright, startServer, launch, launchBrowser, assertClean, richPdf, makePdf, facts, pdftotext, pdfinfo, qpdfCheck, testImage, namedFile, render, near, run, tmpFile, py } from './helpers.js';

const pw = playwright();
let browser; let server;
before(async () => { if (!pw) return; server = await startServer(); browser = await launchBrowser(pw); });
after(async () => { await browser?.close(); await server?.close(); });
const it = (name, fn) => test(name, { skip: pw ? false : 'Playwright is not installed' }, fn);
const selected = (app) => app.state(() => { const s = window.__insys.store.selection; return s ? window.__insys.store.doc.pages[s.page].find((o) => o.id === s.id) : null; });
const unzip = (zipPath) => {
  const dir = fs.mkdtempSync(`${zipPath}-x`);
  run('python3', ['-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; z.extractall(sys.argv[2])', zipPath, dir]);
  return { dir, names: fs.readdirSync(dir).sort() };
};

it('places images, signatures and stamps; moves, resizes, copies and deletes them', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'img.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  await app.choose(namedFile('pic.png', testImage('png', 200, 100)), () => app.run('tool.image'));
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  let o = await selected(app);
  assert.equal(o.type, 'image');
  assert.deepEqual([o.w, o.h], [150, 75]);
  const scale = await app.state(() => window.__insys.app.viewer.scale);

  // Move by dragging the middle of the image.
  const centre = await app.toClient(0, o.x + o.w / 2, o.y - o.h / 2);
  await app.drag(centre, [centre[0] + 60, centre[1] + 40]);
  let m = await selected(app);
  assert.ok(near([m.x - o.x, m.y - o.y], [60 / scale, -40 / scale], 1), `moved by ${m.x - o.x}, ${m.y - o.y}`);
  assert.deepEqual([m.w, m.h], [o.w, o.h]);

  // Resize with the bottom-right handle; images keep their proportions.
  const handle = await page.locator('.ix-handle[data-handle="se"]').boundingBox();
  await app.drag([handle.x + handle.width / 2, handle.y + handle.height / 2], [handle.x + 80, handle.y + 80]);
  const r = await selected(app);
  assert.ok(r.w > m.w + 30, `wider: ${r.w}`);
  assert.ok(Math.abs(r.w / r.h - 2) < 0.02, `aspect kept: ${r.w / r.h}`);
  assert.ok(near([r.x, r.y], [m.x, m.y], 0.5), 'the opposite corner stays put');

  // Arrow keys nudge, copy and paste make a second image, Delete removes the selected one.
  await page.keyboard.press('ArrowRight');
  assert.ok(Math.abs((await selected(app)).x - r.x - 1) < 1e-6);
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 2);
  await page.keyboard.press('Delete');
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  await app.run('edit.undo');
  assert.equal((await app.objects(0)).length, 2);
  await app.run('edit.redo');
  assert.equal((await app.objects(0)).length, 1);

  // Typed signature, remembered for next time.
  await app.run('sign.signature');
  let dlg = app.dialog();
  await dlg.getByRole('tab', { name: 'Type' }).click();
  await dlg.getByPlaceholder('Type your name').fill('Ada Lovelace');
  await app.clickDialog('Place signature');
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 2);
  const sig = await selected(app);
  assert.equal(sig.role, 'signature');
  assert.ok(sig.w <= 200.01);
  assert.equal(await app.state(() => window.__insys.store.signatures.length), 1);
  // Drawn signature through the pad, placed on page 2; the saved one is offered.
  await app.state(() => window.__insys.app.viewer.scrollToPage(1));
  await page.waitForFunction(() => window.__insys.app.viewer.current === 1);
  await app.run('sign.signature');
  dlg = app.dialog();
  assert.equal(await dlg.locator('.ix-sig-card').count(), 1);
  const pad = await dlg.locator('.ix-sigpad').boundingBox();
  await page.mouse.move(pad.x + 40, pad.y + 60); await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(pad.x + 40 + i * 12, pad.y + 60 + Math.sin(i / 2) * 30);
  await page.mouse.up();
  await dlg.getByText('Save this signature on this computer for next time').click(); // do not keep this one
  await app.clickDialog('Place signature');
  await page.waitForFunction(() => window.__insys.store.doc.pages[1].length === 1);
  assert.equal(await app.state(() => window.__insys.store.signatures.length), 1);

  // Stamp.
  await app.run('tool.stamp');
  await app.dialog().getByTitle('APPROVED').click();
  await page.waitForFunction(() => window.__insys.store.doc.pages[1].length === 2);
  assert.equal((await selected(app)).role, 'stamp');

  const saved = await app.saveAs();
  assert.equal(qpdfCheck(saved.bytes), '');
  const list = run('pdfimages', ['-list', tmpFile('i.pdf', saved.bytes)]).trim().split('\n').slice(2);
  assert.ok(list.filter((l) => /^\s*1\s/.test(l)).length >= 2, 'page 1 holds the picture and the signature');
  assert.ok(list.filter((l) => /^\s*2\s/.test(l)).length >= 2, 'page 2 holds the drawn signature and the stamp');
  // The picture is where the editor showed it: red background of the test image in the middle of its box.
  const img = (await app.objects(0)).find((x) => !x.role);
  const px = render(saved.bytes, 0, 72);
  let red = 0; let total = 0;
  for (let x = img.x + 4; x < img.x + img.w - 4; x += 3) for (let y = 792 - img.y + 4; y < 792 - img.y + img.h - 4; y += 3) { total++; const c = px.px(x, y); if (c[0] > 150 && c[1] < 90 && c[2] < 90) red++; }
  assert.ok(red > total * 0.5, `picture pixels: ${red} of ${total} red`);
  assert.ok(near(px.px(img.x - 6, 792 - img.y + img.h / 2), [255, 255, 255], 10), 'nothing is drawn outside its box');
  // Reopening shows them as part of the page (not editable objects any more) without duplicating them.
  await app.openFile({ name: 'img2.pdf', bytes: saved.bytes });
  assert.deepEqual((await app.objects()).map((l) => l.length), [0, 0, 0, 0]);
  assertClean(app);
  await app.close();
});

it('adds watermark, header and footer, edits properties, flattens and removes hidden data', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'report.pdf', bytes: richPdf() });
  await app.run('tool.watermark');
  let dlg = app.dialog();
  await dlg.getByLabel('Text', { exact: true }).fill('TOP SECRET');
  await dlg.getByLabel('Angle (degrees)').fill('0');
  await dlg.getByLabel('Page range').fill('2-3');
  await app.clickDialog('Add watermark');
  await app.idle();
  await app.run('tool.headerFooter');
  dlg = app.dialog();
  await dlg.getByPlaceholder('Left').first().fill('{file} · {bates}');
  await dlg.getByLabel('Prefix').fill('INS-');
  await app.clickDialog('Add');
  await app.idle();
  await app.run('file.properties');
  dlg = app.dialog();
  assert.match(await dlg.innerText(), /Pages\s*4/);
  await dlg.getByLabel('Title').fill('Quarterly Report ü');
  await dlg.getByLabel('Author').fill('Ada');
  await app.clickDialog('Save properties');
  await app.idle();
  let saved = await app.saveAs();
  assert.equal(qpdfCheck(saved.bytes), '');
  const t = (i) => pdftotext(saved.bytes, ['-f', String(i), '-l', String(i)]);
  assert.doesNotMatch(t(1), /TOP SECRET/);
  assert.match(t(2), /TOP SECRET/); assert.match(t(3), /TOP SECRET/);
  assert.match(t(1), /report · INS-000001/); assert.match(t(4), /report · INS-000004/);
  assert.match(t(1), /Page 1 of 4/); assert.match(t(4), /Page 4 of 4/);
  const info = pdfinfo(saved.bytes);
  assert.match(info, /Title:\s+Quarterly Report ü/); assert.match(info, /Author:\s+Ada/);
  assert.match(await page.title(), /report\.pdf/);

  // Flatten: fields and our comment become page content.
  await app.run('view.fitPage');
  await app.run('tool.rect');
  await app.dragPdf(0, [300, 400], [400, 340]);
  await app.run('tool.flatten');
  await app.clickDialog('Flatten');
  await app.idle();
  assert.deepEqual((await app.objects()).map((l) => l.length), [0, 0, 0, 0]);
  assert.equal(await page.locator('.ix-page[data-page="0"] .annotationLayer input').count(), 0);
  await app.run('tool.hidden');
  await app.clickDialog('Remove');
  await app.idle();
  saved = await app.saveAs();
  const f = facts(saved.bytes);
  assert.equal(f.fields.length, 0);
  assert.ok(!f.annots.flat().includes('/Widget') && !f.annots.flat().includes('/Square'));
  assert.match(pdftotext(saved.bytes, ['-f', '1', '-l', '1']), /val1/, 'the field value is now page text');
  assert.equal(f.title, '', 'hidden-data removal clears the title');
  assert.ok(f.links.flat().length > 0, 'links survive flattening');
  const r = render(saved.bytes, 0, 72);
  assert.ok(near(r.px(300, 792 - 370), [224, 32, 32], 60), `flattened rectangle edge ${r.px(300, 792 - 370)}`);
  assertClean(app);
  await app.close();
});

it('finds text across pages', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'find.pdf', bytes: richPdf() });
  await page.keyboard.press('Control+f');
  const input = page.locator('.ix-findbar input[type=search]');
  await input.waitFor();
  await input.fill('secret');
  await page.waitForFunction(() => document.querySelector('.ix-find-count').textContent === '1 of 4');
  await page.waitForSelector('.ix-page[data-page="0"] .ix-hit.ix-current');
  // The highlight sits on the word.
  const hit = await page.locator('.ix-page[data-page="0"] .ix-hit.ix-current').boundingBox();
  const span = await page.locator('.ix-page[data-page="0"] .textLayer span:not(.markedContent)', { hasText: 'SECRET1' }).first().boundingBox();
  assert.ok(hit.x > span.x + span.width * 0.2 && hit.x + hit.width < span.x + span.width * 0.9, `hit ${JSON.stringify(hit)} inside ${JSON.stringify(span)}`);
  assert.ok(Math.abs(hit.y - span.y) < span.height * 0.5);
  await input.press('Enter');
  await page.waitForFunction(() => document.querySelector('.ix-find-count').textContent === '2 of 4' && window.__insys.app.viewer.current === 1);
  await input.press('Shift+Enter');
  await page.waitForFunction(() => document.querySelector('.ix-find-count').textContent === '1 of 4' && window.__insys.app.viewer.current === 0);
  await page.locator('.ix-find-opt', { hasText: 'Aa' }).click();
  await page.waitForFunction(() => document.querySelector('.ix-find-count').textContent === 'No matches');
  await input.fill('SECRET3');
  await page.waitForFunction(() => document.querySelector('.ix-find-count').textContent === '1 of 1' && window.__insys.app.viewer.current === 2);
  await page.locator('.ix-find-opt', { hasText: 'Aa' }).click();
  await input.fill('page');
  await page.waitForFunction(() => /of 8$/.test(document.querySelector('.ix-find-count').textContent));
  await page.locator('.ix-find-opt', { hasText: 'Word' }).click();
  await input.fill('ext');
  await page.waitForFunction(() => document.querySelector('.ix-find-count').textContent === 'No matches');
  await input.press('Escape');
  assert.equal(await page.locator('.ix-findbar').isHidden(), true);
  assert.equal(await page.locator('.ix-hit').count(), 0);
  assertClean(app);
  await app.close();
});

it('edits bookmarks and lists comments', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  // A file that already has comments made elsewhere.
  const withNote = tmpFile('note.pdf');
  py(`
import sys, pikepdf
from pikepdf import Dictionary, Name, Array, String
pdf = pikepdf.open(sys.argv[1])
a = pdf.make_indirect(Dictionary(Type=Name.Annot, Subtype=Name.Text, Rect=Array([400, 650, 420, 670]), Contents=String('Foreign remark'), T=String('Bob'), Name=Name.Comment, C=Array([1, 0.8, 0])))
pdf.pages[1].Annots.append(a)
pdf.save(sys.argv[2])`, [tmpFile('src.pdf', richPdf()), withNote]);
  await app.openFile({ name: 'marks.pdf', bytes: fs.readFileSync(withNote) });
  await app.run('view.bookmarks');
  const tree = page.locator('.ix-tree');
  await tree.getByText('Chapter 3').waitFor();
  assert.deepEqual(await tree.locator('.ix-tree-title').allInnerTexts(), ['Chapter 1', 'Section 2.1', 'Section 2.1', 'Chapter 3', 'Chapter 4', 'Explicit to 2']);
  await tree.getByText('Chapter 3').click();
  await page.waitForFunction(() => window.__insys.app.viewer.current === 2);
  // Add a bookmark for the current page (3).
  await page.getByRole('button', { name: 'Bookmark this page' }).click();
  await page.fill('.ix-dialog input[type=text]', 'My mark');
  await app.clickDialog('Add');
  await app.idle();
  await tree.getByText('My mark').waitFor();
  // Rename chapter 1, delete chapter 2 with its child.
  const row1 = tree.locator('.ix-tree-row', { hasText: 'Chapter 1' });
  await row1.hover(); // the row's buttons appear on hover or keyboard focus
  await row1.getByTitle('Rename').click();
  await page.fill('.ix-dialog input[type=text]', 'Introduction ü');
  await app.clickDialog('Rename');
  await app.idle();
  const row2 = tree.locator('.ix-tree-row', { hasText: 'Section 2.1' }).first();
  await row2.hover();
  await row2.getByTitle('Delete').click();
  assert.match(await app.dialog().innerText(), /and the bookmarks inside it/);
  await app.clickDialog('Delete');
  await app.idle();
  await page.waitForFunction(() => document.querySelectorAll('.ix-tree .ix-tree-title').length === 5);

  // Comments panel: our highlight with a comment, plus the foreign note.
  await app.run('view.comments');
  await page.locator('.ix-comment', { hasText: 'Foreign remark' }).waitFor();
  assert.match(await page.locator('.ix-comment', { hasText: 'Foreign remark' }).innerText(), /Note[\s\S]*Bob · from the file/);
  await app.state(() => window.__insys.app.viewer.scrollToPage(0));
  await app.run('view.fitPage');
  await app.run('tool.rect');
  await app.dragPdf(0, [300, 400], [400, 340]);
  await page.getByRole('button', { name: 'Add comment' }).click();
  await page.fill('.ix-popup textarea', 'Please check this box');
  await page.click('.ix-popup .ix-primary');
  await page.locator('.ix-comment', { hasText: 'Please check this box' }).waitFor();
  // Delete the foreign note from the file.
  await page.locator('.ix-comment', { hasText: 'Foreign remark' }).getByTitle('Delete this comment').click();
  await app.clickDialog('Delete');
  await app.idle();
  await page.waitForFunction(() => !document.querySelector('.ix-sidebar').innerText.includes('Foreign remark'));

  const saved = await app.saveAs();
  assert.equal(qpdfCheck(saved.bytes), '');
  const f = facts(saved.bytes, { dump: true });
  assert.deepEqual(f.outline.map((n) => [n.title, n.page]), [['Introduction ü', 0], ['Chapter 3', 2], ['Chapter 4', 3], ['Explicit to 2', 1], ['My mark', 2]]);
  assert.doesNotMatch(f.raw, /Foreign remark/);
  assert.ok(!f.annots[1].includes('/Text'));
  assert.match(f.raw, /Please check this box/);
  const comment = py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1])
sq = [a for a in pdf.pages[0].Annots if a.Subtype == '/Square'][0]
print(str(sq.Contents)); print('/Popup' in sq or True)`, [tmpFile('c.pdf', saved.bytes)]);
  assert.match(comment, /^Please check this box/);
  assertClean(app);
  await app.close();
});

it('exports images and text, and prepares pages for printing', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'out.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  await app.run('tool.rect');
  await app.dragPdf(0, [300, 400], [400, 340]);
  await app.run('tool.select');
  // One page → a single image file.
  await app.run('file.exportImages');
  let dlg = app.dialog();
  await dlg.getByText('Current page (1)').click();
  await dlg.getByLabel('Resolution').selectOption('72');
  const png = await app.download(() => app.clickDialog('Export…'));
  assert.equal(png.name, 'out - page 1.png');
  const size = py(`
import sys
from PIL import Image
im = Image.open(sys.argv[1]); print(im.size[0], im.size[1], *im.convert('RGB').getpixel((300, 792 - 370)))`, [png.path]).trim().split(' ').map(Number);
  assert.deepEqual(size.slice(0, 2), [612, 792]);
  assert.ok(near(size.slice(2), [224, 32, 32], 60), `unsaved rectangle is part of the export: ${size.slice(2)}`);
  // Several pages as JPEG → zip.
  await app.run('file.exportImages');
  dlg = app.dialog();
  await dlg.getByLabel('Format').selectOption('jpeg');
  await dlg.getByLabel('Page range').fill('2-4');
  const zip = await app.download(() => app.clickDialog('Export…'));
  assert.equal(zip.name, 'out - images.zip');
  assert.deepEqual(unzip(zip.path).names, ['out - page 2.jpg', 'out - page 3.jpg', 'out - page 4.jpg']);
  // Text.
  const txt = await app.download(() => app.run('file.exportText'));
  assert.equal(txt.name, 'out.txt');
  const text = Buffer.from(txt.bytes).toString('utf8');
  assert.match(text, /Page 1 SECRET1 text[\s\S]*\f[\s\S]*Page 4 SECRET4 text/);
  // Printing: every page becomes a print sheet at paper size, with the edit included.
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await app.run('file.print');
  await page.waitForFunction(() => window.__printed === 1);
  const sheets = await page.evaluate(() => [...document.querySelectorAll('#print-root .ix-print-page img')].map((i) => [i.naturalWidth, i.naturalHeight]));
  assert.equal(sheets.length, 4);
  assert.deepEqual(sheets[0], [1275, 1650]);
  assert.match(await page.evaluate(() => document.querySelector('#print-root style').textContent), /size: 612pt 792pt/);
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.locator('.ix-app').isVisible(), false, 'only the pages are printed, not the interface');
  assert.equal(await page.locator('#print-root .ix-print-page').first().isVisible(), true);
  await page.emulateMedia({ media: 'screen' });
  assertClean(app);
  await app.close();
});

it('keeps added text upright on rotated pages and writes it where it was typed', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  const src = await makePdf({ pages: 1, text: () => 'Sideways' });
  await app.openFile({ name: 'rot.pdf', bytes: src });
  await app.run('page.rotateCw');
  await app.idle();
  await app.run('view.fitPage');
  await app.run('tool.text');
  const box = await app.pageBox(0);
  const at = [box.x + box.width * 0.5, box.y + box.height * 0.5];
  await page.mouse.click(at[0], at[1]);
  await page.keyboard.type('UPRIGHT');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  const o = (await app.objects(0))[0];
  assert.equal(o.rot, 90);
  // On screen the text reads left to right, starting at the click point.
  const node = await page.locator('.ix-page[data-page="0"] .ix-overlay [data-id]').first().boundingBox();
  assert.ok(node.width > node.height * 2, `on-screen box is wide: ${JSON.stringify(node)}`);
  assert.ok(Math.abs(node.x - at[0]) < 6 && node.y < at[1] && node.y + node.height > at[1], `first line sits on the click: ${JSON.stringify(node)} vs ${at}`);
  const saved = await app.saveAs();
  assert.equal(qpdfCheck(saved.bytes), '');
  // poppler honours /Rotate: the word must come out horizontal, near the middle of the landscape page.
  const bbox = run('pdftotext', ['-bbox', tmpFile('b.pdf', saved.bytes), '-']);
  const mm = /xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">UPRIGHT</.exec(bbox);
  assert.ok(mm, bbox);
  const [x0, y0, x1, y1] = mm.slice(1).map(Number);
  assert.ok(x1 - x0 > (y1 - y0) * 2, 'horizontal in the rotated view');
  assert.ok(Math.abs(x0 - 396) < 8 && y0 < 306 && y1 > 306, `at the page centre: ${x0}, ${y0}..${y1}`);
  assertClean(app);
  await app.close();
});

it('creates new documents, combines files and guards unsaved changes', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  assert.equal(await page.locator('.ix-welcome').isVisible(), true);
  await app.run('file.new');
  await page.waitForFunction(() => !!window.__insys.store.doc);
  await app.idle();
  assert.match(await page.title(), /^• Untitled\.pdf/);
  // Opening something else first asks about the unsaved document.
  const a = namedFile('a.pdf', await makePdf({ pages: 2, text: (i) => `ALPHA${i + 1}` }));
  const b = namedFile('b.pdf', await makePdf({ pages: 1, text: () => 'BETA1' }));
  const run_ = app.run('file.combine');
  await page.waitForSelector('.ix-dialog');
  await app.choose([a, b], () => app.dialog().getByText('Add files…').click());
  await app.dialog().getByText('b.pdf').waitFor();
  // Put b first.
  await app.dialog().locator('.ix-list-row', { hasText: 'b.pdf' }).getByTitle('Move up').click();
  await app.clickDialog('Combine');
  await page.waitForFunction(() => document.querySelector('.ix-dialog')?.getAttribute('aria-label') === 'Unsaved changes');
  await app.clickDialog("Don't save");
  await run_;
  await page.waitForFunction(() => window.__insys.store.doc?.name === 'Combined.pdf');
  await app.idle();
  const saved = await app.saveAs();
  assert.equal(saved.name, 'Combined.pdf');
  assert.equal(qpdfCheck(saved.bytes), '');
  assert.match(pdftotext(saved.bytes), /BETA1[\s\S]*ALPHA1[\s\S]*ALPHA2/);
  assert.deepEqual(facts(saved.bytes).outline.map((n) => [n.title, n.page]), [['b', 0], ['a', 1]]);
  // Not a PDF.
  const junk = namedFile('notes.pdf', Buffer.from('just some text, not a pdf'));
  await app.choose(junk, () => app.run('file.open'));
  await page.waitForSelector('.ix-dialog');
  assert.match(await app.dialog().innerText(), /is not a PDF document/);
  await app.clickDialog('OK');
  assert.equal(await app.state(() => window.__insys.store.doc.name), 'Combined.pdf');
  // Close.
  await app.run('file.close');
  await page.waitForFunction(() => !window.__insys.store.doc);
  assert.equal(await page.locator('.ix-welcome').isVisible(), true);
  // Dark appearance toggles and sticks.
  await app.run('view.theme');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.reload();
  await page.waitForSelector('html[data-ready="1"]');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assertClean(app);
  await app.close();
});
