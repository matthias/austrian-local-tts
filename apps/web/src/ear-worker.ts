// Module worker: the ear off the main thread. It holds the ear's models in one ONNX Runtime (WASM, one thread): Silero VAD
// (core/src/voice-chat/vad.ts) and flash-turn (the decider, core/src/voice-chat/flash-turn.ts), and runs the ear's state
// machine itself (LocalEar, core/src/voice-chat/ear.ts): the page sends the microphone's frames, the mode and what the
// assistant says, and gets the ear's events back. Speech recognition stays the page's (a Recognizer is any object
// there): the ear asks for it with "transcribe" and the page answers with "transcribed".
//
// The models can also be used one by one from an ear on the main thread (when the page brings its own VAD or decider):
// "vad" frames are answered at once, flash-turn's questions one after the other.
//
// In: {type: "load", base, vad, decider}; the ear: "ear-start", "ear-push", "ear-mode", "ear-said", "ear-close",
//     "transcribed", "transcribe-error"; the models alone: "vad", "vad-reset", "finished", "barge".
// Out: "ready", "error"; the ear: "ear-event", "ear-log", "transcribe"; the models alone: "result".
import { FlashTurn, type TokenizerJson } from "../../../core/src/voice-chat/flash-turn.ts";
import { EnergyVad, SileroVad } from "../../../core/src/voice-chat/vad.ts";
import { LocalEar, type EarEvent, type EarMode } from "../../../core/src/voice-chat/ear.ts";
import type { Ort } from "../../../core/src/apptor.ts";
import { cachedFile } from "./tts-cache.ts";

type Barge = {interrupts: number; listens: number; other: number};
export type EarWorkerRequest =
  | {type: "load"; base: string; vad: boolean; decider: boolean}
  | {type: "ear-start"; vad: "silero" | "energy"; decider: boolean; lang: string; partials: boolean}
  | {type: "ear-push"; audio: Float32Array}
  | {type: "ear-mode"; mode: EarMode}
  | {type: "ear-said"; text: string}
  | {type: "ear-close"}
  | {type: "transcribed"; id: number; text: string; lang?: string}
  | {type: "transcribe-error"; id: number; message: string}
  | {type: "vad"; id: number; frame: Float32Array}
  | {type: "vad-reset"}
  | {type: "finished"; id: number; text: string}
  | {type: "barge"; id: number; said: string; text: string};
export type EarWorkerReply =
  | {type: "ready"; vad: boolean; decider: boolean; errors: string[]}
  | {type: "ear-event"; event: EarEvent}
  | {type: "ear-log"; message: string}
  | {type: "transcribe"; id: number; audio: Float32Array; fast: boolean; lang: string}
  | {type: "result"; id: number; value: number | boolean | null | Barge}
  | {type: "error"; id?: number; message: string};

const post = (m: EarWorkerReply, transfer: Transferable[] = []) => postMessage(m, {transfer});
let vad: SileroVad | null = null;
let turn: FlashTurn | null = null;
let ear: LocalEar | null = null;

async function load({base: href, vad: withVad, decider: withDecider}: {base: string; vad: boolean; decider: boolean}) {
  if (!withVad && !withDecider) return post({type: "ready", vad: false, decider: false, errors: []});   // the state machine alone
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

// speech recognition, asked of the page
let seq = 0;
const transcribing = new Map<number, {resolve: (r: {text: string; lang?: string}) => void; reject: (e: Error) => void}>();
function transcribe(audio: Float32Array, {fast, lang}: {fast: boolean; lang: string}): Promise<{text: string; lang?: string}> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    transcribing.set(id, {resolve, reject});
    post({type: "transcribe", id, audio, fast, lang});   // a copy: the ear still reads its length
  });
}

function startEar({vad: kind, decider, lang, partials}: Extract<EarWorkerRequest, {type: "ear-start"}>) {
  ear?.close();
  vad?.reset();
  ear = new LocalEar({vad: kind === "silero" && vad ? vad : new EnergyVad(), decider: decider ? turn : null, recognizer: {transcribe},
    lang, partials, log: (message) => post({type: "ear-log", message})});
  ear.onevent = (event) => post({type: "ear-event", event});
}

let questions = Promise.resolve();
onmessage = ({data}: MessageEvent<EarWorkerRequest>) => {
  const fail = (e: unknown) => post({type: "error", id: "id" in data ? data.id : undefined, message: String((e as Error)?.message ?? e)});
  switch (data.type) {
    case "load": load(data).catch(fail); break;
    case "ear-start": startEar(data); break;
    case "ear-push": ear?.push(data.audio); break;
    case "ear-mode": ear?.setMode(data.mode); break;
    case "ear-said": ear?.said(data.text); break;
    case "ear-close": ear?.close(); ear = null; break;
    case "transcribed": transcribing.get(data.id)?.resolve({text: data.text, lang: data.lang}); transcribing.delete(data.id); break;
    case "transcribe-error": transcribing.get(data.id)?.reject(new Error(data.message)); transcribing.delete(data.id); break;
    case "vad": vad!.probability(data.frame).then((value) => post({type: "result", id: data.id, value}), fail); break;
    case "vad-reset": vad?.reset(); break;
    case "finished": case "barge": {
      const q = data;
      questions = questions.then(async () => {
        try {
          post({type: "result", id: q.id, value: q.type === "finished" ? await turn!.finished(q.text) : await turn!.barge(q.said, q.text)});
        } catch (e) { fail(e); }
      });
    }
  }
};
