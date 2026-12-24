// Checks what every app and the suite take from npm, against the ways packages have been turned
// against the people who install them (stolen maintainer accounts, install scripts, packages
// fetched from somewhere other than the registry). Run from insys/suite:
//
//   node scripts/check-dependencies.mjs            the lockfiles, and node_modules where installed
//   node scripts/check-dependencies.mjs --audit    also asks the npm registry for known advisories
//
// It fails when
//   - a lockfile entry does not come from the npm registry over https, or has no SHA-512 checksum
//     (npm refuses a download that does not match the checksum, so the lockfile is what pins
//     every package to the bytes that were looked at)
//   - a package other than the ones listed here wants to run a script when it is installed
//     (the build installs with --ignore-scripts; this catches a new one arriving unnoticed)
//   - an installed package carries a binding.gyp (npm compiles such a package on install even
//     when scripts are turned off; nothing the suite uses is compiled)
//   - with --audit: the registry knows an advisory for a package that is not on the list of
//     known ones below, or any advisory it rates critical
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_IDS } from './assemble.mjs';

const insys = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const folders = [...APP_IDS, 'suite'];
/** Packages whose install script is known. Neither is run: every install here uses --ignore-scripts. */
const SCRIPTS_KNOWN = new Set(['electron-winstaller', 'esbuild']);
/**
 * Packages with an advisory that was looked at and left: all are parts of the packaging tool
 * (electron-builder 26), run on the build machine over the suite's own files, and none is inside
 * what is installed on a person's computer. No release of the tool without them exists yet.
 */
const ADVISORIES_KNOWN = new Set(['electron-builder', 'app-builder-lib', 'dmg-builder', 'electron-builder-squirrel-windows', '@electron/universal', 'minimatch', 'semver', 'tar']);

const problems = [];
const nameOf = (key) => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);

for (const folder of folders) {
  const dir = path.join(insys, folder);
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
  if (lock.lockfileVersion !== 3) problems.push(`${folder}: package-lock.json is version ${lock.lockfileVersion}, not 3`);
  let count = 0;
  for (const [key, entry] of Object.entries(lock.packages || {})) {
    if (!key) continue;
    count++;
    const name = nameOf(key);
    if (entry.link) { problems.push(`${folder}: ${name} is a link to another folder`); continue; }
    if (!/^https:\/\/registry\.npmjs\.org\//.test(entry.resolved || '')) problems.push(`${folder}: ${name}@${entry.version} comes from ${entry.resolved || 'nowhere stated'}, not from the npm registry`);
    if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity || '')) problems.push(`${folder}: ${name}@${entry.version} has no SHA-512 checksum`);
    if (entry.hasInstallScript && !SCRIPTS_KNOWN.has(name)) problems.push(`${folder}: ${name}@${entry.version} wants to run a script when it is installed`);
  }
  // what is installed, where it is
  const modules = path.join(dir, 'node_modules');
  let gyp = 0;
  if (fs.existsSync(modules)) {
    const walk = (at, depth) => {
      for (const ent of fs.readdirSync(at, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const sub = path.join(at, ent.name);
        if (ent.name.startsWith('@')) { walk(sub, depth); continue; }
        if (ent.name === '.bin' || ent.name === '.cache') continue;
        // node-gyp is the compiler's driver itself and ships example files; nothing is built from them
        if (fs.existsSync(path.join(sub, 'binding.gyp')) && ent.name !== 'node-gyp') { gyp++; problems.push(`${folder}: the installed package ${path.relative(modules, sub)} carries a binding.gyp`); }
        if (fs.existsSync(path.join(sub, 'node_modules')) && depth < 8) walk(path.join(sub, 'node_modules'), depth + 1);
      }
    };
    walk(modules, 0);
  }
  let audit = '';
  if (process.argv.includes('--audit')) {
    let out = '';
    try { out = execFileSync('npm', ['audit', '--json'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' }).toString(); } catch (err) { out = String(err.stdout || ''); }
    let report = null;
    try { report = JSON.parse(out); } catch { problems.push(`${folder}: npm audit gave no answer`); }
    if (report) {
      if (report.error) problems.push(`${folder}: npm audit failed: ${report.error.summary || report.error.code}`);
      const found = Object.entries(report.vulnerabilities || {});
      for (const [name, v] of found) {
        if (!ADVISORIES_KNOWN.has(name)) problems.push(`${folder}: ${name} has an advisory that is not on the known list (${v.severity})`);
        else if (v.severity === 'critical') problems.push(`${folder}: ${name} has a critical advisory`);
      }
      audit = `, ${found.length} known advisories in the packaging tool`;
    }
  }
  console.log(`${folder}: ${count} packages from the npm registry, each with a checksum${fs.existsSync(modules) ? `; ${gyp} to compile` : ''}${audit}`);
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log('\nEvery dependency comes from the npm registry, pinned by checksum, and none runs code on install.');
