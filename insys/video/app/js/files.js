// Bringing footage in, opening and saving projects, finding missing files again, proxies, exports.
import { app, emit, edit, projectChanged, status } from './state.js';
import { native, pickMedia, pickProject, saveFile, sourceOf, openOutput, mediaFromDrop } from './platform.js';
import { newProject, mediaById, timelineEnd, allClips } from './core/model.js';
import * as ops from './core/ops.js';
import { packProject, unpackProject, EXT } from './core/project.js';
import { nearestRate, rateLabel } from './core/time.js';
import { toast, busy, confirmBox, dialog, h } from './ui.js';
import { pauseAll } from './player.js';

const engine = () => app.engine;

// ---- footage ---------------------------------------------------------------------------------
function runtimeOf(id) {
  let r = app.runtime.get(id);
  if (!r) { r = { status: 'loading', record: null, thumbUrl: null, thumbBytes: null, peaks: null, proxy: 'none', problems: [] }; app.runtime.set(id, r); }
  return r;
}
/** A short name for a proxy file: the same file (place, size, date) always gets the same one. */
function proxyKey(record) {
  const text = `${record.path || record.name}|${record.size}|${record.modified}`;
  let a = 0x811c9dc5, b = 0x1b873593;
  for (let i = 0; i < text.length; i++) { a = Math.imul(a ^ text.charCodeAt(i), 0x01000193); b = Math.imul(b + text.charCodeAt(i), 0x85ebca6b) ^ (b >>> 13); }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

/** After the project knows a piece of media: tell the engine where it is, then fetch its small picture and waveform. */
async function attach(id, record, info) {
  const r = runtimeOf(id);
  r.record = record; r.status = 'ready'; r.problems = info.problems || [];
  await engine().call('addMedia', { mediaId: id, source: sourceOf(record), info });
  emit('media');
  // the small picture and the waveform come when they are ready; the clip can be used meanwhile
  engine().call('thumbnail', { mediaId: id }).then((jpeg) => {
    if (!jpeg || app.runtime.get(id) !== r) return;
    r.thumbBytes = jpeg;
    if (r.thumbUrl) URL.revokeObjectURL(r.thumbUrl);
    r.thumbUrl = URL.createObjectURL(new Blob([jpeg], { type: 'image/jpeg' }));
    emit('media');
  }).catch(() => {});
  if (info.audio) engine().call('waveform', { mediaId: id }).then((bars) => { if (bars && app.runtime.get(id) === r) { r.peaks = bars; emit('media'); } }).catch(() => {});
  if (native && info.video && record.path) {
    native.proxyFind(proxyKey(record)).then(async (found) => {
      if (!found || app.runtime.get(id) !== r) return;
      await engine().call('setProxy', { mediaId: id, source: sourceOf(found) });
      r.proxy = 'ready';
      emit('media');
    }).catch(() => {});
  }
}

/** Bring files into the project. `records` come from a file dialog or a drop. Returns the ids of the media added. */
export async function importRecords(records) {
  records = records.filter((r) => r && r.kind);
  if (!records.length) return [];
  const added = [], failed = [];
  const firstEver = app.project.media.length === 0 && allClips(app.project).length === 0;
  let project = app.project;
  status(`Reading ${records.length === 1 ? records[0].name : `${records.length} files`}…`);
  for (const record of records) {
    // a file that is already in the project is not added twice
    const same = project.media.find((m) => (record.path && m.path === record.path) || (!record.path && m.name === record.name && m.size === record.size));
    if (same) { added.push(same.id); continue; }
    let info;
    try { info = await engine().call('probe', { source: sourceOf(record), hint: record.kind }); } catch (err) { failed.push(`${record.name}: ${err.message}`); continue; }
    project = ops.addMedia(project, { name: record.name, kind: info.kind, duration: info.duration, video: info.video, audio: info.audio, path: record.path || null, rel: '', size: record.size, modified: record.modified });
    const id = project.media[project.media.length - 1].id;
    await attach(id, record, info);
    added.push(id);
    if (info.problems && info.problems.length) failed.push(`${record.name}: ${info.problems.join(' ')}`);
  }
  if (project !== app.project) {
    // the first film brought into an empty project sets its size and frame rate
    const first = firstEver && !project.settings.chosen ? project.media.find((m) => m.kind === 'video' && m.video) : null;
    let matched = '';
    if (first) {
      const even = (n) => Math.max(16, Math.round(n / 2) * 2);
      const fps = first.video.fps > 1 ? nearestRate(first.video.fps) : project.settings.fps;
      try {
        project = ops.setSettings(project, { width: even(first.video.width), height: even(first.video.height), fps: { num: fps.num, den: fps.den } });
        matched = ` The project is now ${project.settings.width} × ${project.settings.height} at ${rateLabel(project.settings.fps)} frames a second, to match ${first.name}.`;
      } catch { /* keep the settings as they are */ }
    }
    app.history.push(project, 'Import media');
    projectChanged();
    const n = added.length;
    toast(`${n === 1 ? 'One file' : `${n} files`} brought in.${matched}`, { ms: matched ? 7000 : 3000 });
  }
  status('Ready');
  if (failed.length) await dialog({ title: failed.length === 1 ? 'A file needs a look' : 'Some files need a look', content: h('div', {}, failed.map((f) => h('p', {}, f))) });
  if (added.length) { app.binSelection = added[added.length - 1]; emit('bin'); }
  return added;
}
export async function importMedia() { return importRecords(await pickMedia()); }
export async function importDropped(files) { return importRecords(await mediaFromDrop(files)); }

export function removeMedia(id) {
  const used = allClips(app.project).filter((c) => c.mediaId === id).length;
  const go = () => {
    if (edit('Remove media', (p) => ops.removeMedia(p, { id }))) {
      // the engine keeps the file, and the bin its small picture, so that Undo brings the footage back whole
      if (app.binSelection === id) { app.binSelection = null; emit('bin'); }
    }
  };
  if (!used) return go();
  return confirmBox('Remove from the project?', `${mediaById(app.project, id).name} is used ${used === 1 ? 'once' : `${used} times`} on the timeline. Removing it also removes those clips. You can undo this.`, 'Remove').then((ok) => { if (ok) go(); });
}

// ---- projects --------------------------------------------------------------------------------
function thumbs() {
  const map = new Map();
  for (const m of app.project.media) { const r = app.runtime.get(m.id); if (r && r.thumbBytes) map.set(m.id, r.thumbBytes); }
  return map;
}
function resetRuntime() {
  for (const [id, r] of app.runtime) { if (r.thumbUrl) URL.revokeObjectURL(r.thumbUrl); engine().send('removeMedia', { mediaId: id }); }
  app.runtime.clear();
  app.selection.clear();
  app.binSelection = null;
  app.playhead = 0;
  app.marks = { in: null, out: null };
  app.sourceMarks.clear();
}
/** Ask what to do with unsaved changes. Returns true when it is fine to go on (saved, or thrown away on purpose). */
export async function settleChanges(verb = 'closing') {
  if (!app.history.dirty) return true;
  pauseAll();
  const answer = await dialog({
    title: 'Save the changes to this project?',
    content: h('p', {}, `"${app.file.name}" has changes that are not saved. They are lost if you do not save them before ${verb}.`),
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: "Don't Save", value: 'discard' }, { label: 'Save', value: 'save', primary: true }],
  });
  if (answer === 'save') return save();
  return answer === 'discard';
}
export async function newFile() {
  if (!(await settleChanges('starting a new project'))) return;
  resetRuntime();
  app.history.reset(newProject());
  app.file = { path: null, name: 'Untitled' };
  clearRecovery();
  emit('file');
  projectChanged();
  emit('selection'); emit('bin'); emit('playhead', {});
}

/** Show a project that was read from bytes. `path` is where it lives (null for recovered work or a browser). */
export async function loadProject(bytes, { path = null, name = 'Untitled', dirty = false } = {}) {
  const { project, thumbs: pictures } = unpackProject(bytes);
  resetRuntime();
  app.history.reset(project);
  if (dirty) app.history.saved = null;       // recovered work has never been saved as it is
  app.file = { path, name: name.replace(new RegExp(`\\.${EXT}$`, 'i'), '') };
  for (const m of project.media) {
    const r = runtimeOf(m.id);
    r.status = 'missing';
    const jpeg = pictures.get(m.id);
    if (jpeg) { r.thumbBytes = jpeg; r.thumbUrl = URL.createObjectURL(new Blob([jpeg], { type: 'image/jpeg' })); }
    // until the file is found the engine knows the media as missing, and shows a red sheet for it
    engine().send('addMedia', { mediaId: m.id, source: { bytes: new Uint8Array(0) }, info: { kind: m.kind, duration: m.duration, video: m.video, audio: m.audio }, missing: true });
  }
  emit('file');
  projectChanged();
  emit('selection'); emit('bin'); emit('playhead', {});
  if (native) {
    const found = await native.mediaResolve(project.media.map((m) => ({ path: m.path, rel: m.rel })), path);
    await Promise.all(project.media.map((m, i) => (found[i] ? reattach(m, found[i]) : null)));
  }
  reportMissing();
  emit('media');
  projectChanged();
}
/** A file of the project has been found (again): check it is what the project expects and give it to the engine. */
async function reattach(m, record) {
  let info;
  try { info = await engine().call('probe', { source: sourceOf(record), hint: m.kind }); } catch { return false; }
  if (info.kind !== m.kind) return false;
  await attach(m.id, record, info);
  return true;
}
export const missingMedia = () => app.project.media.filter((m) => (app.runtime.get(m.id) || {}).status !== 'ready');
export function reportMissing() {
  const missing = missingMedia();
  emit('notice', missing.length ? { text: `${missing.length === 1 ? `"${missing[0].name}" was` : `${missing.length} files were`} not found where the project expects ${missing.length === 1 ? 'it' : 'them'}. Clips that use ${missing.length === 1 ? 'it' : 'them'} show as dark red.`, action: 'Find them…', run: 'relink' } : null);
}
export async function openFile() {
  if (!(await settleChanges('opening another project'))) return;
  const file = await pickProject();
  if (file) await openBytes(file);
}
export async function openBytes(file) {
  if (file.error) { await dialog({ title: 'Could not open the project', content: h('p', {}, file.error) }); return false; }
  try {
    await busy('Opening the project…', () => loadProject(new Uint8Array(file.data), { path: file.path, name: file.name }));
    if (native && file.path) native.remember(file.path);
    clearRecovery();
    return true;
  } catch (err) { await dialog({ title: 'Could not open the project', content: h('p', {}, String(err.message || err)) }); return false; }
}

/** The project as bytes, with each file's place written both in full and as seen from where the project is saved. */
async function pack(projectPath) {
  let project = app.project;
  if (native && projectPath) {
    const media = await Promise.all(project.media.map(async (m) => ({ ...m, rel: m.path ? await native.relativePath(projectPath, m.path) : '' })));
    project = { ...project, media };
  }
  return packProject({ ...project, name: app.file.name }, thumbs());
}
export async function save({ as = false } = {}) {
  pauseAll();
  try {
    const path = as ? null : app.file.path;
    let target;
    if (native && !path) {
      target = await native.saveDialog({ defaultPath: `${app.file.name}.${EXT}`, kind: 'project', title: 'Save the project' });
      if (!target) return false;
      await native.writeFile(target.path, await pack(target.path), { recent: true });
    } else {
      target = await saveFile({ data: await pack(path), path, defaultName: `${app.file.name}.${EXT}`, kind: 'project', recent: true });
      if (!target) return false;
    }
    app.file = { path: target.path, name: target.name.replace(new RegExp(`\\.${EXT}$`, 'i'), '') };
    await clearRecovery();      // the copy kept for a crash is gone before the project counts as saved
    app.history.markSaved();
    emit('file');
    toast('Project saved.', { ms: 1800 });
    return true;
  } catch (err) { await dialog({ title: 'The project could not be saved', content: h('p', {}, String(err.message || err)) }); return false; }
}

/**
 * Every half minute, while there are unsaved changes, a copy goes to the app's own folder (desktop only).
 * Writing the copy and taking it away go one after the other, never at once: a copy still being
 * written when the project is saved must not land after the save and be offered at the next start.
 */
let lastRecovered = null;
let recoveryTurn = Promise.resolve();
const inTurn = (fn) => { recoveryTurn = recoveryTurn.then(fn, fn); return recoveryTurn; };
export function recoveryTick() {
  return inTurn(async () => {
    if (!native || !app.history.dirty || app.history.current === lastRecovered) return;
    const current = app.history.current;
    try { await native.recoveryWrite(await pack(app.file.path), { name: app.file.name, path: app.file.path }); lastRecovered = current; } catch { /* tried again at the next tick */ }
  });
}
/** Take the copy away: the work is saved, or was given up on purpose. */
export function clearRecovery() {
  return inTurn(async () => {
    lastRecovered = null;
    if (native) await native.recoveryClear().catch(() => {});
  });
}

// ---- finding missing files again -----------------------------------------------------------------
export async function relink() {
  const missing = missingMedia();
  if (!missing.length) { toast('Every file of this project is in place.'); return; }
  const rows = new Map();
  const list = h('div', {});
  const draw = () => {
    list.replaceChildren(...app.project.media.filter((m) => rows.has(m.id) || missing.includes(m)).map((m) => {
      const ok = (app.runtime.get(m.id) || {}).status === 'ready';
      rows.set(m.id, true);
      return h('div', { class: 'relink' }, h('span', { class: 'nm', title: m.path || m.name }, m.name), ok ? h('span', { class: 'ok' }, 'Found') : h('button', { onclick: () => locate(m) }, 'Locate…'));
    }));
  };
  const locate = async (m) => {
    const [record] = await pickMedia();
    if (!record) return;
    if (!(await reattach(m, record))) { toast(`That file is not the same kind of media as ${m.name}.`); return; }
    edit('Relink media', (p) => ops.setMedia(p, { id: m.id, patch: { path: record.path || null, name: m.name, size: record.size, modified: record.modified } }), { quiet: true });
    draw();
  };
  const folder = async () => {
    const found = await native.mediaSearch(missingMedia().map((m) => m.name));
    if (!found) return;
    let n = 0;
    for (const m of missingMedia()) {
      const record = found[m.name.toLowerCase()];
      if (record && (await reattach(m, record))) { n++; edit('Relink media', (p) => ops.setMedia(p, { id: m.id, patch: { path: record.path, size: record.size, modified: record.modified } }), { quiet: true }); }
    }
    toast(n ? `${n === 1 ? 'One file' : `${n} files`} found.` : 'None of the missing files are in that folder.');
    draw();
  };
  draw();
  await dialog({
    title: 'Find missing files',
    content: h('div', {}, h('p', {}, 'These files are not where the project expects them. Point at each one, or at a folder that holds them.'), list, native ? h('p', {}, h('button', { onclick: folder }, 'Look in a folder…')) : null),
    buttons: [{ label: 'Done', value: true, primary: true }],
  });
  reportMissing();
  emit('media');
  projectChanged();
}

// ---- proxies -------------------------------------------------------------------------------------
export async function makeProxy(id) {
  const m = mediaById(app.project, id), r = app.runtime.get(id);
  if (!m || !r || r.status !== 'ready' || m.kind !== 'video') return false;
  if (r.proxy === 'ready' || r.proxy === 'making') return true;
  r.proxy = 'making'; emit('media');
  const out = await openOutput({ defaultName: `${m.name}.proxy.mp4`, proxy: proxyKey(r.record) });
  const stream = await engine().openStream((position, bytes) => out.write(position, bytes));
  const onProgress = (p) => { if (p.stream === stream) status(`Making a proxy of ${m.name}: ${Math.round((p.done / p.total) * 100)}%`); };
  engine().on('progress', onProgress);
  try {
    const result = await engine().call('proxy', { mediaId: id, stream });
    const record = await out.close(!result.cancelled);
    if (record && app.runtime.get(id) === r) { await engine().call('setProxy', { mediaId: id, source: sourceOf(record) }); r.proxy = 'ready'; } else r.proxy = 'none';
    return r.proxy === 'ready';
  } catch (err) {
    await out.close(false).catch(() => {});
    r.proxy = 'none';
    toast(`A proxy of ${m.name} could not be made: ${err.message}`, { error: true });
    return false;
  } finally { engine().closeStream(stream); emit('media'); status('Ready'); }
}
export async function makeAllProxies() {
  const films = app.project.media.filter((m) => m.kind === 'video' && (app.runtime.get(m.id) || {}).status === 'ready' && (app.runtime.get(m.id) || {}).proxy === 'none');
  if (!films.length) { toast('Every film in this project already has a proxy.'); return; }
  for (const m of films) await makeProxy(m.id);
  toast(`${films.length === 1 ? 'A proxy is' : `${films.length} proxies are`} ready. Turn on "Use proxies for playback" in the View menu to play with ${films.length === 1 ? 'it' : 'them'}.`, { ms: 7000 });
}
export function setProxies(on) {
  app.options.proxies = !!on;
  engine().send('setOptions', { proxies: app.options.proxies });
  emit('options');
}

// ---- export --------------------------------------------------------------------------------------
/** Bits a second for a picture of a size and frame rate at a quality, for a codec. */
export function bitrateFor({ width, height, fps, quality, codec }) {
  // bits for each pixel of each frame at 1920 × 1080; a smaller picture needs more for each pixel and a
  // larger one fewer, so the figure follows the fourth root of the size. High comes to about 12 megabits
  // a second at 1080p30, 35 at 4K, 8 at 720p; Medium to a little over half of that, Low to under a third.
  const perPixel = { high: 0.2, medium: 0.11, low: 0.06 }[quality] || 0.11;
  const sizing = (1920 * 1080 / Math.max(1, width * height)) ** 0.25;
  const thrift = codec === 'avc' ? 1 : 0.7;      // VP9 and AV1 need fewer bits for the same picture
  return Math.round(Math.min(150e6, Math.max(500e3, width * height * fps * perPixel * sizing * thrift)));
}
/**
 * Write the film. `job`: { container: 'mp4'|'webm'|'wav', videoCodec, audioCodec, width, height,
 * videoBitrate, audioBitrate, sound, from, to }. Shows its progress in a dialog that can stop it.
 * Returns { name, path, size, seconds } or null when cancelled.
 */
export async function runExport(job, defaultName) {
  pauseAll();
  if (!(timelineEnd(app.project) > 0)) { toast('There is nothing on the timeline to export yet.'); return null; }
  const missing = missingMedia().filter((m) => allClips(app.project).some((c) => c.mediaId === m.id));
  if (missing.length && !(await confirmBox('Some footage is missing', `${missing.length === 1 ? `"${missing[0].name}" is` : `${missing.length} files are`} missing. Clips that use ${missing.length === 1 ? 'it' : 'them'} would be dark red in the film.`, 'Export Anyway'))) return null;
  const out = await openOutput({ defaultName, kind: job.container, title: 'Export the film' });
  if (!out) return null;
  const stream = await engine().openStream((position, bytes) => out.write(position, bytes));
  const bar = h('div', {}), text = h('p', {}, 'Starting…');
  let finish = null, cancelled = false;
  const onProgress = (p) => {
    if (p.stream !== stream) return;
    const part = p.done / p.total;
    bar.style.width = `${(part * 100).toFixed(1)}%`;
    const left = part > 0.02 ? (p.seconds / part) * (1 - part) : null;
    text.textContent = `${Math.round(part * 100)}%${p.seconds > 1 && job.container !== 'wav' ? `, ${(p.done / p.seconds).toFixed(1)} frames a second` : ''}${left != null && left > 1 ? `, about ${left > 90 ? `${Math.round(left / 60)} minutes` : `${Math.round(left)} seconds`} left` : ''}`;
  };
  engine().on('progress', onProgress);
  const shown = dialog({
    title: `Exporting ${out.name}`,
    content: h('div', {}, h('div', { class: 'progress' }, bar), text),
    buttons: [{ label: 'Stop', value: 'stop' }],
    onOpen: (_box, done) => { finish = done; },
  }).then((v) => { if (v === 'stop' || v == null) { cancelled = true; engine().send('cancelExport'); } });
  try {
    const result = await engine().call('export', { job: { ...job, project: app.project }, stream });
    const saved = await out.close(!result.cancelled);
    if (finish && !cancelled) finish('done');
    await shown;
    if (result.cancelled) { toast('The export was stopped. No file was written.'); return null; }
    const done = { name: out.name, path: out.path, size: saved ? saved.size : 0, seconds: result.seconds, frames: result.frames };
    toast(`Exported ${out.name} in ${result.seconds < 90 ? `${Math.round(result.seconds)} seconds` : `${Math.round(result.seconds / 60)} minutes`}.`, { ms: 9000, action: native && out.path ? { label: 'Show the file', fn: () => native.showInFolder(out.path) } : undefined });
    return done;
  } catch (err) {
    await out.close(false).catch(() => {});
    if (finish) finish('done');
    await shown;
    await dialog({ title: 'The export did not finish', content: h('p', {}, String(err.message || err)) });
    return null;
  } finally { engine().closeStream(stream); }
}
