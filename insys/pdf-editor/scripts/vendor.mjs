// Copies the browser builds of the libraries the app uses from node_modules
// into app/vendor, so the app itself needs no bundler and no network.
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INCLUDED_FONTS, STYLES } from './fonts.mjs';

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
copy('@cantoo/fontkit/dist/fontkit.umd.min.js', 'fontkit.umd.min.js');
copy('@cantoo/fontkit/LICENSE', 'fontkit.LICENSE');

// Fonts for the Text tool: one file per style, plus a list the app reads and each font's licence.
mkdirSync(join(out, 'fonts', 'licenses'), { recursive: true });
const fontList = [];
for (const [id, pkg, name, kind, like] of INCLUDED_FONTS) {
  const dir = join(nm, '@expo-google-fonts', pkg);
  const files = {};
  for (const [style, folder] of Object.entries(STYLES)) {
    if (!existsSync(join(dir, folder))) continue;
    const ttf = readdirSync(join(dir, folder)).find((f) => /\.ttf$/i.test(f));
    if (!ttf) continue;
    files[style] = `${id}-${style}.ttf`;
    cpSync(join(dir, folder, ttf), join(out, 'fonts', files[style]));
  }
  if (!files.r) throw new Error(`font ${name} has no regular style in ${dir}`);
  cpSync(join(dir, 'LICENSE_FONT'), join(out, 'fonts', 'licenses', `${id}.txt`));
  fontList.push({ id, name, kind, like: like || null, files });
}
writeFileSync(join(out, 'fonts', 'fonts.json'), JSON.stringify(fontList));

// The shared InSys suite look (stylesheet and this app's icon) lives in ../design.
const design = join(root, '..', 'design');
if (!existsSync(join(design, 'suite.css'))) throw new Error('insys/design is missing: the suite stylesheet is needed to build this app');
mkdirSync(join(out, 'suite'), { recursive: true });
cpSync(join(design, 'suite.css'), join(out, 'suite', 'suite.css'));
cpSync(join(design, 'icons', 'pdf-editor', 'icon.svg'), join(out, 'suite', 'icon.svg'));
cpSync(join(design, 'icons', 'pdf-editor', 'icon-small.svg'), join(out, 'suite', 'icon-small.svg'));
// for the main process: a link in a PDF leaves the app only after the person said yes
cpSync(join(design, 'js', 'links.cjs'), join(out, 'suite', 'links.cjs'));
console.log(`vendor: copied libraries, ${fontList.length} font families and the suite look to app/vendor`);
