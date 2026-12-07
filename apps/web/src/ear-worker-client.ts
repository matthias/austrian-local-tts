// The ear in ear-worker.ts, as the page sees it: WorkerEar (the whole ear there: VAD, decider and state machine; speech
// recognition answered here), or the models alone for an ear on the main thread: WorkerVad (Silero), WorkerDecider
// (flash-turn).
import type { Decider, Ear, EarEvent, EarMode, Recognizer } from "../../../core/src/voice-chat/ear.ts";
import type { Vad } from "../../../core/src/voice-chat/vad.ts";
import type { EarWorkerReply, EarWorkerRequest } from "./ear-worker.ts";

type Barge = {interrupts: number; listens: number; other: number};

export class EarWorker {
  worker: Worker;
  /** what loaded: Silero, flash-turn */
  models: {vad: boolean; decider: boolean} | null = null;
  private pending = new Map<number, {resolve: (v: never) => void; reject: (e: Error) => void}>();
  private seq = 0;
  private loading: Promise<{vad: boolean; decider: boolean}> | null = null;
  private onReady: ((m: Extract<EarWorkerReply, {type: "ready"}>) => void) | null = null;
  private onLoadError: ((e: Error) => void) | null = null;
  private ear: WorkerEar | null = null;

  constructor(workerUrl = new URL("ear-worker.js", import.meta.url)) {
    // A worker must come from the page's origin; from elsewhere (a CDN) it starts as a same-origin module that imports it.
    this.worker = workerUrl.origin === location.origin ? new Worker(workerUrl, {type: "module"})
      : new Worker(URL.createObjectURL(new Blob([`import ${JSON.stringify(workerUrl.href)};`], {type: "text/javascript"})), {type: "module"});
    this.worker.onmessage = ({data}: MessageEvent<EarWorkerReply>) => {
      switch (data.type) {
        case "ready": this.onReady?.(data); break;
        case "ear-event": this.ear?.onevent(data.event); break;
        case "ear-log": this.ear?.log(data.message); break;
        case "transcribe": this.ear?.transcribe(data.id, data.audio, data.fast, data.lang); break;
        case "error": if (data.id === undefined) { this.onLoadError?.(new Error(data.message)); break; } // else: fall through
        case "result": {
          const p = this.pending.get(data.id!);
          this.pending.delete(data.id!);
          if (data.type === "result") p?.resolve(data.value as never);
          else p?.reject(new Error(data.message));
        }
      }
    };
  }

  post(request: EarWorkerRequest) { this.worker.postMessage(request); }

  /** base: the folder with models/ and vendor/. Says which models loaded (errors in the console). Once. */
  load(base: URL, {vad = true, decider = true} = {}): Promise<{vad: boolean; decider: boolean}> {
    return this.loading ??= new Promise((resolve, reject) => {
      this.onLoadError = reject;
      this.onReady = (m) => {
        for (const e of m.errors) console.warn("voice-chat:", e);
        this.models = {vad: m.vad, decider: m.decider};
        resolve(this.models);
      };
      this.post({type: "load", base: base.href, vad, decider});
    });
  }

  /** The ear in the worker (one per worker; a new one replaces the old). vad: "silero" needs Silero loaded, else the
   *  level detector runs there. */
  startEar(recognizer: Recognizer, {vad = "silero", decider = true, lang = "de", partials = true, log = () => {}}:
    {vad?: "silero" | "energy"; decider?: boolean; lang?: string; partials?: boolean; log?: (m: string) => void} = {}): WorkerEar {
    this.ear = new WorkerEar(this, recognizer, log);
    this.post({type: "ear-start", vad, decider, lang, partials});
    return this.ear;
  }

  ask<T>(request: (id: number) => EarWorkerRequest): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {resolve: resolve as (v: never) => void, reject});
      this.post(request(id));
    });
  }

  terminate() {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error("ear worker stopped"));
    this.pending.clear();
  }
}

/** The ear in the worker. Frames go there as they come; speech recognition is answered here, by the page's recognizer. */
export class WorkerEar implements Ear {
  onevent: (event: EarEvent) => void = () => {};
  ew: EarWorker;
  recognizer: Recognizer;
  log: (message: string) => void;

  constructor(ew: EarWorker, recognizer: Recognizer, log: (message: string) => void) {
    this.ew = ew; this.recognizer = recognizer; this.log = log;
  }

  transcribe(id: number, audio: Float32Array, fast: boolean, lang: string) {
    this.recognizer.transcribe(audio, {fast, lang}).then(
      ({text, lang: heard}) => this.ew.post({type: "transcribed", id, text, lang: heard}),
      (e) => this.ew.post({type: "transcribe-error", id, message: String((e as Error)?.message ?? e)}));
  }

  push(audio: Float32Array) { this.ew.post({type: "ear-push", audio}); }
  setMode(mode: EarMode) { this.ew.post({type: "ear-mode", mode}); }
  said(text: string) { this.ew.post({type: "ear-said", text}); }
  close() { this.ew.post({type: "ear-close"}); }
}

/** Silero VAD in the worker, for an ear on the main thread. */
export class WorkerVad implements Vad {
  ew: EarWorker;
  constructor(ew: EarWorker) { this.ew = ew; }
  probability(frame: Float32Array): Promise<number> { return this.ew.ask((id) => ({type: "vad", id, frame})); }
  reset() { this.ew.post({type: "vad-reset"}); }
}

/** flash-turn in the worker, for an ear on the main thread. */
export class WorkerDecider implements Decider {
  ew: EarWorker;
  constructor(ew: EarWorker) { this.ew = ew; }
  finished(text: string): Promise<boolean | null> { return this.ew.ask((id) => ({type: "finished", id, text})); }
  barge(said: string, text: string): Promise<Barge | null> { return this.ew.ask((id) => ({type: "barge", id, said, text})); }
}
