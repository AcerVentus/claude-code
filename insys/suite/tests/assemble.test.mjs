// The SHA-256 the suite carries for each app is the one the installed suite checks before it
// starts that app, so it has to be the SHA-256 of the whole packed file. The packing library says
// it is done before its last bytes are on the disk; on a slow disk the file measured straight
// after was short, and the suite called the complete app damaged. This slows the disk down the
// same way and holds the packing step to the whole file.
//
//   node --test tests/assemble.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { packFolder } from '../scripts/assemble.mjs';

const require = createRequire(import.meta.url);
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** While `work` runs, every write to a file waits `ms` first, as on a slow disk. */
async function onASlowDisk(ms, work) {
  const proto = fs.WriteStream.prototype;
  const { _write, _writev } = proto;
  proto._write = function slowWrite(chunk, enc, cb) { setTimeout(() => _write.call(this, chunk, enc, cb), ms); };
  if (_writev) proto._writev = function slowWritev(chunks, cb) { setTimeout(() => _writev.call(this, chunks, cb), ms); };
  try { return await work(); } finally { proto._write = _write; if (_writev) proto._writev = _writev; }
}
function folderOfFiles(dir) {
  fs.mkdirSync(path.join(dir, 'app', 'js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.js'), '// main\n'.repeat(400));
  fs.writeFileSync(path.join(dir, 'app', 'index.html'), '<!doctype html>\n'.repeat(300));
  for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(dir, 'app', 'js', `part${i}.js`), Buffer.alloc(70000 + i * 9000, 97 + i));
  return dir;
}

test('the library alone, on a slow disk, says it is done while the file is still short (why packFolder waits)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-pack-'));
  try {
    const folder = folderOfFiles(path.join(tmp, 'in'));
    const file = path.join(tmp, 'alone.asar');
    const sizeAtOnce = await onASlowDisk(40, async () => {
      await require('@electron/asar').createPackage(folder, file);
      const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
      await sleep(1500); // let it finish before the disk is given back
      return size;
    });
    const whole = fs.statSync(file).size;
    // If a later version of the library waits for its file, this is where it shows: packFolder's
    // wait then costs nothing and may stay.
    if (sizeAtOnce === whole) { console.log('# the library waited for its file this time'); return; }
    assert.ok(sizeAtOnce < whole, `${sizeAtOnce} bytes at once, ${whole} when whole`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('an app is measured only once its whole packed file is on the disk, however slow the disk', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-pack-'));
  try {
    const folder = folderOfFiles(path.join(tmp, 'in'));
    const file = path.join(tmp, 'out.asar');
    const measured = await onASlowDisk(40, () => packFolder(folder, file));
    await sleep(1500); // anything still on its way to the disk has arrived by now
    assert.equal(fs.statSync(file).size, measured.bytes, 'the size written down is the size of the finished file');
    assert.equal(sha256(file), measured.sha256, 'the SHA-256 written down is that of the finished file');
    // and the file is a whole archive: every file of the folder can be read back from it
    const asar = require('@electron/asar');
    const listed = asar.listPackage(file).map((f) => f.split(path.sep).join('/'));
    for (const name of ['/main.js', '/app/index.html', '/app/js/part5.js']) assert.ok(listed.includes(name), `${name} is in the archive`);
    // (the library wants a name inside an archive spelled the way this system spells paths)
    assert.deepEqual(asar.extractFile(file, path.join('app', 'js', 'part5.js')), fs.readFileSync(path.join(folder, 'app', 'js', 'part5.js')));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('packing the same folder twice gives the same file', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insys-pack-'));
  try {
    const folder = folderOfFiles(path.join(tmp, 'in'));
    const a = await packFolder(folder, path.join(tmp, 'a.asar'));
    const b = await packFolder(folder, path.join(tmp, 'b.asar'));
    assert.deepEqual(a, b);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
