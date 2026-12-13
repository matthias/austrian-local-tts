// The expected model input for every text of sentences.json, from the front end itself: core/src/apptor.ts
// (loadApptor with text.ts and g2p.ts) on vendor/apptor/apptor-tts.js, with core/src/sentences.ts's sentence split, run in
// Node on onnxruntime-web (WASM, one thread). A port of the front end (the Swift package's FrontEndTests) has to give the
// same, symbol for symbol and stress for stress. For each setting (dictionaries on/off, accent 0 or 1.3) a fresh voice
// reads every text in order, as the web widget does: sentences.ts sentences(), tts-reader.ts speakable(), each read by
// ApptorModel.speak (spokenDates, its sentence split, Voice.parts with quickStart on its first sentence). `spoken` is the
// text after spokenDates.
//
//     node core/tests/make-reference.ts > core/tests/reference.json   (Node 22.18+ runs the .ts files as they are)
import { readFileSync } from "node:fs";
import { loadApptor, type Dictionary, type Lexicon, type Ort } from "../src/apptor.ts";
import { sentences } from "../src/sentences.ts";

const root = new URL("../", import.meta.url);   // core/
const file = (p: string) => new URL(p, root);
const ort = await import(file("vendor/ort.wasm.min.mjs").href) as Ort;
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = file("vendor/").href;
ort.env.logLevel = "error";

// tts-reader.ts and ApptorModel.speak cannot run in Node (custom element, synthesis): their two lines are copied here,
// and the script stops if those files no longer contain them word for word.
const SPEAKABLE = String.raw`text.replace(/(?<!\d)\s*[·•|]\s*|\s*[·•|]\s*(?!\d)/g, ", ").replace(/^, |, $/g, "")`;
const SPLIT = String.raw`.split(/(?<=[.!?…])(?<!(?<![\d.])\d{1,2}\.(?=\s+\p{Ll}))\s+/u).filter(Boolean)`;
if (!readFileSync(file("../apps/web/src/tts-reader.ts"), "utf8").includes(SPEAKABLE)) throw new Error("tts-reader.ts speakable changed");
if (!readFileSync(file("src/apptor.ts"), "utf8").includes(SPLIT)) throw new Error("apptor.ts sentence split changed");
const speakable = (text: string) => text.replace(/(?<!\d)\s*[·•|]\s*|\s*[·•|]\s*(?!\d)/g, ", ").replace(/^, |, $/g, "");
const split = (text: string) => text.split(/(?<=[.!?…])(?<!(?<![\d.])\d{1,2}\.(?=\s+\p{Ll}))\s+/u).filter(Boolean);

const bytes = (p: string) => readFileSync(file(p));
const json = async (p: string): Promise<unknown> => JSON.parse(readFileSync(file(p), "utf8"));
// tts-reader.ts lexicon(): each word as written, lower case, capitalised and upper case
const lex: Lexicon = {};
for (const [w, phones] of Object.entries(JSON.parse(readFileSync(file("data/lexicon-at.json"), "utf8")) as Lexicon)) if (!w.startsWith("_"))
  for (const v of [w.toLowerCase(), w[0].toUpperCase() + w.slice(1).toLowerCase(), w.toUpperCase(), w]) lex[v] = phones;

const { texts } = JSON.parse(readFileSync(new URL("sentences.json", import.meta.url), "utf8")) as { texts: string[] };
interface SentenceRef { sentence: string; spoken: string; pieces: { symbols: string[]; stress: number[] }[] }
const out = { generated: "core/tests/make-reference.ts", settings: [] as { dictionaries: boolean; accent: number; texts: SentenceRef[][] }[] };
for (const dictionaries of [true, false]) {
  for (const accent of [1.3, 0]) {
    const dicts = dictionaries ? ["models/wiktionary-frequent-de.json", "models/anglicisms-de.json", "models/leo-at.json", "models/en-cmudict.json"].map((p) => json(p) as Promise<Dictionary>) : [];
    const model = await loadApptor({ ort, base: root.href, download: async (p) => bytes(p), json, status: () => {},
      ep: "wasm", vocosEp: "wasm", vocos: false, lexicon: lex, dictionaries: Promise.all(dicts) });
    const voice = model.voice, austrian = accent >= 0.5;
    const result: SentenceRef[][] = [];
    for (const text of texts) {
      const perText: SentenceRef[] = [];
      for (const sentence of sentences(text)) {
        const pieces: SentenceRef["pieces"] = [];
        const spoken = model.dates(speakable(sentence).trim(), austrian);
        for (const [s, sub] of split(spoken).entries())
          for (const p of await voice.parts(sub, austrian, s === 0)) pieces.push({ symbols: p.symbols, stress: p.stress });
        perText.push({ sentence, spoken, pieces });
      }
      result.push(perText);
    }
    out.settings.push({ dictionaries, accent, texts: result });
    await model.release();
  }
}
process.stdout.write(JSON.stringify(out));
