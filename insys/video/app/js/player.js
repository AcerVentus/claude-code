// A viewer: a canvas that shows one frame of a small or large timeline, and plays it.
// While playing at normal speed the sound is the clock (engine/client.js) and the picture follows
// it; a frame that cannot be drawn in time is skipped, never queued, so the two stay together.
import { secondsToFrame, frameToSample, fpsOf, SAMPLE_RATE } from './core/time.js';
import { timelineEnd } from './core/model.js';

const LEAD_LIMIT = 0.5;    // seconds: the furthest ahead of the sound a frame is asked for while playing
/**
 * Add a time to the last few kept in `list` (fifteen at most, half a second of film) and give the
 * usual one: the middle one of them. Nearly half of them can be long waits without moving it.
 */
function usual(list, ms) {
  list.push(ms);
  if (list.length > 15) list.shift();
  return [...list].sort((a, b) => a - b)[list.length >> 1];
}
const players = new Set();

export class Player {
  /**
   * view: 'timeline' or 'source'. canvas: where frames are shown. getProject(): the project this
   * viewer shows (null for nothing). onFrame(frame): called whenever the frame shown changes.
   */
  constructor({ view, canvas, engine, getProject, onFrame, onState, getLoop, getRange }) {
    Object.assign(this, { view, canvas, engine, getProject, onFrame, onState, getLoop: getLoop || (() => false), getRange: getRange || (() => null) });
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.frame = 0;
    this.playing = false;
    this.rate = 1;
    this.token = 0;          // of the newest request
    this.shown = 0;          // token of the frame on screen
    this.asked = 0; this.drawn = 0; this.skipped = 0; this.lastMs = 0;
    this.sentAt = new Map(); // token -> when it was asked for, until it or a newer one arrives
    this.lag = null;         // while playing: how long a frame usually takes from being asked for to being on screen (ms)
    this.gap = null;         // while playing: the usual time from one frame reaching the screen to the next (ms)
    this.took = []; this.gaps = [];   // the last few of each, from which the usual one is taken
    this.arrivedAt = 0;
    this.quality = 1;        // 1: as large as the viewer shows it; 0.5 and 0.25 draw fewer pixels while playing
    this.waiters = [];
    engine.on('frame', (m) => { if (m.view === view) this.#arrived(m); });
    players.add(this);
  }

  /** The size to draw at: what the canvas takes up on screen, in real pixels, and never more than the project itself. */
  size(project) {
    const box = this.canvas.parentElement.getBoundingClientRect();
    const { width, height } = project.settings;
    const dpr = window.devicePixelRatio || 1;
    let scale = Math.min((box.width * dpr) / width, (box.height * dpr) / height, 1);
    if (!(scale > 0)) scale = 0.25;
    if (this.playing) scale *= this.quality;
    const w = Math.max(16, Math.round(width * scale)), h = Math.max(16, Math.round((w * height) / width));
    return { w, h };
  }
  /**
   * Draw the current frame (while playing: the frame that will be due when it reaches the screen).
   * Resolves when it is on screen (or was overtaken by a newer one).
   */
  show(frame = this.frame) {
    const project = this.getProject();
    if (!project) { this.ctx.fillStyle = '#000'; this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height); return Promise.resolve(); }
    const { w, h } = this.size(project);
    const token = ++this.token;
    this.asked++;
    this.sentAt.set(token, performance.now());
    this.engine.send('show', { view: this.view, frame, width: w, height: h, token, playing: this.playing });
    return new Promise((resolve) => this.waiters.push({ token, resolve }));
  }
  #arrived(m) {
    this.waiters = this.waiters.filter((w) => { if (w.token <= m.token) { w.resolve(); return false; } return true; });
    const sent = this.sentAt.get(m.token);
    for (const token of this.sentAt.keys()) if (token <= m.token) this.sentAt.delete(token);
    if (m.token < this.shown || m.error || !m.pixels) return;
    this.skipped += Math.max(0, m.token - this.shown - 1);
    this.shown = m.token;
    this.drawn++;
    this.lastMs = m.ms;
    if (this.playing && sent != null) {
      // The usual time is the middle one of the last fifteen. A computer that stands still for half
      // a second now and then must not make the viewer fetch pictures half a second ahead: the stall
      // is over when the next frame is asked for, and that frame would come far too early. (An
      // average that only dropped the two longest of nine was still pulled up on GitHub's Mac, where
      // stalls came several to the second, and the picture ran up to five frames ahead of the sound.)
      const now = performance.now();
      this.lag = usual(this.took, now - sent);
      if (this.arrivedAt) this.gap = usual(this.gaps, now - this.arrivedAt);
      this.arrivedAt = now;
    }
    if (this.canvas.width !== m.width || this.canvas.height !== m.height) { this.canvas.width = m.width; this.canvas.height = m.height; }
    this.ctx.putImageData(new ImageData(m.pixels, m.width, m.height), 0, 0);
    this.canvas.dataset.frame = String(m.frame);
  }

  /** While playing: how far ahead of the sound to ask for a frame, in seconds. */
  lead() {
    const frameMs = 1000 / fpsOf(this.fps);
    const onScreen = Math.min(4 * frameMs, Math.max(frameMs, this.gap ?? frameMs));   // a frame is shown for at least its own length
    return Math.min(LEAD_LIMIT, ((this.lag ?? this.lastMs ?? 0) + 8 + onScreen / 2) / 1000);
  }

  end() { const p = this.getProject(); return p ? timelineEnd(p) : 0; }
  seek(frame, { quiet = false } = {}) {
    frame = Math.max(0, Math.round(frame));
    const was = this.playing;
    if (was) this.pause();
    this.frame = frame;
    if (!quiet && this.onFrame) this.onFrame(frame);
    const done = this.show();
    if (was) this.play(this.rate);
    return done;
  }
  step(n) { this.pause(); return this.seek(this.frame + n); }

  /** Play from the current frame. rate 1 plays with sound; other rates (2, -1, -2) play the picture only. */
  play(rate = 1) {
    const project = this.getProject();
    if (!project) return;
    for (const other of players) if (other !== this && other.playing) other.pause();
    if (this.playing) this.pause();
    const end = this.end();
    const range = this.getRange();
    if (rate > 0 && this.frame >= (range ? range[1] : end) - 0) this.frame = range ? range[0] : 0;
    if (rate > 0 && this.frame >= end && end > 0) this.frame = 0;
    if (rate < 0 && this.frame <= 0) return;
    this.rate = rate;
    this.playing = true;
    this.startFrame = this.frame;
    this.startTime = performance.now();
    this.fps = project.settings.fps;
    if (rate === 1) this.engine.play(frameToSample(this.frame, this.fps), this.view);
    if (this.onState) this.onState();
    const tick = () => {
      if (!this.playing) return;
      this.raf = requestAnimationFrame(tick);
      let frame, due;
      if (this.rate === 1) {
        const at = this.engine.position();
        if (at == null) return;
        frame = secondsToFrame(at / SAMPLE_RATE, this.fps);
        // A frame takes a moment to be drawn and put on screen, and then stays there until the next
        // one comes. So the frame asked for is the one due halfway through its time on screen: it is
        // as often a little early as a little late, and never late on average. Both times are measured
        // on this computer as it plays. A slow one with no graphics card takes several frames' time,
        // and with a fixed small allowance its picture trailed the sound by that much.
        due = secondsToFrame(at / SAMPLE_RATE + this.lead(), this.fps);
      } else { frame = this.startFrame + Math.trunc(((performance.now() - this.startTime) / 1000) * fpsOf(this.fps) * this.rate); due = frame; }
      const stop = this.getRange() ? this.getRange()[1] : this.end();
      if (this.rate > 0 && frame >= stop) {
        if (this.getLoop() && stop > 0) { const back = this.getRange() ? this.getRange()[0] : 0; this.pause(); this.frame = back; if (this.onFrame) this.onFrame(back); this.play(this.rate); return; }
        this.pause(); this.frame = Math.max(0, stop - (this.getRange() ? 0 : 0)); if (this.onFrame) this.onFrame(this.frame); this.show(); return;
      }
      if (this.rate < 0 && frame <= 0) { this.pause(); this.frame = 0; if (this.onFrame) this.onFrame(0); this.show(); return; }
      if (this.rate > 0) due = Math.max(frame, Math.min(due, stop - 1));
      // the playhead stands where the sound is; the picture asked for is the one due when it arrives,
      // and playing forwards never asks for a picture before one already asked for
      if (frame !== this.frame) { this.frame = frame; if (this.onFrame) this.onFrame(frame); }
      if (this.rate > 0 ? due > this.sought : due !== this.sought) { this.sought = due; this.show(due); }
    };
    this.raf = requestAnimationFrame(tick);
    this.sought = this.frame;
    this.arrivedAt = 0;
    this.show();
  }
  pause() {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.engine.stop();
    if (this.onState) this.onState();
    this.show();     // at full size, now that it stands still
  }
  toggle() { if (this.playing) this.pause(); else this.play(1); }
}
export const pauseAll = () => { for (const p of players) p.pause(); };
export const anyPlaying = () => [...players].some((p) => p.playing);
