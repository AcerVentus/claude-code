// Copies the browser builds of the libraries the app uses from node_modules
// into app/vendor, so the app itself needs no bundler and no network.
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const out = join(root, 'app', 'vendor');

if (!existsSync(join(nm, 'fflate'))) {
  console.log('vendor: node_modules not installed yet, skipping');
  process.exit(0);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(nm, 'fflate', 'esm', 'browser.js'), join(out, 'fflate.js'));
cpSync(join(nm, 'fflate', 'LICENSE'), join(out, 'fflate.LICENSE'));
// The shared InSys suite look (stylesheet and this app's icon) lives in ../design.
const design = join(root, '..', 'design');
if (!existsSync(join(design, 'suite.css'))) throw new Error('insys/design is missing: the suite stylesheet is needed to build this app');
mkdirSync(join(out, 'suite'), { recursive: true });
cpSync(join(design, 'suite.css'), join(out, 'suite', 'suite.css'));
cpSync(join(design, 'icons', 'sheets', 'icon.svg'), join(out, 'suite', 'icon.svg'));
cpSync(join(design, 'icons', 'sheets', 'icon-small.svg'), join(out, 'suite', 'icon-small.svg'));
// The suite's shared scripts: a tool row that stays one row, and number ranges such as "2-5, 8".
for (const f of ['overflow.js', 'ranges.js']) cpSync(join(design, 'js', f), join(out, 'suite', f));
// Kept off the internet, with spelling word lists inside the app: the suite's script for the main
// process, and the word lists themselves (see insys/design/dictionaries/README.md).
cpSync(join(design, 'js', 'offline.cjs'), join(out, 'suite', 'offline.cjs'));
// and a link in a cell leaves the app only after the person said yes
cpSync(join(design, 'js', 'links.cjs'), join(out, 'suite', 'links.cjs'));
mkdirSync(join(out, 'dictionaries'), { recursive: true });
for (const f of ['en-US-10-2.bdic', 'en-GB-10-2.bdic', 'LICENSE']) cpSync(join(design, 'dictionaries', f), join(out, 'dictionaries', f));
console.log('vendor: copied libraries and the suite look to app/vendor');
