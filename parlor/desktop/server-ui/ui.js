'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.parlorServer;
  let formFilled = false;
  let qrFor = '';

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
    $('codeShown').textContent = settings.inviteCode || '(none set)';
    $('message').textContent = state.message;
    $('message').hidden = !state.message;
    $('linkNote').textContent = settings.mode === 'quick'
      ? 'This free link changes whenever the server restarts, and everyone will need the new one. Set a permanent address in Settings to avoid that.'
      : '';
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
    const code = await api.newCode();
    if (code) $('inviteCode').value = code; // takes effect on Save
  });

  $('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('save').disabled = true;
    const model = await api.save({
      mode: selectedMode(),
      inviteCode: $('inviteCode').value,
      tunnelToken: $('tunnelToken').value,
      publicUrl: $('publicUrl').value,
      publicStun: $('publicStun').checked,
      keepAwake: $('keepAwake').checked,
      openAtLogin: $('openAtLogin').checked,
    });
    $('save').disabled = false;
    if (model) {
      formFilled = false;
      render(model);
      $('saved').hidden = false;
      setTimeout(() => {
        $('saved').hidden = true;
      }, 2000);
    }
  });

  api.onState(render);
  api.getState().then(render);
})();
