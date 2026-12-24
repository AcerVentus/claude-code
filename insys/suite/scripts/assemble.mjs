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

/** The size an archive has once every byte of it is on the disk, worked out from its own table of contents. */
function sizeWhenWhole(asar, file) {
  const { header, headerSize } = asar.getRawHeader(file);
  let end = 0;
  (function walk(node) {
    for (const child of Object.values(node.files || {})) {
      if (child.files) walk(child);
      else if (!child.link && !child.unpacked) end = Math.max(end, Number(child.offset) + child.size);
    }
  })(header);
  return 8 + headerSize + end; // two sizes of four bytes, the table of contents, then the files end to end
}

/**
 * A folder as one file (an asar archive, which the engine reads as if it were the folder), with
 * the SHA-256 and size of that file.
 *
 * The packing library (@electron/asar 3.4.1) says it is done before its last bytes are on the
 * disk: it ends its stream and does not wait for it. On a slow disk the file read straight
 * after was a few thousand bytes short, and the SHA-256 written into the suite was that of the
 * short file, so the installed suite called the complete app damaged (first seen on GitHub's
 * macOS 26 Intel machine, December 2026; the install checks caught it). So the file is read only
 * once it has the size its own table of contents gives it.
 */
export async function packFolder(folder, file, { patience = 120000 } = {}) {
  const require = createRequire(import.meta.url);
  const asar = require('@electron/asar');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  await asar.createPackage(folder, file);
  const until = Date.now() + patience;
  for (;;) {
    let want = -1, have = -1;
    try { have = fs.statSync(file).size; want = sizeWhenWhole(asar, file); } catch { /* its table of contents is not all there yet */ }
    if (want >= 0 && have === want) break;
    if (want >= 0 && have > want) throw new Error(`${file} is ${have} bytes; its table of contents accounts for ${want}`);
    if (Date.now() > until) throw new Error(`${file} was not written out in ${patience / 1000} s (${have} of ${want} bytes)`);
    await new Promise((r) => setTimeout(r, 25));
  }
  const bytes = fs.readFileSync(file);
  return { sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
}
const packApp = (app) => packFolder(path.join(suite, 'apps', app.id), path.join(suite, 'packed', `${app.id}.asar`));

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
  // Once more, now that every app is packed: each file must still be the file that was measured.
  for (const app of apps) {
    const bytes = fs.readFileSync(path.join(suite, 'packed', `${app.id}.asar`));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== app.sha256 || bytes.length !== app.bytes) throw new Error(`${app.name}: packed/${app.id}.asar changed after it was measured (${app.bytes} bytes, SHA-256 ${app.sha256.slice(0, 12)}… then; ${bytes.length} bytes, ${sha256.slice(0, 12)}… now)`);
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
