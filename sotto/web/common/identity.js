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

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
// Letters that render as nothing: Hangul fillers and the blank braille cell.
const BLANK_LETTERS = /[\u115f\u1160\u3164\uffa0\u2800]/g;
// Marks that change nothing visible: the combining grapheme joiner, the
// Mongolian vowel separator and the text-style variation selectors.
const INVISIBLE_MARKS = /[\u034f\u180e\ufe00-\ufe0e]/g;
const FORMAT = /\p{Cf}/u;
const ZERO_WIDTH_JOINER = '\u200d';
const PICTOGRAPH = /\p{Extended_Pictographic}/u;
const BEFORE_JOINER = /[\p{Extended_Pictographic}\ufe0f\u{1f3fb}-\u{1f3ff}]/u;

/**
 * Drops format characters: zero-width characters, direction controls, tags.
 * A zero-width joiner stays only where it glues two emoji into one.
 */
function withoutFormatCharacters(text) {
  const chars = [...text];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (!FORMAT.test(c)) out += c;
    else if (c === ZERO_WIDTH_JOINER && i > 0 && BEFORE_JOINER.test(chars[i - 1]) && i + 1 < chars.length && PICTOGRAPH.test(chars[i + 1])) out += c;
  }
  return out;
}

/**
 * Makes a name safe to show: no control characters, no invisible or
 * direction-changing characters that could make one name pass for another,
 * single spaces. Returns null when nothing visible is left or it is too long.
 */
export function cleanName(value, max) {
  if (typeof value !== 'string') return null;
  const s = withoutFormatCharacters(value.normalize('NFC').replace(CONTROL, ' ').replace(BLANK_LETTERS, ' ').replace(INVISIBLE_MARKS, ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (!/[\p{L}\p{N}\p{S}\p{P}]/u.test(s) || [...s].length > max) return null;
  return s;
}

/**
 * A person's display name. The app calls the user "You" and marks their own
 * entry in lists with "(you)", so nobody's name may read like either.
 */
export function cleanDisplayName(value) {
  const s = cleanName(value, MAX_DISPLAY_NAME);
  return s === null || /^you$|\(you\)$/i.test(s) ? null : s;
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
 * mode "claim" (restoring a backup) asks the server to start a new epoch;
 * mode "delete" authorises deleting the account, and nothing else.
 */
export function authData(mode, userId, epoch, nonce) {
  if (mode !== 'login' && mode !== 'claim' && mode !== 'delete') throw new Error('invalid auth mode');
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
