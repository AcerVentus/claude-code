// The dialogs: project settings, export, markers, speed, keyboard shortcuts, about, performance.
import { app, edit } from './state.js';
import { SIZES, timelineEnd } from './core/model.js';
import * as ops from './core/ops.js';
import { RATES, sameRate, rateLabel, fpsOf, timecode, parseTimecode, clock } from './core/time.js';
import { dialog, formDialog, h, toast } from './ui.js';
import { bitrateFor, runExport } from './files.js';

const even = (n) => Math.max(16, Math.round(n / 2) * 2);

export async function settingsDialog() {
  const s = app.project.settings;
  const known = SIZES.find((z) => z.width === s.width && z.height === s.height);
  const v = await formDialog({
    title: 'Project settings',
    okLabel: 'Apply',
    fields: [
      { name: 'size', label: 'Picture size', type: 'select', value: known ? `${known.width}x${known.height}` : 'custom', options: [...SIZES.map((z) => ({ value: `${z.width}x${z.height}`, label: `${z.label} (${z.width} × ${z.height})` })), { value: 'custom', label: 'Other (use the two numbers below)' }] },
      { name: 'width', label: 'Width in pixels (for Other)', type: 'number', value: s.width, min: 16, max: 8192, step: 2 },
      { name: 'height', label: 'Height in pixels (for Other)', type: 'number', value: s.height, min: 16, max: 8192, step: 2 },
      { name: 'fps', label: 'Frames a second', type: 'select', value: String(RATES.findIndex((r) => sameRate(r, s.fps))), options: RATES.map((r, i) => ({ value: String(i), label: r.label })) },
      { name: 'background', label: 'Colour behind the clips (#rrggbb)', type: 'text', value: s.background },
      { type: 'info', text: 'Changing the frames a second keeps every clip at the same moment; cuts move to the nearest new frame.' },
    ],
    validate: (x) => {
      if (x.size === 'custom' && !(x.width >= 16 && x.width <= 8192 && x.height >= 16 && x.height <= 8192)) return 'Width and height go from 16 to 8192 pixels.';
      if (!/^#[0-9a-f]{6}$/i.test(x.background)) return 'Write the colour as # and six digits or letters a to f, like #000000.';
      return null;
    },
  });
  if (!v) return;
  const [w, hgt] = v.size === 'custom' ? [even(v.width), even(v.height)] : v.size.split('x').map(Number);
  const rate = RATES[Number(v.fps)] || s.fps;
  edit('Change project settings', (p) => ops.setSettings(p, { width: w, height: hgt, fps: { num: rate.num, den: rate.den }, background: v.background.toLowerCase(), chosen: true }));
}

const FORMATS = [
  { id: 'mp4', label: 'MP4 (H.264): plays almost everywhere', container: 'mp4', videoCodec: 'avc', needs: 'avc' },
  { id: 'webm-vp9', label: 'WebM (VP9): smaller, for the web', container: 'webm', videoCodec: 'vp9', audioCodec: 'opus', needs: 'vp9' },
  { id: 'webm-av1', label: 'WebM (AV1): smallest, slow to write', container: 'webm', videoCodec: 'av1', audioCodec: 'opus', needs: 'av1' },
  { id: 'wav', label: 'WAV: the sound only, uncompressed', container: 'wav', audioCodec: 'pcm-s16' },
];
/** The export settings for a choice of format, size, quality and range, as the engine wants them. */
export function exportJob({ format = 'mp4', height = 0, quality = 'high', range = 'all', sound = true } = {}) {
  const abilities = (app.about && app.about.abilities) || { encodeVideo: {}, encodeAudio: {} };
  const f = FORMATS.find((x) => x.id === format) || FORMATS[0];
  const s = app.project.settings;
  const outH = height && height < s.height ? even(height) : even(s.height);
  const outW = height && height < s.height ? even((s.width * outH) / s.height) : even(s.width);
  const end = timelineEnd(app.project);
  const from = range === 'marks' ? app.marks.in ?? 0 : 0, to = range === 'marks' ? Math.min(end, app.marks.out ?? end) : end;
  const audioCodec = f.audioCodec || (abilities.encodeAudio.aac ? 'aac' : 'opus');
  return {
    container: f.container, videoCodec: f.videoCodec || null, audioCodec, width: outW, height: outH,
    videoBitrate: f.videoCodec ? bitrateFor({ width: outW, height: outH, fps: fpsOf(s.fps), quality, codec: f.videoCodec }) : 0,
    audioBitrate: quality === 'low' ? 128000 : 192000, sound: f.container === 'wav' ? true : !!sound, from, to,
  };
}
export async function exportDialog() {
  if (!(timelineEnd(app.project) > 0)) { toast('There is nothing on the timeline to export yet.'); return null; }
  const abilities = app.about.abilities;
  const formats = FORMATS.filter((f) => !f.needs || abilities.encodeVideo[f.needs]);
  const s = app.project.settings;
  const sizes = [{ value: '0', label: `Same as the project (${s.width} × ${s.height})` }, ...[2160, 1440, 1080, 720, 480, 360, 240].filter((x) => x < s.height).map((x) => ({ value: String(x), label: `${x}p (${even((s.width * x) / s.height)} × ${x})` }))];
  const marked = app.marks.in != null || app.marks.out != null;
  const notes = [];
  if (!abilities.encodeAudio.aac) notes.push('This computer cannot write AAC sound, so an MP4 gets Opus sound. Most players read it; a few older ones do not.');
  if (!abilities.encodeVideo.avc) notes.push('This computer cannot write H.264, so MP4 is not offered here.');
  const estimate = h('p', { class: 'hint' });
  const v = await new Promise((resolve) => {
    const form = formDialog({
      title: 'Export the film',
      okLabel: 'Export…',
      fields: [
        { name: 'format', label: 'Format', type: 'select', value: formats[0].id, options: formats.map((f) => ({ value: f.id, label: f.label })) },
        { name: 'height', label: 'Picture size', type: 'select', value: '0', options: sizes },
        { name: 'quality', label: 'Quality', type: 'select', value: 'high', options: [{ value: 'high', label: 'High (largest file)' }, { value: 'medium', label: 'Medium' }, { value: 'low', label: 'Low (smallest file)' }] },
        { name: 'range', label: 'What to export', type: 'select', value: marked ? 'marks' : 'all', options: [{ value: 'all', label: `The whole timeline (${timecode(timelineEnd(app.project), s.fps)})` }, ...(marked ? [{ value: 'marks', label: 'Only between the marks on the timeline' }] : [])] },
        { name: 'sound', label: 'Include the sound', type: 'checkbox', value: true },
        ...notes.map((text) => ({ type: 'info', text })),
        { type: 'info', text: `Frames a second: ${rateLabel(s.fps)}, as the project. Exports always read the original files, never proxies.` },
      ],
    });
    // the size the file will come to, as the choices change
    queueMicrotask(() => {
      const box = document.querySelector('#dialogs .backdrop:last-child .dlg .content');
      if (!box) return;
      box.append(estimate);
      const read = () => Object.fromEntries([...box.querySelectorAll('select, input[type=checkbox]')].map((el) => [el.name, el.type === 'checkbox' ? el.checked : el.value]));
      const update = () => {
        const c = read(), job = exportJob({ ...c, height: Number(c.height) });
        const secs = (job.to - job.from) / fpsOf(s.fps);
        const bits = job.container === 'wav' ? 48000 * 2 * 16 : job.videoBitrate + (job.sound ? job.audioBitrate : 0);
        estimate.textContent = `${clock(secs)} of film, about ${((bits * secs) / 8 / 1048576).toFixed(bits * secs > 8e8 ? 0 : 1)} MB${job.container === 'wav' ? '' : ` at ${(job.videoBitrate / 1e6).toFixed(1)} megabits a second`}.`;
      };
      box.addEventListener('change', update);
      update();
    });
    form.then(resolve);
  });
  if (!v) return null;
  const job = exportJob({ ...v, height: Number(v.height) });
  const ext = job.container === 'webm' ? 'webm' : job.container === 'wav' ? 'wav' : 'mp4';
  return runExport(job, `${app.file.name}.${ext}`);
}

export async function markerDialog(id) {
  const m = app.project.markers.find((x) => x.id === id);
  if (!m) return;
  let remove = false;
  const name = h('input', { type: 'text', value: m.name, spellcheck: true });
  const colors = h('div', { class: 'row' }, ops.MARKER_COLORS.map((c) => h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } }, h('input', { type: 'radio', name: 'mk', value: c, checked: c === m.color }), h('span', { style: { width: '16px', height: '16px', borderRadius: '50%', background: c, display: 'inline-block' } }))));
  const answer = await dialog({
    title: `Marker at ${timecode(m.frame, app.project.settings.fps)}`,
    content: h('div', {}, h('label', { class: 'field' }, h('span', {}, 'Name'), name), h('div', { class: 'field' }, h('span', {}, 'Colour'), colors)),
    buttons: [{ label: 'Remove', value: 'remove' }, { label: 'Cancel', value: false }, { label: 'OK', value: true, primary: true }],
  });
  if (answer === 'remove') remove = true;
  if (remove) { edit('Remove marker', (p) => ops.removeMarker(p, { id })); return; }
  if (!answer) return;
  const color = (colors.querySelector('input:checked') || {}).value || m.color;
  edit('Change marker', (p) => ops.setMarker(p, { id, patch: { name: name.value, color } }));
}

export async function speedDialog(ids, current) {
  const v = await formDialog({
    title: 'Change the speed',
    fields: [
      { name: 'speed', label: 'Speed in per cent (100 is normal, 50 half speed, 200 double)', type: 'number', value: current, min: 10, max: 1000, step: 5 },
      { name: 'ripple', label: 'Move the later clips on the track along', type: 'checkbox', value: true },
      { type: 'info', text: 'The same part of the source is kept, so a slower clip gets longer. Sound changes pitch with speed.' },
    ],
    validate: (x) => (x.speed >= 10 && x.speed <= 1000 ? null : 'Speed goes from 10 to 1000 per cent.'),
  });
  if (v) edit('Change speed', (p) => ops.setSpeed(p, { ids, speed: v.speed, ripple: v.ripple }));
}

export async function gotoDialog(current) {
  const rate = app.project.settings.fps;
  const v = await formDialog({
    title: 'Go to a time',
    okLabel: 'Go',
    fields: [{ name: 'time', label: 'Hours:minutes:seconds:frames (or just a number of frames)', type: 'text', value: timecode(current, rate) }],
    validate: (x) => (parseTimecode(x.time, rate) == null ? 'That is not a time. Write it like 00:01:23:10.' : null),
  });
  return v ? parseTimecode(v.time, rate) : null;
}

const mac = /Mac/i.test(navigator.platform);
const MOD = mac ? '⌘' : 'Ctrl+';
export function shortcutsDialog() {
  const groups = [
    ['Playing', [['Space', 'Play or pause'], ['L', 'Play; again for double speed'], ['K', 'Pause'], ['J', 'Play backwards; again for double speed'], ['← →', 'One frame back or on'], ['Shift+← →', 'One second back or on'], ['↑ ↓', 'To the cut before or after'], ['Home End', 'To the start or the end']]],
    ['Marking', [['I', 'Mark the start (in the viewer that is active)'], ['O', 'Mark the end'], ['Alt+X', 'Clear the marks'], ['M', 'Add a marker at the playhead']]],
    ['Editing', [[',', 'Insert the source clip at the playhead'], ['.', 'Put the source clip over the timeline'], [`${MOD}B`, 'Cut the clips under the playhead'], ['Delete', 'Delete the selected clips'], ['Shift+Delete', 'Delete and close the gap'], [`${MOD}D`, 'Add a dissolve to the selected clips'], [`${MOD}T`, 'Add a title'], [`${MOD}C  ${MOD}X  ${MOD}V`, 'Copy, cut, paste'], [`${MOD}A`, 'Select every clip'], [`${MOD}Z`, 'Undo'], [mac ? '⇧⌘Z' : 'Ctrl+Y', 'Redo']]],
    ['Tools', [['V', 'Select and move'], ['B', 'Blade: cut where you click'], ['R', 'Ripple trim: later clips follow'], ['N', 'Roll: move a cut between two clips'], ['Y', 'Slip: change which part of the source shows'], ['U', 'Slide: move a clip between its neighbours'], ['H', 'Hand: drag the timeline'], ['S', 'Snapping on or off'], ['Alt while dragging', 'No snapping for this drag']]],
    ['Looking', [[`${MOD}=  ${MOD}-`, 'Zoom the timeline in or out'], ['Shift+Z', 'Fit the whole timeline'], [`${MOD}S`, 'Save'], [`${MOD}I`, 'Import media'], [`${MOD}E`, 'Export']]],
  ];
  return dialog({
    title: 'Keyboard shortcuts', wide: true,
    content: h('div', {}, groups.map(([name, keys]) => [h('h3', {}, name), h('table', { class: 'keys' }, keys.map(([k, what]) => h('tr', {}, h('td', {}, h('kbd', {}, k)), h('td', {}, what))))])),
    buttons: [{ label: 'Close', value: true, primary: true }],
  });
}

export function aboutDialog(version) {
  const a = app.about || { info: {}, abilities: { decode: {}, encodeVideo: {}, encodeAudio: {} } };
  const yes = (x) => (x ? 'yes' : 'no');
  return dialog({
    title: 'About InSys Video',
    content: h('div', {},
      h('div', { class: 'about' }, h('img', { src: 'vendor/suite/icon.svg', alt: '' }), h('p', {}, h('b', {}, `InSys Video ${version || ''}`)), h('p', {}, 'Edit film on your own computer. Nothing you make leaves it: the app makes no network requests.')),
      h('h3', {}, 'This computer'),
      h('table', { class: 'kv' },
        h('tr', {}, h('td', {}, 'Frames are drawn'), h('td', {}, a.renderer === 'gpu' ? `on the graphics card${a.info.software ? ' (a software stand-in: slow)' : ''}${a.info.vendor ? `, ${a.info.vendor} ${a.info.architecture || ''}` : ''}` : 'without a graphics card (slow)')),
        h('tr', {}, h('td', {}, 'Reads'), h('td', {}, `H.264 ${yes(a.abilities.decode.avc)}, HEVC ${yes(a.abilities.decode.hevc)}, VP9 ${yes(a.abilities.decode.vp9)}, AV1 ${yes(a.abilities.decode.av1)}`)),
        h('tr', {}, h('td', {}, 'Writes'), h('td', {}, `H.264 ${yes(a.abilities.encodeVideo.avc)}, VP9 ${yes(a.abilities.encodeVideo.vp9)}, AV1 ${yes(a.abilities.encodeVideo.av1)}, AAC ${yes(a.abilities.encodeAudio.aac)}, Opus ${yes(a.abilities.encodeAudio.opus)}`))),
      h('h3', {}, 'Made with'),
      h('p', {}, 'Mediabunny (Mozilla Public License 2.0) reads and writes the film files; fflate (MIT) packs the project file. Their licences are inside the app.')),
    buttons: [{ label: 'Close', value: true, primary: true }],
  });
}

/** Measure how fast this computer draws the timeline from the playhead on, and say what that means. */
export async function performanceDialog() {
  const end = timelineEnd(app.project);
  if (!(end > 0)) { toast('Put a clip on the timeline first; the check plays a piece of it.'); return; }
  const s = app.project.settings, need = fpsOf(s.fps);
  const text = h('p', {}, 'Measuring…');
  const rows = h('table', { class: 'kv' });
  let stop = false;
  const shown = dialog({ title: 'Performance check', content: h('div', {}, text, rows), buttons: [{ label: 'Close', value: true, primary: true }] }).then(() => { stop = true; });
  const measure = async (scale, proxies) => {
    app.engine.send('setOptions', { proxies });
    const w = even(s.width * scale), hgt = even(s.height * scale);
    const from = Math.min(app.playhead, Math.max(0, end - 60)), n = Math.min(60, end - from);
    await app.engine.call('exact', { frame: from, width: w, height: hgt });       // the first frame opens the files
    const t0 = performance.now();
    let done = 0;
    for (let f = from + 1; f < from + n && !stop && performance.now() - t0 < 6000; f++) { await app.engine.call('exact', { frame: f, width: w, height: hgt }); done++; }
    return done ? done / ((performance.now() - t0) / 1000) : 0;
  };
  const add = (label, rate) => rows.append(h('tr', {}, h('td', {}, label), h('td', {}, rate ? `${rate.toFixed(1)} frames a second${rate >= need ? ', smooth' : rate >= need * 0.6 ? ', nearly smooth' : ', too slow to play smoothly'}` : 'not measured')));
  try {
    const full = await measure(1, false); add(`Full size (${s.width} × ${s.height})`, full);
    const half = stop ? 0 : await measure(0.5, false); add('Half size', half);
    const hasProxy = [...app.runtime.values()].some((r) => r.proxy === 'ready');
    const prox = hasProxy && !stop ? await measure(0.5, true) : 0;
    if (hasProxy) add('Half size with proxies', prox);
    const a = app.about;
    text.textContent = `The project plays at ${rateLabel(s.fps)} frames a second. ${full >= need ? 'This computer draws it at full size in time.' : half >= need ? 'This computer keeps up at half size: the viewer drops to it while playing when needed.' : hasProxy && prox >= need ? 'With proxies it plays smoothly: turn on "Use proxies for playback" in the View menu.' : 'This piece is too heavy to play smoothly here. Make proxies (right-click a film in Media) and turn on "Use proxies for playback". Exports are not affected.'} ${a.renderer === 'gpu' && !a.info.software ? '' : 'Frames are being drawn without a real graphics card, which is slow.'}`;
  } catch (err) { text.textContent = `The check could not finish: ${err.message}`; } finally { app.engine.send('setOptions', { proxies: app.options.proxies }); }
  await shown;
}
