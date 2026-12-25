// Checks a build of the suite as it is shipped, the way a person's computer runs it: without a
// debugger, because the shipped program does not take one. (The tests in tests/ and every app's
// own tests steer the program through a debugger, so they run against the twin build made with
// INSYS_SUITE_TESTABLE=1; this script is what runs against the real thing.)
//
//   node scripts/check-hardened.mjs --exe "dist/mac/InSys Suite.app/Contents/MacOS/InSys Suite"
//   node scripts/check-hardened.mjs --exe "C:\...\InSys Suite.exe" --expect sheets,writer
//
// It checks that
//   - the home window opens and lists the apps that are installed (--expect names them; without
//     it every app of the suite is expected)
//   - each installed app starts as itself: its own name, version and data folder
//   - an app that was left out does not start; the home window opens and says so
//   - the program cannot be made to run someone else's code: not as plain Node
//     (ELECTRON_RUN_AS_NODE), not through NODE_OPTIONS, and no debugger port opens for --inspect
//     or --remote-debugging-port
// On Linux run it under xvfb-run.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { APP_IDS, describe } from './assemble.mjs';

const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const exe = value('--exe') ? path.resolve(value('--exe')) : '';
if (!exe || !fs.existsSync(exe)) { console.error(`--exe must name the suite's program (got "${value('--exe')}")`); process.exit(2); }
const expected = value('--expect') ? value('--expect').split(',').filter(Boolean) : APP_IDS;
for (const id of expected) if (!APP_IDS.includes(id)) { console.error(`"${id}" is not an app of the suite`); process.exit(2); }
const apps = APP_IDS.map(describe);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-hardened-')));
// A build machine's Linux often cannot use the engine's sandbox; a person's computer can.
const extra = process.platform === 'linux' ? ['--no-sandbox'] : [];

let n = 0;
const running = new Set();
function sandbox() {
  const dir = path.join(tmp, `run${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, INSYS_SUITE_TRACE: path.join(dir, 'trace.jsonl') };
  for (const name of ['INSYS_SUITE_APP', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) delete env[name];
  for (const name of ['TRACKER', 'WRITER', 'PROJECTS', 'VIDEO', 'SLIDES']) env[`INSYS_${name}_DATA`] = path.join(dir, name.toLowerCase());
  return { dir, env, trace: env.INSYS_SUITE_TRACE, profile: path.join(dir, 'profile') };
}
function start(box, more = [], env = {}) {
  const child = spawn(exe, [...extra, `--user-data-dir=${box.profile}`, ...more], { env: { ...box.env, ...env }, stdio: 'ignore' });
  child.on('error', () => {});
  running.add(child.pid);
  return child;
}
const readTrace = (box) => { try { return fs.readFileSync(box.trace, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitForTrace(box, find, what, ms = 90000) {
  const end = Date.now() + ms;
  for (;;) {
    const hit = readTrace(box).find(find);
    if (hit) return hit;
    if (Date.now() > end) throw new Error(`${what} did not happen within ${ms / 1000} s. The suite wrote: ${JSON.stringify(readTrace(box))}`);
    await sleep(200);
  }
}
function endProcess(pid) {
  if (!pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
}
function endAll(box) {
  for (const line of box ? readTrace(box) : []) { if (line.pid) running.add(line.pid); if (line.child) running.add(line.child); }
  for (const pid of running) endProcess(pid);
  running.clear();
}
/** Does anything answer as a debugger on this port of this computer? */
const answers = (port, pathname) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: pathname, timeout: 1500 }, (res) => { res.resume(); resolve(true); });
  req.on('error', () => resolve(false));
  req.on('timeout', () => { req.destroy(); resolve(false); });
});
const freePort = () => 20000 + Math.floor(Math.random() * 20000);

const failed = [];
async function check(name, fn) {
  let box = null;
  try {
    await fn((b) => { box = b; });
    console.log(`ok    ${name}`);
  } catch (err) {
    failed.push(name);
    console.log(`FAIL  ${name}\n      ${String(err && err.message || err).replace(/\n/g, '\n      ')}`);
  } finally { endAll(box); }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function must(ok, text) { if (!ok) throw new Error(text); }

const here = APP_IDS.filter((id) => expected.includes(id));
const leftOut = APP_IDS.filter((id) => !expected.includes(id));

await check(`the home window opens and lists ${here.length} of ${APP_IDS.length} apps`, async (use) => {
  const box = sandbox(); use(box);
  start(box);
  const home = await waitForTrace(box, (l) => l.event === 'home', 'the home window opening');
  must(same(home.apps, here), `installed apps: expected ${here.join(', ')}; the suite found ${home.apps.join(', ') || 'none'}`);
  must(same(home.missing, leftOut), `left out: expected ${leftOut.join(', ') || 'none'}; the suite says ${home.missing.join(', ') || 'none'}`);
});

for (const a of apps.filter((x) => here.includes(x.id))) {
  await check(`${a.name} ${a.version} starts as itself`, async (use) => {
    const box = sandbox(); use(box);
    start(box, [`--insys-app=${a.id}`]);
    const opened = await waitForTrace(box, (l) => l.event === 'window' || l.event === 'damaged' || l.event === 'home', `${a.name} opening its window`);
    must(opened.event === 'window', opened.event === 'damaged' ? `the suite says ${a.name}'s file is damaged` : 'the home window opened in its place');
    must(same([opened.id, opened.name, opened.version], [a.id, a.name, a.version]), `it opened as ${opened.name} ${opened.version}`);
    await sleep(1500); // a start that fails right after its first window would show here
    must(spawnAlive(opened.pid), `${a.name} ended right after it opened its window`);
  });
}
function spawnAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

for (const a of apps.filter((x) => leftOut.includes(x.id))) {
  await check(`${a.name} was left out: asking for it opens the home window, which says so`, async (use) => {
    const box = sandbox(); use(box);
    start(box, [`--insys-app=${a.id}`]);
    const home = await waitForTrace(box, (l) => l.event === 'home' || l.event === 'window', 'the home window opening');
    must(home.event === 'home', `${a.name} started although it was left out`);
    must(String(home.notice).includes(`${a.name} is not installed`), `the home window says: "${home.notice}"`);
  });
}

// ---- the program runs nobody else's code -----------------------------------------------------
const marker = (box, name) => path.join(box.dir, name);
await check('ELECTRON_RUN_AS_NODE does not turn the program into Node', async (use) => {
  const box = sandbox(); use(box);
  const file = marker(box, 'ran-as-node.txt');
  const script = path.join(box.dir, 'as-node.js');
  fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(file)}, 'ran');\n`);
  start(box, [script], { ELECTRON_RUN_AS_NODE: '1' });
  await waitForTrace(box, (l) => l.event === 'home', 'the home window opening (the program started as itself, not as Node)');
  must(!fs.existsSync(file), 'a script handed to the program ran as Node');
});
await check('NODE_OPTIONS is not obeyed', async (use) => {
  const box = sandbox(); use(box);
  const file = marker(box, 'node-options.txt');
  const script = path.join(box.dir, 'preload-me.js');
  fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(file)}, 'ran');\n`);
  start(box, [], { NODE_OPTIONS: `--require ${JSON.stringify(script)}` });
  await waitForTrace(box, (l) => l.event === 'home', 'the home window opening');
  await sleep(500);
  must(!fs.existsSync(file), 'a script named in NODE_OPTIONS ran inside the program');
});
await check('--inspect opens no debugger', async (use) => {
  const box = sandbox(); use(box);
  const port = freePort();
  start(box, [`--inspect=${port}`]);
  await waitForTrace(box, (l) => l.event === 'home', 'the home window opening');
  await sleep(1000);
  must(!(await answers(port, '/json/list')), `a debugger answers on port ${port}`);
});
await check('--remote-debugging-port opens no debugger, in the home window or in an app', async (use) => {
  const box = sandbox(); use(box);
  const port = freePort();
  start(box, [`--remote-debugging-port=${port}`]);
  await waitForTrace(box, (l) => l.event === 'home', 'the home window opening');
  await sleep(1000);
  must(!(await answers(port, '/json/version')), `the home window's debugger answers on port ${port}`);
  endAll(box);
  const box2 = sandbox(); use(box2);
  const port2 = freePort();
  start(box2, [`--insys-app=${here[0]}`, `--remote-debugging-port=${port2}`]);
  await waitForTrace(box2, (l) => l.event === 'window', 'the app opening its window');
  await sleep(1000);
  must(!(await answers(port2, '/json/version')), `the app's debugger answers on port ${port2}`);
});

endAll(null);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* a folder in the temporary files */ }
console.log(failed.length ? `\n${failed.length} check(s) failed.` : '\nThe shipped program passes every check.');
process.exit(failed.length ? 1 : 0);
