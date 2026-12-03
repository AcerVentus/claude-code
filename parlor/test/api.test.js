'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { createApp } = require('../server');

const PUSH_SUB = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) },
};

async function start(opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parlor-test-'));
  const pushes = [];
  const app = createApp({
    dataDir,
    push: { publicKey: 'test-key', send: async (sub, payload) => pushes.push({ sub, payload: JSON.parse(payload) }) },
    ...opts,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return {
    app,
    base,
    pushes,
    dataDir,
    async stop() {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

function client(base) {
  let cookie = '';
  const origin = base;
  return {
    get cookie() {
      return cookie;
    },
    async call(pathname, body, headers = {}) {
      const res = await fetch(base + pathname, {
        method: body ? 'POST' : 'GET',
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Origin: origin, Cookie: cookie, ...headers },
        body: body ? JSON.stringify(body) : undefined,
      });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, body: await res.json() };
    },
    socket(headers = {}) {
      const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Cookie: cookie, Origin: origin, ...headers } });
      const inbox = [];
      const waiters = [];
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        const i = waiters.findIndex((w) => w.match(msg));
        if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
        else inbox.push(msg);
      });
      ws.next = (type, ms = 2000) => {
        const match = (m) => m.type === type;
        const i = inbox.findIndex(match);
        if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`timed out waiting for "${type}"`)), ms);
          waiters.push({ match, resolve: (m) => (clearTimeout(timer), resolve(m)) });
        });
      };
      ws.say = (msg) => ws.send(JSON.stringify(msg));
      ws.opened = new Promise((resolve, reject) => {
        ws.on('open', resolve);
        ws.on('error', reject);
      });
      return ws;
    },
  };
}

async function pair2(base, inviteCode) {
  const ana = client(base);
  await ana.call('/api/register', { username: 'ana', password: 'password-one', inviteCode });
  return { ana };
}

async function pair(base) {
  const ana = client(base);
  const ben = client(base);
  const a = await ana.call('/api/register', { username: 'ana', password: 'password-one', displayName: 'Ana Ruiz' });
  const b = await ben.call('/api/register', { username: 'ben', password: 'password-two', displayName: 'Ben Okafor' });
  await ana.call('/api/contacts/request', { username: 'ben' });
  await ben.call('/api/contacts/respond', { userId: a.body.user.id, accept: true });
  return { ana, ben, anaId: a.body.user.id, benId: b.body.user.id };
}

test('accounts: register, sign in, and reject bad input', async () => {
  const s = await start();
  try {
    const c = client(s.base);
    assert.equal((await c.call('/api/me')).status, 401);
    assert.equal((await c.call('/api/register', { username: 'x', password: 'password-one' })).status, 400);
    assert.equal((await c.call('/api/register', { username: 'ana', password: 'short' })).status, 400);

    const made = await c.call('/api/register', { username: 'Ana', password: 'password-one', displayName: 'Ana' });
    assert.equal(made.status, 200);
    assert.equal(made.body.user.username, 'ana');
    assert.match(c.cookie, /^parlor_sid=/);
    assert.equal((await c.call('/api/me')).body.user.displayName, 'Ana');

    const dupe = await client(s.base).call('/api/register', { username: 'ana', password: 'password-two' });
    assert.equal(dupe.status, 409);

    const other = client(s.base);
    assert.equal((await other.call('/api/login', { username: 'ana', password: 'wrong-password' })).status, 401);
    assert.equal((await other.call('/api/login', { username: 'ana', password: 'password-one' })).status, 200);

    await c.call('/api/logout', {});
    assert.equal((await c.call('/api/me')).status, 401);

    const stored = fs.readFileSync(path.join(s.dataDir, 'db.json'), 'utf8');
    assert.ok(!stored.includes('password-one'), 'passwords are never stored in the clear');
  } finally {
    await s.stop();
  }
});

test('accounts: invite code gates sign-up; cross-site posts are refused', async () => {
  const s = await start({ inviteCode: 'friends-only' });
  try {
    const c = client(s.base);
    assert.equal((await c.call('/api/config')).body.inviteRequired, true);
    assert.equal((await c.call('/api/register', { username: 'ana', password: 'password-one' })).status, 403);
    const ok = await c.call('/api/register', { username: 'ana', password: 'password-one', inviteCode: 'friends-only' });
    assert.equal(ok.status, 200);

    const evil = await c.call('/api/logout', {}, { Origin: 'https://evil.example' });
    assert.equal(evil.status, 403);
    assert.equal((await c.call('/api/me')).status, 200);
  } finally {
    await s.stop();
  }
});

test('contacts: request, accept, remove', async () => {
  const s = await start();
  try {
    const ana = client(s.base);
    const ben = client(s.base);
    const a = await ana.call('/api/register', { username: 'ana', password: 'password-one' });
    await ben.call('/api/register', { username: 'ben', password: 'password-two' });

    assert.equal((await ana.call('/api/contacts/request', { username: 'nobody' })).status, 404);
    assert.equal((await ana.call('/api/contacts/request', { username: 'ana' })).status, 400);

    const sent = await ana.call('/api/contacts/request', { username: '@Ben' });
    assert.equal(sent.body.outgoing[0].username, 'ben');
    assert.equal(sent.body.contacts.length, 0);

    const seen = await ben.call('/api/me');
    assert.equal(seen.body.incoming[0].username, 'ana');

    const accepted = await ben.call('/api/contacts/respond', { userId: a.body.user.id, accept: true });
    assert.equal(accepted.body.contacts[0].username, 'ana');
    assert.equal(accepted.body.incoming.length, 0);
    assert.equal((await ana.call('/api/me')).body.contacts[0].username, 'ben');

    const removed = await ben.call('/api/contacts/remove', { userId: a.body.user.id });
    assert.equal(removed.body.contacts.length, 0);
    assert.equal((await ana.call('/api/me')).body.contacts.length, 0);
  } finally {
    await s.stop();
  }
});

test('contacts: two people asking each other are connected straight away', async () => {
  const s = await start();
  try {
    const ana = client(s.base);
    const ben = client(s.base);
    await ana.call('/api/register', { username: 'ana', password: 'password-one' });
    await ben.call('/api/register', { username: 'ben', password: 'password-two' });
    await ana.call('/api/contacts/request', { username: 'ben' });
    const both = await ben.call('/api/contacts/request', { username: 'ana' });
    assert.equal(both.body.contacts[0].username, 'ana');
  } finally {
    await s.stop();
  }
});

test('sockets: need a session and a matching origin', async () => {
  const s = await start();
  try {
    const anon = client(s.base).socket();
    await assert.rejects(anon.opened);

    const { ana } = await pair(s.base);
    const foreign = ana.socket({ Origin: 'https://evil.example' });
    await assert.rejects(foreign.opened);

    const good = ana.socket();
    await good.opened;
    assert.equal((await good.next('hello')).type, 'hello');
    good.close();
  } finally {
    await s.stop();
  }
});

test('calls: ring, accept, relay signals both ways, hang up', async () => {
  const s = await start();
  try {
    const { ana, ben, anaId, benId } = await pair(s.base);
    const a = ana.socket();
    await a.opened;
    await a.next('hello');
    const b = ben.socket();
    await b.opened;
    assert.deepEqual((await b.next('hello')).online, [anaId]);
    assert.deepEqual(await a.next('presence'), { type: 'presence', userId: benId, online: true });

    const callId = 'call-0001-abcdef';
    a.say({ type: 'call', callId, to: benId, video: true });
    assert.equal((await a.next('ringing')).online, true);
    const incoming = await b.next('incoming');
    assert.equal(incoming.call.id, callId);
    assert.equal(incoming.call.peer.username, 'ana');
    assert.equal(incoming.call.video, true);
    assert.equal(s.pushes.length, 0, 'no push when the app is open and visible');

    // Signals are refused until the call is answered.
    a.say({ type: 'signal', callId, data: { early: true } });

    b.say({ type: 'accept', callId });
    await a.next('accepted');

    a.say({ type: 'signal', callId, data: { description: { type: 'offer', sdp: 'x' } } });
    assert.deepEqual((await b.next('signal')).data, { description: { type: 'offer', sdp: 'x' } });
    b.say({ type: 'signal', callId, data: { description: { type: 'answer', sdp: 'y' } } });
    assert.deepEqual((await a.next('signal')).data, { description: { type: 'answer', sdp: 'y' } });

    b.say({ type: 'end', callId });
    assert.equal((await a.next('ended')).reason, 'hangup');
    assert.equal((await b.next('ended')).reason, 'hangup');

    // Both are free to call again.
    b.say({ type: 'call', callId: 'call-0002-abcdef', to: anaId, video: false });
    assert.equal((await a.next('incoming')).call.video, false);
    a.say({ type: 'end', callId: 'call-0002-abcdef' });
    assert.equal((await b.next('ended')).reason, 'declined');
    a.close();
    b.close();
  } finally {
    await s.stop();
  }
});

test('calls: strangers cannot ring you, busy and unanswered calls end cleanly', async () => {
  const s = await start({ ringTimeoutMs: 150 });
  try {
    const { ana, ben, anaId, benId } = await pair(s.base);
    const cat = client(s.base);
    const c0 = await cat.call('/api/register', { username: 'cat', password: 'password-three' });
    await cat.call('/api/contacts/request', { username: 'ana' });
    await ana.call('/api/contacts/respond', { userId: c0.body.user.id, accept: true });

    const a = ana.socket();
    const b = ben.socket();
    const c = cat.socket();
    await Promise.all([a.opened, b.opened, c.opened]);

    // Cat and Ben are not contacts.
    c.say({ type: 'call', callId: 'call-stranger-1', to: benId, video: true });
    assert.equal((await c.next('ended')).reason, 'unavailable');

    a.say({ type: 'call', callId: 'call-ring-0001', to: benId, video: true });
    await b.next('incoming');
    c.say({ type: 'call', callId: 'call-busy-0001', to: anaId, video: true });
    assert.equal((await c.next('ended')).reason, 'busy');

    assert.equal((await a.next('ended')).reason, 'missed');
    assert.equal((await b.next('ended')).reason, 'missed');
    a.close();
    b.close();
    c.close();
  } finally {
    await s.stop();
  }
});

test('calls: an offline contact is rung by push, and can answer after opening the app', async () => {
  const s = await start();
  try {
    const { ana, ben, benId } = await pair(s.base);
    const a = ana.socket();
    await a.opened;

    // No app open and no push subscription: there is no way to reach Ben.
    a.say({ type: 'call', callId: 'call-push-0000', to: benId, video: true });
    assert.equal((await a.next('ended')).reason, 'unavailable');

    assert.equal((await ben.call('/api/push/subscribe', { subscription: { ...PUSH_SUB, endpoint: 'https://192.168.1.1/x' } })).status, 400);
    assert.equal((await ben.call('/api/push/subscribe', { subscription: PUSH_SUB })).status, 200);

    a.say({ type: 'call', callId: 'call-push-0001', to: benId, video: true });
    assert.equal((await a.next('ringing')).online, false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(s.pushes.length, 1);
    assert.equal(s.pushes[0].payload.kind, 'ring');
    assert.equal(s.pushes[0].payload.name, 'Ana Ruiz');

    // Ben taps the notification; the app opens and learns about the call.
    const b = ben.socket();
    await b.opened;
    const hello = await b.next('hello');
    assert.equal(hello.incoming.id, 'call-push-0001');
    b.say({ type: 'accept', callId: 'call-push-0001' });
    await a.next('accepted');

    a.say({ type: 'end', callId: 'call-push-0001' });
    await b.next('ended');

    // An unanswered pushed call turns into a "missed call" notification.
    b.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    a.say({ type: 'call', callId: 'call-push-0002', to: benId, video: false });
    await a.next('ringing');
    a.say({ type: 'end', callId: 'call-push-0002' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // "answered" replaces the ring notification on devices that were rung while closed.
    assert.deepEqual(s.pushes.map((p) => p.payload.kind), ['ring', 'answered', 'ring', 'missed']);
    a.close();
  } finally {
    await s.stop();
  }
});

test('calls: a dropped socket can reclaim its call; a vanished one ends it', async () => {
  const s = await start({ graceMs: 200 });
  try {
    const { ana, ben, benId } = await pair(s.base);
    let a = ana.socket();
    const b = ben.socket();
    await Promise.all([a.opened, b.opened]);

    a.say({ type: 'call', callId: 'call-drop-0001', to: benId, video: true });
    await b.next('incoming');
    b.say({ type: 'accept', callId: 'call-drop-0001' });
    await a.next('accepted');

    a.terminate();
    await new Promise((resolve) => setTimeout(resolve, 30));
    b.say({ type: 'signal', callId: 'call-drop-0001', data: { candidate: 'held' } });

    a = ana.socket();
    await a.opened;
    a.say({ type: 'resume', callId: 'call-drop-0001' });
    assert.equal((await a.next('resumed')).state, 'active');
    assert.deepEqual((await a.next('signal')).data, { candidate: 'held' });

    // Past the grace period the call is still alive because Ana came back.
    await new Promise((resolve) => setTimeout(resolve, 300));
    a.say({ type: 'signal', callId: 'call-drop-0001', data: { ok: true } });
    assert.deepEqual((await b.next('signal')).data, { ok: true });

    a.terminate();
    assert.equal((await b.next('ended')).reason, 'disconnected');
    b.close();
  } finally {
    await s.stop();
  }
});

test('call links: a guest can ring the owner, and nothing else', async () => {
  const s = await start();
  try {
    const { ana, anaId, benId } = await pair(s.base);
    assert.equal((await ana.call('/api/me')).body.link, null);
    const token = (await ana.call('/api/link', { action: 'create' })).body.link;
    assert.match(token, /^[\w-]{16,}$/);

    const guest = client(s.base);
    const info = await guest.call(`/api/join/${token}`);
    assert.equal(info.body.host.username, 'ana');
    assert.equal(info.body.signedIn, false);
    assert.equal((await guest.call(`/api/join/${token}`, { name: '  ' })).status, 400);

    const joined = await guest.call(`/api/join/${token}`, { name: 'Sam' });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.user.guest, true);
    assert.equal(joined.body.user.displayName, 'Sam');
    assert.equal(joined.body.host.username, 'ana');
    assert.deepEqual(joined.body.contacts, [], 'a guest sees nothing about the host beyond their name');

    // A guest cannot use the rest of the service.
    assert.equal((await guest.call('/api/contacts/request', { username: 'ben' })).status, 403);
    assert.equal((await guest.call('/api/link', { action: 'create' })).status, 403);

    const a = ana.socket();
    await a.opened;
    const g = guest.socket();
    await g.opened;
    assert.deepEqual((await g.next('hello')).online, [], 'a guest is not told whether the host is online');

    g.say({ type: 'call', callId: 'call-guest-0001', to: benId, video: true });
    assert.equal((await g.next('ended')).reason, 'unavailable');

    g.say({ type: 'call', callId: 'call-guest-0002', to: anaId, video: true });
    const incoming = await a.next('incoming');
    assert.equal(incoming.call.peer.displayName, 'Sam');
    assert.equal(incoming.call.peer.guest, true);
    a.say({ type: 'accept', callId: 'call-guest-0002' });
    await g.next('accepted');
    g.say({ type: 'end', callId: 'call-guest-0002' });
    await a.next('ended');

    // The guest never shows up among the owner's contacts.
    assert.deepEqual((await ana.call('/api/me')).body.contacts.map((c) => c.username), ['ben']);

    // Replacing the link cuts off the old one and everyone who came in through it.
    const next = (await ana.call('/api/link', { action: 'create' })).body.link;
    assert.notEqual(next, token);
    assert.equal((await guest.call('/api/me')).status, 401);
    assert.equal((await client(s.base).call(`/api/join/${token}`)).status, 404);

    // Someone with an account who opens the link sends a request; the owner still decides.
    const cat = client(s.base);
    const catId = (await cat.call('/api/register', { username: 'cat', password: 'password-three' })).body.user.id;
    assert.equal((await cat.call(`/api/join/${next}`)).body.signedIn, true);
    const asked = await cat.call(`/api/join/${next}`, {});
    assert.deepEqual(asked.body.contacts, []);
    assert.deepEqual(asked.body.outgoing.map((c) => c.username), ['ana']);
    assert.deepEqual((await ana.call('/api/me')).body.incoming.map((c) => c.username), ['cat']);
    await ana.call('/api/contacts/respond', { userId: catId, accept: true });
    assert.deepEqual((await cat.call('/api/me')).body.contacts.map((c) => c.username), ['ana']);

    assert.equal((await ana.call('/api/link', { action: 'disable' })).body.link, null);
    assert.equal((await client(s.base).call(`/api/join/${next}`)).status, 404);
    a.close();
    g.close();
  } finally {
    await s.stop();
  }
});

test('hostile requests get an error, not a crash', async () => {
  const s = await start();
  try {
    const net = require('node:net');
    const { port } = s.app.server.address();
    const raw = (text) =>
      new Promise((resolve) => {
        const socket = net.connect(port, '127.0.0.1', () => socket.write(text));
        let out = '';
        socket.on('data', (chunk) => (out += chunk));
        socket.on('close', () => resolve(out.split('\r\n')[0]));
        socket.on('error', () => resolve('error'));
        setTimeout(() => socket.destroy(), 1000);
      });
    const upgrade = 'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n';
    assert.match(await raw('GET /%00 HTTP/1.1\r\nHost: x\r\n\r\n'), / 400 /);
    assert.match(await raw('GET /icon.svg%00.png HTTP/1.1\r\nHost: x\r\n\r\n'), / 400 /);
    assert.match(await raw('GET //[ HTTP/1.1\r\nHost: x\r\n\r\n'), / 400 /);
    assert.match(await raw(`GET //[ HTTP/1.1\r\nHost: x\r\n${upgrade}\r\n`), / 401 /);
    const big = JSON.stringify({ username: 'x'.repeat(40000) });
    assert.match(
      await raw(`POST /api/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${big.length}\r\n\r\n${big}`),
      / 413 /,
    );

    const { ana, ben, benId } = await pair(s.base);
    for (const userId of ['__proto__', 'constructor', 'nobody-real', 'x'.repeat(5000)]) {
      assert.equal((await ana.call('/api/contacts/remove', { userId })).status, 404);
      assert.equal((await ana.call('/api/contacts/respond', { userId, accept: true })).status, 404);
    }
    assert.ok(!('nobody-real' in s.app.store.data.contacts), 'made-up ids leave nothing behind');
    assert.deepEqual((await ana.call('/api/me')).body.contacts.map((c) => c.username), ['ben']);

    const a = ana.socket();
    await a.opened;
    for (const msg of [{ type: 'call', callId: 'call-proto-0001', to: '__proto__' }, { type: 'signal', callId: {} }, { type: 'resume' }, { type: 'accept', callId: 'constructor' }]) {
      a.say(msg);
    }
    a.say({ type: 'ping' });
    await a.next('pong');
    a.close();
    assert.equal((await ben.call('/api/me')).status, 200, 'the server is still up');
    assert.ok(benId);
  } finally {
    await s.stop();
  }
});

test('sessions: signing out, or changing the password, cuts off other devices', async () => {
  const s = await start();
  try {
    const phone = client(s.base);
    const laptop = client(s.base);
    await phone.call('/api/register', { username: 'ana', password: 'password-one' });
    await laptop.call('/api/login', { username: 'ana', password: 'password-one' });

    // Signing out closes that session's live connection too.
    const live = laptop.socket();
    await live.opened;
    const closed = new Promise((resolve) => live.on('close', resolve));
    await laptop.call('/api/logout', {});
    await closed;
    assert.equal((await laptop.call('/api/me')).status, 401);
    assert.equal((await phone.call('/api/me')).status, 200);

    await laptop.call('/api/login', { username: 'ana', password: 'password-one' });
    assert.equal((await phone.call('/api/password', { current: 'wrong-password', next: 'password-two' })).status, 403);
    assert.equal((await phone.call('/api/password', { current: 'password-one', next: 'short' })).status, 400);
    assert.equal((await phone.call('/api/password', { current: 'password-one', next: 'password-two' })).status, 200);
    assert.equal((await phone.call('/api/me')).status, 200, 'the device that changed it stays signed in');
    assert.equal((await laptop.call('/api/me')).status, 401, 'every other device is signed out');
    assert.equal((await laptop.call('/api/login', { username: 'ana', password: 'password-one' })).status, 401);
    assert.equal((await laptop.call('/api/login', { username: 'ana', password: 'password-two' })).status, 200);

    await phone.call('/api/logout-all', {});
    assert.equal((await phone.call('/api/me')).status, 401);
    assert.equal((await laptop.call('/api/me')).status, 401);

    // A session past its lifetime stops working even if the browser kept the cookie.
    await laptop.call('/api/login', { username: 'ana', password: 'password-two' });
    for (const session of Object.values(s.app.store.data.sessions)) session.at -= 366 * 24 * 60 * 60 * 1000;
    assert.equal((await laptop.call('/api/me')).status, 401);
  } finally {
    await s.stop();
  }
});

test('privacy: pending requests reveal no display name; guessing is throttled', async () => {
  const s = await start({ inviteCode: 'friends-only' });
  try {
    const ana = client(s.base);
    const eve = client(s.base);
    await ana.call('/api/register', { username: 'ana', password: 'password-one', displayName: 'Ana Ruiz', inviteCode: 'friends-only' });
    await eve.call('/api/register', { username: 'eve', password: 'password-two', displayName: 'Eve', inviteCode: 'friends-only' });
    const asked = await eve.call('/api/contacts/request', { username: 'ana' });
    assert.deepEqual(asked.body.outgoing.map((u) => u.displayName), ['ana']);
    assert.ok(!JSON.stringify(asked.body).includes('Ana Ruiz'));

    // Wrong invite codes and taken usernames both count against the same limit.
    const stranger = client(s.base);
    let last;
    for (let i = 0; i < 45; i += 1) {
      last = await stranger.call('/api/register', { username: `guess${i}`, password: 'password-nine', inviteCode: `guess-${i}` });
    }
    assert.equal(last.status, 429);

    // Rate limits follow the address the proxy reports, not one the client made up.
    const fails = [];
    for (let i = 0; i < 25; i += 1) {
      fails.push((await stranger.call('/api/login', { username: 'ana', password: 'nope-nope' }, { 'X-Forwarded-For': `10.0.0.${i}, 203.0.113.9` })).status);
    }
    assert.equal(fails.at(-1), 429);
    // …and someone else's failures do not lock the real owner out.
    assert.equal((await ana.call('/api/login', { username: 'ana', password: 'password-one' }, { 'X-Forwarded-For': '198.51.100.7' })).status, 200);
  } finally {
    await s.stop();
  }
});

test('relay credentials are per person and expire', async () => {
  const s = await start({ iceServers: [], turn: { urls: ['turn:turn.example.com:3478'], secret: 'shared-secret' }, relayOnly: true });
  try {
    const ana = client(s.base);
    const me = (await ana.call('/api/register', { username: 'ana', password: 'password-one' })).body;
    assert.equal(me.relayOnly, true);
    assert.equal(me.iceServers.length, 1);
    const [expiry, id] = me.iceServers[0].username.split(':');
    assert.equal(id, me.user.id);
    assert.ok(Number(expiry) > Date.now() / 1000 && Number(expiry) < Date.now() / 1000 + 7 * 3600);
    const expected = require('node:crypto').createHmac('sha1', 'shared-secret').update(me.iceServers[0].username).digest('base64');
    assert.equal(me.iceServers[0].credential, expected);
  } finally {
    await s.stop();
  }
});

test('invite code: forgiving about how it is typed; joining with just a name', async () => {
  const s = await start({ inviteCode: 'k7m2-x9pq' });
  try {
    // Capitals, spaces and dashes do not matter. A wrong code still does.
    for (const [i, typed] of ['K7M2-X9PQ', ' k7m2 x9pq ', 'k7m2x9pq'].entries()) {
      const made = await client(s.base).call('/api/register', { username: `user${i}`, password: 'password-one', inviteCode: typed });
      assert.equal(made.status, 200, `"${typed}" is accepted`);
    }
    assert.equal((await client(s.base).call('/api/register', { username: 'nope', password: 'password-one', inviteCode: 'k7m2-x9pz' })).status, 403);

    // Name and code only.
    const sam = client(s.base);
    assert.equal((await sam.call('/api/quick-join', { name: 'Sam', inviteCode: 'wrong' })).status, 403);
    assert.equal((await sam.call('/api/quick-join', { name: '', inviteCode: 'k7m2-x9pq' })).status, 400);
    const joined = await sam.call('/api/quick-join', { name: 'Sam Lee', inviteCode: 'K7M2 X9PQ' });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.user.displayName, 'Sam Lee');
    assert.match(joined.body.user.username, /^samlee_\d{4}$/);
    assert.equal(joined.body.hasPassword, false);
    assert.equal(joined.body.user.guest, undefined, 'a full member, not a call-link guest');

    // They can be added like anyone else…
    const other = client(s.base);
    await other.call('/api/login', { username: 'user0', password: 'password-one' });
    assert.equal((await other.call('/api/contacts/request', { username: joined.body.user.username })).status, 200);
    assert.equal((await sam.call('/api/me')).body.incoming.length, 1);

    // …cannot be signed into with a password they never set…
    assert.equal((await client(s.base).call('/api/login', { username: joined.body.user.username, password: '' })).status, 401);
    assert.equal((await client(s.base).call('/api/login', { username: joined.body.user.username, password: 'undefined' })).status, 401);

    // …and can add one later to use the same identity on another device.
    assert.equal((await sam.call('/api/password', { next: 'my-new-password' })).status, 200);
    assert.equal((await sam.call('/api/me')).body.hasPassword, true);
    assert.equal((await client(s.base).call('/api/login', { username: joined.body.user.username, password: 'my-new-password' })).status, 200);
    assert.equal((await sam.call('/api/password', { next: 'another-password' })).status, 403, 'from then on the current password is needed');
  } finally {
    await s.stop();
  }
});

test('invite code: a new code works at once, without restarting the server', async () => {
  const s = await start({ inviteCode: 'aaaa-bbbb' });
  try {
    assert.equal((await client(s.base).call('/api/quick-join', { name: 'One', inviteCode: 'aaaa-bbbb' })).status, 200);
    assert.equal((await client(s.base).call('/api/quick-join', { name: 'Two', inviteCode: 'cccc-dddd' })).status, 403);
    assert.equal(s.app.stats.wrongInvite, 1);

    s.app.setInviteCode('cccc-dddd');
    assert.equal(s.app.stats.wrongInvite, 0);
    assert.equal((await client(s.base).call('/api/quick-join', { name: 'Two', inviteCode: 'CCCC DDDD' })).status, 200);
    assert.equal((await client(s.base).call('/api/register', { username: 'three', password: 'password-one', inviteCode: 'cccc-dddd' })).status, 200);
    assert.equal((await client(s.base).call('/api/quick-join', { name: 'Four', inviteCode: 'aaaa-bbbb' })).status, 403, 'the old code is dead');

    // Clearing the code opens sign-up, and the page is told so.
    s.app.setInviteCode('');
    assert.equal((await client(s.base).call('/api/config')).body.inviteRequired, false);
    assert.equal((await client(s.base).call('/api/register', { username: 'five', password: 'password-one' })).status, 200);
  } finally {
    await s.stop();
  }
});

test('joining with just a name is only offered where there is an invite code', async () => {
  const s = await start();
  try {
    assert.equal((await client(s.base).call('/api/quick-join', { name: 'Sam' })).status, 404);
  } finally {
    await s.stop();
  }
});

test('administrator: sees every account and the call log, and can manage accounts', async () => {
  const s = await start({ adminPassword: 'the-admin-password' });
  try {
    await s.app.ready;
    const { ana, ben, anaId, benId } = await pair(s.base);

    // Nobody can take the administrator's name, and ordinary people get no admin access.
    assert.equal((await client(s.base).call('/api/register', { username: 'Admin', password: 'password-nine' })).status, 409);
    assert.equal((await ana.call('/api/admin/overview')).status, 403);
    assert.equal((await ana.call('/api/admin/remove', { userId: benId })).status, 403);
    assert.equal((await client(s.base).call('/api/admin/overview')).status, 401);

    // One answered call and one missed call, for the log.
    const a = ana.socket();
    const b = ben.socket();
    await Promise.all([a.opened, b.opened]);
    a.say({ type: 'call', callId: 'call-log-00001', to: benId, video: true });
    await b.next('incoming');
    b.say({ type: 'accept', callId: 'call-log-00001' });
    await a.next('accepted');
    a.say({ type: 'end', callId: 'call-log-00001' });
    await b.next('ended');
    b.say({ type: 'call', callId: 'call-log-00002', to: anaId, video: false });
    await a.next('incoming');
    b.say({ type: 'end', callId: 'call-log-00002' });
    await a.next('ended');

    // Signing in as Admin (any capitalisation) with the password set on the server.
    const admin = client(s.base);
    assert.equal((await admin.call('/api/login', { username: 'Admin', password: 'wrong-password' })).status, 401);
    const me = await admin.call('/api/login', { username: 'Admin', password: 'the-admin-password' });
    assert.equal(me.status, 200);
    assert.equal(me.body.admin, true);
    assert.equal((await ana.call('/api/me')).body.admin, false);

    const seen = (await admin.call('/api/admin/overview')).body;
    assert.deepEqual(seen.accounts.map((u) => u.username), ['admin', 'ana', 'ben']);
    const anaRow = seen.accounts.find((u) => u.username === 'ana');
    assert.equal(anaRow.online, true);
    assert.equal(anaRow.contacts, 1);
    assert.ok(anaRow.createdAt && anaRow.lastSeen);
    assert.ok(!JSON.stringify(seen).includes('"hash"') && !JSON.stringify(seen).includes('"salt"'), 'never password data');
    assert.deepEqual(
      seen.calls.map((c) => [c.fromUser, c.toUser, c.video, c.outcome]),
      [['ben', 'ana', false, 'cancelled'], ['ana', 'ben', true, 'answered']],
    );
    assert.ok(seen.calls[1].answeredAt >= seen.calls[1].at && seen.calls[1].endedAt >= seen.calls[1].answeredAt);

    // Straight into the administrator's contacts, then a call like anyone else's.
    const linked = await admin.call('/api/admin/contact', { userId: anaId });
    assert.deepEqual(linked.body.contacts.map((c) => c.username), ['ana']);
    assert.ok((await ana.call('/api/me')).body.contacts.some((c) => c.username === 'admin'));

    // Set someone's password, sign them out, remove them.
    assert.equal((await admin.call('/api/admin/password', { userId: benId, next: 'short' })).status, 400);
    assert.equal((await admin.call('/api/admin/password', { userId: benId, next: 'a-new-password' })).status, 200);
    assert.equal((await ben.call('/api/me')).status, 401, 'their devices are signed out');
    assert.equal((await ben.call('/api/login', { username: 'ben', password: 'a-new-password' })).status, 200);
    assert.equal((await admin.call('/api/admin/signout', { userId: benId })).status, 200);
    assert.equal((await ben.call('/api/me')).status, 401);

    assert.equal((await admin.call('/api/admin/remove', { userId: me.body.user.id })).status, 400, 'not their own account');
    assert.equal((await admin.call('/api/admin/remove', { userId: benId })).status, 200);
    assert.equal((await ben.call('/api/login', { username: 'ben', password: 'a-new-password' })).status, 401);
    assert.deepEqual((await ana.call('/api/me')).body.contacts.map((c) => c.username), ['admin'], 'gone from other people\'s contacts');
    assert.deepEqual((await admin.call('/api/admin/overview')).body.accounts.map((u) => u.username), ['admin', 'ana']);
    assert.equal((await client(s.base).call('/api/register', { username: 'ben', password: 'password-nine' })).status, 200, 'the name is free again');

    // Changing the administrator's password on the server signs the old session out.
    await s.app.setAdminPassword('another-admin-password');
    assert.equal((await admin.call('/api/admin/overview')).status, 401);
    assert.equal((await admin.call('/api/login', { username: 'admin', password: 'another-admin-password' })).status, 200);
    a.close();
    b.close();
  } finally {
    await s.stop();
  }
});

test('administrator: there is none until a password is set on the server', async () => {
  const s = await start();
  try {
    assert.equal(s.app.hasAdmin(), false);
    assert.equal((await client(s.base).call('/api/login', { username: 'admin', password: '' })).status, 401);
    await assert.rejects(s.app.setAdminPassword('short'));
    await s.app.setAdminPassword('long-enough-password');
    assert.equal(s.app.hasAdmin(), true);
  } finally {
    await s.stop();
  }
});

test('room: in with the invite code and no account; everyone hears of everyone', async () => {
  const s = await start({ inviteCode: 'k7m2-x9pq', roomMax: 3 });
  try {
    assert.equal((await client(s.base).call('/api/config')).body.roomMax, 3);

    // No account: the invite code is the only thing asked for.
    const gia = client(s.base);
    assert.equal((await gia.call('/api/room/join', { inviteCode: 'wrong' })).status, 403);
    const joined = await gia.call('/api/room/join', { inviteCode: 'K7M2 X9PQ' });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.roomGuest, true);
    assert.match(joined.body.user.displayName, /^Guest \d{3}$/);
    assert.equal((await gia.call('/api/contacts/request', { username: 'ana' })).status, 403, 'a room guest can do nothing else');

    const hal = client(s.base);
    await hal.call('/api/room/join', { inviteCode: 'k7m2-x9pq', name: 'Hal' });
    const ana = client(s.base);
    const anaId = (await ana.call('/api/register', { username: 'ana', password: 'password-one', inviteCode: 'k7m2-x9pq' })).body.user.id;
    assert.equal((await ana.call('/api/room/join', {})).status, 200, 'someone signed in needs no code');

    const g = gia.socket();
    await g.opened;
    g.say({ type: 'room-join', media: { audio: true, video: true } });
    const first = await g.next('room');
    assert.deepEqual(first.peers, []);
    assert.equal(first.max, 3);

    const h = hal.socket();
    await h.opened;
    h.say({ type: 'room-join', media: { audio: true, video: false } });
    const second = await h.next('room');
    assert.deepEqual(second.peers.map((p) => [p.name, p.guest, p.media.video]), [[joined.body.user.displayName, true, true]]);
    const arrived = await g.next('room-peer-joined');
    assert.deepEqual([arrived.peer.name, arrived.peer.media.video], ['Hal', false]);

    // Connection messages go to the one person they are addressed to.
    h.say({ type: 'room-signal', to: first.you, data: { description: { type: 'offer', sdp: 'x' } } });
    const signal = await g.next('room-signal');
    assert.deepEqual([signal.from, signal.data.description.type], [second.you, 'offer']);

    // Camera on, and a guest giving themselves a name, reach the others.
    h.say({ type: 'room-state', media: { audio: true, video: true }, name: 'Hal 9000' });
    const changed = await g.next('room-peer-state');
    assert.deepEqual([changed.peer.name, changed.peer.media.video], ['Hal 9000', true]);

    const a = ana.socket();
    await a.opened;
    a.say({ type: 'room-join' });
    assert.equal((await a.next('room')).peers.length, 2);
    await g.next('room-peer-joined');

    // Full at three here; a fourth is told so.
    const ivy = client(s.base);
    await ivy.call('/api/room/join', { inviteCode: 'k7m2-x9pq' });
    const i = ivy.socket();
    await i.opened;
    i.say({ type: 'room-join' });
    assert.deepEqual(await i.next('room-refused'), { type: 'room-refused', reason: 'full', max: 3 });
    i.say({ type: 'room-signal', to: first.you, data: { sneaky: true } }); // not in the room: goes nowhere

    // Someone in the room is busy for ordinary calls.
    const ben = client(s.base);
    const benId = (await ben.call('/api/register', { username: 'ben', password: 'password-two', inviteCode: 'k7m2-x9pq' })).body.user.id;
    await ben.call('/api/contacts/request', { username: 'ana' });
    await ana.call('/api/contacts/respond', { userId: benId, accept: true });
    const b = ben.socket();
    await b.opened;
    b.say({ type: 'call', callId: 'call-room-0001', to: anaId, video: true });
    assert.equal((await b.next('ended')).reason, 'busy');

    // Leaving, by saying so or by vanishing, is told to the rest, and logged.
    h.say({ type: 'room-leave' });
    assert.equal((await g.next('room-peer-left')).id, second.you);
    a.terminate();
    assert.equal((await g.next('room-peer-left')).id, anaId);
    i.say({ type: 'room-join' });
    assert.equal((await i.next('room')).peers.length, 1, 'there is space again');
    const log = s.app.store.data.calls.filter((entry) => entry.room);
    assert.deepEqual(log.map((entry) => entry.fromName), ['Hal 9000', 'ana']);
    g.close();
    i.close();
    b.close();
  } finally {
    await s.stop();
  }
});

test('room: a guest who only holds a personal call link cannot get in', async () => {
  const s = await start({ inviteCode: 'k7m2-x9pq' });
  try {
    const { ana } = await pair2(s.base, 'k7m2-x9pq');
    const token = (await ana.call('/api/link', { action: 'create' })).body.link;
    const guest = client(s.base);
    await guest.call(`/api/join/${token}`, { name: 'Sam' });
    const g = guest.socket();
    await g.opened;
    g.say({ type: 'room-join' });
    assert.equal((await g.next('room-refused')).reason, 'not-allowed');
    assert.equal((await guest.call('/api/room/join', {})).status, 403, 'not without the invite code');
    g.close();
  } finally {
    await s.stop();
  }
});

test('room password: the link alone is not enough', async () => {
  const s = await start({ inviteCode: 'k7m2-x9pq', roomPassword: 'tea-at-four' });
  try {
    assert.equal((await client(s.base).call('/api/config')).body.roomLocked, true);

    // A visitor with the link (and so the invite code) but not the password
    // gets nothing: no guest identity, no session.
    const gia = client(s.base);
    const none = await gia.call('/api/room/join', { inviteCode: 'k7m2-x9pq', name: 'Gia' });
    assert.equal(none.status, 403);
    assert.equal(none.body.code, 'room-password');
    const wrong = await gia.call('/api/room/join', { inviteCode: 'k7m2-x9pq', name: 'Gia', password: 'tea-at-five' });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.code, 'room-password');
    assert.equal(gia.cookie, '', 'no session without the password');
    assert.equal(Object.values(s.app.store.data.users).filter((u) => u.guest).length, 0, 'and no guest was made');
    assert.equal(s.app.stats.wrongRoomPassword, 1);
    // The invite code is still needed as well.
    assert.equal((await gia.call('/api/room/join', { inviteCode: 'nope', password: 'tea-at-four' })).body.code, undefined);

    const joined = await gia.call('/api/room/join', { inviteCode: 'k7m2-x9pq', name: 'Gia', password: ' Tea at Four ' });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.roomLocked, true);
    const g = gia.socket();
    await g.opened;
    g.say({ type: 'room-join' });
    const first = await g.next('room');

    // Someone with an account needs it too, once per device. The socket alone
    // does not get them in.
    const { ana } = await pair2(s.base, 'k7m2-x9pq');
    const a = ana.socket();
    await a.opened;
    a.say({ type: 'room-join' });
    assert.equal((await a.next('room-refused')).reason, 'password');
    assert.equal((await ana.call('/api/room/join', {})).body.code, 'room-password');
    assert.equal((await ana.call('/api/room/join', { password: 'tea-at-four' })).status, 200);
    assert.equal((await ana.call('/api/room/join', {})).status, 200, 'not asked again on this device');
    a.say({ type: 'room-join' });
    assert.equal((await a.next('room')).peers.length, 1);
    await g.next('room-peer-joined');
    // The same account on another device has to give it again.
    const elsewhere = client(s.base);
    await elsewhere.call('/api/login', { username: 'ana', password: 'password-one' });
    assert.equal((await elsewhere.call('/api/room/join', {})).body.code, 'room-password');

    // A new password puts everyone out; the old one no longer works.
    s.app.setRoomPassword('scones-instead');
    assert.equal((await g.next('room-refused')).reason, 'password');
    assert.equal((await a.next('room-refused')).reason, 'password');
    g.say({ type: 'room-join' });
    assert.equal((await g.next('room-refused')).reason, 'password');
    assert.equal((await gia.call('/api/room/join', { password: 'tea-at-four' })).body.code, 'room-password');
    assert.equal((await gia.call('/api/room/join', { password: 'scones-instead' })).status, 200);
    g.say({ type: 'room-join' });
    assert.equal((await g.next('room')).you, first.you, 'the same guest, back in');

    // The administrator sees that the room is locked and gets in without it.
    await s.app.setAdminPassword('correct-horse-battery');
    const admin = client(s.base);
    await admin.call('/api/login', { username: 'admin', password: 'correct-horse-battery' });
    assert.equal((await admin.call('/api/admin/overview')).body.roomLocked, true);
    const ad = admin.socket();
    await ad.opened;
    ad.say({ type: 'room-join' });
    assert.equal((await ad.next('room')).peers.length, 1);
    s.app.setRoomPassword('third-time');
    assert.equal((await g.next('room-refused')).reason, 'password');
    g.say({ type: 'room-signal', to: (await admin.call('/api/me')).body.user.id, data: { sneaky: true } }); // goes nowhere

    // No password again: open as before, and nobody is put out.
    s.app.setRoomPassword('');
    assert.equal((await client(s.base).call('/api/config')).body.roomLocked, false);
    g.say({ type: 'room-join' });
    assert.equal((await g.next('room')).peers.length, 1);
    assert.throws(() => s.app.setRoomPassword('abc'), /4 to 100/);
    assert.throws(() => s.app.setRoomPassword('a - b - c'), /4 to 100/);
    for (const ws of [g, a, ad]) ws.close();
  } finally {
    await s.stop();
  }
});

test('room password: it cannot be found by guessing', async () => {
  const s = await start({ roomPassword: 'tea-at-four' });
  try {
    const guesser = client(s.base);
    for (let i = 0; i < 10; i += 1) {
      assert.equal((await guesser.call('/api/room/join', { password: `guess-${i}` })).status, 403);
    }
    assert.equal((await guesser.call('/api/room/join', { password: 'tea-at-four' })).status, 429, 'shut out, even with the right one');
    // Asking without a password is not a guess and does not count.
    const polite = client(s.base);
    const from = { 'X-Forwarded-For': '203.0.113.7' };
    for (let i = 0; i < 12; i += 1) assert.equal((await polite.call('/api/room/join', {}, from)).status, 403);
    assert.equal((await polite.call('/api/room/join', { password: 'tea-at-four' }, from)).status, 200, 'others are not affected');
    assert.equal(s.app.stats.wrongRoomPassword, 10);
  } finally {
    await s.stop();
  }
});

test('one version number everywhere', async () => {
  const { VERSION } = require('../server');
  assert.equal(VERSION, '1.2.1');
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  assert.equal(JSON.parse(read('package.json')).version, VERSION);
  assert.equal(JSON.parse(read('package-lock.json')).version, VERSION);
  assert.equal(JSON.parse(read('desktop/package.json')).version, VERSION);
  assert.equal(JSON.parse(read('desktop/package-lock.json')).version, VERSION);
  assert.match(read('android/app/build.gradle'), new RegExp(`versionName '${VERSION}'`));
  assert.ok(read('ios/project.yml').includes(`MARKETING_VERSION: "${VERSION}"`));
  assert.ok(read('ios/Parlor/ParlorViewController.swift').includes(`"ParlorIOS/${VERSION}"`));
  assert.ok(read('README.md').includes(`Version ${VERSION}\n`));
  // The README names the downloads, and those carry the version.
  for (const name of [`Parlor-Server-Setup-${VERSION}.exe`, `Parlor-${VERSION}.pkg`, `Parlor-${VERSION}.apk`, `Parlor-${VERSION}-unsigned.ipa`]) {
    assert.ok(read('README.md').includes(name), name);
  }
  for (const config of ['desktop/builder-client.json', 'desktop/builder-server.json']) {
    const built = JSON.parse(read(config));
    assert.match(built.nsis.artifactName, /-\$\{version\}\.\$\{ext\}$/);
    assert.match(built.pkg.artifactName, /-\$\{version\}\.\$\{ext\}$/);
  }
  const s = await start();
  try {
    assert.equal((await client(s.base).call('/api/config')).body.version, VERSION);
  } finally {
    await s.stop();
  }
});

test('static files are served and paths cannot escape the public folder', async () => {
  const s = await start();
  try {
    const home = await fetch(s.base + '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(await home.text(), /<title>Parlor<\/title>/);
    assert.equal((await fetch(s.base + '/sw.js')).status, 200);
    const linkPage = await fetch(s.base + '/j/abcdefghijklmnopqrstuv');
    assert.match(await linkPage.text(), /<title>Parlor<\/title>/, 'call links open the app');
    const escape = await fetch(s.base + '/..%2fserver.js');
    assert.notEqual(escape.status, 200);
    await escape.arrayBuffer();
  } finally {
    await s.stop();
  }
});
