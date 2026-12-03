#!/usr/bin/env bash
# Fills web/models and web/vendor (both gitignored). Needs curl, Node (npm) and python3.
#   vendor/          onnxruntime-web 1.31.1 (WASM and WebGPU builds)
#   models/apptor/   apptor-tiny-tts-at v0.2 from Hugging Face (speech model, letters-to-phonemes model, its Vocos,
#                    front-end tables), pinned to the revision this widget was tested with
#   vendor/apptor/   apptor-tts.js (its front end and synthesis, Apache-2.0) and its LICENSE
#   models/files.json  file sizes for the widget's download bar (manifest.py)
# Optional pronunciation dictionaries: scripts/build_dictionary.py, scripts/build_leo.py (then run manifest.py again).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p models/apptor vendor/apptor
TMP=$(mktemp -d)
(cd "$TMP" && npm init -y >/dev/null && npm install -s onnxruntime-web@1.31.1)
D=$TMP/node_modules/onnxruntime-web/dist
cp $D/ort.wasm.min.mjs $D/ort.webgpu.min.mjs $D/ort-wasm-simd-threaded.{mjs,wasm} $D/ort-wasm-simd-threaded.asyncify.{mjs,wasm} vendor/
cp $TMP/node_modules/onnxruntime-web/LICENSE vendor/onnxruntime-LICENSE
rm -rf "$TMP"
REV=e28eb444250b4d06162e6ba8e5090c4284345913
HF=https://huggingface.co/apptor/apptor-tiny-tts-at/resolve/$REV
for f in apptor-tiny-tts-at.onnx apptor-tiny-tts-at.json apptor-g2p-de.onnx apptor-g2p-de.json apptor-vocos-de.int8.onnx; do
  curl -sfL -o models/apptor/$f $HF/$f
done
for f in frontend-de.json exceptions-de.json austrian-de.json; do curl -sfL -o models/apptor/$f $HF/web/$f; done
curl -sfL -o vendor/apptor/apptor-tts.js $HF/web/apptor-tts.js
curl -sfL -o vendor/apptor/LICENSE $HF/LICENSE
python3 manifest.py
du -sh models vendor
