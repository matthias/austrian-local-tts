// The messages between the widget (tts-reader.ts) and its worker (tts-worker.ts). Types only.
import type { Lexicon, PieceStats } from "../../../core/src/apptor.ts";

/** "auto": WebGPU if there is an adapter, else WASM */
export type BackendChoice = "webgpu" | "wasm" | "auto";

export interface LoadRequest {
  type: "load";
  /** URL of the folder with models/, vendor/ and data/; default: the worker's own folder */
  base?: string | null;
  vocos?: boolean;
  ep?: BackendChoice;
  vocosEp?: BackendChoice;
  threads?: number;
  lexicon?: Lexicon;
  /** space-separated dictionary paths, relative to base */
  dictionary?: string | null;
}
export interface SpeakRequest {
  type: "speak";
  id: string;
  text: string;
  voice?: number;
  speed?: number;
  accent?: number;
  melody?: number;
  pitch?: number;
  vocos?: boolean;
}
export interface CancelRequest { type: "cancel"; id: string }
export interface PhonemizeRequest { type: "phonemize"; id: string; texts: string[]; accent?: number }
export type WorkerRequest = LoadRequest | SpeakRequest | CancelRequest | PhonemizeRequest;

/** What a load took: backends, file sizes, times. */
export interface LoadInfo {
  model: "apptor";
  webgpu: boolean;
  ttsEp: "webgpu" | "wasm";
  vocosEp: "webgpu" | "wasm" | null;
  vocos: boolean;
  vocosFile: string | null;
  threads: number;
  crossOriginIsolated: boolean;
  sizes: Record<string, {bytes: number; cached: boolean}>;
  ms: {download: number; sessions: number; warmup: number; total: number};
}
export interface ChunkStats extends PieceStats { seconds: number; sinceStartMs: number }
export interface SpeakTotals {
  pieces: number; seconds: number; phonemizeMs: number; modelMs: number; vocosMs: number;
  firstChunkMs: number | null; totalMs?: number;
}

export interface StatusMessage { type: "status"; text: string; progress?: number; received?: number; total?: number }
export interface ReadyMessage { type: "ready"; info: LoadInfo }
export interface ErrorMessage { type: "error"; id?: string; message: string }
export interface ChunkMessage { type: "chunk"; id: string; index: number; text: string; audio: Float32Array; stats: ChunkStats; gap: number }
export interface DoneMessage { type: "done"; id: string; stats: SpeakTotals | null }
export interface ResultMessage { type: "result"; id: string; ids: number[][] }
export type WorkerMessage = StatusMessage | ReadyMessage | ErrorMessage | ChunkMessage | DoneMessage | ResultMessage;
