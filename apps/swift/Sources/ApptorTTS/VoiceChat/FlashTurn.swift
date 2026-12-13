import Foundation

// flash-turn (https://huggingface.co/apptor/flash-turn, Apache-2.0): the decider of flash-voice, a small text classifier
// (distilbert-base-multilingual-cased, vocabulary cut to 38k pieces, ONNX int8, 73 MB) for both questions of the ear:
//   turn:  the person paused - is what they said a finished thought?           outputs 0-1: not_finished, finished
//   barge: the assistant speaks and the person says something - what is it?    outputs 2-4: interrupts, listens, other
// A port of core/src/voice-chat/flash-turn.ts (itself of flash-voice's decider.py and of the parts of Hugging Face
// tokenizers its tokenizer.json uses: BERT normalizer without lower case or accent stripping, BERT pre-tokenizer,
// WordPiece, [CLS] A [SEP] B [SEP], truncation "longest_first" to 96).

/// BERT WordPiece as Hugging Face tokenizers runs it for flash-turn's tokenizer.json (cased, accents kept).
public struct WordPiece: Sendable {
    let vocab: [String: Int64]
    let unk: Int64, cls: Int64, sep: Int64
    let prefix: String
    let maxChars: Int

    /// json: the contents of tokenizer.json.
    public init(json: Data) throws {
        guard let root = try JSONSerialization.jsonObject(with: json) as? [String: Any], let m = root["model"] as? [String: Any],
              m["type"] as? String == "WordPiece", let v = m["vocab"] as? [String: Any] else { throw ApptorError.badResource("tokenizer.json: not WordPiece") }
        if let n = root["normalizer"] as? [String: Any], n["lowercase"] as? Bool == true || n["strip_accents"] as? Bool == true {
            throw ApptorError.badResource("tokenizer.json: lower case / accent stripping not ported")
        }
        vocab = v.compactMapValues { ($0 as? NSNumber)?.int64Value }
        prefix = m["continuing_subword_prefix"] as? String ?? "##"
        maxChars = (m["max_input_chars_per_word"] as? NSNumber)?.intValue ?? 100
        guard let u = vocab[m["unk_token"] as? String ?? "[UNK]"], let c = vocab["[CLS]"], let s = vocab["[SEP]"] else {
            throw ApptorError.badResource("tokenizer.json: [UNK], [CLS] or [SEP] missing")
        }
        unk = u; cls = c; sep = s
    }

    private static func isControl(_ c: Unicode.Scalar) -> Bool {
        if c == "\t" || c == "\n" || c == "\r" { return false }
        switch c.properties.generalCategory {
        case .control, .format, .surrogate, .privateUse, .unassigned: return true
        default: return false
        }
    }
    private static func isWhitespace(_ c: Unicode.Scalar) -> Bool {
        c == " " || c == "\t" || c == "\n" || c == "\r" || c.properties.generalCategory == .spaceSeparator
    }
    /// Rust's char::is_ascii_punctuation or a Unicode punctuation category
    private static func isPunctuation(_ c: Unicode.Scalar) -> Bool {
        let v = c.value
        if (v >= 0x21 && v <= 0x2F) || (v >= 0x3A && v <= 0x40) || (v >= 0x5B && v <= 0x60) || (v >= 0x7B && v <= 0x7E) { return true }
        switch c.properties.generalCategory {
        case .connectorPunctuation, .dashPunctuation, .openPunctuation, .closePunctuation, .initialPunctuation, .finalPunctuation, .otherPunctuation: return true
        default: return false
        }
    }
    private static func isCjk(_ cp: UInt32) -> Bool {
        (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0x20000 && cp <= 0x2A6DF) || (cp >= 0x2A700 && cp <= 0x2B73F) ||
            (cp >= 0x2B740 && cp <= 0x2B81F) || (cp >= 0x2B920 && cp <= 0x2CEAF) || (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0x2F800 && cp <= 0x2FA1F)
    }

    /// BertNormalizer (clean_text, handle_chinese_chars) + BertPreTokenizer: words and single punctuation marks.
    func words(_ text: String) -> [[Unicode.Scalar]] {
        var clean: [Unicode.Scalar] = []
        for c in text.unicodeScalars {
            if c.value == 0 || c.value == 0xFFFD || WordPiece.isControl(c) { continue }
            if WordPiece.isWhitespace(c) { clean.append(" ") } else if WordPiece.isCjk(c.value) { clean += [" ", c, " "] } else { clean.append(c) }
        }
        var out: [[Unicode.Scalar]] = [], word: [Unicode.Scalar] = []
        for c in clean {
            if c.properties.isWhitespace { if !word.isEmpty { out.append(word) }; word = [] }
            else if WordPiece.isPunctuation(c) { if !word.isEmpty { out.append(word) }; out.append([c]); word = [] }
            else { word.append(c) }
        }
        if !word.isEmpty { out.append(word) }
        return out
    }

    /// Greedy longest match first; a word with a piece not in the vocabulary is [UNK] as a whole.
    public func ids(_ text: String) -> [Int64] {
        var out: [Int64] = []
        for chars in words(text) {
            if chars.count > maxChars { out.append(unk); continue }
            var pieces: [Int64] = [], start = 0, bad = false
            while start < chars.count {
                var end = chars.count, id: Int64?
                while end > start {
                    var s = String.UnicodeScalarView()
                    s.append(contentsOf: chars[start..<end])
                    id = vocab[(start > 0 ? prefix : "") + String(s)]
                    if id != nil { break }
                    end -= 1
                }
                guard let found = id else { bad = true; break }
                pieces.append(found)
                start = end
            }
            out += bad ? [unk] : pieces
        }
        return out
    }

    /// [CLS] a [SEP] b [SEP], cut "longest_first" to maxLength (as tokenizers' truncate_encodings).
    public func pair(_ a: String, _ b: String, maxLength: Int = 96) -> [Int64] {
        var x = ids(a), y = ids(b)
        let max = maxLength - 3
        if x.count + y.count > max {
            let swap = x.count > y.count
            var n1 = min(x.count, y.count), n2 = Swift.max(x.count, y.count)
            n2 = n1 > max ? n1 : Swift.max(n1, max - n1)
            if n1 + n2 > max { n1 = max / 2; n2 = n1 + max % 2 }
            let (nx, ny) = swap ? (n2, n1) : (n1, n2)
            x = Array(x.prefix(nx)); y = Array(y.prefix(ny))
        }
        return [cls] + x + [sep] + y + [sep]
    }
}

public final class FlashTurn: Decider, @unchecked Sendable {
    private let session: ORTSession
    public let tokenizer: WordPiece
    private let lock = NSLock()
    private static let saidChars = 160
    private static let punct = try! NSRegularExpression(pattern: "[.,;:!?…\"„“”‚‘’«»()\\[\\]–—-]+")

    /// folder: flash-turn.onnx and tokenizer.json. One thread, as in flash-voice.
    public init(folder: URL) throws {
        session = try ORTSession(path: folder.appendingPathComponent("flash-turn.onnx"), threads: 1)
        tokenizer = try WordPiece(json: Data(contentsOf: folder.appendingPathComponent("tokenizer.json")))
    }

    /// Punctuation removed, only a final "?" kept - as flash-turn was trained (speech recognition also writes full stops
    /// after cut-off phrases, but "?" only after questions).
    public static func normalizeTurn(_ text: String) -> String {
        var end = text.endIndex
        while end > text.startIndex, text[text.index(before: end)].isWhitespace { end = text.index(before: end) }
        let q = text[..<end].hasSuffix("?")
        let t = punct.stringByReplacingMatches(in: text, range: NSRange(location: 0, length: (text as NSString).length), withTemplate: " ")
            .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        return q && !t.isEmpty ? t + "?" : t
    }

    /// The five logits for one pair.
    public func logits(_ first: String, _ text: String) throws -> [Float] {
        let ids = tokenizer.pair(first, text), n = Int64(ids.count)
        lock.lock(); defer { lock.unlock() }
        return try session.run([("input_ids", .int64(ids, [1, n])), ("attention_mask", .int64([Int64](repeating: 1, count: ids.count), [1, n]))],
                               outputs: [session.outputNames[0]])[0].values
    }

    private static func softmax(_ x: ArraySlice<Float>) -> [Float] {
        let m = x.max() ?? 0, e = x.map { exp($0 - m) }, s = e.reduce(0, +)
        return e.map { $0 / s }
    }

    public func finished(_ text: String, lang: String) async throws -> Bool? {
        FlashTurn.softmax(try logits("turn", FlashTurn.normalizeTurn(text))[0..<2])[1] >= 0.5
    }

    public func barge(said: String, text: String, lang: String) async throws -> BargeScores? {
        var s = said.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        let ns = s as NSString
        if ns.length > FlashTurn.saidChars {
            let tail = ns.substring(from: ns.length - FlashTurn.saidChars) as NSString, sp = tail.range(of: " ").location
            s = "…" + (sp != NSNotFound ? tail.substring(from: sp + 1) : tail as String)
        }
        let p = FlashTurn.softmax(try logits("barge " + s, text)[2..<5])
        return BargeScores(interrupts: p[0], listens: p[1], other: p[2])
    }
}
