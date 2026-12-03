// Reference phonemes for the Swift front end, from the web version itself: web/vendor/apptor/apptor-tts.js and
// web/apptor.js (loadApptor, splitCompounds) with web/sentences.js's sentence split, run in Node on onnxruntime-web
// (WASM, one thread). For each setting (dictionaries on/off, accent 0 or 1.3) a fresh voice reads every text of
// sentences.json in order, as the widget does: sentences.js sentences(), tts-reader.js speakable(), each read by
// ApptorModel.speak (spokenDates, its sentence split, Voice.parts with quickStart on its first sentence). `spoken` is the
// text after spokenDates.
//
//     node swift/Tests/Reference/make-reference.mjs > swift/Tests/ApptorTTSTests/Resources/reference.json
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const root = new URL("../../../", import.meta.url);
const file = (p) => new URL(p, root);
const ort = await import(file("web/vendor/ort.wasm.min.mjs").href);
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = file("web/vendor/").href;
ort.env.logLevel = "error";
const { loadApptor } = await import(file("web/apptor.js").href);
const { sentences } = await import(file("web/sentences.js").href);

// tts-reader.js and ApptorModel.speak cannot run in Node (custom element, synthesis): their two lines are copied here,
// and the script stops if the web files no longer contain them word for word.
const SPEAKABLE = String.raw`text.replace(/(?<!\d)\s*[·•|]\s*|\s*[·•|]\s*(?!\d)/g, ", ").replace(/^, |, $/g, "")`;
const SPLIT = String.raw`.split(/(?<=[.!?…])(?<!(?<![\d.])\d{1,2}\.(?=\s+\p{Ll}))\s+/u).filter(Boolean)`;
if (!readFileSync(file("web/tts-reader.js"), "utf8").includes(SPEAKABLE)) throw new Error("tts-reader.js speakable changed");
if (!readFileSync(file("web/apptor.js"), "utf8").includes(SPLIT)) throw new Error("apptor.js sentence split changed");
const speakable = (text) => text.replace(/(?<!\d)\s*[·•|]\s*|\s*[·•|]\s*(?!\d)/g, ", ").replace(/^, |, $/g, "");
const split = (text) => text.split(/(?<=[.!?…])(?<!(?<![\d.])\d{1,2}\.(?=\s+\p{Ll}))\s+/u).filter(Boolean);

const bytes = (p) => readFileSync(file("web/" + p));
const json = async (p) => JSON.parse(readFileSync(file("web/" + p), "utf8"));
// tts-reader.js lexicon(): each word as written, lower case, capitalised and upper case
const lex = {};
for (const [w, phones] of Object.entries(JSON.parse(readFileSync(file("web/lexicon-at.json"), "utf8")))) if (!w.startsWith("_"))
  for (const v of [w.toLowerCase(), w[0].toUpperCase() + w.slice(1).toLowerCase(), w.toUpperCase(), w]) lex[v] = phones;

const { texts } = JSON.parse(readFileSync(new URL("../ApptorTTSTests/Resources/sentences.json", import.meta.url), "utf8"));
const out = { generated: "swift/Tests/Reference/make-reference.mjs", settings: [] };
for (const dictionaries of [true, false]) {
  for (const accent of [1.3, 0]) {
    const dicts = dictionaries ? ["models/wiktionary-de.json", "models/anglicisms-de.json", "models/leo-at.json", "models/en-cmudict.json"].map(json) : [];
    const model = await loadApptor({ ort, base: file("web/").href, download: async (p) => bytes(p), json, status: () => {},
      ep: "wasm", vocosEp: "wasm", vocos: false, lexicon: lex, dictionaries: Promise.all(dicts) });
    const voice = model.voice, austrian = accent >= 0.5;
    const result = [];
    for (const text of texts) {
      const perText = [];
      for (const sentence of sentences(text)) {
        const pieces = [];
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
