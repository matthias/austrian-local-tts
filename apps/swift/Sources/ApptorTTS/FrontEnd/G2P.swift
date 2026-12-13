import Foundation

/// A phone with its stress: 0 none, 1 main, 2 secondary.
struct Unit: Equatable, Sendable {
    var phone: String
    var stress: Int
    init(_ phone: String, _ stress: Int) { self.phone = phone; self.stress = stress }
}

struct G2PMeta: Decodable, Sendable {
    let chars: [String]
    let units: [String]
    let max_len: Int
}

/// Letters to phones (apptor-tts.js G2P, with core/src/g2p.ts splitCompounds layered on top when dictionaries are
/// loaded). Lookups in this order: Austrian readings (accent >= 0.5: lexicon, apptor's table, Leo), then the plain ones
/// (lexicon, Wiktionary and the anglicisms, apptor's exceptions), then the English fallback (CMUdict, any case), then the
/// letters-to-phonemes model. Not thread-safe: one per voice.
final class G2P {
    private let session: ORTSession
    private let meta: G2PMeta
    private let charIds: [String: Int64]
    private let lexicon: [String: String]
    private let apptorExceptions: [String: String]
    private let apptorAustrian: [String: String]
    private let plain: [DictionaryMap]
    private let english: WordTable?
    private let austrianDictionary: DictionaryMap?
    private let known: WordTable?
    private let spell: Set<String>
    private let asWord: Set<String>
    private(set) var cache: [String: [Unit]] = [:]
    var modelRuns = 0

    init(session: ORTSession, meta: G2PMeta, lexicon: [String: String], exceptions: [String: String],
         austrian: [String: String], plain: [WordTable], austrianDictionary: WordTable?, known: WordTable?,
         english: WordTable? = nil, abbreviations: [String: String] = [:]) {
        self.session = session
        self.meta = meta
        var ids: [String: Int64] = [:]
        for (i, c) in meta.chars.enumerated() { ids[c] = Int64(i) }   // new Map(): the last one wins
        charIds = ids
        self.lexicon = lexicon
        apptorExceptions = exceptions
        apptorAustrian = austrian
        self.plain = plain.map(DictionaryMap.init)
        self.english = english
        self.austrianDictionary = austrianDictionary.map(DictionaryMap.init)
        self.known = known
        spell = Set((abbreviations["_letters"] ?? "").split(separator: " ").map(String.init))
        asWord = Set((abbreviations["_words"] ?? "").split(separator: " ").map(String.init))
    }

    var splitsCompounds: Bool { known != nil && known!.count > 0 }

    // the merged maps of loadApptor: exceptions = {...apptor, ...plain, ...lexicon}, then the English fallback by
    // w.toLowerCase(); austrian = {...at, ...apptor, ...lexicon}. The front of a hyphenated compound ("ORF-" of
    // ORF-Anfrage) is looked up without its hyphen.
    func exception(_ w: String) -> String? {
        let bare = G2P.bareWord(w)
        return merged(w) ?? (bare != w ? merged(bare) : nil) ?? nonEmptyValue(english?.phones(bare.lowercased()))
    }

    static func bareWord(_ w: String) -> String { w.jsLength > 1 && w.hasSuffix("-") ? String(w.dropLast()) : w }

    private func merged(_ w: String) -> String? {
        nonEmptyValue(lexicon[w]) ?? plain.lazy.compactMap { $0.lookup(w) }.first ?? nonEmptyValue(apptorExceptions[w])
    }

    func austrianEntry(_ w: String) -> String? {
        nonEmptyValue(lexicon[w]) ?? nonEmptyValue(apptorAustrian[w]) ?? austrianDictionary?.lookup(w)
    }

    private func nonEmptyValue(_ s: String?) -> String? { s?.isEmpty == false ? s : nil }

    static func units(_ text: String) -> [Unit] {
        text.jsSplit("\(S)+").filter { !$0.isEmpty }.compactMap { u in
            let stress = u.contains("ˈ") ? 1 : u.contains("ˌ") ? 2 : 0
            let phone = u.replacingOccurrences(of: "ˈ", with: "", options: .literal)
                .replacingOccurrences(of: "ˌ", with: "", options: .literal)
            return phone.isEmpty ? nil : Unit(phone, stress)
        }
    }

    /// (a phone with ˈ = the main stress moves to this part: Hypothese, Synthese, Prothese)
    private static let SUFFIXES = [("saucen", "z oːˌ s ə n"), ("sauce", "z oːˌ s ə"), ("datums", "d ɑːˌ t ʊ m s"),
                                   ("datum", "d ɑːˌ t ʊ m"), ("thesen", "t eːˈ z ə n"), ("these", "t eːˈ z ə")]

    /// "Kaffee" always with a long, stressed "ee", also in compounds
    static func kaffee(_ w: String, _ units: [Unit]) -> [Unit] {
        let lw = w.lowercased()
        if !lw.contains("kaffee") { return units }
        let ph = units.map(\.phone)
        var i = 0
        while i + 3 < ph.count {
            if ph[i] == "k", ph[i + 1] == "a", ph[i + 2] == "f", ph[i + 3] == "eː" {
                let lead = lw.hasPrefix("kaffee")
                var out = units.map { Unit($0.phone, lead && $0.stress == 1 ? 2 : $0.stress) }
                out[i + 1] = Unit("a", 0)
                out[i + 3] = Unit("eː", lead ? 1 : (units[i + 3].stress != 0 ? units[i + 3].stress : 2))
                return out
            }
            i += 1
        }
        return units
    }

    /// Primzahl, Primfaktor (and compounds) with a long i
    static func prim(_ w: String, _ units: [Unit]) -> [Unit] {
        let lw = w.lowercased()
        var units = units
        if lw.hasPrefix("primzahl") || lw.hasPrefix("primfaktor"), units.count > 2,
           units[0].phone == "p", units[1].phone == "ɾ", units[2].phone == "ɪ" {
            units[2] = Unit("iː", units[2].stress)
        }
        return units
    }

    /// Austrian standard pronunciation, systematic: final -ig as [ik], voiceless s, Chem-/Chin-/Chir- with k
    static func austrianRules(_ w: String, _ units: [Unit]) -> [Unit] {
        var units = units.map { Unit($0.phone == "z" ? "s" : $0.phone, $0.stress) }
        let spelled = w.jsMatches("ig(?=\\z|[^aeiouäöüy])|ich", .caseInsensitive).map { $0[0]!.lowercased() }
        if spelled.contains("ig") {
            var pairs: [Int] = []
            var i = 0
            while i + 1 < units.count {
                if units[i].phone == "ɪ", units[i + 1].phone == "ç" { pairs.append(i) }
                i += 1
            }
            if pairs.count == spelled.count {
                for (k, i) in pairs.enumerated() where spelled[k] == "ig" { units[i + 1] = Unit("k", units[i + 1].stress) }
            }
        }
        let lw = w.lowercased()
        if lw.hasPrefix("chem") || lw.hasPrefix("chin") || lw.hasPrefix("chir"), let first = units.first,
           ["ç", "ʃ", "x"].contains(first.phone) {
            units[0] = Unit("k", first.stress)
        }
        return units
    }

    /// core/src/g2p.ts abbreviations: g2p.word as patched there (spelled letters joined; a word in capitals no list has
    /// goes to the model with only its first letter a capital), then apptor's word.
    func word(_ w: String, _ austrian: Bool = false) throws -> [Unit] {
        let bare = G2P.bareWord(w)
        if let letters = spelled(bare, austrian) { return letters.flatMap { $0 } }
        var w = w
        if bare.codePoints.count > 1 && bare.jsTest(G2P.CAPITALS) && listed(bare, austrian) == nil {
            w = String(bare.prefix(1)) + bare.dropFirst().lowercased() + String(w.dropFirst(bare.count))
        }
        let units = G2P.prim(w, G2P.kaffee(w, try word1(w, austrian)))
        return austrian ? G2P.austrianUnits(w, G2P.austrianRules(w, units)) : units
    }

    private static let VOWEL_PHONES: Set<String> = ["a", "ɑ", "ɑː", "ɛ", "ɛː", "eː", "ə", "ɐ", "ɜ", "ɪ", "i", "iː", "ɔ", "oː",
        "ʊ", "uː", "y", "yː", "œ", "øː", "aɪ", "aʊ", "ɔø", "ʊɐ"]
    private static let GLIDE_BEFORE: Set<String> = ["a", "ɑ", "ɑː", "ɛ", "ɛː", "eː", "ɔ", "oː"]

    /// core/src/g2p.ts austrianUnits: Austrian readings after apptor's own, as Ö1 news readers say them. t s -> ts (Leo
    /// writes the affricate at a syllable's end as two phones: Gerichtshof); ts i a -> ts j a (sozial, Potenzial,
    /// Initiative; not ziehen); ö, ä or ü + h + en at the end, or + h + er before a vowel, contracted (erhöhen, höhere).
    static func austrianUnits(_ w: String, _ units: [Unit]) -> [Unit] {
        var out: [Unit] = []
        for u in units {
            if u.phone == "s", let last = out.last, last.phone == "t" { out[out.count - 1] = Unit("ts", Swift.max(last.stress, u.stress)) }
            else { out.append(u) }
        }
        var i = 0
        while i + 2 < out.count {
            if out[i].phone == "ts", out[i + 1].phone == "i" || (out[i + 1].phone == "iː" && out[i + 1].stress == 0),
               GLIDE_BEFORE.contains(out[i + 2].phone) {
                out[i + 2] = Unit(out[i + 2].phone, Swift.max(out[i + 1].stress, out[i + 2].stress))
                out[i + 1] = Unit("j", 0)
            }
            i += 1
        }
        if w.jsTest("[äöü]he(?:n\\z|r[aeiouäöü])", .caseInsensitive) {
            i = 0
            while i + 2 < out.count {
                if out[i].phone.hasSuffix("ː"), ["ə", "ɜ", "ɐ"].contains(out[i + 1].phone), out[i + 1].stress == 0,
                   (out[i + 2].phone == "n" && i + 3 == out.count) ||
                    (["r", "ɾ"].contains(out[i + 2].phone) && i + 3 < out.count && VOWEL_PHONES.contains(out[i + 3].phone)) {
                    out.remove(at: i + 1)
                }
                i += 1
            }
        }
        return out
    }

    /// word1 as patched by splitCompounds (when dictionaries are loaded), else the original.
    func word1(_ w: String, _ austrian: Bool = false) throws -> [Unit] {
        guard splitsCompounds else { return try word1Model(w, austrian) }
        if austrian || entry(w, austrian) != nil || cache[w] != nil { return try word1Model(w, austrian) }
        let parts = split(w, austrian).parts
        if parts.count < 2 && parts[0].link.isEmpty { return try word1Model(w, austrian) }
        let out = try compoundUnits(parts, austrian) { try self.word1Model($0, $1) }.flatMap { $0 }
        cache[w] = out
        return out
    }

    /// apptor-tts.js G2P.word1: tables, cache, the -sauce/-datum/-these endings, else the model.
    func word1Model(_ w: String, _ austrian: Bool = false) throws -> [Unit] {
        if austrian, let e = austrianEntry(w) { return G2P.units(e) }
        if let e = exception(w) { return G2P.units(e) }
        if let c = cache[w] { return c }
        let lw = w.lowercased()
        for (suffix, phones) in G2P.SUFFIXES where lw.hasSuffix(suffix) && w.codePoints.count > suffix.codePoints.count + 1 {
            var first = try word1(w.jsSlice(0, w.jsLength - suffix.jsLength), austrian)
            if phones.contains("ˈ") { first = first.map { Unit($0.phone, 0) } }
            let r = first + G2P.units(phones)
            cache[w] = r
            return r
        }
        let letters = w.codePoints
        let result: [Unit]
        if letters.count > meta.max_len {
            let half = letters.count / 2
            result = try word(letters[0..<half].joined()) + word(letters[half...].joined())
        } else {
            result = try model(letters)
        }
        if cache.count < 50000 { cache[w] = result }
        return result
    }

    private func model(_ letters: [String]) throws -> [Unit] {
        modelRuns += 1
        let ids = letters.map { charIds[$0] ?? 1 }
        let out = try session.run([("chars", .int64(ids, [1, Int64(ids.count)]))], outputs: ["logp"])[0]
        let T = Int(out.shape[1]), C = Int(out.shape[2])
        let blank = meta.units.count
        var units: [String] = []
        var prev = -1
        out.values.withUnsafeBufferPointer { d in
            for t in 0..<T {
                var best = 0
                var bv = -Float.infinity
                for c in 0..<C where d[t * C + c] > bv { bv = d[t * C + c]; best = c }
                if best != prev && best != blank { units.append(meta.units[best]) }
                prev = best
            }
        }
        return G2P.units(units.joined(separator: " "))
    }

    /// words of one chunk (patched by splitCompounds for the Austrian accent; a spelled abbreviation gives one word per
    /// letter, core/src/g2p.ts abbreviations)
    func words(_ piece: String, _ austrian: Bool = false) throws -> [[Unit]] {
        var out: [[Unit]] = []
        for w in piece.split(separator: " ", omittingEmptySubsequences: true).map(String.init) {
            if let letters = spelled(G2P.bareWord(w), austrian) { out.append(contentsOf: letters); continue }
            if splitsCompounds && austrian { out.append(contentsOf: try wordsSplit(w)); continue }
            let u = try word(w, austrian)
            if !u.isEmpty { out.append(u) }
        }
        return out
    }

    // ---------------------------------------------------------------- abbreviations (core/src/g2p.ts abbreviations)

    private static let LETTERS: [String: String] = ["a": "ɑː", "b": "b eː", "c": "ts eː", "d": "d eː", "e": "eː", "f": "ɛ f",
        "g": "ɡ eː", "h": "h ɑː", "i": "iː", "j": "j ɔ t", "k": "k ɑː", "l": "ɛ l", "m": "ɛ m", "n": "ɛ n", "o": "oː",
        "p": "p eː", "q": "k uː", "r": "ɛ ɾ", "s": "ɛ s", "t": "t eː", "u": "uː", "v": "f aʊ", "w": "v eː", "x": "ɪ k s",
        "y": "y p s ɪ l ɔ n", "z": "ts ɛ t", "ä": "ɛː", "ö": "øː", "ü": "yː", "ß": "ɛ s ts ɛ t"]
    private static let LETTERS_AUSTRIAN: [String: String] = ["j": "j eː", "q": "k v eː"]
    private static let VOWEL_LETTERS: Set<String> = ["a", "e", "i", "o", "u", "ä", "ö", "ü", "y"]
    private static let CAPITALS = "^[A-ZÄÖÜ]+\\z"
    private static let NOT_SPELLED = "^(?:[IVX]+|AB|AM|AN|DA|DU|EI|ER|ES|IM|IN|JA|JE|OB|SO|UM|WO|ZU|BE|BY|DO|GO|HI|IS|ME|MY|NO|OF|OH|ON|TO|UP|WE)\\z"
    private static let SYLLABLE: String = {
        let C = "[BCDFGHJKLMNPQRSTVWXZ]", V = "[AEIOUÄÖÜY]"
        return "^(?:(?:Y|\(C))(?:\(V)(?:\(C)|\(V)))|\(V)(?:\(V)\(C)|\(C)\(V))"
            + "|(?:S[CKLMNPTW]|[BDFGKPTW]R|[BCFGKPS]L|[CPST]H|TW|QU|KN)\(V)"
            + "|\(V)(?:LL|FF|SS|DD|GG|NN|TT|CK|SK|ST|NT|ND|LT|LD|RT|RD|RM|RN|NG|NK|FT|CT|PT|MP|LF|LM|LK|CH|X.?))\\z"
    }()

    /// a reading a list has (not the model's, not the English fallback)
    private func listed(_ w: String, _ austrian: Bool) -> String? {
        (austrian ? austrianEntry(w) : nil) ?? merged(w)
    }

    /// An abbreviation said letter by letter -> its letters, each a word with a main stress; else nil. For one the
    /// "_letters" list names, only the lexicon's reading wins (Wiktionary runs the letters of GmbH or ÖAMTC together).
    func spelled(_ w: String, _ austrian: Bool) -> [[Unit]]? {
        if w.jsTest(G2P.NOT_SPELLED) || (spell.contains(w) ? lexicon[w] != nil : listed(w, austrian) != nil) { return nil }
        let L = w.codePoints
        if !spell.contains(w) {
            if asWord.contains(w) || L.count < 2 || L.count > 6 || !L.allSatisfy({ G2P.LETTERS[$0.lowercased()] != nil }) { return nil }
            let capitals = L.filter { $0 != $0.lowercased() }.count, vowels = L.map { G2P.VOWEL_LETTERS.contains($0.lowercased()) }
            let caps = w.jsTest(G2P.CAPITALS)
            let short = caps && (L.count == 2 || (L.count == 3 && !w.jsTest(G2P.SYLLABLE) && !isKnown(w)))
            if !(short || (capitals >= 2 && !vowels.contains(true)) || (caps && L.count >= 4 && !vowels.suffix(3).contains(true))) {
                return nil
            }
        }
        return L.map { c in
            let l = c.lowercased()
            var units = G2P.units((austrian ? G2P.LETTERS_AUSTRIAN[l] : nil) ?? G2P.LETTERS[l]!)
            if let v = units.firstIndex(where: { "aeiouyøɑɛɪɔ".contains($0.phone.first!) }) { units[v].stress = 1 }
            return units
        }
    }

    // ---------------------------------------------------------------- compounds (core/src/g2p.ts splitCompounds)

    struct Part: Equatable { var part: String; var link: String }
    /// best() results are shared objects, as in JavaScript: a caller may change the last part's link in place.
    final class Best {
        var parts: [Part]
        let links: Int
        let min: Int
        init(parts: [Part], links: Int, min: Int) { self.parts = parts; self.links = links; self.min = min }
    }
    private enum Memo { case none, some(Best) }
    private var memo: [String: Memo] = [:]
    private var addedKnown: Set<String> = []
    private var excluded: String?

    private static let SHORT = "^(dom|hof|weg|see|tor|amt|rat|bad|tag|bau|eck|ort|zug|bus|bahn)\\z"
    private static let SUFFIX = "^(innen|heit|keit|schaft|chen|lein|ling|ungen|nisse|lich|isch|bar|sam|haft|los|lose|losen|ende|end|erin|erinnen|ation|ationen|ismus|ität|ster|sten|stem|stes|ester|esten|estem|estes)\\z"
    private static let LINKS = ["", "s", "n", "en", "es"]
    /// a number word as apptor's number rules write it (sechsundzwanzig, einunddreißigsten): split into its numbers
    /// (zwei|tausend|vier|und|zwanzig), not by the dictionaries (sech|sund|zwanzig), and said as one word, no pause between
    /// the parts. Whole, the model misreads long ones (zweitausendvierundzwanzig: "v iː r").
    private static let NUMBER = "^(?:ein|eins|zwei|drei|vier|fünf|sech|sechs|sieb|sieben|acht|neun|zehn|elf|zwölf|zwanzig|ßig|zig|hundert|tausend|und)+(?:s?te[mnrs]?)?\\z"
    /// the numbers of a number word, first match in this order (core/src/g2p.ts NUMBER_PART)
    private static let NUMBER_PARTS = ["zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig",
        "dreizehn", "vierzehn", "fünfzehn", "sechzehn", "siebzehn", "achtzehn", "neunzehn", "hundert", "tausend", "eins", "ein",
        "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun", "zehn", "elf", "zwölf", "und"]
    private static func numberParts(_ w: String) -> [Part] {
        var parts: [Part] = [], rest = Substring(w)
        next: while !rest.isEmpty {
            let low = rest.lowercased()
            for t in NUMBER_PARTS where low.hasPrefix(t) {
                parts.append(Part(part: String(rest.prefix(t.count)), link: ""))
                rest = rest.dropFirst(t.count)
                continue next
            }
            break
        }
        if parts.isEmpty || (!rest.isEmpty && !String(rest).jsTest("^s?te[mnrs]?\\z", .caseInsensitive)) { return [Part(part: w, link: "")] }
        parts[parts.count - 1].part += rest
        return parts
    }
    private static let LINK_UNITS: [String: [Unit]] = ["": [], "s": [Unit("s", 0)], "n": [Unit("n", 0)],
        "en": [Unit("ə", 0), Unit("n", 0)], "es": [Unit("ə", 0), Unit("s", 0)], "er": [Unit("ɜ", 0)], "r": []]

    private func entry(_ w: String, _ austrian: Bool) -> String? {
        (austrian ? austrianEntry(w) : nil) ?? exception(w)
    }

    private func isKnown(_ w: String) -> Bool {
        let l = w.lowercased()
        if l == excluded { return false }
        return addedKnown.contains(l) || known?.contains(l) == true
    }

    private func isShort(_ w: String) -> Bool { w.jsTest(G2P.SHORT, .caseInsensitive) }

    /// the end of head that is the s of tail's st, sp or sch (Gazas|treifen: "s"; Grünst|reifen: "st"), else ""
    private static func takenS(_ head: String, _ tail: String) -> String {
        if head.jsTest("s\\z", .caseInsensitive) && tail.jsTest("^(?:t|p|ch)", .caseInsensitive) { return head.jsSlice(-1) }
        if head.jsTest("s[tp]\\z", .caseInsensitive) && tail.jsTest("^[rl]", .caseInsensitive) { return head.jsSlice(-2) }
        if head.jsTest("sch\\z", .caseInsensitive) && tail.jsTest("^[lmnw]", .caseInsensitive) { return head.jsSlice(-3) }
        return ""
    }
    private func isSuffix(_ w: String) -> Bool { w.jsTest(G2P.SUFFIX, .caseInsensitive) }

    /// the best split of w into known parts: fewest parts, then without linking letters, then the most even
    private func best(_ w: String, _ last: Bool) -> Best? {
        let key = w + (last ? "|" : "")
        if let m = memo[key] { if case let .some(b) = m { return b } else { return nil } }
        var out: Best?
        if isKnown(w) && (w.jsLength >= 4 || (last && isShort(w))) {
            out = Best(parts: [Part(part: w, link: "")], links: 0, min: w.jsLength)
        } else {
            let L = w.codePoints
            for (rank, link) in G2P.LINKS.enumerated() {
                var i = L.count - 3
                while i >= 4 + link.jsLength {
                    defer { i -= 1 }
                    let head = L[0..<i].joined(), tail = L[i...].joined()
                    if (!link.isEmpty && !head.hasSuffix(link)) || isSuffix(tail) { continue }
                    // a short last part that is a linking s and a short word (Arbeit|stag): the s links (Arbeits|tag)
                    if link.isEmpty && L.count - i <= 4 && tail.jsTest("^s", .caseInsensitive) && isShort(tail.jsSlice(1)) { continue }
                    let h = link.isEmpty ? head : head.jsSlice(0, -link.jsLength)
                    if h.jsLength < 4 || !isKnown(h) { continue }
                    // a part does not end in the s of the next part's st, sp or sch when the split with that s at the
                    // next part's start also has known parts (Gaza|streifen, not Gazas|treifen)
                    let s = link.isEmpty ? G2P.takenS(h, tail) : ""
                    if !s.isEmpty && h.jsLength - s.jsLength >= 4 && isKnown(h.jsSlice(0, -s.jsLength))
                        && best((s + tail).jsCapitalized, true) != nil { continue }
                    guard let rest = best(tail.jsCapitalized, true) else { continue }
                    let c = Best(parts: [Part(part: h, link: link)] + rest.parts, links: rest.links + (rank != 0 ? 1 : 0),
                                 min: Swift.min(h.jsLength, rest.min))
                    if let o = out {
                        if c.parts.count < o.parts.count || (c.parts.count == o.parts.count &&
                            (c.links < o.links || (c.links == o.links && c.min >= o.min))) { out = c }
                    } else {
                        out = c
                    }
                }
            }
        }
        memo[key] = out.map { .some($0) } ?? Memo.none
        return out
    }

    /// A split: fresh parts, or a best() result shared with the memo.
    private enum Split {
        case fresh([Part])
        case shared(Best)
        var parts: [Part] { switch self { case let .fresh(p): p; case let .shared(b): b.parts } }
    }

    private func split(_ w: String, _ austrian: Bool) -> Split {
        let L = w.codePoints
        if w.jsTest(G2P.NUMBER, .caseInsensitive) { return .fresh(G2P.numberParts(w)) }
        if L.count < 8 { return .fresh([Part(part: w, link: "")]) }
        if let e = entry(w, austrian) {                   // listed: only a marked compound, into known parts
            if !e.contains("ˌ") { return .fresh([Part(part: w, link: "")]) }
            memo[w] = nil
            let lw = w.lowercased()
            excluded = lw                                 // its parts, not the word itself
            let b = best(w, false)
            excluded = nil
            addedKnown.insert(lw)
            memo.removeAll()
            if let b, b.parts.count > 1 { return .fresh(b.parts) }
            return .fresh([Part(part: w, link: "")])
        }
        if isKnown(w) { return .fresh([Part(part: w, link: "")]) }
        // -er of a place (Mariahilfer, Landstraßer): the place, then the ending
        if w.hasSuffix("er") {
            for (stem, link) in [(w.jsSlice(0, -2), "er"), (w.jsSlice(0, -1), "r")]
            where stem.jsLength >= 4 && (isKnown(stem) || best(stem, false) != nil) {
                return .fresh([Part(part: stem, link: link)])
            }
        }
        let b = best(w, false)
        if let b, b.parts.count == 2 { return .shared(b) }
        // unknown front + the longest known end; it beats a split into 3 or more parts when that end has 5+ letters
        var i = 4
        while i <= L.count - 3 {
            defer { i += 1 }
            let tail = L[i...].joined().jsCapitalized
            if !isKnown(tail) || isSuffix(tail) || !(tail.jsLength >= 4 || isShort(tail)) { continue }
            if b != nil && tail.jsLength < 5 { break }
            return .fresh([Part(part: L[0..<i].joined(), link: ""), Part(part: tail, link: "")])
        }
        if let b { return .shared(b) }
        return .fresh([Part(part: w, link: "")])
    }

    private func compoundUnits(_ parts: [Part], _ austrian: Bool, _ word: (String, Bool) throws -> [Unit]) throws -> [[Unit]] {
        var out: [[Unit]] = []
        for (k, p) in parts.enumerated() {
            var u = try word(k > 0 ? p.part.jsCapitalized : p.part, austrian).map { Unit($0.phone, k > 0 && $0.stress == 1 ? 2 : $0.stress) }
            if p.link == "r", let last = u.last, last.phone == "ə" { u[u.count - 1] = Unit("ɜ", 0) }   // Landstraße + r
            if p.link == "s", let last = u.last, last.phone == "t" {                                   // Staat + s
                u[u.count - 1] = Unit("ts", last.stress)
                out.append(u)
                continue
            }
            out.append(u + (G2P.LINK_UNITS[p.link] ?? []))
        }
        return out
    }

    /// Austrian: each word split into parts that go to the model as separate words (Kaffee | haus).
    private func wordsSplit(_ piece: String) throws -> [[Unit]] {
        var out: [[Unit]] = []
        for w in piece.split(separator: " ", omittingEmptySubsequences: true).map(String.init) {
            var parts: [Part] = []
            for (k, p) in split(w, true).parts.enumerated() {
                // each part split again where it is itself a marked compound (Kaffeehaus|kultur -> Kaffee|haus|kultur)
                let sub = split(k > 0 ? p.part.jsCapitalized : p.part, true)
                var subParts = sub.parts
                if subParts.count < 2 && subParts[0].link.isEmpty { parts.append(p); continue }
                if !p.link.isEmpty {
                    subParts[subParts.count - 1].link = p.link
                    if case let .shared(b) = sub { b.parts = subParts }       // as JavaScript changes the shared array
                }
                parts.append(contentsOf: subParts)
            }
            if parts.count > 1 || !parts[0].link.isEmpty {
                let u = try compoundUnits(parts, true) { try self.word($0, $1) }
                if w.jsTest(G2P.NUMBER, .caseInsensitive) { out.append(u.flatMap { $0 }) } else { out.append(contentsOf: u) }
            } else {
                for u in [try word(w, true)] where !u.isEmpty { out.append(u) }
            }
        }
        return out
    }
}
