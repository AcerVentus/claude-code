// Password protection: opening encrypted PDFs and encrypting on export.
import { PDFDocument, PDFDict, PDFArray, PDFStream, PDFRawStream, PDFString, PDFHexString, PDFNumber, PDFBool, PDFPageLeaf, N, PdfError, loadDoc, saveDoc } from './lib.js';
import { PDFCatalog, PDFPageTree } from '@cantoo/pdf-lib';
import forge from 'node-forge';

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

/* ---------- which password was it? ---------- */

const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);
const bin = (bytes) => { let out = ''; for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192)); return out; };
const u8 = (binary) => Uint8Array.from(binary, (c) => c.charCodeAt(0));
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const digest = (kind, data) => u8(forge.md[kind].create().update(bin(data)).digest().getBytes());
const same = (a, b, n) => { for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false; return a.length >= n && b.length >= n; };

function rc4(key, data) {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = new Uint8Array(data.length);
  for (let n = 0, i = 0, j = 0; n < data.length; n++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]];
    out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const padded = (pw) => cat(pw.subarray(0, 32), PAD).subarray(0, 32);
const legacyBytes = (password) => Uint8Array.from(password, (c) => c.charCodeAt(0) & 255);
function modernBytes(password) {
  let bytes;
  try { bytes = new TextEncoder().encode(password); } catch { bytes = legacyBytes(password); }
  return bytes.subarray(0, 127);
}

/** ISO 32000-1 algorithms 2, 4 and 5: is `pw` (bytes) the user password? Revisions 2 to 4. */
function legacyUserMatch(e, pw) {
  const p = new Uint8Array(4); new DataView(p.buffer).setInt32(0, e.P | 0, true);
  let key = digest('md5', cat(padded(pw), e.O.subarray(0, 32), p, e.id, e.R >= 4 && !e.encryptMetadata ? Uint8Array.of(255, 255, 255, 255) : new Uint8Array(0)));
  const n = e.R === 2 ? 5 : e.length / 8;
  if (e.R >= 3) for (let i = 0; i < 50; i++) key = digest('md5', key.subarray(0, n));
  key = key.subarray(0, n);
  if (e.R === 2) return same(rc4(key, PAD), e.U, 32);
  let check = rc4(key, digest('md5', cat(PAD, e.id)));
  for (let i = 1; i <= 19; i++) check = rc4(key.map((b) => b ^ i), check);
  return same(check, e.U, 16);
}

/** ISO 32000-1 algorithm 7: the user password hidden in /O, given the owner password. Revisions 2 to 4. */
function legacyUserFromOwner(e, ownerPw) {
  let key = digest('md5', padded(ownerPw));
  const n = e.R === 2 ? 5 : e.length / 8;
  if (e.R >= 3) for (let i = 0; i < 50; i++) key = digest('md5', key);
  key = key.subarray(0, n);
  let out = e.O.subarray(0, 32);
  if (e.R === 2) out = rc4(key, out);
  else for (let i = 19; i >= 0; i--) out = rc4(key.map((b) => b ^ i), out);
  // Strip the standard padding to get the password itself back.
  for (let len = 0; len <= 32; len++) if (same(out.subarray(len), PAD, 32 - len)) return out.subarray(0, len);
  return out;
}

/** ISO 32000-2 algorithm 2.B (revision 6) and its revision 5 predecessor. */
function modernHash(R, pw, salt, udata) {
  let k = digest('sha256', cat(pw, salt, udata));
  if (R < 6) return k;
  for (let round = 0; ; round++) {
    const block = cat(pw, k, udata);
    const k1 = new Uint8Array(block.length * 64);
    for (let i = 0; i < 64; i++) k1.set(block, i * block.length);
    const cipher = forge.cipher.createCipher('AES-CBC', bin(k.subarray(0, 16)));
    cipher.start({ iv: bin(k.subarray(16, 32)) });
    cipher.update(forge.util.createBuffer(bin(k1)));
    cipher.finish(() => true); // the input is block-aligned: no padding
    const enc = u8(cipher.output.getBytes());
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += enc[i];
    k = digest(['sha256', 'sha384', 'sha512'][sum % 3], enc);
    if (round >= 63 && enc[enc.length - 1] <= round - 31) break;
  }
  return k.subarray(0, 32);
}

/**
 * Tell which password of an encrypted file `password` is, given that the file
 * opens with it. Returns { role: 'user' | 'owner' | 'both', userPassword }:
 * userPassword is the password that opens the file when it is known (for an
 * owner password this is only recoverable from older encryption), else null.
 */
export function passwordRole(info, password) {
  const fallback = { role: 'both', userPassword: password };
  try {
    const raw = info.raw;
    const enc = raw.context.lookup(raw.context.trailerInfo.Encrypt);
    const str = (k) => { const v = enc.lookup(N(k)); return v instanceof PDFString || v instanceof PDFHexString ? v.asBytes() : null; };
    const numv = (k, d) => { const v = enc.lookup(N(k)); return v instanceof PDFNumber ? v.asNumber() : d; };
    const ids = raw.context.lookup(raw.context.trailerInfo.ID);
    const id0 = ids instanceof PDFArray ? ids.lookup(0) : null;
    const e = {
      R: numv('R', 0), V: numv('V', 0), P: numv('P', 0), length: numv('Length', 40), O: str('O'), U: str('U'),
      id: id0 instanceof PDFString || id0 instanceof PDFHexString ? id0.asBytes() : new Uint8Array(0),
      encryptMetadata: info.encryptMetadata,
    };
    if (!e.O || !e.U) return fallback;
    if (e.V === 4 && !enc.lookup(N('Length'))) e.length = 128;
    if (e.R >= 5) {
      if (e.U.length < 48 || e.O.length < 48) return fallback;
      const pw = e.R === 6 ? modernBytes(password) : legacyBytes(password).subarray(0, 127);
      const isUser = same(modernHash(e.R, pw, e.U.subarray(32, 40), new Uint8Array(0)), e.U, 32);
      const isOwner = same(modernHash(e.R, pw, e.O.subarray(32, 40), e.U.subarray(0, 48)), e.O, 32);
      if (isUser) return { role: isOwner ? 'both' : 'user', userPassword: password };
      return isOwner ? { role: 'owner', userPassword: null } : fallback;
    }
    if (e.R < 2 || e.length % 8 !== 0 || e.length < 40 || e.length > 128) return fallback;
    const pw = legacyBytes(password);
    const hidden = legacyUserFromOwner(e, pw);
    const isOwner = legacyUserMatch(e, hidden);
    if (legacyUserMatch(e, pw)) return { role: isOwner ? 'both' : 'user', userPassword: password };
    if (!isOwner) return fallback;
    return { role: 'owner', userPassword: bin(hidden) };
  } catch {
    return fallback;
  }
}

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
  return { bytes: out, permissions: info.permissions, ...(password ? passwordRole(info, password) : { role: null, userPassword: '' }) };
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
