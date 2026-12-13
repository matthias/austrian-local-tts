# `<tts-reader>` (web)

A custom element that reads the text of the page it sits on, sentence by sentence, in Austrian German: [apptor-tiny-tts-at](https://huggingface.co/apptor/apptor-tiny-tts-at) v0.2 (voices F2 and M2, 24 kHz, an `accent` input from Hochdeutsch to Austrian) with its own letters-to-phonemes model and Vocos post-filter, in ONNX Runtime Web inside a module worker (WebGPU if there is an adapter, else WASM). Nothing leaves the browser. Controls: the "Vorlesen" play/pause button, female/male voice (W / M), a compact speed stepper (− 1,0× +, 0,7–1,6× in steps of 0,1) and a settings button that opens a dialog with the voices (a switch "weiblich" / "männlich"), the tempo ("Langsamer" / "Schneller" around the value, presets "Langsam" 0,8× · "Normal" 1,0× · "Schnell" 1,3×) and short instructions; a small line under the bar ("Text vorlesen lassen" when idle, "Synthetische Stimme" while reading) that doubles as the status line (on the first click: "Stimme wird heruntergeladen … 42 %" over all files being downloaded, "Stimme wird gestartet …", "Erster Satz wird berechnet …"; errors in red) and a thin progress line in the bar. By default only the play button shows; the other controls appear while the widget is active: reading, the pointer over it or the focus inside it (attributes change that). Shadow DOM styles, light/dark from `prefers-color-scheme`, native buttons (Tab, Enter/Space; arrow keys change the speed and choose the voice; in the dialog the tempo value is a spinbutton: arrows, Page Up/Down, Home/End), German labels unless `lang="en"`.

```html
<script type="module" src="/tts/tts-reader.js"></script>
<tts-reader selector="article"></tts-reader>
```

Build it (`npm run build`, see Build below) and copy `apps/web/dist/` to the server with its links resolved (`cp -RL apps/web/dist <target>`: `data/`, `models/` and `vendor/` link to the repository's `core/`; `models/` and `vendor/` come from `./core/fetch.sh`). Before the first click only `tts-reader.js` (with the player, the sentence split and the cache code bundled in) and `data/lexicon-at.json` load; the models download on the first click and stay in the Cache API.

| Attribute | Default | |
|---|---|---|
| `selector` | `article, main, body` | the container whose text is read: any CSS selector list (`:not()`, `:is()`, `:has()` with commas inside are fine); the first part that matches an element wins, and its first element is the container. It picks the container, not the blocks: `selector="article:not(.teaser, .ad)"` reads the first article that is neither. An invalid part is skipped with a console warning |
| `exclude` | none | CSS selector list of elements inside the container that are never read, highlighted, jumped to with Tab or clicked, with all they contain, e.g. `".ad, figure, aside, .share"`. Adds to what is always skipped (nav, aside, forms, hidden elements, …). The page can also mark elements itself: `data-tts="off"` excludes one, `data-tts="on"` inside an excluded part reads it again. To read an article without its notes: `selector="article" exclude=".note"` (not `selector="article :not(.note)"`, which would pick the first non-note element inside the article as the container) |
| `accent` | `1` | 0 Hochdeutsch … 1 Austrian. Values up to 1.6 are accepted but only lower the voice and distort it |
| `melody` | `1` | pitch range 0.2 (flat) … 1.5 |
| `pitch` | `0` | semitones, -6 … 6. Lowering F2 by 2 sounded metallic |
| `vocos` | on | `off` leaves out the Vocos post-filter (the voice sounds buzzy without it) |
| `voice` | `male` | `male` or `female` at the first visit |
| `speed` | `1` | first visit only (afterwards the visitor's own choice, saved in the browser, wins): tempo as shown, 0.7–1.6 (steps of 0.1), at the first visit. The model's speed input is this times `BASE_SPEED` (1.15, exported by tts-reader.js): the model's own 1.0 sounds slow, so "1,0×" is 1.15 for the model and the range is 0.8–1.84 (both apptor voices render cleanly up to 2.0). A saved speed keeps its shown value |
| `base` | the folder of `tts-reader.js` | URL of the folder that holds `models/` and `vendor/` (e.g. a WordPress uploads folder); `data/` (lexicon, abbreviations) is always read next to `tts-reader.js` and `tts-worker.js` |
| `ep` | `auto` | `webgpu`, `wasm` or `auto` (WebGPU if there is an adapter) |
| `highlight` | on | `off`: do not mark the sentence being read (CSS Custom Highlight API, the page's DOM is not changed) |
| `lang` | the page's `lang` | `en` for English labels |
| `keys` | on | `off`: no Tab / Shift+Tab / Esc while reading |
| `click` | on | `off`: clicking the text does not jump there (and no hover outline) |
| `icon` | on | `off`: no play/pause symbol on the play button |
| `label` | on | `off`: no "Vorlesen" / "Pause" text (a round symbol button; one of `icon` and `label` always stays) |
| `note` | `always` | the hint and status line under the button: `always` (also `on`), `active` (only while the widget is active: reading, hover, focus; its space stays reserved, so the page does not move) or `off`. Idle it says "Text vorlesen lassen" ("Listen to this text"), while reading "Synthetische Stimme". Download progress ("Stimme wird geladen: 37 von 107 MB"), "Stimme wird gestartet …" and errors show in every mode, `off` included |
| `controls` | none | controls shown from the start, space-separated: `voice speed settings` |
| `preload` | `off` | `off`: nothing before the first click. `always`: download the voice into the cache once the page is loaded and idle (low priority, no bar, no worker or model start). `auto`: like `always` when the connection looks fine (see below). Never with Save-Data on |
| `active-controls` | the ones not in `controls` | controls shown only while the widget is active: reading (loading, playing, paused), the pointer over it (mouse or pen; touch has no hover) or the keyboard focus inside it; `""` for none. They appear to the right of the play button, so the page below does not move. By default only the play button shows until the widget is active; `controls="voice speed settings"` shows all from the start |

Voice and speed changes are remembered (localStorage) and apply at once: reading restarts at the sentence that sounds. Text comes from `h1`–`h6`, `p`, `li`, `blockquote`, `dt`, `dd` under the root, without `nav`, `aside`, forms, scripts, tables, code, footnote marks (`sup`), hidden or `aria-hidden` elements and the page's own `body > header` / `body > footer`; sentences are split with `sentences()` of `core/sentences.js`, so "3. März" or "z. B." stay inside one sentence. Separators between parts of a line (`·`, `•`, `|`, as in "Von der Redaktion · 3. März 2024") are read as a pause, not as "mal"; a dot between two numbers stays. At most 30 s of audio are made ahead of playback.

Navigation while it reads (loading, playing or paused): Tab jumps to the start of the next paragraph (block: `p`, `li`, `h1`–`h6`, …), Shift+Tab to the previous one, Esc stops and clears the highlight. When idle, Tab moves the focus as usual, and in a text field or the settings dialog it always does. The paragraph a key jumped to flashes once and keeps an outline until the pointer moves. A jump (key, click, voice or speed change) keeps the button on "Pause" and moves the sentence highlight at once, so nothing blinks; "Stimme wird geladen…" shows only while the models load. A click or tap on a paragraph reads it from its first sentence, only while reading; when idle, clicks on the text do nothing. Clicks on links, buttons, form fields and a drag that selects text are left alone. While reading, the paragraph under the pointer (or holding the focus) gets an outline and a pointer cursor (`data-tts-reader-block` / `-current` / `-flash` on the blocks, `data-tts-reader-active` / `-keys` on `<html>`); `highlight="off"` switches that off too. Controls that come and go with reading slide open and closed, the settings dialog fades and scales in and out. Reduced motion: no animations or transitions, no smooth scrolling; forced colours: system colours for the highlight and the outline. The play button's accessible description says which keys work.

Scripting, after `customElements.whenDefined("tts-reader")`:

| | |
|---|---|
| `reader.toggle()` | play / pause / resume, as the play button. The first call needs a user gesture (browsers unlock audio only then) |
| `reader.read(index)` | read from sentence `index` (0: the start) |
| `reader.pause()`, `reader.stop()` | pause; stop and clear the highlight |
| `reader.state` | `idle`, `loading`, `playing` or `paused` |
| `reader.preload()` | download the voice into the cache now; resolves when everything is cached (nothing is started) |
| `reader.cached` | `{state: "none" \| "partial" \| "all", bytes, total}`, or `null` until known; `await reader.checkCache()` asks now (reads the size list and the Cache API, downloads nothing) |
| `tts-progress` event | `detail: {loaded, total, done}` in bytes, while the voice downloads (preload or first click), for a host page's own bar |
| `tts-preload` event | `detail: {preload, reason}`: what the preload check decided |
| `preloadDecision(mode)`, `clearCache()` | exported by `tts-reader.js` (from `tts-cache.ts`): the preload check on its own (for the extension or a WordPress setting) and removing the cached files |

**Download.** On the first click a bar under the controls counts up over all files of the load together ("Stimme wird geladen: 12 von 107 MB"; `role="progressbar"` with `aria-valuenow`; screen readers hear one message at the start and one at the end). The files are ONNX Runtime's WASM binary, the model, its letters-to-phonemes model, Vocos and the `dictionary` files: the widget downloads them on the page into the Cache API (three at a time) and then starts the worker, which reads them from there. The total is known before the first byte from `models/files.json`, a list of file sizes that `core/manifest.py` writes (`core/fetch.sh` runs it; run it again after building a dictionary); a file it does not list is asked for with a HEAD request. Chosen over HEAD requests for everything because it is one 1 KB request and its sizes are the uncompressed bytes the bar counts (a server that compresses would report smaller `Content-Length`s). From the cache the start shows no bar. An interrupted download says so ("Download unterbrochen bei 81 von 107 MB …"); the files finished by then stay cached and the next click goes on from there. Stopping during the download stops it too. Without the Cache API (some private modes) the worker downloads as before and the line shows a percentage.

**`preload="auto"`** (`preloadDecision` in `tts-cache.ts`): with the Network Information API (Chromium; `type` only on Android) no preload on `cellular`, below `4g` or below 5 Mbit/s; without it (Safari, Firefox) preload on desktop-class devices (fine pointer) and not on phones and tablets (coarse pointer). Never with Save-Data (`navigator.connection.saveData` or `prefers-reduced-data`), for `always` as well. If the connection turns cellular or slow while a quiet preload runs, it stops; what is cached stays.

## Build

```bash
npm install                     # esbuild, TypeScript (at the top of the repository)
./core/fetch.sh                 # ONNX Runtime Web + apptor-tiny-tts-at + dictionaries -> core/vendor, core/models (gitignored)
npm run build                   # src/ -> dist/; npm run watch rebuilds on every change; npm run check type-checks
python3 tools/serve.py          # http://localhost:8765/ (landing page), /web/widget-test.html, /web/embed-test.html
```

`build.ts` (esbuild) bundles each entry with what it imports from `src/` and `core/src/`; `apptor-tts.js` and ONNX Runtime Web are not bundled, the worker imports them by URL from `vendor/` at run time.

| Source (`src/`) | Built (`dist/`) | |
|---|---|---|
| `tts-reader.ts` | `tts-reader.js` | the element: controls, text collection, highlight, keys, download bar, playback loop (ES module) |
| `tts-reader-embed.ts` | `tts-reader-embed.js` | one-tag embed: loads `tts-reader.js` and inserts the element (classic script) |
| `tts-worker.ts` | `tts-worker.js` | module worker: ONNX Runtime Web, loads the voice through the cache, reads sentence by sentence |
| `tts-cache.ts` | in both | file list, sizes (`models/files.json`), Cache API, `preloadDecision`, `clearCache` |
| `player.ts` | in `tts-reader.js` | Web Audio queue |
| `messages.ts`, `env.d.ts` | – | types: the messages between element and worker; browser APIs TypeScript's DOM library lacks |
| `core/src/` | in both | `apptor.ts` (runs apptor's `apptor-tts.js` one sentence at a time, with dictionaries), `text.ts` (numbers, dates, ordinals, Roman numerals), `g2p.ts` (abbreviations, compounds, Austrian readings), `sentences.ts` (sentence split); see [core/README.md](../../core/README.md) |

| In `dist/` | |
|---|---|
| `data/` → `core/data/` | `lexicon-at.json` (pronunciations the letters-to-phonemes model gets wrong: Melange, …), `abbreviations-de.json` |
| `models/`, `vendor/` → `core/` | the voice, dictionaries and ONNX Runtime Web from `core/fetch.sh` (gitignored); `core/manifest.py` writes `models/files.json` |
| `widget-test.html` → `../widget-test.html` | test page with a sidebar: look, controls, preload, cache, embed code (`?dict` with dictionaries) |
| `embed-test.html` → `../embed-test.html` | the one-tag embed |


## Voice chat: `voice-chat.js`

`<voice-chat>` is a spoken conversation with interruptions, built on `core/src/voice-chat/` (design and what it takes
from flash-voice: [core/voice-chat.md](../../core/voice-chat.md)). Voice activity (Silero VAD,
`models/silero_vad.onnx`), end of turn and barge-in with flash-turn as the decider (`models/flash-turn/`, 73 MB; both
through the voice's cache; the ear with both models runs in `ear-worker.js`, speech recognition is asked of the page; `decider="off"` leaves it out: then 1.1 s of silence ends a turn), and the voice (its own
`tts-worker.js`) run in the browser; the page brings the LLM and the speech recognition:

```html
<script type="module" src="/tts/voice-chat.js"></script>
<voice-chat llm="http://localhost:11434/v1" model="..." llm-extra='{"reasoning_effort":"none"}'
  asr="http://localhost:8090/v1"></voice-chat>
```

`llm` / `model`: any OpenAI-compatible `/chat/completions` stream; `asr`: any OpenAI-compatible `/audio/transcriptions`
(flash-voice lite, whisper.cpp). A host with its own backends sets the properties `dialogue` (`reply(history, {signal})`
→ text deltas) and `recognizer` (`transcribe(audio16k)` → `{text}`) before `start()`. Without `asr` or `recognizer` only
typing works. Further attributes: `decider`, `system`, `voice` (`male` | `female`), `accent`, `speed`, `barge` (`off`), `vad`
(`silero` | `energy`), `base`, `ep`. Events `voice-chat-state`, `-user`, `-partial`, `-delta`, `-piece`, `-answer`,
`-duck`, `-error`. `voice-chat-test.html` runs a conversation with the demo dialogue or an LLM, and a test speaker
(TTS into the chat's input, with a recognizer that knows the line) that asks, says "Mhm." while the answer plays and
interrupts it. Its defaults go through `tools/serve.py`, so the page needs no CORS and no key: the LLM is
`/llm/v1` (the Vercel AI Gateway, `google/gemini-3.5-flash-lite`; the server adds the key from `AI_GATEWAY_API_KEY`, so
start it from a shell that has it), speech recognition `/v1` (flash-voice lite on :8090, or another server with
`serve.py --asr`, e.g. Cohere Transcribe 2.0 Nano in `python -m mlx_audio.server` on :8000: 0.19 s per turn here;
on this Mac `~/.local/share/austrian-local-tts/asr/start.sh` starts it with the model loaded). The
page takes the speech recognition's model from its `/v1/models` (`whisper-1` if listed, else the first).

A word the voice says wrongly can be corrected in the conversation (design: core/voice-chat.md, "Corrections"): she
says "Nein, das heißt Melange.", the voice says the word back ("So: Melange?") and keeps it after her "Ja"; or she taps
the word in an answer and says it alone, or types how it sounds. "Meine Aussprachen" under the conversation lists her
words (hear, change, forget); they stay in this browser's localStorage (`voice-chat-learned-words`) and go to no
server. Saying a word needs the phones service on the same machine, given by the attribute `phones`:

```bash
tools/measure/venv/bin/python tools/phones/serve.py
```

It answers on http://localhost:8782, reads facebook/wav2vec2-lv-60-espeak-cv-ft (1.26 GB) from the local Hugging Face
cache at the first correction and drops it after five minutes without one. Without `phones`, typing still works;
`learn="off"` switches corrections and the list off. Event `voice-chat-learned` (`{words}`) when the list changes. The
test page has a field for the service and "Korrektur abspielen", which runs a correction with the test speaker.

## One-tag embed: `tts-reader-embed.js`

For pages that cannot add a module or an element (CMS templates, the browser extension, a later WordPress plugin):

```html
<script src="/tts/tts-reader-embed.js" data-selector="article" data-voice="male" defer></script>
```

Once the page is parsed it loads `tts-reader.js` from the same folder and inserts `<tts-reader>` before the first element the selector matches (first of a comma list that exists; `article, main, body` if none is given; at the top of `<body>` if `body` matched). Every `data-*` attribute becomes a widget attribute (`data-selector` → `selector`, `data-keys` → `keys`, `data-preload` → `preload`, `data-exclude` → `exclude`, `data-accent`, `data-melody`, `data-pitch`, `data-speed`, `data-voice`, …). `voice` and `speed` (as attribute or `data-*`) only set the start for a first visit; once a visitor picks a voice or tempo, that choice is saved in their browser and wins. The test page's embed code includes accent, melody, pitch, voice and speed whenever they differ from the voice's defaults. It runs once per page; `window.ttsReaderEmbed` is a promise of the element. Test page: `embed-test.html`.

Test page: `widget-test.html` (its sidebar switches the look, control and `preload` attributes, shows what the preload check decides and why, the cache state with a "Cache leeren" button, and the code to embed the widget as set up; `python3 tools/serve.py`, http://localhost:8765/web/widget-test.html). Measured there (Chrome, M4, apptor with its Vocos on WebGPU): whole article (15 sentences, 69 s of speech) at 9.3x real time, first audio 1.4–1.7 s after the first click with an empty cache from localhost (download, sessions, first sentence), about 0.2 s once loaded. Download on the first click: 79.4 MB raw / 50.1 MB gzip (WebGPU), 65.5 / 46.7 MB (WASM), widget code 60 kB.

- Served from another origin (a CDN), the worker starts from a same-origin `blob:` module that imports `tts-worker.js`; the files then need CORS headers. Not tested; the test ran same-origin.
- No COOP/COEP headers are needed (ONNX Runtime runs one WASM thread).
- Twice, loading failed with "Failed to fetch" on an empty cache (cause not found; the server logged nothing); the worker now retries a failed request once, after which several cold loads went through, and a second click recovers in any case.

## Pronunciation dictionaries

apptor's letters-to-phonemes model imitates eSpeak NG, mistakes included (Melange, Legende, Musiker, Milchschaum),
and reads English words as German. Word lists go in front of it. `core/fetch.sh` downloads them from the release
[dictionaries-1](https://github.com/matthias/austrian-local-tts/releases/tag/dictionaries-1). Without a `dictionary` attribute
the widget loads `wiktionary-frequent-de`, `anglicisms-de`, `leo-at` and `en-cmudict` (7.0 MB, 1.8 MB gzipped);
`dictionary="none"` loads none; a list replaces the default, here all of Wiktionary in place of its frequent words:

```html
<tts-reader dictionary="models/wiktionary-de.json models/anglicisms-de.json models/leo-at.json models/en-cmudict.json"></tts-reader>
```

| File | Built by | Words | Size (raw / gzip) | Default | Source, licence |
|---|---|---|---|---|---|
| `models/wiktionary-frequent-de.json` | `core/dictionaries/build_frequent.py` | the 50,000 entries of `wiktionary-de` for the most frequent words by [wordfreq](https://github.com/rspeer/wordfreq) (97% of the frequency of all its entries), plus its 106k known words | 3.2 MB / 0.96 MB | yes | German Wiktionary via kaikki.org, CC BY-SA 4.0 |
| `models/anglicisms-de.json` | `core/dictionaries/build_anglicisms.py` | 4,964 words of English origin with their forms (Server, App, Widget, Cookie, Podcast) | 0.19 MB / 0.05 MB | yes | German Wiktionary via kaikki.org, CC BY-SA 4.0 |
| `models/leo-at.json` | `core/dictionaries/build_leo.py` | 12,433 of 2+ syllables (Leo stresses every one-syllable word), Austrian standard | 0.47 MB | yes | "Leo" of [SALB](https://github.com/m-toman/SALB) (Toman & Pucher, FTW Vienna), BSD-style |
| `models/en-cmudict.json` | `core/dictionaries/build_english.py` | 98,184 English words that German Wiktionary does not list (WordPress, Dropbox, Firefox), in German phones; `"_fallback"` | 3.2 MB / 0.73 MB | yes | [CMUdict](https://github.com/cmusphinx/cmudict), BSD-2-Clause |
| `models/wiktionary-de.json` | `core/dictionaries/build_dictionary.py` | 528,064 that differ from eSpeak NG, plus 106k short known words for compound splitting | 27.7 MB / about 5.5 MB | no | German Wiktionary via kaikki.org, CC BY-SA 4.0 |

Order: `lexicon` attribute and `data/lexicon-at.json`, apptor's Austrian readings, Leo (accent 0.5 or more), Wiktionary
and the anglicisms, apptor's exceptions, the English fallback (any case: "WordPress" finds `wordpress`), the model.
Compounds no list has (Kaffeehauskultur) are split into the longest known German parts, main stress on the first;
English fallback words are never split. `build_dictionary.py` needs a checkout of
[tiny-voca-de](https://github.com/marselnenaj/tiny-voca-de) for its eSpeak NG comparison, `build_anglicisms.py` and
`build_english.py` the kaikki.org extract (see the docstrings). A site that serves the Wiktionary files shares them
under CC BY-SA 4.0 and credits Wiktionary; the widget's settings dialog names the voice and the dictionaries. Test
page: `widget-test.html?dict` (all of Wiktionary in place of its frequent words).
