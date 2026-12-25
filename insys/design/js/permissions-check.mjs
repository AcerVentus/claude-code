// A check for the desktop tests of every InSys app that needs nothing from the computer but its
// files: the app's page is given no permission, and is not told it has one either.
//
//   import { checkNoPermissions } from '../../design/js/permissions-check.mjs';
//   await checkNoPermissions(page);
//
// page: the app's window (Playwright's Page). Without a permission check handler in main.js the
// engine answers "granted" to these questions; with it, "denied".
import assert from 'node:assert/strict';

const ASKED = ['geolocation', 'notifications', 'camera', 'microphone', 'midi', 'persistent-storage'];

export async function checkNoPermissions(page) {
  const states = await page.evaluate(async (names) => {
    const out = {};
    for (const name of names) {
      try { out[name] = (await navigator.permissions.query({ name })).state; } catch (e) { out[name] = `not known here: ${e.name}`; }
    }
    return out;
  }, ASKED);
  for (const name of ASKED) assert.notEqual(states[name], 'granted', `the page is told it may use ${name}: ${JSON.stringify(states)}`);
  // at least the ones every engine knows are answered with a plain no
  assert.equal(states.geolocation, 'denied', JSON.stringify(states));
  assert.equal(states.notifications, 'denied', JSON.stringify(states));
  // and asking for one gets nothing
  const asked = await page.evaluate(() => new Promise((resolve) => {
    if (!navigator.geolocation) return resolve('no such thing');
    navigator.geolocation.getCurrentPosition(() => resolve('given'), (e) => resolve(`refused ${e.code}`), { timeout: 3000 });
  }));
  assert.match(asked, /^refused|^no such thing$/, 'the page was given a place on the map');
}
