// Puts the libraries the app uses into app/vendor, so the app itself needs no bundler
// and no network: fflate is copied as it is, ProseMirror (many small packages) is joined
// into one file, and the included fonts and the suite look are copied in.
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INCLUDED_FONTS, STYLES } from './fonts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const nm = join(root, 'node_modules');
const out = join(root, 'app', 'vendor');

if (!existsSync(join(nm, 'fflate')) || !existsSync(join(nm, 'esbuild'))) {
  console.log('vendor: node_modules not installed yet, skipping');
  process.exit(0);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(nm, 'fflate', 'esm', 'browser.js'), join(out, 'fflate.js'));
cpSync(join(nm, 'fflate', 'LICENSE'), join(out, 'fflate.LICENSE'));

const { build } = await import('esbuild');
await build({
  entryPoints: [join(here, 'prosemirror.entry.mjs')], outfile: join(out, 'prosemirror.js'),
  bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'none', logLevel: 'warning',
});
const pm = ['model', 'state', 'view', 'transform', 'commands', 'keymap', 'history', 'dropcursor', 'gapcursor', 'inputrules', 'tables'];
writeFileSync(join(out, 'prosemirror.LICENSE'), `ProseMirror (${pm.map((p) => `prosemirror-${p}`).join(', ')}) and the small libraries it uses (orderedmap, rope-sequence, w3c-keyname)\n\n${readFileSync(join(nm, 'prosemirror-model', 'LICENSE'), 'utf8')}`);
cpSync(join(nm, 'prosemirror-view', 'style', 'prosemirror.css'), join(out, 'prosemirror.css'));

// Fonts: one file per style, a list the app reads, and each font's licence.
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
cpSync(join(design, 'icons', 'writer', 'icon.svg'), join(out, 'suite', 'icon.svg'));
cpSync(join(design, 'icons', 'writer', 'icon-small.svg'), join(out, 'suite', 'icon-small.svg'));
// The suite's shared scripts: a row of tools that stays one row, and number ranges such as "2-5, 8".
for (const f of ['overflow.js', 'ranges.js']) cpSync(join(design, 'js', f), join(out, 'suite', f));
// Kept off the internet, with spelling word lists inside the app: the suite's script for the main
// process, and the word lists themselves (see insys/design/dictionaries/README.md).
cpSync(join(design, 'js', 'offline.cjs'), join(out, 'suite', 'offline.cjs'));
// and a link in a document leaves the app only after the person said yes
cpSync(join(design, 'js', 'links.cjs'), join(out, 'suite', 'links.cjs'));
mkdirSync(join(out, 'dictionaries'), { recursive: true });
for (const f of ['en-US-10-2.bdic', 'en-GB-10-2.bdic', 'LICENSE']) cpSync(join(design, 'dictionaries', f), join(out, 'dictionaries', f));
console.log(`vendor: wrote libraries, ${fontList.length} font families and the suite look to app/vendor`);
