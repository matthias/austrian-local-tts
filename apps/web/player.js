// Gapless playback of audio pieces as they arrive (Web Audio, scheduled back to back).

export class Player {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.ctx = null;
    this.next = 0;
    this.sources = new Set();
    this.timers = new Set();
  }

  /** Call from a click handler: browsers only start audio after a user gesture. */
  unlock() {
    if (!this.ctx) this.ctx = new AudioContext({sampleRate: this.sampleRate});
    return this.ctx.resume();
  }

  /** Plays audio (Float32Array) after everything already queued; gap: seconds of silence before it.
   *  onStart and onEnd fire when this piece starts and stops sounding. Returns the delay until it starts, in s. */
  enqueue(audio, {gap = 0, onStart, onEnd} = {}) {
    const ctx = this.ctx;
    const buffer = ctx.createBuffer(1, audio.length, this.sampleRate);
    buffer.copyToChannel(audio, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const start = Math.max(ctx.currentTime + 0.02, this.next + gap);
    source.start(start);
    this.next = start + buffer.duration;
    this.sources.add(source);
    source.onended = () => { this.sources.delete(source); onEnd?.(); };
    if (onStart) this.at(start, onStart);
    return start - ctx.currentTime;
  }

  // Events follow the audio clock (polled), so they stay in step while playback is paused.
  at(time, fn) {
    this.timers.add({time, fn});
    if (!this.poll) this.poll = setInterval(() => {
      const now = this.ctx.currentTime;
      for (const event of this.timers) if (event.time <= now) { this.timers.delete(event); event.fn(); }
      if (!this.timers.size) { clearInterval(this.poll); this.poll = null; }
    }, 40);
  }

  get playing() { return !!this.ctx && this.next > this.ctx.currentTime; }

  pause() { return this.ctx?.suspend(); }
  resume() { return this.ctx?.resume(); }

  stop() {
    for (const s of this.sources) { s.onended = null; try { s.stop(); } catch {} }
    clearInterval(this.poll); this.poll = null;
    this.sources.clear(); this.timers.clear();
    this.next = 0;
  }
}
