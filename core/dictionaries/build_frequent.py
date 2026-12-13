"""The frequent part of the Wiktionary dictionary: the widget's default, small enough to load on every site.

Keeps the entries of core/models/wiktionary-de.json (build_dictionary.py) for the most frequent words by wordfreq
(German, words of news, books, subtitles and the web; MIT licence, data CC BY-SA 4.0), and all of "_known", the words
the compound split takes as parts. The 50,000 kept entries cover 97% of the frequency of all of Wiktionary's entries:
3.3 MB instead of 27.7 MB (1 MB gzipped). Output core/models/wiktionary-frequent-de.json, same format.

  python3 -m venv core/dictionaries/.venv && core/dictionaries/.venv/bin/pip install wordfreq
  core/dictionaries/.venv/bin/python core/dictionaries/build_frequent.py core/models/wiktionary-de.json \
      core/models/wiktionary-frequent-de.json [50000]

An entry's frequency is that of its word in lower case ("dem-", the front of a hyphenated compound, counts as "dem");
equal ones keep Wiktionary's order.
"""
import json, sys
from wordfreq import word_frequency

source, out = sys.argv[1], sys.argv[2]
keep = int(sys.argv[3]) if len(sys.argv) > 3 else 50000
d = json.load(open(source, encoding="utf-8"))
words = [w for w in d if not w.startswith("_")]
freq = {w: word_frequency((w[:-1] if len(w) > 1 and w.endswith("-") else w).lower(), "de") for w in words}
kept = set(sorted(words, key=lambda w: -freq[w])[:keep])
cut = {w: d[w] for w in words if w in kept}
cut.update({k: v for k, v in d.items() if k.startswith("_")})
with open(out, "w", encoding="utf-8") as f:
    json.dump(cut, f, ensure_ascii=False, separators=(",", ":"))
total = sum(freq.values())
print(f"{len(cut) - sum(k.startswith('_') for k in cut)} of {len(words)} entries, "
      f"{sum(freq[w] for w in kept) / total:.2%} of their frequency -> {out}")
