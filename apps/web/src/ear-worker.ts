// Module worker: the ear's models off the main thread, in one ONNX Runtime (WASM, one thread): Silero VAD (one run per
// 32 ms frame, core/src/voice-chat/vad.ts) and flash-turn (the decider, core/src/voice-chat/flash-turn.ts). The page,
// the microphone's frames and the ear's state machine stay on the main thread and never wait for a model run there.
// A frame is answered at once (frames come one after the other: the ear awaits each); flash-turn's questions one after
// the other. A frame that comes while a question runs waits for it (tens of milliseconds): the ear counts frames, not
// time, so it only falls behind for that long.
//
// In: {type: "load", base, vad, decider}, then {type: "vad", id, frame}, {type: "vad-reset"},
//     {type: "finished", id, text}, {type: "barge", id, said, text}.
// Out: {type: "ready", vad, decider, errors}, {type: "result", id, value}, {type: "error", id?, message}.
import { FlashTurn, type TokenizerJson } from "../../../core/src/voice-chat/flash-turn.ts";
import { SileroVad } from "../../../core/src/voice-chat/vad.ts";
import type { Ort } from "../../../core/src/apptor.ts";
import { cachedFile } from "./tts-cache.ts";

export type EarWorkerRequest =
  | {type: "load"; base: string; vad: boolean; decider: boolean}
  | {type: "vad"; id: number; frame: Float32Array}
  | {type: "vad-reset"}
  | {type: "finished"; id: number; text: string}
  | {type: "barge"; id: number; said: string; text: string};
export type EarWorkerReply =
  | {type: "ready"; vad: boolean; decider: boolean; errors: string[]}
  | {type: "result"; id: number; value: number | boolean | null | {interrupts: number; listens: number; other: number}}
  | {type: "error"; id?: number; message: string};

const post = (m: EarWorkerReply) => postMessage(m);
let vad: SileroVad | null = null;
let turn: FlashTurn | null = null;

async function load({base: href, vad: withVad, decider: withDecider}: {base: string; vad: boolean; decider: boolean}) {
  const base = new URL(href);
  const ort = await import(new URL("vendor/ort.wasm.min.mjs", base).href) as Ort;
  ort.env.wasm.wasmPaths = new URL("vendor/", base).href;
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = "error";
  const file = (path: string) => cachedFile(new URL(path, base).href);
  const [v, t] = await Promise.allSettled([
    withVad ? file("models/silero_vad.onnx").then((bytes) => SileroVad.load(ort, bytes)) : Promise.resolve(null),
    withDecider ? Promise.all([file("models/flash-turn/flash-turn.onnx"),
      file("models/flash-turn/tokenizer.json").then((b) => JSON.parse(new TextDecoder().decode(b)) as TokenizerJson)])
      .then(([bytes, tokenizer]) => FlashTurn.load(ort, bytes, tokenizer)) : Promise.resolve(null),
  ]);
  const errors: string[] = [];
  if (v.status === "fulfilled") vad = v.value; else errors.push(`Silero VAD: ${v.reason?.message ?? v.reason}`);
  if (t.status === "fulfilled") turn = t.value; else errors.push(`flash-turn: ${t.reason?.message ?? t.reason}`);
  // warm up: the first run of a session is slow
  if (vad) { await vad.probability(new Float32Array(512)); vad.reset(); }
  if (turn) await turn.finished("Hallo.");
  post({type: "ready", vad: !!vad, decider: !!turn, errors});
}

let questions = Promise.resolve();
onmessage = ({data}: MessageEvent<EarWorkerRequest>) => {
  const fail = (e: unknown) => post({type: "error", id: "id" in data ? data.id : undefined, message: String((e as Error)?.message ?? e)});
  if (data.type === "vad") vad!.probability(data.frame).then((value) => post({type: "result", id: data.id, value}), fail);
  else if (data.type === "vad-reset") vad?.reset();
  else if (data.type === "load") load(data).catch(fail);
  else questions = questions.then(async () => {
    try {
      if (data.type === "finished") post({type: "result", id: data.id, value: await turn!.finished(data.text)});
      else post({type: "result", id: data.id, value: await turn!.barge(data.said, data.text)});
    } catch (e) { fail(e); }
  });
};
