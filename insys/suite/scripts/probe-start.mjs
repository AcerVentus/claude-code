// Starts apps of the suite the ways they are started, and checks that the window gets ready.
//
//   node scripts/probe-start.mjs --exe "dist-test/mac/InSys Suite.app/Contents/MacOS/InSys Suite"
//
// An app is started by a flag (shortcuts, the home window) or, by the apps' own tests, through
// the environment; with no file, or with a file it should open (a double click on a document).
// Each of these has to end with a window whose page has finished starting. When one does not,
// this says everything it can find out about why: the windows and what they show, what the page
// and the program wrote, what the suite noted, and a picture of the window and of the screen.
// scripts/test-apps.mjs runs it first, so that a computer on which an app does not start says
// so once and plainly, in place of every test of every app waiting for its window in turn.
//
// It needs the build the tests drive (`npm run dist:test`): the shipped program takes no debugger.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { APP_IDS } from './assemble.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');

const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const exe = value('--exe') ? path.resolve(value('--exe')) : '';
if (!exe || !fs.existsSync(exe)) { console.error(`--exe must name the suite's program (got "${value('--exe')}")`); process.exit(2); }
const only = value('--only') ? value('--only').split(',') : APP_IDS;
const READY_MS = Number(value('--wait') || 45) * 1000;

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-probe-')));

// ---- a small file of each kind ---------------------------------------------------------
function pngFile(file) {
  const w = 64, h = 48;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * (w * 3 + 1) + 1 + x * 3; raw[i] = 40 + x * 3; raw[i + 1] = 90 + y * 2; raw[i + 2] = 160; }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
function pdfFile(file) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = 'BT /F1 24 Tf 72 720 Td (A page for the probe) Tj ET';
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const at = [];
  objects.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  fs.writeFileSync(file, out, 'latin1');
}
const FILES = {
  writer: (dir) => { const f = path.join(dir, 'A note.txt'); fs.writeFileSync(f, 'A note for the word processor.\n'); return f; },
  sheets: (dir) => { const f = path.join(dir, 'figures.csv'); fs.writeFileSync(f, 'Month,Sales\nJanuary,120\nFebruary,135\n'); return f; },
  photo: (dir) => { const f = path.join(dir, 'picture.png'); pngFile(f); return f; },
  'pdf-editor': (dir) => { const f = path.join(dir, 'page.pdf'); pdfFile(f); return f; },
};
const READY = { projects: 'html[data-ready="1"]' };

// ---- the starts to try --------------------------------------------------------------------
const cases = [];
const first = only.includes('writer') ? 'writer' : only.find((id) => FILES[id]) || only[0];
for (const how of ['flag', 'env']) for (const withFile of [false, true]) if (!withFile || FILES[first]) cases.push({ id: first, how, withFile });
for (const id of only) if (id !== first && FILES[id]) cases.push({ id, how: 'env', withFile: true });

const withLimit = (promise, ms, what) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: no answer within ${ms / 1000} s`)), ms))]);
/**
 * On a Mac a window that is given its file (`setRepresentedFilename`) and the list of recent
 * documents both ask the system's icon service for the file's icon, and wait for the answer on
 * the main thread. On GitHub's Intel machine with macOS 26 that service never answered (December
 * 2026), and an app stood still as soon as it opened a file. So the same question is put here by
 * a program of the system itself, outside the suite: it tells a fault of the machine from a fault
 * of the apps.
 */
function macIconService(when) {
  if (process.platform !== 'darwin') return;
  const ask = "ObjC.import('AppKit'); var i = $.NSWorkspace.sharedWorkspace.iconForFile('/etc/hosts'); String(i.TIFFRepresentation.length)";
  const t0 = Date.now();
  const r = spawnSync('osascript', ['-l', 'JavaScript', '-e', ask], { timeout: 40000, encoding: 'utf8' });
  const took = `${((Date.now() - t0) / 1000).toFixed(1)} s`;
  const answer = String(r.stdout || '').trim();
  if (r.status === 0 && Number(answer) > 0) console.log(`This Mac's icon service, asked outside the suite ${when}: answered after ${took} (an icon of ${answer} bytes).`);
  else if (r.error && r.error.code === 'ETIMEDOUT') console.log(`This Mac's icon service, asked outside the suite ${when}: NO ANSWER within 40 s. Any program that shows a file's icon in its title bar stands still on this machine.`);
  else console.log(`This Mac's icon service, asked outside the suite ${when}: the question itself failed after ${took} (${String(r.stderr || (r.error && r.error.message) || `exit ${r.status}`).trim().split('\n')[0].slice(0, 300)}).`);
  const running = spawnSync('pgrep', ['-fl', 'iconservices'], { timeout: 10000, encoding: 'utf8' });
  console.log(`  its programs running: ${String(running.stdout || '').trim().split('\n').filter(Boolean).map((l) => l.replace(/^\d+\s+/, '').split(' ')[0]).join(', ') || 'none'}`);
}

const tryTo = async (what, fn, ms = 8000) => { try { return await withLimit(fn(), ms, what); } catch (err) { return `(${String(err && err.message || err).split('\n')[0]})`; } };
function picture(name, base64) {
  console.log(`PICTURE-BEGIN ${name}`);
  for (let i = 0; i < base64.length; i += 4000) console.log(base64.slice(i, i + 4000));
  console.log(`PICTURE-END ${name}`);
}

/**
 * On a Mac, where a program that does not answer is standing: the system's own `sample` looks at
 * it for two seconds and prints what each thread is doing. The main thread comes first.
 */
function whereItStands(pid, dir) {
  if (process.platform !== 'darwin' || !pid) return;
  const file = path.join(dir, 'sample.txt');
  spawnSync('sample', [String(pid), '2', '-mayDie', '-file', file], { timeout: 60000, stdio: 'ignore' });
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* no sample */ }
  if (!text) { console.log('  no sample of the program could be taken'); return; }
  const lines = text.split('\n');
  const from = Math.max(0, lines.findIndex((l) => l.startsWith('Call graph:')));
  console.log(`  what the program is doing (sample, the main thread first):\n${lines.slice(from, from + 110).map((l) => `    ${l.slice(0, 220)}`).join('\n')}`);
}

macIconService('before any app was started');
let n = 0, failed = 0;
for (const c of cases) {
  const label = `${c.id}, named by ${c.how === 'flag' ? 'the flag' : 'the environment'}, ${c.withFile ? 'with a file to open' : 'with no file'}`;
  const dir = path.join(tmp, `run${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const env = { ...process.env, INSYS_SUITE_TRACE: path.join(dir, 'trace.jsonl') };
  delete env.INSYS_SUITE_APP;
  for (const name of ['TRACKER', 'WRITER', 'PROJECTS', 'VIDEO', 'SLIDES']) env[`INSYS_${name}_DATA`] = path.join(dir, name.toLowerCase());
  if (c.how === 'env') env.INSYS_SUITE_APP = c.id;
  const file = c.withFile ? FILES[c.id](dir) : '';
  const launchArgs = [...(c.how === 'flag' ? [`--insys-app=${c.id}`] : []), '--no-sandbox', `--user-data-dir=${path.join(dir, 'profile')}`, ...(file ? [file] : [])];

  const said = [];       // what pages wrote and where they failed
  let errOut = '';       // what the program wrote
  const t0 = Date.now();
  const since = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
  let app, page, ok = false, why = '';
  try {
    app = await electron.launch({ executablePath: exe, args: launchArgs, env, timeout: 60000 });
    app.process().stderr.on('data', (d) => { errOut += d; });
    app.process().stdout.on('data', (d) => { errOut += d; });
    const hook = (p) => {
      p.on('console', (m) => { if (said.length < 60) said.push(`[${since()}] page ${m.type()}: ${m.text().slice(0, 300)}`); });
      p.on('pageerror', (e) => said.push(`[${since()}] page error: ${String(e && e.stack || e).slice(0, 600)}`));
      p.on('crash', () => said.push(`[${since()}] the page's process ended`));
      p.on('close', () => said.push(`[${since()}] a window closed`));
    };
    app.on('window', hook);
    // what the program is told while it starts, noted inside it as early as this can be asked
    await tryTo('noting events', () => app.evaluate(({ app: a }) => {
      const notes = globalThis.insysProbeNotes = [];
      const t = Date.now();
      const note = (what) => notes.push(`[${((Date.now() - t) / 1000).toFixed(1)} s] ${what}`);
      note(`listening (the program was ${a.isReady() ? 'already' : 'not yet'} ready)`);
      a.on('open-file', (_e, f) => note(`the system handed over a file: ${f}`));
      a.on('browser-window-created', () => note('a window was made'));
      a.on('child-process-gone', (_e, d) => note(`a helper process ended: ${d.type}, ${d.reason}, code ${d.exitCode}`));
      a.on('render-process-gone', (_e, _w, d) => note(`a page's process ended: ${d.reason}, code ${d.exitCode}`));
      a.on('second-instance', () => note('a second copy was started'));
    }));
    page = await app.firstWindow({ timeout: 45000 });
    hook(page);
    const windowAt = since();
    await page.waitForSelector(READY[c.id] || 'body[data-ready="1"]', { timeout: READY_MS });
    const readyAt = since();
    // ready is not the end of it: a file is opened after the page is ready in some apps, and a
    // program that stops answering while it opens one has not started
    await new Promise((r) => setTimeout(r, 3000));
    const count = await withLimit(app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 10000, 'the program, three seconds after its window was ready');
    const title = file ? await withLimit(app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()).join(' | ')), 10000, 'asking for the window titles') : '';
    ok = true;
    console.log(`ok      ${label}: first window after ${windowAt}, ready after ${readyAt}, still answering three seconds later, ${count} window${count === 1 ? '' : 's'}${title ? ` ("${title}")` : ''}`);
  } catch (err) { why = String(err && err.message || err).split('\n')[0]; }

  if (!ok) {
    failed++;
    console.log(`\nNOT OK  ${label}: ${why} (after ${since()})`);
    console.log(`  started as: ${path.basename(exe)} ${launchArgs.join(' ')}${c.how === 'env' ? `   with INSYS_SUITE_APP=${c.id}` : ''}`);
    if (app) {
      const inside = await tryTo('asking the program', () => app.evaluate(({ app: a, BrowserWindow }) => ({
        ready: a.isReady(), name: a.getName(), argv: process.argv, notes: globalThis.insysProbeNotes || [],
        windows: BrowserWindow.getAllWindows().map((w) => ({ id: w.id, title: w.getTitle(), url: w.webContents.getURL(), loading: w.webContents.isLoading(), waiting: w.webContents.isWaitingForResponse(), crashed: w.webContents.isCrashed(), visible: w.isVisible(), bounds: w.getBounds() })),
      })));
      console.log(`  the program says: ${JSON.stringify(inside, null, 1).replace(/\n\s*/g, ' ')}`);
      const pages = app.windows();
      console.log(`  windows seen from outside: ${pages.length}`);
      for (const [i, p] of pages.entries()) {
        const state = await tryTo('asking the page', () => p.evaluate(() => ({
          url: location.href, state: document.readyState, html: { ...document.documentElement.dataset }, body: document.body ? { ...document.body.dataset } : null,
          scripts: document.scripts.length, text: document.body ? document.body.innerText.replace(/\s+/g, ' ').slice(0, 400) : '',
        })), 6000);
        console.log(`  window ${i + 1}: ${JSON.stringify(state)}`);
      }
      const shot = await tryTo('taking a picture of the window', () => app.evaluate(async ({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0];
        if (!w) return '';
        const img = await w.webContents.capturePage();
        const size = img.getSize();
        return (size.width > 900 ? img.resize({ width: 900 }) : img).toJPEG(60).toString('base64');
      }), 12000);
      if (shot && !shot.startsWith('(')) picture(`probe-${n}-${c.id}-window.jpg`, shot); else console.log(`  no picture of the window ${shot}`);
    }
    if (app) whereItStands(app.process().pid, dir);
    if (process.platform === 'darwin') {
      // the whole screen: a question from the system would be in front of the window
      const png = path.join(dir, 'screen.png'), jpg = path.join(dir, 'screen.jpg');
      spawnSync('screencapture', ['-x', png], { timeout: 20000 });
      if (fs.existsSync(png)) spawnSync('sips', ['-Z', '1400', '-s', 'format', 'jpeg', '-s', 'formatOptions', '60', png, '--out', jpg], { timeout: 20000, stdio: 'ignore' });
      if (fs.existsSync(jpg)) picture(`probe-${n}-${c.id}-screen.jpg`, fs.readFileSync(jpg).toString('base64'));
    }
    console.log(`  the pages wrote:${said.length ? `\n    ${said.join('\n    ')}` : ' nothing'}`);
    console.log(`  the program wrote:${errOut.trim() ? `\n    ${errOut.trim().split('\n').slice(-40).join('\n    ').slice(0, 6000)}` : ' nothing'}`);
    let trace = '';
    try { trace = fs.readFileSync(env.INSYS_SUITE_TRACE, 'utf8').trim(); } catch { /* none written */ }
    console.log(`  the suite noted:${trace ? `\n    ${trace.split('\n').join('\n    ')}` : ' nothing'}\n`);
  }
  if (app) {
    const proc = app.process();
    await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
    try { process.kill(proc.pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
if (failed) macIconService('after the starts');
console.log(failed ? `\n${failed} of ${cases.length} ways of starting an app did not end with a window that is ready.` : `\nEvery way of starting an app ends with a window that is ready (${cases.length} starts).`);
process.exit(failed ? 1 : 0);
