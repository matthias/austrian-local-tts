# austrian-local-tts

This repo collects and refines various efforts in the community to provide a local and free text to speech (TTS)
solution for Austrian German: the text is read aloud on the device, with no server and no account. It combines
[apptor-tiny-tts-at](https://huggingface.co/apptor/apptor-tiny-tts-at) v0.2 by apptor (with its own
letters-to-phonemes model, front end `apptor-tts.js` and Vocos post-filter), the sentence splitting of
[tiny-voca-de](https://github.com/marselnenaj/tiny-voca-de) by marselnenaj, ONNX Runtime (Web and native) to run the
models, and pronunciation dictionaries from German Wiktionary (via kaikki.org), CMUdict and SALB "Leo", an Austrian
lexicon. In addition we handle special cases for dates (Jänner), ordinals, Roman numerals, amounts in Euro and Cent,
numbers as said on Ö1 (thousands dots, 12.26 Uhr, results like 6:5, year ranges, 1960er, Ö1, CO2), initialisms
letter by letter (ORF, SPÖ, ÖBB; NATO, UNO and NEOS are in the lexicon as words), compounds split into their words
(Kaffeehauskultur), and technical and English terms from the lexicon and CMUdict.

The TTS model is based on [tiny-voca](https://github.com/n4ze3m/tiny-voca) by n4ze3m (apptor-tiny-tts-at: 4.5M
parameters, 24 kHz, voices F2 and M2). To make it sound more "Austrian" it's using the model's accent control, trained
on Austrian Common Voice recordings (0 is Hochdeutsch, 1 Austrian), apptor's Austrian readings (`austrian-de.json`),
the Leo dictionary, and Austrian rules such as -ig read as [ik] and a voiceless s. In addition we have a list of word
fixes in [web/lexicon-at.json](web/lexicon-at.json), and text rules in [web/apptor.js](web/apptor.js)
(`spokenAmounts`, `spokenNumbers`, `spokenDates`, `spelled`), ported to
[swift/Sources/ApptorTTS/Text/](swift/Sources/ApptorTTS/Text/) and
[FrontEnd/G2P.swift](swift/Sources/ApptorTTS/FrontEnd/G2P.swift). `swift test` keeps the web and Swift versions
identical.

To refine and find more edge cases use [measure/](measure/): it compares recorded speech against flash-voice's German
front end with Whisper and a phone recogniser, writes a ranked report, and `listen.py` cuts out each flagged word to
listen to.

You will find applications for:

| What | Folder | Docs |
|---|---|---|
| `<tts-reader>` web element: custom element, one-tag embed, worker, cache; test pages | [web/](web/) | [web/README.md](web/README.md) |
| browser extension for Chrome, Firefox and Safari, built from `web/` | [extension/](extension/) | [extension/README.md](extension/README.md) |
| Swift package `ApptorTTS` for iOS and macOS: library, `apptor-say` CLI, tests, and the SwiftUI demo app | [swift/](swift/) | [swift/README.md](swift/README.md) |
| landing page with the widget reading itself (`site/web` links to `web/`; GitHub Pages, built by [.github/workflows/pages.yml](.github/workflows/pages.yml)) | [site/](site/) | [site/index.html](site/index.html) |
| WordPress plugin | its own repository | |
| `serve.py` (local server); `build_dictionary.py`, `build_anglicisms.py`, `build_leo.py`, `build_english.py` (pronunciation dictionaries) | [scripts/](scripts/) | |
| recorded speech against flash-voice's German front end (Whisper, a phone recogniser, a ranked report); the recordings are yours to supply | [measure/](measure/) | [measure/README.md](measure/README.md) |

## Quick start

```bash
./web/build.sh              # ONNX Runtime Web + the voice from Hugging Face -> web/vendor, web/models (gitignored)
python3 scripts/serve.py    # http://localhost:8765/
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

Swift (after `swift/scripts/fetch-onnxruntime.sh` and `swift/scripts/prepare-voice.sh`):

```swift
import ApptorTTS

let tts = try await ApptorTTS.load(resources: .bundled())
let player = SpeechPlayer(tts: tts)
player.play("Eine Melange und einen Topfenstrudel, bitte.")
```

## Shared behaviour

The web and Swift versions give the model the same input for the same text (`swift test` checks 66 texts against
the web front end run in Node):

- Tempo as shown 0,7–1,6×; "1,0×" is 1.15 for the model (`BASE_SPEED`).
- Default voice male; accent 1, melody 1, pitch 0 for both voices.
- Dates, ordinals and Roman numerals spelled out, Austrian forms (Jänner) at accent 0.5 or more.
- Numbers as said on Ö1: thousands dots (7.500), times with a dot (12.26 Uhr), results (6:5, 2:1-Sieg), year ranges
  (2027-2028), decades (1960er), letters with a number (Ö1, CO2).
- Same sentence split; 0.35 s between blocks, 0.12 s between sentences.
- Same word lookups: `web/lexicon-at.json` (technical terms such as iOS, macOS, MB), Austrian readings and Leo,
  Wiktionary, apptor's exceptions, then initialisms letter by letter (ORF, SPÖ, ÖBB; NATO, UNO, NEOS are in the
  lexicon as words), then English words from CMUdict (any case: WordPress, Dropbox), then the
  letters-to-phonemes model. By default the widget loads `anglicisms-de`, `leo-at` and `en-cmudict` (3.9 MB, about
  0.9 MB compressed); the full Wiktionary dictionary (27.7 MB) only on request.

## Credits

This project puts other people's work in front of readers. Thank you:

| | By | Licence |
|---|---|---|
| [apptor-tiny-tts-at](https://huggingface.co/apptor/apptor-tiny-tts-at) v0.2: the voice, its letters-to-phonemes model, front end (`apptor-tts.js`) and Vocos post-filter. [Try it](https://tiny-tts.apptor.at) | [apptor](https://apptor.at) | Apache-2.0 (Vocos: MIT) |
| [tiny-voca](https://github.com/n4ze3m/tiny-voca): the model architecture apptor's voice is built on | n4ze3m | Apache-2.0 |
| [tiny-voca-de](https://github.com/marselnenaj/tiny-voca-de): German tiny-voca; our sentence splitting is ported from it | marselnenaj | Apache-2.0 |
| [Vocos](https://github.com/gemelo-ai/vocos): the post-filter apptor fine-tuned | Gemelo AI | MIT |
| [Mozilla Common Voice](https://commonvoice.mozilla.org): Austrian recordings the accent was trained on | Common Voice contributors | CC0 |
| [ONNX Runtime](https://onnxruntime.ai) (Web and native): runs the models | Microsoft | MIT |
| [German Wiktionary](https://de.wiktionary.org) via [kaikki.org](https://kaikki.org) / wiktextract: `wiktionary-de`, `anglicisms-de` | Wiktionary contributors; Tatu Ylonen | CC BY-SA 4.0 |
| [CMU Pronouncing Dictionary](https://github.com/cmusphinx/cmudict): `en-cmudict` | Carnegie Mellon University | BSD-2-Clause |
| [SALB](https://github.com/m-toman/SALB) "Leo" Austrian lexicon: `leo-at` | Markus Toman, Michael Pucher (FTW Vienna) | BSD-style |

## Licences

Code in this repository: Apache-2.0 ([LICENSE](LICENSE)); full notices in [NOTICE](NOTICE). Model files and
dictionaries are downloaded, not committed: the voice from Hugging Face, the dictionaries from the release
[dictionaries-1](https://github.com/matthias/austrian-local-tts/releases/tag/dictionaries-1). The Wiktionary-derived
dictionaries are CC BY-SA 4.0: a site that serves them shares them under that licence and credits Wiktionary. The
voice is synthetic; while reading, the widget says so under the button ("Synthetische Stimme"), and its settings
dialog names the voice and dictionaries.
