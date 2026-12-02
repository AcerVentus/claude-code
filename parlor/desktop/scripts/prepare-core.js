'use strict';

// Copies the server, the web app and the shared connect page from the parent
// project into desktop/core, where the Electron apps load them from.

const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const core = path.join(__dirname, '..', 'core');

fs.rmSync(core, { recursive: true, force: true });
fs.mkdirSync(core, { recursive: true });
fs.copyFileSync(path.join(root, 'server.js'), path.join(core, 'server.js'));
fs.cpSync(path.join(root, 'public'), path.join(core, 'public'), { recursive: true });
fs.cpSync(path.join(root, 'shell'), path.join(core, 'shell'), { recursive: true });
console.log('Prepared desktop/core');
