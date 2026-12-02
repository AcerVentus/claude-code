'use strict';

/*
 * Starts the server app and the calling app the way a person would after
 * installing them, and checks that they actually work:
 *
 *   - the server app starts serving on this computer,
 *   - (with --public) its bundled tunnel produces a link reachable from the internet,
 *   - the calling app shows the "enter your link" page on first launch,
 *   - the calling app, once pointed at the server, loads Parlor from it.
 *
 * Usage:
 *   node scripts/smoke.js --server <program> --client <program> [--public]
 *                         [--server-entry <file>] [--client-entry <file>] [--arg <flag>]...
 *
 * The -entry and --arg options are for running unpackaged with the electron
 * binary during development.
 */

const dns = require('node:dns');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

function parseArgs(argv) {
  const out = { args: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--public') out.public = true;
    else if (key === '--arg') out.args.push(argv[++i]);
    else if (key.startsWith('--')) out[key.slice(2)] = argv[++i];
  }
  return out;
}

const opts = parseArgs(process.argv.slice(2));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parlor-smoke-'));
const children = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function launch(program, entry, dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const args = [...(entry ? [entry] : []), ...opts.args];
  const child = spawn(program, args, {
    env: { ...process.env, PARLOR_DATA_DIR: dataDir },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  child.on('error', (err) => console.error(`Could not start ${program}: ${err.message}`));
  children.push(child);
  return child;
}

function stop(child) {
  if (child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGKILL');
  } catch {
    /* already gone */
  }
}

function readState(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function waitFor(what, seconds, check) {
  const deadline = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await check();
      if (last) return last;
    } catch (err) {
      last = err.message;
    }
    await sleep(1000);
  }
  throw new Error(`Timed out after ${seconds}s waiting for ${what}`);
}

async function getConfig(base) {
  const res = await fetch(`${base}/api/config`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = await res.json();
  return typeof body.inviteRequired === 'boolean' ? body : null;
}

// A tunnel's name is created seconds before we ask for it. A computer that
// looks it up too early remembers "no such name" for a long time, so ask
// public DNS servers directly instead of going through the system's cache.
const resolver = new dns.promises.Resolver();
resolver.setServers(['1.1.1.1', '8.8.8.8']);

async function publicAddress(hostname) {
  try {
    return (await resolver.resolve4(hostname))[0];
  } catch {
    /* direct DNS may be blocked on this network; ask over https instead */
  }
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${hostname}&type=A`, {
      headers: { accept: 'application/dns-json' },
    });
    const answer = ((await res.json()).Answer || []).find((record) => record.type === 1);
    return answer ? answer.data : null;
  } catch {
    return null;
  }
}

async function getPublicConfig(base) {
  const { hostname } = new URL(base);
  const address = await publicAddress(hostname);
  if (!address) return getConfig(base); // last resort: the system's own lookup
  const text = await new Promise((resolve, reject) => {
    const req = https.get(
      `${base}/api/config`,
      { lookup: (_host, _options, callback) => callback(null, [{ address, family: 4 }]), timeout: 15000 },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => (res.statusCode === 200 ? resolve(data) : reject(new Error(`HTTP ${res.statusCode}`))));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
  return typeof JSON.parse(text).inviteRequired === 'boolean';
}

async function main() {
  if (!opts.server || !opts.client) throw new Error('Pass --server and --client.');

  // --- server app
  const serverData = path.join(tmp, 'server');
  launch(opts.server, opts['server-entry'], serverData);
  const serving = await waitFor('the server app to start serving', 60, () => {
    const state = readState(serverData);
    return state && state.running ? state : null;
  });
  await waitFor('the local server to answer', 20, () => getConfig(`http://127.0.0.1:${serving.port}`));
  console.log(`ok  server app is serving on port ${serving.port}`);

  if (opts.public) {
    const live = await waitFor('a public link', 120, () => {
      const state = readState(serverData);
      return state && state.publicUrl ? state : null;
    });
    // A brand-new tunnel name can take a little while to resolve everywhere.
    await waitFor(`${live.publicUrl} to answer from the internet`, 150, () => getPublicConfig(live.publicUrl));
    console.log(`ok  public link works: ${live.publicUrl}`);
  }

  // --- calling app, first launch: asks for the link
  const firstRun = path.join(tmp, 'client-first');
  const first = launch(opts.client, opts['client-entry'], firstRun);
  await waitFor('the calling app to show its connect page', 60, () => {
    const state = readState(firstRun);
    return state && state.ok && state.page === 'connect' ? state : null;
  });
  console.log('ok  calling app asks for the server link on first launch');
  stop(first);

  // --- calling app, pointed at the server
  const clientData = path.join(tmp, 'client');
  fs.mkdirSync(clientData, { recursive: true });
  const serverUrl = `http://localhost:${serving.port}`;
  fs.writeFileSync(path.join(clientData, 'settings.json'), JSON.stringify({ serverUrl }));
  launch(opts.client, opts['client-entry'], clientData);
  const loaded = await waitFor('the calling app to load Parlor from the server', 60, () => {
    const state = readState(clientData);
    return state && state.ok && state.page === 'server' && state.server === serverUrl ? state : null;
  });
  if (loaded.title !== 'Parlor') throw new Error(`Unexpected page title: ${loaded.title}`);
  console.log('ok  calling app loads Parlor from the server');
}

main()
  .then(() => 0)
  .catch((err) => {
    console.error(`FAILED: ${err.message}`);
    return 1;
  })
  .then(async (code) => {
    for (const child of children) stop(child);
    await sleep(500);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
    process.exit(code);
  });
