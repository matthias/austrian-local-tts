#!/bin/sh
# Puts the files ApptorTTS reads into one folder (default apps/swift/Demo/Voice, which the demo app bundles):
# apptor-tiny-tts-at v0.2 (models and front-end tables, from core/models/apptor/, fetched by core/fetch.sh from
# huggingface.co/apptor/apptor-tiny-tts-at), core/data/lexicon-at.json and core/data/abbreviations-de.json, and the
# dictionaries as word tables (scripts/build-tables.mjs, from core/models/*.json when they are there).
#
#     apps/swift/scripts/prepare-voice.sh [output folder]
set -eu
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
OUT=${1:-$ROOT/apps/swift/Demo/Voice}
SRC=$ROOT/core/models/apptor
mkdir -p "$OUT"
for f in apptor-tiny-tts-at.fast.onnx apptor-tiny-tts-at.json apptor-g2p-de.onnx apptor-g2p-de.json apptor-vocos-de.int8.onnx \
         frontend-de.json exceptions-de.json austrian-de.json; do
  [ -f "$SRC/$f" ] || { echo "missing $SRC/$f: run core/fetch.sh first" >&2; exit 1; }
  cp "$SRC/$f" "$OUT/"
done
cp "$ROOT/core/data/lexicon-at.json" "$ROOT/core/data/abbreviations-de.json" "$OUT/"
DICTS=""
for f in wiktionary-frequent-de.json anglicisms-de.json leo-at.json en-cmudict.json; do [ -f "$ROOT/core/models/$f" ] && DICTS="$DICTS $ROOT/core/models/$f"; done
if [ -n "$DICTS" ]; then node "$ROOT/apps/swift/scripts/build-tables.mjs" $DICTS --out "$OUT"; else echo "no dictionaries: none built"; fi
du -sh "$OUT"
