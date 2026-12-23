// How the suite is packed (electron-builder). A file of its own, not a "build" key in
// package.json, because the file types come from the apps: whatever each app's own installer
// registers, the suite registers, with that app's icon on the documents.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const apps = JSON.parse(fs.readFileSync(path.join(__dirname, 'apps', 'apps.json'), 'utf8')); // written by scripts/assemble.mjs

// The file types, once for each system. On a Mac `name` is what Finder shows as the kind of a
// document. On Windows `name` is the key the type is kept under in the registry (the suite's own,
// see winClass in scripts/assemble.mjs) and `description` is what Explorer shows.
const macTypes = apps.flatMap((app) => app.types.map((t) => ({
  ext: t.ext, name: t.name, role: t.role, ...(t.rank ? { rank: t.rank } : {}), ...(t.mimeType ? { mimeType: t.mimeType } : {}),
  icon: `doc-${app.id}.icns`,
})));
const winTypes = apps.flatMap((app) => app.types.map((t) => ({
  ext: t.ext, name: t.winClass, description: t.name, icon: `doc-${app.id}.ico`,
})));

module.exports = {
  appId: 'com.insys.suite',
  productName: 'InSys Suite',
  artifactName: 'InSys-Suite-${version}-${os}-${arch}.${ext}',
  directories: { output: 'dist', buildResources: 'build', app: '.' },
  files: ['main.js', 'preload.js', 'registry.cjs', 'home/**/*', 'apps/**/*', '!**/*.map', '!node_modules/**/*'],
  asar: true,
  publish: null,
  extraResources: [
    { from: 'icons', to: 'icons' },
    // InSys Projects' file reader: a Java program and the small runtime it needs (insys/projects/reader/README.md)
    { from: '../projects/reader/dist/lib', to: 'reader/lib' },
    { from: '../projects/reader/dist/legal', to: 'reader/legal' },
    { from: '../projects/reader/dist/${os}-${arch}/runtime', to: 'reader/runtime' },
  ],
  mac: {
    category: 'public.app-category.productivity',
    target: [{ target: 'dmg', arch: ['arm64', 'x64'] }],
    icon: 'build/icon.icns',
    identity: '-', // signed "ad hoc": no certificate yet
    hardenedRuntime: false,
    fileAssociations: macTypes,
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.ico',
    fileAssociations: winTypes,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    menuCategory: 'InSys Suite',
    include: 'build/installer.nsh',
  },
  linux: { target: ['dir'], category: 'Office', icon: 'build/icon.png' },
};
