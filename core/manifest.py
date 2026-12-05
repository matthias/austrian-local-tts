#!/usr/bin/env python3
"""Writes core/models/files.json: {path: bytes} for every file under core/models/ and core/vendor/, paths relative to
core/ (the same as relative to apps/web/, which links both). The web widget reads it to know the download size before
the first byte (tts-cache.js). Run after fetch.sh (which calls it) and again after building a dictionary into
core/models/."""
import json
from pathlib import Path

core = Path(__file__).resolve().parent
out = core / "models" / "files.json"
sizes = {p.relative_to(core).as_posix(): p.stat().st_size
         for d in ("models", "vendor") for p in sorted((core / d).rglob("*")) if p.is_file() and p != out}
out.write_text(json.dumps(sizes, indent=0) + "\n")
print(f"{out.relative_to(core.parent)}: {len(sizes)} files, {sum(sizes.values()) / 1e6:.1f} MB")
