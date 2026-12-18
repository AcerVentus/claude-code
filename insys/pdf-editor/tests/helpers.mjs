// Shared test helpers: run the app in headless Chromium and talk to it.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../scripts/serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

export const here = dirname(fileURLToPath(import.meta.url));
export const fixtures = join(here, 'fixtures');
export const outDir = join(here, 'out');
mkdirSync(outDir, { recursive: true });
if (!existsSync(join(fixtures, 'basic.pdf'))) execFileSync('python3', [join(here, 'make_fixtures.py')], { stdio: 'inherit' });

export const fixture = (name) => readFileSync(join(fixtures, name));
export const writeOut = (name, buf) => { const p = join(outDir, name); writeFileSync(p, buf); return p; };

let server, browser;
export async function launch() {
  server ||= await start(0);
  browser ||= await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  // lets the app list the fonts installed on this machine, as the desktop app can
  await context.grantPermissions(['local-fonts']).catch(() => {});
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => document.body.dataset.ready === '1');
  return { page, context, errors, close: () => context.close() };
}
export async function shutdown() {
  if (browser) await browser.close();
  if (server) server.close();
  browser = server = null;
}

/** Open a PDF from bytes, as if the user had picked it. */
export async function open(page, buf, name = 'test.pdf') {
  const ok = await page.evaluate(async ({ b64, name }) => {
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return window.insysApp.openFile({ name, path: null, data });
  }, { b64: Buffer.from(buf).toString('base64'), name });
  if (ok) await page.waitForSelector('.pdfViewer .page[data-loaded="true"] canvas', { timeout: 20000 });
  return ok;
}

const toB64 = `(u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }`;

/** The PDF exactly as Save would write it. */
export async function output(page, opts = undefined) {
  const b64 = await page.evaluate(`(async () => { const out = await window.insysApp.buildOutput(${opts ? JSON.stringify(opts) : ''}); return (${toB64})(out); })()`);
  return Buffer.from(b64, 'base64');
}
export async function baseBytes(page) {
  const b64 = await page.evaluate(`(async () => (${toB64})(window.insysApp.doc.bytes))()`);
  return Buffer.from(b64, 'base64');
}

const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
/** Run a Python snippet (pypdf / pypdfium2 are used as independent PDF readers). */
export function py(code, ...args) {
  return execFileSync(PYTHON, ['-I', '-c', code, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}
export const pdfText = (file, pageIndex = null) => py(`
import sys
from pypdf import PdfReader
r = PdfReader(sys.argv[1], password=(sys.argv[3] if len(sys.argv) > 3 else None))
pages = r.pages if sys.argv[2] == 'all' else [r.pages[int(sys.argv[2])]]
print("\\f".join(p.extract_text() for p in pages))
`, file, pageIndex == null ? 'all' : String(pageIndex));

export const pdfInfo = (file, password = '') => JSON.parse(py(`
import sys, json
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
enc = r.is_encrypted
if enc: r.decrypt(sys.argv[2])
out = {"pages": len(r.pages), "encrypted": enc, "sizes": [[float(p.mediabox.width), float(p.mediabox.height), int(p.get("/Rotate", 0) or 0)] for p in r.pages],
       "annots": [[str(a.get_object().get("/Subtype")) for a in (p.get("/Annots") or [])] for p in r.pages],
       "meta": {k: str(v) for k, v in (r.metadata or {}).items()}}
print(json.dumps(out))
`, file, password));

/**
 * The fonts a PDF's pages use, read with pypdf: [{ name, embedded }]. Fonts used by drawings placed
 * on a page (Form XObjects, which is how this app stores what the user adds) count as the page's.
 */
export const pdfFonts = (file, pageIndex = null) => JSON.parse(py(`
import sys, json
from pypdf import PdfReader
out = {}
seen = set()
def walk(res):
    if not res: return
    res = res.get_object()
    fonts = res.get("/Font")
    for f in (fonts.get_object().values() if fonts else []):
        f = f.get_object()
        name = str(f.get("/BaseFont", "?")).lstrip("/")
        d = f
        if "/DescendantFonts" in f: d = f["/DescendantFonts"].get_object()[0].get_object()
        desc = d.get("/FontDescriptor")
        desc = desc.get_object() if desc else {}
        out[name] = any(k in desc for k in ("/FontFile", "/FontFile2", "/FontFile3"))
    xo = res.get("/XObject")
    for x in (xo.get_object().values() if xo else []):
        key = getattr(x, "idnum", id(x))
        if key in seen: continue
        seen.add(key)
        x = x.get_object()
        if x.get("/Subtype") == "/Form": walk(x.get("/Resources"))
pages = PdfReader(sys.argv[1]).pages
for p in (pages if sys.argv[2] == 'all' else [pages[int(sys.argv[2])]]):
    walk(p.get("/Resources"))
print(json.dumps([{"name": k, "embedded": v} for k, v in out.items()]))
`, file, pageIndex == null ? 'all' : String(pageIndex)));

/** Render a page with pdfium (not pdf.js) and return the average colour of a box given in view points. */
export const pixelAt = (file, pageIndex, x, y, w = 4, h = 4) => JSON.parse(py(`
import sys, json
import pypdfium2 as pdfium
pdf = pdfium.PdfDocument(sys.argv[1])
img = pdf[int(sys.argv[2])].render(scale=2).to_pil().convert("RGB")
x, y, w, h = [float(v) * 2 for v in sys.argv[3:7]]
box = img.crop((int(x), int(y), int(x + w) + 1, int(y + h) + 1))
px = list(box.getdata())
print(json.dumps([round(sum(p[i] for p in px) / len(px)) for i in range(3)]))
`, file, String(pageIndex), String(x), String(y), String(w), String(h)));

/** Client coordinates of a point given in view points on a page (1-based). */
export async function pagePoint(page, pageNumber, x, y) {
  return page.evaluate(({ pageNumber, x, y }) => {
    const view = window.insysApp.viewer.getPageView(pageNumber - 1);
    const box = window.insysApp.viewer.container;
    const s = view.viewport.scale;
    // bring the point into the middle of the visible area if it is not already comfortably inside
    // (the foot of the page area is where the options for the tool in use float, so stay clear of it)
    let r = view.div.getBoundingClientRect();
    const c = box.getBoundingClientRect();
    const py = r.top + y * s;
    if (py < c.top + 40 || py > c.bottom - 100) { box.scrollTop += py - (c.top + c.height / 2); r = view.div.getBoundingClientRect(); }
    return { x: r.left + x * s, y: r.top + y * s };
  }, { pageNumber, x, y });
}
export async function drag(page, pageNumber, x1, y1, x2, y2, steps = 8) {
  // Both ends must be on screen at the same scroll position, so scroll once for the pair.
  const [a, b] = await page.evaluate(({ pageNumber, x1, y1, x2, y2 }) => {
    const view = window.insysApp.viewer.getPageView(pageNumber - 1);
    const box = window.insysApp.viewer.container;
    const s = view.viewport.scale;
    let r = view.div.getBoundingClientRect();
    const c = box.getBoundingClientRect();
    const top = r.top + Math.min(y1, y2) * s, bottom = r.top + Math.max(y1, y2) * s;
    if (top < c.top + 40 || bottom > c.bottom - 100) { box.scrollTop += (top + bottom) / 2 - (c.top + c.height / 2); r = view.div.getBoundingClientRect(); }
    return [{ x: r.left + x1 * s, y: r.top + y1 * s }, { x: r.left + x2 * s, y: r.top + y2 * s }];
  }, { pageNumber, x1, y1, x2, y2 });
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps });
  await page.mouse.up();
}
export async function clickAt(page, pageNumber, x, y, opts = {}) {
  const a = await pagePoint(page, pageNumber, x, y);
  await page.mouse.click(a.x, a.y, opts);
}
export const objs = (page, pageIndex = 0) => page.evaluate((i) => JSON.parse(JSON.stringify(window.insysApp.doc.objs[i])), pageIndex);
