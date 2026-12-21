// Keeps an InSys desktop app off the internet, and gives its spelling checker word lists that
// are inside the app. For the main process (main.js) of an app; each app's scripts/vendor.mjs
// copies this file to app/vendor/suite and the word lists to app/vendor/dictionaries.
//
// Why: the engine under the apps (Electron) checks spelling on Windows and Linux with word lists
// that it fetches from a Google server the first time a language is used, and the InSys apps
// make no network requests. On a Mac the system checks spelling itself and fetches nothing.
//
//   const offline = require('./app/vendor/suite/offline.cjs');
//   offline.beforeReady(app, dictionariesDir);       // at the top of main.js, once the data folder is settled
//   offline.whenReady(app, session.defaultSession);  // first thing when the app is ready
//   offline.setLanguage(session, 'en-IN');           // optional: check spelling in the language of a document
'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** The word lists in insys/design/dictionaries: language, and the file name the engine asks for. */
const DICTIONARIES = [
  { lang: 'en-US', file: 'en-US-10-2.bdic' },
  { lang: 'en-GB', file: 'en-GB-10-2.bdic' },
];
const isMac = process.platform === 'darwin';
let onDisk = []; // the languages whose word list is in place

/**
 * Before the app is ready: no way to find a server by name, and the word lists copied to where
 * the engine looks for them (the Dictionaries folder beside the app's own data). A list that is
 * already there and the same size is left alone. Never throws: an app without word lists still
 * runs, it only checks no spelling.
 */
function beforeReady(app, fromDir) {
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
  app.commandLine.appendSwitch('no-proxy-server');
  onDisk = [];
  if (isMac) return onDisk;
  let to;
  try { to = path.join(app.getPath('userData'), 'Dictionaries'); fs.mkdirSync(to, { recursive: true }); } catch { return onDisk; }
  for (const d of DICTIONARIES) {
    try {
      const from = path.join(fromDir, d.file), target = path.join(to, d.file);
      const size = fs.statSync(from).size;
      let have = -1;
      try { have = fs.statSync(target).size; } catch { /* not there yet */ }
      if (have !== size) fs.writeFileSync(target, fs.readFileSync(from)); // read and write: the source may be inside the app's archive
      onDisk.push(d.lang);
    } catch { /* this list is missing from the app: its language is not checked */ }
  }
  return onDisk;
}

/** The word list to use for a language such as "en-IN" or "fr-FR", or null when the app has none for it. */
function match(lang) {
  const want = String(lang || '').replace('_', '-');
  if (onDisk.includes(want)) return want;
  const [base, region] = want.split('-');
  const sameBase = onDisk.filter((l) => l.split('-')[0] === base.toLowerCase());
  if (!sameBase.length) return null;
  // English as written outside North America follows British spelling
  if (base.toLowerCase() === 'en' && region && !['US', 'PH'].includes(region.toUpperCase()) && onDisk.includes('en-GB')) return 'en-GB';
  return sameBase.includes('en-US') ? 'en-US' : sameBase[0];
}

/**
 * When the app is ready, before any window: requests to web addresses are cancelled, the place the
 * engine would fetch word lists from is pointed at the app itself, and spelling is checked in the
 * language of the system if the app has its word list, else in English, else not at all.
 * Returns the language checked (null on a Mac, where the system decides, and when there is none).
 */
function whenReady(app, ses) {
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, done) => done({ cancel: true }));
  if (isMac) return null;
  ses.setSpellCheckerDictionaryDownloadURL('insys://app/no-dictionaries/');
  let locale = '';
  try { locale = app.getLocale(); } catch { /* no locale known */ }
  return setLanguage(ses, match(locale) ? locale : 'en-US');
}

/**
 * Check spelling in this language from now on. A language the app has no word list for is not
 * checked at all (better no red lines than a red line under every word). Returns the language
 * of the word list in use, or null.
 */
function setLanguage(ses, lang) {
  if (isMac) return null;
  const pick = match(lang);
  try { ses.setSpellCheckerLanguages(pick ? [pick] : []); } catch { return null; }
  return pick;
}

module.exports = { DICTIONARIES, beforeReady, whenReady, setLanguage, match, languages: () => [...onDisk] };
