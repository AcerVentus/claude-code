// Mac: installs the suite from its installer package the way the Mac's Installer does (without
// its window), and checks what is left in /Applications: the program, sealed, with exactly the
// apps that were chosen. Needs an administrator (it runs `sudo installer`), so it is for a build
// machine. Run from insys/suite after `npm run dist:mac`.
//
//   node scripts/check-pkg.mjs --pkg dist/InSys-Suite-1.2.0-mac-arm64.pkg                       every app, or what is installed already
//   node scripts/check-pkg.mjs --pkg ... --leave-out photo,video   these are not ticked
//   node scripts/check-pkg.mjs --pkg ... --keep sheets,writer      nothing is said; the installer must keep this earlier choice
//   node scripts/check-pkg.mjs --pkg ... --all                     every app is ticked, whatever was installed
//   node scripts/check-pkg.mjs --remove                            takes the suite off again
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const suite = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// The apps, by the list in this checkout. The checksums come from the installed program itself
// (below): the package may have been built on another machine than the one that checks it.
let apps = JSON.parse(fs.readFileSync(path.join(suite, 'apps', 'apps.json'), 'utf8'));
const APP = '/Applications/InSys Suite.app';
const RES = path.join(APP, 'Contents', 'Resources');
const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const list = (name) => value(name).split(',').filter(Boolean);
const run = (cmd, a, opts = {}) => execFileSync(cmd, a, { stdio: ['ignore', 'pipe', 'inherit'], ...opts }).toString();
const fail = (m) => { console.error(`FAIL  ${m}`); process.exit(1); };
if (process.platform !== 'darwin') fail('scripts/check-pkg.mjs runs on a Mac.');

if (args.includes('--remove')) {
  run('sudo', ['rm', '-rf', APP]);
  for (const id of ['core', ...apps.map((a) => a.id)]) { try { run('sudo', ['pkgutil', '--forget', `com.insys.suite.pkg.${id}`], { stdio: 'ignore' }); } catch { /* was not installed */ } }
  if (fs.existsSync(APP)) fail(`${APP} is still there.`);
  console.log('Removed: the program is gone from /Applications.');
  process.exit(0);
}

const pkg = value('--pkg') ? path.resolve(value('--pkg')) : '';
if (!pkg || !fs.existsSync(pkg)) fail(`--pkg must name the installer package (got "${value('--pkg')}")`);
const ids = apps.map((a) => a.id);
for (const id of [...list('--leave-out'), ...list('--keep')]) if (!ids.includes(id)) fail(`"${id}" is not an app of the suite`);

// What the Installer would show: the core, which cannot be unticked, and a tick box for each app.
const shown = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', '-'], { input: run('installer', ['-showChoicesXML', '-pkg', pkg, '-target', '/']), stdio: ['pipe', 'pipe', 'inherit'] }));
const flat = (items) => items.flatMap((c) => [c, ...flat(c.childItems || [])]);
const choices = new Map(flat(shown).map((c) => [c.choiceIdentifier, c]));
const core = choices.get('core');
if (!core || !core.choiceIsSelected || core.choiceIsEnabled) fail(`the core must be ticked and fixed; the Installer shows ${JSON.stringify(core)}`);
for (const a of apps) {
  const c = choices.get(`app.${a.id}`);
  if (!c) fail(`the Installer shows no tick box for ${a.name}`);
  if (c.choiceTitle !== a.name || !c.choiceIsEnabled || !c.choiceIsVisible) fail(`${a.name}'s tick box is shown as ${JSON.stringify({ title: c.choiceTitle, enabled: c.choiceIsEnabled, visible: c.choiceIsVisible })}`);
}
console.log(`ok    the Installer offers the core and ${apps.length} apps, ticked now: ${apps.filter((a) => choices.get(`app.${a.id}`).choiceIsSelected).map((a) => a.id).join(', ') || 'none'}`);

// The ticks, as the Installer takes them from a file.
let expected;
const changes = [];
if (args.includes('--all')) { expected = ids; for (const id of ids) changes.push([id, 1]); }
else if (list('--leave-out').length) { expected = ids.filter((id) => !list('--leave-out').includes(id)); for (const id of ids) changes.push([id, expected.includes(id) ? 1 : 0]); }
else if (list('--keep').length) expected = list('--keep');
else expected = ids.filter((id) => choices.get(`app.${id}`).choiceIsSelected);
if (list('--keep').length) {
  const ticked = ids.filter((id) => choices.get(`app.${id}`).choiceIsSelected);
  if (JSON.stringify(ticked) !== JSON.stringify(ids.filter((id) => expected.includes(id)))) fail(`the installer should start from the apps that are installed (${expected.join(', ')}); it ticks ${ticked.join(', ') || 'none'}`);
}
const installArgs = ['installer', '-pkg', pkg, '-target', '/'];
if (changes.length) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-pkg-')), 'choices.xml');
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<array>
${changes.map(([id, on]) => `  <dict>
    <key>choiceIdentifier</key><string>app.${id}</string>
    <key>choiceAttribute</key><string>selected</string>
    <key>attributeSetting</key><integer>${on}</integer>
  </dict>`).join('\n')}
</array>
</plist>
`);
  installArgs.push('-applyChoiceChangesXML', file);
}
console.log(run('sudo', installArgs).trim());

// What is there now.
if (!fs.existsSync(path.join(APP, 'Contents', 'MacOS', 'InSys Suite'))) fail(`the program is not in ${APP}`);
{
  // the list the installed program carries inside its own archive: what it will check each app against
  const asar = createRequire(import.meta.url)('@electron/asar');
  const inside = JSON.parse(asar.extractFile(path.join(RES, 'app.asar'), 'apps/apps.json').toString('utf8'));
  if (JSON.stringify(inside.map((a) => a.id)) !== JSON.stringify(ids)) fail(`the installed program knows the apps ${inside.map((a) => a.id).join(', ')}; this checkout has ${ids.join(', ')}`);
  apps = inside;
}
for (const a of apps) {
  const file = path.join(RES, 'apps', `${a.id}.asar`);
  if (expected.includes(a.id)) {
    if (!fs.existsSync(file)) fail(`${a.name} was chosen but its file is not there: ${file}`);
    const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if (hash !== a.sha256) fail(`${a.name}: the installed file is not the one the suite was built with (SHA-256 ${hash})`);
    for (const extra of a.extras || []) if (!fs.existsSync(path.join(RES, extra))) fail(`${a.name} was chosen but its folder "${extra}" is not there`);
    console.log(`ok    ${a.name}: installed, its file is the one the suite was built with`);
  } else {
    if (fs.existsSync(file)) fail(`${a.name} was left out but its file is there: ${file}`);
    for (const extra of a.extras || []) if (fs.existsSync(path.join(RES, extra))) fail(`${a.name} was left out but its folder "${extra}" is there`);
    console.log(`ok    ${a.name}: left out`);
  }
}
// The seal holds for the program as it stands, with the apps that are in it.
try { run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', APP], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) { fail(`the installed program's seal does not hold:\n${err.stderr || err.message}`); }
console.log('ok    the installed program is sealed (codesign --verify --deep --strict)');
// It belongs to the system, not to the person who installed it: another program cannot change it without an administrator.
const st = fs.statSync(APP);
if (st.uid !== 0) fail(`${APP} belongs to user ${st.uid}, not to root`);
if (st.mode & 0o002) fail(`${APP} can be written by anyone`);
// the build for this kind of Mac
const kinds = run('lipo', ['-archs', path.join(APP, 'Contents', 'MacOS', 'InSys Suite')]).trim();
console.log(`Installed: ${APP} (${expected.length} of ${apps.length} apps, built for ${kinds})`);
