// The window's side of the engine. The engine itself runs in a worker (engine/worker.js); this file
// starts it, sends it requests, and owns the two things a worker cannot: the loudspeaker and the
// files being written.
import { SAMPLE_RATE } from '../core/time.js';

export class Engine {
  constructor() {
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'insys-video-engine' });
    this.pending = new Map();
    this.nextId = 1;
    this.listeners = { frame: [], note: [], waveform: [], progress: [], heard: [] };
    this.writers = new Map();     // stream -> a function that writes one piece
    this.worker.onmessage = (e) => this.#receive(e.data);
    this.worker.onerror = (e) => { for (const p of this.pending.values()) p.reject(new Error(e.message || 'The engine stopped.')); this.pending.clear(); this.#emit('note', { text: `The engine stopped: ${e.message || 'unknown problem'}` }); };
    this.sound = null;            // { context, node } once the loudspeaker is set up
    this.run = 0;
    this.clock = null;            // while playing: where the sound is, or a plain timer when there is no loudspeaker
  }
  on(event, fn) { this.listeners[event].push(fn); }
  #emit(event, data) { for (const fn of this.listeners[event]) fn(data); }
  #receive(m) {
    if (m.id) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
      return;
    }
    if (m.event === 'write') {
      const write = this.writers.get(m.stream);
      Promise.resolve(write ? write(m.position, m.data) : Promise.reject(new Error('The file is no longer open.')))
        .then(() => this.send('written', { stream: m.stream, seq: m.seq }), (err) => this.send('written', { stream: m.stream, seq: m.seq, error: String(err.message || err) }));
      return;
    }
    this.#emit(m.event, m);
  }
  /** Ask the engine for something and wait for the answer. */
  call(type, data = {}, transfer = []) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.worker.postMessage({ id, type, ...data }, transfer); });
  }
  /** Tell the engine something that needs no answer. */
  send(type, data = {}, transfer = []) { this.worker.postMessage({ type, ...data }, transfer); }

  async init(gpu = 'auto') { this.about = await this.call('init', { gpu }); return this.about; }

  // ---- files written a piece at a time --------------------------------------------------------
  /** Open a stream the engine can write to. `write(position, bytes)` is called for each piece, in turn. */
  async openStream(write) { const stream = await this.call('openStream'); this.writers.set(stream, write); return stream; }
  closeStream(stream) { this.writers.delete(stream); }

  // ---- sound ------------------------------------------------------------------------------------
  async #loudspeaker() {
    if (this.sound) return this.sound;
    const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    await context.audioWorklet.addModule(new URL('./sound-worklet.js', import.meta.url));
    const node = new AudioWorkletNode(context, 'insys-player', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    node.connect(context.destination);
    const channel = new MessageChannel();
    node.port.postMessage({ type: 'engine', port: channel.port1 }, [channel.port1]);
    this.send('soundPort', { port: channel.port2 }, [channel.port2]);
    node.port.onmessage = (e) => {
      const m = e.data;
      if (m.type !== 'heard' || m.run !== this.run || !this.clock) return;
      this.clock.heard = m.at; this.clock.heardAt = performance.now(); this.clock.starved = m.starved; this.clock.alive = true;
      this.#emit('heard', m);
    };
    this.sound = { context, node };
    return this.sound;
  }
  /** Start playing sound from a sample of the timeline. The clock starts with it. */
  async play(sample, view = 'timeline') {
    const run = ++this.run;
    this.clock = { start: sample, heard: sample, heardAt: performance.now(), startedAt: performance.now(), starved: true, alive: false, timer: false, latency: 0 };
    try {
      const { context, node } = await this.#loudspeaker();
      if (run !== this.run) return;
      if (context.state !== 'running') await Promise.race([context.resume(), new Promise((r) => setTimeout(r, 300))]);
      if (run !== this.run) return;
      this.clock.latency = Math.round(((context.outputLatency || 0) + (context.baseLatency || 0)) * SAMPLE_RATE);
      node.port.postMessage({ type: 'start', run, at: sample });
      this.send('soundStart', { run, sample, view });
    } catch { if (run === this.run) this.clock.timer = true; }
  }
  stop() {
    this.run++;
    this.clock = null;
    if (this.sound) this.sound.node.port.postMessage({ type: 'stop' });
    this.send('soundStop');
  }
  setVolume(value) { this.volume = value; if (this.sound) this.sound.node.port.postMessage({ type: 'volume', value }); }
  /**
   * Where playback is now, as a sample of the timeline: the last sample heard, carried forward by
   * the time since. On a computer with no loudspeaker (nothing is ever heard) a plain timer stands in.
   */
  position() {
    const c = this.clock;
    if (!c) return null;
    const now = performance.now();
    if (!c.alive && !c.timer && now - c.startedAt > 700) { c.timer = true; c.startedAt = now; this.send('soundStop'); }
    if (c.timer) return c.start + Math.round(((now - c.startedAt) / 1000) * SAMPLE_RATE);
    if (!c.alive) return c.start;
    const carried = c.starved ? 0 : Math.min(40, now - c.heardAt);
    return Math.max(c.start, c.heard + Math.round((carried / 1000) * SAMPLE_RATE) - c.latency);
  }
}
