// Runs every app's own desktop tests against the suite's program, the way each app's workflow runs
// them against that app's own installer: the same tests, told to start the suite as that app.
//
//   node scripts/test-apps.mjs --exe "dist/mac/InSys Suite.app/Contents/MacOS/InSys Suite"
//   node scripts/test-apps.mjs --exe dist/win-unpacked/"InSys Suite.exe" --only sheets,writer
//
// Needs what those tests need: `npm ci` in each app, Playwright (here in the suite's folder too,
// for scripts/probe-start.mjs, which runs first), and the Python packages in the
// tests/requirements.txt of the PDF Editor, Sheets, Photo and Slides. On Linux run it under xvfb-run.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_IDS } from './assemble.mjs';

const insys = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The test files each app's workflow runs against its packed app, and what else it sets. */
const PACKED_TESTS = {
  'pdf-editor': { files: ['tests/desktop.test.mjs'] },
  sheets: { files: ['tests/desktop.test.mjs'] },
  photo: { files: ['tests/desktop.test.mjs'] },
  tracker: { files: ['tests/desktop.test.mjs'] },
  writer: { files: ['tests/desktop.test.mjs'] },
  projects: { files: ['tests/desktop.test.mjs'], env: { INSYS_TEST_READER: '1' } },
  video: { files: ['tests/desktop.test.mjs', 'tests/app-engine.test.mjs'] },
  slides: { files: ['tests/desktop.test.mjs'] },
};

const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
const exe = value('--exe') ? path.resolve(value('--exe')) : '';
if (!exe || !fs.existsSync(exe)) { console.error(`--exe must name the suite's program (got "${value('--exe')}")`); process.exit(2); }
const only = value('--only') ? value('--only').split(',') : APP_IDS;
for (const id of only) if (!PACKED_TESTS[id]) { console.error(`"${id}" is not an app of the suite`); process.exit(2); }
for (const id of APP_IDS) if (!PACKED_TESTS[id]) { console.error(`scripts/test-apps.mjs has no tests listed for ${id}`); process.exit(2); }

// First, once: does an app of the suite start at all on this computer, each way it is started?
// Where it does not, every test below would wait for its window in turn (minutes for each app);
// the probe says what it found and the run ends there.
const probe = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'probe-start.mjs'), '--exe', exe, '--only', only.join(',')], { stdio: 'inherit' });
if (probe.status !== 0) { console.error('\nThe apps\' own tests were not run: see above for the start that did not end with a ready window.'); process.exit(1); }

const failed = [];
for (const id of only) {
  const t = PACKED_TESTS[id];
  console.log(`\n===== ${id}: ${t.files.join(' ')} against ${path.basename(exe)} =====`);
  const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=300000', ...t.files], {
    cwd: path.join(insys, id),
    env: { ...process.env, ...(t.env || {}), INSYS_APP_EXE: exe, INSYS_SUITE_APP: id },
    stdio: 'inherit',
  });
  if (run.status !== 0) failed.push(id);
}
console.log(failed.length ? `\nFailed in the suite: ${failed.join(', ')}` : `\nEvery app's desktop tests pass in the suite (${only.join(', ')}).`);
process.exit(failed.length ? 1 : 0);
