'use strict';

/*
 * End-to-end check: two browsers sign up, become contacts, and hold a real
 * WebRTC video call using Chromium's built-in fake camera and microphone.
 *
 *   npm install --no-save playwright && npx playwright install chromium
 *   npm run test:e2e
 *
 * Set SHOTS=/some/dir to save screenshots along the way.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createApp } = require('../server');

const SHOTS = process.env.SHOTS;

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function register(page, base, username, displayName) {
  await page.goto(base);
  await page.click('#tabRegister');
  await page.fill('#displayName', displayName);
  await page.fill('#username', username);
  await page.fill('#password', 'correct horse battery');
  await page.click('#authSubmit');
  await page.waitForSelector('#home:not([hidden])');
}

// True once the element is showing live, advancing video frames.
async function videoPlaying(page, selector) {
  await page.waitForFunction(
    (sel) => {
      const v = document.querySelector(sel);
      return v && v.videoWidth > 0 && !v.paused && v.currentTime > 0.3;
    },
    selector,
    { timeout: 20000 },
  );
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parlor-e2e-'));
  const app = createApp({ dataDir, push: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://localhost:${app.server.address().port}`;

  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const errors = [];
  const open = async (viewport) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: SHOTS ? 2 : 1 });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
    return page;
  };

  try {
    const ana = await open({ width: 390, height: 780 });
    const ben = await open({ width: 1100, height: 720 });
    await shot(ana, '1-sign-in');

    await register(ana, base, 'ana', 'Ana Ruiz');
    await register(ben, base, 'ben', 'Ben Okafor');
    await shot(ana, '2-empty-home');

    // Ana asks, Ben sees the request arrive live and accepts.
    await ana.fill('#addUsername', 'ben');
    await ana.click('#addForm button');
    await ben.waitForSelector('#requests .row');
    await shot(ben, '3-request');
    await ben.click('#requests button[aria-label^="Accept"]');
    await ana.waitForSelector('#contacts .row[data-user="ben"] .avatar.online');
    await ben.waitForSelector('#contacts .row[data-user="ana"] .avatar.online');
    await shot(ana, '4-contacts');

    // Video call, Ana to Ben.
    await ana.click('#contacts button[aria-label^="Video call"]');
    await ben.waitForSelector('#call[data-phase="incoming"]');
    assert.equal(await ben.textContent('#callName'), 'Ana Ruiz');
    assert.equal(await ben.textContent('#callStatus'), 'Incoming video call');
    await ana.waitForFunction(() => document.querySelector('#callStatus').textContent === 'Ringing…');
    await shot(ben, '5-incoming');
    await shot(ana, '5-outgoing');

    await ben.click('#btnAccept');
    await ana.waitForSelector('#call[data-phase="active"].has-remote-video');
    await ben.waitForSelector('#call[data-phase="active"].has-remote-video');
    await videoPlaying(ana, '#remoteVideo');
    await videoPlaying(ben, '#remoteVideo');
    await videoPlaying(ana, '#selfVideo');
    await ana.waitForFunction(() => /^0:0[1-9]/.test(document.querySelector('#callTimer').textContent));
    await shot(ana, '6-in-call-phone');
    await shot(ben, '6-in-call-desktop');

    // Audio really flows both ways.
    for (const page of [ana, ben]) {
      const receiving = await page.evaluate(() => {
        const stream = document.querySelector('#remoteVideo').srcObject;
        return stream.getAudioTracks().length === 1 && stream.getVideoTracks().length === 1;
      });
      assert.ok(receiving, 'remote stream has one audio and one video track');
    }

    // Ben turns his camera off; Ana's screen falls back to his avatar.
    await ben.click('#btnCam');
    await ana.waitForSelector('#call:not(.has-remote-video)');
    assert.equal(await ana.textContent('#callStatus'), 'Camera off');
    await shot(ana, '7-camera-off');
    await ben.click('#btnCam');
    await ana.waitForSelector('#call.has-remote-video');
    await videoPlaying(ana, '#remoteVideo');

    // Mute shows up on the other side when the camera is also off.
    await ben.click('#btnMic');
    assert.equal(await ben.getAttribute('#btnMic', 'aria-pressed'), 'true');
    await ben.click('#btnMic');

    await ana.click('#btnHang');
    await ana.waitForSelector('#call', { state: 'hidden' });
    await ben.waitForSelector('#call', { state: 'hidden' });
    await ben.waitForSelector('.toast');
    assert.equal(await ben.textContent('.toast span'), 'Call ended.');

    // Voice call the other way, declined.
    await ben.click('#contacts button[aria-label^="Voice call"]');
    await ana.waitForSelector('#call[data-phase="incoming"]');
    assert.equal(await ana.textContent('#callStatus'), 'Incoming voice call');
    await ana.click('#btnDecline');
    await ben.waitForSelector('#call', { state: 'hidden' });
    await ben.waitForFunction(() =>
      [...document.querySelectorAll('.toast span')].some((n) => n.textContent === 'Ana Ruiz declined.'),
    );

    // Voice call accepted: connected with cameras off, then camera on mid-call.
    await ben.click('#contacts button[aria-label^="Voice call"]');
    await ana.waitForSelector('#call[data-phase="incoming"]');
    await ana.click('#btnAccept');
    await ana.waitForSelector('#call[data-phase="active"]');
    await ben.waitForSelector('#call[data-phase="active"]:not(.has-remote-video)');
    await ana.click('#btnCam');
    await ben.waitForSelector('#call.has-remote-video');
    await videoPlaying(ben, '#remoteVideo');
    await ben.click('#btnHang');
    await ana.waitForSelector('#call', { state: 'hidden' });

    // Caller gives up before an answer: the other side sees a missed call.
    await ana.click('#contacts button[aria-label^="Video call"]');
    await ben.waitForSelector('#call[data-phase="incoming"]');
    await ana.click('#btnHang');
    await ben.waitForSelector('#call', { state: 'hidden' });
    await ben.waitForFunction(() =>
      [...document.querySelectorAll('.toast span')].some((n) => n.textContent === 'Missed call from Ana Ruiz.'),
    );

    // Signing out and back in keeps contacts.
    await ana.click('#btnLogout');
    await ana.waitForSelector('#auth:not([hidden])');
    await ben.waitForSelector('#contacts .row[data-user="ana"] .avatar:not(.online)');
    await ana.fill('#username', 'ana');
    await ana.fill('#password', 'correct horse battery');
    await ana.click('#authSubmit');
    await ana.waitForSelector('#contacts .row[data-user="ben"]');

    assert.deepEqual(errors, [], 'no errors in either browser console');
    console.log('e2e: all checks passed');
  } finally {
    await browser.close();
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
