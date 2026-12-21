// Builds the file reader that ships beside the app (see reader/README.md).
//
// The app reads and writes Microsoft Project XML and Primavera XER by itself. For Microsoft
// Project .mpp files and Primavera P6 XML it runs a small Java program that uses the MPXJ
// library. This script puts together everything that program needs, so that the installed app
// needs no Java on the computer and no network:
//
//   reader/dist/lib/                  MPXJ and the libraries it uses, and insys-reader.jar (built here from reader/src)
//   reader/dist/legal/                their licences
//   reader/dist/<os>-<arch>/runtime/  a small Java runtime made with jlink, holding only the parts the reader uses
//
// Everything that is downloaded is a fixed version and is checked against a SHA-256 checksum
// kept in this file; a download that does not match is refused.
//
//   node scripts/reader.mjs                              for this computer
//   node scripts/reader.mjs --targets mac-x64,mac-arm64  for the named systems (a build machine)
//   node scripts/reader.mjs --jdk /path/to/jdk-21        use a Java 21 kit that is already here, for this computer only
//
// INSYS_JDK does the same as --jdk.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readerDir = path.join(root, 'reader');
const dist = path.join(readerDir, 'dist');
const cache = path.join(readerDir, 'cache');

// ---- what is downloaded ---------------------------------------------------------------------
// MPXJ, from the Python package its author publishes: one file that holds MPXJ and every library it uses.
const MPXJ = {
  version: '16.12.0',
  url: 'https://files.pythonhosted.org/packages/c3/06/53065e218aae1f2e74418c0ab6856b632f2202c2de88df0c0f5383b53a87/mpxj-16.12.0-py3-none-any.whl',
  sha256: 'af0797e9d5017ad924240600af8ad7ad846337f2327f875d741c51872d360598',
};
// Libraries in that package the reader has no use for: the test tools, and the driver for database files.
const LEFT_OUT = /^(junit|apiguardian|opentest4j|sqlite-jdbc)/;

// Eclipse Temurin (OpenJDK) 21, the Java kit the runtime is cut from.
const JDK_VERSION = '21.0.13.1+2';
const jdkUrl = (name) => `https://github.com/adoptium/temurin21-binaries/releases/download/jdk-${encodeURIComponent(JDK_VERSION)}/${name}`;
const JDKS = {
  'mac-arm64': { file: 'OpenJDK21U-jdk_aarch64_mac_hotspot_21.0.13.1_2.tar.gz', sha256: '48067f2b7c958ed104a9d8a5749be7d25220b0a356b4d2d1bcfaab3e16ad0b14', home: 'Contents/Home' },
  'mac-x64': { file: 'OpenJDK21U-jdk_x64_mac_hotspot_21.0.13.1_2.tar.gz', sha256: '1b5eff1741bb83d32e2e19aade71452bb42e40f047c01d3e178d438304c9a26d', home: 'Contents/Home' },
  'win-x64': { file: 'OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip', sha256: 'bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2', home: '' },
  'linux-x64': { file: 'OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz', sha256: 'bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e', home: '' },
};
// The parts of Java the reader's libraries use (found with jdeps), plus the extra character sets
// that old Microsoft Project files are written in.
const MODULES = ['java.base', 'java.desktop', 'java.logging', 'java.management', 'java.naming', 'java.net.http', 'java.prefs', 'java.scripting', 'java.sql', 'java.xml', 'jdk.charsets', 'jdk.unsupported'];

// ---- small tools ----------------------------------------------------------------------------
const say = (text) => console.log(`reader: ${text}`);
const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);
const hostKey = () => `${{ darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform] || process.platform}-${process.arch}`;
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function download(url, file, want) {
  if (fs.existsSync(file) && sha256(file) === want) return file;
  say(`downloading ${path.basename(file)}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }
  if (lastError) throw new Error(`Could not download ${url}: ${lastError.message}`);
  const got = sha256(file);
  if (got !== want) {
    fs.rmSync(file, { force: true });
    throw new Error(`${path.basename(file)} is not the file that was expected (SHA-256 ${got}, expected ${want}). Nothing was built from it.`);
  }
  return file;
}

/** A zip archive unpacked into a folder, with nothing but Node. Enough for the archives used here. */
function unzip(file, to, keep = () => true) {
  const buf = fs.readFileSync(file);
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error(`${path.basename(file)} is not a zip archive`);
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const base = path.resolve(to);
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error(`${path.basename(file)}: damaged archive`);
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28), extraLen = buf.readUInt16LE(at + 30), noteLen = buf.readUInt16LE(at + 32), local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + extraLen + noteLen;
    if (name.endsWith('/') || !keep(name)) continue;
    const target = path.resolve(base, name);
    if (!target.startsWith(base + path.sep)) throw new Error(`${path.basename(file)}: an entry points outside the folder`);
    const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataAt, dataAt + size);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, method === 0 ? raw : zlib.inflateRawSync(raw));
  }
}

/** A Java kit archive unpacked; returns its home folder (the one that holds bin and jmods). */
function unpackJdk(key, archive) {
  const to = path.join(cache, `jdk-${key}`);
  const info = JDKS[key];
  const done = path.join(to, '.unpacked');
  if (!fs.existsSync(done) || fs.readFileSync(done, 'utf8') !== info.sha256) {
    fs.rmSync(to, { recursive: true, force: true });
    fs.mkdirSync(to, { recursive: true });
    say(`unpacking ${path.basename(archive)}`);
    if (archive.endsWith('.zip')) unzip(archive, to);
    else execFileSync('tar', ['-xzf', archive, '-C', to], { stdio: 'inherit' });
    fs.writeFileSync(done, info.sha256);
  }
  const top = fs.readdirSync(to).find((n) => n.startsWith('jdk'));
  if (!top) throw new Error(`${path.basename(archive)} does not hold a Java kit`);
  return path.join(to, top, info.home);
}

function run(file, args, opts = {}) {
  // Options a computer sets for every Java program would change what is built here.
  const env = { ...process.env };
  for (const k of ['JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS', 'JDK_JAVA_OPTIONS']) if (!opts.keepJavaOptions) delete env[k];
  return execFileSync(file, args, { stdio: ['ignore', 'pipe', 'inherit'], env, ...opts }).toString();
}

// ---- the build ------------------------------------------------------------------------------
const args = process.argv.slice(2);
const arg = (name) => { const k = args.indexOf(name); return k >= 0 ? args[k + 1] : null; };
const localJdk = arg('--jdk') || process.env.INSYS_JDK || null;
const targets = (arg('--targets') || hostKey()).split(',').map((t) => t.trim()).filter(Boolean);
for (const t of targets) if (!JDKS[t]) throw new Error(`Unknown system "${t}". Known: ${Object.keys(JDKS).join(', ')}`);
if (localJdk && (targets.length !== 1 || targets[0] !== hostKey())) throw new Error('--jdk builds for this computer only');

// 1. the libraries
fs.rmSync(path.join(dist, 'lib'), { recursive: true, force: true });
fs.rmSync(path.join(dist, 'legal'), { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'lib'), { recursive: true });
fs.mkdirSync(path.join(dist, 'legal'), { recursive: true });
const wheel = await download(MPXJ.url, path.join(cache, path.basename(MPXJ.url)), MPXJ.sha256);
const unpacked = path.join(cache, `mpxj-${MPXJ.version}`);
fs.rmSync(unpacked, { recursive: true, force: true });
unzip(wheel, unpacked, (name) => /^(mpxj\/lib\/[^/]+\.jar|legal\/licence[^/]*\.txt)$/.test(name));
const jars = fs.readdirSync(path.join(unpacked, 'mpxj', 'lib')).filter((n) => n.endsWith('.jar') && !LEFT_OUT.test(n)).sort();
if (!jars.includes('mpxj.jar')) throw new Error('The MPXJ package does not hold mpxj.jar');
for (const j of jars) fs.copyFileSync(path.join(unpacked, 'mpxj', 'lib', j), path.join(dist, 'lib', j));
if (!fs.existsSync(path.join(unpacked, 'legal', 'licence.txt'))) throw new Error('The MPXJ package does not hold its licence');
for (const n of fs.readdirSync(path.join(unpacked, 'legal'))) if (!/sqlite/.test(n)) fs.copyFileSync(path.join(unpacked, 'legal', n), path.join(dist, 'legal', n === 'licence.txt' ? 'licence.mpxj.txt' : n));
fs.copyFileSync(path.join(readerDir, 'NOTICE.txt'), path.join(dist, 'legal', 'NOTICE.txt'));
say(`${jars.length} libraries from MPXJ ${MPXJ.version}`);

// 2. the Java kit for this computer: it compiles the reader and cuts the runtimes
let hostJdk = localJdk;
if (!hostJdk) {
  const key = hostKey();
  if (!JDKS[key]) throw new Error(`There is no Java kit listed for this computer (${key}). Give one with --jdk.`);
  hostJdk = unpackJdk(key, await download(jdkUrl(JDKS[key].file), path.join(cache, JDKS[key].file), JDKS[key].sha256));
}
const tool = (name) => path.join(hostJdk, 'bin', exe(name));
if (!fs.existsSync(tool('javac')) || !fs.existsSync(tool('jlink'))) throw new Error(`${hostJdk} is not a Java kit (no javac or jlink in its bin folder)`);

// 3. the reader itself
const classes = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-reader-'));
try {
  run(tool('javac'), ['-nowarn', '--release', '17', '-encoding', 'UTF-8', '-d', classes, '-cp', path.join(dist, 'lib', 'mpxj.jar'), path.join(readerDir, 'src', 'insys', 'reader', 'Convert.java')]);
  run(tool('jar'), ['--create', '--file', path.join(dist, 'lib', 'insys-reader.jar'), '-C', classes, '.']);
} finally { fs.rmSync(classes, { recursive: true, force: true }); }
say('built insys-reader.jar');

// 4. a runtime for each system
for (const key of targets) {
  const out = path.join(dist, key, 'runtime');
  fs.rmSync(path.join(dist, key), { recursive: true, force: true });
  fs.mkdirSync(path.join(dist, key), { recursive: true });
  let jmods;
  if (localJdk) jmods = path.join(localJdk, 'jmods');
  else if (key === hostKey()) jmods = path.join(hostJdk, 'jmods');
  else jmods = path.join(unpackJdk(key, await download(jdkUrl(JDKS[key].file), path.join(cache, JDKS[key].file), JDKS[key].sha256)), 'jmods');
  if (!fs.existsSync(path.join(jmods, 'java.base.jmod'))) throw new Error(`${jmods} holds no Java modules to cut a runtime from`);
  run(tool('jlink'), ['--module-path', jmods, '--add-modules', MODULES.join(','), '--strip-debug', '--no-header-files', '--no-man-pages', '--compress', 'zip-6', '--output', out]);
  const size = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
  say(`runtime for ${key}: ${(size(out) / 1048576).toFixed(0)} MB`);
}

// 5. try it, where the runtime made is one this computer can start
if (targets.includes(hostKey())) {
  const java = path.join(dist, hostKey(), 'runtime', 'bin', exe('java'));
  let answer = '';
  try { answer = run(java, ['-cp', path.join(dist, 'lib', '*'), 'insys.reader.Convert']); } catch (err) { answer = String(err.stdout || ''); }
  if (!/"code":"usage"/.test(answer)) throw new Error(`The reader did not start with the runtime that was built. It said: ${answer.slice(0, 300)}`);
  say('the reader starts with the runtime that was built');
}
fs.writeFileSync(path.join(dist, 'reader.json'), JSON.stringify({ mpxj: MPXJ.version, java: localJdk ? 'local' : JDK_VERSION, targets }, null, 1));
say('done');
