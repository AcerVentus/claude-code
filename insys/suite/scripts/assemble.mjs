// Puts the suite together from the apps beside it. Run after `npm ci` in every app (that is
// what copies each app's libraries into its app/vendor folder):
//
//   node scripts/assemble.mjs
//
// It writes, all of it left out of git:
//   apps/<id>/            each app as its own installer would pack it (the "files" of its package.json)
//   apps/apps.json        what the suite knows about each app: name, version, description, file types
//   icons/                icons the system needs as files of their own (taskbar, Dock, shortcuts)
//   home/vendor/          the suite stylesheet, the offline rules and the icons the home window shows
//   build/doc-<id>.*      the icon each app's documents get
//   build/installer.nsh   Windows: one Start menu shortcut for each app
//
// The apps themselves are not changed: the same main.js runs in the suite and in an app's own installer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const suite = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const insys = path.join(suite, '..');
const design = path.join(insys, 'design');

/** The apps, in the order the home window shows them. A new app is added here and nowhere else. */
export const APP_IDS = ['pdf-editor', 'sheets', 'photo', 'tracker', 'writer', 'projects', 'video', 'slides'];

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
  return { id, dir, pkg, name: pkg.productName, version: pkg.version, description: pkg.description, appId: build.appId, opens, types, files: build.files || [] };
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

/** Text safe inside an NSIS "..." string. */
const nsis = (s) => String(s).replace(/\$/g, '$$$$').replace(/"/g, "'").replace(/[\r\n]+/g, ' ');

function main() {
  const apps = APP_IDS.map(describe);
  const seen = new Map();
  for (const app of apps) {
    for (const ext of app.opens) {
      if (seen.has(ext)) throw new Error(`Both ${seen.get(ext)} and ${app.name} claim .${ext} files; the suite can hand a file to one app only.`);
      seen.set(ext, app.name);
    }
    if (!app.appId || !app.name || !app.version) throw new Error(`insys/${app.id}/package.json lacks a name, a version or an appId`);
  }

  for (const gone of ['apps', 'icons', path.join('home', 'vendor')]) fs.rmSync(path.join(suite, gone), { recursive: true, force: true });
  for (const f of fs.existsSync(path.join(suite, 'build')) ? fs.readdirSync(path.join(suite, 'build')) : []) {
    if (/^doc-.*\.(icns|ico)$/.test(f) || f === 'installer.nsh') fs.rmSync(path.join(suite, 'build', f));
  }

  for (const app of apps) { assembleApp(app); say(`${app.name} ${app.version}`); }
  fs.writeFileSync(path.join(suite, 'apps', 'apps.json'), `${JSON.stringify(apps.map(({ id, name, version, description, appId, opens, types }) => ({ id, name, version, description, appId, opens, types })), null, 2)}\n`);

  // icons: every app's and the suite's own
  const icons = path.join(design, 'icons');
  for (const id of [...APP_IDS, 'suite']) {
    copyFile(path.join(icons, id, 'icon-512.png'), path.join(suite, 'icons', `${id}.png`));
    copyFile(path.join(icons, id, 'icon.ico'), path.join(suite, 'icons', `${id}.ico`));
    copyFile(path.join(icons, id, 'icon.svg'), path.join(suite, 'home', 'vendor', 'icons', `${id}.svg`));
    if (id !== 'suite') {
      copyFile(path.join(icons, id, 'icon.icns'), path.join(suite, 'build', `doc-${id}.icns`));
      copyFile(path.join(icons, id, 'icon.ico'), path.join(suite, 'build', `doc-${id}.ico`));
    }
  }
  copyFile(path.join(icons, 'suite', 'icon-small.svg'), path.join(suite, 'home', 'vendor', 'icons', 'suite-small.svg'));
  for (const f of ['icon.icns', 'icon.ico', 'icon.png']) copyFile(path.join(icons, 'suite', f), path.join(suite, 'build', f));

  // the home window's share of the suite design
  copyFile(path.join(design, 'suite.css'), path.join(suite, 'home', 'vendor', 'suite.css'));
  copyFile(path.join(design, 'js', 'offline.cjs'), path.join(suite, 'home', 'vendor', 'offline.cjs'));

  // Windows installer: a Start menu folder with one shortcut for each app. Each shortcut starts
  // the suite's program as that app and carries the app's own icon and taskbar identity.
  const folder = '$SMPROGRAMS\\InSys Suite';
  const link = (app) => `${folder}\\${nsis(app.name)}.lnk`;
  const lines = [
    '; Written by scripts/assemble.mjs. Do not edit: change that script.',
    '!macro customInstall',
    `  CreateDirectory "${folder}"`,
    ...apps.flatMap((app) => [
      `  CreateShortCut "${link(app)}" "$INSTDIR\\\${APP_EXECUTABLE_FILENAME}" "--insys-app=${app.id}" "$INSTDIR\\resources\\icons\\${app.id}.ico" 0 "" "" "${nsis(app.description).slice(0, 250)}"`,
      `  WinShell::SetLnkAUMI "${link(app)}" "${nsis(app.appId)}"`,
    ]),
    '!macroend',
    '!macro customUnInstall',
    ...apps.flatMap((app) => [
      `  WinShell::UninstShortcut "${link(app)}"`,
      `  Delete "${link(app)}"`,
    ]),
    `  RMDir "${folder}"`,
    '!macroend',
    '',
  ];
  fs.writeFileSync(path.join(suite, 'build', 'installer.nsh'), lines.join('\r\n'));
  say(`${apps.length} apps put together in ${path.relative(process.cwd(), path.join(suite, 'apps')) || '.'}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
