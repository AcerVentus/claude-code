// Local storage on top of IndexedDB. Keys, sessions, contacts and message
// history all live here, on the user's device, and nowhere else.

const VERSION = 1;

/** Stores with in-line keys list their key path; "kv" and "blobs" use explicit keys. */
const STORES = {
  kv: {},
  signedPrekeys: { keyPath: 'id' },
  oneTimePrekeys: { keyPath: 'id' },
  contacts: { keyPath: 'id' },
  sessions: { keyPath: 'peer' },
  conversations: { keyPath: 'id' },
  messages: { keyPath: 'n', autoIncrement: true },
  blobs: {},
  tasks: { keyPath: 'n', autoIncrement: true },
  outbox: { keyPath: 'n', autoIncrement: true },
  receipts: { keyPath: 'n', autoIncrement: true },
};

/** Everything except cached attachment bytes goes into a backup. */
export const BACKUP_STORES = Object.keys(STORES).filter((s) => s !== 'blobs');

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class Db {
  /** @param {IDBDatabase} idb @param {string} name */
  constructor(idb, name) {
    this.idb = idb;
    this.name = name;
  }

  /** @param {string} [name] */
  static open(name = 'sotto') {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name, VERSION);
      request.onupgradeneeded = () => {
        const idb = request.result;
        for (const [store, options] of Object.entries(STORES)) {
          if (!idb.objectStoreNames.contains(store)) idb.createObjectStore(store, options);
        }
        const messages = request.transaction.objectStore('messages');
        // Messages of a conversation in local order.
        messages.createIndex('byConv', ['conv', 'n']);
        // A message as peers refer to it: (conversation, sender, sender-chosen id).
        messages.createIndex('byRef', ['conv', 'sender', 'id'], { unique: true });
        // Sparse: only records that still carry an "unread" field are indexed.
        messages.createIndex('unread', ['conv', 'unread']);
      };
      request.onblocked = () => reject(new Error('database is in use by an older version of the app'));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const idb = request.result;
        // Another tab wants to upgrade or delete: let go rather than block it.
        idb.onversionchange = () => idb.close();
        resolve(new Db(idb, name));
      };
    });
  }

  close() {
    this.idb.close();
  }

  /** Closes and deletes the whole database. */
  destroy() {
    this.idb.close();
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(this.name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => resolve();
    });
  }

  get(store, key) {
    return wrap(this.idb.transaction(store, 'readonly').objectStore(store).get(key));
  }

  getAll(store) {
    return wrap(this.idb.transaction(store, 'readonly').objectStore(store).getAll());
  }

  count(store) {
    return wrap(this.idb.transaction(store, 'readonly').objectStore(store).count());
  }

  /** The record with the lowest key, or undefined. Used for FIFO queues. */
  async first(store) {
    const all = await wrap(this.idb.transaction(store, 'readonly').objectStore(store).getAll(null, 1));
    return all[0];
  }

  /**
   * Applies a list of writes atomically: either all of them are stored or none.
   * Each op is {store, put: value, key?} or {store, del: key} or {store, clear: true}.
   */
  batch(ops) {
    if (ops.length === 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const names = [...new Set(ops.map((o) => o.store))];
      const tx = this.idb.transaction(names, 'readwrite', { durability: 'strict' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('write aborted'));
      try {
        for (const op of ops) {
          const store = tx.objectStore(op.store);
          if ('put' in op) {
            if (op.key !== undefined) store.put(op.put, op.key);
            else store.put(op.put);
          } else if ('del' in op) {
            store.delete(op.del);
          } else if (op.clear) {
            store.clear();
          } else {
            throw new Error('unknown batch operation');
          }
        }
      } catch (e) {
        try {
          tx.abort();
        } catch {
          // already finished
        }
        reject(e);
      }
    });
  }

  put(store, value, key) {
    return this.batch([key === undefined ? { store, put: value } : { store, put: value, key }]);
  }

  del(store, key) {
    return this.batch([{ store, del: key }]);
  }

  // ---------------------------------------------------------------- messages

  /** @returns the message a peer would call (sender, id) in this conversation */
  messageByRef(conv, sender, id) {
    const index = this.idb.transaction('messages', 'readonly').objectStore('messages').index('byRef');
    return wrap(index.get([conv, sender, id]));
  }

  /**
   * The newest `limit` messages of a conversation, oldest first.
   * @param {string} conv @param {number} limit @param {number} [before] only messages with n below this
   */
  messages(conv, limit, before = Infinity) {
    return new Promise((resolve, reject) => {
      const index = this.idb.transaction('messages', 'readonly').objectStore('messages').index('byConv');
      const range = IDBKeyRange.bound([conv, 0], [conv, before], false, true);
      const out = [];
      const request = index.openCursor(range, 'prev');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || out.length >= limit) {
          resolve(out.reverse());
          return;
        }
        out.push(cursor.value);
        cursor.continue();
      };
    });
  }

  /** Incoming messages of a conversation that have not been marked read. */
  unread(conv) {
    const index = this.idb.transaction('messages', 'readonly').objectStore('messages').index('unread');
    return wrap(index.getAll(IDBKeyRange.only([conv, 1])));
  }

  /** Every message of a conversation (used when deleting it). */
  allMessageKeys(conv) {
    const index = this.idb.transaction('messages', 'readonly').objectStore('messages').index('byConv');
    return wrap(index.getAllKeys(IDBKeyRange.bound([conv, 0], [conv, Infinity])));
  }

  /** The keys in a store that start with `prefix` (string keys only). */
  keysWithPrefix(store, prefix) {
    const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
    return wrap(this.idb.transaction(store, 'readonly').objectStore(store).getAllKeys(range));
  }

  // ------------------------------------------------------------------ backup

  /** @returns {Promise<Record<string, Array<[IDBValidKey, any]>>>} */
  async dump() {
    const out = {};
    const tx = this.idb.transaction(BACKUP_STORES, 'readonly');
    await Promise.all(
      BACKUP_STORES.map(async (name) => {
        const store = tx.objectStore(name);
        const [keys, values] = await Promise.all([wrap(store.getAllKeys()), wrap(store.getAll())]);
        out[name] = keys.map((k, i) => [k, values[i]]);
      }),
    );
    return out;
  }

  /** Replaces the contents of every backed-up store with the given dump. */
  restore(dump) {
    const ops = [];
    for (const name of Object.keys(STORES)) ops.push({ store: name, clear: true });
    for (const name of BACKUP_STORES) {
      for (const [key, value] of dump[name] ?? []) {
        ops.push(STORES[name].keyPath ? { store: name, put: value } : { store: name, put: value, key });
      }
    }
    return this.batch(ops);
  }
}
