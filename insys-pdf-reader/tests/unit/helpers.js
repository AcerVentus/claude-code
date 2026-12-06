// Test helpers: fixtures built with pdf-lib, verification with independent tools
// (poppler's pdftotext/pdfinfo/pdfsig and qpdf via pikepdf).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from '@cantoo/pdf-lib';

export const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-pdf-'));
// Optional extra Python module directory (pikepdf, reportlab, Pillow) for the verification tools.
const PYLIB = [process.env.INSYS_PYLIB, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);

export function tmpFile(name, bytes) {
  const p = path.join(TMP, `${Date.now()}-${Math.random().toString(36).slice(2)}-${name}`);
  if (bytes) fs.writeFileSync(p, bytes);
  return p;
}

export function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

export function pdftotext(bytes, extra = []) {
  return run('pdftotext', [...extra, '-layout', tmpFile('t.pdf', bytes), '-']);
}

export function pdfinfo(bytes, extra = []) {
  return run('pdfinfo', [...extra, tmpFile('i.pdf', bytes)]);
}

/** Run python with pikepdf/pypdf available; returns stdout. */
export function py(code, args = []) {
  return run('python3', ['-c', code, ...args], { env: { ...process.env, PYTHONPATH: PYLIB } });
}

/** qpdf structural check. Returns warnings (empty string when clean); throws on hard errors. */
export function qpdfCheck(bytes, password = '') {
  const f = tmpFile('q.pdf', bytes);
  return py(`
import sys, pikepdf
pdf = pikepdf.open(sys.argv[1], password=sys.argv[2])
problems = pdf.check_pdf_syntax() if hasattr(pdf, 'check_pdf_syntax') else pdf.check()
print("\\n".join(problems))
`, [f, password]).trim();
}

export async function makePdf({ pages = 3, title = 'Fixture', size = [612, 792], text = (i) => `Page ${i + 1} body text UNIQUE${i + 1}` } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.setTitle(title);
  doc.setAuthor('Fixture Author');
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage(size);
    p.drawText(text(i), { x: 72, y: size[1] - 100, size: 18, font, color: rgb(0, 0, 0) });
    p.drawText(`Second line on page ${i + 1}`, { x: 72, y: size[1] - 140, size: 12, font });
  }
  return doc.save({ useObjectStreams: false });
}

const TOOLS = new URL('../tools/', import.meta.url).pathname;

/** Rich 4-page fixture (bookmarks, links, form fields, tags, page labels). */
export function richPdf(prefix = '') {
  const f = tmpFile('rich.pdf');
  run('python3', [`${TOOLS}fixture_rich.py`, f, prefix], { env: { ...process.env, PYTHONPATH: PYLIB } });
  return new Uint8Array(fs.readFileSync(f));
}

/** Structural facts via qpdf/pikepdf. With `dump`, `raw` holds every decoded object for leak checks. */
export function facts(bytes, { password = '', dump = false } = {}) {
  const f = tmpFile('f.pdf', bytes);
  const blob = dump ? tmpFile('blob.bin') : null;
  const out = JSON.parse(run('python3', [`${TOOLS}pdf_facts.py`, f, password, ...(blob ? [blob] : [])], { env: { ...process.env, PYTHONPATH: PYLIB }, maxBuffer: 1 << 28 }));
  if (blob) out.raw = fs.readFileSync(blob).toString('latin1');
  return out;
}

/** PNG/JPEG test images via Pillow. kind: 'png' | 'jpeg' | 'png-alpha' */
export function testImage(kind, w = 200, h = 100, color = '(200, 30, 30)') {
  const f = tmpFile(`img.${kind === 'jpeg' ? 'jpg' : 'png'}`);
  py(`
import sys
from PIL import Image, ImageDraw
mode = 'RGBA' if sys.argv[2] == 'png-alpha' else 'RGB'
im = Image.new(mode, (${w}, ${h}), ${color} if mode == 'RGB' else (0, 0, 0, 0))
d = ImageDraw.Draw(im)
for i in range(0, ${w}, 10): d.line([(i, 0), (${w} - i, ${h})], fill=(0, 0, 255) if mode == 'RGB' else (0, 0, 255, 255), width=2)
im.save(sys.argv[1], 'JPEG' if sys.argv[2] == 'jpeg' else 'PNG', **({'quality': 95} if sys.argv[2] == 'jpeg' else {}))
`, [f, kind]);
  return new Uint8Array(fs.readFileSync(f));
}

/** Rasterize one page with poppler. Returns { width, height, px(x, y) -> [r, g, b] } (top-left origin). */
export function render(bytes, pageIndex = 0, dpi = 72, password = '') {
  const prefix = tmpFile('r');
  run('pdftoppm', ['-r', String(dpi), '-f', String(pageIndex + 1), '-l', String(pageIndex + 1), ...(password ? ['-upw', password] : []), tmpFile('r.pdf', bytes), prefix]);
  const file = fs.readdirSync(path.dirname(prefix)).filter((f) => f.startsWith(path.basename(prefix)) && f.endsWith('.ppm'))[0];
  const buf = fs.readFileSync(path.join(path.dirname(prefix), file));
  // P6\n<w> <h>\n255\n<data>
  let pos = 0; const tokens = [];
  while (tokens.length < 4) {
    while (buf[pos] === 0x0a || buf[pos] === 0x20) pos++;
    let end = pos; while (buf[end] !== 0x0a && buf[end] !== 0x20) end++;
    tokens.push(buf.toString('latin1', pos, end)); pos = end;
  }
  pos += 1;
  const width = +tokens[1]; const height = +tokens[2];
  return { width, height, px: (x, y) => { const o = pos + (Math.round(y) * width + Math.round(x)) * 3; return [buf[o], buf[o + 1], buf[o + 2]]; } };
}

export const near = (a, b, tol = 40) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
