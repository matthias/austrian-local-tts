"""Compare what the speakers said (data/heard) with what the front end would say (data/frontend); rank the differences.

    FLASH_VOICE=/path/to/flash-voice-checkout python compare.py [--min 3] [--out report]

Method
- Per transcript segment the front end's phones and the recognised phones are aligned (edit distance; a vowel for a
  vowel and a consonant for a consonant cost less than a mixed pair). Segments where the two differ too much in
  length (music, another language, a wrong transcript) are left out.
- From all aligned pairs: how often the recogniser hears h where the front end writes e, P(h|e). That is the
  recogniser's and the speakers' normal variation; a difference only counts when it is unusual against it.
- A word is listed when, at one position, most of its occurrences agree on a phone the front end does not have and
  P(h|e) is below 5 %. Its score: the sum over those positions of (share of occurrences) x -ln P(h|e), x log2(1 + occurrences).
- Abbreviations and numbers: the phones heard inside the word's time span (Whisper's word times) against the front
  end's reading and, for abbreviations, against the reading letter by letter.
- Stress: per occurrence the most prominent full vowel (length against that phone's usual length, plus level); weak
  evidence, see the report.
Writes <out>/report.md and <out>/words.json. Both hold single words and phones only, no running text from the recordings.
"""
import argparse
import collections
import json
import math
import os
import re
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
if not os.environ.get("FLASH_VOICE"):
    sys.exit("set FLASH_VOICE to a flash-voice checkout (see README)")
FLASH_VOICE = Path(os.environ["FLASH_VOICE"]).expanduser()
sys.path.insert(0, str(FLASH_VOICE / "services"))
from tinyvoca.text import PHONES, VOWEL_SET, canonical      # noqa: E402

INDEX = {p: i for i, p in enumerate(PHONES)}
GAP = len(PHONES)                                            # "nothing heard" / "nothing expected"
NAMES = list(PHONES) + ["-"]
REDUCED = {"ə", "ɐ", "ɜ"}
LENGTH = [{"ɪ", "i", "iː"}, {"ʊ", "uː"}, {"ɛ", "eː", "ɛː"}, {"ɔ", "oː"}, {"a", "ɑ", "ɑː"}, {"y", "yː"}, {"œ", "øː"}]
NEAR = LENGTH + [{"ɾ", "r"}, {"s", "z"}, {"ɐ", "ɜ", "ə"}, {"b", "p"}, {"d", "t"}, {"ɡ", "k"}, {"ç", "x"}, {"ʃ", "ʒ"}, {"f", "v"}]
RARE = 0.05                                                  # P(h|e) below this: not the recogniser's habit
VERDICT = 0.4                                                # abbreviations: up to here the reading is what is heard
SAME = [{"ɾ", "r"}, {"ɐ", "ɜ", "ə"}]                          # two ways to write one sound: never a difference
LETTERS = {"A": "ɑː", "B": "b eː", "C": "ts eː", "D": "d eː", "E": "eː", "F": "ɛ f", "G": "ɡ eː", "H": "h ɑː", "I": "iː",
           "J": "j eː", "K": "k ɑː", "L": "ɛ l", "M": "ɛ m", "N": "ɛ n", "O": "oː", "P": "p eː", "Q": "k v eː", "R": "ɛ ɾ",
           "S": "ɛ s", "T": "t eː", "U": "uː", "V": "f aʊ", "W": "v eː", "X": "ɪ k s", "Y": "y p s ɪ l ɔ n", "Z": "ts ɛ t",
           "Ä": "ɛː", "Ö": "øː", "Ü": "yː"}


def base_costs():
    n = len(PHONES)
    cost = np.ones((n, n), dtype=np.float32)
    for a, p in enumerate(PHONES):
        for b, q in enumerate(PHONES):
            if p == q:
                cost[a, b] = 0
            elif any(p in s and q in s for s in NEAR):
                cost[a, b] = 0.4
            elif (p in VOWEL_SET) != (q in VOWEL_SET):
                cost[a, b] = 1.6
    return cost


COST = base_costs()


def align(expected, heard, cost=COST, gap=1.0, infix=False):
    """Edit-distance alignment of two phone index lists -> (distance, pairs [(i or None, j or None)]).
    infix: expected against the best matching stretch of heard (what is heard before and after it costs nothing)."""
    n, m = len(expected), len(heard)
    sub = cost[np.asarray(expected)][:, np.asarray(heard)] if n and m else np.zeros((n, m), dtype=np.float32)
    ramp = gap * np.arange(m + 1, dtype=np.float32)
    table = np.empty((n + 1, m + 1), dtype=np.float32)
    table[0] = 0 if infix else ramp
    for i in range(1, n + 1):
        row = np.empty(m + 1, dtype=np.float32)
        row[0] = table[i - 1, 0] + gap
        row[1:] = np.minimum(table[i - 1, 1:] + gap, table[i - 1, :-1] + sub[i - 1])
        table[i] = np.minimum.accumulate(row - ramp) + ramp
    pairs, i, j = [], n, int(table[n].argmin()) if infix else m
    total = float(table[n, j])
    while i or (j and not infix):
        here = table[i, j]
        if i and j and abs(here - (table[i - 1, j - 1] + sub[i - 1, j - 1])) < 1e-4:
            pairs.append((i - 1, j - 1)); i -= 1; j -= 1
        elif i and abs(here - (table[i - 1, j] + gap)) < 1e-4:
            pairs.append((i - 1, None)); i -= 1
        else:
            pairs.append((None, j - 1)); j -= 1
    return total, pairs[::-1]


def units(ph):
    """Phones of a group ("a b | c dˈ" per spoken word) -> [(phone, stress)]."""
    out = []
    for word in ph:
        for u in word.replace("|", " ").split():
            stress = 1 if "ˈ" in u else 2 if "ˌ" in u else 0
            out.append((u.replace("ˈ", "").replace("ˌ", ""), stress))
    return [(q, s) for p, s in out for q in (canonical(p) or ())]


def heard_phones(raw):
    out = []
    for label, t, p, level in raw:
        for q in canonical(label) or ():
            out.append((q, t, p, level))
    return out


def inside(reading, window, cost):
    """A reading against the best matching stretch of the phones heard around the word
    -> (distance per phone of the reading: 0 = it is in there, the stretch)."""
    if not reading or not window:
        return 1.0, ""
    total, pairs = align([INDEX[p] for p in reading], [INDEX[p] for p in window], cost, infix=True)
    return min(total / len(reading), 1.0), " ".join(window[j] for _, j in pairs if j is not None)


def pattern(written):
    return re.sub(r"\d", "0", " ".join(written))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--min", type=int, default=3, help="occurrences a word needs to be listed")
    ap.add_argument("--recordings", type=int, default=2, help="recordings a word must be in to be listed")
    ap.add_argument("--out", default="report")
    ap.add_argument("--confidence", type=float, default=0.6, help="Whisper word probability an occurrence needs")
    args = ap.parse_args()
    out = HERE / args.out
    out.mkdir(parents=True, exist_ok=True)

    names = sorted(p.stem for p in (DATA / "frontend").glob("*.json") if (DATA / "heard" / p.name).is_file())
    occurrences = collections.defaultdict(list)       # (kind, written) -> [occurrence]
    counts = np.zeros((GAP + 1, GAP + 1), dtype=np.int64)
    lengths = collections.defaultdict(list)           # heard vowel -> its lengths
    stats = collections.Counter()
    seconds = 0.0
    for name in names:
        front = json.loads((DATA / "frontend" / f"{name}.json").read_text(encoding="utf-8"))
        heard_all = json.loads((DATA / "heard" / f"{name}.json").read_text(encoding="utf-8"))
        for groups, raw in zip(front, heard_all):
            heard = heard_phones(raw)
            expected, owner = [], []
            for k, grp in enumerate(groups):
                grp["u"] = units(grp["ph"])
                expected += grp["u"]
                owner += [k] * len(grp["u"])
            stats["segments"] += 1
            if not expected or not heard or not 0.6 < len(heard) / len(expected) < 1.6:
                stats["segments left out (length)"] += 1
                continue
            total, pairs = align([INDEX[p] for p, _ in expected], [INDEX[p] for p, *_ in heard])
            if total / len(expected) > 0.45:
                stats["segments left out (too different)"] += 1
                continue
            seconds += heard[-1][1] - heard[0][1]
            got = [None] * len(expected)                 # per expected phone: index of the heard phone
            for i, j in pairs:
                if i is not None and j is not None:
                    got[i] = j
            start = 0
            for k, grp in enumerate(groups):
                n = len(grp["u"])
                js = got[start:start + n]
                start += n
                if not n:
                    continue
                stats["words"] += 1
                sure = grp["p"] >= args.confidence
                window = [p for p, t, *_ in heard if grp["t0"] - 0.25 <= t <= grp["t1"] + 0.25]
                occ = {"at": f"{name} {int(grp['t0'] // 60)}:{int(grp['t0'] % 60):02d}", "name": name, "p": grp["p"],
                       "heard": [heard[j][0] if j is not None else "-" for j in js], "window": window, "stress": None}
                if sure:
                    for (e, _), j in zip(grp["u"], js):
                        counts[INDEX[e], INDEX[heard[j][0]] if j is not None else GAP] += 1
                    vowels = []
                    for pos, ((e, s), j) in enumerate(zip(grp["u"], js)):
                        if e in VOWEL_SET and e not in REDUCED and j is not None and j + 1 < len(heard):
                            length = min(heard[j + 1][1] - heard[j][1], 0.3)
                            lengths[heard[j][0]].append(length)
                            vowels.append((pos, heard[j][0], length, heard[j][3]))
                    occ["stress"] = vowels
                key = (grp["kind"], " ".join(grp["w"]))
                occurrences[key].append(occ)
                occurrences[key][0].setdefault("grp", {"said": grp["said"], "ph": grp["ph"], "src": grp["src"], "u": grp["u"]})
    row = counts.sum(1, keepdims=True).clip(1)
    prob = (counts + 0.5) / (row + 0.5 * counts.shape[1])
    usual = {p: (float(np.mean(v)), float(np.std(v)) or 0.03) for p, v in lengths.items() if len(v) >= 20}
    agreement = counts[:GAP, :GAP].diagonal().sum() / max(counts[:GAP].sum(), 1)
    # costs for the time-span comparison: what the recogniser usually hears for a phone costs little
    learned = np.minimum(COST, (-np.log(prob[:GAP, :GAP]) / 4).astype(np.float32))
    np.fill_diagonal(learned, 0)

    words, abbreviations, numbers, stress_rows = [], [], [], []
    stress_agree = stress_total = 0
    for (kind, written), occs in occurrences.items():
        grp = occs[0]["grp"]
        expected = grp["u"]
        sure = [o for o in occs if o["p"] >= args.confidence]
        recordings = len({o["name"] for o in sure})
        entry = {"written": written, "kind": kind, "n": len(sure), "recordings": recordings, "said": " ".join(grp["said"]),
                 "voice": " · ".join(grp["ph"]).replace(" | ", " · "), "src": grp["src"], "at": [o["at"] for o in sure[:5]]}
        if not sure or not expected:
            continue
        # position by position: what most occurrences agree on
        flagged, majority, score = [], [], 0.0
        for pos, (e, _) in enumerate(expected):
            c = collections.Counter(o["heard"][pos] for o in sure)
            h, k = c.most_common(1)[0]
            share = k / len(sure)
            majority.append(h)
            p = prob[INDEX[e], INDEX[h] if h != "-" else GAP]
            if h != e and share >= 0.6 and p < RARE and not any(e in s and h in s for s in SAME):
                flagged.append((pos, e, h, share))
                score += share * -math.log(p)
        entry["heard"] = " ".join(h for h in majority if h != "-")
        entry["diff"] = ", ".join(f"{e}→{h}" for _, e, h, _ in flagged)
        entry["score"] = round(score * math.log2(1 + len(sure)), 2)
        entry["share"] = round(len(flagged) / len(expected), 2)
        classes = set()
        for _, e, h, _ in flagged:
            classes.add("missing" if h == "-" else "length" if any(e in s and h in s for s in LENGTH)
                        else "vowel" if e in VOWEL_SET and h in VOWEL_SET else "consonant" if e not in VOWEL_SET and h not in VOWEL_SET
                        else "other")
        entry["class"] = "different word?" if entry["share"] >= 0.4 and len(expected) > 3 else "+".join(sorted(classes))
        entry["flagged"] = [(e, h) for _, e, h, _ in flagged]
        # the time span's phones against the reading (gross differences: abbreviations, numbers)
        said = [p for p, _ in expected]
        found = sorted(inside(said, o["window"], learned) for o in sure)
        entry["dist"], entry["window"] = round(found[len(found) // 2][0], 2), found[len(found) // 2][1]
        if kind.startswith("abbreviation"):
            caps = re.sub(r"[^A-ZÄÖÜ]", "", written.split("-")[0] if kind == "abbreviation+word" else written)
            if kind == "abbreviation" and len(caps) >= 2 and all(c in LETTERS for c in caps):
                letters = " ".join(LETTERS[c] for c in caps).split()
                entry["letters"] = " ".join(letters)
                found = sorted(inside(letters, o["window"], learned) for o in sure)
                entry["dist_letters"] = round(found[len(found) // 2][0], 2)
                if entry["dist_letters"] < entry["dist"]:
                    entry["window"] = found[len(found) // 2][1]
            abbreviations.append(entry)
        elif kind in ("number", "date/ordinal"):
            entry["pattern"] = pattern(written.split())
            numbers.append(entry)
        else:
            if len(sure) >= args.min and recordings >= args.recordings and flagged and len(expected) > 3 \
                    and any(s == 1 for _, s in expected):       # not the short unstressed words: speakers reduce them
                words.append(entry)
        # stress: which full vowel stands out
        primary = next((pos for pos, (_, s) in enumerate(expected) if s == 1), None)
        full = [pos for pos, (e, _) in enumerate(expected) if e in VOWEL_SET and e not in REDUCED]
        if kind in ("word", "unknown word") and primary is not None and len(full) >= 2:
            votes = collections.Counter()
            for o in sure:
                v = [(pos, (length - usual[h][0]) / usual[h][1] + (level - np.mean([x[3] for x in o["stress"]])) / 4)
                     for pos, h, length, level in o["stress"] if h in usual]
                if len(v) == len(full):
                    votes[max(v, key=lambda x: x[1])[0]] += 1
            n = sum(votes.values())
            if n:
                stress_total += n
                stress_agree += votes[primary]
                top, k = votes.most_common(1)[0]
                if n >= max(args.min, 4) and top != primary and k / n >= 0.7:
                    stress_rows.append({**entry, "votes": n, "on": expected[top][0], "syllable": full.index(top) + 1,
                                        "voice_syllable": full.index(primary) + 1 if primary in full else 0, "agree": round(k / n, 2)})

    words.sort(key=lambda e: -e["score"])
    abbreviations.sort(key=lambda e: (-e["n"], e["written"]))
    stress_rows.sort(key=lambda e: -e["votes"] * e["agree"])

    # systematic substitutions, with the words that show them
    pairs = []
    for i, e in enumerate(PHONES):
        for j, h in enumerate(NAMES):
            if i != j and counts[i, j] >= 20 and counts[i, j] / row[i, 0] >= 0.08:
                pairs.append((e, h, int(counts[i, j]), counts[i, j] / row[i, 0], int(row[i, 0])))
    pairs.sort(key=lambda x: -x[3])
    by_pair = collections.defaultdict(list)
    for e in words:
        for pair in e["flagged"]:
            by_pair[pair].append(e)

    # number patterns
    by_pattern = collections.defaultdict(list)
    for e in numbers:
        by_pattern[e["pattern"]].append(e)
    number_rows = sorted(((p, sum(x["n"] for x in es), float(np.average([x["dist"] for x in es], weights=[x["n"] for x in es])),
                          max(es, key=lambda x: x["n"])) for p, es in by_pattern.items()), key=lambda r: -r[2] * math.log2(1 + r[1]))

    def verdict(e):
        if "dist_letters" in e and e["dist_letters"] + 0.15 < e["dist"]:
            return "**letters**"
        return "as the speakers" if e["dist"] <= VERDICT else "**differs**"

    lines = [f"# Recorded speech against the front end ({FLASH_VOICE.name}, Austrian accent)", "",
             f"- {len(names)} recordings ({names[0]} to {names[-1]}), {seconds / 3600:.1f} h of compared speech, {stats['words']} words, "
             f"{len(occurrences)} different",
             f"- segments: {stats['segments']}, left out: {stats['segments left out (length)']} for length, "
             f"{stats['segments left out (too different)']} as too different (music, English, wrong transcript)",
             f"- phones the recogniser hears as the front end writes them: {100 * agreement:.1f} %",
             f"- listed: words with at least {args.min} occurrences Whisper is sure of (word probability ≥ {args.confidence}), in at least {args.recordings} recordings", "",
             "Phones as the front end writes them (eSpeak NG's German phones; ˈ main stress, ˌ secondary, · between the words or parts the voice gets). "
             "\"at\" is recording and minute:second, to listen with `listen.py`.", "",
             "## 1. Abbreviations", "",
             "Distance 0 = the front end's reading is among the phones heard around the word, 1 = nothing of it; short letter names "
             f"are hard for the recogniser, so up to {VERDICT} counts as the same. "
             "**letters**: the speakers are closer to the letter-by-letter reading than to the front end's.", "",
             "| written | n | front end | heard | distance | to letters | verdict | at |", "|---|---|---|---|---|---|---|---|"]
    for e in abbreviations:
        if e["n"] >= 2 or e["dist"] > VERDICT:
            lines.append(f"| {e['written']} | {e['n']} | {e['voice']} | {e['window']} | {e['dist']} | {e.get('dist_letters', '')} | {verdict(e)} | {e['at'][0]} |")
    lines += ["", "## 2. Numbers, dates, amounts", "",
              "By the written pattern (every digit as 0), worst first. \"said\" is the front end's wording for the example.", "",
              "| pattern | n | distance | example | said | heard | at |", "|---|---|---|---|---|---|---|"]
    for p, n, dist, e in number_rows[:40]:
        lines.append(f"| {p} | {n} | {dist:.2f} | {e['written']} | {e['said']} | {e['window']} | {e['at'][0]} |")
    lines += ["", "## 3. Words the speakers say differently", "",
              "| word | n | recordings | reading from | front end | heard | difference | kind | score | at |", "|---|---|---|---|---|---|---|---|---|---|"]
    for e in words[:150]:
        lines.append(f"| {e['written']} | {e['n']} | {e['recordings']} | {e['src']} | {e['voice']} | {e['heard']} | {e['diff']} | {e['class']} | {e['score']} | {e['at'][0]} |")
    lines += ["", "## 4. Differences that repeat across words", "",
              "How often the recogniser hears another phone than the front end writes, over all words (at least 8 % and 20 times). "
              "High shares are either the Austrian standard (a rule for the front end), the recogniser's habit, or both; "
              "the words are those of section 3 that show it.", "",
              "| front end | heard | share | times | words |", "|---|---|---|---|---|"]
    for e, h, k, share, total in pairs:
        ws = sorted(by_pair.get((e, h), []), key=lambda x: -x["n"])
        lines.append(f"| {e} | {h} | {100 * share:.0f} % | {k} of {total} | {', '.join(x['written'] for x in ws[:12])} |")
    rare = sorted(((pair, ws) for pair, ws in by_pair.items() if len(ws) >= 3 and pair not in {(e, h) for e, h, *_ in pairs}),
                  key=lambda x: -len(x[1]))
    if rare:
        lines += ["", "Rare overall, but the same in several words of section 3:", "", "| front end | heard | words |", "|---|---|---|"]
        for (e, h), ws in rare:
            lines.append(f"| {e} | {h} | {', '.join(x['written'] for x in sorted(ws, key=lambda x: -x['n'])[:15])} |")
    lines += ["", "## 5. Stress", "",
              f"The most prominent full vowel (length against that phone's usual length, plus level) is the one the front end "
              f"stresses in {100 * stress_agree / max(stress_total, 1):.0f} % of {stress_total} occurrences. Chance would be below 50 %; "
              "sentence melody and the last syllable before a pause disturb it. Near 50 % this measure does not find stress: "
              "the list (words where at least 70 % of at least 4 occurrences agree on another syllable) is for listening only, "
              "not a basis for fixes. It needs pitch to become useful.", "",
              "| word | n | front end | stress on syllable | speakers on | share | at |", "|---|---|---|---|---|---|---|"]
    for e in stress_rows[:15]:
        lines.append(f"| {e['written']} | {e['votes']} | {e['voice']} | {e['voice_syllable']} | {e['syllable']} ({e['on']}) | {e['agree']} | {e['at'][0]} |")
    (out / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    json.dump({"words": words, "abbreviations": abbreviations, "numbers": numbers, "stress": stress_rows,
               "pairs": [{"voice": e, "heard": h, "times": k, "share": round(float(s), 3)} for e, h, k, s, _ in pairs]},
              open(out / "words.json", "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    print(f"{len(names)} recordings, {seconds / 3600:.1f} h, {stats['words']} words; agreement {100 * agreement:.1f} %; "
          f"{len(words)} words, {len(abbreviations)} abbreviations, {len(number_rows)} number patterns, {len(stress_rows)} stress -> {out / 'report.md'}")


if __name__ == "__main__":
    main()
