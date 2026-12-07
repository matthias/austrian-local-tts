"""Local static server: serves apps/site/ (apps/site/web links apps/web/dist, the built widget, which links core/) with
the right MIME types for .mjs, .wasm and .onnx and without caching, so edits show at once (with npm run watch running).
The landing page is /, the widget's test pages /web/widget-test.html and /web/embed-test.html. No special headers are
needed (ONNX Runtime runs one WASM thread).

  npm run build (or npm run watch, in another terminal)
  python3 tools/serve.py [--port 8765]   ->  http://localhost:8765/
"""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "apps" / "site"


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript", ".js": "text/javascript",
                      ".wasm": "application/wasm", ".onnx": "application/octet-stream"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8765)
    a = p.parse_args()
    print(f"http://localhost:{a.port}/")
    ThreadingHTTPServer(("127.0.0.1", a.port), partial(Handler, directory=str(ROOT))).serve_forever()
