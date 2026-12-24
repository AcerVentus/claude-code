// Reading footage: what a file holds, its frames at any moment, its sound in blocks, a small
// picture for the bin and the bars of its waveform. Runs in the engine's worker.
import { Input, MP4, QTFF, MATROSKA, WEBM, WAVE, MP3, OGG, FLAC, ADTS, MPEG_TS, UrlSource, BlobSource, BufferSource, VideoSampleSink, AudioSampleSink } from '../../vendor/mediabunny.js';
import { addPeaks } from '../core/mix.js';
import { premultiply } from './titles.js';
import { PEAKS_PER_SECOND } from './peaks.js';

const FORMATS = [MP4, QTFF, MATROSKA, WEBM, WAVE, MP3, OGG, FLAC, ADTS, MPEG_TS];
const MAX_STILL = 4096;                 // a still larger than this on its long side is read at this size
export const BLOCK_SECONDS = 1;         // sound is kept in blocks of this length

/** Where a file's bytes come from: { url } (the desktop app), { blob } (a browser) or { bytes }. */
function openInput(source) {
  const from = source.blob ? new BlobSource(source.blob) : source.bytes ? new BufferSource(source.bytes) : new UrlSource(source.url);
  return new Input({ formats: FORMATS, source: from });
}
async function blobOf(source) {
  if (source.blob) return source.blob;
  if (source.bytes) return new Blob([source.bytes]);
  const res = await fetch(source.url);
  if (!res.ok) throw new Error('The file could not be read.');
  return res.blob();
}
const plain = (err) => String((err && err.message) || err || 'unknown problem');

// ---- colours as the file holds them --------------------------------------------------------------
// A Mac's own decoder (VideoToolbox: H.264 and HEVC, and whatever else the Mac decodes itself) hands
// its frames over marked in a way that bends their brightness curve when such a frame goes straight
// to the graphics card: "BT.709" is read as Apple's gamma 1.96 and converted to sRGB. A mid orange
// stored as 162, 122, 40 arrives as 172, 133, 45, and a film exported and brought back grows lighter
// each time. (Measured on an Apple silicon Mac: the same frame read as bytes is not bent, and neither
// is a frame from the program's own decoders.) An editor has to show and export the numbers the
// file holds, the same on every computer. So on a Mac a frame of ordinary (not HDR) film is copied
// once and marked sRGB instead: the YUV to RGB step stays, with the file's own matrix and range,
// and nothing else is done to it.
const ON_MAC = typeof navigator !== 'undefined' && /mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');
const PLAIN_FORMATS = new Set(['I420', 'I420A', 'I422', 'I444', 'NV12']);     // eight bits a sample
const BENT_CURVES = new Set(['bt709', 'smpte170m']);

/**
 * The frame with its colours left as the file holds them (see above). Gives back the frame itself
 * when there is nothing to do or it cannot be done; otherwise a copy, and the frame is closed.
 * `always` is for tests: it does the same on a computer that is not a Mac.
 */
export async function ownColours(frame, always = ON_MAC) {
  const cs = frame.colorSpace;
  if (!always || !cs || !PLAIN_FORMATS.has(frame.format) || !BENT_CURVES.has(cs.transfer) || !cs.matrix || !cs.primaries) return frame;
  let copy;
  try {
    const rect = frame.visibleRect;
    const bytes = new Uint8Array(frame.allocationSize());
    const layout = await frame.copyTo(bytes);
    copy = new VideoFrame(bytes, {
      format: frame.format, codedWidth: rect.width, codedHeight: rect.height, layout,
      displayWidth: frame.displayWidth, displayHeight: frame.displayHeight,
      timestamp: frame.timestamp, duration: frame.duration ?? undefined,
      colorSpace: { primaries: cs.primaries, matrix: cs.matrix, fullRange: !!cs.fullRange, transfer: 'iec61966-2-1' },
      transfer: [bytes.buffer],
    });
  } catch { return frame; }
  frame.close();
  return copy;
}

/**
 * How a film's picture is decoded. On a Mac, AV1 goes to the program's own decoder where there is
 * one: on an Apple silicon Mac whose own decoder said it could read AV1, that decoder failed on
 * every frame ("Decoding error") and the film showed black (GitHub's macos-15 machine, December 2026).
 */
async function decoderOptions(track) {
  if (!ON_MAC) return {};
  try {
    if ((await track.getCodec()) !== 'av1') return {};
    const config = await track.getDecoderConfig();
    const own = config && (await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: 'prefer-software' })).supported;
    return own ? { hardwareAcceleration: 'prefer-software' } : {};
  } catch { return {}; }
}

/** What a file holds, in the words the project keeps: { kind, duration, video, audio, problems }. */
export async function probe(source, hint) {
  if (hint === 'image') {
    const bitmap = await createImageBitmap(await blobOf(source));
    const info = { kind: 'image', duration: 0, video: { width: bitmap.width, height: bitmap.height }, audio: null, problems: [] };
    bitmap.close();
    return info;
  }
  const input = openInput(source);
  try {
    if (!(await input.canRead())) throw new Error('This file is not in a format InSys Video can read.');
    const vt = await input.getPrimaryVideoTrack(), at = await input.getPrimaryAudioTrack();
    const problems = [];
    // A file's own clock need not start at zero (MPEG-TS starts over a second in, MKV a frame late),
    // so the first moment of its picture, or of its sound when it has no picture, is taken as its
    // start, and its length is counted from there. A film is as long as its picture.
    let video = null, audio = null, duration = 0, start = 0;
    if (vt) {
      const codec = await vt.getCodec();
      const ok = codec ? await vt.canDecode().catch(() => false) : false;
      if (!ok) problems.push(codec === 'hevc' ? 'Its picture is HEVC (H.265), which this computer cannot decode.' : `Its picture uses a codec (${codec || await vt.getInternalCodecId().catch(() => '') || 'unknown'}) that this computer cannot decode.`);
      else {
        const rotation = await vt.getRotation();
        const w = await vt.getDisplayWidth(), h = await vt.getDisplayHeight();
        let fps = 0;
        try { const stats = await vt.computePacketStats(120); fps = stats.averagePacketRate; } catch { /* unknown */ }
        video = { width: w, height: h, fps: Math.round(fps * 1000) / 1000, codec, rotation };
        start = Math.max(0, await vt.getFirstTimestamp());      // anything before zero is lead-in that players skip
        duration = Math.max(0, (await vt.computeDuration()) - start);
      }
    }
    if (at) {
      const codec = await at.getCodec();
      const ok = codec ? await at.canDecode().catch(() => false) : false;
      if (!ok) problems.push(`Its sound uses a codec (${codec || 'unknown'}) that this computer cannot decode.`);
      else {
        audio = { sampleRate: await at.getSampleRate(), channels: await at.getNumberOfChannels(), codec };
        if (!video) { start = Math.max(0, await at.getFirstTimestamp()); duration = Math.max(0, (await at.computeDuration()) - start); }
      }
    }
    if (!video && !audio) throw new Error(problems[0] || 'This file holds no picture and no sound.');
    return { kind: video ? 'video' : 'audio', duration, start, video, audio, problems };
  } finally { input.dispose(); }
}

// ---- surround sound -----------------------------------------------------------------------------
// The app plays and exports two channels. A file with more is folded down the way films usually are
// (ITU-R BS.775): the centre, where speech is, goes to both sides at 0.707, each surround channel to
// its own side at 0.707, and the bass effects channel is left out. The whole is scaled so that all
// channels at full level together cannot clip. Channels are in the order decoders give them.
const H = Math.SQRT1_2;
const FOLD = {
  3: [[1, 0, H], [0, 1, H]],                                  // left, right, centre
  4: [[1, 0, H, 0], [0, 1, 0, H]],                            // left, right, back left, back right
  5: [[1, 0, H, H, 0], [0, 1, H, 0, H]],                      // left, right, centre, back left, back right
  6: [[1, 0, H, 0, H, 0], [0, 1, H, 0, 0, H]],                // 5.1: left, right, centre, bass, back left, back right
  7: [[1, 0, H, 0, 0.5, H, 0], [0, 1, H, 0, 0.5, 0, H]],      // 6.1: left, right, centre, bass, back centre, side left, side right
  8: [[1, 0, H, 0, H, 0, H, 0], [0, 1, H, 0, 0, H, 0, H]],    // 7.1: left, right, centre, bass, back left, back right, side left, side right
};
for (const rows of Object.values(FOLD)) {
  const most = Math.max(...rows.map((row) => row.reduce((a, b) => a + b, 0)));
  for (const row of rows) for (let i = 0; i < row.length; i++) row[i] /= most;
}
let foldScratch = new Float32Array(0);
/**
 * One decoded packet as two channels, written into `left` and `right` (each as long as the packet).
 * One channel goes to `left` only; the caller plays it on both sides.
 */
export function toStereo(sample, left, right) {
  const channels = sample.numberOfChannels, n = sample.numberOfFrames;
  const fold = FOLD[channels];
  if (!fold) {                                                // one or two channels, or a layout with no usual meaning: the first two as they are
    sample.copyTo(left, { planeIndex: 0, format: 'f32-planar' });
    if (channels > 1) sample.copyTo(right, { planeIndex: 1, format: 'f32-planar' });
    return;
  }
  if (foldScratch.length < n) foldScratch = new Float32Array(n);
  const plane = foldScratch.subarray(0, n);
  left.fill(0, 0, n); right.fill(0, 0, n);
  for (let c = 0; c < channels; c++) {
    const l = fold[0][c], r = fold[1][c];
    if (!l && !r) continue;
    sample.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
    if (l) for (let i = 0; i < n; i++) left[i] += plane[i] * l;
    if (r) for (let i = 0; i < n; i++) right[i] += plane[i] * r;
  }
}

/** One opened file: frames of its picture and blocks of its sound, as the renderer and the mixer need them. */
export class MediaReader {
  constructor(id, source, info) {
    this.id = id; this.source = source; this.info = info;
    this.input = null; this.videoSink = null; this.audioSink = null;
    this.chain = Promise.resolve();
    // the picture
    this.current = null;      // the frame last given out, as a sample (closed when replaced)
    this.next = null;
    this.iterator = null;
    this.forward = 0;         // how many requests in a row moved forward by a little
    // the sound
    this.blocks = new Map();  // block number -> { left, right, usable, done }
    this.audioIterator = null;
    this.audioAt = -1;        // the source sample the iterator has decoded up to
    this.audioChain = Promise.resolve();
  }
  async #open() {
    if (this.input) return;
    this.input = openInput(this.source);
    const vt = this.info.video ? await this.input.getPrimaryVideoTrack() : null;
    const at = this.info.audio ? await this.input.getPrimaryAudioTrack() : null;
    if (vt) this.videoSink = new VideoSampleSink(vt, await decoderOptions(vt));
    if (at) this.audioSink = new AudioSampleSink(at);
    // where this file's clock is at the moment the app calls 0 (see probe)
    this.origin = Number(this.info.start) || 0;
    // A frame is "the last one that starts at or before the moment asked for". Files round their
    // times (MKV and WebM to a thousandth of a second), so a frame may be written as starting a hair
    // after its true moment; two thousandths of leeway covers that without ever reaching the next
    // frame of footage whose rate differs from the project's (those lie several thousandths apart).
    this.tolerance = this.info.video && this.info.video.fps > 0 ? Math.min(0.002, 0.25 / this.info.video.fps) : 0.002;
  }
  /** Run one thing at a time on this file's picture. */
  #serial(fn) { const run = this.chain.then(fn, fn); this.chain = run.catch(() => {}); return run; }

  async #stopIterator() {
    const it = this.iterator;
    this.iterator = null;
    if (this.next) { this.next.close(); this.next = null; }
    if (it) { try { await it.return(); } catch { /* already over */ } }
  }
  /**
   * The frame shown at a moment of the source (seconds): the last frame that starts at or before it.
   * Moving forward a little at a time (playing, stepping) decodes on in order, which is fast; a jump
   * finds the frame directly. The sample returned stays valid until the next call.
   */
  frameAt(seconds) {
    return this.#serial(async () => {
      await this.#open();
      if (!this.videoSink) return null;
      const want = this.origin + Math.max(0, seconds) + this.tolerance;
      const cur = this.current;
      // the frame in hand still covers the moment asked for
      if (cur && want >= cur.timestamp) {
        const until = this.iterator ? (this.next ? this.next.timestamp : Infinity) : cur.timestamp + Math.max(cur.duration, 1e-3);
        if (want < until) return cur;
      }
      const near = !!cur && want >= cur.timestamp && want - cur.timestamp < 0.75;
      this.forward = near ? this.forward + 1 : 0;
      if (near && !this.iterator && this.forward >= 2) {
        // start decoding in order from the frame in hand
        this.iterator = this.videoSink.samples(cur.timestamp + 1e-6);
        const first = await this.iterator.next();
        let s = first.done ? null : first.value;
        // the iterator may begin with the frame in hand or with the one after it
        if (s && s.timestamp <= cur.timestamp + 1e-6) { s.close(); const n = await this.iterator.next(); s = n.done ? null : n.value; }
        this.next = s;
      }
      if (near && this.iterator) {
        let frame = cur;
        while (this.next && this.next.timestamp <= want) {
          if (frame !== cur) frame.close();
          frame = this.next;
          const n = await this.iterator.next();
          this.next = n.done ? null : n.value;
        }
        if (frame !== cur) { cur.close(); this.current = frame; }
        return this.current;
      }
      await this.#stopIterator();
      const sample = await this.videoSink.getSample(want);
      if (this.current) this.current.close();
      this.current = sample;
      return sample;
    });
  }

  // ---- sound ---------------------------------------------------------------------------------
  /**
   * The sound of one block of the source: { sampleRate, start, left, right, usable }, ready for
   * mixSegment. Blocks are decoded in order when asked for in order.
   */
  audioBlock(number) {
    const have = this.blocks.get(number);
    if (have && have.done) return Promise.resolve(this.#asSource(number, have));
    const run = this.audioChain.then(() => this.#decodeBlock(number), () => this.#decodeBlock(number));
    this.audioChain = run.catch(() => {});
    return run;
  }
  #asSource(number, block) {
    const rate = this.info.audio.sampleRate, size = Math.round(rate * BLOCK_SECONDS);
    this.blocks.delete(number); this.blocks.set(number, block);       // most recently used last
    return { sampleRate: rate, start: number * size, left: block.left, right: block.right, usable: size };
  }
  #block(number) {
    let b = this.blocks.get(number);
    if (!b) {
      const size = Math.round(this.info.audio.sampleRate * BLOCK_SECONDS);
      b = { left: new Float32Array(size + 1), right: new Float32Array(size + 1), done: false };
      this.blocks.set(number, b);
      // keep about a minute and a half of sound per file; the oldest finished blocks go first
      if (this.blocks.size > 90) for (const [k, v] of this.blocks) { if (this.blocks.size <= 80) break; if (v.done && k !== number) this.blocks.delete(k); }
    }
    return b;
  }
  async #decodeBlock(number) {
    await this.#open();
    const rate = this.info.audio.sampleRate, size = Math.round(rate * BLOCK_SECONDS);
    const done = this.blocks.get(number);
    if (done && done.done) return this.#asSource(number, done);
    if (!this.audioSink) return null;
    const startSample = number * size, endSample = startSample + size + 1;
    // carry on from where the decoder is when the block wanted is the next one or nearly; start afresh otherwise
    if (!this.audioIterator || this.audioAt > startSample || this.audioAt < startSample - size * 2) {
      if (this.audioIterator) { try { await this.audioIterator.return(); } catch { /* over */ } }
      this.audioIterator = this.audioSink.samples(this.origin + startSample / rate - 0.05);
      this.audioAt = -1;
      this.audioFrom = null;    // the first source sample this run of the decoder gave (set by #place)
      this.audioEnded = false;
    }
    const target = this.#block(number);
    while (!this.audioEnded && this.audioAt < endSample) {
      const n = await this.audioIterator.next();
      if (n.done) { this.audioEnded = true; break; }
      const sample = n.value;
      try { this.#place(sample, rate, size); } finally { sample.close(); }
    }
    target.done = true;
    // Every block this run of the decoder has passed from its first sample to its last is complete as
    // well. A block the run only entered part-way (it began in the middle of the file) is not: it is
    // decoded from its own start when it is asked for.
    const from = this.audioFrom == null ? Infinity : this.audioFrom;
    for (const [k, b] of this.blocks) if (!b.done && k * size >= from && ((k + 1) * size + 1 <= this.audioAt || this.audioEnded)) b.done = true;
    if (this.audioEnded) this.audioIterator = null;
    return this.#asSource(number, target);
  }
  /** Copy one decoded packet into the block or blocks it falls in. */
  #place(sample, rate, size) {
    const frames = sample.numberOfFrames, channels = sample.numberOfChannels;
    const at = Math.round((sample.timestamp - this.origin) * rate);
    const left = new Float32Array(frames), right = channels > 1 ? new Float32Array(frames) : left;
    toStereo(sample, left, right);
    if (this.audioFrom == null) this.audioFrom = Math.max(0, at);
    this.audioAt = Math.max(this.audioAt, at + frames);
    let from = Math.max(0, -at);                      // sound before the start of the file is not kept
    while (from < frames) {
      const pos = at + from, number = Math.floor(pos / size), inBlock = pos - number * size;
      const count = Math.min(frames - from, size - inBlock);
      const block = this.#block(number);
      block.left.set(left.subarray(from, from + count), inBlock);
      block.right.set(right.subarray(from, from + count), inBlock);
      // the first sample of a block is also kept as the extra last sample of the block before it
      if (inBlock === 0 && number > 0) { const prev = this.blocks.get(number - 1); if (prev) { prev.left[size] = left[from]; prev.right[size] = right[from]; } }
      from += count;
    }
  }

  async dispose() {
    await this.#stopIterator().catch(() => {});
    if (this.current) { this.current.close(); this.current = null; }
    if (this.audioIterator) { try { await this.audioIterator.return(); } catch { /* over */ } this.audioIterator = null; }
    this.blocks.clear();
    if (this.input) { this.input.dispose(); this.input = null; }
  }
}

/** A still picture as premultiplied RGBA bytes: { w, h, data }. */
export async function readStill(source) {
  const blob = await blobOf(source);
  let bitmap = await createImageBitmap(blob);
  const long = Math.max(bitmap.width, bitmap.height);
  if (long > MAX_STILL) {
    const f = MAX_STILL / long;
    bitmap.close();
    bitmap = await createImageBitmap(blob, { resizeWidth: Math.round(bitmap.width * f) || Math.round(long * f), resizeHeight: undefined, resizeQuality: 'high' });
  }
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { w: canvas.width, h: canvas.height, data: premultiply(ctx.getImageData(0, 0, canvas.width, canvas.height).data) };
}

/** A small JPEG of a piece of media for the bin: bytes, or null for sound. */
export async function thumbnail(source, info, width = 320) {
  let draw, w, h;
  if (info.kind === 'image') {
    const bitmap = await createImageBitmap(await blobOf(source));
    w = bitmap.width; h = bitmap.height;
    draw = (ctx, cw, ch) => { ctx.drawImage(bitmap, 0, 0, cw, ch); bitmap.close(); };
  } else if (info.kind === 'video') {
    const input = openInput(source);
    try {
      const vt = await input.getPrimaryVideoTrack();
      const sink = new VideoSampleSink(vt, await decoderOptions(vt));
      const first = await vt.getFirstTimestamp();
      // a moment a little way in is more telling than the very first frame, which is often black
      const sample = (await sink.getSample(first + Math.min(1, info.duration * 0.1))) || (await sink.getSample(first));
      if (!sample) return null;
      w = sample.displayWidth; h = sample.displayHeight;
      const canvas = new OffscreenCanvas(width, Math.max(1, Math.round((width * h) / w)));
      sample.draw(canvas.getContext('2d'), 0, 0, canvas.width, canvas.height);
      sample.close();
      return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer());
    } finally { input.dispose(); }
  } else return null;
  const canvas = new OffscreenCanvas(width, Math.max(1, Math.round((width * h) / w)));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#808080'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  draw(ctx, canvas.width, canvas.height);
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })).arrayBuffer());
}

/**
 * The bars of a waveform: the loudest sample of every hundredth of a second, as bytes from 0 to 255.
 * `onPart(bars, filled)` is called now and then so a long file fills in as it is read.
 */
export async function waveform(source, info, onPart, cancelled = () => false) {
  if (!info.audio) return null;
  const input = openInput(source);
  try {
    const at = await input.getPrimaryAudioTrack();
    const sink = new AudioSampleSink(at);
    const rate = info.audio.sampleRate, bucket = Math.max(1, Math.round(rate / PEAKS_PER_SECOND));
    const bars = new Float32Array(Math.ceil(info.duration * PEAKS_PER_SECOND) + 2);
    const carry = { count: 0, max: 0 };
    let filled = 0, last = performance.now();
    let scratch = new Float32Array(0), second = new Float32Array(0);
    const origin = Number(info.start) || 0;
    let pos = 0;             // samples of sound placed so far, counted from the file's start as the app sees it
    for await (const sample of sink.samples(origin - 0.05)) {
      try {
        if (cancelled()) return null;
        const n = sample.numberOfFrames;
        if (scratch.length < n) { scratch = new Float32Array(n); second = new Float32Array(n); }
        let a = scratch.subarray(0, n);
        if (sample.numberOfChannels > 1) { const b = second.subarray(0, n); toStereo(sample, a, b); for (let i = 0; i < n; i++) if (Math.abs(b[i]) > Math.abs(a[i])) a[i] = b[i]; } else sample.copyTo(a, { planeIndex: 0, format: 'f32-planar' });
        // sound from before the start is left out; a gap before this packet is drawn as silence
        const at = Math.round((sample.timestamp - origin) * rate);
        if (at + n <= pos) continue;
        if (at < pos) a = a.subarray(pos - at);
        else if (at > pos && at - pos < rate * 3600) { filled = addPeaks(bars, filled, new Float32Array(at - pos), bucket, carry); pos = at; }
        filled = addPeaks(bars, filled, a, bucket, carry);
        pos += a.length;
      } finally { sample.close(); }
      if (onPart && performance.now() - last > 500) { last = performance.now(); onPart(toBytes(bars, filled), filled); }
    }
    return toBytes(bars, filled);
  } finally { input.dispose(); }
}
function toBytes(bars, filled) {
  const out = new Uint8Array(filled);
  for (let i = 0; i < filled; i++) out[i] = Math.round(Math.min(1, bars[i]) * 255);
  return out;
}
export { plain };
