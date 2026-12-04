"""Cut the places where a word is said out of the local audio, to listen to what the report lists.

    python listen.py Koralmbahn [--max 5] [--play]

Writes data/clips/<word>-<n>.wav (the word with 1.5 s before and after) and prints recording and time.
The clips are cut from the recordings: they stay in data/.
"""
import argparse
import json
import subprocess
from pathlib import Path

import soundfile as sf

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
STRIP = " \t\"'„“”‚‘’«».,;:!?()[]…—–-"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("word")
    ap.add_argument("--max", type=int, default=5)
    ap.add_argument("--play", action="store_true")
    args = ap.parse_args()
    (DATA / "clips").mkdir(parents=True, exist_ok=True)
    n = 0
    for path in sorted((DATA / "transcripts").glob("*.json")):
        for segment in json.loads(path.read_text(encoding="utf-8")):
            for w in segment["words"]:
                if w["word"].strip(STRIP).lower() != args.word.lower() or n >= args.max:
                    continue
                audio, rate = sf.read(DATA / "wav" / f"{path.stem}.wav", dtype="float32")
                a, b = max(0, int((w["start"] - 1.5) * rate)), int((w["end"] + 1.5) * rate)
                n += 1
                clip = DATA / "clips" / f"{args.word}-{n}.wav"
                sf.write(clip, audio[a:b], rate)
                print(clip, path.stem, f"{int(w['start'] // 60)}:{int(w['start'] % 60):02d}", f"p={w['p']}")
                if args.play:
                    subprocess.run(["afplay", str(clip)])
    if not n:
        print("not in the transcripts:", args.word)


if __name__ == "__main__":
    main()
