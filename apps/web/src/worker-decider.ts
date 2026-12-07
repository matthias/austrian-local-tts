// The voice chat's Decider on the main thread, answered by flash-turn in decider-worker.ts.
import type { Decider } from "../../../core/src/voice-chat/ear.ts";
import type { DeciderReply, DeciderRequest } from "./decider-worker.ts";

type Barge = {interrupts: number; listens: number; other: number};

export class WorkerDecider implements Decider {
  worker: Worker;
  private pending = new Map<number, {resolve: (v: never) => void; reject: (e: Error) => void}>();
  private seq = 0;
  private loaded: Promise<void> | null = null;
  private onLoad: {resolve: () => void; reject: (e: Error) => void} | null = null;

  constructor(workerUrl = new URL("decider-worker.js", import.meta.url)) {
    // A worker must come from the page's origin; from elsewhere (a CDN) it starts as a same-origin module that imports it.
    this.worker = workerUrl.origin === location.origin ? new Worker(workerUrl, {type: "module"})
      : new Worker(URL.createObjectURL(new Blob([`import ${JSON.stringify(workerUrl.href)};`], {type: "text/javascript"})), {type: "module"});
    this.worker.onmessage = ({data}: MessageEvent<DeciderReply>) => {
      if (data.type === "ready") this.onLoad?.resolve();
      else if (data.type === "error" && data.id === undefined) this.onLoad?.reject(new Error(data.message));
      else {
        const p = this.pending.get(data.id!);
        this.pending.delete(data.id!);
        if (data.type === "result") p?.resolve(data.value as never);
        else p?.reject(new Error(data.message));
      }
    };
  }

  private post(request: DeciderRequest) { this.worker.postMessage(request); }

  /** base: the folder with models/flash-turn/ and vendor/. Loads once. */
  load(base: URL): Promise<void> {
    return this.loaded ??= new Promise<void>((resolve, reject) => {
      this.onLoad = {resolve, reject};
      this.post({type: "load", base: base.href});
    });
  }

  private ask<T>(request: (id: number) => DeciderRequest): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {resolve: resolve as (v: never) => void, reject});
      this.post(request(id));
    });
  }

  finished(text: string): Promise<boolean | null> { return this.ask((id) => ({type: "finished", id, text})); }
  barge(said: string, text: string): Promise<Barge | null> { return this.ask((id) => ({type: "barge", id, said, text})); }

  terminate() {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error("decider stopped"));
    this.pending.clear();
  }
}
