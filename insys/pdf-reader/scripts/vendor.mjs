// Copies the browser builds of the libraries the app uses from node_modules
// into app/vendor, so the app itself needs no bundler and no network.
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const out = join(root, 'app', 'vendor');

if (!existsSync(join(nm, 'pdfjs-dist'))) {
  console.log('vendor: node_modules not installed yet, skipping');
  process.exit(0);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'pdfjs'), { recursive: true });

const copy = (from, to) => cpSync(join(nm, from), join(out, to), { recursive: true });
copy('pdfjs-dist/build/pdf.min.mjs', 'pdfjs/pdf.min.mjs');
copy('pdfjs-dist/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.min.mjs');
copy('pdfjs-dist/web/pdf_viewer.mjs', 'pdfjs/pdf_viewer.mjs');
copy('pdfjs-dist/web/pdf_viewer.css', 'pdfjs/pdf_viewer.css');
copy('pdfjs-dist/web/images', 'pdfjs/images');
copy('pdfjs-dist/cmaps', 'pdfjs/cmaps');
copy('pdfjs-dist/standard_fonts', 'pdfjs/standard_fonts');
copy('pdfjs-dist/wasm', 'pdfjs/wasm');
copy('pdfjs-dist/iccs', 'pdfjs/iccs');
copy('pdfjs-dist/LICENSE', 'pdfjs/LICENSE');
copy('@cantoo/pdf-lib/dist/pdf-lib.esm.min.js', 'pdf-lib.esm.min.js');
copy('@cantoo/pdf-lib/LICENSE.md', 'pdf-lib.LICENSE.md');
copy('node-forge/dist/forge.min.js', 'forge.min.js');
copy('node-forge/LICENSE', 'forge.LICENSE');
console.log('vendor: copied libraries to app/vendor');
