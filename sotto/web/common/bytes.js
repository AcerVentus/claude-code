// Byte helpers shared by the browser client, the server and the tests.
// Everything here works on Uint8Array and has no dependencies.

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** @param {string} s */
export function utf8(s) {
  return encoder.encode(s);
}

/** Decodes UTF-8 and throws on malformed input. @param {Uint8Array} b */
export function fromUtf8(b) {
  return decoder.decode(b);
}

/** @param {...Uint8Array} parts */
export function concat(...parts) {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** Standard base64 with padding. @param {Uint8Array} bytes */
export function b64(bytes) {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * Strict base64 decode: rejects anything that is not canonical padded base64.
 * @param {string} s
 */
export function unb64(s) {
  if (typeof s !== 'string' || !B64_RE.test(s)) throw new Error('invalid base64');
  const bin = atob(s);
  // Unused trailing bits must be zero, so every byte string has exactly one
  // encoding and encoded keys can be compared as text.
  if (s.endsWith('=') && btoa(bin.slice(s.endsWith('==') ? -1 : -2)) !== s.slice(-4)) throw new Error('invalid base64');
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** URL-safe base64 without padding. @param {Uint8Array} bytes */
export function b64url(bytes) {
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** @param {number} n */
export function randomBytes(n) {
  const out = new Uint8Array(n);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** A random 128-bit identifier, 22 URL-safe characters. */
export function randomId() {
  return b64url(randomBytes(16));
}

/** Big-endian unsigned 32-bit. @param {number} n */
export function u32(n) {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error('u32 out of range');
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}

/** @param {Uint8Array} b @param {number} off */
export function readU32(b, off) {
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(off);
}

/** Comparison that does not exit early. @param {Uint8Array} a @param {Uint8Array} b */
export function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Lexicographic byte comparison. @param {Uint8Array} a @param {Uint8Array} b */
export function compare(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

const PAD_BLOCK = 128;

/**
 * Pads to a multiple of 128 bytes (0x80 then zeros) so ciphertext length
 * reveals only a coarse size bucket.
 * @param {Uint8Array} data
 */
export function pad(data) {
  const total = Math.ceil((data.length + 1) / PAD_BLOCK) * PAD_BLOCK;
  const out = new Uint8Array(total);
  out.set(data);
  out[data.length] = 0x80;
  return out;
}

/** @param {Uint8Array} data */
export function unpad(data) {
  if (data.length === 0 || data.length % PAD_BLOCK !== 0) throw new Error('invalid padding');
  let i = data.length - 1;
  while (i >= 0 && data[i] === 0) i--;
  if (i < 0 || data[i] !== 0x80) throw new Error('invalid padding');
  return data.subarray(0, i);
}
