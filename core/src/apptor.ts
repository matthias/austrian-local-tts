// Loads apptor-tiny-tts-at (https://huggingface.co/apptor/apptor-tiny-tts-at, v0.2, Apache-2.0; its Vocos: MIT) with
// our improvements, in a browser worker or in Node. apptor's own front end and synthesis are vendor/apptor/apptor-tts.js
// (fetched by core/fetch.sh; types in apptor-tts.d.ts); this file wires our text rules (text.ts) and our layer over its
// letters-to-phonemes step (g2p.ts) into it, with the lexicon and dictionaries, and runs Voice.speak's loop piece by
// piece, so every piece can be timed and played at once. base: where models/ and vendor/ are.

import { spokenDates } from "./text.ts";
import { abbreviations, austrianReadings, bareWord, splitCompounds } from "./g2p.ts";
import { softenOvertones } from "./overtones.ts";

import type * as Apptor from "./apptor-tts.d.ts";
import type { G2PMeta, Lexicon, Ort, Piece, Unit, VoiceMeta } from "./apptor-tts.d.ts";
import type { AbbreviationLists } from "./g2p.ts";

export type { Lexicon, Ort, Piece, Unit };

/** The spellings a lexicon entry is stored under: as given, lower case, Capitalized, CAPITALS. */
export const spellings = (w: string): string[] =>
  [...new Set([w, w.toLowerCase(), w[0].toUpperCase() + w.slice(1).toLowerCase(), w.toUpperCase()])];

const APPTOR = "vendor/apptor/apptor-tts.js";

/** "webgpu" or "wasm" (onnxruntime-web execution providers). */
export type Backend = "webgpu" | "wasm";
/** A pronunciation dictionary (core/dictionaries/build_*.py): {word: "phones"}, plus "_austrian" (Leo: under apptor's
 *  Austrian readings), "_fallback" (English: matched in any case, last) and "_known" (more known words, for splitting). */
export type Dictionary = Record<string, string | boolean>;

export interface LoadOptions {
  ort: Ort;
  /** where models/ and vendor/ are (apptor-tts.js is imported from here) */
  base: string | URL;
  /** path relative to base -> bytes (the widget reads them through its cache); label: a status line */
  download: (path: string, label: string) => Promise<Uint8Array | ArrayBuffer>;
  /** path -> parsed JSON: models/... relative to base; data/... (this repository's core/data) where the caller keeps it
   *  (the widget: next to its scripts) */
  json: (path: string) => Promise<unknown>;
  status: (text: string) => void;
  ep: Backend;
  vocosEp: Backend;
  vocos: boolean;
  /** data/lexicon-at.json and the page's own entries, each word in its spellings (apps/web tts-reader.ts lexicon()) */
  lexicon?: Lexicon;
  dictionaries?: Dictionary[] | Promise<Dictionary[]>;
}

export async function loadApptor({ort, base, download, json, status, ep, vocosEp, vocos: withVocos, lexicon = {}, dictionaries = []}: LoadOptions): Promise<ApptorModel> {
  const {G2P, makeFrontEnd, Voice, trimTail, cardinal, ordinal} = await import(new URL(APPTOR, base).href) as typeof Apptor;
  const dir = "models/apptor/";
  const [F, exceptions, austrian, abbreviationLists, g2pMeta, meta, g2pBytes, ttsBytes, vocosBytes] = await Promise.all([
    // the JSON files as apptor and core/data ship them
    json(dir + "frontend-de.json") as Promise<Apptor.FrontEndTables>, json(dir + "exceptions-de.json") as Promise<Lexicon>,
    json(dir + "austrian-de.json") as Promise<Lexicon>, json("data/abbreviations-de.json") as Promise<AbbreviationLists>,
    json(dir + "apptor-g2p-de.json") as Promise<G2PMeta>, json(dir + "apptor-tiny-tts-at.json") as Promise<VoiceMeta>,
    download(dir + "apptor-g2p-de.onnx", "Lade apptor-G2P"),
    // apptor's weights in tiny-voca-de's graph (tools/own-voice/export_fast.py): same inputs, outputs and speech, about twice as fast
    download(dir + "apptor-tiny-tts-at.fast.onnx", "Lade apptor-tiny-tts-at"),
    withVocos ? download(dir + "apptor-vocos-de.int8.onnx", "Lade apptor-Vocos") : null,
  ]);
  const options = (e: Backend) => ({executionProviders: [e], graphOptimizationLevel: "all" as const, logSeverityLevel: 3 as const});
  const session = (bytes: Uint8Array | ArrayBuffer, e: Backend) =>
    ort.InferenceSession.create(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), options(e));
  status("Starte apptor-tiny-tts-at");
  // The G2P model runs once per new word, on tiny inputs: always on the CPU (WASM).
  // Dictionaries (core/dictionaries/build_dictionary.py: Wiktionary; build_leo.py: Leo, "_austrian"): a plain one goes over
  // apptor's exceptions, an Austrian one under apptor's own Austrian readings (accent 0.5 or more). lexicon wins in both.
  // A "_fallback" one (build_english.py: English words from CMUdict, lower case) comes last, before the
  // letters-to-phonemes model, matched in any case (WordPress -> wordpress); its words are not known German words.
  const plain: Lexicon = {}, at: Lexicon = {}, known = new Set<string>(), english: Lexicon = {};
  for (const d of await dictionaries) {
    if (d._fallback) { for (const [w, phones] of Object.entries(d)) if (!w.startsWith("_")) english[w] = phones as string; continue; }
    const into = d._austrian ? at : plain;
    for (const w of String(d._known || "").split(" ")) if (w) known.add(w.toLowerCase());
    for (const [w, entry] of Object.entries(d)) if (!w.startsWith("_")) {
      const phones = entry as string;
      into[w] = phones; known.add(w.toLowerCase());
      if (w === w.toLowerCase()) into[w[0].toUpperCase() + w.slice(1)] ??= phones;   // Leo: lower case only
    }
  }
  // The front of a hyphenated compound comes with its hyphen (ORF-Anfrage, UNO-Mission: "ORF-", "UNO-") and is looked
  // up without it.
  // own: the lexicon as it stands now (ApptorModel.setWord changes it while the voice runs); lexicon: as it was loaded
  const own: Lexicon = {...lexicon};
  const merged: Lexicon = {...exceptions, ...plain, ...lexicon};
  const lookup = new Proxy(merged, {get: (t, w) => {
    if (typeof w !== "string") return Reflect.get(t, w);
    const bare = bareWord(w);
    return t[w] ?? t[bare] ?? (Object.hasOwn(english, bare.toLowerCase()) ? english[bare.toLowerCase()] : undefined);
  }});
  const austrianTable: Lexicon = {...at, ...austrian, ...lexicon};
  const g2p = new G2P(ort, await session(g2pBytes, "wasm"), g2pMeta, lookup, austrianTable);
  austrianReadings(g2p);
  if (known.size) splitCompounds(g2p, known);
  abbreviations(g2p, abbreviationLists, known, (w, au) => (au && austrianTable[w]) || merged[w], (w) => Object.hasOwn(own, w));
  const voice = new Voice(ort, await session(ttsBytes, ep), meta, makeFrontEnd(F, g2p));
  if (vocosBytes) { status("Starte apptor-Vocos"); voice.setVocos(await session(vocosBytes, vocosEp)); }
  const model = new ApptorModel(ort, voice, meta, trimTail, (text, au) => spokenDates(text, au, cardinal, ordinal));
  model.phones = new Set(F.phones as string[]);
  model.vowels = new Set(F.vowels as string[]);
  model.reading = (word, au) => g2p.word(word, au);
  // One word of the lexicon, set or taken back (phones: null) while the voice runs: in all its spellings, over
  // everything else, as an entry of the lexicon given at load. Taken back, the word is read as before.
  model.setWord = (word, phones) => {
    const back = (table: Lexicon, v: string, ...under: Lexicon[]) => {
      const from = under.find((t) => Object.hasOwn(t, v));
      if (from) table[v] = from[v]; else delete table[v];
    };
    for (const v of spellings(word)) {
      if (phones !== null) { own[v] = merged[v] = austrianTable[v] = phones; continue; }
      back(own, v, lexicon); back(merged, v, lexicon, plain, exceptions); back(austrianTable, v, lexicon, austrian, at);
    }
    g2p.cache.clear();
  };
  return model;
}

/** Timings of one piece, for the widget's statistics. */
export interface PieceStats { tokens: number; phonemizeMs: number; modelMs: number; vocosMs: number }
export interface SpeakOptions {
  /** 0 or 1: the voice's index in apptor-tiny-tts-at.json voices */
  voice?: number;
  accent?: number;
  melody?: number;
  /** semitones */
  pitch?: number;
  speed?: number;
  vocos?: boolean;
  /** false: the overtones stay as the model makes them (overtones.ts); default true */
  soften?: boolean;
  cancelled?: () => boolean | Promise<boolean>;
  /** gap: seconds of silence before this piece */
  onPiece: (audio: Float32Array, sentence: string, stats: PieceStats, gap: number) => void;
}

export class ApptorModel {
  ort: Ort;
  voice: Apptor.Voice;
  meta: VoiceMeta;
  trimTail: typeof Apptor.trimTail;
  /** spokenDates with apptor's number words; au: accent 0.5 or more */
  dates: (text: string, au: boolean) => string;
  sampleRate: number;
  /** the phones a lexicon entry may use (frontend-de.json) */
  phones = new Set<string>();
  vowels = new Set<string>();
  /** one word as the voice reads it now (lexicon, dictionaries, the letters-to-phonemes model); au: accent 0.5 or more */
  reading: (word: string, au: boolean) => Promise<Unit[]> = async () => [];
  /** sets one word of the lexicon while the voice runs; phones null: takes it back */
  setWord: (word: string, phones: string | null) => void = () => {};

  constructor(ort: Ort, voice: Apptor.Voice, meta: VoiceMeta, trimTail: typeof Apptor.trimTail, dates: (text: string, au: boolean) => string) {
    this.ort = ort; this.voice = voice; this.meta = meta; this.trimTail = trimTail; this.dates = dates; this.sampleRate = meta.sample_rate;
  }

  async release(): Promise<void> { await this.voice.tts.release(); await this.voice.vocos?.release(); }

  /** Phoneme ids as the model reads them (bench.html). */
  async ids(text: string, accent: number): Promise<number[]> { return (await this.voice.parts(this.dates(text, accent >= 0.5), accent >= 0.5)).flatMap((p) => p.ids); }

  /** The pieces of a text as the model reads them: symbols (phones, punctuation, <sp>) and their stress. */
  async pieces(text: string, accent: number): Promise<Piece[]> { return this.voice.parts(this.dates(text, accent >= 0.5), accent >= 0.5); }

  /** Voice.speak, one sentence at a time: onPiece(audio, text, stats, gap) for every piece. cancelled() may return a
   *  promise (the worker's lets queued messages in first); it is asked before every piece and before Vocos. */
  async speak(text: string, {voice = 0, accent = 1, melody = 1, pitch = 0, speed = 1, vocos = true, soften = true, cancelled = () => false, onPiece}: SpeakOptions): Promise<void> {
    const T = this.ort.Tensor, f = (v: number) => new T("float32", Float32Array.of(v), [1]);
    const austrian = accent >= 0.5;
    // dates first: "3. März" must not be cut after "3."; a one- or two-digit number with a dot inside a sentence is an ordinal
    const sentences = this.dates(text.trim(), austrian).split(/(?<=[.!?…])(?<!(?<![\d.])\d{1,2}\.(?=\s+\p{Ll}))\s+/u).filter(Boolean);
    let index = 0;
    for (const [s, sentence] of sentences.entries()) {
      if (await cancelled()) return;
      const tp = performance.now();
      const parts = await this.voice.parts(sentence, austrian, s === 0);   // quickStart: a long first sentence at its commas
      const phonemizeMs = (performance.now() - tp) / Math.max(parts.length, 1);
      for (const p of parts) {
        if (await cancelled()) return;
        const n = p.ids.length, t1 = performance.now();
        const feeds: Record<string, InstanceType<Ort["Tensor"]>> = {
          tokens: new T("int64", BigInt64Array.from(p.ids.map(BigInt)), [1, n]),
          stress: new T("int64", BigInt64Array.from(p.stress.map(BigInt)), [1, n]),
          voice: new T("int64", BigInt64Array.of(BigInt(voice)), [1]),
          speed: f(speed), pitch_shift: f(pitch * 0.058), pitch_range: f(melody),   // pitch in semitones: 0.058 is one
        };
        if (this.meta.inputs.includes("accent")) feeds.accent = f(accent);
        let audio = (await this.voice.tts.run(feeds)).audio.data as Float32Array;
        const t2 = performance.now();
        if (await cancelled()) return;
        if (vocos && this.voice.vocos) {
          const k = this.voice.kernels!, copy = (t: InstanceType<Ort["Tensor"]>) => new T("float32", (t.data as Float32Array).slice(), t.dims);
          const out = (await this.voice.vocos.run({audio: new T("float32", audio.slice(), [1, audio.length]),
            a_real: copy(k.a_real), a_imag: copy(k.a_imag), synth: copy(k.synth)})).output.data as Float32Array;
          audio = out.slice(0, Math.min(out.length, audio.length));
        }
        if (soften) audio = softenOvertones(audio, this.sampleRate);   // less metallic; its time counts as Vocos time
        const t3 = performance.now();
        audio = this.trimTail(audio, this.sampleRate);
        let peak = 0; for (const v of audio) peak = Math.max(peak, Math.abs(v));
        audio = Float32Array.from(audio, peak > 0.95 ? (v: number) => v * 0.95 / peak : (v: number) => v);
        onPiece(audio, sentence, {tokens: n, phonemizeMs, modelMs: t2 - t1, vocosMs: t3 - t2}, index++ ? 0.12 : 0);
      }
    }
  }
}
