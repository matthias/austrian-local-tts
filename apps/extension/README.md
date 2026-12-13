# Browser extension: read the current page aloud

Reads the page in the active tab with the repo's `<tts-reader>` (apptor-tiny-tts-at, German with an Austrian accent),
on any site. Speech is made inside the browser; no page text and no request leaves it.

- Toolbar button or `Alt+Shift+V`: start, pause, resume.
- A control in the bottom right corner (the widget's own UI): play/pause, female/male voice, speed, settings, `×` to close.
- The sentence being read is highlighted; Tab / Shift+Tab jump to the next / previous paragraph, Esc stops and clears
  the highlight, a click or tap on a paragraph reads from there. These come from `apps/web/src/tts-reader.ts` unchanged.
- With text selected, reading starts at the sentence the selection starts in.

## Build

```bash
./build.sh
```

Needs Node with the repository's packages (`npm install` at the top: esbuild) and the files of `core/fetch.sh` (models,
ONNX Runtime and the dictionaries) under `core/models` and `core/vendor`. Output: `dist/chrome`, `dist/firefox`, `dist/safari`
(about 100 MB each, not in git). `./build.sh chrome` builds one. Nothing under `apps/web/` or `core/` is changed; run the
build again after either changes.

| In `dist/<browser>/` | From | Size |
|---|---|---|
| `content.js` | `apps/web/src/tts-reader.ts` and its imports (`tts-cache.ts`, `core/src/sentences.ts`), with `src/content.js`, `src/player.js` (in place of `player.ts`), `src/shim.js` (esbuild bundle) | 80 kB |
| `background.js`, `host.js`, `ai.js`, `host.html` (`background.html`: Firefox, Safari) | `src/` | 13 kB |
| `web/tts-worker.js` (with `tts-cache.ts` and `core/src/`: `apptor.ts`, `text.ts`, `g2p.ts`), `web/player.js`; `web/data/` (`lexicon-at.json`, `abbreviations-de.json`) | `apps/web/src/` (esbuild bundles) and `core/data/`, unchanged | 60 kB |
| `web/models/apptor/` | speech model, letters-to-phonemes model, Vocos | 48 MB |
| `web/models/wiktionary-frequent-de.dict`, `anglicisms-de.json`, `leo-at.json`, `en-cmudict.dict` | the widget's default dictionaries (`.dict` is `.json` renamed: Mozilla's linter refuses a JSON file of that size) | 7 MB |
| `web/vendor/` | onnxruntime-web: WebGPU build (29 MB WASM) and WASM-only build (15 MB) | 43 MB |

## Install

| Browser | Steps |
|---|---|
| Chrome, Edge, Brave (116+) | `chrome://extensions` → Developer mode → "Load unpacked" → `apps/extension/dist/chrome` |
| Firefox (140+) | `about:debugging#/runtime/this-firefox` → "Load Temporary Add-on…" → `apps/extension/dist/firefox/manifest.json` (gone after a restart; a permanent install needs a signed `.xpi`) |
| Safari | see "Safari" below |

Firefox keeps the button in the extensions menu (puzzle piece) until it is pinned to the toolbar. The shortcut can be
changed under `chrome://extensions/shortcuts` / `about:addons` → gear → "Manage Extension Shortcuts".

## How it works

```
toolbar click / Alt+Shift+V
  └─ background.js ── injects content.js into the active tab (once), then sends "toggle"
content.js  (content script, in the page)           host.js  (the extension's own page)
  <tts-reader> from tts-reader.ts      ◄─ port ─►    web/tts-worker.js: ONNX Runtime Web, models, dictionaries
  page text, highlight, keys, clicks                  web/player.js: Web Audio
```

- **The widget runs in the content script**, because highlight, Tab/Esc and click-to-jump work on the page's DOM.
  `apps/web/src/tts-reader.ts` is bundled as it is; `src/shim.js` stands in for what a content script lacks (esbuild `--inject`):
  `Worker` (a runtime port to `host.js`), `fetch` of extension files (through the background), `localStorage`
  (`storage.local`, so voice and speed are the same on every site), `customElements` / `HTMLElement` (Chrome has no
  element registry in content scripts, and a page may define `<tts-reader>` itself). `src/player.js` takes the place of
  `apps/web/src/player.ts` with the same interface and forwards to the real one in the host.
- **Synthesis and audio run in a page of the extension**, not in the web page: Chrome's offscreen document
  (`host.html`, reasons `AUDIO_PLAYBACK` and `WORKERS`), Firefox's and Safari's background page. Why:
  - a page's CSP (`worker-src`, `script-src` without `wasm-unsafe-eval`, `connect-src`) blocks workers, WASM and the
    model files on many sites (docs.github.com: `default-src 'none'`); the extension's own page has its own CSP;
  - audio in a web page needs a click on that page first; the toolbar button and the shortcut are not one;
  - a service worker (Chrome's background) has neither Web Audio nor a worker with WebGPU;
  - one worker with the models (about 120 MB on disk, several hundred MB in memory) serves all tabs.
- **The samples stay in the host.** The worker's audio is kept there until the tab's player asks for it by key; the
  content script only gets "piece started / ended", which drive the highlight. One tab sounds at a time.
- **The host sends the worker one sentence at a time.** On WASM the worker does not see a `cancel` for a request it
  already holds (it works through its queue without reading new messages), so after a few jumps the next sentence
  waited behind ones nobody would hear (seen in Firefox: 40 s and more). Requests now wait in the host, where a
  cancel removes them; only the sentence being made cannot be interrupted.
- **Models are bundled**, nothing is downloaded at run time. The host drops the worker after 10 minutes without
  speech; Chrome's offscreen document closes 5 minutes after the last tab with the reader is gone.
- Chrome uses WebGPU in the offscreen document's worker (measured: models ready in 5 to 8.5 s on first use, later
  starts under 1 s). Firefox always uses single-threaded WASM (`ep="wasm"` on the reader, set in `content.js`): its
  WebGPU is there on macOS, but ONNX Runtime's shaders do not compile on it ("Failed to create a WebGPU compute
  pipeline … no matching function for call to 'set_output_by_indices'", Developer Edition 162). About 10 s to load,
  synthesis only a little faster than real time.

### What is read

1. Text selected: reading starts at the selection.
2. A selector remembered for the site (see 3), if it still passes the checks.
3. **Local AI model**, where the browser has one on the device: Chrome's built-in model (Gemini Nano, Prompt API
   `LanguageModel`, Chrome 138+). `content.js` lists up to 8 candidate elements (tag, id, classes, role, amount of
   paragraph text, link share, first 120 characters); `ai.js` in the host has the model pick one. The pick is stored
   per host name as a CSS selector (`storage.local`, key `selectors`). The model is only used when it is already
   downloaded (`availability() === "available"`); the extension never starts that multi-GB download. If the model has
   not answered after 4 s, step 4 decides this time and the answer is kept for the next.
4. **Rules** (always the fallback, and the judge of 2 and 3): the `article` / `main` / `[role=main]` with most of the
   visible paragraph text, innermost one if several hold it; else the element whose own paragraphs are longest; else
   `body`. A model's or remembered pick must be visible, outside navigation, hold at least 200 characters and at
   least half the paragraph text of the rules' choice, and be less than half link text; otherwise the rules' choice
   is read and the remembered selector is dropped.

Firefox and Safari: rules only. Firefox's local-model API for extensions (`browser.trial.ml`) downloads its models
from a server at run time, which this extension does not do.

## Permissions

| Permission | Why |
|---|---|
| `activeTab` | Access to the one tab in which the button or shortcut was used, from that moment until it navigates. No host permissions, no access to other tabs, nothing runs on a page before the click. |
| `scripting` | Injects `content.js` and one CSS rule (the highlight) into that tab. |
| `storage` | Voice, speed and the remembered selectors (`storage.local`, on the device). |
| `offscreen` (Chrome only) | The offscreen document that runs the models and plays the audio. |
| CSP `'wasm-unsafe-eval'` (extension pages) | ONNX Runtime Web is WebAssembly. |

No `web_accessible_resources`: pages cannot see or fingerprint the extension's files. No network requests at run time.

## Safari

Status: converts and builds here (Xcode 27.2); **not loaded in Safari, not verified to run**.

```bash
./build.sh safari
```

```bash
xcrun safari-web-extension-converter dist/safari --project-location out-safari --app-name Vorleser --bundle-identifier local.tts-reader.Vorleser --macos-only --no-open --no-prompt --copy-resources
```

```bash
xcodebuild -project ../out-safari/Vorleser/Vorleser.xcodeproj -scheme Vorleser -configuration Debug build
```

Then start the built `Vorleser.app` once and switch the extension on in Safari → Settings → Extensions. What stands in
the way:

- An unsigned build only shows up with Safari → Settings → Developer → "Allow unsigned extensions" (asks for the
  password, resets when Safari quits). Without that it needs a signing identity (Apple developer account). Neither was
  done here.
- Open questions that only a run in Safari answers: whether its non-persistent background page may start audio
  without a gesture in that page (the click handler unlocks the AudioContext, as in Firefox), whether it keeps the page
  alive while audio plays, and whether a module worker with WASM runs there. If the background page cannot play audio,
  Safari needs its own path (audio in the content script after a click on the control).
- iOS/iPadOS Safari: not tried; the 117 MB bundle and memory use make it doubtful.

## Limits

- Pages no extension may touch: `chrome://`, `about:`, the extension stores, the built-in PDF viewer. The button
  shows `×` there.
- Only the top document is read, no iframes.
- While it reads, Tab is the reader's (as in the widget); in form fields Tab works as usual. Esc is also seen by the
  page.
- Voice language is German. English pages are read with German pronunciation.
- Firefox suspends an idle background page; the content script pings it every 20 s while reading. After a pause of
  more than 30 s the background page and the models are gone; "resume" then loads them again (about 10 s). If audio
  cannot start then (no toolbar click since), the control says so: click the toolbar button.
- Firefox: while a second Firefox runs (another profile, or a test browser), the background page's audio stays
  suspended and the control says "Ton blockiert". Seen with two instances on one Mac; one alone plays.
- Chrome: an AI pick needs Gemini Nano to be on the device already (`chrome://on-device-internals`).
- 117 MB per build: the Chrome Web Store accepts that; addons.mozilla.org lints it without errors
  (`web-ext lint`: 0 errors, 10 warnings from `innerHTML` in the widget, dynamic `import()` in the worker and ONNX
  Runtime's loader, and the Android minimum version).
- Not signed, not packed, not submitted to any store.

## Verified

Last run against `web/` at 06f9959 (tempo 0,7–1,6×, `exclude` / `data-tts`, controls shown while active, three-way note line).

| What | Chromium 156 (Playwright, headless, `dist/chrome` unpacked) | Firefox Developer Edition 162 (Selenium, headless, `dist/firefox` as temporary add-on) |
|---|---|---|
| Start | toolbar action through the DevTools protocol (`Extensions.triggerAction`, grants `activeTab` like a click) | real click on the toolbar button in the browser UI |
| Pages | docs.github.com (CSP `default-src 'none'`), an orf.at article, `http://localhost:8765/web/widget-test.html`, de.wikipedia.org | docs.github.com, an orf.at article (after its cookie dialog), the local test page |
| Seen on each page | highlight, reading moves on, Tab, Shift+Tab, click on a paragraph, pause and resume from the toolbar, Esc | the same |
| Audio | offscreen AudioContext `running` without a click on the page, WebGPU for model and Vocos | background page AudioContext `running`, WASM |
| Start at a selection | yes (local test page) | not run |
| AI pick | with a stand-in `LanguageModel` in the host: prompt, pick, rule check (a too-small pick is refused), selector stored and reused | no model: rules |
| `web-ext lint` | | 0 errors |
| Heard by ear | branded Chrome 158, unpacked | Firefox Developer Edition 162 with a window (`web-ext run`), WASM |

Headless Firefox has no WebGPU, so the shader error above only showed with a window; a run with a window after the
change reads on. Not verified: the `Alt+Shift+V` shortcut (same handler as the button),
Gemini Nano itself (the test browser has no model), Edge, Safari at run time, github.com itself (it
answered 404 to this machine; docs.github.com has the stricter CSP). Two headless browsers running at the same time
kept Firefox's audio from starting; alone it starts within 0.1 s (see Limits).

## Credits

Voice: [apptor-tiny-tts-at](https://huggingface.co/apptor/apptor-tiny-tts-at) by [apptor](https://apptor.at)
(Apache-2.0; its Vocos MIT), built on [tiny-voca](https://github.com/n4ze3m/tiny-voca) by n4ze3m. Runtime: ONNX
Runtime Web (Microsoft, MIT). Dictionaries: German Wiktionary via kaikki.org (CC BY-SA 4.0), CMU Pronouncing
Dictionary (Carnegie Mellon University, BSD-2-Clause), SALB "Leo" (Toman & Pucher, FTW Vienna, BSD-style). Every
build carries `NOTICE`, `LICENSE` and the licence texts of the parts; full list in the repository's
[NOTICE](../NOTICE).
