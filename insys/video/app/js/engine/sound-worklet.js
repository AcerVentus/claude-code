// The loudspeaker end of playback. It plays the mixed sound the engine sends, counts every sample
// it has played, and says so: that count is the clock the picture follows, so the two cannot drift.
// With nothing to play (the engine is still reading a file) it plays silence and the count stands still.
class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.run = 0; this.at = 0; this.queue = []; this.offset = 0; this.engine = null; this.quanta = 0; this.volume = 1;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'engine') { this.engine = m.port; this.engine.onmessage = (ev) => this.take(ev.data); } else if (m.type === 'start') { this.run = m.run; this.at = m.at; this.queue = []; this.offset = 0; } else if (m.type === 'stop') { this.run = 0; this.queue = []; } else if (m.type === 'volume') this.volume = m.value;
    };
  }
  take(m) { if (m.type === 'chunk' && m.run === this.run && this.run) this.queue.push(m); }
  process(_inputs, outputs) {
    const out = outputs[0], left = out[0], right = out[1] || out[0], n = left.length;
    let done = 0, peak = 0;
    while (this.run && done < n && this.queue.length) {
      const chunk = this.queue[0], count = Math.min(n - done, chunk.left.length - this.offset);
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
        this.port.postMessage({ type: 'heard', run: this.run, at: this.at, time: currentTime, starved: done < n, peak });
        if (this.engine) this.engine.postMessage({ type: 'heard', run: this.run, at: this.at });
      }
    }
    return true;
  }
}
registerProcessor('insys-player', Player);
