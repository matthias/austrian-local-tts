// The voice chat's Speaker and AudioOut over this widget's own parts: the TTS worker (tts-worker.ts, ApptorModel.speak
// piece by piece) and Player (gapless Web Audio, with a gain for ducking).
import type { AudioOut, Speaker } from "../../../core/src/voice-chat/chat.ts";
import { spellings, type Lexicon } from "../../../core/src/apptor.ts";
import type { BackendChoice, ChunkMessage, LoadInfo, ReadMessage, ReadRequest, StatusMessage, WorkerMessage, WorkerRequest } from "./messages.ts";
import { Player } from "./player.ts";

// The model's speed input at the shown "1,0×" (tts-reader.ts BASE_SPEED).
const BASE_SPEED = 1.15;
const DICTIONARIES = "models/anglicisms-de.json models/leo-at.json models/en-cmudict.json";

export interface VoiceSettings {
  /** 0 female (F2), 1 male (M2) */
  voice: number;
  /** tempo as shown (1 = normal) */
  speed: number;
  /** 0 Hochdeutsch .. 1 Austrian */
  accent: number;
}

/** data/lexicon-at.json under base, each word in its spellings (as tts-reader.ts reads it). */
async function lexicon(base: URL): Promise<Lexicon> {
  const merged: Lexicon = await fetch(new URL("data/lexicon-at.json", base)).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  const out: Lexicon = {};
  for (const [w, phones] of Object.entries(merged)) if (!w.startsWith("_"))
    for (const v of spellings(w)) out[v] = phones;
  return out;
}

export class WorkerSpeaker implements Speaker {
  sampleRate = 24000;
  settings: VoiceSettings = {voice: 1, speed: 1, accent: 1};
  worker: Worker;
  onstatus: (status: StatusMessage) => void = () => {};
  private handlers = new Map<string, (m: WorkerMessage) => void>();
  private seq = 0;
  private loading: Promise<LoadInfo> | null = null;

  constructor(workerUrl = new URL("tts-worker.js", import.meta.url)) {
    // A worker must come from the page's origin; from elsewhere (a CDN) it starts as a same-origin module that imports it.
    this.worker = workerUrl.origin === location.origin ? new Worker(workerUrl, {type: "module"})
      : new Worker(URL.createObjectURL(new Blob([`import ${JSON.stringify(workerUrl.href)};`], {type: "text/javascript"})), {type: "module"});
    this.worker.onmessage = ({data}: MessageEvent<WorkerMessage>) => {
      if (data.type === "status") this.onstatus(data);
      else this.handlers.get(("id" in data && data.id) || "load")?.(data);
    };
  }

  private post(request: WorkerRequest, transfer: Transferable[] = []) { this.worker.postMessage(request, transfer); }

  /** base: the folder with models/, vendor/ and data/. Loads once. */
  load({base, ep = "auto", vocos = true, dictionary = DICTIONARIES, words = {}}:
    {base: URL; ep?: BackendChoice; vocos?: boolean; dictionary?: string; /** the person's own words, over the lexicon */ words?: Lexicon}): Promise<LoadInfo> {
    return this.loading ??= new Promise<LoadInfo>((resolve, reject) => {
      this.handlers.set("load", (m) => {
        if (m.type === "ready") resolve(m.info);
        else if (m.type === "error") { this.loading = null; reject(new Error(m.message)); }
      });
      lexicon(base).then((lex) => this.post({type: "load", base: base.href, ep, vocosEp: ep, vocos, lexicon: lex, dictionary}));
    }).then((info) => (Object.keys(words).length ? this.read({set: words}).then(() => info) : info));
  }

  /** Asks the voice's front end (after load): lexicon entries set or taken back (set), then each of words as it is read
   *  now, and the symbols of each of texts. */
  read(request: Omit<ReadRequest, "type" | "id" | "accent">): Promise<ReadMessage> {
    const id = `r${++this.seq}`;
    return new Promise((resolve, reject) => {
      this.handlers.set(id, (m) => {
        this.handlers.delete(id);
        if (m.type === "read") resolve(m); else reject(new Error(m.type === "error" ? m.message : m.type));
      });
      this.post({type: "read", id, accent: this.settings.accent, ...request});
    });
  }

  speak(text: string, {signal}: {signal: AbortSignal}): AsyncIterable<Float32Array> {
    return this.speakWith(text, this.settings, signal);
  }

  /** The audio pieces of text, as the worker makes them; signal cancels the request. */
  async* speakWith(text: string, settings: VoiceSettings, signal?: AbortSignal): AsyncGenerator<Float32Array> {
    const id = `s${++this.seq}`;
    const chunks: Float32Array[] = [];
    let done = false, error: Error | null = null, wake: (() => void) | null = null;
    const poke = () => { wake?.(); wake = null; };
    this.handlers.set(id, (m) => {
      if (m.type === "chunk") chunks.push((m as ChunkMessage).audio);
      else if (m.type === "done") done = true;
      else if (m.type === "error") { error = new Error(m.message); done = true; }
      poke();
    });
    const cancel = () => { this.post({type: "cancel", id}); done = true; poke(); };
    signal?.addEventListener("abort", cancel, {once: true});
    this.post({type: "speak", id, text, voice: settings.voice, speed: settings.speed * BASE_SPEED, accent: settings.accent});
    try {
      for (;;) {
        if (signal?.aborted) return;
        if (chunks.length) { yield chunks.shift()!; continue; }
        if (done) break;
        await new Promise<void>((r) => { wake = r; });
      }
      if (error) throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
      this.handlers.delete(id);
    }
  }
}

/** AudioOut over Player. unlock() from a click before the first piece. */
export class PlayerOut implements AudioOut {
  player: Player;
  constructor(player = new Player(24000)) { this.player = player; }
  unlock() { return this.player.unlock(); }
  play(audio: Float32Array, sampleRate: number, onStart?: () => void) {
    if (sampleRate !== this.player.sampleRate) throw new Error(`audio at ${sampleRate} Hz, the player plays ${this.player.sampleRate} Hz`);
    this.player.enqueue(audio, {gap: 0.08, onStart});   // a breath between pieces
  }
  stop() { this.player.stop(); }
  duck(on: boolean) { this.player.duck(on ? 0.25 : 1); }
  idle(): Promise<void> {
    return new Promise((resolve) => {
      const check = () => (this.player.playing ? setTimeout(check, 50) : resolve());
      check();
    });
  }
}
