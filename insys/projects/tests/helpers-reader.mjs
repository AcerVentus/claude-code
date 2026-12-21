// The file reader (reader/README.md), run from the tests the way the app runs it, and the real
// Microsoft Project and Primavera files the tests open (tests/files/README.md).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const launch = require('../reader/launch.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));
const paths = launch.readerPaths(path.join(here, '..', 'reader', 'dist'));

export const sampleFile = (name) => path.join(here, 'files', name);

/**
 * False when the reader has been built (npm run reader), otherwise the reason its tests are skipped.
 * Where it is meant to be there (INSYS_TEST_STRICT or INSYS_TEST_READER, set by the workflow), a
 * missing reader fails the run instead.
 */
export function readerSkip() {
  const there = fs.existsSync(paths.java) && fs.existsSync(path.join(paths.lib, 'insys-reader.jar'));
  if (there) return false;
  const why = 'the file reader is not built (npm run reader)';
  if (process.env.INSYS_TEST_STRICT || process.env.INSYS_TEST_READER) throw new Error(`The tests were told the file reader is there, but ${why}`);
  return why;
}

/** Run the reader: file `src` written to `out` as mspdi, xer or pmxml. Returns its answer. */
export function convert(src, out, to, { baseline = null } = {}) {
  const r = spawnSync(paths.java, launch.javaArgs(paths.lib, ['--in', src, '--out', out, '--to', to, ...(baseline ? ['--baseline', baseline] : [])]), { env: launch.javaEnv(), encoding: 'utf8', maxBuffer: 1 << 28 });
  return launch.readAnswer(r.stdout) || { ok: false, code: 'failed', error: String(r.stderr || r.error || '').slice(0, 400) };
}
