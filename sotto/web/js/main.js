// Boot: make sure only one tab runs the account, then show onboarding or the app.

import { discardRegistration, finishRegistration } from './account.js';
import { Api, ApiError } from './api.js';
import { Db } from './db.js';
import { Engine } from './engine.js';
import { AppView } from './ui/app.js';
import { applyTheme } from './ui/dialogs.js';
import { confirmDialog } from './ui/dom.js';
import { showBlocker, showOnboarding } from './ui/onboarding.js';

const root = document.getElementById('app');

/**
 * Two tabs sharing one database would both advance the same encryption
 * state. A Web Lock makes sure only one tab is ever live; the other waits
 * until the user explicitly moves the session over.
 * @returns {Promise<(handler: () => Promise<void>) => void>} registers what to do when another tab takes over
 */
async function becomeTheOnlyTab() {
  if (!navigator.locks || typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel('sotto-tabs');
  let release = null;
  let onTakeover = async () => {};

  const hold = (lock, resolve) => {
    if (!lock) {
      resolve(false);
      return undefined;
    }
    resolve(true);
    return new Promise((done) => {
      release = done;
    });
  };
  const immediate = await new Promise((resolve) => {
    navigator.locks.request('sotto-app', { ifAvailable: true }, (lock) => hold(lock, resolve));
  });
  if (!immediate) {
    await new Promise((proceed) => {
      showBlocker(root, {
        title: 'Sotto is open in another tab',
        text: 'To keep your messages in order, Sotto runs in one tab at a time.',
        actions: [{ label: 'Use Sotto here', onClick: proceed }],
      });
    });
    showBlocker(root, { title: 'Moving over…', text: 'Waiting for the other tab to finish what it is doing.' });
    channel.postMessage('takeover');
    await new Promise((resolve) => {
      navigator.locks.request('sotto-app', (lock) => hold(lock, resolve));
    });
  }
  channel.onmessage = async (event) => {
    if (event.data !== 'takeover' || !release) return;
    const done = release;
    release = null;
    try {
      await onTakeover();
    } finally {
      showBlocker(root, {
        title: 'Sotto moved to another tab',
        text: 'You can close this tab, or bring Sotto back here.',
        actions: [{ label: 'Use Sotto here', onClick: () => location.reload() }],
      });
      done();
    }
  };
  return (handler) => {
    onTakeover = handler;
  };
}

/** Erasing is final: the keys in this browser are the account. Ask first. */
async function eraseAfterConfirming(engine, db) {
  const ok = await confirmDialog(
    'Erase everything in this browser?',
    'Your keys and your message history here will be deleted for good. Without a backup file they cannot be recovered.',
    { confirmLabel: 'Erase', danger: true },
  );
  if (ok) await eraseAndRestart(engine, db);
}

async function eraseAndRestart(engine, db) {
  try {
    if (engine) await engine.wipe();
    else await db.destroy();
  } finally {
    location.reload();
  }
}

async function run() {
  if (!window.isSecureContext || !globalThis.crypto?.subtle || !window.indexedDB) {
    showBlocker(root, {
      title: 'This page cannot run securely',
      text: 'Sotto needs a modern browser and a secure (https) connection. If you run the server yourself, open it on localhost or put it behind HTTPS.',
    });
    return;
  }

  const setTakeover = await becomeTheOnlyTab();
  let db;
  try {
    db = await Db.open();
  } catch {
    showBlocker(root, {
      title: 'Storage is unavailable',
      text: 'Sotto keeps your keys and messages in this browser. Private browsing modes and some privacy settings block that storage.',
    });
    return;
  }
  const api = new Api();
  setTakeover(async () => db.close());

  let account = await db.get('kv', 'account');
  if (!account && (await db.get('kv', 'pendingRegistration'))) {
    try {
      account = await finishRegistration(db, api);
    } catch (e) {
      if (e instanceof ApiError && !e.transient) await discardRegistration(db).catch(() => {});
    }
  }
  if (!account) {
    applyTheme('system');
    await showOnboarding(root, db, api, () => location.reload());
    return;
  }

  // Ask the browser not to evict our database under storage pressure.
  navigator.storage?.persist?.().catch(() => {});

  const engine = new Engine({ db, api, log: (line) => console.warn(`[sotto] ${line}`) });
  let view = null;
  setTakeover(async () => {
    view?.destroy();
    await engine.stop();
    db.close();
  });

  engine.on('state', (state) => {
    if (state === 'superseded') {
      view?.destroy();
      showBlocker(root, {
        title: 'This account moved to another device',
        text: 'A backup of this account was restored somewhere else, so this browser has been signed out. Your messages here are no longer up to date.',
        actions: [{ label: 'Erase data in this browser', danger: true, onClick: () => eraseAfterConfirming(engine, db) }],
      });
    } else if (state === 'deleted') {
      view?.destroy();
      showBlocker(root, {
        title: 'This account no longer exists',
        text: 'The server says it does not know this account. It may have been deleted, or the server may have been reset or be having trouble. Your keys and messages are still in this browser: try again before giving up on them.',
        actions: [
          { label: 'Try again', onClick: () => location.reload() },
          { label: 'Erase data in this browser', danger: true, onClick: () => eraseAfterConfirming(engine, db) },
        ],
      });
    } else if (state === 'replaced') {
      document.getElementById('replaced')?.remove();
      const bar = document.createElement('div');
      bar.id = 'replaced';
      bar.className = 'replaced';
      const text = document.createElement('span');
      text.textContent = 'Sotto is connected from another window or device with the same data.';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button button-primary';
      button.textContent = 'Reconnect here';
      button.addEventListener('click', () => {
        bar.remove();
        engine.reconnect();
      });
      bar.append(text, button);
      document.body.append(bar);
    }
  });

  window.addEventListener('offline', () => engine.networkLost());
  window.addEventListener('online', () => engine.networkBack());

  await engine.start();
  applyTheme(engine.settings.theme);
  view = new AppView(engine, root);
  view.mount();
  // Handy for debugging from the browser console; holds no extra privileges.
  window.sotto = { engine, view };
}

run().catch((e) => {
  console.error(e);
  showBlocker(root, {
    title: 'Sotto could not start',
    text: 'Something unexpected went wrong while starting. Reloading the page usually helps.',
    actions: [{ label: 'Reload', onClick: () => location.reload() }],
  });
});
