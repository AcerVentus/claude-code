// The engine: everything heavy, off the window's own thread. It reads footage, draws frames,
// mixes sound and writes exports. The window talks to it through engine/client.js.
import { Output, Mp4OutputFormat, WebMOutputFormat, WavOutputFormat, StreamTarget, VideoSampleSource, AudioSampleSource, VideoSample, AudioSample, Conversion, Input, ALL_FORMATS, UrlSource, BlobSource, BufferSource, canEncodeVideo, canEncodeAudio } from '../../vendor/mediabunny.js';
import { planFrame, planAudio } from '../core/plan.js';
import { mixSegment, sourceWindow, limit } from '../core/mix.js';
import { timelineEnd, mediaById } from '../core/model.js';
import { frameToSample, frameToMicros, fpsOf, SAMPLE_RATE } from '../core/time.js';
import { rgbaToI420, i420Layout, EXPORT_COLOR } from '../core/yuv.js';
import { GpuRenderer } from './gpu.js';
import { CpuRenderer } from './cpu.js';
import { MediaReader, probe, readStill, thumbnail, waveform, BLOCK_SECONDS, plain, ownColours } from './media.js';
import { drawTitle } from './titles.js';

const CACHE_BYTES = 640 * 1024 * 1024;     // pictures kept ready: frames just shown, stills, titles
const READERS_PER_FILE = 3;
const CHUNK = 4800;                         // sound is mixed a tenth of a second at a time
const AHEAD = SAMPLE_RATE * 0.6;            // and kept this far ahead of what is heard
const OFFLINE_COLOR = '#5c1f24';            // shown in place of footage that cannot be found

let renderer = null, cpu = null;
const projects = new Map();   // 'timeline' -> the project being edited, 'source' -> the clip in the source viewer as a tiny project
const media = new Map();          // media id -> { source, info, proxy: { source, info } | null, still, missing }
let useProxies = false;
const post = (message, transfer) => self.postMessage(message, transfer || []);

// ---- pictures kept ready ----------------------------------------------------------------------
class PictureCache {
  constructor(owner, budget) { this.owner = owner; this.budget = budget; this.map = new Map(); this.bytes = 0; }
  get(key) { const v = this.map.get(key); if (v) { this.map.delete(key); this.map.set(key, v); } return v || null; }
  put(key, source) {
    const old = this.map.get(key);
    if (old) { this.bytes -= old.bytes; this.owner.release(old); this.map.delete(key); }
    this.map.set(key, source); this.bytes += source.bytes;
    for (const [k, v] of this.map) { if (this.bytes <= this.budget || this.map.size <= 4) break; if (k === key) continue; this.map.delete(k); this.bytes -= v.bytes; this.owner.release(v); }
    return source;
  }
  drop(prefix) { for (const [k, v] of this.map) if (k.startsWith(prefix)) { this.map.delete(k); this.bytes -= v.bytes; this.owner.release(v); } }
  clear() { this.drop(''); }
}

/** Everything one stream of drawing needs: the renderer, its ready pictures and its open files. */
class Stage {
  constructor(owner, { proxies = false, budget = CACHE_BYTES, exact = false } = {}) {
    this.renderer = owner; this.proxies = proxies;
    this.exact = exact;           // frames of film are taken the exact way (see sourceFromFrame in gpu.js)
    this.cache = new PictureCache(owner, budget);
    this.readers = new Map();     // media id (+ "#proxy") -> [MediaReader]
    this.clock = 0;
  }
  #entry(mediaId) {
    const m = media.get(mediaId);
    if (!m || m.missing) return null;
    const proxy = this.proxies && m.proxy ? m.proxy : null;
    return { key: proxy ? `${mediaId}#proxy` : mediaId, source: proxy ? proxy.source : m.source, info: proxy ? proxy.info : m.info, still: m.info.kind === 'image' };
  }
  /** A reader of a file that is at, or just before, the moment wanted; else a spare one; else the one used longest ago. */
  #reader(entry, seconds, busy) {
    let list = this.readers.get(entry.key);
    if (!list) { list = []; this.readers.set(entry.key, list); }
    const free = list.filter((r) => !busy.has(r));
    let pick = free.find((r) => r.current && seconds + r.tolerance >= r.current.timestamp && seconds - r.current.timestamp < 0.75);
    if (!pick && list.length < READERS_PER_FILE) { pick = new MediaReader(entry.key, entry.source, entry.info); list.push(pick); }
    if (!pick) pick = free.sort((a, b) => a.used - b.used)[0];
    if (!pick) return null;
    pick.used = ++this.clock;
    busy.add(pick);
    return pick;
  }
  async pictureOf(part, plan, busy) {
    if (part.kind === 'title') {
      const key = `title:${plan.width}x${plan.height}:${JSON.stringify(part.title)}`;
      return this.cache.get(key) || this.cache.put(key, this.renderer.sourceFromBytes(plan.width, plan.height, drawTitle(part.title, plan.width, plan.height)));
    }
    const entry = this.#entry(part.mediaId);
    if (!entry) return null;
    if (entry.still) {
      const key = `still:${part.mediaId}`;
      const have = this.cache.get(key);
      if (have) return have;
      const m = media.get(part.mediaId);
      if (!m.still) m.still = readStill(m.source);
      const still = await m.still;
      return this.cache.get(key) || this.cache.put(key, this.renderer.sourceFromBytes(still.w, still.h, still.data));
    }
    if (!entry.info.video) return null;
    const reader = this.#reader(entry, part.time, busy);
    if (!reader) return null;
    const sample = await reader.frameAt(part.time);
    if (!sample) return null;
    const key = `frame:${entry.key}@${sample.timestamp}`;
    const have = this.cache.get(key);
    if (have) return have;
    const frame = await ownColours(sample.toVideoFrame());
    try { return this.cache.put(key, await this.renderer.sourceFromFrame(frame, sample.rotation || 0, { exact: this.exact })); } finally { frame.close(); }
  }
  /** Get a file ready at a moment that is coming up, so a cut to it plays without a pause. */
  warm(part) {
    const entry = this.#entry(part.mediaId);
    if (!entry || entry.still || !entry.info.video) return;
    const reader = this.#reader(entry, part.time, new Set());
    if (reader) reader.frameAt(part.time).catch(() => {});
  }
  /** Draw a plan. Footage that cannot be found shows as a dark red sheet, so a gap is never mistaken for black. */
  async draw(plan, width, height) {
    const busy = new Set(), pictures = new Map();
    const parts = plan.layers.flatMap((l) => l.parts).filter((p) => p.kind !== 'solid');
    await Promise.all(parts.map(async (part) => {
      try { pictures.set(part, await this.pictureOf(part, plan, busy)); } catch (err) { pictures.set(part, null); note(`A frame of "${nameOf(part.mediaId)}" could not be read: ${plain(err)}`); }
    }));
    const shown = {
      ...plan,
      layers: plan.layers.map((l) => ({ ...l, parts: l.parts.map((p) => (p.kind === 'media' && !pictures.get(p) && isMissing(p.mediaId) ? { ...p, kind: 'solid', color: OFFLINE_COLOR, x: 0, y: 0, scale: 1, rotation: 0, cropL: 0, cropT: 0, cropR: 0, cropB: 0 } : p)) })),
    };
    const lookup = new Map();
    shown.layers.forEach((l, i) => l.parts.forEach((p, j) => lookup.set(p, pictures.get(plan.layers[i].parts[j]))));
    return this.renderer.render(shown, width, height, (part) => lookup.get(part) || null);
  }
  dropMedia(mediaId) {
    for (const key of [mediaId, `${mediaId}#proxy`]) {
      for (const r of this.readers.get(key) || []) r.dispose();
      this.readers.delete(key);
      this.cache.drop(`frame:${key}@`);
    }
    this.cache.drop(`still:${mediaId}`);
  }
  async dispose() {
    for (const list of this.readers.values()) for (const r of list) await r.dispose();
    this.readers.clear();
    this.cache.clear();
  }
}
const nameOf = (id) => { const p = projects.get('timeline'); const m = p && mediaById(p, id); return m ? m.name : id; };
const isMissing = (id) => { const m = media.get(id); return !m || m.missing || (m.info.kind === 'video' && !m.info.video); };
let lastNote = '', lastNoteAt = 0;
function note(text) {
  if (text === lastNote && performance.now() - lastNoteAt < 5000) return;
  lastNote = text; lastNoteAt = performance.now();
  post({ event: 'note', text });
}

// One drawing at a time on the graphics card, whoever asks (the viewers, an export, a test).
let drawing = Promise.resolve();
const inTurn = (fn) => { const run = drawing.then(fn, fn); drawing = run.catch(() => {}); return run; };

let stage = null;      // the stage the viewers draw on

// ---- the viewers ------------------------------------------------------------------------------
const wanted = new Map();   // view -> the newest request; older ones are dropped unanswered
let showing = false;
const warmed = new Set();
async function showLoop() {
  if (showing) return;
  showing = true;
  try {
    while (wanted.size) {
      const [view, req] = wanted.entries().next().value;
      wanted.delete(view);
      const started = performance.now();
      try {
        const proj = projects.get(req.view);
        if (!proj) throw new Error('Nothing to show.');
        const plan = planFrame(proj, req.frame);
        const pixels = await inTurn(() => stage.draw(plan, req.width, req.height));
        post({ event: 'frame', view, token: req.token, frame: req.frame, width: req.width, height: req.height, pixels, ms: performance.now() - started }, [pixels.buffer]);
        if (req.playing) warmAhead(proj, req.frame);
      } catch (err) { post({ event: 'frame', view, token: req.token, frame: req.frame, error: plain(err) }); }
    }
  } finally { showing = false; }
}
/** While playing, look half a second ahead; a clip that is about to appear has its file opened at its first frame. */
function warmAhead(project, frame) {
  const span = Math.max(4, Math.round(fpsOf(project.settings.fps) / 2));
  const now = new Set(planFrame(project, frame).layers.flatMap((l) => l.parts).map((p) => p.clipId));
  const soon = planFrame(project, frame + span).layers.flatMap((l) => l.parts).filter((p) => p.kind === 'media' && !p.still && !now.has(p.clipId) && !warmed.has(p.clipId));
  for (const part of soon) {
    warmed.add(part.clipId);
    // the first frame at which this clip shows
    let first = part;
    for (let f = frame + span - 1; f > frame; f--) { const p = planFrame(project, f).layers.flatMap((l) => l.parts).find((x) => x.clipId === part.clipId); if (!p) break; first = p; }
    stage.warm(first);
  }
}

// ---- sound ------------------------------------------------------------------------------------
const soundReaders = new Map();   // media id -> MediaReader (always the original file, never a proxy)
function soundReader(mediaId, map = soundReaders) {
  const m = media.get(mediaId);
  if (!m || m.missing || !m.info.audio) return null;
  let r = map.get(mediaId);
  if (!r) { r = new MediaReader(mediaId, m.source, m.info); map.set(mediaId, r); }
  return r;
}
/** The mix of the timeline between two samples: { left, right }. */
async function mixRange(proj, from, to, readers = soundReaders) {
  const left = new Float32Array(to - from), right = new Float32Array(to - from);
  for (const seg of planAudio(proj, from, to)) {
    const reader = soundReader(seg.mediaId, readers);
    if (!reader) continue;
    const [a, b] = sourceWindow(seg, from, to);
    if (!(b > a)) continue;
    const first = Math.floor(a / BLOCK_SECONDS), last = Math.floor(Math.max(a, b - 1e-9) / BLOCK_SECONDS);
    for (let n = first; n <= last; n++) {
      let block = null;
      try { block = await reader.audioBlock(n); } catch (err) { note(`The sound of "${nameOf(seg.mediaId)}" could not be read: ${plain(err)}`); }
      if (block) mixSegment(left, right, from, seg, block);
    }
  }
  limit(left); limit(right);
  return { left, right };
}
let soundPort = null, soundRun = 0, heard = 0;
async function soundLoop(run, start, view) {
  let at = start;
  heard = start;
  while (run === soundRun && soundPort) {
    if (at - heard > AHEAD) { await new Promise((r) => setTimeout(r, 15)); continue; }
    const project = projects.get(view);
    if (!project) return;
    const { left, right } = await mixRange(project, at, at + CHUNK);
    if (run !== soundRun || !soundPort) return;
    soundPort.postMessage({ type: 'chunk', run, at, left, right }, [left.buffer, right.buffer]);
    at += CHUNK;
  }
}

// ---- files written a piece at a time ------------------------------------------------------------
// The window does the writing (to disk in the desktop app, to memory in a browser); each piece is
// sent to it and the next one waits until the window says the last is written.
let nextStream = 1;
const waiting = new Map();   // "stream:seq" -> resolve
function fileTarget(stream) {
  let seq = 0;
  const writable = new WritableStream({
    write(chunk) {
      const key = `${stream}:${++seq}`;
      return new Promise((resolve, reject) => {
        waiting.set(key, { resolve, reject });
        const data = chunk.data.slice();
        post({ event: 'write', stream, seq, position: chunk.position, data }, [data.buffer]);
      });
    },
  });
  return new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 });
}

// ---- export -----------------------------------------------------------------------------------
let exporting = null;
async function exportFilm(job, stream) {
  const proj = job.project;
  const fps = proj.settings.fps;
  const from = Math.max(0, job.from | 0), to = Math.min(job.to ?? timelineEnd(proj), timelineEnd(proj));
  if (!(to > from)) throw new Error('There is nothing on the timeline to export.');
  const total = to - from;
  const withPicture = job.container !== 'wav', withSound = job.sound !== false;
  const width = job.width, height = job.height;
  const state = { cancelled: false };
  exporting = state;
  const format = job.container === 'webm' ? new WebMOutputFormat() : job.container === 'wav' ? new WavOutputFormat() : new Mp4OutputFormat({ fastStart: false });
  const output = new Output({ format, target: fileTarget(stream) });
  let videoSource = null, audioSource = null;
  if (withPicture) {
    videoSource = new VideoSampleSource({ codec: job.videoCodec, bitrate: job.videoBitrate, keyFrameInterval: 2, latencyMode: 'quality' });
    output.addVideoTrack(videoSource, { frameRate: fpsOf(fps) });
  }
  if (withSound) {
    audioSource = new AudioSampleSource(job.audioCodec.startsWith('pcm') ? { codec: job.audioCodec } : { codec: job.audioCodec, bitrate: job.audioBitrate });
    output.addAudioTrack(audioSource);
  }
  // an export reads the original files with readers of its own, in order, and never a proxy
  const own = new Stage(renderer || cpu, { proxies: false, budget: 256 * 1024 * 1024, exact: true });
  const ownSound = new Map();
  const started = performance.now();
  try {
    await output.start();
    const firstSample = frameToSample(from, fps), lastSample = frameToSample(to, fps);
    let soundAt = firstSample;
    const soundUpTo = async (limitSample) => {
      while (audioSource && soundAt < limitSample) {
        const end = Math.min(limitSample, soundAt + SAMPLE_RATE / 2);
        const { left, right } = await mixRange(proj, soundAt, end, ownSound);
        const data = new Float32Array(left.length * 2);
        for (let i = 0; i < left.length; i++) { data[i * 2] = left[i]; data[i * 2 + 1] = right[i]; }
        const sample = new AudioSample({ data, format: 'f32', numberOfChannels: 2, sampleRate: SAMPLE_RATE, timestamp: (soundAt - firstSample) / SAMPLE_RATE });
        await audioSource.add(sample);
        sample.close();
        soundAt = end;
        if (state.cancelled) return;
      }
    };
    if (withPicture) {
      let last = 0;
      const yuv = new Uint8Array(width * height * 1.5);      // one buffer, used again for every frame (the frame copies it)
      for (let f = from; f < to; f++) {
        if (state.cancelled) break;
        const pixels = await inTurn(() => own.draw(planFrame(proj, f), width, height));
        const frame = new VideoFrame(rgbaToI420(pixels, width, height, yuv), {
          format: 'I420', codedWidth: width, codedHeight: height, layout: i420Layout(width, height), colorSpace: EXPORT_COLOR,
          timestamp: frameToMicros(f - from, fps), duration: frameToMicros(f - from + 1, fps) - frameToMicros(f - from, fps),
        });
        const sample = new VideoSample(frame);
        await videoSource.add(sample);
        sample.close();
        // sound is added alongside, a little at a time, so the file is laid out for smooth playing
        await soundUpTo(Math.min(lastSample, frameToSample(f + 1, fps)));
        const now = performance.now();
        if (now - last > 200 || f === to - 1) { last = now; post({ event: 'progress', stream, done: f - from + 1, total, seconds: (now - started) / 1000 }); }
      }
    } else {
      while (soundAt < lastSample && !state.cancelled) {
        await soundUpTo(Math.min(lastSample, soundAt + SAMPLE_RATE * 2));
        post({ event: 'progress', stream, done: Math.round(((soundAt - firstSample) / (lastSample - firstSample)) * total), total, seconds: (performance.now() - started) / 1000 });
      }
    }
    if (state.cancelled) { await output.cancel(); return { cancelled: true }; }
    if (audioSource) await soundUpTo(lastSample);
    await output.finalize();
    return { cancelled: false, frames: total, seconds: (performance.now() - started) / 1000, duration: total / fpsOf(fps) };
  } catch (err) {
    try { await output.cancel(); } catch { /* already stopped */ }
    throw err;
  } finally {
    exporting = null;
    await own.dispose();
    for (const r of ownSound.values()) await r.dispose();
  }
}

// ---- proxies ----------------------------------------------------------------------------------
// A proxy is a small, easy-to-decode copy of a film, used for playing only. Exports never use it.
let proxying = null;
async function makeProxy(mediaId, stream) {
  const m = media.get(mediaId);
  if (!m || m.missing || !m.info.video) throw new Error('This file has no picture to make a proxy from.');
  const src = m.source;
  const input = new Input({ formats: ALL_FORMATS, source: src.blob ? new BlobSource(src.blob) : src.bytes ? new BufferSource(src.bytes) : new UrlSource(src.url) });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: fileTarget(stream) });
  const small = Math.min(540, m.info.video.height);
  // H.264 where this computer can write it (nearly all can); VP9 otherwise
  const proxyCodec = (await canEncodeVideo('avc', { width: 960, height: 540, bitrate: 3e6 }).catch(() => false)) ? 'avc' : 'vp9';
  const conversion = await Conversion.init({
    input, output,
    video: { height: small % 2 ? small - 1 : small, fit: 'contain', codec: proxyCodec, bitrate: 3_000_000, keyFrameInterval: 0.5, forceTranscode: true },
    audio: { discard: true },
  });
  if (!conversion.isValid) { input.dispose(); throw new Error('A proxy could not be made for this file on this computer.'); }
  const state = { conversion, cancelled: false };
  proxying = state;
  let last = 0;
  conversion.onProgress = (p) => { const now = performance.now(); if (now - last > 250) { last = now; post({ event: 'progress', stream, done: Math.round(p * 1000), total: 1000 }); } };
  try { await conversion.execute(); return { cancelled: state.cancelled }; } catch (err) { if (state.cancelled) return { cancelled: true }; throw err; } finally { proxying = null; input.dispose(); }
}

// ---- what this computer can do ------------------------------------------------------------------
async function abilities() {
  const video = {}, audio = {};
  for (const codec of ['avc', 'hevc', 'vp9', 'av1']) { try { video[codec] = await canEncodeVideo(codec, { width: 1920, height: 1080, bitrate: 8e6 }); } catch { video[codec] = false; } }
  for (const codec of ['aac', 'opus', 'flac']) { try { audio[codec] = await canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: SAMPLE_RATE, bitrate: 192000 }); } catch { audio[codec] = false; } }
  const decode = {};
  const strings = { avc: 'avc1.640028', hevc: 'hvc1.1.6.L120.B0', vp9: 'vp09.00.40.08', av1: 'av01.0.08M.08' };
  for (const [codec, s] of Object.entries(strings)) {
    try {
      decode[codec] = (await VideoDecoder.isConfigSupported({ codec: s, codedWidth: 1920, codedHeight: 1080 })).supported;
      decode[`${codec}Hardware`] = (await VideoDecoder.isConfigSupported({ codec: s, codedWidth: 1920, codedHeight: 1080, hardwareAcceleration: 'prefer-hardware' })).supported;
    } catch { decode[codec] = false; }
  }
  return { encodeVideo: video, encodeAudio: audio, decode };
}

// ---- messages from the window -------------------------------------------------------------------
const handlers = {
  async init({ gpu }) {
    cpu = new CpuRenderer();
    renderer = gpu === 'off' ? null : await GpuRenderer.create().catch(() => null);
    stage = new Stage(renderer || cpu, { proxies: false });
    const r = renderer || cpu;
    return { renderer: r.kind, info: r.info, upload: r.upload, maxSize: r.maxSize, note: r.note || '', abilities: await abilities() };
  },
  probe: ({ source, hint }) => probe(source, hint),
  addMedia({ mediaId, source, info, missing }) {
    stage.dropMedia(mediaId);
    const old = soundReaders.get(mediaId);
    if (old) { old.dispose(); soundReaders.delete(mediaId); }
    media.set(mediaId, { source, info, proxy: media.get(mediaId)?.proxy || null, still: null, missing: !!missing });
  },
  removeMedia({ mediaId }) {
    stage.dropMedia(mediaId);
    const old = soundReaders.get(mediaId);
    if (old) { old.dispose(); soundReaders.delete(mediaId); }
    media.delete(mediaId);
  },
  async setProxy({ mediaId, source }) {
    const m = media.get(mediaId);
    if (!m) return null;
    stage.dropMedia(mediaId);
    m.proxy = source ? { source, info: await probe(source) } : null;
    return m.proxy ? m.proxy.info : null;
  },
  setProject({ view = 'timeline', project }) { projects.set(view, project); warmed.clear(); },
  setOptions({ proxies }) { useProxies = !!proxies; if (stage) { stage.proxies = useProxies; } },
  show(req) { wanted.set(req.view, req); if (!req.playing) warmed.clear(); showLoop(); },
  /** A frame drawn to order, for tests and for saving a still: the timeline at a frame, or a plan given whole. */
  async exact({ frame, plan, width, height, backend, view = 'timeline' }) {
    const target = backend === 'cpu' ? cpu : backend === 'gpu' ? renderer : renderer || cpu;
    if (!target) throw new Error('This computer has no graphics card the app can draw on.');
    // always from the original files and with frames taken the exact way, as an export is: the viewer's own
    // stage is used only while it is not on proxies and does not send frames straight to the graphics card
    const temp = target === stage.renderer && !stage.proxies && target.upload !== 'external' ? null : new Stage(target, { proxies: false, budget: 128 * 1024 * 1024, exact: true });
    try {
      const pixels = await inTurn(() => (temp || stage).draw(plan || planFrame(projects.get(view), frame), width, height));
      return transfer(pixels, [pixels.buffer]);
    } finally { if (temp) await temp.dispose(); }
  },
  async thumbnail({ mediaId }) { const m = media.get(mediaId); if (!m || m.missing) return null; const jpeg = await thumbnail(m.source, m.info); return jpeg ? transfer(jpeg, [jpeg.buffer]) : null; },
  async waveform({ mediaId }) {
    const m = media.get(mediaId);
    if (!m || m.missing) return null;
    const bars = await waveform(m.source, m.info, (part) => post({ event: 'waveform', mediaId, bars: part }), () => media.get(mediaId) !== m);
    return bars ? transfer(bars, [bars.buffer]) : null;
  },
  soundPort({ port }) {
    soundPort = port;
    port.onmessage = (e) => { if (e.data.type === 'heard' && e.data.run === soundRun) heard = e.data.at; };
  },
  soundStart({ run, sample, view = 'timeline' }) { soundRun = run; soundLoop(run, sample, view); },
  soundStop() { soundRun = 0; },
  /** The mix between two samples, for tests and for the meters: { left, right }. */
  async mix({ from, to, view = 'timeline' }) { const { left, right } = await mixRange(projects.get(view), from, to); return transfer({ left, right }, [left.buffer, right.buffer]); },
  openStream() { return nextStream++; },
  written({ stream, seq, error }) { const w = waiting.get(`${stream}:${seq}`); if (!w) return; waiting.delete(`${stream}:${seq}`); if (error) w.reject(new Error(error)); else w.resolve(); },
  export: ({ job, stream }) => exportFilm(job, stream),
  cancelExport() { if (exporting) exporting.cancelled = true; },
  proxy: ({ mediaId, stream }) => makeProxy(mediaId, stream),
  cancelProxy() { if (proxying) { proxying.cancelled = true; proxying.conversion.cancel().catch(() => {}); } },
  stats() { return { cache: stage ? stage.cache.bytes : 0, pictures: stage ? stage.cache.map.size : 0, readers: stage ? [...stage.readers.values()].reduce((n, l) => n + l.length, 0) : 0, proxyReaders: stage ? [...stage.readers].filter(([k]) => k.endsWith('#proxy')).reduce((n, [, l]) => n + l.length, 0) : 0, lost: !!(renderer && renderer.lost) }; },
};
const TRANSFER = Symbol('transfer');
function transfer(value, list) { return { [TRANSFER]: list, value }; }

self.onmessage = async (e) => {
  const { id, type, ...rest } = e.data;
  const handler = handlers[type];
  try {
    if (!handler) throw new Error(`The engine does not know "${type}".`);
    let result = await handler(rest);
    let list = [];
    if (result && result[TRANSFER]) { list = result[TRANSFER]; result = result.value; }
    if (id) post({ id, result }, list);
  } catch (err) {
    if (id) post({ id, error: plain(err) });
    else note(plain(err));
  }
};
