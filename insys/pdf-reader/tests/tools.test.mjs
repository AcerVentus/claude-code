import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { launch, shutdown, open, fixture, fixtures, output, writeOut, pdfText, pdfInfo, pixelAt, drag, clickAt, objs, py } from './helpers.mjs';

let s;
before(async () => { s = await launch(); });
after(async () => { await s.close(); await shutdown(); });
const app = (fn, arg) => s.page.evaluate(fn, arg);
const fresh = async (name = 'basic.pdf', buf = null) => { await app(() => { if (window.insysApp.doc) window.insysApp.doc.dirty = false; }); const ok = await open(s.page, buf || fixture(name), name); await s.page.selectOption('#zoomSelect', '1'); await s.page.waitForTimeout(150); return ok; };
const save = async (name) => writeOut(name, await output(s.page));
const idle = () => s.page.waitForFunction(() => document.getElementById('busy').hidden && !document.querySelector('#dialogs .backdrop'), null, { timeout: 120000 });
const run = (action) => app((a) => { window.insysApp.run(a); }, action);
const toastText = (re) => s.page.waitForFunction((src) => [...document.querySelectorAll('.toast')].some((t) => new RegExp(src).test(t.textContent)), re.source, { timeout: 60000 });
const download = async (trigger) => { const [d] = await Promise.all([s.page.waitForEvent('download'), trigger()]); return { name: d.suggestedFilename(), file: writeOut(`dl-${d.suggestedFilename()}`, readFileSync(await d.path())) }; };
/** How different two files look, page by page, on a 0-255 scale (rendered with pdfium). */
const lookDiff = (a, b) => JSON.parse(py(`
import sys, json
import pypdfium2 as pdfium
from PIL import ImageChops, ImageStat
A, B = pdfium.PdfDocument(sys.argv[1]), pdfium.PdfDocument(sys.argv[2])
out = []
for i in range(len(A)):
    x = A[i].render(scale=1).to_pil().convert("RGB"); y = B[i].render(scale=1).to_pil().convert("RGB").resize(x.size)
    out.append(round(sum(ImageStat.Stat(ImageChops.difference(x, y)).mean) / 3, 2))
print(json.dumps(out))`, a, b));

test('compression makes a picture-heavy PDF much smaller and keeps it readable', async () => {
  await fresh('images.pdf');
  const before = fixture('images.pdf').length;
  await run('compress');
  await s.page.waitForSelector('.dlg input[type="radio"]');
  assert.equal(await s.page.locator('.dlg input[type="radio"]:checked').inputValue(), 'balanced');
  await s.page.click('.dlg button.primary');
  await toastText(/smaller/);
  await idle();
  const file = await save('tools-compressed.pdf');
  const after = readFileSync(file).length;
  assert.ok(after < before * 0.5, `expected under half of ${before}, got ${after}`);
  assert.equal(pdfInfo(file).pages, 3);
  assert.match(pdfText(file, 0), /Photo page 1 searchable caption/, 'text stays text');
  const diff = lookDiff(join(fixtures, 'images.pdf'), file);
  assert.ok(Math.max(...diff) < 6, `pages still look the same, difference ${diff}`);
  assert.equal(await app(() => window.insysApp.doc.dirty), true);
  // stronger setting is smaller again; undo restores the original
  await run('compress');
  await s.page.check('.dlg input[value="strong"]');
  await s.page.click('.dlg button.primary');
  await idle();
  const strong = readFileSync(await save('tools-compressed-strong.pdf')).length;
  assert.ok(strong < after, `strong ${strong} < balanced ${after}`);
  await s.page.click('[data-action="undo"]'); await idle();
  await s.page.click('[data-action="undo"]'); await idle();
  assert.equal((await output(s.page)).length, before);
});

test('maximum compression turns pages into pictures', async () => {
  await fresh('images.pdf');
  await run('compress');
  await s.page.check('.dlg input[value="maximum"]');
  await s.page.click('.dlg button.primary');
  await toastText(/smaller/);
  await idle();
  const file = await save('tools-compressed-max.pdf');
  assert.ok(readFileSync(file).length < fixture('images.pdf').length * 0.25);
  assert.equal(pdfText(file).replace(/\s/g, ''), '', 'no selectable text is left, as the dialog warns');
  assert.ok(Math.max(...lookDiff(join(fixtures, 'images.pdf'), file)) < 8);
});

test('compressing a text-only PDF does no harm', async () => {
  await fresh('basic.pdf');
  await run('compress');
  await s.page.check('.dlg input[value="light"]');
  await s.page.click('.dlg button.primary');
  await idle();
  const file = await save('tools-compressed-text.pdf');
  assert.ok(readFileSync(file).length <= fixture('basic.pdf').length, 'never larger than before');
  assert.deepEqual(pdfText(file).split('\f').map((t) => /UNIQUE-MARKER-00\d/.exec(t)[0]), ['UNIQUE-MARKER-001', 'UNIQUE-MARKER-002', 'UNIQUE-MARKER-003', 'UNIQUE-MARKER-004', 'UNIQUE-MARKER-005']);
  assert.ok(Math.max(...lookDiff(join(fixtures, 'basic.pdf'), file)) < 0.5, 'looks identical');
});

test('a password can be set, is needed to open the saved file, and can be removed', async () => {
  await fresh('basic.pdf');
  await run('protect');
  await s.page.fill('.dlg input[name="p1"]', 'abc');
  await s.page.fill('.dlg input[name="p2"]', 'abc');
  await s.page.click('.dlg button.primary');
  assert.match(await s.page.locator('.dlg .error').textContent(), /at least 6/);
  await s.page.fill('.dlg input[name="p1"]', 'correct horse');
  await s.page.fill('.dlg input[name="p2"]', 'correct hors');
  await s.page.click('.dlg button.primary');
  assert.match(await s.page.locator('.dlg .error').textContent(), /not the same/);
  await s.page.fill('.dlg input[name="p2"]', 'correct horse');
  await s.page.click('.dlg button.primary');
  await idle();
  const file = await save('tools-protected.pdf');
  const check = py(`
import sys
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
print(r.is_encrypted, int(r.decrypt("wrong")), int(r.decrypt("correct horse")), len(r.pages), "UNIQUE-MARKER-002" in r.pages[1].extract_text(), r.trailer["/Encrypt"]["/V"], r.trailer["/Encrypt"]["/R"])`, file).trim();
  assert.equal(check, 'True 0 2 5 True 5 6', 'encrypted with AES-256, opens only with the password');
  assert.ok(!readFileSync(file).includes('UNIQUE-MARKER'), 'no readable text in the raw file');
  assert.throws(() => execFileSync('pdftotext', [file, '-'], { stdio: 'pipe' }), 'poppler refuses without the password');
  assert.match(execFileSync('pdftotext', ['-upw', 'correct horse', file, '-'], { encoding: 'utf8' }), /UNIQUE-MARKER-005/);
  // reopen it here: asks for the password, keeps protection on the next save, and can remove it
  const opening = fresh('tools-protected.pdf', readFileSync(file));
  await s.page.waitForSelector('.dlg input[type="password"]');
  await s.page.fill('.dlg input[type="password"]', 'correct horse');
  await s.page.click('.dlg button.primary');
  assert.equal(await opening, true);
  await s.page.click('#toolbar [data-tool="rect"]');
  await drag(s.page, 1, 100, 450, 200, 500);
  const again = await save('tools-protected2.pdf');
  assert.equal(py(`
import sys
from pypdf import PdfReader
r = PdfReader(sys.argv[1]); print(r.is_encrypted, int(r.decrypt("correct horse")))`, again).trim(), 'True 2');
  await run('protect');
  await s.page.check('.dlg input[value="remove"]');
  await s.page.click('.dlg button.primary');
  await idle();
  const open2 = await save('tools-unprotected.pdf');
  assert.equal(pdfInfo(open2).encrypted, false);
  assert.match(pdfText(open2, 0), /UNIQUE-MARKER-001/);
});

test('signing with a certificate produces a signature other software accepts as valid', async () => {
  await fresh('basic.pdf');
  await s.page.click('#toolbar [data-tool="text"]');
  await clickAt(s.page, 1, 100, 500);
  await s.page.keyboard.type('Approved by me');
  await s.page.keyboard.press('Escape');
  await run('sign-cert');
  await s.page.waitForSelector('.dlg');
  // create a new digital ID from inside the dialog
  await s.page.click('.dlg button:has-text("Create a new one")');
  await s.page.waitForSelector('.dlg input[name="name"]');
  await s.page.fill('.dlg input[name="name"]', 'Manu Tester');
  await s.page.fill('.dlg input[name="email"]', 'manu@example.com');
  await s.page.fill('.dlg input[name="p1"]', 'id-password');
  await s.page.fill('.dlg input[name="p2"]', 'id-password');
  const id = await download(() => s.page.locator('.dlg button.primary').last().click());
  assert.match(id.name, /Manu Tester digital ID\.p12/);
  await s.page.waitForFunction(() => document.querySelectorAll('#dialogs .backdrop').length === 1);
  await s.page.fill('.dlg input[placeholder^="For example"]', 'I approve this document');
  await s.page.click('.dlg button.primary');
  // choose where the signature goes
  await s.page.waitForFunction(() => document.body.classList.contains('placing'));
  await drag(s.page, 1, 320, 600, 520, 660);
  const signed = await download(async () => {});
  assert.equal(signed.name, 'basic-signed.pdf');
  await idle();
  const report = execFileSync('pdfsig', ['-nocert', signed.file], { encoding: 'utf8' });
  assert.match(report, /Signer Certificate Common Name: Manu Tester/);
  assert.match(report, /Signature Validation: Signature is Valid\./);
  assert.match(report, /Total document signed/);
  assert.match(report, /Signing Hash Algorithm: SHA-256/);
  const sig = py(`
import sys
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
v = r.trailer["/Root"]["/AcroForm"]["/Fields"][0].get_object()["/V"]
print(v["/Reason"], "|", v["/Name"], "|", v["/SubFilter"], "|", r.trailer["/Root"]["/AcroForm"]["/SigFlags"])`, signed.file).trim();
  assert.equal(sig, 'I approve this document | Manu Tester | /adbe.pkcs7.detached | 3');
  assert.match(pdfText(signed.file, 0), /Approved by me/);
  assert.match(pdfText(signed.file, 0), /UNIQUE-MARKER-001/);
  // the visible signature box is where it was dragged
  execFileSync('pdftoppm', ['-r', '72', '-f', '1', '-l', '1', '-png', signed.file, join(process.cwd(), 'tests', 'out', 'signed')]);
  const c = py(`
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("L").crop((324, 604, 516, 656))
print(sum(1 for v in im.getdata() if v < 140))`, join(process.cwd(), 'tests', 'out', 'signed-1.png')).trim();
  assert.ok(Number(c) > 150, `signature text drawn inside the box that was dragged (poppler), dark pixels: ${c}`);
  // the app now shows the signed file and warns that changes would break the signature
  assert.equal(await app(() => window.insysApp.doc.name), 'basic-signed.pdf');
  await s.page.waitForFunction(() => /signature/.test(document.getElementById('notice').textContent));
  // tampering with one byte of the content must be detected
  const bytes = Buffer.from(readFileSync(signed.file));
  const at = bytes.indexOf('/Type /Catalog') > 0 ? bytes.indexOf('/Type /Catalog') : 200;
  bytes[at + 1] = bytes[at + 1] ^ 1;
  const bad = writeOut('tools-signed-tampered.pdf', bytes);
  let tampered = '';
  try { tampered = execFileSync('pdfsig', ['-nocert', bad], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { tampered = String(e.stdout || '') + String(e.stderr || ''); }
  assert.doesNotMatch(tampered, /Signature is Valid\./);
  // the digital ID file opens with openssl and holds a matching key and certificate
  const info = execFileSync('openssl', ['pkcs12', '-in', id.file, '-passin', 'pass:id-password', '-nokeys', '-legacy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(info, /subject=.*CN\s*=\s*Manu Tester/);
});

test('an invisible certificate signature and a wrong ID password', async () => {
  await fresh('mixed.pdf');
  const id = join(process.cwd(), 'tests', 'out', 'dl-Manu Tester digital ID.p12');
  await run('sign-cert');
  const [chooser] = await Promise.all([s.page.waitForEvent('filechooser'), s.page.click('.dlg button:has-text("Choose file")')]);
  await chooser.setFiles([id]);
  await s.page.fill('.dlg input[type="password"]', 'nope');
  await s.page.click('.dlg button.primary');
  await s.page.waitForFunction(() => /password is wrong/.test(document.querySelector('.dlg .error').textContent));
  await s.page.fill('.dlg input[type="password"]', 'id-password');
  await s.page.uncheck('.dlg input[type="checkbox"]');
  const signed = await download(() => s.page.click('.dlg button.primary'));
  await idle();
  const report = execFileSync('pdfsig', ['-nocert', signed.file], { encoding: 'utf8' });
  assert.match(report, /Signature is Valid\./);
  assert.match(report, /Total document signed/);
  assert.equal(pdfInfo(signed.file).pages, 6);
});

test('a drawn signature can be placed and is remembered', async () => {
  await fresh('basic.pdf');
  await s.page.click('#toolbar [data-action="signature"]');
  await s.page.waitForSelector('.sigpad');
  const pad = await s.page.locator('.sigpad').boundingBox();
  await s.page.click('.dlg button.primary');
  assert.match(await s.page.locator('.dlg .error').textContent(), /Draw your signature first/);
  await s.page.mouse.move(pad.x + 60, pad.y + 90);
  await s.page.mouse.down();
  for (let i = 1; i <= 30; i++) await s.page.mouse.move(pad.x + 60 + i * 10, pad.y + 90 + Math.sin(i / 2) * 40);
  await s.page.mouse.up();
  await s.page.click('.dlg button.primary');
  await s.page.waitForFunction(() => document.body.classList.contains('placing'));
  await clickAt(s.page, 1, 400, 650);
  const o = (await objs(s.page))[0];
  assert.equal(o.type, 'image');
  assert.equal(o.signature, true);
  assert.ok(o.w <= 190.5 && o.h <= 80.5, `signature has a sensible size: ${o.w}x${o.h}`);
  const file = await save('tools-signature.pdf');
  const ink = pixelAt(file, 0, o.x, o.y, o.w, o.h);
  assert.ok(ink[0] < 250, `ink on the page, got ${ink}`);
  assert.ok(pixelAt(file, 0, o.x + o.w + 20, o.y, 10, 10)[0] > 250, 'transparent around the ink');
  // typed signature, and the saved one is offered next time
  await s.page.click('#toolbar [data-action="signature"]');
  await s.page.waitForSelector('.sigitem');
  assert.equal(await s.page.locator('.sigitem').count(), 1);
  await s.page.click('.seg button[data-mode="type"]');
  await s.page.fill('.dlg input[placeholder="Type your name"]', 'Manu M');
  await s.page.waitForSelector('.sigprev img');
  await s.page.click('.dlg button.primary');
  await s.page.waitForFunction(() => document.body.classList.contains('placing'));
  await clickAt(s.page, 1, 200, 650);
  assert.equal((await objs(s.page)).length, 2);
  await s.page.click('#toolbar [data-action="signature"]');
  await s.page.waitForSelector('.sigitem');
  assert.equal(await s.page.locator('.sigitem').count(), 2);
  await s.page.locator('.sigitem').first().click();
  await s.page.waitForFunction(() => document.body.classList.contains('placing'));
  await clickAt(s.page, 1, 300, 720);
  assert.equal((await objs(s.page)).length, 3);
});

test('watermark and page numbers are added to every page, upright on rotated pages', async () => {
  await fresh('mixed.pdf');
  await run('watermark');
  await s.page.fill('.dlg input[name="text"]', 'DRAFT COPY');
  await s.page.click('.dlg button.primary');
  await idle();
  await run('page-numbers');
  await s.page.selectOption('.dlg select[name="format"]', 'Page {n} of {total}');
  await s.page.click('.dlg button.primary');
  await idle();
  const file = await save('tools-watermark.pdf');
  const info = pdfInfo(file);
  for (let i = 0; i < 6; i++) {
    const t = pdfText(file, i);
    assert.match(t, /DRAFT COPY/, `watermark on page ${i + 1}`);
    assert.match(t, new RegExp(`Page ${i + 1} of 6`), `number on page ${i + 1}`);
  }
  // the page number sits at the bottom centre of what you see, whatever the page's rotation
  const dims = await app(async () => { const a = window.insysApp, out = []; for (let i = 1; i <= 6; i++) { const v = (await a.doc.pdf.getPage(i)).getViewport({ scale: 1 }); out.push([v.width, v.height]); } return out; });
  for (let i = 0; i < 6; i++) {
    const [w, hh] = dims[i];
    const c = pixelAt(file, i, w / 2 - 28, hh - 28 - 9, 56, 11);
    assert.ok(c[0] < 252, `page ${i + 1}: number at bottom centre, got ${c}`);
  }
  assert.equal(info.pages, 6);
  // undo removes them again
  await s.page.click('[data-action="undo"]'); await idle();
  await s.page.click('[data-action="undo"]'); await idle();
  assert.doesNotMatch(pdfText(await save('tools-watermark-undone.pdf'), 0), /DRAFT|Page 1 of/);
});

test('form fields can be filled in and saved, and flattened', async () => {
  await fresh('form.pdf');
  await s.page.waitForSelector('.annotationLayer input[type="text"]');
  await s.page.fill('.annotationLayer input[type="text"]', 'Manu Example');
  await s.page.check('.annotationLayer input[type="checkbox"]');
  await s.page.selectOption('.annotationLayer select', 'Blue');
  const file = await save('tools-form.pdf');
  const fields = JSON.parse(py(`
import sys, json
from pypdf import PdfReader
f = PdfReader(sys.argv[1]).get_fields()
print(json.dumps({k: str(v.get("/V")) for k, v in f.items()}))`, file));
  assert.equal(fields.fullname, 'Manu Example');
  assert.equal(fields.agree, '/Yes');
  assert.equal(fields.colour, 'Blue');
  // pdfium shows the value too (appearance was written, not only the value)
  assert.ok(pixelAt(file, 0, 144, 841.89 - 770, 80, 14)[0] < 250);
  await run('flatten-forms');
  await s.page.click('.dlg button.primary');
  await idle();
  const flat = await save('tools-form-flat.pdf');
  assert.equal(py(`
import sys
from pypdf import PdfReader
print(len(PdfReader(sys.argv[1]).get_fields() or {}))`, flat).trim(), '0');
  assert.match(pdfText(flat, 0), /Manu Example/);
});

test('document properties can be read and changed', async () => {
  await fresh('basic.pdf');
  await run('properties');
  await s.page.waitForSelector('.dlg table.kv');
  const text = await s.page.locator('.dlg').textContent();
  assert.match(text, /Pages5/);
  assert.match(text, /210 × 297 mm/);
  const inputs = s.page.locator('.dlg .field input');
  assert.equal(await inputs.nth(0).inputValue(), 'Basic fixture');
  await inputs.nth(0).fill('Quarterly report — Q3');
  await inputs.nth(1).fill('Manu');
  await inputs.nth(3).fill('finance, q3');
  await s.page.click('.dlg button.primary');
  await idle();
  const meta = pdfInfo(await save('tools-meta.pdf')).meta;
  assert.equal(meta['/Title'], 'Quarterly report — Q3');
  assert.equal(meta['/Author'], 'Manu');
  assert.match(meta['/Keywords'], /finance/);
});

test('pages can be exported as images and text', async () => {
  await fresh('basic.pdf');
  await run('export-images');
  await s.page.fill('.dlg input[name="pages"]', '2');
  await s.page.selectOption('.dlg select[name="dpi"]', '96');
  const img = await download(() => s.page.click('.dlg button.primary'));
  assert.equal(img.name, 'basic-page2.png');
  const size = py(`
import sys
from PIL import Image
im = Image.open(sys.argv[1]); print(im.size, im.format)`, img.file).trim();
  assert.equal(size, '(794, 1123) PNG');
  await idle();
  const txt = await download(() => run('export-text'));
  assert.equal(txt.name, 'basic.txt');
  const t = readFileSync(txt.file, 'utf8');
  assert.match(t, /--- Page 1 ---\nPage 1 heading\nLine 1 of page 1: the quick brown fox/);
  assert.match(t, /--- Page 5 ---/);
});

test('a PDF can be made from pictures', async () => {
  await app(() => { if (window.insysApp.doc) window.insysApp.doc.dirty = false; });
  const [chooser] = await Promise.all([s.page.waitForEvent('filechooser'), run('images-to-pdf')]);
  await chooser.setFiles([join(fixtures, 'photo.jpg'), join(fixtures, 'stamp.png')]);
  await s.page.waitForFunction(() => window.insysApp.doc && window.insysApp.doc.name === 'Untitled.pdf' && window.insysApp.viewer.pagesCount === 2);
  assert.equal(await app(() => window.insysApp.doc.dirty), true);
  const info = pdfInfo(await save('tools-from-images.pdf'));
  assert.deepEqual(info.sizes.map((x) => x.slice(0, 2)), [[480, 315], [225, 90]]);
});

test('printing prepares one picture per page, including edits', async () => {
  await fresh('basic.pdf');
  await app(() => { window.__printed = 0; window.print = () => { window.__printed = document.querySelectorAll('#printArea img').length; window.__printCss = document.querySelector('#printArea style').textContent; window.dispatchEvent(new Event('afterprint')); }; });
  await s.page.click('[data-action="print"]');
  await s.page.waitForFunction(() => window.__printed > 0, null, { timeout: 60000 });
  assert.equal(await app(() => window.__printed), 5);
  assert.match(await app(() => window.__printCss), /size: 595\.\d+pt 841\.\d+pt/);
  assert.equal(await app(() => document.querySelectorAll('#printArea img').length), 0, 'cleaned up afterwards');
});

test('no errors were logged', () => { assert.deepEqual(s.errors, []); });
