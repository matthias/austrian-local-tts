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
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent / "apps" / "site"


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript", ".js": "text/javascript",
                      ".wasm": "application/wasm", ".onnx": "application/octet-stream"}

    asr = "http://127.0.0.1:8090"   # /v1/... goes there (flash-voice lite), so the page needs no CORS

    def proxy(self):
        if not self.path.startswith("/v1/"): return False
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)) or None
        headers = {k: v for k, v in self.headers.items() if k.lower() in ("content-type", "authorization", "accept")}
        try:
            r = urlopen(Request(self.asr + self.path, data=body, headers=headers, method=self.command), timeout=300)
        except HTTPError as e:
            r = e
        except OSError as e:
            self.send_error(502, f"{self.asr}: {e}")
            return True
        data = r.read()
        self.send_response(r.status)
        self.send_header("Content-Type", r.headers.get("Content-Type", "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
        return True

    def do_GET(self):
        if not self.proxy(): super().do_GET()

    def do_POST(self):
        if not self.proxy(): self.send_error(405)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8765)
    p.add_argument("--asr", default=Handler.asr, help="upstream for /v1/... (OpenAI-compatible, e.g. flash-voice lite)")
    a = p.parse_args()
    Handler.asr = a.asr.rstrip("/")
    print(f"http://localhost:{a.port}/")
    ThreadingHTTPServer(("127.0.0.1", a.port), partial(Handler, directory=str(ROOT))).serve_forever()
