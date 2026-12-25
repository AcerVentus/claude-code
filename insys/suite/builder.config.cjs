// How the suite is packed (electron-builder). A file of its own, not a "build" key in
// package.json, because the file types come from the apps: whatever each app's own installer
// registers, the suite registers, with that app's icon on the documents.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const apps = JSON.parse(fs.readFileSync(path.join(__dirname, 'apps', 'apps.json'), 'utf8')); // written by scripts/assemble.mjs

// The file types of a Mac: `name` is what Finder shows as the kind of a document. A Mac program
// says which types it opens in a list inside itself, so the suite names every app's types there,
// whichever apps are installed (a file of an app that was left out opens the home window, which
// says so). On Windows the installer writes the types itself, for the chosen apps only
// (scripts/installer-nsh.mjs).
const macTypes = apps.flatMap((app) => app.types.map((t) => ({
  ext: t.ext, name: t.name, role: t.role, ...(t.rank ? { rank: t.rank } : {}), ...(t.mimeType ? { mimeType: t.mimeType } : {}),
  icon: `doc-${app.id}.icns`,
})));

// `npm run dist:test` (or INSYS_SUITE_TESTABLE=1) makes the build the tests drive: the same program, except that it still
// takes a debugger (the tests steer it through one). It goes to dist-test and is never shipped.
const testable = process.env.INSYS_SUITE_TESTABLE === '1' || process.env.npm_lifecycle_event === 'dist:test'; // `npm run dist:test`

module.exports = {
  appId: 'com.insys.suite',
  productName: 'InSys Suite',
  artifactName: 'InSys-Suite-${version}-${os}-${arch}.${ext}',
  directories: { output: testable ? 'dist-test' : 'dist', buildResources: 'build', app: '.' },
  // The program's own archive holds the home window and the list of apps with their checksums.
  // The apps themselves lie beside it, one file each, so that the installer can leave one out.
  files: ['main.js', 'preload.js', 'registry.cjs', 'home/**/*', 'apps/apps.json', '!**/*.map', '!node_modules/**/*'],
  asar: true,
  publish: null,
  npmRebuild: false, // nothing here is compiled; no package's build script is run while packing
  extraMetadata: testable ? { insysTestable: true } : {},
  // Switches of the engine that let another program run its own code inside this one, turned off
  // in the program itself: starting it as plain Node (ELECTRON_RUN_AS_NODE), NODE_OPTIONS, and
  // the --inspect debugger. And it loads its code from its archive only, not from a loose folder
  // put beside it.
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: testable,
    onlyLoadAppFromAsar: true,
  },
  extraResources: [
    { from: 'packed', to: 'apps' },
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
