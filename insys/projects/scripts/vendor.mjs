// Copies what the app shares with the rest of the InSys suite into app/vendor, so that the app
// itself needs no bundler and no network. The app uses no outside libraries.
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'app', 'vendor');
// The shared InSys suite look (stylesheet and this app's icon) lives in ../design.
const design = join(root, '..', 'design');
if (!existsSync(join(design, 'suite.css'))) throw new Error('insys/design is missing: the suite stylesheet is needed to build this app');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'suite'), { recursive: true });
cpSync(join(design, 'suite.css'), join(out, 'suite', 'suite.css'));
cpSync(join(design, 'icons', 'projects', 'icon.svg'), join(out, 'suite', 'icon.svg'));
cpSync(join(design, 'icons', 'projects', 'icon-small.svg'), join(out, 'suite', 'icon-small.svg'));
// The suite's shared scripts: a row of tools that stays one row, and ranges such as "2-5, 8".
cpSync(join(design, 'js', 'overflow.js'), join(out, 'suite', 'overflow.js'));
cpSync(join(design, 'js', 'ranges.js'), join(out, 'suite', 'ranges.js'));
console.log('vendor: copied the suite look to app/vendor');
