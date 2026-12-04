// The plaintext that travels inside an encrypted envelope.
//
// Everything a peer sends is validated here before the client acts on it, so
// the rest of the code can rely on shapes and sizes. Unknown fields are
// dropped; unknown message types are rejected (and then ignored by callers).

import { unb64 } from './bytes.js';
import { validateGroupProof } from './group.js';
import { cleanName, ID_RE, MAX_GROUP_MEMBERS, MAX_GROUP_NAME, MAX_TEXT_CHARS } from './identity.js';

export const MAX_RECEIPT_IDS = 200;
export const MAX_FILE_NAME = 200;

const isId = (v) => typeof v === 'string' && ID_RE.test(v);
const isUint = (v) => Number.isSafeInteger(v) && v >= 0;

function fail(why) {
  throw new Error(`invalid payload: ${why}`);
}

/** Makes a file name safe to show and to use as a download name. */
export function cleanFileName(name) {
  const cleaned = cleanName(String(name ?? '').replace(/[/\\:*?"<>|]/g, '_'), MAX_FILE_NAME);
  return cleaned === null || /^\.+$/.test(cleaned) ? 'file' : cleaned;
}

function attachment(a) {
  if (!a || typeof a !== 'object') fail('attachment');
  if (!isId(a.blob)) fail('attachment blob');
  let key;
  try {
    key = unb64(a.key);
  } catch {
    fail('attachment key');
  }
  if (key.length !== 32) fail('attachment key');
  if (!isUint(a.size) || a.size === 0) fail('attachment size');
  const mime = typeof a.mime === 'string' && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(a.mime) && a.mime.length <= 100
    ? a.mime.toLowerCase()
    : 'application/octet-stream';
  const out = { blob: a.blob, key: a.key, name: cleanFileName(a.name), mime, size: a.size };
  if (isUint(a.w) && isUint(a.h) && a.w > 0 && a.h > 0 && a.w <= 30000 && a.h <= 30000) {
    out.w = a.w;
    out.h = a.h;
  }
  return out;
}

/**
 * @param {unknown} p decoded JSON from a peer
 * @returns a normalised payload object; throws on anything malformed
 */
export function validatePayload(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) fail('not an object');
  const g = p.g === undefined || p.g === null ? null : isId(p.g) ? p.g : fail('group id');
  switch (p.t) {
    case 'msg': {
      if (!isId(p.id)) fail('id');
      if (!isUint(p.ts)) fail('timestamp');
      const out = { t: 'msg', id: p.id, ts: p.ts, g, text: null, att: null, re: null };
      if (p.text !== undefined && p.text !== null) {
        if (typeof p.text !== 'string' || p.text.length === 0 || p.text.length > MAX_TEXT_CHARS) fail('text');
        out.text = p.text;
      }
      if (p.att !== undefined && p.att !== null) out.att = attachment(p.att);
      if (out.text === null && out.att === null) fail('empty message');
      if (p.re !== undefined && p.re !== null) {
        if (typeof p.re !== 'object' || !isId(p.re.id) || !isId(p.re.from)) fail('reply reference');
        out.re = { id: p.re.id, from: p.re.from };
      }
      return out;
    }
    case 'receipt': {
      if (p.k !== 'delivered' && p.k !== 'read') fail('receipt kind');
      if (!Array.isArray(p.ids) || p.ids.length === 0 || p.ids.length > MAX_RECEIPT_IDS || !p.ids.every(isId)) {
        fail('receipt ids');
      }
      return { t: 'receipt', k: p.k, ids: [...new Set(p.ids)], g };
    }
    case 'group': {
      if (g === null) fail('group id');
      if (!isUint(p.v) || p.v < 1) fail('group version');
      const name = cleanName(p.name, MAX_GROUP_NAME);
      if (name === null) fail('group name');
      if (!Array.isArray(p.members) || p.members.length === 0 || p.members.length > MAX_GROUP_MEMBERS) fail('members');
      if (!p.members.every(isId) || new Set(p.members).size !== p.members.length) fail('members');
      if (!isId(p.admin) || !p.members.includes(p.admin)) fail('admin');
      // The proof fields are only checked for shape here; verifySnapshot()
      // checks what they prove.
      return { t: 'group', g, v: p.v, name, members: [...p.members], admin: p.admin, ...validateGroupProof(p) };
    }
    case 'leave':
      if (g === null) fail('group id');
      return { t: 'leave', g };
    case 'sync':
      // "Send me the current state of this group."
      if (g === null) fail('group id');
      return { t: 'sync', g };
    case 'out':
      // From a group's admin: "you are not a member of this group."
      if (g === null) fail('group id');
      return { t: 'out', g };
    case 'delete':
      if (!isId(p.id)) fail('id');
      return { t: 'delete', id: p.id, g };
    case 'reset':
      return { t: 'reset' };
    default:
      return fail('unknown type');
  }
}
