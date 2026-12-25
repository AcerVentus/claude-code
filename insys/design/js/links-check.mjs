// A check for the desktop tests of every InSys app that opens links with links.cjs: a link in a
// document leaves the app only after the person said yes, and only a web or mail address can.
//
//   import { checkLinks } from '../../design/js/links-check.mjs';
//   await checkLinks(app, { name: 'InSys Sheets', follow: (url) => page.evaluate((u) => { window.open(u, '_blank', 'noopener'); }, url) });
//
// app: the running app (Playwright's ElectronApplication). follow(url): makes the app's page
// follow a link the way a click does. tel: true when the app also lets telephone links out.
import assert from 'node:assert/strict';

export async function checkLinks(app, options) {
  try { await run(app, options); } finally {
    // the app gets its real question and its real hand-over back for the tests that follow
    await app.evaluate(({ dialog, shell }) => {
      const rec = globalThis.__insysLinks;
      if (rec) { [dialog.showMessageBox, shell.openExternal] = rec.real; delete globalThis.__insysLinks; }
    });
  }
}

async function run(app, { name, follow, tel = false }) {
  // The question and the hand-over to the system are replaced by records of them.
  await app.evaluate(({ dialog, shell }) => {
    const rec = { asked: [], opened: [], answer: 1, real: [dialog.showMessageBox, shell.openExternal] };
    globalThis.__insysLinks = rec;
    dialog.showMessageBox = async (...args) => { rec.asked.push(args[args.length - 1]); return { response: rec.answer }; };
    shell.openExternal = async (url) => { rec.opened.push(url); };
  });
  const answer = (n) => app.evaluate((_e, v) => { globalThis.__insysLinks.answer = v; }, n);
  const record = () => app.evaluate(() => { const r = globalThis.__insysLinks; const out = { asked: r.asked.slice(), opened: r.opened.slice() }; r.asked.length = 0; r.opened.length = 0; return out; });
  const settled = async (want) => {
    const end = Date.now() + 5000;
    for (;;) {
      const r = await app.evaluate(() => globalThis.__insysLinks.asked.length);
      if (r >= want || Date.now() > end) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    await new Promise((res) => setTimeout(res, 150));
  };

  // Cancel: the question was asked, with the address in it, and nothing was opened.
  await answer(1);
  await follow('https://example.com/prices?x=1');
  await settled(1);
  let r = await record();
  assert.equal(r.asked.length, 1, 'the app asks before a link leaves it');
  assert.equal(r.asked[0].message, `Open this link outside ${name}?`);
  assert.match(r.asked[0].detail, /^https:\/\/example\.com\/prices\?x=1\n/, 'the question shows the address the link leads to');
  assert.deepEqual(r.asked[0].buttons, ['Open', 'Cancel']);
  assert.deepEqual(r.opened, [], 'Cancel opens nothing');

  // Open: the same address is handed to the system.
  await answer(0);
  await follow('https://example.com/prices?x=1');
  await settled(1);
  r = await record();
  assert.equal(r.asked.length, 1);
  assert.deepEqual(r.opened, ['https://example.com/prices?x=1']);

  // Mail addresses are asked about too.
  await follow('mailto:someone@example.com');
  await settled(1);
  r = await record();
  assert.deepEqual([r.asked.length, r.opened], [1, ['mailto:someone@example.com']]);
  assert.match(r.asked[0].detail, /your mail program/);

  // Nothing else is asked about or opened: a file, a script, another program's address, a web
  // address with a name and password in front of the site.
  const never = ['file:///etc/passwd', 'javascript:alert(1)', 'ms-settings:privacy', 'smb://server/share', 'https://bank.example@elsewhere.example/', `https://example.com/${'a'.repeat(2100)}`];
  if (!tel) never.push('tel:+15550100');
  for (const url of never) await follow(url);
  await new Promise((res) => setTimeout(res, 400));
  r = await record();
  assert.deepEqual([r.asked.length, r.opened], [0, []], 'only web and mail addresses can leave the app');
  if (tel) {
    await follow('tel:+15550100');
    await settled(1);
    r = await record();
    assert.deepEqual([r.asked.length, r.opened], [1, ['tel:+15550100']]);
  }
}
