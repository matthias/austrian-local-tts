// Text as it is said, before apptor's front end (apptor-tts.js) sees it: numbers, amounts, dates, ordinals and Roman
// numerals spelled out the way Austrian news readers say them. Plain string functions, no I/O; spokenDates runs them
// all. cardinal(n) and ordinal(n) are apptor's number words.

/** A number as a word: apptor's cardinal (7 -> "sieben") or ordinal stem (7 -> "siebente"). */
export type NumberWords = (n: number) => string;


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
const ROMAN_VALUE: Record<string, number> = {I: 1, V: 5, X: 10};
const roman = (r: string) => [...r].reduce((sum, c, i, a) => { const v = ROMAN_VALUE[c], n = ROMAN_VALUE[a[i + 1]] || 0; return sum + (v < n ? -v : v); }, 0);
const NUMBERED = /^(?:Kapitel|Band|Teil|Anhang|Abschnitt|Artikel|Art|Abs|Phase|Stufe|Akt|Szene|Buch|Klasse|Kategorie|Liga|Quartal|Titel|Tafel|Abbildung|Abb|Tabelle|Folge|Staffel|Runde|Nummer|Nr|Punkt|Weltkrieg|Halle|Block|Zone|Gruppe|Typ|Modell|Variante|Serie|Stadion|Terminal)$/u;
const LETTERED = /^(?:Vitamin|Plan|Generation|Faktor|Hepatitis|Mister|Malcolm|Professor|Dr|Linie|Team|Seite|Tor|Stiege|Tür|Top)$/u;
const FUNCTION = /^(?:Der|Die|Das|Den|Dem|Des|Im|Am|Zum|Zur|Vom|Beim|Ins|Ein|Eine|Einem|Einen|Einer|In|An|Auf|Und|Oder|Bis|Seit|Nach|Vor|Von|Mit|Für|Unter|Über)$/u;
const QUEEN = /^(?:Elisabeth|Elizabeth|Maria|Theresia|Katharina|Anna|Viktoria|Victoria|Margarethe|Margrethe|Isabella|Sophie|Zita|Beatrix|Wilhelmina|Juliana|Christina)$/u;
const S_NAME = /^(?:Franz|Hans|Klaus|Nikolaus|Matthias|Thomas|Andreas|Tobias|Elias|Jonas|Lukas|Markus|Pius|Julius|Augustus|Claudius|Franziskus|Johannes|Paulus|Alois|Louis|Charles|James|Max|Felix|Fritz|Heinz)$/u;
const either = (words: string) => words.split("|").map((w) => `[${w[0].toUpperCase()}${w[0]}]${w.slice(1)}`).join("|");
const governs = (preps: string) => new RegExp(`(?:^|[\\s(])(?:${either(preps)})\\s+(?:(?:Kaiser|König|Papst|Kaiserin|Königin|Zar|Herzog|Erzherzog|Fürst|Prinz)\\s+)?(?:\\p{Lu}[\\p{L}-]+\\s+){1,3}$`, "u");
const CASE_DATIVE = governs("unter|von|vom|mit|bei|nach|zu|seit|vor|neben|aus|zwischen"), CASE_ACCUSATIVE = governs("für|gegen|durch|ohne|um|bis");
function spokenRomans(text: string, cardinal: NumberWords, ordinal: NumberWords): string {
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
const ENDING: [RegExp, string][] = [                               // by the words before the number
  [new RegExp(`(?:^|[\\s(])(?:${PREP})\\s+(?:der|den|dem|des|einer|einem|einen|eines)\\s+$`, "iu"), "n"],
  [/(?:^|[\s(])(?:den|dem|des|im|am|vom|zum|zur|beim|einem|einen|einer|eines|jedem|jeden|diesem|diesen|ihrem|ihren|seinem|seinen|meinem|meinen|unserem|unseren)\s+$/iu, "n"],
  [/(?:^|[\s(])(?:der|die|das|ins|ans|aufs|eine|diese|jede|ihre|seine|meine|unsere)\s+$/iu, ""],
  [/(?:^|[\s(])(?:ein|sein|ihr|mein|kein|unser)\s+$/iu, "r"],
];
const AGAIN = /(?:^|\s)(?:und|oder|bis|sowie)\s+$/iu;
const FEMININE = /(?:e|ung|heit|keit|schaft|ion|tät|ik|ur|in|ei)$/u;
const NEUTER = /(?:chen|lein|ment|um|tel)$|^(?:Jahr|Jahrhundert|Jahrzehnt|Mal|Kind|Haus|Buch|Quartal|Semester|Stockwerk|Obergeschoss|Obergeschoß|Geschoss|Geschoß|Kapitel|Spiel|Tor|Lied|Bild|Zimmer|Gebot|Reich|Programm|Konzert|Stück)$/u;
const STARTER = /^(?:Dann|Danach|Der|Die|Das|Er|Sie|Es|Wir|Ich|Und|Aber|Doch|Dort|Hier|Im|In|Am|Ein|Eine|Man|Später|Heute|Seit|Nach|Vor|Bei|Mit|Für|Wenn|Als|Da|So|Auch|Nur|Noch|Zum|Zur|Von|Auf|An|Aus|Um|Wer|Was|Wie|Wo|Diese|Dieser|Dieses|Jetzt|Damit|Dabei|Dazu)$/u;
function spokenOrdinals(text: string, ordinal: NumberWords): string {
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
export function spokenNumbers(text: string, cardinal: NumberWords): string {
  text = text.replace(/(?<![\d.,])\d{1,3}(?:[.\u00A0\u202F\u2009]\d{3})+(?!\d|\.\d)/g, (n) => n.replace(/\D/g, ""));
  text = text.replace(/(?<![\d.,])(?<!\d[.,;]?\s)[1-9]\d{0,2}(?: \d{3})+(?!\d|\.\d)/gu, (n, at, whole) => {
    const word = whole.slice(0, at).match(/(\p{L}+)\.?\s+$/u)?.[1] ?? "";
    return NUMBERED.test(word) || LETTERED.test(word) ? n : n.replaceAll(" ", "");
  });
  // 1100 to 1999 with decimals: apptor would read the whole number as a year (1234,5 -> zwölfhundertvierunddreißig)
  text = text.replace(/(?<![\d.,])(1[1-9]\d\d),(\d+)(?![\d,]|\s?(?:€|Euro(?!\p{L})))/gu, (_, a, b) =>
    `${cardinal(+a)} Komma ${[...b].map((d: string) => cardinal(+d)).join(" ")}`);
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

// amounts as apptor's front end reads them ("42,50 €" -> zweiundvierzig Euro fünfzig): EUR after the number becomes €,
// € or EUR before it moves behind it, 42,- € loses its dash, 1.234,50 € its thousands dots, 0,50 € is fünfzig Cent
export function spokenAmounts(text: string): string {
  text = text.replace(/(\d)\s?EUR(?![\p{L}\d])/gu, "$1 €");
  text = text.replace(/(?<![\p{L}\d])(?:€|EUR)\s?(\d+(?:\.\d{3})*(?:,\d{1,2})?)(?![\d,.]?\d)/gu, "$1 €");
  text = text.replace(/(\d),[-–]{1,2}(?=\s?(?:€|Euro(?!\p{L})))/gu, "$1");
  text = text.replace(/(?<![\d.,])\d{1,3}(?:\.\d{3})+(?=(?:,\d{1,2})?\s?(?:€|Euro(?!\p{L})))/gu, (n) => n.replaceAll(".", ""));
  // under one Euro: 0,50 € -> fünfzig Cent, 0,01 € -> ein Cent
  return text.replace(/(?<![\d.,])0,(\d{2})\s?(?:€|Euro(?!\p{L}))/gu, (all, c) => +c === 0 ? all : +c === 1 ? "ein Cent" : `${+c} Cent`);
}

/** All of the above, in this order: amounts, numbers, dates, Roman numerals, ordinals, years, a letter with a number.
 *  austrian: Jänner for January (accent 0.5 or more). */
export function spokenDates(text: string, austrian: boolean, cardinal: NumberWords, ordinal: NumberWords): string {
  text = spokenNumbers(spokenAmounts(text), cardinal);
  const year = (y: string) => (+y >= 2010 && +y <= 2099 ? `zwanzig ${cardinal(+y % 100)}` : y);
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
