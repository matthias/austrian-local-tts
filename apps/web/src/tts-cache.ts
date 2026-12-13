// The large files a voice needs, their sizes and the Cache API: shared by the worker (which reads the cache), the
// widget's download bar and its preload. Everything a load downloads in bulk goes through one cache, so a second
// visit, a preload or an interrupted download that is started again only fetches what is missing.
//
// Sizes come from models/files.json (written by core/manifest.py, run by core/fetch.sh): the total is known before the
// first byte, so the bar counts up to the real total instead of growing file by file. A file the manifest does not
// list (a dictionary built later) is asked for with a HEAD request.

export const CACHE = "tts-reader-1";                // bump the number when files under models/ or vendor/ change
// ONNX Runtime's WASM binary: the WebGPU bundle (ort.webgpu.min.mjs) uses the asyncify build
export const ORT_WASM: Record<"webgpu" | "wasm", string> = {webgpu: "vendor/ort-wasm-simd-threaded.asyncify.wasm", wasm: "vendor/ort-wasm-simd-threaded.wasm"};

/** The files a load downloads, as the worker asks for them (paths relative to base).
 *  vocos: with the post-filter; gpu: WebGPU in use; dictionary: the widget's dictionary attribute (space-separated paths). */
export function plan({vocos = true, gpu = false, dictionary = ""}: {vocos?: boolean; gpu?: boolean; dictionary?: string} = {}): string[] {
  const files = [ORT_WASM[gpu ? "webgpu" : "wasm"], "models/apptor/apptor-g2p-de.onnx", "models/apptor/apptor-tiny-tts-at.fast.onnx"];
  if (vocos) files.push("models/apptor/apptor-vocos-de.int8.onnx");
  files.push(...(dictionary || "").split(/\s+/).filter(Boolean));
  return files;
}

let adapter: Promise<boolean> | null = null;
/** Whether the worker will use WebGPU for ep ("auto" | "webgpu" | "wasm"), decided as the worker decides it. */
export function usesWebGPU(ep = "auto"): Promise<boolean> {
  if (ep !== "auto") return Promise.resolve(ep === "webgpu");
  adapter ??= (async () => { try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch { return false; } })();
  return adapter;
}

/** {path: bytes} */
export type Sizes = Record<string, number>;
const manifests = new Map<string, Promise<Sizes>>();
/** {path: bytes} for the files: the manifest, else a HEAD request (0 if neither says). */
export async function sizes(base: string | URL, files: string[]): Promise<Sizes> {
  const key = new URL("models/files.json", base).href;
  if (!manifests.has(key)) manifests.set(key, fetch(key).then((r) => (r.ok ? r.json() : {})).catch(() => ({})));
  const known = (await manifests.get(key))!, out: Sizes = {};
  await Promise.all(files.map(async (path) => {
    if (known[path]) { out[path] = known[path]; return; }
    const r = await fetch(new URL(path, base), {method: "HEAD"}).catch(() => null);
    out[path] = Number(r?.ok && r.headers.get("content-length")) || 0;
  }));
  return out;
}

/** What of the files is in the cache: {state: "none" | "partial" | "all", bytes, total, missing: [paths]}. */
export interface CacheState { state: "none" | "partial" | "all"; bytes: number; total: number; missing: string[] }
export async function cacheState(base: string | URL, files: string[]): Promise<CacheState> {
  const size = await sizes(base, files);
  const total = files.reduce((n, f) => n + size[f], 0);
  if (!globalThis.caches) return {state: "none", bytes: 0, total, missing: files};
  let bytes = 0;
  const missing: string[] = [];
  const store = await caches.open(CACHE);
  for (const f of files) {
    if (await store.match(new URL(f, base).href)) bytes += size[f]; else missing.push(f);
  }
  return {state: !missing.length ? "all" : missing.length === files.length ? "none" : "partial", bytes, total, missing};
}

/** Downloads what is missing into the cache, three files at a time. onProgress({loaded, total, done}) counts the
 *  cached files as loaded from the start and is called at most every 100 ms (and once at the end). priority() is read
 *  as each file starts ("low" for a preload; a click raises it for the files still to come). An error or an abort
 *  rejects; the files finished by then stay cached. */
export interface Progress { loaded: number; total: number; done: boolean }
export interface FillOptions { priority?: () => RequestPriority; signal?: AbortSignal; onProgress?: (p: Progress) => void }
export async function fill(base: string | URL, files: string[], {priority = () => "auto", signal, onProgress = () => {}}: FillOptions = {}): Promise<void> {
  const state = await cacheState(base, files), size = await sizes(base, files);
  const store = await caches.open(CACHE);
  const got = new Map(state.missing.map((f): [string, number] => [f, 0]));
  let last = 0;
  const report = (force = false, done = false) => {
    const now = performance.now();
    if (!force && now - last < 100) return;
    last = now;
    let loaded = state.bytes, total = state.bytes;
    for (const [f, n] of got) { loaded += n; total += Math.max(size[f], n); }
    onProgress({loaded, total, done});
  };
  report(true);
  const queue = [...state.missing];
  const one = async (path: string) => {
    const url = new URL(path, base).href;
    let response: Response;
    try { response = await fetch(url, {priority: priority(), signal}); }
    catch (e) { if (signal?.aborted) throw e; await new Promise((r) => setTimeout(r, 500)); response = await fetch(url, {priority: priority(), signal}); }
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    const reader = response.body!.getReader(), parts: Uint8Array<ArrayBuffer>[] = [];
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      parts.push(value); got.set(path, got.get(path)! + value.length); report();
    }
    await store.put(url, new Response(new Blob(parts)));
  };
  const lane = async () => { while (queue.length) await one(queue.shift()!); };
  await Promise.all([lane(), lane(), lane()]);
  report(true, true);
}

/** Whether to download the voice before the first click: {preload, reason}. mode: the preload attribute
 *  ("off" | "auto" | "always"). Reused by the browser extension and a WordPress setting.
 *  - never with the Save-Data preference (navigator.connection.saveData, or prefers-reduced-data);
 *  - "always": otherwise yes;
 *  - "auto": the Network Information API where there is one (Chromium; "type" only on Android): not on "cellular",
 *    not below "4g", not below 5 Mbit/s. Without it (Safari, Firefox): yes on desktop-class devices (fine pointer),
 *    no on phones and tablets (coarse pointer), whose connection cannot be told. */
export function preloadDecision(mode = "auto"): {preload: boolean; reason: string} {
  const c = globalThis.navigator?.connection;
  if (mode !== "auto" && mode !== "always") return {preload: false, reason: "preload ist aus"};
  if (c?.saveData) return {preload: false, reason: "Datensparmodus (Save-Data) ist an"};
  if (globalThis.matchMedia?.("(prefers-reduced-data: reduce)").matches) return {preload: false, reason: "prefers-reduced-data"};
  if (mode === "always") return {preload: true, reason: "preload=always"};
  if (c) {
    const what = [c.type, c.effectiveType, c.downlink && `${c.downlink} Mbit/s`].filter(Boolean).join(", ");
    if (c.type === "cellular") return {preload: false, reason: `Mobilfunk (${what})`};
    if (c.effectiveType && c.effectiveType !== "4g") return {preload: false, reason: `langsame Verbindung (${what})`};
    if (c.downlink && c.downlink < 5) return {preload: false, reason: `langsame Verbindung (${what})`};
    return {preload: true, reason: `Verbindung gut (${what})`};
  }
  if (globalThis.matchMedia?.("(pointer: coarse)").matches) return {preload: false, reason: "Telefon/Tablet, Verbindung unbekannt"};
  return {preload: true, reason: "Desktop, Verbindung unbekannt"};
}

/** Removes the widget's cached files (all versions, and those of the earlier tiny-voca-de-web builds). */
export async function clearCache(): Promise<void> {
  if (!globalThis.caches) return;
  for (const k of await caches.keys()) if (k.startsWith("tts-reader-") || k.startsWith("tiny-voca-de-web-")) await caches.delete(k);
}

/** A file (absolute URL) through the cache: from there if it is in, else downloaded and put in. For the voice chat's
 *  smaller models (Silero, flash-turn), which load without the download bar. */
export async function cachedFile(url: string): Promise<ArrayBuffer> {
  const store = await globalThis.caches?.open(CACHE).catch(() => null);
  const hit = await store?.match(url);
  if (hit) return hit.arrayBuffer();
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  store?.put(url, new Response(bytes.slice(0))).catch(() => {});
  return bytes;
}
