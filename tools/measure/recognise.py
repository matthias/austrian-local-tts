"""What the speakers said, as phones: a phone recogniser on the recorded audio, independent of any text.

    python recognise.py [name ...]         # none = every transcript without data/heard/<name>.json

The recogniser is facebook/wav2vec2-lv-60-espeak-cv-ft (Apache-2.0): wav2vec 2.0 with CTC, trained on eSpeak NG phone
labels - the same phones the front end writes, and the model tiny-voca-de aligns its training audio with
(tiny-voca-de: src/tiny_voca/align.py). A recording is recognised in 20 s windows (the middle 16 s of each kept), greedy CTC decoding,
then cut at the transcript's segments (0.2 s margin). Writes data/heard/<name>.json: per segment [[label, onset seconds, probability, level dB], ...].
The first run downloads the model (1.3 GB) into the Hugging Face cache.
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
import soundfile as sf

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
MODEL = "facebook/wav2vec2-lv-60-espeak-cv-ft"
RATE, STRIDE, MARGIN = 16000, 320, 0.2
WINDOW, EDGE = 1000, 100                   # frames of 20 ms: 20 s windows, 2 s at each end not used
KEEP = WINDOW - 2 * EDGE
SKIP = ("<s>", "</s>", "<unk>", "<pad>")


def main():
    import torch
    from huggingface_hub import hf_hub_download
    from transformers import Wav2Vec2ForCTC
    names = sys.argv[1:] or sorted(p.stem for p in (DATA / "transcripts").glob("*.json"))
    names = [n for n in names if not (DATA / "heard" / f"{n}.json").is_file()]
    if not names:
        return
    device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    model = Wav2Vec2ForCTC.from_pretrained(MODEL).to(device).eval()
    vocabulary = json.loads(Path(hf_hub_download(MODEL, "vocab.json")).read_text(encoding="utf-8"))
    labels = {i: s for s, i in vocabulary.items()}
    blank = int(model.config.pad_token_id)
    (DATA / "heard").mkdir(parents=True, exist_ok=True)
    for name in names:
        audio, rate = sf.read(DATA / "wav" / f"{name}.wav", dtype="float32")
        assert rate == RATE
        segments = json.loads((DATA / "transcripts" / f"{name}.json").read_text(encoding="utf-8"))
        t0, out = time.time(), []
        # the whole recording in windows of one size (one input shape: fast on the GPU), the middle of each window kept
        total = len(audio) // STRIDE
        best, top = np.full(total, blank, dtype=np.int64), np.zeros(total, dtype=np.float32)
        for start in range(0, len(audio), KEEP * STRIDE):
            piece = audio[max(0, start - EDGE * STRIDE):start + (KEEP + EDGE) * STRIDE]
            lead = (start - max(0, start - EDGE * STRIDE)) // STRIDE
            x = np.zeros(WINDOW * STRIDE, dtype=np.float32)
            x[:len(piece)] = (piece - piece.mean()) / np.sqrt(piece.var() + 1e-7)
            with torch.inference_mode():
                probs = model(torch.from_numpy(x)[None].to(device)).logits[0].float().softmax(-1).cpu().numpy()
            probs = probs[lead:lead + KEEP]
            n = min(len(probs), total - start // STRIDE)
            best[start // STRIDE:start // STRIDE + n] = probs[:n].argmax(-1)
            top[start // STRIDE:start // STRIDE + n] = probs[:n].max(-1)
        level = 10 * np.log10(np.square(audio[:total * STRIDE]).reshape(total, STRIDE).mean(1) + 1e-10)
        for s in segments:
            a = max(0, int((s["start"] - MARGIN) * RATE) // STRIDE)
            b = min(total, int((s["end"] + MARGIN) * RATE) // STRIDE)
            heard, previous = [], blank
            for f in range(a, b):
                k = best[f]
                if k != previous and k != blank and labels[int(k)] not in SKIP:
                    heard.append([labels[int(k)], f, float(top[f])])
                previous = k
            for i, h in enumerate(heard):          # level: from this phone's onset to the next one's (at most 0.2 s)
                end = min(heard[i + 1][1] if i + 1 < len(heard) else h[1] + 5, h[1] + 10, total)
                h.append(round(float(level[h[1]:max(end, h[1] + 1)].mean()), 1))
            for h in heard:
                h[1], h[2] = round(h[1] * STRIDE / RATE, 2), round(h[2], 3)
            out.append(heard)
        (DATA / "heard" / f"{name}.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
        print(name, f"{len(audio) / RATE / 60:.1f} min audio, {sum(map(len, out))} phones, {time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    main()
