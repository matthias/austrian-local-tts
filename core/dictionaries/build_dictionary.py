"""Pronunciation dictionary for apptor-tiny-tts-at from German Wiktionary (kaikki.org extract of de.wiktionary).

Wiktionary IPA is turned into apptor's phoneme units (eSpeak NG notation, which apptor's letters-to-phonemes model
imitates). Kept: words of 2+ syllables whose Wiktionary pronunciation differs from eSpeak NG's. Output
core/models/wiktionary-de.json ({word: "phones"}), read by <tts-reader dictionary="models/wiktionary-de.json">.

Licence of the output: Wiktionary content, CC BY-SA 4.0 (attribute Wiktionary; share alike).

  curl -L -o de-wiktionary.jsonl.gz https://kaikki.org/dewiktionary/Deutsch/kaikki.org-dictionary-Deutsch.jsonl.gz
  Needs a checkout of https://github.com/marselnenaj/tiny-voca-de (tiny_voca.text_de, eSpeak NG) on PYTHONPATH:
  python core/dictionaries/build_dictionary.py de-wiktionary.jsonl.gz \
      core/models/apptor/apptor-tiny-tts-at.json core/models/wiktionary-de.json
"""
import gzip, json, re, sys, unicodedata
from tiny_voca.text_de import espeak_ipa_many

SYMS = set(json.load(open(sys.argv[2]))["symbols"])
VOW = {'a','aɪ','aʊ','eː','i','iː','oː','uː','y','yː','øː','œ','ɐ','ɑ','ɑː','ɔ','ɔø','ə','ɛ','ɛː','ɜ','ɪ','ʊ','ʊɐ'}
# longest match first: Wiktionary IPA -> apptor/eSpeak-style units
MAP = [('t͡s','ts'),('t͡ʃ','tʃ'),('p͡f','pf'),('d͡ʒ','dʒ'),('d͡z','ts'),('ts','ts'),('tʃ','tʃ'),('pf','pf'),('dʒ','dʒ'),
 ('aɪ̯','aɪ'),('aɪ','aɪ'),('aʊ̯','aʊ'),('aʊ','aʊ'),('ɔʏ̯','ɔø'),('ɔɪ̯','ɔø'),('ɔʏ','ɔø'),('ɔɪ','ɔø'),
 ('ʊɐ̯','ʊɐ'),('ɐ̯','ɾ'),('aː','ɑː'),('ɑː','ɑː'),('ɑ̃ː','ɑː ŋ'),('ɑ̃','ɑː ŋ'),('ãː','ɑː ŋ'),('ã','ɑː ŋ'),('ɛ̃ː','ɛː ŋ'),('ɛ̃','ɛː ŋ'),
 ('ɔ̃ː','oː ŋ'),('ɔ̃','oː ŋ'),('õ','oː ŋ'),('œ̃','œ ŋ'),
 ('eː','eː'),('ɛː','ɛː'),('iː','iː'),('oː','oː'),('uː','uː'),('yː','yː'),('øː','øː'),
 ('n̩','ə n'),('l̩','ə l'),('m̩','ə m'),('ŋ̍','ə ŋ'),('ɐ','ɐ'),
 ('a','a'),('e','eː'),('ɛ','ɛ'),('i','i'),('ɪ','ɪ'),('o','oː'),('ɔ','ɔ'),('u','uː'),('ʊ','ʊ'),('y','y'),('ʏ','y'),('ø','øː'),('œ','œ'),('ə','ə'),('ɑ','a'),
 ('b','b'),('d','d'),('f','f'),('ɡ','ɡ'),('g','ɡ'),('h','h'),('j','j'),('k','k'),('l','l'),('m','m'),('n','n'),('ŋ','ŋ'),('p','p'),
 ('ʁ','r'),('r','r'),('ʀ','r'),('ɾ','r'),('s','s'),('ʃ','ʃ'),('t','t'),('v','v'),('w','v'),('x','x'),('χ','x'),('ç','ç'),('z','z'),('ʒ','ʒ'),
 ('ʔ',''),('ˈ','ˈ'),('ˌ','ˌ'),('.',''),('‿',''),('ˑ',''),('̯',''),('̥',''),('̊',''),('͡',''),('ʰ','')]
MAP.sort(key=lambda p: -len(p[0]))
def convert(ipa):
    s = unicodedata.normalize('NFC', ipa.strip().strip('[]/').split(',')[0].strip())
    if not s or '…' in s or ' ' in s: return None
    out, i = [], 0
    while i < len(s):
        for k, v in MAP:
            if s.startswith(k, i):
                out += v.split() if v else []; i += len(k); break
        else: return None
    units, pend = [], ''
    for u in out:
        if u in ('ˈ','ˌ'): pend = u if (pend != 'ˈ') else pend; continue
        if u not in SYMS: return None
        if u in VOW and pend: units.append(u + pend); pend = ''
        else: units.append(u)
    # final -er: Wiktionary ɐ, eSpeak/apptor ɜ ; r after a vowel at the end of a syllable stays r
    units = [('ɜ' + u[1:]) if u.startswith('ɐ') and (k == len(units) - 1 or units[k+1].rstrip('ˈˌ') not in VOW) and k > 0 and units[k-1].rstrip('ˈˌ') not in VOW else u for k, u in enumerate(units)]
    # r after a vowel, before a consonant or at the end: eSpeak's ɾ
    for k, u in enumerate(units):
        if u == 'r' and k > 0 and units[k-1] in ('p', 't', 'k', 'b', 'd', 'ɡ'): units[k] = 'ɾ'
        elif u == 'r' and k > 0 and units[k-1].rstrip('ˈˌ') in VOW and (k == len(units)-1 or units[k+1].rstrip('ˈˌ') not in VOW): units[k] = 'ɾ'
    if not any(u.endswith('ˈ') for u in units):
        for k, u in enumerate(units):
            if u.rstrip('ˌ') in VOW: units[k] = u.rstrip('ˌ') + 'ˈ'; break
    return ' '.join(units)
def syllables(units): return sum(u.rstrip('ˈˌ') in VOW for u in units.split())

def es_units(s):
    out, pend = [], ''
    for p in s.split('_'):
        p = p.replace('ʏ','y')
        if not p: continue
        st = 'ˈ' if 'ˈ' in p else 'ˌ' if 'ˌ' in p else ''
        p = p.replace('ˈ','').replace('ˌ','')
        if not p: pend = st; continue
        st = st or pend; pend = ''
        out.append(p + st if (p in VOW and st) else p)
    return ' '.join(out)

def main(src, dest):
    words = {}
    with gzip.open(src, "rt") as f:
        for line in f:
            d = json.loads(line); w = d.get("word")
            for s in d.get("sounds", []):
                if "ipa" in s and "…" not in s["ipa"]:
                    e = words.setdefault(w, {"pos": set(), "ipa": []}); e["pos"].add(d.get("pos")); e["ipa"].append(s["ipa"])
    rows = []
    for w, v in words.items():
        if not re.fullmatch(r"[A-Za-zÄÖÜäöüßéèàçñ\-]+", w) or len(w) < 4: continue
        if w[0].isupper() and w.lower() in words and not v["pos"] & {"noun", "name"}: continue
        de = next((c for c in map(convert, v["ipa"]) if c), None)   # the first usable variant
        if de and syllables(de) >= 2: rows.append((w, de))
    es = []
    for k in range(0, len(rows), 5000): es += espeak_ipa_many([w for w, _ in rows[k:k + 5000]])
    out = {w: de for (w, de), e in zip(rows, es) if es_units(e) != de}
    # words without an entry (eSpeak NG already reads them right), 3-9 letters: compound parts for the splitter
    out["_known"] = " ".join(w for w, v in words.items() if w not in out and re.fullmatch(r"[A-Za-zÄÖÜäöüß]+", w)
                             and 3 <= len(w) <= 9 and v["pos"] & {"noun", "adj", "verb"})
    json.dump(out, open(dest, "w"), ensure_ascii=False, separators=(",", ":"))
    print(f"{len(words)} Wiktionary words, {len(rows)} with 2+ syllables, {len(out) - 1} differ from eSpeak NG -> {dest}")

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[3])
