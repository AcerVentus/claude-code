'use strict';

// Downloads the official cloudflared builds that the server installer bundles,
// so people who host Parlor don't have to install anything else.
//
// Windows: vendor/cloudflared.exe
// macOS:   vendor/cloudflared-darwin-arm64.tgz and -amd64.tgz (unpacked on
//          first launch for whichever chip the Mac has)
//
// cloudflared carries every request to the server, so what gets bundled is
// pinned: cloudflared.lock.json names one release and the SHA-256 of each file,
// and a download that does not match is refused. To move to a newer release,
// run this with --update, check the release it reports, and commit the lock
// file it rewrites.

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
  const platform = args.find((arg) => !arg.startsWith('--')) || process.platform;
  const files = FILES[platform];
  if (!files) {
    console.log(`No bundled cloudflared for ${platform}; the server app will look for it on the PATH.`);
    return;
  }

  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const version = update ? await latestVersion() : lock.version;
  if (!version) throw new Error('cloudflared.lock.json names no release. Run this script with --update first.');
  if (update && version !== lock.version) lock.sha256 = {};

  fs.mkdirSync(vendor, { recursive: true });
  for (const [name, saveAs] of files) {
    const { data, sha256 } = await download(version, name);
    if (update) {
      lock.sha256[name] = sha256;
    } else if (lock.sha256[name] !== sha256) {
      throw new Error(
        `${name} ${version} does not match the pinned checksum.\n  expected ${lock.sha256[name] || '(none pinned)'}\n  received ${sha256}`,
      );
    }
    fs.writeFileSync(path.join(vendor, saveAs), data);
    console.log(`${update ? 'Pinned' : 'Verified'} ${name} ${version} sha256=${sha256} (${(data.length / 1048576).toFixed(1)} MB)`);
  }
  if (update) {
    lock.version = version;
    fs.writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
