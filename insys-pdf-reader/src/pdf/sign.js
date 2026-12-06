// Certificate-based (PKCS#7 detached) digital signatures: signing, digital ID
// creation and integrity verification.
import forge from 'node-forge';
import { StandardFonts } from '@cantoo/pdf-lib';
import {
  PDFDocument, PDFDict, PDFArray, PDFRef, PDFNumber, PDFHexString, PDFString, PDFName,
  N, PdfError, pageBox, pageRotation, pdfDate, textString, decodeText, fmt, concatBytes,
} from './lib.js';

const PLACEHOLDER = '**********';
const latin1 = (bytes, start = 0, end = bytes.length) => {
  let s = '';
  for (let i = start; i < end; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(end, i + 0x8000)));
  return s;
};
const toBytes = (binary) => {
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
};

// forge keeps UTF8String/BMPString name values as raw bytes; decode for display.
function nameValue(attr) {
  if (!attr) return '';
  const raw = String(attr.value ?? '');
  try {
    if (attr.valueTagClass === forge.asn1.Type.UTF8) return forge.util.decodeUtf8(raw);
    if (attr.valueTagClass === forge.asn1.Type.BMPSTRING) {
      let out = '';
      for (let i = 0; i + 1 < raw.length; i += 2) out += String.fromCharCode((raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1));
      return out;
    }
  } catch { /* fall through to the raw value */ }
  return raw;
}

function describeCert(cert) {
  const sub = (short) => nameValue(cert.subject.getField(short));
  return {
    commonName: sub('CN') || sub('O') || sub('E') || 'Unknown signer',
    organization: sub('O'),
    email: sub('E'),
    issuer: nameValue(cert.issuer.getField('CN')) || nameValue(cert.issuer.getField('O')),
    selfSigned: cert.subject.hash === cert.issuer.hash,
    notBefore: cert.validity.notBefore,
    notAfter: cert.validity.notAfter,
    serial: cert.serialNumber,
  };
}

// forge re-encodes certificates from parsed fields when writing a signature,
// which corrupts names holding non-ASCII UTF-8. Remember each certificate's
// original ASN.1 so the signature can embed it byte-for-byte.
const ORIGINAL_ASN1 = new WeakMap();
function withCertCapture(fn) {
  const original = forge.pki.certificateFromAsn1;
  forge.pki.certificateFromAsn1 = function capture(obj, ...rest) {
    const copy = forge.asn1.copy(obj);
    const cert = original.call(this, obj, ...rest);
    ORIGINAL_ASN1.set(cert, copy);
    return cert;
  };
  try { return fn(); } finally { forge.pki.certificateFromAsn1 = original; }
}

/** Read a .p12/.pfx digital ID. Throws PdfError with a user-facing message. */
export function parseP12(p12Bytes, password) {
  let p12;
  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(latin1(p12Bytes)));
    p12 = withCertCapture(() => forge.pkcs12.pkcs12FromAsn1(asn1, false, password || ''));
  } catch (e) {
    const msg = String(e?.message || e);
    if (/mac could not be verified|Invalid password|PKCS#12 MAC/i.test(msg)) throw new PdfError('Incorrect password for this digital ID.', 'password');
    throw new PdfError(`This file could not be read as a digital ID (.p12/.pfx): ${msg}`, 'p12');
  }
  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || []),
  ];
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  const keyBag = keyBags.find((b) => b.key);
  if (!keyBag) {
    throw new PdfError(keyBags.length
      ? 'This digital ID uses a key type that is not supported (only RSA keys can be used).'
      : 'This digital ID does not contain a private key.', 'p12');
  }
  const key = keyBag.key;
  const certs = certBags.map((b) => b.cert).filter(Boolean);
  const cert = certs.find((c) => c.publicKey?.n && c.publicKey.n.compareTo(key.n) === 0 && c.publicKey.e.compareTo(key.e) === 0);
  if (!cert) throw new PdfError('This digital ID does not contain a certificate matching its private key.', 'p12');
  // Order the rest of the chain issuer-after-subject where possible.
  const chain = [cert];
  const rest = certs.filter((c) => c !== cert);
  let cur = cert;
  for (let i = 0; i < certs.length; i++) {
    const next = rest.find((c) => !chain.includes(c) && c.subject.hash === cur.issuer.hash);
    if (!next) break;
    chain.push(next); cur = next;
  }
  for (const c of rest) if (!chain.includes(c)) chain.push(c);
  return { key, cert, chain, info: describeCert(cert) };
}

/** Create a self-signed digital ID and return it as a password-protected .p12. */
export async function createDigitalId({ commonName, organization = '', email = '', country = '', years = 5, password, bits = 2048 }) {
  if (!commonName || !commonName.trim()) throw new PdfError('A name is required for the digital ID.', 'p12');
  if (!password) throw new PdfError('A password is required to protect the digital ID.', 'p12');
  const keys = await new Promise((resolve, reject) => {
    forge.pki.rsa.generateKeyPair({ bits, workers: -1 }, (err, kp) => (err ? reject(err) : resolve(kp)));
  });
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = `00${forge.util.bytesToHex(forge.random.getBytesSync(15))}`;
  const now = new Date();
  cert.validity.notBefore = new Date(now.getTime() - 5 * 60 * 1000);
  cert.validity.notAfter = new Date(now.getTime());
  cert.validity.notAfter.setFullYear(now.getFullYear() + Math.max(1, Math.min(30, years | 0)));
  const utf8 = forge.asn1.Type.UTF8;
  const attrs = [{ shortName: 'CN', value: commonName.trim(), valueTagClass: utf8 }];
  if (organization.trim()) attrs.push({ shortName: 'O', value: organization.trim(), valueTagClass: utf8 });
  if (/^[A-Za-z]{2}$/.test(country.trim())) attrs.push({ shortName: 'C', value: country.trim().toUpperCase() });
  if (email.trim()) attrs.push({ shortName: 'E', value: email.trim() });
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des', friendlyName: commonName.trim() });
  const p12Bytes = toBytes(forge.asn1.toDer(p12Asn1).getBytes());
  return { p12Bytes, info: parseP12(p12Bytes, password).info };
}

function usesXrefStream(bytes) {
  const tail = latin1(bytes, Math.max(0, bytes.length - 2048));
  const m = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail);
  if (!m) return false;
  const at = parseInt(m[1], 10);
  return latin1(bytes, at, Math.min(bytes.length, at + 4)) !== 'xref';
}

function existingFieldNames(doc) {
  const names = new Set();
  const acro = doc.catalog.lookup(N('AcroForm'));
  const walk = (ref, prefix, depth) => {
    const d = doc.context.lookup(ref);
    if (!(d instanceof PDFDict) || depth > 50) return;
    const t = decodeText(d.lookup(N('T')));
    const full = t !== undefined ? (prefix ? `${prefix}.${t}` : t) : prefix;
    if (t !== undefined) names.add(full);
    const kids = d.lookup(N('Kids'));
    if (kids instanceof PDFArray) for (const k of kids.asArray()) walk(k, full, depth + 1);
  };
  if (acro instanceof PDFDict) {
    const fields = acro.lookup(N('Fields'));
    if (fields instanceof PDFArray) for (const f of fields.asArray()) walk(f, '', 0);
  }
  return names;
}

/** Appearance for a visible signature: optional signature image + signer details. */
async function buildAppearance(doc, { w, h, rot, image, lines }) {
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const charset = new Set(font.getCharacterSet());
  const clean = (s) => Array.from(String(s)).map((ch) => (charset.has(ch.codePointAt(0)) ? ch : '?')).join('');
  const xobjects = {};
  let ops = '';
  const pad = Math.min(4, w * 0.04, h * 0.1);
  let textX = pad;
  let textW = w - 2 * pad;
  if (image) {
    const img = image.mime === 'image/jpeg' ? await doc.embedJpg(image.bytes) : await doc.embedPng(image.bytes);
    const areaW = lines.length ? (w - 2 * pad) * 0.45 : w - 2 * pad;
    const areaH = h - 2 * pad;
    const s = Math.min(areaW / img.width, areaH / img.height);
    const iw = img.width * s; const ih = img.height * s;
    ops += `q ${fmt(iw)} 0 0 ${fmt(ih)} ${fmt(pad + (areaW - iw) / 2)} ${fmt(pad + (areaH - ih) / 2)} cm /Img Do Q\n`;
    xobjects.Img = img.ref;
    if (lines.length) { textX = pad + areaW + pad; textW = w - textX - pad; }
  }
  if (lines.length && textW > 4) {
    const text = lines.map((l) => ({ ...l, str: clean(l.text) }));
    const lineGap = 1.25;
    let size = Math.min(11, (h - 2 * pad) / (text.length * lineGap));
    const widest = (sz) => Math.max(...text.map((l) => (l.bold ? bold : font).widthOfTextAtSize(l.str, sz)));
    if (widest(size) > textW) size *= textW / widest(size);
    size = Math.max(size, 1);
    const blockH = text.length * size * lineGap;
    let y = h - pad - Math.max(0, (h - 2 * pad - blockH) / 2) - size * 0.95;
    ops += 'BT 0 0 0 rg\n';
    let prevY = 0; let first = true;
    for (const l of text) {
      ops += `/${l.bold ? 'FB' : 'FR'} ${fmt(size)} Tf ${first ? `${fmt(textX)} ${fmt(y)}` : `0 ${fmt(y - prevY)}`} Td ${(l.bold ? bold : font).encodeText(l.str).toString()} Tj\n`;
      prevY = y; first = false; y -= size * lineGap;
    }
    ops += 'ET\n';
  }
  const rad = (rot * Math.PI) / 180;
  const c = Math.round(Math.cos(rad)); const s = Math.round(Math.sin(rad));
  const stream = ctx.flateStream(ops, {
    Type: 'XObject', Subtype: 'Form', FormType: 1,
    BBox: [0, 0, w, h],
    Matrix: [c, s, -s, c, 0, 0],
    Resources: { Font: { FR: font.ref, FB: bold.ref }, XObject: xobjects, ProcSet: ['PDF', 'Text', 'ImageC'] },
  });
  return ctx.register(stream);
}

/**
 * Digitally sign `bytes` with the given digital ID. The signature is appended
 * as an incremental update, so earlier signatures in the file stay valid.
 *
 * appearance: null for an invisible signature, or
 *   { pageIndex, rect: [x1, y1, x2, y2] (PDF user space), image?: {bytes, mime}, showDetails?: boolean }
 */
export async function signPdf(bytes, { p12Bytes, password, id = null, reason = '', location = '', contact = '', name = '', date = new Date(), appearance = null }) {
  const { key, chain, info } = id || parseP12(p12Bytes, password);
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { forIncrementalUpdate: true, updateMetadata: false });
  } catch (e) {
    if (/encrypted/i.test(String(e?.message))) throw new PdfError('Remove password protection before adding a digital signature.', 'encrypted');
    throw new PdfError(`This PDF could not be prepared for signing: ${e?.message || e}`, 'parse');
  }
  const ctx = doc.context;
  const snapshot = doc.takeSnapshot();
  const signerName = name || info.commonName;
  const reserve = 8192 + chain.reduce((n, c) => n + forge.asn1.toDer(forge.pki.certificateToAsn1(c)).length(), 0);

  const sigDict = ctx.obj({
    Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached',
    ByteRange: [PDFNumber.of(0), N(PLACEHOLDER), N(PLACEHOLDER), N(PLACEHOLDER)],
    Contents: PDFHexString.of('0'.repeat(reserve * 2)),
    M: PDFString.of(pdfDate(date)),
    Name: textString(signerName),
  });
  if (reason) sigDict.set(N('Reason'), textString(reason));
  if (location) sigDict.set(N('Location'), textString(location));
  if (contact) sigDict.set(N('ContactInfo'), textString(contact));
  const sigRef = ctx.register(sigDict);

  const pages = doc.getPages();
  const page = pages[appearance ? appearance.pageIndex : 0];
  if (!page) throw new PdfError('The page chosen for the signature does not exist.', 'sign');
  let rect = [0, 0, 0, 0];
  let apRef = null;
  if (appearance) {
    const [x1, y1, x2, y2] = appearance.rect;
    rect = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
    const rot = pageRotation(page.node);
    const bw = rect[2] - rect[0]; const bh = rect[3] - rect[1];
    if (bw < 1 || bh < 1) throw new PdfError('The signature box is too small.', 'sign');
    const [w, h] = rot % 180 === 0 ? [bw, bh] : [bh, bw];
    const lines = [];
    if (appearance.showDetails !== false) {
      const p = (n) => String(n).padStart(2, '0');
      lines.push({ text: 'Digitally signed by' }, { text: signerName, bold: true });
      lines.push({ text: `Date: ${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())} ${p(date.getUTCHours())}:${p(date.getUTCMinutes())} UTC` });
      if (reason) lines.push({ text: `Reason: ${reason}` });
      if (location) lines.push({ text: `Location: ${location}` });
    }
    apRef = await buildAppearance(doc, { w, h, rot, image: appearance.image || null, lines });
  }

  const taken = existingFieldNames(doc);
  let n = 1;
  while (taken.has(`Signature${n}`)) n++;
  const widget = ctx.obj({
    Type: 'Annot', Subtype: 'Widget', FT: 'Sig',
    Rect: rect, V: sigRef, T: PDFString.of(`Signature${n}`),
    F: appearance ? 132 : 134, // Print + Locked (+ Hidden when invisible)
    P: page.ref,
  });
  if (apRef) widget.set(N('AP'), ctx.obj({ N: apRef }));
  const widgetRef = ctx.register(widget);

  // Page /Annots: write a fresh direct array so shared/indirect arrays are untouched.
  const annots = page.node.lookup(N('Annots'));
  const list = annots instanceof PDFArray ? annots.asArray().slice() : [];
  list.push(widgetRef);
  page.node.set(N('Annots'), ctx.obj(list));
  snapshot.markRefForSave(page.ref);

  // AcroForm
  const acroRaw = doc.catalog.get(N('AcroForm'));
  let acro = doc.catalog.lookup(N('AcroForm'));
  if (!(acro instanceof PDFDict)) {
    acro = ctx.obj({ Fields: [] });
    doc.catalog.set(N('AcroForm'), acro);
    snapshot.markRefForSave(ctx.trailerInfo.Root);
  } else if (acroRaw instanceof PDFRef) {
    snapshot.markRefForSave(acroRaw);
  } else {
    snapshot.markRefForSave(ctx.trailerInfo.Root);
  }
  const fields = acro.lookup(N('Fields'));
  const fieldList = fields instanceof PDFArray ? fields.asArray().slice() : [];
  fieldList.push(widgetRef);
  acro.set(N('Fields'), ctx.obj(fieldList));
  acro.set(N('SigFlags'), PDFNumber.of(3));

  const increment = await doc.saveIncremental(snapshot, { useObjectStreams: usesXrefStream(bytes) });
  const out = concatBytes(bytes, increment);

  // Locate the placeholder inside the appended section only.
  const tail = latin1(out, bytes.length);
  const brMatch = new RegExp(`/ByteRange\\s*\\[\\s*0\\s+/\\*{10}\\s+/\\*{10}\\s+/\\*{10}\\s*\\]`).exec(tail);
  if (!brMatch) throw new PdfError('Internal error: signature placeholder not found.', 'sign');
  const brStart = bytes.length + brMatch.index;
  const contentsIdx = tail.indexOf(`/Contents <${'0'.repeat(64)}`, 0);
  if (contentsIdx < 0) throw new PdfError('Internal error: signature contents not found.', 'sign');
  const cStart = bytes.length + contentsIdx + '/Contents '.length; // position of '<'
  const cEnd = cStart + reserve * 2 + 2; // position after '>'
  if (out[cStart] !== 0x3c || out[cEnd - 1] !== 0x3e) throw new PdfError('Internal error: signature contents malformed.', 'sign');
  const range = [0, cStart, cEnd, out.length - cEnd];
  let brText = `/ByteRange [${range.join(' ')}]`;
  if (brText.length > brMatch[0].length) throw new PdfError('Internal error: byte range does not fit.', 'sign');
  brText = brText.padEnd(brMatch[0].length, ' ');
  for (let i = 0; i < brText.length; i++) out[brStart + i] = brText.charCodeAt(i);

  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(latin1(out, 0, cStart) + latin1(out, cEnd));
  for (const c of chain) p7.addCertificate(c);
  p7.addSigner({
    key, certificate: chain[0], digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.signingTime, value: date },
      { type: forge.pki.oids.messageDigest },
    ],
  });
  p7.sign({ detached: true });
  const der = forge.asn1.toDer(withOriginalCertificates(p7.toAsn1(), chain)).getBytes();
  if (der.length > reserve) throw new PdfError('Internal error: signature larger than reserved space.', 'sign');
  const hex = forge.util.bytesToHex(der).padEnd(reserve * 2, '0');
  for (let i = 0; i < hex.length; i++) out[cStart + 1 + i] = hex.charCodeAt(i);
  return out;
}

/** Swap forge's re-encoded certificates and issuer name for the original bytes. */
function withOriginalCertificates(contentInfo, chain) {
  const { Class, Type } = forge.asn1;
  const originals = chain.map((c) => ORIGINAL_ASN1.get(c));
  if (originals.some((o) => !o)) return contentInfo; // certificate was not loaded from a file
  const signedData = contentInfo.value[1].value[0];
  const certs = signedData.value.find((v) => v.tagClass === Class.CONTEXT_SPECIFIC && v.type === 0);
  const signerInfos = signedData.value[signedData.value.length - 1];
  if (!certs || signerInfos.tagClass !== Class.UNIVERSAL || signerInfos.type !== Type.SET) throw new PdfError('Internal error: unexpected signature structure.', 'sign');
  certs.value = originals;
  const tbs = originals[0].value[0];
  const hasVersion = tbs.value[0].tagClass === Class.CONTEXT_SPECIFIC;
  const issuerAndSerial = signerInfos.value[0].value[1];
  issuerAndSerial.value[0] = tbs.value[hasVersion ? 3 : 2];
  issuerAndSerial.value[1] = tbs.value[hasVersion ? 1 : 0];
  return contentInfo;
}

async function digest(algorithm, data) {
  const md = forge.md[algorithm].create();
  for (let i = 0; i < data.length; i += 1 << 20) md.update(latin1(data, i, Math.min(data.length, i + (1 << 20))));
  return md.digest().getBytes();
}

/**
 * Inspect the digital signatures in a PDF and check their cryptographic
 * integrity. This does NOT establish who the signer really is (no trust-chain
 * or revocation checking).
 */
export async function verifySignatures(bytes) {
  let doc;
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true }); } catch { return []; }
  const ctx = doc.context;
  const acro = doc.catalog.lookup(N('AcroForm'));
  if (!(acro instanceof PDFDict)) return [];
  const results = [];
  const seen = new Set();
  const walk = async (ref, inheritedFT, depth) => {
    const d = ctx.lookup(ref);
    if (!(d instanceof PDFDict) || seen.has(d) || depth > 50) return;
    seen.add(d);
    const ft = d.lookup(N('FT')) || inheritedFT;
    const kids = d.lookup(N('Kids'));
    if (kids instanceof PDFArray) for (const k of kids.asArray()) await walk(k, ft, depth + 1);
    const v = d.lookup(N('V'));
    if (ft !== N('Sig') || !(v instanceof PDFDict)) return;
    results.push(await verifyOne(bytes, d, v));
  };
  const fields = acro.lookup(N('Fields'));
  if (fields instanceof PDFArray) for (const f of fields.asArray()) await walk(f, undefined, 0);
  return results;
}

async function verifyOne(bytes, field, sig) {
  const res = {
    field: decodeText(field.lookup(N('T'))) || '',
    name: decodeText(sig.lookup(N('Name'))) || '',
    reason: decodeText(sig.lookup(N('Reason'))) || '',
    location: decodeText(sig.lookup(N('Location'))) || '',
    date: decodeText(sig.lookup(N('M'))) || '',
    subFilter: sig.lookup(N('SubFilter')) instanceof PDFName ? sig.lookup(N('SubFilter')).decodeText() : '',
    signer: null, status: 'unknown', detail: '', coversWholeDocument: false,
  };
  try {
    const br = sig.lookup(N('ByteRange'));
    const contents = sig.lookup(N('Contents'));
    if (!(br instanceof PDFArray) || br.size() !== 4 || !(contents instanceof PDFHexString || contents instanceof PDFString)) {
      res.detail = 'The signature has no usable byte range.'; return res;
    }
    const [a, b, c, d] = br.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : NaN));
    if ([a, b, c, d].some((x) => !Number.isInteger(x) || x < 0) || a !== 0 || c < a + b || c + d > bytes.length) {
      res.status = 'invalid'; res.detail = 'The signed byte range is not valid for this file.'; return res;
    }
    res.coversWholeDocument = c + d === bytes.length;
    if (!/^adbe\.pkcs7\.detached$|^ETSI\.CAdES\.detached$/.test(res.subFilter)) {
      res.detail = `Signature format "${res.subFilter}" cannot be checked by this app.`; return res;
    }
    const signed = concatBytes(bytes.subarray(a, a + b), bytes.subarray(c, c + d));
    const msg = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(forge.util.createBuffer(latin1(contents.asBytes())), { strict: false, parseAllBytes: false }));
    const cap = msg.rawCapture;
    const mdName = (forge.pki.oids[forge.asn1.derToOid(cap.digestAlgorithm)] || '').toLowerCase();
    const sigAlgNode = Array.isArray(cap.signatureAlgorithm) ? cap.signatureAlgorithm[0]?.value : cap.signatureAlgorithm;
    const sigAlg = (sigAlgNode && forge.pki.oids[forge.asn1.derToOid(sigAlgNode)]) || '';
    const serial = forge.util.bytesToHex(cap.serial);
    const cert = msg.certificates.find((x) => x.serialNumber.replace(/^0+/, '') === serial.replace(/^0+/, '')) || msg.certificates[0];
    if (cert) res.signer = describeCert(cert);
    if (!forge.md[mdName] || !cert || !cert.publicKey?.n || !/^(rsaEncryption|sha\d+WithRSAEncryption)$/.test(sigAlg)) {
      res.detail = 'This signature uses an algorithm this app cannot check.'; return res;
    }
    const attrs = cap.authenticatedAttributes;
    if (!attrs || !attrs.length) { res.detail = 'This signature has no signed attributes and cannot be checked.'; return res; }
    const attrOf = (oid) => attrs.find((at) => forge.asn1.derToOid(at.value[0].value) === oid);
    const mdAttr = attrOf(forge.pki.oids.messageDigest);
    const contentDigest = await digest(mdName, signed);
    const digestOk = !!mdAttr && mdAttr.value[1].value[0].value === contentDigest;
    const set = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs);
    const md = forge.md[mdName].create();
    md.update(forge.asn1.toDer(set).getBytes());
    let sigOk = false;
    try { sigOk = cert.publicKey.verify(md.digest().getBytes(), cap.signature); } catch { sigOk = false; }
    if (digestOk && sigOk) {
      res.status = 'intact';
      res.detail = res.coversWholeDocument
        ? 'The document has not been changed since this signature was applied.'
        : 'The signed part of the document is unchanged, but content was added to the file afterwards.';
    } else {
      res.status = 'invalid';
      res.detail = digestOk ? 'The signature value does not match the signer\'s certificate.' : 'The document was changed after it was signed.';
    }
  } catch (e) {
    res.detail = `The signature could not be checked: ${e?.message || e}`;
  }
  return res;
}
