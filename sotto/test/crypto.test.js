import test from 'node:test';
import assert from 'node:assert/strict';

import { b64, b64url, compare, equal, fromUtf8, pad, randomBytes, randomId, unb64, unpad, utf8 } from '../web/common/bytes.js';
import * as P from '../web/common/primitives.js';
import { cleanDisplayName, cleanName, fingerprint, ID_RE, safetyNumber, signedPrekeySigData } from '../web/common/identity.js';
import { GROUP_NONCE_BYTES, groupId, signHandover, signSnapshot, verifySnapshot } from '../web/common/group.js';
import { validatePayload } from '../web/common/payload.js';
import { acceptSession, decrypt, encrypt, initiateSession, MAX_SKIP, parseMessage, SessionError } from '../web/common/session.js';

// ------------------------------------------------------------------- helpers

async function makeParty() {
  const ik = await P.generateDH();
  const sk = await P.generateSigning();
  const spkPair = await P.generateDH();
  const spk = { id: 7, ...spkPair, sig: await P.sign(sk.priv, signedPrekeySigData(7, spkPair.pub)) };
  const opk = { id: 42, ...(await P.generateDH()) };
  return { ik, sk, spk, opk, pub: { ik: ik.pub, sk: sk.pub } };
}

/** Runs the handshake and returns [aliceState, bobState] after Alice's first message. */
async function establish({ withOpk = true } = {}) {
  const alice = await makeParty();
  const bob = await makeParty();
  const bundle = {
    spk: { id: bob.spk.id, pub: bob.spk.pub, sig: bob.spk.sig },
    opk: withOpk ? { id: bob.opk.id, pub: bob.opk.pub } : null,
  };
  let a = await initiateSession({ self: alice, peer: bob.pub, bundle });
  const first = await encrypt(a, utf8('hello bob'));
  a = first.state;
  const msg = parseMessage(first.message);
  assert.ok(msg.pk, 'first message carries prekey info');
  assert.equal(msg.pk.spk, 7);
  assert.equal(msg.pk.opk, withOpk ? 42 : null);
  let b = await acceptSession({
    self: bob,
    peer: alice.pub,
    sid: msg.sid,
    ek: msg.pk.ek,
    spk: bob.spk,
    opk: withOpk ? bob.opk : null,
  });
  const got = await decrypt(b, msg);
  b = got.state;
  assert.equal(fromUtf8(got.plaintext), 'hello bob');
  return { a, b, alice, bob, firstMessage: first.message };
}

async function send(from, text) {
  const { state, message } = await encrypt(from, utf8(text));
  return { state, message, parsed: parseMessage(message) };
}

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (e) => e instanceof SessionError && e.code === code, `expected SessionError ${code}`);
}

// --------------------------------------------------------------------- bytes

test('base64 round-trips and rejects non-canonical input', () => {
  for (const n of [0, 1, 2, 3, 4, 31, 32, 33, 1000, 70000]) {
    const bytes = randomBytes(Math.min(n, 65536));
    assert.ok(equal(unb64(b64(bytes)), bytes));
  }
  for (const bad of ['a', 'ab', 'abc', 'a===', 'ab=c', 'ab==x', 'ab cd', 'ab-_', 42, null, undefined, {}]) {
    assert.throws(() => unb64(bad), /invalid base64/);
  }
  assert.match(b64url(new Uint8Array([251, 255, 254])), /^[A-Za-z0-9_-]+$/);
});

test('random ids are 22 url-safe characters and unique', () => {
  const seen = new Set();
  for (let i = 0; i < 1000; i++) {
    const id = randomId();
    assert.match(id, ID_RE);
    seen.add(id);
  }
  assert.equal(seen.size, 1000);
});

test('padding round-trips at every length and hides exact size', () => {
  for (let n = 0; n <= 400; n++) {
    const data = randomBytes(n);
    const padded = pad(data);
    assert.equal(padded.length % 128, 0);
    assert.ok(padded.length > n);
    assert.ok(equal(unpad(padded), data), `length ${n}`);
  }
  // Data that itself ends in zero bytes or 0x80 must survive.
  for (const tail of [[0], [0, 0, 0], [0x80], [0x80, 0, 0], [1, 0x80, 0]]) {
    const data = new Uint8Array([9, ...tail]);
    assert.ok(equal(unpad(pad(data)), data));
  }
  assert.throws(() => unpad(new Uint8Array(0)));
  assert.throws(() => unpad(new Uint8Array(128)));
  assert.throws(() => unpad(new Uint8Array(127).fill(1)));
  assert.throws(() => unpad(new Uint8Array(128).fill(1)));
});

test('compare orders bytes lexicographically', () => {
  assert.equal(compare(new Uint8Array([1, 2]), new Uint8Array([1, 2])), 0);
  assert.equal(compare(new Uint8Array([1, 2]), new Uint8Array([1, 3])), -1);
  assert.equal(compare(new Uint8Array([2]), new Uint8Array([1, 3])), 1);
  assert.equal(compare(new Uint8Array([1]), new Uint8Array([1, 0])), -1);
});

// ---------------------------------------------------------------- primitives

test('ECDH agrees and rejects invalid points', async () => {
  const a = await P.generateDH();
  const b = await P.generateDH();
  assert.equal(a.pub.length, 65);
  const s1 = await P.dh(a.priv, b.pub);
  const s2 = await P.dh(b.priv, a.pub);
  assert.equal(s1.length, 32);
  assert.ok(equal(s1, s2));
  const offCurve = b.pub.slice();
  offCurve[40] ^= 1;
  await assert.rejects(P.dh(a.priv, offCurve));
  await assert.rejects(P.dh(a.priv, b.pub.subarray(0, 64)));
  assert.equal(await P.isValidPublicKey(b.pub), true);
  assert.equal(await P.isValidPublicKey(offCurve), false);
  assert.equal(await P.isValidPublicKey(new Uint8Array(65)), false);
  assert.equal(await P.isValidPublicKey('nope'), false);
});

test('signatures verify only for the right key and data', async () => {
  const k = await P.generateSigning();
  const other = await P.generateSigning();
  const data = utf8('sign me');
  const sig = await P.sign(k.priv, data);
  assert.equal(sig.length, 64);
  assert.equal(await P.verify(k.pub, sig, data), true);
  assert.equal(await P.verify(other.pub, sig, data), false);
  assert.equal(await P.verify(k.pub, sig, utf8('sign me!')), false);
  const flipped = sig.slice();
  flipped[10] ^= 1;
  assert.equal(await P.verify(k.pub, flipped, data), false);
  assert.equal(await P.verify(k.pub, sig.subarray(0, 63), data), false);
  assert.equal(await P.verify(new Uint8Array(65), sig, data), false);
});

test('HKDF matches RFC 5869 test case 1', async () => {
  const hex = (s) => Uint8Array.from(s.match(/../g).map((h) => parseInt(h, 16)));
  const out = await P.hkdf(
    hex('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b'),
    hex('000102030405060708090a0b0c'),
    hex('f0f1f2f3f4f5f6f7f8f9'),
    42,
  );
  assert.ok(
    equal(out, hex('3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865')),
  );
});

test('HMAC matches RFC 4231 test case 2', async () => {
  const out = await P.hmac(utf8('Jefe'), utf8('what do ya want for nothing?'));
  assert.equal(
    Buffer.from(out).toString('hex'),
    '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
  );
});

test('seal/open authenticate ciphertext, key and associated data', async () => {
  const key = randomBytes(32);
  const aad = utf8('context');
  const sealed = await P.seal(key, utf8('secret'), aad);
  assert.equal(fromUtf8(await P.open(key, sealed, aad)), 'secret');
  // Fresh nonce every time.
  const again = await P.seal(key, utf8('secret'), aad);
  assert.ok(!equal(sealed, again));
  for (let i = 0; i < sealed.length; i += 5) {
    const bad = sealed.slice();
    bad[i] ^= 1;
    await assert.rejects(P.open(key, bad, aad));
  }
  await assert.rejects(P.open(randomBytes(32), sealed, aad));
  await assert.rejects(P.open(key, sealed, utf8('other')));
  await assert.rejects(P.open(key, sealed.subarray(0, 20), aad));
  await assert.rejects(P.seal(randomBytes(16), utf8('x')));
  // Empty plaintext is fine.
  assert.equal((await P.open(key, await P.seal(key, new Uint8Array(0)))).length, 0);
});

test('pbkdf2 is deterministic per salt and passphrase', async () => {
  const salt = randomBytes(16);
  const a = await P.pbkdf2('correct horse', salt, 1000);
  assert.equal(a.length, 32);
  assert.ok(equal(a, await P.pbkdf2('correct horse', salt, 1000)));
  assert.ok(!equal(a, await P.pbkdf2('correct horsf', salt, 1000)));
  assert.ok(!equal(a, await P.pbkdf2('correct horse', randomBytes(16), 1000)));
  assert.ok(!equal(a, await P.pbkdf2('correct horse', salt, 1001)));
});

// ------------------------------------------------------------------ identity

test('fingerprints and safety numbers', async () => {
  const a = await makeParty();
  const b = await makeParty();
  const fa = await fingerprint(a.ik.pub, a.sk.pub);
  const fb = await fingerprint(b.ik.pub, b.sk.pub);
  assert.equal(fa.length, 32);
  assert.ok(!equal(fa, fb));
  assert.ok(!equal(fa, await fingerprint(a.sk.pub, a.ik.pub)), 'key roles are not interchangeable');
  const sn = await safetyNumber(fa, fb);
  assert.match(sn, /^(\d{5} ){11}\d{5}$/);
  assert.equal(sn, await safetyNumber(fb, fa), 'symmetric');
  const c = await makeParty();
  assert.notEqual(sn, await safetyNumber(fa, await fingerprint(c.ik.pub, c.sk.pub)));
});

test('base64 has exactly one accepted spelling per value', () => {
  for (const n of [0, 1, 2, 3, 4, 16, 31, 32, 33, 65]) {
    const bytes = randomBytes(n);
    assert.deepEqual(unb64(b64(bytes)), bytes);
  }
  // Same bytes, different text: unused bits set in the last character.
  assert.deepEqual(unb64('AA=='), new Uint8Array([0]));
  for (const loose of ['AB==', 'AP==', 'AAB=', 'AAF=', 'AA', 'AA=', 'A', 'AA==\n', ' AA==', 'AA==AA==', 'A-_=', '!!!!']) {
    assert.throws(() => unb64(loose), `rejects ${JSON.stringify(loose)}`);
  }
  assert.throws(() => unb64(12));
});

test('cleanName normalises whitespace and strips spoofing characters', () => {
  assert.equal(cleanName('  Ada   Lovelace ', 40), 'Ada Lovelace');
  assert.equal(cleanName('a\u202eb', 40), 'ab', 'bidi overrides are removed');
  assert.equal(cleanName('Al\u200bice', 40), 'Alice', 'zero-width characters are removed');
  assert.equal(cleanName('line\nbreak', 40), 'line break');
  for (const blank of ['   ', '\u0000', '\u200b', '\u200d', '\u3164', '\u2800', '\ufeff\u2060']) {
    assert.equal(cleanName(blank, 40), null, `nothing visible in ${JSON.stringify(blank)}`);
  }
  assert.equal(cleanName('x'.repeat(41), 40), null);
  assert.equal(cleanName('\u{1F600}'.repeat(40), 40), '\u{1F600}'.repeat(40));
  const family = '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}';
  assert.equal(cleanName(`${family} home`, 40), `${family} home`, 'joined emoji stay joined');
  assert.equal(cleanName('\u{1F44B}\u{1F3FD}\u200d\u{1F600}', 40), '\u{1F44B}\u{1F3FD}\u200d\u{1F600}');
  assert.equal(cleanName('Al\u200dice', 40), 'Alice', 'a joiner between letters is invisible, so it goes');
  assert.equal(cleanName('\u200dAda\u200d \u200d', 40), 'Ada');
  assert.equal(cleanName('Al\u034fi\ufe00ce\u180e', 40), 'Alice', 'other invisible marks go too');
  assert.equal(cleanName('\u2764\ufe0f Ada', 40), '\u2764\ufe0f Ada', 'the emoji-style selector is kept');
  assert.equal(cleanName('e\u0301', 40), '\u00e9', 'normalised to one form');
  assert.equal(cleanName(12, 40), null);
});

test('display names cannot pass for the app\'s own word for the user', () => {
  assert.equal(cleanDisplayName('Ada'), 'Ada');
  assert.equal(cleanDisplayName('You'), null);
  assert.equal(cleanDisplayName(' y\u200bOU '), null);
  assert.equal(cleanDisplayName('You two'), 'You two');
});

test('group snapshots prove their own history', async () => {
  const people = [];
  for (let i = 0; i < 4; i++) people.push({ id: randomId(), sk: await P.generateSigning() });
  const [alice, bob, carol, mallory] = people;
  const pub = (p) => b64(p.sk.pub);
  const nonce = randomBytes(GROUP_NONCE_BYTES);
  const g = await groupId(alice.id, alice.sk.pub, nonce);
  assert.match(g, /^[A-Za-z0-9_-]{22}$/);
  const base = { g, name: 'Club', nonce: b64(nonce), creator: { id: alice.id, sk: pub(alice) } };
  const check = async (p) => verifySnapshot(validatePayload(JSON.parse(JSON.stringify(p))));

  const v1 = await signSnapshot(alice.sk.priv, { ...base, v: 1, members: [alice.id, bob.id], admin: alice.id, chain: [] });
  assert.deepEqual(await check(v1), { adminSk: pub(alice), signer: alice.id, signerSk: pub(alice) });

  // Any change to what was signed is noticed.
  for (const change of [{ v: 2 }, { name: 'Other' }, { members: [alice.id, bob.id, mallory.id] }, { members: [bob.id, alice.id] }]) {
    await assert.rejects(check({ ...v1, ...change }), /signature/);
  }
  // Someone else cannot issue a snapshot for this group, as admin or by naming themselves creator.
  const forged = await signSnapshot(mallory.sk.priv, { ...base, v: 9, members: [alice.id, mallory.id], admin: mallory.id, chain: [] });
  await assert.rejects(check(forged), /chain/);
  const stolen = await signSnapshot(mallory.sk.priv, { ...base, creator: { id: mallory.id, sk: pub(mallory) }, v: 9, members: [mallory.id], admin: mallory.id, chain: [] });
  await assert.rejects(check(stolen), /creator/);
  const posing = await signSnapshot(mallory.sk.priv, { ...base, creator: { id: alice.id, sk: pub(mallory) }, v: 9, members: [alice.id], admin: alice.id, chain: [] });
  await assert.rejects(check(posing), /creator/, 'the creator\'s key is part of the group id');

  // Alice hands over to Bob at version 2; that snapshot is her last word.
  const link = await signHandover(alice.sk.priv, g, 0, { to: bob.id, sk: pub(bob), v: 2 });
  const v2 = await signSnapshot(alice.sk.priv, { ...base, v: 2, members: [bob.id, carol.id], admin: bob.id, chain: [link] });
  assert.deepEqual(await check(v2), { adminSk: pub(bob), signer: alice.id, signerSk: pub(alice) }, 'the handover is signed by the outgoing admin');
  const late = await signSnapshot(alice.sk.priv, { ...base, v: 3, members: [alice.id, bob.id], admin: bob.id, chain: [link] });
  await assert.rejects(check(late), /signature/, 'the old admin cannot sign anything after the handover');
  const v3 = await signSnapshot(bob.sk.priv, { ...base, v: 3, members: [bob.id, carol.id, mallory.id], admin: bob.id, chain: [link] });
  assert.deepEqual(await check(v3), { adminSk: pub(bob), signer: bob.id, signerSk: pub(bob) });

  // A handover nobody signed, or one moved to another position or group, is refused.
  const fake = await signHandover(mallory.sk.priv, g, 0, { to: mallory.id, sk: pub(mallory), v: 2 });
  await assert.rejects(check(await signSnapshot(mallory.sk.priv, { ...base, v: 3, members: [mallory.id], admin: mallory.id, chain: [fake] })), /handover/);
  const elsewhere = await signHandover(alice.sk.priv, await groupId(alice.id, alice.sk.pub, randomBytes(GROUP_NONCE_BYTES)), 0, { to: bob.id, sk: pub(bob), v: 2 });
  await assert.rejects(check(await signSnapshot(bob.sk.priv, { ...base, v: 3, members: [bob.id], admin: bob.id, chain: [elsewhere] })), /handover/);
  // Versions in the chain only go up, and never beyond the snapshot's own.
  const future = await signHandover(alice.sk.priv, g, 0, { to: bob.id, sk: pub(bob), v: 7 });
  await assert.rejects(check(await signSnapshot(bob.sk.priv, { ...base, v: 3, members: [bob.id], admin: bob.id, chain: [future] })), /order/);

  // Malformed proofs never get as far as verification.
  for (const broken of [{ nonce: 'AAAA' }, { creator: null }, { creator: { id: alice.id, sk: 'x' } }, { chain: 'no' }, { chain: [{ to: bob.id }] }, { sig: '' }, { chain: Array(17).fill(link) }]) {
    assert.throws(() => validatePayload({ ...v1, ...broken }), /invalid payload/);
  }
});

// ------------------------------------------------------------------ sessions

test('handshake with and without a one-time prekey', async () => {
  for (const withOpk of [true, false]) {
    const { a, b } = await establish({ withOpk });
    assert.equal(a.sid, b.sid);
    const r = await send(b, 'hi alice');
    const got = await decrypt(a, r.parsed);
    assert.equal(fromUtf8(got.plaintext), 'hi alice');
  }
});

test('a long alternating conversation ratchets on every turn', async () => {
  let { a, b } = await establish();
  const ratchetKeys = new Set();
  for (let i = 0; i < 25; i++) {
    const m1 = await send(a, `a→b ${i}`);
    a = m1.state;
    ratchetKeys.add(m1.parsed.dh);
    const g1 = await decrypt(b, m1.parsed);
    b = g1.state;
    assert.equal(fromUtf8(g1.plaintext), `a→b ${i}`);

    const m2 = await send(b, `b→a ${i}`);
    b = m2.state;
    ratchetKeys.add(m2.parsed.dh);
    const g2 = await decrypt(a, m2.parsed);
    a = g2.state;
    assert.equal(fromUtf8(g2.plaintext), `b→a ${i}`);
  }
  assert.equal(ratchetKeys.size, 50, 'a new ratchet key on every change of direction');
  assert.equal(a.skipped.length, 0);
  assert.equal(b.skipped.length, 0);
});

test('prekey info is attached until the first reply arrives, then dropped', async () => {
  let { a, b } = await establish();
  const m2 = await send(a, 'second');
  a = m2.state;
  assert.ok(m2.parsed.pk, 'still attached before any reply');
  b = (await decrypt(b, m2.parsed)).state;
  const reply = await send(b, 'reply');
  b = reply.state;
  assert.equal(reply.parsed.pk, null, 'responder never attaches prekey info');
  a = (await decrypt(a, reply.parsed)).state;
  const m3 = await send(a, 'third');
  assert.equal(m3.parsed.pk, null);
  assert.equal(fromUtf8((await decrypt(b, m3.parsed)).plaintext), 'third');
});

test('messages can arrive out of order within and across ratchet steps', async () => {
  let { a, b } = await establish();
  const batch1 = [];
  for (let i = 0; i < 5; i++) {
    const m = await send(a, `one-${i}`);
    a = m.state;
    batch1.push(m.parsed);
  }
  // Deliver 4, 2 now; keep 0, 1, 3 for later.
  for (const i of [4, 2]) {
    const g = await decrypt(b, batch1[i]);
    b = g.state;
    assert.equal(fromUtf8(g.plaintext), `one-${i}`);
  }
  assert.equal(b.skipped.length, 3);
  // Bob replies, Alice ratchets and sends a second batch.
  const reply = await send(b, 'reply');
  b = reply.state;
  a = (await decrypt(a, reply.parsed)).state;
  const batch2 = [];
  for (let i = 0; i < 3; i++) {
    const m = await send(a, `two-${i}`);
    a = m.state;
    batch2.push(m.parsed);
  }
  // Second batch arrives last-first, then the stragglers from the first.
  for (const i of [2, 0, 1]) {
    const g = await decrypt(b, batch2[i]);
    b = g.state;
    assert.equal(fromUtf8(g.plaintext), `two-${i}`);
  }
  for (const i of [0, 3, 1]) {
    const g = await decrypt(b, batch1[i]);
    b = g.state;
    assert.equal(fromUtf8(g.plaintext), `one-${i}`);
  }
  assert.equal(b.skipped.length, 0, 'every skipped key was used exactly once');
});

test('a message cannot be decrypted twice', async () => {
  let { a, b } = await establish();
  const m1 = await send(a, 'once');
  a = m1.state;
  const m2 = await send(a, 'twice');
  b = (await decrypt(b, m2.parsed)).state; // m1 is now a skipped key
  b = (await decrypt(b, m1.parsed)).state;
  await rejectsWith(decrypt(b, m1.parsed), 'duplicate');
  await rejectsWith(decrypt(b, m2.parsed), 'duplicate');
});

test('the first message cannot be replayed into an established session', async () => {
  const { b, firstMessage } = await establish();
  await rejectsWith(decrypt(b, parseMessage(firstMessage)), 'duplicate');
});

test('tampering with any part of a message is detected and leaves state unchanged', async () => {
  let { a, b } = await establish();
  const m = await send(a, 'integrity');
  const wire = JSON.parse(m.message);
  const snapshot = JSON.stringify(b);

  const flip = (s, at) => {
    const bytes = unb64(s);
    bytes[at] ^= 1;
    return b64(bytes);
  };
  // Ciphertext, nonce, counters, ratchet key.
  const variants = [
    { ...wire, c: flip(wire.c, 0) },
    { ...wire, c: flip(wire.c, 20) },
    { ...wire, c: flip(wire.c, unb64(wire.c).length - 1) },
    { ...wire, h: flip(wire.h, 89) }, // n
    { ...wire, h: flip(wire.h, 85) }, // pn
    { ...wire, h: flip(wire.h, 50) }, // ratchet key
  ];
  for (const v of variants) {
    await assert.rejects(decrypt(b, parseMessage(JSON.stringify(v))), SessionError);
    assert.equal(JSON.stringify(b), snapshot);
  }
  // A different session id is refused outright.
  await rejectsWith(decrypt(b, parseMessage(JSON.stringify({ ...wire, h: flip(wire.h, 3) }))), 'wrong-session');
  // The untampered message still works afterwards.
  assert.equal(fromUtf8((await decrypt(b, m.parsed)).plaintext), 'integrity');
});

test('encrypt and decrypt do not mutate the state they are given', async () => {
  const { a, b } = await establish();
  const beforeA = JSON.stringify(a);
  const beforeB = JSON.stringify(b);
  const m = await send(a, 'pure');
  assert.equal(JSON.stringify(a), beforeA);
  await decrypt(b, m.parsed);
  assert.equal(JSON.stringify(b), beforeB);
});

test('state survives JSON serialisation', async () => {
  let { a, b } = await establish();
  for (let i = 0; i < 3; i++) {
    a = JSON.parse(JSON.stringify(a));
    b = JSON.parse(JSON.stringify(b));
    const m = await send(a, `persist ${i}`);
    a = m.state;
    const g = await decrypt(b, m.parsed);
    b = g.state;
    assert.equal(fromUtf8(g.plaintext), `persist ${i}`);
    const r = await send(b, `back ${i}`);
    b = r.state;
    a = (await decrypt(a, r.parsed)).state;
  }
});

test('skipping is bounded', async () => {
  let { a, b } = await establish();
  let last;
  for (let i = 0; i < MAX_SKIP + 2; i++) {
    last = await send(a, 'x');
    a = last.state;
  }
  // The receiver is at n=1 and this message is n=MAX_SKIP+2: one too many.
  await rejectsWith(decrypt(b, last.parsed), 'too-many-skipped');
  // Exactly MAX_SKIP skipped keys is accepted.
  let { a: a2, b: b2 } = await establish();
  for (let i = 0; i < MAX_SKIP + 1; i++) {
    last = await send(a2, 'y');
    a2 = last.state;
  }
  const got = await decrypt(b2, last.parsed);
  assert.equal(got.state.skipped.length, MAX_SKIP);
});

test('a session is bound to both identities', async () => {
  const alice = await makeParty();
  const bob = await makeParty();
  const mallory = await makeParty();
  const bundle = { spk: bob.spk, opk: { id: bob.opk.id, pub: bob.opk.pub } };
  const a = await initiateSession({ self: alice, peer: bob.pub, bundle });
  const first = await encrypt(a, utf8('for bob from alice'));
  const msg = parseMessage(first.message);
  // Bob is told the message came from Mallory: the handshake does not complete.
  const wrong = await acceptSession({ self: bob, peer: mallory.pub, sid: msg.sid, ek: msg.pk.ek, spk: bob.spk, opk: bob.opk });
  await rejectsWith(decrypt(wrong, msg), 'auth');
  // Same key-agreement key but a different signing key: still refused.
  const mixed = await acceptSession({
    self: bob,
    peer: { ik: alice.ik.pub, sk: mallory.sk.pub },
    sid: msg.sid,
    ek: msg.pk.ek,
    spk: bob.spk,
    opk: bob.opk,
  });
  await rejectsWith(decrypt(mixed, msg), 'auth');
  // Leaving out the one-time prekey that was used also fails.
  const noOpk = await acceptSession({ self: bob, peer: alice.pub, sid: msg.sid, ek: msg.pk.ek, spk: bob.spk, opk: null });
  await rejectsWith(decrypt(noOpk, msg), 'auth');
  // The right inputs work.
  const right = await acceptSession({ self: bob, peer: alice.pub, sid: msg.sid, ek: msg.pk.ek, spk: bob.spk, opk: bob.opk });
  assert.equal(fromUtf8((await decrypt(right, msg)).plaintext), 'for bob from alice');
});

test('a bundle whose signed prekey is not signed by the pinned identity is refused', async () => {
  const alice = await makeParty();
  const bob = await makeParty();
  const mallory = await makeParty();
  // Server substitutes Mallory's prekey (signed by Mallory) into Bob's bundle.
  await rejectsWith(initiateSession({ self: alice, peer: bob.pub, bundle: { spk: mallory.spk, opk: null } }), 'bad-bundle');
  // Signature over a different key id.
  await rejectsWith(
    initiateSession({ self: alice, peer: bob.pub, bundle: { spk: { ...bob.spk, id: 8 }, opk: null } }),
    'bad-bundle',
  );
  // Invalid one-time prekey point.
  await rejectsWith(
    initiateSession({ self: alice, peer: bob.pub, bundle: { spk: bob.spk, opk: { id: 1, pub: new Uint8Array(65) } } }),
    'bad-bundle',
  );
});

test('a responder cannot send before receiving, and an initiator rejects echoes', async () => {
  const alice = await makeParty();
  const bob = await makeParty();
  const a = await initiateSession({ self: alice, peer: bob.pub, bundle: { spk: bob.spk, opk: null } });
  const first = await encrypt(a, utf8('x'));
  const msg = parseMessage(first.message);
  const b = await acceptSession({ self: bob, peer: alice.pub, sid: msg.sid, ek: msg.pk.ek, spk: bob.spk, opk: null });
  await rejectsWith(encrypt(b, utf8('too early')), 'not-ready');
  // Alice's own message reflected back at her does not decrypt.
  await assert.rejects(decrypt(first.state, msg), SessionError);
});

test('parseMessage rejects malformed input', () => {
  const header = b64(new Uint8Array(90).fill(1));
  const good = { v: 1, h: header, c: b64(randomBytes(40)) };
  assert.ok(parseMessage(JSON.stringify(good)));
  const ek = b64(new Uint8Array(65));
  assert.ok(parseMessage(JSON.stringify({ ...good, pk: { ek, spk: 1, opk: null } })));
  const bad = [
    'not json',
    'null',
    '[]',
    JSON.stringify({ ...good, v: 2 }),
    JSON.stringify({ ...good, h: b64(new Uint8Array(89)) }),
    JSON.stringify({ ...good, h: b64(new Uint8Array(90)) }), // header version byte 0
    JSON.stringify({ ...good, h: 'x' }),
    JSON.stringify({ ...good, c: 5 }),
    JSON.stringify({ ...good, pk: null }),
    JSON.stringify({ ...good, pk: { ek, spk: -1, opk: null } }),
    JSON.stringify({ ...good, pk: { ek, spk: 1.5, opk: null } }),
    JSON.stringify({ ...good, pk: { ek, spk: 1 } }),
    JSON.stringify({ ...good, pk: { ek, spk: 1, opk: 'x' } }),
    JSON.stringify({ ...good, pk: { ek: b64(new Uint8Array(64)), spk: 1, opk: null } }),
  ];
  for (const text of bad) {
    assert.throws(() => parseMessage(text), (e) => e instanceof SessionError && e.code === 'malformed', text);
  }
});

test('two sessions between the same parties are independent', async () => {
  const alice = await makeParty();
  const bob = await makeParty();
  const bundle = { spk: bob.spk, opk: null };
  const a1 = await initiateSession({ self: alice, peer: bob.pub, bundle });
  const a2 = await initiateSession({ self: alice, peer: bob.pub, bundle });
  assert.notEqual(a1.sid, a2.sid);
  const m1 = parseMessage((await encrypt(a1, utf8('one'))).message);
  const m2 = parseMessage((await encrypt(a2, utf8('two'))).message);
  const b1 = await acceptSession({ self: bob, peer: alice.pub, sid: m1.sid, ek: m1.pk.ek, spk: bob.spk, opk: null });
  await rejectsWith(decrypt(b1, m2), 'wrong-session');
  // Even with the header's session id forced to match, the keys differ.
  const b2wrong = await acceptSession({ self: bob, peer: alice.pub, sid: m2.sid, ek: m1.pk.ek, spk: bob.spk, opk: null });
  await rejectsWith(decrypt(b2wrong, m2), 'auth');
});
