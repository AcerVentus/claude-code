import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDFDocument } from '@cantoo/pdf-lib';
import { makePdf, pdftotext, qpdfCheck, run, py, tmpFile } from './helpers.js';
import { createDigitalId, parseP12, signPdf, verifySignatures } from '../../src/pdf/sign.js';

const pdfsig = (bytes) => run('pdfsig', ['-nocert', tmpFile('s.pdf', bytes)]);
let ID; let CHAIN_P12; let CA_PEM;
test('create digital ID and read it back', async () => {
  ID = await createDigitalId({ commonName: 'Jörg Tester', organization: 'InSys', email: 'j@example.com', country: 'de', years: 3, password: 'p12pw', bits: 2048 });
  const parsed = parseP12(ID.p12Bytes, 'p12pw');
  assert.equal(parsed.info.commonName, 'Jörg Tester');
  assert.equal(parsed.info.selfSigned, true);
  assert.throws(() => parseP12(ID.p12Bytes, 'wrong'), (e) => e.code === 'password');
  assert.throws(() => parseP12(new Uint8Array([1, 2, 3]), 'x'), (e) => e.code === 'p12');
  // OpenSSL can read it too.
  const f = tmpFile('id.p12', ID.p12Bytes);
  const out = run('openssl', ['pkcs12', '-in', f, '-passin', 'pass:p12pw', '-nokeys', '-legacy']);
  assert.match(out, /BEGIN CERTIFICATE/);
});

test('reads digital IDs created by OpenSSL 3 (modern AES/PBKDF2 and legacy)', () => {
  const dir = tmpFile('ossl'); fs.mkdirSync(dir);
  run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/k.pem`, '-out', `${dir}/c.pem`, '-days', '30', '-subj', '/CN=OpenSSL Person/O=Org']);
  run('openssl', ['pkcs12', '-export', '-inkey', `${dir}/k.pem`, '-in', `${dir}/c.pem`, '-out', `${dir}/modern.p12`, '-passout', 'pass:abc']);
  run('openssl', ['pkcs12', '-export', '-legacy', '-inkey', `${dir}/k.pem`, '-in', `${dir}/c.pem`, '-out', `${dir}/legacy.p12`, '-passout', 'pass:abc']);
  // A CA-issued certificate whose names contain non-ASCII UTF-8, with the chain in the file.
  run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/cak.pem`, '-out', `${dir}/ca.pem`, '-days', '30', '-utf8', '-subj', '/CN=Prüf CA Ünïcode/O=Société']);
  run('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/uk.pem`, '-out', `${dir}/u.csr`, '-utf8', '-subj', '/CN=Zoë Müller/O=Büro']);
  run('openssl', ['x509', '-req', '-in', `${dir}/u.csr`, '-CA', `${dir}/ca.pem`, '-CAkey', `${dir}/cak.pem`, '-CAcreateserial', '-out', `${dir}/u.pem`, '-days', '30']);
  run('openssl', ['pkcs12', '-export', '-inkey', `${dir}/uk.pem`, '-in', `${dir}/u.pem`, '-certfile', `${dir}/ca.pem`, '-out', `${dir}/chain.p12`, '-passout', 'pass:abc']);
  CHAIN_P12 = new Uint8Array(fs.readFileSync(`${dir}/chain.p12`));
  CA_PEM = `${dir}/ca.pem`;
  const chain = parseP12(CHAIN_P12, 'abc');
  assert.equal(chain.info.commonName, 'Zoë Müller');
  assert.equal(chain.info.issuer, 'Prüf CA Ünïcode');
  assert.equal(chain.info.selfSigned, false);
  assert.equal(chain.chain.length, 2);
  for (const f of ['modern.p12', 'legacy.p12']) {
    const parsed = parseP12(new Uint8Array(fs.readFileSync(`${dir}/${f}`)), 'abc');
    assert.equal(parsed.info.commonName, 'OpenSSL Person', f);
    assert.throws(() => parseP12(new Uint8Array(fs.readFileSync(`${dir}/${f}`)), 'bad'), (e) => e.code === 'password', f);
  }
  // EC keys are reported clearly rather than failing obscurely.
  run('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', `${dir}/ek.pem`, '-out', `${dir}/ec.pem`, '-days', '30', '-subj', '/CN=EC Person']);
  run('openssl', ['pkcs12', '-export', '-legacy', '-inkey', `${dir}/ek.pem`, '-in', `${dir}/ec.pem`, '-out', `${dir}/ec.p12`, '-passout', 'pass:abc']);
  assert.throws(() => parseP12(new Uint8Array(fs.readFileSync(`${dir}/ec.p12`)), 'abc'), (e) => e.code === 'p12' && /RSA/.test(e.message));
});

for (const objectStreams of [false, true]) {
  test(`sign (${objectStreams ? 'xref stream' : 'classic xref'} file): valid per pdfsig, visible + invisible, countersign`, async () => {
    const d = await PDFDocument.load(await makePdf());
    d.getPage(1).setRotation({ type: 'degrees', angle: 90 });
    const src = await d.save({ useObjectStreams: objectStreams });
    const date = new Date('2026-03-04T05:06:07Z');
    const signed = await signPdf(src, { p12Bytes: ID.p12Bytes, password: 'p12pw', reason: 'Approval ü', location: 'Berlin', date, appearance: { pageIndex: 1, rect: [100, 100, 300, 180] } });
    const out = pdfsig(signed);
    assert.match(out, /Signature #1:/);
    assert.match(out, /Signer Certificate Common Name: Jörg Tester/);
    assert.match(out, /Signature Validation: Signature is Valid\./);
    assert.match(out, /Total document signed/);
    assert.match(out, /Signing Hash Algorithm: SHA-256/);
    assert.equal(qpdfCheck(signed), '');
    assert.match(pdftotext(signed), /UNIQUE1/);
    assert.deepEqual([...signed.subarray(0, src.length)], [...src], 'original bytes untouched (incremental update)');

    let v = await verifySignatures(signed);
    assert.equal(v.length, 1);
    assert.equal(v[0].status, 'intact');
    assert.equal(v[0].coversWholeDocument, true);
    assert.equal(v[0].signer.commonName, 'Jörg Tester');
    assert.equal(v[0].reason, 'Approval ü');

    // The appearance stream mentions the signer.
    const ap = py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1]); w = pdf.pages[1].Annots[-1]
print(w.Subtype, w.FT, [float(x) for x in w.Rect], [int(x) for x in w.AP.N.Matrix]); print(w.AP.N.read_bytes().decode('latin1'))
print(int(pdf.Root.AcroForm.SigFlags), len(pdf.Root.AcroForm.Fields))`, [tmpFile('a.pdf', signed)]);
    assert.match(ap, /\/Widget \/Sig \[100\.0, 100\.0, 300\.0, 180\.0\] \[0, 1, -1, 0, 0, 0\]/);
    assert.match(ap, /3 1\s*$/);

    // Second (invisible) signature keeps the first one valid.
    const twice = await signPdf(signed, { p12Bytes: ID.p12Bytes, password: 'p12pw', reason: 'Second' });
    const out2 = pdfsig(twice);
    assert.equal((out2.match(/Signature is Valid\./g) || []).length, 2);
    v = await verifySignatures(twice);
    assert.deepEqual(v.map((s) => [s.status, s.coversWholeDocument, s.field]), [['intact', false, 'Signature1'], ['intact', true, 'Signature2']]);
    assert.equal(qpdfCheck(twice), '');

    // Tampering is detected.
    const tampered = signed.slice();
    const idx = Buffer.from(tampered).indexOf('UNIQUE1');
    if (idx > 0) {
      tampered[idx] = 0x58;
    } else {
      tampered[40] ^= 0x01; // compressed content: flip a bit inside the signed range
    }
    v = await verifySignatures(tampered);
    assert.equal(v[0].status, 'invalid');
  });
}

test('CA-issued certificate with non-ASCII names: chain embedded byte-exact and trusted by pdfsig', async () => {
  const src = await makePdf();
  const signed = await signPdf(src, { p12Bytes: CHAIN_P12, password: 'abc', reason: 'Chain' });
  const out = pdfsig(signed);
  assert.match(out, /Signer Certificate Common Name: Zoë Müller/);
  assert.match(out, /Signature is Valid\./);
  const v = await verifySignatures(signed);
  assert.equal(v[0].status, 'intact');
  assert.equal(v[0].signer.commonName, 'Zoë Müller');
  assert.equal(v[0].signer.issuer, 'Prüf CA Ünïcode');
  // Extract the embedded PKCS#7 and let OpenSSL verify the chain against the CA.
  const p7 = py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1]); v = pdf.Root.AcroForm.Fields[0].V
open(sys.argv[2], 'wb').write(bytes(v.Contents)); br = [int(x) for x in v.ByteRange]; d = open(sys.argv[1], 'rb').read()
open(sys.argv[3], 'wb').write(d[br[0]:br[0]+br[1]] + d[br[2]:br[2]+br[3]])`, [tmpFile('c.pdf', signed), tmpFile('sig.p7'), tmpFile('content.bin')].map((f, i, a) => (globalThis.__p7 = a, f)));
  const [, sigFile, contentFile] = globalThis.__p7;
  const verify = run('openssl', ['cms', '-verify', '-binary', '-inform', 'DER', '-in', sigFile, '-content', contentFile, '-CAfile', CA_PEM, '-purpose', 'any', '-out', '/dev/null'], { stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(verify, '');
});

test('signing refuses bad input cleanly', async () => {
  const src = await makePdf();
  await assert.rejects(() => signPdf(src, { p12Bytes: ID.p12Bytes, password: 'bad' }), (e) => e.code === 'password');
  await assert.rejects(() => signPdf(src, { p12Bytes: ID.p12Bytes, password: 'p12pw', appearance: { pageIndex: 9, rect: [0, 0, 10, 10] } }), (e) => e.code === 'sign');
  assert.deepEqual(await verifySignatures(src), []);
});
