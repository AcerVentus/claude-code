// The side panels: Media (the bin), Titles and Transitions at the left; the settings of whatever
// is selected at the right.
import { app, on, emit, edit, selectedClips } from './state.js';
import { mediaById, BLEND_MODES, BLEND_LABELS, TRANSITIONS, DIRECTIONS, TITLE_DEFAULTS, withLinked, findClip, clipEnd } from './core/model.js';
import * as ops from './core/ops.js';
import { clock, rateLabel, fpsOf, timecode } from './core/time.js';
import { h, showMenu } from './ui.js';
import { icon, applyIcons } from './icons.js';

const $ = (id) => document.getElementById(id);
let run = () => {};
const seconds = (frames) => Math.round((frames / fpsOf(app.project.settings.fps)) * 100) / 100;
const frames = (secs) => Math.max(0, Math.round(secs * fpsOf(app.project.settings.fps)));

// ---- Media ---------------------------------------------------------------------------------------
function describe(m) {
  if (m.kind === 'image') return `Picture · ${m.video.width} × ${m.video.height}`;
  if (m.kind === 'audio') return `Sound · ${clock(m.duration)}`;
  return `${clock(m.duration)} · ${m.video.width} × ${m.video.height}${m.video.fps ? ` · ${Math.round(m.video.fps * 100) / 100} fps` : ''}`;
}
function drawBin() {
  const list = $('binList'), q = $('binSearch').value.trim().toLowerCase();
  const media = app.project.media.filter((m) => !q || m.name.toLowerCase().includes(q));
  if (!app.project.media.length) {
    list.replaceChildren(h('div', { class: 'binempty' }, 'Bring in video, sound or pictures to begin. You can also drop files on the window.', h('br'), h('button', { dataset: { action: 'import' } }, 'Import media…')));
    return;
  }
  if (!media.length) { list.replaceChildren(h('div', { class: 'binempty' }, `Nothing in Media is called "${$('binSearch').value.trim()}".`)); return; }
  list.replaceChildren(...media.map((m) => {
    const r = app.runtime.get(m.id) || { status: 'missing' };
    const th = h('div', { class: 'th' });
    if (r.thumbUrl) th.append(h('img', { src: r.thumbUrl, alt: '', draggable: false })); else th.innerHTML = icon(m.kind === 'audio' ? 'wave' : m.kind === 'image' ? 'image' : 'film');
    return h('div', { class: `binitem${app.binSelection === m.id ? ' sel' : ''}`, role: 'option', 'aria-selected': String(app.binSelection === m.id), draggable: r.status === 'ready', dataset: { media: m.id }, title: m.path || m.name },
      th,
      h('div', { class: 'meta' },
        h('div', { class: 'nm' }, m.name),
        h('div', { class: 'sub' }, describe(m),
          r.status === 'missing' ? h('span', { class: 'badge bad', title: 'This file was not found where the project expects it' }, 'missing') : null,
          r.status === 'loading' ? h('span', { class: 'badge' }, 'reading') : null,
          r.proxy === 'ready' ? h('span', { class: 'badge px', title: 'A small copy for smooth playing is ready' }, 'proxy') : null,
          r.proxy === 'making' ? h('span', { class: 'badge' }, 'making proxy') : null,
          r.problems && r.problems.length ? h('span', { class: 'badge bad', title: r.problems.join(' ') }, '!') : null)));
  }));
}
function binMenu(e) {
  const item = e.target.closest('.binitem');
  if (!item) return;
  e.preventDefault();
  const id = item.dataset.media, m = mediaById(app.project, id), r = app.runtime.get(id) || {};
  run('bin-select', id);
  showMenu({ x: e.clientX, y: e.clientY }, [
    { label: 'Insert at the playhead', hint: ',', disabled: r.status !== 'ready', fn: () => run('insert') },
    { label: 'Put over the timeline at the playhead', hint: '.', disabled: r.status !== 'ready', fn: () => run('overwrite') },
    { label: 'Add at the end of the timeline', disabled: r.status !== 'ready', fn: () => run('append') }, '-',
    { label: r.proxy === 'ready' ? 'A proxy is ready' : 'Make a proxy for smooth playing', disabled: m.kind !== 'video' || r.status !== 'ready' || r.proxy !== 'none', fn: () => run('make-proxy', id) },
    { label: 'Find this file…', fn: () => run('relink') },
    { label: 'Show the file in its folder', disabled: !m.path || !window.insysNative, fn: () => window.insysNative.showInFolder(m.path) }, '-',
    { label: 'Remove from the project', fn: () => run('remove-media', id) },
  ]);
}

// ---- Titles and Transitions ------------------------------------------------------------------------
const TITLE_PRESETS = [
  { id: 'title', name: 'Title', note: 'Large, in the middle', title: { text: 'Title', size: 120 }, y: 0 },
  { id: 'lower', name: 'Lower third', note: 'A name over a band, lower left', title: { text: 'Name\nWhat they do', size: 56, align: 'left', boxOpacity: 65, weight: 600 }, y: 0.32 },
  { id: 'caption', name: 'Caption', note: 'Outlined words at the bottom', title: { text: 'Caption', size: 54, outlineWidth: 4, weight: 600 }, y: 0.38 },
  { id: 'credits', name: 'Credits', note: 'Several lines, smaller', title: { text: 'Directed by\nName\n\nEdited by\nName', size: 48, weight: 400, lineHeight: 1.4 }, y: 0 },
];
export const titlePreset = (id) => TITLE_PRESETS.find((p) => p.id === id) || TITLE_PRESETS[0];
const TRANSITION_LIST = [
  { id: 'dissolve', name: 'Cross dissolve', note: 'One picture fades into the next', icon: 'dissolve', t: { type: 'dissolve' } },
  { id: 'dip-black', name: 'Dip to black', note: 'Out to black, then in', icon: 'dip', t: { type: 'dip', color: '#000000' } },
  { id: 'dip-white', name: 'Dip to white', note: 'Out to white, then in', icon: 'dip', t: { type: 'dip', color: '#ffffff' } },
  ...DIRECTIONS.map((dir) => ({ id: `wipe-${dir}`, name: `Wipe ${dir}`, note: 'The new picture uncovers the old', icon: 'wipe', t: { type: 'wipe', dir } })),
  ...DIRECTIONS.map((dir) => ({ id: `push-${dir}`, name: `Push ${dir}`, note: 'The new picture pushes the old out', icon: 'push', t: { type: 'push', dir } })),
];
export const transitionPreset = (id) => (TRANSITION_LIST.find((p) => p.id === id) || TRANSITION_LIST[0]).t;
function drawPresets() {
  $('titlesPane').replaceChildren(h('div', { class: 'pane' },
    h('h3', {}, 'Add a title at the playhead'),
    TITLE_PRESETS.map((p) => h('button', { class: 'preset', dataset: { title: p.id }, innerHTML: icon('text') }, h('span', {}, h('b', {}, p.name), h('small', {}, p.note)))),
    h('p', { class: 'hint' }, 'A title goes on the highest video track that is free there. Change its words, font and colour at the right.')));
  $('transPane').replaceChildren(h('div', { class: 'pane' },
    h('h3', {}, 'Add to the selected clips'),
    h('div', { class: 'row' }, h('label', { for: 'transWhere' }, 'Where'), h('select', { id: 'transWhere' }, h('option', { value: 'in' }, 'At the start'), h('option', { value: 'out' }, 'At the end'))),
    h('div', { class: 'row' }, h('label', { for: 'transLength' }, 'Length'), h('input', { id: 'transLength', type: 'number', min: 0.04, max: 30, step: 0.1, value: 1 }), h('span', { class: 'unit' }, 's')),
    TRANSITION_LIST.map((p) => h('button', { class: 'preset', dataset: { transition: p.id }, innerHTML: icon(p.icon) }, h('span', {}, h('b', {}, p.name), h('small', {}, p.note)))),
    h('p', { class: 'hint' }, 'Where two clips touch, a transition at the start of the second runs across the cut. On a sound clip any of these makes a crossfade.')));
}

// ---- the settings of the selection -------------------------------------------------------------------
// Each field knows how to read its value from a clip and what change to make when it is edited.
const num = (label, key, opts = {}) => ({ label, key, kind: 'number', ...opts });
const PICTURE = [
  num('Across', 'x', { step: 1, unit: 'px', hint: 'Moved right (or left, below zero), in pixels of the project' }),
  num('Down', 'y', { step: 1, unit: 'px', hint: 'Moved down (or up, below zero), in pixels of the project' }),
  num('Size', 'scale', { min: 1, max: 2000, step: 1, unit: '%' }),
  num('Turn', 'rotation', { min: -3600, max: 3600, step: 1, unit: '°' }),
  num('Opacity', 'opacity', { min: 0, max: 100, step: 1, unit: '%', slider: true }),
  { label: 'Blend', key: 'blend', kind: 'select', options: BLEND_MODES.map((b) => [b, BLEND_LABELS[b]]), hint: 'How this clip mixes with the tracks under it' },
];
const CROP = [num('Left', 'cropL', { min: 0, max: 95, unit: '%' }), num('Right', 'cropR', { min: 0, max: 95, unit: '%' }), num('Top', 'cropT', { min: 0, max: 95, unit: '%' }), num('Bottom', 'cropB', { min: 0, max: 95, unit: '%' })];
const SOUND = [
  num('Level', 'gainDb', { min: -60, max: 24, step: 0.5, unit: 'dB', slider: true }),
  num('Left–right', 'pan', { min: -100, max: 100, step: 1, slider: true, hint: 'Balance: -100 is all left, 100 all right' }),
  num('Fade in', 'fadeIn', { min: 0, step: 0.1, unit: 's', time: true }),
  num('Fade out', 'fadeOut', { min: 0, step: 0.1, unit: 's', time: true }),
];
const FONTS = ['Helvetica Neue, Helvetica, Arial, sans-serif', 'Arial, Helvetica, sans-serif', 'Georgia, Times New Roman, serif', 'Times New Roman, Times, serif', 'Verdana, Geneva, sans-serif', 'Trebuchet MS, sans-serif', 'Courier New, Courier, monospace', 'Impact, Haettenschweiler, sans-serif', 'Segoe UI, sans-serif', 'system-ui, sans-serif'];
const TITLE = [
  { label: 'Font', key: 'font', kind: 'select', options: FONTS.map((f) => [f, f.split(',')[0]]) },
  num('Size', 'size', { min: 8, max: 600, step: 1, unit: 'px' }),
  { label: 'Weight', key: 'weight', kind: 'select', options: [[400, 'Regular'], [600, 'Semibold'], [700, 'Bold'], [900, 'Black']], number: true },
  { label: 'Slanted', key: 'italic', kind: 'check' },
  { label: 'Colour', key: 'color', kind: 'color' },
  { label: 'Line up', key: 'align', kind: 'select', options: [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']] },
  num('Line height', 'lineHeight', { min: 0.8, max: 3, step: 0.05 }),
  num('Outline', 'outlineWidth', { min: 0, max: 40, step: 1, unit: 'px' }),
  { label: 'Outline colour', key: 'outlineColor', kind: 'color' },
  num('Band behind', 'boxOpacity', { min: 0, max: 100, step: 5, unit: '%' }),
  { label: 'Band colour', key: 'boxColor', kind: 'color' },
];

const CODEC_NAMES = { avc: 'H.264', hevc: 'H.265 (HEVC)', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', aac: 'AAC', opus: 'Opus', mp3: 'MP3', flac: 'FLAC', vorbis: 'Vorbis', alaw: 'A-law', ulaw: 'µ-law' };
const codecName = (c) => (!c ? 'Unknown' : CODEC_NAMES[c] || (c.startsWith('pcm') ? 'PCM (uncompressed)' : c.toUpperCase()));
let sig = '';            // what the panel was last built for; a change of selection rebuilds it
const fields = [];       // { input, read(), slider }
function control(f, read, write) {
  const id = `f-${f.scope || 'c'}-${f.key}`;
  let input, extra = null;
  if (f.kind === 'select') { input = h('select', { id }, f.options.map(([v, l]) => h('option', { value: String(v) }, l))); input.addEventListener('change', () => write(f.number ? Number(input.value) : input.value)); } else if (f.kind === 'check') { input = h('input', { id, type: 'checkbox' }); input.addEventListener('change', () => write(input.checked)); } else if (f.kind === 'color') { input = h('input', { id, type: 'color' }); input.addEventListener('input', () => write(input.value)); } else {
    input = h('input', { id, type: 'number', min: f.min, max: f.max, step: f.step || 1 });
    const send = (el) => { const v = Number(el.value); if (el.value !== '' && Number.isFinite(v)) write(f.time ? frames(v) : v); };
    input.addEventListener('input', () => send(input));
    if (f.slider) { extra = h('input', { type: 'range', min: f.min, max: f.max, step: f.step || 1, 'aria-label': f.label, tabIndex: -1 }); extra.addEventListener('input', () => { input.value = extra.value; send(extra); }); }
  }
  const get = () => { const v = read(); return f.time ? seconds(v) : v; };
  fields.push({ input, extra, get, kind: f.kind });
  return h('div', { class: 'row', title: f.hint || '' }, h('label', { for: id }, f.label), extra, input, f.unit ? h('span', { class: 'unit' }, f.unit) : null);
}
function syncFields() {
  for (const f of fields) {
    const v = f.get();
    if (f.kind === 'check') { f.input.checked = !!v; continue; }
    if (document.activeElement !== f.input) f.input.value = v == null ? '' : String(v);
    if (f.extra && document.activeElement !== f.extra) f.extra.value = String(v ?? 0);
  }
}
const section = (title, ...children) => [h('h3', {}, title), ...children.filter(Boolean)];

function transitionRows(ids, edge, isAudio) {
  const first = () => { const f = findClip(app.project, ids[0]); return f ? f.clip[edge === 'in' ? 'transIn' : 'transOut'] : null; };
  const set = (patch) => edit('Change transition', (p) => {
    const cur = findClip(p, ids[0]).clip[edge === 'in' ? 'transIn' : 'transOut'];
    const next = patch === null ? null : { ...(cur || { type: isAudio ? 'crossfade' : 'dissolve', duration: Math.round(fpsOf(p.settings.fps)) }), ...patch };
    return ops.setTransition(p, { ids, edge, transition: next });
  }, { key: `trans:${edge}:${ids.join()}` });
  const scope = `t${edge}`;
  const rows = [control({ label: 'Kind', key: 'type', scope, kind: 'select', options: [['none', 'None'], ...(isAudio ? [['crossfade', 'Crossfade']] : TRANSITIONS.map((t) => [t.type, t.label]))] }, () => (first() ? first().type : 'none'), (v) => set(v === 'none' ? null : { type: v }))];
  if (first()) {
    rows.push(control({ label: 'Length', key: 'duration', scope, kind: 'number', min: 0.04, step: 0.1, unit: 's', time: true }, () => (first() ? first().duration : 0), (v) => set({ duration: Math.max(1, v) })));
    if (!isAudio && (first().type === 'wipe' || first().type === 'push')) rows.push(control({ label: 'Towards', key: 'dir', scope, kind: 'select', options: DIRECTIONS.map((d) => [d, d[0].toUpperCase() + d.slice(1)]) }, () => (first() ? first().dir || 'left' : 'left'), (v) => set({ dir: v })));
    if (!isAudio && first().type === 'dip') rows.push(control({ label: 'Through', key: 'color', scope, kind: 'color' }, () => (first() ? first().color || '#000000' : '#000000'), (v) => set({ color: v })));
  }
  return rows;
}

function drawInspector(force = false) {
  const panel = $('inspector');
  const picked = selectedClips();
  const media = !picked.length && app.binSelection ? mediaById(app.project, app.binSelection) : null;
  const tr = (c) => `${c.transIn ? c.transIn.type : '-'}/${c.transOut ? c.transOut.type : '-'}`;
  const next = picked.length ? `clips:${picked.map((x) => `${x.clip.id}:${tr(x.clip)}`).join()}` : media ? `media:${media.id}:${(app.runtime.get(media.id) || {}).status}` : `project:${app.project.settings.width}x${app.project.settings.height}@${rateLabel(app.project.settings.fps)}:${app.project.media.length}`;
  if (!force && next === sig) { syncFields(); return; }
  sig = next;
  fields.length = 0;
  if (!picked.length) {
    const s = app.project.settings;
    const facts = (rows) => h('table', { class: 'facts' }, rows.filter(Boolean).map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v))));
    if (media) {
      const r = app.runtime.get(media.id) || {};
      panel.replaceChildren(h('div', { class: 'head' }, media.name),
        h('div', { class: 'body' }, facts([
          ['Kind', media.kind === 'video' ? 'Film' : media.kind === 'audio' ? 'Sound' : 'Picture'],
          media.kind !== 'image' ? ['Length', clock(media.duration)] : null,
          media.video ? ['Size', `${media.video.width} × ${media.video.height}`] : null,
          media.video && media.video.fps ? ['Frames', `${Math.round(media.video.fps * 1000) / 1000} a second`] : null,
          media.video && media.video.codec ? ['Picture', codecName(media.video.codec)] : null,
          media.audio ? ['Sound', `${codecName(media.audio.codec)} · ${media.audio.sampleRate} Hz · ${media.audio.channels === 1 ? 'mono' : media.audio.channels === 2 ? 'stereo' : `${media.audio.channels} channels`}`] : null,
          media.size ? ['File', `${(media.size / 1048576).toFixed(media.size > 10485760 ? 0 : 1)} MB`] : null,
          media.path ? ['Where', media.path] : null,
          ['State', r.status === 'ready' ? (r.proxy === 'ready' ? 'In place, with a proxy' : 'In place') : r.status === 'loading' ? 'Being read' : 'Not found'],
        ]), r.problems && r.problems.length ? h('p', { class: 'hint' }, r.problems.join(' ')) : null,
        h('p', { class: 'hint' }, 'Drag it onto the timeline, or mark the part to use in the source viewer and press Insert or Overwrite.')));
      return;
    }
    panel.replaceChildren(h('div', { class: 'head' }, 'Project'),
      h('div', { class: 'body' }, facts([['Picture', `${s.width} × ${s.height}`], ['Frames', `${rateLabel(s.fps)} a second`], ['Sound', '48,000 Hz stereo'], ['Media', `${app.project.media.length} ${app.project.media.length === 1 ? 'file' : 'files'}`]]),
        h('p', {}, h('button', { class: 'mini', dataset: { action: 'settings' } }, 'Project settings…')),
        h('p', { class: 'hint' }, 'Select a clip on the timeline to change its position, size, speed, sound and transitions here.')));
    return;
  }
  const ids = picked.map((x) => x.clip.id);
  const pictures = picked.filter((x) => x.clip.type !== 'audio').map((x) => x.clip.id), sounds = picked.filter((x) => x.clip.type === 'audio').map((x) => x.clip.id);
  const titles = picked.filter((x) => x.clip.type === 'title').map((x) => x.clip.id);
  const clipOf = (list) => () => { const f = findClip(app.project, list[0]); return f ? f.clip : null; };
  const firstPicture = clipOf(pictures), firstSound = clipOf(sounds), firstTitle = clipOf(titles), firstAny = clipOf(ids);
  const setter = (list, key, label) => (v) => edit(label, (p) => ops.setClips(p, { ids: list, patch: { [key]: v } }), { key: `set:${key}:${list.join()}`, quiet: true });
  const body = h('div', { class: 'body' });
  const one = picked[0].clip;
  // a film's picture and its sound, selected together, are shown as the one clip they are
  const single = picked.length === 1 || (one.linkId != null && picked.every((x) => x.clip.linkId === one.linkId));
  // the clip itself
  const name = h('input', { id: 'f-c-name', type: 'text', spellcheck: false });
  name.addEventListener('change', () => edit('Rename clip', (p) => ops.setClips(p, { ids, patch: { name: name.value } })));
  fields.push({ input: name, get: () => (firstAny() ? firstAny().name : ''), kind: 'text' });
  body.append(...section('Clip',
    single ? h('div', { class: 'row' }, h('label', { for: 'f-c-name' }, 'Name'), name) : null,
    control({ label: 'Speed', key: 'speed', kind: 'number', min: 10, max: 1000, step: 5, unit: '%', hint: 'How fast the clip plays. 50 is half speed and makes it twice as long.' }, () => (firstAny() ? firstAny().speed : 100),
      (v) => { if (v >= 10 && v <= 1000) edit('Change speed', (p) => ops.setSpeed(p, { ids: withLinked(p, ids), speed: v }), { key: `speed:${ids.join()}`, quiet: true }); }),
    control({ label: 'Switched on', key: 'enabled', kind: 'check' }, () => (firstAny() ? firstAny().enabled : true), setter(ids, 'enabled', 'Switch clip'))));
  if (titles.length) {
    const text = h('textarea', { id: 'f-title-text', spellcheck: true, 'aria-label': 'Words of the title' });
    const setTitle = (key) => (v) => edit('Change title', (p) => ops.setClips(p, { ids: titles, patch: { title: { [key]: v } } }), { key: `title:${key}:${titles.join()}`, quiet: true });
    text.addEventListener('input', () => setTitle('text')(text.value));
    fields.push({ input: text, get: () => (firstTitle() ? firstTitle().title.text : ''), kind: 'text' });
    body.append(...section('Title', text, ...TITLE.map((f) => control({ ...f, scope: 'title' }, () => (firstTitle() ? (firstTitle().title[f.key] ?? TITLE_DEFAULTS[f.key]) : TITLE_DEFAULTS[f.key]), setTitle(f.key)))));
  }
  if (pictures.length) {
    body.append(...section('Picture', ...PICTURE.map((f) => control(f, () => (firstPicture() ? firstPicture()[f.key] : 0), setter(pictures, f.key, 'Change picture'))),
      h('div', { class: 'row' }, h('label', {}, 'Mirror'),
        h('button', { class: 'mini', onclick: () => edit('Mirror', (p) => ops.setClips(p, { ids: pictures, patch: { flipH: !firstPicture().flipH } })) }, 'Left–right'),
        h('button', { class: 'mini', onclick: () => edit('Mirror', (p) => ops.setClips(p, { ids: pictures, patch: { flipV: !firstPicture().flipV } })) }, 'Top–bottom')),
      h('div', { class: 'row' }, h('label', {}, ''), h('button', { class: 'mini', onclick: () => edit('Reset picture', (p) => ops.setClips(p, { ids: pictures, patch: { x: 0, y: 0, scale: 100, rotation: 0, opacity: 100, blend: 'normal', cropL: 0, cropR: 0, cropT: 0, cropB: 0, flipH: false, flipV: false } })) }, 'Reset'))));
    body.append(...section('Crop', ...CROP.map((f) => control(f, () => (firstPicture() ? firstPicture()[f.key] : 0), setter(pictures, f.key, 'Crop')))));
    body.append(...section('Transition at the start', ...transitionRows(pictures, 'in', false)));
    body.append(...section('Transition at the end', ...transitionRows(pictures, 'out', false)));
  }
  if (sounds.length) {
    body.append(...section('Sound', ...SOUND.map((f) => control({ ...f, scope: 'snd' }, () => (firstSound() ? firstSound()[f.key] : 0), setter(sounds, f.key, 'Change sound'))),
      control({ label: 'Silent', key: 'muted', scope: 'snd', kind: 'check' }, () => (firstSound() ? firstSound().muted : false), setter(sounds, 'muted', 'Silence clip'))));
    if (!pictures.length) {
      body.append(...section('Crossfade at the start', ...transitionRows(sounds, 'in', true)));
      body.append(...section('Crossfade at the end', ...transitionRows(sounds, 'out', true)));
    }
  }
  const fpsNow = app.project.settings.fps;
  panel.replaceChildren(
    h('div', { class: 'head' }, single ? one.name || 'Clip' : `${picked.length} clips`, h('small', {}, single ? `${timecode(one.start, fpsNow)} to ${timecode(clipEnd(one), fpsNow)}` : '')),
    body);
  syncFields();
}

export function initPanels(options) {
  run = options.run;
  drawPresets();
  applyIcons($('sidebar'));
  for (const tab of document.querySelectorAll('#sidebar .tab')) {
    tab.addEventListener('click', () => {
      for (const t of document.querySelectorAll('#sidebar .tab')) { t.classList.toggle('active', t === tab); $(t.dataset.pane).hidden = t !== tab; }
    });
  }
  const list = $('binList');
  list.addEventListener('click', (e) => { const item = e.target.closest('.binitem'); if (item) run('bin-select', item.dataset.media); });
  list.addEventListener('dblclick', (e) => { const item = e.target.closest('.binitem'); if (item) run('append'); });
  list.addEventListener('contextmenu', binMenu);
  list.addEventListener('dragstart', (e) => {
    const item = e.target.closest('.binitem');
    if (!item) return;
    e.dataTransfer.setData('application/x-insys-media', item.dataset.media);
    e.dataTransfer.effectAllowed = 'copy';
    run('bin-select', item.dataset.media);
  });
  $('binSearch').addEventListener('input', drawBin);
  $('titlesPane').addEventListener('click', (e) => { const b = e.target.closest('[data-title]'); if (b) run('title', b.dataset.title); });
  $('transPane').addEventListener('click', (e) => {
    const b = e.target.closest('[data-transition]');
    if (b) run('apply-transition', { preset: b.dataset.transition, edge: $('transWhere').value, seconds: Number($('transLength').value) || 1 });
  });
  on('project', () => { drawBin(); drawInspector(); });
  on('media', () => { drawBin(); drawInspector(); });
  on('bin', () => { drawBin(); drawInspector(); });
  on('selection', () => drawInspector());
  drawBin();
  drawInspector(true);
}
