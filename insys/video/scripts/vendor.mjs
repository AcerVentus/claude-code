// Copies the browser builds of the libraries the app uses from node_modules
// into app/vendor, so the app itself needs no bundler and no network.
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const out = join(root, 'app', 'vendor');

if (!existsSync(join(nm, 'fflate')) || !existsSync(join(nm, 'mediabunny'))) {
  console.log('vendor: node_modules not installed yet, skipping');
  process.exit(0);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(nm, 'fflate', 'esm', 'browser.js'), join(out, 'fflate.js'));
cpSync(join(nm, 'fflate', 'LICENSE'), join(out, 'fflate.LICENSE'));
// Mediabunny reads and writes the film files (MP4, MOV, WebM, MKV, WAV and so on). It is used as it
// comes, unchanged, under the Mozilla Public License 2.0, whose text is copied beside it.
cpSync(join(nm, 'mediabunny', 'dist', 'bundles', 'mediabunny.min.mjs'), join(out, 'mediabunny.js'));
cpSync(join(nm, 'mediabunny', 'LICENSE'), join(out, 'mediabunny.LICENSE'));
// The shared InSys suite look (stylesheet and this app's icon) lives in ../design.
const design = join(root, '..', 'design');
if (!existsSync(join(design, 'suite.css'))) throw new Error('insys/design is missing: the suite stylesheet is needed to build this app');
mkdirSync(join(out, 'suite'), { recursive: true });
cpSync(join(design, 'suite.css'), join(out, 'suite', 'suite.css'));
cpSync(join(design, 'icons', 'video', 'icon.svg'), join(out, 'suite', 'icon.svg'));
cpSync(join(design, 'icons', 'video', 'icon-small.svg'), join(out, 'suite', 'icon-small.svg'));
cpSync(join(design, 'js', 'overflow.js'), join(out, 'suite', 'overflow.js'));
// Kept off the internet, with spelling word lists inside the app: the suite's script for the main
// process, and the word lists themselves (see insys/design/dictionaries/README.md).
cpSync(join(design, 'js', 'offline.cjs'), join(out, 'suite', 'offline.cjs'));
mkdirSync(join(out, 'dictionaries'), { recursive: true });
for (const f of ['en-US-10-2.bdic', 'en-GB-10-2.bdic', 'LICENSE']) cpSync(join(design, 'dictionaries', f), join(out, 'dictionaries', f));
console.log('vendor: copied libraries and the suite look to app/vendor');
