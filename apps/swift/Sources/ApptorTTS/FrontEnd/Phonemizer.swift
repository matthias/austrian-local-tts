import Foundation

/// Model input for one piece of text: symbols, their ids and stress levels.
public struct Phonemes: Equatable, Sendable {
    public let symbols: [String]
    public let ids: [Int64]
    public let stress: [Int64]
}

struct NothingToPronounce: Error {}

/// Phones -> tokens (apptor-tts.js makeTokenize).
struct Tokenizer: Sendable {
    let F: FrontEndTables
    private let ids: [String: Int64]
    private let phones: Set<String>
    private let vowels: Set<String>

    init(_ F: FrontEndTables) {
        self.F = F
        var ids: [String: Int64] = [:]
        for (i, s) in F.symbols.enumerated() { ids[s] = Int64(i) }
        self.ids = ids
        phones = Set(F.phones)
        vowels = Set(F.vowels)
    }

    func canonical(_ phone: String) -> [String]? {
        if phones.contains(phone) { return [phone] }
        if let f = F.fallback[phone] { return f }
        let stripped = String(String.UnicodeScalarView(phone.decomposedStringWithCanonicalMapping.unicodeScalars
            .filter { !$0.properties.generalCategory.isMark }))
        for cand in [stripped, stripped.replacingOccurrences(of: "ː", with: "", options: .literal), stripped + "ː"] {
            if cand != phone && phones.contains(cand) { return [cand] }
            if cand != phone, let f = F.fallback[cand] { return f }
        }
        return nil
    }

    func tokenize(_ pieces: [Piece]) throws -> Phonemes {
        let bos = F.specials["bos"]!, eos = F.specials["eos"]!, sp = F.specials["sp"]!, unk = F.specials["unk"]!
        var symbols = [bos], stress: [Int64] = [0]
        for piece in pieces {
            switch piece {
            case let .punctuation(value):
                if symbols.last != value { symbols.append(value); stress.append(0) }
            case let .words(words):
                for word in words {
                    let last = symbols.last!
                    if phones.contains(last) || last == unk { symbols.append(sp); stress.append(0) }
                    for unit in word {
                        let mapped = canonical(unit.phone) ?? [unk]
                        let carrier = mapped.firstIndex { vowels.contains($0) } ?? 0
                        for (i, p) in mapped.enumerated() {
                            symbols.append(p)
                            stress.append(i == carrier ? Int64(unit.stress) : 0)
                        }
                    }
                }
            }
        }
        symbols.append(eos); stress.append(0)
        if !symbols.contains(where: { phones.contains($0) || $0 == unk }) { throw NothingToPronounce() }
        return Phonemes(symbols: symbols, ids: symbols.map { ids[$0] ?? 0 }, stress: stress)
    }
}

private extension Unicode.GeneralCategory {
    var isMark: Bool { self == .nonspacingMark || self == .spacingMark || self == .enclosingMark }
}

enum Piece {
    case punctuation(String)
    case words([[Unit]])
}

/// One piece of a sentence for the speech model, with its place in the sentence (UTF-16 offsets).
struct Part {
    let phonemes: Phonemes
    let text: String
    let range: Range<Int>?
}

/// Text -> model input (apptor-tts.js makeFrontEnd, Voice.parts).
final class Phonemizer {
    let normalizer: TextNormalizer
    let tokenizer: Tokenizer
    let g2p: G2P
    let maxTokens: Int

    init(tables: FrontEndTables, g2p: G2P, maxTokens: Int) {
        normalizer = TextNormalizer(tables)
        tokenizer = Tokenizer(tables)
        self.g2p = g2p
        self.maxTokens = maxTokens
    }

    func phonemize(_ text: String, austrian: Bool) throws -> Phonemes {
        var pieces: [Piece] = []
        for (isPunct, piece) in normalizer.pieces(text) {
            pieces.append(isPunct ? .punctuation(piece) : .words(try g2p.words(piece, austrian)))
        }
        return try tokenizer.tokenize(pieces)
    }

    /// Voice.parts: sentences, then clauses, so that no piece exceeds the token limit. quickStart: a first sentence
    /// longer than 60 characters is also cut at its commas. A piece that cannot be pronounced is skipped.
    /// ApptorModel.speak (core/src/apptor.ts) for one sentence of the widget, after tts-reader.ts speakable: dates, ordinals and Roman numerals as they are
    /// said, apptor's sentence split (no break after "3." before a lower-case word), then Voice.parts for each, the
    /// first with quickStart.
    func parts(_ text: String, austrian: Bool, quickStart: Bool = false) throws -> [Part] {
        var out: [Part] = []
        for (s, sentence) in modelSentences(spokenDates(speakable(text).jsTrim, austrian: austrian)).enumerated() {
            out += try voiceParts(sentence, austrian: austrian, quickStart: quickStart && s == 0)
        }
        return out
    }

    /// apptor-tts.js Voice.parts.
    func voiceParts(_ text: String, austrian: Bool, quickStart: Bool = false) throws -> [Part] {
        var out: [Part] = []
        var sentences = apptorSentences(text)
        if quickStart, let first = sentences.first, first.jsLength > 60 {
            sentences.replaceSubrange(0..<1, with: clauses(first))
        }
        var cursor = 0
        let ns = text as NSString
        func locate(_ piece: String) -> Range<Int>? {
            let r = ns.range(of: piece, options: .literal, range: NSRange(location: cursor, length: ns.length - cursor))
            guard r.location != NSNotFound else { return nil }
            cursor = r.location + r.length
            return r.location..<(r.location + r.length)
        }
        for sentence in sentences {
            try Task.checkCancellation()
            let range = locate(sentence)
            let p: Phonemes
            do { p = try phonemize(sentence, austrian: austrian) } catch is NothingToPronounce { continue }
            if p.ids.count <= maxTokens { out.append(Part(phonemes: p, text: sentence, range: range)); continue }
            var pieces = clauses(sentence)
            if pieces.count == 1 {
                let w = sentence.components(separatedBy: " ")
                let h = w.count >> 1
                pieces = [w[0..<h].joined(separator: " "), w[h...].joined(separator: " ")]
            }
            for piece in pieces {
                for sub in try voiceParts(piece, austrian: austrian) {      // (placed at the whole sentence)
                    out.append(Part(phonemes: sub.phonemes, text: sub.text, range: range))
                }
            }
        }
        return out
    }
}
