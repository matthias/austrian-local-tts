// Takes the place of web/src/player.ts in the content script: the audio is made and played in the extension's host page
// (host.js), where no page can block it and no click on the page is needed. Same interface as web/src/player.ts; "audio"
// is the {key, length} the host sent in place of the samples.

import { send, listen } from "./shim.js";

const players = new Set();
listen((m) => { if (m.p) for (const p of players) p.receive(m); });

export class Player {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.next = 0;
    this.open = new Map();           // key -> {onStart, onEnd} of pieces not yet played to the end
    this.pausedAt = null;
    this.pausedMs = 0;
    const player = this;
    // The host's audio clock, estimated: only used for "how much is queued ahead".
    this.ctx = {get currentTime() { return ((player.pausedAt ?? performance.now()) - player.pausedMs) / 1000; }};
    this.onPreempt = this.onBlocked = null;
    players.add(this);
  }

  unlock() { return send({p: "unlock", sampleRate: this.sampleRate}); }

  enqueue(audio, {gap = 0, onStart, onEnd} = {}) {
    const start = Math.max(this.ctx.currentTime + 0.02, this.next + gap);
    this.next = start + audio.length / this.sampleRate;
    this.open.set(audio.key, {onStart, onEnd});
    send({p: "enqueue", key: audio.key, gap});
    return start - this.ctx.currentTime;
  }

  receive(m) {
    if (m.p === "preempt") { this.onPreempt?.(); return; }     // another tab reads now
    if (m.p === "blocked") { this.onBlocked?.(); return; }     // the host's audio did not start
    const piece = this.open.get(m.key);
    if (!piece) return;
    if (m.p === "start") piece.onStart?.();
    if (m.p === "end") { this.open.delete(m.key); piece.onEnd?.(); }
  }

  get playing() { return this.open.size > 0; }

  pause() { this.pausedAt ??= performance.now(); return send({p: "pause"}); }
  resume() {
    if (this.pausedAt !== null) { this.pausedMs += performance.now() - this.pausedAt; this.pausedAt = null; }
    return send({p: "resume"});
  }

  stop() {
    this.open.clear();
    this.next = 0;
    if (this.pausedAt !== null) { this.pausedMs += performance.now() - this.pausedAt; this.pausedAt = null; }
    send({p: "stop"});
  }
}
