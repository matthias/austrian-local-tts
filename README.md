# austrian-local-tts

Read text aloud in Austrian German, on the device: a `<tts-reader>` element for web pages, a browser extension and a
Swift package for iOS and macOS. All three run [apptor-tiny-tts-at](https://huggingface.co/apptor/apptor-tiny-tts-at)
v0.2 by apptor (4.5M parameters, 24 kHz, voices F2 and M2, accent from Hochdeutsch to Austrian) with its own
letters-to-phonemes model and Vocos post-filter. No server, no account; the text stays on the device.

Landing page with the widget reading itself: [site/index.html](site/index.html) (GitHub Pages, built by
[.github/workflows/pages.yml](.github/workflows/pages.yml)).

| Folder | What | Docs |
|---|---|---|
| [web/](web/) | `<tts-reader>` custom element, one-tag embed, worker, cache; test pages | [web/README.md](web/README.md) |
| [extension/](extension/) | browser extension for Chrome, Firefox and Safari, built from `web/` | [extension/README.md](extension/README.md) |
| [swift/](swift/) | Swift package `ApptorTTS` (library, `apptor-say` CLI, tests) and the SwiftUI demo app | [swift/README.md](swift/README.md) |
| [site/](site/) | landing page (`site/web` links to `web/`) | |
| [scripts/](scripts/) | `serve.py` (local server); `build_dictionary.py`, `build_anglicisms.py`, `build_leo.py`, `build_english.py` (pronunciation dictionaries) | |
| [measure/](measure/) | finds where flash-voice's German front end reads something else than recorded speakers (Whisper, a phone recogniser, a ranked report); the recordings are yours to supply | [measure/README.md](measure/README.md) |

The WordPress plugin lives in its own repository.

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

The web and Swift versions give the model the same input for the same text (`swift test` checks 60 texts against
the web front end run in Node):

- Tempo as shown 0,7–1,6×; "1,0×" is 1.15 for the model (`BASE_SPEED`).
- Default voice male; accent 1, melody 1, pitch 0 for both voices.
- Dates, ordinals and Roman numerals spelled out, Austrian forms (Jänner) at accent 0.5 or more.
- Same sentence split; 0.35 s between blocks, 0.12 s between sentences.
- Same word lookups: `web/lexicon-at.json` (technical terms such as iOS, macOS, MB), Austrian readings and Leo,
  Wiktionary, apptor's exceptions, then English words from CMUdict (any case: WordPress, Dropbox), then the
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
