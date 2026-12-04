// End-to-end tests of the messaging engine: real clients, real server, real
// cryptography, no browser.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { b64, randomBytes, randomId, utf8 } from '../web/common/bytes.js';
import { GROUP_NONCE_BYTES, groupId, signHandover, signSnapshot } from '../web/common/group.js';
import { decryptBackup, restoreBackup } from '../web/js/account.js';
import { Api, ApiError } from '../web/js/api.js';
import { Db } from '../web/js/db.js';
import { deliveryState, EngineError } from '../web/js/engine.js';
import { attach, direct, newClient, notices, settle, sleep, startServer, texts, waitFor } from './helpers.js';

let server;
const clients = [];
before(async () => {
  server = await startServer();
});
after(async () => {
  for (const c of clients) await c.engine.stop().catch(() => {});
  await server.close();
});

async function client(label, options) {
  const c = await newClient(server, label, options);
  clients.push(c);
  return c;
}

async function lastOwn(c, conv) {
  const all = await c.engine.messages(conv, 1000);
  return all.filter((m) => m.kind === 'msg' && m.sender === c.id).pop();
}

/**
 * Sends `to` exactly this payload over `from`'s genuine session with them:
 * what a modified client could do.
 */
async function forge(from, to, payload) {
  await from.engine.ensureContact(to.id);
  const { bundles } = await from.engine.prepare([to.id]);
  await from.engine.mutex.run(async () => {
    const sealed = await from.engine.sealFor([{ to: to.id, payload }], bundles);
    assert.equal(sealed.envelopes.length, 1);
    await from.db.batch(from.engine.outboxWrites(sealed));
  });
  from.engine.kickOutbox();
  await settle(from, to);
}

const signingKey = (c) => c.engine.selfKeys.sk.priv;

async function rejectsWithCode(promise, code) {
  await assert.rejects(promise, (e) => (e instanceof EngineError || e instanceof ApiError) && e.code === code, `expected ${code}`);
}

// --------------------------------------------------------------------- direct

test('two people chat, with delivery and read receipts', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');

  const conv = await alice.engine.startDirect(bob.username);
  assert.equal(conv, direct(bob));
  await alice.engine.sendMessage(conv, { text: 'Hello Bob' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1, 'bob receives');
  assert.deepEqual(await texts(bob, direct(alice)), ['Hello Bob']);

  // Bob learned who Alice is from the server and pinned her identity.
  const pinned = bob.engine.contacts.get(alice.id);
  assert.equal(pinned.username, alice.username);
  assert.equal(pinned.displayName, 'Alice');
  assert.equal(pinned.ik, alice.account.ik.pub);

  await waitFor(async () => deliveryState(await lastOwn(alice, conv)) === 'delivered', 'delivered tick');
  let bobConv = await bob.engine.conversation(direct(alice));
  assert.equal(bobConv.unread, 1);
  assert.equal(bobConv.last.text, 'Hello Bob');

  await bob.engine.markRead(direct(alice));
  await waitFor(async () => deliveryState(await lastOwn(alice, conv)) === 'read', 'read tick');
  bobConv = await bob.engine.conversation(direct(alice));
  assert.equal(bobConv.unread, 0);

  await bob.engine.sendMessage(direct(alice), { text: 'Hi Alice' });
  await bob.engine.sendMessage(direct(alice), { text: 'How are you?' });
  await waitFor(async () => (await texts(alice, conv)).length === 3, 'alice receives replies');
  assert.deepEqual(await texts(alice, conv), ['Hello Bob', 'Hi Alice', 'How are you?']);
  assert.deepEqual(await texts(bob, direct(alice)), ['Hello Bob', 'Hi Alice', 'How are you?']);

  // Both sides compute the same safety number.
  const a = await alice.engine.safetyNumber(bob.id);
  const b = await bob.engine.safetyNumber(alice.id);
  assert.equal(a, b);
  assert.match(a, /^(\d{5} ){11}\d{5}$/);
  await settle(alice, bob);
});

test('the server never sees plaintext, names of files, or attachment content', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const secret = 'the-eagle-lands-at-midnight-7731';
  const fileSecret = 'TOP-SECRET-FILE-BODY-99412';
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: secret });
  await alice.engine.sendMessage(conv, {
    text: 'see attached',
    file: { bytes: utf8(fileSecret.repeat(50)), name: 'secret-plan-4471.txt', mime: 'text/plain' },
  });
  const group = await alice.engine.createGroup('Hidden Circle 5582', [bob.id]);
  await alice.engine.sendMessage(group, { text: `${secret}-group` });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 2, 'bob receives direct');
  await waitFor(async () => (await texts(bob, group)).length === 1, 'bob receives group');
  await settle(alice, bob);

  // Park more messages on the server by taking Bob offline first.
  await bob.engine.stop();
  await alice.engine.sendMessage(conv, { text: `${secret}-queued` });
  await waitFor(async () => (await lastOwn(alice, conv)).status === 'sent', 'queued on server');

  const needles = [secret, fileSecret, 'secret-plan-4471', 'Hidden Circle 5582', 'see attached'];
  const haystacks = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else haystacks.push([full, fs.readFileSync(full)]);
    }
  };
  walk(server.dataDir);
  assert.ok(haystacks.some(([f]) => f.endsWith('sotto.db')));
  assert.ok(haystacks.some(([f]) => f.includes(`${path.sep}blobs${path.sep}`)), 'an encrypted blob was stored');
  for (const [file, bytes] of haystacks) {
    for (const needle of needles) {
      assert.equal(bytes.includes(Buffer.from(needle)), false, `"${needle}" found in ${path.basename(file)}`);
      assert.equal(bytes.includes(Buffer.from(needle, 'utf16le')), false);
      assert.equal(bytes.includes(Buffer.from(Buffer.from(needle).toString('base64').slice(0, -3))), false);
    }
  }
  // What the server does hold for Bob is an opaque envelope.
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(path.join(server.dataDir, 'sotto.db'), { readOnly: true });
  const row = sql.prepare('SELECT content FROM envelopes WHERE recipient = ? ORDER BY seq DESC LIMIT 1').get(bob.id);
  sql.close();
  const envelope = JSON.parse(row.content);
  assert.deepEqual(Object.keys(envelope).sort(), ['c', 'h', 'v']);

  // And Bob can still read it when he comes back.
  const back = await attach(server, bob.db, 'Bob');
  clients.push(back);
  await waitFor(async () => (await texts(back, direct(alice))).includes(`${secret}-queued`), 'bob catches up');
  // Attachment round trip, decrypted only on the device.
  const msgs = await back.engine.messages(direct(alice), 10);
  const withFile = msgs.find((m) => m.att);
  assert.equal(withFile.att.name, 'secret-plan-4471.txt');
  const file = await back.engine.attachment(withFile);
  assert.equal(Buffer.from(file.bytes).toString(), fileSecret.repeat(50));
  await settle(alice, back);
});

test('messages sent while the recipient is offline arrive in order when they return', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'first' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);

  await bob.engine.stop();
  const expected = ['first'];
  for (let i = 0; i < 30; i++) {
    await alice.engine.sendMessage(conv, { text: `offline ${i}` });
    expected.push(`offline ${i}`);
  }
  await settle(alice);
  assert.equal(deliveryState(await lastOwn(alice, conv)), 'sent');

  const bob2 = await attach(server, bob.db, 'Bob');
  clients.push(bob2);
  await waitFor(async () => (await texts(bob2, direct(alice))).length === expected.length, 'catch up');
  assert.deepEqual(await texts(bob2, direct(alice)), expected);
  await waitFor(async () => deliveryState(await lastOwn(alice, conv)) === 'delivered');
  await settle(alice, bob2);
});

test('messages typed while offline are sent after reconnecting, exactly once', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'warm up' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);

  // Cut Alice off from the server without her knowing why.
  const realFetch = globalThis.fetch;
  let cut = true;
  globalThis.fetch = (url, init) => (cut && String(url).startsWith(server.url) && init?.headers?.Authorization
    ? Promise.reject(new TypeError('network down'))
    : realFetch(url, init));
  try {
    await alice.engine.sendMessage(conv, { text: 'typed offline 1' });
    await alice.engine.sendMessage(conv, { text: 'typed offline 2' });
    await sleep(300);
    const pending = await lastOwn(alice, conv);
    assert.ok(['queued', 'pending'].includes(pending.status), `still waiting, got ${pending.status}`);
    assert.deepEqual(await texts(bob, direct(alice)), ['warm up']);
  } finally {
    cut = false;
    globalThis.fetch = realFetch;
  }
  alice.engine.tasksDelay = 50;
  alice.engine.kickTasks();
  alice.engine.kickOutbox();
  await waitFor(async () => (await texts(bob, direct(alice))).length === 3, 'delivery after reconnect');
  assert.deepEqual(await texts(bob, direct(alice)), ['warm up', 'typed offline 1', 'typed offline 2']);
  await settle(alice, bob);
  assert.deepEqual(await notices(bob, direct(alice)), []);
});

test('a retried submit whose first response was lost is not delivered twice', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'one' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);

  // The server processes the submit but the client never hears back.
  const realFetch = globalThis.fetch;
  let dropped = 0;
  globalThis.fetch = async (url, init) => {
    const response = await realFetch(url, init);
    if (String(url).endsWith('/api/messages') && dropped === 0 && JSON.parse(init.body).envelopes[0].to === bob.id) {
      dropped += 1;
      throw new TypeError('connection reset');
    }
    return response;
  };
  try {
    alice.engine.outboxDelay = 30;
    await alice.engine.sendMessage(conv, { text: 'two' });
    await waitFor(async () => (await lastOwn(alice, conv)).status === 'sent', 'retry succeeds');
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(dropped, 1);
  await bob.engine.sendMessage(direct(alice), { text: 'three' });
  await waitFor(async () => (await texts(alice, conv)).length === 3);
  await settle(alice, bob);
  assert.deepEqual(await texts(bob, direct(alice)), ['one', 'two', 'three']);
  assert.deepEqual(await notices(bob, direct(alice)), [], 'no decryption failures');
});

test('an envelope redelivered after a crash before the ack is processed once', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);

  // Bob processes messages but his acks never reach the server.
  const realSend = bob.engine.socket.send.bind(bob.engine.socket);
  bob.engine.socket.send = (m) => (m.type === 'ack' ? true : realSend(m));
  await alice.engine.sendMessage(conv, { text: 'a' });
  await alice.engine.sendMessage(conv, { text: 'b' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 2);
  await settle(alice, bob);

  // "Crash" and restart: the server sends both envelopes again.
  await bob.engine.stop();
  const bob2 = await attach(server, bob.db, 'Bob');
  clients.push(bob2);
  await alice.engine.sendMessage(conv, { text: 'c' });
  await waitFor(async () => (await texts(bob2, direct(alice))).length === 3);
  await settle(alice, bob2);
  assert.deepEqual(await texts(bob2, direct(alice)), ['a', 'b', 'c']);
  assert.deepEqual(await notices(bob2, direct(alice)), []);
});

test('both sides starting a chat at the same moment still converge', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  await Promise.all([alice.engine.startDirect(bob.username), bob.engine.startDirect(alice.username)]);
  await Promise.all([
    alice.engine.sendMessage(direct(bob), { text: 'from alice' }),
    bob.engine.sendMessage(direct(alice), { text: 'from bob' }),
  ]);
  await waitFor(async () => (await texts(alice, direct(bob))).length === 2);
  await waitFor(async () => (await texts(bob, direct(alice))).length === 2);
  for (let i = 0; i < 4; i++) {
    await alice.engine.sendMessage(direct(bob), { text: `a${i}` });
    await bob.engine.sendMessage(direct(alice), { text: `b${i}` });
  }
  await waitFor(async () => (await texts(alice, direct(bob))).length === 10);
  await waitFor(async () => (await texts(bob, direct(alice))).length === 10);
  await settle(alice, bob);
  assert.deepEqual(await notices(alice, direct(bob)), []);
  assert.deepEqual(await notices(bob, direct(alice)), []);
  assert.deepEqual((await texts(alice, direct(bob))).sort(), (await texts(bob, direct(alice))).sort());
});

test('a lost session is noticed and repaired automatically', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'before' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);

  // Bob loses his session state (as after restoring an old backup).
  await bob.engine.mutex.run(() => bob.db.del('sessions', alice.id));
  await alice.engine.sendMessage(conv, { text: 'lost in transit' });
  await waitFor(async () => (await notices(bob, direct(alice))).includes('undecryptable'), 'bob notices');
  await settle(alice, bob);
  assert.deepEqual(await texts(bob, direct(alice)), ['before']);

  // The reset reached Alice: everything after it flows again, both ways.
  await alice.engine.sendMessage(conv, { text: 'after repair' });
  await waitFor(async () => (await texts(bob, direct(alice))).includes('after repair'));
  await bob.engine.sendMessage(direct(alice), { text: 'got it' });
  await waitFor(async () => (await texts(alice, conv)).includes('got it'));
  await settle(alice, bob);
  assert.deepEqual(await texts(bob, direct(alice)), ['before', 'after repair', 'got it']);
  assert.deepEqual(await notices(bob, direct(alice)), ['undecryptable'], 'exactly one notice');
  assert.deepEqual(await notices(alice, conv), []);
  // The message that could not be read never shows as delivered.
  const all = await alice.engine.messages(conv, 10);
  const lost = all.find((m) => m.text === 'lost in transit');
  assert.equal(deliveryState(lost), 'sent');
});

test('garbage and forged envelopes do not disturb a session', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const mallory = await client('Mallory');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'real 1' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);

  // Mallory replays a ciphertext Alice sent to Bob as if it came from her,
  // and sends assorted junk.
  const junk = ['not json', '{}', JSON.stringify({ v: 1, h: 'AAAA', c: 'AAAA' }), JSON.stringify({ v: 1, h: Buffer.alloc(90, 1).toString('base64'), c: Buffer.alloc(64).toString('base64') })];
  for (const content of junk) {
    await mallory.api.submit(randomId(), [{ to: bob.id, content }]);
  }
  await waitFor(async () => (await notices(bob, direct(mallory))).length >= 1, 'junk is flagged in the chat with mallory');
  await settle(alice, bob, mallory);

  await alice.engine.sendMessage(conv, { text: 'real 2' });
  await waitFor(async () => (await texts(bob, direct(alice))).includes('real 2'));
  await bob.engine.sendMessage(direct(alice), { text: 'real 3' });
  await waitFor(async () => (await texts(alice, conv)).length === 3);
  await settle(alice, bob, mallory);
  assert.deepEqual(await texts(bob, direct(alice)), ['real 1', 'real 2', 'real 3']);
  assert.deepEqual(await notices(bob, direct(alice)), []);
  assert.deepEqual(await texts(bob, direct(mallory)), []);
});

// ---------------------------------------------------------------- attachments

test('attachments are encrypted, uploaded, downloaded and verified', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  const bytes = randomBytes(60000);
  await alice.engine.sendMessage(conv, { file: { bytes, name: '../../etc/pass:wd?.png', mime: 'image/png', width: 640, height: 480 } });
  await waitFor(async () => (await bob.engine.messages(direct(alice), 10)).some((m) => m.att), 'bob gets the message');
  const msg = (await bob.engine.messages(direct(alice), 10)).find((m) => m.att);
  assert.equal(msg.att.name, '.._.._etc_pass_wd_.png');
  assert.equal(msg.att.mime, 'image/png');
  assert.equal(msg.att.size, 60000);
  assert.equal(msg.att.w, 640);
  const got = await bob.engine.attachment(msg);
  assert.deepEqual(Buffer.from(got.bytes), Buffer.from(bytes));
  // Second read comes from the local cache even if the server copy is gone.
  fs.rmSync(path.join(server.dataDir, 'blobs', msg.att.blob));
  const again = await bob.engine.attachment(msg);
  assert.deepEqual(Buffer.from(again.bytes), Buffer.from(bytes));
  // The sender keeps their own copy too.
  const own = (await alice.engine.messages(conv, 10)).find((m) => m.att);
  assert.equal(own.att.local, undefined);
  assert.deepEqual(Buffer.from((await alice.engine.attachment(own)).bytes), Buffer.from(bytes));

  // A blob the server tampered with is rejected.
  await alice.engine.sendMessage(conv, { file: { bytes: randomBytes(5000), name: 'b.bin', mime: 'application/octet-stream' } });
  await waitFor(async () => (await bob.engine.messages(direct(alice), 10)).filter((m) => m.att).length === 2);
  const second = (await bob.engine.messages(direct(alice), 10)).filter((m) => m.att)[1];
  const file = path.join(server.dataDir, 'blobs', second.att.blob);
  const stored = fs.readFileSync(file);
  stored[100] ^= 1;
  fs.writeFileSync(file, stored);
  await rejectsWithCode(bob.engine.attachment(second), 'attachment-corrupt');
  fs.rmSync(file);
  await rejectsWithCode(bob.engine.attachment(second), 'attachment-expired');

  await rejectsWithCode(
    alice.engine.sendMessage(conv, { file: { bytes: new Uint8Array(alice.engine.config.maxAttachmentBytes + 1), name: 'big', mime: 'x/y' } }),
    'too-large',
  );
  await settle(alice, bob);
});

// --------------------------------------------------------------------- groups

test('group chat: create, talk, add, remove, rename, leave', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const carol = await client('Carol');
  const dave = await client('Dave');
  await alice.engine.startDirect(bob.username);
  await alice.engine.startDirect(carol.username);
  await alice.engine.startDirect(dave.username);

  const g = await alice.engine.createGroup('  Weekend   plans ', [bob.id, carol.id]);
  await waitFor(async () => (await bob.engine.conversation(g)) && (await carol.engine.conversation(g)), 'members learn of the group');
  assert.equal((await bob.engine.conversation(g)).group.name, 'Weekend plans');
  assert.deepEqual((await carol.engine.conversation(g)).group.members, [alice.id, bob.id, carol.id]);
  assert.deepEqual(await notices(bob, g), ['created']);

  // Bob and Carol have never talked: they set up sessions with each other on demand.
  await alice.engine.sendMessage(g, { text: 'hi all' });
  await bob.engine.sendMessage(g, { text: 'hi from bob' });
  await carol.engine.sendMessage(g, { text: 'hi from carol' });
  for (const c of [alice, bob, carol]) {
    await waitFor(async () => (await texts(c, g)).length === 3, `${c.label} sees three`);
  }
  await settle(alice, bob, carol);
  assert.equal(await dave.engine.conversation(g), undefined, 'non-members hear nothing');

  // Delivered means delivered to everyone.
  await waitFor(async () => deliveryState(await lastOwn(alice, g)) === 'delivered');
  await bob.engine.markRead(g);
  await settle(alice, bob, carol);
  assert.equal(deliveryState(await lastOwn(alice, g)), 'delivered', 'only one of two has read');
  await carol.engine.markRead(g);
  await waitFor(async () => deliveryState(await lastOwn(alice, g)) === 'read');

  // Only the admin can change the group.
  await rejectsWithCode(bob.engine.renameGroup(g, 'Hijacked'), 'not-admin');
  await rejectsWithCode(bob.engine.addGroupMembers(g, [alice.id]), 'not-admin');

  await alice.engine.addGroupMembers(g, [dave.id]);
  await waitFor(async () => await dave.engine.conversation(g), 'dave is added');
  assert.deepEqual(await notices(dave, g), ['added-you']);
  await waitFor(async () => (await bob.engine.conversation(g)).group.members.length === 4);
  await dave.engine.sendMessage(g, { text: 'dave here' });
  for (const c of [alice, bob, carol]) {
    await waitFor(async () => (await texts(c, g)).includes('dave here'), `${c.label} hears dave`);
  }
  assert.deepEqual(await texts(dave, g), ['dave here'], 'no history before joining');

  await alice.engine.renameGroup(g, 'Saturday');
  await waitFor(async () => (await dave.engine.conversation(g)).group.name === 'Saturday');

  await alice.engine.removeGroupMember(g, carol.id);
  await waitFor(async () => (await carol.engine.conversation(g)).group.status === 'removed', 'carol is told');
  await waitFor(async () => !(await bob.engine.conversation(g)).group.members.includes(carol.id));
  await settle(alice, bob, carol, dave);
  await rejectsWithCode(carol.engine.sendMessage(g, { text: 'still here?' }), 'not-member');
  await alice.engine.sendMessage(g, { text: 'after removal' });
  await waitFor(async () => (await texts(bob, g)).includes('after removal'));
  await settle(alice, bob, carol, dave);
  assert.ok(!(await texts(carol, g)).includes('after removal'));

  // Bob leaves; the admin republishes the member list.
  await bob.engine.leaveGroup(g);
  await waitFor(async () => !(await alice.engine.conversation(g)).group.members.includes(bob.id));
  await waitFor(async () => !(await dave.engine.conversation(g)).group.members.includes(bob.id));
  await settle(alice, bob, carol, dave);
  assert.deepEqual((await alice.engine.conversation(g)).group.members, [alice.id, dave.id]);
  assert.deepEqual((await dave.engine.conversation(g)).group.members, [alice.id, dave.id]);
  assert.equal((await dave.engine.conversation(g)).group.v, (await alice.engine.conversation(g)).group.v);
  assert.ok((await notices(alice, g)).includes('left'));
});

test('an admin who leaves hands the group over', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const carol = await client('Carol');
  await alice.engine.startDirect(bob.username);
  await alice.engine.startDirect(carol.username);
  const g = await alice.engine.createGroup('Handover', [bob.id, carol.id]);
  await waitFor(async () => (await bob.engine.conversation(g)) && (await carol.engine.conversation(g)));
  await alice.engine.leaveGroup(g);
  await waitFor(async () => (await bob.engine.conversation(g)).group.admin === bob.id, 'bob becomes admin');
  await waitFor(async () => (await carol.engine.conversation(g)).group.admin === bob.id);
  assert.equal((await alice.engine.conversation(g)).group.status, 'left');
  assert.deepEqual((await carol.engine.conversation(g)).group.members, [bob.id, carol.id]);

  // The new admin can manage the group, the old one cannot get back in.
  await bob.engine.renameGroup(g, 'Under new management');
  await waitFor(async () => (await carol.engine.conversation(g)).group.name === 'Under new management');
  await settle(alice, bob, carol);
  assert.equal((await alice.engine.conversation(g)).group.name, 'Handover');

  // A closed group stays closed: re-adding someone who left does not stick.
  await bob.engine.startDirect(alice.username);
  await bob.engine.addGroupMembers(g, [alice.id]);
  await waitFor(async () => !(await bob.engine.conversation(g)).group.members.includes(alice.id) && (await bob.engine.conversation(g)).group.v >= 5, 'alice bounces');
  await settle(alice, bob, carol);
  assert.equal((await alice.engine.conversation(g)).group.status, 'left');
  assert.deepEqual((await carol.engine.conversation(g)).group.members, [bob.id, carol.id]);
});

test('group changes forged by a non-admin or replayed are ignored', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const carol = await client('Carol');
  const mallory = await client('Mallory');
  await alice.engine.startDirect(bob.username);
  await alice.engine.startDirect(carol.username);
  const g = await alice.engine.createGroup('Trusted', [bob.id, carol.id]);
  await waitFor(async () => (await bob.engine.conversation(g)) && (await carol.engine.conversation(g)));
  await settle(alice, bob, carol);
  const real = (await carol.engine.conversation(g)).group.snap;
  const gid = real.g;
  const base = { g: gid, name: 'Owned', nonce: real.nonce, creator: real.creator, chain: [] };

  // A member who is not admin names himself admin.
  await forge(bob, carol, await signSnapshot(signingKey(bob), { ...base, v: 99, members: [bob.id, carol.id], admin: bob.id }));
  // He signs a change in the admin's name with his own key.
  await forge(bob, carol, await signSnapshot(signingKey(bob), { ...base, v: 99, members: [alice.id, bob.id], admin: alice.id }));
  // He writes himself a handover the admin never signed.
  const fake = await signHandover(signingKey(bob), gid, 0, { to: bob.id, sk: bob.account.sk.pub, v: 99 });
  await forge(bob, carol, await signSnapshot(signingKey(bob), { ...base, v: 99, members: [bob.id, carol.id], admin: bob.id, chain: [fake] }));
  // An outsider claims to have created the group.
  const stolen = { ...base, creator: { id: mallory.id, sk: mallory.account.sk.pub }, v: 100, members: [mallory.id, carol.id], admin: mallory.id };
  await forge(mallory, carol, await signSnapshot(signingKey(mallory), stolen));
  // An outsider makes a new group that pretends Alice created and runs it.
  const nonce = randomBytes(GROUP_NONCE_BYTES);
  const posing = await groupId(alice.id, mallory.engine.selfKeys.sk.pub, nonce);
  await forge(
    mallory,
    carol,
    await signSnapshot(signingKey(mallory), {
      g: posing,
      v: 1,
      name: 'Trusted',
      members: [alice.id, carol.id, mallory.id],
      admin: alice.id,
      nonce: b64(nonce),
      creator: { id: alice.id, sk: mallory.account.sk.pub },
      chain: [],
    }),
  );
  assert.equal(await carol.engine.conversation(`g:${posing}`), undefined, 'a group whose admin key is not the pinned one is not created');

  // An outsider posts into the group, claims a member left, and plays admin.
  await forge(mallory, carol, { t: 'msg', id: randomId(), ts: Date.now(), g: gid, text: 'spam' });
  await forge(mallory, carol, { t: 'leave', g: gid });
  await forge(mallory, carol, { t: 'out', g: gid });
  await forge(bob, carol, { t: 'out', g: gid });
  // An outsider asks for the group's state: nobody gives it to them.
  await forge(mallory, alice, { t: 'sync', g: gid });
  await forge(mallory, bob, { t: 'sync', g: gid });
  await settle(alice, bob, carol, mallory);
  assert.equal(await mallory.engine.conversation(g), undefined);
  // An outsider tries to delete someone else's message and fake a receipt.
  await alice.engine.sendMessage(g, { text: 'keep me' });
  await waitFor(async () => (await texts(carol, g)).includes('keep me'));
  const kept = (await alice.engine.messages(g, 10)).find((m) => m.text === 'keep me');
  await forge(mallory, carol, { t: 'delete', id: kept.id, g: gid });
  await forge(bob, carol, { t: 'delete', id: kept.id, g: gid });
  await forge(mallory, alice, { t: 'receipt', k: 'read', ids: [kept.id], g: gid });

  let seen = await carol.engine.conversation(g);
  assert.equal(seen.group.name, 'Trusted');
  assert.equal(seen.group.admin, alice.id);
  assert.equal(seen.group.v, 1);
  assert.equal(seen.group.status, 'active');
  assert.deepEqual(seen.group.members, [alice.id, bob.id, carol.id]);
  assert.deepEqual(await texts(carol, g), ['keep me']);
  const mine = (await alice.engine.messages(g, 10)).find((m) => m.text === 'keep me');
  assert.equal(mine.recipients[mallory.id], undefined);

  // A genuine but outdated snapshot is not allowed to undo a later change.
  await alice.engine.renameGroup(g, 'Trusted still');
  await waitFor(async () => (await carol.engine.conversation(g)).group.name === 'Trusted still');
  await forge(bob, carol, real);
  seen = await carol.engine.conversation(g);
  assert.equal(seen.group.name, 'Trusted still');
  assert.equal(seen.group.v, 2);
  await settle(alice, bob, carol, mallory);
});

test('signed group state can be passed on by any member, but its history cannot be rewritten', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const carol = await client('Carol');
  await alice.engine.startDirect(bob.username);
  await alice.engine.startDirect(carol.username);
  const g = await alice.engine.createGroup('Relay', [bob.id, carol.id]);
  await waitFor(async () => (await bob.engine.conversation(g)) && (await carol.engine.conversation(g)));
  await settle(alice, bob, carol);

  // Alice makes a change that, for whatever reason, only reaches Bob. He can
  // pass it on: Carol checks the admin's signature, not who delivered it.
  const first = (await alice.engine.conversation(g)).group;
  const newer = await signSnapshot(signingKey(alice), { ...first.snap, v: 5, name: 'Passed on' });
  await alice.engine.mutex.run(async () => {
    const conv = await alice.db.get('conversations', g);
    conv.group = { ...conv.group, v: 5, name: 'Passed on', snap: newer };
    await alice.db.put('conversations', conv);
  });
  await forge(bob, carol, newer);
  let seen = (await carol.engine.conversation(g)).group;
  assert.equal(seen.name, 'Passed on');
  assert.equal(seen.v, 5);
  assert.ok((await notices(carol, g)).includes('renamed'));
  // The same snapshot with one field changed is worthless.
  await forge(bob, carol, { ...newer, v: 6, name: 'Tampered' });
  assert.equal((await carol.engine.conversation(g)).group.name, 'Passed on');

  // Someone who hears from a group they have no record of asks for its state.
  await bob.engine.mutex.run(async () => {
    const conv = await bob.db.get('conversations', g);
    conv.group = { ...conv.group, ...first, snap: first.snap };
    await bob.db.put('conversations', conv);
  });
  assert.equal((await bob.engine.conversation(g)).group.v, 1, 'bob is behind (as after restoring a backup)');
  await carol.engine.mutex.run(() => carol.db.del('conversations', g));
  await alice.engine.sendMessage(g, { text: 'is anyone there?' });
  await waitFor(async () => (await carol.engine.conversation(g))?.group.v === 5, 'carol asks the sender and gets the group back');
  await alice.engine.sendMessage(g, { text: 'welcome back' });
  await waitFor(async () => (await texts(carol, g)).includes('welcome back'));
  await settle(alice, bob, carol);

  // The admin leaves and hands over to Bob, in writing.
  await alice.engine.leaveGroup(g);
  await waitFor(async () => (await carol.engine.conversation(g)).group.admin === bob.id, 'carol sees the handover');
  await waitFor(async () => (await bob.engine.conversation(g)).group.admin === bob.id, 'bob, who was behind, catches up from it');
  await settle(alice, bob, carol);
  const handed = (await carol.engine.conversation(g)).group;
  assert.equal(handed.v, 6);
  assert.equal(handed.chain.length, 1);
  assert.deepEqual(handed.members, [bob.id, carol.id]);

  // She cannot take it back by pretending the handover never happened...
  const undo = { ...first.snap, v: 50, name: 'Mine again', members: [alice.id, carol.id], admin: alice.id, chain: [] };
  await forge(alice, carol, await signSnapshot(signingKey(alice), undo));
  // ...nor keep signing as if she were still admin...
  await forge(alice, carol, await signSnapshot(signingKey(alice), { ...handed.snap, v: 51, name: 'Still me' }));
  // ...nor reissue her last snapshot with different contents.
  await forge(alice, carol, await signSnapshot(signingKey(alice), { ...handed.snap, name: 'Second thoughts', members: [bob.id] }));
  seen = (await carol.engine.conversation(g)).group;
  assert.equal(seen.name, 'Passed on');
  assert.equal(seen.admin, bob.id);
  assert.equal(seen.v, 6);
  assert.equal(seen.status, 'active');

  // The new admin's changes are accepted as usual.
  await bob.engine.renameGroup(g, 'Under Bob');
  await waitFor(async () => (await carol.engine.conversation(g)).group.name === 'Under Bob');
  await settle(alice, bob, carol);
  assert.equal((await carol.engine.conversation(g)).group.v, 7);
});

test('a group seen for the first time is only believed from a signer we know', async () => {
  const bob = await client('Bob');
  const carol = await client('Carol');
  const mallory = await client('Mallory');
  await carol.engine.startDirect(bob.username);
  await carol.engine.startDirect(mallory.username);
  const { generateSigning } = await import('../web/common/primitives.js');

  // Builds a group that was "handed over" to Bob at version 5 by whoever
  // `creator` is, signed with `key`. Bob knows nothing about it.
  const handedToBob = async (creator, key, members) => {
    const nonce = randomBytes(GROUP_NONCE_BYTES);
    const { unb64 } = await import('../web/common/bytes.js');
    const g = await groupId(creator.id, unb64(creator.sk), nonce);
    const link = await signHandover(key, g, 0, { to: bob.id, sk: bob.account.sk.pub, v: 5 });
    return signSnapshot(key, { g, v: 5, name: 'Run by Bob', members, admin: bob.id, nonce: b64(nonce), creator, chain: [link] });
  };
  const members = [mallory.id, bob.id, carol.id];

  // 1. The chain starts at a key pair made up on the spot, filed under an account that does not exist.
  const throwaway = await generateSigning();
  const nobody = await handedToBob({ id: randomId(), sk: b64(throwaway.pub) }, throwaway.priv, members);
  await forge(mallory, carol, nobody);
  // 2. The same, filed under a real account Carol knows (Bob himself), with a key that is not his.
  const posing = await handedToBob({ id: bob.id, sk: b64(throwaway.pub) }, throwaway.priv, members);
  await forge(mallory, carol, posing);
  await settle(mallory, carol, bob);
  await sleep(200);
  for (const fake of [nobody, posing]) {
    assert.equal(await carol.engine.conversation(`g:${fake.g}`), undefined, 'nothing vouches for this group');
    assert.equal(await bob.engine.conversation(`g:${fake.g}`), undefined);
  }

  // 3. Under her own name Mallory can do what any creator can: make a group
  // and name its admin. It is then shown as her doing, not Bob's.
  const own = await handedToBob({ id: mallory.id, sk: mallory.account.sk.pub }, signingKey(mallory), members);
  await forge(mallory, carol, own);
  const conv = await carol.engine.conversation(`g:${own.g}`);
  assert.equal(conv.group.admin, bob.id);
  const note = (await carol.engine.messages(`g:${own.g}`, 10)).find((m) => m.kind === 'sys');
  assert.deepEqual(note.sys, { k: 'added-you', by: mallory.id });
  await settle(mallory, carol, bob);
});

// ------------------------------------------------------------ message actions

test('replies, delete for everyone and delete for me', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'original' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  const original = (await bob.engine.messages(direct(alice), 10))[0];

  await bob.engine.sendMessage(direct(alice), { text: 'a reply', replyTo: { id: original.id, from: alice.id } });
  await waitFor(async () => (await texts(alice, conv)).length === 2);
  const reply = (await alice.engine.messages(conv, 10))[1];
  assert.deepEqual(reply.re, { id: original.id, from: alice.id });
  assert.equal((await alice.engine.referenced(conv, reply.re)).text, 'original');
  await settle(alice, bob);

  // Bob cannot delete Alice's message for everyone; it only disappears for him.
  await bob.engine.deleteMessage(direct(alice), original.n, true);
  await settle(alice, bob);
  assert.deepEqual(await texts(alice, conv), ['original', 'a reply']);
  assert.deepEqual(await texts(bob, direct(alice)), ['a reply']);

  // Alice deletes her own message for everyone (Bob no longer has it: no-op there).
  const own = (await alice.engine.messages(conv, 10))[0];
  await alice.engine.deleteMessage(conv, own.n, true);
  await settle(alice, bob);
  assert.deepEqual(await texts(alice, conv), ['<deleted>', 'a reply']);

  // Bob deletes his reply for everyone: Alice sees a tombstone and the preview updates.
  const bobReply = (await bob.engine.messages(direct(alice), 10))[0];
  await bob.engine.deleteMessage(direct(alice), bobReply.n, true);
  await waitFor(async () => (await texts(alice, conv))[1] === '<deleted>');
  const aliceConv = await alice.engine.conversation(conv);
  assert.equal(aliceConv.last.deleted, true);
  assert.equal(aliceConv.last.text, null);
  await settle(alice, bob);
});

test('blocking drops messages silently and keeps the session healthy', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'hello' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);

  await bob.engine.setBlocked(alice.id, true);
  await alice.engine.sendMessage(conv, { text: 'are you there?' });
  await settle(alice, bob);
  await sleep(100);
  assert.deepEqual(await texts(bob, direct(alice)), ['hello']);
  assert.equal(deliveryState(await lastOwn(alice, conv)), 'sent', 'no delivery receipt leaks the block');
  await rejectsWithCode(bob.engine.sendMessage(direct(alice), { text: 'x' }), 'blocked');

  await bob.engine.setBlocked(alice.id, false);
  await alice.engine.sendMessage(conv, { text: 'back?' });
  await waitFor(async () => (await texts(bob, direct(alice))).includes('back?'));
  await settle(alice, bob);
  assert.deepEqual(await notices(bob, direct(alice)), []);
});

test('read receipts can be turned off', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await bob.engine.updateSettings({ readReceipts: false });
  await alice.engine.sendMessage(conv, { text: 'seen?' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await bob.engine.markRead(direct(alice));
  await settle(alice, bob);
  assert.equal(deliveryState(await lastOwn(alice, conv)), 'delivered');
  assert.equal((await bob.engine.conversation(direct(alice))).unread, 0);
});

// ----------------------------------------------------------- typing, presence

test('typing indicators and presence', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'hi' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);

  await waitFor(() => alice.engine.presence.get(bob.id)?.online === true, 'alice sees bob online');
  await alice.engine.sendTyping(conv, true);
  await waitFor(() => bob.engine.typing.get(direct(alice))?.has(alice.id), 'bob sees typing');
  await alice.engine.sendTyping(conv, false);
  await waitFor(() => !bob.engine.typing.has(direct(alice)), 'typing clears');

  // Hiding presence is reciprocal.
  await bob.engine.updateProfile({ sharePresence: false });
  await waitFor(() => alice.engine.presence.get(bob.id)?.online === false, 'bob appears offline');
  await sleep(50);
  assert.equal(bob.engine.presence.get(alice.id)?.online ?? false, false);
  await bob.engine.updateProfile({ sharePresence: true });
  await waitFor(() => alice.engine.presence.get(bob.id)?.online === true);

  await bob.engine.stop();
  await waitFor(() => alice.engine.presence.get(bob.id)?.online === false, 'offline after disconnect');
  assert.ok(alice.engine.presence.get(bob.id).lastSeen > Date.now() - 60000);
});

// ------------------------------------------------------------ identity checks

test('a changed identity key is flagged and nothing is sent to it until accepted', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'trusted' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);

  // Simulate a server that starts handing out a different key for Bob:
  // from Alice's point of view her pinned key no longer matches.
  const evil = await client('Evil');
  const real = alice.engine.contacts.get(bob.id);
  await alice.engine.mutex.run(async () => {
    await alice.db.put('contacts', { ...real, ik: evil.account.ik.pub, sk: evil.account.sk.pub });
    await alice.db.del('sessions', bob.id);
    await alice.engine.reloadContacts();
  });
  await alice.engine.sendMessage(conv, { text: 'must not go out' });
  await waitFor(async () => (await lastOwn(alice, conv)).status === 'failed', 'send is refused');
  assert.equal((await lastOwn(alice, conv)).error, 'key-change');
  assert.ok(alice.engine.contacts.get(bob.id).keyChange, 'contact is flagged');
  await settle(alice, bob);
  assert.deepEqual(await texts(bob, direct(alice)), ['trusted']);

  // The user reviews and accepts the key; the failed message can be retried.
  await alice.engine.acceptKeyChange(bob.id);
  assert.equal(alice.engine.contacts.get(bob.id).keyChange, null);
  assert.equal(alice.engine.contacts.get(bob.id).ik, bob.account.ik.pub);
  const failed = await lastOwn(alice, conv);
  await alice.engine.retryMessage(conv, failed.n);
  await waitFor(async () => (await texts(bob, direct(alice))).includes('must not go out'));
  await settle(alice, bob);
  assert.ok((await notices(alice, conv)).includes('key-accepted'));
});

test('user lookups: unknown names, own name, bad names', async () => {
  const alice = await client('Alice');
  await rejectsWithCode(alice.engine.startDirect('nobody_by_this_name'), 'not-found');
  await rejectsWithCode(alice.engine.startDirect(alice.username), 'self');
  await rejectsWithCode(alice.engine.startDirect('Bad Name!'), 'bad-username');
  const bob = await client('Bob');
  assert.equal(await alice.engine.startDirect(`@${bob.username.toUpperCase()}`), direct(bob));
});

test('a username that turns up under another account is refused; names are never trusted', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const mallory = await client('Mallory');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'hello' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);

  const honest = { userByName: alice.api.userByName, lookup: alice.api.lookup };
  const lookup = (ids) => honest.lookup.call(alice.api, ids);
  const [mallorys] = await lookup([mallory.id]);
  const [bobs] = await lookup([bob.id]);

  // A dishonest server answers "who is @bob?" with Mallory's account.
  alice.api.userByName = async () => ({ ...mallorys, username: bob.username });
  await rejectsWithCode(alice.engine.startDirect(bob.username), 'identity-mismatch');
  assert.equal(alice.engine.contacts.has(mallory.id), false);
  assert.equal(alice.engine.contacts.get(bob.id).ik, bob.account.ik.pub, "bob's pin is untouched");

  // It does the same when Alice first hears from Mallory's account id, or
  // dresses that account up as Alice herself.
  for (const username of [bob.username, alice.username]) {
    alice.api.lookup = async (ids) => (await lookup(ids)).map((u) => (u.id === mallory.id ? { ...u, username } : u));
    assert.equal(await alice.engine.ensureContact(mallory.id), null);
  }
  await mallory.engine.startDirect(alice.username);
  await mallory.engine.sendMessage(direct(alice), { text: "it's me, bob" });
  await settle(mallory, alice);
  assert.equal(await alice.engine.conversation(direct(mallory)), undefined, 'nothing from the impostor is shown');
  assert.equal(alice.engine.contacts.has(mallory.id), false);

  // For an account Alice already knows, the server cannot change the username...
  alice.api.lookup = async (ids) => (await lookup(ids)).map((u) => (u.id === bob.id ? { ...u, username: 'somebody_else' } : u));
  await alice.engine.refreshContacts();
  assert.equal(alice.engine.contacts.get(bob.id).username, bob.username);
  assert.deepEqual(await notices(alice, conv), []);
  // ...and a changed display name is put on record in the chat.
  alice.api.lookup = async (ids) => (await lookup(ids)).map((u) => (u.id === bob.id ? { ...u, displayName: 'Alice\u202e B\u200b' } : u));
  await alice.engine.refreshContacts();
  assert.equal(alice.engine.contacts.get(bob.id).displayName, 'Alice B', 'invisible and direction-changing characters are stripped');
  assert.deepEqual(await notices(alice, conv), ['renamed-contact']);
  const note = (await alice.engine.messages(conv, 10)).find((m) => m.kind === 'sys');
  assert.deepEqual({ was: note.sys.was, now: note.sys.now }, { was: 'Bob', now: 'Alice B' });
  // A name that reads as the app's own word for the user is not shown at all.
  for (const displayName of ['You', 'Alice (You)', '\u200b', 7]) {
    alice.api.lookup = async (ids) => (await lookup(ids)).map((u) => (u.id === bob.id ? { ...u, displayName } : u));
    await alice.engine.refreshContacts();
    assert.equal(alice.engine.contacts.get(bob.id).displayName, bob.username);
  }
  assert.equal(bobs.username, bob.username);
  alice.api.userByName = honest.userByName;
  alice.api.lookup = honest.lookup;
  await settle(alice, bob, mallory);
});

test('what cannot be sent to someone is kept and sent later, and the message says who missed it', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const carol = await client('Carol');
  await alice.engine.startDirect(bob.username);
  await alice.engine.startDirect(carol.username);
  const g = await alice.engine.createGroup('Trio', [bob.id, carol.id]);
  await waitFor(async () => (await bob.engine.conversation(g)) && (await carol.engine.conversation(g)));
  await settle(alice, bob, carol);

  // From Alice's point of view Carol's key no longer matches the one she pinned.
  const evil = await client('Evil');
  await alice.engine.mutex.run(async () => {
    await alice.db.put('contacts', { ...alice.engine.contacts.get(carol.id), ik: evil.account.ik.pub, sk: evil.account.sk.pub });
    await alice.db.del('sessions', carol.id);
    await alice.engine.reloadContacts();
  });

  await alice.engine.sendMessage(g, { text: 'for both of you' });
  await waitFor(async () => (await texts(bob, g)).includes('for both of you'), 'bob gets it');
  await waitFor(async () => (await lastOwn(alice, g)).status === 'sent');
  let own = await lastOwn(alice, g);
  assert.deepEqual(own.missed, { [carol.id]: 'key-change' }, 'the message records who it did not reach');
  assert.deepEqual(Object.keys(own.recipients), [bob.id]);

  // Group changes made meanwhile wait for Carol instead of being dropped.
  await alice.engine.renameGroup(g, 'First');
  await alice.engine.renameGroup(g, 'Second');
  await waitFor(async () => (await bob.engine.conversation(g)).group.name === 'Second');
  await waitFor(async () => (await alice.db.getAll('tasks')).some((t) => t.type === 'control' && t.notBefore > Date.now()), 'a retry is scheduled');
  await settle(bob, carol);
  assert.equal((await carol.engine.conversation(g)).group.name, 'Trio');
  assert.deepEqual(await texts(carol, g), []);
  const waiting = (await alice.db.getAll('tasks')).filter((t) => t.type === 'control');
  assert.ok(waiting.every((t) => t.items.every((i) => i.to === carol.id)), 'only what is still owed is kept');

  // Alice reviews and accepts the key: what was held back goes out at once, newest state only.
  await alice.engine.acceptKeyChange(carol.id);
  await waitFor(async () => (await carol.engine.conversation(g)).group.name === 'Second', 'carol catches up');
  await settle(alice, bob, carol);
  assert.equal((await carol.engine.conversation(g)).group.v, 3);
  assert.deepEqual((await notices(carol, g)).filter((k) => k === 'renamed'), ['renamed'], 'one step, not a replay of each change');
  assert.equal(await alice.db.count('tasks'), 0);

  // The message itself is not resent behind the user's back; a new one reaches everyone.
  await alice.engine.sendMessage(g, { text: 'everyone again' });
  await waitFor(async () => (await texts(carol, g)).includes('everyone again'));
  await waitFor(async () => deliveryState(await lastOwn(alice, g)) === 'delivered');
  own = await lastOwn(alice, g);
  assert.equal(own.missed, undefined);
  await settle(alice, bob, carol);
});

test('a full queue on the server is reported, not mistaken for delivery', async () => {
  const strict = await startServer({ limits: { queuedPerPair: 2 } });
  const alice = await newClient(strict, 'Alice');
  const bob = await newClient(strict, 'Bob');
  const carol = await newClient(strict, 'Carol');
  try {
    await alice.engine.startDirect(bob.username);
    await alice.engine.startDirect(carol.username);
    const g = await alice.engine.createGroup('Pair', [bob.id, carol.id]);
    await waitFor(async () => (await bob.engine.conversation(g)) && (await carol.engine.conversation(g)));
    await settle(alice, bob, carol);
    await bob.engine.stop();

    const conv = direct(bob);
    for (const text of ['one', 'two', 'three']) {
      await alice.engine.sendMessage(conv, { text });
      await waitFor(async () => ['sent', 'failed'].includes((await lastOwn(alice, conv)).status));
    }
    const states = (await alice.engine.messages(conv, 10)).filter((m) => m.kind === 'msg').map((m) => [m.text, m.status, m.error ?? null]);
    assert.deepEqual(states, [['one', 'sent', null], ['two', 'sent', null], ['three', 'failed', 'full']]);

    // In a group, the others still get it and the message says who did not.
    await alice.engine.sendMessage(g, { text: 'to the group' });
    await waitFor(async () => (await texts(carol, g)).includes('to the group'));
    await waitFor(async () => (await lastOwn(alice, g)).status === 'sent');
    const own = await lastOwn(alice, g);
    assert.deepEqual(own.missed, { [bob.id]: 'full' });
    assert.deepEqual(Object.keys(own.recipients), [carol.id]);

    // Once Bob has collected his messages, a retry goes through.
    const bob2 = await attach(strict, bob.db, 'Bob');
    await waitFor(async () => (await texts(bob2, direct(alice))).length === 2);
    await settle(alice, bob2, carol);
    const failed = (await alice.engine.messages(conv, 10)).find((m) => m.text === 'three');
    await alice.engine.retryMessage(conv, failed.n);
    await waitFor(async () => (await texts(bob2, direct(alice))).includes('three'));
    await settle(alice, bob2, carol);
    await bob2.engine.stop();
  } finally {
    await alice.engine.stop();
    await carol.engine.stop();
    await strict.close();
  }
});

test('an incoming message is never thrown away because the server or network misbehaved', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  // Bob has never heard of Alice, and the lookup he needs keeps failing.
  const honest = bob.api.lookup;
  let failures = 0;
  bob.api.lookup = async () => {
    failures += 1;
    throw new ApiError(failures % 2 ? 500 : 400, 'boom');
  };
  bob.engine.inboxRetryDelay = 20;
  await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(direct(bob), { text: 'do not lose me' });
  await waitFor(() => failures >= 5, 'several failed attempts', 20000);
  assert.equal(await bob.engine.conversation(direct(alice)), undefined);
  assert.ok(bob.engine.inbox.length >= 1, 'the envelope is still waiting');
  bob.api.lookup = honest;
  await waitFor(async () => (await texts(bob, direct(alice))).includes('do not lose me'), 'delivered once the server recovers', 20000);
  await settle(alice, bob);
  assert.deepEqual(await notices(bob, direct(alice)), []);
});

test('a replayed first message cannot bring back a session that was let go', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  // Capture exactly what Alice submits, as the server could.
  const captured = [];
  const submit = alice.api.submit;
  alice.api.submit = async (id, envelopes) => {
    captured.push(...envelopes);
    return submit.call(alice.api, id, envelopes);
  };
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'first' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);
  const first = captured[0];
  const firstSid = (await bob.db.get('sessions', alice.id)).list[0].sid;

  // Replayed while the session is alive: an ordinary duplicate, silently ignored.
  await alice.api.submit(randomId(), [first]);
  await settle(alice, bob);
  assert.deepEqual(await notices(bob, direct(alice)), []);

  // Alice starts new sessions until Bob lets go of the first one.
  for (let i = 0; i < 5; i++) {
    await alice.engine.mutex.run(() => alice.db.batch([alice.engine.controlTask([{ to: bob.id, payload: { t: 'reset' } }], { reset: true })]));
    alice.engine.kickTasks();
    await settle(alice, bob);
  }
  let rec = await bob.db.get('sessions', alice.id);
  assert.equal(rec.list.length, 5);
  assert.ok(!rec.list.some((s) => s.sid === firstSid));
  assert.ok(rec.seenSids.includes(firstSid), 'its id is remembered');

  // The replay must not create a session, a notice or a reply of any kind.
  const before = { tasks: await bob.db.count('tasks'), texts: await texts(bob, direct(alice)) };
  await alice.api.submit(randomId(), [first]);
  await settle(alice, bob);
  rec = await bob.db.get('sessions', alice.id);
  assert.ok(!rec.list.some((s) => s.sid === firstSid));
  assert.deepEqual(await notices(bob, direct(alice)), []);
  assert.deepEqual(await texts(bob, direct(alice)), before.texts);
  assert.equal(await bob.db.count('tasks'), before.tasks);
  assert.deepEqual(rec.badSids ?? [], []);

  // The conversation carries on over the newest session.
  alice.api.submit = submit;
  await alice.engine.sendMessage(conv, { text: 'still fine' });
  await waitFor(async () => (await texts(bob, direct(alice))).includes('still fine'));
  await settle(alice, bob);
});

test('a blocked contact gets no reaction to anything, readable or not', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'before' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob);
  const sentByBob = [];
  const submit = bob.api.submit;
  bob.api.submit = async (id, envelopes) => {
    sentByBob.push(...envelopes);
    return submit.call(bob.api, id, envelopes);
  };

  await bob.engine.setBlocked(alice.id, true);
  // Bob's copy of the session is gone, so Alice's next messages cannot be read.
  await bob.engine.mutex.run(() => bob.db.del('sessions', alice.id));
  await alice.engine.sendMessage(conv, { text: 'unreadable and blocked' });
  await alice.api.submit(randomId(), [{ to: bob.id, content: 'garbage' }]);
  await settle(alice, bob);
  await sleep(200);
  assert.deepEqual(sentByBob, [], 'no reset, no receipt: nothing leaves bob');
  assert.deepEqual(await notices(bob, direct(alice)), []);
  assert.deepEqual(await texts(bob, direct(alice)), ['before']);
  assert.equal(deliveryState(await lastOwn(alice, conv)), 'sent');
  bob.api.submit = submit;
});

test('attachment files are kept per message, so one message cannot stand in for another', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const mallory = await client('Mallory');
  const conv = await alice.engine.startDirect(bob.username);
  const bytes = randomBytes(3000);
  await alice.engine.sendMessage(conv, { file: { bytes, name: 'photo.png', mime: 'image/png', width: 10, height: 10 } });
  await waitFor(async () => (await bob.engine.messages(direct(alice), 10)).some((m) => m.att));
  const genuine = (await bob.engine.messages(direct(alice), 10)).find((m) => m.att);

  // Mallory points a message of her own at the same stored file, with another
  // key and another type, before and after Bob has opened the real one.
  const lure = (id) => ({ t: 'msg', id, ts: Date.now(), att: { ...genuine.att, key: b64(randomBytes(32)), mime: 'text/html', name: 'photo.html' } });
  await forge(mallory, bob, lure(randomId()));
  const early = (await bob.engine.messages(direct(mallory), 10)).find((m) => m.att);
  await rejectsWithCode(bob.engine.attachment(early), 'attachment-corrupt');
  const got = await bob.engine.attachment(genuine);
  assert.deepEqual(Buffer.from(got.bytes), Buffer.from(bytes));
  assert.equal(got.mime, 'image/png');

  await forge(mallory, bob, lure(randomId()));
  const late = (await bob.engine.messages(direct(mallory), 10)).filter((m) => m.att)[1];
  await rejectsWithCode(bob.engine.attachment(late), 'attachment-corrupt');
  // Even reusing the genuine message's id does not reach its cached file.
  await forge(mallory, bob, lure(genuine.id));
  const same = (await bob.engine.messages(direct(mallory), 10)).filter((m) => m.att)[2];
  assert.equal(same.id, genuine.id);
  await rejectsWithCode(bob.engine.attachment(same), 'attachment-corrupt');
  assert.equal((await bob.engine.attachment(genuine)).mime, 'image/png');
  await settle(alice, bob, mallory);

  // Deleting a message, or a whole chat, removes the decrypted copies kept on the device.
  await alice.engine.sendMessage(conv, { file: { bytes: randomBytes(500), name: 'notes.txt', mime: 'text/plain' } });
  await waitFor(async () => (await bob.engine.messages(direct(alice), 10)).filter((m) => m.att).length === 2);
  const second = (await bob.engine.messages(direct(alice), 10)).filter((m) => m.att)[1];
  await bob.engine.attachment(second);
  const cached = (c) => c.db.keysWithPrefix('blobs', '');
  assert.equal((await cached(bob)).length, 2);
  assert.equal((await cached(alice)).length, 2, 'the sender keeps the files they sent');
  await bob.engine.deleteMessage(direct(alice), second.n, false);
  assert.equal((await cached(bob)).length, 1);
  const own = (await alice.engine.messages(conv, 10)).filter((m) => m.att)[1];
  await alice.engine.deleteMessage(conv, own.n, true);
  assert.equal((await cached(alice)).length, 1);
  await bob.engine.deleteConversation(direct(alice));
  await alice.engine.deleteConversation(conv);
  assert.deepEqual(await cached(bob), []);
  assert.deepEqual(await cached(alice), []);
});

// ------------------------------------------------------- backup and transfer

test('backup, restore on a new device, and the old device is locked out', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  await alice.engine.sendMessage(conv, { text: 'before backup' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await bob.engine.sendMessage(direct(alice), { text: 'reply before backup' });
  await waitFor(async () => (await texts(alice, conv)).length === 2);
  await settle(alice, bob);

  const backup = await alice.engine.exportBackup('correct horse battery', 2000);
  assert.ok(backup.length > 1000);
  assert.equal(Buffer.from(backup).includes(Buffer.from('before backup')), false, 'backup is encrypted');
  await rejectsWithCode(decryptBackup(backup, 'wrong passphrase'), 'bad-passphrase');
  await rejectsWithCode(decryptBackup(backup.subarray(0, 20), 'x'), 'bad-backup');
  const corrupted = backup.slice();
  corrupted[corrupted.length - 5] ^= 1;
  await rejectsWithCode(decryptBackup(corrupted, 'correct horse battery'), 'bad-passphrase');
  await rejectsWithCode(alice.engine.exportBackup('short', 2000), 'weak-passphrase');

  // Life goes on for the old device after the backup: its sessions move on.
  await bob.engine.sendMessage(direct(alice), { text: 'after backup, old device' });
  await waitFor(async () => (await texts(alice, conv)).length === 3);
  await settle(alice, bob);
  // Then it goes dark, and one more message is left waiting on the server.
  await alice.engine.stop();
  await bob.engine.sendMessage(direct(alice), { text: 'in flight' });
  await settle(bob);

  // Restore on a "new device".
  const newDb = await Db.open(`db-restore-${alice.username}`);
  const restored = await restoreBackup(newDb, new Api(server.url), backup, 'correct horse battery');
  assert.equal(restored.id, alice.id);
  assert.equal(restored.epoch, 2);
  const alice2 = await attach(server, newDb, 'Alice');
  clients.push(alice2);
  await settle(alice2, bob);
  // History up to the backup is there. The waiting message was encrypted for
  // a state only the old device had: it is flagged, once, not silently lost.
  assert.deepEqual(await texts(alice2, conv), ['before backup', 'reply before backup']);
  assert.deepEqual(await notices(alice2, conv), ['undecryptable']);

  // From here on both directions work, and nothing else is lost.
  await bob.engine.sendMessage(direct(alice), { text: 'to the new device' });
  await waitFor(async () => (await texts(alice2, conv)).includes('to the new device'), 'new device hears bob');
  await alice2.engine.sendMessage(conv, { text: 'from the new device' });
  await waitFor(async () => (await texts(bob, direct(alice))).includes('from the new device'), 'bob hears new device');
  await settle(alice2, bob);
  assert.deepEqual(await notices(alice2, conv), ['undecryptable']);
  assert.deepEqual(await notices(bob, direct(alice)), [], 'bob never saw a failure');
  assert.equal(deliveryState(await lastOwn(alice2, conv)), 'delivered');

  // The old device cannot come back.
  const stale = await attach(server, alice.db, 'Alice (old)', { start: false });
  await stale.engine.start();
  clients.push(stale);
  await waitFor(() => stale.engine.state === 'superseded', 'stale device refused');
  assert.equal(stale.engine.running, false);
});

test('a message sent right after restoring a backup is not lost', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const conv = await alice.engine.startDirect(bob.username);
  for (let i = 0; i < 3; i++) {
    await alice.engine.sendMessage(conv, { text: `a${i}` });
    await waitFor(async () => (await texts(bob, direct(alice))).includes(`a${i}`));
    await bob.engine.sendMessage(direct(alice), { text: `b${i}` });
    await waitFor(async () => (await texts(alice, conv)).includes(`b${i}`));
  }
  await settle(alice, bob);
  const backup = await alice.engine.exportBackup('correct horse battery', 2000);
  // More traffic after the backup, so the backed-up sessions are out of date.
  await bob.engine.sendMessage(direct(alice), { text: 'later' });
  await waitFor(async () => (await texts(alice, conv)).includes('later'));
  await alice.engine.sendMessage(conv, { text: 'later too' });
  await waitFor(async () => (await texts(bob, direct(alice))).includes('later too'));
  await settle(alice, bob);

  // Restore while the old device is still online: it is locked out at once.
  const newDb = await Db.open(`db-restore2-${alice.username}`);
  await restoreBackup(newDb, new Api(server.url), backup, 'correct horse battery');
  await waitFor(() => alice.engine.state === 'superseded', 'old device locks immediately');
  const alice2 = await attach(server, newDb, 'Alice', { start: false });
  clients.push(alice2);
  // The user types before anything else has had a chance to happen.
  await alice2.engine.start();
  await alice2.engine.sendMessage(conv, { text: 'first words from the new device' });
  await waitFor(async () => (await texts(bob, direct(alice))).includes('first words from the new device'), 'bob reads it');
  await bob.engine.sendMessage(direct(alice), { text: 'loud and clear' });
  await waitFor(async () => (await texts(alice2, conv)).includes('loud and clear'), 'and replies');
  await settle(alice2, bob);
  assert.deepEqual(await notices(bob, direct(alice)), []);
  assert.deepEqual(await notices(alice2, conv), []);
});

test('after a restore: fresh prekeys, groups catch up, and old sessions are never sent on', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const carol = await client('Carol');
  const dave = await client('Dave');
  for (const other of [alice, carol, dave]) await bob.engine.startDirect(other.username);
  const g = await bob.engine.createGroup('Before', [alice.id, carol.id]);
  await waitFor(async () => (await alice.engine.conversation(g)) && (await carol.engine.conversation(g)));
  await alice.engine.sendMessage(g, { text: 'hi' });
  await waitFor(async () => (await texts(bob, g)).includes('hi') && (await texts(carol, g)).includes('hi'));
  await settle(alice, bob, carol);
  const backup = await alice.engine.exportBackup('correct horse battery', 2000);

  // After the backup the group changes, and the old device publishes new prekeys.
  await bob.engine.renameGroup(g, 'After');
  await bob.engine.addGroupMembers(g, [dave.id]);
  await waitFor(async () => (await alice.engine.conversation(g)).group.v === 3);
  await alice.engine.maintainPrekeys(0);
  await settle(alice, bob, carol, dave);
  await alice.engine.stop();

  const newDb = await Db.open(`db-restore3-${alice.username}`);
  await restoreBackup(newDb, new Api(server.url), backup, 'correct horse battery');
  for (const peer of [bob, carol]) {
    const rec = await newDb.get('sessions', peer.id);
    assert.ok(rec.list.length > 0 && rec.list.every((s) => s.stale), 'restored sessions are marked as out of date');
  }
  assert.equal((await newDb.get('conversations', g)).group.name, 'Before');

  // The server now hands out only prekeys whose private halves the restored device holds.
  const seenOpks = new Set();
  for (let i = 0; i < 3; i++) {
    const bundle = await dave.api.bundle(alice.id);
    assert.equal((await newDb.get('signedPrekeys', bundle.spk.id))?.pub, bundle.spk.pub);
    assert.equal((await newDb.get('oneTimePrekeys', bundle.opk.id))?.pub, bundle.opk.pub);
    seenOpks.add(bundle.opk.id);
  }
  assert.equal(seenOpks.size, 3);

  // The restored device asks the group's members for the current state and checks what it gets.
  const alice2 = await attach(server, newDb, 'Alice');
  clients.push(alice2);
  await waitFor(async () => (await alice2.engine.conversation(g)).group.v === 3, 'the group catches up');
  const group = (await alice2.engine.conversation(g)).group;
  assert.equal(group.name, 'After');
  assert.deepEqual(group.members, [bob.id, alice.id, carol.id, dave.id]);
  await settle(alice2, bob, carol, dave);

  await alice2.engine.sendMessage(g, { text: 'back again' });
  for (const c of [bob, carol, dave]) {
    await waitFor(async () => (await texts(c, g)).includes('back again'), `${c.label} hears the restored device`);
  }
  await carol.engine.sendMessage(g, { text: 'welcome back' });
  await waitFor(async () => (await texts(alice2, g)).includes('welcome back'));
  await settle(alice2, bob, carol, dave);
  // Nobody ever received something they could not read.
  for (const c of [bob, carol, dave]) assert.deepEqual(await notices(c, direct(alice)), [], c.label);
  for (const c of [bob, carol, dave]) assert.deepEqual(await notices(alice2, direct(c)), [], c.label);
  for (const peer of [bob, carol]) {
    const rec = await alice2.db.get('sessions', peer.id);
    assert.ok(!rec.list[0].stale, 'sending uses a session made after the restore');
  }
  assert.equal(deliveryState(await lastOwn(alice2, g)), 'delivered');
});

test('account deletion: groups are left, the server forgets, the name stays reserved', async () => {
  const alice = await client('Alice');
  const bob = await client('Bob');
  const carol = await client('Carol');
  await alice.engine.startDirect(bob.username);
  await alice.engine.startDirect(carol.username);
  const g = await alice.engine.createGroup('Temporary', [bob.id, carol.id]);
  await waitFor(async () => (await bob.engine.conversation(g)) && (await carol.engine.conversation(g)));
  await alice.engine.sendMessage(direct(bob), { text: 'goodbye' });
  await waitFor(async () => (await texts(bob, direct(alice))).length === 1);
  await settle(alice, bob, carol);

  const name = alice.username;
  await alice.engine.deleteAccount();
  await waitFor(async () => (await bob.engine.conversation(g)).group.admin === bob.id, 'group handed over');
  assert.deepEqual((await bob.engine.conversation(g)).group.members, [bob.id, carol.id]);

  // Messages to the deleted account fail visibly.
  await bob.engine.sendMessage(direct(alice), { text: 'anyone?' });
  await waitFor(async () => (await lastOwn(bob, direct(alice))).status === 'failed', 'send fails');
  assert.equal((await lastOwn(bob, direct(alice))).error, 'gone');
  assert.equal(bob.engine.contacts.get(alice.id).gone, true);
  await rejectsWithCode(bob.engine.startDirect(name), 'not-found');

  // Nobody can take the username.
  const db = await Db.open(`db-squat-${name}`);
  const { prepareRegistration, finishRegistration } = await import('../web/js/account.js');
  await prepareRegistration(db, { username: name, displayName: 'Squatter' });
  await rejectsWithCode(finishRegistration(db, new Api(server.url)), 'username-taken');
  await settle(bob, carol);
});

// ------------------------------------------------------------------- prekeys

test('one-time prekeys are consumed, replenished, and sessions work without them', async () => {
  const bob = await client('Bob');
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(path.join(server.dataDir, 'sotto.db'), { readOnly: true });
  const count = () => sql.prepare('SELECT COUNT(*) AS n FROM one_time_prekeys WHERE user_id = ?').get(bob.id).n;
  assert.equal(count(), 60);

  // 55 strangers each start a chat: the stock drops, Bob tops it up while online.
  const strangers = [];
  for (let i = 0; i < 4; i++) strangers.push(await client(`S${i}`));
  const api = strangers[0].api;
  for (let i = 0; i < 52; i++) await api.bundle(bob.id);
  await waitFor(() => count() >= 60, 'replenished');
  const localKeys = await bob.db.count('oneTimePrekeys');
  assert.ok(localKeys >= 120, 'private halves are kept locally until used');

  // Drain everything while Bob is offline: bundles then come without a one-time key.
  await bob.engine.stop();
  while (count() > 0) await api.bundle(bob.id);
  const bare = await api.bundle(bob.id);
  assert.equal(bare.opk, null);
  for (const s of strangers) {
    await s.engine.startDirect(bob.username);
    await s.engine.sendMessage(direct(bob), { text: `hello from ${s.label}` });
  }
  await settle(...strangers);
  const bob2 = await attach(server, bob.db, 'Bob');
  clients.push(bob2);
  for (const s of strangers) {
    await waitFor(async () => (await texts(bob2, direct(s))).length === 1, `message from ${s.label}`);
    assert.deepEqual(await notices(bob2, direct(s)), []);
  }
  await waitFor(() => count() >= 60, 'replenished on reconnect');
  await settle(bob2, ...strangers);
  sql.close();
});
