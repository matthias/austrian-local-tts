# ApptorTTS (Swift)

Native iOS 17+ / macOS 14+ library for the Austrian German voice
[apptor-tiny-tts-at](https://huggingface.co/apptor/apptor-tiny-tts-at) (24 kHz, voices F2 and M2), plus a SwiftUI demo.
It runs the same ONNX files as the web version (`core/src/apptor.ts`, `core/vendor/apptor/apptor-tts.js`) with ONNX
Runtime on the CPU, and its text front end is a port of [core/src/](../../core/src/): for the test texts of
[core/tests/](../../core/tests/) it gives the model the same symbols and stress, piece for piece (see Tests). No network
at run time.

```
apps/swift/
  Package.swift                 library ApptorTTS, CLI apptor-say
  Sources/ApptorTTS/            Text/ (numbers, math, sentences), FrontEnd/ (letters-to-phonemes, compounds),
                                Lexicon/ (dictionary tables), Runtime/ (ONNX Runtime C API), Synthesis/, SpeechPlayer
  Tests/ApptorTTSTests/         parity with core/tests/, numbers, sentences, synthesis, cancellation, player
  scripts/                      fetch-onnxruntime.sh, prepare-voice.sh, build-tables.mjs
  Demo/ApptorDemo.xcodeproj     SwiftUI demo for iOS and macOS
```

## Setup

The ONNX Runtime binary and the voice files are not in git.

```bash
apps/swift/scripts/fetch-onnxruntime.sh
```

Downloads `Microsoft.ML.OnnxRuntime` 1.32.0 from NuGet, checks its sha256 and builds `Vendor/onnxruntime.xcframework`
(iOS device, iOS simulator, macOS arm64).

```bash
apps/swift/scripts/prepare-voice.sh
```

Copies the model files from `core/models/apptor/` (made by `core/fetch.sh`, Hugging Face revision e28eb444) and
`core/data/lexicon-at.json` and `abbreviations-de.json` into `apps/swift/Demo/Voice/`, and turns the dictionaries in
`core/models/` into dictionary tables (`*.aptb`, Node 18+). The folder is 52 MB:

| File | Size | What |
|---|---|---|
| apptor-tiny-tts-at.fast.onnx + apptor-tiny-tts-at.json | 19.6 MB | speech model (apptor's weights in tiny-voca-de's graph, `tools/own-voice/export_fast.py`) |
| apptor-vocos-de.int8.onnx | 16.7 MB | Vocos post-filter (optional) |
| apptor-g2p-de.onnx + .json | 12.4 MB | letters-to-phonemes BiGRU for unknown words |
| exceptions-de.json, austrian-de.json, frontend-de.json | 25 KB | apptor's exception words, Austrian forms, number/abbreviation tables |
| lexicon-at.json | 0.4 KB | the project's own lexicon (Melange...) |
| wiktionary-frequent-de.aptb | 0.9 MB | 50,000 words (Wiktionary's most frequent; core/dictionaries/build_frequent.py) |
| leo-at.aptb | 0.2 MB | 12,433 Austrian words |
| known.aptb | 0.9 MB | 156,139 known words for compound splitting |

The tables are memory-mapped: opening one reads its header, a lookup reads one block of 32 entries. Without
`dictionaries` the voice uses apptor's own exceptions and its letters-to-phonemes model only (as the web version
without the `dictionary` attribute).

### Adding the package

Local package: in Xcode, File > Add Package Dependencies > Add Local, choose `apps/swift/`, add the product `ApptorTTS`.
Add the `Voice` folder to the app target as a folder reference (blue folder, Copy Bundle Resources).
To ship it as a remote package, host `onnxruntime.xcframework.zip` somewhere and change the `binaryTarget` in
`Package.swift` to `url:` + `checksum:` (see Limits).

## API

```swift
import ApptorTTS

// load once (≈ 0.3 s on an M4, includes a warm-up run); keep the instance
let tts = try await ApptorTTS.load(resources: .bundled())       // Bundle.main/Voice, with the dictionaries

// sentences with their range in the text (the widget's split: each line a block, then sentences)
let sentences = tts.sentences(in: text)

// PCM chunks, made only when the loop asks for the next one (pull); cancelling the task stops synthesis
for try await chunk in tts.speak(text, settings: VoiceSettings(speaker: .male, speed: 1)) {
    chunk.sentence.range      // Range<String.Index> in `text`
    chunk.samples             // [Float], mono, chunk.sampleRate (24000)
    chunk.pauseBefore         // seconds of silence to put before it (0.35 new block, 0.12 otherwise)
}
```

`VoiceSettings(speaker:speed:accent:melody:pitch:vocos:)`: an accent/melody/pitch left nil takes the voice's default:

| Voice | accent | melody | pitch |
|---|---|---|---|
| female (F2) | 1.0 | 1.0 | 0 |
| male (M2) | 1.0 | 1.0 | 0 |

accent 0–1 (up to 1.6 is accepted but distorts; the web widget's and the demo's slider end at 1; 0.5 and more also switches the front end to Austrian forms, as the web version), melody = the model's
`pitch_range`, pitch in semitones (× 0.058 → `pitch_shift`). The default voice is male, as in the web widget.

`speed` is the tempo as the web widget shows it: 0.7–1.6 in steps of 0.1 (`VoiceSettings.tempos`), default 1 =
"1,0×", presets Langsam 0.8, Normal 1, Schnell 1.3 (`VoiceSettings.presets`). The model gets it times
`VoiceSettings.baseSpeed` (1.15, tts-reader.ts `BASE_SPEED`: at the model's own 1.0 the voices sound slow), see
`modelSpeed`.

`ApptorOptions`: `threads` (0 = ORT default), `loadVocos` (false saves 17 MB on disk and ≈ 45 MB of memory),
`warmUp`, `clauseSplit` (`.everySentence` cuts every sentence at commas for a fast start as the web version does;
`.firstSentence`; `.never`).

### SpeechPlayer

```swift
@StateObject var player = SpeechPlayer(tts: tts)    // or SpeechPlayer(tts:settings:engine:) with the app's engine
player.play(text)               // from sentence 0
player.jump(to: 4)              // tap on a sentence
player.pause(); player.resume(); player.stop()
player.update(settings)         // new voice/speed...: reads again from the sentence that is sounding
player.currentSentence          // @Published index, changes when that sentence starts to sound
player.onSentence = { s in }    // same, as a callback
```

AVAudioEngine + AVAudioPlayerNode. It keeps about 20 s of audio ahead (`aheadSeconds`) and stops making audio while
that much is queued. On `AVAudioEngineConfigurationChange` (headphones out, new route) it starts again from the
sentence that was sounding.

### Audio session

The library never touches `AVAudioSession`; the app owns it. `SpokenAudioSession.activate(duckOthers:)` /
`.deactivate()` is an opt-in helper for iOS: category `.playback`, mode `.spokenAudio`, options `.duckOthers` (or
`.interruptSpokenAudioAndMixWithOthers`) and `.allowBluetoothA2DP`. The app handles interruptions (call `pause()` on
`.began`, `resume()` on `.ended` with `.shouldResume`) and, for playback with the screen locked, sets the `audio`
background mode. The demo does not set it.

### CLI

```bash
cd swift && swift run -c release apptor-say "Eine Melange, bitte." --voice male --out melange.wav
```

`--bench [--runs N]`, `--memory`, `--no-vocos`, `--no-dictionaries`, `--threads N`, `--voice-dir DIR`.

### Voice chat

`Sources/ApptorTTS/VoiceChat` is the port of the web voice chat (`core/src/voice-chat`): the ear (Silero VAD,
flash-turn as turn decider, barge-in, echo check), the splitter and `VoiceChat`. Its parts are protocols (`Vad`,
`Recognizer`, `Decider`, `Dialogue`, `ChatVoice`, `AudioOut`); the system's parts need iOS 26 / macOS 26:

- `AppleDialogue`: the system's language model (FoundationModels, Apple Intelligence), on the device. The prompt
  (`ChatPrompt`) asks for short spoken answers in standard German, never dialect.
- `OpenAIDialogue`: any OpenAI-compatible `/chat/completions` stream, as `openAIDialogue` in the web: Gemini
  (`google/gemini-3.5-flash-lite`, without reasoning) over the Vercel AI Gateway (`OpenAIDialogue.gateway(key:)`),
  LM Studio's server (`OpenAIDialogue.lmStudio`, the model from `OpenAIDialogue.models(url:)`), Ollama, OpenAI.
- `AppleRecognizer`: the system's speech recognition (`SpeechTranscriber`, de_AT), on the device.
- `ChatAudio`: microphone and playback on one `AVAudioEngine`, with the system's echo cancellation.
- `ApptorVoice`: apptor's voice reads the answers.

`scripts/prepare-voice.sh --flash-turn` also copies `silero_vad.onnx` and flash-turn into `Demo/Voice`; without
them the chat uses a level VAD and ends a turn after 1.1 s of silence.

The demo's "Gespräch" screen runs the chat (microphone and speech recognition permissions). The demo also offers the
system's German voice, Anna (Premium) when it is downloaded, next to apptor's two, for reading and in the chat
(`Demo/ApptorDemo/SystemVoice.swift`). Below the voices it picks the language model: Apple, Gemini or LM Studio. Gemini
takes the key from `AI_GATEWAY_API_KEY` when the app is started from a shell, else asks for it once and keeps it in the
keychain. LM Studio: its server at `http://127.0.0.1:1234/v1` (Developer, Start Server) or another address; the app lists
its models.

`apptor-chat` (macOS 26) runs the chat without a person: a test speaker (the other apptor voice) says the questions.

```bash
cd swift && swift run -c release apptor-chat --say "Was ist ein Fiaker?" --say "Und wie teuer ist eine Fahrt?" --out chat.wav --verbose
```

`--llm apple|gateway|lmstudio|URL` and `--model NAME` pick the language model (gateway: the key from
`AI_GATEWAY_API_KEY`); with Gemini the voice started 1.1–1.7 s after a typed question. `--mic`, `--type`, `--barge TEXT`, `--barge-after S`, `--echo LEVEL`, `--asr apple|URL`, `--decider DIR|none`,
`--vad FILE|energy`, `--voice male|female`. It prints the time from the end of each question to the voice; on this
Mac it was 3.1–5.9 s, measured under heavy load (load average 135–300).

## Tests

```bash
cd swift && swift test
```

8 tests, all pass on macOS.

- `testSameAsWebVersion`: the 78 texts of `core/tests/sentences.json` (the article from `apps/web/widget-test.html`;
  numbers, dates, times, money, abbreviations, a formula; Kaffeehauskultur, Topfenstrudel, Mariahilferstraße,
  Stephansdom, Kirchengasse, Kanalisation; Melange, Legende, Musiker, Milchschaum; more compounds; a long sentence; the
  date, ordinal and Roman numeral examples; Ö1 news: thousands, times, results, abbreviations, English and French
  words, compounds), each in 4 settings (dictionaries on/off × accent 1.3/0). The sentence split, the text after
  `spokenDates`, the pieces, every symbol and every stress mark have to be the same as in `core/tests/reference.json`.
  `core/tests/make-reference.ts` makes `reference.json` by running `core/src/` (`loadApptor`, `spokenDates`) and
  apptor-tts.js in Node with onnxruntime-web (WASM), so the letters-to-phonemes model runs in both: 724 pieces,
  0 differences. Rerun it after a change to `core/src/` or `core/data/`:
  `node core/tests/make-reference.ts > core/tests/reference.json`. The test reads both files from `core/tests/`
  (by its own path), so it runs from a checkout of this repository. Two lines the script cannot import
  (tts-reader.ts `speakable`, ApptorModel.speak's sentence split) are copied into it, and it stops if those files no
  longer contain them word for word.
- `testModelSentences`: ApptorModel.speak's split, rewritten for ICU (see below), against values from Node.
- `testSpeaksEverySentence`, `testCancellationStopsSynthesis`, `testPlayerHighlightsAndJumps` (offline rendering).

The speech model contains `RandomNormalLike`, so its audio is not the same from run to run (in the browser either);
the tests compare the model input, not the audio.

### Dates, ordinals, Roman numerals

`Text/SpokenDates.swift` ports `spokenDates`, `spokenOrdinals`, `spokenRomans` of `core/src/text.ts` with the same
patterns and word lists, and tts-reader.ts `speakable` (· • | as a pause). ICU (NSRegularExpression) refuses three
JavaScript patterns, rewritten with the same behaviour:

- `(?<=(\p{Lu}[\p{L}-]+)) ` and `(?<=(\p{Lu}\p{L}+)\.?) ` (the name or noun before a Roman numeral): lookbehinds of
  unbounded length. The match is searched without them and the name is found in code from the text before the match
  (the leftmost capital of the letters before the space, which is what JavaScript's right-to-left greedy match
  captures); when there is none the search goes on one position later, as a failed lookbehind does.
- ApptorModel.speak's split `(?<=[.!?…])(?<!(?<![\d.])\d{1,2}\.(?=\s+\p{Ll}))\s+`: a lookahead of unbounded length
  inside a lookbehind. Written as `(?<=[.!?…])(?:(?<!(?<![0-9.])[0-9]{1,2}\.)|(?!\s+\p{Ll}))\s+`.

## Runtime choice and measurements

ONNX Runtime 1.32 on the CPU. Only ONNX files exist for this voice, ORT runs them unchanged (same numbers as the web
version), and a CPU runtime keeps working in the background, where iOS does not give an app the GPU. The Core ML
execution provider did not take the speech model ("Error in building plan", 150 partitions); MLX would need a port of
the model weights and a check against the original, for a model that is already many times faster than real time on
the CPU.

Measured with `apptor-say --bench` / `--memory`, Release, Apple M4 (macOS), with apptor's own graph (before
`apptor-tiny-tts-at.fast.onnx`, which made the same runs about 1.2× faster on an equally loaded Mac). **The Mac was under heavy load from other
work (load average 30–60) during the runs below; a later run at load average 138 was 3–5× slower and is not used.
Treat them as lower bounds and measure again on an idle machine and on a device.**

| | Vocos off | Vocos on |
|---|---|---|
| load (incl. warm-up) | 314 ms | |
| 10 s sentence whole: first audio | 132 ms (76× real time) | 241 ms (42×) |
| 10 s sentence cut at commas (default): first audio | 27 ms | 49 ms |
| article, 39.8 s of audio | 40× real time | 12× |
| memory footprint after load / peak | 66 / 101 MB | 112 / 140 MB |
| same without dictionaries | | 107 / 135 MB |

iOS simulator (iPhone 17, iOS 26.2, on the same loaded Mac), demo app, Release: voice loads, first audio 225 ms after a
tap on a sentence. No device was available (the iPhone was offline), so there are no device numbers.

Size on disk:

| | |
|---|---|
| Voice folder | 52 MB (model files 48.6 MB, tables 3.2 MB) |
| iOS demo app (arm64, Release, unsigned) | 98 MB: Voice 60 MB, executable 40 MB (26 MB stripped; ORT is linked statically) |
| macOS demo app | 106 MB (ORT as a 45 MB dylib, not stripped) |

## Licences

| Part | Licence | What you must do |
|---|---|---|
| apptor-tiny-tts-at v0.2 by [apptor](https://apptor.at) (speech model, letters-to-phonemes model, exception tables; built on [tiny-voca](https://github.com/n4ze3m/tiny-voca) by n4ze3m) | Apache-2.0; the model card says commercial use is allowed | Ship the licence text and credit apptor; no NOTICE file exists. Training data: Common Voice German (CC0) and synthetic voices made with Qwen3-TTS (Apache-2.0); the letters-to-phonemes model was trained on eSpeak NG readings (the model, not eSpeak, ships). |
| apptor-vocos-de.int8 | MIT (fine-tuned from charactr/vocos-mel-24khz) | Ship the MIT notice. |
| ONNX Runtime 1.32.0 | MIT, plus third-party notices | Ship `Vendor/onnxruntime-LICENSE.txt` and `onnxruntime-ThirdPartyNotices.txt`. |
| wiktionary-frequent-de.aptb (from de.wiktionary via kaikki.org) | CC BY-SA 4.0 | Credit Wiktionary (e.g. "Pronunciations from Wiktionary, CC BY-SA 4.0" with a link) in the app's acknowledgements. The table is a derived work: it must stay available under CC BY-SA 4.0. This applies to the data file, not to the app's code. |
| anglicisms-de.aptb (German Wiktionary, words of English origin) | CC BY-SA 4.0 | As wiktionary-frequent-de.aptb. |
| en-cmudict.aptb (CMU Pronouncing Dictionary, github.com/cmusphinx/cmudict) | BSD-2-Clause, © 1993–2015 Carnegie Mellon University | Keep the copyright notice and licence text (`LICENSE-cmudict.txt` in the release dictionaries-1) in the acknowledgements. |
| leo-at.aptb (Leo, SALB, FTW Vienna / University of Edinburgh, Toman & Pucher; github.com/m-toman/SALB `data/leo.rules`) | BSD-style | Keep its copyright notice and licence text in the acknowledgements. |
| lexicon-at.json, this library | Apache-2.0 (this repository, see NOTICE) | Credit apptor for the voice ("Voice: apptor-tiny-tts-at by apptor") in the acknowledgements. |

num2words (LGPL) is used only by apptor's Python tools and is not part of this library. Nothing here uses eSpeak NG
(GPL).

## Limits

- German only (Austrian voice). English needs another voice.
- The web front end's lookups use JS objects, so a word like `constructor` resolves through the prototype there. The
  port uses dictionaries and does not reproduce that quirk; the test texts do not contain such words.
- A sentence longer than the model's 512 tokens is cut into parts; each part reports the whole sentence's range.
- ORT is the full build (static iOS slice 49 MB before linking). A reduced build with only the operators these models
  use would be much smaller, but needs the ORT sources: github.com and download.onnxruntime.ai were not reachable from
  this machine (404 / TLS certificate for the wrong host), so it was not made, and the package uses a local
  `binaryTarget`. Hosting the zipped xcframework and using `url:` + `checksum:` makes it a normal remote package.
- Synthesis audio is not deterministic (`RandomNormalLike` in the model).
- Measurements above were taken on a loaded Mac and the simulator only.

## Using it in Talky Walky

Talky Walky (`talky-walky-ios`, a native SwiftUI app; the Expo plan in `talky-walky/docs/plans/voice.md`) reads intros
of 80–140 words, wants the first sentence in about a second, ducks other audio, and keeps speaking with the screen
locked.

What the app has to do:

1. Add the package and the `Voice` folder (52 MB; or download it once on first launch into Application Support and pass
   `VoiceResources(directory:dictionaries:)`; the library itself never goes to the network).
2. Load once at start or before the first intro: `try await ApptorTTS.load(resources:)`, keep it alive. Use
   `loadVocos = false` if memory is tight (≈ 45 MB less).
3. Own the audio session: `.playback` / `.spokenAudio` with `.duckOthers` (what the v1 speaker's
   `interruptionMode: "duckOthers"` does), handle interruptions with `pause()` / `resume()`, set the `audio` background
   mode so a walking tour keeps talking with the phone in the pocket. `SpokenAudioSession` does the first part.
4. Play with `SpeechPlayer` (or its own engine via `SpeechPlayer(tts:settings:engine:)`), or consume `speak(...)` itself
   and feed its own player. With the default comma split the first audio comes well under 1 s on an M4; check on the
   oldest supported iPhone.
5. Put the licence texts above into the acknowledgements, including the Wiktionary credit.

From Expo (plan in `voice.md`): a local Expo module (`expo-modules-core`, Swift) that holds one `ApptorTTS` and one
`SpeechPlayer`, with functions `load()`, `speak(text, voice, speed)`, `pause`, `resume`, `stop`, `jump(index)`, and an
event for `currentSentence`. The package's platform is iOS 17 (set with `expo-build-properties`, as the plan says).

Missing for Talky Walky:

- English: this voice is German only; English intros need another voice (and the app has to pick by language).
- Numbers from a device: speed, first audio and memory on a real iPhone, in the background, with the screen locked.
- Remote package: hosting for the ORT xcframework (and optionally a reduced ORT build to cut ≈ 20–30 MB).
- Lock-screen controls (`MPNowPlayingInfoCenter`, `MPRemoteCommandCenter`) are the app's job; the player has the calls
  they need.
