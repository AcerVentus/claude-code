// The messaging engine: everything between the user interface and the
// network. It owns the local database, the secure sessions and the queues,
// and has no dependency on the DOM so that it can be tested headlessly.
//
// Rules that keep it correct:
//
//   * IndexedDB is the source of truth. Session state is read from it for
//     every operation and written back in the same atomic batch as whatever
//     the operation produced (a stored message, an outgoing envelope, ...).
//   * All state transitions run one at a time inside `this.mutex`. Network
//     requests never happen while it is held.
//   * Incoming envelopes are processed strictly in server order, and the
//     cursor that says "handled up to here" is committed in the same batch as
//     the effects of the envelope, so a crash can neither lose nor repeat one.
//   * Outgoing ciphertext is written to an outbox before it is sent and is
//     resent byte-for-byte until the server confirms it; the server ignores
//     repeats. A message is therefore encrypted exactly once.

import { b64, fromUtf8, pad, randomBytes, randomId, unb64, unpad, utf8 } from '../common/bytes.js';
import {
  cleanName,
  fingerprint,
  ID_RE,
  identityKeySigData,
  MAX_DISPLAY_NAME,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_NAME,
  MAX_TEXT_CHARS,
  safetyNumber,
  USERNAME_RE,
} from '../common/identity.js';
import { cleanFileName, MAX_RECEIPT_IDS, validatePayload } from '../common/payload.js';
import { open, PUBLIC_KEY_BYTES, seal, SIGNATURE_BYTES, verify } from '../common/primitives.js';
import { acceptSession, decrypt, encrypt, initiateSession, parseMessage, SessionError } from '../common/session.js';
import { encryptBackup, makeOneTimePrekeys, makeSignedPrekey, ONE_TIME_PREKEY_BATCH } from './account.js';
import { ApiError, CLOSE, Socket } from './api.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const MAX_SESSIONS_PER_PEER = 5;
const MAX_BAD_SESSION_IDS = 20;
const MAX_RESETS_PER_HOUR = 3;
const PREKEY_LOW_WATER = 25;
const MAX_LOCAL_ONE_TIME_PREKEYS = 500;
const SIGNED_PREKEY_LIFETIME = 7 * DAY;
const SIGNED_PREKEY_GRACE = 30 * DAY;
const OUTBOX_MAX_AGE = 30 * DAY;
const TYPING_TTL = 6000;
const TYPING_RESEND = 3000;
const CONTACT_REFRESH = 6 * HOUR;
const RANK = { sent: 0, delivered: 1, read: 2 };

const DEFAULT_SETTINGS = { readReceipts: true, sharePresence: true, notifications: false, theme: 'system' };
const DEFAULT_CONFIG = { maxAttachmentBytes: 16 * 1024 * 1024, retentionDays: 30 };

/** An error the user interface can explain. */
export class EngineError extends Error {
  constructor(code) {
    super(code);
    this.name = 'EngineError';
    this.code = code;
  }
}

class Mutex {
  constructor() {
    this.tail = Promise.resolve();
  }

  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  run(fn) {
    const result = this.tail.then(() => fn());
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
}

const isTransient = (e) => e instanceof ApiError && e.transient;

function emptySessions(peer) {
  return { peer, list: [], badSids: [], resets: [] };
}

function summarize(msg) {
  return {
    sender: msg.sender,
    id: msg.id,
    kind: msg.kind,
    text: msg.deleted ? null : (msg.text ?? null),
    att: msg.deleted || !msg.att ? null : { name: msg.att.name, image: isImageMime(msg.att.mime) },
    sys: msg.sys ?? null,
    deleted: Boolean(msg.deleted),
    at: msg.at,
  };
}

const INLINE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export function isImageMime(mime) {
  return INLINE_IMAGE_TYPES.has(mime);
}

export class Engine {
  /**
   * @param {object} deps
   * @param {import('./db.js').Db} deps.db
   * @param {import('./api.js').Api} deps.api
   * @param {(line: string) => void} [deps.log]
   */
  constructor({ db, api, log = () => {} }) {
    this.db = db;
    this.api = api;
    this.log = log;
    this.mutex = new Mutex();
    this.listeners = new Map();

    this.account = null;
    this.settings = { ...DEFAULT_SETTINGS };
    this.config = { ...DEFAULT_CONFIG };
    this.cursor = 0;
    /** @type {Map<string, any>} */
    this.contacts = new Map();
    /** @type {Map<string, {online: boolean, lastSeen: number | null}>} */
    this.presence = new Map();
    /** conversation id -> Map(user id -> timer) */
    this.typing = new Map();

    /** "starting" | "connecting" | "online" | "offline" | "replaced" | "superseded" | "deleted" | "stopped" */
    this.state = 'starting';
    this.running = false;
    this.socket = null;
    this.reconnectDelay = 1000;
    this.reconnectTimer = null;

    this.inbox = [];
    this.draining = false;
    this.inboxTimer = null;

    this.tasksRunning = false;
    this.tasksAgain = false;
    this.tasksTimer = null;
    this.tasksDelay = 2000;

    this.outboxRunning = false;
    this.outboxAgain = false;
    this.outboxTimer = null;
    this.outboxDelay = 2000;

    this.receiptTaskQueued = false;
    this.prekeysBusy = false;
    this.bounced = new Map();
    this.typingSent = new Map();
    this.downloads = new Map();
    this.refreshTimer = null;
    this.selfKeys = null;
  }

  // ------------------------------------------------------------------ events

  /** @returns a function that removes the listener */
  on(type, fn) {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  emit(type, detail) {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(detail);
      } catch (e) {
        this.log(`listener for ${type} failed: ${e.message}`);
      }
    }
  }

  setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', state);
  }

  // --------------------------------------------------------------- lifecycle

  /** Loads the account from the database and goes online. */
  async start() {
    const account = await this.db.get('kv', 'account');
    if (!account) throw new EngineError('no-account');
    this.account = account;
    this.selfKeys = {
      ik: { pub: unb64(account.ik.pub), priv: unb64(account.ik.priv) },
      sk: { pub: unb64(account.sk.pub), priv: unb64(account.sk.priv) },
    };
    this.settings = { ...DEFAULT_SETTINGS, ...(await this.db.get('kv', 'settings')) };
    this.cursor = (await this.db.get('kv', 'cursor')) ?? 0;
    await this.reloadContacts();
    this.api.setAccount(account);
    this.running = true;
    this.api.config().then(
      (c) => {
        if (Number.isInteger(c.maxAttachmentBytes)) this.config.maxAttachmentBytes = c.maxAttachmentBytes;
        if (Number.isInteger(c.retentionDays)) this.config.retentionDays = c.retentionDays;
      },
      () => {},
    );
    this.connect();
    this.kickTasks();
    this.kickOutbox();
    this.refreshTimer = setInterval(() => this.refreshContacts().catch(() => {}), CONTACT_REFRESH);
    this.refreshContacts().catch(() => {});
  }

  /** Goes offline and waits for any state transition in progress to finish. */
  async stop() {
    this.running = false;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.inboxTimer);
    clearTimeout(this.tasksTimer);
    clearTimeout(this.outboxTimer);
    clearInterval(this.refreshTimer);
    for (const users of this.typing.values()) for (const t of users.values()) clearTimeout(t);
    this.typing.clear();
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      socket.close();
    }
    this.inbox = [];
    this.state = 'stopped';
    await this.mutex.run(async () => {});
  }

  /** Stops and erases everything stored on this device. */
  async wipe() {
    await this.stop();
    await this.db.destroy();
  }

  get me() {
    return this.account.id;
  }

  // -------------------------------------------------------------- connection

  connect() {
    if (!this.running || this.socket) return;
    clearTimeout(this.reconnectTimer);
    this.setState('connecting');
    const socket = new Socket(this.api, {
      onMessage: (m) => {
        if (this.socket === socket) this.onServerMessage(m);
      },
      onClose: (code) => this.onSocketClose(socket, code),
    });
    this.socket = socket;
    socket.open();
  }

  /** Used by the "use here" button after another window took over. */
  reconnect() {
    if (this.state === 'superseded' || this.state === 'deleted' || !this.running) return;
    this.reconnectDelay = 1000;
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      socket.close();
    }
    this.connect();
  }

  /** The browser says the network is gone: do not wait for the ping timeout. */
  networkLost() {
    if (this.running && this.socket) this.socket.close();
  }

  /** The browser says the network is back: try now rather than after the back-off. */
  networkBack() {
    if (this.running && (this.state === 'offline' || this.state === 'connecting')) this.reconnect();
  }

  onSocketClose(socket, code) {
    if (this.socket !== socket) return;
    this.socket = null;
    this.inbox = [];
    this.presence.clear();
    this.emit('presence');
    if (!this.running) return;
    if (code === CLOSE.REPLACED) {
      this.setState('replaced');
    } else if (code === CLOSE.SUPERSEDED) {
      this.lock('superseded');
    } else if (code === CLOSE.DELETED) {
      this.lock('deleted');
    } else {
      this.setState('offline');
      const delay = this.reconnectDelay * (0.75 + Math.random() * 0.5);
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30_000);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    }
  }

  /** The account can no longer be used from this device. */
  lock(state) {
    this.running = false;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.tasksTimer);
    clearTimeout(this.outboxTimer);
    clearTimeout(this.inboxTimer);
    clearInterval(this.refreshTimer);
    if (this.socket) {
      const socket = this.socket;
      this.socket = null;
      socket.close();
    }
    this.setState(state);
  }

  /** Reacts to an API failure that means this device is locked out. */
  noteFailure(e) {
    if (!(e instanceof ApiError) || !this.running) return;
    if (e.status === 409 && e.code === 'superseded') this.lock('superseded');
    else if (e.status === 404 && e.code === 'unknown-user' && !this.api.tokenValue) this.lock('deleted');
  }

  onServerMessage(m) {
    switch (m.type) {
      case 'ready':
        this.onReady(m);
        return;
      case 'env':
        if (Number.isSafeInteger(m.seq) && typeof m.from === 'string' && typeof m.content === 'string') {
          this.inbox.push({ seq: m.seq, from: m.from, content: m.content, attempts: 0 });
          this.drainInbox();
        }
        return;
      case 'typing':
        this.onTyping(m);
        return;
      case 'presence':
        if (Array.isArray(m.users)) {
          for (const u of m.users) {
            if (u && typeof u.id === 'string') {
              this.presence.set(u.id, { online: Boolean(u.online), lastSeen: Number.isFinite(u.lastSeen) ? u.lastSeen : null });
            }
          }
          this.emit('presence');
        }
        return;
      case 'prekeys':
        this.maintainPrekeys(Number.isInteger(m.count) ? m.count : 0);
        return;
      default:
        return;
    }
  }

  onReady(m) {
    this.reconnectDelay = 1000;
    // A cursor ahead of everything the server ever issued means the server
    // database was replaced; start over rather than skip new messages.
    if (Number.isSafeInteger(m.maxSeq) && m.maxSeq < this.cursor) this.cursor = 0;
    this.setState('online');
    this.syncProfile(m).catch(() => {});
    this.maintainPrekeys(Number.isInteger(m.prekeys) ? m.prekeys : 0);
    this.watchPresence();
    this.tasksDelay = 2000;
    this.outboxDelay = 2000;
    this.kickTasks();
    this.kickOutbox();
  }

  /** Adopts profile fields the server holds (they may be newer after a restore). */
  async syncProfile(m) {
    const name = cleanName(m.displayName, MAX_DISPLAY_NAME);
    await this.mutex.run(async () => {
      const writes = [];
      if (name !== null && name !== this.account.displayName) {
        this.account = { ...this.account, displayName: name };
        writes.push({ store: 'kv', key: 'account', put: this.account });
      }
      if (typeof m.sharePresence === 'boolean' && m.sharePresence !== this.settings.sharePresence) {
        this.settings = { ...this.settings, sharePresence: m.sharePresence };
        writes.push({ store: 'kv', key: 'settings', put: this.settings });
      }
      if (writes.length) {
        await this.db.batch(writes);
        this.emit('account');
      }
    });
  }

  // ---------------------------------------------------------------- contacts

  async reloadContacts() {
    const all = await this.db.getAll('contacts');
    this.contacts = new Map(all.map((c) => [c.id, c]));
  }

  /** Commits a batch and refreshes the in-memory contact cache when needed. */
  async commit(writes) {
    await this.db.batch(writes);
    if (writes.some((w) => w.store === 'contacts')) {
      await this.reloadContacts();
      this.emit('contacts');
    }
  }

  /**
   * Checks a user record from the server and pins or re-checks its identity.
   * Must run inside the mutex. Returns the stored contact, or null when the
   * record is unusable.
   */
  async pinUser(u, writes) {
    if (!u || typeof u !== 'object' || typeof u.id !== 'string' || !ID_RE.test(u.id) || u.id === this.me) return null;
    if (typeof u.username !== 'string' || !USERNAME_RE.test(u.username)) return null;
    let ik, sk, sig;
    try {
      ik = unb64(u.ik);
      sk = unb64(u.sk);
      sig = unb64(u.ikSig);
    } catch {
      return null;
    }
    if (ik.length !== PUBLIC_KEY_BYTES || sk.length !== PUBLIC_KEY_BYTES || sig.length !== SIGNATURE_BYTES) return null;
    if (!(await verify(sk, sig, identityKeySigData(ik)))) return null;
    const displayName = cleanName(u.displayName, MAX_DISPLAY_NAME) ?? u.username;

    const existing = await this.db.get('contacts', u.id);
    if (!existing) {
      const contact = {
        id: u.id,
        username: u.username,
        displayName,
        ik: u.ik,
        sk: u.sk,
        verified: false,
        blocked: false,
        gone: false,
        keyChange: null,
        addedAt: Date.now(),
      };
      writes.push({ store: 'contacts', put: contact });
      return contact;
    }
    const next = { ...existing, displayName, gone: false };
    if (existing.ik !== u.ik || existing.sk !== u.sk) {
      // Identities never change legitimately. Keep the pinned key and flag it;
      // nothing is encrypted to the new key unless the user accepts it.
      next.keyChange = { ik: u.ik, sk: u.sk, at: existing.keyChange?.at ?? Date.now() };
    } else {
      next.keyChange = null;
    }
    if (JSON.stringify(next) !== JSON.stringify(existing)) writes.push({ store: 'contacts', put: next });
    return next;
  }

  /** The pinned contact for a user id, fetching and pinning it on first sight. */
  async ensureContact(id) {
    const known = this.contacts.get(id);
    if (known) return known;
    if (typeof id !== 'string' || !ID_RE.test(id) || id === this.me) return null;
    const users = await this.api.lookup([id]);
    const record = users.find((u) => u && u.id === id);
    if (!record) return null;
    return this.mutex.run(async () => {
      const writes = [];
      const contact = await this.pinUser(record, writes);
      await this.commit(writes);
      return contact;
    });
  }

  /** Re-checks every known contact against the server: names, deletions, key changes. */
  async refreshContacts() {
    if (!this.running) return;
    const convs = await this.db.getAll('conversations');
    const ids = new Set(this.contacts.keys());
    for (const c of convs) {
      if (c.type === 'group') for (const id of c.group.members) if (id !== this.me) ids.add(id);
    }
    if (ids.size === 0) return;
    let users;
    try {
      users = await this.api.lookup([...ids]);
    } catch (e) {
      this.noteFailure(e);
      return;
    }
    const seen = new Set();
    await this.mutex.run(async () => {
      const writes = [];
      for (const u of users) {
        if (!u || !ids.has(u.id)) continue;
        if (await this.pinUser(u, writes)) seen.add(u.id);
      }
      for (const id of ids) {
        const c = await this.db.get('contacts', id);
        if (c && !seen.has(id) && !c.gone) writes.push({ store: 'contacts', put: { ...c, gone: true } });
      }
      await this.commit(writes);
    });
    this.watchPresence();
  }

  async updateContact(id, change) {
    await this.mutex.run(async () => {
      const c = await this.db.get('contacts', id);
      if (!c) throw new EngineError('not-found');
      await this.commit([{ store: 'contacts', put: { ...c, ...change } }]);
    });
  }

  setBlocked(id, blocked) {
    return this.updateContact(id, { blocked: Boolean(blocked) });
  }

  setVerified(id, verified) {
    return this.updateContact(id, { verified: Boolean(verified) });
  }

  /** Trusts the new identity key the server reported for a contact. */
  async acceptKeyChange(id) {
    await this.mutex.run(async () => {
      const c = await this.db.get('contacts', id);
      if (!c || !c.keyChange) return;
      const writes = [
        { store: 'contacts', put: { ...c, ik: c.keyChange.ik, sk: c.keyChange.sk, keyChange: null, verified: false } },
        { store: 'sessions', del: id },
      ];
      const conv = await this.db.get('conversations', `d:${id}`);
      if (conv) this.addSystem(conv, { k: 'key-accepted', who: id }, writes);
      await this.commit(writes);
    });
    this.emit('conversations');
    this.emit('messages', `d:${id}`);
  }

  /** The 60-digit number both sides can compare to verify each other. */
  async safetyNumber(id) {
    const c = this.contacts.get(id);
    if (!c) throw new EngineError('not-found');
    const mine = await fingerprint(this.selfKeys.ik.pub, this.selfKeys.sk.pub);
    const theirs = await fingerprint(unb64(c.ik), unb64(c.sk));
    return safetyNumber(mine, theirs);
  }

  nameOf(id) {
    if (id === this.me) return this.account.displayName;
    const c = this.contacts.get(id);
    return c ? c.displayName : 'Unknown';
  }

  // ---------------------------------------------------------------- presence

  watchPresence() {
    if (!this.socket) return;
    this.socket.send({ type: 'watch', ids: [...this.contacts.keys()].slice(0, 2000) });
  }

  onTyping(m) {
    if (typeof m.from !== 'string') return;
    const contact = this.contacts.get(m.from);
    if (!contact || contact.blocked) return;
    const conv = m.conv === null ? `d:${m.from}` : typeof m.conv === 'string' ? `g:${m.conv}` : null;
    if (!conv) return;
    // Group membership is checked when rendering, where the conversation is at hand.
    this.setTypingState(conv, m.from, Boolean(m.on));
  }

  setTypingState(conv, user, on) {
    let users = this.typing.get(conv);
    if (users?.has(user)) clearTimeout(users.get(user));
    if (on) {
      if (!users) this.typing.set(conv, (users = new Map()));
      users.set(
        user,
        setTimeout(() => this.setTypingState(conv, user, false), TYPING_TTL),
      );
    } else if (users) {
      if (!users.delete(user)) return;
      if (users.size === 0) this.typing.delete(conv);
    } else {
      return;
    }
    this.emit('typing', conv);
  }

  /** Tells the other side(s) that the user is (or stopped) typing. Best effort. */
  async sendTyping(convId, on) {
    if (!this.socket || this.state !== 'online') return;
    const last = this.typingSent.get(convId) ?? 0;
    const now = Date.now();
    if (on && now - last < TYPING_RESEND) return;
    if (!on && last === 0) return;
    this.typingSent.set(convId, on ? now : 0);
    const conv = await this.db.get('conversations', convId);
    if (!conv) return;
    if (conv.type === 'direct') {
      if (this.contacts.get(conv.peer)?.blocked) return;
      this.socket?.send({ type: 'typing', to: [conv.peer], conv: null, on });
    } else if (conv.group.status === 'active') {
      const to = conv.group.members.filter((id) => id !== this.me);
      if (to.length) this.socket?.send({ type: 'typing', to, conv: conv.group.id, on });
    }
  }

  // ----------------------------------------------------------------- prekeys

  /**
   * Keeps the server stocked with one-time prekeys and rotates the signed
   * prekey. New private keys are stored locally before the public halves are
   * uploaded, so a key the server hands out can always be used.
   */
  async maintainPrekeys(serverCount) {
    if (this.prekeysBusy || !this.running) return;
    this.prekeysBusy = true;
    try {
      const upload = await this.mutex.run(async () => {
        const now = Date.now();
        const writes = [];
        const body = {};
        const spks = (await this.db.getAll('signedPrekeys')).sort((a, b) => a.id - b.id);
        const newest = spks[spks.length - 1];
        if (!newest || now - newest.createdAt > SIGNED_PREKEY_LIFETIME) {
          const spk = await makeSignedPrekey((newest?.id ?? 0) + 1, this.selfKeys.sk.priv, now);
          writes.push({ store: 'signedPrekeys', put: spk });
          body.spk = { id: spk.id, pub: spk.pub, sig: spk.sig };
          // Old signed prekeys stay for a while: a first message encrypted to
          // one may still be waiting on the server.
          for (const old of spks.slice(0, -1)) {
            if (now - old.createdAt > SIGNED_PREKEY_LIFETIME + SIGNED_PREKEY_GRACE) {
              writes.push({ store: 'signedPrekeys', del: old.id });
            }
          }
        }
        if (serverCount < PREKEY_LOW_WATER) {
          const first = (await this.db.get('kv', 'nextOneTimePrekeyId')) ?? 1;
          const fresh = await makeOneTimePrekeys(first, ONE_TIME_PREKEY_BATCH);
          for (const k of fresh) writes.push({ store: 'oneTimePrekeys', put: k });
          writes.push({ store: 'kv', key: 'nextOneTimePrekeyId', put: first + ONE_TIME_PREKEY_BATCH });
          body.opks = fresh.map((k) => ({ id: k.id, pub: k.pub }));
          const local = (await this.db.getAll('oneTimePrekeys')).sort((a, b) => a.id - b.id);
          const excess = local.length + fresh.length - MAX_LOCAL_ONE_TIME_PREKEYS;
          for (const old of local.slice(0, Math.max(0, excess))) writes.push({ store: 'oneTimePrekeys', del: old.id });
        }
        if (writes.length === 0) return null;
        await this.db.batch(writes);
        return body;
      });
      if (upload) await this.api.putPrekeys(upload);
    } catch (e) {
      this.noteFailure(e);
      this.log(`prekey upkeep failed: ${e.message}`);
    } finally {
      this.prekeysBusy = false;
    }
  }

  // ---------------------------------------------------------------- sessions

  /**
   * Network half of preparing to send: makes sure every recipient is a known
   * contact and fetches a prekey bundle for those we have no session with.
   * Never called inside the mutex.
   * @returns {{bundles: Map<string, any>, skipped: Map<string, string>}}
   */
  async prepare(ids, forceNew = new Set()) {
    const bundles = new Map();
    const skipped = new Map();
    for (const id of new Set(ids)) {
      const contact = await this.ensureContact(id);
      if (!contact || contact.gone) {
        skipped.set(id, 'gone');
        continue;
      }
      if (contact.keyChange) {
        skipped.set(id, 'key-change');
        continue;
      }
      if (!forceNew.has(id)) {
        const rec = await this.db.get('sessions', id);
        if (rec && rec.list.length > 0 && !rec.stale) continue;
      }
      let res;
      try {
        res = await this.api.bundle(id);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          await this.mutex.run(async () => {
            const c = await this.db.get('contacts', id);
            if (c && !c.gone) await this.commit([{ store: 'contacts', put: { ...c, gone: true } }]);
          });
          skipped.set(id, 'gone');
          continue;
        }
        throw e;
      }
      if (!res.user || res.user.id !== id || res.user.ik !== contact.ik || res.user.sk !== contact.sk) {
        if (res.user && res.user.id === id) {
          await this.mutex.run(async () => {
            const writes = [];
            await this.pinUser(res.user, writes);
            await this.commit(writes);
          });
        }
        skipped.set(id, 'key-change');
        continue;
      }
      try {
        bundles.set(id, {
          spk: { id: res.spk.id, pub: unb64(res.spk.pub), sig: unb64(res.spk.sig) },
          opk: res.opk ? { id: res.opk.id, pub: unb64(res.opk.pub) } : null,
        });
      } catch {
        skipped.set(id, 'bad-bundle');
      }
    }
    return { bundles, skipped };
  }

  /**
   * Encrypts payloads for their recipients. Must run inside the mutex.
   * Nothing is written: the caller commits `records` together with the
   * outbox entry that carries `envelopes`.
   * @param {Array<{to: string, payload: object}>} items
   */
  async sealFor(items, bundles, forceNew = new Set()) {
    const records = new Map();
    const envelopes = [];
    const failed = new Map();
    const fresh = new Set();
    for (const { to, payload } of items) {
      if (failed.has(to)) continue;
      let rec = records.get(to);
      if (!rec) rec = (await this.db.get('sessions', to)) ?? emptySessions(to);
      // "stale" marks sessions restored from a backup: fine for reading, never for sending.
      const wantNew = rec.list.length === 0 || rec.stale || (forceNew.has(to) && !fresh.has(to));
      if (wantNew) {
        const contact = await this.db.get('contacts', to);
        const bundle = bundles.get(to);
        if (!contact || contact.keyChange) {
          failed.set(to, 'key-change');
          continue;
        }
        if (!bundle) {
          failed.set(to, 'no-session');
          continue;
        }
        try {
          const state = await initiateSession({
            self: this.selfKeys,
            peer: { ik: unb64(contact.ik), sk: unb64(contact.sk) },
            bundle,
          });
          rec = { ...rec, list: [state, ...rec.list].slice(0, MAX_SESSIONS_PER_PEER), stale: false };
          fresh.add(to);
        } catch (e) {
          if (!(e instanceof SessionError)) throw e;
          failed.set(to, 'bad-bundle');
          continue;
        }
      }
      const out = await encrypt(rec.list[0], pad(utf8(JSON.stringify(payload))));
      rec = { ...rec, list: [out.state, ...rec.list.slice(1)] };
      records.set(to, rec);
      envelopes.push({ to, content: out.message });
    }
    return { records, envelopes, failed };
  }

  /** Builds the writes that store sealed envelopes for sending. */
  outboxWrites(sealed, msgRef = null) {
    const writes = [];
    for (const rec of sealed.records.values()) writes.push({ store: 'sessions', put: rec });
    if (sealed.envelopes.length > 0) {
      writes.push({
        store: 'outbox',
        put: { submitId: randomId(), envelopes: sealed.envelopes, msgRef, createdAt: Date.now() },
      });
    }
    return writes;
  }

  // ------------------------------------------------------------------- tasks

  kickTasks(delay = 0) {
    if (!this.running) return;
    if (delay > 0) {
      clearTimeout(this.tasksTimer);
      this.tasksTimer = setTimeout(() => this.kickTasks(), delay);
      return;
    }
    if (this.tasksRunning) {
      this.tasksAgain = true;
      return;
    }
    this.tasksRunning = true;
    this.runTasks()
      .catch((e) => this.log(`task loop failed: ${e.message}`))
      .finally(() => {
        this.tasksRunning = false;
        if (this.tasksAgain) {
          this.tasksAgain = false;
          this.kickTasks();
        }
      });
  }

  async runTasks() {
    while (this.running) {
      const now = Date.now();
      const all = await this.db.getAll('tasks');
      const task = all.find((t) => !t.notBefore || t.notBefore <= now);
      if (!task) {
        const next = Math.min(...all.map((t) => t.notBefore));
        if (Number.isFinite(next)) this.kickTasks(Math.max(1000, next - now));
        return;
      }
      try {
        await this.runTask(task);
        this.tasksDelay = 2000;
      } catch (e) {
        this.noteFailure(e);
        if (!this.running) return;
        if (isTransient(e) || (e instanceof ApiError && e.status === 401)) {
          if (task.type === 'control' && task.reset && e.status === 429) {
            // A rate-limited session reset must not hold up real messages.
            await this.db.put('tasks', { ...task, notBefore: now + 10 * MINUTE });
            continue;
          }
          this.kickTasks(this.tasksDelay);
          this.tasksDelay = Math.min(this.tasksDelay * 2, 60_000);
          return;
        }
        this.log(`task ${task.type} failed permanently: ${e.message}`);
        await this.mutex.run(() => this.abandonTask(task, e));
      }
    }
  }

  /** Gives up on a task that can never succeed. Inside the mutex. */
  async abandonTask(task, error) {
    const writes = [{ store: 'tasks', del: task.n }];
    if (task.type === 'msg') {
      const msg = await this.db.messageByRef(task.conv, this.me, task.id);
      if (msg && (msg.status === 'queued' || msg.status === 'pending')) {
        writes.push({ store: 'messages', put: { ...msg, status: 'failed', error: error?.code ?? 'error' } });
      }
    }
    await this.db.batch(writes);
    if (task.type === 'msg') this.emit('messages', task.conv);
  }

  async runTask(task) {
    switch (task.type) {
      case 'msg':
        return this.taskMessage(task);
      case 'receipts':
        return this.taskReceipts(task);
      case 'control':
        return this.taskControl(task);
      default:
        return this.db.del('tasks', task.n);
    }
  }

  /** Sends one of the user's own messages. */
  async taskMessage(task) {
    let msg = await this.db.messageByRef(task.conv, this.me, task.id);
    const conv = await this.db.get('conversations', task.conv);
    if (!msg || msg.status !== 'queued' || msg.deleted || !conv) {
      await this.db.del('tasks', task.n);
      return;
    }
    if (conv.type === 'group' && conv.group.status !== 'active') throw new EngineError('not-member');
    const recipients = conv.type === 'direct' ? [conv.peer] : conv.group.members.filter((id) => id !== this.me);

    if (msg.att && !msg.att.blob) {
      const cached = await this.db.get('blobs', msg.att.local);
      if (!cached) throw new EngineError('attachment-missing');
      const key = randomBytes(32);
      const uploaded = await this.api.uploadBlob(await seal(key, cached.bytes));
      if (typeof uploaded.id !== 'string' || !ID_RE.test(uploaded.id)) throw new ApiError(502, 'bad-response');
      msg = await this.mutex.run(async () => {
        const current = await this.db.messageByRef(task.conv, this.me, task.id);
        if (!current || current.status !== 'queued' || !current.att) return null;
        const next = { ...current, att: { ...current.att, blob: uploaded.id, key: b64(key) } };
        delete next.att.local;
        await this.db.batch([
          { store: 'messages', put: next },
          { store: 'blobs', put: cached, key: uploaded.id },
          { store: 'blobs', del: current.att.local },
        ]);
        return next;
      });
      if (!msg) {
        await this.db.del('tasks', task.n);
        return;
      }
    }

    const { bundles, skipped } = await this.prepare(recipients);
    await this.mutex.run(async () => {
      const current = await this.db.messageByRef(task.conv, this.me, task.id);
      if (!current || current.status !== 'queued' || current.deleted) {
        await this.db.del('tasks', task.n);
        return;
      }
      const payload = { t: 'msg', id: current.id, ts: current.ts };
      if (conv.type === 'group') payload.g = conv.group.id;
      if (current.text) payload.text = current.text;
      if (current.att) payload.att = current.att;
      if (current.re) payload.re = current.re;
      const items = recipients.filter((id) => !skipped.has(id)).map((to) => ({ to, payload }));
      const sealed = await this.sealFor(items, bundles);
      const reached = sealed.envelopes.map((e) => e.to);
      const next = { ...current, recipients: Object.fromEntries(reached.map((id) => [id, 'sent'])) };
      if (reached.length > 0) {
        next.status = 'pending';
      } else if (recipients.length === 0) {
        next.status = 'sent'; // a group with nobody else in it
      } else {
        next.status = 'failed';
        next.error = skipped.values().next().value ?? sealed.failed.values().next().value ?? 'error';
      }
      await this.db.batch([
        ...this.outboxWrites(sealed, { conv: task.conv, id: task.id }),
        { store: 'messages', put: next },
        { store: 'tasks', del: task.n },
      ]);
    });
    this.emit('messages', task.conv);
    this.kickOutbox();
  }

  /** Sends delivery and read receipts that have accumulated. */
  async taskReceipts(task) {
    const rows = await this.mutex.run(async () => {
      this.receiptTaskQueued = false;
      return this.db.getAll('receipts');
    });
    const groups = new Map();
    for (const r of rows) {
      const key = `${r.peer}|${r.g ?? ''}|${r.k}`;
      let entry = groups.get(key);
      if (!entry) groups.set(key, (entry = { to: r.peer, g: r.g ?? null, k: r.k, ids: new Set() }));
      entry.ids.add(r.id);
    }
    const items = [];
    for (const entry of groups.values()) {
      const ids = [...entry.ids];
      for (let i = 0; i < ids.length; i += MAX_RECEIPT_IDS) {
        const payload = { t: 'receipt', k: entry.k, ids: ids.slice(i, i + MAX_RECEIPT_IDS) };
        if (entry.g) payload.g = entry.g;
        items.push({ to: entry.to, payload });
      }
    }
    const { bundles, skipped } = await this.prepare(items.map((i) => i.to));
    await this.mutex.run(async () => {
      const sealed = await this.sealFor(
        items.filter((i) => !skipped.has(i.to)),
        bundles,
      );
      await this.db.batch([
        ...this.outboxWrites(sealed),
        ...rows.map((r) => ({ store: 'receipts', del: r.n })),
        { store: 'tasks', del: task.n },
      ]);
    });
    this.kickOutbox();
  }

  /** Sends protocol messages: group changes, deletions, session resets. */
  async taskControl(task) {
    const forceNew = new Set(task.reset ? task.items.map((i) => i.to) : []);
    const { bundles, skipped } = await this.prepare(
      task.items.map((i) => i.to),
      forceNew,
    );
    await this.mutex.run(async () => {
      const sealed = await this.sealFor(
        task.items.filter((i) => !skipped.has(i.to)),
        bundles,
        forceNew,
      );
      await this.db.batch([...this.outboxWrites(sealed), { store: 'tasks', del: task.n }]);
    });
    this.kickOutbox();
  }

  controlTask(items, extra = {}) {
    return { store: 'tasks', put: { type: 'control', items, ...extra } };
  }

  // ------------------------------------------------------------------ outbox

  kickOutbox(delay = 0) {
    if (!this.running) return;
    if (delay > 0) {
      clearTimeout(this.outboxTimer);
      this.outboxTimer = setTimeout(() => this.kickOutbox(), delay);
      return;
    }
    if (this.outboxRunning) {
      this.outboxAgain = true;
      return;
    }
    this.outboxRunning = true;
    this.flushOutbox()
      .catch((e) => this.log(`outbox failed: ${e.message}`))
      .finally(() => {
        this.outboxRunning = false;
        if (this.outboxAgain) {
          this.outboxAgain = false;
          this.kickOutbox();
        }
      });
  }

  async flushOutbox() {
    while (this.running) {
      const entry = await this.db.first('outbox');
      if (!entry) return;
      let result = null;
      let failure = null;
      if (Date.now() - entry.createdAt > OUTBOX_MAX_AGE) {
        failure = new EngineError('expired');
      } else {
        try {
          result = await this.api.submit(entry.submitId, entry.envelopes);
          this.outboxDelay = 2000;
        } catch (e) {
          this.noteFailure(e);
          if (!this.running) return;
          if (isTransient(e) || (e instanceof ApiError && e.status === 401)) {
            this.kickOutbox(this.outboxDelay);
            this.outboxDelay = Math.min(this.outboxDelay * 2, 60_000);
            return;
          }
          failure = e;
        }
      }
      const touched = await this.mutex.run(async () => {
        const writes = [{ store: 'outbox', del: entry.n }];
        const gone = new Set(Array.isArray(result?.gone) ? result.gone : []);
        const msg = entry.msgRef ? await this.db.messageByRef(entry.msgRef.conv, this.me, entry.msgRef.id) : null;
        if (msg && msg.status === 'pending') {
          const next = { ...msg };
          const everyoneGone = entry.envelopes.every((e) => gone.has(e.to));
          if (failure || everyoneGone) {
            next.status = 'failed';
            next.error = failure ? (failure.code ?? 'error') : 'gone';
          } else {
            next.status = 'sent';
          }
          writes.push({ store: 'messages', put: next });
        }
        for (const id of gone) {
          const c = await this.db.get('contacts', id);
          if (c && !c.gone) writes.push({ store: 'contacts', put: { ...c, gone: true } });
        }
        await this.commit(writes);
        return msg ? entry.msgRef.conv : null;
      });
      if (touched) this.emit('messages', touched);
    }
  }

  // ------------------------------------------------------------------- inbox

  async drainInbox() {
    if (this.draining || !this.running) return;
    this.draining = true;
    clearTimeout(this.inboxTimer);
    try {
      while (this.running && this.inbox.length > 0) {
        const env = this.inbox[0];
        try {
          await this.processEnvelope(env);
        } catch (e) {
          this.noteFailure(e);
          if (!this.running) return;
          env.attempts += 1;
          if (isTransient(e) || env.attempts < 3) {
            this.inboxTimer = setTimeout(() => this.drainInbox(), Math.min(30_000, 1500 * env.attempts));
            return;
          }
          // Something about this envelope breaks us every time. Losing one
          // message is better than never receiving another.
          this.log(`dropping envelope ${env.seq}: ${e.message}`);
          await this.mutex.run(async () => {
            await this.db.put('kv', env.seq, 'cursor');
            this.cursor = Math.max(this.cursor, env.seq);
          });
        }
        if (this.inbox[0] === env) this.inbox.shift();
        this.socket?.send({ type: 'ack', seq: env.seq });
      }
    } catch (e) {
      this.log(`inbox stalled: ${e.message}`);
      this.inboxTimer = setTimeout(() => this.drainInbox(), 5000);
    } finally {
      this.draining = false;
    }
  }

  async processEnvelope(env) {
    if (env.seq <= this.cursor) return;
    const contact = await this.ensureContact(env.from);
    const after = { convs: new Set(), listChanged: false, incoming: null, tasks: false };
    await this.mutex.run(async () => {
      if (env.seq <= this.cursor) return;
      const writes = [];
      if (contact) await this.receive(env.from, env.content, writes, after);
      writes.push({ store: 'kv', key: 'cursor', put: env.seq });
      await this.commit(writes);
      this.cursor = env.seq;
    });
    for (const conv of after.convs) this.emit('messages', conv);
    if (after.listChanged || after.convs.size > 0) this.emit('conversations');
    if (after.incoming) this.emit('incoming', after.incoming);
    if (after.tasks) this.kickTasks(150);
  }

  /** Decrypts one envelope and applies its payload. Inside the mutex. */
  async receive(from, content, writes, after) {
    const contact = await this.db.get('contacts', from);
    if (!contact) return;
    let rec = (await this.db.get('sessions', from)) ?? emptySessions(from);
    let parsed = null;
    let plaintext;
    const sessionWrites = [];
    try {
      parsed = parseMessage(content);
      const at = rec.list.findIndex((s) => s.sid === parsed.sid);
      if (at >= 0) {
        const out = await decrypt(rec.list[at], parsed);
        const list = rec.list.slice();
        list.splice(at, 1);
        rec = { ...rec, list: [out.state, ...list] };
        plaintext = out.plaintext;
      } else if (parsed.pk) {
        const spk = await this.db.get('signedPrekeys', parsed.pk.spk);
        if (!spk) throw new SessionError('no-prekey');
        let opk = null;
        if (parsed.pk.opk !== null) {
          opk = await this.db.get('oneTimePrekeys', parsed.pk.opk);
          if (!opk) throw new SessionError('no-prekey');
        }
        const state = await acceptSession({
          self: this.selfKeys,
          peer: { ik: unb64(contact.ik), sk: unb64(contact.sk) },
          sid: parsed.sid,
          ek: parsed.pk.ek,
          spk: { pub: unb64(spk.pub), priv: unb64(spk.priv) },
          opk: opk ? { priv: unb64(opk.priv) } : null,
        });
        const out = await decrypt(state, parsed);
        rec = { ...rec, list: [out.state, ...rec.list].slice(0, MAX_SESSIONS_PER_PEER) };
        plaintext = out.plaintext;
        // A one-time prekey is used once: forget it together with accepting the session.
        if (opk) sessionWrites.push({ store: 'oneTimePrekeys', del: opk.id });
      } else {
        throw new SessionError('no-session');
      }
    } catch (e) {
      if (!(e instanceof SessionError)) throw e;
      await this.undecryptable(contact, rec, parsed ? parsed.sid : null, writes, after);
      return;
    }
    writes.push({ store: 'sessions', put: rec }, ...sessionWrites);

    let payload;
    try {
      payload = validatePayload(JSON.parse(fromUtf8(unpad(plaintext))));
    } catch {
      return; // authentic but not something this version understands
    }
    if (contact.blocked) return;
    const effects = [];
    const local = { convs: new Set(), listChanged: false, incoming: null, tasks: false };
    try {
      await this.apply(contact, payload, effects, local);
    } catch (e) {
      this.log(`could not apply ${payload.t}: ${e.message}`);
      return;
    }
    writes.push(...effects);
    for (const c of local.convs) after.convs.add(c);
    after.listChanged ||= local.listChanged;
    after.incoming ??= local.incoming;
    after.tasks ||= local.tasks;
  }

  /**
   * A message could not be decrypted: our copy of the session is missing or
   * out of step. Note it in the chat and ask the sender, once per broken
   * session, to start a new one.
   */
  async undecryptable(contact, rec, sid, writes, after) {
    const now = Date.now();
    const badSids = rec.badSids ?? [];
    const known = sid !== null && badSids.includes(sid);
    const next = { ...rec, badSids, resets: (rec.resets ?? []).filter((t) => now - t < HOUR) };
    if (!known) {
      if (sid !== null) next.badSids = [...badSids, sid].slice(-MAX_BAD_SESSION_IDS);
      if (!contact.blocked) {
        const conv = this.directConversation(contact.id, await this.db.get('conversations', `d:${contact.id}`));
        if (conv.hidden) delete conv.hidden;
        this.addSystem(conv, { k: 'undecryptable', who: contact.id }, writes);
        after.convs.add(conv.id);
      }
      if (!contact.keyChange && next.resets.length < MAX_RESETS_PER_HOUR) {
        next.resets = [...next.resets, now];
        writes.push(this.controlTask([{ to: contact.id, payload: { t: 'reset' } }], { reset: true }));
        after.tasks = true;
      }
    }
    writes.push({ store: 'sessions', put: next });
  }

  // ------------------------------------------------------------ applying

  /** A fresh direct-conversation record (not yet stored). */
  directConversation(peer, existing) {
    return (
      existing ?? {
        id: `d:${peer}`,
        type: 'direct',
        peer,
        last: null,
        sort: Date.now(),
        unread: 0,
        createdAt: Date.now(),
      }
    );
  }

  /** Appends a system notice to a conversation and makes it the preview. */
  addSystem(conv, sys, writes) {
    const now = Date.now();
    const msg = { conv: conv.id, id: randomId(), sender: '', ts: now, at: now, kind: 'sys', sys };
    writes.push({ store: 'messages', put: msg });
    conv.last = summarize(msg);
    conv.sort = now;
    writes.push({ store: 'conversations', put: conv });
  }

  queueReceipt(writes, after, receipt) {
    writes.push({ store: 'receipts', put: receipt });
    if (!this.receiptTaskQueued) {
      this.receiptTaskQueued = true;
      writes.push({ store: 'tasks', put: { type: 'receipts' } });
    }
    after.tasks = true;
  }

  /** Tells a sender that we are not (or no longer) part of a group. */
  bounce(from, group, writes, after) {
    const key = `${group}|${from}`;
    const now = Date.now();
    if (now - (this.bounced.get(key) ?? 0) < MINUTE) return;
    this.bounced.set(key, now);
    writes.push(this.controlTask([{ to: from, payload: { t: 'leave', g: group } }]));
    after.tasks = true;
  }

  async apply(contact, p, writes, after) {
    const from = contact.id;
    const now = Date.now();
    switch (p.t) {
      case 'msg': {
        let conv;
        if (p.g) {
          conv = await this.db.get('conversations', `g:${p.g}`);
          if (!conv || conv.group.status !== 'active') {
            this.bounce(from, p.g, writes, after);
            return;
          }
          if (!conv.group.members.includes(from)) return;
        } else {
          conv = this.directConversation(from, await this.db.get('conversations', `d:${from}`));
        }
        if (await this.db.messageByRef(conv.id, from, p.id)) return;
        // Show the sender's clock unless it is in the future or implausibly old.
        const ts = p.ts > now || p.ts < now - 90 * DAY ? now : p.ts;
        const msg = { conv: conv.id, id: p.id, sender: from, ts, at: now, kind: 'msg', text: p.text, att: p.att, re: p.re, unread: 1 };
        writes.push({ store: 'messages', put: msg });
        conv.last = summarize(msg);
        conv.sort = now;
        conv.unread = (conv.unread ?? 0) + 1;
        if (conv.hidden) delete conv.hidden;
        writes.push({ store: 'conversations', put: conv });
        this.queueReceipt(writes, after, { peer: from, g: p.g, k: 'delivered', id: p.id });
        after.convs.add(conv.id);
        after.incoming = { conv: conv.id, sender: from, message: msg };
        this.setTypingState(conv.id, from, false);
        return;
      }

      case 'receipt': {
        const convId = p.g ? `g:${p.g}` : `d:${from}`;
        const kind = p.k === 'read' && !this.settings.readReceipts ? 'delivered' : p.k;
        for (const id of p.ids) {
          const msg = await this.db.messageByRef(convId, this.me, id);
          const had = msg?.recipients?.[from];
          if (!had || RANK[kind] <= RANK[had]) continue;
          writes.push({ store: 'messages', put: { ...msg, recipients: { ...msg.recipients, [from]: kind } } });
          after.convs.add(convId);
        }
        return;
      }

      case 'group':
        return this.applyGroup(from, p, writes, after);

      case 'leave': {
        const conv = await this.db.get('conversations', `g:${p.g}`);
        if (!conv || conv.group.status !== 'active' || !conv.group.members.includes(from)) return;
        const group = { ...conv.group, members: conv.group.members.filter((id) => id !== from) };
        if (group.admin === from) {
          group.admin = null;
        } else if (group.admin === this.me) {
          // As admin, publish the new member list so everyone converges on it.
          group.v += 1;
          const others = group.members.filter((id) => id !== this.me);
          if (others.length > 0) {
            writes.push(this.controlTask(others.map((to) => ({ to, payload: this.snapshot(group) }))));
            after.tasks = true;
          }
        }
        conv.group = group;
        this.addSystem(conv, { k: 'left', who: from }, writes);
        after.convs.add(conv.id);
        return;
      }

      case 'delete': {
        const convId = p.g ? `g:${p.g}` : `d:${from}`;
        const msg = await this.db.messageByRef(convId, from, p.id);
        if (!msg || msg.kind !== 'msg' || msg.deleted) return;
        this.tombstone(msg, writes);
        const conv = await this.db.get('conversations', convId);
        if (conv?.last && conv.last.sender === from && conv.last.id === p.id) {
          conv.last = { ...conv.last, text: null, att: null, deleted: true };
          writes.push({ store: 'conversations', put: conv });
        }
        after.convs.add(convId);
        return;
      }

      default:
        return;
    }
  }

  /** Replaces a message's content with a "deleted" marker. */
  tombstone(msg, writes) {
    const next = { ...msg, deleted: true, text: null, att: null, re: null };
    writes.push({ store: 'messages', put: next });
    if (msg.att?.blob) writes.push({ store: 'blobs', del: msg.att.blob });
    if (msg.att?.local) writes.push({ store: 'blobs', del: msg.att.local });
    return next;
  }

  snapshot(group) {
    return { t: 'group', g: group.id, v: group.v, name: group.name, members: group.members, admin: group.admin };
  }

  /**
   * A group's state as published by its admin. Only the admin we currently
   * know may change a group, and only forwards (by version number).
   */
  async applyGroup(from, p, writes, after) {
    const id = `g:${p.g}`;
    const conv = await this.db.get('conversations', id);
    const next = { id: p.g, v: p.v, name: p.name, members: p.members, admin: p.admin, status: 'active' };

    if (!conv) {
      // Being added to a group we have never seen.
      if (from !== p.admin || !p.members.includes(this.me)) return;
      const created = { id, type: 'group', group: next, last: null, sort: Date.now(), unread: 0, createdAt: Date.now() };
      this.addSystem(created, p.v === 1 ? { k: 'created', by: from, name: p.name } : { k: 'added-you', by: from }, writes);
      after.convs.add(id);
      after.listChanged = true;
      return;
    }
    if (conv.group.status !== 'active') {
      // A group we left or were removed from stays closed to us for good.
      this.bounce(from, p.g, writes, after);
      return;
    }
    const old = conv.group;
    if (from !== old.admin || p.v <= old.v) return;

    if (!p.members.includes(this.me)) {
      conv.group = { ...next, status: 'removed' };
      this.addSystem(conv, { k: 'removed-you', by: from }, writes);
      after.convs.add(id);
      return;
    }
    conv.group = next;
    const added = next.members.filter((m) => !old.members.includes(m));
    const removed = old.members.filter((m) => !next.members.includes(m));
    let noted = false;
    for (const who of removed) {
      this.addSystem(conv, who === from ? { k: 'left', who } : { k: 'removed', by: from, who }, writes);
      noted = true;
    }
    if (added.length > 0) {
      this.addSystem(conv, { k: 'added', by: from, who: added }, writes);
      noted = true;
    }
    if (next.name !== old.name) {
      this.addSystem(conv, { k: 'renamed', by: from, name: next.name }, writes);
      noted = true;
    }
    if (next.admin !== old.admin) {
      this.addSystem(conv, { k: 'admin', who: next.admin }, writes);
      noted = true;
    }
    if (!noted) writes.push({ store: 'conversations', put: conv });
    after.convs.add(id);
    after.listChanged = true;
  }

  // ------------------------------------------------------------- user actions

  /** Looks a user up by username and pins their identity. Returns the contact. */
  async findUser(username) {
    const name = String(username ?? '').trim().replace(/^@/, '').toLowerCase();
    if (!USERNAME_RE.test(name)) throw new EngineError('bad-username');
    if (name === this.account.username) throw new EngineError('self');
    let record;
    try {
      record = await this.api.userByName(name);
    } catch (e) {
      this.noteFailure(e);
      if (e instanceof ApiError && e.status === 404) throw new EngineError('not-found');
      throw e;
    }
    const contact = await this.mutex.run(async () => {
      const writes = [];
      const pinned = await this.pinUser(record, writes);
      if (!pinned || pinned.username !== name) throw new EngineError('not-found');
      await this.commit(writes);
      return pinned;
    });
    this.watchPresence();
    return contact;
  }

  /** Finds a user by username and opens (or creates) the chat with them. */
  async startDirect(username) {
    const contact = await this.findUser(username);
    return this.openDirect(contact.id);
  }

  /** Opens (or creates) the chat with an already known contact. */
  async openDirect(contactId) {
    if (!this.contacts.has(contactId)) throw new EngineError('not-found');
    const id = `d:${contactId}`;
    await this.mutex.run(async () => {
      if (!(await this.db.get('conversations', id))) {
        await this.db.put('conversations', this.directConversation(contactId, null));
      }
    });
    this.emit('conversations');
    return id;
  }

  /**
   * Queues a message for sending.
   * @param {string} convId
   * @param {{text?: string, file?: {bytes: Uint8Array, name: string, mime: string, width?: number, height?: number},
   *          replyTo?: {id: string, from: string}}} content
   */
  async sendMessage(convId, { text = '', file = null, replyTo = null }) {
    const body = String(text).replace(/\r\n?/g, '\n').trim();
    if (body.length > MAX_TEXT_CHARS) throw new EngineError('too-long');
    if (!body && !file) throw new EngineError('empty');
    if (file) {
      if (!(file.bytes instanceof Uint8Array) || file.bytes.length === 0) throw new EngineError('empty-file');
      if (file.bytes.length > this.config.maxAttachmentBytes) throw new EngineError('too-large');
    }
    const id = randomId();
    await this.mutex.run(async () => {
      const conv = await this.db.get('conversations', convId);
      if (!conv) throw new EngineError('not-found');
      if (conv.type === 'group' && conv.group.status !== 'active') throw new EngineError('not-member');
      if (conv.type === 'direct') {
        const contact = await this.db.get('contacts', conv.peer);
        if (contact?.blocked) throw new EngineError('blocked');
      }
      const now = Date.now();
      const msg = { conv: convId, id, sender: this.me, ts: now, at: now, kind: 'msg', text: body || null, att: null, re: null, status: 'queued', recipients: {} };
      const writes = [];
      if (file) {
        const mime = typeof file.mime === 'string' && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.mime) ? file.mime.toLowerCase() : 'application/octet-stream';
        msg.att = { local: `local:${id}`, name: cleanFileName(file.name), mime, size: file.bytes.length };
        if (Number.isInteger(file.width) && Number.isInteger(file.height) && file.width > 0 && file.height > 0) {
          msg.att.w = file.width;
          msg.att.h = file.height;
        }
        writes.push({ store: 'blobs', put: { bytes: file.bytes, mime }, key: msg.att.local });
      }
      if (replyTo && ID_RE.test(replyTo.id) && (ID_RE.test(replyTo.from) || replyTo.from === this.me)) {
        msg.re = { id: replyTo.id, from: replyTo.from };
      }
      conv.last = summarize(msg);
      conv.sort = now;
      if (conv.hidden) delete conv.hidden;
      writes.push(
        { store: 'messages', put: msg },
        { store: 'conversations', put: conv },
        { store: 'tasks', put: { type: 'msg', conv: convId, id } },
      );
      await this.db.batch(writes);
    });
    this.typingSent.set(convId, 0);
    this.emit('messages', convId);
    this.emit('conversations');
    this.kickTasks();
    return id;
  }

  /** Tries again to send a message that failed. */
  async retryMessage(convId, n) {
    await this.mutex.run(async () => {
      const msg = await this.db.get('messages', n);
      if (!msg || msg.conv !== convId || msg.sender !== this.me || msg.status !== 'failed' || msg.deleted) return;
      const next = { ...msg, status: 'queued' };
      delete next.error;
      await this.db.batch([
        { store: 'messages', put: next },
        { store: 'tasks', put: { type: 'msg', conv: convId, id: msg.id } },
      ]);
    });
    this.emit('messages', convId);
    this.kickTasks();
  }

  /**
   * Deletes a message locally, or for everyone when it is the user's own.
   * @param {boolean} forEveryone
   */
  async deleteMessage(convId, n, forEveryone) {
    await this.mutex.run(async () => {
      const msg = await this.db.get('messages', n);
      const conv = await this.db.get('conversations', convId);
      if (!msg || !conv || msg.conv !== convId) return;
      const writes = [];
      const isLast = conv.last && conv.last.sender === msg.sender && conv.last.id === msg.id;
      if (forEveryone && msg.sender === this.me && msg.kind === 'msg' && !msg.deleted) {
        const next = this.tombstone(msg, writes);
        const to = Object.keys(msg.recipients ?? {});
        if (to.length > 0) {
          const payload = { t: 'delete', id: msg.id };
          if (conv.type === 'group') payload.g = conv.group.id;
          writes.push(this.controlTask(to.map((id) => ({ to: id, payload }))));
        }
        if (isLast) conv.last = summarize(next);
      } else {
        writes.push({ store: 'messages', del: n });
        if (msg.att?.blob) writes.push({ store: 'blobs', del: msg.att.blob });
        if (msg.att?.local) writes.push({ store: 'blobs', del: msg.att.local });
        if (isLast) conv.last = null;
      }
      if (isLast) writes.push({ store: 'conversations', put: conv });
      await this.db.batch(writes);
    });
    this.emit('messages', convId);
    this.emit('conversations');
    this.kickTasks();
  }

  /** Marks everything in a conversation as read and queues read receipts. */
  async markRead(convId) {
    const after = { tasks: false };
    const changed = await this.mutex.run(async () => {
      const conv = await this.db.get('conversations', convId);
      if (!conv) return false;
      const unread = await this.db.unread(convId);
      if (unread.length === 0 && !conv.unread) return false;
      const writes = [];
      for (const msg of unread) {
        const next = { ...msg };
        delete next.unread;
        writes.push({ store: 'messages', put: next });
        const sender = await this.db.get('contacts', msg.sender);
        if (this.settings.readReceipts && msg.kind === 'msg' && sender && !sender.blocked) {
          this.queueReceipt(writes, after, {
            peer: msg.sender,
            g: conv.type === 'group' ? conv.group.id : null,
            k: 'read',
            id: msg.id,
          });
        }
      }
      conv.unread = 0;
      writes.push({ store: 'conversations', put: conv });
      await this.db.batch(writes);
      return true;
    });
    if (changed) this.emit('conversations');
    if (after.tasks) this.kickTasks(150);
  }

  /** Removes a chat and its history from this device. */
  async deleteConversation(convId) {
    await this.mutex.run(async () => {
      const conv = await this.db.get('conversations', convId);
      if (!conv) return;
      if (conv.type === 'group' && conv.group.status === 'active') throw new EngineError('leave-first');
      const keys = await this.db.allMessageKeys(convId);
      const writes = keys.map((n) => ({ store: 'messages', del: n }));
      if (conv.type === 'group') {
        // Keep a hidden marker so the group stays closed if someone tries to re-add us.
        writes.push({ store: 'conversations', put: { ...conv, hidden: true, last: null, unread: 0 } });
      } else {
        writes.push({ store: 'conversations', del: convId });
      }
      await this.db.batch(writes);
    });
    this.emit('conversations');
    this.emit('messages', convId);
  }

  // ------------------------------------------------------------------ groups

  async createGroup(name, memberIds) {
    const clean = cleanName(name, MAX_GROUP_NAME);
    if (clean === null) throw new EngineError('bad-name');
    const others = [...new Set(memberIds)].filter((id) => id !== this.me);
    if (others.some((id) => !this.contacts.has(id))) throw new EngineError('not-found');
    if (others.length + 1 > MAX_GROUP_MEMBERS) throw new EngineError('group-full');
    const group = { id: randomId(), v: 1, name: clean, members: [this.me, ...others], admin: this.me, status: 'active' };
    const conv = { id: `g:${group.id}`, type: 'group', group, last: null, sort: Date.now(), unread: 0, createdAt: Date.now() };
    await this.mutex.run(async () => {
      const writes = [];
      this.addSystem(conv, { k: 'created', by: this.me, name: clean }, writes);
      if (others.length > 0) writes.push(this.controlTask(others.map((to) => ({ to, payload: this.snapshot(group) }))));
      await this.db.batch(writes);
    });
    this.emit('conversations');
    this.kickTasks();
    return conv.id;
  }

  /** Admin-only change to a group; `change` returns the new {name, members}. */
  async changeGroup(convId, change) {
    await this.mutex.run(async () => {
      const conv = await this.db.get('conversations', convId);
      if (!conv || conv.type !== 'group' || conv.group.status !== 'active') throw new EngineError('not-member');
      if (conv.group.admin !== this.me) throw new EngineError('not-admin');
      const old = conv.group;
      const { name, members, notices } = change(old);
      if (members.length > MAX_GROUP_MEMBERS) throw new EngineError('group-full');
      const group = { ...old, v: old.v + 1, name, members };
      conv.group = group;
      const writes = [];
      for (const sys of notices) this.addSystem(conv, sys, writes);
      const audience = [...new Set([...old.members, ...members])].filter((id) => id !== this.me);
      if (audience.length > 0) writes.push(this.controlTask(audience.map((to) => ({ to, payload: this.snapshot(group) }))));
      await this.db.batch(writes);
    });
    this.emit('conversations');
    this.emit('messages', convId);
    this.kickTasks();
  }

  renameGroup(convId, name) {
    const clean = cleanName(name, MAX_GROUP_NAME);
    if (clean === null) throw new EngineError('bad-name');
    return this.changeGroup(convId, (g) => ({
      name: clean,
      members: g.members,
      notices: clean === g.name ? [] : [{ k: 'renamed', by: this.me, name: clean }],
    }));
  }

  addGroupMembers(convId, ids) {
    if (ids.some((id) => !this.contacts.has(id))) throw new EngineError('not-found');
    return this.changeGroup(convId, (g) => {
      const added = [...new Set(ids)].filter((id) => !g.members.includes(id));
      return { name: g.name, members: [...g.members, ...added], notices: added.length ? [{ k: 'added', by: this.me, who: added }] : [] };
    });
  }

  removeGroupMember(convId, id) {
    if (id === this.me) throw new EngineError('self');
    return this.changeGroup(convId, (g) => ({
      name: g.name,
      members: g.members.filter((m) => m !== id),
      notices: g.members.includes(id) ? [{ k: 'removed', by: this.me, who: id }] : [],
    }));
  }

  /** Leaves a group. An admin hands the role to the longest-standing member first. */
  async leaveGroup(convId) {
    await this.mutex.run(async () => {
      const conv = await this.db.get('conversations', convId);
      if (!conv || conv.type !== 'group' || conv.group.status !== 'active') return;
      const old = conv.group;
      const others = old.members.filter((id) => id !== this.me);
      const writes = [];
      if (others.length > 0) {
        const payload =
          old.admin === this.me
            ? this.snapshot({ ...old, v: old.v + 1, members: others, admin: others[0] })
            : { t: 'leave', g: old.id };
        writes.push(this.controlTask(others.map((to) => ({ to, payload }))));
      }
      conv.group = { ...old, members: others, admin: old.admin === this.me ? (others[0] ?? null) : old.admin, status: 'left' };
      this.addSystem(conv, { k: 'you-left' }, writes);
      await this.db.batch(writes);
    });
    this.emit('conversations');
    this.emit('messages', convId);
    this.kickTasks();
  }

  // ------------------------------------------------------------- attachments

  /**
   * The decrypted bytes of an attachment, from the local cache or the server.
   * @returns {Promise<{bytes: Uint8Array, mime: string}>}
   */
  attachment(att) {
    const cacheKey = att.blob ?? att.local;
    let pending = this.downloads.get(cacheKey);
    if (!pending) {
      pending = this.loadAttachment(att, cacheKey).finally(() => this.downloads.delete(cacheKey));
      this.downloads.set(cacheKey, pending);
    }
    return pending;
  }

  async loadAttachment(att, cacheKey) {
    const cached = await this.db.get('blobs', cacheKey);
    if (cached) return cached;
    if (!att.blob) throw new EngineError('attachment-missing');
    let sealed;
    try {
      sealed = await this.api.downloadBlob(att.blob);
    } catch (e) {
      this.noteFailure(e);
      if (e instanceof ApiError && e.status === 404) throw new EngineError('attachment-expired');
      throw e;
    }
    let bytes;
    try {
      bytes = await open(unb64(att.key), sealed);
    } catch {
      throw new EngineError('attachment-corrupt');
    }
    if (bytes.length !== att.size) throw new EngineError('attachment-corrupt');
    const record = { bytes, mime: att.mime };
    await this.db.put('blobs', record, cacheKey).catch(() => {});
    return record;
  }

  // ---------------------------------------------------------------- settings

  async updateSettings(change) {
    await this.mutex.run(async () => {
      this.settings = { ...this.settings, ...change };
      await this.db.put('kv', this.settings, 'settings');
    });
    this.emit('account');
  }

  /** Changes the display name and/or whether online status is shared. */
  async updateProfile({ displayName, sharePresence }) {
    const body = {};
    if (displayName !== undefined) {
      const clean = cleanName(displayName, MAX_DISPLAY_NAME);
      if (clean === null) throw new EngineError('bad-name');
      body.displayName = clean;
    }
    if (sharePresence !== undefined) body.sharePresence = Boolean(sharePresence);
    let result;
    try {
      result = await this.api.putProfile(body);
    } catch (e) {
      this.noteFailure(e);
      throw e;
    }
    await this.mutex.run(async () => {
      this.account = { ...this.account, displayName: result.displayName };
      this.settings = { ...this.settings, sharePresence: Boolean(result.sharePresence) };
      await this.db.batch([
        { store: 'kv', key: 'account', put: this.account },
        { store: 'kv', key: 'settings', put: this.settings },
      ]);
    });
    this.emit('account');
    if (sharePresence !== undefined) {
      this.presence.clear();
      this.emit('presence');
      this.watchPresence();
    }
  }

  /** An encrypted copy of the account and message history (attachments excluded). */
  async exportBackup(passphrase, iterations) {
    const dump = await this.mutex.run(() => this.db.dump());
    return encryptBackup(dump, passphrase, iterations);
  }

  /** Leaves every group, deletes the account on the server and wipes this device. */
  async deleteAccount() {
    const convs = await this.db.getAll('conversations');
    for (const c of convs) {
      if (c.type === 'group' && c.group.status === 'active') await this.leaveGroup(c.id);
    }
    // Give the goodbyes a moment to go out; deletion proceeds regardless.
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if ((await this.db.count('tasks')) === 0 && (await this.db.count('outbox')) === 0) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    await this.api.deleteAccount();
    await this.wipe();
  }

  // ------------------------------------------------------------------ queries

  /** Conversations for the chat list, most recent first. */
  async conversations() {
    const all = await this.db.getAll('conversations');
    return all.filter((c) => !c.hidden).sort((a, b) => b.sort - a.sort);
  }

  conversation(id) {
    return this.db.get('conversations', id);
  }

  messages(convId, limit, before) {
    return this.db.messages(convId, limit, before);
  }

  /** The message a reply points at, if we still have it. */
  referenced(convId, re) {
    return this.db.messageByRef(convId, re.from, re.id);
  }
}

/** Overall delivery state of one of the user's own messages. */
export function deliveryState(msg) {
  if (msg.status !== 'sent') return msg.status;
  const states = Object.values(msg.recipients ?? {});
  if (states.length === 0) return 'sent';
  if (states.every((s) => s === 'read')) return 'read';
  if (states.every((s) => s !== 'sent')) return 'delivered';
  return 'sent';
}
