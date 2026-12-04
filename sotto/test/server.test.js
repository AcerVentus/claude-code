// Tests of the server's HTTP and WebSocket surface, talking to it directly
// (no client library) so that every validation rule is exercised.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { request as httpRequest } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { b64, randomId, unb64 } from '../web/common/bytes.js';
import { authData, identityKeySigData, registerProofData, signedPrekeySigData } from '../web/common/identity.js';
import { generateDH, generateSigning, sign } from '../web/common/primitives.js';
import { createApp } from '../server/app.js';
import { sleep, startServer, uniqueName, waitFor } from './helpers.js';

let server;
before(async () => {
  server = await startServer({ maxAttachmentBytes: 100_000 });
});
after(async () => {
  await server.close();
});

async function http(method, pathname, { json, body, token, headers = {}, base = server.url } = {}) {
  const h = { ...headers };
  if (json !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = `Bearer ${token}`;
  const response = await fetch(base + pathname, { method, headers: h, body: json !== undefined ? JSON.stringify(json) : body });
  const type = response.headers.get('content-type') ?? '';
  const data = type.includes('json') ? await response.json() : new Uint8Array(await response.arrayBuffer());
  return { status: response.status, data, headers: response.headers };
}

/** Builds a complete, valid registration body plus the private keys behind it. */
async function identity(username = uniqueName('srv'), { opks = 3 } = {}) {
  const ik = await generateDH();
  const sk = await generateSigning();
  const spkPair = await generateDH();
  const oneTime = [];
  for (let i = 1; i <= opks; i++) oneTime.push({ id: i, pub: b64((await generateDH()).pub) });
  const body = {
    username,
    displayName: 'Test User',
    ik: b64(ik.pub),
    sk: b64(sk.pub),
    ikSig: b64(await sign(sk.priv, identityKeySigData(ik.pub))),
    proof: b64(await sign(sk.priv, registerProofData(username, ik.pub, sk.pub))),
    spk: { id: 1, pub: b64(spkPair.pub), sig: b64(await sign(sk.priv, signedPrekeySigData(1, spkPair.pub))) },
    opks: oneTime,
  };
  return { body, ik, sk, username };
}

/** A fresh, single-use proof that the caller holds the account's signing key. */
async function proof(user, mode, { epoch = user.epoch, base = server.url } = {}) {
  const challenge = await http('POST', '/api/auth/challenge', { json: { userId: user.id }, base });
  assert.equal(challenge.status, 200);
  const sig = await sign(user.sk.priv, authData(mode, user.id, epoch, unb64(challenge.data.nonce)));
  return { nonce: challenge.data.nonce, sig: b64(sig) };
}

async function login(user, { mode = 'login', epoch = user.epoch, base = server.url, extra = {} } = {}) {
  const signed = await proof(user, mode, { epoch, base });
  return http('POST', '/api/auth/token', { json: { userId: user.id, mode, epoch, ...signed, ...extra }, base });
}

/** A signed prekey and some one-time prekeys, as a client uploads them. */
async function prekeys(user, spkId, opkIds = []) {
  const pair = await generateDH();
  const opks = [];
  for (const id of opkIds) opks.push({ id, pub: b64((await generateDH()).pub) });
  return { spk: { id: spkId, pub: b64(pair.pub), sig: b64(await sign(user.sk.priv, signedPrekeySigData(spkId, pair.pub))) }, opks };
}

async function register(options = {}) {
  const base = options.base ?? server.url;
  const user = await identity(undefined, options);
  const res = await http('POST', '/api/register', { json: user.body, base });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  user.id = res.data.id;
  user.epoch = res.data.epoch;
  const auth = await login(user, { base });
  assert.equal(auth.status, 200);
  user.token = auth.data.token;
  return user;
}

function openSocket(url = server.url, options = undefined) {
  const ws = new WebSocket(url.replace('http', 'ws') + '/ws', options);
  const messages = [];
  const state = { ws, messages, closed: null };
  ws.onmessage = (e) => messages.push(JSON.parse(e.data));
  ws.onclose = (e) => {
    state.closed = e.code;
  };
  ws.onerror = () => {
    state.closed ??= -1;
  };
  state.opened = new Promise((resolve) => {
    ws.onopen = resolve;
  });
  state.send = (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  return state;
}

async function connect(user, base = server.url) {
  const s = openSocket(base);
  await s.opened;
  s.send({ type: 'auth', token: user.token });
  await waitFor(() => s.messages.some((m) => m.type === 'ready'), 'ready');
  return s;
}

// ---------------------------------------------------------------- basics

test('config, health and security headers', async () => {
  const health = await http('GET', '/healthz');
  assert.deepEqual(health.data, { ok: true });
  const config = await http('GET', '/api/config');
  assert.equal(config.data.maxAttachmentBytes, 100_000);
  assert.equal(config.data.inviteRequired, false);
  for (const res of [health, await http('GET', '/'), await http('GET', '/api/nope')]) {
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.doesNotMatch(csp, /unsafe/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  }
  assert.equal((await http('GET', '/api/nope')).status, 404);
  assert.equal((await http('DELETE', '/api/config')).status, 405);
});

test('static files are served from the web directory only', async () => {
  const index = await fetch(server.url + '/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  const etag = index.headers.get('etag');
  assert.ok(etag);
  const cached = await fetch(server.url + '/', { headers: { 'If-None-Match': etag } });
  assert.equal(cached.status, 304);
  assert.equal((await fetch(server.url + '/common/bytes.js')).status, 200);
  assert.equal((await fetch(server.url + '/js/engine.js')).status, 200);
  assert.equal((await fetch(server.url + '/', { method: 'POST' })).status, 405);
  for (const p of [
    '/..%2fserver/app.js',
    '/%2e%2e/server/app.js',
    '/common/..%2f..%2fpackage.json',
    '/js/%2e%2e/%2e%2e/package.json',
    '/..%5cserver%5capp.js',
    '/js/engine.js%00.html',
    '/js',
    '/nope.html',
    '/%E0%A4%A',
  ]) {
    const res = await fetch(server.url + p);
    assert.ok([400, 404].includes(res.status), `${p} -> ${res.status}`);
    await res.arrayBuffer();
  }
});

// ----------------------------------------------------------- registration

test('registration validates everything it stores', async () => {
  const good = await identity();
  const other = await identity();
  const cases = {
    'short username': { ...good.body, username: 'ab' },
    'uppercase username': { ...good.body, username: 'NotAllowed' },
    'empty display name': { ...good.body, displayName: '   ' },
    'long display name': { ...good.body, displayName: 'x'.repeat(41) },
    'identity key not on curve': { ...good.body, ik: b64(new Uint8Array(65)) },
    'identity key wrong length': { ...good.body, ik: b64(new Uint8Array(32)) },
    'identity signature from another key': { ...good.body, ikSig: other.body.ikSig },
    'proof for another username': { ...good.body, proof: other.body.proof },
    'signing key swapped': { ...good.body, sk: other.body.sk },
    'prekey signature invalid': { ...good.body, spk: { ...good.body.spk, sig: other.body.spk.sig } },
    'prekey id negative': { ...good.body, spk: { ...good.body.spk, id: -1 } },
    'one-time key invalid': { ...good.body, opks: [{ id: 1, pub: b64(new Uint8Array(65)) }] },
    'one-time key ids repeat': { ...good.body, opks: [good.body.opks[0], good.body.opks[0]] },
    'too many one-time keys': { ...good.body, opks: Array.from({ length: 101 }, (_, i) => ({ id: i, pub: good.body.opks[0].pub })) },
    'not base64': { ...good.body, ik: '***' },
    'missing prekey': { ...good.body, spk: undefined },
  };
  for (const [name, body] of Object.entries(cases)) {
    const res = await http('POST', '/api/register', { json: body });
    assert.equal(res.status, 400, `${name}: ${JSON.stringify(res.data)}`);
  }
  for (const raw of ['[]', 'null', '"x"', '{', '']) {
    const res = await http('POST', '/api/register', { body: raw, headers: { 'Content-Type': 'application/json' } });
    assert.equal(res.status, 400);
  }
  const huge = await http('POST', '/api/register', { body: 'x'.repeat(300_000), headers: { 'Content-Type': 'application/json' } });
  assert.equal(huge.status, 413);

  const ok = await http('POST', '/api/register', { json: good.body });
  assert.equal(ok.status, 200);
  assert.match(ok.data.id, /^[A-Za-z0-9_-]{22}$/);
  // Same keys again is a retry and returns the same account.
  const retry = await http('POST', '/api/register', { json: good.body });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.id, ok.data.id);
  // Someone else asking for the name is refused.
  const squatter = await identity(good.username);
  const taken = await http('POST', '/api/register', { json: squatter.body });
  assert.equal(taken.status, 409);
  assert.equal(taken.data.error, 'username-taken');
});

test('an invite code, when configured, gates registration', async () => {
  const gated = await startServer({ inviteCode: 'open-sesame' });
  try {
    assert.equal((await http('GET', '/api/config', { base: gated.url })).data.inviteRequired, true);
    const user = await identity();
    for (const inviteCode of [undefined, '', 'open-sesam', 'open-sesame!', 42]) {
      const res = await http('POST', '/api/register', { json: { ...user.body, inviteCode }, base: gated.url });
      assert.equal(res.status, 403);
      assert.equal(res.data.error, 'invite-required');
    }
    const ok = await http('POST', '/api/register', { json: { ...user.body, inviteCode: 'open-sesame' }, base: gated.url });
    assert.equal(ok.status, 200);
  } finally {
    await gated.close();
  }
});

test('registration and other endpoints are rate limited', async () => {
  const strict = await startServer({ limits: { registerPerIpPerHour: 2, bundlesPerPairPerHour: 2, usernameLookupsPerMinute: 3 } });
  try {
    const users = [];
    for (let i = 0; i < 3; i++) {
      const user = await identity();
      const res = await http('POST', '/api/register', { json: user.body, base: strict.url });
      assert.equal(res.status, i < 2 ? 200 : 429);
      if (res.status === 200) users.push({ ...user, id: res.data.id, epoch: 1 });
    }
    const [a, b] = users;
    a.token = (await login(a, { base: strict.url })).data.token;
    for (let i = 0; i < 3; i++) {
      const res = await http('GET', `/api/users/${b.id}/bundle`, { token: a.token, base: strict.url });
      assert.equal(res.status, i < 2 ? 200 : 429);
    }
    for (let i = 0; i < 4; i++) {
      const res = await http('GET', `/api/users/by-username/${b.username}`, { token: a.token, base: strict.url });
      assert.equal(res.status, i < 3 ? 200 : 429);
    }
  } finally {
    await strict.close();
  }
});

// ------------------------------------------------------------------- auth

test('tokens are only issued for a fresh, correctly signed challenge', async () => {
  const user = await register();
  const other = await register();

  assert.equal((await http('POST', '/api/auth/challenge', { json: { userId: randomId() } })).status, 404);
  assert.equal((await http('POST', '/api/auth/challenge', { json: { userId: 'x' } })).status, 404);

  const fresh = async (u = user) => (await http('POST', '/api/auth/challenge', { json: { userId: u.id } })).data.nonce;
  const attempt = async (overrides, signWith = user, signed = {}) => {
    const nonce = overrides.nonce ?? (await fresh());
    const mode = signed.mode ?? 'login';
    const sig = await sign(signWith.sk.priv, authData(mode, signed.userId ?? user.id, signed.epoch ?? 1, unb64(signed.nonce ?? nonce)));
    return http('POST', '/api/auth/token', { json: { userId: user.id, nonce, mode: 'login', epoch: 1, sig: b64(sig), ...overrides } });
  };

  assert.equal((await attempt({})).status, 200);
  assert.equal((await attempt({}, other)).status, 401, 'signed by someone else');
  assert.equal((await attempt({}, user, { epoch: 2 })).status, 401, 'signature over a different epoch');
  assert.equal((await attempt({}, user, { mode: 'claim' })).status, 401, 'signature for a different mode');
  assert.equal((await attempt({}, user, { userId: other.id })).status, 401, 'signature for a different user');
  assert.equal((await attempt({ nonce: await fresh(other) })).status, 401, "another user's challenge");
  assert.equal((await attempt({ nonce: b64(new Uint8Array(32)) })).status, 401, 'made-up challenge');
  assert.equal((await attempt({ mode: 'admin' })).status, 400);
  assert.equal((await attempt({ epoch: -1 })).status, 400);

  // A challenge works once, even if the first use failed.
  const nonce = await fresh();
  const sig = b64(await sign(user.sk.priv, authData('login', user.id, 1, unb64(nonce))));
  const body = { userId: user.id, nonce, mode: 'login', epoch: 1, sig };
  assert.equal((await http('POST', '/api/auth/token', { json: body })).status, 200);
  assert.equal((await http('POST', '/api/auth/token', { json: body })).status, 401, 'replay');

  // Requests need a valid token.
  const me = `/api/users/by-username/${user.username}`;
  assert.equal((await http('GET', me)).status, 401);
  assert.equal((await http('GET', me, { token: 'garbage' })).status, 401);
  assert.equal((await http('GET', me, { token: `${user.token}x` })).status, 401);
  const [payload, mac] = user.token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), u: other.id })).toString('base64url');
  assert.equal((await http('GET', me, { token: `${forged}.${mac}` })).status, 401, 'tampered claims');
  assert.equal((await http('GET', me, { token: user.token })).status, 200);
});

test('claiming a new epoch invalidates older tokens and logins', async () => {
  const user = await register();
  const socket = await connect(user);
  const wrong = await login(user, { epoch: 7 });
  assert.equal(wrong.status, 409);
  assert.equal(wrong.data.error, 'superseded');

  // A claim replaces the account's prekeys: the new device cannot have the old ones.
  assert.equal((await login(user, { mode: 'claim' })).status, 400, 'a claim without prekeys');
  const stranger = await identity();
  assert.equal((await login(user, { mode: 'claim', extra: await prekeys(stranger, 9, [900]) })).status, 400, 'prekeys signed by someone else');
  assert.equal(socket.closed, null, 'failed claims change nothing');
  const fresh = await prekeys(user, 9, [900, 901]);
  const claim = await login(user, { mode: 'claim', extra: fresh });
  assert.equal(claim.status, 200);
  assert.equal(claim.data.epoch, 2);
  await waitFor(() => socket.closed === 4002, 'old socket closed as superseded');

  const other = await register();
  const handed = [];
  for (let i = 0; i < 3; i++) {
    const bundle = await http('GET', `/api/users/${user.id}/bundle`, { token: other.token });
    assert.deepEqual(bundle.data.spk, fresh.spk);
    handed.push(bundle.data.opk?.id ?? null);
  }
  assert.deepEqual(handed, [900, 901, null], 'only the new one-time prekeys are handed out');

  const path = `/api/users/by-username/${user.username}`;
  assert.equal((await http('GET', path, { token: user.token })).status, 401, 'old token is dead');
  assert.equal((await http('GET', path, { token: claim.data.token })).status, 200);
  assert.equal((await login(user, { epoch: 1 })).status, 409, 'old epoch cannot log in');
  assert.equal((await login(user, { epoch: 2 })).status, 200);

  // An old token is also refused on the socket.
  const stale = openSocket();
  await stale.opened;
  stale.send({ type: 'auth', token: user.token });
  await waitFor(() => stale.closed === 4401);
});

// --------------------------------------------------------- users, prekeys

test('lookups return public identity only; bundles hand out each one-time key once', async () => {
  const alice = await register();
  const bob = await register({ opks: 2 });

  const byName = await http('GET', `/api/users/by-username/${bob.username.toUpperCase()}`, { token: alice.token });
  assert.equal(byName.status, 200);
  assert.deepEqual(Object.keys(byName.data.user).sort(), ['displayName', 'id', 'ik', 'ikSig', 'sk', 'username']);
  assert.equal(byName.data.user.ik, bob.body.ik);
  assert.equal((await http('GET', '/api/users/by-username/no_such_user_here', { token: alice.token })).status, 404);
  assert.equal((await http('GET', '/api/users/by-username/Bad%20Name', { token: alice.token })).status, 404);

  const lookup = await http('POST', '/api/users/lookup', { json: { ids: [bob.id, randomId(), 'junk', bob.id] }, token: alice.token });
  assert.deepEqual(lookup.data.users.map((u) => u.id), [bob.id]);
  assert.equal((await http('POST', '/api/users/lookup', { json: { ids: 'x' }, token: alice.token })).status, 400);
  assert.equal((await http('POST', '/api/users/lookup', { json: { ids: Array(201).fill(bob.id) }, token: alice.token })).status, 400);

  const seen = [];
  for (let i = 0; i < 3; i++) {
    const res = await http('GET', `/api/users/${bob.id}/bundle`, { token: alice.token });
    assert.equal(res.status, 200);
    assert.equal(res.data.user.id, bob.id);
    assert.deepEqual(res.data.spk, bob.body.spk);
    seen.push(res.data.opk ? res.data.opk.id : null);
  }
  assert.deepEqual(seen, [1, 2, null]);
  assert.equal((await http('GET', `/api/users/${randomId()}/bundle`, { token: alice.token })).status, 404);
});

test('prekey uploads must be signed by the account and are capped', async () => {
  const alice = await register({ opks: 0 });
  const mallory = await register();
  const pair = await generateDH();
  const spk = (signer) => sign(signer.sk.priv, signedPrekeySigData(2, pair.pub)).then((sig) => ({ id: 2, pub: b64(pair.pub), sig: b64(sig) }));

  assert.equal((await http('PUT', '/api/prekeys', { json: { spk: await spk(mallory) }, token: alice.token })).status, 400);
  assert.equal((await http('PUT', '/api/prekeys', { json: { spk: await spk(alice) } })).status, 401);
  assert.equal((await http('PUT', '/api/prekeys', { json: { spk: await spk(alice) }, token: alice.token })).status, 200);
  const bundle = await http('GET', `/api/users/${alice.id}/bundle`, { token: mallory.token });
  assert.equal(bundle.data.spk.id, 2);

  const key = b64((await generateDH()).pub);
  let count = 0;
  for (let batch = 0; batch < 3; batch++) {
    const opks = Array.from({ length: 100 }, (_, i) => ({ id: batch * 100 + i, pub: key }));
    const res = await http('PUT', '/api/prekeys', { json: { opks }, token: alice.token });
    assert.equal(res.status, 200);
    count = res.data.count;
  }
  assert.equal(count, 200, 'stored one-time prekeys are capped');
});

test('profile updates are validated', async () => {
  const user = await register();
  const ok = await http('PUT', '/api/profile', { json: { displayName: '  New   Name ' }, token: user.token });
  assert.deepEqual(ok.data, { displayName: 'New Name', sharePresence: true });
  assert.equal((await http('PUT', '/api/profile', { json: { displayName: '' }, token: user.token })).status, 400);
  assert.equal((await http('PUT', '/api/profile', { json: { sharePresence: 'yes' }, token: user.token })).status, 400);
  const off = await http('PUT', '/api/profile', { json: { sharePresence: false }, token: user.token });
  assert.deepEqual(off.data, { displayName: 'New Name', sharePresence: false });
});

// --------------------------------------------------------------- messages

test('submitting messages: validation, unknown recipients, idempotency', async () => {
  const alice = await register();
  const bob = await register();
  const send = (json, token = alice.token) => http('POST', '/api/messages', { json, token });
  const env = (to = bob.id, content = 'ciphertext') => ({ to, content });

  const bad = [
    { submitId: 'short', envelopes: [env()] },
    { submitId: randomId(), envelopes: [] },
    { submitId: randomId(), envelopes: 'x' },
    { submitId: randomId(), envelopes: [env(alice.id)] },
    { submitId: randomId(), envelopes: [env('not-an-id')] },
    { submitId: randomId(), envelopes: [env(bob.id, '')] },
    { submitId: randomId(), envelopes: [env(bob.id, 'x'.repeat(100_001))] },
    { submitId: randomId(), envelopes: [env(bob.id, 42)] },
    { submitId: randomId(), envelopes: Array(129).fill(env()) },
  ];
  for (const body of bad) assert.equal((await send(body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal((await send({ submitId: randomId(), envelopes: [env()] }, null)).status, 401);

  const ghost = randomId();
  const submitId = randomId();
  const first = await send({ submitId, envelopes: [env(bob.id, 'one'), env(ghost, 'lost'), env(bob.id, 'two')] });
  assert.equal(first.status, 200);
  assert.deepEqual(first.data.gone, [ghost]);
  const again = await send({ submitId, envelopes: [env(bob.id, 'one'), env(ghost, 'lost'), env(bob.id, 'two')] });
  assert.equal(again.status, 200);
  assert.deepEqual(again.data.gone, [ghost]);
  // The same submit id from a different sender is a different submit.
  assert.equal((await send({ submitId, envelopes: [{ to: alice.id, content: 'from bob' }] }, bob.token)).status, 200);

  const socket = await connect(bob);
  await waitFor(() => socket.messages.filter((m) => m.type === 'env').length === 2);
  await sleep(50);
  const envs = socket.messages.filter((m) => m.type === 'env');
  assert.deepEqual(envs.map((e) => e.content), ['one', 'two'], 'delivered once, in order');
  assert.ok(envs.every((e) => e.from === alice.id));
  assert.ok(envs[0].seq < envs[1].seq);
  socket.ws.close();
});

test('delivery is ordered, survives reconnects, and stops after an ack', async () => {
  const alice = await register();
  const bob = await register();
  const total = 250; // more than one delivery page
  for (let i = 0; i < total; i += 50) {
    const res = await http('POST', '/api/messages', {
      json: { submitId: randomId(), envelopes: Array.from({ length: 50 }, (_, j) => ({ to: bob.id, content: `m${i + j}` })) },
      token: alice.token,
    });
    assert.equal(res.status, 200);
  }
  let s = await connect(bob);
  await waitFor(() => s.messages.filter((m) => m.type === 'env').length === total, 'all delivered');
  let envs = s.messages.filter((m) => m.type === 'env');
  assert.deepEqual(envs.map((e) => e.content), Array.from({ length: total }, (_, i) => `m${i}`));

  // Acknowledge the first 100; an ack for something never sent is ignored.
  s.send({ type: 'ack', seq: envs[99].seq });
  s.send({ type: 'ack', seq: envs[total - 1].seq + 1000 });
  s.send({ type: 'ping' });
  await waitFor(() => s.messages.some((m) => m.type === 'pong'));
  s.ws.close();

  s = await connect(bob);
  await waitFor(() => s.messages.filter((m) => m.type === 'env').length === total - 100, 'rest redelivered');
  await sleep(50);
  envs = s.messages.filter((m) => m.type === 'env');
  assert.equal(envs.length, total - 100);
  assert.equal(envs[0].content, 'm100');

  // A message that arrives while connected is pushed immediately.
  await http('POST', '/api/messages', { json: { submitId: randomId(), envelopes: [{ to: bob.id, content: 'live' }] }, token: alice.token });
  await waitFor(() => s.messages.some((m) => m.type === 'env' && m.content === 'live'), 'live push');
  s.send({ type: 'ack', seq: s.messages.filter((m) => m.type === 'env').pop().seq });
  s.send({ type: 'ping' });
  await waitFor(() => s.messages.filter((m) => m.type === 'pong').length === 1);
  s.ws.close();

  s = await connect(bob);
  await sleep(100);
  assert.equal(s.messages.filter((m) => m.type === 'env').length, 0, 'nothing left');
  s.ws.close();
});

// -------------------------------------------------------------- websocket

test('the socket requires authentication and tolerates nonsense', async () => {
  const user = await register();

  const unauth = openSocket();
  await unauth.opened;
  unauth.send({ type: 'ack', seq: 1 });
  await waitFor(() => unauth.closed === 4401, 'unauthenticated use closes');

  const badToken = openSocket();
  await badToken.opened;
  badToken.send({ type: 'auth', token: 'nope' });
  await waitFor(() => badToken.closed === 4401);

  const garbage = openSocket();
  await garbage.opened;
  garbage.send('this is not json');
  await waitFor(() => garbage.closed === 4400);

  const s = await connect(user);
  for (const m of [
    { type: 'unknown-future-thing' },
    { type: 'typing' },
    { type: 'typing', to: 'x', conv: null },
    { type: 'typing', to: [user.id], conv: 5 },
    { type: 'watch', ids: 'x' },
    { type: 'ack' },
    { type: 'ack', seq: 'x' },
    { type: 'auth', token: user.token },
  ]) {
    s.send(m);
  }
  s.send({ type: 'ping' });
  await waitFor(() => s.messages.some((m) => m.type === 'pong'), 'still alive after nonsense');
  assert.equal(s.closed, null);

  // A second connection for the same account replaces the first.
  const second = await connect(user);
  await waitFor(() => s.closed === 4001, 'first connection replaced');
  second.send({ type: 'ping' });
  await waitFor(() => second.messages.some((m) => m.type === 'pong'));
  second.ws.close();
});

test('cross-origin pages cannot open the socket; other paths do not upgrade', async () => {
  const host = new URL(server.url).host;
  const upgrade = (pathname, origin) =>
    new Promise((resolve, reject) => {
      const req = httpRequest(server.url + pathname, {
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
          ...(origin ? { Origin: origin } : {}),
        },
      });
      req.on('response', (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('upgrade', (res, socket) => {
        socket.destroy();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
  assert.equal(await upgrade('/ws', 'https://evil.example'), 403);
  assert.equal(await upgrade('/ws', 'null'), 403);
  assert.equal(await upgrade('/elsewhere', `http://${host}`), 404);
  // The page's own origin, and clients that send no Origin at all, are accepted.
  assert.equal(await upgrade('/ws', `http://${host}`), 101);
  assert.equal(await upgrade('/ws', null), 101);
});

test('typing signals reach only online recipients', async () => {
  const alice = await register();
  const bob = await register();
  const carol = await register();
  const a = await connect(alice);
  const b = await connect(bob);

  a.send({ type: 'typing', to: [bob.id, carol.id, alice.id], conv: null, on: true });
  await waitFor(() => b.messages.some((m) => m.type === 'typing'));
  assert.deepEqual(b.messages.find((m) => m.type === 'typing'), { type: 'typing', from: alice.id, conv: null, on: true });
  assert.equal(a.messages.some((m) => m.type === 'typing'), false, 'not echoed to the sender');
  a.ws.close();
  b.ws.close();
});

test('presence is shown only to people you chat with, and respects the privacy switch', async () => {
  const alice = await register();
  const bob = await register();
  const carol = await register();
  const eve = await register();
  const a = await connect(alice);
  const b = await connect(bob);
  const e = await connect(eve);
  const latest = (socket, id) => {
    for (let i = socket.messages.length - 1; i >= 0; i--) {
      const m = socket.messages[i];
      const found = m.type === 'presence' ? m.users.find((u) => u.id === id) : null;
      if (found) return found;
    }
    return null;
  };

  // Alice watches Bob before Bob lists her: she learns nothing yet.
  a.send({ type: 'watch', ids: [bob.id, carol.id, 'junk', alice.id] });
  await waitFor(() => a.messages.some((m) => m.type === 'presence'));
  const first = a.messages.find((m) => m.type === 'presence').users;
  assert.deepEqual(first.map((u) => u.id).sort(), [bob.id, carol.id].sort());
  for (const u of first) assert.deepEqual({ online: u.online, lastSeen: u.lastSeen }, { online: false, lastSeen: null });

  // Once Bob lists Alice too, both see each other.
  b.send({ type: 'watch', ids: [alice.id] });
  await waitFor(() => latest(a, bob.id)?.online === true, 'alice sees bob');
  await waitFor(() => latest(b, alice.id)?.online === true, 'bob sees alice');

  // Eve knows everyone's id but is on nobody's list: everyone looks offline to her.
  e.send({ type: 'watch', ids: [alice.id, bob.id, carol.id] });
  await waitFor(() => e.messages.some((m) => m.type === 'presence'));
  await sleep(100);
  for (const m of e.messages.filter((x) => x.type === 'presence')) {
    for (const u of m.users) assert.deepEqual({ online: u.online, lastSeen: u.lastSeen }, { online: false, lastSeen: null });
  }

  // Carol connects, lists Alice, then leaves: Alice sees both changes, Eve neither.
  const seenByEve = e.messages.length;
  const c = await connect(carol);
  c.send({ type: 'watch', ids: [alice.id] });
  await waitFor(() => latest(a, carol.id)?.online === true, 'carol comes online');
  c.ws.close();
  await waitFor(() => latest(a, carol.id)?.online === false && latest(a, carol.id).lastSeen > 0, 'carol goes offline, with a last-seen time');
  await sleep(100);
  for (const m of e.messages.slice(seenByEve)) {
    if (m.type === 'presence') for (const u of m.users) assert.equal(u.online || u.lastSeen, null);
  }

  // Bob drops Alice from his list: she stops seeing him.
  b.send({ type: 'watch', ids: [] });
  await waitFor(() => latest(a, bob.id)?.online === false && latest(a, bob.id).lastSeen === null, 'bob no longer lists alice');
  b.send({ type: 'watch', ids: [alice.id] });
  await waitFor(() => latest(a, bob.id)?.online === true);

  // Bob hides his presence: Alice sees him offline with no last-seen time, and he sees nobody.
  await http('PUT', '/api/profile', { json: { sharePresence: false }, token: bob.token });
  await waitFor(() => latest(a, bob.id)?.online === false && latest(a, bob.id).lastSeen === null, 'bob hidden');
  const before = b.messages.length;
  b.send({ type: 'watch', ids: [alice.id] });
  await waitFor(() => b.messages.slice(before).some((m) => m.type === 'presence'));
  assert.deepEqual(b.messages.slice(before).find((m) => m.type === 'presence').users, [], 'and he sees nobody');
  a.ws.close();
  b.ws.close();
  e.ws.close();
});

// ------------------------------------------------------------------ blobs

test('blobs: upload, download, limits and authentication', async () => {
  const alice = await register();
  const bob = await register();
  const bytes = crypto.getRandomValues(new Uint8Array(50_000));
  const up = await http('POST', '/api/blobs', { body: bytes, token: alice.token });
  assert.equal(up.status, 200);
  assert.match(up.data.id, /^[A-Za-z0-9_-]{22}$/);

  const down = await http('GET', `/api/blobs/${up.data.id}`, { token: bob.token });
  assert.equal(down.status, 200);
  assert.equal(down.headers.get('content-type'), 'application/octet-stream');
  assert.equal(down.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(down.data), Buffer.from(bytes));

  assert.equal((await http('GET', `/api/blobs/${up.data.id}`)).status, 401);
  assert.equal((await http('GET', `/api/blobs/${randomId()}`, { token: bob.token })).status, 404);
  assert.equal((await http('GET', '/api/blobs/..%2f..%2fsotto.db', { token: bob.token })).status, 404);
  assert.equal((await http('POST', '/api/blobs', { body: bytes })).status, 401);
  assert.equal((await http('POST', '/api/blobs', { body: new Uint8Array(0), token: alice.token })).status, 411);
  const limit = 100_000 + 28;
  assert.equal((await http('POST', '/api/blobs', { body: new Uint8Array(limit), token: alice.token })).status, 200);
  const over = await http('POST', '/api/blobs', { body: new Uint8Array(limit + 1), token: alice.token }).catch(() => ({ status: 413 }));
  assert.equal(over.status, 413);
  const leftovers = fs.readdirSync(path.join(server.dataDir, 'blobs')).filter((f) => f.startsWith('.'));
  assert.deepEqual(leftovers, [], 'no partial uploads left behind');
});

// ------------------------------------------------- deletion and retention

test('deleting an account removes its data and keeps a tombstone', async () => {
  const alice = await register();
  const bob = await register();
  const blob = await http('POST', '/api/blobs', { body: new Uint8Array(100), token: alice.token });
  await http('POST', '/api/messages', { json: { submitId: randomId(), envelopes: [{ to: alice.id, content: 'queued for alice' }] }, token: bob.token });
  const socket = await connect(alice);

  // Deleting needs more than a token: a fresh challenge signed for this purpose.
  assert.equal((await http('DELETE', '/api/account')).status, 401);
  assert.equal((await http('DELETE', '/api/account', { token: alice.token })).status, 400);
  assert.equal((await http('DELETE', '/api/account', { json: {}, token: alice.token })).status, 400);
  assert.equal((await http('DELETE', '/api/account', { json: await proof(alice, 'login'), token: alice.token })).status, 401, 'a login proof');
  assert.equal((await http('DELETE', '/api/account', { json: await proof(bob, 'delete'), token: alice.token })).status, 401, "someone else's proof");
  assert.equal((await http('DELETE', '/api/account', { json: await proof(alice, 'delete', { epoch: 2 }), token: alice.token })).status, 401);
  assert.equal(socket.closed, null);
  const signed = await proof(alice, 'delete');
  assert.equal((await http('DELETE', '/api/account', { json: signed, token: alice.token })).status, 200);
  await waitFor(() => socket.closed === 4003, 'socket closed as deleted');

  assert.equal((await http('DELETE', '/api/account', { json: signed, token: alice.token })).status, 401);
  assert.equal((await http('POST', '/api/auth/challenge', { json: { userId: alice.id } })).status, 404);
  assert.equal((await http('GET', `/api/users/by-username/${alice.username}`, { token: bob.token })).status, 404);
  assert.equal((await http('GET', `/api/users/${alice.id}/bundle`, { token: bob.token })).status, 404);
  assert.equal((await http('GET', `/api/blobs/${blob.data.id}`, { token: bob.token })).status, 404);
  assert.equal(fs.existsSync(path.join(server.dataDir, 'blobs', blob.data.id)), false);
  const sent = await http('POST', '/api/messages', { json: { submitId: randomId(), envelopes: [{ to: alice.id, content: 'x' }] }, token: bob.token });
  assert.deepEqual(sent.data.gone, [alice.id]);
  assert.equal((await http('POST', '/api/register', { json: alice.body })).status, 409, 'same keys cannot resurrect it');

  const sql = new DatabaseSync(path.join(server.dataDir, 'sotto.db'), { readOnly: true });
  const row = sql.prepare('SELECT * FROM users WHERE id = ?').get(alice.id);
  assert.equal(row.deleted, 1);
  assert.equal(row.ik, '');
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM envelopes WHERE recipient = ?').get(alice.id).n, 0);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM one_time_prekeys WHERE user_id = ?').get(alice.id).n, 0);
  sql.close();
});

test('undelivered messages and attachments expire after the retention period', async () => {
  const alice = await register();
  const bob = await register();
  const oldBlob = await http('POST', '/api/blobs', { body: new Uint8Array(10), token: alice.token });
  await http('POST', '/api/messages', { json: { submitId: randomId(), envelopes: [{ to: bob.id, content: 'ancient' }] }, token: alice.token });

  const sql = new DatabaseSync(path.join(server.dataDir, 'sotto.db'));
  const longAgo = Date.now() - 31 * 24 * 3600 * 1000;
  sql.prepare('UPDATE envelopes SET created_at = ? WHERE recipient = ?').run(longAgo, bob.id);
  sql.prepare('UPDATE blobs SET created_at = ? WHERE id = ?').run(longAgo, oldBlob.data.id);
  sql.close();

  const newBlob = await http('POST', '/api/blobs', { body: new Uint8Array(10), token: alice.token });
  await http('POST', '/api/messages', { json: { submitId: randomId(), envelopes: [{ to: bob.id, content: 'recent' }] }, token: alice.token });
  await server.app.prune();

  assert.equal((await http('GET', `/api/blobs/${oldBlob.data.id}`, { token: bob.token })).status, 404);
  assert.equal(fs.existsSync(path.join(server.dataDir, 'blobs', oldBlob.data.id)), false);
  assert.equal((await http('GET', `/api/blobs/${newBlob.data.id}`, { token: bob.token })).status, 200);
  const s = await connect(bob);
  await waitFor(() => s.messages.some((m) => m.type === 'env'));
  await sleep(50);
  assert.deepEqual(s.messages.filter((m) => m.type === 'env').map((m) => m.content), ['recent']);
  s.ws.close();
});

test('the proxy header is only believed when configured', async () => {
  const plain = await startServer({ limits: { registerPerIpPerHour: 1 } });
  const proxied = await startServer({ trustProxy: true, limits: { registerPerIpPerHour: 1 } });
  try {
    const attempt = async (base, ip) => {
      const user = await identity();
      return (await http('POST', '/api/register', { json: user.body, base, headers: { 'X-Forwarded-For': `9.9.9.9, ${ip}` } })).status;
    };
    // Without trust the header is ignored: everything counts against the socket address.
    assert.equal(await attempt(plain.url, '1.1.1.1'), 200);
    assert.equal(await attempt(plain.url, '2.2.2.2'), 429);
    // With trust the limit follows the last hop the proxy appended.
    assert.equal(await attempt(proxied.url, '1.1.1.1'), 200);
    assert.equal(await attempt(proxied.url, '2.2.2.2'), 200);
    assert.equal(await attempt(proxied.url, '1.1.1.1'), 429);
  } finally {
    await plain.close();
    await proxied.close();
  }
});

// ------------------------------------------------------ abuse and hardening

test('nobody can fill a recipient\'s queue', async () => {
  const strict = await startServer({ limits: { queuedPerPair: 3, queuedPerRecipient: 5 } });
  try {
    const base = strict.url;
    const [alice, bob, carol, dave] = [await register({ base }), await register({ base }), await register({ base }), await register({ base })];
    const submit = (from, to, n, submitId = randomId()) =>
      http('POST', '/api/messages', {
        json: { submitId, envelopes: Array.from({ length: n }, (_, i) => ({ to: to.id, content: `m${i}` })) },
        token: from.token,
        base,
      });

    // One sender cannot take more than their share; the rest is refused and reported.
    const firstId = randomId();
    const first = await submit(alice, bob, 4, firstId);
    assert.equal(first.status, 200);
    assert.deepEqual(first.data.full, [bob.id]);
    assert.deepEqual((await submit(alice, bob, 4, firstId)).data.full, [bob.id], 'a retry gets the same answer');
    assert.deepEqual((await submit(alice, bob, 1)).data.full, [bob.id]);
    // Other recipients are unaffected, in the same request too.
    const mixed = await http('POST', '/api/messages', {
      json: { submitId: randomId(), envelopes: [{ to: bob.id, content: 'x' }, { to: carol.id, content: 'y' }] },
      token: alice.token,
      base,
    });
    assert.deepEqual(mixed.data.full, [bob.id]);

    // All senders together cannot go past the recipient's total either.
    assert.deepEqual((await submit(carol, bob, 2)).data.full, []);
    assert.deepEqual((await submit(dave, bob, 1)).data.full, [bob.id]);

    const sql = new DatabaseSync(path.join(strict.dataDir, 'sotto.db'), { readOnly: true });
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM envelopes WHERE recipient = ?').get(bob.id).n, 5);
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM envelopes WHERE recipient = ?').get(carol.id).n, 1);
    sql.close();

    // Once the recipient has collected their messages there is room again.
    const s = await connect(bob, base);
    await waitFor(() => s.messages.filter((m) => m.type === 'env').length === 5);
    s.send({ type: 'ack', seq: 5 });
    await waitFor(async () => (await submit(dave, bob, 1)).data.full.length === 0, 'room after the ack');
    s.ws.close();
  } finally {
    await strict.close();
  }
});

test('each recipient has their own sequence of messages', async () => {
  const alice = await register();
  const bob = await register();
  const carol = await register();
  for (let i = 0; i < 3; i++) {
    await http('POST', '/api/messages', {
      json: { submitId: randomId(), envelopes: [{ to: bob.id, content: `b${i}` }, { to: carol.id, content: `c${i}` }] },
      token: alice.token,
    });
  }
  await http('POST', '/api/messages', { json: { submitId: randomId(), envelopes: [{ to: carol.id, content: 'c3' }] }, token: bob.token });
  for (const [user, expected] of [[bob, [1, 2, 3]], [carol, [1, 2, 3, 4]]]) {
    const s = await connect(user);
    assert.equal(s.messages.find((m) => m.type === 'ready').maxSeq, expected.length);
    await waitFor(() => s.messages.filter((m) => m.type === 'env').length === expected.length);
    assert.deepEqual(s.messages.filter((m) => m.type === 'env').map((m) => m.seq), expected, 'no gaps that would reveal other people\'s traffic');
    s.ws.close();
  }
});

test('one-time prekeys cannot be drained by asking repeatedly', async () => {
  const strict = await startServer({ limits: { oneTimePrekeysPerTargetPerHour: 2 } });
  try {
    const base = strict.url;
    const target = await register({ base, opks: 5 });
    const handed = [];
    for (let i = 0; i < 4; i++) {
      const asker = await register({ base });
      const bundle = await http('GET', `/api/users/${target.id}/bundle`, { token: asker.token, base });
      assert.equal(bundle.status, 200, 'a bundle is always served');
      assert.ok(bundle.data.spk);
      handed.push(bundle.data.opk !== null);
    }
    assert.deepEqual(handed, [true, true, false, false]);
    const sql = new DatabaseSync(path.join(strict.dataDir, 'sotto.db'), { readOnly: true });
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM one_time_prekeys WHERE user_id = ?').get(target.id).n, 3);
    sql.close();
  } finally {
    await strict.close();
  }
});

test('addresses in one IPv6 /64 share a rate limit', async () => {
  const proxied = await startServer({ trustProxy: true, limits: { registerPerIpPerHour: 1 } });
  try {
    const attempt = async (ip) => {
      const user = await identity();
      return (await http('POST', '/api/register', { json: user.body, base: proxied.url, headers: { 'X-Forwarded-For': ip } })).status;
    };
    assert.equal(await attempt('2001:db8:1:2::1'), 200);
    assert.equal(await attempt('2001:db8:1:2:ffff:ffff:ffff:9'), 429, 'same /64');
    assert.equal(await attempt('2001:0db8:0001:0002:0000:0000:0000:0003'), 429, 'same /64, written out in full');
    assert.equal(await attempt('2001:db8:1:3::1'), 200, 'a different /64');
    assert.equal(await attempt('::ffff:203.0.113.7'), 200);
    assert.equal(await attempt('203.0.113.7'), 429, 'an IPv4 address is the same however it is written');
    assert.equal(await attempt('::1'), 200);
    assert.equal(await attempt('not an address at all'), 200);
  } finally {
    await proxied.close();
  }
});

test('a proxy in front of an unconfigured server is pointed out once', async () => {
  const plain = await startServer();
  try {
    for (let i = 0; i < 3; i++) await http('GET', '/api/config', { base: plain.url, headers: { 'X-Forwarded-For': '198.51.100.4' } });
    assert.equal(plain.logs.filter((l) => l.includes('SOTTO_TRUST_PROXY')).length, 1);
  } finally {
    await plain.close();
  }
});

test('names that sound official cannot be registered', async () => {
  for (const name of ['admin', 'support', 'sotto', 'security']) {
    const user = await identity(name);
    const res = await http('POST', '/api/register', { json: user.body });
    assert.equal(res.status, 409, name);
    assert.equal(res.data.error, 'username-taken');
  }
  for (const displayName of ['You', ' you ', 'Al\u202eice\u200b', '\u3164']) {
    const user = await identity();
    const res = await http('POST', '/api/register', { json: { ...user.body, displayName } });
    if (displayName.startsWith('Al')) {
      assert.equal(res.status, 200);
      const auth = await login({ ...user, id: res.data.id, epoch: 1 });
      const seen = await http('GET', `/api/users/by-username/${user.username}`, { token: auth.data.token });
      assert.equal(seen.data.user.displayName, 'Alice', 'invisible characters are stripped');
    } else {
      assert.equal(res.status, 400, JSON.stringify(displayName));
    }
  }
});

test('malformed request targets get an error, not a crash', async () => {
  const raw = (target) =>
    new Promise((resolve, reject) => {
      const { hostname, port } = new URL(server.url);
      const req = httpRequest({ hostname, port, path: target, method: 'GET' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
  assert.equal(await raw('//'), 400);
  assert.equal(await raw('//evil.example/x'), 404);
  assert.equal(await raw('http://[bad'), 400);
  assert.equal(await raw('/api/config?x=%'), 200);
  assert.equal((await http('GET', '/healthz')).status, 200, 'still serving');
});

test('the data directory is private to the service user and cleaned of partial uploads', async () => {
  const mode = (file) => fs.statSync(file).mode & 0o777;
  assert.equal(mode(server.dataDir), 0o700);
  assert.equal(mode(path.join(server.dataDir, 'blobs')), 0o700);
  assert.equal(mode(path.join(server.dataDir, 'sotto.db')), 0o600);

  // A directory created loosely by hand is tightened on start.
  const dir = fs.mkdtempSync(path.join(server.dataDir, 'second-'));
  fs.mkdirSync(path.join(dir, 'blobs'));
  fs.chmodSync(dir, 0o755);
  fs.chmodSync(path.join(dir, 'blobs'), 0o755);
  fs.writeFileSync(path.join(dir, 'blobs', '.abc.part'), 'half an upload');
  fs.writeFileSync(path.join(dir, 'blobs', 'keepme'), 'a stored file');
  const app = createApp({ dataDir: dir, log: () => {} });
  try {
    assert.equal(mode(dir), 0o700);
    assert.equal(mode(path.join(dir, 'blobs')), 0o700);
    assert.equal(mode(path.join(dir, 'sotto.db')), 0o600);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'blobs')), ['keepme']);
  } finally {
    await app.close();
  }
});

test('a socket does not outlive the token that opened it', async () => {
  const brief = await startServer({ tokenTtl: 400 });
  try {
    const user = await register({ base: brief.url });
    const s = await connect(user, brief.url);
    brief.app.checkSockets();
    assert.equal(s.closed, null, 'still valid');
    await sleep(450);
    brief.app.checkSockets();
    await waitFor(() => s.closed === 4401, 'closed once the token expired');
    assert.equal((await http('GET', `/api/users/by-username/${user.username}`, { token: user.token, base: brief.url })).status, 401);
    // Signing in again works as usual.
    const again = await login(user, { base: brief.url });
    assert.equal(again.status, 200);
  } finally {
    await brief.close();
  }
});

test('a client that floods the socket is disconnected', async () => {
  const user = await register();
  const s = await connect(user);
  for (let i = 0; i < 5200; i++) s.send({ type: 'nothing' });
  await waitFor(() => s.closed === 1008, 'closed for flooding');
});

test('challenges cannot be reused, moved between accounts, or made up', async () => {
  const user = await register();
  const other = await register();
  const first = await proof(user, 'login');
  const token = (body) => http('POST', '/api/auth/token', { json: { userId: user.id, mode: 'login', epoch: 1, ...body } });
  assert.equal((await token(first)).status, 200);
  assert.equal((await token(first)).status, 401, 'used once already');

  // A challenge issued for someone else, signed by this account.
  const foreign = (await http('POST', '/api/auth/challenge', { json: { userId: other.id } })).data.nonce;
  const sig = b64(await sign(user.sk.priv, authData('login', user.id, 1, unb64(foreign))));
  assert.equal((await token({ nonce: foreign, sig })).status, 401);

  // A challenge the server never issued.
  const invented = b64(crypto.getRandomValues(new Uint8Array(unb64(foreign).length)));
  const sig2 = b64(await sign(user.sk.priv, authData('login', user.id, 1, unb64(invented))));
  assert.equal((await token({ nonce: invented, sig: sig2 })).status, 401);

  // Asking for many challenges costs the server nothing and none of them blocks a real sign-in.
  for (let i = 0; i < 50; i++) await http('POST', '/api/auth/challenge', { json: { userId: user.id } });
  assert.equal((await login(user)).status, 200);
});

test('stalled request bodies hold nothing, and what is held is capped', async () => {
  const alice = await register();
  const bob = await register();
  const { hostname, port } = new URL(server.url);
  const MIB = 1024 * 1024;
  // Opens a submit request that announces `declared` bytes, sends `sent` of them, and then goes quiet.
  const stall = (declared, sent) =>
    new Promise((resolve) => {
      const socket = net.connect(Number(port), hostname, () => {
        socket.write(
          ['POST /api/messages HTTP/1.1', `Host: ${hostname}:${port}`, `Authorization: Bearer ${alice.token}`, 'Content-Type: application/json', `Content-Length: ${declared}`, '', ''].join('\r\n'),
        );
        if (sent > 0) socket.write(Buffer.alloc(sent, 0x20), () => resolve(socket));
        else resolve(socket);
      });
      socket.on('error', () => {});
    });
  const submit = async (padding) => {
    const json = JSON.stringify({ submitId: randomId(), envelopes: [{ to: bob.id, content: 'x' }] });
    try {
      return (await http('POST', '/api/messages', { body: json + ' '.repeat(padding), token: alice.token, headers: { 'Content-Type': 'application/json' } })).status;
    } catch {
      return 'refused';
    }
  };

  // Many connections that announce a large body and never send it cost the server nothing.
  const idle = [];
  for (let i = 0; i < 40; i++) idle.push(await stall(8 * MIB, 0));
  await sleep(100);
  assert.equal(await submit(0), 200);
  assert.equal(await submit(MIB), 200);

  // Bodies that did arrive and then stalled are held, up to a cap per account and address.
  const heavy = [await stall(8 * MIB, 8 * MIB - 10), await stall(8 * MIB, 7.5 * MIB)];
  await sleep(400);
  assert.equal(await submit(0), 200, 'small requests still fit');
  assert.notEqual(await submit(MIB), 200, 'a large one does not, while the others are held');
  // One upload too many is answered and hung up on, rather than left to sit there.
  const extra = await stall(8 * MIB, MIB);
  let answer = '';
  extra.on('data', (chunk) => (answer += chunk));
  const hungUp = new Promise((resolve) => extra.on('close', resolve));
  await waitFor(() => /^HTTP\/1\.1 429 /.test(answer), 'the extra upload is refused');
  await hungUp;
  assert.equal(await submit(0), 200, 'and what it sent is no longer held');

  for (const socket of heavy) socket.destroy();
  await waitFor(async () => (await submit(MIB)) === 200, 'room again once the stalled uploads are gone');
  for (const socket of idle) socket.destroy();
  assert.equal((await http('GET', '/healthz')).status, 200);
});
