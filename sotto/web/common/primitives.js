// Thin wrappers over WebCrypto. The same code runs in browsers and in Node.
//
// Curve: NIST P-256 for both key agreement (ECDH) and signatures (ECDSA),
// because it is available in every WebCrypto implementation.
// Symmetric: AES-256-GCM, HKDF-SHA-256, HMAC-SHA-256.
//
// Public keys travel as 65-byte uncompressed points, private keys are stored
// as PKCS#8 so that account state can be serialised for backups.

import { concat, randomBytes } from './bytes.js';

const subtle = globalThis.crypto.subtle;

export const PUBLIC_KEY_BYTES = 65;
export const SIGNATURE_BYTES = 64;

const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };
const ECDSA_SIG = { name: 'ECDSA', hash: 'SHA-256' };

async function exportPair(pair) {
  const [pub, priv] = await Promise.all([
    subtle.exportKey('raw', pair.publicKey),
    subtle.exportKey('pkcs8', pair.privateKey),
  ]);
  return { pub: new Uint8Array(pub), priv: new Uint8Array(priv) };
}

/** @returns {Promise<{pub: Uint8Array, priv: Uint8Array}>} */
export async function generateDH() {
  return exportPair(await subtle.generateKey(ECDH, true, ['deriveBits']));
}

/** @returns {Promise<{pub: Uint8Array, priv: Uint8Array}>} */
export async function generateSigning() {
  return exportPair(await subtle.generateKey(ECDSA, true, ['sign', 'verify']));
}

/**
 * ECDH. Importing the peer key validates that the point is on the curve.
 * @param {Uint8Array} priv PKCS#8 @param {Uint8Array} pub raw point
 * @returns {Promise<Uint8Array>} 32 bytes
 */
export async function dh(priv, pub) {
  if (pub.length !== PUBLIC_KEY_BYTES) throw new Error('invalid public key');
  const [k, p] = await Promise.all([
    subtle.importKey('pkcs8', priv, ECDH, false, ['deriveBits']),
    subtle.importKey('raw', pub, ECDH, false, []),
  ]);
  return new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: p }, k, 256));
}

/** @param {Uint8Array} priv PKCS#8 @param {Uint8Array} data */
export async function sign(priv, data) {
  const k = await subtle.importKey('pkcs8', priv, ECDSA, false, ['sign']);
  return new Uint8Array(await subtle.sign(ECDSA_SIG, k, data));
}

/** Never throws: malformed keys or signatures simply verify as false. */
export async function verify(pub, sig, data) {
  try {
    if (pub.length !== PUBLIC_KEY_BYTES || sig.length !== SIGNATURE_BYTES) return false;
    const k = await subtle.importKey('raw', pub, ECDSA, false, ['verify']);
    return await subtle.verify(ECDSA_SIG, k, sig, data);
  } catch {
    return false;
  }
}

/** True when the bytes are a valid P-256 point. @param {Uint8Array} pub */
export async function isValidPublicKey(pub) {
  try {
    if (!(pub instanceof Uint8Array) || pub.length !== PUBLIC_KEY_BYTES) return false;
    await subtle.importKey('raw', pub, ECDH, false, []);
    return true;
  } catch {
    return false;
  }
}

/** @returns {Promise<Uint8Array>} */
export async function hkdf(ikm, salt, info, length) {
  const k = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, length * 8);
  return new Uint8Array(bits);
}

/** @returns {Promise<Uint8Array>} */
export async function hmac(key, data) {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', k, data));
}

/** @returns {Promise<Uint8Array>} */
export async function sha256(data) {
  return new Uint8Array(await subtle.digest('SHA-256', data));
}

/** @returns {Promise<Uint8Array>} */
export async function sha512(data) {
  return new Uint8Array(await subtle.digest('SHA-512', data));
}

const NONCE_BYTES = 12;
const EMPTY = new Uint8Array(0);

/**
 * AES-256-GCM with a fresh random nonce. Output is nonce || ciphertext || tag.
 * @param {Uint8Array} key 32 bytes
 */
export async function seal(key, plaintext, aad = EMPTY) {
  if (key.length !== 32) throw new Error('invalid key length');
  const iv = randomBytes(NONCE_BYTES);
  const k = await subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, k, plaintext);
  return concat(iv, new Uint8Array(ct));
}

/** Inverse of seal. Throws if the key, data or aad do not match. */
export async function open(key, sealed, aad = EMPTY) {
  if (key.length !== 32) throw new Error('invalid key length');
  if (sealed.length < NONCE_BYTES + 16) throw new Error('ciphertext too short');
  const k = await subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: sealed.subarray(0, NONCE_BYTES), additionalData: aad },
    k,
    sealed.subarray(NONCE_BYTES),
  );
  return new Uint8Array(pt);
}

/**
 * Stretches a passphrase into a 32-byte key (used only for backup files).
 * @param {string} passphrase @param {Uint8Array} salt @param {number} iterations
 */
export async function pbkdf2(passphrase, salt, iterations) {
  const k = await subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, k, 256);
  return new Uint8Array(bits);
}
