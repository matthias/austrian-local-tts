#!/usr/bin/env python3
"""Writes web/models/files.json: {path: bytes} for every file under web/models/ and web/vendor/, paths relative to
web/. The widget reads it to know the download size before the first byte (tts-cache.js). Run after build.sh (which
calls it) and again after building a dictionary into web/models/."""
import json
from pathlib import Path

web = Path(__file__).resolve().parent
out = web / "models" / "files.json"
sizes = {p.relative_to(web).as_posix(): p.stat().st_size
         for d in ("models", "vendor") for p in sorted((web / d).rglob("*")) if p.is_file() and p != out}
out.write_text(json.dumps(sizes, indent=0) + "\n")
print(f"{out.relative_to(web.parent)}: {len(sizes)} files, {sum(sizes.values()) / 1e6:.1f} MB")
