'use strict';

/*
 * The ways a person gets in from a phone, on a phone-sized screen: a link that
 * carries the invite code, typing the code by hand (sloppily), correcting a
 * wrong code, adding a password afterwards, and opening someone's call link.
 *
 * Runs in Chromium by default. ENGINE=webkit runs it in the engine Safari uses,
 * which is how the iPhone experience is checked:
 *
 *   npx playwright install webkit
 *   ENGINE=webkit node test/mobile.js
 *
 * Set SHOTS=/some/dir to save screenshots.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const playwright = require('playwright');
const { createApp } = require('../server');

const ENGINE = process.env.ENGINE === 'webkit' ? 'webkit' : 'chromium';
const SHOTS = process.env.SHOTS;
const CODE = 'k7m2-x9pq';

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parlor-mobile-'));
  const app = createApp({ dataDir, push: false, inviteCode: CODE });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://localhost:${app.server.address().port}`;
  const browser = await playwright[ENGINE].launch();
  const errors = [];

  const phone = async () => {
    const context = await browser.newContext({ ...playwright.devices['iPhone 13'] });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      // A refused sign-up is reported by the browser as a failed request; that is expected here.
      if (msg.type() === 'error' && !/status of 40[13]/.test(msg.text())) errors.push(msg.text());
    });
    return page;
  };
  const shot = async (page, name) => {
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${ENGINE}-${name}.png`) });
  };

  try {
    // 1. The link from the host, code included: a name is all that is asked for.
    const sam = await phone();
    await sam.goto(`${base}/#invite=${CODE.toUpperCase()}`);
    await sam.waitForSelector('#auth:not([hidden])');
    assert.equal(await sam.getAttribute('#tabJoin', 'aria-selected'), 'true');
    assert.equal(await sam.inputValue('#inviteCode'), CODE.toUpperCase());
    assert.equal(await sam.isVisible('#inviteCode'), true, 'the code is shown, so it can be corrected');
    assert.equal(await sam.isVisible('#username'), false);
    assert.equal(await sam.isVisible('#password'), false);
    await sam.fill('#displayName', 'Sam Lee');
    await shot(sam, '1-quick-join');
    await sam.click('#authSubmit');
    await sam.waitForSelector('#home:not([hidden])');
    const username = (await sam.textContent('#meUsername')).replace('@', '');
    assert.match(username, /^samlee_\d{4}$/);
    await shot(sam, '2-home');

    // 2. Add a password afterwards, then sign in with it like any account.
    await sam.click('.account summary');
    assert.equal(await sam.isVisible('#currentPassword'), false, 'nothing to confirm: there was no password');
    assert.equal(await sam.textContent('#btnPassword'), 'Set a password');
    await sam.fill('#newPassword', 'correct horse battery');
    await sam.click('#btnPassword');
    await sam.waitForFunction(() => /Password set/.test(document.querySelector('#passwordNote').textContent));
    await sam.waitForFunction(() => document.querySelector('#btnPassword').textContent === 'Change password');
    await sam.click('#btnLogout');
    await sam.waitForSelector('#auth:not([hidden])');
    assert.equal(await sam.getAttribute('#tabLogin', 'aria-selected'), 'true');
    await sam.fill('#username', username);
    await sam.fill('#password', 'correct horse battery');
    await sam.click('#authSubmit');
    await sam.waitForSelector('#home:not([hidden])');

    // 3. Only the address was typed: choose Quick join, get the code wrong, fix it.
    const kim = await phone();
    await kim.goto(base);
    await kim.waitForSelector('#auth:not([hidden])');
    assert.equal(await kim.getAttribute('#tabLogin', 'aria-selected'), 'true');
    await kim.click('#tabJoin');
    await kim.fill('#displayName', 'Kim');
    await kim.fill('#inviteCode', 'k7m2-x9pz');
    await kim.click('#authSubmit');
    await kim.waitForSelector('#authError:not([hidden])');
    assert.match(await kim.textContent('#authError'), /invite code is not right/);
    await shot(kim, '3-wrong-code');
    await kim.fill('#inviteCode', ' K7M2 x9pq '); // as a phone keyboard might leave it
    await kim.click('#authSubmit');
    await kim.waitForSelector('#home:not([hidden])');

    // 4. A full account with the code typed by hand.
    const lee = await phone();
    await lee.goto(base);
    await lee.click('#tabRegister');
    await lee.fill('#displayName', 'Lee');
    await lee.fill('#username', 'lee');
    await lee.fill('#password', 'correct horse battery');
    await lee.fill('#inviteCode', 'K7M2X9PQ');
    await lee.click('#authSubmit');
    await lee.waitForSelector('#home:not([hidden])');

    // 5. Kim's call link opens for someone with no account and no code.
    await kim.click('#btnCreateLink');
    await kim.waitForSelector('#linkOn:not([hidden])');
    const callLink = await kim.textContent('#linkUrl');
    const guest = await phone();
    await guest.goto(callLink);
    await guest.waitForSelector('#join:not([hidden])');
    assert.equal(await guest.textContent('#joinTitle'), 'Call Kim');
    await shot(guest, '4-call-link');

    // 6. The room: the host's link, one tap, and you are in (here without a
    //    camera, as on a phone that refuses it), then out again.
    const roomGuest = await phone();
    await roomGuest.goto(`${base}/#invite=${CODE}`);
    await roomGuest.waitForSelector('#btnRoomAuth');
    assert.equal(await roomGuest.isVisible('#roomCode'), false, 'the code came with the link');
    await roomGuest.click('#btnRoomAuth');
    await roomGuest.waitForSelector('#room:not([hidden])');
    await roomGuest.waitForFunction(() => document.querySelectorAll('#roomGrid .tile').length === 1);
    assert.match(await roomGuest.textContent('#roomGrid'), /Guest \d{3} \(you\)/);
    await shot(roomGuest, '5-room');
    await roomGuest.click('#btnRoomLeave');
    await roomGuest.waitForSelector('#auth:not([hidden])');

    // Typing only the address: the room asks for the code, and takes it sloppy.
    const typed = await phone();
    await typed.goto(base);
    await typed.click('#btnRoomAuth');
    await typed.waitForSelector('#roomError:not([hidden])');
    await typed.fill('#roomCode', 'K7M2 X9PQ');
    await typed.click('#btnRoomAuth');
    await typed.waitForSelector('#room:not([hidden])');
    await typed.click('#btnRoomLeave');

    // 7. A room with a password: the link still carries the invite code, and
    // the password is the one thing to type.
    app.setRoomPassword('tea-at-four');
    const locked = await phone();
    await locked.goto(`${base}/#invite=${CODE}`);
    await locked.waitForSelector('#fieldRoomPass:not([hidden])');
    assert.equal(await locked.isVisible('#roomCode'), false, 'the code came with the link');
    await shot(locked, '6-room-password');
    await locked.tap('#btnRoomAuth');
    await locked.waitForFunction(() => /has a password/.test(document.querySelector('#roomError').textContent));
    assert.equal(await locked.isVisible('#room'), false);
    await locked.fill('#roomPass', 'tea-at-four');
    await locked.tap('#btnRoomAuth');
    await locked.waitForSelector('#room:not([hidden])');
    await locked.waitForFunction(() => document.querySelectorAll('#roomGrid .tile').length === 1);
    await locked.click('#btnRoomLeave');
    await locked.waitForSelector('#auth:not([hidden])');
    await locked.tap('#btnRoomAuth'); // already let in on this phone: not asked twice
    await locked.waitForSelector('#room:not([hidden])');
    await locked.click('#btnRoomLeave');
    app.setRoomPassword('');

    assert.deepEqual(errors, [], 'no errors on any page');
    console.log(`mobile (${ENGINE}): all checks passed`);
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
