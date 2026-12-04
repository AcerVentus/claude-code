// End-to-end tests of the messaging engine: real clients, real server, real
// cryptography, no browser.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { randomBytes, utf8 } from '../web/common/bytes.js';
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
  const file = await back.engine.attachment(withFile.att);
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
  const { randomId } = await import('../web/common/bytes.js');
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
  const got = await bob.engine.attachment(msg.att);
  assert.deepEqual(Buffer.from(got.bytes), Buffer.from(bytes));
  // Second read comes from the local cache even if the server copy is gone.
  fs.rmSync(path.join(server.dataDir, 'blobs', msg.att.blob));
  const again = await bob.engine.attachment(msg.att);
  assert.deepEqual(Buffer.from(again.bytes), Buffer.from(bytes));
  // The sender keeps their own copy too.
  const own = (await alice.engine.messages(conv, 10)).find((m) => m.att);
  assert.equal(own.att.local, undefined);
  assert.deepEqual(Buffer.from((await alice.engine.attachment(own.att)).bytes), Buffer.from(bytes));

  // A blob the server tampered with is rejected.
  await alice.engine.sendMessage(conv, { file: { bytes: randomBytes(5000), name: 'b.bin', mime: 'application/octet-stream' } });
  await waitFor(async () => (await bob.engine.messages(direct(alice), 10)).filter((m) => m.att).length === 2);
  const second = (await bob.engine.messages(direct(alice), 10)).filter((m) => m.att)[1];
  const file = path.join(server.dataDir, 'blobs', second.att.blob);
  const stored = fs.readFileSync(file);
  stored[100] ^= 1;
  fs.writeFileSync(file, stored);
  await rejectsWithCode(bob.engine.attachment(second.att), 'attachment-corrupt');
  fs.rmSync(file);
  await rejectsWithCode(bob.engine.attachment(second.att), 'attachment-expired');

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
  const groupId = (await alice.engine.conversation(g)).group.id;

  const forge = async (from, to, payload) => {
    await from.engine.ensureContact(to.id);
    await from.engine.mutex.run(() => from.db.put('tasks', { type: 'control', items: [{ to: to.id, payload }] }));
    from.engine.kickTasks();
    await settle(from, to);
  };
  // A member who is not admin tries to take over and to remove someone.
  await forge(bob, carol, { t: 'group', g: groupId, v: 99, name: 'Owned', members: [bob.id, carol.id], admin: bob.id });
  // An outsider tries the same, and tries to post into the group.
  await forge(mallory, carol, { t: 'group', g: groupId, v: 100, name: 'Owned', members: [mallory.id, carol.id], admin: mallory.id });
  const { randomId } = await import('../web/common/bytes.js');
  await forge(mallory, carol, { t: 'msg', id: randomId(), ts: Date.now(), g: groupId, text: 'spam' });
  // An outsider claims a member left.
  await forge(mallory, carol, { t: 'leave', g: groupId });
  // An outsider tries to delete someone else's message and fake a receipt.
  await alice.engine.sendMessage(g, { text: 'keep me' });
  await waitFor(async () => (await texts(carol, g)).includes('keep me'));
  const kept = (await alice.engine.messages(g, 10)).find((m) => m.text === 'keep me');
  await forge(mallory, carol, { t: 'delete', id: kept.id, g: groupId });
  await forge(bob, carol, { t: 'delete', id: kept.id, g: groupId });
  await forge(mallory, alice, { t: 'receipt', k: 'read', ids: [kept.id], g: groupId });

  const seen = await carol.engine.conversation(g);
  assert.equal(seen.group.name, 'Trusted');
  assert.equal(seen.group.admin, alice.id);
  assert.deepEqual(seen.group.members, [alice.id, bob.id, carol.id]);
  assert.deepEqual(await texts(carol, g), ['keep me']);
  const mine = (await alice.engine.messages(g, 10)).find((m) => m.text === 'keep me');
  assert.equal(mine.recipients[mallory.id], undefined);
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
