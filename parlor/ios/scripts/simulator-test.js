'use strict';

/*
 * Runs the iPhone app in Apple's iPhone simulator and checks that it starts,
 * shows its own first-run page without contacting anything, loads Parlor from
 * a server once pointed at one, remembers that server, and finds its way back
 * by itself after the server has been away.
 *
 * Needs a Mac with Xcode, and a simulator build of the app:
 *
 *   xcodegen generate
 *   xcodebuild -project Parlor.xcodeproj -scheme Parlor -configuration Debug \
 *     -sdk iphonesimulator -derivedDataPath build CODE_SIGNING_ALLOWED=NO build
 *   node scripts/simulator-test.js build/Build/Products/Debug-iphonesimulator/Parlor.app
 *
 * Set SHOTS=/some/dir to save screenshots of the simulated phone.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createApp } = require('../../server');

const BUNDLE = 'app.parlor.calls';
const SHOTS = process.env.SHOTS;
const appPath = process.argv[2];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const simctl = (args, env) =>
  execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });

async function waitFor(what, seconds, check) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(1000);
  }
  throw new Error(`Timed out after ${seconds}s waiting for ${what}`);
}

// The newest available iPhone in the simulator's list.
function pickPhone() {
  const { devices } = JSON.parse(simctl(['list', 'devices', 'available', '--json']));
  const runtimes = Object.keys(devices).filter((name) => /iOS/.test(name)).sort();
  for (const runtime of runtimes.reverse()) {
    const phone = devices[runtime].find((device) => /^iPhone/.test(device.name));
    if (phone) return { ...phone, runtime: runtime.split('.').pop() };
  }
  throw new Error('No iPhone simulator is installed.');
}

const running = (udid) => simctl(['spawn', udid, 'launchctl', 'list']).includes(BUNDLE);

async function main() {
  assert.ok(appPath && fs.existsSync(appPath), 'pass the path to the simulator build of Parlor.app');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'parlor-ios-'));
  const seen = [];
  const startServer = async (port) => {
    const started = createApp({ dataDir, push: false });
    started.server.on('request', (req) => seen.push({ url: req.url, agent: String(req.headers['user-agent'] || '') }));
    await new Promise((resolve, reject) => {
      started.server.once('error', reject);
      started.server.listen(port, '127.0.0.1', resolve);
    });
    return started;
  };
  let app = await startServer(0);
  const port = app.server.address().port;
  const serverUrl = `http://127.0.0.1:${port}`;

  const phone = pickPhone();
  console.log(`    simulator: ${phone.name} (${phone.runtime})`);
  const shot = (name) => {
    if (SHOTS) simctl(['io', phone.udid, 'screenshot', path.join(SHOTS, `${name}.png`)]);
  };

  try {
    if (phone.state !== 'Booted') simctl(['boot', phone.udid]);
    simctl(['bootstatus', phone.udid, '-b']);
    try {
      simctl(['uninstall', phone.udid, BUNDLE]); // start without a remembered server
    } catch {
      /* not installed */
    }
    simctl(['install', phone.udid, appPath]);

    // First launch: the app asks for the server link and talks to nobody.
    simctl(['launch', phone.udid, BUNDLE]);
    await sleep(10000);
    assert.ok(running(phone.udid), 'the app is still running ten seconds after its first launch');
    assert.equal(seen.length, 0, 'nothing was contacted before a server was chosen');
    shot('1-first-launch');
    console.log('ok  app starts and waits for a server link');

    // Pointed at a server: it loads Parlor from it, identifying itself as the app.
    simctl(['terminate', phone.udid, BUNDLE]);
    simctl(['launch', phone.udid, BUNDLE], { SIMCTL_CHILD_PARLOR_SERVER: serverUrl });
    const fromApp = (file) => seen.some((req) => req.url === file && /ParlorIOS/.test(req.agent));
    await waitFor('the app to load Parlor from the server', 90, () => fromApp('/app.js') && fromApp('/api/config'));
    await sleep(3000);
    assert.ok(running(phone.udid), 'the app is still running with Parlor loaded');
    shot('2-parlor-loaded');
    console.log('ok  app loads Parlor from the server');

    // It remembers the server for next time.
    seen.length = 0;
    simctl(['terminate', phone.udid, BUNDLE]);
    simctl(['launch', phone.udid, BUNDLE]);
    await waitFor('the app to reopen the same server by itself', 60, () => fromApp('/api/config'));
    console.log('ok  app remembers its server');

    // The server is away when the app opens: the app shows its own page and
    // keeps trying, and is back by itself once the server returns.
    simctl(['terminate', phone.udid, BUNDLE]);
    await app.close();
    app = null;
    seen.length = 0;
    simctl(['launch', phone.udid, BUNDLE]);
    await sleep(8000);
    assert.ok(running(phone.udid), 'the app is still running while its server is away');
    assert.equal(seen.length, 0, 'the server really was away');
    shot('3-server-away');
    app = await startServer(port);
    await waitFor('the app to come back once the server returned', 120, () => fromApp('/api/config'));
    await sleep(3000);
    shot('4-back-again');
    console.log('ok  app returns by itself after the server was away');
    console.log('ios: all checks passed');
  } finally {
    try {
      simctl(['terminate', phone.udid, BUNDLE]);
    } catch {
      /* not running */
    }
    if (app) await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
