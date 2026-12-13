#!/usr/bin/env bash
# Fills core/models and core/vendor (both gitignored; apps/web links them, the extension and Swift copy from them).
# Needs curl, Node (npm) and python3.
#   vendor/          onnxruntime-web 1.31.1 (WASM and WebGPU builds)
#   models/apptor/   apptor-tiny-tts-at v0.2 from Hugging Face (letters-to-phonemes model, its Vocos, front-end tables,
#                    the speech model's .json), pinned to the revision this repo was tested with; the speech model
#                    itself from this repo's release "apptor-fast-1": apptor's weights, unchanged, in the graph
#                    tiny-voca-de's exporter makes (tools/own-voice/export_fast.py; same inputs, outputs and speech)
#   vendor/apptor/   apptor-tts.js (its front end and synthesis, Apache-2.0) and its LICENSE
#   models/silero_vad.onnx  Silero VAD v5.1.2 (MIT, snakers4/silero-vad): voice activity for the voice chat
#                    (core/src/voice-chat/vad.ts), with its LICENSE as models/LICENSE-silero-vad.txt
#   models/flash-turn/  flash-turn (Apache-2.0, apptor/flash-turn on Hugging Face, 73 MB): the voice chat's decider
#                    (core/src/voice-chat/flash-turn.ts), pinned to the revision this repo was tested with
#   models/*.json    pronunciation dictionaries from this repo's release "dictionaries-1" (built by core/dictionaries/; licences
#                    in the release notes and NOTICE): wiktionary-frequent-de, anglicisms-de, en-cmudict, leo-at (loaded
#                    by default, 7.1 MB), wiktionary-de (27.7 MB, only with the dictionary attribute)
#   models/files.json  file sizes for the widget's download bar (manifest.py)
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p models/apptor vendor/apptor
TMP=$(mktemp -d)
(cd "$TMP" && npm init -y >/dev/null && npm install -s onnxruntime-web@1.31.1)
D=$TMP/node_modules/onnxruntime-web/dist
cp $D/ort.wasm.min.mjs $D/ort.webgpu.min.mjs $D/ort-wasm-simd-threaded.{mjs,wasm} $D/ort-wasm-simd-threaded.asyncify.{mjs,wasm} vendor/
rm -rf "$TMP"
REV=e28eb444250b4d06162e6ba8e5090c4284345913
HF=https://huggingface.co/apptor/apptor-tiny-tts-at/resolve/$REV
for f in apptor-tiny-tts-at.json apptor-g2p-de.onnx apptor-g2p-de.json apptor-vocos-de.int8.onnx; do
  curl -sfL -o models/apptor/$f $HF/$f
done
for f in frontend-de.json exceptions-de.json austrian-de.json; do curl -sfL -o models/apptor/$f $HF/web/$f; done
curl -sfL -o vendor/apptor/apptor-tts.js $HF/web/apptor-tts.js
curl -sfL -o vendor/apptor/LICENSE $HF/LICENSE
# the speech model: apptor's weights in tiny-voca-de's graph (tools/own-voice/export_fast.py), about twice as fast
curl -sfL -o models/apptor/apptor-tiny-tts-at.fast.onnx https://github.com/matthias/austrian-local-tts/releases/download/apptor-fast-1/apptor-tiny-tts-at.fast.onnx
DICT=https://github.com/matthias/austrian-local-tts/releases/download/dictionaries-1
for f in anglicisms-de.json en-cmudict.json leo-at.json wiktionary-de.json wiktionary-frequent-de.json; do curl -sfL -o models/$f $DICT/$f; done
curl -sfL -o models/LICENSE-cmudict.txt $DICT/LICENSE-cmudict.txt
SILERO=https://raw.githubusercontent.com/snakers4/silero-vad/v5.1.2
curl -sfL -o models/silero_vad.onnx $SILERO/src/silero_vad/data/silero_vad.onnx
curl -sfL -o models/LICENSE-silero-vad.txt $SILERO/LICENSE
mkdir -p models/flash-turn
TURN=https://huggingface.co/apptor/flash-turn/resolve/89370d96c292426427e3b1ea7dba5a0817a66123
for f in flash-turn.onnx flash-turn.json tokenizer.json LICENSE; do curl -sfL -o models/flash-turn/$f $TURN/$f; done
python3 manifest.py
du -sh models vendor
