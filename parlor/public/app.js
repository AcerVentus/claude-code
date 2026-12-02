'use strict';

(() => {
  const $ = (id) => document.getElementById(id);

  // Present when Parlor runs inside its desktop or Android app rather than a
  // browser tab. The app rings natively and keeps the server address.
  const shell = window.parlorShell || null;
  let shellState = 'idle';

  function tellShell(c) {
    const next = !c ? 'idle' : c.phase === 'incoming' ? 'incoming' : 'active';
    if (!shell || next === shellState) return;
    shellState = next;
    try {
      shell.callState(next, c ? c.peer.displayName : '', Boolean(c && c.video));
    } catch {
      /* an older app build without this hook */
    }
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
  };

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
    state.online = new Set(data.contacts.filter((c) => c.online).map((c) => c.id));
    renderHome();
  }

  async function refresh() {
    try {
      applyState(await api('/api/me'));
      return true;
    } catch (err) {
      if (err.status === 401) showAuth();
      return false;
    }
  }

  // ----------------------------------------------------------------- auth

  let authMode = 'login';

  function setAuthMode(mode) {
    authMode = mode;
    const register = mode === 'register';
    $('tabLogin').setAttribute('aria-selected', String(!register));
    $('tabRegister').setAttribute('aria-selected', String(register));
    $('fieldDisplayName').hidden = !register;
    $('fieldInvite').hidden = !(register && state.inviteRequired);
    $('password').autocomplete = register ? 'new-password' : 'current-password';
    $('authSubmit').textContent = register ? 'Create account' : 'Sign in';
    $('authError').hidden = true;
  }

  function showAuth(mode = authMode) {
    state.me = null;
    closeSocket();
    $('home').hidden = true;
    $('auth').hidden = false;
    $('shellBar').hidden = !shell;
    $('shellHost').textContent = location.host;
    setAuthMode(mode);
  }

  function showHome() {
    $('auth').hidden = true;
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

  $('tabLogin').addEventListener('click', () => setAuthMode('login'));
  $('tabRegister').addEventListener('click', () => setAuthMode('register'));

  $('authForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('authSubmit');
    button.disabled = true;
    $('authError').hidden = true;
    try {
      const body = { username: $('username').value, password: $('password').value };
      if (authMode === 'register') {
        body.displayName = $('displayName').value;
        body.inviteCode = $('inviteCode').value;
      }
      applyState(await api(authMode === 'register' ? '/api/register' : '/api/login', body));
      $('password').value = '';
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

  // ----------------------------------------------------------------- home

  function renderHome() {
    if (!state.me) return;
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
  let pingTimer = null;
  let pongTimer = null;

  const wsOpen = () => ws && ws.readyState === WebSocket.OPEN;

  function send(msg) {
    if (wsOpen()) ws.send(JSON.stringify(msg));
  }

  function connect() {
    clearTimeout(reconnectTimer);
    if (!state.me || (ws && ws.readyState <= WebSocket.OPEN)) return;
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${scheme}://${location.host}/ws`);
    ws = socket;

    socket.onopen = () => {
      backoff = 1000;
      $('offlineBanner').hidden = true;
      send({ type: 'visibility', visible: document.visibilityState === 'visible' });
      const c = state.call;
      if (c && c.rang && c.phase !== 'incoming') send({ type: 'resume', callId: c.id });
      pingTimer = setInterval(() => {
        send({ type: 'ping' });
        clearTimeout(pongTimer);
        pongTimer = setTimeout(() => socket.close(), 10000);
      }, 20000);
    };

    socket.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      onServerMessage(msg);
    };

    socket.onclose = async () => {
      clearInterval(pingTimer);
      clearTimeout(pongTimer);
      if (ws !== socket) return;
      ws = null;
      if (!state.me) return;
      $('offlineBanner').hidden = false;
      // A refused handshake looks like any other drop, so check the session.
      reconnectTimer = setTimeout(async () => {
        await refresh();
        if (state.me) connect();
      }, backoff);
      backoff = Math.min(backoff * 2, 15000);
    };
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
        if (c && c.id === msg.callId && c.phase === 'outgoing' && msg.state === 'active') onAccepted(c);
        break;
      case 'ended':
        if (c && c.id === msg.callId) onEnded(c, msg.reason);
        break;
      case 'signal':
        if (c && c.id === msg.callId) queueSignal(c, msg.data);
        break;
      case 'pong':
        clearTimeout(pongTimer);
        break;
      default:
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

  // ---------------------------------------------------------------- calls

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
      micOn: false,
      camOn: false,
      facing: 'user',
      status: '',
      startedAt: 0,
      timers: {},
      chain: Promise.resolve(),
      ...fields,
    };
  }

  async function startCall(peer, video) {
    if (state.call) return;
    if (!window.isSecureContext) return toast('Calls need HTTPS. Open Parlor through its public link.');
    if (!wsOpen()) return toast('Still connecting to the server — try again in a moment.');
    const c = newCall({ id: crypto.randomUUID(), peer, video, role: 'caller', phase: 'outgoing' });
    state.call = c;
    showCall(c);
    if (!(await acquireMedia(c))) return;
    c.rang = true;
    send({ type: 'call', callId: c.id, to: peer.id, video });
    ring.start('outgoing');
  }

  function onIncoming(info) {
    if (state.call) return; // already on this call, or the server will report us busy
    const c = newCall({ id: info.id, peer: info.peer, video: info.video, role: 'callee', phase: 'incoming', rang: true });
    state.call = c;
    showCall(c);
    // Hidden inside the app, the app's own notification does the ringing.
    if (!shell || document.visibilityState === 'visible') ring.start('incoming');
  }

  async function acceptCall() {
    const c = state.call;
    if (!c || c.phase !== 'incoming') return;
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
    const pc = new RTCPeerConnection({ iceServers: state.iceServers });
    c.pc = pc;
    c.polite = polite;
    c.remoteStream = new MediaStream();

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) sendSignal(c, { candidate });
    };

    pc.onnegotiationneeded = async () => {
      try {
        c.makingOffer = true;
        await pc.setLocalDescription();
        sendSignal(c, { description: pc.localDescription });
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

    c.timers.connect = setTimeout(() => {
      hangUp("Couldn't connect the call. One of you may be on a network that blocks direct connections — the host can fix this by adding a TURN relay.");
    }, 30000);
  }

  function sendSignal(c, data) {
    send({ type: 'signal', callId: c.id, data });
  }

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
      const collision = desc.type === 'offer' && (c.makingOffer || pc.signalingState !== 'stable');
      c.ignoreOffer = !c.polite && collision;
      if (c.ignoreOffer) return;
      await pc.setRemoteDescription(desc);
      if (desc.type === 'offer') {
        await attachLocalTracks(c);
        await pc.setLocalDescription();
        sendSignal(c, { description: pc.localDescription });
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

  function hangUp(message) {
    const c = state.call;
    if (!c) return;
    if (c.rang) send({ type: 'end', callId: c.id });
    endLocal(c, message);
  }

  function onEnded(c, reason) {
    const name = c.peer.displayName;
    const missed = `Missed call from ${name}.`;
    const messages = {
      caller: {
        declined: `${name} declined.`,
        busy: `${name} is on another call.`,
        'busy-self': 'You are already on a call on another device.',
        unavailable: `${name} can't be reached right now. They need Parlor open, or notifications turned on.`,
        missed: `${name} didn't answer.`,
        hangup: 'Call ended.',
        disconnected: 'Call ended — the connection was lost.',
        lost: 'Call ended — the connection was lost.',
      },
      callee: {
        cancelled: missed,
        missed,
        hangup: 'Call ended.',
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
      c.pc.onconnectionstatechange = null;
      c.pc.close();
    }
    stopStream(c.localStream);
    $('remoteVideo').srcObject = null;
    $('selfVideo').srcObject = null;
    $('call').hidden = true;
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
      const got = await getStream({ audio: AUDIO });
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
  $('btnDecline').addEventListener('click', () => hangUp());
  $('btnAccept').addEventListener('click', acceptCall);

  // -------------------------------------------------------------- call ui

  let cameraCount = 0;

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
    if (c.phase === 'incoming') status = `Incoming ${kind} call`;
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
    if (c.camOn && !cameraCount) countCameras().then(() => state.call === c && cameraCount > 1 && renderCall());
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
      signedIn = config.signedIn;
    } catch {
      state.inviteRequired = false;
    }
    if (signedIn && (await refresh())) showHome();
    else showAuth();
  }

  boot();
})();
