// Writes the SHA-256 of every installer in dist to dist/SHA256SUMS-<system>.txt, in the form
// `shasum -a 256 -c` and `sha256sum -c` read, and prints them. With --verify <folder> it checks
// the installers in that folder against the SHA256SUMS file beside them instead.
//
//   node scripts/checksums.mjs Mac
//   node scripts/checksums.mjs --verify downloaded
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const suite = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const isInstaller = (name) => /^InSys-Suite-.*\.(dmg|pkg|exe)$/.test(name);
function sha256(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1 << 22);
  for (;;) { const n = fs.readSync(fd, buf, 0, buf.length, null); if (!n) break; hash.update(buf.subarray(0, n)); }
  fs.closeSync(fd);
  return hash.digest('hex');
}

const args = process.argv.slice(2);
if (args[0] === '--verify') {
  const dir = path.resolve(args[1] || '.');
  const lists = fs.readdirSync(dir).filter((n) => /^SHA256SUMS.*\.txt$/.test(n));
  if (!lists.length) { console.error(`There is no SHA256SUMS file in ${dir}.`); process.exit(1); }
  let bad = 0, seen = 0;
  for (const list of lists) {
    for (const line of fs.readFileSync(path.join(dir, list), 'utf8').split('\n').filter(Boolean)) {
      const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
      if (!m) { console.error(`${list}: cannot read the line "${line}"`); bad++; continue; }
      const file = path.join(dir, m[2]);
      const got = fs.existsSync(file) ? sha256(file) : 'missing';
      seen++;
      if (got === m[1]) console.log(`ok    ${m[2]}`); else { console.error(`FAIL  ${m[2]}: ${got === 'missing' ? 'the file is not here' : `SHA-256 is ${got}, the list says ${m[1]}`}`); bad++; }
    }
  }
  if (!seen) { console.error('The SHA256SUMS file names no installer.'); bad++; }
  process.exit(bad ? 1 : 0);
}

const system = args[0] || '';
if (!/^[A-Za-z]+$/.test(system)) { console.error('Name the system the installers are for: node scripts/checksums.mjs Mac'); process.exit(2); }
const dist = path.join(suite, 'dist');
const names = fs.readdirSync(dist).filter(isInstaller).sort();
if (!names.length) { console.error(`There is no installer in ${dist}.`); process.exit(1); }
const lines = names.map((n) => `${sha256(path.join(dist, n))}  ${n}`);
fs.writeFileSync(path.join(dist, `SHA256SUMS-${system}.txt`), `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### InSys Suite installers for ${system}: SHA-256\n\n| File | Size | SHA-256 |\n| --- | --- | --- |\n${names.map((n, i) => `| ${n} | ${(fs.statSync(path.join(dist, n)).size / 1048576).toFixed(0)} MB | \`${lines[i].slice(0, 64)}\` |`).join('\n')}\n\n`);
}
