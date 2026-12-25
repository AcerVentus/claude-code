// Mac: makes the installer that asks which apps to install (a .pkg, opened by the Mac's own
// Installer). A disk image cannot ask anything: it holds one program to drag across, with every
// app in it. Run on a Mac after `electron-builder --mac`, which leaves the program for each kind
// of Mac in dist/mac (Intel) and dist/mac-arm64 (Apple silicon):
//
//   node scripts/make-pkg.mjs            both, whichever were built
//   node scripts/make-pkg.mjs --arch arm64
//
// It writes dist/InSys-Suite-<version>-mac-<arch>.pkg. Inside are small packages the Installer
// puts in /Applications/InSys Suite.app:
//   core        the program itself, with the home window, without any app
//   <app id>    one for each app: its file (Contents/Resources/apps/<id>.asar) and the folders
//               that belong to it alone (InSys Projects: its file reader)
// The Installer shows them as a list with a tick box each ("Customize"); the core is always
// installed. Running the installer again starts from what is installed, and what is not ticked
// then is taken off: the core's script removes the old copy first, so that the new one holds
// exactly the ticked apps.
//
// A Mac program is sealed: its signature lists every file inside it. The suite is signed "ad hoc"
// (no certificate), and a copy with some apps left out would not match the seal made when it was
// built. So each package's script seals the program again once its files are in place, with the
// Mac's own codesign tool, and fails the installation if the seal does not hold.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const suite = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(suite, 'dist');
const pkgJson = JSON.parse(fs.readFileSync(path.join(suite, 'package.json'), 'utf8'));
const apps = JSON.parse(fs.readFileSync(path.join(suite, 'apps', 'apps.json'), 'utf8'));
const APP_NAME = 'InSys Suite.app';
const BUNDLE_ID = 'com.insys.suite';
const PKG_ID = (id) => `com.insys.suite.pkg.${id}`;
/** The kinds of Mac: the folder the packaging tool leaves each in, and what the Installer calls it. */
const ARCHS = { x64: { dir: 'mac', host: 'x86_64' }, arm64: { dir: 'mac-arm64', host: 'arm64' } };

const say = (m) => console.log(`[pkg] ${m}`);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], ...opts }).toString();
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** What an app is, in one sentence, as the home window says it. */
function lineFor(app) {
  const s = String(app.description || '').replace(new RegExp(`^${app.name}:\\s*`), '');
  const first = (/^.*?[.!?](?=\s|$)/.exec(s) || [s])[0];
  return first ? first[0].toUpperCase() + first.slice(1) : '';
}

// ---- the scripts the packages run, as root, on the computer that installs ---------------------
// $3 is the disk being installed on ("/" for the one the Mac started from).
const HEAD = `#!/bin/sh
APP="\${3%/}/Applications/${APP_NAME}"
`;
const PREINSTALL_CORE = `${HEAD}# An earlier copy goes first, so that an app that is not ticked this time is not left from last time.
if [ -d "$APP" ]; then /bin/rm -rf "$APP" || exit 1; fi
exit 0
`;
const POSTINSTALL_SEAL = `${HEAD}# Seals the program again now that this package's files are inside it (see scripts/make-pkg.mjs).
[ -d "$APP/Contents/MacOS" ] || exit 0
/usr/bin/codesign --force --sign - --preserve-metadata=entitlements,flags "$APP" || exit 1
/usr/bin/codesign --verify --strict "$APP" || exit 1
exit 0
`;
function writeScripts(dir, files) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text, { mode: 0o755 });
  return dir;
}

/**
 * The list pkgbuild keeps of the programs inside a package, with the Installer's habits for
 * programs turned off: it must not look for another copy of the suite elsewhere on the disk and
 * install over that one ("relocatable"), and must not skip the program because the same version
 * is already there (installing again is how the choice of apps is changed).
 */
function componentPlist(root, file) {
  run('pkgbuild', ['--analyze', '--root', root, file]);
  const list = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', file]));
  const fix = (items) => {
    for (const item of items) {
      item.BundleIsRelocatable = false;
      item.BundleIsVersionChecked = false;
      item.BundleHasStrictIdentifier = false;
      item.BundleOverwriteAction = 'upgrade';
      if (Array.isArray(item.ChildBundles)) fix(item.ChildBundles);
    }
  };
  fix(list);
  fs.writeFileSync(file, JSON.stringify(list));
  run('plutil', ['-convert', 'xml1', file]);
  return file;
}

function build(arch) {
  const kind = ARCHS[arch];
  const built = path.join(dist, kind.dir, APP_NAME);
  if (!fs.existsSync(built)) return false;
  const work = path.join(dist, `pkg-${arch}`);
  fs.rmSync(work, { recursive: true, force: true });
  const pkgs = path.join(work, 'packages');
  fs.mkdirSync(pkgs, { recursive: true });
  const inApp = (root) => path.join(root, 'Applications', APP_NAME, 'Contents', 'Resources');

  // the core: the program without the apps, sealed as it stands
  const coreRoot = path.join(work, 'core');
  fs.mkdirSync(path.join(coreRoot, 'Applications'), { recursive: true });
  run('ditto', [built, path.join(coreRoot, 'Applications', APP_NAME)]);
  for (const app of apps) {
    const file = path.join(inApp(coreRoot), 'apps', `${app.id}.asar`);
    if (!fs.existsSync(file)) throw new Error(`${built} does not hold ${app.name} (${file})`);
    fs.rmSync(file);
    for (const extra of app.extras || []) fs.rmSync(path.join(inApp(coreRoot), extra), { recursive: true });
  }
  const coreApp = path.join(coreRoot, 'Applications', APP_NAME);
  run('codesign', ['--force', '--sign', '-', '--preserve-metadata=entitlements,flags', coreApp]);
  run('codesign', ['--verify', '--deep', '--strict', coreApp]);
  const pkgbuild = (id, root, scripts) => run('pkgbuild', ['--root', root, '--identifier', PKG_ID(id), '--version', pkgJson.version, '--install-location', '/', '--component-plist', componentPlist(root, path.join(work, `${id}-components.plist`)), '--scripts', scripts, path.join(pkgs, `${id}.pkg`)]);
  pkgbuild('core', coreRoot, writeScripts(path.join(work, 'scripts-core'), { preinstall: PREINSTALL_CORE, postinstall: POSTINSTALL_SEAL }));

  // one package for each app: its file, and the folders that are its alone
  const sealOnly = writeScripts(path.join(work, 'scripts-app'), { postinstall: POSTINSTALL_SEAL });
  for (const app of apps) {
    const root = path.join(work, `app-${app.id}`);
    fs.mkdirSync(path.join(inApp(root), 'apps'), { recursive: true });
    fs.copyFileSync(path.join(built, 'Contents', 'Resources', 'apps', `${app.id}.asar`), path.join(inApp(root), 'apps', `${app.id}.asar`));
    for (const extra of app.extras || []) run('ditto', [path.join(built, 'Contents', 'Resources', extra), path.join(inApp(root), extra)]);
    pkgbuild(app.id, root, sealOnly);
  }

  // The Installer's script: the list with a tick box for each app. The lines that name each
  // package's file, size and version are taken from the one productbuild writes by itself.
  const ids = ['core', ...apps.map((a) => a.id)];
  const synth = path.join(work, 'synthesized.xml');
  run('productbuild', ['--synthesize', ...ids.flatMap((id) => ['--package', path.join(pkgs, `${id}.pkg`)]), synth]);
  const refs = fs.readFileSync(synth, 'utf8').match(/<pkg-ref id="[^"]+"[^>]*>[^<]+<\/pkg-ref>/g) || [];
  if (refs.length !== ids.length) throw new Error(`productbuild named ${refs.length} packages; there are ${ids.length}`);
  const appDir = `/Applications/${APP_NAME}/Contents/Resources/apps`;
  const distribution = `<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
    <title>InSys Suite ${xml(pkgJson.version)}</title>
    <options customize="always" require-scripts="false" hostArchitectures="${kind.host}"/>
    <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
    <script><![CDATA[
// An app starts ticked when the suite is not on this Mac yet, or was installed before apps could
// be chosen; otherwise when it is installed now.
function insysTicked(id) {
    var dir = '${appDir}';
    try {
        if (!system.files.fileExistsAtPath(dir)) { return true; }
        return system.files.fileExistsAtPath(dir + '/' + id + '.asar');
    } catch (e) { return true; }
}
    ]]></script>
    <choices-outline>
        <line choice="core"/>
${apps.map((a) => `        <line choice="app.${a.id}"/>`).join('\n')}
    </choices-outline>
    <choice id="core" title="InSys Suite" description="The home window that starts the apps, and the engine they all share. Always installed." start_selected="true" start_enabled="false">
        <pkg-ref id="${PKG_ID('core')}"/>
    </choice>
${apps.map((a) => `    <choice id="app.${a.id}" title="${xml(a.name)}" description="${xml(lineFor(a))}" start_selected="insysTicked('${a.id}')">
        <pkg-ref id="${PKG_ID(a.id)}"/>
    </choice>`).join('\n')}
    <pkg-ref id="${PKG_ID('core')}">
        <must-close>
            <app id="${BUNDLE_ID}"/>
        </must-close>
    </pkg-ref>
${refs.map((r) => `    ${r}`).join('\n')}
</installer-gui-script>
`;
  const distFile = path.join(work, 'distribution.xml');
  fs.writeFileSync(distFile, distribution);
  const out = path.join(dist, `InSys-Suite-${pkgJson.version}-mac-${arch}.pkg`);
  fs.rmSync(out, { force: true });
  run('productbuild', ['--distribution', distFile, '--package-path', pkgs, out]);
  fs.rmSync(work, { recursive: true, force: true });
  say(`${path.basename(out)} (${(fs.statSync(out).size / 1048576).toFixed(0)} MB): the core and ${apps.length} apps to choose from`);
  return true;
}

if (process.platform !== 'darwin') { console.error('scripts/make-pkg.mjs runs on a Mac: it uses the Mac\'s own pkgbuild, productbuild and codesign.'); process.exit(2); }
const args = process.argv.slice(2);
const only = args.includes('--arch') ? [args[args.indexOf('--arch') + 1]] : Object.keys(ARCHS);
for (const arch of only) if (!ARCHS[arch]) { console.error(`--arch must be one of ${Object.keys(ARCHS).join(', ')}`); process.exit(2); }
const made = only.filter(build);
if (!made.length) { console.error(`No built program was found in ${dist} (looked for ${only.map((a) => `${ARCHS[a].dir}/${APP_NAME}`).join(', ')}). Run electron-builder --mac first.`); process.exit(1); }
