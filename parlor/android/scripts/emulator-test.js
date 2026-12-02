'use strict';

/*
 * Runs the Android app on an emulator (or a phone plugged in over USB) and
 * checks that it really works: it connects to a Parlor server, signs up, holds
 * a video call with a desktop browser, and rings with a notification when a
 * call arrives while the app is in the background.
 *
 * The server runs on this computer; "adb reverse" makes it reachable from the
 * phone as http://localhost, so no public link is needed.
 *
 * Needs: adb with one device attached, a debug build of the app installed
 * (the debug build lets this script drive the page inside the app), and
 * Playwright with Chromium.
 *
 *   adb install -r -g app/build/outputs/apk/debug/app-debug.apk
 *   node scripts/emulator-test.js
 *
 * Set SHOTS=/some/dir to save screenshots of the phone screen.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium, _android: android } = require('playwright');
const { createApp } = require('../../server');

const PKG = 'app.parlor.calls';
const SHOTS = process.env.SHOTS;
const PASSWORD = 'correct horse battery';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function phoneShot(name) {
  if (!SHOTS) return;
  const png = execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 });
  fs.writeFileSync(path.join(SHOTS, `${name}.png`), png);
}

async function waitFor(what, seconds, check) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      /* try again */
    }
    await sleep(1000);
  }
  throw new Error(`Timed out after ${seconds}s waiting for ${what}`);
}

// Connects to the page inside the app (possible because it is a debug build).
// A phone that has only just booted sometimes closes apps while it finishes
// setting itself up; if ours has gone, open it again.
async function attachToApp() {
  for (let attempt = 1; ; attempt += 1) {
    const [device] = await android.devices();
    assert.ok(device, 'adb shows a device');
    try {
      if (!adb('shell', `pidof ${PKG} || true`).trim()) adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
      const view = await device.webView({ pkg: PKG }, { timeout: 30000 });
      const page = await view.page();
      page.setDefaultTimeout(45000);
      return { device, page };
    } catch (err) {
      await device.close().catch(() => {});
      if (attempt === 3) throw err;
      console.log(`    could not reach the app (${err.message.split('\n')[0]}); trying again`);
    }
  }
}

// What is on the phone's screen, as text. Printed when something goes wrong.
function screenText() {
  try {
    adb('shell', 'uiautomator', 'dump', '/sdcard/parlor-ui.xml');
    const xml = adb('shell', 'cat', '/sdcard/parlor-ui.xml');
    const texts = [...xml.matchAll(/(?:text|content-desc)="([^"]+)"/g)].map((match) => match[1]);
    return [...new Set(texts)].join(' | ') || '(nothing readable)';
  } catch (err) {
    return `(could not read the screen: ${err.message.split('\n')[0]})`;
  }
}

async function register(page, username, displayName) {
  await page.waitForSelector('#auth:not([hidden])', { timeout: 60000 });
  await page.click('#tabRegister');
  await page.fill('#displayName', displayName);
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.click('#authSubmit');
  await page.waitForSelector('#home:not([hidden])');
}

const mediaState = (page) =>
  page.evaluate(() => {
    const video = document.querySelector('#remoteVideo');
    const stream = video.srcObject;
    return {
      phase: document.querySelector('#call').dataset.phase,
      remoteVideoShown: document.querySelector('#call').classList.contains('has-remote-video'),
      width: video.videoWidth,
      time: video.currentTime,
      audioTracks: stream ? stream.getAudioTracks().length : 0,
      videoTracks: stream ? stream.getVideoTracks().length : 0,
    };
  });

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parlor-android-'));
  const app = createApp({ dataDir, push: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  let browser = null;
  let app2 = null;

  try {
    const serverUrl = `http://localhost:${port}`;
    adb('reverse', `tcp:${port}`, `tcp:${port}`);

    // --- the phone: first launch, enter the link, create an account
    adb('logcat', '-c');
    adb('shell', 'am', 'force-stop', PKG);
    adb('shell', 'pm', 'clear', PKG);
    for (const permission of ['CAMERA', 'RECORD_AUDIO', 'POST_NOTIFICATIONS']) {
      adb('shell', 'pm', 'grant', PKG, `android.permission.${permission}`);
    }
    adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);

    app2 = await attachToApp();
    await app2.page.waitForSelector('#url');
    phoneShot('1-connect');
    await app2.page.fill('#url', serverUrl);
    await app2.page.click('button[type=submit]').catch(() => {});
    await sleep(3000);
    // Leaving the app's own page for the server can replace the page we are
    // attached to; if so, attach again.
    if (app2.page.isClosed()) {
      await app2.device.close().catch(() => {});
      app2 = await attachToApp();
    }
    const ana = app2.page;
    console.log(`    app is showing ${ana.url()}`);
    await register(ana, 'ana', 'Ana Ruiz');
    assert.ok(await ana.evaluate(() => Boolean(window.parlorShell)), 'page sees the app bridge');
    console.log('ok  app connected to the server and created an account');

    const services = adb('shell', 'dumpsys', 'activity', 'services', PKG);
    assert.match(services, /KeepAliveService/, 'background service is running');
    assert.match(services, /isForeground=true/, 'background service is in the foreground state');
    console.log('ok  "ready for calls" background service is running');

    // --- a desktop browser on this machine plays the other person
    browser = await chromium.launch({
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        // The emulator cannot resolve the .local names Chromium uses to hide local addresses.
        '--disable-features=WebRtcHideLocalIpsWithMdns',
      ],
    });
    const ben = await (await browser.newContext()).newPage();
    ben.setDefaultTimeout(45000);
    await ben.goto(serverUrl);
    await register(ben, 'ben', 'Ben Okafor');

    await ben.fill('#addUsername', 'ana');
    await ben.click('#addForm button');
    await ana.click('#requests button[aria-label^="Accept"]');
    await ben.waitForSelector('#contacts .row[data-user="ana"] .avatar.online');
    await ana.waitForSelector('#contacts .row[data-user="ben"] .avatar.online');
    phoneShot('2-contacts');
    console.log('ok  contact request accepted on the phone');

    // --- video call, browser to phone
    await ben.click('#contacts button[aria-label^="Video call"]');
    await ana.waitForSelector('#call[data-phase="incoming"]');
    phoneShot('3-incoming');
    await ana.click('#btnAccept');
    await ben.waitForSelector('#call[data-phase="active"]', { timeout: 60000 });
    await ana.waitForSelector('#call[data-phase="active"]', { timeout: 60000 });
    await sleep(3000);
    const benSees = await mediaState(ben);
    const anaSees = await mediaState(ana);
    console.log('    browser receives from phone:', JSON.stringify(benSees));
    console.log('    phone receives from browser:', JSON.stringify(anaSees));
    phoneShot('4-in-call');
    assert.equal(benSees.audioTracks, 1, 'browser receives the phone microphone');
    assert.ok(anaSees.remoteVideoShown && anaSees.width > 0 && anaSees.time > 0, 'phone plays video from the browser');
    assert.ok(benSees.remoteVideoShown && benSees.width > 0 && benSees.time > 0, 'browser plays video from the phone camera');
    console.log('ok  video call connected in both directions');

    // During a call the app asks Android to let it keep the microphone and
    // camera if the person switches to another app.
    const during = adb('shell', 'dumpsys', 'activity', 'services', PKG);
    const types = (/isForeground=true[^\n]*/.exec(during) || [''])[0];
    console.log(`    background service during the call: ${types}`);
    assert.match(during, /isForeground=true/, 'background service still running during the call');

    await ben.click('#btnHang');
    await ana.waitForSelector('#call', { state: 'hidden' });

    // --- a call arrives while the app is in the background
    adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    await sleep(15000); // long enough for Android to freeze an app that isn't allowed to keep running
    await ben.click('#contacts button[aria-label^="Voice call"]');
    await waitFor('the incoming-call notification', 30, () =>
      /Ben Okafor is calling/.test(adb('shell', 'dumpsys', 'notification', '--noredact')),
    );
    phoneShot('5-background-ring');
    console.log('ok  phone rings with a notification while the app is in the background');

    adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
    await ana.waitForSelector('#call[data-phase="incoming"]');
    await ana.click('#btnAccept');
    await ben.waitForSelector('#call[data-phase="active"]', { timeout: 60000 });
    await waitFor('the notification to clear once answered', 15, () =>
      !/Ben Okafor is calling/.test(adb('shell', 'dumpsys', 'notification', '--noredact')),
    );
    console.log('ok  call answered from the background');
    await ben.click('#btnHang');
    await ana.waitForSelector('#call', { state: 'hidden' });

    const crashes = adb('logcat', '-d', '-s', 'AndroidRuntime:E');
    assert.ok(!crashes.includes(PKG), `the app did not crash\n${crashes}`);
    console.log('android: all checks passed');
  } finally {
    if (SHOTS) {
      try {
        phoneShot('9-final');
      } catch {
        /* no device */
      }
    }
    if (app2) await app2.device.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
    try {
      adb('reverse', '--remove-all');
    } catch {
      /* no device */
    }
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    try {
      console.error(`app process: ${adb('shell', `pidof ${PKG} || true`).trim() || 'not running'}`);
      console.error(`on screen: ${screenText()}`);
      console.error(adb('shell', 'dumpsys', 'activity', 'exit-info', PKG).split('\n').slice(0, 45).join('\n'));
      console.error(adb('shell', 'cat', '/proc/meminfo').split('\n').slice(0, 3).join('\n'));
      console.error(adb('logcat', '-d').split('\n').filter((line) => /Killing|lowmemorykiller|lmkd|Fatal signal|FATAL|has died|RenderProcess|render process/i.test(line)).slice(-30).join('\n'));
      console.error(adb('logcat', '-b', 'crash', '-d').split('\n').slice(-60).join('\n'));
      console.error(adb('logcat', '-d', '*:W').split('\n').filter((line) => /parlor|AndroidRuntime|chromium/i.test(line)).slice(-40).join('\n'));
    } catch {
      /* no device */
    }
    process.exit(1);
  },
);
