// Password protection: opening encrypted PDFs and encrypting on export.
import { PDFDocument, PDFDict, PDFArray, PDFStream, PDFRawStream, PDFString, PDFHexString, PDFNumber, PDFBool, PDFPageLeaf, N, PdfError, loadDoc, saveDoc } from './lib.js';
import { PDFCatalog, PDFPageTree } from '@cantoo/pdf-lib';

/** Cheap check that never throws: does this file carry an /Encrypt dictionary? */
export async function inspectEncryption(bytes) {
  let raw;
  try {
    raw = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch (e) {
    throw new PdfError(`This file could not be read as a PDF: ${e?.message || e}`, 'parse');
  }
  if (!raw.isEncrypted) return { encrypted: false };
  const enc = raw.context.lookup(raw.context.trailerInfo.Encrypt);
  let permissions = null;
  let encryptMetadata = true;
  if (enc instanceof PDFDict) {
    const p = enc.lookup(N('P'));
    if (p instanceof PDFNumber) permissions = permissionsFromFlags(p.asNumber());
    if (enc.lookup(N('EncryptMetadata')) === PDFBool.False) encryptMetadata = false;
  }
  return { encrypted: true, permissions, encryptMetadata, infoRef: raw.context.trailerInfo.Info || null, raw };
}

/** True when a stream is stored unencrypted inside an otherwise encrypted file. */
function storedInClear(stream, encryptMetadata) {
  const dict = stream.dict;
  if (!encryptMetadata && dict.lookup(N('Type')) === N('Metadata')) return true;
  let filter = dict.lookup(N('Filter'));
  let parms = dict.lookup(N('DecodeParms'));
  if (filter instanceof PDFArray) { filter = filter.lookup(0); parms = parms instanceof PDFArray ? parms.lookup(0) : undefined; }
  if (filter !== N('Crypt')) return false;
  const name = parms instanceof PDFDict ? parms.lookup(N('Name')) : undefined;
  return name === undefined || name === N('Identity');
}

/** PDF permission bits (ISO 32000-1 table 22) to the option object used when encrypting. */
export function permissionsFromFlags(flags) {
  const bit = (n) => (flags & (1 << (n - 1))) !== 0;
  return {
    printing: bit(3) ? (bit(12) ? 'highResolution' : 'lowResolution') : false,
    modifying: bit(4),
    copying: bit(5),
    annotating: bit(6),
    fillingForms: bit(9),
    contentAccessibility: bit(10),
    documentAssembly: bit(11),
  };
}

export const FULL_PERMISSIONS = Object.freeze({
  printing: 'highResolution', modifying: true, copying: true, annotating: true,
  fillingForms: true, contentAccessibility: true, documentAssembly: true,
});

/**
 * Decrypt a password-protected PDF into plain bytes.
 * Throws PdfError('password') when the password is wrong.
 */
export async function decryptPdf(bytes, password) {
  const info = await inspectEncryption(bytes);
  if (!info.encrypted) return { bytes, permissions: null };
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { password: password ?? '', updateMetadata: false });
  } catch (e) {
    if (/password/i.test(String(e?.message))) throw new PdfError('Incorrect password.', 'password');
    throw new PdfError(`This protected PDF could not be opened: ${e?.message || e}`, 'parse');
  }
  // The parser loses the trailer's /Info reference when the cross-reference
  // table is a stream; restore it so title/author survive decryption.
  const ctx = doc.context;
  if (!ctx.trailerInfo.Info && info.infoRef && ctx.lookup(info.infoRef) instanceof PDFDict) {
    ctx.trailerInfo.Info = info.infoRef;
  }
  // Streams that the file stores unencrypted (metadata when /EncryptMetadata is
  // false, identity crypt filters) must keep their original bytes.
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream) || !storedInClear(obj, info.encryptMetadata)) continue;
    const original = info.raw.context.lookup(ref);
    if (original instanceof PDFRawStream) ctx.assign(ref, PDFRawStream.of(obj.dict, original.contents));
  }
  delete ctx.trailerInfo.Encrypt;
  const out = await saveDoc(doc, { touch: false });
  return { bytes: out, permissions: info.permissions };
}

function encryptStringsIn(obj, fn) {
  const fix = (v) => {
    if (v instanceof PDFString || v instanceof PDFHexString) {
      const enc = fn(v.asBytes());
      return PDFHexString.of(Array.from(enc, (b) => b.toString(16).padStart(2, '0')).join(''));
    }
    if (v instanceof PDFDict || v instanceof PDFArray) encryptStringsIn(v, fn);
    return v;
  };
  if (obj instanceof PDFDict) {
    for (const [k, v] of obj.entries()) { const nv = fix(v); if (nv !== v) obj.set(k, nv); }
  } else if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) { const v = obj.get(i); const nv = fix(v); if (nv !== v) obj.set(i, nv); }
  }
}

/**
 * Encrypt with AES-256. Returns new bytes; the input bytes are not modified.
 * `userPassword` may be empty (opens freely, restrictions enforced via owner password).
 */
export async function encryptPdf(bytes, { userPassword = '', ownerPassword, permissions = FULL_PERMISSIONS } = {}) {
  if (!ownerPassword) throw new PdfError('An owner password is required to protect a PDF.', 'password');
  const doc = await loadDoc(bytes);
  const ctx = doc.context;
  doc.encrypt({ userPassword, ownerPassword, permissions: { ...permissions } });
  // The writer encrypts streams (including object streams) but writes a few
  // object kinds outside object streams and leaves their strings in the clear,
  // which readers would then mis-decrypt. Encrypt those strings here.
  const security = ctx.security;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (ref === ctx.trailerInfo.Encrypt) continue;
    const standalone = obj instanceof PDFStream || obj instanceof PDFCatalog || obj instanceof PDFPageTree
      || obj instanceof PDFPageLeaf || ref.generationNumber !== 0
      || (obj instanceof PDFDict && obj.lookup(N('Type')) === N('Sig'));
    if (!standalone) continue;
    const fn = security.getEncryptFn(ref.objectNumber, ref.generationNumber);
    encryptStringsIn(obj instanceof PDFStream ? obj.dict : obj, fn);
  }
  return doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
}
