// The ear: listens the whole time, also while the assistant speaks, and says when the person's turn ends and when they
// interrupt. A port of flash-voice's ear.py (flashvoice/ear.py) without its I/O: 16 kHz Float32 audio in, events out.
// The host says what the assistant is doing (setMode: listening / thinking / speaking / off) and what it is saying
// (said: for the echo check).
//
// * listening: the utterance starts at the first voice (with ~0.4 s before it, so the first syllable is kept). At the
//   first pause (0.4 s) it is transcribed and the decider is asked "is the thought finished?" - yes: "end" at once;
//   no: wait up to 1.8 s of silence. Without a decider: 1.1 s of silence.
// * speaking / thinking: a voice for 160 ms -> "duck" (turn the assistant down). Its first part is transcribed: the
//   assistant's own words coming back (echo), nothing, or "mhm", "ja", "genau" ... -> "resume". Otherwise the decider:
//   interrupts / listens / talks to someone else; without one, two words or more interrupt. Interruption -> "barge": the
//   host stops the assistant, and the utterance goes on being heard from its first syllable.
//
// Events: speech, partial, pause, reset, end {text, lang}, duck, resume, barge. RemoteEar speaks the same over
// flash-voice's WebSocket /api/ear, for a host that runs the ear on a server.
import { FRAME, FRAME_MS, SAMPLE_RATE, type Vad } from "./vad.ts";

export type EarMode = "listening" | "thinking" | "speaking" | "off";
export type EarEvent =
  | {e: "speech"; again?: boolean} | {e: "partial"; text: string} | {e: "pause"} | {e: "reset"}
  | {e: "end"; text: string; lang: string} | {e: "duck"} | {e: "resume"} | {e: "barge"};

/** Speech to text. audio: 16 kHz mono. fast: a quick look (live transcript, the interruption check), may be rougher. */
export interface Recognizer {
  transcribe(audio: Float32Array, options: {fast: boolean; lang: string}): Promise<{text: string; lang?: string}>;
}

/** The two questions of flash-voice's decider (flash-turn, an LLM, ...). null: no answer, the rules decide. */
export interface Decider {
  finished(text: string, lang: string): Promise<boolean | null>;
  barge(said: string, text: string, lang: string): Promise<{interrupts: number; listens: number; other: number} | null>;
}

/** What VoiceChat needs from an ear: LocalEar here, RemoteEar on a server. */
export interface Ear {
  onevent: (event: EarEvent) => void;
  /** 16 kHz mono, any length */
  push(audio: Float32Array): void | Promise<void>;
  setMode(mode: EarMode): void;
  said(text: string): void;
  close(): void;
}

const PRE_ROLL = 13;                  // frames kept before the voice starts (~0.4 s)
const START_P = 0.5, KEEP_P = 0.35;   // a voice starts above START_P and goes on above KEEP_P
const LISTEN_START_FRAMES = 3;        // ~100 ms of voice: someone speaks
const BARGE_START_FRAMES = 5;         // while the assistant speaks: ~160 ms (echo remains and clicks are shorter)
const PAUSE_CHECK_MS = 400;           // first pause: transcribe, ask the decider whether the thought is finished
const END_SURE_MS = 1100;             // end of turn without the decider
const END_MAX_MS = 1800;              // the decider said "not finished": wait this long at most
const MAX_UTTER_S = 30;
const BARGE_DECIDE_MS = 700;          // voice this long while the assistant speaks: decide (or earlier, when it stops)
const BARGE_FORCE_MS = 2500;          // still speaking after this long: an interruption, whatever else
const SLOW_S = 0.6, SLOW_RTF = 0.25;  // recognition slower than this (and than 1/4 of the audio): no live transcript
const PARTIAL_EVERY_MS = 1000;
const BC = "m+h*m+|hm+|uh[- ]?huh|aha|ah|oh|ja+|jo|jaja|eh|genau|okay|ok|gut|passt|stimmt|richtig|super|alles klar|verstehe|" +
  "achso|ach so|na ja|nein|nee|danke|yes|yeah|yep|yup|right|sure|cool|nice|i see|got it|true|no|nope|thanks";
/** one or more backchannels: "ja genau", "okay, alles klar", "jo eh" */
export const BACKCHANNEL = new RegExp(`^[^\\p{L}\\p{N}]*(?:${BC})(?:[^\\p{L}\\p{N}]+(?:${BC}))*[^\\p{L}\\p{N}]*$`, "iu");
/** Whisper's well-known hallucinations on silence and noise */
export const JUNK = /^[^\p{L}\p{N}]*(untertitel.*|vielen dank\.?|thank you\.?|thanks for watching.*|bye\.?|tschüss\.?|subtitles by.*|amara\.org.*)[^\p{L}\p{N}]*$/iu;

const words = (t: string) => (t || "").toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];

/** What the microphone heard is (mostly) the assistant's own voice: most of its words are in what it just said. */
export function isEcho(heard: string, said: string): boolean {
  const h = words(heard), s = new Set(words(said));
  if (!h.length || !s.size) return false;
  return h.filter((w) => s.has(w)).length / h.length >= 0.6;
}

const join = (frames: Float32Array[]) => {
  const out = new Float32Array(frames.reduce((n, f) => n + f.length, 0));
  let o = 0;
  for (const f of frames) { out.set(f, o); o += f.length; }
  return out;
};

interface Check { n: number; text: string | null; lang: string; finished: boolean | null }

export interface LocalEarOptions {
  vad: Vad;
  recognizer: Recognizer;
  decider?: Decider | null;
  /** the language until one is heard */
  lang?: string;
  /** live transcript while the person speaks ("partial"); switched off by itself when recognition is slow */
  partials?: boolean;
  log?: (message: string) => void;
}

export class LocalEar implements Ear {
  onevent: (event: EarEvent) => void = () => {};
  vad: Vad;
  recognizer: Recognizer;
  decider: Decider | null;
  lang: string;
  partials: boolean;
  log: (message: string) => void;
  mode: EarMode = "listening";
  private pre: Float32Array[] = [];
  private buf = new Float32Array(0);
  private saidList: string[] = [];   // the assistant's last sentences (echo)
  private barged = 0;
  private chain: Promise<void> = Promise.resolve();
  private closed = false;
  // the utterance being heard (reset)
  private gen = 0;
  private utt: Float32Array[] | null = null;
  private run = 0;                   // frames of voice in a row (before it counts as speech)
  private voiced = 0;                // ms of voice in the utterance
  private silence = 0;               // ms of silence since the last voice
  private checked: Check | null = null;   // the last pause check
  private task: Promise<void> | null = null;   // a running pause or interruption check
  private barge: null | "ducked" | "deciding" = null;
  private lastVoice = 0;             // index of the last frame with voice in utt
  private ptask: Promise<void> | null = null;   // a running live transcript
  private plast = 0;
  private paused = false;            // "pause" was sent (the host may show "one moment")

  constructor({vad, recognizer, decider = null, lang = "de", partials = true, log = () => {}}: LocalEarOptions) {
    this.vad = vad; this.recognizer = recognizer; this.decider = decider; this.lang = lang; this.partials = partials;
    this.log = (m) => log(`[ear] ${m}`);
    this.reset();
  }

  private reset() {
    this.gen++;
    this.utt = null; this.run = 0; this.voiced = 0; this.silence = 0; this.checked = null; this.task = null;
    this.barge = null; this.lastVoice = 0; this.ptask = null; this.plast = 0; this.paused = false;
  }

  private send(event: EarEvent) { try { this.onevent(event); } catch (e) { console.error(e); } }

  private wentSlow(seconds: number, audioSeconds: number) {
    if (this.partials && seconds > SLOW_S && seconds > SLOW_RTF * audioSeconds) {
      this.partials = false;
      this.log(`slow speech recognition (${seconds.toFixed(1)} s for ${audioSeconds.toFixed(1)} s): no live transcript`);
    }
  }

  private async transcribe(frames: Float32Array[], fast: boolean) {
    const t0 = performance.now(), audio = join(frames);
    const r = await this.recognizer.transcribe(audio, {fast, lang: this.lang});
    this.wentSlow((performance.now() - t0) / 1000, audio.length / SAMPLE_RATE);
    return {text: (r.text || "").trim(), lang: r.lang || this.lang};
  }

  // ---------------------------------------------------------------- what the host says
  setMode(mode: EarMode) {
    if (mode === this.mode) return;
    if ((mode === "speaking" || mode === "thinking") && this.utt && performance.now() - this.barged < 2000) return;   // late, right after a barge
    const old = this.mode;
    this.mode = mode;
    if (mode === "listening" && (old === "speaking" || old === "thinking") && this.barge) return;   // the utterance goes on
    if ((old === "speaking" && mode === "thinking") || (old === "thinking" && mode === "speaking")) return;   // both the assistant's turn
    if (this.barge) { this.log(`mode ${old} -> ${mode}: check dropped`); this.send({e: "resume"}); }
    this.reset();
  }

  said(text: string) {
    this.saidList.push(String(text || "").slice(0, 500));
    if (this.saidList.length > 4) this.saidList.shift();
  }

  close() { this.closed = true; this.reset(); }

  // ---------------------------------------------------------------- the microphone
  /** Frames are handled one after the other; the promise resolves when this audio is through. */
  push(audio: Float32Array): Promise<void> {
    this.chain = this.chain.then(async () => {
      if (this.closed) return;
      const all = new Float32Array(this.buf.length + audio.length);
      all.set(this.buf); all.set(audio, this.buf.length);
      let o = 0;
      for (; o + FRAME <= all.length; o += FRAME) await this.frame(all.slice(o, o + FRAME));
      this.buf = all.slice(o);
    }).catch((e) => this.log(`frame: ${e}`));
    return this.chain;
  }

  private async frame(f: Float32Array) {
    const p = await this.vad.probability(f);
    if (this.mode === "off" || this.closed) return;   // interrupting switched off: deaf while the assistant has its turn
    if (!this.utt) {
      this.pre.push(f);
      if (this.pre.length > PRE_ROLL) this.pre.shift();
      const need = this.mode === "listening" ? LISTEN_START_FRAMES : BARGE_START_FRAMES;
      this.run = p >= START_P ? this.run + 1 : 0;
      if (this.run >= need) {
        this.utt = this.pre; this.pre = [];
        this.voiced = this.run * FRAME_MS; this.silence = 0;
        if (this.mode === "listening") this.send({e: "speech"});
        else {   // the assistant speaks or thinks: turn it down, then find out what it is
          this.barge = "ducked";
          this.send({e: "duck"});
          this.log("voice while the assistant speaks - quieter");
        }
      }
      return;
    }
    this.utt.push(f);
    if (p >= KEEP_P) {
      this.voiced += FRAME_MS; this.silence = 0; this.lastVoice = this.utt.length;
      if (this.paused && this.mode === "listening") { this.paused = false; this.send({e: "speech", again: true}); }
      if (this.checked && this.checked.n < this.lastVoice) this.checked = null;   // spoke on after the pause
    } else this.silence += FRAME_MS;
    if (this.mode === "listening") {
      if (this.partials && !this.ptask && !this.task && this.voiced >= 600 && this.silence < 300 && performance.now() - this.plast >= PARTIAL_EVERY_MS) {
        this.plast = performance.now();
        this.ptask = this.partial(this.utt.slice(-625), this.gen);   // the last 20 s
      }
      await this.listening();
    } else await this.speaking();
  }

  // ---------------------------------------------------------------- the person's turn
  private async listening() {
    if (!this.utt) return;
    if (this.utt.length * FRAME_MS > MAX_UTTER_S * 1000) return this.finish();
    if (this.voiced < 200 && this.silence >= 600) {   // a click, a cough: not speech
      this.log("too short - dropped");
      this.reset();
      return this.send({e: "reset"});
    }
    if (this.silence >= PAUSE_CHECK_MS && !this.checked && !this.task) {
      this.task = this.pauseCheck(this.utt.length, this.gen);
      if (!this.paused) { this.paused = true; this.send({e: "pause"}); }
    }
    if (this.checked?.finished === true && this.silence >= PAUSE_CHECK_MS) return this.finish();
    const limit = this.checked ? (this.checked.finished === false ? END_MAX_MS : END_SURE_MS) : (this.decider ? END_MAX_MS : END_SURE_MS);
    if (this.silence >= limit && !this.task) await this.finish();
  }

  private async partial(frames: Float32Array[], gen: number) {
    try {
      const {text} = await this.transcribe(frames, true);
      if (gen === this.gen && this.utt && this.mode === "listening" && text) this.send({e: "partial", text});
    } catch { /* the pause check will say it */ } finally { if (gen === this.gen) this.ptask = null; }
  }

  private async pauseCheck(n: number, gen: number) {
    const frames = this.utt!.slice(0, n);
    await Promise.resolve();   // this.task is set before the check can end
    try {
      const t0 = performance.now();
      const {text, lang} = await this.transcribe(frames, false);
      const t1 = performance.now();
      let finished: boolean | null = null;
      if (this.decider && text && !JUNK.test(text))
        try { finished = await this.decider.finished(text, lang); } catch { finished = null; }
      if (gen !== this.gen) return;
      if (this.utt && this.lastVoice <= n) {
        this.checked = {n, text, lang, finished};
        this.log(`pause: ${finished ? "finished" : finished === false ? "not finished" : "no decider"} ` +
          `(recognition ${((t1 - t0) / 1000).toFixed(2)} s, decider ${((performance.now() - t1) / 1000).toFixed(2)} s)`);
      }
    } catch (e) {
      this.log(`pause check: ${e}`);
      if (gen === this.gen) this.checked = {n, text: null, lang: this.lang, finished: null};   // the pause alone ends it
    } finally {
      if (gen === this.gen) this.task = null;
    }
    if (gen === this.gen && this.utt && this.mode === "listening") await this.listening();
  }

  private async finish() {
    const frames = this.utt!, chk = this.checked, last = this.lastVoice, gen = this.gen;
    this.mode = "thinking";   // until the host says otherwise
    let text = "", lang = this.lang;
    if (chk && chk.text !== null && chk.n >= last) ({text, lang} = chk as {text: string; lang: string});   // nothing said since the check
    else try { ({text, lang} = await this.transcribe(frames, false)); } catch (e) { this.log(`speech recognition: ${e}`); }
    if (gen !== this.gen) return;
    this.reset();
    if (!text || JUNK.test(text)) {
      this.log("nothing understandable - dropped");
      this.mode = "listening";
      return this.send({e: "reset"});
    }
    this.lang = lang || this.lang;
    this.log(`utterance finished (${(frames.length * FRAME_MS / 1000).toFixed(1)} s)`);
    this.send({e: "end", text, lang: this.lang});
  }

  // ---------------------------------------------------------------- while the assistant speaks: interruption?
  private async speaking() {
    if (this.barge === "ducked") {
      if (this.voiced >= BARGE_DECIDE_MS || (this.silence >= 350 && this.voiced >= 100)) {
        this.barge = "deciding";
        this.task = this.bargeCheck(this.utt!.length, this.gen);
      } else if (this.silence >= 600) {   // too short to be anything
        this.log("too short - go on");
        this.send({e: "resume"});
        this.reset();
      }
    } else if (this.barge === "deciding" && this.voiced >= BARGE_FORCE_MS) this.doBarge("speaks long");
  }

  private async bargeCheck(n: number, gen: number) {
    const frames = this.utt!.slice(0, n);
    await Promise.resolve();
    try {
      const {text, lang} = await this.transcribe(frames, true);
      const said = this.saidList.join(" ");
      if (gen !== this.gen || this.barge !== "deciding") return;
      if (!text || JUNK.test(text) || isEcho(text, said)) {
        this.log("echo or nothing - go on");
        this.send({e: "resume"});
        return this.reset();
      }
      const w = words(text), long = w.length >= 4 && this.voiced >= 1000;
      let verdict: "interrupts" | "listens" | "other";
      if (BACKCHANNEL.test(text)) verdict = "listens";
      else if (this.decider) {
        try {
          const p = await this.decider.barge(said, text, lang);
          if (!p) verdict = long || w.length >= 2 ? "interrupts" : "listens";
          else {
            verdict = (Object.keys(p) as (keyof typeof p)[]).reduce((a, b) => (p[a] >= p[b] ? a : b));
            if (long && !(verdict === "other" && p.other >= 0.8)) verdict = "interrupts";   // a longer turn: only a clear "someone else" goes on
          }
        } catch { verdict = "interrupts"; }
      } else verdict = long || w.length >= 2 ? "interrupts" : "listens";
      if (gen !== this.gen || this.barge !== "deciding") return;
      if (verdict === "interrupts") this.doBarge("interruption");
      else { this.log(`${verdict} - go on`); this.send({e: "resume"}); this.reset(); }
    } catch (e) {
      this.log(`interruption check: ${e}`);
      if (gen === this.gen && this.barge) { this.send({e: "resume"}); this.reset(); }
    } finally {
      if (gen === this.gen) this.task = null;
    }
  }

  /** The assistant stops; what the person says is heard on from its first syllable. */
  private doBarge(why: string) {
    this.log(`interruption (${why})`);
    this.barge = null; this.mode = "listening"; this.checked = null; this.barged = performance.now();
    this.send({e: "barge"});
  }
}

/** The ear on a server that speaks flash-voice's protocol (WS /api/ear): 16 kHz 16-bit mono PCM as binary frames,
 *  {"t":"mode"} and {"t":"said"} as text; events back as {"e": ...}. ready() resolves on its "ready". */
export class RemoteEar implements Ear {
  onevent: (event: EarEvent) => void = () => {};
  ws: WebSocket;
  private mode: EarMode | "" = "";
  private readyPromise: Promise<boolean>;

  constructor(url: string | URL) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = "arraybuffer";
    this.readyPromise = new Promise((resolve) => {
      this.ws.onmessage = (m) => {
        let event: {e: string} | null = null;
        try { event = JSON.parse(String(m.data)); } catch { return; }
        if (event?.e === "ready") resolve(true);
        else if (event) this.onevent(event as EarEvent);
      };
      this.ws.onerror = () => resolve(false);
      this.ws.onclose = () => resolve(false);
    });
  }

  ready(): Promise<boolean> { return this.readyPromise; }

  push(audio: Float32Array) {
    if (this.ws.readyState !== WebSocket.OPEN || this.ws.bufferedAmount > 256000) return;   // back-pressure: drop
    const pcm = Int16Array.from(audio, (v) => Math.max(-1, Math.min(1, v)) * 32767);
    this.ws.send(pcm.buffer);
  }

  private json(message: object) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message)); }
  setMode(mode: EarMode) { if (mode !== this.mode) { this.mode = mode; this.json({t: "mode", mode}); } }
  said(text: string) { if (text) this.json({t: "said", text}); }
  close() { this.ws.onclose = null; this.ws.close(); }
}
