import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { playwright, startServer, launch, launchBrowser, assertClean, richPdf, facts, pdftotext, qpdfCheck } from './helpers.js';

const pw = playwright();
let browser; let server;
before(async () => { if (!pw) return; server = await startServer(); browser = await launchBrowser(pw); });
after(async () => { await browser?.close(); await server?.close(); });
const it = (name, fn) => test(name, { skip: pw ? false : 'Playwright is not installed' }, fn);

it('opens a document, renders pages and navigates', async () => {
  const app = await launch(browser, server.url);
  const original = richPdf();
  await app.openFile({ name: 'rich.pdf', bytes: original });
  assert.equal(await app.state(() => window.__insys.app.viewer.pageCount), 4);
  assert.match(await app.page.title(), /rich\.pdf — InSys Pdf Reader$/);
  // Text layer is present and selectable text matches the page.
  await app.page.waitForSelector('.ix-page[data-page="0"] .textLayer span');
  const text = await app.page.locator('.ix-page[data-page="0"] .textLayer').innerText();
  assert.match(text, /Page 1 SECRET1 text/);
  // Page navigation through the toolbar field.
  await app.page.fill('.ix-page-input', '3');
  await app.page.press('.ix-page-input', 'Enter');
  await app.page.waitForFunction(() => window.__insys.app.viewer.current === 2);
  // Zoom changes the page size on screen.
  const before_ = await app.pageBox(2);
  await app.run('view.zoomIn');
  const after_ = await app.pageBox(2);
  assert.ok(after_.width > before_.width * 1.15);
  // Internal link on page 3 goes to page 4.
  await app.page.locator('.ix-page[data-page="2"] .annotationLayer a').first().click();
  await app.page.waitForFunction(() => window.__insys.app.viewer.current === 3);
  // Nothing to save: Save As returns the original bytes untouched.
  const saved = await app.saveAs();
  assert.ok(Buffer.from(saved.bytes).equals(Buffer.from(original)), 'unchanged document is written back byte for byte');
  assert.equal(saved.name, 'rich.pdf');
  assertClean(app);
  await app.close();
});

it('adds highlight, shapes, drawing, note and text, saves them and reads them back', async () => {
  const app = await launch(browser, server.url);
  const original = richPdf();
  await app.openFile({ name: 'annot.pdf', bytes: original });
  const { page } = app;
  await app.run('view.fitPage'); // keep the whole page on screen for the pointer work below

  // Highlight "Page 1 SECRET1 text" by selecting it with the highlight tool.
  await app.run('tool.highlight');
  const span = page.locator('.ix-page[data-page="0"] .textLayer span:not(.markedContent)', { hasText: 'SECRET1' }).first();
  const sb = await span.boundingBox();
  await app.drag([sb.x + 2, sb.y + sb.height / 2], [sb.x + sb.width - 2, sb.y + sb.height / 2]);
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  let objs = await app.objects(0);
  assert.equal(objs[0].type, 'highlight');
  // The quad covers the text line: baseline y=700 at 18pt, starting at x=72.
  const q = objs[0].quads[0];
  assert.ok(q[0] < 80 && q[0] > 68, `left edge ${q[0]}`);
  assert.ok(q[1] > 705 && q[5] < 700, `vertical extent ${q[1]}..${q[5]}`);

  // Rectangle, arrow and free drawing.
  await app.run('tool.rect');
  await app.dragPdf(0, [300, 400], [400, 340]);
  assert.equal(await app.state(() => window.__insys.store.tool), 'select');
  await app.run('tool.arrow');
  await app.dragPdf(0, [100, 300], [220, 260]);
  await app.run('tool.ink');
  await app.dragPdf(0, [320, 300], [420, 250]);
  await app.dragPdf(0, [330, 250], [430, 300]);
  await app.run('tool.select');

  // Sticky note with a comment.
  await app.run('tool.note');
  const [nx, ny] = await app.toClient(0, 450, 600);
  await page.mouse.click(nx, ny);
  await page.waitForSelector('.ix-popup textarea');
  await page.fill('.ix-popup textarea', 'Please check this — ünïcode ✓');
  await page.click('.ix-popup .ix-primary');

  // Typed text.
  await app.run('tool.text');
  const [tx, ty] = await app.toClient(0, 100, 200);
  await page.mouse.click(tx, ty);
  await page.waitForSelector('.ix-text-editor');
  await page.keyboard.type('Typed by test');
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].some((o) => o.type === 'text'));

  objs = await app.objects(0);
  assert.deepEqual(objs.map((o) => o.type), ['highlight', 'rect', 'arrow', 'ink', 'note', 'text']);
  assert.equal(objs[3].paths.length, 2, 'two strokes merged into one drawing');
  assert.equal(objs[4].comment, 'Please check this — ünïcode ✓');
  const rect = objs[1];
  assert.ok(Math.abs(rect.x1 - 300) < 1.5 && Math.abs(rect.y1 - 340) < 1.5 && Math.abs(rect.x2 - 400) < 1.5 && Math.abs(rect.y2 - 400) < 1.5, JSON.stringify(rect));

  // Undo and redo walk through the history.
  await app.run('edit.undo');
  assert.equal((await app.objects(0)).length, 5);
  await app.run('edit.redo');
  assert.equal((await app.objects(0)).length, 6);

  const saved = await app.saveAs();
  assert.equal(qpdfCheck(saved.bytes), '');
  const f = facts(saved.bytes);
  const subtypes = f.annots[0];
  for (const s of ['/Highlight', '/Square', '/Line', '/Ink', '/Text']) assert.ok(subtypes.includes(s), `${s} in ${subtypes}`);
  assert.match(pdftotext(saved.bytes), /Typed by test/);
  assert.match(pdftotext(saved.bytes), /Page 1 SECRET1 text/);

  // Reopening the saved file makes our comments editable again; burnt-in text stays text.
  await app.openFile({ name: 'annot-saved.pdf', bytes: saved.bytes });
  objs = await app.objects(0);
  assert.deepEqual(objs.map((o) => o.type).sort(), ['arrow', 'highlight', 'ink', 'note', 'rect']);
  assert.equal(objs.find((o) => o.type === 'note').comment, 'Please check this — ünïcode ✓');
  assertClean(app);
  await app.close();
});
