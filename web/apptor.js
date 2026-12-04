// apptor-tiny-tts-at (https://huggingface.co/apptor/apptor-tiny-tts-at, v0.2, Apache-2.0; its Vocos: MIT) in the
// demo's worker. The front end (numbers, dates, letters-to-phonemes model, Austrian readings) and the synthesis steps
// are apptor's own web/apptor-tts.js, fetched by build.sh into vendor/apptor/. This file only loads the files
// through the demo's cache and runs Voice.speak's loop piece by piece, so every piece can be timed and played at once.

const APPTOR = "vendor/apptor/apptor-tts.js";

/** download(path, label) -> bytes (cached); json(path) -> object. ep / vocosEp: "webgpu" | "wasm". */
export async function loadApptor({ort, base, download, json, status, ep, vocosEp, vocos: withVocos, lexicon = {}, dictionaries = []}) {
  const {G2P, makeFrontEnd, Voice, trimTail, cardinal, ordinal} = await import(new URL(APPTOR, base).href);
  const dir = "models/apptor/";
  const [F, exceptions, austrian, abbreviationLists, g2pMeta, meta, g2pBytes, ttsBytes, vocosBytes] = await Promise.all([
    json(dir + "frontend-de.json"), json(dir + "exceptions-de.json"), json(dir + "austrian-de.json"),
    json("abbreviations-de.json"),
    json(dir + "apptor-g2p-de.json"), json(dir + "apptor-tiny-tts-at.json"),
    download(dir + "apptor-g2p-de.onnx", "Lade apptor-G2P"),
    download(dir + "apptor-tiny-tts-at.onnx", "Lade apptor-tiny-tts-at"),
    withVocos ? download(dir + "apptor-vocos-de.int8.onnx", "Lade apptor-Vocos") : null,
  ]);
  const options = (e) => ({executionProviders: [e], graphOptimizationLevel: "all", logSeverityLevel: 3});
  status("Starte apptor-tiny-tts-at");
  // The G2P model runs once per new word, on tiny inputs: always on the CPU (WASM).
  // Dictionaries (scripts/build_dictionary.py: Wiktionary; scripts/build_leo.py: Leo, "_austrian"): a plain one goes over
  // apptor's exceptions, an Austrian one under apptor's own Austrian readings (accent 0.5 or more). lexicon wins in both.
  // A "_fallback" one (scripts/build_english.py: English words from CMUdict, lower case) comes last, before the
  // letters-to-phonemes model, matched in any case (WordPress -> wordpress); its words are not known German words.
  const plain = {}, at = {}, known = new Set(), english = {};
  for (const d of await dictionaries) {
    if (d._fallback) { for (const [w, phones] of Object.entries(d)) if (!w.startsWith("_")) english[w] = phones; continue; }
    const into = d._austrian ? at : plain;
    for (const w of (d._known || "").split(" ")) if (w) known.add(w.toLowerCase());
    for (const [w, phones] of Object.entries(d)) if (!w.startsWith("_")) {
      into[w] = phones; known.add(w.toLowerCase());
      if (w === w.toLowerCase()) into[w[0].toUpperCase() + w.slice(1)] ??= phones;   // Leo: lower case only
    }
  }
  // The front of a hyphenated compound comes with its hyphen (ORF-Anfrage, UNO-Mission: "ORF-", "UNO-") and is looked
  // up without it.
  const merged = {...exceptions, ...plain, ...lexicon};
  const lookup = new Proxy(merged, {get: (t, w) => {
    if (typeof w !== "string") return t[w];
    const bare = bareWord(w);
    return t[w] ?? t[bare] ?? (Object.hasOwn(english, bare.toLowerCase()) ? english[bare.toLowerCase()] : undefined);
  }});
  const austrianTable = {...at, ...austrian, ...lexicon};
  const g2p = new G2P(ort, await ort.InferenceSession.create(g2pBytes, options("wasm")), g2pMeta, lookup, austrianTable);
  austrianReadings(g2p);
  if (known.size) splitCompounds(g2p, known);
  abbreviations(g2p, abbreviationLists, known, (w, au) => (au && austrianTable[w]) || merged[w]);
  const voice = new Voice(ort, await ort.InferenceSession.create(ttsBytes, options(ep)), meta, makeFrontEnd(F, g2p));
  if (vocosBytes) { status("Starte apptor-Vocos"); voice.setVocos(await ort.InferenceSession.create(vocosBytes, options(vocosEp))); }
  return new ApptorModel(ort, voice, meta, trimTail, (text, au) => spokenDates(text, au, cardinal, ordinal));
}

// Dates as they are said, before apptor's front end sees them (it reads "3. März 2024" as "dritte März
// zweitausendvierundzwanzig" and does not know 3.3.2024):
//   3. März            -> dritter März     (after der: dritte; after den, am, vom, bis, ab, seit ...: dritten)
//   3.3.2024, 03.03.   -> the same with the month's name (Austrian: Jänner)
//   2010 to 2099       -> zwanzig vierundzwanzig, when it is a year: after a month, or not followed by a noun or a unit
// and other ordinals (apptor reads "der 2. Bezirk" as "zwei"), with the ending the words before and after call for:
//   der 2. Bezirk -> zweite; im 19. Jahrhundert, in der 2. Reihe -> -n; 2. Bezirk -> zweiter; 2. Reihe -> zweite;
//   2. Kapitel -> zweites; am 2. und 3. Tag -> the same ending again. A number that opens a sentence ("1. Kaffee
//   bestellen") is a list number and stays.
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const MONTH = "(?:" + [...MONTHS, "Jänner", "Feber"].join("|") + ")";
const N_FORM = /(?:^|[\s(])(?:den|dem|des|am|vom|zum|beim|bis|ab|seit|vor|nach|von|mit|zu|und|oder)\s+$/iu;
// Roman numerals (I to XXXIX, written with I, V and X):
//   Franz Joseph I. -> Franz Joseph der erste; unter Karl VI. -> dem sechsten; für Ludwig XIV. -> den vierzehnten;
//   Elisabeth II. -> die zweite; Karls VI. -> des sechsten
//   im XX. Jahrhundert, der II. Weltkrieg, I. Bezirk -> like 20., 2., 1. (the ordinal rules below)
//   Kapitel IV, Band II, Teil III -> vier, zwei, drei
// Vitamin C, Plan B, Generation X and the like are letters, not numbers.
const ROMAN = "(?=[IVX])X{0,3}(?:IX|IV|V?I{0,3})";
const roman = (r) => [...r].reduce((sum, c, i, a) => { const v = {I: 1, V: 5, X: 10}[c], n = {I: 1, V: 5, X: 10}[a[i + 1]] || 0; return sum + (v < n ? -v : v); }, 0);
const NUMBERED = /^(?:Kapitel|Band|Teil|Anhang|Abschnitt|Artikel|Art|Abs|Phase|Stufe|Akt|Szene|Buch|Klasse|Kategorie|Liga|Quartal|Titel|Tafel|Abbildung|Abb|Tabelle|Folge|Staffel|Runde|Nummer|Nr|Punkt|Weltkrieg|Halle|Block|Zone|Gruppe|Typ|Modell|Variante|Serie|Stadion|Terminal)$/u;
const LETTERED = /^(?:Vitamin|Plan|Generation|Faktor|Hepatitis|Mister|Malcolm|Professor|Dr|Linie|Team|Seite|Tor|Stiege|Tür|Top)$/u;
const FUNCTION = /^(?:Der|Die|Das|Den|Dem|Des|Im|Am|Zum|Zur|Vom|Beim|Ins|Ein|Eine|Einem|Einen|Einer|In|An|Auf|Und|Oder|Bis|Seit|Nach|Vor|Von|Mit|Für|Unter|Über)$/u;
const QUEEN = /^(?:Elisabeth|Elizabeth|Maria|Theresia|Katharina|Anna|Viktoria|Victoria|Margarethe|Margrethe|Isabella|Sophie|Zita|Beatrix|Wilhelmina|Juliana|Christina)$/u;
const S_NAME = /^(?:Franz|Hans|Klaus|Nikolaus|Matthias|Thomas|Andreas|Tobias|Elias|Jonas|Lukas|Markus|Pius|Julius|Augustus|Claudius|Franziskus|Johannes|Paulus|Alois|Louis|Charles|James|Max|Felix|Fritz|Heinz)$/u;
const either = (words) => words.split("|").map((w) => `[${w[0].toUpperCase()}${w[0]}]${w.slice(1)}`).join("|");
const governs = (preps) => new RegExp(`(?:^|[\\s(])(?:${either(preps)})\\s+(?:(?:Kaiser|König|Papst|Kaiserin|Königin|Zar|Herzog|Erzherzog|Fürst|Prinz)\\s+)?(?:\\p{Lu}[\\p{L}-]+\\s+){1,3}$`, "u");
const CASE_DATIVE = governs("unter|von|vom|mit|bei|nach|zu|seit|vor|neben|aus|zwischen"), CASE_ACCUSATIVE = governs("für|gegen|durch|ohne|um|bis");
function spokenRomans(text, cardinal, ordinal) {
  // a ruler's number: a name, then the numeral with its dot
  text = text.replace(new RegExp(`(?<=(\\p{Lu}[\\p{L}-]+)) (${ROMAN})\\.(?![\\p{L}\\d])(\\s+\\p{Ll})?`, "gu"), (all, name, r, lower, at, whole) => {
    if (NUMBERED.test(name) || LETTERED.test(name) || FUNCTION.test(name)) return all;
    const run = whole.slice(0, at) + " ";                                   // ... preposition, title, names
    const she = QUEEN.test(name), genitive = /s$/u.test(name) && !S_NAME.test(name) && !she;
    const dative = CASE_DATIVE.test(run), accusative = CASE_ACCUSATIVE.test(run);
    const [article, ending] = genitive ? ["des", "n"] : dative ? [she ? "der" : "dem", "n"] : accusative ? [she ? "die" : "den", she ? "" : "n"] : [she ? "die" : "der", ""];
    return ` ${article} ${ordinal(roman(r))}${ending}${lower ?? "."}`;
  });
  // an ordinal before a noun (II. Weltkrieg): hand it on as 2.
  text = text.replace(new RegExp(`(?<![\\p{L}\\d.])(${ROMAN})\\.(?=\\s+\\p{L})`, "gu"), (all, r, at, whole) => {
    const before = whole.slice(0, at).trimEnd(), word = before.match(/[\p{L}-]+$/u)?.[0] ?? "";
    return LETTERED.test(word) || NUMBERED.test(word) ? all : `${roman(r)}.`;
  });
  // a number after Kapitel, Band, Teil ...
  return text.replace(new RegExp(`(?<=(\\p{Lu}\\p{L}+)\\.?) (${ROMAN})(?![\\p{L}\\d])`, "gu"), (all, noun, r) => NUMBERED.test(noun) ? ` ${cardinal(roman(r))}` : all);
}

const PREP = "in|an|auf|aus|bei|mit|nach|von|zu|seit|vor|hinter|über|unter|neben|zwischen|während|wegen|ab|bis|für|um|durch|gegen|ohne";
const ENDING = [                                                   // by the words before the number
  [new RegExp(`(?:^|[\\s(])(?:${PREP})\\s+(?:der|den|dem|des|einer|einem|einen|eines)\\s+$`, "iu"), "n"],
  [/(?:^|[\s(])(?:den|dem|des|im|am|vom|zum|zur|beim|einem|einen|einer|eines|jedem|jeden|diesem|diesen|ihrem|ihren|seinem|seinen|meinem|meinen|unserem|unseren)\s+$/iu, "n"],
  [/(?:^|[\s(])(?:der|die|das|ins|ans|aufs|eine|diese|jede|ihre|seine|meine|unsere)\s+$/iu, ""],
  [/(?:^|[\s(])(?:ein|sein|ihr|mein|kein|unser)\s+$/iu, "r"],
];
const AGAIN = /(?:^|\s)(?:und|oder|bis|sowie)\s+$/iu;
const FEMININE = /(?:e|ung|heit|keit|schaft|ion|tät|ik|ur|in|ei)$/u;
const NEUTER = /(?:chen|lein|ment|um|tel)$|^(?:Jahr|Jahrhundert|Jahrzehnt|Mal|Kind|Haus|Buch|Quartal|Semester|Stockwerk|Obergeschoss|Obergeschoß|Geschoss|Geschoß|Kapitel|Spiel|Tor|Lied|Bild|Zimmer|Gebot|Reich|Programm|Konzert|Stück)$/u;
const STARTER = /^(?:Dann|Danach|Der|Die|Das|Er|Sie|Es|Wir|Ich|Und|Aber|Doch|Dort|Hier|Im|In|Am|Ein|Eine|Man|Später|Heute|Seit|Nach|Vor|Bei|Mit|Für|Wenn|Als|Da|So|Auch|Nur|Noch|Zum|Zur|Von|Auf|An|Aus|Um|Wer|Was|Wie|Wo|Diese|Dieser|Dieses|Jetzt|Damit|Dabei|Dazu)$/u;
function spokenOrdinals(text, ordinal) {
  let last = "r";
  return text.replace(/(?<![\d.,\p{L}])(\d{1,3})\.(?=\s+(\p{L}+))/gu, (all, n, next, at, whole) => {
    const before = whole.slice(0, at);
    if (+n < 1 || !before.trim() || /[.!?…]\s*$/u.test(before)) return all;          // a list number or a new sentence
    let ending = ENDING.find(([re]) => re.test(before))?.[1];
    if (ending === undefined && AGAIN.test(before)) ending = last;
    if (ending === undefined) {
      if (STARTER.test(next)) return all;                                              // "Er war 12. Dann ..."
      ending = /^\p{Lu}/u.test(next) ? (NEUTER.test(next) ? "s" : FEMININE.test(next) ? "" : "r") : "r";
    }
    else if (/^\p{Lu}/u.test(next)) {
      if (ending === "r" && NEUTER.test(next)) ending = "s";                           // sein 1. Tor -> erstes
      if (ending === "" && /(?:^|[\s(])der\s+$/iu.test(before) && FEMININE.test(next) && !NEUTER.test(next)) ending = "n";   // der 4. Runde
    }
    last = ending;
    return ordinal(+n) + ending;
  });
}

// amounts as apptor's front end reads them ("42,50 €" -> zweiundvierzig Euro fünfzig): EUR after the number becomes €,
// € or EUR before it moves behind it, 42,- € loses its dash, 1.234,50 € its thousands dots, 0,50 € is fünfzig Cent
// Abbreviations (abbreviations-de.json; the rule of flash-voice-fork's g2p_de.py): "_letters" are spelled letter by
// letter (ÖBB, AMS, ORF, VfGH), "_words" read as a word (NATO, UNO, ZIB). One neither lists is spelled if it is 2
// capitals (TV, KI; not a short word such as GO or a Roman numeral), 3 capitals that cannot be said as a syllable and
// are no known word (IBM; not ONE, SKY, UHR), has 2 or more capitals and no vowel (BMW, GmbH), or is 4 to 6 capitals
// that end in 3 consonants (ÖAMTC). A reading a list has (lexicon, dictionaries, apptor's tables) wins. Each letter is
// a word of its own with a main stress, as they are said (the voice takes its time for a stressed word); J and Q
// Austrian with the accent at 0.5 or more ("je", "kwe"). Any other word in capitals (WIEN, ONE in "Google ONE") goes to
// the model as if only its first letter were a capital: the model drops letters of capitals (ORF -> ɔɾf, USA -> uːsɑː).
// The front of a hyphenated compound comes with its hyphen (ORF-Anfrage: "ORF-") and is judged without it.
const LETTERS = {a: "ɑː", b: "b eː", c: "ts eː", d: "d eː", e: "eː", f: "ɛ f", g: "ɡ eː", h: "h ɑː", i: "iː", j: "j ɔ t",
  k: "k ɑː", l: "ɛ l", m: "ɛ m", n: "ɛ n", o: "oː", p: "p eː", q: "k uː", r: "ɛ ɾ", s: "ɛ s", t: "t eː", u: "uː", v: "f aʊ",
  w: "v eː", x: "ɪ k s", y: "y p s ɪ l ɔ n", z: "ts ɛ t", ä: "ɛː", ö: "øː", ü: "yː", ß: "ɛ s ts ɛ t"};
const LETTERS_AUSTRIAN = {j: "j eː", q: "k v eː"};
const VOWEL_LETTERS = new Set("aeiouäöüy");
const CAPITALS = /^[A-ZÄÖÜ]+$/;
const NOT_SPELLED = /^(?:[IVX]+|AB|AM|AN|DA|DU|EI|ER|ES|IM|IN|JA|JE|OB|SO|UM|WO|ZU|BE|BY|DO|GO|HI|IS|ME|MY|NO|OF|OH|ON|TO|UP|WE)$/;
// three capitals that can be said as one or two syllables: C a consonant, V a vowel (Y at the start is a consonant)
const C = "[BCDFGHJKLMNPQRSTVWXZ]", V = "[AEIOUÄÖÜY]";
const SYLLABLE = new RegExp(`^(?:(?:Y|${C})(?:${V}(?:${C}|${V}))|${V}(?:${V}${C}|${C}${V})` +
  `|(?:S[CKLMNPTW]|[BDFGKPTW]R|[BCFGKPS]L|[CPST]H|TW|QU|KN)${V}` +
  `|${V}(?:LL|FF|SS|DD|GG|NN|TT|CK|SK|ST|NT|ND|LT|LD|RT|RD|RM|RN|NG|NK|FT|CT|PT|MP|LF|LM|LK|CH|X.?))$`);
const bareWord = (w) => (w.length > 1 && w.endsWith("-") ? w.slice(0, -1) : w);

export function abbreviations(g2p, {_letters = "", _words = ""}, known, listed) {
  const spell = new Set(_letters.split(" ").filter(Boolean)), asWord = new Set(_words.split(" ").filter(Boolean));
  const word = g2p.word.bind(g2p), words = g2p.words.bind(g2p);
  // -> the letters, each [[phone, stress], ...], or null
  function spelled(w, au) {
    if (NOT_SPELLED.test(w) || listed(w, au)) return null;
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
      const units = ((au && LETTERS_AUSTRIAN[c.toLowerCase()]) || LETTERS[c.toLowerCase()]).split(" ").map((u) => [u, 0]);
      units[units.findIndex(([u]) => "aeiouyøɑɛɪɔ".includes(u[0]))][1] = 1;
      return units;
    });
  }
  g2p.word = async (w, au = false) => {
    const bare = bareWord(w), letters = spelled(bare, au);
    if (letters) return letters.flat();
    if ([...bare].length > 1 && CAPITALS.test(bare) && !listed(bare, au))
      w = bare[0] + bare.slice(1).toLowerCase() + w.slice(bare.length);   // the model garbles words in capitals
    return word(w, au);
  };
  g2p.words = async (piece, au = false) => {
    const out = [];
    for (const w of piece.split(" ").filter(Boolean)) {
      const letters = spelled(bareWord(w), au);
      out.push(...(letters || await words(w, au)));
    }
    return out;
  };
}

// Numbers as they are said, before apptor's front end sees them (it reads 7.500 as "sieben.fünfhundert", 6:5 as a time,
// 1960er as "tausendneunhundertsechziger" and Ö1 as one word "Öeins"):
//   7.500, 350.000, 7 500 (no-break or thin space)  -> 7500
//   30 000, 7 500 (a plain space)                    -> 30000, 7500; not after a label (Tabelle 3 100, Seite 12 345),
//                                                       in a list (2, 3 100) or from a 0 (01 234 567);
//                                                       1 234,5 as 1.234,5
//   1.234,5                                          -> tausendzweihundertvierunddreißig Komma fünf
//   12.26 Uhr                                        -> 12:26 Uhr (zwölf Uhr sechsundzwanzig)
//   6:5, 2:1-Sieg, 1-0-Auswärtssieg, das 1-2 war     -> 6 zu 5 (a result; a time always has two digits after the colon)
//   2027-2028                                        -> 2027 bis 2028
//   2027/2028, 2027/28                               -> 2027 28 (the second year's last two digits, as said for a
//                                                       school year or a season); 2027/2030 -> 2027 bis 2030
//   3D, 4K, 5G-Netz                                  -> 3 D, 4 K, 5 G-Netz (the number, then the letter)
//   1960er, 1990ern                                  -> neunzehnhundertsechziger, neunzehnhundertneunzigern
//   Ö1, CO2, A1                                      -> Ö 1, CO 2 (the letters, then the number; in spokenDates
//                                                       after the ordinals, so "mit Ö1. Danach" stays a number)
const RESULT = /^-\p{L}*(?:sieg|niederlage|erfolg|remis|unentschieden|pleite|triumph|endstand|halbzeitstand|pausenstand|zwischenstand|führung)/iu;
export function spokenNumbers(text, cardinal) {
  text = text.replace(/(?<![\d.,])\d{1,3}(?:[.\u00A0\u202F\u2009]\d{3})+(?!\d|\.\d)/g, (n) => n.replace(/\D/g, ""));
  text = text.replace(/(?<![\d.,])(?<!\d[.,;]?\s)[1-9]\d{0,2}(?: \d{3})+(?!\d|\.\d)/gu, (n, at, whole) => {
    const word = whole.slice(0, at).match(/(\p{L}+)\.?\s+$/u)?.[1] ?? "";
    return NUMBERED.test(word) || LETTERED.test(word) ? n : n.replaceAll(" ", "");
  });
  // 1100 to 1999 with decimals: apptor would read the whole number as a year (1234,5 -> zwölfhundertvierunddreißig)
  text = text.replace(/(?<![\d.,])(1[1-9]\d\d),(\d+)(?![\d,]|\s?(?:€|Euro(?!\p{L})))/gu, (_, a, b) =>
    `${cardinal(+a)} Komma ${[...b].map((d) => cardinal(+d)).join(" ")}`);
  text = text.replace(/(?<![\d.,])([01]?\d|2[0-4])\.([0-5]\d)(?=\s?Uhr(?!\p{L}))/gu, "$1:$2");
  text = text.replace(/(?<![\d.,:\p{L}-])(1[5-9]\d\d|20\d\d)[-–](1[5-9]\d\d|20\d\d)(?![\d\p{L}])/gu, "$1 bis $2");
  text = text.replace(/(?<![\d.,:/\p{L}-])(1[5-9]\d\d|20\d\d)\/(\d\d|1[5-9]\d\d|20\d\d)(?![\d/\p{L}]|[.,]\d)/gu, (all, a, b) => {
    let to = b.length === 2 ? Math.floor(+a / 100) * 100 + +b : +b;
    if (to <= +a && b.length === 2) to += 100;
    if (to <= +a) return all;
    return to === +a + 1 && Math.floor(to / 100) === Math.floor(+a / 100) ? `${a} ${to % 100}` : `${a} bis ${to}`;
  });
  text = text.replace(/(?<![\p{L}\d.,])(\d{1,2})(\p{Lu})(?![\p{L}\d])/gu, "$1 $2");
  text = text.replace(/(?<![\d.,:\p{L}-])(\d{1,2})([:-])(\d{1,2})(?![\d:])/gu, (all, a, sep, b, at, whole) => {
    const after = whole.slice(at + all.length);
    const result = RESULT.test(after) || (sep === ":" && b.length === 1) ||
      (sep === "-" && /(?:^|[\s(])(?:das|ein|zum|beim|dem|einem)\s+$/iu.test(whole.slice(0, at)) && !/^-|^\s+\p{Lu}/u.test(after));
    return result ? `${a} zu ${b}` : all;
  });
  return text.replace(/(?<![\d.,])(1[1-9])(\d)0(er|ern|ers)(?!\p{L})/gu, (_, h, d, end) =>
    `${cardinal(+h)}hundert${+d ? cardinal(+d * 10) : ""}${end}`);
}

export function spokenAmounts(text) {
  text = text.replace(/(\d)\s?EUR(?![\p{L}\d])/gu, "$1 €");
  text = text.replace(/(?<![\p{L}\d])(?:€|EUR)\s?(\d+(?:\.\d{3})*(?:,\d{1,2})?)(?![\d,.]?\d)/gu, "$1 €");
  text = text.replace(/(\d),[-–]{1,2}(?=\s?(?:€|Euro(?!\p{L})))/gu, "$1");
  text = text.replace(/(?<![\d.,])\d{1,3}(?:\.\d{3})+(?=(?:,\d{1,2})?\s?(?:€|Euro(?!\p{L})))/gu, (n) => n.replaceAll(".", ""));
  // under one Euro: 0,50 € -> fünfzig Cent, 0,01 € -> ein Cent
  return text.replace(/(?<![\d.,])0,(\d{2})\s?(?:€|Euro(?!\p{L}))/gu, (all, c) => +c === 0 ? all : +c === 1 ? "ein Cent" : `${+c} Cent`);
}

export function spokenDates(text, austrian, cardinal, ordinal) {
  text = spokenNumbers(spokenAmounts(text), cardinal);
  const year =(y) => (+y >= 2010 && +y <= 2099 ? `zwanzig ${cardinal(+y % 100)}` : y);
  text = text.replace(/(?<![\d.,])(\d{1,2})\.\s?(\d{1,2})\.(?:\s?(\d{4})(?!\d))?(?![\d])/g, (all, d, m, y) =>
    +d >= 1 && +d <= 31 && +m >= 1 && +m <= 12 ? `${+d}. ${austrian && +m === 1 ? "Jänner" : MONTHS[+m - 1]}${y ? " " + y : ""}` : all);
  text = text.replace(new RegExp(`(?<![\\d.,])(\\d{1,2})\\. (${MONTH})(?:( )(\\d{4})(?!\\d))?`, "gu"), (all, d, month, sp, y, at, whole) => {
    if (+d < 1 || +d > 31) return all;
    const before = whole.slice(0, at);
    const word = ordinal(+d) + (/(?:^|[\s(])der\s+$/iu.test(before) ? "" : N_FORM.test(before) ? "n" : "r");
    return `${word} ${month}${y ? " " + year(y) : ""}`;
  });
  // a year on its own: not a quantity ("2024 Euro", "2024 Besucher", "rund 2024")
  text = spokenOrdinals(spokenRomans(text, cardinal, ordinal), ordinal);
  text = text.replace(/(?<![\d.,\p{L}-])(20[1-9]\d)(?![\d]|[.,]\d|\s*[€%$]|\s+\p{Lu})/gu, (all, y, at, whole) =>
    /(?:rund|etwa|circa|ca\.|über|unter|knapp|fast|mehr als|weniger als|genau)\s+$/iu.test(whole.slice(0, at)) ? all : year(y));
  return text.replace(/(?<![\p{L}\d])(\p{Lu}{1,3})(\d{1,2})(?![\p{L}\d])/gu, "$1 $2");
}

class ApptorModel {
  constructor(ort, voice, meta, trimTail, dates) { Object.assign(this, {ort, voice, meta, trimTail, dates}); this.sampleRate = meta.sample_rate; }

  async release() { await this.voice.tts.release(); await this.voice.vocos?.release(); }

  /** Phoneme ids as the model reads them (bench.html). */
  async ids(text, accent) { return (await this.voice.parts(this.dates(text, accent >= 0.5), accent >= 0.5)).flatMap((p) => p.ids); }

  /** Voice.speak, one sentence at a time: onPiece(audio, text, stats, gap) for every piece. cancelled() may return a
   *  promise (the worker's lets queued messages in first); it is asked before every piece and before Vocos. */
  async speak(text, {voice = 0, accent = 1, melody = 1, pitch = 0, speed = 1, vocos = true, cancelled = () => false, onPiece}) {
    const T = this.ort.Tensor, f = (v) => new T("float32", Float32Array.of(v), [1]);
    const austrian = accent >= 0.5;
    // dates first: "3. März" must not be cut after "3."; a one- or two-digit number with a dot inside a sentence is an ordinal
    const sentences = this.dates(text.trim(), austrian).split(/(?<=[.!?…])(?<!(?<![\d.])\d{1,2}\.(?=\s+\p{Ll}))\s+/u).filter(Boolean);
    let index = 0;
    for (const [s, sentence] of sentences.entries()) {
      if (await cancelled()) return;
      const tp = performance.now();
      const parts = await this.voice.parts(sentence, austrian, s === 0);   // quickStart: a long first sentence at its commas
      const phonemizeMs = (performance.now() - tp) / Math.max(parts.length, 1);
      for (const p of parts) {
        if (await cancelled()) return;
        const n = p.ids.length, t1 = performance.now();
        const feeds = {
          tokens: new T("int64", BigInt64Array.from(p.ids.map(BigInt)), [1, n]),
          stress: new T("int64", BigInt64Array.from(p.stress.map(BigInt)), [1, n]),
          voice: new T("int64", BigInt64Array.of(BigInt(voice)), [1]),
          speed: f(speed), pitch_shift: f(pitch * 0.058), pitch_range: f(melody),   // pitch in semitones: 0.058 is one
        };
        if (this.meta.inputs.includes("accent")) feeds.accent = f(accent);
        let audio = (await this.voice.tts.run(feeds)).audio.data;
        const t2 = performance.now();
        if (await cancelled()) return;
        if (vocos && this.voice.vocos) {
          const k = this.voice.kernels, copy = (t) => new T("float32", t.data.slice(), t.dims);
          const out = (await this.voice.vocos.run({audio: new T("float32", audio.slice(), [1, audio.length]),
            a_real: copy(k.a_real), a_imag: copy(k.a_imag), synth: copy(k.synth)})).output.data;
          audio = out.slice(0, Math.min(out.length, audio.length));
        }
        const t3 = performance.now();
        audio = this.trimTail(audio, this.sampleRate);
        let peak = 0; for (const v of audio) peak = Math.max(peak, Math.abs(v));
        audio = Float32Array.from(audio, peak > 0.95 ? (v) => v * 0.95 / peak : (v) => v);
        onPiece(audio, sentence, {tokens: n, phonemizeMs, modelMs: t2 - t1, vocosMs: t3 - t2}, index++ ? 0.12 : 0);
      }
    }
  }
}

// Austrian readings after apptor's own (accent 0.5 or more), as Ö1 news readers say them:
//   t s -> ts                Leo writes the affricate at a syllable's end as two phones (Gerichtshof, abends)
//   ts i a -> ts j a         -zial, -ziell, -tiativ, -tion: sozial, Potenzial, Initiative (not ziehen, Ziehung)
//   øː ə n -> øː n           ö, ä or ü + h + en at the end, or + h + er before a vowel: erhöhen, frühen, höhere, nähere
const VOWEL_PHONES = new Set(["a", "ɑ", "ɑː", "ɛ", "ɛː", "eː", "ə", "ɐ", "ɜ", "ɪ", "i", "iː", "ɔ", "oː", "ʊ", "uː", "y", "yː",
  "œ", "øː", "aɪ", "aʊ", "ɔø", "ʊɐ"]);
const GLIDE_BEFORE = new Set(["a", "ɑ", "ɑː", "ɛ", "ɛː", "eː", "ɔ", "oː"]);
function austrianUnits(w, units) {
  const out = [];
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
function austrianReadings(g2p) {
  const word = g2p.word.bind(g2p);
  g2p.word = async (w, au = false) => (au ? austrianUnits(w, await word(w, au)) : word(w, au));
}

// Compounds. A word a dictionary lists is split only where its entry marks a compound (a secondary stress: Kaffeehaus,
// Milchschaum; not Generation). A word no list has (Kaffeehauskultur, Mariahilferstraße) is split into the fewest known
// parts; if only its end is a known word (…straße, …gasse, …dom), the front goes to apptor's model as one piece.
// A part does not end in the s of the next part's st, sp or sch when the split with that s at the next part's start also
// has known parts (Gaza|streifen, not Gazas|treifen; Grün|streifen, not Grünst|reifen; Lohn|steuer, not Lohns|teuer).
// The endings of superlatives (-ster, -esten) are not parts.
// Main stress on the first part, the rest secondary. Austrian (accent 0.5 or more): the parts are handed to the model as
// separate words (Kaffee | haus), so the first part keeps its full length.
export function splitCompounds(g2p, known) {
  const word1 = g2p.word1.bind(g2p), words = g2p.words.bind(g2p);
  const entry = (w, au) => (au && g2p.austrian[w]) || g2p.exceptions[w];
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  const isKnown = (w) => known.has(w.toLowerCase());
  const SHORT = /^(dom|hof|weg|see|tor|amt|rat|bad|tag|bau|eck|ort|zug|bus|bahn)$/i;   // 3-letter last parts allowed
  const SUFFIX = /^(innen|heit|keit|schaft|chen|lein|ling|ungen|nisse|lich|isch|bar|sam|haft|los|lose|losen|ende|end|erin|erinnen|ation|ationen|ismus|ität|ster|sten|stem|stes|ester|esten|estem|estes)$/i;
  const LINKS = ["", "s", "n", "en", "es"];
  // the end of head that is the s of tail's st, sp or sch (Gazas|treifen: "s"; Grünst|reifen: "st"), else ""
  const takenS = (head, tail) => /s$/i.test(head) && /^(?:t|p|ch)/i.test(tail) ? head.slice(-1)
    : /s[tp]$/i.test(head) && /^[rl]/i.test(tail) ? head.slice(-2) : /sch$/i.test(head) && /^[lmnw]/i.test(tail) ? head.slice(-3) : "";
  const memo = new Map();
  // the best split of w into known parts: fewest parts, then without linking letters, then the most even
  function best(w, last) {
    const key = w + (last ? "|" : "");
    if (memo.has(key)) return memo.get(key);
    let out = null;
    if (isKnown(w) && (w.length >= 4 || (last && SHORT.test(w)))) out = {parts: [[w, ""]], links: 0, min: w.length};
    else {
      const L = [...w];
      for (const [rank, link] of LINKS.entries())
        for (let i = L.length - 3; i >= 4 + link.length; i--) {
          const head = L.slice(0, i).join(""), tail = L.slice(i).join("");
          if ((link && !head.endsWith(link)) || SUFFIX.test(tail)) continue;
          const h = link ? head.slice(0, -link.length) : head;
          if (h.length < 4 || !isKnown(h)) continue;
          const s = link ? "" : takenS(h, tail);
          if (s && h.length - s.length >= 4 && isKnown(h.slice(0, -s.length)) && best(cap(s + tail), true)) continue;
          const rest = best(cap(tail), true);
          if (!rest) continue;
          const c = {parts: [[h, link], ...rest.parts], links: rest.links + (rank ? 1 : 0), min: Math.min(h.length, rest.min)};
          if (!out || c.parts.length < out.parts.length || (c.parts.length === out.parts.length &&
              (c.links < out.links || (c.links === out.links && c.min >= out.min)))) out = c;
        }
    }
    memo.set(key, out);
    return out;
  }
  // -> [[part, link], ...] (one element: no split)
  function split(w, au) {
    const L = [...w];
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
    if (/er$/.test(w)) for (const [stem, link] of [[w.slice(0, -2), "er"], [w.slice(0, -1), "r"]])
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
  const LINK = {"": [], s: [["s", 0]], n: [["n", 0]], en: [["ə", 0], ["n", 0]], es: [["ə", 0], ["s", 0]], er: [["ɜ", 0]], r: []};
  async function units(parts, au, word) {
    const out = [];
    for (const [k, [part, link]] of parts.entries()) {
      const u = (await word(k ? cap(part) : part, au)).map(([x, s]) => [x, k && s === 1 ? 2 : s]);
      if (link === "r" && u.length && u[u.length - 1][0] === "ə") u[u.length - 1] = ["ɜ", 0];   // Landstraße + r
      if (link === "s" && u.length && u[u.length - 1][0] === "t") { u[u.length - 1] = ["ts", u[u.length - 1][1]]; out.push(u); continue; }   // Staat + s
      out.push([...u, ...LINK[link]]);
    }
    return out;
  }
  g2p.words = async (piece, au = false) => {
    if (!au) return words(piece, au);
    const out = [];
    for (const w of piece.split(" ").filter(Boolean)) {
      // each part split again where it is itself a marked compound (Kaffeehaus|kultur -> Kaffee|haus|kultur)
      const parts = split(w, au).flatMap(([part, link], k) => {
        const sub = split(k ? cap(part) : part, au);
        if (sub.length < 2 && !sub[0][1]) return [[part, link]];
        if (link) sub[sub.length - 1] = [sub[sub.length - 1][0], link];
        return sub;
      });
      const split2 = parts.length > 1 || parts[0][1];
      out.push(...(split2 ? (await units(parts, au, (x, a) => g2p.word(x, a))) : await words(w, au)));
    }
    return out;
  };
  g2p.word1 = async (w, au = false) => {                 // Hochdeutsch: one word, parts joined
    if (au || entry(w, au) || g2p.cache.has(w)) return word1(w, au);
    const parts = split(w, au);
    if (parts.length < 2 && !parts[0][1]) return word1(w, au);
    const out = (await units(parts, au, word1)).flat();
    g2p.cache.set(w, out);
    return out;
  };
}
