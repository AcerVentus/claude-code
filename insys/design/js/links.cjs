// A link in a document leaves an InSys desktop app only after the person said yes. For the main
// process (main.js) of an app; each app's scripts/vendor.mjs copies this file to app/vendor/suite.
//
// Why: the apps make no network requests themselves, and a file from someone else can carry a
// link whose words say one address while it leads to another. So a click on a link never opens
// anything by itself: the app shows the address the link really leads to, and hands it to the
// computer's web browser or mail program only when the person chooses Open. Nothing but web,
// mail and (where an app allows it) telephone addresses can leave the app at all: never a file,
// a script or another program's own kind of address.
//
//   const links = require('./app/vendor/suite/links.cjs');
//   wc.setWindowOpenHandler(({ url }) => { links.open(win, url, { name: 'InSys Sheets' }); return { action: 'deny' }; });
'use strict';
const electron = require('electron');

const MAX = 2000; // longer than any address a person follows
const asking = new WeakSet(); // windows with the question on screen: one question at a time

/** The link as it will be opened, or null when it is not one that may leave the app. */
function allowed(url, schemes) {
  if (typeof url !== 'string' || !url || url.length > MAX) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!schemes.includes(u.protocol.slice(0, -1).toLowerCase())) return null;
  // a web address must name a site, and may not carry a name and password in front of it
  // ("https://bank.example@elsewhere.example" reads like the first and leads to the second)
  if (/^https?:$/i.test(u.protocol) && (!u.hostname || u.username || u.password)) return null;
  return u.href; // as the browser will read it: a look-alike name in another alphabet shows in its plain form
}

/**
 * Ask, then open. `win` is the window the link was clicked in (the question belongs to it),
 * `name` the app's name, `schemes` what may leave this app. Resolves true when the link was
 * handed to the system. Never throws.
 */
async function open(win, url, { name, schemes = ['http', 'https', 'mailto'] } = {}) {
  const href = allowed(url, schemes);
  if (!href) return false;
  const owner = win && !win.isDestroyed() ? win : null;
  if (owner && asking.has(owner)) return false;
  if (owner) asking.add(owner);
  try {
    const shown = href.length > 300 ? `${href.slice(0, 300)}…` : href;
    const where = /^mailto:/i.test(href) ? 'your mail program' : /^tel:/i.test(href) ? 'the program that makes calls' : 'your web browser';
    const options = {
      type: 'question', buttons: ['Open', 'Cancel'], defaultId: 0, cancelId: 1,
      message: `Open this link outside ${name}?`,
      detail: `${shown}\n\nIt opens in ${where}. ${name} itself does not connect to the internet.`,
    };
    const choice = owner ? await electron.dialog.showMessageBox(owner, options) : await electron.dialog.showMessageBox(options);
    if (!choice || choice.response !== 0) return false;
    await electron.shell.openExternal(href);
    return true;
  } catch { return false; } finally { if (owner) asking.delete(owner); }
}

module.exports = { open, allowed };
