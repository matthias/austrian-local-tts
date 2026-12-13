#!/usr/bin/env bash
# Builds the extension from src/, ../web/src/ (with what it imports from core/src/) and core/ (data, models, vendor)
# into dist/chrome, dist/firefox and dist/safari (same files, own manifest). Needs Node with the repository's packages
# (npm install at the top: esbuild) and the models (core/fetch.sh, which also fetches the dictionaries). Nothing under
# ../web/ or core/ is changed.
#   ./build.sh            all three
#   ./build.sh chrome     one of chrome | firefox | safari
set -euo pipefail
cd "$(dirname "$0")"
CORE=../../core
BROWSERS=${*:-chrome firefox safari}

for f in models/apptor/apptor-tiny-tts-at.fast.onnx models/wiktionary-frequent-de.json models/anglicisms-de.json models/leo-at.json models/en-cmudict.json vendor/ort.wasm.min.mjs vendor/apptor/apptor-tts.js; do
  [ -f "$CORE/$f" ] || { echo "missing $CORE/$f (see the comment at the top of this script)" >&2; exit 1; }
done

# Content script: content.js with web/src/tts-reader.ts as it is (and what it imports), this folder's player.js in place
# of web/src/player.ts, and shim.js, whose exports replace the globals of the same name. No Cache API in the content
# script: the widget would copy the models into every site's storage (the files are in the extension, the host page
# reads them). The host page's side: the worker and the player from web/src, each one ES module.
rm -rf .build && mkdir -p .build
node --input-type=module - <<'JS'
import * as esbuild from "esbuild";
const here = new URL(`file://${process.cwd()}/`), path = (p) => new URL(p, here).pathname;
const common = {bundle: true, target: "es2022", charset: "utf8", logLevel: "warning"};
const player = {name: "player", setup(build) {
  build.onResolve({filter: /^\.\/player\.ts$/}, (a) => (a.importer.endsWith("/web/src/tts-reader.ts") ? {path: path("src/player.js")} : undefined));
}};
await esbuild.build({...common, entryPoints: [path("src/content.js")], format: "iife", outfile: ".build/content.js",
  inject: [path("src/shim.js")], define: {"import.meta.url": "TTS_BASE_URL", "globalThis.caches": "undefined"}, plugins: [player]});
await esbuild.build({...common, entryPoints: [path("../web/src/tts-worker.ts"), path("../web/src/player.ts")], format: "esm",
  outdir: ".build/web"});
JS

for browser in $BROWSERS; do
  out=dist/$browser
  rm -rf "$out" && mkdir -p "$out/web/models" "$out/web/vendor" "$out/web/data"
  cp .build/content.js src/background.js src/host.js src/ai.js src/host.html "$out/"
  cp -R src/icons "$out/icons"
  # The host page's side: the worker and the player (.build/web), the apptor model, ONNX Runtime Web, dictionaries.
  cp .build/web/*.js "$out/web/"
  cp "$CORE"/data/*.json "$out/web/data/"
  [ ! -f "$CORE/models/files.json" ] || cp "$CORE/models/files.json" "$out/web/models/"
  cp -R "$CORE/models/apptor" "$out/web/models/apptor"
  rm -f "$out/web/models/apptor/apptor-tiny-tts-at.onnx"   # apptor's own graph, if a local core/models has it: the apps read .fast.onnx
  # .dict, not .json: Mozilla's linter refuses to parse a JSON file of this size (FILE_TOO_LARGE)
  cp "$CORE/models/wiktionary-frequent-de.json" "$out/web/models/wiktionary-frequent-de.dict"
  cp "$CORE/models/anglicisms-de.json" "$CORE/models/leo-at.json" "$out/web/models/"
  cp "$CORE/models/en-cmudict.json" "$out/web/models/en-cmudict.dict"
  cp ../../NOTICE ../../LICENSE "$out/"; [ ! -f "$CORE/models/LICENSE-cmudict.txt" ] || cp "$CORE/models/LICENSE-cmudict.txt" "$out/web/models/"
  cp -R "$CORE/vendor/apptor" "$out/web/vendor/apptor"
  cp "$CORE"/vendor/ort.{wasm,webgpu}.min.mjs "$CORE"/vendor/ort-wasm-simd-threaded.{mjs,wasm} \
     "$CORE"/vendor/ort-wasm-simd-threaded.asyncify.{mjs,wasm} "$out/web/vendor/"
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
