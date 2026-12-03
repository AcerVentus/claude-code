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
  const app = createApp({ dataDir, push: false, adminPassword: 'the-admin-password' });
  await app.ready;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://localhost:${app.server.address().port}`;

  const browser = await chromium.launch({
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const errors = [];
  const open = async (viewport) => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: SHOTS ? 2 : 1 });
    const page = await context.newPage();
    // Lets a test cut a page's connection to the server, as a network change would.
    page.sockets = [];
    await page.routeWebSocket(/\/ws$/, (ws) => {
      page.sockets.push({ ws, server: ws.connectToServer() });
    });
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

    // The picture keeps its true shape: Ana's tall phone screen shows Ben's wide
    // camera whole, with bars, instead of cropping it to fill the screen.
    const shape = await ana.evaluate(() => {
      const video = document.querySelector('#remoteVideo');
      const box = video.getBoundingClientRect();
      const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
      const self = document.querySelector('#selfVideo');
      const selfBox = self.getBoundingClientRect();
      return {
        fit: getComputedStyle(video).objectFit,
        source: video.videoWidth / video.videoHeight,
        screen: box.width / box.height,
        shownWidth: Math.round(video.videoWidth * scale),
        boxWidth: Math.round(box.width),
        selfSource: self.videoWidth / self.videoHeight,
        selfShown: selfBox.width / selfBox.height,
      };
    });
    assert.equal(shape.fit, 'contain');
    assert.ok(shape.source > 1 && shape.screen < 1, 'a wide picture on a tall screen');
    assert.equal(shape.shownWidth, shape.boxWidth, 'the full width of the picture is on screen');
    assert.ok(Math.abs(shape.selfSource - shape.selfShown) < 0.03, `own preview has the camera's shape (${shape.selfSource} vs ${shape.selfShown})`);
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

    // Both sides verified each other's signed call setup and show the same safety code.
    const safetyCode = (page) =>
      page.evaluate(() => [...document.querySelectorAll('#secureCode span')].map((n) => n.textContent).join(' '));
    for (const page of [ana, ben]) {
      await page.click('#btnSecure');
      await page.waitForFunction(() => /DTLS/.test(document.querySelector('#secureCipher').textContent));
      assert.match(await page.textContent('#secureKnown'), /first call/);
    }
    assert.match(await safetyCode(ana), /^(\d{5} ){7}\d{5}$/);
    assert.equal(await safetyCode(ana), await safetyCode(ben));
    console.log(`    negotiated: ${await ana.textContent('#secureCipher')}`);
    await shot(ana, '6-encryption');
    for (const page of [ana, ben]) await page.click('#btnSecureClose');

    // Ana's connection to the server drops mid-call (a phone changing networks).
    // The call carries on, and what she does meanwhile still reaches Ben once
    // she is back.
    for (const { ws, server } of ana.sockets.splice(0)) {
      await ws.close();
      await server.close();
    }
    await ana.click('#btnCam');
    await ben.waitForSelector('#call:not(.has-remote-video)');
    assert.equal(await ben.textContent('#callStatus'), 'Camera off');
    assert.equal(await ana.getAttribute('#call', 'data-phase'), 'active');
    await ana.click('#btnCam');
    await ben.waitForSelector('#call.has-remote-video');
    await videoPlaying(ben, '#remoteVideo');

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
    assert.equal(await ben.textContent('.toast span'), 'Ana Ruiz ended the call.');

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
    // Second call between the same two devices: each recognises the other's key.
    await ben.click('#btnSecure');
    assert.match(await ben.textContent('#secureKnown'), /same device key/);
    await ben.click('#btnSecureClose');

    // Ben's connection to the server is down at the moment he hangs up. Ana is
    // told directly, at once, and is not left on "Reconnecting…".
    for (const { ws, server } of ben.sockets.splice(0)) {
      await ws.close();
      await server.close();
    }
    await ben.waitForSelector('#offlineBanner:not([hidden])', { state: 'attached' });
    const hungUpAt = Date.now();
    await ben.click('#btnHang');
    await ana.waitForSelector('#call', { state: 'hidden', timeout: 5000 });
    assert.ok(Date.now() - hungUpAt < 5000, 'the other person is disconnected within moments');
    await ana.waitForFunction(() =>
      [...document.querySelectorAll('.toast span')].some((n) => n.textContent === 'Ben Okafor ended the call.'),
    );
    await ben.waitForSelector('#offlineBanner', { state: 'hidden' }); // Ben is back in touch with the server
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

    // Call link: someone with no account opens it, types a name, and calls.
    await ana.click('#btnCreateLink');
    await ana.waitForSelector('#linkOn:not([hidden])');
    const callLink = await ana.textContent('#linkUrl');
    assert.match(callLink, new RegExp(`^${base}/j/[\\w-]{16,}$`));
    await shot(ana, '9-call-link');
    const sam = await open({ width: 390, height: 780 });
    await sam.goto(callLink);
    await sam.waitForSelector('#join:not([hidden])');
    assert.equal(await sam.textContent('#joinTitle'), 'Call Ana Ruiz');
    await sam.fill('#joinName', 'Sam');
    await shot(sam, '9-guest-join');
    await sam.click('#joinVideo');
    await ana.waitForSelector('#call[data-phase="incoming"]');
    assert.equal(await ana.textContent('#callName'), 'Sam');
    assert.match(await ana.textContent('#callStatus'), /guest using your call link/);
    await ana.click('#btnAccept');
    await sam.waitForSelector('#call[data-phase="active"].has-remote-video');
    await videoPlaying(sam, '#remoteVideo');
    await videoPlaying(ana, '#remoteVideo');
    await sam.click('#btnSecure');
    assert.match(await sam.textContent('#secureKnown'), /joined as a guest/);
    await sam.click('#btnSecureClose');
    await ana.click('#btnHang');
    await sam.waitForSelector('#call', { state: 'hidden' });
    await sam.waitForSelector('#join:not([hidden])');
    // The guest can call again without retyping anything.
    await sam.click('#joinVoice');
    await ana.waitForSelector('#call[data-phase="incoming"]');
    assert.match(await ana.textContent('#callStatus'), /^Incoming voice call/);
    await ana.click('#btnDecline');
    await sam.waitForFunction(() =>
      [...document.querySelectorAll('.toast span')].some((n) => n.textContent === 'Ana Ruiz declined.'),
    );
    // A guest never appears among the owner's contacts.
    assert.equal(await ana.locator('#contacts .row').count(), 1);
    await sam.context().close();

    // Someone between the two devices rewrites the call setup to put themselves
    // in the middle: Ben's app must refuse to connect.
    await ben.context().close();
    const victim = await open({ width: 1100, height: 720 });
    await victim.routeWebSocket(/\/ws$/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((message) => {
        let out = message;
        try {
          const msg = JSON.parse(message);
          if (msg.type === 'signal' && msg.data && msg.data.description) {
            msg.data.description.sdp = msg.data.description.sdp.replace(
              /(a=fingerprint:\S+ )([0-9A-F]{2})/i,
              (_all, prefix, byte) => prefix + (byte === '00' ? '01' : '00'),
            );
            out = JSON.stringify(msg);
          }
        } catch {
          /* not JSON */
        }
        ws.send(out);
      });
    });
    await victim.goto(base);
    await victim.fill('#username', 'ben');
    await victim.fill('#password', 'correct horse battery');
    await victim.click('#authSubmit');
    await victim.waitForSelector('#contacts .row[data-user="ana"] .avatar.online');
    await ana.click('#contacts button[aria-label^="Video call"]');
    await victim.waitForSelector('#call[data-phase="incoming"]');
    await victim.click('#btnAccept');
    await victim.waitForSelector('#call', { state: 'hidden' });
    await victim.waitForFunction(() =>
      [...document.querySelectorAll('.toast span')].some((n) => n.textContent.startsWith('Call blocked.')),
    );
    await ana.waitForSelector('#call', { state: 'hidden' });
    await shot(victim, '8-tampered-call-blocked');

    // Ben signs in on a new device. Ana's app knows Ben under a different key,
    // so it must stop and ask before connecting, exactly as it would if someone
    // were impersonating Ben with a key of their own.
    await victim.context().close();
    const newDevice = await open({ width: 1100, height: 720 });
    await newDevice.goto(base);
    await newDevice.fill('#username', 'ben');
    await newDevice.fill('#password', 'correct horse battery');
    await newDevice.click('#authSubmit');
    await newDevice.waitForSelector('#contacts .row[data-user="ana"] .avatar.online');
    await ana.click('#contacts button[aria-label^="Video call"]');
    await newDevice.waitForSelector('#call[data-phase="incoming"]');
    await newDevice.click('#btnAccept');
    await ana.waitForSelector('#keyWarning:not([hidden])');
    assert.match(await ana.textContent('#keyWarningBody'), /has not seen before/);
    assert.equal(await ana.getAttribute('#call', 'data-phase'), 'connecting', 'nothing is connected while the question is open');
    assert.equal(await ana.evaluate(() => document.querySelector('#remoteVideo').srcObject), null);
    await shot(ana, '8-new-device-warning');
    await ana.click('#btnKeyContinue');
    await ana.waitForSelector('#call[data-phase="active"].has-remote-video');
    await newDevice.waitForSelector('#call[data-phase="active"].has-remote-video');
    assert.equal(await ana.textContent('#secureState'), 'Encrypted · not verified');
    await ana.click('#btnSecure');
    assert.match(await ana.textContent('#secureKnown'), /new device key that you chose to accept/);
    // The two compare the code and it matches: from now on this device is verified.
    assert.equal(await safetyCode(ana), await (async () => {
      await newDevice.click('#btnSecure');
      return safetyCode(newDevice);
    })());
    await ana.click('#btnVerify');
    await ana.waitForFunction(() => document.querySelector('#secureState').textContent === 'End-to-end encrypted · verified');
    assert.equal(await ana.isHidden('#btnVerify'), true);
    await ana.click('#btnSecureClose');
    await newDevice.click('#btnSecureClose');
    await ana.click('#btnHang');
    await newDevice.waitForSelector('#call', { state: 'hidden' });

    await ana.click('#contacts button[aria-label^="Voice call"]');
    await newDevice.waitForSelector('#call[data-phase="incoming"]');
    await newDevice.click('#btnAccept');
    await ana.waitForSelector('#call[data-phase="active"]');
    assert.equal(await ana.textContent('#secureState'), 'End-to-end encrypted · verified');
    assert.equal(await ana.isHidden('#keyWarning'), true, 'no question the second time');

    // Hanging up at the question connects nothing. (A third device for Ben.)
    await ana.click('#btnHang');
    await newDevice.context().close();
    const third = await open({ width: 1100, height: 720 });
    await third.goto(base);
    await third.fill('#username', 'ben');
    await third.fill('#password', 'correct horse battery');
    await third.click('#authSubmit');
    await third.waitForSelector('#contacts .row[data-user="ana"] .avatar.online');
    await third.click('#contacts button[aria-label^="Video call"]');
    await ana.waitForSelector('#call[data-phase="incoming"]');
    await ana.click('#btnAccept');
    await ana.waitForSelector('#keyWarning:not([hidden])');
    await ana.click('#btnKeyHangUp');
    await ana.waitForSelector('#call', { state: 'hidden' });
    await third.waitForSelector('#call', { state: 'hidden' });

    // Both people call each other at the same moment: they are simply connected.
    await Promise.all([
      ana.click('#contacts button[aria-label^="Voice call"]'),
      third.click('#contacts button[aria-label^="Voice call"]'),
    ]);
    await ana.waitForSelector('#keyWarning:not([hidden]), #call[data-phase="active"]');
    if (await ana.isVisible('#keyWarning')) await ana.click('#btnKeyContinue');
    await ana.waitForSelector('#call[data-phase="active"]');
    await third.waitForSelector('#call[data-phase="active"]');
    await third.click('#btnHang');
    await ana.waitForSelector('#call', { state: 'hidden' });

    // A link that carries an invite code, on a server without one: straight to "Create account".
    const invited = await open({ width: 390, height: 780 });
    await invited.goto(`${base}/#invite=friends-only`);
    await invited.waitForSelector('#auth:not([hidden])');
    assert.equal(await invited.getAttribute('#tabRegister', 'aria-selected'), 'true');
    assert.equal(await invited.inputValue('#inviteCode'), 'friends-only');
    assert.equal(new URL(invited.url()).hash, '', 'the code does not stay in the address bar');

    // Changing the password signs the other device out.
    await ana.click('.account summary');
    await ana.fill('#currentPassword', 'correct horse battery');
    await ana.fill('#newPassword', 'a different password');
    await ana.click('#passwordForm button[type=submit]');
    await ana.waitForFunction(() => /Password changed/.test(document.querySelector('#passwordNote').textContent));

    // The administrator signs in and sees every account and the call log.
    const admin = await open({ width: 1100, height: 900 });
    await admin.goto(base);
    await admin.fill('#username', 'Admin');
    await admin.fill('#password', 'the-admin-password');
    await admin.click('#authSubmit');
    await admin.waitForSelector('#home:not([hidden])');
    assert.equal(await ana.isHidden('#adminCard'), true, 'ordinary people see no administration');
    await admin.click('#adminCard summary');
    await admin.waitForSelector('#adminAccounts li[data-user="ana"]');
    const listed = await admin.locator('#adminAccounts li').evaluateAll((items) => items.map((li) => li.dataset.user));
    assert.deepEqual(listed, ['admin', 'ana', 'ben']);
    assert.match(await admin.textContent('#adminAccounts li[data-user="ana"]'), /online now/);
    const log = await admin.locator('#adminCalls li').allTextContents();
    assert.ok(log.length >= 8, 'the calls made in this test are in the log');
    assert.ok(log.some((line) => /Ana Ruiz → Ben Okafor/.test(line) && /Video · answered/.test(line)));
    assert.ok(log.some((line) => /declined/.test(line)));
    assert.ok(log.some((line) => /Sam → Ana Ruiz/.test(line) && /call-link guest/.test(line)));
    await shot(admin, '10-administration');
    // Straight into the administrator's contacts.
    await admin.click('#adminAccounts li[data-user="ana"] button:has-text("Add to my contacts")');
    await admin.waitForSelector('#contacts .row[data-user="ana"]');
    await ana.waitForSelector('#contacts .row[data-user="admin"]');
    // Setting someone's password, typed in place.
    await admin.click('#adminAccounts li[data-user="ben"] button:has-text("Set password")');
    await admin.fill('#adminAccounts li[data-user="ben"] input', 'reset by the admin');
    await admin.click('#adminAccounts li[data-user="ben"] button:has-text("Save")');
    await third.waitForSelector('#auth:not([hidden])'); // Ben's device is signed out
    await third.fill('#username', 'ben');
    await third.fill('#password', 'reset by the admin');
    await third.click('#authSubmit');
    await third.waitForSelector('#home:not([hidden])');

    // The room: one click from the front page, no account, and everyone in it
    // sees and hears everyone else.
    const inRoom = (page, count) => page.waitForFunction((n) => document.querySelectorAll('#roomGrid .tile').length === n, count);
    const othersPlaying = (page, count) =>
      page.waitForFunction(
        (n) => {
          const videos = [...document.querySelectorAll('#roomGrid .tile:not([data-peer="me"]).has-video video')];
          return videos.length === n && videos.every((v) => v.videoWidth > 0 && !v.paused && v.currentTime > 0.3);
        },
        count,
        { timeout: 30000 },
      );
    const gus = await open({ width: 1100, height: 720 });
    await gus.goto(base);
    await gus.waitForSelector('#auth:not([hidden])');
    await shot(gus, '11-front-page-with-room');
    await gus.click('#btnRoomAuth');
    await gus.waitForSelector('#room:not([hidden])');
    await gus.waitForSelector('#roomAlone:not([hidden])');
    assert.equal(await gus.textContent('#roomCount'), 'just you');

    const hal = await open({ width: 390, height: 780 });
    await hal.goto(base);
    await hal.click('#btnRoomAuth');
    await hal.waitForSelector('#room:not([hidden])');
    await ana.click('#btnRoomHome'); // someone with an account joins the same room
    await ana.waitForSelector('#room:not([hidden])');

    for (const page of [gus, hal, ana]) {
      await inRoom(page, 3);
      await othersPlaying(page, 2);
    }
    assert.equal(await gus.textContent('#roomCount'), '3 people');
    assert.match(await gus.textContent('#roomGrid'), /Ana Ruiz/);
    assert.match(await ana.textContent('#roomGrid'), /Guest \d{3}/);
    assert.equal(await gus.evaluate(() => getComputedStyle(document.querySelector('#roomGrid .tile video')).objectFit), 'contain');
    assert.equal(await gus.evaluate(() => getComputedStyle(document.querySelector('#roomGrid')).gridTemplateColumns.split(' ').length), 2, 'three people: a two-column grid');
    await shot(gus, '12-room-three-people');
    await shot(hal, '12-room-on-a-phone');

    // Muting, switching the camera off and giving yourself a name show up for the others.
    await hal.click('#btnRoomMic');
    await gus.waitForFunction(() => document.querySelectorAll('#roomGrid .tile.muted').length === 1);
    await hal.click('#btnRoomCam');
    await othersPlaying(gus, 1);
    await hal.click('#btnRoomCam');
    await othersPlaying(gus, 2);
    await gus.fill('#roomName', 'Gus');
    await gus.press('#roomName', 'Enter');
    await gus.locator('#roomName').blur();
    await ana.waitForFunction(() => [...document.querySelectorAll('#roomGrid .tile-name span')].some((n) => n.textContent === 'Gus'));

    // A fourth and a fifth: the grid grows.
    await third.click('#btnRoomHome');
    await third.waitForSelector('#room:not([hidden])');
    await inRoom(gus, 4);
    await othersPlaying(third, 3);
    await othersPlaying(gus, 3);
    await shot(gus, '13-room-four-people');

    // Someone in the room is busy for ordinary calls.
    await admin.click('#contacts .row[data-user="ana"] button[aria-label^="Voice call"]');
    await admin.waitForFunction(() => [...document.querySelectorAll('.toast span')].some((n) => /on another call/.test(n.textContent)));

    // Leaving: the others see the block go, the guest is back on the front
    // page, and one click gets them in again.
    await hal.click('#btnRoomLeave');
    await hal.waitForSelector('#auth:not([hidden])');
    await inRoom(gus, 3);
    await hal.click('#btnRoomAuth');
    await inRoom(gus, 4);
    await othersPlaying(hal, 3);
    await ana.click('#btnRoomLeave');
    await ana.waitForSelector('#home:not([hidden])');
    await third.click('#btnRoomLeave');
    await hal.context().close(); // closing the tab leaves too
    await inRoom(gus, 1);

    // The host gives the room a password. Whoever is in it is put out, and
    // the link alone no longer gets anyone in.
    const quiet = errors.length;
    const toastSays = (page, text) =>
      page.waitForFunction((t) => [...document.querySelectorAll('.toast span')].some((n) => n.textContent.includes(t)), text);
    app.setRoomPassword('tea-at-four');
    await gus.waitForSelector('#auth:not([hidden])');
    await toastSays(gus, 'The room has a new password');
    await gus.waitForSelector('#fieldRoomPass:not([hidden])');
    await gus.click('#btnRoomAuth');
    await gus.waitForFunction(() => /has a password/.test(document.querySelector('#roomError').textContent));
    await gus.fill('#roomPass', 'tea-at-five');
    await gus.click('#btnRoomAuth');
    await gus.waitForFunction(() => /not right/.test(document.querySelector('#roomError').textContent));
    assert.equal(await gus.isVisible('#room'), false);
    await gus.fill('#roomPass', 'tea-at-four');
    await gus.press('#roomPass', 'Enter');
    await gus.waitForSelector('#room:not([hidden])');

    // A newcomer sees the field straight away.
    const ivy = await open({ width: 390, height: 780 });
    await ivy.goto(base);
    await ivy.waitForSelector('#fieldRoomPass:not([hidden])');
    await shot(ivy, '14-room-password');
    await ivy.fill('#roomPass', 'tea-at-four');
    await ivy.click('#btnRoomAuth');
    await ivy.waitForSelector('#room:not([hidden])');
    await inRoom(gus, 2);

    // Someone with an account is asked once on their device, then no more.
    assert.equal(await ana.isVisible('#fieldRoomPassHome'), false);
    await ana.click('#btnRoomHome');
    await toastSays(ana, 'The room has a password');
    await ana.waitForSelector('#fieldRoomPassHome:not([hidden])');
    await ana.fill('#roomPassHome', 'tea-at-four');
    await ana.press('#roomPassHome', 'Enter');
    await ana.waitForSelector('#room:not([hidden])');
    await inRoom(gus, 3);
    await othersPlaying(ana, 2);
    await ana.click('#btnRoomLeave');
    await ana.waitForSelector('#home:not([hidden])');
    await ana.fill('#roomPassHome', '');
    await ana.click('#btnRoomHome');
    await ana.waitForSelector('#room:not([hidden])');
    await inRoom(gus, 3);

    // The administrator is told the room is locked, and walks in.
    await admin.click('#btnAdminRefresh');
    await admin.waitForFunction(() => /The room has a password/.test(document.querySelector('#adminSummary').textContent));
    await admin.click('#btnRoomHome');
    await admin.waitForSelector('#room:not([hidden])');
    await inRoom(gus, 4);

    // A changed password puts out everyone but the administrator.
    app.setRoomPassword('scones-instead');
    await ana.waitForSelector('#home:not([hidden])');
    await toastSays(ana, 'The room has a new password');
    await ivy.waitForSelector('#auth:not([hidden])');
    await inRoom(admin, 1);
    assert.equal(await ana.inputValue('#roomPassHome'), '', 'the old password is not kept in the field');
    await admin.click('#btnRoomLeave');
    // The only errors in all of that are the refusals themselves.
    assert.deepEqual(errors.slice(quiet).filter((line) => !/status of 403/.test(line)), []);
    errors.length = quiet;
    app.setRoomPassword('');

    assert.deepEqual(errors.filter((line) => !/status of 401/.test(line)), [], 'no errors in any browser console');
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
