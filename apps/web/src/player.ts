// Gapless playback of audio pieces as they arrive (Web Audio, scheduled back to back).

export interface EnqueueOptions { gap?: number; onStart?: () => void; onEnd?: () => void }

export class Player {
  sampleRate: number;
  ctx: AudioContext | null;
  next: number;
  sources: Set<AudioBufferSourceNode>;
  timers: Set<{time: number; fn: () => void}>;
  poll: ReturnType<typeof setInterval> | null = null;
  /** all pieces go through it: duck() turns them down */
  out: GainNode | null = null;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.ctx = null;
    this.next = 0;
    this.sources = new Set();
    this.timers = new Set();
  }

  /** Call from a click handler: browsers only start audio after a user gesture. */
  unlock(): Promise<void> {
    if (!this.ctx) {
      this.ctx = new AudioContext({sampleRate: this.sampleRate});
      this.out = this.ctx.createGain();
      this.out.connect(this.ctx.destination);
    }
    return this.ctx.resume();
  }

  /** Plays audio (Float32Array) after everything already queued; gap: seconds of silence before it.
   *  onStart and onEnd fire when this piece starts and stops sounding. Returns the delay until it starts, in s. */
  enqueue(audio: Float32Array, {gap = 0, onStart, onEnd}: EnqueueOptions = {}): number {
    const ctx = this.ctx!;
    const buffer = ctx.createBuffer(1, audio.length, this.sampleRate);
    buffer.copyToChannel(audio as Float32Array<ArrayBuffer>, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.out!);
    const start = Math.max(ctx.currentTime + 0.02, this.next + gap);
    source.start(start);
    this.next = start + buffer.duration;
    this.sources.add(source);
    source.onended = () => { this.sources.delete(source); onEnd?.(); };
    if (onStart) this.at(start, onStart);
    return start - ctx.currentTime;
  }

  // Events follow the audio clock (polled), so they stay in step while playback is paused.
  at(time: number, fn: () => void): void {
    this.timers.add({time, fn});
    if (!this.poll) this.poll = setInterval(() => {
      const now = this.ctx!.currentTime;
      for (const event of this.timers) if (event.time <= now) { this.timers.delete(event); event.fn(); }
      if (!this.timers.size) { clearInterval(this.poll!); this.poll = null; }
    }, 40);
  }

  get playing(): boolean { return !!this.ctx && this.next > this.ctx.currentTime; }

  /** Quieter (level 0..1) or back to full, within ~0.1 s (voice chat: while the person may be interrupting). */
  duck(level = 0.25): void {
    if (!this.ctx || !this.out) return;
    this.out.gain.cancelScheduledValues(this.ctx.currentTime);
    this.out.gain.setTargetAtTime(level, this.ctx.currentTime, 0.04);
  }

  pause() { return this.ctx?.suspend(); }
  resume() { return this.ctx?.resume(); }

  stop(): void {
    for (const s of this.sources) { s.onended = null; try { s.stop(); } catch {} }
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    this.sources.clear(); this.timers.clear();
    this.next = 0;
  }
}
