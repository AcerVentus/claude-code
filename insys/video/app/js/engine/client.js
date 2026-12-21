// The window's side of the engine. The engine itself runs in a worker (engine/worker.js); this file
// starts it, sends it requests, and owns the two things a worker cannot: the loudspeaker and the
// files being written.
import { SAMPLE_RATE } from '../core/time.js';

// How long Play waits for the loudspeaker, in milliseconds: to be set up, to start running, and to say
// that it is playing. Past these the film plays without sound, timed by a plain timer.
const SETUP_LIMIT = 4000, RESUME_LIMIT = 2500, HEARD_LIMIT = 1500;
const CARRY_LIMIT = 0.25;   // seconds the clock runs on from the loudspeaker's last report before it waits for the next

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
  /** Set the loudspeaker up, once: a sound context and the small player that runs inside it. */
  #loudspeaker() {
    if (!this.soundReady) {
      this.soundReady = (async () => {
        const context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
        await context.audioWorklet.addModule(new URL('./sound-worklet.js', import.meta.url));
        const node = new AudioWorkletNode(context, 'insys-player', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        node.connect(context.destination);
        const channel = new MessageChannel();
        node.port.postMessage({ type: 'engine', port: channel.port1 }, [channel.port1]);
        if (this.volume != null) node.port.postMessage({ type: 'volume', value: this.volume });   // a level chosen before the first Play
        this.send('soundPort', { port: channel.port2 }, [channel.port2]);
        node.port.onmessage = (e) => {
          const m = e.data;
          if (m.type !== 'heard' || m.run !== this.run || !this.clock || this.clock.timer) return;
          this.clock.heard = m.at; this.clock.heardTime = m.time; this.clock.starved = m.starved; this.clock.alive = true;
          this.#emit('heard', m);
        };
        this.sound = { context, node };
        return this.sound;
      })();
      this.soundReady.catch(() => { this.soundReady = null; });      // a failure is tried again at the next Play
    }
    return this.soundReady;
  }
  /** Get the loudspeaker ready ahead of the first Play, so that it starts without a wait. */
  prepareSound() { this.#loudspeaker().catch(() => {}); }
  /**
   * Start playing sound from a sample of the timeline. The clock starts with it: until the loudspeaker
   * is ready (the first time, and on some computers, that takes a moment) the picture waits on its
   * first frame, so the two begin together. Only where there is no sound output at all does a plain
   * timer stand in for the loudspeaker, and then no sound is started for this run.
   */
  async play(sample, view = 'timeline') {
    const run = ++this.run;
    const clock = this.clock = { start: sample, heard: sample, heardTime: 0, startedAt: performance.now(), readyAt: 0, starved: true, alive: false, timer: false, latency: 0 };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms, null));
    const byTimer = () => { if (run === this.run && !clock.timer) { clock.timer = true; clock.startedAt = performance.now(); } };
    try {
      const sound = await Promise.race([this.#loudspeaker(), wait(SETUP_LIMIT)]);
      if (run !== this.run) return;
      if (!sound) return byTimer();
      const { context, node } = sound;
      if (context.state !== 'running') await Promise.race([context.resume(), wait(RESUME_LIMIT)]);
      if (run !== this.run) return;
      if (context.state !== 'running') return byTimer();
      clock.latency = Math.round(((context.outputLatency || 0) + (context.baseLatency || 0)) * SAMPLE_RATE);
      node.port.postMessage({ type: 'start', run, at: sample });
      this.send('soundStart', { run, sample, view });
      clock.readyAt = performance.now();
    } catch { byTimer(); }
  }
  stop() {
    this.run++;
    this.clock = null;
    if (this.sound) this.sound.node.port.postMessage({ type: 'stop' });
    this.send('soundStop');
  }
  setVolume(value) { this.volume = value; if (this.sound) this.sound.node.port.postMessage({ type: 'volume', value }); }
  /**
   * How many samples have gone to the loudspeaker by now. The loudspeaker's last report says how
   * many had gone at a time on its own clock; that clock is read again here, so a report that was
   * kept waiting (the window stood still for a moment) does not set the film back.
   */
  heardNow() {
    const c = this.clock;
    if (!c || !c.alive || !this.sound) return c ? c.start : 0;
    const since = c.starved ? 0 : Math.min(CARRY_LIMIT, Math.max(0, this.sound.context.currentTime - c.heardTime));
    return c.heard + Math.round(since * SAMPLE_RATE);
  }
  /**
   * Where playback is now, as a sample of the timeline: the last sample heard, carried forward by
   * the time since. Before the loudspeaker is ready it is the place playing starts from. On a
   * computer with no sound output a plain timer stands in.
   */
  position() {
    const c = this.clock;
    if (!c) return null;
    const now = performance.now();
    if (c.timer) return c.start + Math.round(((now - c.startedAt) / 1000) * SAMPLE_RATE);
    if (!c.readyAt) return c.start;
    if (!c.alive) {
      // the loudspeaker was started and says nothing: go on without it, and make sure it stays silent
      if (now - c.readyAt > HEARD_LIMIT) { c.timer = true; c.startedAt = now; this.send('soundStop'); if (this.sound) this.sound.node.port.postMessage({ type: 'stop' }); }
      return c.start;
    }
    return Math.max(c.start, this.heardNow() - c.latency);
  }
}
