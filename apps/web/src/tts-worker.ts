// Module worker: ONNX Runtime Web with apptor-tiny-tts-at, its own front end and Vocos post-filter (core/src/apptor.ts), read
// sentence by sentence, so the page can play the first sentence while the rest is being made.
//
// Messages in and out: messages.ts (load, speak, cancel, phonemize -> status, ready, chunk, done, result, error).

import { loadApptor, type ApptorModel, type Backend, type Dictionary, type Lexicon, type Ort, type Unit } from "../../../core/src/apptor.ts";
import type { LoadInfo, LoadRequest, SpeakRequest, SpeakTotals, WorkerMessage, WorkerRequest } from "./messages.ts";
import { CACHE, ORT_WASM } from "./tts-cache.ts";

const HERE = new URL("./", import.meta.url); // data/ (lexicon, abbreviations) ships with the scripts, next to this file
let BASE = new URL("./", import.meta.url);   // where models/ and vendor/ are; load({base}) can move it
let ort: Ort, info: LoadInfo, apptor: ApptorModel | null = null;
const cancelled = new Set<string>();
type Sizes = LoadInfo["sizes"];
const post = (message: WorkerMessage, transfer: Transferable[] = []) => postMessage(message, {transfer});
// On WASM, ONNX Runtime computes on this thread: while a sentence is being made, no message is read, and a cancel
// for it, or for a request queued behind it, arrives only when the queue is done. A macrotask turn lets them in;
// it is taken before each request and before each model run.
const messages = () => new Promise((r) => setTimeout(r, 0));
const status = (text: string, progress?: number, received?: number, total?: number) => post({type: "status", text, progress, received, total});

// A network error ("Failed to fetch") is tried once more after half a second: seen right after a page reload.
async function get(url: string | URL): Promise<Response> {
  try { return await fetch(url); } catch { await new Promise((r) => setTimeout(r, 500)); }
  try { return await fetch(url); } catch (e) { throw new Error(`${(e as Error).message}: ${url}`); }
}

// Downloads go through the Cache API: the second visit needs no network.
async function download(path: string, label: string, sizes: Sizes): Promise<Uint8Array<ArrayBuffer>> {
  const url = new URL(path, BASE).href;
  let store: Cache | null = null;
  try {
    store = await caches.open(CACHE);        // the widget may have filled it already (tts-cache.ts)
    // apptor's own graph, which earlier versions cached: 21 MB that nothing reads any more
    if (path.endsWith(".fast.onnx")) void store.delete(url.replace(".fast.onnx", ".onnx")).catch(() => {});
    const hit = await store.match(url);
    if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); sizes[path] = {bytes: b.length, cached: true}; return b; }
  } catch { store = null; }
  const response = await get(url);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0;
  const reader = response.body!.getReader();
  const parts: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    parts.push(value); received += value.length;
    if (total) status(label, received / total, received, total);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const p of parts) { bytes.set(p, offset); offset += p.length; }
  sizes[path] = {bytes: received, cached: false};
  if (store) store.put(url, new Response(bytes)).catch(() => {});
  return bytes;
}

async function hasWebGPU(): Promise<boolean> {
  try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch { return false; }
}

async function load({base = null, vocos: withVocos = true, ep = "auto", vocosEp = "auto", threads = 0, lexicon = {}, dictionary = null}: LoadRequest): Promise<LoadInfo> {
  if (base) BASE = new URL(base, BASE);
  const t0 = performance.now();
  const sizes: Sizes = {};
  const gpu = await hasWebGPU();
  const pick = (choice: LoadRequest["ep"]): Backend => (choice === "auto" || !choice ? (gpu ? "webgpu" : "wasm") : choice);
  const ttsEp = pick(ep);
  const postEp = withVocos ? pick(vocosEp) : null;
  const needGPU = ttsEp === "webgpu" || postEp === "webgpu";
  status("Lade ONNX Runtime");
  ort = await import(new URL(needGPU ? "vendor/ort.webgpu.min.mjs" : "vendor/ort.wasm.min.mjs", BASE).href) as Ort;
  ort.env.wasm.wasmPaths = new URL("vendor/", BASE).href;
  // ONNX Runtime's WASM binary (15–29 MB) through the same cache as the models, so it counts in the widget's bar and
  // a second visit needs no network for it either. If that fails, ONNX Runtime fetches it itself.
  if (!ort.env.wasm.wasmBinary)
    try { ort.env.wasm.wasmBinary = await download(ORT_WASM[needGPU ? "webgpu" : "wasm"], "Lade ONNX Runtime", sizes); } catch {}
  // One thread by default: creating ONNX Runtime's thread pool inside this worker never finished in Chrome
  // (it does on the main thread). WebGPU is the fast path anyway.
  ort.env.wasm.numThreads = threads || 1;
  ort.env.logLevel = "error";
  // Loaded again (Vocos switched on later): the old sessions go first.
  await apptor?.release(); apptor = null;
  return loadApptorModel({t0, sizes, gpu, ttsEp, postEp, withVocos, lexicon, dictionary});
}

interface ModelLoad { t0: number; sizes: Sizes; gpu: boolean; ttsEp: Backend; postEp: Backend | null; withVocos: boolean; lexicon: Lexicon; dictionary: string | null }
async function loadApptorModel({t0, sizes, gpu, ttsEp, postEp, withVocos, lexicon, dictionary}: ModelLoad): Promise<LoadInfo> {
  const tLoad = performance.now();
  apptor = await loadApptor({ort, base: BASE, status, ep: ttsEp, vocosEp: postEp ?? "wasm", vocos: withVocos, lexicon,
    dictionaries: Promise.all((dictionary || "").split(/\s+/).filter(Boolean).map(async (path) =>
      JSON.parse(new TextDecoder().decode(await download(path, "Lade Wörterbuch", sizes))) as Dictionary)),
    download: (path, label) => download(path, label, sizes),
    json: async (path) => (await get(new URL(path, path.startsWith("data/") ? HERE : BASE))).json()});
  const tSessions = performance.now();
  status("Aufwärmen");
  await apptor.speak("Hallo.", {onPiece: () => {}});
  const tReady = performance.now();
  // Download and session start overlap here (apptor.ts does both); "download" is the time until the sessions stood.
  info = {model: "apptor", webgpu: gpu, ttsEp, vocosEp: postEp, vocos: withVocos, vocosFile: withVocos ? "models/apptor/apptor-vocos-de.int8.onnx" : null,
    threads: ort.env.wasm.numThreads ?? 1, crossOriginIsolated: self.crossOriginIsolated, sizes,
    ms: {download: tSessions - t0, sessions: tSessions - tLoad, warmup: tReady - tSessions, total: tReady - t0}};
  return info;
}

async function speak({id, text, voice = 0, speed = 1, accent = 1, melody = 1, pitch = 0, vocos: useVocos = true}: SpeakRequest): Promise<void> {
  const t0 = performance.now();
  const model = apptor!;
  const totals: SpeakTotals = {pieces: 0, seconds: 0, phonemizeMs: 0, modelMs: 0, vocosMs: 0, firstChunkMs: null};
  let index = 0;
  await model.speak(text, {voice, speed, accent, melody, pitch, vocos: useVocos, cancelled: async () => { await messages(); return cancelled.has(id); },
    onPiece: (audio, piece, s, gap) => {
      const stats = {...s, seconds: audio.length / model.sampleRate, sinceStartMs: performance.now() - t0};
      totals.pieces++; totals.seconds += stats.seconds; totals.phonemizeMs += s.phonemizeMs; totals.modelMs += s.modelMs;
      totals.vocosMs += s.vocosMs;
      if (totals.firstChunkMs === null) totals.firstChunkMs = stats.sinceStartMs;
      if (!cancelled.has(id)) post({type: "chunk", id, index: index++, text: piece, audio, stats, gap}, [audio.buffer]);
    }});
  totals.totalMs = performance.now() - t0;
  cancelled.delete(id);
  post({type: "done", id, stats: totals});
}

// Messages are handled one after another, so speak requests queue up in order.
let queue = Promise.resolve();
onmessage = ({data}: MessageEvent<WorkerRequest>) => {
  if (data.type === "cancel") { cancelled.add(data.id); return; }
  queue = queue.then(async () => {
    try {
      if (data.type === "load") post({type: "ready", info: await load(data)});
      else if (data.type === "speak") { await messages(); if (cancelled.has(data.id)) { cancelled.delete(data.id); post({type: "done", id: data.id, stats: null}); } else await speak(data); }
      else if (data.type === "phonemize") {
        const out: number[][] = [];
        for (const text of data.texts) out.push(await apptor!.ids(text, data.accent ?? 1));
        post({type: "result", id: data.id, ids: out});
      }
      else if (data.type === "read") {
        const model = apptor!, accent = data.accent ?? 1;
        for (const [word, phones] of Object.entries(data.set ?? {})) model.setWord(word, phones);
        const words: Unit[][] = [], texts: {symbols: string[]; stress: number[]}[] = [];
        for (const w of data.words ?? []) words.push(await model.reading(w, accent >= 0.5));
        for (const t of data.texts ?? []) {
          const pieces = await model.pieces(t, accent);
          texts.push({symbols: pieces.flatMap((p) => p.symbols), stress: pieces.flatMap((p) => p.stress)});
        }
        post({type: "read", id: data.id, words, texts, phones: [...model.phones], vowels: [...model.vowels]});
      }
    } catch (e) {
      post({type: "error", id: "id" in data ? data.id : undefined, message: String((e as Error)?.message ?? e)});
    }
  });
};
