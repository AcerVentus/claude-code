import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDFDocument, PDFName, PDFString, PDFHexString } from '@cantoo/pdf-lib';
import { makePdf, pdftotext, pdfinfo, qpdfCheck, py, tmpFile } from './helpers.js';
import { encryptPdf, decryptPdf, inspectEncryption, permissionsFromFlags } from '../../src/pdf/security.js';

test('encrypt -> independent readers need the password and see correct strings', async () => {
  const plain = await makePdf({ title: 'Geheim ü Title' });
  // Add strings in objects the writer keeps outside object streams.
  const d = await PDFDocument.load(plain);
  d.catalog.set(PDFName.of('Lang'), PDFString.of('en-US'));
  const page = d.getPage(0);
  const annot = d.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 30, 30], Contents: PDFHexString.fromText('Direct note ü'), T: PDFString.of('Tester') });
  page.node.set(PDFName.of('Annots'), d.context.obj([annot])); // direct dict inside the page leaf
  const src = await d.save();

  const enc = await encryptPdf(src, { userPassword: 'open-me', ownerPassword: 'owner-pw', permissions: { printing: 'lowResolution', modifying: false, copying: false, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: false } });
  assert.throws(() => pdftotext(enc), /Incorrect password/);
  assert.match(pdftotext(enc, ['-upw', 'open-me']), /UNIQUE1/);
  assert.match(pdftotext(enc, ['-opw', 'owner-pw']), /UNIQUE3/);
  const info = pdfinfo(enc, ['-upw', 'open-me']);
  assert.match(info, /Title:\s+Geheim ü Title/);
  assert.match(info, /Encrypted:\s+yes \(print:yes copy:no change:no addNotes:yes algorithm:AES-256\)/);
  assert.equal(qpdfCheck(enc, 'open-me'), '');
  const out = py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1], password='open-me')
print(str(pdf.Root.Lang)); a = pdf.pages[0].Annots[0]; print(str(a.Contents)); print(str(a.T)); print(str(pdf.docinfo.Author))
`, [tmpFile('e.pdf', enc)]);
  assert.equal(out.trim(), 'en-US\nDirect note ü\nTester\nFixture Author');
  const insp = await inspectEncryption(enc);
  assert.equal(insp.encrypted, true);
  assert.deepEqual({ ...insp.permissions }, { printing: 'lowResolution', modifying: false, copying: false, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: false });
});

test('decrypt round trip keeps metadata and text; wrong password rejected', async () => {
  const plain = await makePdf({ title: 'Round ü Trip' });
  const enc = await encryptPdf(plain, { userPassword: 'pw', ownerPassword: 'own' });
  await assert.rejects(() => decryptPdf(enc, 'nope'), (e) => e.code === 'password');
  await assert.rejects(() => decryptPdf(enc, ''), (e) => e.code === 'password');
  for (const pw of ['pw', 'own']) {
    const { bytes } = await decryptPdf(enc, pw);
    assert.equal((await inspectEncryption(bytes)).encrypted, false);
    assert.match(pdfinfo(bytes), /Title:\s+Round ü Trip/);
    assert.match(pdfinfo(bytes), /Encrypted:\s+no/);
    assert.match(pdftotext(bytes), /UNIQUE2/);
    assert.equal(qpdfCheck(bytes), '');
  }
});

test('decrypts files written by other tools: every cipher, with and without object streams', async () => {
  const plain = await makePdf({ title: 'Other ü Tool' });
  const src = tmpFile('plain.pdf', plain);
  const dir = tmpFile('encdir'); fs.mkdirSync(dir);
  py(`
import sys, pikepdf
src, d = sys.argv[1], sys.argv[2]
for name, R, aes in [('rc4-40', 2, False), ('rc4-128', 3, False), ('aes-128', 4, True), ('aes-256', 6, True)]:
    for objstm in (True, False):
        for user in ('user', ''):
            for meta in (True, False):
                if meta and R < 4: continue
                pdf = pikepdf.open(src)
                with pdf.open_metadata() as m: m['dc:title'] = 'XMP title'
                enc = pikepdf.Encryption(user=user, owner='owner', R=R, aes=aes, metadata=meta, allow=pikepdf.Permissions(extract=False))
                mode = pikepdf.ObjectStreamMode.generate if objstm else pikepdf.ObjectStreamMode.disable
                pdf.save(f"{d}/{name}-{'os' if objstm else 'plain'}-{'u' if user else 'nou'}-{'m' if meta else 'nom'}.pdf", encryption=enc, object_stream_mode=mode)
`, [src, dir]);
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 24);
  for (const f of files) {
    const bytes = new Uint8Array(fs.readFileSync(`${dir}/${f}`));
    const insp = await inspectEncryption(bytes);
    assert.equal(insp.encrypted, true, f);
    assert.equal(insp.permissions.copying, false, f);
    assert.equal(insp.permissions.printing, 'highResolution', f);
    for (const pw of f.includes('-nou-') ? ['', 'owner'] : ['user', 'owner']) {
      const { bytes: out } = await decryptPdf(bytes, pw);
      assert.match(pdfinfo(out), /Author:\s+Fixture Author/, `${f} ${pw}`);
      assert.match(pdfinfo(out), /Encrypted:\s+no/, `${f} ${pw}`);
      assert.match(pdftotext(out), /UNIQUE1[\s\S]*UNIQUE3/, `${f} ${pw}`);
      assert.equal(qpdfCheck(out), '', `${f} ${pw}`);
      const xmp = py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1]); print(pdf.open_metadata().get('dc:title')); print(str(pdf.docinfo.Title))`, [tmpFile('x.pdf', out)]).trim();
      assert.equal(xmp, 'XMP title\nXMP title', `${f} ${pw}`);
    }
    if (!f.includes('-nou-')) await assert.rejects(() => decryptPdf(bytes, ''), (e) => e.code === 'password', f);
  }
});

test('permission flags', () => {
  assert.deepEqual(permissionsFromFlags(-1), { printing: 'highResolution', modifying: true, copying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true });
  assert.equal(permissionsFromFlags(-3904).printing, false);
});
