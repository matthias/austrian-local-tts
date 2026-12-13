// VoiceChat: one spoken conversation. The ear says when the person is done (or interrupts); the dialogue answers as a
// text stream; the splitter cuts it into pieces; the speaker voices each piece; the audio out plays them back to back.
// An interruption (the ear's "barge", interrupt(), or a new turn) stops all of them at once, and the history keeps only
// what was heard of the answer. No DOM, no Web Audio: the host brings the speaker and the audio out (apps/web: the TTS
// worker and Player) and feeds the microphone (16 kHz mono) to hear().
import type { Ear, EarEvent, EarMode } from "./ear.ts";
import { Splitter } from "./splitter.ts";

export interface ChatMessage { role: "user" | "assistant"; content: string }

/** The LLM or any other dialogue backend: the answer to the history (last: the person) as text deltas. */
export interface Dialogue {
  reply(history: ChatMessage[], options: {signal: AbortSignal; lang: string}): AsyncIterable<string>;
}

/** Text to speech: the audio of one piece of text, as it is made, at sampleRate. Stops when signal aborts. */
export interface Speaker {
  sampleRate: number;
  speak(text: string, options: {signal: AbortSignal}): AsyncIterable<Float32Array>;
}

/** Playback: pieces back to back. onStart: when this piece starts to sound. */
export interface AudioOut {
  play(audio: Float32Array, sampleRate: number, onStart?: () => void): void;
  /** stop at once and forget what is queued */
  stop(): void;
  /** quieter while the ear checks whether the person interrupts */
  duck(on: boolean): void;
  /** resolves when everything queued has been played */
  idle(): Promise<void>;
}

export type ChatState = "off" | "listening" | "thinking" | "speaking";

export interface VoiceChatEvents {
  state: {state: ChatState};
  /** the ear heard a voice (listening) */
  speech: Record<string, never>;
  /** live transcript of the person */
  partial: {text: string};
  /** the person's turn, as it goes into the history */
  user: {text: string; lang: string};
  /** the answer so far (text as the dialogue streams it) */
  delta: {text: string; content: string};
  /** a piece starts to sound */
  piece: {text: string};
  /** the answer is through: complete, or interrupted after what was heard */
  answer: {content: string; heard: string; interrupted: boolean};
  duck: {on: boolean};
  error: {message: string};
}
type Listener<K extends keyof VoiceChatEvents> = (detail: VoiceChatEvents[K]) => void;

export interface VoiceChatOptions {
  ear: Ear;
  dialogue: Dialogue;
  speaker: Speaker;
  out: AudioOut;
  /** the person may interrupt by voice (else the ear is deaf while the assistant has its turn) */
  barge?: boolean;
  lang?: string;
  history?: ChatMessage[];
}

/** An async queue: put() on one side, for-await on the other; close() ends it. */
class Queue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiting: ((r: IteratorResult<T>) => void) | null = null;
  private closed = false;
  put(item: T) { if (this.waiting) { this.waiting({value: item, done: false}); this.waiting = null; } else this.items.push(item); }
  close() { this.closed = true; this.waiting?.({value: undefined, done: true}); this.waiting = null; }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {next: () => this.items.length ? Promise.resolve({value: this.items.shift()!, done: false})
      : this.closed ? Promise.resolve({value: undefined, done: true}) : new Promise((r) => { this.waiting = r; })};
  }
}

export class VoiceChat {
  ear: Ear;
  dialogue: Dialogue;
  speaker: Speaker;
  out: AudioOut;
  barge: boolean;
  lang: string;
  history: ChatMessage[];
  state: ChatState = "off";
  /** start() was called (and not stop()): between turns the ear listens; else typed turns only */
  started = false;
  /** A host that answers some turns itself (a correction of the pronunciation, corrections.ts): what the assistant
   *  says to this turn in place of the dialogue's answer, or null. */
  intercept: ((text: string, lang: string) => Promise<string | null>) | null = null;
  private turn = 0;                      // a new turn or an interruption makes the running one old
  private abort: AbortController | null = null;
  private closeTurn: ((interrupted: boolean) => void) | null = null;   // puts the running answer into the history
  private listeners = new Map<keyof VoiceChatEvents, Set<Listener<never>>>();

  constructor({ear, dialogue, speaker, out, barge = true, lang = "de", history = []}: VoiceChatOptions) {
    this.ear = ear; this.dialogue = dialogue; this.speaker = speaker; this.out = out; this.barge = barge; this.lang = lang;
    this.history = history;
    ear.onevent = (e) => this.earEvent(e);
  }

  on<K extends keyof VoiceChatEvents>(type: K, fn: Listener<K>): () => void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn as Listener<never>);
    return () => { this.listeners.get(type)!.delete(fn as Listener<never>); };
  }

  private emit<K extends keyof VoiceChatEvents>(type: K, detail: VoiceChatEvents[K]) {
    for (const fn of this.listeners.get(type) ?? []) try { (fn as Listener<K>)(detail); } catch (e) { console.error(e); }
  }

  private setState(state: ChatState) {
    if (state === this.state) return;
    this.state = state;
    const mode: EarMode = state === "listening" ? "listening" : state === "off" ? "off" : this.barge ? state : "off";
    this.ear.setMode(mode);
    this.emit("state", {state});
  }

  /** Start listening (the microphone feeds hear()). */
  start() { this.started = true; if (this.state === "off") this.setState("listening"); }

  /** Stop everything; the ear goes deaf. */
  stop() { this.started = false; this.cancel(); this.setState("off"); }

  /** 16 kHz mono from the microphone (any length). */
  hear(audio: Float32Array) { if (this.state !== "off") this.ear.push(audio); }

  /** The person typed instead of speaking: a turn like a spoken one. */
  send(text: string) { if (text.trim()) this.respond(text.trim(), this.lang); }

  /** Stop the assistant by hand (a button): back to listening. */
  interrupt() { this.cancel(); this.setState(this.started ? "listening" : "off"); }

  private cancel() {
    this.turn++;
    this.abort?.abort();
    this.abort = null;
    this.out.stop();
    this.out.duck(false);
    const close = this.closeTurn;
    this.closeTurn = null;
    close?.(true);
  }

  private earEvent(e: EarEvent) {
    if (!this.started) return;
    switch (e.e) {
      case "speech": this.emit("speech", {}); break;
      case "partial": this.emit("partial", {text: e.text}); break;
      case "end": this.respond(e.text, e.lang); break;
      case "duck": this.out.duck(true); this.emit("duck", {on: true}); break;
      case "resume": this.out.duck(false); this.emit("duck", {on: false}); break;
      case "barge":   // the ear listens on already (and keeps the utterance): only the state follows
        this.cancel();
        this.emit("duck", {on: false});
        this.state = "listening";
        this.emit("state", {state: "listening"});
        break;
    }
  }

  /** The assistant says this, unasked: like an answer (heard by the ear as its own voice, shown, kept in the history,
   *  open to interruption). aside: only said (a word played to check its pronunciation): no events but "state", and
   *  not in the history. */
  say(text: string, {aside = false}: {aside?: boolean} = {}) {
    if (!text.trim()) return;
    this.cancel();
    void this.answer(async function* () { yield text; }, aside);
  }

  /** One turn of the person: the host's own answer (intercept), else the dialogue's. */
  private respond(text: string, lang: string) {
    this.cancel();
    this.lang = lang || this.lang;
    this.history.push({role: "user", content: text});
    this.emit("user", {text, lang: this.lang});
    const chat = this;
    return this.answer(async function* (signal) {
      const own = chat.intercept ? await chat.intercept(text, chat.lang) : null;
      if (own !== null) yield own;
      else yield* chat.dialogue.reply(chat.history.slice(), {signal, lang: chat.lang});
    });
  }

  /** An answer: it streams in, its pieces are voiced and played as soon as each is ready. */
  private async answer(reply: (signal: AbortSignal) => AsyncIterable<string>, aside = false) {
    const turn = this.turn, abort = new AbortController();
    this.abort = abort;
    this.setState("thinking");
    const live = (): boolean => turn === this.turn;
    let content = "";
    const heard: string[] = [];          // pieces that started to sound
    const pieces = new Queue<string>();
    const splitter = new Splitter();
    let failed: string | null = null;
    // what the person heard is what the assistant said: an interrupted answer is kept as far as it sounded
    this.closeTurn = (interrupted) => {
      if (aside) return;
      const kept = interrupted ? (heard.length ? heard.join(" ") + " …" : "") : content;
      if (kept) this.history.push({role: "assistant", content: kept});
      this.emit("answer", {content, heard: heard.join(" "), interrupted});
    };

    // the dialogue: deltas -> pieces
    const think = (async () => {
      try {
        for await (const delta of reply(abort.signal)) {
          if (!live()) return;
          content += delta;
          if (!aside) this.emit("delta", {text: delta, content});
          for (const p of splitter.feed(delta)) pieces.put(p);
        }
        for (const p of splitter.flush()) pieces.put(p);
      } catch (e) {
        if (live() && (e as Error)?.name !== "AbortError") failed = String((e as Error)?.message ?? e);
      } finally { pieces.close(); }
    })();

    // the voice: one piece after the other, each as soon as it is complete
    const voice = (async () => {
      for await (const piece of pieces) {
        if (!live()) return;
        let first = true;
        try {
          for await (const audio of this.speaker.speak(piece, {signal: abort.signal})) {
            if (!live()) return;
            const isFirst = first;
            first = false;
            this.out.play(audio, this.speaker.sampleRate, () => {
              if (!live() || !isFirst) return;
              heard.push(piece);
              this.ear.said(piece);
              if (!aside) this.emit("piece", {text: piece});
              this.setState("speaking");
            });
          }
        } catch (e) {
          if (live() && (e as Error)?.name !== "AbortError") failed = String((e as Error)?.message ?? e);
        }
      }
    })();

    await Promise.all([think, voice]);
    if (live()) await this.out.idle();
    if (!live()) return;   // interrupted: cancel() closed the turn
    this.abort = null;
    const close = this.closeTurn;
    this.closeTurn = null;
    close?.(false);
    if (failed) this.emit("error", {message: failed});
    this.setState(this.started ? "listening" : "off");
  }
}
