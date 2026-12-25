// The apps of the suite, as scripts/assemble.mjs wrote them down in apps/apps.json: id, name,
// version, description, appId, the file types each one opens, and the SHA-256 of its packed file.
//
// Not every app the suite knows has to be on this computer: the installer asks which ones to
// install. An app is here when its file is (resources/apps/<id>.asar beside the program; the
// folder apps/<id> when the suite is run from source).
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { app } = require('electron');

const packaged = app.isPackaged;
const appsDir = packaged ? path.join(process.resourcesPath, 'apps') : path.join(__dirname, 'apps');

let list = null;
/** Every app the suite knows, installed here or not. */
function known() {
  if (!list) { try { list = require('./apps/apps.json'); } catch { list = []; } }
  return list;
}
/** Where an app's own files are: one packed file when installed, a folder when run from source. */
const rootOf = (def) => path.join(appsDir, packaged ? `${def.id}.asar` : def.id);
const here = (def) => { try { return fs.existsSync(path.join(rootOf(def), 'main.js')); } catch { return false; } };

/** The apps that are installed on this computer, in the suite's order. */
const apps = () => known().filter(here);
/** The apps the suite knows that were left out when it was installed. */
const missing = () => known().filter((a) => !here(a));
/** An installed app by its id; null for anything else. */
const byId = (id) => apps().find((a) => a.id === id) || null;
/** An app by its id whether it is installed or not. */
const knownById = (id) => known().find((a) => a.id === id) || null;

const ending = (file) => path.extname(String(file || '')).slice(1).toLowerCase();
/** The installed app a file belongs to, by the end of its name; null when none claims it. */
function forFile(file) {
  const ext = ending(file);
  return ext ? apps().find((a) => a.opens.includes(ext)) || null : null;
}
/** The app that would open a file if it were installed; null when the file has an app here, or none at all. */
function leftOutFor(file) {
  const ext = ending(file);
  if (!ext || forFile(file)) return null;
  return known().find((a) => a.opens.includes(ext)) || null;
}

/**
 * Is an installed app's packed file the one this suite was built with? Its SHA-256 is compared
 * with the one written down when the suite was put together (apps.json is inside the program's
 * own archive). A file that was cut short by a failed copy, or changed afterwards, is not started.
 * From source there is nothing to compare: the app is a folder being worked on.
 */
function intact(def) {
  if (!packaged) return true;
  if (!/^[0-9a-f]{64}$/.test(String(def.sha256 || ''))) return false;
  // the engine shows an .asar file to `fs` as a folder; `original-fs` reads it as the file it is
  const ofs = require('original-fs');
  let fd = null;
  try {
    fd = ofs.openSync(rootOf(def), 'r');
    const hash = crypto.createHash('sha256');
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = ofs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
    return hash.digest('hex') === def.sha256;
  } catch { return false; } finally { if (fd != null) try { ofs.closeSync(fd); } catch { /* nothing to close */ } }
}

module.exports = { apps, missing, known, byId, knownById, forFile, leftOutFor, rootOf, intact };
