import Foundation

// Text normalisation and chunking (apptor-tts.js normalizeText, makePrepare, makeNormalizeGerman, makeChunks).

private let QUOTES: [Unicode.Scalar: String] = [
    "‘": "'", "’": "'", "‚": "'", "‛": "'", "`": "'", "´": "'", "“": "\"", "”": "\"", "„": "\"", "‟": "\"",
    "«": "\"", "»": "\"", "–": "—", "―": "—", "[": "(", "{": "(", "]": ")", "}": ")",
]

func normalizeText(_ text: String) -> String {
    var out = ""
    for c in text.precomposedStringWithCompatibilityMapping.unicodeScalars {
        if let q = QUOTES[c] { out += q } else { out.unicodeScalars.append(c) }
    }
    out = out.jsReplace("\\.{3,}", template: "…")
    out = out.jsReplace("-{2,}|\(S)-\(S)", template: "—")
    return out.jsReplace("\(S)+", template: " ").jsTrim
}

/// Front-end tables (frontend-de.json).
struct FrontEndTables: Decodable, Sendable {
    let symbols: [String]
    let phones: [String]
    let vowels: [String]
    let punctuation: [String]
    let specials: [String: String]
    let fallback: [String: [String]]
    let chunk_abbreviations: [String]
    let months: [String]
    let abbreviations: [[String]]
}

struct TextNormalizer: Sendable {
    let F: FrontEndTables
    private let punct: Set<String>
    private let abbrev: Set<String>

    init(_ F: FrontEndTables) {
        self.F = F
        punct = Set(F.punctuation)
        abbrev = Set(F.chunk_abbreviations)
    }

    private func abbreviations(_ text: String) -> String {
        var text = text
        for pair in F.abbreviations { text = text.jsReplaceAll(pair[0], pair[1]) }
        return text
    }

    /// abbreviations, then the formulas: on the raw text, before quotes and brackets are unified
    func prepare(_ text: String) -> String { speakMath(abbreviations(text)) }

    func normalizeGerman(_ text: String) -> String {
        var text = abbreviations(text)
        func time(_ h: String, _ m: String) -> String {
            (Int(h) == 1 ? "ein Uhr" : "\(cardinal(h)) Uhr") + ((Int(m) ?? 0) != 0 ? " \(cardinal(m))" : "")
        }
        let months = F.months.joined(separator: "|")
        let dative: Set<String> = ["am", "vom", "zum", "im", "ab dem", "bis zum", "seit dem", "dem", "den"]
        text = text.jsReplace("\(B0)([0-9]{1,2}):([0-9]{2})\(S)*Uhr\(B1)") { g in time(g[1]!, g[2]!) }
        text = text.jsReplace("\(B0)([0-9]{1,2}):([0-9]{2})\(B1)") { g in time(g[1]!, g[2]!) }
        text = text.jsReplace("\(B0)([0-9]+),([0-9]{2})\(S)*Euro\(B1)") { g in
            "\(cardinal(g[1]!)) Euro" + ((Int(g[2]!) ?? 0) != 0 ? " \(cardinal(g[2]!))" : "")
        }
        text = text.jsReplace("\(B0)((?:[Aa]m|[Vv]om|[Zz]um|[Bb]is zum|[Ss]eit dem|[Aa]b dem) )?([0-9]{1,2})\\. (\(months))\(B1)") { g in
            let prefix = g[1] ?? ""
            var word = ordinal(g[2]!)
            if dative.contains(prefix.jsTrim.lowercased()) { word += "n" }
            return "\(prefix)\(word) \(g[3]!)"
        }
        text = text.jsReplace("\(B0)(1[1-9][0-9][0-9])\(B1)") { g in year(g[1]!) }
        text = text.jsReplace("([0-9]+),([0-9]+)") { g in
            "\(cardinal(g[1]!)) Komma " + g[2]!.map { cardinal(String($0)) }.joined(separator: " ")
        }
        text = text.jsReplace("(?<![\\p{L}\\p{N}_-])-([0-9]+)") { g in "minus " + g[1]! }
        text = text.jsReplace("[0-9]+") { g in cardinal(g[0]!) }
        text = text.jsReplace("\(B0)ein(hundert|tausend)", template: "$1")
        return text.jsReplace("\(S)+", template: " ").jsTrim
    }

    /// Text -> pieces: (true, punctuation mark) or (false, words).
    func chunks(_ text: String) -> [(Bool, String)] {
        func isDigit(_ c: String) -> Bool { c.jsTest("\\p{N}") }
        func isAlpha(_ c: String) -> Bool { c.jsTest("\\p{L}") }
        func isAlnum(_ c: String) -> Bool { c.jsTest("[\\p{L}\\p{N}]") }
        var out: [(Bool, String)] = []
        let chars = text.codePoints
        var start = 0
        for i in chars.indices {
            let c = chars[i]
            if !punct.contains(c) { continue }
            let prev = i > 0 ? chars[i - 1] : "", next = i + 1 < chars.count ? chars[i + 1] : ""
            if c == "'", !prev.isEmpty, !next.isEmpty, isAlnum(prev), isAlnum(next) { continue }
            if ".,:".contains(c), !prev.isEmpty, !next.isEmpty, isDigit(prev), isDigit(next) { continue }
            if c == ".", !prev.isEmpty, isDigit(prev), next == " ", i + 2 < chars.count, isAlnum(chars[i + 2]) { continue }
            if c == "." {
                let before = chars[0..<i].joined()
                if let m = before.jsMatches("([A-Za-z]+)\\z").first, abbrev.contains(m[1]!.lowercased()) { continue }
                if !prev.isEmpty, !next.isEmpty, isAlpha(prev), isAlpha(next) { continue }
            }
            let piece = chars[start..<i].joined().jsTrim
            if !piece.isEmpty { out.append((false, piece)) }
            out.append((true, c))
            start = i + 1
        }
        let rest = chars[start...].joined().jsTrim
        if !rest.isEmpty { out.append((false, rest)) }
        return out
    }

    /// The text the letters-to-phonemes step reads.
    func pieces(_ text: String) -> [(Bool, String)] {
        chunks(normalizeText(normalizeGerman(normalizeText(prepare(text)))))
    }
}

// Sentences as the web widget reads them (sentences.ts sentences): split after . ! ? … before a capital or digit, not
// after abbreviations, ordinal numbers or single letters.
private let SENTENCE_END = "(?:(?<=[.!?…])|(?<=[.!?…][\"')\\]“»]))\(S)+(?=[\"'(\\[„»]?[A-ZÄÖÜ0-9])"
private let NOT_AN_END_DE = "(?:(?:^|(?<=\(S)|\\())(?:ca|bzw|usw|vgl|ggf|evtl|inkl|exkl|zzgl|bspw|sog|nr|str|tel|abs|hr|fr|dr|prof|st|mio|mrd|jh|jan|feb|mär|apr|jun|jul|aug|sep|sept|okt|nov|dez|[a-zäöü])|[0-9])\\.\\z"

/// sentences.ts sentences(text), on text whose white space is already collapsed to single spaces.
func widgetSentences(_ text: String) -> [String] {
    var parts: [String] = []
    var current = ""
    for piece in text.jsSplit(SENTENCE_END) {
        current = current.isEmpty ? piece : "\(current) \(piece)"
        if !current.jsTest(NOT_AN_END_DE, .caseInsensitive) { parts.append(current); current = "" }
    }
    if !current.isEmpty { parts.append(current) }
    return parts.filter { $0.jsTest("[\\p{L}\\p{N}]") }
}

/// apptor's split of a text into sentences (Voice.parts, ApptorModel.speak).
func apptorSentences(_ text: String) -> [String] {
    text.jsTrim.jsSplit("(?<=[.!?…])\(S)+").filter { !$0.isEmpty }
}

/// ApptorModel.speak's split (core/src/apptor.ts), after spokenDates: at . ! ? … and white space, but not after a one- or
/// two-digit number with its dot when a lower-case word follows. JS: (?<=[.!?…])(?<!(?<![\d.])\d{1,2}\.(?=\s+\p{Ll}))\s+;
/// ICU refuses the lookahead of unbounded length inside the lookbehind, so: not after such a number, or not before a
/// lower-case word (the lookahead looks from the same place, the end of the dot).
func modelSentences(_ text: String) -> [String] {
    text.jsSplit("(?<=[.!?…])(?:(?<!(?<![0-9.])[0-9]{1,2}\\.)|(?!\(S)+\\p{Ll}))\(S)+").filter { !$0.isEmpty }
}

/// Clauses: split after , ; : — (Voice.parts).
func clauses(_ text: String) -> [String] { text.jsSplit("(?<=[,;:—])\(S)+") }
