// The ear's models in ear-worker.ts, as the ear sees them: a Vad (Silero) and a Decider (flash-turn) on the main thread
// whose answers come from the worker.
import type { Decider } from "../../../core/src/voice-chat/ear.ts";
import type { Vad } from "../../../core/src/voice-chat/vad.ts";
import type { EarWorkerReply, EarWorkerRequest } from "./ear-worker.ts";

type Barge = {interrupts: number; listens: number; other: number};

export class EarWorker {
  worker: Worker;
  private pending = new Map<number, {resolve: (v: never) => void; reject: (e: Error) => void}>();
  private seq = 0;
  private loading: Promise<{vad: Vad | null; decider: Decider | null}> | null = null;
  private onReady: ((m: Extract<EarWorkerReply, {type: "ready"}>) => void) | null = null;
  private onLoadError: ((e: Error) => void) | null = null;

  constructor(workerUrl = new URL("ear-worker.js", import.meta.url)) {
    // A worker must come from the page's origin; from elsewhere (a CDN) it starts as a same-origin module that imports it.
    this.worker = workerUrl.origin === location.origin ? new Worker(workerUrl, {type: "module"})
      : new Worker(URL.createObjectURL(new Blob([`import ${JSON.stringify(workerUrl.href)};`], {type: "text/javascript"})), {type: "module"});
    this.worker.onmessage = ({data}: MessageEvent<EarWorkerReply>) => {
      if (data.type === "ready") this.onReady?.(data);
      else if (data.type === "error" && data.id === undefined) this.onLoadError?.(new Error(data.message));
      else {
        const p = this.pending.get(data.id!);
        this.pending.delete(data.id!);
        if (data.type === "result") p?.resolve(data.value as never);
        else p?.reject(new Error(data.message));
      }
    };
  }

  post(request: EarWorkerRequest) { this.worker.postMessage(request); }

  /** base: the folder with models/ and vendor/. A model that does not load is null (errors in the console). Once. */
  load(base: URL, {vad = true, decider = true} = {}): Promise<{vad: Vad | null; decider: Decider | null}> {
    return this.loading ??= new Promise((resolve, reject) => {
      this.onLoadError = reject;
      this.onReady = (m) => {
        for (const e of m.errors) console.warn("voice-chat:", e);
        resolve({vad: m.vad ? new WorkerVad(this) : null, decider: m.decider ? new WorkerDecider(this) : null});
      };
      this.post({type: "load", base: base.href, vad, decider});
    });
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

/** Silero VAD in the worker. */
export class WorkerVad implements Vad {
  ear: EarWorker;
  constructor(ear: EarWorker) { this.ear = ear; }
  probability(frame: Float32Array): Promise<number> { return this.ear.ask((id) => ({type: "vad", id, frame})); }
  reset() { this.ear.post({type: "vad-reset"}); }
}

/** flash-turn in the worker. */
export class WorkerDecider implements Decider {
  ear: EarWorker;
  constructor(ear: EarWorker) { this.ear = ear; }
  finished(text: string): Promise<boolean | null> { return this.ear.ask((id) => ({type: "finished", id, text})); }
  barge(said: string, text: string): Promise<Barge | null> { return this.ear.ask((id) => ({type: "barge", id, said, text})); }
}
