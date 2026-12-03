'use strict';

/*
 * Parlor server: accounts, contacts, presence and call signaling.
 *
 * Audio and video never pass through this process. Browsers connect to each
 * other directly with WebRTC; the server only introduces them (and relays the
 * small JSON messages they need to find each other).
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { spawn } = require('node:child_process');
const { WebSocketServer } = require('ws');

const scrypt = promisify(crypto.scrypt);

// The version people see. The package files and the Android build carry the
// same number; a test keeps them in step.
const VERSION = '1.2.1';
// Everyone in the room connects to everyone else directly, so its size is
// bounded by what the participants' devices and uplinks can carry.
const ROOM_MAX = 8;
const ADMIN_USERNAME = 'admin';
const CALL_LOG_LIMIT = 2000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const COOKIE = 'parlor_sid';
// Over https the cookie carries the __Host- prefix, which browsers only accept
// for this exact host with the Secure flag, so nothing else can set or read it.
const SECURE_COOKIE = '__Host-parlor_sid';
const MAX_SOCKETS_PER_USER = 8;
const SESSION_MAX_AGE_S = 60 * 60 * 24 * 365;
const GUEST_MAX_AGE_S = 60 * 60 * 12;
const RING_TIMEOUT_MS = 45_000;
const GRACE_MS = 30_000;
const MAX_BODY = 16 * 1024;

const DEFAULT_ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
];

// Push endpoints are URLs the server will POST to, so only accept the real
// browser push services (otherwise a user could aim the server at a LAN host).
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
  '.push.apple.com',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// ---------------------------------------------------------------- storage

class Store {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, 'db.json');
    this.data = { users: {}, sessions: {}, contacts: {}, requests: [], push: {}, links: {}, calls: [] };
    if (fs.existsSync(this.file)) {
      Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8')));
    }
    this.byName = new Map(
      Object.values(this.data.users).filter((u) => !u.guest).map((u) => [u.username, u]),
    );
    this.timer = null;
  }

  save() {
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 50);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const tmp = `${this.file}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      // Disk full, or the file is briefly locked by a backup or antivirus tool.
      // Keep serving from memory and try again shortly.
      console.error(`Could not save ${this.file}: ${err.message}`);
      this.timer = setTimeout(() => this.flush(), 5000);
      this.timer.unref();
    }
  }
}

// ---------------------------------------------------------------- helpers

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Look something up by a key that came from a request, without ever reaching
// built-in properties such as "__proto__" or "constructor".
const own = (obj, key) => (typeof key === 'string' && Object.hasOwn(obj, key) ? obj[key] : undefined);
const newId = () => crypto.randomBytes(9).toString('base64url');
const publicUser = (u) => ({
  id: u.id,
  username: u.username,
  displayName: u.displayName,
  ...(u.guest ? { guest: true } : {}),
});

function safeEqual(a, b) {
  const x = Buffer.from(sha256(String(a)));
  const y = Buffer.from(sha256(String(b)));
  return crypto.timingSafeEqual(x, y);
}

function parseCookies(header) {
  const out = {};
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function parseIceServers(raw) {
  if (!raw) return DEFAULT_ICE;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed; // an empty list means "contact no outside servers"
  } catch {
    /* fall through */
  }
  console.warn('ICE_SERVERS is not a JSON array; using the default STUN servers.');
  return DEFAULT_ICE;
}

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

// Behind a local tunnel or proxy every request arrives from loopback, so use
// the address it reports. Proxies append the real address to the end of
// X-Forwarded-For; anything before it was supplied by the client and cannot be
// trusted. Direct connections can't spoof any of this.
function clientIp(req) {
  const addr = req.socket.remoteAddress || '';
  if (isLoopback(addr)) {
    const fwd = req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'];
    if (fwd) return String(fwd).split(',').pop().trim();
  }
  return addr;
}

function isHttps(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket.encrypted);
}

// Browsers attach Origin to every POST and WebSocket handshake. Requiring it
// to match the host we were reached on blocks other sites from riding a
// logged-in user's cookie.
function sameOrigin(req, { required = false } = {}) {
  const origin = req.headers.origin;
  if (!origin) return !required;
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  return host === req.headers.host || host === req.headers['x-forwarded-host'];
}

function makeCounter(windowMs) {
  const map = new Map();
  const get = (key) => {
    const now = Date.now();
    let entry = map.get(key);
    if (!entry || entry.reset < now) {
      if (map.size > 5000) {
        for (const [k, v] of map) if (v.reset < now) map.delete(k);
      }
      entry = { n: 0, reset: now + windowMs };
      map.set(key, entry);
    }
    return entry;
  };
  return {
    count: (key) => get(key).n,
    add: (key) => ++get(key).n,
    reset: () => map.clear(),
  };
}

// Invite codes get typed on phones and read out over the phone, so they are
// compared without regard to capitals, spaces or dashes.
const normInvite = (value) => String(value || '').toLowerCase().replace(/[\s-]/g, '');

function cleanName(value, fallback) {
  // eslint-disable-next-line no-control-regex
  const name = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
  return name || fallback;
}

function validPushSubscription(sub) {
  if (!sub || typeof sub.endpoint !== 'string' || sub.endpoint.length > 1000) return false;
  if (!sub.keys || typeof sub.keys.p256dh !== 'string' || typeof sub.keys.auth !== 'string') return false;
  if (sub.keys.p256dh.length > 200 || sub.keys.auth.length > 100) return false;
  let url;
  try {
    url = new URL(sub.endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  return PUSH_HOSTS.some((h) => (h.startsWith('.') ? url.hostname.endsWith(h) : url.hostname === h));
}

function setupWebPush(dataDir) {
  let webpush;
  try {
    webpush = require('web-push');
  } catch {
    return null;
  }
  const file = path.join(dataDir, 'vapid.json');
  let keys;
  if (fs.existsSync(file)) {
    keys = JSON.parse(fs.readFileSync(file, 'utf8'));
  } else {
    keys = webpush.generateVAPIDKeys();
    fs.writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  }
  const subject = process.env.VAPID_SUBJECT || 'mailto:parlor@example.com';
  return {
    publicKey: keys.publicKey,
    send: (sub, payload, options) =>
      webpush.sendNotification(sub, payload, {
        ...options,
        vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
      }),
  };
}

// -------------------------------------------------------------------- app

function createApp(opts = {}) {
  const dataDir = opts.dataDir || process.env.DATA_DIR || path.join(__dirname, 'data');
  // Can be changed while the server runs (setInviteCode), so a host can hand
  // out a new code without restarting anything.
  let inviteCode = opts.inviteCode ?? process.env.INVITE_CODE ?? '';
  const stats = { wrongInvite: 0, wrongRoomPassword: 0 };
  // The room can have a password, given separately from the link, so that a
  // link that got passed around is not enough to walk in. Set on the machine
  // that runs the server (setRoomPassword below); empty means no password.
  let roomPassword = '';
  const iceServers = opts.iceServers ?? parseIceServers(process.env.ICE_SERVERS);
  // With TURN_URLS and TURN_SECRET (coturn's "use-auth-secret"), each person
  // gets relay credentials that expire, instead of one shared password.
  const turn = opts.turn ?? (process.env.TURN_URLS && process.env.TURN_SECRET
    ? { urls: process.env.TURN_URLS.split(',').map((u) => u.trim()).filter(Boolean), secret: process.env.TURN_SECRET }
    : null);
  // Send all media through the relay, so the two people never learn each
  // other's network address. Needs a TURN server.
  const relayOnly = opts.relayOnly ?? process.env.ICE_RELAY_ONLY === '1';
  // The address people reach this server on, when the host knows it (a tunnel
  // link, say). Call links are built from it.
  const getPublicUrl = opts.getPublicUrl || (() => process.env.PUBLIC_URL || '');
  const ringTimeoutMs = opts.ringTimeoutMs || RING_TIMEOUT_MS;
  const graceMs = opts.graceMs || GRACE_MS;
  const roomMax = opts.roomMax || Number(process.env.ROOM_MAX) || ROOM_MAX;

  const store = new Store(dataDir);
  const db = store.data;
  // opts.push lets tests inject a fake sender; `false` turns push off.
  const push = opts.push === false ? null : opts.push || setupWebPush(dataDir);

  const loginFails = makeCounter(10 * 60 * 1000);
  const signups = makeCounter(60 * 60 * 1000);
  const signupTries = makeCounter(60 * 60 * 1000);
  const guestJoins = makeCounter(60 * 60 * 1000);
  const roomTries = makeCounter(10 * 60 * 1000);

  const sockets = new Map(); // userId -> Set<WebSocket>
  const calls = new Map(); // callId -> call
  const userCall = new Map(); // userId -> callId (one call at a time each)

  // ------------------------------------------------------------- contacts

  const contactsOf = (id) => db.contacts[id] || [];
  const areContacts = (a, b) => contactsOf(a).includes(b);
  const socketsOf = (id) => sockets.get(id) || new Set();
  const isOnline = (id) => socketsOf(id).size > 0;

  function link(a, b) {
    for (const [x, y] of [[a, b], [b, a]]) {
      if (!db.contacts[x]) db.contacts[x] = [];
      if (!db.contacts[x].includes(y)) db.contacts[x].push(y);
    }
    db.requests = db.requests.filter(
      (r) => !((r.from === a && r.to === b) || (r.from === b && r.to === a)),
    );
  }

  function unlink(a, b) {
    for (const [x, y] of [[a, b], [b, a]]) {
      db.contacts[x] = contactsOf(x).filter((id) => id !== y);
    }
  }

  function iceServersFor(user) {
    if (!turn) return iceServers;
    const username = `${Math.floor(Date.now() / 1000) + 6 * 60 * 60}:${user.id}`;
    const credential = crypto.createHmac('sha1', turn.secret).update(username).digest('base64');
    return [...iceServers, { urls: turn.urls, username, credential }];
  }

  function stateFor(user) {
    const users = (ids) => ids.map((id) => db.users[id]).filter(Boolean).map(publicUser);
    return {
      user: publicUser(user),
      hasPassword: Boolean(user.hash),
      admin: Boolean(user.admin),
      // A guest gets no view of the host beyond their name: not their presence.
      contacts: user.guest ? [] : users(contactsOf(user.id)).map((c) => ({ ...c, online: isOnline(c.id) })),
      incoming: users(db.requests.filter((r) => r.to === user.id).map((r) => r.from)),
      // Until a request is accepted, the person asking sees only the username
      // they typed, not the other person's display name.
      outgoing: users(db.requests.filter((r) => r.from === user.id).map((r) => r.to))
        .map((u) => ({ id: u.id, username: u.username, displayName: u.username })),
      iceServers: iceServersFor(user),
      relayOnly,
      vapidPublicKey: push ? push.publicKey : null,
      link: user.guest ? null : linkOf(user.id),
      publicUrl: getPublicUrl(),
      host: user.guest && db.users[user.host] ? publicUser(db.users[user.host]) : null,
      roomGuest: Boolean(user.guest && user.room),
      roomLocked: Boolean(roomPassword),
    };
  }

  // ----------------------------------------------------- call links, guests
  //
  // A call link lets someone without an account call its owner from a browser.
  // Opening it creates a short-lived guest who can ring that one person and do
  // nothing else.

  const linkOf = (userId) => Object.keys(db.links).find((token) => db.links[token].userId === userId) || null;

  function touch(id) {
    const user = db.users[id];
    if (user && !user.guest) {
      user.seen = Date.now();
      store.save();
    }
  }

  // Removes a person and every trace that points at them.
  function removeUser(id) {
    const user = db.users[id];
    if (!user) return;
    const call = calls.get(userCall.get(id));
    if (call) endCall(call, 'disconnected');
    const mine = linkOf(id);
    if (mine) {
      delete db.links[mine];
      purgeGuests((guest) => guest.host === id);
    }
    for (const ws of [...socketsOf(id)]) ws.close(4001, 'account removed');
    for (const other of contactsOf(id)) {
      db.contacts[other] = contactsOf(other).filter((x) => x !== id);
      sendUser(other, { type: 'contacts-changed' });
    }
    db.requests = db.requests.filter((r) => r.from !== id && r.to !== id);
    delete db.users[id];
    delete db.contacts[id];
    delete db.push[id];
    store.byName.delete(user.username);
    for (const [key, session] of Object.entries(db.sessions)) {
      if (session.userId === id) delete db.sessions[key];
    }
    store.save();
  }

  function removeGuest(id) {
    const guest = db.users[id];
    if (!guest || !guest.guest) return;
    const call = calls.get(userCall.get(id));
    if (call) endCall(call, 'disconnected');
    for (const ws of [...socketsOf(id)]) ws.close();
    delete db.users[id];
    delete db.contacts[id];
    delete db.push[id];
    for (const [key, session] of Object.entries(db.sessions)) {
      if (session.userId === id) delete db.sessions[key];
    }
    store.save();
  }

  function purgeGuests(shouldGo) {
    for (const user of Object.values(db.users)) {
      if (user.guest && shouldGo(user)) removeGuest(user.id);
    }
  }

  // ------------------------------------------------------------ realtime

  function sendSock(ws, msg) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  function sendUser(userId, msg) {
    for (const ws of socketsOf(userId)) sendSock(ws, msg);
  }

  function broadcastPresence(userId, online) {
    for (const id of contactsOf(userId)) sendUser(id, { type: 'presence', userId, online });
  }

  function pushTo(userId, payload, options) {
    if (!push) return false;
    const subs = db.push[userId] || [];
    for (const sub of subs) {
      Promise.resolve()
        .then(() => push.send(sub, JSON.stringify(payload), options))
        .catch((err) => {
          // 404/410 mean the browser dropped the subscription for good.
          if (err && (err.statusCode === 404 || err.statusCode === 410)) {
            db.push[userId] = (db.push[userId] || []).filter((s) => s.endpoint !== sub.endpoint);
            store.save();
          }
        });
    }
    return subs.length > 0;
  }

  const hasVisibleSocket = (userId) => [...socketsOf(userId)].some((ws) => ws.visible);

  function callInfo(call, forUserId) {
    const other = db.users[forUserId === call.from ? call.to : call.from];
    return { id: call.id, video: call.video, peer: publicUser(other) };
  }

  function endCall(call, reason) {
    if (!calls.delete(call.id)) return;
    for (const id of [call.from, call.to]) {
      if (userCall.get(id) === call.id) userCall.delete(id);
    }
    clearTimeout(call.ringTimer);
    clearTimeout(call.grace.from);
    clearTimeout(call.grace.to);

    const msg = { type: 'ended', callId: call.id, reason };
    // To every connection both people have, not only the two the call was
    // using (one of those may have dropped and been replaced a moment ago),
    // and exactly once to each.
    const listeners = new Set([...socketsOf(call.from), ...socketsOf(call.to), call.fromSock, call.toSock]);
    for (const ws of listeners) sendSock(ws, msg);
    logCall(call, reason);
    if (call.state === 'ringing') {
      if (call.pushed) {
        // Same tag as the ring notification, so this replaces it on devices
        // that were rung while closed.
        pushTo(
          call.to,
          { kind: reason === 'declined' ? 'declined' : 'missed', callId: call.id, name: db.users[call.from].displayName },
          { TTL: reason === 'declined' ? 60 : 24 * 60 * 60 },
        );
      }
    }
  }

  // The call log the administrator can read: who, when, how long, how it
  // ended. Never anything of what was said; the server has no access to that.
  function logCall(call, reason) {
    const from = db.users[call.from];
    const to = db.users[call.to];
    db.calls.push({
      id: call.id,
      from: call.from,
      to: call.to,
      fromName: from ? from.displayName : '',
      fromUser: from ? from.username : '',
      toName: to ? to.displayName : '',
      toUser: to ? to.username : '',
      guest: Boolean(from && from.guest),
      video: call.video,
      at: call.at,
      answeredAt: call.answeredAt || null,
      endedAt: Date.now(),
      outcome: call.state === 'active' ? 'answered' : reason,
    });
    if (db.calls.length > CALL_LOG_LIMIT) db.calls.splice(0, db.calls.length - CALL_LOG_LIMIT);
    store.save();
  }

  function startCall(ws, msg) {
    const callId = msg.callId;
    const fail = (reason) => sendSock(ws, { type: 'ended', callId, reason });
    if (typeof callId !== 'string' || !/^[\w-]{8,64}$/.test(callId) || calls.has(callId)) return;

    const from = ws.userId;
    const target = own(db.users, msg.to);
    if (!target || !areContacts(from, target.id)) return fail('unavailable');
    if (userCall.has(from) || room.has(from)) return fail('busy-self');
    if (userCall.has(target.id) || room.has(target.id)) return fail('busy');

    const online = isOnline(target.id);
    const pushable = Boolean(push) && (db.push[target.id] || []).length > 0;
    if (!online && !pushable) return fail('unavailable');

    const call = {
      id: callId,
      from,
      to: target.id,
      video: Boolean(msg.video),
      at: Date.now(),
      state: 'ringing',
      fromSock: ws,
      toSock: null,
      pushed: false,
      grace: { from: null, to: null },
      pending: { from: [], to: [] },
      ringTimer: null,
    };
    calls.set(callId, call);
    userCall.set(from, callId);
    userCall.set(target.id, callId);
    call.ringTimer = setTimeout(() => endCall(call, 'missed'), ringTimeoutMs);

    sendSock(ws, { type: 'ringing', callId, online });
    sendUser(target.id, { type: 'incoming', call: callInfo(call, target.id) });
    if (!hasVisibleSocket(target.id)) {
      call.pushed = pushTo(
        target.id,
        { kind: 'ring', callId, name: db.users[from].displayName, video: call.video, guest: Boolean(db.users[from].guest) },
        { TTL: Math.ceil(ringTimeoutMs / 1000), urgency: 'high' },
      );
    }
  }

  function onMessage(ws, msg) {
    const call = typeof msg.callId === 'string' ? calls.get(msg.callId) : null;
    const me = ws.userId;

    switch (msg.type) {
      case 'ping':
        return sendSock(ws, { type: 'pong' });

      case 'visibility':
        ws.visible = Boolean(msg.visible);
        return;

      case 'call':
        return startCall(ws, msg);

      case 'accept': {
        if (!call || call.to !== me || call.state !== 'ringing') return;
        clearTimeout(call.ringTimer);
        call.state = 'active';
        call.answeredAt = Date.now();
        call.toSock = ws;
        sendSock(call.fromSock, { type: 'accepted', callId: call.id });
        if (call.pushed) {
          pushTo(call.to, { kind: 'answered', callId: call.id, name: db.users[call.from].displayName }, { TTL: 60 });
        }
        for (const other of socketsOf(me)) {
          if (other !== ws) sendSock(other, { type: 'ended', callId: call.id, reason: 'elsewhere' });
        }
        return;
      }

      case 'end': {
        if (!call || (call.from !== me && call.to !== me)) return;
        if (call.state === 'active') return endCall(call, 'hangup');
        return endCall(call, call.from === me ? 'cancelled' : 'declined');
      }

      case 'signal': {
        if (!call || call.state !== 'active') return;
        const dest = call.fromSock === ws ? 'to' : call.toSock === ws ? 'from' : null;
        if (!dest) return;
        const sock = call[`${dest}Sock`];
        if (sock && sock.readyState === 1) {
          sendSock(sock, { type: 'signal', callId: call.id, data: msg.data });
        } else if (call.pending[dest].length < 100) {
          call.pending[dest].push(msg.data); // delivered when they reconnect
        }
        return;
      }

      // A phone that changes network drops its socket while the media keeps
      // flowing. The client reconnects and reclaims its side of the call.
      case 'resume': {
        const side = call && (call.from === me ? 'from' : call.to === me ? 'to' : null);
        if (!side || (side === 'to' && call.state !== 'active')) {
          return sendSock(ws, { type: 'ended', callId: msg.callId, reason: 'lost' });
        }
        call[`${side}Sock`] = ws;
        clearTimeout(call.grace[side]);
        call.grace[side] = null;
        sendSock(ws, { type: 'resumed', callId: call.id, state: call.state });
        for (const data of call.pending[side].splice(0)) {
          sendSock(ws, { type: 'signal', callId: call.id, data });
        }
        return;
      }

      default:
        if (typeof msg.type === 'string' && msg.type.startsWith('room-')) onRoomMessage(ws, msg);
    }
  }

  // ------------------------------------------------------------------ room
  //
  // One shared room. Anyone who gets in (an account, or a guest who came with
  // the invite code) sees and hears everyone else in it. The server only keeps
  // the list of who is in and passes connection messages between them; the
  // audio and video go directly from each device to each of the others.

  const room = new Map(); // userId -> { ws, joinedAt, media }

  // Someone who has given the room's password is not asked again on that
  // device: their session carries a mark, made from the session and the
  // password, so it stops counting the moment the password changes.
  const roomMark = (sessionKey) => sha256(`parlor-room\n${sessionKey}\n${roomPassword}`);
  const roomOpenFor = (sessionKey, user) => {
    if (!roomPassword || (user && user.admin)) return true;
    const session = own(db.sessions, sessionKey);
    return Boolean(session && session.room === roomMark(sessionKey));
  };

  // Throws unless `given` is the room's password. Wrong guesses are counted
  // per network and overall, so the password cannot be found by trying.
  function checkRoomPassword(req, given) {
    if (!roomPassword) return;
    const ip = clientIp(req);
    if (roomTries.count(`ip:${ip}`) >= 10 || roomTries.count('all') >= 300) {
      throw new HttpError(429, 'Too many wrong room passwords. Wait ten minutes and try again.');
    }
    // Like the invite code, it is read out and typed on phones: capitals,
    // spaces and dashes are not held against anyone.
    const typed = typeof given === 'string' ? normInvite(given.slice(0, 400)) : '';
    if (!typed) throw new HttpError(403, 'The room has a password. Enter it to join.', 'room-password');
    if (!safeEqual(typed, normInvite(roomPassword))) {
      roomTries.add(`ip:${ip}`);
      roomTries.add('all');
      stats.wrongRoomPassword += 1;
      throw new HttpError(403, 'That room password is not right. Check it with the person who invited you.', 'room-password');
    }
  }

  function openRoomFor(sessionKey) {
    const session = own(db.sessions, sessionKey);
    if (!session || !roomPassword) return;
    session.room = roomMark(sessionKey);
    store.save();
  }

  // Sets, changes or (with an empty string) removes the room's password while
  // the server runs. A new password puts everyone out of the room: whoever
  // should be there comes back in with the new one.
  function setRoomPassword(password) {
    const next = String(password ?? '').trim();
    if (next && (normInvite(next).length < 4 || next.length > 100)) throw new Error('Use a room password of 4 to 100 characters.');
    if (normInvite(next) === normInvite(roomPassword)) {
      roomPassword = next; // the same password, written differently: nobody is put out
      return;
    }
    roomPassword = next;
    stats.wrongRoomPassword = 0;
    roomTries.reset();
    if (!next) return;
    for (const [id, member] of [...room]) {
      if (roomOpenFor(member.ws.sessionKey, db.users[id])) continue; // the administrator stays
      sendSock(member.ws, { type: 'room-refused', reason: 'password' });
      leaveRoom(id);
    }
  }

  const roomPeer = (id) => {
    const user = db.users[id];
    const member = room.get(id);
    return {
      id,
      name: user ? user.displayName : 'Guest',
      guest: Boolean(user && user.guest),
      media: member ? member.media : { audio: false, video: false },
    };
  };

  function roomSay(msg, exceptId) {
    for (const [id, member] of room) {
      if (id !== exceptId) sendSock(member.ws, msg);
    }
  }

  function leaveRoom(id, ws) {
    const member = room.get(id);
    if (!member || (ws && member.ws !== ws)) return;
    room.delete(id);
    roomSay({ type: 'room-peer-left', id });
    const user = db.users[id];
    db.calls.push({
      id: `room-${newId()}`,
      room: true,
      from: id,
      to: '',
      fromName: user ? user.displayName : '',
      fromUser: user ? user.username : '',
      toName: 'The room',
      toUser: '',
      guest: Boolean(user && user.guest),
      video: true,
      at: member.joinedAt,
      answeredAt: member.joinedAt,
      endedAt: Date.now(),
      outcome: 'room',
    });
    if (db.calls.length > CALL_LOG_LIMIT) db.calls.splice(0, db.calls.length - CALL_LOG_LIMIT);
    store.save();
  }

  function onRoomMessage(ws, msg) {
    const me = ws.userId;
    const user = db.users[me];
    switch (msg.type) {
      case 'room-join': {
        // Accounts, and guests who came in with the invite code. Not guests
        // who only hold somebody's personal call link.
        if (!user || (user.guest && !user.room)) return sendSock(ws, { type: 'room-refused', reason: 'not-allowed' });
        if (!roomOpenFor(ws.sessionKey, user)) return sendSock(ws, { type: 'room-refused', reason: 'password' });
        if (userCall.has(me)) return sendSock(ws, { type: 'room-refused', reason: 'on-a-call' });
        const before = room.get(me);
        if (before && before.ws !== ws) {
          // The same person joining from another device or tab moves there.
          sendSock(before.ws, { type: 'room-refused', reason: 'moved' });
          leaveRoom(me);
        }
        if (!room.has(me) && room.size >= roomMax) return sendSock(ws, { type: 'room-refused', reason: 'full', max: roomMax });
        const media = { audio: Boolean(msg.media && msg.media.audio), video: Boolean(msg.media && msg.media.video) };
        room.set(me, { ws, joinedAt: Date.now(), media });
        sendSock(ws, { type: 'room', you: me, max: roomMax, peers: [...room.keys()].filter((id) => id !== me).map(roomPeer) });
        roomSay({ type: 'room-peer-joined', peer: roomPeer(me) }, me);
        return;
      }

      case 'room-leave':
        return leaveRoom(me, ws);

      case 'room-signal': {
        const mine = room.get(me);
        const theirs = typeof msg.to === 'string' ? room.get(msg.to) : null;
        if (mine && mine.ws === ws && theirs) sendSock(theirs.ws, { type: 'room-signal', from: me, data: msg.data });
        return;
      }

      // Microphone or camera switched, or a guest gave themselves a name.
      case 'room-state': {
        const mine = room.get(me);
        if (!mine || mine.ws !== ws) return;
        if (msg.media) mine.media = { audio: Boolean(msg.media.audio), video: Boolean(msg.media.video) };
        if (user.guest && typeof msg.name === 'string') {
          const name = cleanName(msg.name, '');
          if (name) user.displayName = name;
        }
        roomSay({ type: 'room-peer-state', peer: roomPeer(me) }, me);
        return;
      }

      default:
    }
  }

  function onSocketOpen(ws) {
    const id = ws.userId;
    const wasOnline = isOnline(id);
    if (!sockets.has(id)) sockets.set(id, new Set());
    const mine = sockets.get(id);
    // One person on a handful of devices is normal; hundreds of connections is not.
    while (mine.size >= MAX_SOCKETS_PER_USER) {
      const oldest = mine.values().next().value;
      mine.delete(oldest);
      oldest.close(4008, 'too many connections');
    }
    mine.add(ws);
    if (!wasOnline) broadcastPresence(id, true);
    touch(id);

    const call = calls.get(userCall.get(id));
    const me = db.users[id];
    sendSock(ws, {
      type: 'hello',
      online: me && me.guest ? [] : contactsOf(id).filter(isOnline),
      incoming: call && call.to === id && call.state === 'ringing' ? callInfo(call, id) : null,
    });
  }

  function onSocketClose(ws) {
    const id = ws.userId;
    const set = sockets.get(id);
    if (set) {
      set.delete(ws);
      if (!set.size) {
        sockets.delete(id);
        broadcastPresence(id, false);
        touch(id);
      }
    }
    leaveRoom(id, ws);
    const call = calls.get(userCall.get(id));
    if (!call) return;
    const side = call.fromSock === ws ? 'from' : call.toSock === ws ? 'to' : null;
    if (!side) return;
    clearTimeout(call.grace[side]);
    call.grace[side] = setTimeout(() => endCall(call, 'disconnected'), graceMs);
  }

  // ----------------------------------------------------------------- auth

  const cookieName = (req) => (isHttps(req) ? SECURE_COOKIE : COOKIE);

  // Who is asking, and under which session. Sessions end after a fixed time
  // (a year; twelve hours for guests) even if the browser keeps the cookie.
  function sessionOf(req) {
    const token = parseCookies(req.headers.cookie)[cookieName(req)];
    if (!token) return null;
    const key = sha256(token);
    const session = own(db.sessions, key);
    if (!session) return null;
    const user = own(db.users, session.userId);
    const maxAge = (user && user.guest ? GUEST_MAX_AGE_S : SESSION_MAX_AGE_S) * 1000;
    if (!user || Date.now() - session.at > maxAge) {
      delete db.sessions[key];
      store.save();
      return null;
    }
    return { key, user };
  }

  // Ends sessions and disconnects whatever is signed in with them.
  function endSessions(shouldEnd) {
    const ended = new Set();
    for (const [key, session] of Object.entries(db.sessions)) {
      if (shouldEnd(key, session)) {
        delete db.sessions[key];
        ended.add(key);
      }
    }
    if (ended.size) store.save();
    for (const ws of wss.clients) {
      if (ended.has(ws.sessionKey)) ws.close(4001, 'signed out');
    }
  }

  function startSession(req, res, user) {
    const token = crypto.randomBytes(32).toString('base64url');
    const key = sha256(token);
    db.sessions[key] = { userId: user.id, at: Date.now() };
    store.save();
    setCookie(req, res, token, user.guest ? GUEST_MAX_AGE_S : SESSION_MAX_AGE_S);
    return key;
  }

  function setCookie(req, res, value, maxAge) {
    const parts = [`${cookieName(req)}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
    if (isHttps(req)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  async function hashPassword(password, salt) {
    return (await scrypt(password, salt, 64)).toString('hex');
  }

  // ------------------------------------------------------------------ api

  class HttpError extends Error {
    // `code` lets the app tell apart refusals it has to act on (asking for the
    // room's password, say) without reading the wording.
    constructor(status, message, code) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  function checkInvite(given) {
    if (inviteCode && !safeEqual(normInvite(given), normInvite(inviteCode))) {
      stats.wrongInvite += 1;
      throw new HttpError(403, 'That invite code is not right. Check it with the person who invited you, or ask them for a new link.');
    }
  }

  const routes = {
    'GET /api/config': async ({ user }) => ({
      inviteRequired: Boolean(inviteCode),
      signedIn: Boolean(user),
      version: VERSION,
      roomMax,
      roomLocked: Boolean(roomPassword),
    }),

    // Join with a name and the invite code, nothing else. The person gets a
    // real identity that lasts on this device; they can add a password later
    // to use it elsewhere. Only offered on servers that have an invite code.
    'POST /api/quick-join': async ({ req, res, body }) => {
      if (!inviteCode) throw new HttpError(404, 'This server has no invite code. Create an account instead.');
      const ip = clientIp(req);
      if (signupTries.add(ip) > 40 || signups.count(ip) >= 10) {
        throw new HttpError(429, 'Too many tries from this network. Try again later.');
      }
      checkInvite(body.inviteCode);
      const displayName = cleanName(body.name, '');
      if (!displayName) throw new HttpError(400, 'Enter your name so people know who you are.');
      const slug = displayName.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'user';
      let username;
      do {
        username = `${slug}_${String(crypto.randomInt(10000)).padStart(4, '0')}`;
      } while (store.byName.has(username));
      const user = { id: newId(), username, displayName, at: Date.now() };
      signups.add(ip);
      db.users[user.id] = user;
      store.byName.set(username, user);
      startSession(req, res, user);
      return stateFor(user);
    },

    'POST /api/register': async ({ req, res, body }) => {
      const ip = clientIp(req);
      // Counts failed tries too, so neither usernames nor the invite code can be guessed at speed.
      if (signupTries.add(ip) > 40 || signups.count(ip) >= 10) {
        throw new HttpError(429, 'Too many new accounts from this network. Try again later.');
      }
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        throw new HttpError(400, 'Usernames are 3–20 characters: letters, numbers and underscores.');
      }
      if (password.length < 8 || password.length > 200) {
        throw new HttpError(400, 'Use a password of at least 8 characters.');
      }
      checkInvite(body.inviteCode);
      if (username === ADMIN_USERNAME || store.byName.has(username)) throw new HttpError(409, 'That username is taken.');

      const salt = crypto.randomBytes(16).toString('hex');
      const user = {
        id: newId(),
        username,
        displayName: cleanName(body.displayName, username),
        salt,
        hash: await hashPassword(password, salt),
        at: Date.now(),
      };
      // Re-check: another signup could have claimed the name while hashing.
      if (store.byName.has(username)) throw new HttpError(409, 'That username is taken.');
      signups.add(ip);
      db.users[user.id] = user;
      store.byName.set(username, user);
      startSession(req, res, user);
      return stateFor(user);
    },

    'POST /api/login': async ({ req, res, body }) => {
      const ip = clientIp(req);
      const username = String(body.username || '').trim().toLowerCase();
      if (
        loginFails.count(`ip:${ip}`) >= 20 ||
        loginFails.count(`pair:${ip}|${username}`) >= 10 ||
        loginFails.count(`u:${username}`) >= 200
      ) {
        throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
      }
      const user = store.byName.get(username);
      // Hash even when the user is unknown so timing doesn't reveal usernames.
      const hash = await hashPassword(String(body.password || ''), (user && user.salt) || 'no-such-user');
      if (!user || !user.hash || !safeEqual(hash, user.hash)) {
        loginFails.add(`ip:${ip}`);
        loginFails.add(`pair:${ip}|${username}`);
        loginFails.add(`u:${username}`);
        throw new HttpError(401, 'Wrong username or password.');
      }
      startSession(req, res, user);
      return stateFor(user);
    },

    'POST /api/logout': async ({ req, res, user }) => {
      if (user && user.guest) removeGuest(user.id);
      const token = parseCookies(req.headers.cookie)[cookieName(req)];
      if (token) {
        const mine = sha256(token);
        endSessions((key) => key === mine);
      }
      setCookie(req, res, '', 0);
      return {};
    },

    // Signs this person out on every device, including this one.
    'POST /api/logout-all': async ({ req, res, user }) => {
      endSessions((_key, session) => session.userId === user.id);
      setCookie(req, res, '', 0);
      return {};
    },

    // Changing the password signs out every other device.
    'POST /api/password': async ({ req, user, body }) => {
      if (loginFails.count(`pw:${user.id}`) >= 10) {
        throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.');
      }
      const next = String(body.next || '');
      if (next.length < 8 || next.length > 200) throw new HttpError(400, 'Use a password of at least 8 characters.');
      // Someone who joined with just the invite code has no password yet and is setting their first.
      if (user.hash) {
        const current = await hashPassword(String(body.current || ''), user.salt);
        if (!safeEqual(current, user.hash)) {
          loginFails.add(`pw:${user.id}`);
          throw new HttpError(403, 'That is not your current password.');
        }
      }
      user.salt = crypto.randomBytes(16).toString('hex');
      user.hash = await hashPassword(next, user.salt);
      store.save();
      const keep = sessionOf(req).key;
      endSessions((key, session) => session.userId === user.id && key !== keep);
      return {};
    },

    'GET /api/me': async ({ user }) => stateFor(user),

    'POST /api/contacts/request': async ({ user, body }) => {
      const username = String(body.username || '').trim().toLowerCase().replace(/^@/, '');
      const target = store.byName.get(username);
      if (!target) throw new HttpError(404, `Nobody here is called @${username}.`);
      if (target.id === user.id) throw new HttpError(400, 'That is you.');
      if (areContacts(user.id, target.id)) throw new HttpError(409, `${target.displayName} is already a contact.`);

      const theyAsked = db.requests.some((r) => r.from === target.id && r.to === user.id);
      if (theyAsked) {
        link(user.id, target.id);
      } else if (!db.requests.some((r) => r.from === user.id && r.to === target.id)) {
        if (db.requests.filter((r) => r.from === user.id).length >= 50) {
          throw new HttpError(429, 'You have a lot of requests waiting. Let some be answered first.');
        }
        db.requests.push({ from: user.id, to: target.id, at: Date.now() });
        if (!hasVisibleSocket(target.id)) {
          pushTo(target.id, { kind: 'request', name: user.displayName }, { TTL: 24 * 60 * 60 });
        }
      }
      store.save();
      sendUser(target.id, { type: 'contacts-changed' });
      sendUser(user.id, { type: 'contacts-changed' });
      return stateFor(user);
    },

    'POST /api/contacts/respond': async ({ user, body }) => {
      const from = String(body.userId || '');
      if (!own(db.users, from) || !db.requests.some((r) => r.from === from && r.to === user.id)) {
        throw new HttpError(404, 'That request is no longer there.');
      }
      if (body.accept) {
        link(user.id, from);
      } else {
        db.requests = db.requests.filter((r) => !(r.from === from && r.to === user.id));
      }
      store.save();
      sendUser(from, { type: 'contacts-changed' });
      sendUser(user.id, { type: 'contacts-changed' });
      return stateFor(user);
    },

    'POST /api/contacts/remove': async ({ user, body }) => {
      const other = String(body.userId || '');
      if (!own(db.users, other)) throw new HttpError(404, 'That person is not here any more.');
      unlink(user.id, other);
      db.requests = db.requests.filter((r) => !(r.from === user.id && r.to === other));
      store.save();
      sendUser(other, { type: 'contacts-changed' });
      sendUser(user.id, { type: 'contacts-changed' });
      return stateFor(user);
    },

    // ---- the administrator: everyone's account, and the call log

    'GET /api/admin/overview': async ({ user }) => {
      requireAdmin(user);
      const name = (id) => (db.users[id] ? db.users[id].displayName : '');
      return {
        accounts: Object.values(db.users)
          .filter((u) => !u.guest)
          .map((u) => ({
            id: u.id,
            username: u.username,
            displayName: u.displayName,
            admin: Boolean(u.admin),
            createdAt: u.at,
            lastSeen: u.seen || null,
            online: isOnline(u.id),
            hasPassword: Boolean(u.hash),
            contacts: contactsOf(u.id).length,
            isContact: areContacts(user.id, u.id),
          }))
          .sort((a, b) => a.username.localeCompare(b.username)),
        calls: db.calls.slice(-300).reverse(),
        inProgress: [...calls.values()].map((call) => ({
          from: name(call.from),
          to: name(call.to),
          video: call.video,
          state: call.state,
          at: call.at,
        })),
        guests: Object.values(db.users).filter((u) => u.guest).length,
        room: [...room.keys()].map(roomPeer),
        roomMax,
        roomLocked: Boolean(roomPassword),
      };
    },

    'POST /api/admin/remove': async ({ user, body }) => {
      requireAdmin(user);
      const target = adminTarget(user, body.userId);
      removeUser(target.id);
      return {};
    },

    'POST /api/admin/signout': async ({ user, body }) => {
      requireAdmin(user);
      const target = adminTarget(user, body.userId);
      endSessions((_key, session) => session.userId === target.id);
      return {};
    },

    'POST /api/admin/password': async ({ user, body }) => {
      requireAdmin(user);
      const target = adminTarget(user, body.userId);
      const next = String(body.next || '');
      if (next.length < 8 || next.length > 200) throw new HttpError(400, 'Use a password of at least 8 characters.');
      target.salt = crypto.randomBytes(16).toString('hex');
      target.hash = await hashPassword(next, target.salt);
      store.save();
      endSessions((_key, session) => session.userId === target.id);
      return {};
    },

    // Puts someone straight into the administrator's contacts, without a request.
    'POST /api/admin/contact': async ({ user, body }) => {
      requireAdmin(user);
      const target = adminTarget(user, body.userId);
      link(user.id, target.id);
      store.save();
      sendUser(target.id, { type: 'contacts-changed' });
      return stateFor(user);
    },

    // The room needs no account. Someone who is not signed in gets a temporary
    // guest identity, provided they have the invite code (it rides in the link)
    // and, when the room has one, its password (which does not).
    'POST /api/room/join': async ({ req, res, user, body, sessionKey }) => {
      if (user && (!user.guest || user.room)) {
        if (!roomOpenFor(sessionKey, user)) {
          checkRoomPassword(req, body.password);
          openRoomFor(sessionKey);
        }
        return stateFor(user);
      }
      const ip = clientIp(req);
      if (guestJoins.count(ip) >= 30) throw new HttpError(429, 'Too many tries from this network. Wait a while and try again.');
      checkInvite(body.inviteCode);
      checkRoomPassword(req, body.password); // before a guest is made: no password, no identity here at all
      if (user) removeGuest(user.id); // a call-link guest becoming a room guest
      if (Object.values(db.users).filter((u) => u.guest).length >= 200) {
        throw new HttpError(503, 'Too many guests right now. Try again in a little while.');
      }
      guestJoins.add(ip);
      const guest = {
        id: newId(),
        username: `guest-${crypto.randomBytes(3).toString('hex')}`,
        displayName: cleanName(body.name, '') || `Guest ${100 + crypto.randomInt(900)}`,
        guest: true,
        room: true,
        at: Date.now(),
      };
      db.users[guest.id] = guest;
      openRoomFor(startSession(req, res, guest));
      return stateFor(guest);
    },

    // Create, replace or turn off the caller's own call link.
    'POST /api/link': async ({ user, body }) => {
      const current = linkOf(user.id);
      if (current) {
        delete db.links[current];
        purgeGuests((guest) => guest.host === user.id);
      }
      if (body.action !== 'disable') {
        db.links[crypto.randomBytes(16).toString('base64url')] = { userId: user.id, at: Date.now() };
      }
      store.save();
      return stateFor(user);
    },

    'GET /api/join/:token': async ({ user, params }) => {
      const host = hostOfLink(params.token);
      return {
        host: publicUser(host),
        signedIn: Boolean(user && !user.guest),
        self: Boolean(user && user.id === host.id),
      };
    },

    'POST /api/join/:token': async ({ req, res, user, body, params }) => {
      const host = hostOfLink(params.token);

      // Someone with an account: the link sends the host a contact request,
      // which the host still has to accept. (A link can be replaced or turned
      // off; a contact made behind the host's back could not be.)
      if (user && !user.guest) {
        if (user.id !== host.id && !areContacts(user.id, host.id)) {
          if (db.requests.some((r) => r.from === host.id && r.to === user.id)) {
            link(user.id, host.id);
          } else if (!db.requests.some((r) => r.from === user.id && r.to === host.id)) {
            db.requests.push({ from: user.id, to: host.id, at: Date.now() });
          }
          store.save();
          sendUser(host.id, { type: 'contacts-changed' });
          sendUser(user.id, { type: 'contacts-changed' });
        }
        return stateFor(user);
      }

      const ip = clientIp(req);
      if (guestJoins.count(ip) >= 30) throw new HttpError(429, 'Too many tries from this network. Wait a while and try again.');
      const name = cleanName(body.name, '');
      if (!name) throw new HttpError(400, 'Enter your name so they know who is calling.');
      if (user) removeGuest(user.id); // joining again, perhaps under another name
      if (Object.values(db.users).filter((u) => u.guest).length >= 200) {
        throw new HttpError(503, 'Too many guests right now. Try again in a little while.');
      }
      guestJoins.add(ip);
      const guest = {
        id: newId(),
        username: `guest-${crypto.randomBytes(3).toString('hex')}`,
        displayName: name,
        guest: true,
        host: host.id,
        at: Date.now(),
      };
      db.users[guest.id] = guest;
      db.contacts[guest.id] = [host.id]; // one way: the guest may ring the host, nothing more
      startSession(req, res, guest);
      return stateFor(guest);
    },

    'POST /api/push/subscribe': async ({ user, body }) => {
      const sub = body.subscription;
      if (!push) throw new HttpError(503, 'Notifications are not available on this server.');
      if (!validPushSubscription(sub)) throw new HttpError(400, 'Unrecognised push subscription.');
      // A device belongs to whoever signed in on it last.
      for (const id of Object.keys(db.push)) {
        db.push[id] = db.push[id].filter((s) => s.endpoint !== sub.endpoint);
      }
      const list = db.push[user.id] || [];
      list.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
      db.push[user.id] = list.slice(-10);
      store.save();
      return {};
    },

    'POST /api/push/unsubscribe': async ({ user, body }) => {
      db.push[user.id] = (db.push[user.id] || []).filter((s) => s.endpoint !== body.endpoint);
      store.save();
      return {};
    },
  };

  function requireAdmin(user) {
    if (!user.admin) throw new HttpError(403, 'Only the administrator can do that.');
  }

  function adminTarget(admin, id) {
    const target = own(db.users, id);
    if (!target || target.guest) throw new HttpError(404, 'That account is not here any more.');
    if (target.id === admin.id) throw new HttpError(400, 'That is your own account.');
    return target;
  }

  // Creates the administrator account, or changes its password. The password
  // is given on the machine that runs the server (the server app's Settings,
  // or ADMIN_PASSWORD); it is never part of the program itself.
  async function setAdminPassword(password) {
    const next = String(password || '');
    if (next.length < 8 || next.length > 200) throw new Error('Use a password of at least 8 characters.');
    let admin = store.byName.get(ADMIN_USERNAME);
    if (admin && admin.hash && safeEqual(await hashPassword(next, admin.salt), admin.hash)) {
      admin.admin = true;
      return; // unchanged: leave the administrator signed in
    }
    if (!admin) {
      admin = { id: newId(), username: ADMIN_USERNAME, displayName: 'Admin', at: Date.now() };
      db.users[admin.id] = admin;
      store.byName.set(ADMIN_USERNAME, admin);
    }
    admin.admin = true;
    admin.salt = crypto.randomBytes(16).toString('hex');
    admin.hash = await hashPassword(next, admin.salt);
    store.save();
    endSessions((_key, session) => session.userId === admin.id);
  }

  const hasAdmin = () => {
    const admin = store.byName.get(ADMIN_USERNAME);
    return Boolean(admin && admin.admin && admin.hash);
  };

  function hostOfLink(token) {
    const entry = own(db.links, token);
    const host = entry && own(db.users, entry.userId);
    if (!host) throw new HttpError(404, 'This call link is no longer active. Ask for a new one.');
    return host;
  }

  const PUBLIC_ROUTES = new Set([
    'GET /api/config',
    'POST /api/register',
    'POST /api/quick-join',
    'POST /api/login',
    'POST /api/logout',
    'GET /api/join/:token',
    'POST /api/join/:token',
    'POST /api/room/join',
  ]);
  // Everything else is off limits to guests.
  const GUEST_ROUTES = new Set([...PUBLIC_ROUTES, 'GET /api/me']);

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          reject(new HttpError(413, 'Request too large.'));
          req.removeAllListeners('data');
          req.resume(); // discard the rest; the handler closes the connection
        } else {
          chunks.push(chunk);
        }
      });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(parsed && typeof parsed === 'object' ? parsed : {});
        } catch {
          reject(new HttpError(400, 'Invalid JSON.'));
        }
      });
      req.on('error', reject);
    });
  }

  function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  async function handleApi(req, res, pathname) {
    const params = {};
    const join = /^\/api\/join\/([\w-]{16,64})$/.exec(pathname);
    if (join) params.token = join[1];
    const key = `${req.method} ${join ? '/api/join/:token' : pathname}`;
    const route = routes[key];
    try {
      if (!route) throw new HttpError(404, 'Not found.');
      let body = {};
      if (req.method === 'POST') {
        if (!sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused.');
        if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
          throw new HttpError(415, 'Send JSON.');
        }
        body = await readJson(req);
      }
      const session = sessionOf(req);
      const user = session ? session.user : null;
      if (!user && !PUBLIC_ROUTES.has(key)) throw new HttpError(401, 'Sign in first.');
      if (user && user.guest && !GUEST_ROUTES.has(key)) throw new HttpError(403, 'Guests can only make their call.');
      sendJson(res, 200, await route({ req, res, body, user, params, sessionKey: session ? session.key : null }));
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status === 413) {
          res.setHeader('Connection', 'close');
          res.on('finish', () => req.destroy());
        }
        return sendJson(res, err.status, { error: err.message, ...(err.code ? { code: err.code } : {}) });
      }
      console.error(err);
      sendJson(res, 500, { error: 'Something went wrong on the server.' });
    }
  }

  // --------------------------------------------------------------- static

  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      rel = '/';
    }
    if (rel.includes('\0')) {
      res.writeHead(400);
      return res.end();
    }
    if (rel === '/' || /^\/j\/[\w-]{16,64}$/.test(rel)) rel = '/index.html'; // call links open the app
    const file = path.join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403);
      return res.end();
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Not found');
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  }

  function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    // Once a browser has reached us over https, it should never fall back to http.
    if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self)');
    // The page may only talk to this server: its own address, over http(s) and
    // over the WebSocket. No other host, for any kind of request.
    const host = String(req.headers.host || '');
    const sockets = /^[\w.-]+(:\d+)?$/.test(host) ? ` ws://${host} wss://${host}` : '';
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; connect-src 'self'${sockets}; img-src 'self' data:; media-src 'self' blob: mediastream:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    );
    let pathname;
    try {
      ({ pathname } = new URL(req.url, 'http://localhost'));
    } catch {
      res.writeHead(400);
      return res.end();
    }
    if (pathname.startsWith('/api/')) return handleApi(req, res, pathname);
    return serveStatic(req, res, pathname);
  }

  // A request this server cannot make sense of gets a 400, never a crash.
  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });

  // ------------------------------------------------------------ websocket

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  server.on('upgrade', (req, socket, head) => {
    let session = null;
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/ws' && sameOrigin(req, { required: true })) session = sessionOf(req);
    } catch {
      session = null;
    }
    if (!session) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    const { user } = session;
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.userId = user.id;
      ws.sessionKey = session.key;
      ws.visible = true;
      ws.alive = true;
      ws.on('pong', () => {
        ws.alive = true;
      });
      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;
        try {
          onMessage(ws, msg);
        } catch (err) {
          console.error(err); // one bad message must not take the server down
        }
      });
      ws.on('close', () => onSocketClose(ws));
      ws.on('error', () => {});
      onSocketOpen(ws);
    });
  });

  // Guests are temporary. None survive a restart, and idle ones are cleared out.
  purgeGuests(() => true);
  for (const [key, session] of Object.entries(db.sessions)) {
    const owner = own(db.users, session.userId);
    if (!owner || Date.now() - session.at > SESSION_MAX_AGE_S * 1000) delete db.sessions[key];
  }
  const guestSweep = setInterval(() => {
    const cutoff = Date.now() - GUEST_MAX_AGE_S * 1000;
    purgeGuests((guest) => guest.at < cutoff && !isOnline(guest.id));
  }, 30 * 60 * 1000);
  guestSweep.unref();

  // Drop sockets whose other end vanished without saying goodbye. The pings
  // also keep idle connections open through tunnels and proxies.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
    }
  }, 25_000);
  heartbeat.unref();

  function close() {
    clearInterval(heartbeat);
    clearInterval(guestSweep);
    for (const call of [...calls.values()]) endCall(call, 'disconnected');
    for (const ws of wss.clients) ws.terminate();
    if (store.timer) store.flush();
    return new Promise((resolve) => server.close(resolve));
  }

  // Takes effect for the very next sign-up. People already signed in are not
  // affected; earlier wrong guesses are forgotten.
  function setInviteCode(code) {
    inviteCode = String(code || '');
    stats.wrongInvite = 0;
    signupTries.reset();
  }

  setRoomPassword(opts.roomPassword ?? process.env.ROOM_PASSWORD ?? '');

  const adminPassword = opts.adminPassword ?? process.env.ADMIN_PASSWORD;
  const ready = adminPassword
    ? setAdminPassword(adminPassword).catch((err) => console.error(`Administrator account: ${err.message}`))
    : Promise.resolve();

  return { server, store, close, setInviteCode, setRoomPassword, setAdminPassword, hasAdmin, ready, stats };
}

// ------------------------------------------------------------------- main

// Starts cloudflared so the local server is reachable from the internet.
// Without a token it opens a free "quick tunnel" whose address changes on
// every start; with a Cloudflare tunnel token it serves the fixed address
// configured for that tunnel.
function startTunnel({ port, bin = 'cloudflared', token = '', onUrl = () => {}, onError = () => {}, onExit = () => {} }) {
  const args = token
    ? ['tunnel', '--no-autoupdate', 'run']
    : ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`];
  const env = { ...process.env };
  // cloudflared has no business knowing the server's own secrets.
  for (const name of ['INVITE_CODE', 'ROOM_PASSWORD', 'ADMIN_PASSWORD', 'ICE_SERVERS', 'TURN_SECRET', 'TURN_URLS']) delete env[name];
  if (token) env.TUNNEL_TOKEN = token; // not on the command line, where other programs could read it
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env, windowsHide: true });
  let announced = false;
  const scan = (chunk) => {
    const text = chunk.toString();
    const quick = /https:\/\/(?!api\.)[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com/.exec(text);
    if (announced) return;
    if (quick) {
      announced = true;
      onUrl(quick[0]);
    } else if (token && /Registered tunnel connection/i.test(text)) {
      announced = true;
      onUrl(null); // connected; the address is whatever the tunnel is set up to serve
    }
  };
  child.stdout.on('data', scan);
  child.stderr.on('data', scan);
  child.on('error', onError);
  child.on('exit', (code) => onExit(code));
  return child;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '127.0.0.1';
  let publicUrl = process.env.PUBLIC_URL || '';
  let app;
  try {
    app = createApp({ getPublicUrl: () => publicUrl });
  } catch (err) {
    console.error(`\n  Parlor could not start: ${err.message}\n`);
    process.exit(1);
  }
  let tunnel = null;

  app.server.listen(port, host, () => {
    console.log(`\n  Parlor v${VERSION} is running at http://localhost:${port}`);
    if (process.argv.includes('--tunnel')) {
      console.log('  Opening a public link…');
      tunnel = startTunnel({
        port,
        token: process.env.TUNNEL_TOKEN || '',
        onUrl: (url) => {
          if (!url) return console.log('\n  The tunnel is connected. Parlor is live at your tunnel\'s address.\n');
          publicUrl = url;
          console.log(`\n  Share this link — it works from anywhere:\n\n    ${url}\n`);
          console.log('  The address changes each time you restart. See README.md for a permanent one.\n');
        },
        onError: (err) => {
          if (err.code === 'ENOENT') {
            console.error('\n  --tunnel needs cloudflared, which is not installed.');
            console.error('  Get it from https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
            console.error('  (macOS: brew install cloudflared · Windows: winget install Cloudflare.cloudflared)\n');
          } else {
            console.error('Could not start the tunnel:', err.message);
          }
        },
        onExit: (code) => {
          if (code) console.error(`The tunnel stopped (exit ${code}).`);
        },
      });
    } else {
      console.log('  This address only works on this computer. Run "npm run tunnel" for a link that works anywhere.\n');
    }
  });

  const shutdown = () => {
    if (tunnel) tunnel.kill();
    app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createApp, startTunnel, VERSION };
