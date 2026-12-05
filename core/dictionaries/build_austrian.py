"""Austrian standard readings for apptor-tiny-tts-at from German Wiktionary (kaikki.org extract of de.wiktionary).
From flash-voice-fork's script of the same name (there: services/tinyvoca/austrian-wiktionary-de.json, 767 words).

German Wiktionary marks pronunciations that hold in Austria ("österreichisch", "in Österreich nur", "österreichisch
meist" ...). This script keeps a word when such a pronunciation differs from the unmarked one of the same entry
(Musik with a short i, Tabak and Kanapee stressed on the last syllable, Garage without the final e, Chef with a
long e), or when the entry has no unmarked one (Austrian words: Gelse, Fatsche). Left out:
- "auch" (a second variant that is also heard in Austria), unless it says "auch, österreichisch nur"
- spontaneous speech ("spontansprachlich": sehen as one syllable)
- western Austria only ("Westösterreich": Pferd, Erde with a short e, as in Switzerland)
- notes that name Germany and Austria together (the common standard)

The IPA is turned into the model's phones the same way as in core/dictionaries/build_dictionary.py.
Output: {"_austrian": true, "_source": ..., word: "phones"}, a dictionary as leo-at.json (loadApptor reads an
"_austrian" one with the accent at 0.5 or more). Not yet in the release "dictionaries-1" nor loaded by default.
Licence of the output: Wiktionary content, CC BY-SA 4.0 (credit Wiktionary; share alike).

  curl -L -o de-wiktionary.jsonl.gz https://kaikki.org/dewiktionary/Deutsch/kaikki.org-dictionary-Deutsch.jsonl.gz
  python core/dictionaries/build_austrian.py de-wiktionary.jsonl.gz core/models/apptor/apptor-tiny-tts-at.json \\
      core/models/austrian-wiktionary-de.json
"""
import gzip
import json
import re
import sys
import unicodedata

VOWELS = {"a", "aɪ", "aʊ", "eː", "i", "iː", "oː", "uː", "y", "yː", "øː", "œ", "ɐ", "ɑ", "ɑː", "ɔ", "ɔø", "ə", "ɛ", "ɛː", "ɜ",
          "ɪ", "ʊ", "ʊɐ"}
STOPS = {"p", "t", "k", "b", "d", "ɡ"}
# Wiktionary IPA -> the model's units (eSpeak NG notation); the longest match wins
IPA = [("t͡s", "ts"), ("t͡ʃ", "tʃ"), ("p͡f", "pf"), ("d͡ʒ", "dʒ"), ("d͡z", "ts"), ("ts", "ts"), ("tʃ", "tʃ"), ("pf", "pf"),
       ("dʒ", "dʒ"), ("aɪ̯", "aɪ"), ("aɪ", "aɪ"), ("aʊ̯", "aʊ"), ("aʊ", "aʊ"), ("ɔʏ̯", "ɔø"), ("ɔɪ̯", "ɔø"), ("ɔʏ", "ɔø"),
       ("ɔɪ", "ɔø"), ("ʊɐ̯", "ʊɐ"), ("ɐ̯", "ɾ"), ("aː", "ɑː"), ("ɑː", "ɑː"), ("ɑ̃ː", "ɑː ŋ"), ("ɑ̃", "ɑː ŋ"), ("ãː", "ɑː ŋ"),
       ("ã", "ɑː ŋ"), ("ɛ̃ː", "ɛː ŋ"), ("ɛ̃", "ɛː ŋ"), ("ɔ̃ː", "oː ŋ"), ("ɔ̃", "oː ŋ"), ("õ", "oː ŋ"), ("œ̃", "œ ŋ"),
       ("eː", "eː"), ("ɛː", "ɛː"), ("iː", "iː"), ("oː", "oː"), ("uː", "uː"), ("yː", "yː"), ("øː", "øː"),
       ("n̩", "ə n"), ("l̩", "ə l"), ("m̩", "ə m"), ("ŋ̍", "ə ŋ"), ("ɐ", "ɐ"),
       ("a", "a"), ("e", "eː"), ("ɛ", "ɛ"), ("i", "i"), ("ɪ", "ɪ"), ("o", "oː"), ("ɔ", "ɔ"), ("u", "uː"), ("ʊ", "ʊ"),
       ("y", "y"), ("ʏ", "y"), ("ø", "øː"), ("œ", "œ"), ("ə", "ə"), ("ɑ", "a"),
       ("b", "b"), ("d", "d"), ("f", "f"), ("ɡ", "ɡ"), ("g", "ɡ"), ("h", "h"), ("j", "j"), ("k", "k"), ("l", "l"),
       ("m", "m"), ("n", "n"), ("ŋ", "ŋ"), ("p", "p"), ("ʁ", "r"), ("r", "r"), ("ʀ", "r"), ("ɾ", "r"), ("s", "s"),
       ("ʃ", "ʃ"), ("t", "t"), ("v", "v"), ("w", "v"), ("x", "x"), ("χ", "x"), ("ç", "ç"), ("z", "z"), ("ʒ", "ʒ"),
       ("ʔ", ""), ("ˈ", "ˈ"), ("ˌ", "ˌ"), (".", ""), ("‿", ""), ("ˑ", ""), ("̯", ""), ("̥", ""), ("̊", ""), ("͡", ""), ("ʰ", "")]
IPA.sort(key=lambda pair: -len(pair[0]))


def convert(ipa, symbols):
    """Wiktionary IPA -> "phones with stress marks", or None when a sound has no unit in the model."""
    s = unicodedata.normalize("NFC", ipa.strip().strip("[]/").split(",")[0].strip())
    if not s or "…" in s or " " in s:
        return None
    out, i = [], 0
    while i < len(s):
        for written, units in IPA:
            if s.startswith(written, i):
                out += units.split()
                i += len(written)
                break
        else:
            return None
    units, mark = [], ""
    for u in out:
        if u in ("ˈ", "ˌ"):
            mark = u if mark != "ˈ" else mark
        elif u not in symbols:
            return None
        elif u in VOWELS and mark:
            units.append(u + mark)
            mark = ""
        else:
            units.append(u)
    bare = [u.rstrip("ˈˌ") for u in units]
    for k, u in enumerate(units):
        last = k == len(units) - 1
        # final -er: Wiktionary ɐ, the model ɜ
        if bare[k] == "ɐ" and k > 0 and bare[k - 1] not in VOWELS and (last or bare[k + 1] not in VOWELS):
            units[k] = "ɜ" + u[1:]
        # r after a stop, or after a vowel at the end of a syllable: the model's ɾ
        elif u == "r" and k > 0 and (bare[k - 1] in STOPS or (bare[k - 1] in VOWELS and (last or bare[k + 1] not in VOWELS))):
            units[k] = "ɾ"
    if not any(u.endswith("ˈ") for u in units):
        for k, u in enumerate(units):
            if u.rstrip("ˌ") in VOWELS:
                units[k] = u.rstrip("ˌ") + "ˈ"
                break
    return " ".join(units)


AUSTRIA = re.compile(r"österr|Austria", re.I)
STRONG = re.compile(r"\bnur\b|ausschließlich|meist|vorwiegend|eher|oft")
ALSO_ELSEWHERE = re.compile(r"auch, (besonders )?(in )?österreich", re.I)


def marked(tags):
    """-> "only" (in Austria only or mostly this), "austrian" (marked Austrian), or None (not used)."""
    note = " | ".join(tags)
    if not AUSTRIA.search(note) or "spontansprachlich" in note:
        return None
    if "Westösterreich" in note and "Ostösterreich" not in note:
        return None
    if re.search(r"Deutschland, Österreich\)?$", note):
        return None
    if STRONG.search(note):
        return "only"
    if re.search(r"\bauch\b|teilweise", note) and not ALSO_ELSEWHERE.search(note) and "Ostösterreich allgemein" not in note:
        return None
    return "austrian"


def main(source, model, target):
    symbols = set(json.load(open(model, encoding="utf-8"))["symbols"])
    words = {}
    with gzip.open(source, "rt", encoding="utf-8") as lines:
        for line in lines:
            d = json.loads(line)
            w = d.get("word", "")
            if d.get("lang_code") != "de" or not re.fullmatch(r"[A-Za-zÄÖÜäöüßéèàçñ\-]+", w) or w[0] == "-" or w[-1] == "-":
                continue
            entry = words.setdefault(w, {"only": [], "austrian": [], "plain": []})
            for s in d.get("sounds", []):
                if "ipa" not in s:
                    continue
                tags = s.get("tags", []) + s.get("raw_tags", [])
                kind = marked(tags)
                if kind:
                    entry[kind].append(s["ipa"])
                elif not tags or tags == ["auch"]:
                    entry["plain"].append(s["ipa"])
    out, counts = {}, {"differs from the unmarked reading": 0, "no unmarked reading": 0, "same as the unmarked reading": 0,
                       "no unit for a sound": 0, "not one main stress": 0}
    for w in sorted(words):
        entry = words[w]
        if not entry["only"] and not entry["austrian"]:
            continue
        readings = [convert(ipa, symbols) for ipa in entry["only"] + entry["austrian"]]
        austrian = next((r for r in readings if r), None)
        plain = {r for r in (convert(ipa, symbols) for ipa in entry["plain"]) if r}
        if not austrian:
            counts["no unit for a sound"] += 1
        elif austrian.count("ˈ") != 1:
            counts["not one main stress"] += 1
        elif austrian in plain:
            counts["same as the unmarked reading"] += 1
        else:
            counts["no unmarked reading" if not plain else "differs from the unmarked reading"] += 1
            out[w] = austrian
    head = {"_austrian": True,
            "_source": "German Wiktionary (kaikki.org extract), CC BY-SA 4.0: pronunciations marked as Austrian "
                       "(core/dictionaries/build_austrian.py)"}
    with open(target, "w", encoding="utf-8") as f:
        json.dump({**head, **out}, f, ensure_ascii=False, indent=0)
        f.write("\n")
    print(f"{sum(counts.values())} words with a pronunciation marked Austrian: {counts} -> {len(out)} in {target}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
