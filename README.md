# austrian-local-tts

This repo collects and refines various efforts in the community to provide a local and free text to speech (TTS)
solution for Austrian German: the text is read aloud on the device, with no server and no account. It combines
[apptor-tiny-tts-at](https://huggingface.co/apptor/apptor-tiny-tts-at) v0.2 by apptor (with its own
letters-to-phonemes model, front end `apptor-tts.js` and Vocos post-filter), the sentence splitting and the faster
ONNX export of [tiny-voca-de](https://github.com/marselnenaj/tiny-voca-de) by marselnenaj, ONNX Runtime (Web and native) to run the
models, and pronunciation dictionaries from German Wiktionary (via kaikki.org), CMUdict and SALB "Leo", an Austrian
lexicon. In addition we handle special cases for dates (Jänner), ordinals, Roman numerals, amounts in Euro and Cent,
numbers as said on Ö1 (thousands dots, 12.26 Uhr, results like 6:5, year ranges, 1960er, Ö1, CO2), abbreviations
letter by letter or as a word ([core/data/abbreviations-de.json](core/data/abbreviations-de.json): ORF, SPÖ, ÖBB;
NATO, UNO, ZIB), compounds split into their words (Kaffeehauskultur), and technical and English terms from the lexicon
and CMUdict.

The TTS model is based on [tiny-voca](https://github.com/n4ze3m/tiny-voca) by n4ze3m (apptor-tiny-tts-at: 4.5M
parameters, 24 kHz, voices F2 and M2). To make it sound more "Austrian" it's using the model's accent control, trained
on Austrian Common Voice recordings (0 is Hochdeutsch, 1 Austrian), apptor's Austrian readings (`austrian-de.json`),
the Leo dictionary, and Austrian rules such as -ig read as [ik] and a voiceless s. In addition we have a list of word
fixes in [core/data/lexicon-at.json](core/data/lexicon-at.json), and text rules in [core/src/](core/src/)
(`text.ts`: `spokenAmounts`, `spokenNumbers`, `spokenDates`; `g2p.ts`: abbreviations, compounds, Austrian readings),
ported to [apps/swift/Sources/ApptorTTS/Text/](apps/swift/Sources/ApptorTTS/Text/) and
[FrontEnd/G2P.swift](apps/swift/Sources/ApptorTTS/FrontEnd/G2P.swift). `swift test` checks the Swift version against
the test texts in [core/tests/](core/tests/).

To refine and find more edge cases use [tools/measure/](tools/measure/): it compares recorded speech against
flash-voice's German front end with Whisper and a phone recogniser, writes a ranked report, and `listen.py` cuts out
each flagged word to listen to.

## Layout

| Folder | What |
|---|---|
| [core/](core/) | What every application shares and other projects can take over: word fixes and abbreviation lists (`data/`), the text rules and our layer over apptor's front end in TypeScript (`src/`), the test texts with their expected output (`tests/`), the dictionary builders (`dictionaries/`), and `fetch.sh` for the models. See [core/README.md](core/README.md) |
| [apps/](apps/) | One folder per platform; each wraps `core/` and adds only what its platform needs |
| [tools/](tools/) | `serve.py` (local server) and `measure/` |

You will find applications for:

| Application | Folder | What |
|---|---|---|
| **Web pages** | [apps/web/](apps/web/) | `<tts-reader>` custom element, one-tag embed, worker, cache in TypeScript (`src/`), built into `dist/` (`npm run build`) with `data`, `models` and `vendor` linked from `core/`; test pages |
| **Browser extension** | [apps/extension/](apps/extension/) | extension for Chrome, Firefox and Safari, built from `apps/web/src/` |
| **iOS and macOS** | [apps/swift/](apps/swift/) | Swift package `ApptorTTS` (library, `apptor-say` CLI, tests) and the SwiftUI demo app |
| **WordPress** | its own repository | WordPress plugin |
| **Landing page** | [apps/site/](apps/site/) | the widget reading itself (`apps/site/web` links to `apps/web/dist/`); GitHub Pages, built by [.github/workflows/pages.yml](.github/workflows/pages.yml) |
| **Measuring** | [tools/measure/](tools/measure/) | recorded speech against flash-voice's German front end (Whisper, a phone recogniser, a ranked report); the recordings are yours to supply |

## Quick start

```bash
npm install                 # esbuild, TypeScript
./core/fetch.sh             # ONNX Runtime Web, the voice, dictionaries -> core/vendor, core/models (gitignored)
npm run build               # apps/web/src -> apps/web/dist (npm run watch: on every change)
python3 tools/serve.py      # http://localhost:8765/
```

On a page:

```html
<script type="module" src="/tts/tts-reader.js"></script>
<tts-reader selector="article" exclude=".ad, figure"></tts-reader>
```

or with one tag:

```html
<script src="/tts/tts-reader-embed.js" data-selector="article" defer></script>
```

Swift (after `apps/swift/scripts/fetch-onnxruntime.sh` and `apps/swift/scripts/prepare-voice.sh`):

```swift
import ApptorTTS

let tts = try await ApptorTTS.load(resources: .bundled())
let player = SpeechPlayer(tts: tts)
player.play("Eine Melange und einen Topfenstrudel, bitte.")
```

## Shared behaviour

The web and Swift versions give the model the same input for the same text (`swift test` checks the 78 texts of
`core/tests/` against the JavaScript front end run in Node):

- Tempo as shown 0,7–1,6×; "1,0×" is 1.15 for the model (`BASE_SPEED`).
- Default voice male; accent 1, melody 1, pitch 0 for both voices.
- Dates, ordinals and Roman numerals spelled out, Austrian forms (Jänner) at accent 0.5 or more.
- Numbers as said on Ö1: thousands dots (7.500), times with a dot (12.26 Uhr), results (6:5, 2:1-Sieg), year ranges
  (2027-2028), decades (1960er), letters with a number (Ö1, CO2).
- Same sentence split; 0.35 s between blocks, 0.12 s between sentences.
- Same word lookups: `core/data/lexicon-at.json` (technical terms such as iOS, macOS, MB), Austrian readings and Leo,
  Wiktionary, apptor's exceptions, then abbreviations letter by letter, each letter a stressed word (ORF, SPÖ, ÖBB,
  GmbH; `core/data/abbreviations-de.json` and a rule for the ones it does not list; a word in capitals it does not
  spell goes to the model as if only its first letter were a capital: NATO, ZIB, WIEN), then English words from
  CMUdict (any case: WordPress, Dropbox), then the letters-to-phonemes model. By default the widget loads
  `wiktionary-frequent-de` (Wiktionary's 50,000 most frequent words), `anglicisms-de`, `leo-at` and `en-cmudict`
  (7.0 MB, about 1.8 MB compressed); all of Wiktionary (27.7 MB) only on request.

## Credits

This project puts other people's work in front of readers. Thank you:

| | By | Licence |
|---|---|---|
| [apptor-tiny-tts-at](https://huggingface.co/apptor/apptor-tiny-tts-at) v0.2: the voice, its letters-to-phonemes model, front end (`apptor-tts.js`) and Vocos post-filter. [Try it](https://tiny-tts.apptor.at) | [apptor](https://apptor.at) | Apache-2.0 (Vocos: MIT) |
| [tiny-voca](https://github.com/n4ze3m/tiny-voca): the model architecture apptor's voice is built on | n4ze3m | Apache-2.0 |
| [tiny-voca-de](https://github.com/marselnenaj/tiny-voca-de): German tiny-voca; our sentence splitting is ported from it, and its ONNX exporter makes the graph we run apptor's weights in (about twice as fast) | marselnenaj | Apache-2.0 |
| [Vocos](https://github.com/gemelo-ai/vocos): the post-filter apptor fine-tuned | Gemelo AI | MIT |
| [Mozilla Common Voice](https://commonvoice.mozilla.org): Austrian recordings the accent was trained on | Common Voice contributors | CC0 |
| [ONNX Runtime](https://onnxruntime.ai) (Web and native): runs the models | Microsoft | MIT |
| [German Wiktionary](https://de.wiktionary.org) via [kaikki.org](https://kaikki.org) / wiktextract: `wiktionary-de`, `wiktionary-frequent-de`, `anglicisms-de` | Wiktionary contributors; Tatu Ylonen | CC BY-SA 4.0 |
| [CMU Pronouncing Dictionary](https://github.com/cmusphinx/cmudict): `en-cmudict` | Carnegie Mellon University | BSD-2-Clause |
| [SALB](https://github.com/m-toman/SALB) "Leo" Austrian lexicon: `leo-at` | Markus Toman, Michael Pucher (FTW Vienna) | BSD-style |

## Licences

Code in this repository: Apache-2.0 ([LICENSE](LICENSE)); full notices in [NOTICE](NOTICE). Model files and
dictionaries are downloaded, not committed: the voice from Hugging Face, the dictionaries from the release
[dictionaries-1](https://github.com/matthias/austrian-local-tts/releases/tag/dictionaries-1). The Wiktionary-derived
dictionaries are CC BY-SA 4.0: a site that serves them shares them under that licence and credits Wiktionary. The
voice is synthetic; while reading, the widget says so under the button ("Synthetische Stimme"), and its settings
dialog names the voice and dictionaries.
