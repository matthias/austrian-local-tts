"""Transcribe every recording in incoming/ that has no transcript yet, with word times and word probabilities.

    python transcribe.py [name ...]        # file names without extension; none = all

Whisper large-v3-turbo through mlx-whisper (Apple silicon). incoming/<name>.txt, if there, is given to Whisper as
its prompt, so the names in it are spelled as written there (see incoming/README.md).
Writes data/wav/<name>.wav (16 kHz mono, decoded with ffmpeg) and data/transcripts/<name>.json:
[{start, end, text, words: [{word, start, end, p}]}].
"""
import json
import subprocess
import sys
import time
from pathlib import Path

import soundfile as sf

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
INCOMING = HERE / "incoming"
AUDIO = (".mp3", ".m4a", ".mp4", ".aac", ".ogg", ".opus", ".flac", ".wav")
MODEL = HERE / "models" / "whisper-large-v3-turbo"         # local snapshot (see README), else from the Hugging Face cache
MODEL = str(MODEL) if MODEL.is_dir() else "mlx-community/whisper-large-v3-turbo"


def wav(name):
    out = DATA / "wav" / f"{name}.wav"
    if not out.is_file():
        out.parent.mkdir(parents=True, exist_ok=True)
        source = next(INCOMING / f"{name}{e}" for e in AUDIO if (INCOMING / f"{name}{e}").is_file())
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(source), "-ac", "1", "-ar", "16000", str(out)], check=True)
    return out


def prompt(name):
    text = INCOMING / f"{name}.txt"
    return " ".join(text.read_text(encoding="utf-8").split())[:600] or None if text.is_file() else None


def main():
    import mlx_whisper
    names = sys.argv[1:] or sorted({p.stem for p in INCOMING.iterdir() if p.suffix.lower() in AUDIO})
    (DATA / "transcripts").mkdir(parents=True, exist_ok=True)
    for name in names:
        out = DATA / "transcripts" / f"{name}.json"
        if out.is_file():
            continue
        audio, rate = sf.read(wav(name), dtype="float32")
        t0 = time.time()
        result = mlx_whisper.transcribe(audio, path_or_hf_repo=MODEL, language="de", word_timestamps=True,
                                        initial_prompt=prompt(name), condition_on_previous_text=False,
                                        hallucination_silence_threshold=2.0, verbose=None)
        segments = [{"start": round(s["start"], 2), "end": round(s["end"], 2), "text": s["text"].strip(),
                     "words": [{"word": w["word"].strip(), "start": round(float(w["start"]), 2), "end": round(float(w["end"]), 2),
                                "p": round(float(w["probability"]), 3)} for w in s.get("words", [])]}
                    for s in result["segments"] if s["text"].strip()]
        out.write_text(json.dumps(segments, ensure_ascii=False, indent=0), encoding="utf-8")
        print(name, f"{len(audio) / rate / 60:.1f} min audio, {len(segments)} segments, {time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    main()
