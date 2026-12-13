"""Phones out of audio, on this Mac: the voice chat's corrections ask it how the person said one word
(core/src/voice-chat/corrections.ts, httpPhones).

It does not write down what it hears: what a phone recogniser hears in one word is right in one case of four. It starts
from the reading the voice has and takes over from what was heard only the changes the audio clearly supports; the page
then says the proposals back and the person confirms by ear.

    POST /phones  {"audio": a WAV (16-bit) in base64, "before": [phones], "after": [phones], "start": [phones], "word": "..."}
              ->  {"proposals": [[phones], ...], "heard": [phones], "seconds": ..., "ms": ...}
    GET  /health  ->  {"model": ..., "loaded": true | false, "device": ...}

before / after: the phones of what was said around the word ("Nein, das heißt" ... ""): they locate the word in the
audio, so nothing has to be cut by hand. start: the word as the voice reads it now. Phones: apptor's
(core/models/apptor/frontend-de.json), no stress: the page puts it where the voice had it.

The recogniser is facebook/wav2vec2-lv-60-espeak-cv-ft (Apache-2.0, 1.26 GB), read from the local Hugging Face cache;
nothing is downloaded unless --download is given. It is loaded at the first request (about 3 s) and dropped after
--idle seconds without one. Needs torch, transformers and numpy (tools/measure's venv has them):

    tools/measure/venv/bin/python tools/phones/serve.py [--port 8782] [--device mps|cpu] [--idle 300] [--keep DIR]

--keep DIR: every request's audio and answer are written there (corrections to test the next version with). Off by
default: without it nothing she says is stored.
"""
import argparse
import base64
import io
import json
import threading
import time
import unicodedata
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parent.parent.parent
MODEL = "facebook/wav2vec2-lv-60-espeak-cv-ft"
BLANK, WILD = 0, -1
THETAS = (2.0, 4.0)        # nats a change must gain to be taken over: the bolder proposal first, then the careful one
SAME = {"r": "ɾ", "ɜ": "ɐ", "ɑ": "a"}   # two ways to write one sound


class Phones:
    """The recogniser and the phone tables. Loaded when first asked, dropped when idle."""

    def __init__(self, device, idle, download):
        F = json.loads((REPO / "core/models/apptor/frontend-de.json").read_text())
        self.phones, self.fallback = set(F["phones"]), F["fallback"]
        self.device, self.idle, self.download = device, idle, download
        self.model, self.vocab, self.label, self.to_label = None, None, None, None
        self.lock, self.last = threading.Lock(), 0.0

    def load(self):
        import torch
        from transformers import Wav2Vec2ForCTC
        from transformers.utils import cached_file
        t0 = time.time()
        local = not self.download
        self.vocab = json.loads(Path(cached_file(MODEL, "vocab.json", local_files_only=local)).read_text())
        self.label = {i: s for s, i in self.vocab.items()}
        self.to_label = {p: self.vocab[{"ʊɐ": "ʊə"}.get(p, p)] for p in self.phones}
        if self.device == "auto": self.device = "mps" if torch.backends.mps.is_available() else "cpu"
        torch.set_num_threads(4)
        self.model = Wav2Vec2ForCTC.from_pretrained(MODEL, local_files_only=local).eval().to(self.device)
        print(f"recogniser loaded in {time.time() - t0:.1f} s ({self.device})", flush=True)

    def unload_when_idle(self):
        while True:
            time.sleep(15)
            with self.lock:
                if self.model is not None and time.time() - self.last > self.idle:
                    self.model = None
                    import gc
                    import torch
                    gc.collect()
                    if self.device == "mps": torch.mps.empty_cache()
                    print("recogniser dropped (idle)", flush=True)

    def logp(self, audio):
        """16 kHz mono float32 -> log-probabilities [frames (20 ms), labels]."""
        import torch
        if self.model is None: self.load()
        with torch.inference_mode():
            w = torch.from_numpy((audio - audio.mean()) / (audio.std() + 1e-7))[None].to(self.device)
            return torch.log_softmax(self.model(w).logits[0].float().cpu(), dim=-1).numpy()

    def canonical(self, p):
        """apptor-tts.js canonical: any eSpeak phone -> apptor phones, or None."""
        if p in self.phones: return [p]
        if p in self.fallback: return self.fallback[p]
        stripped = "".join(c for c in unicodedata.normalize("NFD", p) if not unicodedata.combining(c))
        for cand in (stripped, stripped.replace("ː", ""), stripped + "ː"):
            if cand != p and cand in self.phones: return [cand]
            if cand != p and cand in self.fallback: return self.fallback[cand]
        return None

    def decode(self, logp, a, b):
        """What is heard in frames a..b, as apptor phones (greedy, over the labels that are apptor phones)."""
        if b <= a: return []
        labels = sorted({BLANK} | set(self.to_label.values()))
        out, prev = [], BLANK
        for k in np.array(labels)[logp[a:b][:, labels].argmax(1)]:
            if k != prev and k != BLANK: out += self.canonical(self.label[int(k)]) or []
            prev = k
        return out

    def propose(self, audio, before, after, start):
        with self.lock:
            self.last = time.time()
            logp = self.logp(audio)
            self.last = time.time()
        unknown = [p for p in before + after + start if p not in self.phones]
        if unknown: raise ValueError(f"not apptor phones: {' '.join(unknown)}")
        L = lambda seq: [self.to_label[p] for p in seq]
        # where the word is: the known words around it take their own sounds, the word is "any sounds"
        path, ext = viterbi(logp, L(before) + [WILD] + L(after))
        at = int(np.where(ext == WILD)[0][0])
        frames = np.where((path >= at - 1) & (path <= at + 1))[0]
        if not len(frames): return [], []
        a, b = int(frames[0]), int(frames[-1]) + 1
        heard = self.decode(logp, a, b)
        # scored with the nearest neighbours only: a long sentence around the word adds noise, not evidence
        near_b, near_a = before[-6:], after[:6]
        lo = np.where(path >= max(0, at - 2 * len(near_b) - 1))[0]
        hi = np.where(path <= at + 1 + 2 * len(near_a))[0]
        window = logp[int(lo[0]) if len(lo) else 0:(int(hi[-1]) + 1) if len(hi) else len(logp)]
        score = lambda c: forward(window, L(near_b) + L(c) + L(near_a))
        out = []
        for theta in THETAS:
            cur, best = list(start), score(start)
            for _ in range(12):
                cands = [(score(c), c) for c in ops(cur, heard)]
                if not cands: break
                s, c = max(cands, key=lambda t: t[0])
                if s - best < theta: break
                cur, best = c, s
            out.append(cur)
        out.append(heard)
        proposals = []
        for c in out:
            if c and [SAME.get(p, p) for p in c] not in [[SAME.get(p, p) for p in x] for x in proposals]: proposals.append(c)
        return proposals, heard


def forward(logp, tokens):
    """CTC log-likelihood of the label sequence (sum over all alignments)."""
    T, L = len(logp), len(tokens)
    if L == 0: return float(logp[:, BLANK].sum())
    ext = np.array([BLANK] + [v for t in tokens for v in (t, BLANK)])
    Sn = len(ext)
    skip = np.zeros(Sn, bool); skip[2:] = (ext[2:] != BLANK) & (ext[2:] != ext[:-2])
    a = np.full(Sn, -np.inf); a[0], a[1] = logp[0, ext[0]], logp[0, ext[1]]
    for t in range(1, T):
        step = np.concatenate([[-np.inf], a[:-1]])
        sk = np.where(skip, np.concatenate([[-np.inf, -np.inf], a[:-2]]), -np.inf)
        a = np.logaddexp(np.logaddexp(a, step), sk) + logp[t, ext]
    return float(np.logaddexp(a[-1], a[-2]))


def viterbi(logp, tokens):
    """The best path over a chain of labels with CTC blanks; WILD is "any sounds". -> state per frame, the chain."""
    T = len(logp)
    ext = [BLANK]
    for t in tokens: ext += [t, BLANK]
    ext = np.array(ext); Sn = len(ext)
    wild = logp.max(axis=1) - 1.0                     # a small cost per frame: the known words take their own sounds
    em = np.where(ext[None, :] == WILD, wild[:, None], logp[:, np.where(ext == WILD, 0, ext)])
    skip = np.zeros(Sn, bool); skip[2:] = (ext[2:] != BLANK) & (ext[2:] != ext[:-2])
    score = np.full((T, Sn), -np.inf); back = np.zeros((T, Sn), np.int8)
    score[0, 0], score[0, 1] = em[0, 0], em[0, 1]
    for t in range(1, T):
        prev = score[t - 1]
        choice = np.stack([prev, np.concatenate([[-np.inf], prev[:-1]]),
                           np.where(skip, np.concatenate([[-np.inf, -np.inf], prev[:-2]]), -np.inf)])
        back[t] = choice.argmax(0); score[t] = choice.max(0) + em[t]
    s = Sn - 1 if score[-1, Sn - 1] >= score[-1, Sn - 2] else Sn - 2
    path = np.zeros(T, int)
    for t in range(T - 1, -1, -1):
        path[t] = s; s -= int(back[t, s])
    return path, ext


def ops(cur, heard):
    """Single changes that move cur towards heard (along their alignment) -> readings to score."""
    n, m = len(cur), len(heard)
    d = np.zeros((n + 1, m + 1), int); d[:, 0] = np.arange(n + 1); d[0] = np.arange(m + 1)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            d[i, j] = min(d[i - 1, j] + 1, d[i, j - 1] + 1, d[i - 1, j - 1] + (cur[i - 1] != heard[j - 1]))
    out, i, j = [], n, m
    while i or j:
        if i and j and d[i, j] == d[i - 1, j - 1] + (cur[i - 1] != heard[j - 1]):
            if cur[i - 1] != heard[j - 1]: out.append(cur[:i - 1] + [heard[j - 1]] + cur[i:])
            i -= 1; j -= 1
        elif i and d[i, j] == d[i - 1, j] + 1:
            out.append(cur[:i - 1] + cur[i:]); i -= 1
        else:
            out.append(cur[:i] + [heard[j - 1]] + cur[i:]); j -= 1
    return out


def read_wav(data):
    """A 16-bit WAV -> 16 kHz mono float32 (other rates: linear interpolation)."""
    with wave.open(io.BytesIO(data)) as w:
        if w.getsampwidth() != 2: raise ValueError("a 16-bit WAV is expected")
        x = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
        if w.getnchannels() > 1: x = x.reshape(-1, w.getnchannels()).mean(axis=1)
        rate = w.getframerate()
    if rate != 16000: x = np.interp(np.arange(0, len(x), rate / 16000), np.arange(len(x)), x).astype(np.float32)
    return x


def handler(phones, keep):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args): pass

        def reply(self, status, body):
            data = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Access-Control-Allow-Origin", "*")     # the page may come from another port
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(data)

        def do_OPTIONS(self): self.reply(200, {})

        def do_GET(self):
            if self.path.rstrip("/").endswith("/health"):
                return self.reply(200, {"model": MODEL, "loaded": phones.model is not None, "device": phones.device})
            self.reply(404, {"error": "GET /health, POST /phones"})

        def do_POST(self):
            if not self.path.rstrip("/").endswith("/phones"): return self.reply(404, {"error": "POST /phones"})
            try:
                size = int(self.headers.get("Content-Length") or 0)
                if not 0 < size <= 8 << 20: raise ValueError("a request of up to 8 MB is expected")
                q = json.loads(self.rfile.read(size))
                raw = base64.b64decode(q["audio"])
                audio = read_wav(raw)
                if not 0.2 <= len(audio) / 16000 <= 40: raise ValueError("audio of 0.2 to 40 seconds is expected")
                t0 = time.time()
                proposals, heard = phones.propose(audio, list(q.get("before") or []), list(q.get("after") or []), list(q["start"]))
                body = {"proposals": proposals, "heard": heard, "seconds": round(len(audio) / 16000, 2), "ms": round((time.time() - t0) * 1000)}
            except (KeyError, ValueError, TypeError, wave.Error) as e:
                return self.reply(400, {"error": str(e)})
            except OSError as e:   # the recogniser is not in the cache
                return self.reply(503, {"error": f"{MODEL}: {e}"})
            print(f"{q.get('word', '?')}: {' '.join(q['start'])} -> {' | '.join(' '.join(p) for p in proposals)}  "
                  f"(heard {' '.join(heard)}; {body['seconds']} s of audio, {body['ms']} ms)", flush=True)
            if keep:
                stem = keep / time.strftime("%Y%m%d-%H%M%S")
                stem.with_suffix(".wav").write_bytes(raw)
                stem.with_suffix(".json").write_text(json.dumps({**{k: q.get(k) for k in ("word", "before", "after", "start")}, **body}, ensure_ascii=False, indent=1))
            self.reply(200, body)
    return Handler


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--port", type=int, default=8782)
    ap.add_argument("--device", default="auto", help="mps, cpu or auto (mps if there is one)")
    ap.add_argument("--idle", type=float, default=300, help="seconds without a request after which the recogniser is dropped")
    ap.add_argument("--keep", type=Path, help="write every request's audio and answer into this folder")
    ap.add_argument("--download", action="store_true", help=f"fetch {MODEL} (1.26 GB) from Hugging Face if it is not in the cache")
    args = ap.parse_args()
    if args.keep: args.keep.mkdir(parents=True, exist_ok=True)
    service = Phones(args.device, args.idle, args.download)
    threading.Thread(target=service.unload_when_idle, daemon=True).start()
    print(f"phones service on http://127.0.0.1:{args.port}  (POST /phones; the recogniser loads at the first request)", flush=True)
    ThreadingHTTPServer(("127.0.0.1", args.port), handler(service, args.keep)).serve_forever()
