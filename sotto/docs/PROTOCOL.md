# The Sotto protocol

This document describes what Sotto does to keep messages private, precisely
enough to check the code against it. The code lives in `web/common/` (shared
by the browser and the tests) and `web/js/engine.js`.

Sotto has **not been audited by a professional cryptographer**. The design
follows the published X3DH and Double Ratchet constructions closely, uses only
the browser's built-in WebCrypto primitives, and is covered by tests, but an
independent audit is what turns "carefully built" into "trustworthy". Treat it
accordingly. The [last section](#known-limits) lists what it does not do.

## What is protected, and from whom

The server is treated as an adversary for *content* and as a necessary
intermediary for *delivery*.

| The server can see | The server cannot see |
| --- | --- |
| Usernames, display names, public keys | Message text |
| Who sends to whom, when, and roughly how much (sizes are padded to 128-byte steps) | Attachment contents, names and types |
| For each message, the unencrypted ratchet header: session id, the sender's current ratchet key, message counters | Group names, and group membership as such (it can infer groups from who a message fans out to) |
| Sizes and upload times of encrypted attachments, who uploaded and who downloaded each one | Read receipts and delivery receipts (they are encrypted messages, though their timing is visible) |
| When each account is connected, and its IP address | Which message a receipt, reply or deletion refers to |
| Whose keys each account asks for, and the list of accounts each client asks to watch for online status (in effect, its contact list) | Safety numbers and which contacts are marked verified |
| Typing signals, which it relays unencrypted: that you are typing and to which accounts. A group is named by a tag derived from its id (a hash, the same every time for that group) | |
| Online status and last-seen time (sharing it with contacts can be switched off; the server still knows) | |

A server that actively lies can do exactly one thing to content: hand out the
wrong public keys for a user the first time you contact them. That is what
safety numbers are for (see [Identity](#identity-and-trust)). After first
contact, keys are pinned and a substitution is detected and blocked.

The server can always refuse to deliver messages, or deliver them late.
Sotto does not hide metadata; if who-talks-to-whom is sensitive for you, run
your own server.

## Primitives

All from WebCrypto (`crypto.subtle`):

- ECDH and ECDSA on NIST P-256. Public keys are 65-byte uncompressed points and
  are validated by importing them before use. Signatures are 64-byte `r||s`
  over SHA-256.
- AES-256-GCM with a random 96-bit nonce prepended to the ciphertext. Every
  message key is used once, so the nonce is not load-bearing; it is random so
  that even a state rollback (a restored backup) cannot cause nonce reuse.
- HKDF-SHA-256, HMAC-SHA-256, SHA-256, SHA-512.
- PBKDF2-HMAC-SHA-256, 600,000 iterations, for backups.

P-256 was chosen over Curve25519 because every current browser supports it in
WebCrypto, which keeps the client free of third-party cryptographic code.

Binary values travel as base64. Decoding is strict: each value has exactly one
accepted spelling, so two different strings never stand for the same key or
signature.

## Identity and trust

Each account has two long-term key pairs, generated in the browser at sign-up:

- `IK`, an ECDH identity key, and
- `SK`, an ECDSA signing key.

`SK` signs `"sotto-ik-v1" || IK` so the pair is bound together. Private keys
never leave the device except inside an encrypted backup.

An account's id is a random 22-character string assigned by the server at
registration. The first time a client learns about an id (by username lookup,
or because that account appears in a group or writes to it) it **pins** that
account's `(IK, SK)` and its username. From then on:

- A signed prekey is accepted only if it is signed by the pinned `SK`.
- If the server ever presents different identity keys for that id, the
  contact is marked "security key changed", nothing more is sent to them, and
  messages from them under the new key are not decrypted, until the user
  explicitly accepts the new key. The client shows the safety number for the
  new key so that it can be compared first.
- A username belongs to one id for good. If the server presents a username
  that is already pinned under a *different* id (or the user's own username),
  the record is refused: no contact is created and nothing from that account
  is shown.
- The username pinned for an id never changes, whatever the server later says.

**Display names are not identity.** They are whatever the account's owner
chose, they can repeat, and the server reports them. The client strips
invisible and direction-changing characters from them, refuses names that
read as its own words for the user ("You"), records every change of a
contact's name in the chat, always shows the username in a chat's header, and
shows the username next to any name that another contact (or the user) also
carries.

A **safety number** is 60 decimal digits derived from
`SHA-512("sotto-sn-v1" || fp_low || fp_high)`, where each fingerprint is
`SHA-256("sotto-fp-v1" || SK || IK)` and the two are sorted so both people
compute the same value. Comparing it out of band proves nobody substituted
keys at first contact. It covers the keys only, not the username or name.

## Starting a session (X3DH-style)

Each user keeps on the server:

- one **signed prekey** `SPK` (ECDH), with a signature by `SK` over
  `"sotto-spk-v1" || u32(id) || SPK`, replaced weekly, and
- a pool of **one-time prekeys** `OPK` (ECDH), each handed out at most once.
  The client tops the pool up when it runs low. So that strangers cannot
  empty it, the server gives out a limited number per account per hour;
  beyond that, bundles come without one.

To start a session with Bob, Alice fetches a bundle `(SPK_b, sig, OPK_b?)`,
verifies the signature against Bob's pinned `SK`, generates an ephemeral key
`EK` and a random 16-byte session id `sid`, and computes

```
DH1 = DH(IK_a, SPK_b)      authenticates Alice
DH2 = DH(EK,   IK_b)       authenticates Bob
DH3 = DH(EK,   SPK_b)      forward secrecy
DH4 = DH(EK,   OPK_b)      one-time forward secrecy, when an OPK was available
SK0 = HKDF(ikm = 0xFF*32 || DH1 || DH2 || DH3 [|| DH4],
           salt = 0*32, info = "sotto-x3dh-v1" || sid, 32 bytes)
```

Every message Alice sends until she hears back carries `(EK, spk id, opk id)`
so Bob can derive the same secret whichever message arrives first. Bob looks
up Alice's pinned identity, removes the one-time prekey from his device in the
same database transaction that stores the new session, and derives `SK0`.

Both sides compute the associated data

```
AD = "sotto-ad-v1" || IK_a || SK_a || IK_b || SK_b      (initiator first)
```

which is authenticated with every message. A message can therefore only be
decrypted by a session whose two endpoints are exactly the identities each
side believes them to be.

Without a one-time prekey the first messages of a session have weaker forward
secrecy (they fall back on the signed prekey, which lives for weeks), and the
server could replay them. A replay is harmless: while the session exists the
ratchet rejects it as a duplicate; after the session has been dropped, its id
is remembered (the last 200 per contact) and the replay is ignored; and the
client never stores a message whose id it already has.

## Sending messages (Double Ratchet)

The session then runs the Double Ratchet:

- Root step: `(RK', CK) = HKDF(ikm = DH(ratchet keys), salt = RK,
  info = "sotto-ratchet-v1", 64 bytes)`.
- Chain step: `CK' = HMAC(CK, 0x02)`, message key `MK = HMAC(CK, 0x01)`.
- Alice's first sending chain comes from a root step with
  `DH(fresh ratchet key, SPK_b)`; Bob's signed prekey acts as his first
  ratchet key.

Each message is

```
header = version(1) || sid(16) || sender ratchet public key(65) || pn(u32) || n(u32)
c      = AES-256-GCM(MK, padded plaintext, aad = AD || header)
```

and travels as JSON `{v, h, c, pk?}` (base64 fields). The header is not
encrypted but is authenticated.

Out-of-order delivery is handled by keeping skipped message keys: at most
1,000 may be skipped in one step and at most 2,000 are stored per session.
Decryption works on a copy of the state; nothing is saved unless the message
authenticates, so a forged message cannot damage a session.

Properties this gives: a compromise of today's keys does not reveal earlier
messages (forward secrecy), and once both sides have exchanged messages after
a compromise the attacker is locked out again (post-compromise security),
provided the attacker was not actively in the middle the whole time.

### Padding

Plaintext is padded with `0x80 00…` to a multiple of 128 bytes before
encryption, so the server learns message length only in 128-byte steps.

### More than one session per pair

If Alice and Bob start sessions with each other at the same moment, both
sessions are kept (up to five per peer). A message is decrypted by whichever
session has its `sid`; the session that most recently decrypted something is
used for sending, so the two sides converge.

### When decryption fails

A message that cannot be decrypted (the session was lost, or a backup rolled
state back) is not silently dropped: the conversation shows a notice (one per
ten minutes per contact, however many messages failed), and the client sends
the peer a `reset` so both sides start a fresh session. At most three resets
per peer per hour are sent. The undecryptable message itself is not
recoverable; the sender has to send it again.

A blocked contact gets no reaction at all: no notice, no reset, no receipt.

## What is inside a message

After decryption and unpadding the plaintext is JSON, validated strictly
(`web/common/payload.js`) before anything is stored:

| `t` | Meaning |
| --- | --- |
| `msg` | A chat message: id, timestamp, optional text, attachment, reply reference, group id |
| `receipt` | "delivered" or "read" for a list of message ids |
| `delete` | The sender deleted one of *their own* messages for everyone |
| `group` | A signed group snapshot (see [Groups](#groups)) |
| `leave` | The sender left a group |
| `sync` | Please send me the current state of this group |
| `out` | From a group's admin: you are not a member of this group |
| `reset` | Please start a new session with me |

The sender of every payload is the account whose session decrypted it, never
a field inside the payload. Deletions and receipts are applied only to
messages that the sender is entitled to affect. A sender's timestamp is shown
unless it is in the future or more than 90 days old.

## Attachments

A file is encrypted on the sender's device with a fresh random 256-bit key
under AES-256-GCM and uploaded as an opaque blob. The blob id, the key, the
file name, type and size travel inside the encrypted message. The recipient
downloads the blob, authenticates and decrypts it, and checks the size.

The server sees the size of the encrypted blob, who uploaded it and who
fetched it. Any signed-in account that knows a blob id can download the
ciphertext (ids are random 128-bit values that are only ever sent inside
encrypted messages); without the key it is useless. Blobs are deleted after
the retention period (30 days by default).

Decrypted files are cached on the device per message, never per blob, so one
message cannot be made to show another message's file; they are removed when
the message or chat is deleted. Received files are never rendered as
documents. Only PNG, JPEG, GIF and WebP are displayed, as images; everything
else is offered as a download.

## Groups

The server has no concept of a group. A group message is the same `msg`
payload, carrying a group id, encrypted separately to every other member over
the pairwise sessions above. So a group message has exactly the properties of
a one-to-one message, at the cost of one ciphertext per member (groups are
limited to 64 people), and one member can never pass for another.

What the members share is the group's **state**: its name, member list and
admin. Since everything a client learns about a group comes from other
clients, state is made unforgeable (`web/common/group.js`):

- **The id names the creator.**
  `g = base64url(SHA-256("sotto-group-v1\n" || creator id || "\n" || creator SK || nonce)[0..16])`
  with a random 16-byte nonce. Nobody else can produce a state for `g` that
  names a different creator.
- **The admin role passes down a signed chain.** The creator is the first
  admin. An admin who leaves signs a handover naming the next admin's id and
  signing key and the version at which it takes effect, over
  `"sotto-group-handover-v1\n" || g || "\n" || position || "\n" || v || "\n" || to || "\n" || SK_to`.
  At most 16 handovers are allowed.
- **Every snapshot is signed.** A snapshot
  `{g, v, name, members, admin, nonce, creator, chain, sig}` is signed, over
  `"sotto-group-snapshot-v1\n" || JSON([g, v, name, members, admin, length of chain])`,
  by the admin at the end of the chain. The one exception is the snapshot
  that carries a new handover: it is the outgoing admin's last signature, and
  is valid only for exactly the version named in that handover.

A client accepts a snapshot when all of this holds:

1. The id matches the creator, every handover is signed by the admin before
   it, versions in the chain only go up, and the snapshot's signature
   verifies.
2. The admin's signing key in the chain is the key the client has **pinned**
   for that account, and so is the key that signed the snapshot (the admin's,
   or the outgoing admin's for a handover). A chain of valid signatures that
   starts from a key nobody has ever vouched for proves nothing.
3. For a group it already holds: the version is higher, and the handovers it
   already knows are an unchanged prefix of the new chain (history cannot be
   rewritten).
4. For a group it has never seen: it is itself listed as a member, the
   snapshot came from the admin or a listed member, and the signer is an
   account whose keys it has pinned.

When rule 2 fails only because the client has no keys yet for the admin or
the signer, it looks that account up, pins what it gets (trust on first use,
as for any new contact) and asks for the state again. A key that *differs*
from a pinned one is never accepted.

A snapshot proves itself, so it does not matter who delivers it: any member
may pass the current one on. That is how clients catch up. Someone who
receives a message for a group they have no record of, or from someone not on
their member list, asks for the state with `sync`. Members answer a fellow
member with the newest signed snapshot they hold. Nobody sends state to a
non-member; the admin tells them `out`, so that someone who was removed
without hearing of it finds out. (Group ids are 128-bit values that only
people who were once in the group have seen.)

Consequences:

- Only the admin can rename the group or add and remove people. A removed
  member, an outsider or the server cannot forge a change, replay an old
  snapshot to undo a newer one, or take over a group.
- A member who leaves tells everyone with a `leave`, and the admin publishes
  a new snapshot without them. An admin who leaves hands over to the first
  member whose keys are in good standing.
- A group you left or were removed from is closed for good on your device;
  messages that still arrive for it are answered with a `leave`. To bring
  someone back, start a new group.

Limits of this design are listed [below](#known-limits).

## Delivery

- **Storage and order.** The server stores each encrypted envelope until the
  recipient acknowledges it, at most for the retention period, and numbers
  them per recipient. Recipients process envelopes strictly in order and
  store their position together with the effects of each message in a single
  database transaction, so a message is applied exactly once even across
  crashes and reconnects. An envelope is never discarded because of a network
  or server error; it waits and is tried again.
- **Retries without duplicates.** Senders attach a random submission id, so a
  retried request is not stored twice; what a client retries is byte-for-byte
  what it first encrypted.
- **Full queues.** At most 20,000 envelopes wait for one recipient, and at
  most 2,000 from any one sender. Beyond that the server refuses and says so;
  the sender's message is marked as not sent to that person.
- **Honest ticks.** A message records which recipients it could not be sent
  to and why (their key changed, their account is gone, their queue is full,
  no session could be made). A group message is shown as delivered or read
  only when everyone it was sent to has confirmed, and names those it missed.
- **Protocol messages are retried.** Group changes, deletions and resets that
  cannot be sent to someone yet are kept and retried with growing pauses for
  up to seven days, and at once when the obstacle clears. A queued group
  snapshot is replaced by the newest one before it goes out.

## Accounts and the server

- **Registration** uploads the username, display name, `IK`, `SK`, the
  signature binding them, a signed prekey and one-time prekeys, with a proof
  signed by `SK`. Usernames are never reused, including after deletion.
- **Signing in** is a signed challenge: the server issues a nonce, the client
  signs `"sotto-auth-v1\n" || mode || "\n" || user id || "\n" || device epoch || "\n" || nonce`
  with `SK`, and receives a bearer token valid for 12 hours. There are no
  passwords. Challenges are valid for two minutes and usable once. The
  WebSocket is closed when the token that opened it expires.
- **Deleting an account** needs a challenge signed in a separate `delete`
  mode; a token alone is not enough.
- **Presence** (online, last seen) is shown only between accounts that each
  list the other as a contact, and never to or from someone who switched it
  off. A blocked contact is not listed.
- **One device per account.** An account lives in one browser at a time.

## Backups and moving to another device

A backup is everything in the browser's database except cached attachment
files, serialised as JSON and encrypted:

```
"SOTTOBK1" || u32(iterations) || salt(16) || AES-256-GCM(PBKDF2(passphrase, salt, iterations), json)
```

The header is authenticated as associated data. The file contains the
account's private keys; its secrecy rests entirely on the passphrase.

Restoring a backup **claims** the account: it signs a challenge in `claim`
mode and uploads a fresh signed prekey and fresh one-time prekeys. The server
increments the account's device epoch, discards the prekeys the old device
published (the new one does not hold their private halves), and tokens from
the previous device stop working. The previous device is told and locks
itself.

A backup is a snapshot of the past, so:

- The sessions in it are older than what the peers hold. They are kept only
  for reading what may still be in flight and are **never used to send**. The
  client starts a fresh session with each contact and tells them to do the
  same.
- Groups may have changed. The client asks the members of each group for the
  current state (`sync`) and checks what comes back like any other snapshot.
- Messages that were delivered to the old device after the backup was made
  are not in it. A message that was in flight, encrypted for the old state,
  shows up as "could not be decrypted".

Because a backup contains private keys, someone who obtains both a backup
file and its passphrase can read the history in it and take over the account.
Keep backups offline and use a strong passphrase.

## Known limits

Stated plainly, so nobody relies on something Sotto does not do.

**By design, not attempted**

- Hiding who talks to whom, when, and how much from the server operator.
- Protecting a device that is itself compromised (malware, a malicious
  browser extension, someone with the unlocked device). Messages and keys are
  stored unencrypted in the browser's IndexedDB, protected by the operating
  system's account like any other browser data, and the keys are held in a
  form the page's own code can read.
- Protecting against a server operator who serves modified client code. The
  web client is delivered by the server on every load; whoever runs the
  server can change what it does. This is inherent to web applications. If
  you do not trust the operator, run your own server.
- Deniability, sealed sender, or post-quantum security.

**Trust on first use**

- Keys are pinned at first contact. A server that substitutes keys *before*
  first contact is caught only by comparing safety numbers.
- Identity keys never rotate and cannot be revoked. If a device's keys are
  stolen, the remedy is a new account.

**Groups**

- Members trust the admin. An admin decides who is in the group, and a
  malicious admin (or a former admin, using their last signature) can show a
  false member list to people who have never seen the group before.
- Nobody is asked before being added. Anyone who knows your username can
  create a group with you in it; it shows who added you, and you can leave
  and block them. Being listed as a member or named as the next admin takes
  no consent either, so a member list says who the admin put there, not who
  agreed to be there.
- Someone added to a group whose newest snapshot is a handover signed by an
  account that has since been deleted cannot check that signer's key, and
  only sees the group once the new admin makes a change.
- Two members can briefly disagree about membership while a change is in
  flight. During that window a message may go to someone just removed, or
  miss someone just added.
- A removed member's device keeps the history it already had.
- If an admin leaves and no member's keys are in good standing, or the group
  has changed hands 16 times, the group has no admin from then on: it still
  works for chatting but can no longer be changed.

**Delivery**

- A message that could not be decrypted, or that arrived for a group before
  its state did, is not requested again automatically. The sender has to send
  it again.
- Receipts and session resets are sent automatically, so their timing tells
  a contact (and the server) when your device is online.
- A sender's clock is believed within limits: timestamps up to 90 days old
  are shown as given.
- The first messages of a session started without a one-time prekey have
  weaker forward secrecy until the recipient replies.
