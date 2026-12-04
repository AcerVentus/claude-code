// Pairwise secure sessions: an X3DH-style handshake followed by a Double
// Ratchet, built from the primitives in primitives.js.
//
// See docs/PROTOCOL.md for the full description. In short:
//
//   * Every account has a long-term ECDH identity key (IK) and a signing key.
//   * The responder publishes a signed prekey (SPK) and one-time prekeys (OPK).
//   * The initiator combines DH(IK_a, SPK_b), DH(EK_a, IK_b), DH(EK_a, SPK_b)
//     and, when available, DH(EK_a, OPK_b) into a shared secret.
//   * From there on each message is encrypted under a fresh key, and the keys
//     are ratcheted so that a later compromise does not reveal earlier
//     messages and the session heals after a compromise.
//
// Session state is a plain JSON-safe object. encrypt() and decrypt() never
// mutate their input: they return a new state that the caller persists only
// once the operation has succeeded.

import { b64, concat, randomBytes, readU32, u32, unb64, utf8 } from './bytes.js';
import { dh, generateDH, hkdf, hmac, open, PUBLIC_KEY_BYTES, seal, verify } from './primitives.js';
import { signedPrekeySigData } from './identity.js';

export const MAX_SKIP = 1000;
const MAX_STORED_SKIPPED = 2000;

const VERSION = 1;
const SID_BYTES = 16;
const HEADER_BYTES = 1 + SID_BYTES + PUBLIC_KEY_BYTES + 4 + 4;
const ZERO_SALT = new Uint8Array(32);
const X3DH_PREFIX = new Uint8Array(32).fill(0xff);
const INFO_X3DH = utf8('sotto-x3dh-v1');
const INFO_RATCHET = utf8('sotto-ratchet-v1');
const AD_PREFIX = utf8('sotto-ad-v1');

export class SessionError extends Error {
  /** @param {string} code */
  constructor(code, message) {
    super(message || code);
    this.name = 'SessionError';
    this.code = code;
  }
}

// ---------------------------------------------------------------- wire format

function encodeHeader(sid, dhPub, pn, n) {
  return concat(new Uint8Array([VERSION]), sid, dhPub, u32(pn), u32(n));
}

/** @param {Uint8Array} bytes */
export function decodeHeader(bytes) {
  if (bytes.length !== HEADER_BYTES || bytes[0] !== VERSION) {
    throw new SessionError('malformed', 'bad header');
  }
  const dhOff = 1 + SID_BYTES;
  const numOff = dhOff + PUBLIC_KEY_BYTES;
  return {
    sid: b64(bytes.subarray(1, dhOff)),
    dh: b64(bytes.subarray(dhOff, numOff)),
    pn: readU32(bytes, numOff),
    n: readU32(bytes, numOff + 4),
  };
}

function isUint(v) {
  return Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
}

/**
 * Parses and validates the JSON wire form of an encrypted message.
 * @param {string} text
 * @returns {{header: Uint8Array, sid: string, dh: string, pn: number, n: number,
 *            c: Uint8Array, pk: null | {ek: Uint8Array, spk: number, opk: number | null}}}
 */
export function parseMessage(text) {
  let m;
  try {
    m = JSON.parse(text);
  } catch {
    throw new SessionError('malformed', 'not json');
  }
  if (!m || typeof m !== 'object' || m.v !== VERSION) throw new SessionError('malformed', 'bad version');
  let header, c;
  try {
    header = unb64(m.h);
    c = unb64(m.c);
  } catch {
    throw new SessionError('malformed', 'bad encoding');
  }
  const fields = decodeHeader(header);
  let pk = null;
  if (m.pk !== undefined) {
    const p = m.pk;
    if (!p || typeof p !== 'object' || !isUint(p.spk) || !(p.opk === null || isUint(p.opk))) {
      throw new SessionError('malformed', 'bad prekey info');
    }
    let ek;
    try {
      ek = unb64(p.ek);
    } catch {
      throw new SessionError('malformed', 'bad encoding');
    }
    if (ek.length !== PUBLIC_KEY_BYTES) throw new SessionError('malformed', 'bad ephemeral key');
    pk = { ek, spk: p.spk, opk: p.opk };
  }
  return { header, ...fields, c, pk };
}

// ----------------------------------------------------------------------- KDFs

async function kdfRoot(rk, dhOut) {
  const out = await hkdf(dhOut, rk, INFO_RATCHET, 64);
  return [out.slice(0, 32), out.slice(32)];
}

const CHAIN_STEP = new Uint8Array([2]);
const CHAIN_MESSAGE = new Uint8Array([1]);

/** @returns {Promise<[Uint8Array, Uint8Array]>} [next chain key, message key] */
async function kdfChain(ck) {
  const [next, mk] = await Promise.all([hmac(ck, CHAIN_STEP), hmac(ck, CHAIN_MESSAGE)]);
  return [next, mk];
}

async function x3dhSecret(sid, dhs) {
  return hkdf(concat(X3DH_PREFIX, ...dhs), ZERO_SALT, concat(INFO_X3DH, sid), 32);
}

function associatedData(initiator, responder) {
  return concat(AD_PREFIX, initiator.ik, initiator.sk, responder.ik, responder.sk);
}

// ------------------------------------------------------------------ handshake

/**
 * Starts a session towards a peer from their published prekey bundle.
 *
 * @param {object} p
 * @param {{ik: {pub: Uint8Array, priv: Uint8Array}, sk: {pub: Uint8Array}}} p.self
 * @param {{ik: Uint8Array, sk: Uint8Array}} p.peer  the peer's *pinned* identity
 * @param {{spk: {id: number, pub: Uint8Array, sig: Uint8Array},
 *          opk: null | {id: number, pub: Uint8Array}}} p.bundle
 * @param {number} [p.now]
 */
export async function initiateSession({ self, peer, bundle, now = Date.now() }) {
  const { spk, opk } = bundle;
  if (!isUint(spk.id) || (opk && !isUint(opk.id))) throw new SessionError('bad-bundle', 'bad prekey id');
  if (!(await verify(peer.sk, spk.sig, signedPrekeySigData(spk.id, spk.pub)))) {
    throw new SessionError('bad-bundle', 'signed prekey signature does not verify');
  }
  const ek = await generateDH();
  let dhs;
  try {
    dhs = [await dh(self.ik.priv, spk.pub), await dh(ek.priv, peer.ik), await dh(ek.priv, spk.pub)];
    if (opk) dhs.push(await dh(ek.priv, opk.pub));
  } catch {
    throw new SessionError('bad-bundle', 'invalid key in bundle');
  }
  const sid = randomBytes(SID_BYTES);
  const secret = await x3dhSecret(sid, dhs);
  const ratchetKey = await generateDH();
  const [rk, cks] = await kdfRoot(secret, await dh(ratchetKey.priv, spk.pub));
  return {
    v: VERSION,
    sid: b64(sid),
    ad: b64(associatedData({ ik: self.ik.pub, sk: self.sk.pub }, peer)),
    rk: b64(rk),
    dhs: { pub: b64(ratchetKey.pub), priv: b64(ratchetKey.priv) },
    dhr: b64(spk.pub),
    cks: b64(cks),
    ckr: null,
    ns: 0,
    nr: 0,
    pn: 0,
    skipped: [],
    pending: { ek: b64(ek.pub), spk: spk.id, opk: opk ? opk.id : null },
    createdAt: now,
  };
}

/**
 * Builds the responder side of a session from the prekey information carried
 * by an initiator's first message. The result can decrypt that message; it
 * cannot encrypt until it has done so.
 *
 * @param {object} p
 * @param {{ik: {pub: Uint8Array, priv: Uint8Array}, sk: {pub: Uint8Array}}} p.self
 * @param {{ik: Uint8Array, sk: Uint8Array}} p.peer  the peer's pinned identity
 * @param {string} p.sid  base64 session id from the message header
 * @param {Uint8Array} p.ek  initiator's ephemeral public key
 * @param {{pub: Uint8Array, priv: Uint8Array}} p.spk  our signed prekey that was used
 * @param {null | {priv: Uint8Array}} p.opk  our one-time prekey that was used, if any
 * @param {number} [p.now]
 */
export async function acceptSession({ self, peer, sid, ek, spk, opk, now = Date.now() }) {
  let dhs;
  try {
    dhs = [await dh(spk.priv, peer.ik), await dh(self.ik.priv, ek), await dh(spk.priv, ek)];
    if (opk) dhs.push(await dh(opk.priv, ek));
  } catch {
    throw new SessionError('malformed', 'invalid key in handshake');
  }
  const secret = await x3dhSecret(unb64(sid), dhs);
  return {
    v: VERSION,
    sid,
    ad: b64(associatedData(peer, { ik: self.ik.pub, sk: self.sk.pub })),
    rk: b64(secret),
    dhs: { pub: b64(spk.pub), priv: b64(spk.priv) },
    dhr: null,
    cks: null,
    ckr: null,
    ns: 0,
    nr: 0,
    pn: 0,
    skipped: [],
    pending: null,
    createdAt: now,
  };
}

// -------------------------------------------------------------------- ratchet

function clone(state) {
  return JSON.parse(JSON.stringify(state));
}

/**
 * Encrypts one message.
 * @param {object} state @param {Uint8Array} plaintext
 * @returns {Promise<{state: object, message: string}>} new state and JSON wire message
 */
export async function encrypt(state, plaintext) {
  if (state.cks === null) throw new SessionError('not-ready', 'session cannot send yet');
  const s = clone(state);
  const [next, mk] = await kdfChain(unb64(s.cks));
  const header = encodeHeader(unb64(s.sid), unb64(s.dhs.pub), s.pn, s.ns);
  const c = await seal(mk, plaintext, concat(unb64(s.ad), header));
  s.cks = b64(next);
  s.ns += 1;
  const message = { v: VERSION, h: b64(header), c: b64(c) };
  if (s.pending) message.pk = { ...s.pending };
  return { state: s, message: JSON.stringify(message) };
}

async function skipTo(s, until) {
  if (until - s.nr > MAX_SKIP) throw new SessionError('too-many-skipped');
  let ck = unb64(s.ckr);
  while (s.nr < until) {
    const [next, mk] = await kdfChain(ck);
    s.skipped.push([`${s.dhr}|${s.nr}`, b64(mk)]);
    ck = next;
    s.nr += 1;
  }
  s.ckr = b64(ck);
  if (s.skipped.length > MAX_STORED_SKIPPED) {
    s.skipped.splice(0, s.skipped.length - MAX_STORED_SKIPPED);
  }
}

async function dhRatchet(s, theirPub) {
  let received, sent, fresh;
  try {
    received = await dh(unb64(s.dhs.priv), unb64(theirPub));
    fresh = await generateDH();
    sent = await dh(fresh.priv, unb64(theirPub));
  } catch {
    throw new SessionError('malformed', 'invalid ratchet key');
  }
  s.pn = s.ns;
  s.ns = 0;
  s.nr = 0;
  s.dhr = theirPub;
  let rk = unb64(s.rk);
  let ckr, cks;
  [rk, ckr] = await kdfRoot(rk, received);
  [rk, cks] = await kdfRoot(rk, sent);
  s.rk = b64(rk);
  s.ckr = b64(ckr);
  s.cks = b64(cks);
  s.dhs = { pub: b64(fresh.pub), priv: b64(fresh.priv) };
}

async function openOrThrow(mk, c, aad) {
  try {
    return await open(mk, c, aad);
  } catch {
    throw new SessionError('auth', 'message failed authentication');
  }
}

/**
 * Decrypts one message produced by encrypt() on the other side.
 * Throws SessionError and leaves the caller's state untouched on any failure.
 * @param {object} state
 * @param {ReturnType<typeof parseMessage>} msg
 * @returns {Promise<{state: object, plaintext: Uint8Array}>}
 */
export async function decrypt(state, msg) {
  if (msg.sid !== state.sid) throw new SessionError('wrong-session');
  const s = clone(state);
  const aad = concat(unb64(s.ad), msg.header);

  const skippedKey = `${msg.dh}|${msg.n}`;
  const at = s.skipped.findIndex((e) => e[0] === skippedKey);
  if (at >= 0) {
    const plaintext = await openOrThrow(unb64(s.skipped[at][1]), msg.c, aad);
    s.skipped.splice(at, 1);
    s.pending = null;
    return { state: s, plaintext };
  }

  if (msg.dh !== s.dhr) {
    if (s.ckr !== null) await skipTo(s, msg.pn);
    await dhRatchet(s, msg.dh);
  } else if (s.ckr === null) {
    // Only an initiator that has not heard back is in this state, and the
    // responder never sends under the signed prekey itself.
    throw new SessionError('auth', 'unexpected ratchet key');
  }
  if (msg.n < s.nr) throw new SessionError('duplicate', 'message key already used');
  await skipTo(s, msg.n);
  const [next, mk] = await kdfChain(unb64(s.ckr));
  const plaintext = await openOrThrow(mk, msg.c, aad);
  s.ckr = b64(next);
  s.nr += 1;
  s.pending = null;
  return { state: s, plaintext };
}
