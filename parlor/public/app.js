'use strict';

(() => {
  const $ = (id) => document.getElementById(id);

  // Present when Parlor runs inside its desktop or Android app rather than a
  // browser tab. The app rings natively and keeps the server address.
  const shell = window.parlorShell || null;
  let shellState = 'idle';

  function setShell(next, name, video) {
    if (!shell || next === shellState) return;
    shellState = next;
    try {
      shell.callState(next, name, Boolean(video));
    } catch {
      /* an older app build without this hook */
    }
  }

  function tellShell(c) {
    const next = !c ? 'idle' : c.phase === 'incoming' ? 'incoming' : 'active';
    setShell(next, c ? `${c.peer.displayName}${c.peer.guest ? ' (guest)' : ''}` : '', c && c.video);
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const state = {
    me: null,
    contacts: [],
    incoming: [],
    outgoing: [],
    iceServers: [],
    vapidPublicKey: null,
    online: new Set(),
    editing: false,
    call: null,
    link: null, // my own call link token
    publicUrl: '',
    host: null, // when I am a guest: the person whose link I opened
  };

  // Set when the page was opened from someone's call link (/j/<token>).
  let joinToken = (/^\/j\/([\w-]{16,64})$/.exec(location.pathname) || [])[1] || null;

  // ------------------------------------------------------------------ dom

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    node.append(...children.filter(Boolean));
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `#i-${name}`);
    svg.append(use);
    return svg;
  }

  function setIcon(button, name) {
    button.querySelector('use').setAttribute('href', `#i-${name}`);
  }

  function paintAvatar(node, user) {
    let hash = 0;
    for (const ch of user.username) hash = (hash * 31 + ch.charCodeAt(0)) % 360;
    const words = user.displayName.trim().split(/\s+/);
    const initials = (words[0][0] || '') + (words.length > 1 ? words[words.length - 1][0] : '');
    node.textContent = initials.toUpperCase();
    node.style.setProperty('--hue', hash);
  }

  function toast(message, { sticky = false } = {}) {
    const node = el('div', { class: 'toast' }, el('span', { text: message }));
    const remove = () => node.remove();
    if (sticky) {
      const close = el('button', { type: 'button', 'aria-label': 'Dismiss', onclick: remove }, icon('x'));
      node.append(close);
    } else {
      setTimeout(remove, 4500);
    }
    $('toasts').append(node);
  }

  // ------------------------------------------------------------------ api

  async function api(path, body) {
    const res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    let data = {};
    try {
      data = await res.json();
    } catch {
      /* empty or non-JSON body */
    }
    if (!res.ok) {
      const err = new Error(data.error || 'Something went wrong.');
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  function applyState(data) {
    state.me = data.user;
    state.contacts = data.contacts;
    state.incoming = data.incoming;
    state.outgoing = data.outgoing;
    state.iceServers = data.iceServers;
    state.vapidPublicKey = data.vapidPublicKey;
    state.link = data.link;
    state.hasPassword = data.hasPassword !== false;
    state.roomGuest = Boolean(data.roomGuest);
    state.roomLocked = Boolean(data.roomLocked);
    if (!state.roomLocked) $('fieldRoomPassHome').hidden = true;
    state.admin = Boolean(data.admin);
    state.relayOnly = Boolean(data.relayOnly);
    state.publicUrl = data.publicUrl;
    state.host = data.host;
    state.online = new Set(data.contacts.filter((c) => c.online).map((c) => c.id));
    renderHome();
  }

  async function refresh() {
    try {
      applyState(await api('/api/me'));
      return true;
    } catch (err) {
      if (err.status === 401) {
        if (joinToken || (state.me && state.me.guest && !state.roomGuest)) {
          state.me = null; // a guest visit that has expired
          showJoin();
        } else {
          showAuth();
        }
      }
      return false;
    }
  }

  // ----------------------------------------------------------------- auth

  // A host can hand out a link that carries the invite code (…/#invite=CODE),
  // so people they invite never have to type it. The part after # is not sent
  // to the server or to anything in between as part of the address.
  const inviteFromLink = new URLSearchParams(location.hash.slice(1)).get('invite') || '';
  if (inviteFromLink) history.replaceState(null, '', location.pathname + location.search);

  let authMode = inviteFromLink ? 'join' : 'login';

  // Three ways in:
  //   join      a name and the invite code, nothing else
  //   login     username and password
  //   register  an account with a username and password
  function setAuthMode(mode) {
    // Joining with just a name is offered where the server has an invite code.
    if (mode === 'join' && !state.inviteRequired) mode = inviteFromLink ? 'register' : 'login';
    authMode = mode;
    const join = mode === 'join';
    const register = mode === 'register';
    $('tabJoin').hidden = !state.inviteRequired;
    $('tabJoin').setAttribute('aria-selected', String(join));
    $('tabLogin').setAttribute('aria-selected', String(mode === 'login'));
    $('tabRegister').setAttribute('aria-selected', String(register));
    $('fieldDisplayName').hidden = !(join || register);
    $('fieldUsername').hidden = join;
    $('fieldPassword').hidden = join;
    // Always shown when it is needed, filled in if the link carried it, so a
    // wrong or mistyped code can be seen and corrected.
    $('fieldInvite').hidden = !((join || register) && state.inviteRequired);
    if (inviteFromLink && !$('inviteCode').value) $('inviteCode').value = inviteFromLink;
    $('authNote').hidden = !join;
    $('authNote').textContent = 'No account needed. Enter your name and the invite code, and you are in on this device.';
    $('password').autocomplete = register ? 'new-password' : 'current-password';
    $('authSubmit').textContent = join ? 'Join' : register ? 'Create account' : 'Sign in';
    $('authError').hidden = true;
  }

  function showAuth(mode = authMode) {
    state.me = null;
    closeSocket();
    $('home').hidden = true;
    $('join').hidden = true;
    $('auth').hidden = false;
    $('roomEntry').hidden = !state.roomMax;
    // The room's password is not in the link, so it is always typed.
    $('fieldRoomPass').hidden = !state.roomLocked;
    $('roomNote').textContent = state.roomLocked
      ? 'Enter the room password and you are talking with everyone who is in it. No account needed.'
      : 'One click and you are talking with everyone who is in it. No account, nothing to set up.';
    $('fieldRoomCode').hidden = !state.inviteRequired || Boolean(inviteFromLink);
    $('roomError').hidden = true;
    $('shellBar').hidden = !shell;
    $('shellHost').textContent = location.host;
    setAuthMode(mode);
  }

  function showHome() {
    $('auth').hidden = true;
    $('join').hidden = true;
    $('home').hidden = false;
    $('insecureBanner').hidden = window.isSecureContext;
    connect();
    updateNotifyCard();
  }

  $('btnChangeServer').addEventListener('click', () => {
    try {
      shell.changeServer();
    } catch {
      /* not running inside the app */
    }
  });

  $('tabJoin').addEventListener('click', () => setAuthMode('join'));
  $('tabLogin').addEventListener('click', () => setAuthMode('login'));
  $('tabRegister').addEventListener('click', () => setAuthMode('register'));

  $('authForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('authSubmit');
    button.disabled = true;
    $('authError').hidden = true;
    try {
      if (authMode === 'join') {
        applyState(await api('/api/quick-join', { name: $('displayName').value, inviteCode: $('inviteCode').value }));
        toast(`You're in as @${state.me.username}.`);
      } else {
        const body = { username: $('username').value, password: $('password').value };
        if (authMode === 'register') {
          body.displayName = $('displayName').value;
          body.inviteCode = $('inviteCode').value;
        }
        applyState(await api(authMode === 'register' ? '/api/register' : '/api/login', body));
      }
      $('password').value = '';
      if (joinToken) await connectThroughLink();
      showHome();
    } catch (err) {
      $('authError').textContent = err.message;
      $('authError').hidden = false;
    } finally {
      button.disabled = false;
    }
  });

  $('btnLogout').addEventListener('click', async () => {
    try {
      const sub = await currentPushSubscription();
      if (sub) {
        await api('/api/push/unsubscribe', { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
    } catch {
      /* signing out matters more than tidying up push */
    }
    await api('/api/logout', {}).catch(() => {});
    if (state.call) hangUp();
    showAuth('login');
  });

  // ----------------------------------------------------- joining by link
  //
  // Opening someone's call link needs no account: type a name, press call.

  let joinHost = null;

  function showJoin(error) {
    closeSocketIfSignedOut();
    $('auth').hidden = true;
    $('home').hidden = true;
    $('join').hidden = false;
    const host = joinHost || state.host;
    if (joinHost) state.host = state.host && state.host.id === joinHost.id ? state.host : null;
    $('joinTitle').textContent = host ? `Call ${host.displayName}` : 'Join a call';
    $('joinLede').textContent = host
      ? `${host.displayName} invited you to talk on Parlor. No account or app needed.`
      : '';
    $('joinForm').hidden = !host;
    $('joinError').textContent = error || '';
    $('joinError').hidden = !error;
    $('joinSignIn').hidden = !joinToken;
    if (!$('joinName').value) {
      try {
        $('joinName').value = (state.me && state.me.guest && state.me.displayName) || localStorage.getItem('parlor-guest-name') || '';
      } catch {
        /* storage is optional */
      }
    }
  }

  function closeSocketIfSignedOut() {
    if (!state.me) closeSocket();
  }

  // A signed-in person who opens a call link is simply connected to its owner.
  async function connectThroughLink() {
    try {
      const before = state.contacts.length;
      applyState(await api(`/api/join/${joinToken}`, {}));
      if (joinHost && state.contacts.length > before) {
        toast(`You and ${joinHost.displayName} are now connected.`);
      } else if (joinHost && state.outgoing.some((u) => u.id === joinHost.id)) {
        toast(`Request sent to ${joinHost.displayName}. You can call each other once they accept.`, { sticky: true });
      }
    } catch (err) {
      toast(err.message);
    }
    joinToken = null;
    history.replaceState(null, '', '/');
  }

  function socketReady() {
    return new Promise((resolve) => {
      const started = Date.now();
      const check = () => {
        if (wsOpen()) resolve(true);
        else if (Date.now() - started > 10000) resolve(false);
        else setTimeout(check, 100);
      };
      check();
    });
  }

  async function guestCall(video) {
    const name = $('joinName').value.trim();
    if (!name) {
      $('joinError').textContent = 'Enter your name so they know who is calling.';
      $('joinError').hidden = false;
      $('joinName').focus();
      return;
    }
    $('joinError').hidden = true;
    const buttons = [$('joinVideo'), $('joinVoice')];
    for (const button of buttons) button.disabled = true;
    try {
      // Reuse an earlier guest visit only if it was to this same person.
      const alreadyIn = state.me && state.me.guest && state.me.displayName === name && state.host &&
        (!joinHost || joinHost.id === state.host.id);
      if (!alreadyIn) {
        if (!joinToken) throw new Error('Open the call link again to place a new call.');
        applyState(await api(`/api/join/${joinToken}`, { name }));
        try {
          localStorage.setItem('parlor-guest-name', name);
        } catch {
          /* storage is optional */
        }
      }
      connect();
      if (!(await socketReady())) throw new Error("Couldn't reach the server. Check your connection and try again.");
      await startCall(state.host, video);
    } catch (err) {
      $('joinError').textContent = err.message;
      $('joinError').hidden = false;
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  }

  $('joinForm').addEventListener('submit', (event) => {
    event.preventDefault();
    guestCall(true);
  });
  $('joinVoice').addEventListener('click', () => guestCall(false));
  $('joinSignIn').addEventListener('click', () => showAuth('login'));

  // -------------------------------------------------------------- account

  $('passwordForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const note = $('passwordNote');
    try {
      const first = !state.hasPassword;
      await api('/api/password', { current: $('currentPassword').value, next: $('newPassword').value });
      $('currentPassword').value = '';
      $('newPassword').value = '';
      note.textContent = first
        ? `Password set. You can now sign in on other devices as @${state.me.username}.`
        : 'Password changed. Your other devices have been signed out.';
      await refresh();
    } catch (err) {
      note.textContent = err.message;
    }
    note.hidden = false;
  });

  $('btnLogoutAll').addEventListener('click', async () => {
    if (!window.confirm('Sign out on every device, including this one?')) return;
    if (state.call) hangUp();
    await api('/api/logout-all', {}).catch(() => {});
    showAuth('login');
  });

  // -------------------------------------------------------- administrator
  //
  // Shown only to the administrator: every account, and the log of calls.

  const when = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');

  function lasted(call) {
    if (!call.answeredAt) return '';
    const seconds = Math.max(0, Math.round((call.endedAt - call.answeredAt) / 1000));
    return seconds >= 60 ? `${Math.floor(seconds / 60)} min ${seconds % 60} s` : `${seconds} s`;
  }

  const OUTCOMES = {
    answered: 'answered',
    missed: 'not answered',
    declined: 'declined',
    cancelled: 'cancelled by the caller',
    disconnected: 'connection lost',
  };

  async function loadAdmin() {
    try {
      renderAdmin(await api('/api/admin/overview'));
    } catch (err) {
      toast(err.message);
    }
  }

  async function adminDo(path, body, question) {
    if (question && !window.confirm(question)) return;
    try {
      const result = await api(path, body);
      if (result.user) applyState(result);
    } catch (err) {
      toast(err.message);
    }
    loadAdmin();
  }

  function renderAdmin(data) {
    const online = data.accounts.filter((u) => u.online).length;
    const inRoom = `${data.room && data.room.length ? `In the room: ${data.room.map((p) => p.name).join(', ')}.` : 'Nobody is in the room.'} ${
      data.roomLocked ? 'The room has a password.' : 'The room has no password: anyone who can open this server can join it.'
    }`;
    $('adminSummary').textContent = `${data.accounts.length} accounts, ${online} online. ${data.inProgress.length} call${data.inProgress.length === 1 ? '' : 's'} in progress. ${inRoom} ${data.guests} guest${data.guests === 1 ? '' : 's'} right now.`;

    $('adminAccounts').replaceChildren(
      ...data.accounts.map((u) => {
        const facts = [
          u.online ? 'online now' : `last seen ${when(u.lastSeen)}`,
          `joined ${when(u.createdAt)}`,
          `${u.contacts} contact${u.contacts === 1 ? '' : 's'}`,
        ];
        if (u.admin) facts.push('administrator');
        if (!u.hasPassword) facts.push('no password (joined with the invite code)');
        const item = el(
          'li',
          { 'data-user': u.username },
          el('div', { class: 'row-name', text: `${u.displayName} (@${u.username})` }),
          el('div', { class: 'row-sub', text: facts.join(' · ') }),
        );
        if (u.id === state.me.id) return item;

        const actions = el('div', { class: 'admin-actions' });
        const showButtons = () => {
          actions.replaceChildren(
            u.isContact ? null : el('button', { class: 'btn', type: 'button', text: 'Add to my contacts', onclick: () => adminDo('/api/admin/contact', { userId: u.id }) }),
            el('button', { class: 'btn', type: 'button', text: 'Set password', onclick: askPassword }),
            el('button', { class: 'btn', type: 'button', text: 'Sign out', onclick: () => adminDo('/api/admin/signout', { userId: u.id }, `Sign ${u.displayName} out on all their devices?`) }),
            el('button', { class: 'btn danger-text', type: 'button', text: 'Remove', onclick: () => adminDo('/api/admin/remove', { userId: u.id }, `Remove ${u.displayName}'s account for good? They disappear from everyone's contacts.`) }),
          );
        };
        // Typed in place: some of the apps have no pop-up to ask with.
        const askPassword = () => {
          const input = el('input', { type: 'text', 'aria-label': `New password for ${u.displayName}`, placeholder: 'New password, 8 or more characters', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
          actions.replaceChildren(
            input,
            el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: () => adminDo('/api/admin/password', { userId: u.id, next: input.value }) }),
            el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: showButtons }),
          );
          input.focus();
        };
        showButtons();
        item.append(actions);
        return item;
      }),
    );

    $('adminNoCalls').hidden = data.calls.length > 0;
    $('adminCalls').replaceChildren(
      ...data.calls.map((call) => {
        const facts = call.room
          ? ['In the room', lasted(call), when(call.at)]
          : [call.video ? 'Video' : 'Voice', OUTCOMES[call.outcome] || call.outcome, lasted(call), when(call.at)];
        if (call.guest) facts.push(call.room ? 'guest' : 'caller was a call-link guest');
        return el(
          'li',
          {},
          el('div', { class: 'row-name', text: call.room ? `${call.fromName || 'Guest'} → the room` : `${call.fromName || call.fromUser} → ${call.toName || call.toUser}` }),
          el('div', { class: 'row-sub', text: facts.filter(Boolean).join(' · ') }),
        );
      }),
    );
  }

  $('adminCard').addEventListener('toggle', () => {
    if ($('adminCard').open) loadAdmin();
  });
  $('btnAdminRefresh').addEventListener('click', loadAdmin);

  // ----------------------------------------------------------------- home

  function linkUrl() {
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    const base = local && state.publicUrl ? state.publicUrl : location.origin;
    return `${base}/j/${state.link}`;
  }

  function renderLink() {
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && !state.publicUrl;
    $('linkOn').hidden = !state.link;
    $('btnCreateLink').hidden = Boolean(state.link);
    $('linkUrl').textContent = state.link ? linkUrl() : '';
    $('btnShareLink').hidden = !navigator.share;
    $('linkLocalNote').hidden = !(state.link && local);
  }

  async function changeLink(action) {
    try {
      applyState(await api('/api/link', { action }));
    } catch (err) {
      toast(err.message);
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = el('textarea', { readonly: '' });
      area.value = text;
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
  }

  $('btnCreateLink').addEventListener('click', () => changeLink('create'));
  $('btnResetLink').addEventListener('click', () => {
    if (window.confirm('Replace your call link? The old one will stop working for everyone who has it.')) changeLink('create');
  });
  $('btnDisableLink').addEventListener('click', () => {
    if (window.confirm('Turn off your call link? Nobody will be able to call you with it.')) changeLink('disable');
  });
  $('btnCopyLink').addEventListener('click', async () => {
    await copyText(linkUrl());
    toast('Call link copied.');
  });
  $('btnShareLink').addEventListener('click', () => {
    navigator.share({ title: 'Call me on Parlor', text: `Call ${state.me.displayName} on Parlor`, url: linkUrl() }).catch(() => {});
  });

  function renderHome() {
    if (!state.me || state.me.guest) return;
    renderLink();
    // Someone who joined with only the invite code has no password yet.
    $('adminCard').hidden = !state.admin;
    $('fieldCurrentPassword').hidden = !state.hasPassword;
    $('btnPassword').textContent = state.hasPassword ? 'Change password' : 'Set a password';
    $('passwordHelp').hidden = state.hasPassword;
    $('passwordHelp').textContent = `You joined with the invite code, so you are signed in on this device only. Set a password to sign in elsewhere as @${state.me.username}.`;
    $('meName').textContent = state.me.displayName;
    $('meUsername').textContent = `@${state.me.username}`;

    const requests = $('requests');
    requests.replaceChildren(
      ...state.incoming.map((user) => {
        const avatar = el('div', { class: 'avatar' });
        paintAvatar(avatar, user);
        return el(
          'li',
          { class: 'row' },
          avatar,
          el(
            'div',
            { class: 'row-text' },
            el('div', { class: 'row-name', text: user.displayName }),
            el('div', { class: 'row-sub', text: `@${user.username} wants to connect` }),
          ),
          el(
            'div',
            { class: 'row-actions' },
            el('button', { class: 'icon-btn plain', type: 'button', 'aria-label': `Decline ${user.displayName}`, onclick: () => respond(user, false) }, icon('x')),
            el('button', { class: 'icon-btn', type: 'button', 'aria-label': `Accept ${user.displayName}`, onclick: () => respond(user, true) }, icon('check')),
          ),
        );
      }),
      ...state.outgoing.map((user) => {
        const avatar = el('div', { class: 'avatar' });
        paintAvatar(avatar, user);
        return el(
          'li',
          { class: 'row' },
          avatar,
          el(
            'div',
            { class: 'row-text' },
            el('div', { class: 'row-name', text: user.displayName }),
            el('div', { class: 'row-sub', text: `@${user.username} · waiting for them to accept` }),
          ),
          el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', onclick: () => removeContact(user, false) }),
        );
      }),
    );
    $('requestsSection').hidden = !requests.children.length;

    const sorted = [...state.contacts].sort((a, b) => {
      const diff = Number(state.online.has(b.id)) - Number(state.online.has(a.id));
      return diff || a.displayName.localeCompare(b.displayName);
    });
    $('contacts').replaceChildren(
      ...sorted.map((user) => {
        const online = state.online.has(user.id);
        const avatar = el('div', { class: `avatar${online ? ' online' : ''}` });
        paintAvatar(avatar, user);
        const actions = state.editing
          ? el('button', { class: 'btn quiet', type: 'button', text: 'Remove', onclick: () => removeContact(user, true) })
          : el(
              'div',
              { class: 'row-actions' },
              el('button', { class: 'icon-btn', type: 'button', 'aria-label': `Voice call ${user.displayName}`, onclick: () => startCall(user, false) }, icon('phone')),
              el('button', { class: 'icon-btn', type: 'button', 'aria-label': `Video call ${user.displayName}`, onclick: () => startCall(user, true) }, icon('video')),
            );
        return el(
          'li',
          { class: 'row', 'data-user': user.username },
          avatar,
          el(
            'div',
            { class: 'row-text' },
            el('div', { class: 'row-name', text: user.displayName }),
            el('div', { class: 'row-sub', text: `@${user.username} · ${online ? 'online' : 'offline'}` }),
          ),
          actions,
        );
      }),
    );
    $('emptyContacts').hidden = state.contacts.length > 0;
    $('btnEdit').hidden = state.contacts.length === 0;
    $('btnEdit').textContent = state.editing ? 'Done' : 'Edit';
  }

  $('btnEdit').addEventListener('click', () => {
    state.editing = !state.editing;
    renderHome();
  });

  $('addForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('addUsername');
    try {
      const before = state.contacts.length;
      applyState(await api('/api/contacts/request', { username: input.value }));
      toast(state.contacts.length > before ? 'You are now connected.' : 'Request sent.');
      input.value = '';
    } catch (err) {
      toast(err.message);
    }
  });

  async function respond(user, accept) {
    try {
      applyState(await api('/api/contacts/respond', { userId: user.id, accept }));
    } catch (err) {
      toast(err.message);
      refresh();
    }
  }

  async function removeContact(user, confirmFirst) {
    if (confirmFirst && !window.confirm(`Remove ${user.displayName} from your contacts? You won't be able to call each other.`)) return;
    try {
      applyState(await api('/api/contacts/remove', { userId: user.id }));
      if (!state.contacts.length) state.editing = false;
      renderHome();
    } catch (err) {
      toast(err.message);
    }
  }

  // ------------------------------------------------------------ websocket

  let ws = null;
  let backoff = 1000;
  let reconnectTimer = null;

  const wsOpen = () => ws && ws.readyState === WebSocket.OPEN;

  function send(msg) {
    if (wsOpen()) ws.send(JSON.stringify(msg));
  }

  function connect() {
    clearTimeout(reconnectTimer);
    if (!state.me || ws) return;
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${scheme}://${location.host}/ws`);
    ws = socket;
    // Each connection keeps its own timers, so an old one that is slow to die
    // can never switch off the checks on its replacement.
    let pingTimer = null;
    let pongTimer = null;
    let over = false;

    const closed = () => {
      if (over) return;
      over = true;
      clearInterval(pingTimer);
      clearTimeout(pongTimer);
      if (ws !== socket) return;
      ws = null;
      if (state.call) state.call.linked = false;
      if (!state.me) return;
      $('offlineBanner').hidden = false;
      // A refused handshake looks like any other drop, so check the session.
      reconnectTimer = setTimeout(async () => {
        await refresh();
        if (state.me) connect();
      }, backoff);
      backoff = Math.min(backoff * 2, 15000);
    };

    socket.onopen = () => {
      backoff = 1000;
      $('offlineBanner').hidden = true;
      send({ type: 'visibility', visible: document.visibilityState === 'visible' });
      while (unsentEnds.length) send({ type: 'end', callId: unsentEnds.shift() });
      if (room && room.joined) rejoinRoom();
      const c = state.call;
      // A call that is under way has to be reclaimed on the new connection
      // before anything more can be sent for it.
      if (c && c.rang && c.phase !== 'incoming') send({ type: 'resume', callId: c.id });
      else if (c) c.linked = true;
      pingTimer = setInterval(() => {
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send(JSON.stringify({ type: 'ping' }));
        clearTimeout(pongTimer);
        // No answer: the link is dead. Don't wait for the browser to notice.
        pongTimer = setTimeout(() => {
          closed();
          socket.close();
        }, 10000);
      }, 20000);
    };

    socket.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'pong') return clearTimeout(pongTimer);
      if (ws === socket) onServerMessage(msg);
    };

    socket.onclose = closed;
  }

  function closeSocket() {
    clearTimeout(reconnectTimer);
    const socket = ws;
    ws = null;
    if (socket) socket.close();
  }

  document.addEventListener('visibilitychange', () => {
    const visible = document.visibilityState === 'visible';
    send({ type: 'visibility', visible });
    if (visible) {
      if (state.me && !wsOpen()) {
        backoff = 1000;
        connect();
      }
      if (state.call) holdWakeLock();
      if (shell && state.call && state.call.phase === 'incoming') ring.start('incoming');
    }
  });

  // Closing the tab or the app mid-call hangs up, so the other person is not left waiting.
  window.addEventListener('pagehide', () => {
    if (state.call) hangUp();
    if (room) leaveRoom();
  });

  window.addEventListener('online', () => {
    backoff = 1000;
    connect();
  });

  function onServerMessage(msg) {
    const c = state.call;
    switch (msg.type) {
      case 'hello':
        state.online = new Set(msg.online);
        renderHome();
        if (msg.incoming) onIncoming(msg.incoming);
        else if (c && c.phase === 'incoming') endLocal(c);
        break;
      case 'presence':
        if (msg.online) state.online.add(msg.userId);
        else state.online.delete(msg.userId);
        renderHome();
        break;
      case 'contacts-changed':
        refresh();
        break;
      case 'incoming':
        onIncoming(msg.call);
        break;
      case 'ringing':
        if (c && c.id === msg.callId) {
          c.peerOnline = msg.online;
          renderCall();
        }
        break;
      case 'accepted':
        if (c && c.id === msg.callId) onAccepted(c);
        break;
      case 'resumed':
        if (c && c.id === msg.callId) {
          if (c.phase === 'outgoing' && msg.state === 'active') onAccepted(c);
          // Back in touch: deliver what could not be sent while offline, and
          // repeat our camera and microphone state in case that was lost.
          c.linked = true;
          flushSignals(c);
          if (c.pc) announceMedia(c);
        }
        break;
      case 'ended':
        if (c && c.id === msg.callId) onEnded(c, msg.reason);
        break;
      case 'signal':
        if (c && c.id === msg.callId) queueSignal(c, msg.data);
        break;
      default:
        if (typeof msg.type === 'string' && msg.type.startsWith('room')) onRoomMessage(msg);
    }
  }

  // ---------------------------------------------------------------- media

  const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const videoConstraints = (facing) => ({
    facingMode: facing,
    width: { ideal: 1280 },
    height: { ideal: 720 },
  });

  async function getStream(constraints) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return null;
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch {
      return null;
    }
  }

  // Ask for what the call needs, but still connect with whatever we can get:
  // a call where only one side has a working camera is better than no call.
  async function acquireMedia(c) {
    const local = new MediaStream();
    let got = await getStream({ audio: AUDIO, video: c.video ? videoConstraints(c.facing) : false });
    if (!got && c.video) {
      got = await getStream({ audio: AUDIO });
      if (got) toast('Camera unavailable — joining with audio only.');
    }
    if (!got) {
      toast("Microphone unavailable — check this site's permissions. They won't hear you.", { sticky: true });
    } else {
      for (const track of got.getTracks()) local.addTrack(track);
    }
    if (state.call !== c) {
      stopStream(local);
      return false;
    }
    c.localStream = local;
    c.micOn = local.getAudioTracks().length > 0;
    c.camOn = local.getVideoTracks().length > 0;
    $('selfVideo').srcObject = local;
    renderCall();
    return true;
  }

  function stopStream(stream) {
    if (stream) for (const track of stream.getTracks()) track.stop();
  }

  // ----------------------------------------------------------- encryption
  //
  // WebRTC always encrypts audio and video between the two devices. What it
  // cannot know by itself is whether the other end really is your contact:
  // the two devices learn each other's encryption fingerprints through the
  // server, so whoever controls that path could swap them and sit in the
  // middle. To rule that out, every device has its own signing key that never
  // leaves it. Each side signs its fingerprints, the other side checks the
  // signature before connecting, and remembers the key for next time. A call
  // whose setup was altered on the way is refused.

  const e2ee = (() => {
    const CURVE = { name: 'ECDSA', namedCurve: 'P-256' };
    const SIGNING = { name: 'ECDSA', hash: 'SHA-256' };
    const memory = new Map(); // used when the browser won't give us storage
    let dbPromise = null;

    function db() {
      if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
          const open = indexedDB.open('parlor-e2ee', 1);
          open.onupgradeneeded = () => open.result.createObjectStore('kv');
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
      }
      return dbPromise;
    }

    async function load(key) {
      // Whatever this page saved last wins, including when the browser let us
      // read storage but refused the write.
      if (memory.has(key)) return memory.get(key);
      try {
        const store = (await db()).transaction('kv').objectStore('kv');
        return await new Promise((resolve, reject) => {
          const get = store.get(key);
          get.onsuccess = () => resolve(get.result);
          get.onerror = () => reject(get.error);
        });
      } catch {
        return undefined;
      }
    }

    async function save(key, value) {
      memory.set(key, value);
      try {
        const tx = (await db()).transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } catch {
        /* kept in memory for this session */
      }
    }

    const toBase64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));
    const fromBase64 = (text) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));

    async function thumbprint(jwk) {
      const bytes = new TextEncoder().encode(`P-256|${jwk.x}|${jwk.y}`);
      return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    }

    // This device's key for this account. The private half is created as
    // non-extractable: not even this page can read it out, only sign with it.
    async function identity(userId) {
      const name = `identity:${userId}`;
      let saved = await load(name);
      if (!saved || !saved.privateKey || !saved.publicJwk) {
        const pair = await crypto.subtle.generateKey(CURVE, false, ['sign', 'verify']);
        const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
        saved = { privateKey: pair.privateKey, publicJwk: { x: jwk.x, y: jwk.y } };
        await save(name, saved);
      }
      return saved;
    }

    // The certificate fingerprints a session description commits to. Browsers
    // differ in how forgiving their own parsers are, so this one is strict: any
    // line that so much as mentions a fingerprint must be exactly in the
    // standard form, or the whole description is refused. That way nothing can
    // be slipped past this check that a browser would still act on.
    function fingerprints(sdp) {
      const found = new Set();
      for (const line of String(sdp).split(/\r\n|\n|\r/)) {
        if (!/fingerprint/i.test(line)) continue;
        const match = /^a=fingerprint:(sha-(?:1|224|256|384|512)) ((?:[0-9A-Fa-f]{2}:)+[0-9A-Fa-f]{2})$/.exec(line);
        if (!match) return null;
        found.add(`${match[1]} ${match[2].toUpperCase()}`);
      }
      return found.size ? [...found].sort() : null;
    }

    // Exactly what a signature vouches for: these fingerprints, from this
    // person to that person, for this one call.
    function statement(callId, fromId, toId, prints) {
      return new TextEncoder().encode(JSON.stringify(['parlor-e2ee-v1', callId, fromId, toId, prints]));
    }

    async function sign(callId, myId, peerId, sdp) {
      const prints = fingerprints(sdp);
      if (!prints) throw new Error('This browser produced a call description without a usable fingerprint.');
      const me = await identity(myId);
      const signature = await crypto.subtle.sign(SIGNING, me.privateKey, statement(callId, myId, peerId, prints));
      return { key: me.publicJwk, sig: toBase64(signature) };
    }

    const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

    // Checks that the description's fingerprints were signed with the key that
    // came with it. Returns that key (and the fingerprints it vouched for), or
    // null. Whether the key belongs to the right person is a separate question:
    // see lookup().
    async function verify(callId, myId, peerId, sdp, auth) {
      try {
        const prints = fingerprints(sdp);
        if (!prints || !auth || !auth.key || typeof auth.sig !== 'string') return null;
        const jwk = { kty: 'EC', crv: 'P-256', x: String(auth.key.x), y: String(auth.key.y) };
        const key = await crypto.subtle.importKey('jwk', jwk, CURVE, false, ['verify']);
        const valid = await crypto.subtle.verify(SIGNING, key, fromBase64(auth.sig), statement(callId, peerId, myId, prints));
        if (!valid) return null;
        const thumb = await thumbprint(jwk);
        return { thumb, key: hex(thumb), prints };
      } catch {
        return null;
      }
    }

    // The keys this device has seen for each contact: { contactId: { key: { verified } } }.
    async function pinsOf(myId) {
      const pins = (await load(`pins:${myId}`)) || {};
      for (const [peerId, entry] of Object.entries(pins)) {
        if (Array.isArray(entry)) pins[peerId] = Object.fromEntries(entry.map((key) => [key, { verified: false }]));
      }
      return pins;
    }

    // What this device knows about a key a contact is presenting:
    //   verified  the two people compared the safety code for it
    //   seen      used on earlier calls, never compared
    //   first     nothing is known about this contact yet
    //   changed   the contact is known, but under different keys
    async function lookup(myId, peerId, key) {
      const known = (await pinsOf(myId))[peerId] || {};
      if (Object.prototype.hasOwnProperty.call(known, key)) return known[key].verified ? 'verified' : 'seen';
      return Object.keys(known).length ? 'changed' : 'first';
    }

    async function remember(myId, peerId, key, verified) {
      const pins = await pinsOf(myId);
      const known = pins[peerId] || {};
      known[key] = { verified: verified || Boolean(known[key] && known[key].verified) };
      pins[peerId] = Object.fromEntries(Object.entries(known).slice(-20));
      await save(`pins:${myId}`, pins);
    }

    // After connecting, ask the browser which certificate the other end really
    // presented and compare it with what was signed. true or false when the
    // browser can tell us, null when it cannot.
    async function remoteCertMatches(pc, prints) {
      try {
        const stats = await pc.getStats();
        for (const report of stats.values()) {
          if (report.type !== 'transport' || !report.remoteCertificateId) continue;
          const cert = stats.get(report.remoteCertificateId);
          if (!cert || !cert.fingerprint || !cert.fingerprintAlgorithm) continue;
          const algorithm = String(cert.fingerprintAlgorithm).toLowerCase();
          if (!prints.some((print) => print.startsWith(`${algorithm} `))) continue;
          return prints.includes(`${algorithm} ${String(cert.fingerprint).toUpperCase()}`);
        }
      } catch {
        /* not available in this browser */
      }
      return null;
    }

    // Twenty digits per key (about 66 bits), ordered so both people see the same forty.
    function digits(thumb) {
      const groups = [];
      for (let i = 0; i < 4; i += 1) {
        const n = ((thumb[i * 4] << 24) | (thumb[i * 4 + 1] << 16) | (thumb[i * 4 + 2] << 8) | thumb[i * 4 + 3]) >>> 0;
        groups.push(String(n % 100000).padStart(5, '0'));
      }
      return groups;
    }

    async function safetyCode(myId, peerThumb) {
      const mine = digits(await thumbprint((await identity(myId)).publicJwk)).join(' ');
      const theirs = digits(peerThumb).join(' ');
      return [mine, theirs].sort().join(' ');
    }

    return { sign, verify, lookup, remember, remoteCertMatches, safetyCode };
  })();

  // ---------------------------------------------------------------- calls

  const RING_GIVE_UP_MS = 60000;

  // Older iPhones have no crypto.randomUUID.
  function newCallId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function newCall(fields) {
    return {
      id: null,
      peer: null,
      video: true,
      role: 'caller',
      phase: 'outgoing', // outgoing | incoming | connecting | active
      rang: false,
      peerOnline: true,
      pc: null,
      polite: false,
      makingOffer: false,
      ignoreOffer: false,
      senders: {},
      localStream: null,
      remoteStream: null,
      remoteMedia: { audio: true, video: false },
      secure: null, // set once the other device's signature checks out
      micOn: false,
      camOn: false,
      facing: 'user',
      status: '',
      startedAt: 0,
      timers: {},
      chain: Promise.resolve(),
      outbox: Promise.resolve(),
      linked: true, // false while the server connection is down
      unsent: [], // connection messages waiting for it to come back
      ...fields,
    };
  }

  async function startCall(peer, video) {
    if (state.call || room) return;
    if (!window.isSecureContext) return toast('Calls need HTTPS. Open Parlor through its public link.');
    if (!wsOpen()) return toast('Still connecting to the server — try again in a moment.');
    const c = newCall({ id: newCallId(), peer, video, role: 'caller', phase: 'outgoing' });
    state.call = c;
    showCall(c);
    if (!(await acquireMedia(c))) return;
    if (!wsOpen()) return endLocal(c, 'The connection to the server dropped. Try again in a moment.');
    c.rang = true;
    send({ type: 'call', callId: c.id, to: peer.id, video });
    ring.start('outgoing');
    // The server gives up after 45 seconds; this covers the case where its
    // message saying so never reaches us.
    c.timers.ring = setTimeout(() => hangUp(`${peer.displayName} didn't answer.`), RING_GIVE_UP_MS);
  }

  function onIncoming(info) {
    if (room) return; // in the room: the server already told the caller we are busy
    const mine = state.call;
    let callBack = false;
    if (mine) {
      if (mine.id === info.id || mine.phase !== 'outgoing') return; // this same call, or we are busy
      // We were dialling at the very moment this call came in. The server only
      // lets one of the two go ahead, and it is theirs: drop ours and show it.
      callBack = mine.peer.id === info.peer.id;
      hangUp();
    }
    const c = newCall({ id: info.id, peer: info.peer, video: info.video, role: 'callee', phase: 'incoming', rang: true });
    state.call = c;
    showCall(c);
    c.timers.ring = setTimeout(() => endLocal(c, `Missed call from ${info.peer.displayName}.`, { sticky: true }), RING_GIVE_UP_MS);
    // Both people called each other: just connect them.
    if (callBack) return acceptCall();
    // Hidden inside the app, the app's own notification does the ringing.
    if (!shell || document.visibilityState === 'visible') ring.start('incoming');
  }

  async function acceptCall() {
    const c = state.call;
    if (!c || c.phase !== 'incoming') return;
    if (!wsOpen()) return toast('Reconnecting to the server — try again in a moment.');
    clearTimeout(c.timers.ring);
    ring.stop();
    c.phase = 'connecting';
    renderCall();
    // Answer first so the caller stops ringing, then get the camera. Their
    // offer waits in the queue until our side is ready.
    let ready;
    c.chain = new Promise((resolve) => {
      ready = resolve;
    });
    send({ type: 'accept', callId: c.id });
    closeCallNotifications();
    if (!(await acquireMedia(c))) return;
    createPeer(c, true);
    announceMedia(c);
    ready();
  }

  function onAccepted(c) {
    if (c.phase !== 'outgoing') return;
    clearTimeout(c.timers.ring);
    ring.stop();
    c.phase = 'connecting';
    createPeer(c, false);
    const audio = c.localStream.getAudioTracks()[0];
    const video = c.localStream.getVideoTracks()[0];
    // Always negotiate both directions for both kinds, so either side can
    // switch a camera or mic on later without renegotiating.
    c.senders.audio = c.pc.addTransceiver(audio || 'audio', { direction: 'sendrecv' }).sender;
    c.senders.video = c.pc.addTransceiver(video || 'video', { direction: 'sendrecv' }).sender;
    announceMedia(c);
    renderCall();
  }

  function createPeer(c, polite) {
    const pc = new RTCPeerConnection({
      iceServers: state.iceServers,
      iceTransportPolicy: state.relayOnly ? 'relay' : 'all',
    });
    c.pc = pc;
    c.polite = polite;
    c.remoteStream = new MediaStream();
    // The caller sets up the direct line for "I hung up" now, so it is part of
    // the first offer; the answering side joins it when that offer arrives.
    if (!polite) openControl(c);

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) post(c, () => ({ candidate }));
    };

    pc.onnegotiationneeded = async () => {
      try {
        c.makingOffer = true;
        await pc.setLocalDescription();
        sendDescription(c);
      } catch (err) {
        console.error(err);
      } finally {
        c.makingOffer = false;
      }
    };

    pc.ontrack = ({ track }) => {
      c.remoteStream.addTrack(track);
      const video = $('remoteVideo');
      if (video.srcObject !== c.remoteStream) video.srcObject = c.remoteStream;
      video.play().catch(() => {});
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') pc.restartIce();
    };

    pc.onconnectionstatechange = () => {
      if (state.call !== c) return;
      const s = pc.connectionState;
      if (s === 'connected') {
        clearTimeout(c.timers.connect);
        clearTimeout(c.timers.fail);
        c.timers.fail = null;
        c.status = '';
        confirmCertificate(c);
        if (c.phase !== 'active') {
          c.phase = 'active';
          c.startedAt = Date.now();
          c.timers.tick = setInterval(renderTimer, 1000);
        }
      } else if (s === 'disconnected' || s === 'failed') {
        c.status = 'Reconnecting…';
        if (!c.timers.fail) {
          c.timers.fail = setTimeout(() => hangUp('The connection was lost.'), 25000);
        }
      }
      renderCall();
    };

    // Generous at first: the other person may still be answering a camera or
    // microphone prompt. Tightened once their side has actually responded.
    armConnectTimer(c, 90000);
  }

  // Hanging up is announced twice: through the server, and straight to the
  // other device over this channel, which rides on the call's own encrypted
  // connection. If the server path is down at that moment, the other person is
  // still told at once instead of watching "Reconnecting…" until a timeout.
  function openControl(c) {
    if (c.control) return;
    try {
      c.control = c.pc.createDataChannel('control', { negotiated: true, id: 0 });
    } catch {
      return; // the call works without it; hang-up then relies on the server alone
    }
    c.control.onmessage = (event) => {
      if (event.data === 'bye') peerHungUp(c);
    };
    // The channel closing while we are still on the call means the other side
    // shut its end: they hung up, or closed the page.
    c.control.onclose = () => {
      if (c.phase === 'active') peerHungUp(c);
    };
  }

  function peerHungUp(c) {
    if (state.call !== c) return;
    sendEnd(c.id); // make sure the server frees both of us, even if their message to it was lost
    endLocal(c, `${c.peer.displayName} ended the call.`);
  }

  // "This call is over", to the server. If the connection is down right now it
  // is sent as soon as it is back, so nobody is left marked as busy.
  const unsentEnds = [];

  function sendEnd(callId) {
    if (wsOpen()) send({ type: 'end', callId });
    else unsentEnds.push(callId);
  }

  function armConnectTimer(c, ms) {
    clearTimeout(c.timers.connect);
    c.timers.connect = setTimeout(() => {
      hangUp("Couldn't connect the call. One of you may be on a network that blocks direct connections — the host can fix this by adding a TURN relay.");
    }, ms);
  }

  // The signature covered the fingerprints in the call description. This asks
  // the browser which certificate the other end actually used and makes sure
  // it is one of those.
  async function confirmCertificate(c) {
    if (!c.secure) return;
    const matches = await e2ee.remoteCertMatches(c.pc, c.secure.prints);
    if (matches === false && state.call === c) hangUp(blockedMessage(c), { sticky: true });
  }

  const blockedMessage = (c) =>
    `Call blocked. Parlor couldn't confirm that this call is encrypted end to end with ${c.peer.displayName}, so it was not connected.`;

  // While the server connection is down, connection messages wait here and go
  // out, in order, once the server confirms we are back on the call.
  function sendSignal(c, data) {
    if (wsOpen() && c.linked) send({ type: 'signal', callId: c.id, data });
    else if (c.unsent.length < 300) c.unsent.push(data);
  }

  function flushSignals(c) {
    while (c.unsent.length && wsOpen()) send({ type: 'signal', callId: c.id, data: c.unsent.shift() });
  }

  // Connection messages leave in the order they were produced. Signing a
  // description takes a moment, and the network candidates that follow it
  // must not overtake it: the other side cannot use them until it has it.
  function post(c, make) {
    c.outbox = c.outbox
      .then(make)
      .then((data) => {
        if (state.call === c) sendSignal(c, data);
      })
      .catch((err) => console.error(err));
  }

  function sendDescription(c) {
    const description = c.pc.localDescription;
    post(c, async () => ({
      description,
      auth: await e2ee.sign(c.id, state.me.id, c.peer.id, description.sdp),
    }));
  }

  // Refuses to go any further unless the description was signed, by one
  // consistent device, and that device is one this person is prepared to trust.
  async function verifyPeer(c, data) {
    const proof = await e2ee.verify(c.id, state.me.id, c.peer.id, data.description.sdp, data.auth);
    if (state.call !== c) return false;
    if (!proof || (c.secure && c.secure.key !== proof.key)) {
      hangUp(blockedMessage(c), { sticky: true });
      return false;
    }
    if (c.secure) {
      c.secure.prints = proof.prints;
      return true;
    }

    const temporary = c.peer.guest || state.me.guest;
    let trust = temporary ? 'guest' : await e2ee.lookup(state.me.id, c.peer.id, proof.key);
    const code = await e2ee.safetyCode(state.me.id, proof.thumb);
    if (state.call !== c) return false;

    if (trust === 'changed') {
      // A known contact under an unknown key: a new device, or an impostor.
      // Nothing is connected until the person decides.
      const proceed = await askAboutNewKey(c, code);
      if (state.call !== c) return false;
      if (!proceed) {
        hangUp('Call ended before connecting.');
        return false;
      }
      trust = 'accepted';
    }
    if (trust === 'first' || trust === 'accepted') await e2ee.remember(state.me.id, c.peer.id, proof.key, false);
    if (state.call !== c) return false;
    c.secure = { key: proof.key, prints: proof.prints, trust, code };
    renderCall();
    return true;
  }

  function askAboutNewKey(c, code) {
    const name = c.peer.displayName;
    clearTimeout(c.timers.connect);
    $('keyWarningBody').textContent = `${name} is calling from a device this one has not seen before. That happens when someone gets a new phone or computer, reinstalls, or clears their browser. It is also what an attempt to listen in would look like.`;
    $('keyWarningHow').textContent = `If you continue, compare this code with ${name} before saying anything private. It must be identical on both screens.`;
    $('keyWarningCode').replaceChildren(...code.split(' ').map((group) => el('span', { text: group })));
    $('keyWarning').hidden = false;
    return new Promise((resolve) => {
      c.answerKeyWarning = (proceed) => {
        c.answerKeyWarning = null;
        $('keyWarning').hidden = true;
        if (proceed && state.call === c) armConnectTimer(c, 30000);
        resolve(proceed);
      };
    });
  }

  $('btnKeyContinue').addEventListener('click', () => {
    if (state.call && state.call.answerKeyWarning) state.call.answerKeyWarning(true);
  });
  $('btnKeyHangUp').addEventListener('click', () => {
    if (state.call && state.call.answerKeyWarning) state.call.answerKeyWarning(false);
  });

  // The two people compared the code and it matched.
  $('btnVerify').addEventListener('click', async () => {
    const c = state.call;
    if (!c || !c.secure || c.secure.trust === 'guest') return;
    await e2ee.remember(state.me.id, c.peer.id, c.secure.key, true);
    c.secure.trust = 'verified';
    renderCall();
  });

  function announceMedia(c) {
    sendSignal(c, { media: { audio: c.micOn, video: c.camOn } });
  }

  // Signals are handled strictly one at a time, in arrival order.
  function queueSignal(c, data) {
    c.chain = c.chain.then(() => handleSignal(c, data)).catch((err) => console.error(err));
  }

  async function handleSignal(c, data) {
    if (state.call !== c || !data) return;
    if (data.media) {
      c.remoteMedia = { audio: Boolean(data.media.audio), video: Boolean(data.media.video) };
      renderCall();
      return;
    }
    const pc = c.pc;
    if (!pc) return;

    if (data.description) {
      const desc = data.description;
      // Verify first: it can take a while (it may ask the person a question),
      // and the collision check must look at the state as it is afterwards.
      if (!(await verifyPeer(c, data))) return;
      const collision = desc.type === 'offer' && (c.makingOffer || pc.signalingState !== 'stable');
      c.ignoreOffer = !c.polite && collision;
      if (c.ignoreOffer) return;
      await pc.setRemoteDescription(desc);
      if (c.phase !== 'active') armConnectTimer(c, 30000);
      if (desc.type === 'offer') {
        openControl(c);
        await attachLocalTracks(c);
        await pc.setLocalDescription();
        sendDescription(c);
      }
    } else if (data.candidate) {
      try {
        await pc.addIceCandidate(data.candidate);
      } catch (err) {
        if (!c.ignoreOffer) throw err;
      }
    }
  }

  // The answering side adopts the transceivers the caller's offer created.
  async function attachLocalTracks(c) {
    for (const transceiver of c.pc.getTransceivers()) {
      const kind = transceiver.receiver.track.kind;
      if (c.senders[kind] && c.senders[kind] !== transceiver.sender) continue;
      c.senders[kind] = transceiver.sender;
      transceiver.direction = 'sendrecv';
      const track = c.localStream.getTracks().find((t) => t.kind === kind) || null;
      if (transceiver.sender.track !== track) await transceiver.sender.replaceTrack(track);
    }
  }

  function hangUp(message, options) {
    const c = state.call;
    if (!c) return;
    if (c.rang) sendEnd(c.id);
    try {
      if (c.control && c.control.readyState === 'open') {
        c.control.send('bye');
        c.sayingBye = true; // give it a moment to leave before the connection is closed
      }
    } catch {
      /* the server message still goes out */
    }
    endLocal(c, message, options);
  }

  function onEnded(c, reason) {
    const name = c.peer.displayName;
    const missed = `Missed call from ${name}.`;
    const messages = {
      caller: {
        declined: `${name} declined.`,
        busy: `${name} is on another call.`,
        'busy-self': 'You are already on a call on another device.',
        unavailable: state.me && state.me.guest
          ? `${name} can't be reached right now. Try again a little later.`
          : `${name} can't be reached right now. They need Parlor open, or notifications turned on.`,
        missed: `${name} didn't answer.`,
        hangup: `${name} ended the call.`,
        disconnected: 'Call ended — the connection was lost.',
        lost: 'Call ended — the connection was lost.',
      },
      callee: {
        cancelled: missed,
        missed,
        hangup: `${name} ended the call.`,
        disconnected: c.phase === 'incoming' ? missed : 'Call ended — the connection was lost.',
        lost: 'Call ended — the connection was lost.',
      },
    };
    const message = messages[c.role][reason];
    endLocal(c, message, { sticky: message === missed });
  }

  function endLocal(c, message, options) {
    if (state.call !== c) return;
    state.call = null;
    ring.stop();
    for (const timer of Object.values(c.timers)) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    if (c.pc) {
      const pc = c.pc;
      pc.onconnectionstatechange = null;
      if (c.sayingBye) setTimeout(() => pc.close(), 300);
      else pc.close();
    }
    stopStream(c.localStream);
    $('remoteVideo').srcObject = null;
    $('selfVideo').srcObject = null;
    $('call').hidden = true;
    $('securePanel').hidden = true;
    $('keyWarning').hidden = true;
    if (c.answerKeyWarning) c.answerKeyWarning(false);
    tellShell(null);
    releaseWakeLock();
    closeCallNotifications();
    if (message) toast(message, options);
  }

  // -------------------------------------------------------- call controls

  async function toggleMic() {
    const c = state.call;
    if (!c || !c.localStream) return;
    let track = c.localStream.getAudioTracks()[0];
    if (!track) {
      if (c.gettingMic) return;
      c.gettingMic = true;
      const got = await getStream({ audio: AUDIO }).finally(() => {
        c.gettingMic = false;
      });
      if (state.call !== c) return stopStream(got);
      if (!got) return toast("Can't use the microphone. Check this site's permissions.");
      track = got.getAudioTracks()[0];
      c.localStream.addTrack(track);
      if (c.senders.audio) await c.senders.audio.replaceTrack(track);
      c.micOn = true;
    } else {
      c.micOn = !c.micOn;
      track.enabled = c.micOn;
    }
    announceMedia(c);
    renderCall();
  }

  async function setCamera(c, on, facing = c.facing) {
    if (c.switchingCamera) return; // a second tap while the first is still being carried out
    c.switchingCamera = true;
    try {
      await changeCamera(c, on, facing);
    } finally {
      c.switchingCamera = false;
    }
  }

  async function changeCamera(c, on, facing) {
    const old = c.localStream.getVideoTracks()[0];
    if (old) {
      // Stopping the track (not just disabling it) turns the camera light off.
      old.stop();
      c.localStream.removeTrack(old);
    }
    let track = null;
    if (on) {
      const got = await getStream({ video: videoConstraints(facing) });
      if (state.call !== c) return stopStream(got);
      if (got) {
        track = got.getVideoTracks()[0];
        c.localStream.addTrack(track);
        c.facing = facing;
      } else {
        toast("Can't use the camera. Check this site's permissions.");
      }
    }
    if (c.senders.video) await c.senders.video.replaceTrack(track);
    c.camOn = Boolean(track);
    announceMedia(c);
    renderCall();
  }

  $('btnMic').addEventListener('click', toggleMic);
  $('btnCam').addEventListener('click', () => {
    const c = state.call;
    if (c && c.localStream) setCamera(c, !c.camOn);
  });
  $('btnFlip').addEventListener('click', () => {
    const c = state.call;
    if (c && c.localStream && c.camOn) setCamera(c, true, c.facing === 'user' ? 'environment' : 'user');
  });
  $('btnHang').addEventListener('click', () => hangUp());
  $('btnSecure').addEventListener('click', async () => {
    const c = state.call;
    if (!c) return;
    $('securePanel').hidden = false;
    $('secureCipher').textContent = await describeCipher(c);
  });
  $('btnSecureClose').addEventListener('click', () => {
    $('securePanel').hidden = true;
  });
  $('btnDecline').addEventListener('click', () => hangUp());
  $('btnAccept').addEventListener('click', acceptCall);

  // What the live connection actually negotiated, read from the browser.
  async function describeCipher(c) {
    try {
      const stats = await c.pc.getStats();
      for (const report of stats.values()) {
        if (report.type === 'transport' && report.dtlsState === 'connected') {
          const tls = report.tlsVersion === 'FEFD' ? 'DTLS 1.2' : report.tlsVersion === 'FEFC' ? 'DTLS 1.3' : 'DTLS';
          return [tls, report.srtpCipher, report.dtlsCipher].filter(Boolean).join(' · ');
        }
      }
    } catch {
      /* stats are optional */
    }
    return '';
  }

  // -------------------------------------------------------------- call ui

  let cameraCount = 0;

  // Your own preview takes the shape of your camera's picture: tall on a phone
  // held upright, wide on a laptop, and it follows when a phone is turned.
  function fitSelfView() {
    const video = $('selfVideo');
    if (!video.videoWidth || !video.videoHeight) return;
    const wide = video.videoWidth >= video.videoHeight;
    video.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
    // Give the longer side its limit and let the other follow from the shape.
    video.style.width = wide ? 'min(34vw, 200px)' : 'auto';
    video.style.height = wide ? 'auto' : 'min(34vh, 220px)';
  }
  $('selfVideo').addEventListener('loadedmetadata', fitSelfView);
  $('selfVideo').addEventListener('resize', fitSelfView);

  async function countCameras() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      cameraCount = devices.filter((d) => d.kind === 'videoinput').length;
    } catch {
      cameraCount = 0;
    }
  }

  function showCall(c) {
    paintAvatar($('callAvatar'), c.peer);
    $('callName').textContent = c.peer.displayName;
    $('callTopName').textContent = c.peer.displayName;
    $('callTimer').textContent = '';
    $('call').hidden = false;
    holdWakeLock();
    renderCall();
  }

  function renderCall() {
    const c = state.call;
    if (!c) return;
    const root = $('call');
    root.dataset.phase = c.phase;
    tellShell(c);

    const kind = c.video ? 'video' : 'voice';
    let status = c.status;
    if (c.phase === 'incoming') status = `Incoming ${kind} call${c.peer.guest ? ' · guest using your call link' : ''}`;
    else if (c.phase === 'outgoing') status = c.peerOnline ? 'Ringing…' : 'Calling… their device will ring if notifications are on';
    else if (c.phase === 'connecting') status = 'Connecting…';
    else if (!status && !c.remoteMedia.video) status = c.remoteMedia.audio ? 'Camera off' : 'Muted, camera off';
    $('callStatus').textContent = status;

    const live = c.phase === 'active';
    root.classList.toggle('has-remote-video', live && c.remoteMedia.video && !c.status);
    root.classList.toggle('has-self-video', c.camOn);
    root.classList.toggle('mirror-self', c.facing === 'user');

    const mic = $('btnMic');
    mic.setAttribute('aria-pressed', String(!c.micOn));
    mic.setAttribute('aria-label', c.micOn ? 'Mute microphone' : 'Unmute microphone');
    setIcon(mic, c.micOn ? 'mic' : 'mic-off');

    const cam = $('btnCam');
    cam.setAttribute('aria-pressed', String(!c.camOn));
    cam.setAttribute('aria-label', c.camOn ? 'Turn camera off' : 'Turn camera on');
    setIcon(cam, c.camOn ? 'video' : 'video-off');

    $('btnFlip').hidden = !(c.camOn && cameraCount > 1);

    $('btnSecure').hidden = !c.secure;
    if (c.secure) {
      const name = c.peer.displayName;
      const trust = c.secure.trust;
      $('secureState').textContent = trust === 'verified' ? 'End-to-end encrypted · verified' : 'Encrypted · not verified';
      $('secureTitleText').textContent = trust === 'verified' ? 'End-to-end encrypted, verified' : 'Encrypted, not yet verified';
      $('secureBody').textContent = trust === 'verified'
        ? `Audio and video are encrypted on your device and can only be decrypted on ${name}'s. You compared the code below with ${name}, so nobody in between, including the server, can be listening.`
        : `Audio and video are encrypted between the two devices on this call. To be sure the other device really is ${name}'s, and not someone in the middle, compare the code below.`;
      $('secureKnown').textContent = {
        verified: `You have verified this device of ${name}'s.`,
        seen: `${name} is using the same device key as on your earlier calls. It has not been compared yet.`,
        first: `This is the first call between this device and this device of ${name}'s.`,
        accepted: `${name} is using a new device key that you chose to accept.`,
        guest: c.peer.guest
          ? `${name} joined as a guest through your call link, so there is no earlier call to compare with.`
          : 'You joined as a guest, so there is no earlier call to compare with.',
      }[trust];
      $('secureHow').textContent = trust === 'verified'
        ? 'The code, for reference:'
        : `Read this code out with ${name}. It must be identical on both screens.`;
      $('secureCode').replaceChildren(...c.secure.code.split(' ').map((group) => el('span', { text: group })));
      $('btnVerify').hidden = trust === 'verified' || trust === 'guest';
    }
  }

  function renderTimer() {
    const c = state.call;
    if (!c || !c.startedAt) return;
    const total = Math.floor((Date.now() - c.startedAt) / 1000);
    const minutes = Math.floor(total / 60);
    const seconds = String(total % 60).padStart(2, '0');
    const text = minutes >= 60
      ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${seconds}`
      : `${minutes}:${seconds}`;
    $('callTimer').textContent = text;
  }

  // Keep the screen awake during a call.
  let wakeLock = null;

  async function holdWakeLock() {
    try {
      if ('wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {
      /* not critical */
    }
  }

  function releaseWakeLock() {
    if (wakeLock) wakeLock.release().catch(() => {});
    wakeLock = null;
  }

  // ----------------------------------------------------------------- room
  //
  // One shared call. Everyone in it connects directly to everyone else, so the
  // server carries none of the audio or video. That is also why the room has a
  // size limit: each device sends its picture separately to every other one.

  let room = null;

  // How much video each person sends to each other person, by how many are in
  // the room: [up to this many people, bits per second, shrink the picture by].
  const ROOM_QUALITY = [
    [2, 1200000, 1],
    [4, 500000, 1.5],
    [6, 280000, 2],
    [Infinity, 160000, 3],
  ];

  async function enterRoom() {
    if (room || state.call) return;
    const fail = (message) => {
      if ($('home').hidden) {
        $('roomError').textContent = message;
        $('roomError').hidden = false;
      } else {
        toast(message);
      }
    };
    $('roomError').hidden = true; // a fresh try: the last refusal no longer applies
    if (!window.isSecureContext) return fail('Calls need HTTPS. Open Parlor through its public link.');
    for (const button of [$('btnRoomAuth'), $('btnRoomHome')]) button.disabled = true;
    try {
      // Everyone comes in through the same door. It makes a guest of someone
      // with no account (the invite code, which rides in the link, is enough
      // for that) and checks the room's password, if it has one.
      const atHome = !$('home').hidden;
      const pass = atHome ? $('roomPassHome') : $('roomPass');
      try {
        applyState(
          await api('/api/room/join', {
            inviteCode: $('roomCode').value || $('inviteCode').value || inviteFromLink,
            password: pass.value,
          }),
        );
      } catch (err) {
        if (err.code === 'room-password') {
          state.roomLocked = true;
          $(atHome ? 'fieldRoomPassHome' : 'fieldRoomPass').hidden = false;
          pass.focus();
        } else if (err.status === 403 && !atHome) {
          $('fieldRoomCode').hidden = false;
        }
        return fail(err.message);
      }
      connect();
      if (!(await socketReady())) return fail("Couldn't reach the server. Check your connection and try again.");

      room = { peers: new Map(), stream: new MediaStream(), micOn: false, camOn: false, joined: false, tiles: new Map() };
      const mine = room;
      $('auth').hidden = true;
      $('home').hidden = true;
      $('room').hidden = false;
      $('roomName').hidden = !state.roomGuest;
      $('roomName').value = state.roomGuest ? state.me.displayName : '';
      renderRoom();

      const got = (await getStream({ audio: AUDIO, video: videoConstraints('user') })) || (await getStream({ audio: AUDIO }));
      if (room !== mine) return stopStream(got);
      if (got) for (const track of got.getTracks()) room.stream.addTrack(track);
      else toast("Camera and microphone unavailable. You can still see and hear the others; check this site's permissions.", { sticky: true });
      room.micOn = room.stream.getAudioTracks().length > 0;
      room.camOn = room.stream.getVideoTracks().length > 0;
      renderRoom();
      send({ type: 'room-join', media: { audio: room.micOn, video: room.camOn } });
      holdWakeLock();
      setShell('active', 'The room', true);
    } finally {
      for (const button of [$('btnRoomAuth'), $('btnRoomHome')]) button.disabled = false;
    }
  }

  function leaveRoom(message) {
    if (!room) return;
    const was = room;
    room = null;
    send({ type: 'room-leave' });
    for (const peer of was.peers.values()) peer.pc.close();
    stopStream(was.stream);
    $('roomGrid').replaceChildren();
    $('room').hidden = true;
    releaseWakeLock();
    setShell('idle', '', false);
    // A guest goes back to the front page (their visit stays good for another
    // go); someone with an account goes back to their contacts.
    if (state.roomGuest) showAuth();
    else $('home').hidden = false;
    if (message) toast(message, { sticky: true });
  }

  // The password was set or changed while we were in (or on our way in).
  function roomNeedsPassword() {
    state.roomLocked = true;
    for (const id of ['roomPass', 'roomPassHome']) $(id).value = '';
    leaveRoom('The room has a new password. Enter it to join again.');
    $('fieldRoomPass').hidden = false;
    $('fieldRoomPassHome').hidden = false;
  }

  // After the server connection dropped and came back: everyone was told we
  // left, so start again from a clean slate.
  function rejoinRoom() {
    for (const peer of room.peers.values()) peer.pc.close();
    room.peers.clear();
    send({ type: 'room-join', media: { audio: room.micOn, video: room.camOn } });
    renderRoom();
  }

  function onRoomMessage(msg) {
    if (!room) return;
    switch (msg.type) {
      case 'room':
        room.joined = true;
        // The newcomer calls everyone who is already there.
        for (const info of msg.peers) addRoomPeer(info, true);
        renderRoom();
        break;
      case 'room-peer-joined':
        addRoomPeer(msg.peer, false);
        renderRoom();
        break;
      case 'room-peer-left': {
        const peer = room.peers.get(msg.id);
        if (peer) {
          peer.pc.close();
          room.peers.delete(msg.id);
          renderRoom();
        }
        break;
      }
      case 'room-peer-state': {
        const peer = room.peers.get(msg.peer.id);
        if (peer) {
          peer.name = msg.peer.name;
          peer.media = msg.peer.media;
          renderRoom();
        }
        break;
      }
      case 'room-signal': {
        const peer = room.peers.get(msg.from);
        if (peer) peer.chain = peer.chain.then(() => onRoomSignal(peer, msg.data)).catch((err) => console.error(err));
        break;
      }
      case 'room-refused':
        if (msg.reason === 'password') return roomNeedsPassword();
        leaveRoom(
          {
            full: `The room is full (${msg.max} people). Try again when someone has left.`,
            moved: 'You joined the room on another device, so this one left it.',
            'on-a-call': 'Finish your call before joining the room.',
          }[msg.reason] || "You can't join the room from here.",
        );
        break;
      default:
    }
  }

  function addRoomPeer(info, weCall) {
    const old = room.peers.get(info.id);
    if (old) old.pc.close();
    const pc = new RTCPeerConnection({
      iceServers: state.iceServers,
      iceTransportPolicy: state.relayOnly ? 'relay' : 'all',
    });
    const peer = {
      id: info.id,
      name: info.name,
      media: info.media,
      pc,
      // If both sides ever offer at once, the one who was already here yields.
      polite: !weCall,
      makingOffer: false,
      ignoreOffer: false,
      senders: {},
      stream: new MediaStream(),
      chain: Promise.resolve(),
    };
    room.peers.set(info.id, peer);
    const signal = (data) => send({ type: 'room-signal', to: peer.id, data });

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) signal({ candidate });
    };
    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        signal({ description: pc.localDescription });
      } catch (err) {
        if (pc.signalingState !== 'closed') console.error(err); // closed: we, or they, left meanwhile
      } finally {
        peer.makingOffer = false;
      }
    };
    pc.ontrack = ({ track }) => {
      peer.stream.addTrack(track);
      renderRoom();
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') pc.restartIce();
    };
    pc.onconnectionstatechange = () => {
      if (!room || room.peers.get(peer.id) !== peer) return;
      if (pc.connectionState === 'connected') tuneRoom();
      renderRoom();
    };
    peer.signal = signal;

    if (weCall) {
      const audio = room.stream.getAudioTracks()[0];
      const video = room.stream.getVideoTracks()[0];
      peer.senders.audio = pc.addTransceiver(audio || 'audio', { direction: 'sendrecv' }).sender;
      peer.senders.video = pc.addTransceiver(video || 'video', { direction: 'sendrecv' }).sender;
    }
  }

  async function onRoomSignal(peer, data) {
    // We can leave the room, or this person can, while a step below is still
    // waiting. Their connection is closed by then, and there is nothing to do.
    const gone = () => !room || room.peers.get(peer.id) !== peer;
    if (gone() || !data) return;
    const pc = peer.pc;
    try {
      if (data.description) {
        const desc = data.description;
        const collision = desc.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
        peer.ignoreOffer = !peer.polite && collision;
        if (peer.ignoreOffer) return;
        await pc.setRemoteDescription(desc);
        if (gone()) return;
        if (desc.type === 'offer') {
          for (const transceiver of pc.getTransceivers()) {
            const kind = transceiver.receiver.track.kind;
            peer.senders[kind] = transceiver.sender;
            transceiver.direction = 'sendrecv';
            const track = room.stream.getTracks().find((t) => t.kind === kind) || null;
            if (transceiver.sender.track !== track) await transceiver.sender.replaceTrack(track);
            if (gone()) return;
          }
          await pc.setLocalDescription();
          if (gone()) return;
          peer.signal({ description: pc.localDescription });
        }
      } else if (data.candidate) {
        try {
          await pc.addIceCandidate(data.candidate);
        } catch (err) {
          if (!peer.ignoreOffer) throw err;
        }
      }
    } catch (err) {
      if (!gone()) throw err;
    }
  }

  // The more people, the smaller the picture each one sends to each other one,
  // so eight people do not need eight times the bandwidth of two.
  function tuneRoom() {
    if (!room) return;
    const people = room.peers.size + 1;
    const [, maxBitrate, scale] = ROOM_QUALITY.find(([upTo]) => people <= upTo);
    for (const peer of room.peers.values()) {
      const sender = peer.senders.video;
      if (!sender || !sender.track) continue;
      try {
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) continue;
        params.encodings[0].maxBitrate = maxBitrate;
        params.encodings[0].scaleResolutionDownBy = scale;
        sender.setParameters(params).catch(() => {});
      } catch {
        /* this browser does not let us tune it */
      }
    }
  }

  function roomTile(id) {
    let tile = room.tiles.get(id);
    if (!tile) {
      const video = el('video', { playsinline: '' });
      video.autoplay = true;
      const avatar = el('div', { class: 'avatar xl' });
      const label = el('span');
      tile = el('div', { class: 'tile', 'data-peer': id }, video, avatar, el('div', { class: 'tile-name' }, label, icon('mic-off')));
      Object.assign(tile, { video, avatar, label });
      room.tiles.set(id, tile);
    }
    return tile;
  }

  function renderRoom() {
    if (!room) return;
    const grid = $('roomGrid');
    const wanted = [];

    const mine = roomTile('me');
    mine.video.muted = true;
    if (mine.video.srcObject !== room.stream) mine.video.srcObject = room.stream;
    mine.label.textContent = `${state.me.displayName} (you)`;
    paintAvatar(mine.avatar, state.me);
    mine.classList.toggle('has-video', room.camOn);
    mine.classList.toggle('mirror', room.camOn);
    mine.classList.toggle('muted', !room.micOn);
    wanted.push(mine);

    for (const peer of room.peers.values()) {
      const tile = roomTile(peer.id);
      if (tile.video.srcObject !== peer.stream) {
        tile.video.srcObject = peer.stream;
        tile.video.play().catch(() => {});
      }
      tile.label.textContent = peer.name;
      paintAvatar(tile.avatar, { username: peer.id, displayName: peer.name || '?' });
      const live = peer.pc.connectionState === 'connected';
      tile.classList.toggle('has-video', live && peer.media.video);
      tile.classList.toggle('muted', !peer.media.audio);
      tile.classList.toggle('connecting', !live);
      wanted.push(tile);
    }
    for (const [id, tile] of room.tiles) {
      if (!wanted.includes(tile)) {
        tile.video.srcObject = null;
        room.tiles.delete(id);
      }
    }
    // Keep existing blocks in place (moving a playing video restarts it).
    for (const child of [...grid.children]) if (!wanted.includes(child)) child.remove();
    for (const tile of wanted) if (tile.parentNode !== grid) grid.append(tile);

    // As close to a square grid as the screen's shape allows.
    const count = wanted.length;
    const wide = window.innerWidth >= window.innerHeight;
    const cols = count <= 1 ? 1 : wide ? (count <= 4 ? 2 : count <= 9 ? 3 : 4) : count <= 3 ? 1 : 2;
    grid.style.setProperty('--cols', cols);

    $('roomCount').textContent = count === 1 ? 'just you' : `${count} people`;
    $('roomAlone').hidden = count > 1 || !room.joined;

    const mic = $('btnRoomMic');
    mic.setAttribute('aria-pressed', String(!room.micOn));
    mic.setAttribute('aria-label', room.micOn ? 'Mute microphone' : 'Unmute microphone');
    setIcon(mic, room.micOn ? 'mic' : 'mic-off');
    const cam = $('btnRoomCam');
    cam.setAttribute('aria-pressed', String(!room.camOn));
    cam.setAttribute('aria-label', room.camOn ? 'Turn camera off' : 'Turn camera on');
    setIcon(cam, room.camOn ? 'video' : 'video-off');
    tuneRoom();
  }

  function tellRoom(extra) {
    send({ type: 'room-state', media: { audio: room.micOn, video: room.camOn }, ...extra });
    renderRoom();
  }

  async function toggleRoomTrack(kind) {
    if (!room || room.busy) return;
    const mine = room;
    room.busy = true;
    try {
      const on = kind === 'audio' ? room.micOn : room.camOn;
      let track = room.stream.getTracks().find((t) => t.kind === kind) || null;
      if (kind === 'audio' && track) {
        track.enabled = !on; // muting keeps the microphone ready
      } else if (on) {
        track.stop(); // turning the camera off turns its light off
        room.stream.removeTrack(track);
        track = null;
      } else {
        const got = await getStream(kind === 'audio' ? { audio: AUDIO } : { video: videoConstraints('user') });
        if (room !== mine) return stopStream(got);
        if (!got) return toast(`Can't use the ${kind === 'audio' ? 'microphone' : 'camera'}. Check this site's permissions.`);
        [track] = got.getTracks();
        room.stream.addTrack(track);
      }
      if (kind === 'audio') room.micOn = Boolean(track) && track.enabled;
      else room.camOn = Boolean(track);
      for (const peer of room.peers.values()) {
        if (peer.senders[kind] && peer.senders[kind].track !== track) await peer.senders[kind].replaceTrack(track);
      }
      tellRoom();
    } finally {
      mine.busy = false;
    }
  }

  $('btnRoomAuth').addEventListener('click', enterRoom);
  $('btnRoomHome').addEventListener('click', enterRoom);
  for (const id of ['roomPass', 'roomPassHome', 'roomCode']) {
    $(id).addEventListener('keydown', (event) => {
      if (event.key === 'Enter') enterRoom();
    });
  }
  $('btnRoomMic').addEventListener('click', () => toggleRoomTrack('audio'));
  $('btnRoomCam').addEventListener('click', () => toggleRoomTrack('video'));
  $('btnRoomLeave').addEventListener('click', () => leaveRoom());
  $('roomName').addEventListener('change', () => {
    const name = $('roomName').value.trim();
    if (!room || !name) return;
    state.me.displayName = name;
    tellRoom({ name });
  });
  window.addEventListener('resize', renderRoom);

  // ---------------------------------------------------------------- sound

  const ring = {
    ctx: null,
    timer: null,

    beep(freq, at, length, volume) {
      const t = this.ctx.currentTime + at;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(volume, t + 0.03);
      gain.gain.setValueAtTime(volume, t + length - 0.05);
      gain.gain.linearRampToValueAtTime(0, t + length);
      osc.connect(gain).connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + length + 0.02);
    },

    start(kind) {
      this.stop();
      try {
        this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
        this.ctx.resume().catch(() => {});
      } catch {
        return;
      }
      const incoming = kind === 'incoming';
      const play = () => {
        if (this.ctx.state !== 'running') return; // browser hasn't allowed sound yet
        if (incoming) {
          for (const [i, freq] of [660, 880, 660, 880].entries()) this.beep(freq, i * 0.22, 0.18, 0.18);
          if (navigator.vibrate) navigator.vibrate([250, 150, 250]);
        } else {
          this.beep(425, 0, 1.1, 0.06);
        }
      };
      play();
      this.timer = setInterval(play, incoming ? 2200 : 3600);
    },

    stop() {
      clearInterval(this.timer);
      this.timer = null;
      if (navigator.vibrate) navigator.vibrate(0);
    },
  };

  // -------------------------------------------------------- notifications

  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let installPrompt = null;

  async function currentPushSubscription() {
    if (!pushSupported) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }

  function keyToBytes(base64url) {
    const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
  }

  async function subscribePush() {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    // A subscription made for a different server key (the host started over)
    // would be rejected by the push service; replace it.
    if (sub && sub.options && sub.options.applicationServerKey) {
      const current = btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey)))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      if (current !== state.vapidPublicKey) {
        await sub.unsubscribe();
        sub = null;
      }
    }
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyToBytes(state.vapidPublicKey),
      });
    }
    await api('/api/push/subscribe', { subscription: sub.toJSON() });
  }

  async function updateNotifyCard() {
    const card = $('notifyCard');
    $('btnInstall').hidden = !installPrompt;
    if (shell || !state.me || !state.vapidPublicKey) {
      card.hidden = true;
      return;
    }
    if (!pushSupported) {
      // iPhones only allow notifications for apps on the home screen.
      if (isIos && !isStandalone) {
        $('notifyText').textContent = 'On iPhone or iPad: tap Share, then "Add to Home Screen", and open Parlor from there to turn on call notifications.';
        $('btnNotify').hidden = true;
        card.hidden = false;
      } else {
        card.hidden = true;
      }
      return;
    }
    $('btnNotify').hidden = false;
    if (Notification.permission === 'denied') {
      $('notifyText').textContent = "Notifications are blocked for this site. Allow them in your browser's site settings so this device can ring.";
      $('btnNotify').hidden = true;
      card.hidden = false;
      return;
    }
    if (Notification.permission === 'granted') {
      // Keep the server's copy fresh; browsers rotate subscriptions.
      try {
        await subscribePush();
        card.hidden = !installPrompt;
        $('btnNotify').hidden = true;
        $('notifyText').textContent = 'Install Parlor to open it like any other app.';
        return;
      } catch {
        /* fall through and offer the button again */
      }
    }
    $('notifyText').textContent = 'Turn on notifications so this device rings even when the app is in the background.';
    card.hidden = false;
  }

  $('btnNotify').addEventListener('click', async () => {
    try {
      const permission = await Notification.requestPermission();
      if (permission === 'granted') {
        await subscribePush();
        toast('This device will now ring for incoming calls.');
      }
    } catch {
      toast("Couldn't turn on notifications on this device.");
    }
    updateNotifyCard();
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    updateNotifyCard();
  });

  $('btnInstall').addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice.catch(() => {});
    installPrompt = null;
    updateNotifyCard();
  });

  async function closeCallNotifications() {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) return;
      for (const n of await reg.getNotifications()) {
        if (n.data && n.data.kind === 'ring') n.close();
      }
    } catch {
      /* no service worker here */
    }
  }

  // ----------------------------------------------------------------- boot

  async function boot() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    let signedIn = true;
    try {
      const config = await api('/api/config');
      state.inviteRequired = config.inviteRequired;
      state.roomMax = config.roomMax || 0;
      state.roomLocked = Boolean(config.roomLocked);
      for (const node of document.querySelectorAll('.version')) node.textContent = config.version ? `Parlor v${config.version}` : '';
      signedIn = config.signedIn;
    } catch {
      state.inviteRequired = false;
    }
    if (joinToken) {
      try {
        const info = await api(`/api/join/${joinToken}`);
        joinHost = info.host;
        if (info.signedIn && (await refresh())) {
          await connectThroughLink();
          return showHome();
        }
        if (signedIn) await refresh(); // an earlier guest visit: reuse it
        return showJoin();
      } catch (err) {
        if (signedIn && (await refresh()) && !state.me.guest) {
          toast(err.message);
          history.replaceState(null, '', '/');
          return showHome();
        }
        return showJoin(err.message);
      }
    }
    if (signedIn && (await refresh())) {
      // Someone who was in the room as a guest comes back to the front page;
      // one click on "Join the room" picks their visit up again.
      if (state.roomGuest) showAuth();
      else if (state.me.guest) showJoin();
      else showHome();
    } else if (!state.me) {
      showAuth();
    }
  }

  boot();
})();
