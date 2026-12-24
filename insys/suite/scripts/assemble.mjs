// Puts the suite together from the apps beside it. Run after `npm ci` in every app (that is
// what copies each app's libraries into its app/vendor folder):
//
//   node scripts/assemble.mjs
//
// It writes, all of it left out of git:
//   apps/<id>/            each app as its own installer would pack it (the "files" of its package.json)
//   packed/<id>.asar      the same app as one file: what the installers carry, so that an app can be
//                         left out or taken off as one piece
//   apps/apps.json        what the suite knows about each app: name, version, description, file types,
//                         and the SHA-256 of its packed file (the suite checks it before it starts the app)
//   icons/                icons the system needs as files of their own (taskbar, Dock, shortcuts)
//   home/vendor/          the suite stylesheet, the offline rules and the icons the home window shows
//   build/doc-<id>.icns   Mac: the icon each app's documents get
//   build/installer.nsh   Windows: the page that asks which apps to install, and for each app that
//                         was chosen a Start menu shortcut and its file types
//
// The apps themselves are not changed: the same main.js runs in the suite and in an app's own installer.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installerScript } from './installer-nsh.mjs';

const suite = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const insys = path.join(suite, '..');
const design = path.join(insys, 'design');

/** The apps, in the order the home window shows them. A new app is added here and nowhere else. */
export const APP_IDS = ['pdf-editor', 'sheets', 'photo', 'tracker', 'writer', 'projects', 'video', 'slides'];
/**
 * Folders beside the program (in its resources) that belong to one app alone. They are installed
 * with that app and left out with it. InSys Projects: its file reader and the Java runtime it needs.
 */
export const EXTRAS = { projects: ['reader'] };

const say = (m) => console.log(`[suite] ${m}`);
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
function copyDir(from, to, skip = () => false) {
  fs.mkdirSync(to, { recursive: true });
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, ent.name), b = path.join(to, ent.name);
    if (skip(a)) continue;
    if (ent.isDirectory()) copyDir(a, b, skip);
    else if (ent.isFile()) fs.copyFileSync(a, b);
  }
}
function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

/**
 * What an app's package.json says about it. `files` there is what its own installer packs: plain
 * names, "folder/**" + "/*" patterns, and "!" lines that leave things out (source maps, node_modules).
 */
export function describe(id) {
  const dir = path.join(insys, id);
  const pkg = read(path.join(dir, 'package.json'));
  const build = pkg.build || {};
  const opens = [];
  const types = [];
  for (const fa of build.fileAssociations || []) {
    const ext = [].concat(fa.ext).map((e) => String(e).toLowerCase());
    opens.push(...ext);
    // winClass: the name Windows keeps the file type under. The suite's own, so that it and an app
    // installed alone (which uses the plain name, such as "PDF Document") never write over or
    // remove each other's entry.
    types.push({ ext, name: fa.name, winClass: `InSysSuite.${ext[0]}`, role: fa.role || 'Editor', ...(fa.rank ? { rank: fa.rank } : {}), ...(fa.mimeType ? { mimeType: fa.mimeType } : {}) });
  }
  return { id, dir, pkg, name: pkg.productName, version: pkg.version, description: pkg.description, appId: build.appId, opens, types, extras: EXTRAS[id] || [], files: build.files || [] };
}

function assembleApp(app) {
  const to = path.join(suite, 'apps', app.id);
  if (!fs.existsSync(path.join(app.dir, 'app', 'vendor'))) throw new Error(`${app.name}: app/vendor is missing. Run "npm ci" in insys/${app.id} first.`);
  for (const entry of app.files) {
    if (entry.startsWith('!')) continue;
    const folder = /^(.+)\/\*\*\/\*$/.exec(entry);
    if (folder) copyDir(path.join(app.dir, folder[1]), path.join(to, folder[1]), (f) => f.endsWith('.map'));
    else if (/[*?]/.test(entry)) throw new Error(`${app.name}: the suite does not know how to copy "${entry}" (package.json build.files)`);
    else copyFile(path.join(app.dir, entry), path.join(to, entry));
  }
  for (const must of ['main.js', 'preload.js', path.join('app', 'index.html')]) {
    if (!fs.existsSync(path.join(to, must))) throw new Error(`${app.name}: ${must} did not come across`);
  }
  // No package.json goes into apps/<id>: an app asks the engine for its name and version, and the
  // suite answers with the app's own (main.js, runApp).
}

/** An app's folder as one file (an asar archive, which the engine reads as if it were the folder). */
async function packApp(app) {
  const require = createRequire(import.meta.url);
  const asar = require('@electron/asar');
  const file = path.join(suite, 'packed', `${app.id}.asar`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await asar.createPackage(path.join(suite, 'apps', app.id), file);
  const bytes = fs.readFileSync(file);
  return { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
}

async function main() {
  const apps = APP_IDS.map(describe);
  const seen = new Map();
  for (const app of apps) {
    for (const ext of app.opens) {
      if (seen.has(ext)) throw new Error(`Both ${seen.get(ext)} and ${app.name} claim .${ext} files; the suite can hand a file to one app only.`);
      seen.set(ext, app.name);
    }
    if (!app.appId || !app.name || !app.version) throw new Error(`insys/${app.id}/package.json lacks a name, a version or an appId`);
  }

  for (const gone of ['apps', 'packed', 'icons', path.join('home', 'vendor')]) fs.rmSync(path.join(suite, gone), { recursive: true, force: true });
  for (const f of fs.existsSync(path.join(suite, 'build')) ? fs.readdirSync(path.join(suite, 'build')) : []) {
    if (/^doc-.*\.(icns|ico)$/.test(f) || f === 'installer.nsh') fs.rmSync(path.join(suite, 'build', f));
  }

  for (const app of apps) {
    assembleApp(app);
    Object.assign(app, await packApp(app));
    say(`${app.name} ${app.version} (${(app.bytes / 1048576).toFixed(1)} MB, SHA-256 ${app.sha256.slice(0, 12)}…)`);
  }
  fs.writeFileSync(path.join(suite, 'apps', 'apps.json'), `${JSON.stringify(apps.map(({ id, name, version, description, appId, opens, types, extras, sha256, bytes }) => ({ id, name, version, description, appId, opens, types, extras, sha256, bytes })), null, 2)}\n`);

  // icons: every app's and the suite's own
  const icons = path.join(design, 'icons');
  for (const id of [...APP_IDS, 'suite']) {
    copyFile(path.join(icons, id, 'icon-512.png'), path.join(suite, 'icons', `${id}.png`));
    copyFile(path.join(icons, id, 'icon.ico'), path.join(suite, 'icons', `${id}.ico`));
    copyFile(path.join(icons, id, 'icon.svg'), path.join(suite, 'home', 'vendor', 'icons', `${id}.svg`));
    if (id !== 'suite') {
      copyFile(path.join(icons, id, 'icon.icns'), path.join(suite, 'build', `doc-${id}.icns`));
    }
  }
  copyFile(path.join(icons, 'suite', 'icon-small.svg'), path.join(suite, 'home', 'vendor', 'icons', 'suite-small.svg'));
  for (const f of ['icon.icns', 'icon.ico', 'icon.png']) copyFile(path.join(icons, 'suite', f), path.join(suite, 'build', f));

  // the home window's share of the suite design
  copyFile(path.join(design, 'suite.css'), path.join(suite, 'home', 'vendor', 'suite.css'));
  copyFile(path.join(design, 'js', 'offline.cjs'), path.join(suite, 'home', 'vendor', 'offline.cjs'));

  // Windows installer: the page that asks which apps to install, and what follows from the answer.
  fs.writeFileSync(path.join(suite, 'build', 'installer.nsh'), installerScript(apps));
  say(`${apps.length} apps put together in ${path.relative(process.cwd(), path.join(suite, 'apps')) || '.'}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
