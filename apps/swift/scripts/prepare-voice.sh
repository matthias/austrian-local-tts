#!/bin/sh
# Puts the files ApptorTTS reads into one folder (default apps/swift/Demo/Voice, which the demo app bundles):
# apptor-tiny-tts-at v0.2 (models and front-end tables, from core/models/apptor/, fetched by core/fetch.sh from
# huggingface.co/apptor/apptor-tiny-tts-at), core/data/lexicon-at.json and core/data/abbreviations-de.json, and the
# dictionaries as word tables (scripts/build-tables.mjs, from core/models/*.json when they are there).
#
# For the voice chat also core/models/silero_vad.onnx (voice activity, 2.3 MB) and, with --flash-turn, the decider
# core/models/flash-turn/ (73 MB; without it a turn ends after 1.1 s of silence).
#
#     apps/swift/scripts/prepare-voice.sh [--flash-turn] [output folder]
set -eu
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
TURN=""
if [ "${1:-}" = "--flash-turn" ]; then TURN=1; shift; fi
OUT=${1:-$ROOT/apps/swift/Demo/Voice}
SRC=$ROOT/core/models/apptor
mkdir -p "$OUT"
for f in apptor-tiny-tts-at.fast.onnx apptor-tiny-tts-at.json apptor-g2p-de.onnx apptor-g2p-de.json apptor-vocos-de.int8.onnx \
         frontend-de.json exceptions-de.json austrian-de.json; do
  [ -f "$SRC/$f" ] || { echo "missing $SRC/$f: run core/fetch.sh first" >&2; exit 1; }
  cp "$SRC/$f" "$OUT/"
done
cp "$ROOT/core/data/lexicon-at.json" "$ROOT/core/data/abbreviations-de.json" "$OUT/"
if [ -f "$ROOT/core/models/silero_vad.onnx" ]; then cp "$ROOT/core/models/silero_vad.onnx" "$ROOT/core/models/LICENSE-silero-vad.txt" "$OUT/"; else echo "no silero_vad.onnx: the voice chat finds voices by level"; fi
rm -rf "$OUT/flash-turn"
if [ -n "$TURN" ]; then
  [ -f "$ROOT/core/models/flash-turn/flash-turn.onnx" ] || { echo "missing core/models/flash-turn: run core/fetch.sh first" >&2; exit 1; }
  mkdir -p "$OUT/flash-turn"
  cp "$ROOT/core/models/flash-turn/flash-turn.onnx" "$ROOT/core/models/flash-turn/tokenizer.json" "$ROOT/core/models/flash-turn/LICENSE" "$OUT/flash-turn/"
fi
DICTS=""
for f in wiktionary-frequent-de.json anglicisms-de.json leo-at.json en-cmudict.json; do [ -f "$ROOT/core/models/$f" ] && DICTS="$DICTS $ROOT/core/models/$f"; done
if [ -n "$DICTS" ]; then node "$ROOT/apps/swift/scripts/build-tables.mjs" $DICTS --out "$OUT"; else echo "no dictionaries: none built"; fi
du -sh "$OUT"
