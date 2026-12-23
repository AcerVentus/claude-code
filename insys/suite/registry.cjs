// The apps inside the suite, as scripts/assemble.mjs wrote them down in apps/apps.json:
// id, name, version, description, appId and the file types each one opens.
'use strict';
const path = require('node:path');

let list = null;
function apps() {
  if (!list) { try { list = require('./apps/apps.json'); } catch { list = []; } }
  return list;
}
const byId = (id) => apps().find((a) => a.id === id) || null;
/** The app a file belongs to, by the end of its name; null when no app in the suite claims it. */
function forFile(file) {
  const ext = path.extname(String(file || '')).slice(1).toLowerCase();
  return ext ? apps().find((a) => a.opens.includes(ext)) || null : null;
}
module.exports = { apps, byId, forFile };
