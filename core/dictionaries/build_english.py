"""English fallback dictionary for apptor-tiny-tts-at from CMUdict (BSD-2-Clause, Carnegie Mellon University).

English words that German sources do not know (Linux, WordPress, JavaScript, Dropbox, Python, ...) are read with
their English pronunciation in the model's German phones, instead of being read letter by letter as German. Words a
German source knows are left out (die, will, also, hand, ...): German readings always win. The widget and ApptorTTS
put this dictionary below every other one ("_fallback": after the lexicon, Leo, Wiktionary and apptor's exceptions,
before the letters-to-phonemes model).

  curl -L -o cmudict.dict https://raw.githubusercontent.com/cmusphinx/cmudict/<rev>/cmudict.dict
  curl -L -o de-wiktionary.jsonl.gz https://kaikki.org/dewiktionary/Deutsch/kaikki.org-dictionary-Deutsch.jsonl.gz
  python3 core/dictionaries/build_english.py cmudict.dict core/models/apptor/exceptions-de.json de-wiktionary.jsonl.gz \
      core/models/en-cmudict.json

The German words to leave out: apptor's exceptions and every German headword and inflected form of German Wiktionary
(the kaikki.org extract, also used by build_dictionary.py).
"""
import gzip, json, re, sys

VOWELS = {"AA": "ɑː", "AE": "ɛ", "AO": "ɔ", "AW": "aʊ", "AY": "aɪ", "EH": "ɛ", "EY": "eː", "IH": "ɪ", "IY": "iː",
          "OW": "oː", "OY": "ɔø", "UH": "ʊ", "UW": "uː"}
CONSONANTS = {"B": "b", "CH": "tʃ", "D": "d", "DH": "d", "F": "f", "G": "ɡ", "HH": "h", "JH": "dʒ", "K": "k", "L": "l",
              "M": "m", "N": "n", "NG": "ŋ", "P": "p", "R": "ɾ", "S": "s", "SH": "ʃ", "T": "t", "TH": "s", "V": "v",
              "W": "v", "Y": "j", "Z": "z", "ZH": "ʒ"}
MARK = {"0": "", "1": "ˈ", "2": "ˌ"}


def phones(arpabet):
    out = []
    for p in arpabet.split():
        base, stress = re.fullmatch(r"([A-Z]+)([012]?)", p).groups()
        if base == "AH":                                   # schwa unstressed, "a" (cup) stressed
            out.append(("ə" if stress == "0" else "a") + MARK.get(stress, ""))
        elif base == "ER":                                 # unstressed -er as the German ending, stressed as in "Wörd"
            out.append("ɐ" if stress == "0" else "œ" + MARK[stress] + " ɐ")
        elif base in VOWELS:
            out.append(VOWELS[base] + MARK.get(stress, ""))
        else:
            out.append(CONSONANTS[base])
    return " ".join(out)


def main(cmu, exceptions, wiktionary, out):
    german = {w.lower() for w in json.load(open(exceptions, encoding="utf-8"))}
    for line in gzip.open(wiktionary, "rt", encoding="utf-8"):
        d = json.loads(line)
        if d.get("lang_code") != "de":
            continue
        for w in [d.get("word", "")] + [f.get("form", "") for f in d.get("forms") or []]:
            for part in re.split(r"[\s/]+", w):
                german.add(part.lower())
    entries = {}
    for line in open(cmu, encoding="utf-8"):
        line = line.split("#")[0].strip()
        if not line:
            continue
        word, pron = line.split(" ", 1)
        if "(" in word or not re.fullmatch(r"[a-z][a-z-]*[a-z]", word) or len(word) < 3 or word in german:
            continue                                       # first pronunciation only; letters and hyphens only
        entries[word] = phones(pron)
    result = {"_fallback": True,
              "_source": "CMUdict (cmusphinx/cmudict), BSD-2-Clause, Carnegie Mellon University; English words "
                         "German sources do not know, in apptor phones (core/dictionaries/build_english.py)"}
    result.update(sorted(entries.items()))
    json.dump(result, open(out, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(f"{out}: {len(entries)} words")


if __name__ == "__main__":
    main(*sys.argv[1:5])
