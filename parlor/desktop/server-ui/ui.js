'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.parlorServer;
  let formFilled = false;
  let qrFor = '';
  let codeInUse = null;
  let roomInUse = null;

  // A QR code of the share link, so a phone can open it without typing.
  function drawQr(url) {
    if (url === qrFor) return;
    qrFor = url;
    $('qrBox').hidden = !url;
    if (!url) return;
    try {
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      $('qr').src = qr.createDataURL(6, 0);
    } catch {
      $('qrBox').hidden = true;
    }
  }

  function selectedMode() {
    const checked = document.querySelector('input[name="mode"]:checked');
    return checked ? checked.value : 'quick';
  }

  function showModeFields() {
    const mode = selectedMode();
    $('tokenField').hidden = mode !== 'token';
    $('urlField').hidden = mode === 'quick';
  }

  function fillForm(settings) {
    $('inviteCode').value = settings.inviteCode;
    $('roomPassword').value = settings.roomPassword;
    $('tunnelToken').value = settings.tunnelToken;
    $('publicUrl').value = settings.publicUrl;
    $('publicStun').checked = settings.publicStun;
    $('keepAwake').checked = settings.keepAwake;
    $('openAtLogin').checked = settings.openAtLogin;
    for (const radio of document.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === settings.mode;
    showModeFields();
    formFilled = true;
  }

  function render(model) {
    if (!model) return;
    const { state, settings } = model;
    $('version').textContent = model.version ? `v${model.version}` : '';
    if (!formFilled) fillForm(settings);

    let status = 'Starting…';
    let dot = '';
    if (!state.running) {
      status = state.message ? 'Not running' : 'Starting…';
      dot = state.message ? 'error' : '';
    } else if (state.tunnel === 'up' || (settings.mode === 'own' && state.publicUrl)) {
      status = 'Running — people can connect';
      dot = 'up';
    } else if (state.tunnel === 'starting') {
      status = 'Running — opening the public link…';
    } else if (state.tunnel === 'error') {
      status = 'Running on this computer only';
      dot = 'error';
    } else {
      status = 'Running on this computer only';
    }
    $('statusText').textContent = status;
    $('dot').className = `dot ${dot}`;

    $('link').textContent = state.shareUrl || (state.tunnel === 'starting' ? 'Getting your link…' : 'No public link yet');
    $('copy').disabled = !state.shareUrl;
    drawQr(state.shareUrl);
    $('codeShown').textContent = settings.inviteCode || '(none: open to anyone)';
    // Whenever the code changes, by the button or by Save, say plainly that it is live.
    if (codeInUse !== null && codeInUse !== settings.inviteCode) {
      $('codeNote').textContent = settings.inviteCode
        ? `The code ${settings.inviteCode} is in use now. The old code, and links or QR codes made with it, no longer let new people in. People already signed in are not affected.`
        : 'There is no invite code now: anyone who finds the address can sign up.';
      $('codeNote').hidden = false;
    }
    codeInUse = settings.inviteCode;
    $('copyCode').disabled = !settings.inviteCode;
    $('wrongNote').hidden = !state.wrongInvite;
    $('wrongNote').textContent = `A wrong invite code has been tried ${state.wrongInvite} time${state.wrongInvite === 1 ? '' : 's'} since this code was set.`;
    $('roomShown').textContent = settings.roomPassword || '(none: open to anyone with the link)';
    // The same for the room's password: say what just happened to the people in it.
    if (roomInUse !== null && roomInUse !== settings.roomPassword) {
      $('roomNote').textContent = settings.roomPassword
        ? `The room password is now ${settings.roomPassword}. Everyone who was in the room has been put out, and gets back in by typing it.`
        : 'The room has no password now: anyone with the link can join it.';
      $('roomNote').hidden = false;
    }
    roomInUse = settings.roomPassword;
    $('copyRoom').disabled = !settings.roomPassword;
    $('wrongRoomNote').hidden = !state.wrongRoomPassword;
    $('wrongRoomNote').textContent = `A wrong room password has been tried ${state.wrongRoomPassword} time${state.wrongRoomPassword === 1 ? '' : 's'} since this one was set.`;
    $('message').textContent = state.message;
    $('message').hidden = !state.message;
    $('linkNote').textContent = settings.mode === 'quick'
      ? 'This free link changes whenever the server restarts, and everyone will need the new one. Set a permanent address in Settings to avoid that.'
      : '';
    $('adminStatus').textContent = model.hasAdmin
      ? 'The administrator account is set up. Sign in to Parlor with the username Admin and this password to see all accounts and the call log. Type a new password here to change it.'
      : 'Not set up yet. Type a password and Save, then sign in to Parlor with the username Admin to see all accounts and the call log.';
    $('accounts').textContent = state.accounts;
    $('accountsLabel').textContent = state.accounts === 1 ? 'account' : 'accounts';
    $('openLocal').disabled = !state.running;
  }

  for (const radio of document.querySelectorAll('input[name="mode"]')) radio.addEventListener('change', showModeFields);

  $('copy').addEventListener('click', () => {
    api.copyLink();
    $('copy').textContent = 'Copied';
    setTimeout(() => {
      $('copy').textContent = 'Copy';
    }, 1500);
  });
  $('openLocal').addEventListener('click', () => api.openLocal());
  $('openData').addEventListener('click', () => api.openData());
  $('newCode').addEventListener('click', async () => {
    const model = await api.newCode();
    if (!model) return;
    formFilled = false; // show the new code in Settings too
    render(model);
  });
  $('copyCode').addEventListener('click', () => {
    api.copyCode();
    $('copyCode').textContent = 'Copied';
    setTimeout(() => {
      $('copyCode').textContent = 'Copy';
    }, 1500);
  });

  $('newRoom').addEventListener('click', async () => {
    const model = await api.newRoomPassword();
    if (!model) return;
    formFilled = false; // show the new password in Settings too
    render(model);
  });
  $('copyRoom').addEventListener('click', () => {
    api.copyRoomPassword();
    $('copyRoom').textContent = 'Copied';
    setTimeout(() => {
      $('copyRoom').textContent = 'Copy';
    }, 1500);
  });

  $('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('save').disabled = true;
    const model = await api.save({
      mode: selectedMode(),
      inviteCode: $('inviteCode').value,
      roomPassword: $('roomPassword').value,
      tunnelToken: $('tunnelToken').value,
      publicUrl: $('publicUrl').value,
      adminPassword: $('adminPassword').value,
      publicStun: $('publicStun').checked,
      keepAwake: $('keepAwake').checked,
      openAtLogin: $('openAtLogin').checked,
    });
    $('save').disabled = false;
    if (model) {
      formFilled = false;
      render(model);
      $('adminPassword').value = '';
      const problems = [
        model.roomError && `the room password (${model.roomError.replace(/\.$/, '')})`,
        model.adminError && `the administrator password (${model.adminError.replace(/\.$/, '')})`,
      ].filter(Boolean);
      $('saved').textContent = problems.length ? `Saved, except ${problems.join(' and ')}.` : 'Saved.';
      $('saved').hidden = false;
      setTimeout(() => {
        $('saved').hidden = true;
      }, problems.length ? 9000 : 2000);
    }
  });

  api.onState(render);
  api.getState().then(render);
})();
