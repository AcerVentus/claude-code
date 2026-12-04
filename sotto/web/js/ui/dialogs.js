// Dialogs: new chat, new group, contact and group details, settings.

import { MAX_GROUP_MEMBERS } from '../../common/identity.js';
import { MIN_PASSPHRASE } from '../account.js';
import { avatar, confirmDialog, fill, h, icon, openDialog, saveFile, toast } from './dom.js';
import { errorText } from './format.js';

export function applyTheme(theme) {
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label', text: label }), input, hint ? h('span', { class: 'field-hint', text: hint }) : null);
}

function toggle(label, hint, checked, onChange) {
  const input = h('input', { type: 'checkbox', class: 'switch-input' });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked, input));
  return h(
    'label',
    { class: 'switch-row' },
    h('span', { class: 'switch-text' }, h('strong', { text: label }), hint ? h('span', { class: 'muted', text: hint }) : null),
    input,
    h('span', { class: 'switch', 'aria-hidden': 'true' }),
  );
}

/** Runs an async action from a button, with a busy state and inline error text. */
function guarded(button, errorEl, action) {
  return async (event) => {
    event?.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    if (errorEl) errorEl.textContent = '';
    try {
      await action();
    } catch (e) {
      if (errorEl) errorEl.textContent = errorText(e);
      else toast(errorText(e), 'error');
    } finally {
      button.disabled = false;
    }
  };
}

function sortedContacts(engine, filter = () => true) {
  return [...engine.contacts.values()]
    .filter((c) => !c.gone && filter(c))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function contactRow(contact, trailing) {
  return [
    avatar(contact.id, contact.avatarName ?? contact.displayName, 'sm'),
    h('span', { class: 'person-text' }, h('strong', { text: contact.displayName }), h('span', { class: 'muted', text: `@${contact.username}` })),
    trailing ?? null,
  ];
}

// ------------------------------------------------------------------ new chat

export function openNewChat(view) {
  const engine = view.engine;
  openDialog('New chat', (close) => {
    const input = h('input', { class: 'input', type: 'text', placeholder: 'username', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: '21', 'aria-label': 'Username' });
    const error = h('p', { class: 'form-error', role: 'alert' });
    const submit = h('button', { class: 'button button-primary', type: 'submit', text: 'Start chat' });
    const go = guarded(submit, error, async () => {
      const conv = await engine.startDirect(input.value);
      close();
      view.open(conv);
    });
    const known = sortedContacts(engine);
    setTimeout(() => input.focus(), 0);
    return [
      h(
        'form',
        { class: 'form', onsubmit: go },
        field('Find someone by their username', h('div', { class: 'input-row' }, h('span', { class: 'input-prefix', text: '@' }), input, submit), 'Ask them for their exact username. There is no public directory.'),
        error,
      ),
      known.length > 0 ? h('h3', { class: 'section-title', text: 'People you know' }) : null,
      h(
        'ul',
        { class: 'person-list' },
        known.map((c) =>
          h(
            'li',
            null,
            h(
              'button',
              {
                class: 'person',
                type: 'button',
                onclick: async () => {
                  const conv = await engine.openDirect(c.id);
                  close();
                  view.open(conv);
                },
              },
              contactRow(c),
            ),
          ),
        ),
      ),
    ];
  });
}

/** A checklist of contacts plus a way to add more by username. */
function memberPicker(engine, exclude = new Set(), chosen = new Set()) {
  const listEl = h('ul', { class: 'person-list' });
  const error = h('p', { class: 'form-error', role: 'alert' });
  const render = () => {
    const people = sortedContacts(engine, (c) => !exclude.has(c.id));
    fill(listEl, 
      ...(people.length === 0
        ? [h('li', { class: 'person-empty', text: 'Add people by username below.' })]
        : people.map((c) => {
            const box = h('input', { type: 'checkbox', class: 'check' });
            box.checked = chosen.has(c.id);
            box.addEventListener('change', () => (box.checked ? chosen.add(c.id) : chosen.delete(c.id)));
            return h('li', null, h('label', { class: 'person' }, contactRow(c, box)));
          })),
    );
  };
  const input = h('input', { class: 'input', type: 'text', placeholder: 'username', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: '21', 'aria-label': 'Add by username' });
  const addButton = h('button', { class: 'button', type: 'button', text: 'Add' });
  const add = guarded(addButton, error, async () => {
    if (!input.value.trim()) return;
    const contact = await engine.findUser(input.value);
    if (exclude.has(contact.id)) return;
    chosen.add(contact.id);
    input.value = '';
    render();
  });
  addButton.addEventListener('click', add);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') add(event);
  });
  render();
  return {
    chosen,
    el: [listEl, h('div', { class: 'input-row' }, h('span', { class: 'input-prefix', text: '@' }), input, addButton), error],
  };
}

export function openNewGroup(view) {
  const engine = view.engine;
  openDialog('New group', (close) => {
    const name = h('input', { class: 'input', type: 'text', placeholder: 'Group name', maxlength: '60', 'aria-label': 'Group name' });
    const picker = memberPicker(engine);
    const error = h('p', { class: 'form-error', role: 'alert' });
    const submit = h('button', { class: 'button button-primary', type: 'submit', text: 'Create group' });
    const go = guarded(submit, error, async () => {
      const conv = await engine.createGroup(name.value, [...picker.chosen]);
      close();
      view.open(conv);
    });
    setTimeout(() => name.focus(), 0);
    return h(
      'form',
      { class: 'form', onsubmit: go },
      field('Name', name),
      h('h3', { class: 'section-title', text: `Members (up to ${MAX_GROUP_MEMBERS})` }),
      picker.el,
      error,
      h('div', { class: 'dialog-actions' }, h('button', { class: 'button', type: 'button', onclick: close, text: 'Cancel' }), submit),
    );
  });
}

// -------------------------------------------------------------- contact info

export function openContactInfo(view, contactId) {
  const engine = view.engine;
  const body = h('div', { class: 'info' });
  let closeDialog = () => {};
  const render = async () => {
    const c = engine.contacts.get(contactId);
    if (!c) return;
    const numberFor = async (options) => {
      try {
        return (await engine.safetyNumber(contactId, options)).split(' ');
      } catch {
        return [];
      }
    };
    const groups = await numberFor();
    // With a key change pending, the number to compare is the one for the new key.
    const pendingGroups = c.keyChange ? await numberFor({ pending: true }) : [];
    fill(body, 
      h('div', { class: 'info-head' }, avatar(c.id, c.displayName, 'lg'), h('h3', { text: c.displayName }), h('p', { class: 'muted', text: `@${c.username}` })),
      c.gone ? h('p', { class: 'callout callout-warn', text: 'This account no longer exists.' }) : null,
      c.keyChange
        ? h(
            'div',
            { class: 'callout callout-danger' },
            h('strong', null, icon('alert', 16), ' Security key changed'),
            h('p', {
              text: `The server now reports a different security key for ${c.displayName}. Keys never change on their own in Sotto, so this may mean someone is trying to intercept your conversation. Before accepting, compare the number below with the safety number ${c.displayName} sees for you, in person or over a call.`,
            }),
            h('p', { class: 'small' }, h('strong', { text: 'Safety number with the new key' })),
            h('div', { class: 'safety', 'aria-label': 'Safety number with the new key' }, pendingGroups.map((g) => h('span', { text: g }))),
            h(
              'button',
              {
                class: 'button button-danger',
                type: 'button',
                onclick: async () => {
                  const ok = await confirmDialog('Accept the new key?', `Only do this if ${c.displayName} confirmed the change and the safety number with the new key matches theirs. Your next messages will be encrypted for the new key.`, { confirmLabel: 'Accept new key', danger: true });
                  if (ok) await engine.acceptKeyChange(c.id);
                },
              },
              'Accept new key',
            ),
          )
        : null,
      h('h3', { class: 'section-title' }, c.keyChange ? 'Safety number with the key you trusted' : 'Safety number'),
      h('div', { class: 'safety', 'aria-label': 'Safety number' }, groups.map((g) => h('span', { text: g }))),
      h('p', {
        class: 'muted small',
        text: `Compare this number with the one ${c.displayName} sees for you, in person or over a call. If they match, nobody is listening in.`,
      }),
      toggle('Marked as verified', 'You compared safety numbers with this person.', Boolean(c.verified), (on) => engine.setVerified(c.id, on)),
      toggle('Blocked', 'Messages from a blocked contact are discarded without notice.', Boolean(c.blocked), (on) => engine.setBlocked(c.id, on)),
      h(
        'div',
        { class: 'dialog-actions dialog-actions-start' },
        h(
          'button',
          {
            class: 'button button-danger-quiet',
            type: 'button',
            onclick: async () => {
              const ok = await confirmDialog('Delete this chat?', 'The conversation and its history will be removed from this device. The other person keeps their copy.', { confirmLabel: 'Delete chat', danger: true });
              if (!ok) return;
              await engine.deleteConversation(`d:${c.id}`);
              closeDialog();
            },
          },
          icon('trash', 16),
          ' Delete chat',
        ),
      ),
    );
  };
  const off = engine.on('contacts', render);
  closeDialog = openDialog('Contact', () => body, { onClose: off });
  render();
}

// ---------------------------------------------------------------- group info

export function openGroupInfo(view, convId) {
  const engine = view.engine;
  const body = h('div', { class: 'info' });
  let closeDialog = () => {};
  let shown = null;
  // What the user has typed or ticked survives a redraw.
  let draftName = null;
  const chosen = new Set();
  const render = async () => {
    const conv = await engine.conversation(convId);
    if (!conv || conv.hidden) {
      closeDialog();
      return;
    }
    const g = conv.group;
    // Events arrive for every chat; redraw only when this dialog's content changed.
    const people = [...engine.contacts.values()].map((c) => [c.id, c.displayName, c.username, Boolean(c.keyChange), Boolean(c.gone)]);
    const signature = JSON.stringify([g.v, g.name, g.members, g.admin, g.status, engine.account.displayName, people]);
    if (signature === shown) return;
    shown = signature;
    const active = g.status === 'active';
    const admin = active && g.admin === engine.me;
    const parts = [h('div', { class: 'info-head' }, avatar(g.id, g.name, 'lg', true), h('h3', { text: g.name }), h('p', { class: 'muted', text: active ? `${g.members.length} member${g.members.length === 1 ? '' : 's'}` : 'You are no longer a member' }))];

    if (admin) {
      const name = h('input', { class: 'input', type: 'text', maxlength: '60', 'aria-label': 'Group name' });
      name.value = draftName ?? g.name;
      name.addEventListener('input', () => {
        draftName = name.value;
      });
      const save = h('button', { class: 'button', type: 'submit', text: 'Rename' });
      const error = h('p', { class: 'form-error', role: 'alert' });
      const rename = async () => {
        await engine.renameGroup(convId, name.value);
        draftName = null;
      };
      parts.push(h('form', { class: 'form', onsubmit: guarded(save, error, rename) }, h('div', { class: 'input-row' }, name, save), error));
    }

    parts.push(h('h3', { class: 'section-title', text: 'Members' }));
    parts.push(
      h(
        'ul',
        { class: 'person-list' },
        g.members.map((id) => {
          const isMe = id === engine.me;
          const c = isMe ? { id, displayName: `${engine.account.displayName} (you)`, avatarName: engine.account.displayName, username: engine.account.username } : engine.contacts.get(id) ?? { id, displayName: 'Unknown', username: '…' };
          const trailing = h(
            'span',
            { class: 'person-trailing' },
            id === g.admin ? h('span', { class: 'tag', text: 'Admin' }) : null,
            !isMe && engine.contacts.get(id)?.keyChange ? h('span', { class: 'tag tag-danger', text: 'Key changed' }) : null,
            admin && !isMe
              ? h(
                  'button',
                  {
                    class: 'button button-small button-danger-quiet',
                    type: 'button',
                    onclick: async () => {
                      const ok = await confirmDialog('Remove from group?', `${c.displayName} will no longer receive messages sent to this group.`, { confirmLabel: 'Remove', danger: true });
                      if (ok) await engine.removeGroupMember(convId, id).catch((e) => toast(errorText(e), 'error'));
                    },
                  },
                  'Remove',
                )
              : null,
          );
          // The row's own button and the "Remove" button are siblings: a
          // button inside a button is invalid and would fire both.
          const row = contactRow(c);
          return h('li', { class: 'person-row' }, isMe ? h('div', { class: 'person' }, row) : h('button', { class: 'person', type: 'button', title: 'Contact details', onclick: () => engine.contacts.has(id) && openContactInfo(view, id) }, row), trailing);
        }),
      ),
    );

    if (admin) {
      for (const id of chosen) if (g.members.includes(id)) chosen.delete(id);
      const picker = memberPicker(engine, new Set(g.members), chosen);
      const addButton = h('button', { class: 'button button-primary', type: 'button', text: 'Add selected' });
      const error = h('p', { class: 'form-error', role: 'alert' });
      addButton.addEventListener(
        'click',
        guarded(addButton, error, async () => {
          if (chosen.size === 0) return;
          const ids = [...chosen];
          await engine.addGroupMembers(convId, ids);
          for (const id of ids) chosen.delete(id);
        }),
      );
      parts.push(h('h3', { class: 'section-title', text: 'Add people' }), picker.el, error, h('div', { class: 'dialog-actions' }, addButton));
      parts.push(h('p', { class: 'muted small', text: 'Someone who left or was removed cannot be added back to the same group; start a new group instead.' }));
    }

    parts.push(
      h(
        'div',
        { class: 'dialog-actions dialog-actions-start' },
        active
          ? h(
              'button',
              {
                class: 'button button-danger-quiet',
                type: 'button',
                onclick: async () => {
                  const ok = await confirmDialog('Leave this group?', admin && g.members.length > 1 ? 'You are the admin. The next member in the list will become admin when you leave.' : 'You will stop receiving messages from this group.', { confirmLabel: 'Leave group', danger: true });
                  if (ok) await engine.leaveGroup(convId);
                },
              },
              icon('exit', 16),
              ' Leave group',
            )
          : h(
              'button',
              {
                class: 'button button-danger-quiet',
                type: 'button',
                onclick: async () => {
                  const ok = await confirmDialog('Delete this chat?', 'The group and its history will be removed from this device.', { confirmLabel: 'Delete chat', danger: true });
                  if (!ok) return;
                  await engine.deleteConversation(convId);
                  closeDialog();
                },
              },
              icon('trash', 16),
              ' Delete chat',
            ),
      ),
    );
    fill(body, ...parts.flat());
  };
  const offs = [engine.on('conversations', render), engine.on('contacts', render)];
  closeDialog = openDialog('Group', () => body, { onClose: () => offs.forEach((off) => off()) });
  render();
}

// ------------------------------------------------------------------ settings

export function openSettings(view) {
  const engine = view.engine;
  openDialog(
    'Settings',
    () => {
      const a = engine.account;
      const s = engine.settings;

      const head = h('div', { class: 'info-head' });
      const renderHead = () => {
        const now = engine.account;
        fill(head, avatar(now.id, now.displayName, 'lg'), h('h3', { text: now.displayName }), h('p', { class: 'muted', text: `@${now.username}` }));
      };
      renderHead();

      const name = h('input', { class: 'input', type: 'text', maxlength: '40', 'aria-label': 'Display name' });
      name.value = a.displayName;
      const saveName = h('button', { class: 'button', type: 'submit', text: 'Save' });
      const nameError = h('p', { class: 'form-error', role: 'alert' });
      const nameForm = h(
        'form',
        {
          class: 'form',
          onsubmit: guarded(saveName, nameError, async () => {
            await engine.updateProfile({ displayName: name.value });
            renderHead();
            toast('Name updated');
          }),
        },
        field('Display name', h('div', { class: 'input-row' }, name, saveName), `Your username is @${a.username} and cannot be changed.`),
        nameError,
      );

      const theme = h('select', { class: 'input', 'aria-label': 'Theme' }, ['system', 'light', 'dark'].map((t) => h('option', { value: t, text: t[0].toUpperCase() + t.slice(1) })));
      theme.value = s.theme;
      theme.addEventListener('change', async () => {
        applyTheme(theme.value);
        await engine.updateSettings({ theme: theme.value });
      });

      const notifications = toggle('Notifications', 'Show a notification for new messages while Sotto is open in a background tab.', Boolean(s.notifications) && 'Notification' in window && Notification.permission === 'granted', async (on, input) => {
        if (on) {
          if (!('Notification' in window)) {
            input.checked = false;
            toast('This browser does not support notifications.', 'error');
            return;
          }
          const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
          if (permission !== 'granted') {
            input.checked = false;
            toast('Notifications are blocked in your browser settings.', 'error');
            return;
          }
        }
        await engine.updateSettings({ notifications: on });
      });

      const pass1 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'Passphrase', 'aria-label': 'Backup passphrase' });
      const pass2 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'Repeat passphrase', 'aria-label': 'Repeat backup passphrase' });
      const backupButton = h('button', { class: 'button', type: 'submit', text: 'Download backup' });
      const backupError = h('p', { class: 'form-error', role: 'alert' });
      const backupForm = h(
        'form',
        {
          class: 'form',
          onsubmit: guarded(backupButton, backupError, async () => {
            if (pass1.value.length < MIN_PASSPHRASE) {
              backupError.textContent = errorText({ code: 'weak-passphrase' });
              return;
            }
            if (pass1.value !== pass2.value) {
              backupError.textContent = 'The two passphrases do not match.';
              return;
            }
            const bytes = await engine.exportBackup(pass1.value);
            saveFile(bytes, `sotto-${a.username}-${new Date().toISOString().slice(0, 10)}.sotto-backup`);
            pass1.value = '';
            pass2.value = '';
            toast('Backup saved. Keep the file and the passphrase safe.');
          }),
        },
        h('div', { class: 'input-stack' }, pass1, pass2),
        backupError,
        h('div', { class: 'dialog-actions dialog-actions-start' }, backupButton),
      );

      const persisted = h('span', { class: 'muted small' });
      if (navigator.storage?.persisted) {
        navigator.storage.persisted().then((yes) => {
          persisted.textContent = yes
            ? 'This browser has agreed to keep Sotto’s data until you remove it.'
            : 'This browser may clear Sotto’s data when storage runs low or after long inactivity. Keep a backup.';
        });
      }

      const confirmName = h('input', { class: 'input', type: 'text', placeholder: a.username, autocomplete: 'off', autocapitalize: 'none', 'aria-label': 'Type your username to confirm' });
      const deleteButton = h('button', { class: 'button button-danger', type: 'submit', text: 'Delete my account' });
      const deleteError = h('p', { class: 'form-error', role: 'alert' });
      const deleteForm = h(
        'form',
        {
          class: 'form',
          onsubmit: guarded(deleteButton, deleteError, async () => {
            if (confirmName.value.trim().toLowerCase() !== a.username) {
              deleteError.textContent = 'Type your username exactly to confirm.';
              return;
            }
            await engine.deleteAccount();
            location.reload();
          }),
        },
        field('Type your username to confirm', confirmName),
        deleteError,
        h('div', { class: 'dialog-actions dialog-actions-start' }, deleteButton),
      );

      return [
        head,
        h('h3', { class: 'section-title', text: 'Profile' }),
        nameForm,
        h('h3', { class: 'section-title', text: 'Privacy' }),
        toggle('Read receipts', 'Let people see when you have read their messages. If off, you will not see theirs either.', s.readReceipts, (on) => engine.updateSettings({ readReceipts: on })),
        toggle('Online status', 'Let your contacts see when you are online. If off, you will not see theirs either.', s.sharePresence, async (on, input) => {
          try {
            await engine.updateProfile({ sharePresence: on });
          } catch (e) {
            input.checked = !on;
            toast(errorText(e), 'error');
          }
        }),
        h('h3', { class: 'section-title', text: 'Appearance' }),
        field('Theme', theme),
        notifications,
        h('h3', { class: 'section-title', text: 'Backup' }),
        h('p', {
          class: 'muted small',
          text: 'Your account lives only in this browser. A backup file lets you move it to another browser or device, or recover it if this one is lost. It contains your keys, contacts and message history (not attachments), encrypted with your passphrase. Restoring it elsewhere signs this browser out.',
        }),
        backupForm,
        persisted,
        h('h3', { class: 'section-title section-danger', text: 'Delete account' }),
        h('p', { class: 'muted small', text: 'Removes your account from the server and erases everything on this device. Your username can never be used again. People you talked to keep their copies of the conversations.' }),
        deleteForm,
      ];
    },
    { wide: true },
  );
}
