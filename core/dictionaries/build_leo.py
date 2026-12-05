"""Austrian standard lexicon for apptor-tiny-tts-at from "Leo" (SALB, FTW Vienna / Univ. Edinburgh, BSD-style licence:
https://github.com/m-toman/SALB, data/leo.rules; Toman & Pucher). 14k words, Festival syntax, SAMPA-like phones.

Output core/models/leo-at.json: {"_austrian": true, word: "apptor phones"}; <tts-reader dictionary="... models/leo-at.json">
uses it when the accent is 0.5 or more (words of 2+ syllables), before Wiktionary and apptor's letters-to-phonemes model.

  curl -L -o leo.rules https://raw.githubusercontent.com/m-toman/SALB/master/data/leo.rules
  python3 core/dictionaries/build_leo.py leo.rules core/models/leo-at.json
"""
import json, re, sys

VOWELS = {"a": "a", "ah": "ɑː", "E": "ɛ", "eh": "eː", "Eh": "ɛː", "I": "ɪ", "ih": "iː", "O": "ɔ", "oh": "oː", "U": "ʊ",
          "uh": "uː", "Y": "y", "yh": "yː", "P9": "œ", "P2h": "øː", "schwa": "ə", "P6": "ɜ", "aI": "aɪ", "aU": "aʊ",
          "OY": "ɔø", "Ahn": "ɑː ŋ", "Ohn": "oː ŋ", "Ehn": "ɛː ŋ", "P9hn": "œ ŋ", "P3hn": "œ ŋ"}
CONS = {"p": "p", "b": "b", "t": "t", "d": "d", "k": "k", "g": "ɡ", "f": "f", "v": "v", "s": "s", "z": "z", "S": "ʃ",
        "Z": "ʒ", "C": "ç", "ch": "x", "x": "x", "h": "h", "m": "m", "n": "n", "N": "ŋ", "l": "l", "r": "r", "j": "j"}
STOPS = {"p", "t", "k", "b", "d", "ɡ"}
VOWEL_UNITS = {u for v in VOWELS.values() for u in v.split() if u != "ŋ"}

def syllable(phones, stress):
    out = []
    for p in phones:
        if p == "GS": continue
        r6 = p.endswith("6") and p != "P6"            # vowel + vocalised r (E6 = ɛɐ̯): eSpeak's ɾ
        base = p[:-1] if r6 else p
        if base in VOWELS:
            v = VOWELS[base].split()
            v[0] += {1: "ˈ", 2: "ˌ"}.get(stress, ""); stress = 0
            out += v + (["ɾ"] if r6 else [])
        elif p in CONS:
            out.append(CONS[p])
        else:
            raise KeyError(p)
    # onset clusters as single units, as eSpeak writes them
    joined = " ".join(out)
    joined = re.sub(r"^t s\b", "ts", joined); joined = re.sub(r"^p f\b", "pf", joined); joined = re.sub(r"^t ʃ\b", "tʃ", joined)
    return joined.split()

def convert(body):
    units = []
    for phones, stress in re.findall(r"\(\(([^()]*)\)\s*([012])\)", body):
        units += syllable(phones.split(), int(stress))
    units = ["ɾ" if u == "r" and k and units[k - 1] in STOPS else u for k, u in enumerate(units)]
    return " ".join(units)

def main(src, dest):
    out, seen = {"_austrian": True}, set()
    for w, body in re.findall(r'^\("([^"]+)" [^ ]+ \((.*)\)\)\s*$', open(src, encoding="utf-8").read(), re.M):
        if w in seen or not re.fullmatch(r"[a-zäöüß]+", w): continue   # the first variant of a word
        seen.add(w)
        try: phones = convert(body)
        except KeyError: continue
        # one-syllable words stay with apptor's model: Leo marks every one stressed (der, die, am, ist), and in running
        # speech that puts pitch accents on function words
        if sum(u.rstrip("ˈˌ") in VOWEL_UNITS for u in phones.split()) >= 2: out[w] = phones
    json.dump(out, open(dest, "w"), ensure_ascii=False, separators=(",", ":"))
    print(len(out) - 1, "words ->", dest)

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
