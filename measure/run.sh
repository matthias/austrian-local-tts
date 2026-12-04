#!/bin/sh
# The whole pipeline, one step after the other (Whisper and the recogniser both use the GPU: never at the same time).
#   FLASH_VOICE=/path/to/flash-voice ./run.sh      everything in incoming/ that is not done yet, then the report
# FLASH_VOICE: the flash-voice checkout whose front end is measured.
set -e
cd "$(dirname "$0")"
PY=venv/bin/python
$PY transcribe.py 2>&1 | grep -v "Error submitting packet\|Warning" || true
$PY recognise.py 2>&1 | grep -v -i "warn\|Loading weights" || true
$PY frontend.py > /dev/null
$PY compare.py
