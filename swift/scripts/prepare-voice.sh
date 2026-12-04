#!/bin/sh
# Puts the files ApptorTTS reads into one folder (default swift/Demo/Voice, which the demo app bundles):
# apptor-tiny-tts-at v0.2 (models and front-end tables, from web/models/apptor/, fetched by web/build.sh from
# huggingface.co/apptor/apptor-tiny-tts-at), web/lexicon-at.json and web/abbreviations-de.json, and the dictionaries as word tables
# (scripts/build-tables.mjs, from web/models/wiktionary-de.json and web/models/leo-at.json when they are there).
#
#     swift/scripts/prepare-voice.sh [output folder]
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT=${1:-$ROOT/swift/Demo/Voice}
SRC=$ROOT/web/models/apptor
mkdir -p "$OUT"
for f in apptor-tiny-tts-at.onnx apptor-tiny-tts-at.json apptor-g2p-de.onnx apptor-g2p-de.json apptor-vocos-de.int8.onnx \
         frontend-de.json exceptions-de.json austrian-de.json; do
  [ -f "$SRC/$f" ] || { echo "missing $SRC/$f: run web/build.sh first" >&2; exit 1; }
  cp "$SRC/$f" "$OUT/"
done
cp "$ROOT/web/lexicon-at.json" "$ROOT/web/abbreviations-de.json" "$OUT/"
DICTS=""
for f in wiktionary-de.json anglicisms-de.json leo-at.json en-cmudict.json; do [ -f "$ROOT/web/models/$f" ] && DICTS="$DICTS $ROOT/web/models/$f"; done
if [ -n "$DICTS" ]; then node "$ROOT/swift/scripts/build-tables.mjs" $DICTS --out "$OUT"; else echo "no dictionaries: none built"; fi
du -sh "$OUT"
