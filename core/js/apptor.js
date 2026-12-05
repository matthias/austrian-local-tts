// Loads apptor-tiny-tts-at (https://huggingface.co/apptor/apptor-tiny-tts-at, v0.2, Apache-2.0; its Vocos: MIT) with
// our improvements, in a browser worker or in Node. apptor's own front end and synthesis are vendor/apptor/apptor-tts.js
// (fetched by core/fetch.sh); this file wires our text rules (text.js) and our layer over its letters-to-phonemes step
// (g2p.js) into it, with the lexicon and dictionaries, and runs Voice.speak's loop piece by piece, so every piece can be
// timed and played at once. base: where models/ and vendor/ are.

import { spokenDates } from "./text.js";
import { abbreviations, austrianReadings, bareWord, splitCompounds } from "./g2p.js";

const APPTOR = "vendor/apptor/apptor-tts.js";

/** download(path, label) -> bytes (cached); json(path) -> object. ep / vocosEp: "webgpu" | "wasm". */
export async function loadApptor({ort, base, download, json, status, ep, vocosEp, vocos: withVocos, lexicon = {}, dictionaries = []}) {
  const {G2P, makeFrontEnd, Voice, trimTail, cardinal, ordinal} = await import(new URL(APPTOR, base).href);
  const dir = "models/apptor/";
  const [F, exceptions, austrian, abbreviationLists, g2pMeta, meta, g2pBytes, ttsBytes, vocosBytes] = await Promise.all([
    json(dir + "frontend-de.json"), json(dir + "exceptions-de.json"), json(dir + "austrian-de.json"),
    json("data/abbreviations-de.json"),
    json(dir + "apptor-g2p-de.json"), json(dir + "apptor-tiny-tts-at.json"),
    download(dir + "apptor-g2p-de.onnx", "Lade apptor-G2P"),
    download(dir + "apptor-tiny-tts-at.onnx", "Lade apptor-tiny-tts-at"),
    withVocos ? download(dir + "apptor-vocos-de.int8.onnx", "Lade apptor-Vocos") : null,
  ]);
  const options = (e) => ({executionProviders: [e], graphOptimizationLevel: "all", logSeverityLevel: 3});
  status("Starte apptor-tiny-tts-at");
  // The G2P model runs once per new word, on tiny inputs: always on the CPU (WASM).
  // Dictionaries (scripts/build_dictionary.py: Wiktionary; scripts/build_leo.py: Leo, "_austrian"): a plain one goes over
  // apptor's exceptions, an Austrian one under apptor's own Austrian readings (accent 0.5 or more). lexicon wins in both.
  // A "_fallback" one (scripts/build_english.py: English words from CMUdict, lower case) comes last, before the
  // letters-to-phonemes model, matched in any case (WordPress -> wordpress); its words are not known German words.
  const plain = {}, at = {}, known = new Set(), english = {};
  for (const d of await dictionaries) {
    if (d._fallback) { for (const [w, phones] of Object.entries(d)) if (!w.startsWith("_")) english[w] = phones; continue; }
    const into = d._austrian ? at : plain;
    for (const w of (d._known || "").split(" ")) if (w) known.add(w.toLowerCase());
    for (const [w, phones] of Object.entries(d)) if (!w.startsWith("_")) {
      into[w] = phones; known.add(w.toLowerCase());
      if (w === w.toLowerCase()) into[w[0].toUpperCase() + w.slice(1)] ??= phones;   // Leo: lower case only
    }
  }
  // The front of a hyphenated compound comes with its hyphen (ORF-Anfrage, UNO-Mission: "ORF-", "UNO-") and is looked
  // up without it.
  const merged = {...exceptions, ...plain, ...lexicon};
  const lookup = new Proxy(merged, {get: (t, w) => {
    if (typeof w !== "string") return t[w];
    const bare = bareWord(w);
    return t[w] ?? t[bare] ?? (Object.hasOwn(english, bare.toLowerCase()) ? english[bare.toLowerCase()] : undefined);
  }});
  const austrianTable = {...at, ...austrian, ...lexicon};
  const g2p = new G2P(ort, await ort.InferenceSession.create(g2pBytes, options("wasm")), g2pMeta, lookup, austrianTable);
  austrianReadings(g2p);
  if (known.size) splitCompounds(g2p, known);
  abbreviations(g2p, abbreviationLists, known, (w, au) => (au && austrianTable[w]) || merged[w]);
  const voice = new Voice(ort, await ort.InferenceSession.create(ttsBytes, options(ep)), meta, makeFrontEnd(F, g2p));
  if (vocosBytes) { status("Starte apptor-Vocos"); voice.setVocos(await ort.InferenceSession.create(vocosBytes, options(vocosEp))); }
  return new ApptorModel(ort, voice, meta, trimTail, (text, au) => spokenDates(text, au, cardinal, ordinal));
}

class ApptorModel {
  constructor(ort, voice, meta, trimTail, dates) { Object.assign(this, {ort, voice, meta, trimTail, dates}); this.sampleRate = meta.sample_rate; }

  async release() { await this.voice.tts.release(); await this.voice.vocos?.release(); }

  /** Phoneme ids as the model reads them (bench.html). */
  async ids(text, accent) { return (await this.voice.parts(this.dates(text, accent >= 0.5), accent >= 0.5)).flatMap((p) => p.ids); }

  /** Voice.speak, one sentence at a time: onPiece(audio, text, stats, gap) for every piece. cancelled() may return a
   *  promise (the worker's lets queued messages in first); it is asked before every piece and before Vocos. */
  async speak(text, {voice = 0, accent = 1, melody = 1, pitch = 0, speed = 1, vocos = true, cancelled = () => false, onPiece}) {
    const T = this.ort.Tensor, f = (v) => new T("float32", Float32Array.of(v), [1]);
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
        const feeds = {
          tokens: new T("int64", BigInt64Array.from(p.ids.map(BigInt)), [1, n]),
          stress: new T("int64", BigInt64Array.from(p.stress.map(BigInt)), [1, n]),
          voice: new T("int64", BigInt64Array.of(BigInt(voice)), [1]),
          speed: f(speed), pitch_shift: f(pitch * 0.058), pitch_range: f(melody),   // pitch in semitones: 0.058 is one
        };
        if (this.meta.inputs.includes("accent")) feeds.accent = f(accent);
        let audio = (await this.voice.tts.run(feeds)).audio.data;
        const t2 = performance.now();
        if (await cancelled()) return;
        if (vocos && this.voice.vocos) {
          const k = this.voice.kernels, copy = (t) => new T("float32", t.data.slice(), t.dims);
          const out = (await this.voice.vocos.run({audio: new T("float32", audio.slice(), [1, audio.length]),
            a_real: copy(k.a_real), a_imag: copy(k.a_imag), synth: copy(k.synth)})).output.data;
          audio = out.slice(0, Math.min(out.length, audio.length));
        }
        const t3 = performance.now();
        audio = this.trimTail(audio, this.sampleRate);
        let peak = 0; for (const v of audio) peak = Math.max(peak, Math.abs(v));
        audio = Float32Array.from(audio, peak > 0.95 ? (v) => v * 0.95 / peak : (v) => v);
        onPiece(audio, sentence, {tokens: n, phonemizeMs, modelMs: t2 - t1, vocosMs: t3 - t2}, index++ ? 0.12 : 0);
      }
    }
  }
}
