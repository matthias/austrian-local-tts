"""Abbreviations for core/src/g2p.ts (abbreviations; Swift: G2P.swift): which are spelled letter by letter (ÖBB, AMS,
ORF) and which are read as a word (NATO, UNO, WIFO). From flash-voice-fork's script of the same name. From the German Wiktionary extract of kaikki.org (CC BY-SA 4.0): an abbreviation
whose pronunciation has a vowel for every letter is spelled, any other is a word. Abbreviations Wiktionary gives no
pronunciation for (or does not have) and that the rule in apptor.ts would get wrong are listed here by hand. A spelled
one that is also a German word in capitals (AM, IN, BUND, TOP: a word of core/models/wiktionary-de.json or its "_known")
is left out.

    PYTHONPATH=core/dictionaries python core/dictionaries/build_abbreviations.py de-wiktionary.jsonl.gz \
        core/models/apptor/apptor-tiny-tts-at.json core/models/wiktionary-de.json core/data/abbreviations-de.json
"""
import gzip
import json
import re
import sys

from build_austrian import VOWELS, convert

# Austria, by hand
LETTERS = ("AMS ORF ÖBB ÖVP SPÖ FPÖ KPÖ ÖGB ÖAMTC ARBÖ WKO WKÖ ÖFB ÖSV ÖBAG OMV ÖNB OeNB VfGH VwGH OGH BVwG WKStA ASVG "
           "ÖGK SVS PVA BMI BMF HTL AHS BHS NMS FH TU WU AKH LKH AUA EVN UVP ÖH ÖAW ÖBf "
           "EU USA UN US EZB IWF WHO BIP LKW Lkw PKW Pkw GmbH KMU SMS SOS USB HBO SAP IBM DHL").split()
WORDS = ("UNO NATO APA ZIB NEOS ASFINAG WIFO BAWAG VOEST AUVA ÖAMTC-Karte UNESCO UNICEF OPEC FIFA UEFA NASA ISO DIN "
         "TÜV UFO GAU PISA IKEA ORF-Zentrum AGES GIS ELGA FACC STRABAG PORR ÖNORM").split()
WORDS = [w for w in WORDS if "-" not in w]
SHAPE = re.compile(r"[A-ZÄÖÜ][A-Za-zÄÖÜäöü]{1,5}")


def main(source, model, known, target):
    symbols = set(json.load(open(model, encoding="utf-8"))["symbols"])
    letters, words = set(), set()
    with gzip.open(source, "rt", encoding="utf-8") as f:
        for line in f:
            d = json.loads(line)
            w = d.get("word", "")
            if d.get("lang_code") != "de" or d.get("pos") != "abbrev" or not SHAPE.fullmatch(w) or sum(c.isupper() for c in w) < 2:
                continue
            for s in d.get("sounds", []):
                phones = convert(s.get("ipa", ""), symbols) if "ipa" in s else None
                if phones:
                    vowels = sum(u.rstrip("ˈˌ") in VOWELS for u in phones.split())
                    (letters if vowels >= len(w) else words).add(w)
                    break
    table = json.load(open(known, encoding="utf-8"))
    known = {w.lower() for w in table["_known"].split()} | {w.lower() for w in table if not w.startswith("_")}
    letters = ({w for w in letters if w.lower() not in known} - set(WORDS)) | set(LETTERS)
    words = (words - set(LETTERS)) | set(WORDS)
    out = {"_": "Abbreviations: \"_letters\" are spelled letter by letter, \"_words\" are read as a word. From the "
                "pronunciations of German Wiktionary (kaikki.org extract, CC BY-SA 4.0) and a hand list for Austria; "
                "core/dictionaries/build_abbreviations.py. Read by core/src/g2p.ts abbreviations and Swift G2P.swift.",
           "_letters": " ".join(sorted(letters)), "_words": " ".join(sorted(words))}
    with open(target, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(len(letters), "spelled,", len(words), "read as a word ->", target)


if __name__ == "__main__":
    main(*sys.argv[1:5])
