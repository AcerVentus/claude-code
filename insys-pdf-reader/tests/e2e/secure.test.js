import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { playwright, startServer, launch, launchBrowser, assertClean, richPdf, makePdf, facts, pdftotext, pdfinfo, qpdfCheck, namedFile, render, near, run, tmpFile, py } from './helpers.js';

const pw = playwright();
let browser; let server;
before(async () => { if (!pw) return; server = await startServer(); browser = await launchBrowser(pw); });
after(async () => { await browser?.close(); await server?.close(); });
const it = (name, fn) => test(name, { skip: pw ? false : 'Playwright is not installed' }, fn);
const pdfsig = (bytes) => run('pdfsig', ['-nocert', tmpFile('s.pdf', bytes)]);

it('protects with a password, reopens with it and keeps the protection on later saves', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'sec.pdf', bytes: richPdf() });
  await app.run('tool.protect');
  let dlg = app.dialog();
  await dlg.getByText('Require a password to open the document').click();
  await dlg.getByLabel('Password', { exact: true }).fill('s3cret päss');
  await dlg.getByLabel('Repeat password').first().fill('different');
  await app.clickDialog('Apply');
  assert.match(await dlg.locator('.ix-error').innerText(), /do not match/);
  await dlg.getByLabel('Repeat password').first().fill('s3cret päss');
  await app.clickDialog('Apply');
  await page.waitForFunction(() => !!window.__insys.store.doc.security);
  const saved = await app.saveAs();
  assert.throws(() => pdftotext(saved.bytes), /Incorrect password/);
  assert.match(pdftotext(saved.bytes, ['-upw', 's3cret päss']), /Page 1 SECRET1 text/);
  assert.match(pdfinfo(saved.bytes, ['-upw', 's3cret päss']), /Encrypted:\s+yes \(print:yes copy:yes change:yes addNotes:yes algorithm:AES-256\)/);
  assert.equal(qpdfCheck(saved.bytes, 's3cret päss'), '');
  const f = facts(saved.bytes, { password: 's3cret päss' });
  assert.equal(f.pages, 4);
  assert.equal(f.fields.find((x) => x.name === 'name1').value, 'val1');
  assert.equal(f.outline[0].title, 'Chapter 1');

  // Reopen in a fresh window: wrong password first, then the right one.
  const app2 = await launch(browser, server.url);
  const p2 = app2.page;
  const file = namedFile('sec.pdf', saved.bytes);
  const [chooser] = await Promise.all([p2.waitForEvent('filechooser'), app2.run('file.open')]);
  await chooser.setFiles(file);
  await p2.waitForSelector('.ix-dialog input[type=password]');
  assert.equal(await app2.dialog().getAttribute('aria-label'), 'Password required');
  await p2.fill('.ix-dialog input[type=password]', 'wrong');
  await p2.click('.ix-dialog [data-primary]');
  await p2.waitForFunction(() => document.querySelector('.ix-dialog')?.getAttribute('aria-label') === 'Incorrect password');
  await p2.fill('.ix-dialog input[type=password]', 's3cret päss');
  await p2.click('.ix-dialog [data-primary]');
  await p2.waitForFunction(() => !!window.__insys.store.doc);
  await app2.idle();
  await p2.waitForSelector('.ix-page.ix-rendered');
  assert.match(await p2.locator('.ix-banner').innerText(), /password-protected/);
  await p2.waitForSelector('.ix-page[data-page="0"] .textLayer span');
  assert.match(await p2.locator('.ix-page[data-page="0"] .textLayer').innerText(), /Page 1 SECRET1 text/);
  // Edit and save: still encrypted with the same password, edit included.
  await app2.run('view.fitPage');
  await app2.run('tool.rect');
  await app2.dragPdf(0, [300, 400], [400, 340]);
  const again = await app2.saveAs();
  assert.throws(() => pdftotext(again.bytes), /Incorrect password/);
  const f2 = facts(again.bytes, { password: 's3cret päss' });
  assert.ok(f2.annots[0].includes('/Square'));
  assert.equal(qpdfCheck(again.bytes, 's3cret päss'), '');

  // Restrictions without an open password.
  await app2.run('tool.protect');
  dlg = app2.dialog();
  await dlg.getByText('Require a password to open the document').click(); // switch off
  await dlg.getByText('Restrict what others may do').click();
  await dlg.getByLabel('Permissions password').fill('owner-pw');
  await dlg.getByLabel('Repeat password').last().fill('owner-pw');
  await dlg.getByLabel('Printing').selectOption('');
  await dlg.getByText('Copying text and images').click();
  await app2.clickDialog('Apply');
  await p2.waitForFunction(() => window.__insys.store.doc.security?.userPassword === '');
  const restricted = await app2.saveAs();
  assert.match(pdfinfo(restricted.bytes), /Encrypted:\s+yes \(print:no copy:no change:yes addNotes:yes algorithm:AES-256\)/);
  assert.match(pdftotext(restricted.bytes), /Page 1 SECRET1 text/);

  // Remove protection altogether.
  await app2.run('tool.protect');
  await app2.clickDialog('Remove protection');
  await p2.waitForFunction(() => window.__insys.store.doc.security === null);
  const open = await app2.saveAs();
  assert.match(pdfinfo(open.bytes), /Encrypted:\s+no/);
  assert.equal(qpdfCheck(open.bytes), '');
  assertClean(app); assertClean(app2);
  await app.close(); await app2.close();
});

it('redaction removes the content for good', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  await app.openFile({ name: 'redact.pdf', bytes: richPdf() });
  await app.run('view.fitPage');
  await app.run('tool.redact');
  // Cover the heading "Page 1 SECRET1 text" (baseline 700, 18pt) and the form field (y 500..520).
  await app.dragPdf(0, [60, 725], [330, 690]);
  await app.dragPdf(0, [60, 530], [290, 490]);
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].filter((o) => o.type === 'redact').length === 2);
  // A text box on the same page must survive as pixels; one on another page as real text.
  await app.run('tool.text');
  { const [x, y] = await app.toClient(0, 100, 300); await page.mouse.click(x, y); await page.keyboard.type('KEEPME'); await page.keyboard.press('Control+Enter'); }
  await app.run('tool.applyRedactions');
  assert.match(await app.dialog().innerText(), /permanently removed/);
  await app.clickDialog('Apply redactions');
  await app.idle();
  assert.deepEqual((await app.objects()).map((l) => l.length), [0, 0, 0, 0]);
  const saved = await app.saveAs();
  assert.equal(qpdfCheck(saved.bytes), '');
  const f = facts(saved.bytes, { dump: true });
  assert.equal(f.pages, 4);
  assert.doesNotMatch(f.raw, /SECRET1/, 'the redacted text is nowhere in the file');
  assert.doesNotMatch(f.raw, /val1/, 'the redacted field value is nowhere in the file');
  assert.match(f.raw, /SECRET2/, 'other pages keep their text');
  assert.equal(pdftotext(saved.bytes, ['-f', '1', '-l', '1']).trim(), '');
  assert.deepEqual(f.annots[0], [], 'no annotations or widgets remain on the redacted page');
  assert.ok(!f.fields.some((x) => x.name === 'name1'));
  assert.ok(f.fields.some((x) => x.name === 'name2'));
  // Pixels: black where redacted, the unredacted line still visible.
  const r = render(saved.bytes, 0, 72);
  assert.ok(near(r.px(150, 792 - 705), [0, 0, 0], 12), `redacted area is black: ${r.px(150, 792 - 705)}`);
  assert.ok(near(r.px(150, 792 - 510), [0, 0, 0], 12));
  assert.ok(near(r.px(400, 792 - 705), [255, 255, 255], 12), 'outside the mark the page is untouched');
  let dark = 0; for (let x = 72; x < 200; x++) for (let y = 792 - 620; y < 792 - 600; y++) if (r.px(x, y)[0] < 100) dark++;
  assert.ok(dark > 30, '"to page 2" is still visible as pixels');
  // Undo is possible until the file is closed, and brings the text back.
  await app.run('edit.undo');
  await app.idle();
  assert.equal((await app.objects(0)).filter((o) => o.type === 'redact').length, 2);
  assertClean(app);
  await app.close();
});

it('redacts correctly on rotated and cropped pages', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  const src = await makePdf({ pages: 2, text: (i) => `HIDE${i + 1} and KEEP${i + 1}` });
  await app.openFile({ name: 'rot.pdf', bytes: src });
  await app.run('view.fitPage');
  await app.run('page.rotateCw');
  await app.idle();
  await app.run('page.crop');
  await app.dialog().locator('select').selectOption('pt');
  await app.dialog().getByLabel('Left').fill('20');
  await app.dialog().getByLabel('Top').fill('30');
  await app.clickDialog('Crop');
  await app.idle();
  // Find the word on screen and drag across it, whatever the page orientation.
  const span = page.locator('.ix-page[data-page="0"] .textLayer span:not(.markedContent)', { hasText: 'HIDE1' }).first();
  await span.waitFor();
  const before_ = pdftotext((await app.saveAs()).bytes, ['-f', '1', '-l', '1']);
  assert.match(before_, /HIDE1/);
  const b = await span.boundingBox();
  await app.run('tool.redact');
  await app.drag([b.x - 3, b.y - 3], [b.x + b.width + 3, b.y + b.height + 3]);
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  const shot = await page.screenshot({ clip: { x: b.x, y: b.y, width: b.width, height: b.height } });
  assert.ok(shot.length > 0);
  await app.run('tool.applyRedactions');
  await app.clickDialog('Apply redactions');
  await app.idle();
  const saved = await app.saveAs();
  const f = facts(saved.bytes);
  assert.equal(pdftotext(saved.bytes, ['-f', '1', '-l', '1']).trim(), '', 'no text is left on the redacted page');
  assert.match(pdftotext(saved.bytes, ['-f', '2', '-l', '2']), /HIDE2 and KEEP2/);
  assert.deepEqual(f.rotate, [90, 0]);
  // The page looks the same size and orientation as before in the viewer.
  const dims = await app.state(() => { const v = window.__insys.app.viewer.views[0]; return [v.width1, v.height1]; });
  assert.deepEqual(dims, [792 - 20, 612 - 30]);
  // On screen the area where the word was is now black.
  await page.waitForSelector('.ix-page[data-page="0"].ix-rendered');
  await page.waitForTimeout(300);
  const png = await page.screenshot({ clip: { x: Math.round(b.x + b.width / 2) - 2, y: Math.round(b.y + b.height / 2) - 2, width: 4, height: 4 } });
  const colour = py(`
import sys, io
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB'); print(*im.getpixel((1, 1)))`, [tmpFile('p.png', png)]).trim().split(' ').map(Number);
  assert.ok(near(colour, [0, 0, 0], 12), `screen pixel ${colour}`);
  assertClean(app);
  await app.close();
});

it('compresses images and applies the result as one undoable step', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  // A document made of one large photo-like image.
  const photo = tmpFile('photo.png');
  py(`
import sys
from PIL import Image
im = Image.effect_noise((1800, 1200), 40).convert('RGB')
im.paste((200, 30, 30), (0, 0, 300, 1200))
im.save(sys.argv[1], 'PNG')`, [photo]);
  await app.run('file.newImages');
  await app.choose(namedFile('photo.png', fs.readFileSync(photo)), () => app.dialog().getByText('Add files…').click());
  await app.dialog().getByText('photo.png').waitFor();
  await app.clickDialog('Create');
  await page.waitForFunction(() => !!window.__insys.store.doc);
  await app.idle();
  assert.match(await page.title(), /^• photo\.pdf/, 'a new document counts as unsaved');
  const beforeBytes = (await app.saveAs()).bytes;
  await app.run('tool.compress');
  await app.dialog().getByText('Smallest file').click();
  await app.clickDialog('Compress');
  await page.waitForFunction(() => document.querySelector('.ix-dialog')?.getAttribute('aria-label') === 'Compression result');
  assert.match(await app.dialog().innerText(), /Images recompressed\s*1/);
  await app.clickDialog('Apply');
  await app.idle();
  const afterBytes = (await app.saveAs()).bytes;
  assert.ok(afterBytes.length < beforeBytes.length * 0.7, `${beforeBytes.length} -> ${afterBytes.length}`);
  assert.equal(qpdfCheck(afterBytes), '');
  const r = render(afterBytes, 0, 36);
  assert.ok(near(r.px(5, r.height / 2), [200, 30, 30], 60), `image content survives: ${r.px(5, r.height / 2)}`);
  await app.run('edit.undo');
  await app.idle();
  const undone = (await app.saveAs()).bytes;
  assert.ok(undone.length > afterBytes.length);
  assertClean(app);
  await app.close();
});

it('creates a digital ID, signs visibly, verifies, and warns before invalidating', async () => {
  const app = await launch(browser, server.url);
  const { page } = app;
  const original = richPdf();
  await app.openFile({ name: 'contract.pdf', bytes: original });
  await app.run('view.fitPage');
  await app.run('sign.digital');
  await app.dialog().getByText('Create new…').click();
  let dlg = app.dialog();
  assert.equal(await dlg.getAttribute('aria-label'), 'Create a digital ID');
  await dlg.getByLabel('Name', { exact: true }).fill('Zoë Tester');
  await dlg.getByLabel('Organisation (optional)').fill('InSys QA');
  await dlg.getByLabel('Password for the ID file').fill('idpass1');
  await dlg.getByLabel('Repeat password').fill('idpass1');
  const p12 = await app.download(() => app.clickDialog('Create and save…'));
  assert.equal(p12.name, 'Zoë Tester.p12');
  const certText = run('openssl', ['pkcs12', '-in', p12.path, '-passin', 'pass:idpass1', '-nokeys', '-legacy']);
  assert.match(certText, /Zo.*Tester/);
  dlg = app.dialog();
  await dlg.waitFor();
  assert.equal(await dlg.getAttribute('aria-label'), 'Sign with digital ID');
  assert.match(await dlg.innerText(), /Zoë Tester\.p12/);
  await dlg.getByLabel('Reason (optional)').fill('I approve');
  // Visible signature: drag the rectangle on page 1 after clicking Sign.
  await app.clickDialog('Sign…');
  await page.waitForFunction(() => window.__insys.store.tool === 'sigbox');
  const signed = await app.download(() => app.dragPdf(0, [300, 200], [520, 120]));
  assert.equal(signed.name, 'contract - signed.pdf');
  const out = pdfsig(signed.bytes);
  assert.match(out, /Signer Certificate Common Name: Zoë Tester/);
  assert.match(out, /Signature Validation: Signature is Valid\./);
  assert.match(out, /Total document signed/);
  assert.equal(qpdfCheck(signed.bytes), '');
  assert.ok(Buffer.from(signed.bytes.subarray(0, original.length)).equals(Buffer.from(original)), 'signing appends to the untouched original');
  assert.match(pdftotext(signed.bytes), /Zoë Tester/, 'the visible signature names the signer');
  // The app now shows the signed file and reports the signature as intact.
  await page.waitForFunction(() => window.__insys.store.doc?.name === 'contract - signed.pdf');
  await app.idle();
  await page.waitForFunction(() => window.__insys.app.signatures.length === 1);
  assert.equal(await app.state(() => window.__insys.app.signatures[0].status), 'intact');
  assert.match(await page.locator('.ix-banner').innerText(), /signed/i);
  await app.run('sign.verify');
  assert.match(await app.dialog().innerText(), /Signature is intact[\s\S]*Zoë Tester[\s\S]*Self-signed[\s\S]*I approve/);
  await app.clickDialog('Close');
  // Unchanged Save As keeps the signature valid.
  const copy = await app.saveAs();
  assert.match(pdfsig(copy.bytes), /Signature is Valid\./);

  // Second (invisible) signature on the untouched signed file keeps the first valid.
  await app.run('sign.digital');
  dlg = app.dialog();
  await app.choose(p12.path, () => dlg.getByText('Choose file…').click());
  await dlg.getByLabel('Password of the digital ID').fill('wrong');
  await dlg.getByText('Invisible signature').click();
  await app.clickDialog('Sign…');
  assert.match(await dlg.locator('.ix-error').innerText(), /password/i);
  await dlg.getByLabel('Password of the digital ID').fill('idpass1');
  const twice = await app.download(() => app.clickDialog('Sign…'));
  const out2 = pdfsig(twice.bytes);
  assert.equal((out2.match(/Signature is Valid\./g) || []).length, 2, out2);
  await page.waitForFunction(() => window.__insys.app.signatures.length === 2);

  // Editing a signed document: saving warns, and the result is honestly reported as no longer intact.
  await app.idle();
  await app.run('view.fitPage');
  await app.run('tool.rect');
  await app.dragPdf(0, [100, 400], [200, 340]);
  await page.waitForFunction(() => window.__insys.store.doc.pages[0].length === 1);
  const done = app.run('file.saveAs');
  await page.waitForSelector('.ix-dialog');
  assert.match(await app.dialog().innerText(), /no longer be valid/);
  const edited = await app.download(() => app.clickDialog('Save anyway'));
  await done;
  assert.doesNotMatch(pdfsig(edited.bytes), /Signature is Valid\./);
  assertClean(app);
  await app.close();
});
