# tts-reader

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
| [scripts/](scripts/) | `serve.py` (local server), `build_dictionary.py` / `build_leo.py` (optional pronunciation dictionaries) | |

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

## Licences

Code in this repository: Apache-2.0 ([LICENSE](LICENSE)). The model files are downloaded, not committed:
apptor-tiny-tts-at, its letters-to-phonemes model, tables and `apptor-tts.js` Apache-2.0, its Vocos MIT; ONNX
Runtime MIT. See [NOTICE](NOTICE). The voice is synthetic; while reading, the widget says so under the button
("Synthetische Stimme").
