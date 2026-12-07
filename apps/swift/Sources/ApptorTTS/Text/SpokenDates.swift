import Foundation

// core/src/text.ts spokenDates, spokenOrdinals, spokenRomans: dates, ordinals and Roman numerals as they are said, before
// apptor's front end sees the text. Same patterns and word lists, written for ICU (see JSRegex.swift): \d is [0-9],
// \s is S, $ is \z. Two lookbehinds of unbounded length, which ICU refuses, are checked in code instead (spokenRomans).
//
//   3. März 2024 -> dritter März zwanzig vierundzwanzig; am 3. März -> dritten; der 3. März -> dritte;
//   3.3.2024 -> the same with the month's name (Austrian: Jänner); 2010 to 2099 as a year -> zwanzig vierundzwanzig
//   der 2. Bezirk -> zweite; im 19. Jahrhundert -> neunzehnten; 2. Kapitel -> zweites; am 2. und 3. Tag
//   Franz Joseph I. -> der erste; unter Karl VI. -> dem sechsten; II. Weltkrieg -> 2.; Kapitel IV -> vier

private let MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"]
private let MONTH = "(?:" + (MONTHS + ["Jänner", "Feber"]).joined(separator: "|") + ")"
private let N_FORM = "(?:^|[\(S)(])(?:den|dem|des|am|vom|zum|beim|bis|ab|seit|vor|nach|von|mit|zu|und|oder)\(S)+\\z"

private let ROMAN = "(?=[IVX])X{0,3}(?:IX|IV|V?I{0,3})"
private func roman(_ r: String) -> Int {
    let v: [Character: Int] = ["I": 1, "V": 5, "X": 10]
    let a = Array(r)
    var sum = 0
    for (i, c) in a.enumerated() {
        let x = v[c]!, n = i + 1 < a.count ? v[a[i + 1]]! : 0
        sum += x < n ? -x : x
    }
    return sum
}
private let NUMBERED = "^(?:Kapitel|Band|Teil|Anhang|Abschnitt|Artikel|Art|Abs|Phase|Stufe|Akt|Szene|Buch|Klasse|Kategorie|Liga|Quartal|Titel|Tafel|Abbildung|Abb|Tabelle|Folge|Staffel|Runde|Nummer|Nr|Punkt|Weltkrieg|Halle|Block|Zone|Gruppe|Typ|Modell|Variante|Serie|Stadion|Terminal)\\z"
private let LETTERED = "^(?:Vitamin|Plan|Generation|Faktor|Hepatitis|Mister|Malcolm|Professor|Dr|Linie|Team|Seite|Tor|Stiege|Tür|Top)\\z"
private let FUNCTION = "^(?:Der|Die|Das|Den|Dem|Des|Im|Am|Zum|Zur|Vom|Beim|Ins|Ein|Eine|Einem|Einen|Einer|In|An|Auf|Und|Oder|Bis|Seit|Nach|Vor|Von|Mit|Für|Unter|Über)\\z"
private let QUEEN = "^(?:Elisabeth|Elizabeth|Maria|Theresia|Katharina|Anna|Viktoria|Victoria|Margarethe|Margrethe|Isabella|Sophie|Zita|Beatrix|Wilhelmina|Juliana|Christina)\\z"
private let S_NAME = "^(?:Franz|Hans|Klaus|Nikolaus|Matthias|Thomas|Andreas|Tobias|Elias|Jonas|Lukas|Markus|Pius|Julius|Augustus|Claudius|Franziskus|Johannes|Paulus|Alois|Louis|Charles|James|Max|Felix|Fritz|Heinz)\\z"
private func either(_ words: String) -> String {
    words.split(separator: "|").map { w -> String in
        let f = String(w.prefix(1))
        return "[\(f.uppercased())\(f)]\(w.dropFirst())"
    }.joined(separator: "|")
}
private func governs(_ preps: String) -> String {
    "(?:^|[\(S)(])(?:\(either(preps)))\(S)+(?:(?:Kaiser|König|Papst|Kaiserin|Königin|Zar|Herzog|Erzherzog|Fürst|Prinz)\(S)+)?(?:\\p{Lu}[\\p{L}\\-]+\(S)+){1,3}\\z"
}
private let CASE_DATIVE = governs("unter|von|vom|mit|bei|nach|zu|seit|vor|neben|aus|zwischen")
private let CASE_ACCUSATIVE = governs("für|gegen|durch|ohne|um|bis")

func spokenRomans(_ input: String) -> String {
    // a ruler's number: a name, then the numeral with its dot. JS: (?<=(\p{Lu}[\p{L}-]+)) before the space; matched
    // right to left with a greedy +, its capture starts at the leftmost capital of the letters before the space that
    // has a letter after it, which is what the leftmost match of \p{Lu}[\p{L}-]+\z gives.
    var text = input.jsReplace(" (\(ROMAN))\\.(?![\\p{L}0-9])(\(S)+\\p{Ll})?", at: { g, at in
        let before = input.jsPrefix(at)
        guard let name = before.jsFirst("\\p{Lu}[\\p{L}\\-]+\\z") else { return nil }
        let all = g[0]!, r = g[1]!, lower = g[2]
        if name.jsTest(NUMBERED) || name.jsTest(LETTERED) || name.jsTest(FUNCTION) { return all }
        let run = before + " "                                                   // ... preposition, title, names
        let she = name.jsTest(QUEEN), genitive = name.hasSuffix("s") && !name.jsTest(S_NAME) && !she
        let dative = run.jsTest(CASE_DATIVE), accusative = run.jsTest(CASE_ACCUSATIVE)
        let (article, ending) = genitive ? ("des", "n") : dative ? (she ? "der" : "dem", "n")
            : accusative ? (she ? "die" : "den", she ? "" : "n") : (she ? "die" : "der", "")
        return " \(article) \(ordinal(String(roman(r))))\(ending)\(lower ?? ".")"
    })
    // an ordinal before a noun (II. Weltkrieg): hand it on as 2.
    let t2 = text
    text = t2.jsReplace("(?<![\\p{L}0-9.])(\(ROMAN))\\.(?=\(S)+\\p{L})", at: { g, at in
        let before = t2.jsPrefix(at).jsTrimEnd, word = before.jsFirst("[\\p{L}\\-]+\\z") ?? ""
        return word.jsTest(LETTERED) || word.jsTest(NUMBERED) ? g[0]! : "\(roman(g[1]!))."
    })
    // a number after Kapitel, Band, Teil ... JS: (?<=(\p{Lu}\p{L}+)\.?) before the space, checked the same way.
    let t3 = text
    return t3.jsReplace(" (\(ROMAN))(?![\\p{L}0-9])", at: { g, at in
        guard let noun = t3.jsPrefix(at).jsFirst("(\\p{Lu}\\p{L}+)\\.?\\z", group: 1) else { return nil }
        return noun.jsTest(NUMBERED) ? " \(cardinal(roman(g[1]!)))" : g[0]!
    })
}

private let PREP = "in|an|auf|aus|bei|mit|nach|von|zu|seit|vor|hinter|über|unter|neben|zwischen|während|wegen|ab|bis|für|um|durch|gegen|ohne"
private let ENDING: [(String, String)] = [                                    // by the words before the number
    ("(?:^|[\(S)(])(?:\(PREP))\(S)+(?:der|den|dem|des|einer|einem|einen|eines)\(S)+\\z", "n"),
    ("(?:^|[\(S)(])(?:den|dem|des|im|am|vom|zum|zur|beim|einem|einen|einer|eines|jedem|jeden|diesem|diesen|ihrem|ihren|seinem|seinen|meinem|meinen|unserem|unseren)\(S)+\\z", "n"),
    ("(?:^|[\(S)(])(?:der|die|das|ins|ans|aufs|eine|diese|jede|ihre|seine|meine|unsere)\(S)+\\z", ""),
    ("(?:^|[\(S)(])(?:ein|sein|ihr|mein|kein|unser)\(S)+\\z", "r"),
]
private let AGAIN = "(?:^|\(S))(?:und|oder|bis|sowie)\(S)+\\z"
private let FEMININE = "(?:e|ung|heit|keit|schaft|ion|tät|ik|ur|in|ei)\\z"
private let NEUTER = "(?:chen|lein|ment|um|tel)\\z|^(?:Jahr|Jahrhundert|Jahrzehnt|Mal|Kind|Haus|Buch|Quartal|Semester|Stockwerk|Obergeschoss|Obergeschoß|Geschoss|Geschoß|Kapitel|Spiel|Tor|Lied|Bild|Zimmer|Gebot|Reich|Programm|Konzert|Stück)\\z"
private let STARTER = "^(?:Dann|Danach|Der|Die|Das|Er|Sie|Es|Wir|Ich|Und|Aber|Doch|Dort|Hier|Im|In|Am|Ein|Eine|Man|Später|Heute|Seit|Nach|Vor|Bei|Mit|Für|Wenn|Als|Da|So|Auch|Nur|Noch|Zum|Zur|Von|Auf|An|Aus|Um|Wer|Was|Wie|Wo|Diese|Dieser|Dieses|Jetzt|Damit|Dabei|Dazu)\\z"

func spokenOrdinals(_ text: String) -> String {
    var last = "r"
    return text.jsReplace("(?<![0-9.,\\p{L}])([0-9]{1,3})\\.(?=\(S)+(\\p{L}+))", at: { g, at in
        let all = g[0]!, n = Int(g[1]!)!, next = g[2]!, before = text.jsPrefix(at)
        if n < 1 || before.jsTrim.isEmpty || before.jsTest("[.!?…]\(S)*\\z") { return all }   // a list number or a new sentence
        var ending = ENDING.first { before.jsTest($0.0, .caseInsensitive) }?.1
        if ending == nil && before.jsTest(AGAIN, .caseInsensitive) { ending = last }
        let upper = next.jsTest("^\\p{Lu}")
        if ending == nil {
            if next.jsTest(STARTER) { return all }                                          // "Er war 12. Dann ..."
            ending = upper ? (next.jsTest(NEUTER) ? "s" : next.jsTest(FEMININE) ? "" : "r") : "r"
        } else if upper {
            if ending == "r" && next.jsTest(NEUTER) { ending = "s" }                        // sein 1. Tor -> erstes
            if ending == "" && before.jsTest("(?:^|[\(S)(])der\(S)+\\z", .caseInsensitive) && next.jsTest(FEMININE)
                && !next.jsTest(NEUTER) { ending = "n" }                                    // der 4. Runde
        }
        last = ending!
        return ordinal(String(n)) + ending!
    })
}

/// core/src/text.ts spokenAmounts: amounts as apptor's front end reads them ("42,50 €" -> zweiundvierzig Euro fünfzig): EUR
/// after the number becomes €, € or EUR before it moves behind it, 42,- € loses its dash, 1.234,50 € its thousands dots,
/// 0,50 € is fünfzig Cent.
func spokenAmounts(_ text: String) -> String {
    var text = text.jsReplace("([0-9])\(S)?EUR(?![\\p{L}0-9])", template: "$1 €")
    text = text.jsReplace("(?<![\\p{L}0-9])(?:€|EUR)\(S)?([0-9]+(?:\\.[0-9]{3})*(?:,[0-9]{1,2})?)(?![0-9,.]?[0-9])", template: "$1 €")
    text = text.jsReplace("([0-9]),[-–]{1,2}(?=\(S)?(?:€|Euro(?!\\p{L})))", template: "$1")
    text = text.jsReplace("(?<![0-9.,])[0-9]{1,3}(?:\\.[0-9]{3})+(?=(?:,[0-9]{1,2})?\(S)?(?:€|Euro(?!\\p{L})))") { g in
        g[0]!.replacingOccurrences(of: ".", with: "")
    }
    // under one Euro: 0,50 € -> fünfzig Cent, 0,01 € -> ein Cent
    return text.jsReplace("(?<![0-9.,])0,([0-9]{2})\(S)?(?:€|Euro(?!\\p{L}))") { g in
        let c = Int(g[1]!)!
        return c == 0 ? g[0]! : c == 1 ? "ein Cent" : "\(c) Cent"
    }
}

/// core/src/text.ts spokenNumbers: 7.500 -> 7500; 30 000 (a plain space; not after a label such as Tabelle, in a list or
/// from a 0) -> 30000; 1.234,5 -> tausendzweihundertvierunddreißig Komma fünf; 12.26 Uhr -> 12:26 Uhr; 6:5, 2:1-Sieg,
/// 1-0-Auswärtssieg, das 1-2 war -> 6 zu 5; 2027-2028 -> 2027 bis 2028; 2027/28 -> 2027 28, 2027/2030 -> 2027 bis 2030;
/// 3D -> 3 D; 1960er -> neunzehnhundertsechziger. (Ö1 -> Ö 1 is the last step of spokenDates.)
private let RESULT = "^-\\p{L}*(?:sieg|niederlage|erfolg|remis|unentschieden|pleite|triumph|endstand|halbzeitstand|pausenstand|zwischenstand|führung)"
func spokenNumbers(_ text: String) -> String {
    var text = text.jsReplace("(?<![0-9.,])[0-9]{1,3}(?:[.\\u00A0\\u202F\\u2009][0-9]{3})+(?![0-9]|\\.[0-9])") { g in
        g[0]!.jsReplace("[^0-9]", template: "")
    }
    let t0 = text
    text = t0.jsReplace("(?<![0-9.,])(?<![0-9][.,;]?\(S))[1-9][0-9]{0,2}(?: [0-9]{3})+(?![0-9]|\\.[0-9])", at: { g, at in
        let word = t0.jsPrefix(at).jsFirst("(\\p{L}+)\\.?\(S)+\\z", group: 1) ?? ""
        return word.jsTest(NUMBERED) || word.jsTest(LETTERED) ? g[0]! : g[0]!.jsReplaceAll(" ", "")
    })
    // 1100 to 1999 with decimals: apptor would read the whole number as a year (1234,5 -> zwölfhundertvierunddreißig)
    text = text.jsReplace("(?<![0-9.,])(1[1-9][0-9][0-9]),([0-9]+)(?![0-9,]|\(S)?(?:€|Euro(?!\\p{L})))") { g in
        "\(cardinal(g[1]!)) Komma \(g[2]!.map { cardinal(String($0)) }.joined(separator: " "))"
    }
    text = text.jsReplace("(?<![0-9.,])([01]?[0-9]|2[0-4])\\.([0-5][0-9])(?=\(S)?Uhr(?!\\p{L}))", template: "$1:$2")
    text = text.jsReplace("(?<![0-9.,:\\p{L}\\-])(1[5-9][0-9][0-9]|20[0-9][0-9])[-–](1[5-9][0-9][0-9]|20[0-9][0-9])(?![0-9\\p{L}])",
                          template: "$1 bis $2")
    text = text.jsReplace("(?<![0-9.,:/\\p{L}\\-])(1[5-9][0-9][0-9]|20[0-9][0-9])/([0-9][0-9]|1[5-9][0-9][0-9]|20[0-9][0-9])(?![0-9/\\p{L}]|[.,][0-9])") { g in
        let a = Int(g[1]!)!, b = g[2]!
        var to = b.count == 2 ? a / 100 * 100 + Int(b)! : Int(b)!
        if to <= a && b.count == 2 { to += 100 }
        if to <= a { return g[0]! }
        return to == a + 1 && to / 100 == a / 100 ? "\(g[1]!) \(to % 100)" : "\(g[1]!) bis \(to)"
    }
    text = text.jsReplace("(?<![\\p{L}0-9.,])([0-9]{1,2})(\\p{Lu})(?![\\p{L}0-9])", template: "$1 $2")
    let t1 = text
    text = t1.jsReplace("(?<![0-9.,:\\p{L}\\-])([0-9]{1,2})([\\-:])([0-9]{1,2})(?![0-9:])", at: { g, at in
        let all = g[0]!, a = g[1]!, sep = g[2]!, b = g[3]!
        let after = (t1 as NSString).substring(from: at + (all as NSString).length)
        let result = after.jsTest(RESULT, .caseInsensitive) || (sep == ":" && b.count == 1)
            || (sep == "-" && t1.jsPrefix(at).jsTest("(?:^|[\(S)(])(?:das|ein|zum|beim|dem|einem)\(S)+\\z", .caseInsensitive)
                && !after.jsTest("^-|^\(S)+\\p{Lu}"))
        return result ? "\(a) zu \(b)" : all
    })
    return text.jsReplace("(?<![0-9.,])(1[1-9])([0-9])0(er|ern|ers)(?!\\p{L})") { g in
        let d = Int(g[2]!)!
        return "\(cardinal(g[1]!))hundert\(d > 0 ? cardinal(d * 10) : "")\(g[3]!)"
    }
}

func spokenDates(_ text: String, austrian: Bool) -> String {
    var text = spokenNumbers(spokenAmounts(text))
    func year(_ y: String) -> String {
        let n = Int(y)!
        return n >= 2010 && n <= 2099 ? "zwanzig \(cardinal(n % 100))" : y
    }
    text = text.jsReplace("(?<![0-9.,])([0-9]{1,2})\\.\(S)?([0-9]{1,2})\\.(?:\(S)?([0-9]{4})(?![0-9]))?(?![0-9])") { g in
        let d = Int(g[1]!)!, m = Int(g[2]!)!
        guard d >= 1 && d <= 31 && m >= 1 && m <= 12 else { return g[0]! }
        return "\(d). \(austrian && m == 1 ? "Jänner" : MONTHS[m - 1])\(g[3].map { " " + $0 } ?? "")"
    }
    let t1 = text
    text = t1.jsReplace("(?<![0-9.,])([0-9]{1,2})\\. (\(MONTH))(?:( )([0-9]{4})(?![0-9]))?", at: { g, at in
        let d = Int(g[1]!)!
        if d < 1 || d > 31 { return g[0]! }
        let before = t1.jsPrefix(at)
        let word = ordinal(String(d)) + (before.jsTest("(?:^|[\(S)(])der\(S)+\\z", .caseInsensitive) ? ""
            : before.jsTest(N_FORM, .caseInsensitive) ? "n" : "r")
        return "\(word) \(g[2]!)\(g[4].map { " " + year($0) } ?? "")"
    })
    // a year on its own: not a quantity ("2024 Euro", "2024 Besucher", "rund 2024")
    let t2 = spokenOrdinals(spokenRomans(text))
    text = t2.jsReplace("(?<![0-9.,\\p{L}\\-])(20[1-9][0-9])(?![0-9]|[.,][0-9]|\(S)*[€%$]|\(S)+\\p{Lu})", at: { g, at in
        t2.jsPrefix(at).jsTest("(?:rund|etwa|circa|ca\\.|über|unter|knapp|fast|mehr als|weniger als|genau)\(S)+\\z", .caseInsensitive)
            ? g[0]! : year(g[1]!)
    })
    return text.jsReplace("(?<![\\p{L}0-9])(\\p{Lu}{1,3})([0-9]{1,2})(?![\\p{L}0-9])", template: "$1 $2")
}

/// tts-reader.ts speakable: separators between parts of a line ("Von der Redaktion · 3. März 2024", "Wien | Kultur")
/// become a pause; a dot between two numbers (3·4) stays.
func speakable(_ text: String) -> String {
    text.jsReplace("(?<![0-9])\(S)*[·•|]\(S)*|\(S)*[·•|]\(S)*(?![0-9])", template: ", ").jsReplace("^, |, \\z", template: "")
}
