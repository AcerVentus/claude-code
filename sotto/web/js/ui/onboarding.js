// First run: create an account, or restore one from a backup file.

import { discardRegistration, finishRegistration, prepareRegistration, restoreBackup } from '../account.js';
import { ApiError } from '../api.js';
import { cleanDisplayName } from '../../common/identity.js';
import { fill, h, icon } from './dom.js';
import { errorText } from './format.js';

/**
 * @param {HTMLElement} root
 * @param {import('../db.js').Db} db
 * @param {import('../api.js').Api} api
 * @param {() => void} onDone called once an account exists in the database
 */
export async function showOnboarding(root, db, api, onDone) {
  let inviteRequired = false;
  try {
    inviteRequired = Boolean((await api.config()).inviteRequired);
  } catch {
    // The form still works; the server will say so if a code is needed.
  }

  const error = h('p', { class: 'form-error', role: 'alert' });
  const displayName = h('input', { class: 'input', type: 'text', maxlength: '40', autocomplete: 'name', placeholder: 'Ada Lovelace', required: true });
  const username = h('input', { class: 'input', type: 'text', maxlength: '20', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: 'ada_l', required: true });
  const invite = h('input', { class: 'input', type: 'text', autocomplete: 'off', placeholder: 'Invite code' });
  const create = h('button', { class: 'button button-primary button-wide', type: 'submit', text: 'Create account' });

  username.addEventListener('input', () => {
    const cleaned = username.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleaned !== username.value) username.value = cleaned;
  });

  const busy = (on, label) => {
    create.disabled = on;
    restoreButton.disabled = on;
    create.textContent = on && label ? label : 'Create account';
  };

  const submit = async (event) => {
    event.preventDefault();
    if (create.disabled) return;
    error.textContent = '';
    busy(true, 'Creating keys…');
    try {
      const wanted = { username: username.value.trim(), displayName: displayName.value, inviteCode: invite.value.trim() };
      const pending = await db.get('kv', 'pendingRegistration');
      const name = cleanDisplayName(wanted.displayName);
      if (pending && pending.username === wanted.username && name !== null) {
        // An earlier attempt for this username may have reached the server
        // without us hearing back. Retry with the same keys, not new ones.
        await db.put('kv', { ...pending, displayName: name, inviteCode: wanted.inviteCode }, 'pendingRegistration');
      } else {
        await prepareRegistration(db, wanted);
      }
      await finishRegistration(db, api);
      onDone();
    } catch (e) {
      // When the server clearly said no, the next attempt starts from scratch
      // with fresh keys. When we cannot tell whether it accepted (no answer,
      // or a server error), the keys are kept: the retry reuses them, and so
      // does the next page load.
      const unsure = e instanceof ApiError && e.transient;
      if (!unsure) await discardRegistration(db).catch(() => {});
      error.textContent = errorText(e);
      busy(false);
    }
  };

  const fileInput = h('input', { type: 'file', class: 'hidden', accept: '.sotto-backup,application/octet-stream' });
  const passphrase = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Backup passphrase' });
  const restoreError = h('p', { class: 'form-error', role: 'alert' });
  const fileName = h('span', { class: 'muted small', text: 'No file chosen' });
  const restoreButton = h('button', { class: 'button button-wide', type: 'submit', text: 'Restore account' });
  fileInput.addEventListener('change', () => {
    fileName.textContent = fileInput.files[0]?.name ?? 'No file chosen';
  });
  const restore = async (event) => {
    event.preventDefault();
    if (restoreButton.disabled) return;
    restoreError.textContent = '';
    const file = fileInput.files[0];
    if (!file) {
      restoreError.textContent = 'Choose your backup file first.';
      return;
    }
    busy(true);
    restoreButton.textContent = 'Restoring…';
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      await restoreBackup(db, api, bytes, passphrase.value);
      onDone();
    } catch (e) {
      restoreError.textContent = errorText(e);
      restoreButton.textContent = 'Restore account';
      busy(false);
    }
  };

  const restorePanel = h(
    'form',
    { class: 'form hidden', onsubmit: restore },
    h('p', { class: 'muted small', text: 'Restoring makes this browser the only place your account is active. Any other browser using it is signed out.' }),
    h('div', { class: 'input-row' }, h('button', { class: 'button', type: 'button', onclick: () => fileInput.click(), text: 'Choose backup file' }), fileName, fileInput),
    h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Passphrase' }), passphrase),
    restoreError,
    restoreButton,
  );

  const createPanel = h(
    'form',
    { class: 'form', onsubmit: submit },
    h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Your name' }), displayName, h('span', { class: 'field-hint', text: 'Shown to the people you talk to.' })),
    h(
      'label',
      { class: 'field' },
      h('span', { class: 'field-label', text: 'Username' }),
      h('div', { class: 'input-row' }, h('span', { class: 'input-prefix', text: '@' }), username),
      h('span', { class: 'field-hint', text: 'How people find you. 3–20 lowercase letters, digits or underscores. It cannot be changed later.' }),
    ),
    inviteRequired ? h('label', { class: 'field' }, h('span', { class: 'field-label', text: 'Invite code' }), invite) : null,
    error,
    create,
  );

  const switcher = h('button', { class: 'link', type: 'button' });
  let restoring = false;
  const showMode = () => {
    createPanel.classList.toggle('hidden', restoring);
    restorePanel.classList.toggle('hidden', !restoring);
    switcher.textContent = restoring ? 'Create a new account instead' : 'I have a backup to restore';
  };
  switcher.addEventListener('click', () => {
    restoring = !restoring;
    showMode();
  });
  showMode();

  // A registration that was started but never confirmed: offer to finish it.
  const unfinished = await db.get('kv', 'pendingRegistration');
  if (unfinished) {
    username.value = unfinished.username;
    displayName.value = unfinished.displayName;
    invite.value = unfinished.inviteCode ?? '';
  }

  fill(root, 
    h(
      'div',
      { class: 'welcome' },
      h(
        'div',
        { class: 'welcome-card' },
        h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, icon('lock', 26)), h('h1', { text: 'Sotto' })),
        h('p', { class: 'welcome-lead', text: 'Private messaging that stays between you and the people you talk to.' }),
        createPanel,
        restorePanel,
        h('p', { class: 'welcome-switch' }, switcher),
        h(
          'ul',
          { class: 'welcome-points' },
          h('li', null, icon('shield', 16), 'Messages and files are end-to-end encrypted. The server cannot read them.'),
          h('li', null, icon('lock', 16), 'Your keys are created in this browser and never leave it. No phone number, email or password.'),
          h('li', null, icon('download', 16), 'Because of that, only a backup can recover your account. Make one in Settings.'),
        ),
      ),
    ),
  );
  displayName.focus();
}

/** A full-screen message with optional actions, for states the app cannot continue from. */
export function showBlocker(root, { title, text, actions = [] }) {
  fill(root, 
    h(
      'div',
      { class: 'welcome' },
      h(
        'div',
        { class: 'welcome-card' },
        h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, icon('lock', 26)), h('h1', { text: 'Sotto' })),
        h('h2', { class: 'blocker-title', text: title }),
        h('p', { class: 'welcome-lead', text }),
        h(
          'div',
          { class: 'blocker-actions' },
          actions.map((a) => h('button', { class: `button ${a.danger ? 'button-danger' : 'button-primary'} button-wide`, type: 'button', onclick: a.onClick, text: a.label })),
        ),
      ),
    ),
  );
}
