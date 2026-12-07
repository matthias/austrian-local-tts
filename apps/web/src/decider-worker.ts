// Module worker: flash-turn (core/src/voice-chat/flash-turn.ts), the voice chat's decider, off the main thread. In
// WASM one question takes tens of milliseconds (more on a busy machine); here it does not hold up the page, the
// microphone's frames or the voice activity check. Requests are answered one after the other.
//
// In: {type: "load", base} then {type: "finished", id, text} / {type: "barge", id, said, text}.
// Out: {type: "ready"}, {type: "result", id, value}, {type: "error", id?, message}.
import { FlashTurn, type TokenizerJson } from "../../../core/src/voice-chat/flash-turn.ts";
import type { Ort } from "../../../core/src/apptor.ts";
import { cachedFile } from "./tts-cache.ts";

export type DeciderRequest =
  | {type: "load"; base: string}
  | {type: "finished"; id: number; text: string}
  | {type: "barge"; id: number; said: string; text: string};
export type DeciderReply =
  | {type: "ready"}
  | {type: "result"; id: number; value: boolean | null | {interrupts: number; listens: number; other: number}}
  | {type: "error"; id?: number; message: string};

const post = (m: DeciderReply) => postMessage(m);
let model: FlashTurn | null = null;

async function load(base: URL) {
  const ort = await import(new URL("vendor/ort.wasm.min.mjs", base).href) as Ort;
  ort.env.wasm.wasmPaths = new URL("vendor/", base).href;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "error";
  const [bytes, tokenizer] = await Promise.all([cachedFile(new URL("models/flash-turn/flash-turn.onnx", base).href),
    cachedFile(new URL("models/flash-turn/tokenizer.json", base).href).then((b) => JSON.parse(new TextDecoder().decode(b)) as TokenizerJson)]);
  model = await FlashTurn.load(ort, bytes, tokenizer);
  await model.finished("Hallo.");   // warm up: the first run is slow
}

let queue = Promise.resolve();
onmessage = ({data}: MessageEvent<DeciderRequest>) => {
  queue = queue.then(async () => {
    try {
      if (data.type === "load") { await load(new URL(data.base)); post({type: "ready"}); }
      else if (data.type === "finished") post({type: "result", id: data.id, value: await model!.finished(data.text)});
      else if (data.type === "barge") post({type: "result", id: data.id, value: await model!.barge(data.said, data.text)});
    } catch (e) {
      post({type: "error", id: "id" in data ? data.id : undefined, message: String((e as Error)?.message ?? e)});
    }
  });
};
