// Shared test scaffolding: a real server on a random port and any number of
// real clients (engine + local database) in the same process.

import 'fake-indexeddb/auto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createApp } from '../server/app.js';
import { finishRegistration, prepareRegistration } from '../web/js/account.js';
import { Api } from '../web/js/api.js';
import { Db } from '../web/js/db.js';
import { Engine } from '../web/js/engine.js';

let counter = 0;

/** Limits high enough that tests never trip them by accident. */
export const RELAXED = {
  registerPerIpPerHour: 100000,
  authPerIpPerMinute: 100000,
  usernameLookupsPerMinute: 100000,
  lookupsPerMinute: 100000,
  bundlesPerPairPerHour: 100000,
  bundlesPerHour: 100000,
  submitsPerMinute: 100000,
  envelopesPerMinute: 1000000,
  uploadsPerHour: 100000,
  oneTimePrekeysPerTargetPerHour: 100000,
};

export async function startServer(options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sotto-test-'));
  const logs = [];
  const app = createApp({ dataDir, log: (line) => logs.push(line), ...options, limits: { ...RELAXED, ...options.limits } });
  const port = await app.listen(0);
  return {
    app,
    dataDir,
    logs,
    url: `http://127.0.0.1:${port}`,
    async close() {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export function uniqueName(prefix = 'user') {
  counter += 1;
  return `${prefix}_${process.pid}_${counter}`.slice(0, 20);
}

/** Registers a new account and starts an engine for it. */
export async function newClient(server, label, options = {}) {
  const username = uniqueName(label.toLowerCase());
  const db = await Db.open(`db-${username}`);
  const api = new Api(server.url);
  await prepareRegistration(db, { username, displayName: label, inviteCode: options.inviteCode });
  const account = await finishRegistration(db, api);
  return attach(server, db, label, options, account);
}

/** Starts an engine on an existing database (e.g. after a simulated restart). */
export async function attach(server, db, label, options = {}, account = null) {
  const api = new Api(server.url);
  const logs = [];
  const engine = new Engine({ db, api, log: (line) => logs.push(line) });
  const client = { label, db, api, engine, logs, account, id: null, username: null };
  if (options.start !== false) {
    await engine.start();
    client.account = engine.account;
    await waitFor(() => engine.state === 'online', `${label} online`);
  }
  client.id = client.account?.id ?? null;
  client.username = client.account?.username ?? null;
  return client;
}

/** Polls until fn returns something truthy. */
export async function waitFor(fn, what = 'condition', timeout = 8000) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`);
    }
    await sleep(15);
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** True once a client has nothing left to send. */
export async function idle(client) {
  return (await client.db.count('tasks')) === 0 && (await client.db.count('outbox')) === 0;
}

/** Waits until every given client has flushed its queues and nothing is in flight. */
export async function settle(...clients) {
  let quiet = 0;
  await waitFor(
    async () => {
      for (const c of clients) {
        if (!(await idle(c)) || c.engine.inbox.length > 0 || c.engine.draining) {
          quiet = 0;
          return false;
        }
      }
      quiet += 1;
      return quiet >= 6;
    },
    'queues to settle',
    15000,
  );
}

/** The user-visible texts of a conversation, in order. */
export async function texts(client, conv) {
  const all = await client.engine.messages(conv, 1000);
  return all.filter((m) => m.kind === 'msg').map((m) => (m.deleted ? '<deleted>' : (m.text ?? `<file ${m.att?.name}>`)));
}

/** The kinds of system notices in a conversation, in order. */
export async function notices(client, conv) {
  const all = await client.engine.messages(conv, 1000);
  return all.filter((m) => m.kind === 'sys').map((m) => m.sys.k);
}

export const direct = (other) => `d:${other.id}`;
