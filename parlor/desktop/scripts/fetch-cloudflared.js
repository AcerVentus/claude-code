'use strict';

// Downloads the official cloudflared builds that the server installer bundles,
// so people who host Parlor don't have to install anything else.
//
// Windows: vendor/cloudflared.exe
// macOS:   vendor/cloudflared-darwin-arm64.tgz and -amd64.tgz (unpacked on
//          first launch for whichever chip the Mac has)

const fs = require('node:fs');
const path = require('node:path');

const BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download';
const vendor = path.join(__dirname, '..', 'vendor');

const FILES = {
  win32: [['cloudflared-windows-amd64.exe', 'cloudflared.exe']],
  darwin: [
    ['cloudflared-darwin-arm64.tgz', 'cloudflared-darwin-arm64.tgz'],
    ['cloudflared-darwin-amd64.tgz', 'cloudflared-darwin-amd64.tgz'],
  ],
};

async function download(name, target) {
  const res = await fetch(`${BASE}/${name}`, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Downloading ${name} failed: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length < 5 * 1024 * 1024) throw new Error(`${name} is suspiciously small (${data.length} bytes)`);
  fs.writeFileSync(target, data);
  console.log(`Fetched ${name} (${(data.length / 1048576).toFixed(1)} MB)`);
}

async function main() {
  const platform = process.argv[2] || process.platform;
  const files = FILES[platform];
  if (!files) {
    console.log(`No bundled cloudflared for ${platform}; the server app will look for it on the PATH.`);
    return;
  }
  fs.mkdirSync(vendor, { recursive: true });
  for (const [name, saveAs] of files) await download(name, path.join(vendor, saveAs));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
