"""What the voice would say: every transcript through flash-voice's German front end with the Austrian accent on.

    FLASH_VOICE=/path/to/flash-voice-checkout python frontend.py [name ...]     # always rewrites data/frontend/

Per transcript segment: the text as the front end says it (abbreviation, number and date rules of normalize_de.py),
matched back to the written words, and each spoken word's phones (g2p_de.py, austrian=True). Cheap (no audio), so
run it again after every change to the front end, then compare.py.
Writes data/frontend/<name>.json: per segment a list of groups
{"w": written words, "said": spoken words, "ph": phones per spoken word, "kind", "src", "t0", "t1", "p"}.
"""
import difflib
import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
if not os.environ.get("FLASH_VOICE"):
    sys.exit("set FLASH_VOICE to a flash-voice checkout (see README)")
FLASH_VOICE = Path(os.environ["FLASH_VOICE"]).expanduser()
os.environ.setdefault("APPTOR_G2P_MODEL", str(HERE.parent / ".." / "core" / "models" / "apptor" / "apptor-g2p-de.onnx"))   # from core/fetch.sh
sys.path.insert(0, str(FLASH_VOICE / "services"))
from tinyvoca import g2p_de as g                                  # noqa: E402
from tinyvoca.normalize_de import MONTHS, normalize, prepare      # noqa: E402
from tinyvoca.text import chunks, normalize_text                  # noqa: E402

MARK = {0: "", 1: "ˈ", 2: "ˌ"}
STRIP = " \t\"'„“”‚‘’«».,;:!?()[]…—–-"
ABBREVIATION = re.compile(r"^(?:[A-ZÄÖÜ]{2,}[a-z]?|[A-ZÄÖÜ][a-zäöü]?[A-ZÄÖÜ]+|(?:[A-Za-zÄÖÜäöü]\.){2,})$")


def said(text):
    return normalize_text(normalize(normalize_text(prepare(text))))


def phones(word):
    return " | ".join(" ".join(u + MARK[s] for u, s in part) for part in g.words(word, True))


def kind(written):
    text = " ".join(written)
    if re.search(r"\d", text):
        if re.search(r"\d\.$", written[0]) or any(m in written for m in MONTHS):
            return "date/ordinal"
        return "number"
    parts = [p for w in written for p in w.split("-")]
    if any(ABBREVIATION.match(p) for p in parts):
        return "abbreviation" if len(parts) == 1 else "abbreviation+word"
    return "word"


def source(word):
    """Where the reading comes from: a list entry, the compound split, or the model."""
    if g._entry(word, True):
        return "list"
    try:
        if g._is_split(g._split(word, True)):
            return "split"
    except Exception:
        pass
    return "model"


def groups(segment):
    words = [w for w in segment["words"] if w["word"].strip(STRIP)]
    written = [w["word"].strip(STRIP) for w in words]
    spoken = [w for punct, piece in chunks(said(" ".join(w["word"] for w in words))) if not punct
              for w in piece.split() if w.strip(STRIP)]
    match = difflib.SequenceMatcher(None, [w.lower() for w in written], [w.lower() for w in spoken], autojunk=False)
    out = []
    for op, i1, i2, j1, j2 in match.get_opcodes():
        spans = [(i, i + 1, j1 + i - i1, j1 + i - i1 + 1) for i in range(i1, i2)] if op == "equal" else [(i1, i2, j1, j2)]
        for a, b, c, d in spans:
            if a == b or c == d:          # written but not said, or said without a written word: nothing to compare
                continue
            ph = [phones(w) for w in spoken[c:d]]
            if not any(ph):
                continue
            out.append({"w": written[a:b], "said": spoken[c:d], "ph": ph, "kind": kind(written[a:b]),
                        "src": source(spoken[c]) if d - c == 1 else "rule",
                        "t0": words[a]["start"], "t1": words[b - 1]["end"], "p": min(w["p"] for w in words[a:b])})
    return out


def main():
    names = sys.argv[1:] or sorted(p.stem for p in (DATA / "transcripts").glob("*.json"))
    (DATA / "frontend").mkdir(parents=True, exist_ok=True)
    g._dictionaries()
    known = g._state.get("known", set())
    for name in names:
        segments = json.loads((DATA / "transcripts" / f"{name}.json").read_text(encoding="utf-8"))
        out = [groups(s) for s in segments]
        for seg in out:
            for grp in seg:
                if grp["kind"] == "word" and grp["src"] == "model" and grp["w"][0].lower() not in known:
                    grp["kind"] = "unknown word"       # no list has it and it is not a known German word: mostly names
        (DATA / "frontend" / f"{name}.json").write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
        print(name, sum(map(len, out)), "words", flush=True)


if __name__ == "__main__":
    main()
