// Account identity: the byte strings that get signed, fingerprints, and the
// validation rules that the client and the server must agree on.

import { compare, concat, u32, utf8 } from './bytes.js';
import { sha256, sha512 } from './primitives.js';

export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
export const ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const MAX_DISPLAY_NAME = 40;
export const MAX_GROUP_NAME = 60;
export const MAX_GROUP_MEMBERS = 64;
export const MAX_TEXT_CHARS = 8000;

/** Trims and collapses whitespace; returns null when the result is unusable. */
export function cleanName(value, max) {
  if (typeof value !== 'string') return null;
  // Strip control and bidi-override characters that could be used to spoof names.
  const s = value
    .replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length === 0 || [...s].length > max) return null;
  return s;
}

/** What the signing key signs to vouch for the account's key-agreement key. */
export function identityKeySigData(ikPub) {
  return concat(utf8('sotto-ik-v1'), ikPub);
}

/** What the signing key signs to vouch for a signed prekey. */
export function signedPrekeySigData(id, pub) {
  return concat(utf8('sotto-spk-v1'), u32(id), pub);
}

/** Proof of possession sent with a registration. */
export function registerProofData(username, ikPub, skPub) {
  return concat(utf8(`sotto-register-v1\n${username}\n`), ikPub, skPub);
}

/**
 * What a client signs to obtain an access token.
 * mode "login" binds the device epoch the client believes is current;
 * mode "claim" (restoring a backup) asks the server to start a new epoch.
 */
export function authData(mode, userId, epoch, nonce) {
  if (mode !== 'login' && mode !== 'claim') throw new Error('invalid auth mode');
  const e = mode === 'claim' ? '*' : String(epoch);
  return concat(utf8(`sotto-auth-v1\n${mode}\n${userId}\n${e}\n`), nonce);
}

/** 32-byte fingerprint of an account's public identity. */
export async function fingerprint(ikPub, skPub) {
  return sha256(concat(utf8('sotto-fp-v1'), skPub, ikPub));
}

/**
 * A 60-digit number that is the same for both participants of a chat and
 * changes if either identity changes. Compared out of band to rule out a
 * machine-in-the-middle.
 * @returns {Promise<string>} twelve groups of five digits separated by spaces
 */
export async function safetyNumber(fpA, fpB) {
  const [lo, hi] = compare(fpA, fpB) <= 0 ? [fpA, fpB] : [fpB, fpA];
  const digest = await sha512(concat(utf8('sotto-sn-v1'), lo, hi));
  const groups = [];
  for (let i = 0; i < 12; i++) {
    let n = 0;
    for (let j = 0; j < 5; j++) n = n * 256 + digest[i * 5 + j];
    groups.push(String(n % 100000).padStart(5, '0'));
  }
  return groups.join(' ');
}
