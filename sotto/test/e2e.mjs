// Browser end-to-end test: several people use the real web client against a
// real server. Run with `npm run test:e2e` (needs Playwright's Chromium).
//
// Set SOTTO_E2E_SHOTS=1 to also write screenshots to test/screenshots/.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import { createApp } from '../server/app.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const shotsDir = path.join(here, 'screenshots');
const shots = process.env.SOTTO_E2E_SHOTS === '1';
const scale = Number(process.env.SOTTO_E2E_SCALE || 1);
if (shots) fs.mkdirSync(shotsDir, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sotto-e2e-'));
const app = createApp({ dataDir, log: () => {}, limits: { registerPerIpPerHour: 1000, bundlesPerPairPerHour: 1000 } });
const port = await app.listen(0);
const url = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
const problems = [];
const suffix = String(Date.now()).slice(-6);

/** A small but real PNG: a diagonal gradient. */
function png(width, height) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 4;
      raw[i] = Math.round((x / width) * 255);
      raw[i + 1] = 90;
      raw[i + 2] = Math.round((y / height) * 255);
      raw[i + 3] = 255;
    }
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function watch(page, label) {
  page.on('pageerror', (e) => problems.push(`${label}: page error: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) problems.push(`${label}: console ${m.type()}: ${m.text()}`);
  });
  page.on('requestfailed', (r) => {
    const failure = r.failure()?.errorText ?? '';
    if (!/ERR_ABORTED/.test(failure)) problems.push(`${label}: request failed: ${r.url()} ${failure}`);
  });
}

async function person(label, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1180, height: 760 }, deviceScaleFactor: scale, acceptDownloads: true, ...options });
  const page = await context.newPage();
  watch(page, label);
  await page.goto(url);
  const username = `${label.toLowerCase()}_${suffix}`;
  return { label, context, page, username };
}

async function signUp(p, displayName = p.label) {
  await p.page.getByPlaceholder('Ada Lovelace').fill(displayName);
  await p.page.getByPlaceholder('ada_l').fill(p.username);
  await p.page.getByRole('button', { name: 'Create account' }).click();
  await p.page.locator('.app').waitFor();
  await p.page.locator('.banner.hidden').waitFor({ state: 'attached' });
}

async function shot(p, name) {
  if (shots) await p.page.screenshot({ path: path.join(shotsDir, `${name}.png`) });
}

const bubbles = (p) => p.page.locator('.row .bubble');
const lastBubble = (p) => bubbles(p).last();
const chatItem = (p, title) => p.page.locator('.chat-item', { has: p.page.locator('.chat-item-title', { hasText: title }) });

async function say(p, text) {
  await p.page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await p.page.getByRole('button', { name: 'Send', exact: true }).click();
  await p.page.locator('.row-out .bubble-text', { hasText: text }).last().waitFor();
}

async function expectText(locator, text, what) {
  await locator.filter({ hasText: text }).first().waitFor({ timeout: 10000 }).catch(() => {
    throw new Error(`expected to see ${what ?? text}`);
  });
}

async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    for (const p of [alice, bob, carol]) {
      if (!p || p.page.isClosed()) continue;
      const stray = await p.page.evaluate(() => /\b(null|undefined|NaN|\[object Object\])\b/.exec(document.body.innerText)?.[0] ?? null);
      assert.equal(stray, null, `${p.label}'s screen shows a stray "${stray}"`);
    }
    console.log(`  ok  ${name} (${Date.now() - started} ms)`);
  } catch (e) {
    console.log(`  FAIL ${name}`);
    throw e;
  }
}

let alice, bob, carol;
try {
  await step('the welcome screen explains itself and validates input', async () => {
    alice = await person('Alice');
    await alice.page.getByRole('heading', { name: 'Sotto' }).waitFor();
    await shot(alice, '01-welcome');
    // Usernames are normalised as you type.
    await alice.page.getByPlaceholder('ada_l').fill('Bad Name!');
    assert.equal(await alice.page.getByPlaceholder('ada_l').inputValue(), 'badname');
    await alice.page.getByPlaceholder('Ada Lovelace').fill('A');
    await alice.page.getByPlaceholder('ada_l').fill('ab');
    await alice.page.getByRole('button', { name: 'Create account' }).click();
    await alice.page.getByText('Usernames are 3–20 characters').waitFor();
  });

  await step('two people sign up', async () => {
    await signUp(alice, 'Alice Rivera');
    bob = await person('Bob');
    await signUp(bob, 'Bob Okafor');
    await alice.page.getByText('No chats yet').waitFor();
    // A username that is taken is refused with a clear message.
    const clash = await person('Clash');
    await clash.page.getByPlaceholder('Ada Lovelace').fill('Impostor');
    await clash.page.getByPlaceholder('ada_l').fill(alice.username);
    await clash.page.getByRole('button', { name: 'Create account' }).click();
    await clash.page.getByText('That username is already taken.').waitFor();
    await clash.context.close();
  });

  await step('alice finds bob by username and they exchange messages', async () => {
    await alice.page.getByRole('button', { name: 'New chat' }).click();
    await alice.page.getByRole('textbox', { name: 'Username' }).fill('nobody_here_123');
    await alice.page.getByRole('button', { name: 'Start chat' }).click();
    await alice.page.getByText('Nobody was found with that username.').waitFor();
    await alice.page.getByRole('textbox', { name: 'Username' }).fill(bob.username);
    await alice.page.getByRole('button', { name: 'Start chat' }).click();
    await alice.page.locator('.head-title', { hasText: 'Bob Okafor' }).waitFor();
    // The username, which is what identifies a contact, is always in view.
    await alice.page.locator('.head-sub', { hasText: `@${bob.username}` }).waitFor();
    await alice.page.getByText('Messages here are end-to-end encrypted').waitFor();
    await say(alice, 'Hello Bob, this is Alice');

    // Bob sees the chat appear with an unread badge, then opens it.
    await chatItem(bob, 'Alice Rivera').waitFor();
    await chatItem(bob, 'Alice Rivera').locator('.badge', { hasText: '1' }).waitFor();
    assert.match(await bob.page.title(), /^\(1\) Sotto$/);
    await alice.page.locator('.row-out .tick-delivered').waitFor();
    await chatItem(bob, 'Alice Rivera').click();
    await expectText(bob.page.locator('.row-in .bubble-text'), 'Hello Bob, this is Alice');
    await chatItem(bob, 'Alice Rivera').locator('.badge').waitFor({ state: 'detached' });
    assert.equal(await bob.page.title(), 'Sotto');
    await alice.page.locator('.row-out .tick-read').waitFor();

    await say(bob, 'Hi Alice! Good to hear from you.');
    await expectText(alice.page.locator('.row-in .bubble-text'), 'Hi Alice! Good to hear from you.');
    await bob.page.locator('.row-out .tick-read').waitFor();
    await alice.page.locator('.head-sub', { hasText: 'online' }).waitFor();
  });

  await step('typing indicator, multi-line text, links and markup-looking text', async () => {
    await bob.page.getByRole('textbox', { name: 'Message', exact: true }).pressSequentially('thinking');
    await alice.page.locator('.head-sub.is-typing', { hasText: 'typing' }).waitFor();
    await bob.page.getByRole('textbox', { name: 'Message', exact: true }).fill('');
    await alice.page.locator('.head-sub.is-typing').waitFor({ state: 'detached' });

    const input = alice.page.getByRole('textbox', { name: 'Message', exact: true });
    await input.pressSequentially('line one');
    await input.press('Shift+Enter');
    await input.pressSequentially('line two https://example.com/path?q=1.');
    await input.press('Enter');
    const got = bob.page.locator('.row-in .bubble-text', { hasText: 'line one' });
    await got.waitFor();
    assert.equal(await got.innerText(), 'line one\nline two https://example.com/path?q=1.');
    const link = got.locator('a');
    assert.equal(await link.getAttribute('href'), 'https://example.com/path?q=1');
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await link.getAttribute('target'), '_blank');

    // Text that looks like HTML or a script URL is shown literally and never run.
    const nasty = '<img src=x onerror="window.pwned=1"> <b>bold</b> javascript:alert(1)';
    await say(alice, nasty);
    const shown = bob.page.locator('.row-in .bubble-text').last();
    await expectText(bob.page.locator('.row-in .bubble-text'), '<b>bold</b>');
    assert.equal(await shown.innerText(), nasty);
    assert.equal(await shown.locator('img, b, a').count(), 0);
    assert.equal(await bob.page.evaluate(() => window.pwned), undefined);
  });

  await step('photos and files are sent encrypted and open on the other side', async () => {
    await alice.page.locator('.composer input[type=file]').setInputFiles({ name: 'sunset.png', mimeType: 'image/png', buffer: png(320, 200) });
    await alice.page.locator('.composer-extra', { hasText: 'sunset.png' }).waitFor();
    await alice.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Look at this');
    await alice.page.getByRole('button', { name: 'Send', exact: true }).click();
    const img = bob.page.locator('.row-in .image-frame img');
    await img.waitFor();
    await bob.page.waitForFunction(() => {
      const el = document.querySelector('.row-in .image-frame img');
      return el && el.complete && el.naturalWidth === 320 && el.naturalHeight === 200;
    });
    assert.match(await img.getAttribute('src'), /^blob:/);
    await alice.page.locator('.row-out .image-frame img').waitFor();
    // The viewer opens and closes.
    await img.click();
    await bob.page.locator('.viewer img').waitFor();
    await bob.page.keyboard.press('Escape');
    await bob.page.locator('.viewer').waitFor({ state: 'detached' });

    const body = 'quarterly numbers\n'.repeat(200);
    await bob.page.locator('.composer input[type=file]').setInputFiles({ name: 'report <final>.txt', mimeType: 'text/plain', buffer: Buffer.from(body) });
    await bob.page.getByRole('button', { name: 'Send', exact: true }).click();
    const chip = alice.page.locator('.row-in .file-chip');
    await chip.waitFor();
    assert.match(await chip.innerText(), /report _final_\.txt/);
    const [download] = await Promise.all([alice.page.waitForEvent('download'), chip.click()]);
    assert.equal(download.suggestedFilename(), 'report _final_.txt');
    assert.equal(fs.readFileSync(await download.path(), 'utf8'), body);

    // An HTML file is offered as a download, never rendered in the page.
    await bob.page.locator('.composer input[type=file]').setInputFiles({ name: 'page.html', mimeType: 'text/html', buffer: Buffer.from('<script>window.pwned=2</script>') });
    await bob.page.getByRole('button', { name: 'Send', exact: true }).click();
    await alice.page.locator('.row-in .file-chip', { hasText: 'page.html' }).waitFor();
    assert.equal(await alice.page.evaluate(() => window.pwned), undefined);
    // A file that only claims to be an image is sent as a plain file.
    await bob.page.locator('.composer input[type=file]').setInputFiles({ name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('not really a png') });
    await bob.page.getByRole('button', { name: 'Send', exact: true }).click();
    await alice.page.locator('.row-in .file-chip', { hasText: 'fake.png' }).waitFor();
    await shot(alice, '02-chat');
  });

  await step('reply, copy menu and delete for everyone', async () => {
    const target = bob.page.locator('.row-in', { hasText: 'Hello Bob, this is Alice' });
    await target.hover();
    await target.getByRole('button', { name: 'Message options' }).click();
    await bob.page.getByRole('menuitem', { name: 'Reply' }).click();
    await bob.page.locator('.composer-extra', { hasText: 'Replying to Alice Rivera' }).waitFor();
    await say(bob, 'Replying to your first message');
    const quote = alice.page.locator('.row-in .quote').last();
    await expectText(alice.page.locator('.row-in .quote'), 'Hello Bob, this is Alice');
    assert.match(await quote.innerText(), /You/);

    const mine = bob.page.locator('.row-out', { hasText: 'Replying to your first message' });
    await mine.hover();
    await mine.getByRole('button', { name: 'Message options' }).click();
    await bob.page.getByRole('menuitem', { name: 'Delete for everyone' }).click();
    await bob.page.getByRole('button', { name: 'Delete', exact: true }).click();
    await bob.page.locator('.row-out .bubble-deleted').waitFor();
    await alice.page.locator('.row-in .bubble-deleted', { hasText: 'This message was deleted' }).waitFor();
    assert.equal(await alice.page.locator('.bubble-text', { hasText: 'Replying to your first message' }).count(), 0);
    await chatItem(alice, 'Bob Okafor').locator('.chat-item-preview', { hasText: 'Message deleted' }).waitFor();
  });

  await step('a group with three people', async () => {
    carol = await person('Carol');
    await signUp(carol, 'Carol Nguyen');
    await alice.page.getByRole('button', { name: 'New group' }).click();
    await alice.page.getByRole('textbox', { name: 'Group name' }).fill('Hiking Club');
    await alice.page.locator('.dialog label.person', { hasText: 'Bob Okafor' }).click();
    await alice.page.getByRole('textbox', { name: 'Add by username' }).fill(carol.username);
    await alice.page.getByRole('button', { name: 'Add', exact: true }).click();
    await alice.page.locator('.dialog label.person', { hasText: 'Carol Nguyen' }).waitFor();
    await alice.page.getByRole('button', { name: 'Create group' }).click();
    await alice.page.locator('.head-title', { hasText: 'Hiking Club' }).waitFor();
    await alice.page.locator('.head-sub', { hasText: '3 members' }).waitFor();
    await expectText(alice.page.locator('.system'), 'You created the group “Hiking Club”');
    await say(alice, 'Saturday at 9?');

    for (const p of [bob, carol]) {
      await chatItem(p, 'Hiking Club').click();
      await expectText(p.page.locator('.system'), 'Alice Rivera created the group “Hiking Club”');
      await expectText(p.page.locator('.row-in .bubble-text'), 'Saturday at 9?');
      await p.page.locator('.row-in .bubble-sender', { hasText: 'Alice Rivera' }).waitFor();
    }
    await say(carol, 'Works for me');
    await say(bob, 'I will bring snacks');
    for (const p of [alice, carol]) await expectText(p.page.locator('.row-in .bubble-text'), 'I will bring snacks');
    await expectText(bob.page.locator('.row-in .bubble-text'), 'Works for me');
    await alice.page.locator('.row-out', { hasText: 'Saturday at 9?' }).locator('.tick-read').waitFor();
    await shot(alice, '03-group');

    // Admin tools: rename and remove; the removed member is locked out.
    await alice.page.getByRole('button', { name: 'Details' }).last().click();
    await alice.page.getByRole('textbox', { name: 'Group name' }).fill('Hiking Club 2027');
    await alice.page.getByRole('button', { name: 'Rename' }).click();
    await bob.page.locator('.head-title', { hasText: 'Hiking Club 2027' }).waitFor();
    await shot(alice, '04-group-info');
    await alice.page.locator('.dialog .person-row', { hasText: 'Carol Nguyen' }).getByRole('button', { name: 'Remove' }).click();
    await alice.page.getByRole('button', { name: 'Remove', exact: true }).last().click();
    await expectText(carol.page.locator('.system'), 'Alice Rivera removed you from the group');
    await carol.page.locator('.composer-closed', { hasText: 'You were removed from this group.' }).waitFor();
    await bob.page.locator('.head-sub', { hasText: '2 members' }).waitFor();
    await alice.page.getByRole('button', { name: 'Close' }).click();
    // Non-admins get no admin controls.
    await bob.page.getByRole('button', { name: 'Details' }).last().click();
    await bob.page.locator('.dialog .tag', { hasText: 'Admin' }).waitFor();
    assert.equal(await bob.page.getByRole('button', { name: 'Rename' }).count(), 0);
    assert.equal(await bob.page.locator('.dialog').getByRole('button', { name: 'Remove' }).count(), 0);
    await bob.page.getByRole('button', { name: 'Close' }).click();
  });

  await step('a server that swaps someone\'s keys is caught, and nothing is sent to the new key', async () => {
    // Play a dishonest server towards Alice: answer lookups for Bob with
    // another real account's (validly signed) identity keys.
    const swap = async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const b = body.users.find((u) => u.username === bob.username);
      const c = body.users.find((u) => u.username === carol.username);
      if (b && c) Object.assign(b, { ik: c.ik, sk: c.sk, ikSig: c.ikSig });
      await route.fulfill({ response, json: body });
    };
    await alice.page.route('**/api/users/lookup', swap);
    await chatItem(alice, 'Bob Okafor').click();
    await alice.page.evaluate(() => window.sotto.engine.refreshContacts());
    await alice.page.locator('.notice-bar', { hasText: 'The security key for Bob Okafor has changed' }).waitFor();
    await chatItem(alice, 'Bob Okafor').locator('.chat-item-flag').waitFor();
    await say(alice, 'Is this still you?');
    const held = alice.page.locator('.row-out', { hasText: 'Is this still you?' });
    await held.getByText('Not sent: their security key changed').waitFor();
    await bob.page.waitForTimeout(400);
    assert.equal(await bob.page.locator('.bubble-text', { hasText: 'Is this still you?' }).count(), 0);
    // The warning explains itself and asks before accepting.
    await alice.page.locator('.notice-bar').getByRole('button', { name: 'Review' }).click();
    await alice.page.locator('.callout-danger', { hasText: 'Security key changed' }).waitFor();
    // The number for the new key is shown, so it can be compared before accepting.
    // The swapped-in keys are Carol's, so it must be the number Alice has with Carol.
    const pending = alice.page.locator('.callout-danger .safety');
    await pending.locator('span').nth(11).waitFor();
    await alice.page.getByText('Safety number with the key you trusted').waitFor();
    const trusted = alice.page.locator('.info > .safety');
    const withCarol = await alice.page.evaluate((username) => {
      const { engine } = window.sotto;
      return engine.safetyNumber([...engine.contacts.values()].find((c) => c.username === username).id);
    }, carol.username);
    const digits = async (locator) => (await locator.innerText()).replace(/\s+/g, ' ').trim();
    assert.equal(await digits(pending), withCarol);
    assert.notEqual(await digits(pending), await digits(trusted));
    await shot(alice, '05b-key-change');
    await alice.page.getByRole('button', { name: 'Close' }).click();
    // In the group, Bob is flagged too.
    await chatItem(alice, 'Hiking Club 2027').click();
    await alice.page.locator('.notice-bar', { hasText: 'Security key changed for Bob Okafor' }).waitFor();

    // The server stops lying: the pinned key was never replaced, so all is well again.
    await alice.page.unroute('**/api/users/lookup', swap);
    await alice.page.evaluate(() => window.sotto.engine.refreshContacts());
    await alice.page.locator('.notice-bar.hidden').waitFor({ state: 'attached' });
    await chatItem(alice, 'Bob Okafor').click();
    await held.getByRole('button', { name: 'Try again' }).click();
    await chatItem(bob, 'Alice Rivera').click();
    await expectText(bob.page.locator('.row-in .bubble-text'), 'Is this still you?');
  });

  await step('safety numbers match on both sides', async () => {
    await chatItem(alice, 'Bob Okafor').click();
    await alice.page.getByRole('button', { name: 'Details' }).last().click();
    await alice.page.locator('.safety span').nth(11).waitFor();
    const a = await alice.page.locator('.safety').innerText();
    assert.doesNotMatch(await alice.page.locator('.dialog').innerText(), /null|undefined/);
    await shot(alice, '05-contact');
    // Marking the contact as verified shows in the header and in the chat list.
    assert.equal(await alice.page.locator('.verified').count(), 0);
    await alice.page.locator('.switch-row', { hasText: 'Marked as verified' }).click();
    await alice.page.getByRole('button', { name: 'Close' }).click();
    await alice.page.locator('.chat-head .verified').waitFor();
    await chatItem(alice, 'Bob Okafor').locator('.verified').waitFor();
    await chatItem(bob, 'Alice Rivera').click();
    await bob.page.getByRole('button', { name: 'Details' }).last().click();
    await bob.page.locator('.safety span').nth(11).waitFor();
    const b = await bob.page.locator('.safety').innerText();
    await bob.page.getByRole('button', { name: 'Close' }).click();
    assert.match(a.replace(/\s+/g, ' '), /^(\d{5} ){11}\d{5}$/);
    assert.equal(a, b);
  });

  await step('messages sent while someone is offline are waiting when they return', async () => {
    await bob.context.setOffline(true);
    await bob.page.locator('.banner', { hasText: /Offline|Connecting/ }).waitFor({ timeout: 5000 });
    await chatItem(alice, 'Bob Okafor').click();
    await say(alice, 'Sent while you were away');
    await alice.page.locator('.row-out', { hasText: 'Sent while you were away' }).locator('.tick-sent').waitFor();
    // Bob also writes something while offline: it waits with a clock.
    await say(bob, 'Written in a tunnel');
    await bob.page.locator('.row-out', { hasText: 'Written in a tunnel' }).locator('.tick-queued, .tick-pending').waitFor();
    await bob.context.setOffline(false);
    await bob.page.locator('.banner.hidden').waitFor({ state: 'attached', timeout: 5000 });
    await expectText(bob.page.locator('.row-in .bubble-text'), 'Sent while you were away');
    await expectText(alice.page.locator('.row-in .bubble-text'), 'Written in a tunnel');
    await alice.page.locator('.row-out', { hasText: 'Sent while you were away' }).locator('.tick-read').waitFor();
  });

  await step('history survives a reload', async () => {
    await alice.page.reload();
    await alice.page.locator('.app').waitFor();
    await chatItem(alice, 'Bob Okafor').click();
    await expectText(alice.page.locator('.row-out .bubble-text'), 'Hello Bob, this is Alice');
    await alice.page.locator('.row-out .image-frame img').waitFor();
    await say(alice, 'Still here after a reload');
    await expectText(bob.page.locator('.row-in .bubble-text'), 'Still here after a reload');
  });

  await step('only one tab is live at a time', async () => {
    const second = await alice.context.newPage();
    watch(second, 'Alice tab 2');
    await second.goto(url);
    await second.getByText('Sotto is open in another tab').waitFor();
    await second.getByRole('button', { name: 'Use Sotto here' }).click();
    await second.locator('.app').waitFor();
    await alice.page.getByText('Sotto moved to another tab').waitFor();
    await second.locator('.chat-item', { has: second.locator('.chat-item-title', { hasText: 'Bob Okafor' }) }).click();
    await second.getByRole('textbox', { name: 'Message', exact: true }).fill('From my second tab');
    await second.getByRole('button', { name: 'Send', exact: true }).click();
    await expectText(bob.page.locator('.row-in .bubble-text'), 'From my second tab');
    // And back again.
    await alice.page.getByRole('button', { name: 'Use Sotto here' }).click();
    await alice.page.getByRole('button', { name: 'Use Sotto here' }).click();
    await alice.page.locator('.app').waitFor();
    await second.getByText('Sotto moved to another tab').waitFor();
    await second.close();
  });

  await step('settings: rename, privacy toggles, dark theme', async () => {
    await alice.page.getByRole('button', { name: 'Settings' }).last().click();
    // The app's own word for the user is not available as a name.
    await alice.page.getByRole('textbox', { name: 'Display name' }).fill('You');
    await alice.page.getByRole('button', { name: 'Save' }).click();
    await alice.page.getByText('It cannot be “You”.').waitFor();
    await alice.page.getByRole('textbox', { name: 'Display name' }).fill('Alice R.');
    await alice.page.getByRole('button', { name: 'Save' }).click();
    await alice.page.locator('.me-text strong', { hasText: 'Alice R.' }).waitFor();
    assert.equal(await alice.page.locator('.dialog .info-head h3').innerText(), 'Alice R.');
    await shot(alice, '06-settings');
    await alice.page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
    assert.equal(await alice.page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    await alice.page.getByRole('button', { name: 'Close' }).click();
    await chatItem(alice, 'Bob Okafor').click();
    await shot(alice, '07-dark');
    await alice.page.reload();
    await alice.page.locator('.app').waitFor();
    assert.equal(await alice.page.evaluate(() => document.documentElement.dataset.theme), 'dark', 'theme persists');
  });

  await step('someone who takes a contact\'s display name is told apart by username', async () => {
    const rename = async (p, name) => {
      await p.page.getByRole('button', { name: 'Settings' }).last().click();
      await p.page.getByRole('textbox', { name: 'Display name' }).fill(name);
      await p.page.getByRole('button', { name: 'Save' }).click();
      await p.page.locator('.me-text strong', { hasText: name }).waitFor();
      await p.page.getByRole('button', { name: 'Close' }).click();
    };
    const bobsItem = alice.page.locator('.chat-item', { has: alice.page.locator('.chat-item-title', { hasText: `@${bob.username}` }) });
    assert.equal(await alice.page.locator('.chat-item .handle').count(), 0, 'no clutter while names are distinct');
    // Carol starts calling herself by Bob's name and writes to Alice.
    await rename(carol, 'Bob Okafor');
    await carol.page.getByRole('button', { name: 'New chat' }).click();
    await carol.page.getByRole('textbox', { name: 'Username' }).fill(alice.username);
    await carol.page.getByRole('button', { name: 'Start chat' }).click();
    await say(carol, 'Hi, it is Bob. I lost my old account.');
    // Alice sees two chats called "Bob Okafor", each with its username next to the name.
    // (Alice's browser learns of the new name the next time it checks its contacts.)
    const carolsItem = alice.page.locator('.chat-item', { has: alice.page.locator('.chat-item-title', { hasText: `@${carol.username}` }) });
    await chatItem(alice, 'Carol Nguyen').waitFor();
    await alice.page.evaluate(() => window.sotto.engine.refreshContacts());
    await carolsItem.waitFor();
    await bobsItem.waitFor();
    assert.equal(await carolsItem.locator('.verified').count(), 0, 'and only the real one is marked verified');
    await bobsItem.locator('.verified').waitFor();
    await carolsItem.click();
    await alice.page.locator('.head-sub', { hasText: `@${carol.username}` }).waitFor();
    await expectText(alice.page.locator('.row-in .bubble-text'), 'Hi, it is Bob. I lost my old account.');
    await shot(alice, '06b-same-name');
    // Once the names differ again the usernames step back, and the change is on record.
    await rename(carol, 'Carol Nguyen');
    await alice.page.evaluate(() => window.sotto.engine.refreshContacts());
    await expectText(alice.page.locator('.system'), 'name changed from “Bob Okafor” to “Carol Nguyen”');
    await alice.page.locator('.chat-item .handle').first().waitFor({ state: 'detached' });
  });

  let backupPath;
  await step('backup and restore in another browser; the old one is signed out', async () => {
    await alice.page.getByRole('button', { name: 'Settings' }).last().click();
    await alice.page.getByRole('textbox', { name: 'Backup passphrase', exact: true }).fill('correct horse battery staple');
    await alice.page.getByRole('textbox', { name: 'Repeat backup passphrase' }).fill('different');
    await alice.page.getByRole('button', { name: 'Download backup' }).click();
    await alice.page.getByText('The two passphrases do not match.').waitFor();
    await alice.page.getByRole('textbox', { name: 'Repeat backup passphrase' }).fill('correct horse battery staple');
    const [download] = await Promise.all([
      alice.page.waitForEvent('download', { timeout: 60000 }),
      alice.page.getByRole('button', { name: 'Download backup' }).click(),
    ]);
    assert.match(download.suggestedFilename(), /^sotto-alice_\d+-\d{4}-\d{2}-\d{2}\.sotto-backup$/);
    backupPath = path.join(dataDir, 'alice.sotto-backup');
    await download.saveAs(backupPath);
    const file = fs.readFileSync(backupPath);
    assert.equal(file.subarray(0, 8).toString(), 'SOTTOBK1');
    assert.equal(file.includes(Buffer.from('Hello Bob')), false, 'backup is encrypted');
    await alice.page.getByRole('button', { name: 'Close' }).click();

    const fresh = await person('Alice2');
    await fresh.page.getByRole('button', { name: 'I have a backup to restore' }).click();
    await fresh.page.locator('input[type=file]').setInputFiles(backupPath);
    await fresh.page.getByPlaceholder('Backup passphrase').fill('wrong passphrase');
    await fresh.page.getByRole('button', { name: 'Restore account' }).click();
    await fresh.page.getByText('The passphrase does not match this backup.').waitFor({ timeout: 60000 });
    await fresh.page.getByPlaceholder('Backup passphrase').fill('correct horse battery staple');
    await fresh.page.getByRole('button', { name: 'Restore account' }).click();
    await fresh.page.locator('.app').waitFor({ timeout: 60000 });
    await fresh.page.locator('.me-text strong', { hasText: 'Alice R.' }).waitFor();
    await alice.page.getByText('This account moved to another device').waitFor();

    await chatItem(fresh, 'Bob Okafor').click();
    await expectText(fresh.page.locator('.row-out .bubble-text'), 'Hello Bob, this is Alice');
    // The photo is fetched again from the server and decrypted with the key kept in the message.
    await fresh.page.locator('.row-out .image-frame img').waitFor();
    await fresh.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Hello from my new browser');
    await fresh.page.getByRole('button', { name: 'Send', exact: true }).click();
    await expectText(bob.page.locator('.row-in .bubble-text'), 'Hello from my new browser');
    await say(bob, 'Welcome back');
    await expectText(fresh.page.locator('.row-in .bubble-text'), 'Welcome back');
    assert.equal(await bob.page.locator('.system-warn').count(), 0, 'bob saw no decryption failures');

    // The old browser offers to erase itself, asks before doing it, and
    // returns to the welcome screen.
    await alice.page.getByRole('button', { name: 'Erase data in this browser' }).click();
    await alice.page.getByText('Without a backup file they cannot be recovered.').waitFor();
    await alice.page.getByRole('button', { name: 'Cancel' }).click();
    await alice.page.getByText('This account moved to another device').waitFor();
    await alice.page.getByRole('button', { name: 'Erase data in this browser' }).click();
    await alice.page.getByRole('button', { name: 'Erase', exact: true }).click();
    await alice.page.getByRole('button', { name: 'Create account' }).waitFor();
    await alice.context.close();
    alice = fresh;
  });

  await step('blocking, and deleting a chat', async () => {
    await chatItem(bob, 'Alice').first().click();
    await bob.page.getByRole('button', { name: 'Details' }).last().click();
    await bob.page.locator('.switch-row', { hasText: 'Blocked' }).click();
    await bob.page.getByRole('button', { name: 'Close' }).click();
    await bob.page.locator('.composer-closed', { hasText: 'You blocked this contact.' }).waitFor();
    await alice.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Can you hear me?');
    await alice.page.getByRole('button', { name: 'Send', exact: true }).click();
    await alice.page.locator('.row-out', { hasText: 'Can you hear me?' }).locator('.tick-sent').waitFor();
    await bob.page.waitForTimeout(600);
    assert.equal(await bob.page.locator('.bubble-text', { hasText: 'Can you hear me?' }).count(), 0);
    await bob.page.getByRole('button', { name: 'Unblock' }).click();
    await bob.page.locator('.composer').waitFor();
    await say(bob, 'Unblocked now');
    await expectText(alice.page.locator('.row-in .bubble-text'), 'Unblocked now');

    // Carol deletes both of her chats: the one with Alice and the group she was removed from.
    for (const title of ['Alice R.', 'Hiking Club 2027']) {
      await chatItem(carol, title).click();
      await carol.page.locator('.head-title', { hasText: title }).waitFor();
      await carol.page.getByRole('button', { name: 'Details' }).last().click();
      await carol.page.getByRole('button', { name: 'Delete chat' }).click();
      await carol.page.getByRole('button', { name: 'Delete chat' }).last().click();
      await chatItem(carol, title).waitFor({ state: 'detached' });
    }
    await carol.page.getByText('No chats yet').waitFor();
  });

  await step('phone-sized screens show one pane at a time', async () => {
    const phone = await person('Dana', { viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
    await signUp(phone, 'Dana Petrov');
    await phone.page.getByRole('button', { name: 'New chat' }).click();
    await phone.page.getByRole('textbox', { name: 'Username' }).fill(bob.username);
    await phone.page.getByRole('button', { name: 'Start chat' }).click();
    await phone.page.locator('.head-title', { hasText: 'Bob Okafor' }).waitFor();
    assert.equal(await phone.page.locator('.sidebar').isVisible(), false);
    await say(phone, 'Hi from my phone');
    await chatItem(bob, 'Dana Petrov').click();
    await say(bob, 'Hello Dana');
    await expectText(phone.page.locator('.row-in .bubble-text'), 'Hello Dana');
    await shot(phone, '08-phone-chat');
    const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `no horizontal overflow (got ${overflow}px)`);
    await phone.page.getByRole('button', { name: 'Back to chats' }).click();
    assert.equal(await phone.page.locator('.sidebar').isVisible(), true);
    assert.equal(await phone.page.locator('.conversation').isVisible(), false);
    await shot(phone, '09-phone-list');
    await phone.context.close();
  });

  await step('deleting an account erases it everywhere', async () => {
    await carol.page.getByRole('button', { name: 'Settings' }).last().click();
    await carol.page.getByRole('textbox', { name: 'Type your username to confirm' }).fill('wrong');
    await carol.page.getByRole('button', { name: 'Delete my account' }).click();
    await carol.page.getByText('Type your username exactly to confirm.').waitFor();
    await carol.page.getByRole('textbox', { name: 'Type your username to confirm' }).fill(carol.username);
    await carol.page.getByRole('button', { name: 'Delete my account' }).click();
    await carol.page.getByRole('button', { name: 'Create account' }).waitFor({ timeout: 20000 });
    await bob.page.getByRole('button', { name: 'New chat' }).click();
    await bob.page.getByRole('textbox', { name: 'Username' }).fill(carol.username);
    await bob.page.getByRole('button', { name: 'Start chat' }).click();
    await bob.page.getByText('Nobody was found with that username.').waitFor();
    await bob.page.getByRole('button', { name: 'Close' }).click();
  });

  await step('no browser errors, failed requests or policy violations along the way', async () => {
    const expected = [
      // Deliberately wrong answers typed during the test, and requests cut off by going offline.
      /status of 4\d\d/,
      /net::ERR_INTERNET_DISCONNECTED/,
      /WebSocket connection to .* failed/,
    ];
    const real = problems.filter((p) => !expected.some((re) => re.test(p)));
    assert.deepEqual(real, []);
  });

  console.log('\nAll browser tests passed.');
} catch (e) {
  console.error(`\n${e.stack ?? e}`);
  if (problems.length) console.error(`\nBrowser problems seen:\n  ${problems.join('\n  ')}`);
  for (const p of [alice, bob, carol]) {
    if (p && !p.page.isClosed()) await p.page.screenshot({ path: path.join(os.tmpdir(), `sotto-e2e-fail-${p.label}.png`) }).catch(() => {});
  }
  console.error(`Failure screenshots (if any) are in ${os.tmpdir()}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
