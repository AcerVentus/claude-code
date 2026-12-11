// Certificate ("digital ID") signatures. A signature made here can be checked
// by any PDF reader: it proves who signed and that the file has not changed.
import { PDFName, PDFString, PDFHexString, PDFNumber } from '../vendor/pdf-lib.esm.min.js';
import { load, viewGeom } from './pdfops.js';

const forge = globalThis.forge;
const SIG_BYTES = 12288; // room reserved in the file for the signature
const PLACEHOLDER = '**********';

const toBinary = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return s; };
const fromBinary = (s) => { const u8 = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i); return u8; };

/** Read a .p12/.pfx file. Returns { key, cert, chain, name, expires, selfSigned }. */
export function readDigitalId(bytes, password) {
  let p12;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(toBinary(bytes)), false, password || '');
  } catch (err) {
    throw new Error(/mac|password|invalid/i.test(String(err.message)) ? 'The password is wrong, or this is not a digital ID file.' : `This digital ID file could not be read (${err.message}).`);
  }
  const keyBags = [...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []), ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || [])];
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  const key = keyBags.map((b) => b.key).find(Boolean);
  if (!key) throw new Error('This digital ID has no usable private key. Only RSA keys are supported.');
  const certs = certBags.map((b) => b.cert).filter(Boolean);
  const cert = certs.find((c) => c.publicKey && c.publicKey.n && c.publicKey.n.compareTo(key.n) === 0);
  if (!cert) throw new Error('This digital ID has no certificate that matches its private key.');
  const cn = cert.subject.getField('CN');
  return {
    key, cert, chain: certs.filter((c) => c !== cert),
    name: cn ? cn.value : 'Unknown', expires: cert.validity.notAfter,
    expired: cert.validity.notAfter < new Date(), selfSigned: cert.isIssuer(cert),
  };
}

/** Create a new self-signed digital ID and return it as a password-protected .p12 file. */
export async function createDigitalId({ name, email, organisation, country, password, years = 5 }) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const key = forge.pki.privateKeyFromAsn1(forge.asn1.fromDer(toBinary(pkcs8)));
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.setRsaPublicKey(key.n, key.e);
  cert.serialNumber = `00${forge.util.bytesToHex(forge.random.getBytesSync(9))}`;
  cert.validity.notBefore = new Date(Date.now() - 3600e3);
  cert.validity.notAfter = new Date(Date.now() + years * 365.25 * 24 * 3600e3);
  const attrs = [{ name: 'commonName', value: name }];
  if (organisation) attrs.push({ name: 'organizationName', value: organisation });
  if (country) attrs.push({ name: 'countryName', value: country.toUpperCase().slice(0, 2) });
  if (email) attrs.push({ name: 'emailAddress', value: email });
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true, keyCertSign: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(key, forge.md.sha256.create());
  const asn1 = forge.pkcs12.toPkcs12Asn1(key, [cert], password, { algorithm: '3des', friendlyName: name });
  return fromBinary(forge.asn1.toDer(asn1).getBytes());
}

const pdfDate = (d) => d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const ascii = (s) => String(s).replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');

function findBytes(hay, needle, from = 0) {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * Sign finished PDF bytes with a digital ID. `where` is { pageIndex, x, y, w, h }
 * in view coordinates for a visible signature, or null for an invisible one.
 */
export async function signPdf(bytes, id, { reason = '', location = '', where = null, password = null } = {}) {
  const doc = await load(bytes, password);
  const ctx = doc.context;
  const now = new Date();

  const sig = ctx.obj({
    Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached',
    ByteRange: [0, PDFName.of(PLACEHOLDER), PDFName.of(PLACEHOLDER), PDFName.of(PLACEHOLDER)],
    Contents: PDFHexString.of('0'.repeat(SIG_BYTES * 2)),
    M: PDFString.fromDate(now), Name: PDFHexString.fromText(id.name),
  });
  if (reason) sig.set(PDFName.of('Reason'), PDFHexString.fromText(reason));
  if (location) sig.set(PDFName.of('Location'), PDFHexString.fromText(location));
  const sigRef = ctx.register(sig);

  const page = doc.getPage(where ? where.pageIndex : 0);
  let rect = [0, 0, 0, 0];
  let ap = null;
  if (where) {
    const g = viewGeom(page);
    const pt = (x, y) => [g.M[0] * x + g.M[2] * y + g.M[4], g.M[1] * x + g.M[3] * y + g.M[5]];
    const a = pt(where.x, where.y), b = pt(where.x + where.w, where.y + where.h);
    rect = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    const lines = [`Digitally signed by ${id.name}`, `Date: ${pdfDate(now)}`];
    if (reason) lines.push(`Reason: ${reason}`);
    if (location) lines.push(`Location: ${location}`);
    const { w, h } = where;
    const size = Math.max(5, Math.min(11, (h - 6) / (lines.length * 1.25), (w - 8) / (Math.max(...lines.map((l) => l.length)) * 0.5)));
    let content = `q 0.12 0.44 0.92 RG 0.8 w 0.4 0.4 ${w - 0.8} ${h - 0.8} re S Q BT /F1 ${size.toFixed(2)} Tf 0.1 0.14 0.2 rg ${(size * 1.25).toFixed(2)} TL 4 ${(h - 3).toFixed(2)} Td\n`;
    for (const l of lines) content += `T* (${ascii(l)}) Tj\n`;
    content += 'ET';
    const matrix = { 0: [1, 0, 0, 1, 0, 0], 90: [0, 1, -1, 0, 0, 0], 180: [-1, 0, 0, -1, 0, 0], 270: [0, -1, 1, 0, 0, 0] }[g.R];
    ap = ctx.register(ctx.flateStream(content, {
      Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, w, h], Matrix: matrix,
      Resources: { Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' } } },
    }));
  }

  const acro = doc.catalog.getOrCreateAcroForm();
  const existing = new Set(acro.getAllFields().map(([f]) => { try { return f.getFullyQualifiedName(); } catch { return ''; } }));
  let n = 1;
  while (existing.has(`Signature${n}`)) n++;
  const widget = ctx.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', Rect: rect, V: sigRef, T: PDFString.of(`Signature${n}`), F: 132, P: page.ref });
  if (ap) widget.set(PDFName.of('AP'), ctx.obj({ N: ap }));
  const widgetRef = ctx.register(widget);
  page.node.addAnnot(widgetRef);
  acro.addField(widgetRef);
  acro.dict.set(PDFName.of('SigFlags'), PDFNumber.of(3));

  doc.setModificationDate(now);
  const pdf = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });

  // Fill in which bytes the signature covers: everything except the signature itself.
  const enc = (s) => new TextEncoder().encode(s);
  const phAt = findBytes(pdf, enc(`/${PLACEHOLDER}`));
  if (phAt < 0) throw new Error('Signing failed: the signature slot was not found.');
  let brStart = phAt;
  while (brStart > 0 && pdf[brStart] !== 0x5b) brStart--;
  let brEnd = phAt;
  while (brEnd < pdf.length && pdf[brEnd] !== 0x5d) brEnd++;
  const cStart = findBytes(pdf, enc(`<${'0'.repeat(64)}`), 0);
  if (cStart < 0) throw new Error('Signing failed: the signature slot was not found.');
  const cEnd = findBytes(pdf, enc('>'), cStart) + 1;
  if (cEnd - cStart !== SIG_BYTES * 2 + 2) throw new Error('Signing failed: unexpected signature slot size.');
  const range = [0, cStart, cEnd, pdf.length - cEnd];
  const text = `[${range.join(' ')}]`;
  const slot = brEnd + 1 - brStart;
  if (text.length > slot) throw new Error('Signing failed: no room for the byte range.');
  pdf.set(enc(text.padEnd(slot, ' ')), brStart);

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(toBinary(pdf.subarray(0, cStart)) + toBinary(pdf.subarray(cEnd)));
  p7.addCertificate(id.cert);
  for (const c of id.chain || []) p7.addCertificate(c);
  p7.addSigner({
    key: id.key, certificate: id.cert, digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.signingTime, value: now },
      { type: forge.pki.oids.messageDigest },
    ],
  });
  p7.sign({ detached: true });
  const hex = forge.util.bytesToHex(forge.asn1.toDer(p7.toAsn1()).getBytes());
  if (hex.length > SIG_BYTES * 2) throw new Error('Signing failed: this digital ID has too many certificates.');
  pdf.set(enc(hex.padEnd(SIG_BYTES * 2, '0')), cStart + 1);
  return pdf;
}
