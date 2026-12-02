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
    assert.deepEqual(s.pushes.map((p) => p.payload.kind), ['ring', 'ring', 'missed']);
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

    // A guest cannot use the rest of the service.
    assert.equal((await guest.call('/api/contacts/request', { username: 'ben' })).status, 403);
    assert.equal((await guest.call('/api/link', { action: 'create' })).status, 403);

    const a = ana.socket();
    const g = guest.socket();
    await Promise.all([a.opened, g.opened]);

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

    // Someone with an account who opens the link is connected straight away.
    const cat = client(s.base);
    await cat.call('/api/register', { username: 'cat', password: 'password-three' });
    assert.equal((await cat.call(`/api/join/${next}`)).body.signedIn, true);
    const linked = await cat.call(`/api/join/${next}`, {});
    assert.deepEqual(linked.body.contacts.map((c) => c.username), ['ana']);

    assert.equal((await ana.call('/api/link', { action: 'disable' })).body.link, null);
    assert.equal((await client(s.base).call(`/api/join/${next}`)).status, 404);
    a.close();
    g.close();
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
