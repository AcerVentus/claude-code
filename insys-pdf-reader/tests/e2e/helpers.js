// End-to-end test helpers: serve the built app, drive it with Playwright and
// hand saved files to the independent verifiers from the unit-test helpers.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { TMP } from '../unit/helpers.js';

export * from '../unit/helpers.js';

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png' };

/** Write bytes to a file that keeps exactly this name (in its own folder). */
export function namedFile(name, bytes) {
  const dir = fs.mkdtempSync(path.join(TMP, 'f-'));
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return p;
}

export function playwright() {
  const require = createRequire(import.meta.url);
  try { return require('playwright'); } catch { return null; }
}

/** Headless Chromium with a UTF-8 locale, so downloads keep non-ASCII file names. */
export function launchBrowser(pw) {
  return pw.chromium.launch({ env: { ...process.env, LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' } });
}

export async function startServer() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('Build the app first: npm run build');
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = path.normalize(path.join(DIST, url === '/' ? 'index.html' : url));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  return { url: `http://127.0.0.1:${server.address().port}/?e2e`, close: () => new Promise((r) => { server.close(r); }) };
}

/** A fresh app instance. Returns helpers bound to the page. */
export async function launch(browser, url, { viewport = { width: 1400, height: 900 } } = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.stack || e.message}`));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url()}`); });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });
  // Force the plain file-input and download paths, which Playwright can drive.
  await page.addInitScript(() => { delete window.showOpenFilePicker; delete window.showSaveFilePicker; });
  await page.goto(url);
  await page.waitForSelector('html[data-ready="1"]');

  const app = {
    page, context, errors,
    run: (id) => page.evaluate((cmd) => window.__insys.app.run(cmd), id),
    state: (fn, arg) => page.evaluate(fn, arg),
    /** Wait until no operation is running and the viewer shows the current bytes. */
    async idle() {
      await page.waitForFunction(() => window.__insys.app.busy === 0 && !document.querySelector('.ix-busy'));
      await page.evaluate(() => window.__insys.app.ready);
      await page.waitForFunction(() => window.__insys.app.busy === 0);
    },
    async openFile(file, { password = null } = {}) {
      const p = typeof file === 'string' ? file : namedFile(file.name || 'doc.pdf', file.bytes || file);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), app.run('file.open')]);
      await chooser.setFiles(p);
      if (password !== null) {
        await page.waitForSelector('.ix-dialog input[type=password]');
        await page.fill('.ix-dialog input[type=password]', password);
        await page.click('.ix-dialog [data-primary]');
      }
      await page.waitForFunction(() => !!window.__insys.store.doc);
      await app.idle();
      await page.waitForSelector('.ix-page.ix-rendered');
      return p;
    },
    /** Answer the next file chooser with `files`. */
    async choose(files, trigger) {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger()]);
      await chooser.setFiles(files);
    },
    /** Run `trigger` and return the bytes of the file the app then offers for download. */
    async download(trigger) {
      const [dl] = await Promise.all([page.waitForEvent('download'), trigger()]);
      const p = path.join(TMP, `dl-${Date.now()}-${Math.random().toString(36).slice(2)}-${dl.suggestedFilename()}`);
      await dl.saveAs(p);
      return { name: dl.suggestedFilename(), bytes: new Uint8Array(fs.readFileSync(p)), path: p };
    },
    /** Save As through the download path; resolves once the app has finished its own bookkeeping. */
    saveAs: async () => { const r = await app.download(() => app.run('file.saveAs')); await app.idle(); return r; },
    /** Client rectangle of a page element (index is zero-based). */
    pageBox: (index = 0) => page.locator(`.ix-page[data-page="${index}"]`).boundingBox(),
    /** Convert a point in PDF user space of a page to client coordinates. */
    toClient: (index, x, y) => page.evaluate(([i, px, py]) => {
      const view = window.__insys.app.viewer.views[i];
      const [vx, vy] = view.toView(px, py);
      const r = view.el.getBoundingClientRect();
      return [r.left + (vx * r.width) / view.width1, r.top + (vy * r.height) / view.height1];
    }, [index, x, y]),
    async drag(from, to, { steps = 8, modifiers = [] } = {}) {
      for (const m of modifiers) await page.keyboard.down(m);
      await page.mouse.move(from[0], from[1]);
      await page.mouse.down();
      await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps });
      await page.mouse.move(to[0], to[1], { steps });
      await page.mouse.up();
      for (const m of modifiers) await page.keyboard.up(m);
    },
    /** Drag between two points given in PDF user space of one page. */
    async dragPdf(index, a, b, opts) {
      await app.drag(await app.toClient(index, a[0], a[1]), await app.toClient(index, b[0], b[1]), opts);
    },
    objects: (index = null) => page.evaluate((i) => (i === null ? window.__insys.store.doc.pages : window.__insys.store.doc.pages[i]), index),
    dialog: () => page.locator('.ix-dialog').last(),
    async clickDialog(label) { await page.locator('.ix-dialog').last().locator('.ix-dialog-foot').getByRole('button', { name: label, exact: true }).click(); },
    async close() { await context.close(); },
  };
  return app;
}

/** Fail on anything the app logged as an error or warning. */
export function assertClean(app, allow = []) {
  const bad = app.errors.filter((e) => !allow.some((re) => re.test(e)));
  if (bad.length) throw new Error(`The app reported problems:\n${bad.join('\n')}`);
}
