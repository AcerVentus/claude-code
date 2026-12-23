// Helpers for the tests of the engine: fixtures, the file-format validator, and a second reader.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '..');
const PY = process.platform === 'win32' ? 'python' : 'python3';
const py = (args, opts = {}) => spawnSync(PY, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });

/** Whether Python with the tools of tests/requirements.txt is here. Without it the tests that need it are skipped. */
export const python = (() => {
  const r = py(['-c', 'import pptx, lxml; print("ok")']);
  return r.status === 0 && /ok/.test(r.stdout) ? true : false;
})();
export const needsPython = python ? false : 'needs Python with tests/requirements.txt (pip install -r tests/requirements.txt)';

/** The bytes of a fixture; the fixtures are made on first use. */
export function fixture(name) {
  const file = path.join(here, 'fixtures', name);
  if (!fs.existsSync(file)) {
    const r = py([path.join(here, 'make_fixtures.py')]);
    if (r.status !== 0) throw new Error(`make_fixtures.py failed: ${r.stderr || r.stdout}`);
  }
  return new Uint8Array(fs.readFileSync(file));
}
export const tmpDir = (prefix = 'insys-slides-') => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
/** Problems the file format's schemas find in these files (an empty list: none). */
export function validate(...files) {
  const r = py([path.join(here, 'validate.py'), ...files]);
  return r.status === 0 ? [] : (r.stdout + r.stderr).split('\n').filter(Boolean);
}
/** A file as python-pptx reads it. */
export function pyRead(file) {
  const r = py([path.join(here, 'read_pptx.py'), file]);
  if (r.status !== 0) throw new Error(`python-pptx could not read ${path.basename(file)}: ${r.stderr.slice(-800)}`);
  return JSON.parse(r.stdout);
}
/** Write bytes to a new file in a folder and return its path. */
export function save(dir, name, bytes) { const file = path.join(dir, name); fs.writeFileSync(file, bytes); return file; }
/** A PDF as pypdf reads it: [{ w, h (points), text }] a page. */
export function pdfPages(file) {
  const code = 'import sys, json\nfrom pypdf import PdfReader\nr = PdfReader(sys.argv[1])\nprint(json.dumps([{"w": float(p.mediabox.width), "h": float(p.mediabox.height), "text": p.extract_text() or "", "images": len(p.images)} for p in r.pages]))';
  const r = py(['-c', code, file]);
  if (r.status !== 0) throw new Error(`pypdf could not read ${path.basename(file)}: ${r.stderr.slice(-800)}`);
  return JSON.parse(r.stdout);
}
