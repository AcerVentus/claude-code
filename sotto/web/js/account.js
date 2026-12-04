// Creating an account, generating prekeys, and encrypted backups.

import { b64, concat, fromUtf8, randomBytes, readU32, u32, unb64, utf8 } from '../common/bytes.js';
import {
  cleanDisplayName,
  ID_RE,
  identityKeySigData,
  MAX_DISPLAY_NAME,
  registerProofData,
  signedPrekeySigData,
  USERNAME_RE,
} from '../common/identity.js';
import { generateDH, generateSigning, open, pbkdf2, seal, sign } from '../common/primitives.js';
import { ApiError } from './api.js';
import { BACKUP_STORES } from './db.js';

export const ONE_TIME_PREKEY_BATCH = 60;

/** @returns a signed prekey record as stored locally (all keys base64) */
export async function makeSignedPrekey(id, signingPriv, now = Date.now()) {
  const pair = await generateDH();
  const sig = await sign(signingPriv, signedPrekeySigData(id, pair.pub));
  return { id, pub: b64(pair.pub), priv: b64(pair.priv), sig: b64(sig), createdAt: now };
}

/** @returns `count` one-time prekey records with consecutive ids starting at `firstId` */
export async function makeOneTimePrekeys(firstId, count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const pair = await generateDH();
    out.push({ id: firstId + i, pub: b64(pair.pub), priv: b64(pair.priv) });
  }
  return out;
}

const publicPrekey = (k) => ({ id: k.id, pub: k.pub });
const publicSignedPrekey = (k) => ({ id: k.id, pub: k.pub, sig: k.sig });

/**
 * Generates fresh keys and stores them locally as a pending registration.
 * Nothing is sent to the server yet; see finishRegistration.
 */
export async function prepareRegistration(db, { username, displayName, inviteCode = '' }) {
  if (!USERNAME_RE.test(username)) throw new ApiError(400, 'bad-username');
  const name = cleanDisplayName(displayName);
  if (name === null) throw new ApiError(400, 'bad-display-name');
  const ik = await generateDH();
  const sk = await generateSigning();
  const spk = await makeSignedPrekey(1, sk.priv);
  const opks = await makeOneTimePrekeys(1, ONE_TIME_PREKEY_BATCH);
  const pending = {
    username,
    displayName: name,
    inviteCode,
    ik: { pub: b64(ik.pub), priv: b64(ik.priv) },
    sk: { pub: b64(sk.pub), priv: b64(sk.priv) },
    ikSig: b64(await sign(sk.priv, identityKeySigData(ik.pub))),
    proof: b64(await sign(sk.priv, registerProofData(username, ik.pub, sk.pub))),
  };
  await db.batch([
    { store: 'signedPrekeys', clear: true },
    { store: 'oneTimePrekeys', clear: true },
    { store: 'signedPrekeys', put: spk },
    ...opks.map((k) => ({ store: 'oneTimePrekeys', put: k })),
    { store: 'kv', key: 'nextOneTimePrekeyId', put: ONE_TIME_PREKEY_BATCH + 1 },
    { store: 'kv', key: 'pendingRegistration', put: pending },
  ]);
  return pending;
}

/**
 * Sends a pending registration to the server and, once accepted, turns it
 * into the local account. Safe to call again after a crash or a lost
 * response: the server treats a repeat with the same keys as a retry.
 * @returns the account, or null when there is nothing pending
 */
export async function finishRegistration(db, api) {
  const pending = await db.get('kv', 'pendingRegistration');
  if (!pending) return null;
  const [spks, opks] = await Promise.all([db.getAll('signedPrekeys'), db.getAll('oneTimePrekeys')]);
  const spk = spks[0];
  const result = await api.register({
    username: pending.username,
    displayName: pending.displayName,
    inviteCode: pending.inviteCode,
    ik: pending.ik.pub,
    sk: pending.sk.pub,
    ikSig: pending.ikSig,
    proof: pending.proof,
    spk: { id: spk.id, pub: spk.pub, sig: spk.sig },
    opks: opks.map(publicPrekey),
  });
  if (typeof result.id !== 'string' || !ID_RE.test(result.id)) throw new ApiError(502, 'bad-response');
  const account = {
    id: result.id,
    username: pending.username,
    displayName: pending.displayName,
    ik: pending.ik,
    sk: pending.sk,
    ikSig: pending.ikSig,
    epoch: Number.isInteger(result.epoch) ? result.epoch : 1,
    createdAt: Date.now(),
  };
  await db.batch([
    { store: 'kv', key: 'account', put: account },
    { store: 'kv', del: 'pendingRegistration' },
  ]);
  return account;
}

/** Forgets a pending registration (for example when the username turned out to be taken). */
export async function discardRegistration(db) {
  await db.batch([
    { store: 'kv', del: 'pendingRegistration' },
    { store: 'signedPrekeys', clear: true },
    { store: 'oneTimePrekeys', clear: true },
  ]);
}

// --------------------------------------------------------------------- backup

const MAGIC = utf8('SOTTOBK1');
const SALT_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 4 + SALT_BYTES;
export const BACKUP_ITERATIONS = 600_000;
export const MIN_PASSPHRASE = 8;

/**
 * Encrypts a database dump with a key derived from the passphrase.
 * Layout: magic(8) || iterations(u32) || salt(16) || AES-GCM(nonce || ciphertext).
 * The header is authenticated as associated data.
 */
export async function encryptBackup(dump, passphrase, iterations = BACKUP_ITERATIONS) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) throw new ApiError(400, 'weak-passphrase');
  const salt = randomBytes(SALT_BYTES);
  const header = concat(MAGIC, u32(iterations), salt);
  const key = await pbkdf2(passphrase, salt, iterations);
  const body = await seal(key, utf8(JSON.stringify({ v: 1, stores: dump })), header);
  return concat(header, body);
}

/** @returns the database dump; throws ApiError "bad-backup" or "bad-passphrase" */
export async function decryptBackup(bytes, passphrase) {
  if (!(bytes instanceof Uint8Array) || bytes.length < HEADER_BYTES + 28) throw new ApiError(400, 'bad-backup');
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) throw new ApiError(400, 'bad-backup');
  }
  const iterations = readU32(bytes, MAGIC.length);
  if (iterations < 1 || iterations > 10_000_000) throw new ApiError(400, 'bad-backup');
  const header = bytes.subarray(0, HEADER_BYTES);
  const key = await pbkdf2(passphrase, header.subarray(MAGIC.length + 4), iterations);
  let plain;
  try {
    plain = await open(key, bytes.subarray(HEADER_BYTES), header);
  } catch {
    throw new ApiError(400, 'bad-passphrase');
  }
  let parsed;
  try {
    parsed = JSON.parse(fromUtf8(plain));
  } catch {
    throw new ApiError(400, 'bad-backup');
  }
  const stores = parsed && parsed.v === 1 ? parsed.stores : null;
  if (!stores || typeof stores !== 'object') throw new ApiError(400, 'bad-backup');
  for (const name of BACKUP_STORES) {
    if (stores[name] !== undefined && !Array.isArray(stores[name])) throw new ApiError(400, 'bad-backup');
  }
  const account = (stores.kv ?? []).find((entry) => Array.isArray(entry) && entry[0] === 'account')?.[1];
  if (!account || typeof account.id !== 'string' || !ID_RE.test(account.id) || !account.sk?.priv || !account.ik?.priv) {
    throw new ApiError(400, 'bad-backup');
  }
  try {
    unb64(account.sk.priv);
    unb64(account.ik.priv);
  } catch {
    throw new ApiError(400, 'bad-backup');
  }
  return stores;
}

/**
 * Restores a backup into an empty local database and makes this device the
 * account's only active one. Any other copy of the account is locked out by
 * the server from this moment on.
 * @returns the restored account
 */
export async function restoreBackup(db, api, bytes, passphrase) {
  const stores = await decryptBackup(bytes, passphrase);
  const entry = stores.kv.find((e) => e[0] === 'account');
  const account = entry[1];

  // The device that made the backup has kept publishing prekeys since; this
  // one does not hold their private halves. Start over with fresh ones, with
  // ids taken from the clock so they cannot collide with anything older.
  const now = Date.now();
  const seconds = Math.floor(now / 1000);
  const spk = await makeSignedPrekey(seconds, unb64(account.sk.priv), now);
  const nextId = stores.kv.find((e) => e[0] === 'nextOneTimePrekeyId');
  const firstId = Math.max(Number.isInteger(nextId?.[1]) ? nextId[1] : 1, seconds);
  const opks = await makeOneTimePrekeys(firstId, ONE_TIME_PREKEY_BATCH);

  api.setAccount(account);
  let claimed;
  try {
    claimed = await api.claim({ spk: publicSignedPrekey(spk), opks: opks.map(publicPrekey) });
  } catch (e) {
    api.setAccount(null);
    throw e;
  }
  account.epoch = claimed.epoch;
  stores.signedPrekeys = [...(stores.signedPrekeys ?? []), [spk.id, spk]];
  stores.oneTimePrekeys = [...(stores.oneTimePrekeys ?? []), ...opks.map((k) => [k.id, k])];
  stores.kv = stores.kv.filter((e) => e[0] !== 'nextOneTimePrekeyId');
  stores.kv.push(['nextOneTimePrekeyId', firstId + ONE_TIME_PREKEY_BATCH]);

  // The secure sessions in a backup are a snapshot of the past: the device
  // that made it has usually moved them on since. Keep them for reading
  // anything still in flight, but never send on them again, and ask every
  // peer to start a fresh session so that their next message can be read.
  stores.sessions = (stores.sessions ?? []).map(([key, rec]) => [
    key,
    { ...rec, list: (rec.list ?? []).map((session) => ({ ...session, stale: true })) },
  ]);
  stores.tasks = [...(stores.tasks ?? [])];
  for (const [, rec] of stores.sessions) {
    if (typeof rec.peer === 'string' && ID_RE.test(rec.peer)) {
      stores.tasks.push([null, { type: 'control', reset: true, createdAt: now, items: [{ to: rec.peer, payload: { t: 'reset' } }] }]);
    }
  }
  // Groups may have changed since the backup too: ask the other members for
  // the current state. What they send back is signed, so it need not be
  // taken on trust.
  for (const [, conv] of stores.conversations ?? []) {
    if (conv?.type !== 'group' || conv.group?.status !== 'active') continue;
    const items = (conv.group.members ?? [])
      .filter((id) => id !== account.id && typeof id === 'string' && ID_RE.test(id))
      .map((to) => ({ to, payload: { t: 'sync', g: conv.group.id } }));
    if (items.length > 0) stores.tasks.push([null, { type: 'control', createdAt: now, items }]);
  }
  await db.restore(stores);
  api.setAccount(account);
  return account;
}
