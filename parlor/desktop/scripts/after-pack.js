'use strict';

// macOS refuses to start an app on Apple-silicon Macs unless it carries at
// least a local ("ad-hoc") signature. We have no Apple developer certificate,
// so sign the finished app that way. It is not notarized: the first time, the
// person installing still has to approve it in System Settings.

const path = require('node:path');
const { execFileSync } = require('node:child_process');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  // A universal build packs each chip's app first, then merges them; only the
  // merged app (in the "mac-universal" folder) is the one that ships.
  if (/-temp$/.test(context.appOutDir)) return;
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
  console.log(`Ad-hoc signed ${appPath}`);
};
