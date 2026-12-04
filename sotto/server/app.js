// The Sotto server: a small HTTP API, a WebSocket push channel and a static
// file server for the web client.
//
// The server is deliberately dumb. It knows who is registered, which public
// keys belong to them, and it queues opaque ciphertext until the recipient
// picks it up. It never sees message content, group membership or attachment
// keys.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import { b64, unb64 } from '../web/common/bytes.js';
import {
  authData,
  cleanName,
  ID_RE,
  identityKeySigData,
  MAX_DISPLAY_NAME,
  MAX_GROUP_MEMBERS,
  registerProofData,
  signedPrekeySigData,
  USERNAME_RE,
} from '../web/common/identity.js';
import { isValidPublicKey, PUBLIC_KEY_BYTES, SIGNATURE_BYTES, verify } from '../web/common/primitives.js';
import { MAX_STORED_ONE_TIME_PREKEYS, openDatabase } from './db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const TOKEN_TTL = 12 * HOUR;
const CHALLENGE_TTL = 2 * MINUTE;
const MAX_CHALLENGES = 50_000;
const SUBMIT_MEMORY = 45 * DAY;
const MAX_ENVELOPE_CHARS = 100_000;
const MAX_ENVELOPES_PER_SUBMIT = 2 * MAX_GROUP_MEMBERS;
const MAX_JSON_BODY = 256 * 1024;
const MAX_SUBMIT_BODY = 8 * 1024 * 1024;
const BLOB_OVERHEAD = 12 + 16; // nonce + tag added by client-side encryption
const WS_MAX_PAYLOAD = 64 * 1024;
const WS_HIGH_WATER = 1024 * 1024;
const WS_AUTH_TIMEOUT = 10_000;
const WS_HEARTBEAT = 30_000;
const DELIVERY_PAGE = 100;
const LOW_PREKEYS = 10;
const MAX_UINT32 = 0xffffffff;

export const CLOSE = {
  REPLACED: 4001,
  SUPERSEDED: 4002,
  DELETED: 4003,
  PROTOCOL: 4400,
  UNAUTHORIZED: 4401,
};

const DEFAULT_LIMITS = {
  registerPerIpPerHour: 20,
  authPerIpPerMinute: 120,
  usernameLookupsPerMinute: 60,
  lookupsPerMinute: 120,
  bundlesPerPairPerHour: 20,
  bundlesPerHour: 600,
  submitsPerMinute: 300,
  envelopesPerMinute: 6000,
  uploadsPerHour: 200,
  uploadBytesPerDay: 1024 * 1024 * 1024,
  wsSignalsPer10s: 40,
};

/**
 * @param {object} [options]
 * @param {string} [options.dataDir]       directory for the database and blobs
 * @param {string} [options.inviteCode]    when set, registration requires it
 * @param {boolean} [options.trustProxy]   take the client address from X-Forwarded-For
 * @param {number} [options.maxAttachmentBytes]
 * @param {number} [options.retentionDays] how long undelivered messages and attachments are kept
 * @param {Partial<typeof DEFAULT_LIMITS>} [options.limits]
 * @param {(line: string) => void} [options.log]
 */
export function createApp(options = {}) {
  const config = {
    dataDir: options.dataDir ?? path.join(ROOT, 'data'),
    inviteCode: options.inviteCode || null,
    trustProxy: Boolean(options.trustProxy),
    maxAttachmentBytes: options.maxAttachmentBytes ?? 16 * 1024 * 1024,
    retentionDays: options.retentionDays ?? 30,
    limits: { ...DEFAULT_LIMITS, ...options.limits },
    log: options.log ?? ((line) => console.log(line)),
  };
  const retention = config.retentionDays * DAY;

  const blobDir = path.join(config.dataDir, 'blobs');
  fs.mkdirSync(blobDir, { recursive: true });
  const db = openDatabase(path.join(config.dataDir, 'sotto.db'));
  const { q, tx } = db;

  let secretRow = q.metaGet.get('token-secret');
  if (!secretRow) {
    q.metaSet.run('token-secret', crypto.randomBytes(32).toString('base64'));
    secretRow = q.metaGet.get('token-secret');
  }
  const tokenSecret = Buffer.from(secretRow.value, 'base64');

  // ------------------------------------------------------------ rate limits

  /** Fixed-window counters, kept in memory. */
  const windows = new Map();
  function allow(kind, key, limit, windowMs, cost = 1) {
    const k = `${kind}:${key}`;
    const now = Date.now();
    let w = windows.get(k);
    if (!w || w.resetAt <= now) {
      w = { used: 0, resetAt: now + windowMs };
      windows.set(k, w);
    }
    if (w.used + cost > limit) return false;
    w.used += cost;
    return true;
  }
  function limit(kind, key, max, windowMs, cost = 1) {
    if (!allow(kind, key, max, windowMs, cost)) throw new HttpError(429, 'rate-limited');
  }

  // ------------------------------------------------------------------ users

  const publicUser = (u) => ({
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    ik: u.ik,
    sk: u.sk,
    ikSig: u.ik_sig,
  });

  function liveUser(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null;
    const u = q.userById.get(id);
    return u && !u.deleted ? u : null;
  }

  // ----------------------------------------------------------------- tokens

  function issueToken(user) {
    const expiresAt = Date.now() + TOKEN_TTL;
    const body = Buffer.from(JSON.stringify({ u: user.id, e: user.epoch, x: expiresAt })).toString('base64url');
    const mac = crypto.createHmac('sha256', tokenSecret).update(body).digest('base64url');
    return { token: `${body}.${mac}`, expiresAt };
  }

  /** @returns the live user row for a valid token, otherwise null */
  function userForToken(token) {
    if (typeof token !== 'string' || token.length > 512) return null;
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const body = token.slice(0, dot);
    const given = Buffer.from(token.slice(dot + 1), 'base64url');
    const expected = crypto.createHmac('sha256', tokenSecret).update(body).digest();
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    let claims;
    try {
      claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!claims || typeof claims.x !== 'number' || claims.x <= Date.now()) return null;
    const user = liveUser(claims.u);
    if (!user || user.epoch !== claims.e) return null;
    return user;
  }

  function authenticate(req) {
    const header = req.headers.authorization;
    const user = header && header.startsWith('Bearer ') ? userForToken(header.slice(7)) : null;
    if (!user) throw new HttpError(401, 'unauthorized');
    return user;
  }

  // ------------------------------------------------------------- validation

  function need(cond, code = 'bad-request') {
    if (!cond) throw new HttpError(400, code);
  }

  function bytesOf(value, length) {
    let out;
    try {
      out = unb64(value);
    } catch {
      throw new HttpError(400, 'bad-request');
    }
    need(out.length === length);
    return out;
  }

  const isUint32 = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_UINT32;

  async function checkSignedPrekey(spk, signingKey) {
    need(spk && typeof spk === 'object' && isUint32(spk.id));
    const pub = bytesOf(spk.pub, PUBLIC_KEY_BYTES);
    const sig = bytesOf(spk.sig, SIGNATURE_BYTES);
    need(await isValidPublicKey(pub), 'bad-key');
    need(await verify(signingKey, sig, signedPrekeySigData(spk.id, pub)), 'bad-signature');
    return { id: spk.id, pub: b64(pub), sig: b64(sig) };
  }

  async function checkOneTimePrekeys(list) {
    need(Array.isArray(list) && list.length <= 100);
    const seen = new Set();
    const out = [];
    for (const k of list) {
      need(k && typeof k === 'object' && isUint32(k.id) && !seen.has(k.id));
      seen.add(k.id);
      const pub = bytesOf(k.pub, PUBLIC_KEY_BYTES);
      need(await isValidPublicKey(pub), 'bad-key');
      out.push({ id: k.id, pub: b64(pub) });
    }
    return out;
  }

  // -------------------------------------------------------------- challenges

  const challenges = new Map();
  function newChallenge(userId) {
    if (challenges.size >= MAX_CHALLENGES) {
      const now = Date.now();
      for (const [k, v] of challenges) if (v.expiresAt <= now) challenges.delete(k);
      if (challenges.size >= MAX_CHALLENGES) throw new HttpError(503, 'busy');
    }
    const nonce = crypto.randomBytes(32).toString('base64');
    challenges.set(nonce, { userId, expiresAt: Date.now() + CHALLENGE_TTL });
    return nonce;
  }
  function takeChallenge(nonce, userId) {
    const c = typeof nonce === 'string' ? challenges.get(nonce) : null;
    if (!c) return false;
    challenges.delete(nonce); // single use, whatever the outcome
    return c.userId === userId && c.expiresAt > Date.now();
  }

  // -------------------------------------------------------------- websocket

  /** userId -> connection */
  const online = new Map();
  let closing = false;
  /** userId -> Set of connections watching that user's presence */
  const watchers = new Map();
  const connections = new Set();

  function wsSend(conn, message) {
    if (conn.ws.readyState === conn.ws.OPEN) conn.ws.send(JSON.stringify(message));
  }

  function presenceOf(id) {
    const u = liveUser(id);
    if (!u || !u.share_presence) return { id, online: false, lastSeen: null };
    return { id, online: online.has(id), lastSeen: online.has(id) ? null : u.last_seen };
  }

  function broadcastPresence(id) {
    const set = watchers.get(id);
    if (!set) return;
    const state = presenceOf(id);
    for (const conn of set) wsSend(conn, { type: 'presence', users: [state] });
  }

  function unwatchAll(conn) {
    for (const id of conn.watching) {
      const set = watchers.get(id);
      if (!set) continue;
      set.delete(conn);
      if (set.size === 0) watchers.delete(id);
    }
    conn.watching.clear();
  }

  /** Sends queued envelopes to a connection in order, without ever skipping one. */
  function pump(conn) {
    if (conn.pumping) {
      conn.pumpAgain = true;
      return;
    }
    conn.pumping = true;
    const step = () => {
      if (conn.ws.readyState !== conn.ws.OPEN) {
        conn.pumping = false;
        return;
      }
      if (conn.ws.bufferedAmount > WS_HIGH_WATER) {
        setTimeout(step, 50);
        return;
      }
      const rows = q.envPage.all(conn.userId, conn.sentUpTo, DELIVERY_PAGE);
      for (const r of rows) {
        wsSend(conn, { type: 'env', seq: r.seq, from: r.sender, content: r.content, ts: r.created_at });
        conn.sentUpTo = r.seq;
      }
      if (rows.length === DELIVERY_PAGE) {
        setImmediate(step);
        return;
      }
      conn.pumping = false;
      if (conn.pumpAgain) {
        conn.pumpAgain = false;
        pump(conn);
      }
    };
    step();
  }

  function dropConnections(userId, code, reason) {
    const conn = online.get(userId);
    if (conn) conn.ws.close(code, reason);
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD });

  wss.on('connection', (ws) => {
    const conn = {
      ws,
      userId: null,
      sentUpTo: 0,
      pumping: false,
      pumpAgain: false,
      watching: new Set(),
      alive: true,
    };
    connections.add(conn);
    const authTimer = setTimeout(() => {
      if (!conn.userId) ws.close(CLOSE.UNAUTHORIZED, 'auth timeout');
    }, WS_AUTH_TIMEOUT);

    ws.on('pong', () => {
      conn.alive = true;
    });

    ws.on('message', (data, isBinary) => {
      let m;
      try {
        if (isBinary) throw new Error('binary');
        m = JSON.parse(data.toString('utf8'));
        if (!m || typeof m !== 'object' || typeof m.type !== 'string') throw new Error('shape');
      } catch {
        ws.close(CLOSE.PROTOCOL, 'bad message');
        return;
      }
      try {
        onMessage(conn, m);
      } catch (e) {
        config.log(`ws handler error: ${e.message}`);
        ws.close(1011, 'internal error');
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      connections.delete(conn);
      unwatchAll(conn);
      if (closing) return; // shutting down: the database may already be closed
      if (conn.userId && online.get(conn.userId) === conn) {
        online.delete(conn.userId);
        q.userSetLastSeen.run(Date.now(), conn.userId);
        broadcastPresence(conn.userId);
      }
    });

    ws.on('error', () => {});
  });

  function onMessage(conn, m) {
    if (m.type === 'auth') {
      if (conn.userId) return;
      const user = userForToken(m.token);
      if (!user) {
        conn.ws.close(CLOSE.UNAUTHORIZED, 'unauthorized');
        return;
      }
      const previous = online.get(user.id);
      if (previous) {
        online.delete(user.id);
        previous.userId = null; // so its close handler does not mark the user offline
        previous.ws.close(CLOSE.REPLACED, 'replaced');
      }
      conn.userId = user.id;
      online.set(user.id, conn);
      const max = q.envMaxSeq.get();
      wsSend(conn, {
        type: 'ready',
        userId: user.id,
        displayName: user.display_name,
        sharePresence: Boolean(user.share_presence),
        prekeys: q.opkCount.get(user.id).n,
        maxSeq: max ? max.seq : 0,
        time: Date.now(),
      });
      broadcastPresence(user.id);
      pump(conn);
      return;
    }

    if (!conn.userId) {
      conn.ws.close(CLOSE.UNAUTHORIZED, 'unauthorized');
      return;
    }

    switch (m.type) {
      case 'ping':
        wsSend(conn, { type: 'pong' });
        return;

      case 'ack':
        if (Number.isSafeInteger(m.seq) && m.seq > 0 && m.seq <= conn.sentUpTo) {
          q.envAck.run(conn.userId, m.seq);
        }
        return;

      case 'typing': {
        if (!allow('ws', conn.userId, config.limits.wsSignalsPer10s, 10_000)) return;
        if (!Array.isArray(m.to) || m.to.length === 0 || m.to.length > MAX_GROUP_MEMBERS) return;
        if (!(m.conv === null || (typeof m.conv === 'string' && ID_RE.test(m.conv)))) return;
        const out = { type: 'typing', from: conn.userId, conv: m.conv, on: Boolean(m.on) };
        for (const to of new Set(m.to)) {
          const target = typeof to === 'string' && to !== conn.userId ? online.get(to) : null;
          if (target) wsSend(target, out);
        }
        return;
      }

      case 'watch': {
        if (!allow('ws', conn.userId, config.limits.wsSignalsPer10s, 10_000)) return;
        if (!Array.isArray(m.ids) || m.ids.length > 2000) return;
        unwatchAll(conn);
        const me = liveUser(conn.userId);
        // Presence is reciprocal: hide yours and you do not see anyone else's.
        if (!me || !me.share_presence) {
          wsSend(conn, { type: 'presence', users: [] });
          return;
        }
        const states = [];
        for (const id of new Set(m.ids)) {
          if (typeof id !== 'string' || !ID_RE.test(id) || id === conn.userId) continue;
          conn.watching.add(id);
          let set = watchers.get(id);
          if (!set) watchers.set(id, (set = new Set()));
          set.add(conn);
          states.push(presenceOf(id));
        }
        wsSend(conn, { type: 'presence', users: states });
        return;
      }

      default:
        // Unknown types are ignored so that newer clients keep working.
        return;
    }
  }

  const heartbeat = setInterval(() => {
    for (const conn of connections) {
      if (!conn.alive) {
        conn.ws.terminate();
        continue;
      }
      conn.alive = false;
      try {
        conn.ws.ping();
      } catch {
        // socket already closing
      }
    }
  }, WS_HEARTBEAT);
  heartbeat.unref();

  // ------------------------------------------------------------------- http

  const routes = [];
  function route(method, pattern, handler) {
    const names = [];
    const re = new RegExp(
      '^' +
        pattern.replace(/:([a-z]+)/gi, (_, n) => {
          names.push(n);
          return '([^/]+)';
        }) +
        '$',
    );
    routes.push({ method, re, names, handler });
  }

  route('GET', '/healthz', () => ({ ok: true }));

  route('GET', '/api/config', () => ({
    name: 'sotto',
    protocol: 1,
    inviteRequired: Boolean(config.inviteCode),
    maxAttachmentBytes: config.maxAttachmentBytes,
    retentionDays: config.retentionDays,
  }));

  route('POST', '/api/register', async (ctx) => {
    limit('register', ctx.ip, config.limits.registerPerIpPerHour, HOUR);
    const body = await ctx.json();
    if (config.inviteCode) {
      const given = Buffer.from(typeof body.inviteCode === 'string' ? body.inviteCode : '');
      const want = Buffer.from(config.inviteCode);
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
        throw new HttpError(403, 'invite-required');
      }
    }
    need(typeof body.username === 'string' && USERNAME_RE.test(body.username), 'bad-username');
    const displayName = cleanName(body.displayName, MAX_DISPLAY_NAME);
    need(displayName !== null, 'bad-display-name');
    const ik = bytesOf(body.ik, PUBLIC_KEY_BYTES);
    const sk = bytesOf(body.sk, PUBLIC_KEY_BYTES);
    const ikSig = bytesOf(body.ikSig, SIGNATURE_BYTES);
    const proof = bytesOf(body.proof, SIGNATURE_BYTES);
    need(await isValidPublicKey(ik), 'bad-key');
    need(await verify(sk, ikSig, identityKeySigData(ik)), 'bad-signature');
    need(await verify(sk, proof, registerProofData(body.username, ik, sk)), 'bad-signature');
    const spk = await checkSignedPrekey(body.spk, sk);
    const opks = await checkOneTimePrekeys(body.opks ?? []);

    return tx(() => {
      const existing = q.userByName.get(body.username);
      if (existing) {
        // Registering the same keys again is a retry of a request whose
        // response was lost, not a conflict.
        if (!existing.deleted && existing.ik === b64(ik) && existing.sk === b64(sk)) {
          return { id: existing.id, epoch: existing.epoch };
        }
        throw new HttpError(409, 'username-taken');
      }
      const id = crypto.randomBytes(16).toString('base64url');
      const now = Date.now();
      q.userInsert.run(id, body.username, displayName, b64(ik), b64(sk), b64(ikSig), now);
      q.spkSet.run(id, spk.id, spk.pub, spk.sig, now);
      for (const k of opks) q.opkInsert.run(id, k.id, k.pub);
      return { id, epoch: 1 };
    });
  });

  route('POST', '/api/auth/challenge', async (ctx) => {
    limit('auth', ctx.ip, config.limits.authPerIpPerMinute, MINUTE);
    const body = await ctx.json();
    const user = liveUser(body.userId);
    if (!user) throw new HttpError(404, 'unknown-user');
    return { nonce: newChallenge(user.id) };
  });

  route('POST', '/api/auth/token', async (ctx) => {
    limit('auth', ctx.ip, config.limits.authPerIpPerMinute, MINUTE);
    const body = await ctx.json();
    need(body.mode === 'login' || body.mode === 'claim');
    need(body.mode === 'claim' || isUint32(body.epoch));
    const sig = bytesOf(body.sig, SIGNATURE_BYTES);
    const user = liveUser(body.userId);
    if (!user || !takeChallenge(body.nonce, user.id)) throw new HttpError(401, 'unauthorized');
    const data = authData(body.mode, user.id, body.epoch, unb64(body.nonce));
    if (!(await verify(unb64(user.sk), sig, data))) throw new HttpError(401, 'unauthorized');

    // Re-read: the awaits above may have interleaved with another request.
    const current = liveUser(user.id);
    if (!current) throw new HttpError(401, 'unauthorized');
    if (body.mode === 'login') {
      if (body.epoch !== current.epoch) throw new HttpError(409, 'superseded');
    } else {
      current.epoch += 1;
      q.userSetEpoch.run(current.epoch, current.id);
      dropConnections(current.id, CLOSE.SUPERSEDED, 'superseded');
    }
    return { ...issueToken(current), epoch: current.epoch };
  });

  route('GET', '/api/users/by-username/:username', (ctx) => {
    const me = authenticate(ctx.req);
    limit('by-username', me.id, config.limits.usernameLookupsPerMinute, MINUTE);
    const name = ctx.params.username.toLowerCase();
    const u = USERNAME_RE.test(name) ? q.userByName.get(name) : null;
    if (!u || u.deleted) throw new HttpError(404, 'unknown-user');
    return { user: publicUser(u) };
  });

  route('POST', '/api/users/lookup', async (ctx) => {
    const me = authenticate(ctx.req);
    limit('lookup', me.id, config.limits.lookupsPerMinute, MINUTE);
    const body = await ctx.json();
    need(Array.isArray(body.ids) && body.ids.length <= 200);
    const users = [];
    for (const id of new Set(body.ids)) {
      const u = liveUser(id);
      if (u) users.push(publicUser(u));
    }
    return { users };
  });

  route('GET', '/api/users/:id/bundle', (ctx) => {
    const me = authenticate(ctx.req);
    const target = liveUser(ctx.params.id);
    if (!target) throw new HttpError(404, 'unknown-user');
    limit('bundle-pair', `${me.id}>${target.id}`, config.limits.bundlesPerPairPerHour, HOUR);
    limit('bundle', me.id, config.limits.bundlesPerHour, HOUR);
    const result = tx(() => {
      const spk = q.spkGet.get(target.id);
      if (!spk) throw new HttpError(404, 'no-prekeys');
      const opk = q.opkNext.get(target.id);
      if (opk) q.opkDelete.run(target.id, opk.key_id);
      return {
        user: publicUser(target),
        spk: { id: spk.key_id, pub: spk.pub, sig: spk.sig },
        opk: opk ? { id: opk.key_id, pub: opk.pub } : null,
        remaining: q.opkCount.get(target.id).n,
      };
    });
    const { remaining, ...bundle } = result;
    if (remaining < LOW_PREKEYS) {
      const conn = online.get(target.id);
      if (conn) wsSend(conn, { type: 'prekeys', count: remaining });
    }
    return bundle;
  });

  route('PUT', '/api/prekeys', async (ctx) => {
    const me = authenticate(ctx.req);
    const body = await ctx.json();
    const spk = body.spk === undefined ? null : await checkSignedPrekey(body.spk, unb64(me.sk));
    const opks = await checkOneTimePrekeys(body.opks ?? []);
    return tx(() => {
      if (!liveUser(me.id)) throw new HttpError(401, 'unauthorized');
      if (spk) q.spkSet.run(me.id, spk.id, spk.pub, spk.sig, Date.now());
      let count = q.opkCount.get(me.id).n;
      const accepted = [];
      for (const k of opks) {
        if (count >= MAX_STORED_ONE_TIME_PREKEYS) break;
        if (q.opkInsert.run(me.id, k.id, k.pub).changes > 0) count += 1;
        accepted.push(k.id);
      }
      return { count, accepted };
    });
  });

  route('PUT', '/api/profile', async (ctx) => {
    const me = authenticate(ctx.req);
    const body = await ctx.json();
    let displayName = me.display_name;
    if (body.displayName !== undefined) {
      displayName = cleanName(body.displayName, MAX_DISPLAY_NAME);
      need(displayName !== null, 'bad-display-name');
    }
    need(body.sharePresence === undefined || typeof body.sharePresence === 'boolean');
    q.userSetName.run(displayName, me.id);
    if (body.sharePresence !== undefined) {
      q.userSetPresence.run(body.sharePresence ? 1 : 0, me.id);
      broadcastPresence(me.id);
      if (!body.sharePresence) {
        const conn = online.get(me.id);
        if (conn) unwatchAll(conn);
      }
    }
    const after = liveUser(me.id);
    if (!after) throw new HttpError(401, 'unauthorized');
    return { displayName: after.display_name, sharePresence: Boolean(after.share_presence) };
  });

  route('POST', '/api/messages', async (ctx) => {
    const me = authenticate(ctx.req);
    limit('submit', me.id, config.limits.submitsPerMinute, MINUTE);
    const body = await ctx.json(MAX_SUBMIT_BODY);
    need(typeof body.submitId === 'string' && ID_RE.test(body.submitId));
    need(Array.isArray(body.envelopes) && body.envelopes.length >= 1 && body.envelopes.length <= MAX_ENVELOPES_PER_SUBMIT);
    for (const e of body.envelopes) {
      need(e && typeof e === 'object' && typeof e.to === 'string' && ID_RE.test(e.to) && e.to !== me.id);
      need(typeof e.content === 'string' && e.content.length > 0 && e.content.length <= MAX_ENVELOPE_CHARS);
    }
    limit('envelopes', me.id, config.limits.envelopesPerMinute, MINUTE, body.envelopes.length);

    const now = Date.now();
    const gone = new Set();
    const recipients = new Set();
    tx(() => {
      if (!liveUser(me.id)) throw new HttpError(401, 'unauthorized');
      // A retry of a submit that already went through must not deliver twice:
      // the recipient has consumed the keys for the first copy.
      const duplicate = Boolean(q.submitGet.get(me.id, body.submitId));
      for (const e of body.envelopes) {
        if (!liveUser(e.to)) {
          gone.add(e.to);
        } else if (!duplicate) {
          q.envInsert.run(e.to, me.id, e.content, now);
          recipients.add(e.to);
        }
      }
      if (!duplicate) q.submitInsert.run(me.id, body.submitId, now);
    });
    for (const id of recipients) {
      const conn = online.get(id);
      if (conn) pump(conn);
    }
    return { ok: true, gone: [...gone], time: now };
  });

  route('POST', '/api/blobs', async (ctx) => {
    const me = authenticate(ctx.req);
    const max = config.maxAttachmentBytes + BLOB_OVERHEAD;
    const declared = Number(ctx.req.headers['content-length']);
    if (!Number.isSafeInteger(declared) || declared <= 0) throw new HttpError(411, 'length-required');
    if (declared > max) throw new HttpError(413, 'too-large');
    limit('uploads', me.id, config.limits.uploadsPerHour, HOUR);
    limit('upload-bytes', me.id, config.limits.uploadBytesPerDay, DAY, declared);

    const id = crypto.randomBytes(16).toString('base64url');
    const tmp = path.join(blobDir, `.${id}.part`);
    let size = 0;
    const meter = new Transform({
      transform(chunk, _enc, done) {
        size += chunk.length;
        done(size > max ? new HttpError(413, 'too-large') : null, chunk);
      },
    });
    try {
      await pipeline(ctx.req, meter, fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }));
      if (size !== declared) throw new HttpError(400, 'bad-request');
      await fsp.rename(tmp, path.join(blobDir, id));
    } catch (e) {
      await fsp.rm(tmp, { force: true });
      throw e instanceof HttpError ? e : new HttpError(400, 'upload-failed');
    }
    q.blobInsert.run(id, me.id, size, Date.now());
    return { id };
  });

  route('GET', '/api/blobs/:id', async (ctx) => {
    authenticate(ctx.req);
    const id = ctx.params.id;
    const row = ID_RE.test(id) ? q.blobGet.get(id) : null;
    if (!row) throw new HttpError(404, 'not-found');
    let handle;
    try {
      handle = await fsp.open(path.join(blobDir, row.id), 'r');
    } catch {
      throw new HttpError(404, 'not-found');
    }
    ctx.res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': row.size,
      'Cache-Control': 'no-store',
    });
    await pipeline(handle.createReadStream(), ctx.res).catch(() => {});
    return RESPONDED;
  });

  route('DELETE', '/api/account', async (ctx) => {
    const me = authenticate(ctx.req);
    const blobIds = tx(() => {
      const ids = q.blobsByOwner.all(me.id).map((r) => r.id);
      for (const id of ids) q.blobDelete.run(id);
      q.opkDeleteAll.run(me.id);
      q.spkDelete.run(me.id);
      q.envDeleteFor.run(me.id);
      // The row stays as a tombstone so that neither the id nor the username
      // can ever be claimed by someone else.
      q.userTombstone.run(me.id);
      return ids;
    });
    for (const id of blobIds) await fsp.rm(path.join(blobDir, id), { force: true });
    dropConnections(me.id, CLOSE.DELETED, 'account deleted');
    broadcastPresence(me.id);
    return { ok: true };
  });

  // ----------------------------------------------------------- static files

  const WEB_ROOT = path.join(ROOT, 'web');
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.json': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
  };

  async function serveStatic(req, res, pathname) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      throw new HttpError(400, 'bad-request');
    }
    if (decoded.includes('\0') || decoded.includes('\\')) throw new HttpError(400, 'bad-request');
    if (decoded === '/') decoded = '/index.html';
    const file = path.join(WEB_ROOT, decoded);
    const type = MIME[path.extname(file)];
    if (!type || !file.startsWith(WEB_ROOT + path.sep)) throw new HttpError(404, 'not-found');
    let stat;
    try {
      stat = await fsp.stat(file);
    } catch {
      throw new HttpError(404, 'not-found');
    }
    if (!stat.isFile()) throw new HttpError(404, 'not-found');
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
    const headers = { 'Content-Type': type, ETag: etag, 'Cache-Control': 'no-cache' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await pipeline(fs.createReadStream(file), res).catch(() => {});
  }

  // ---------------------------------------------------------------- serving

  const SECURITY_HEADERS = {
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' blob: data:",
      "media-src 'self' blob:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  };

  function clientIp(req) {
    if (config.trustProxy) {
      const xff = req.headers['x-forwarded-for'];
      if (typeof xff === 'string' && xff.length > 0) {
        // The last entry is the one appended by our own proxy.
        return xff.split(',').pop().trim();
      }
    }
    return req.socket.remoteAddress || 'unknown';
  }

  function readBody(req, max) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length']);
      if (declared > max) {
        reject(new HttpError(413, 'too-large'));
        return;
      }
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > max) {
          reject(new HttpError(413, 'too-large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', () => reject(new HttpError(400, 'bad-request')));
    });
  }

  async function handle(req, res) {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if (pathname.startsWith('/api/') || pathname === '/healthz') {
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const match = r.re.exec(pathname);
        if (!match) continue;
        const params = {};
        r.names.forEach((n, i) => {
          params[n] = match[i + 1];
        });
        const ctx = {
          req,
          res,
          params,
          ip: clientIp(req),
          json: async (max = MAX_JSON_BODY) => {
            const raw = await readBody(req, max);
            let body;
            try {
              body = JSON.parse(raw.toString('utf8'));
            } catch {
              throw new HttpError(400, 'bad-request');
            }
            if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad-request');
            return body;
          },
        };
        const result = await r.handler(ctx);
        if (result !== RESPONDED) sendJson(res, 200, result);
        return;
      }
      throw new HttpError(routes.some((r) => r.re.test(pathname)) ? 405 : 404, 'not-found');
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method-not-allowed');
    await serveStatic(req, res, pathname);
  }

  function sendJson(res, status, body) {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
    });
    res.end(text);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      const code = e instanceof HttpError ? e.code : 'internal';
      if (status === 500) config.log(`request failed: ${req.method} ${req.url?.split('?')[0]}: ${e.message}`);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // If the body was not fully read the connection cannot be reused.
      if (!req.complete) res.setHeader('Connection', 'close');
      sendJson(res, status, { error: code });
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const reject = (line) => {
      socket.write(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      reject('400 Bad Request');
      return;
    }
    if (pathname !== '/ws') {
      reject('404 Not Found');
      return;
    }
    // Browsers always send Origin; only our own pages may open the socket.
    const origin = req.headers.origin;
    if (origin !== undefined) {
      let host = null;
      try {
        host = new URL(origin).host;
      } catch {
        // falls through to the rejection below
      }
      if (host === null || host !== req.headers.host) {
        reject('403 Forbidden');
        return;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  // ------------------------------------------------------------ maintenance

  async function prune() {
    const now = Date.now();
    q.envPrune.run(now - retention);
    q.submitPrune.run(now - SUBMIT_MEMORY);
    for (const { id } of q.blobsOlderThan.all(now - retention)) {
      q.blobDelete.run(id);
      await fsp.rm(path.join(blobDir, id), { force: true });
    }
    for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
    for (const [k, c] of challenges) if (c.expiresAt <= now) challenges.delete(k);
  }
  const pruneTimer = setInterval(() => {
    prune().catch((e) => config.log(`prune failed: ${e.message}`));
  }, 10 * MINUTE);
  pruneTimer.unref();

  return {
    server,
    config,
    prune,
    /** @returns {Promise<number>} the port that was bound */
    listen(port = 0, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve(server.address().port);
        });
      });
    },
    async close() {
      closing = true;
      clearInterval(heartbeat);
      clearInterval(pruneTimer);
      for (const conn of connections) conn.ws.terminate();
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      db.close();
    },
  };
}

const RESPONDED = Symbol('responded');

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
