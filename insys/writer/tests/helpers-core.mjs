// Helpers for the tests that run the document engine in Node, with no window.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'insys-writer-')));
export const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });

const py = process.platform === 'win32' ? 'python' : 'python3';
/** Run one of the Python helpers in this folder. Returns { ok, out }. */
export function python(script, ...args) {
  const r = spawnSync(py, [path.join(here, script), ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}
const probe = spawnSync(py, ['-c', 'import docx, lxml'], { encoding: 'utf8' });
/** A reason to skip the tests that need python-docx and lxml, or false when they are there. */
export const noPython = probe.status === 0 ? false : 'python-docx and lxml are not installed (pip install -r tests/requirements.txt)';
/** The folder with the Office Open XML schemas (wml.xsd), when the machine has one. */
export const schemas = process.env.INSYS_OOXML_SCHEMAS && fs.existsSync(path.join(process.env.INSYS_OOXML_SCHEMAS, 'wml.xsd')) ? process.env.INSYS_OOXML_SCHEMAS : null;

const office = ['soffice', 'libreoffice'].find((cmd) => spawnSync(cmd, ['--version'], { encoding: 'utf8' }).status === 0) || null;
export const noOffice = office ? false : 'LibreOffice is not installed';
/** Convert a file with LibreOffice. Returns the path of the result. */
export function convert(file, to = 'pdf') {
  const outDir = fs.mkdtempSync(path.join(tmp, 'lo-'));
  const profile = path.join(tmp, 'lo-profile');
  const r = spawnSync(office, [`-env:UserInstallation=file://${profile}`, '--headless', '--convert-to', to, '--outdir', outDir, file], { encoding: 'utf8', timeout: 180000 });
  const out = path.join(outDir, `${path.basename(file).replace(/\.[^.]+$/, '')}.${to.split(':')[0]}`);
  if (!fs.existsSync(out)) throw new Error(`LibreOffice did not write ${out}: ${r.stdout} ${r.stderr}`);
  return out;
}
const hasPdftotext = spawnSync('pdftotext', ['-v'], { encoding: 'utf8' }).status === 0;
export const noPdfText = hasPdftotext ? false : 'pdftotext (poppler) is not installed';
export function pdfText(file) {
  const r = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return r.stdout || '';
}
export function pdfPages(file) {
  const r = spawnSync('pdfinfo', [file], { encoding: 'utf8' });
  const m = /Pages:\s+(\d+)/.exec(r.stdout || '');
  return m ? Number(m[1]) : 0;
}
