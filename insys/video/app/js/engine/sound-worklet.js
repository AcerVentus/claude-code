// The loudspeaker end of playback. It plays the mixed sound the engine sends, counts every sample
// it has played, and says so: that count is the clock the picture follows, so the two cannot drift.
// With nothing to play (the engine is still reading a file) it plays silence and the count stands still.
class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.run = 0; this.at = 0; this.queue = []; this.offset = 0; this.engine = null; this.quanta = 0; this.volume = 1;
    this.early = [];   // sound for a run whose "start" has not arrived yet (see take)
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'engine') { this.engine = m.port; this.engine.onmessage = (ev) => this.take(ev.data); } else if (m.type === 'start') {
        this.run = m.run; this.at = m.at; this.offset = 0;
        this.queue = this.early.filter((c) => c.run === m.run);
        this.early = this.early.filter((c) => c.run > m.run);
      } else if (m.type === 'stop') { this.run = 0; this.queue = []; } else if (m.type === 'volume') this.volume = m.value;
    };
  }
  /**
   * Sound from the engine. "start" comes from the window and the sound from the engine, by two
   * different paths, so the first sound of a run can get here before its "start" does. It is kept
   * until then: dropping it would lose the first tenth of a second and leave everything after it
   * early against the picture. Runs are numbered upwards, so sound of an older run is never kept.
   */
  take(m) {
    if (m.type !== 'chunk') return;
    if (m.run === this.run && this.run) this.queue.push(m);
    else if (m.run > this.run && this.early.length < 64) this.early.push(m);
  }
  process(_inputs, outputs) {
    const out = outputs[0], left = out[0], right = out[1] || out[0], n = left.length;
    let done = 0, peak = 0;
    while (this.run && done < n && this.queue.length) {
      const chunk = this.queue[0], count = Math.min(n - done, chunk.left.length - this.offset);
      // the count is of what is really heard: each piece says where on the timeline it begins
      if (this.offset === 0) this.at = chunk.at - done;
      for (let i = 0; i < count; i++) {
        const l = chunk.left[this.offset + i] * this.volume, r = chunk.right[this.offset + i] * this.volume;
        left[done + i] = l; right[done + i] = r;
        const a = Math.abs(l) > Math.abs(r) ? Math.abs(l) : Math.abs(r);
        if (a > peak) peak = a;
      }
      done += count; this.offset += count;
      if (this.offset >= chunk.left.length) { this.queue.shift(); this.offset = 0; }
    }
    if (this.run) {
      this.at += done;
      // tell the window (for the clock and the meter) and the engine (so it knows how far ahead it is)
      if (++this.quanta % 2 === 0 || done < n) {
        // `at` counts to the end of this block, so the time given is the end of this block too
        this.port.postMessage({ type: 'heard', run: this.run, at: this.at, time: currentTime + n / sampleRate, starved: done < n, peak });
        if (this.engine) this.engine.postMessage({ type: 'heard', run: this.run, at: this.at });
      }
    }
    return true;
  }
}
registerProcessor('insys-player', Player);
