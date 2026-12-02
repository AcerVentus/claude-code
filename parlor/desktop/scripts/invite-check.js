'use strict';

/*
 * Drives the server app's window the way a host would and checks that invite
 * codes behave: the code the app shows is the code the server accepts, a new
 * code works the moment it is made, the old one stops working, and none of it
 * restarts the server or disturbs people who are signed in.
 *
 * Needs Playwright (it finds the electron binary in this folder):
 *   npm run prepare-core && node scripts/invite-check.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron, chromium } = require('playwright');

const root = path.join(__dirname, '..');

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parlor-invite-'));
  const app = await electron.launch({
    executablePath: require(path.join(root, 'node_modules', 'electron')),
    args: [path.join(root, 'server-main.js'), '--no-sandbox'],
    env: { ...process.env, PARLOR_DATA_DIR: tmp },
  });
  const browser = await chromium.launch();
  try {
    const host = await app.firstWindow();
    await host.waitForFunction(() => /Running/.test(document.querySelector('#statusText').textContent));
    assert.match(await host.textContent('#version'), /^v\d+\.\d+$/);
    const state = () => JSON.parse(fs.readFileSync(path.join(tmp, 'state.json'), 'utf8'));
    const address = state().localUrl;
    const shown = () => host.textContent('#codeShown');

    let count = 0;
    const join = async (code) => {
      const page = await browser.newPage();
      await page.goto(address);
      await page.click('#tabJoin');
      await page.fill('#displayName', `Tester ${(count += 1)}`);
      await page.fill('#inviteCode', code);
      await page.click('#authSubmit');
      const outcome = await Promise.race([
        page.waitForSelector('#home:not([hidden])').then(() => 'joined'),
        page.waitForSelector('#authError:not([hidden])').then(() => 'refused'),
      ]);
      if (outcome === 'refused') await page.close();
      return { outcome, page };
    };

    // The code on screen from the first start is the one that works.
    const first = await shown();
    assert.match(first, /^[a-z2-9]{4}-[a-z2-9]{4}$/, 'a short code that can be typed and read out');
    const resident = await join(first);
    assert.equal(resident.outcome, 'joined');
    let drops = 0;
    await resident.page.exposeFunction('noteDrop', () => {
      drops += 1;
    });
    await resident.page.evaluate(() => {
      const banner = document.querySelector('#offlineBanner');
      new MutationObserver(() => banner.hidden || window.noteDrop()).observe(banner, { attributes: true });
    });

    // "Make a new code": live at once, no Save.
    await host.click('#newCode');
    await host.waitForFunction((old) => document.querySelector('#codeShown').textContent !== old, first);
    const fresh = await shown();
    assert.match(await host.textContent('#codeNote'), new RegExp(`${fresh} is in use now`));
    assert.equal((await join(fresh)).outcome, 'joined', 'the new code works straight away');
    assert.equal((await join(fresh.toUpperCase().replace('-', ' '))).outcome, 'joined', 'however it is typed');
    assert.equal((await join(first)).outcome, 'refused', 'the old code no longer works');
    await host.waitForFunction(() => /tried 1 time/.test(document.querySelector('#wrongNote').textContent), null, { timeout: 15000 });

    // A code of the host's own, typed in Settings and saved.
    await host.click('summary');
    assert.equal(await host.inputValue('#inviteCode'), fresh, 'Settings shows the code in use');
    await host.fill('#inviteCode', 'family-2026');
    await host.click('#save');
    await host.waitForFunction(() => document.querySelector('#codeShown').textContent === 'family-2026');
    assert.equal((await join('Family 2026')).outcome, 'joined');
    assert.equal((await join(fresh)).outcome, 'refused');

    // It survives a look at the saved settings, and nothing restarted on the way.
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'settings.json'), 'utf8')).inviteCode, 'family-2026');
    await resident.page.waitForTimeout(1500);
    assert.equal(drops, 0, 'the person signed in throughout never lost their connection');
    assert.equal(await resident.page.evaluate(() => fetch('/api/me').then((res) => res.status)), 200);
    assert.equal(state().localUrl, address);
    // The administrator's password is set here, on the server, and nowhere else.
    assert.match(await host.textContent('#adminStatus'), /Not set up yet/);
    await host.fill('#adminPassword', 'short');
    await host.click('#save');
    await host.waitForFunction(() => /except the administrator password/.test(document.querySelector('#saved').textContent));
    await host.fill('#adminPassword', 'the-admin-password');
    await host.click('#save');
    await host.waitForFunction(() => /is set up/.test(document.querySelector('#adminStatus').textContent));
    assert.ok(!fs.readFileSync(path.join(tmp, 'settings.json'), 'utf8').includes('the-admin-password'), 'not kept in the settings file');
    assert.ok(!fs.readFileSync(path.join(tmp, 'data', 'db.json'), 'utf8').includes('the-admin-password'), 'only a hash is stored');
    const admin = await browser.newPage();
    await admin.goto(address);
    await admin.fill('#username', 'Admin');
    await admin.fill('#password', 'the-admin-password');
    await admin.click('#authSubmit');
    await admin.waitForSelector('#home:not([hidden])');
    await admin.click('#adminCard summary');
    await admin.waitForSelector('#adminAccounts li[data-user="admin"]');
    assert.ok((await admin.locator('#adminAccounts li').count()) >= 5, 'every account is listed');

    console.log('invite codes and administrator: all checks passed');
  } finally {
    await browser.close();
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
