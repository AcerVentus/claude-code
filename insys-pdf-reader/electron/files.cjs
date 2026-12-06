// Writing documents to disk safely. Plain Node, no Electron: the main process
// uses it, and the tests run it directly.
'use strict';

const path = require('node:path');
const fsp = require('node:fs/promises');

function friendlyFsError(e, file) {
  const name = path.basename(file);
  switch (e && e.code) {
    case 'EBUSY': case 'EPERM': case 'EACCES': return `“${name}” could not be written. It may be open in another program, read-only, or in a protected folder.`;
    case 'ENOSPC': return 'There is not enough free space on the disk.';
    case 'ENOENT': return `The folder for “${name}” no longer exists.`;
    case 'EROFS': return 'The disk is read-only.';
    default: return `“${name}” could not be written: ${e && e.message ? e.message : e}`;
  }
}

/** Where the complete new content waits while an existing file is being overwritten. */
function sidecarFor(target) {
  const ext = path.extname(target).slice(0, 12);
  const stem = Array.from(path.basename(target, path.extname(target))).slice(0, 40).join('');
  // "~….tmp" names are left alone by file-sync programs.
  return path.join(path.dirname(target), `~${stem}${ext}.tmp`);
}

const NO_FOLDER_ACCESS = new Set(['EACCES', 'EPERM', 'EROFS']);

/**
 * Write a document so that no failure can lose it.
 *
 * A new file is simply written. An existing file is overwritten in place,
 * which keeps everything that belongs to the file itself: symbolic and hard
 * links, permissions, owner, tags and other extended attributes, and its
 * creation date. So that a crash or power cut in the middle of that cannot
 * cost the document, the new content is first stored completely in a file
 * next to it, which is removed once the document is safely on disk (and is
 * offered for recovery the next time the document is opened otherwise).
 */
async function writeFileSafely(file, data) {
  let target = file;
  let stat = null;
  try { target = await fsp.realpath(file); stat = await fsp.stat(target); } catch (e) {
    if (e.code !== 'ENOENT') throw new Error(friendlyFsError(e, file));
  }
  if (stat && !stat.isFile()) throw new Error(`“${path.basename(file)}” is not a file.`);
  if (!stat) {
    let handle = null;
    try {
      handle = await fsp.open(file, 'w');
      await handle.writeFile(data);
      await handle.sync();
    } catch (e) {
      if (handle) { await handle.close().catch(() => {}); handle = null; await fsp.rm(file, { force: true }).catch(() => {}); }
      throw new Error(friendlyFsError(e, file));
    } finally { if (handle) await handle.close().catch(() => {}); }
    return;
  }

  // 1. A complete copy of the new content next to the file.
  const sidecar = sidecarFor(target);
  const part = sidecar.replace(/\.tmp$/, '.part.tmp');
  let kept = false;
  try {
    const h = await fsp.open(part, 'w');
    try { await h.writeFile(data); await h.sync(); } finally { await h.close(); }
    await fsp.rename(part, sidecar); // only a complete copy ever carries this name
    kept = true;
  } catch (e) {
    await fsp.rm(part, { force: true }).catch(() => {});
    // A folder that does not allow new files still lets us write the file itself.
    if (!NO_FOLDER_ACCESS.has(e.code)) throw new Error(friendlyFsError(e, file));
  }

  // 2. Overwrite in place.
  let handle = null;
  let started = false;
  try {
    handle = await fsp.open(target, 'r+');
    started = true;
    await handle.writeFile(data);
    await handle.truncate(data.length);
    await handle.sync();
    await handle.close();
    handle = null;
  } catch (e) {
    if (handle) await handle.close().catch(() => {});
    if (!started || !kept) {
      if (kept) await fsp.rm(sidecar, { force: true }).catch(() => {});
      throw new Error(friendlyFsError(e, file));
    }
    throw new Error(`${friendlyFsError(e, file)}\n\nThe file on disk may be incomplete now. Everything you were saving is safe in “${path.basename(sidecar)}” in the same folder, and still open here: use Save As to store it somewhere else.`);
  }

  // 3. The document is safe; the copy is no longer needed.
  if (kept) await removeWithRetry(sidecar);
}

/**
 * On Windows a virus scanner or the search indexer may hold a new file for a
 * moment, which makes deleting it fail although nothing is wrong. Try again briefly.
 */
async function removeWithRetry(file) {
  for (let attempt = 0; ; attempt++) {
    try { await fsp.rm(file, { force: true }); return; } catch (e) {
      if (attempt >= 10) return; // a leftover copy is harmless
      await new Promise((r) => { setTimeout(r, 120); });
    }
  }
}

/** The complete copy an interrupted save of `file` left behind, or null. */
async function keptCopyOf(file) {
  try {
    const sidecar = sidecarFor(await fsp.realpath(file));
    const st = await fsp.stat(sidecar);
    return st.isFile() && st.size ? sidecar : null;
  } catch { return null; }
}

/** Put the kept copy of an interrupted save into `file` and remove the copy. */
async function restoreKeptCopy(file) {
  const kept = await keptCopyOf(file);
  if (!kept) return false;
  const target = await fsp.realpath(file);
  try {
    const data = await fsp.readFile(kept);
    const handle = await fsp.open(target, 'r+');
    try { await handle.writeFile(data); await handle.truncate(data.length); await handle.sync(); } finally { await handle.close(); }
  } catch (e) { throw new Error(friendlyFsError(e, file)); }
  await removeWithRetry(kept);
  return true;
}

module.exports = { writeFileSafely, friendlyFsError, sidecarFor, keptCopyOf, restoreKeptCopy, removeWithRetry };
