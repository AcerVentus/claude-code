// Documents written by other software: Chromium's PDF printer (subset fonts,
// compressed cross-reference streams), a linearized ("fast web view") file and
// a cairo-produced file. Each is opened, marked up, changed and saved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { playwright, startServer, launch, launchBrowser, assertClean, facts, pdftotext, qpdfCheck, run, tmpFile, py } from './helpers.js';

const pw = playwright();
let browser; let server;
const sources = {};
before(async () => {
  if (!pw) return;
  server = await startServer(); browser = await launchBrowser(pw);
  const page = await browser.newPage();
  await page.setContent(`<html><body style="font-family: serif; font-size: 16pt">
    <h1>Annual Überblick 2026</h1>
    <p>The quick brown fox jumps over the lazy dog. <a href="https://example.com/">A link</a>.</p>
    <p style="font-family: monospace">MARKER-ALPHA 12345</p>
    <table border="1"><tr><td>Cell A</td><td>Cell B</td></tr></table>
    <div style="page-break-before: always"><h2>Second page</h2><p>MARKER-BETA and some more text.</p>
    <svg width="200" height="80"><circle cx="40" cy="40" r="30" fill="teal"/></svg></div>
  </body></html>`);
  sources.chromium = new Uint8Array(await page.pdf({ format: 'A4', printBackground: true }));
  await page.close();
  const src = tmpFile('chromium.pdf', sources.chromium);
  const lin = tmpFile('linearized.pdf');
  py('import sys, pikepdf\npdf = pikepdf.open(sys.argv[1]); pdf.save(sys.argv[2], linearize=True)', [src, lin]);
  sources.linearized = new Uint8Array(fs.readFileSync(lin));
  const cairo = tmpFile('cairo.pdf');
  run('pdftocairo', ['-pdf', src, cairo]);
  sources.cairo = new Uint8Array(fs.readFileSync(cairo));
});
after(async () => { await browser?.close(); await server?.close(); });

for (const kind of ['chromium', 'linearized', 'cairo']) {
  test(`opens, marks up and saves a ${kind} document without damaging it`, { skip: pw ? false : 'Playwright is not installed' }, async () => {
    const original = sources[kind];
    assert.equal(qpdfCheck(original), '');
    const app = await launch(browser, server.url);
    const { page } = app;
    await app.openFile({ name: `${kind}.pdf`, bytes: original });
    assert.equal(await app.state(() => window.__insys.store.doc.readOnly), false);
    assert.equal(await app.state(() => window.__insys.store.doc.pages.length), 2);
    await app.run('view.fitPage');
    // Highlight the marker word by dragging across it.
    const span = page.locator('.ix-page[data-page="0"] .textLayer span:not(.markedContent)', { hasText: 'MARKER-ALPHA' }).first();
    await span.waitFor();
    const sb = await span.boundingBox();
    await app.run('tool.highlight');
    await app.drag([sb.x + 1, sb.y + sb.height / 2], [sb.x + sb.width - 1, sb.y + sb.height / 2]);
    await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
    // The highlight box matches the word on screen.
    const node = await page.locator('.ix-page[data-page="0"] .ix-multiply [data-id], .ix-page[data-page="0"] .ix-overlay [data-id]').first().boundingBox();
    assert.ok(Math.abs(node.x - sb.x) < 4 && Math.abs(node.width - sb.width) < 8 && Math.abs(node.y - sb.y) < 6, `highlight ${JSON.stringify(node)} vs text ${JSON.stringify(sb)}`);
    // Add text, rotate page 2, set a title.
    await app.run('tool.text');
    const box = await app.pageBox(0);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.8);
    await page.keyboard.type('ADDED-BY-INSYS');
    await page.keyboard.press('Control+Enter');
    await page.click('.ix-thumb[data-page="1"]');
    await app.run('page.rotateCw');
    await app.idle();
    const saved = await app.saveAs();
    assert.equal(qpdfCheck(saved.bytes), '');
    const f = facts(saved.bytes);
    assert.equal(f.pages, 2);
    assert.deepEqual(f.rotate, [0, 90]);
    assert.ok(f.annots[0].includes('/Highlight'));
    const text = pdftotext(saved.bytes);
    for (const word of ['Annual Überblick 2026', 'quick brown fox', 'MARKER-ALPHA 12345', 'Cell A', 'MARKER-BETA', 'ADDED-BY-INSYS']) assert.ok(text.includes(word), `"${word}" is in the saved file`);
    if (kind !== 'cairo') assert.ok(f.annots[0].includes('/Link'), 'the link is still there');
    // The saved file opens again here, with the highlight editable and the text now part of the page.
    await app.openFile({ name: `${kind}-saved.pdf`, bytes: saved.bytes });
    assert.deepEqual((await app.objects()).map((l) => l.map((o) => o.type)), [['highlight'], []]);
    assertClean(app);
    await app.close();
  });
}
