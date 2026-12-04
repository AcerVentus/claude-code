// SQLite storage. The server only ever stores public keys, routing data and
// opaque ciphertext; nothing in here can be used to read a message.

import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  username       TEXT NOT NULL UNIQUE,
  display_name   TEXT NOT NULL,
  ik             TEXT NOT NULL,
  sk             TEXT NOT NULL,
  ik_sig         TEXT NOT NULL,
  epoch          INTEGER NOT NULL DEFAULT 1,
  share_presence INTEGER NOT NULL DEFAULT 1,
  deleted        INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  last_seen      INTEGER,
  next_seq       INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE IF NOT EXISTS signed_prekeys (
  user_id    TEXT PRIMARY KEY REFERENCES users(id),
  key_id     INTEGER NOT NULL,
  pub        TEXT NOT NULL,
  sig        TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS one_time_prekeys (
  user_id TEXT NOT NULL REFERENCES users(id),
  key_id  INTEGER NOT NULL,
  pub     TEXT NOT NULL,
  PRIMARY KEY (user_id, key_id)
) STRICT, WITHOUT ROWID;

-- seq counts per recipient (users.next_seq), so that a sequence number says
-- nothing about how busy the rest of the server is.
CREATE TABLE IF NOT EXISTS envelopes (
  recipient  TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  sender     TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS envelopes_by_recipient ON envelopes (recipient, seq);
CREATE INDEX IF NOT EXISTS envelopes_by_pair ON envelopes (recipient, sender);
CREATE INDEX IF NOT EXISTS envelopes_by_age ON envelopes (created_at);

CREATE TABLE IF NOT EXISTS submits (
  sender     TEXT NOT NULL,
  submit_id  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  full       TEXT,
  PRIMARY KEY (sender, submit_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS submits_by_age ON submits (created_at);

CREATE TABLE IF NOT EXISTS blobs (
  id         TEXT PRIMARY KEY,
  owner      TEXT NOT NULL,
  size       INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS blobs_by_age ON blobs (created_at);
CREATE INDEX IF NOT EXISTS blobs_by_owner ON blobs (owner);
`;

export const MAX_STORED_ONE_TIME_PREKEYS = 200;

/** @param {string} path file path, or ":memory:" */
export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  // FULL: an acknowledged write must survive a power cut (delivery, device epochs, deletions).
  db.exec('PRAGMA synchronous = FULL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);

  const q = {
    metaGet: db.prepare('SELECT value FROM meta WHERE key = ?'),
    metaSet: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),

    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
    userInsert: db.prepare(
      'INSERT INTO users (id, username, display_name, ik, sk, ik_sig, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    userSetName: db.prepare('UPDATE users SET display_name = ? WHERE id = ?'),
    userSetPresence: db.prepare('UPDATE users SET share_presence = ? WHERE id = ?'),
    userSetEpoch: db.prepare('UPDATE users SET epoch = ? WHERE id = ?'),
    userSetLastSeen: db.prepare('UPDATE users SET last_seen = ? WHERE id = ? AND deleted = 0'),
    userNextSeq: db.prepare('UPDATE users SET next_seq = next_seq + 1 WHERE id = ? RETURNING next_seq'),
    userTombstone: db.prepare(
      "UPDATE users SET deleted = 1, display_name = '', ik = '', sk = '', ik_sig = '', last_seen = NULL WHERE id = ?",
    ),

    spkGet: db.prepare('SELECT key_id, pub, sig FROM signed_prekeys WHERE user_id = ?'),
    spkSet: db.prepare(
      `INSERT INTO signed_prekeys (user_id, key_id, pub, sig, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET key_id = excluded.key_id, pub = excluded.pub, sig = excluded.sig,
         created_at = excluded.created_at`,
    ),
    spkDelete: db.prepare('DELETE FROM signed_prekeys WHERE user_id = ?'),
    opkInsert: db.prepare('INSERT OR IGNORE INTO one_time_prekeys (user_id, key_id, pub) VALUES (?, ?, ?)'),
    opkNext: db.prepare('SELECT key_id, pub FROM one_time_prekeys WHERE user_id = ? ORDER BY key_id LIMIT 1'),
    opkDelete: db.prepare('DELETE FROM one_time_prekeys WHERE user_id = ? AND key_id = ?'),
    opkDeleteAll: db.prepare('DELETE FROM one_time_prekeys WHERE user_id = ?'),
    opkCount: db.prepare('SELECT COUNT(*) AS n FROM one_time_prekeys WHERE user_id = ?'),

    envInsert: db.prepare('INSERT INTO envelopes (recipient, seq, sender, content, created_at) VALUES (?, ?, ?, ?, ?)'),
    envCountFor: db.prepare('SELECT COUNT(*) AS n FROM envelopes WHERE recipient = ?'),
    envCountPair: db.prepare('SELECT COUNT(*) AS n FROM envelopes WHERE recipient = ? AND sender = ?'),
    envPage: db.prepare(
      'SELECT seq, sender, content, created_at FROM envelopes WHERE recipient = ? AND seq > ? ORDER BY seq LIMIT ?',
    ),
    envAck: db.prepare('DELETE FROM envelopes WHERE recipient = ? AND seq <= ?'),
    envDeleteFor: db.prepare('DELETE FROM envelopes WHERE recipient = ?'),
    envPrune: db.prepare('DELETE FROM envelopes WHERE created_at < ?'),

    submitGet: db.prepare('SELECT full FROM submits WHERE sender = ? AND submit_id = ?'),
    submitInsert: db.prepare('INSERT INTO submits (sender, submit_id, created_at, full) VALUES (?, ?, ?, ?)'),
    submitPrune: db.prepare('DELETE FROM submits WHERE created_at < ?'),

    blobInsert: db.prepare('INSERT INTO blobs (id, owner, size, created_at) VALUES (?, ?, ?, ?)'),
    blobGet: db.prepare('SELECT id, size FROM blobs WHERE id = ?'),
    blobsOlderThan: db.prepare('SELECT id FROM blobs WHERE created_at < ?'),
    blobsByOwner: db.prepare('SELECT id FROM blobs WHERE owner = ?'),
    blobDelete: db.prepare('DELETE FROM blobs WHERE id = ?'),
  };

  /** Runs fn inside a write transaction. fn must be synchronous. */
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  return { raw: db, q, tx, close: () => db.close() };
}
