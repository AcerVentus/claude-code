// The desktop shell's file writer, run directly: what happens to the file on
// disk (links, permissions, attributes) and when a save is cut short.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const FILES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'electron', 'files.cjs');
const { writeFileSafely, sidecarFor, keptCopyOf, restoreKeptCopy } = require(FILES);
const posix = process.platform !== 'win32';
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'insys-files-'));
const A = Buffer.from('%PDF-1.7 old content, quite a bit longer than the new one\n'.repeat(40));
const B = Buffer.from('%PDF-1.7 new content\n'.repeat(20));
const leftovers = (d) => fs.readdirSync(d).filter((f) => f.endsWith('.tmp'));

test('a new file is written; an existing one is overwritten in place and stays the same file', async () => {
  const d = dir();
  const f = path.join(d, 'doc.pdf');
  await writeFileSafely(f, A);
  assert.ok(fs.readFileSync(f).equals(A));
  if (posix) fs.chmodSync(f, 0o640);
  const before = fs.statSync(f);
  let xattr = false;
  if (process.platform === 'linux') {
    try { execFileSync('python3', ['-c', 'import os,sys; os.setxattr(sys.argv[1], "user.insys.tag", b"red")', f]); xattr = true; } catch { /* file system without extended attributes */ }
  }
  await writeFileSafely(f, B); // shorter than before
  const after = fs.statSync(f);
  assert.ok(fs.readFileSync(f).equals(B), 'new content, nothing left over from the longer old one');
  assert.equal(after.ino, before.ino, 'the same file, not a replacement');
  assert.equal(after.birthtimeMs, before.birthtimeMs, 'creation date kept');
  if (posix) assert.equal(after.mode & 0o777, 0o640, 'permissions kept');
  if (xattr) assert.equal(execFileSync('python3', ['-c', 'import os,sys; print(os.getxattr(sys.argv[1], "user.insys.tag").decode())', f], { encoding: 'utf8' }).trim(), 'red', 'tags and other attributes kept');
  assert.deepEqual(leftovers(d), []);
});

test('saving through a symbolic link or to a hard-linked file reaches the real document', { skip: !posix }, async () => {
  const d = dir();
  const real = path.join(d, 'real.pdf'); const link = path.join(d, 'link.pdf'); const twin = path.join(d, 'twin.pdf');
  fs.writeFileSync(real, A);
  fs.symlinkSync(real, link);
  fs.linkSync(real, twin);
  await writeFileSafely(link, B);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true, 'the link is still a link');
  assert.ok(fs.readFileSync(real).equals(B), 'the document it points to has the new content');
  assert.ok(fs.readFileSync(twin).equals(B), 'so does its other name');
  assert.equal(fs.statSync(real).nlink, 2);
  assert.deepEqual(leftovers(d), []);
});

test('very long and non-ASCII file names can be saved', async () => {
  const d = dir();
  const f = path.join(d, `${'ü'.repeat(110)}.pdf`); // 224 bytes of name
  fs.writeFileSync(f, A);
  await writeFileSafely(f, B);
  assert.ok(fs.readFileSync(f).equals(B));
  assert.ok(Buffer.byteLength(path.basename(sidecarFor(f))) < 200);
  assert.deepEqual(leftovers(d), []);
});

test('a save that fails half-way leaves a complete copy, which can be restored', async () => {
  const d = dir();
  const f = path.join(d, 'report.pdf');
  fs.writeFileSync(f, A);
  // Make the in-place write fail after it has started.
  const realOpen = fsp.open;
  fsp.open = async (p, flags, ...rest) => {
    const handle = await realOpen(p, flags, ...rest);
    if (p === f && flags === 'r+') handle.writeFile = async (data) => { await handle.write(data, 0, 10, 0); throw Object.assign(new Error('simulated I/O error'), { code: 'EIO' }); };
    return handle;
  };
  try {
    await assert.rejects(() => writeFileSafely(f, B), (e) => /may be incomplete now/.test(e.message) && e.message.includes('~report.pdf.tmp') && /Save As/.test(e.message));
  } finally { fsp.open = realOpen; }
  assert.ok(!fs.readFileSync(f).equals(A) && !fs.readFileSync(f).equals(B), 'the file itself is damaged in this scenario');
  const kept = await keptCopyOf(f);
  assert.equal(kept, path.join(d, '~report.pdf.tmp'));
  assert.ok(fs.readFileSync(kept).equals(B), 'the kept copy is complete');
  assert.equal(await restoreKeptCopy(f), true);
  assert.ok(fs.readFileSync(f).equals(B));
  assert.equal(await keptCopyOf(f), null);
  assert.deepEqual(leftovers(d), []);
  // An unfinished copy (interrupted while the copy itself was written) is never offered.
  fs.writeFileSync(path.join(d, '~report.pdf.part.tmp'), B.subarray(0, 50));
  assert.equal(await keptCopyOf(f), null);
  await writeFileSafely(f, A);
  assert.ok(fs.readFileSync(f).equals(A));
  assert.deepEqual(leftovers(d), []);
});

test('a save that cannot start changes nothing', async () => {
  const d = dir();
  const f = path.join(d, 'doc.pdf');
  fs.writeFileSync(f, A);
  const realOpen = fsp.open;
  fsp.open = async (p, flags, ...rest) => { if (p === f && flags === 'r+') throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return realOpen(p, flags, ...rest); };
  try { await assert.rejects(() => writeFileSafely(f, B), /could not be written. It may be open in another program/); } finally { fsp.open = realOpen; }
  assert.ok(fs.readFileSync(f).equals(A));
  assert.deepEqual(leftovers(d), [], 'no copy is left when the document was never touched');
  await assert.rejects(() => writeFileSafely(path.join(d, 'missing', 'x.pdf'), B), /no longer exists/);
  await assert.rejects(() => writeFileSafely(d, B), /is not a file/);
});

// Permission checks do not apply to root, so these run in a child process as an ordinary user.
const asNobody = (code, args) => execFileSync(process.execPath, ['-e', `process.setgid(65534); process.setuid(65534); (async () => { ${code} })().catch((e) => { console.log('ERR ' + e.message); });`, ...args], { encoding: 'utf8' }).trim();
const canDrop = posix && process.getuid?.() === 0;

test('a read-only file is refused, not silently replaced', { skip: canDrop ? false : 'needs to start as root to switch to an unprivileged user' }, () => {
  const d = dir(); fs.chmodSync(d, 0o777);
  const f = path.join(d, 'locked.pdf');
  fs.writeFileSync(f, A); fs.chmodSync(f, 0o444);
  const out = asNobody(`const { writeFileSafely } = require(process.argv[1]); await writeFileSafely(process.argv[2], Buffer.from('new')); console.log('WRITTEN');`, [FILES, f]);
  assert.match(out, /^ERR “locked.pdf” could not be written\. It may be open in another program, read-only/);
  assert.ok(fs.readFileSync(f).equals(A));
  assert.deepEqual(leftovers(d), []);
});

test('a writable file in a folder that allows no new files can still be saved', { skip: canDrop ? false : 'needs to start as root to switch to an unprivileged user' }, () => {
  const d = dir(); fs.chmodSync(d, 0o755); // only root may create files here
  const f = path.join(d, 'shared.pdf');
  fs.writeFileSync(f, A); fs.chmodSync(f, 0o666);
  const out = asNobody(`const { writeFileSafely } = require(process.argv[1]); await writeFileSafely(process.argv[2], Buffer.from('new content')); console.log('WRITTEN');`, [FILES, f]);
  assert.equal(out, 'WRITTEN');
  assert.equal(fs.readFileSync(f, 'utf8'), 'new content');
});
