#!/usr/bin/env bash
# Builds the extension from src/ and ../web/ (with what it links from core/: core/js, data, models, vendor) into
# dist/chrome, dist/firefox and dist/safari (same files, own manifest). Needs Node (npx fetches esbuild) and the models
# (core/fetch.sh, which also fetches the dictionaries). Nothing under ../web/ or core/ is changed.
#   ./build.sh            all three
#   ./build.sh chrome     one of chrome | firefox | safari
set -euo pipefail
cd "$(dirname "$0")"
WEB=../web
ESBUILD="npx --yes esbuild@0.25.12"
BROWSERS=${*:-chrome firefox safari}

for f in models/apptor/apptor-tiny-tts-at.onnx models/wiktionary-de.json models/leo-at.json models/en-cmudict.json vendor/ort.wasm.min.mjs vendor/apptor/apptor-tts.js; do
  [ -f "$WEB/$f" ] || { echo "missing $WEB/$f (see the comment at the top of this script)" >&2; exit 1; }
done

# Content script: tts-reader.js and core/sentences.js as they are, next to this folder's player.js (in place of web/player.js)
# and shim.js, whose exports replace the globals of the same name. No Cache API in the content script: the widget
# would copy the models into every site's storage (the files are in the extension, the host page reads them).
rm -rf .build && mkdir -p .build
cp "$WEB"/*.js .build/                      # tts-reader.js and whatever it imports
cp -RL "$WEB/core" .build/core
cp src/content.js src/player.js src/shim.js .build/
$ESBUILD .build/content.js --bundle --format=iife --target=es2022 --log-level=warning \
  --inject:.build/shim.js --define:import.meta.url=TTS_BASE_URL --define:globalThis.caches=undefined --outfile=.build/out/content.js

for browser in $BROWSERS; do
  out=dist/$browser
  rm -rf "$out" && mkdir -p "$out/web/models" "$out/web/vendor" "$out/web/data"
  cp .build/out/content.js src/background.js src/host.js src/ai.js src/host.html "$out/"
  cp -R src/icons "$out/icons"
  # The host page's side: the worker with what it imports, the player, the apptor model, ONNX Runtime Web, dictionaries.
  for f in "$WEB"/*.js; do case $(basename "$f") in tts-reader.js|tts-reader-embed.js) ;; *) cp "$f" "$out/web/" ;; esac; done
  cp -RL "$WEB/core" "$out/web/core" && rm "$out/web/core/sentences.js"
  cp "$WEB"/data/*.json "$out/web/data/"
  [ ! -f "$WEB/models/files.json" ] || cp "$WEB/models/files.json" "$out/web/models/"
  cp -R "$WEB/models/apptor" "$out/web/models/apptor"
  # .dict, not .json: Mozilla's linter refuses to parse a JSON file of this size (FILE_TOO_LARGE)
  cp "$WEB/models/wiktionary-de.json" "$out/web/models/wiktionary-de.dict"
  cp "$WEB/models/leo-at.json" "$out/web/models/"
  cp "$WEB/models/en-cmudict.json" "$out/web/models/en-cmudict.dict"
  cp ../../NOTICE ../../LICENSE "$out/"; [ ! -f "$WEB/models/LICENSE-cmudict.txt" ] || cp "$WEB/models/LICENSE-cmudict.txt" "$out/web/models/"
  cp -R "$WEB/vendor/apptor" "$out/web/vendor/apptor"
  cp "$WEB"/vendor/ort.{wasm,webgpu}.min.mjs "$WEB"/vendor/ort-wasm-simd-threaded.{mjs,wasm} \
     "$WEB"/vendor/ort-wasm-simd-threaded.asyncify.{mjs,wasm} "$out/web/vendor/"
  [ "$browser" = chrome ] || cp src/background.html "$out/"
  node - "$browser" src/manifest.json "$out/manifest.json" <<'JS'
const fs = require("fs"), [browser, from, to] = process.argv.slice(2);
const m = JSON.parse(fs.readFileSync(from, "utf8"));
if (browser === "chrome") {
  m.background = {service_worker: "background.js"};
  m.permissions.push("offscreen");                 // the host page is an offscreen document
  m.minimum_chrome_version = "116";                // runtime.getContexts
} else {
  m.background = {page: "background.html"};        // host.js runs in the background page
  if (browser === "firefox") m.browser_specific_settings = {gecko: {id: "tts-reader@tts-reader.local", strict_min_version: "140.0",
    data_collection_permissions: {required: ["none"]}}};
}
fs.writeFileSync(to, JSON.stringify(m, null, 2) + "\n");
JS
  echo "$out: $(du -sh "$out" | cut -f1)"
done
