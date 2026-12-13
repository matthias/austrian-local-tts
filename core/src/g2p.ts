// Our layer over apptor's letters-to-phonemes step (apptor-tts.js G2P): Austrian readings, abbreviations and
// compounds. Each function wraps the methods of a G2P object; loadApptor (apptor.ts) calls them in that order.

import type { G2P, Unit } from "./apptor-tts.d.ts";

/** A word's listed reading (lexicon, dictionaries, apptor's tables), if any; au: accent 0.5 or more. */
export type Listed = (w: string, au: boolean) => string | undefined;
/** abbreviations-de.json */
export interface AbbreviationLists { _letters?: string; _words?: string }

// Abbreviations (abbreviations-de.json; the rule of flash-voice-fork's g2p_de.py): "_letters" are spelled letter by
// letter (ÖBB, AMS, ORF, VfGH), "_words" read as a word (NATO, UNO, ZIB). One neither lists is spelled if it is 2
// capitals (TV, KI; not a short word such as GO or a Roman numeral), 3 capitals that cannot be said as a syllable and
// are no known word (IBM; not ONE, SKY, UHR), has 2 or more capitals and no vowel (BMW, GmbH), or is 4 to 6 capitals
// that end in 3 consonants (ÖAMTC). For one the "_letters" list names, only our lexicon (own) wins: dictionaries such as
// Wiktionary have entries for GmbH or ÖAMTC that run the letters together. For any other, a reading a list has (lexicon,
// dictionaries, apptor's tables) wins. Each letter is
// a word of its own with a main stress, as they are said (the voice takes its time for a stressed word); J and Q
// Austrian with the accent at 0.5 or more ("je", "kwe"). Any other word in capitals (WIEN, ONE in "Google ONE") goes to
// the model as if only its first letter were a capital: the model drops letters of capitals (ORF -> ɔɾf, USA -> uːsɑː).
// The front of a hyphenated compound comes with its hyphen (ORF-Anfrage: "ORF-") and is judged without it.
const LETTERS: Record<string, string> = {a: "ɑː", b: "b eː", c: "ts eː", d: "d eː", e: "eː", f: "ɛ f", g: "ɡ eː", h: "h ɑː", i: "iː", j: "j ɔ t",
  k: "k ɑː", l: "ɛ l", m: "ɛ m", n: "ɛ n", o: "oː", p: "p eː", q: "k uː", r: "ɛ ɾ", s: "ɛ s", t: "t eː", u: "uː", v: "f aʊ",
  w: "v eː", x: "ɪ k s", y: "y p s ɪ l ɔ n", z: "ts ɛ t", ä: "ɛː", ö: "øː", ü: "yː", ß: "ɛ s ts ɛ t"};
const LETTERS_AUSTRIAN: Record<string, string> = {j: "j eː", q: "k v eː"};
const VOWEL_LETTERS = new Set("aeiouäöüy");
const CAPITALS = /^[A-ZÄÖÜ]+$/;
const NOT_SPELLED = /^(?:[IVX]+|AB|AM|AN|DA|DU|EI|ER|ES|IM|IN|JA|JE|OB|SO|UM|WO|ZU|BE|BY|DO|GO|HI|IS|ME|MY|NO|OF|OH|ON|TO|UP|WE)$/;
// three capitals that can be said as one or two syllables: C a consonant, V a vowel (Y at the start is a consonant)
const C = "[BCDFGHJKLMNPQRSTVWXZ]", V = "[AEIOUÄÖÜY]";
const SYLLABLE = new RegExp(`^(?:(?:Y|${C})(?:${V}(?:${C}|${V}))|${V}(?:${V}${C}|${C}${V})` +
  `|(?:S[CKLMNPTW]|[BDFGKPTW]R|[BCFGKPS]L|[CPST]H|TW|QU|KN)${V}` +
  `|${V}(?:LL|FF|SS|DD|GG|NN|TT|CK|SK|ST|NT|ND|LT|LD|RT|RD|RM|RN|NG|NK|FT|CT|PT|MP|LF|LM|LK|CH|X.?))$`);
export const bareWord = (w: string): string => (w.length > 1 && w.endsWith("-") ? w.slice(0, -1) : w);

export function abbreviations(g2p: G2P, {_letters = "", _words = ""}: AbbreviationLists, known: Set<string>, listed: Listed,
  own: (w: string) => boolean = () => false): void {
  const spell = new Set(_letters.split(" ").filter(Boolean)), asWord = new Set(_words.split(" ").filter(Boolean));
  const word = g2p.word.bind(g2p), words = g2p.words.bind(g2p);
  // -> the letters, each [[phone, stress], ...], or null
  function spelled(w: string, au: boolean): Unit[][] | null {
    if (NOT_SPELLED.test(w) || (spell.has(w) ? own(w) : listed(w, au))) return null;
    const L = [...w];
    if (!spell.has(w)) {
      if (asWord.has(w) || L.length < 2 || L.length > 6 || !L.every((c) => Object.hasOwn(LETTERS, c.toLowerCase()))) return null;
      const capitals = L.filter((c) => c !== c.toLowerCase()).length, vowels = L.map((c) => VOWEL_LETTERS.has(c.toLowerCase()));
      const caps = CAPITALS.test(w);
      const short = caps && (L.length === 2 || (L.length === 3 && !SYLLABLE.test(w) && !known.has(w.toLowerCase())));
      if (!(short || (capitals >= 2 && !vowels.some(Boolean)) || (caps && L.length >= 4 && !vowels.slice(-3).some(Boolean))))
        return null;
    }
    return L.map((c) => {
      const units = ((au && LETTERS_AUSTRIAN[c.toLowerCase()]) || LETTERS[c.toLowerCase()]).split(" ").map((u): Unit => [u, 0]);
      units[units.findIndex(([u]) => "aeiouyøɑɛɪɔ".includes(u[0]))][1] = 1;
      return units;
    });
  }
  g2p.word = async (w: string, au = false) => {
    const bare = bareWord(w), letters = spelled(bare, au);
    if (letters) return letters.flat();
    if ([...bare].length > 1 && CAPITALS.test(bare) && !listed(bare, au))
      w = bare[0] + bare.slice(1).toLowerCase() + w.slice(bare.length);   // the model garbles words in capitals
    return word(w, au);
  };
  g2p.words = async (piece: string, au = false) => {
    const out: Unit[][] = [];
    for (const w of piece.split(" ").filter(Boolean)) {
      const letters = spelled(bareWord(w), au);
      out.push(...(letters || await words(w, au)));
    }
    return out;
  };
}

// Austrian readings after apptor's own (accent 0.5 or more), as Ö1 news readers say them:
//   t s -> ts                Leo writes the affricate at a syllable's end as two phones (Gerichtshof, abends)
//   ts i a -> ts j a         -zial, -ziell, -tiativ, -tion: sozial, Potenzial, Initiative (not ziehen, Ziehung)
//   øː ə n -> øː n           ö, ä or ü + h + en at the end, or + h + er before a vowel: erhöhen, frühen, höhere, nähere
const VOWEL_PHONES = new Set(["a", "ɑ", "ɑː", "ɛ", "ɛː", "eː", "ə", "ɐ", "ɜ", "ɪ", "i", "iː", "ɔ", "oː", "ʊ", "uː", "y", "yː",
  "œ", "øː", "aɪ", "aʊ", "ɔø", "ʊɐ"]);
const GLIDE_BEFORE = new Set(["a", "ɑ", "ɑː", "ɛ", "ɛː", "eː", "ɔ", "oː"]);
function austrianUnits(w: string, units: Unit[]): Unit[] {
  const out: Unit[] = [];
  for (const [u, s] of units) {
    const last = out[out.length - 1];
    if (u === "s" && last?.[0] === "t") out[out.length - 1] = ["ts", Math.max(last[1], s)];
    else out.push([u, s]);
  }
  for (let i = 0; i + 2 < out.length; i++)
    if (out[i][0] === "ts" && (out[i + 1][0] === "i" || (out[i + 1][0] === "iː" && !out[i + 1][1])) && GLIDE_BEFORE.has(out[i + 2][0])) {
      out[i + 2] = [out[i + 2][0], Math.max(out[i + 1][1], out[i + 2][1])];
      out[i + 1] = ["j", 0];
    }
  if (/[äöü]he(?:n$|r[aeiouäöü])/iu.test(w))
    for (let i = 0; i + 2 < out.length; i++)
      if (out[i][0].endsWith("ː") && ["ə", "ɜ", "ɐ"].includes(out[i + 1][0]) && !out[i + 1][1] &&
          ((out[i + 2][0] === "n" && i + 3 === out.length) || (["r", "ɾ"].includes(out[i + 2][0]) && VOWEL_PHONES.has(out[i + 3]?.[0]))))
        out.splice(i + 1, 1);
  return out;
}
export function austrianReadings(g2p: G2P): void {
  const word = g2p.word.bind(g2p);
  g2p.word = async (w: string, au = false) => (au ? austrianUnits(w, await word(w, au)) : word(w, au));
}

// Compounds. A word a dictionary lists is split only where its entry marks a compound (a secondary stress: Kaffeehaus,
// Milchschaum; not Generation). A word no list has (Kaffeehauskultur, Mariahilferstraße) is split into the fewest known
// parts; if only its end is a known word (…straße, …gasse, …dom), the front goes to apptor's model as one piece.
// A part does not end in the s of the next part's st, sp or sch when the split with that s at the next part's start also
// has known parts (Gaza|streifen, not Gazas|treifen; Grün|streifen, not Grünst|reifen; Lohn|steuer, not Lohns|teuer).
// The endings of superlatives (-ster, -esten) are not parts.
// Main stress on the first part, the rest secondary. Austrian (accent 0.5 or more): the parts are handed to the model as
// separate words (Kaffee | haus), so the first part keeps its full length.
/** A word cut into parts: [part, linking letters] (Staat|s|anwalt: ["Staat", "s"], ["Anwalt", ""]). */
type Part = [part: string, link: string];
interface Split { parts: Part[]; links: number; min: number }

export function splitCompounds(g2p: G2P, known: Set<string>): void {
  const word1 = g2p.word1.bind(g2p), words = g2p.words.bind(g2p);
  const entry = (w: string, au: boolean) => (au && g2p.austrian[w]) || g2p.exceptions[w];
  const cap = (w: string) => w[0].toUpperCase() + w.slice(1);
  const isKnown = (w: string) => known.has(w.toLowerCase());
  const SHORT = /^(dom|hof|weg|see|tor|amt|rat|bad|tag|bau|eck|ort|zug|bus|bahn)$/i;   // 3-letter last parts allowed
  const SUFFIX = /^(innen|heit|keit|schaft|chen|lein|ling|ungen|nisse|lich|isch|bar|sam|haft|los|lose|losen|ende|end|erin|erinnen|ation|ationen|ismus|ität|ster|sten|stem|stes|ester|esten|estem|estes)$/i;
  const LINKS = ["", "s", "n", "en", "es"];
  // a number word as apptor's number rules write it (sechsundzwanzig, dreihundertvierzig, einunddreißigsten): split into
  // its numbers (zwei|tausend|vier|und|zwanzig), not by the dictionaries (sech|sund|zwanzig), and said as one word, no
  // pause between the parts. Whole, the model misreads long ones (zweitausendvierundzwanzig: "v iː r").
  const NUMBER = /^(?:ein|eins|zwei|drei|vier|fünf|sech|sechs|sieb|sieben|acht|neun|zehn|elf|zwölf|zwanzig|ßig|zig|hundert|tausend|und)+(?:s?te[mnrs]?)?$/i;
  const NUMBER_PART = /zwanzig|dreißig|(?:vier|fünf|sech|sieb|acht|neun)zig|(?:drei|vier|fünf|sech|sieb|acht|neun)zehn|hundert|tausend|eins|ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf|und/iy;
  function numberParts(w: string): Part[] {
    const parts: Part[] = [];
    let m;
    for (NUMBER_PART.lastIndex = 0; (m = NUMBER_PART.exec(w));) parts.push([m[0], ""]);
    const rest = w.slice(NUMBER_PART.lastIndex || parts.reduce((n, [p]) => n + p.length, 0));
    if (!parts.length || (rest && !/^s?te[mnrs]?$/i.test(rest))) return [[w, ""]];
    parts[parts.length - 1][0] += rest;
    return parts;
  }
  // the end of head that is the s of tail's st, sp or sch (Gazas|treifen: "s"; Grünst|reifen: "st"), else ""
  const takenS = (head: string, tail: string) => /s$/i.test(head) && /^(?:t|p|ch)/i.test(tail) ? head.slice(-1)
    : /s[tp]$/i.test(head) && /^[rl]/i.test(tail) ? head.slice(-2) : /sch$/i.test(head) && /^[lmnw]/i.test(tail) ? head.slice(-3) : "";
  const memo = new Map<string, Split | null>();
  // the best split of w into known parts: fewest parts, then without linking letters, then the most even
  function best(w: string, last: boolean): Split | null {
    const key = w + (last ? "|" : "");
    if (memo.has(key)) return memo.get(key) ?? null;
    let out: Split | null = null;
    if (isKnown(w) && (w.length >= 4 || (last && SHORT.test(w)))) out = {parts: [[w, ""]], links: 0, min: w.length};
    else {
      const L = [...w];
      for (const [rank, link] of LINKS.entries())
        for (let i = L.length - 3; i >= 4 + link.length; i--) {
          const head = L.slice(0, i).join(""), tail = L.slice(i).join("");
          if ((link && !head.endsWith(link)) || SUFFIX.test(tail)) continue;
          // a short last part that is a linking s and a short word (Arbeit|stag): the s links (Arbeits|tag)
          if (!link && L.length - i <= 4 && /^s/i.test(tail) && SHORT.test(tail.slice(1))) continue;
          const h = link ? head.slice(0, -link.length) : head;
          if (h.length < 4 || !isKnown(h)) continue;
          const s = link ? "" : takenS(h, tail);
          if (s && h.length - s.length >= 4 && isKnown(h.slice(0, -s.length)) && best(cap(s + tail), true)) continue;
          const rest = best(cap(tail), true);
          if (!rest) continue;
          const c: Split = {parts: [[h, link], ...rest.parts], links: rest.links + (rank ? 1 : 0), min: Math.min(h.length, rest.min)};
          if (!out || c.parts.length < out.parts.length || (c.parts.length === out.parts.length &&
              (c.links < out.links || (c.links === out.links && c.min >= out.min)))) out = c;
        }
    }
    memo.set(key, out);
    return out;
  }
  // -> [[part, link], ...] (one element: no split)
  function split(w: string, au: boolean): Part[] {
    const L = [...w];
    if (NUMBER.test(w)) return numberParts(w);
    if (L.length < 8) return [[w, ""]];
    const e = entry(w, au);
    if (e) {                                             // listed: only a marked compound, into known parts
      if (!e.includes("ˌ")) return [[w, ""]];
      memo.delete(w); known.delete(w.toLowerCase());     // its parts, not the word itself
      const b = best(w, false); known.add(w.toLowerCase()); memo.clear();
      return b && b.parts.length > 1 ? b.parts : [[w, ""]];
    }
    if (isKnown(w)) return [[w, ""]];                    // known, no entry: eSpeak NG already reads it right
    // -er of a place (Mariahilfer, Landstraßer): the place, then the ending
    if (/er$/.test(w)) for (const [stem, link] of [[w.slice(0, -2), "er"], [w.slice(0, -1), "r"]] as Part[])
      if (stem.length >= 4 && (isKnown(stem) || best(stem, false))) return [[stem, link]];
    const b = best(w, false);
    if (b && b.parts.length === 2) return b.parts;
    // unknown front + the longest known end; it beats a split into 3 or more parts when that end has 5+ letters
    // (Mariahilfer|straße, not Mariahilf|erst|raße)
    for (let i = 4; i <= L.length - 3; i++) {
      const tail = cap(L.slice(i).join(""));
      if (!isKnown(tail) || SUFFIX.test(tail) || !(tail.length >= 4 || SHORT.test(tail))) continue;
      if (b && tail.length < 5) break;
      return [[L.slice(0, i).join(""), ""], [tail, ""]];
    }
    return b ? b.parts : [[w, ""]];
  }
  const LINK: Record<string, Unit[]> = {"": [], s: [["s", 0]], n: [["n", 0]], en: [["ə", 0], ["n", 0]], es: [["ə", 0], ["s", 0]], er: [["ɜ", 0]], r: []};
  async function units(parts: Part[], au: boolean, word: (w: string, au: boolean) => Promise<Unit[]>): Promise<Unit[][]> {
    const out: Unit[][] = [];
    for (const [k, [part, link]] of parts.entries()) {
      const u = (await word(k ? cap(part) : part, au)).map(([x, s]): Unit => [x, k && s === 1 ? 2 : s]);
      if (link === "r" && u.length && u[u.length - 1][0] === "ə") u[u.length - 1] = ["ɜ", 0];   // Landstraße + r
      if (link === "s" && u.length && u[u.length - 1][0] === "t") { u[u.length - 1] = ["ts", u[u.length - 1][1]]; out.push(u); continue; }   // Staat + s
      out.push([...u, ...LINK[link]]);
    }
    return out;
  }
  g2p.words = async (piece: string, au = false) => {
    if (!au) return words(piece, au);
    const out: Unit[][] = [];
    for (const w of piece.split(" ").filter(Boolean)) {
      // each part split again where it is itself a marked compound (Kaffeehaus|kultur -> Kaffee|haus|kultur)
      const parts = split(w, au).flatMap(([part, link], k): Part[] => {
        const sub = split(k ? cap(part) : part, au);
        if (sub.length < 2 && !sub[0][1]) return [[part, link]];
        if (link) sub[sub.length - 1] = [sub[sub.length - 1][0], link];
        return sub;
      });
      const split2 = parts.length > 1 || parts[0][1];
      const u = split2 ? await units(parts, au, (x: string, a: boolean) => g2p.word(x, a)) : await words(w, au);
      out.push(...(split2 && NUMBER.test(w) ? [u.flat()] : u));
    }
    return out;
  };
  g2p.word1 = async (w: string, au = false) => {                 // Hochdeutsch: one word, parts joined
    if (au || entry(w, au) || g2p.cache.has(w)) return word1(w, au);
    const parts = split(w, au);
    if (parts.length < 2 && !parts[0][1]) return word1(w, au);
    const out = (await units(parts, au, word1)).flat();
    g2p.cache.set(w, out);
    return out;
  };
}
