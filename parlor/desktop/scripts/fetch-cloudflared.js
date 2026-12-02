'use strict';

// Fetches the official cloudflared builds that Parlor Server uses to open its
// public link.
//
// macOS:   vendor/cloudflared-darwin-arm64.tgz and -amd64.tgz go inside the
//          installer (unpacked on first launch for whichever chip the Mac has).
// Windows: nothing goes inside the installer; the server app downloads
//          cloudflared from Cloudflare's release page on its first start.
//          (Scanners flag installers that carry a tunnelling tool.)
//
// cloudflared carries every request to the server, so it is pinned:
// cloudflared.lock.json names one release and the SHA-256 of each file, and a
// download that does not match is refused, here and in the app.
//
//   node scripts/fetch-cloudflared.js              fetch what this platform bundles
//   node scripts/fetch-cloudflared.js --to DIR win32   fetch a platform's files into DIR
//   node scripts/fetch-cloudflared.js --update     move to the newest release:
//                                                  check what it reports, then
//                                                  commit the rewritten lock file

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REPO = 'https://github.com/cloudflare/cloudflared/releases';
const vendor = path.join(__dirname, '..', 'vendor');
const lockFile = path.join(__dirname, '..', 'cloudflared.lock.json');

const FILES = {
  win32: [['cloudflared-windows-amd64.exe', 'cloudflared.exe']],
  darwin: [
    ['cloudflared-darwin-arm64.tgz', 'cloudflared-darwin-arm64.tgz'],
    ['cloudflared-darwin-amd64.tgz', 'cloudflared-darwin-amd64.tgz'],
  ],
};

async function latestVersion() {
  const res = await fetch(`${REPO}/latest`, { redirect: 'manual' });
  const tag = /\/tag\/([^/]+)$/.exec(res.headers.get('location') || '');
  if (!tag) throw new Error('Could not find the latest cloudflared release.');
  return tag[1];
}

async function download(version, name) {
  const res = await fetch(`${REPO}/download/${version}/${name}`, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Downloading ${name} ${version} failed: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  return { data, sha256: crypto.createHash('sha256').update(data).digest('hex') };
}

async function main() {
  const args = process.argv.slice(2);
  const update = args.includes('--update');
  const to = args.includes('--to') ? args[args.indexOf('--to') + 1] : null;
  const platform = args.find((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--to') || process.platform;
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));

  if (update) {
    const version = await latestVersion();
    const sha256 = {};
    for (const [name] of Object.values(FILES).flat()) {
      sha256[name] = (await download(version, name)).sha256;
      console.log(`Pinned ${name} ${version} sha256=${sha256[name]}`);
    }
    fs.writeFileSync(lockFile, `${JSON.stringify({ version, sha256 }, null, 2)}\n`);
    return;
  }

  const files = FILES[platform];
  if (!files) {
    console.log(`No cloudflared for ${platform}; the server app will look for it on the PATH.`);
    return;
  }
  if (platform === 'win32' && !to) {
    console.log(`Nothing to bundle on Windows: the server app downloads cloudflared ${lock.version} on first start.`);
    return;
  }
  if (!lock.version) throw new Error('cloudflared.lock.json names no release. Run this script with --update first.');

  const dir = to || vendor;
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, saveAs] of files) {
    const { data, sha256 } = await download(lock.version, name);
    if (lock.sha256[name] !== sha256) {
      throw new Error(
        `${name} ${lock.version} does not match the pinned checksum.\n  expected ${lock.sha256[name] || '(none pinned)'}\n  received ${sha256}`,
      );
    }
    fs.writeFileSync(path.join(dir, saveAs), data);
    console.log(`Verified ${name} ${lock.version} sha256=${sha256} (${(data.length / 1048576).toFixed(1)} MB)`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
