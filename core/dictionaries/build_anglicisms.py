"""Anglicisms for apptor-tiny-tts-at: the part of the Wiktionary dictionary (build_dictionary.py, 28 MB) whose words
German Wiktionary marks as coming from English (Server, App, Widget, Cookie, Browser, Button, Podcast, ...), with
their inflected forms. About 5,000 words, 0.2 MB: small enough to load by default, where the whole Wiktionary
dictionary is not. Licence of the output: Wiktionary content, CC BY-SA 4.0.

  python3 core/dictionaries/build_anglicisms.py de-wiktionary.jsonl.gz core/models/wiktionary-de.json core/models/anglicisms-de.json
"""
import gzip, json, re, sys

SUFFIXES = ["", "s", "n", "en", "e", "es", "er", "ern", "ns", "st", "t", "te", "ten", "et"]


def main(kaikki, wiktionary, out):
    english = set()
    for line in gzip.open(kaikki, "rt", encoding="utf-8"):
        d = json.loads(line)
        if d.get("lang_code") != "de" or not any("ipa" in s for s in d.get("sounds") or []):
            continue
        origin = json.dumps([d.get("etymology_texts"), d.get("etymology_links"), d.get("categories")], ensure_ascii=False)
        if re.search(r"[Ee]nglisch|Anglizismus", origin):
            english.add(d["word"])
    entries = {}
    for w, phones in json.load(open(wiktionary, encoding="utf-8")).items():
        if not w.startswith("_") and any((w[:len(w) - len(s)] if s else w) in english for s in SUFFIXES if w.endswith(s)):
            entries[w] = phones
    result = {"_source": "German Wiktionary (kaikki.org extract), CC BY-SA 4.0: words of English origin "
                         "(core/dictionaries/build_anglicisms.py)"}
    result.update(sorted(entries.items()))
    json.dump(result, open(out, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print(f"{out}: {len(entries)} words")


if __name__ == "__main__":
    main(*sys.argv[1:4])
