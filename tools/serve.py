"""Local static server: serves apps/site/ (apps/site/web links apps/web/dist, the built widget, which links core/) with
the right MIME types for .mjs, .wasm and .onnx and without caching, so edits show at once (with npm run watch running).
The landing page is /, the widget's test pages /web/widget-test.html and /web/embed-test.html. No special headers are
needed (ONNX Runtime runs one WASM thread).

Two paths are passed on, so the pages need no CORS and no key: /v1/... to the speech recognition (flash-voice lite on
:8090), /llm/v1/... to an OpenAI-compatible LLM (the Vercel AI Gateway), with the key from the environment variable
AI_GATEWAY_API_KEY added here; it never reaches the browser.

  npm run build (or npm run watch, in another terminal)
  python3 tools/serve.py [--port 8765]   ->  http://localhost:8765/
"""
import argparse
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent / "apps" / "site"


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript", ".js": "text/javascript",
                      ".wasm": "application/wasm", ".onnx": "application/octet-stream"}

    asr = "http://127.0.0.1:8090"              # /v1/... goes there (flash-voice lite)
    llm = "https://ai-gateway.vercel.sh/v1"   # /llm/v1/... goes there, with the key below
    llm_key = os.environ.get("AI_GATEWAY_API_KEY", "")

    def proxy(self):
        if self.path.startswith("/v1/"):
            upstream, url, key = self.asr, self.asr + self.path, None
        elif self.path.startswith("/llm/v1/"):
            upstream, url, key = self.llm, self.llm + self.path[len("/llm/v1"):], self.llm_key
        else:
            return False
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)) or None
        headers = {k: v for k, v in self.headers.items() if k.lower() in ("content-type", "authorization", "accept")}
        if key: headers["Authorization"] = f"Bearer {key}"
        try:
            r = urlopen(Request(url, data=body, headers=headers, method=self.command), timeout=300)
        except HTTPError as e:
            r = e
        except OSError as e:
            self.send_error(502, f"{upstream}: {e}")
            return True
        self.send_response(r.status)
        self.send_header("Content-Type", r.headers.get("Content-Type", "application/octet-stream"))
        if r.headers.get("Content-Length"): self.send_header("Content-Length", r.headers["Content-Length"])
        self.end_headers()
        # piece by piece: a streamed answer (server-sent events) reaches the page as it comes; without a length the
        # end of the body is the end of the connection (HTTP/1.0)
        while chunk := r.read1(65536):
            self.wfile.write(chunk)
            self.wfile.flush()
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
    p.add_argument("--llm", default=Handler.llm, help="upstream for /llm/v1/... (OpenAI-compatible; key: AI_GATEWAY_API_KEY)")
    a = p.parse_args()
    Handler.asr = a.asr.rstrip("/")
    Handler.llm = a.llm.rstrip("/")
    if not Handler.llm_key: print("AI_GATEWAY_API_KEY is not set: /llm/v1/... goes out without a key")
    print(f"http://localhost:{a.port}/")
    ThreadingHTTPServer(("127.0.0.1", a.port), partial(Handler, directory=str(ROOT))).serve_forever()
