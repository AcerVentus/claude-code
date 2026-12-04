// Group state that can be checked by anyone who receives it.
//
// The server knows nothing about groups, so everything a client learns about
// one comes from other clients. To keep that from being forgeable:
//
//   * A group id is a hash of its creator's account id, the creator's signing
//     key and a random nonce. Nobody else can make a snapshot for that id that
//     names a different creator.
//   * The admin role passes down a chain of handovers that starts at the
//     creator. Each link is signed by the admin handing over and names the
//     next admin's id and signing key.
//   * Every snapshot (version, name, member list, admin) is signed by the
//     admin at the end of the chain. The one exception is the snapshot that
//     carries a new handover link: it is signed by the admin who is handing
//     over, and is only valid for the exact version named in the link.
//
// A snapshot therefore proves its own history, and it does not matter who
// relays it. What it cannot prove is that the keys in it belong to the
// accounts they are filed under: the receiver must check the signer and the
// admin against the keys it has pinned for those accounts (see applyGroup).

import { b64, b64url, concat, unb64, utf8 } from './bytes.js';
import { ID_RE } from './identity.js';
import { PUBLIC_KEY_BYTES, sha256, sign, SIGNATURE_BYTES, verify } from './primitives.js';

export const MAX_HANDOVERS = 16;
export const GROUP_NONCE_BYTES = 16;

/** @param {string} creatorId @param {Uint8Array} creatorSk @param {Uint8Array} nonce */
export async function groupId(creatorId, creatorSk, nonce) {
  const digest = await sha256(concat(utf8(`sotto-group-v1\n${creatorId}\n`), creatorSk, nonce));
  return b64url(digest.slice(0, 16));
}

function linkData(g, index, link) {
  return concat(utf8(`sotto-group-handover-v1\n${g}\n${index}\n${link.v}\n${link.to}\n`), unb64(link.sk));
}

function snapshotData(p) {
  return utf8(`sotto-group-snapshot-v1\n${JSON.stringify([p.g, p.v, p.name, p.members, p.admin, p.chain.length])}`);
}

/**
 * Signs a handover of the admin role.
 * @param {Uint8Array} skPriv the current admin's signing key
 * @param {string} g group id @param {number} index position in the chain
 * @param {{to: string, sk: string, v: number}} link next admin id, their signing key (base64), version
 */
export async function signHandover(skPriv, g, index, link) {
  return { to: link.to, sk: link.sk, v: link.v, sig: b64(await sign(skPriv, linkData(g, index, link))) };
}

/**
 * Signs a snapshot. `state` holds g, v, name, members, admin, nonce, creator
 * and chain; the result is the complete payload to send.
 */
export async function signSnapshot(skPriv, state) {
  const p = {
    t: 'group',
    g: state.g,
    v: state.v,
    name: state.name,
    members: [...state.members],
    admin: state.admin,
    nonce: state.nonce,
    creator: { id: state.creator.id, sk: state.creator.sk },
    chain: state.chain.map((l) => ({ to: l.to, sk: l.sk, v: l.v, sig: l.sig })),
  };
  p.sig = b64(await sign(skPriv, snapshotData(p)));
  return p;
}

/**
 * Checks a snapshot that already passed validatePayload().
 * @returns {Promise<{adminSk: string, signer: string, signerSk: string}>} the
 *   signing key (base64) the chain assigns to the admin, and the id and key
 *   of the account whose signature is on the snapshot
 * @throws when anything does not add up
 */
export async function verifySnapshot(p) {
  const creatorSk = unb64(p.creator.sk);
  if ((await groupId(p.creator.id, creatorSk, unb64(p.nonce))) !== p.g) throw new Error('group id does not match its creator');
  const holders = [{ id: p.creator.id, sk: p.creator.sk }];
  let lastVersion = 0;
  for (let i = 0; i < p.chain.length; i++) {
    const link = p.chain[i];
    if (link.v <= lastVersion || link.v > p.v) throw new Error('handover versions out of order');
    if (!(await verify(unb64(holders[i].sk), unb64(link.sig), linkData(p.g, i, link)))) throw new Error('bad handover signature');
    holders.push({ id: link.to, sk: link.sk });
    lastVersion = link.v;
  }
  const admin = holders[holders.length - 1];
  if (admin.id !== p.admin) throw new Error('admin is not the end of the handover chain');
  // The snapshot that introduces a handover is the previous admin's last act.
  const signer = p.chain.length > 0 && p.v === lastVersion ? holders[holders.length - 2] : admin;
  if (!(await verify(unb64(signer.sk), unb64(p.sig), snapshotData(p)))) throw new Error('bad snapshot signature');
  return { adminSk: admin.sk, signer: signer.id, signerSk: signer.sk };
}

const isId = (v) => typeof v === 'string' && ID_RE.test(v);
function bytesField(value, length) {
  let bytes;
  try {
    bytes = unb64(value);
  } catch {
    return false;
  }
  return bytes.length === length;
}

/** Shape check for the proof fields of a snapshot; returns them normalised or throws. */
export function validateGroupProof(p) {
  if (!bytesField(p.nonce, GROUP_NONCE_BYTES)) throw new Error('invalid payload: group nonce');
  if (!p.creator || typeof p.creator !== 'object' || !isId(p.creator.id) || !bytesField(p.creator.sk, PUBLIC_KEY_BYTES)) {
    throw new Error('invalid payload: group creator');
  }
  if (!Array.isArray(p.chain) || p.chain.length > MAX_HANDOVERS) throw new Error('invalid payload: group chain');
  const chain = p.chain.map((l) => {
    if (!l || typeof l !== 'object' || !isId(l.to) || !bytesField(l.sk, PUBLIC_KEY_BYTES) || !bytesField(l.sig, SIGNATURE_BYTES)) {
      throw new Error('invalid payload: group handover');
    }
    if (!Number.isSafeInteger(l.v) || l.v < 1) throw new Error('invalid payload: group handover');
    return { to: l.to, sk: l.sk, v: l.v, sig: l.sig };
  });
  if (!bytesField(p.sig, SIGNATURE_BYTES)) throw new Error('invalid payload: group signature');
  return { nonce: p.nonce, creator: { id: p.creator.id, sk: p.creator.sk }, chain, sig: p.sig };
}


