# The Sotto protocol

This document describes what Sotto does to keep messages private, precisely
enough to check the code against it. The code lives in `web/common/` (shared
by the browser and the tests) and `web/js/engine.js`.

Sotto has **not been audited by a professional cryptographer**. The design
follows the published X3DH and Double Ratchet constructions closely, uses only
the browser's built-in WebCrypto primitives, and is covered by tests, but an
independent audit is what turns "carefully built" into "trustworthy". Treat it
accordingly.

## What is protected, and from whom

The server is treated as an adversary for *content* and as a necessary
intermediary for *delivery*.

| The server can see | The server cannot see |
| --- | --- |
| Usernames, display names, public keys | Message text |
| Who sends to whom, when, and roughly how much (sizes are padded to 128-byte steps) | Attachment contents, names and types |
| Sizes and upload times of encrypted attachments | Group names and group membership lists (it can infer groups from fan-out patterns) |
| When each account is connected, its IP address | Read receipts and delivery receipts (they are encrypted messages) |
| Typing signals, which it relays unencrypted: that you are typing, to which accounts, and for a group the group's random id | Which message a receipt, reply or deletion refers to |
| Online status and last-seen time (sharing it with contacts can be switched off; the server still knows) | |

A server that actively lies can do exactly one thing to content: hand out the
wrong public keys for a user the first time you contact them. That is what
safety numbers are for (see [Identity](#identity-and-trust)). After first
contact, keys are pinned and a substitution is detected and blocked.

The server can always refuse to deliver messages. Sotto does not hide
metadata; if who-talks-to-whom is sensitive for you, run your own server.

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

## Identity and trust

Each account has two long-term key pairs, generated in the browser at sign-up:

- `IK`, an ECDH identity key, and
- `SK`, an ECDSA signing key.

`SK` signs `"sotto-ik-v1" || IK` so the pair is bound together. Private keys
never leave the device except inside an encrypted backup.

An account's id is a random 22-character string assigned at registration. The
first time a client learns about a user id (by username lookup, or because
that user appears in a group) it **pins** that user's `(IK, SK)`. From then
on:

- A signed prekey is accepted only if it is signed by the pinned `SK`.
- If the server ever presents different identity keys for that id, the
  contact is marked "security key changed", nothing more is sent to them, and
  messages from them under the new key are not decrypted, until the user
  explicitly accepts the new key.

A **safety number** is 60 decimal digits derived from
`SHA-512("sotto-sn-v1" || fp_low || fp_high)`, where each fingerprint is
`SHA-256("sotto-fp-v1" || SK || IK)` and the two are sorted so both people
compute the same value. Comparing it out of band proves nobody substituted
keys at first contact.

## Starting a session (X3DH-style)

Each user keeps on the server:

- one **signed prekey** `SPK` (ECDH), with a signature by `SK` over
  `"sotto-spk-v1" || u32(id) || SPK`, and
- a pool of **one-time prekeys** `OPK` (ECDH), each handed out at most once.
  The client tops the pool up when it runs low.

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

Without a one-time prekey (the pool was empty) the first message has weaker
forward secrecy and can be replayed by the server to create a duplicate
session; a replayed first message is rejected as a duplicate by the ratchet of
the existing session, and the client discards messages whose id it has
already stored.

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
state back) is never silently dropped: the conversation shows a notice, and
the client sends the peer a `reset` so both sides start a fresh session. The
undecryptable message itself is not recoverable; the sender has to send it
again. At most three resets per peer per hour are sent.

## What is inside a message

After decryption and unpadding the plaintext is JSON, validated strictly
(`web/common/payload.js`) before anything is stored:

| `t` | Meaning |
| --- | --- |
| `msg` | A chat message: id, timestamp, optional text, attachment, reply reference, group id |
| `receipt` | "delivered" or "read" for a list of message ids |
| `delete` | The sender deleted one of *their own* messages for everyone |
| `group` | A group snapshot (see below) |
| `leave` | The sender left a group |
| `reset` | Please start a new session with me |

The sender of every payload is the account whose session decrypted it, never
a field inside the payload. Deletions and receipts are applied only to
messages that the sender is entitled to affect.

## Attachments

A file is encrypted on the sender's device with a fresh random 256-bit key
under AES-256-GCM and uploaded as an opaque blob. The blob id, the key, the
file name, type and size travel inside the encrypted message. The recipient
downloads the blob, authenticates and decrypts it, and checks the size.

The server sees the size of the encrypted blob and who uploaded it. Any
signed-in account that knows a blob id can download the ciphertext (ids are
random 128-bit values that are only ever sent inside encrypted messages);
without the key it is useless.
Blobs are deleted after the retention period (30 days by default).

Received files are never rendered as documents. Only PNG, JPEG, GIF and WebP
are displayed, as images; everything else is offered as a download.

## Groups

The server has no concept of a group. A group message is the same `msg`
payload, carrying a group id, encrypted separately to every other member over
the pairwise sessions above. So a group message has exactly the properties of
a one-to-one message, at the cost of one ciphertext per member (groups are
limited to 64 people).

Group state is a snapshot `{g, v, name, members, admin}` with a version number.
Each group has one admin. A client accepts a snapshot only if it comes from
the account it currently knows as that group's admin and has a higher version
than the one it holds, or, for a group it has never seen, from an admin who
lists the recipient as a member. Consequences:

- Only the admin can rename the group or add and remove people.
- A member cannot be impersonated by another member: every message arrives
  over the sender's own pairwise session.
- A member who leaves tells everyone with a `leave`. An admin who leaves
  first publishes a final snapshot handing the admin role to the next member
  in the list.
- A group you left or were removed from is closed for good on your device, and
  messages that still arrive for it are answered with a `leave`. To bring
  someone back, start a new group.

Known limits of this simple design: members trust the admin's view of the
membership list; two members can briefly disagree about membership while a
change is in flight; and a removed member's device keeps the history it
already had.

## Accounts and the server

- **Registration** uploads the username, display name, `IK`, `SK`, the
  signature binding them, a signed prekey and one-time prekeys, with a proof
  signed by `SK`. Usernames are never reused, including after deletion.
- **Signing in** is a signed challenge: the server issues a nonce, the client
  signs `(mode, user id, device epoch, nonce)` with `SK`, and receives a
  bearer token valid for 12 hours. There are no passwords.
- **Delivery.** The server stores each encrypted envelope until the recipient
  acknowledges it, at most for the retention period. Senders attach a random
  submission id so a retried request is not stored twice. Recipients process
  envelopes strictly in order and store their position together with the
  effects of each message in a single database transaction, so a message is
  applied exactly once even across crashes and reconnects.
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
mode, the server increments the account's device epoch, and tokens from the
previous device stop working. The previous device is told and locks itself.

A backup is a snapshot, so the ratchet state inside it is older than what the
peers hold. After a restore the client therefore never sends on a restored
session; it starts a fresh session with each contact and tells them to do the
same. Messages that were sent to the account between the backup and the
restore, and were already delivered to the old device, are not in the backup.
A message that was in flight, encrypted for the old state, shows up as "could
not be decrypted".

Because a backup contains old private keys and old ratchet state, someone who
obtains both a backup file and its passphrase can read the history in it and
take over the account. Keep backups offline and use a strong passphrase.

## What Sotto does not try to do

- Hide who talks to whom from the server operator.
- Protect a device that is itself compromised (malware, a malicious browser
  extension, someone with the unlocked device). Messages are stored
  unencrypted in the browser's IndexedDB, protected by the operating system's
  account like any other browser data.
- Protect against a malicious server operator serving modified client code.
  The web client is delivered by the server on every load; whoever runs the
  server can change what it does. This is inherent to web applications. If you
  do not trust the operator, run your own server.
- Deniability, sealed sender, or post-quantum security.
