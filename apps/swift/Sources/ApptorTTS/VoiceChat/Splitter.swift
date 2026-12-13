import Foundation

// Text for the voice: what is not read out (code, links, markdown, emojis), and where a streamed answer is cut into
// pieces that are voiced one after the other. A port of core/src/voice-chat/splitter.ts (flash-voice's speech.py), with
// the same cuts: at the end of a sentence, a long sentence at a natural pause near its middle, never inside a clause.
// The very first piece may end at a comma, so the first sound comes sooner. Indices are UTF-16 units, as in JavaScript.

/// Feed it the streamed answer; it hands back the pieces to voice as soon as they are complete. A code block is not
/// spoken; a heading or list line is a piece of its own.
public struct Splitter: Sendable {
    private var buf = ""
    private var first = true

    public init() {}

    private static func re(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
        try! NSRegularExpression(pattern: pattern, options: options)
    }
    // a point that ends no sentence: a date or ordinal ("der 8. Oktober"), a single letter ("z. B."), an abbreviation
    private static let noEnd = re("(?<![\\p{L}\\p{N}])(?:\\d{1,2}|\\p{L}|[IVX]{1,4}|bzw|ca|Dr|Prof|St|Nr|usw|vgl|etc|evtl|ggf|inkl|Mio|Mrd|Jh|Hr|Fr|Abb|bspw|sog|ugs|Mr|Mrs|Ms|vs|approx|incl|no|fig)\\.$", [.caseInsensitive])
    private static let end = re("[.!?…:;](\\s+)")
    private static let firstPart = re("^([\\s\\S]{25,}?,)(\\s+)")
    private static let clause = re("(?:;|:| – | - |,)\\s+")
    private static let heading = re("^\\s*#")
    private static let closes = re("[.!?:]$")
    private static let fenced = re("```[\\s\\S]*?```")
    private static let openFence = re("```[\\s\\S]*")
    private static let cleaning: [(NSRegularExpression, String)] = [
        (re("```[\\s\\S]*?(```|$)"), " "),                        // code is not read out
        (re("\\[([^\\]]+)\\]\\([^)]+\\)"), "$1"),                 // [link](url) -> link
        (re("https?://\\S+"), ""),
        (re("^\\s*(?:[-*+]|\\d+[.)])\\s+", [.anchorsMatchLines]), ""),   // list marks
        (re("[*_#`>~|]"), ""),
        (re("[\\U0001F000-\\U0001FAFF\\u2600-\\u27BF\\uFE0F]"), ""),      // emojis
        (re("\\s+"), " "),
    ]
    private static let speechMax = 200, speechMin = 25

    private static func all(_ s: String) -> NSRange { NSRange(location: 0, length: (s as NSString).length) }
    private static func test(_ re: NSRegularExpression, _ s: String) -> Bool { re.firstMatch(in: s, range: all(s)) != nil }

    /// A markdown answer -> what a voice says.
    public static func clean(_ text: String) -> String {
        var t = text
        for (re, with) in cleaning { t = re.stringByReplacingMatches(in: t, range: all(t), withTemplate: with) }
        return t.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// (sentence, where the rest starts) for the first complete sentence of a streamed text, or nil. Only a sign
    /// followed by a space ends one: a point at the very end of a streamed piece may belong to "example.com" or "8. Oktober".
    static func firstSentence(_ buf: String) -> (String, Int)? {
        let ns = buf as NSString
        for m in end.matches(in: buf, range: all(buf)) {
            let sentence = ns.substring(to: m.range.location + 1)
            if ns.character(at: m.range.location) == 0x2E && test(noEnd, sentence) { continue }
            return (sentence, m.range.location + m.range.length)
        }
        return nil
    }

    static func clauseSplit(_ s: String) -> [String] {
        let ns = s as NSString, length = ns.length
        if length <= speechMax { return [s] }
        var best: Int?, score = Double.infinity
        for m in clause.matches(in: s, range: all(s)) {
            let cut = m.range.location + m.range.length
            if cut < speechMin || length - cut < speechMin { continue }
            let mark = ns.substring(with: m.range).trimmingCharacters(in: .whitespacesAndNewlines)
            let weight = mark.hasPrefix(";") || mark.hasPrefix(":") ? 0.0 : 1.0   // a semicolon or colon pauses more than a comma
            let sc = abs(Double(cut) - Double(length) / 2) + weight * 20
            if sc < score { best = cut; score = sc }
        }
        if best == nil {
            let from = min(length / 2 + 20, length - 1)
            let sp = ns.range(of: " ", options: .backwards, range: NSRange(location: 0, length: from + 1)).location
            best = sp != NSNotFound && sp > speechMin ? sp + 1 : nil
        }
        guard let cut = best else { return [s] }
        let ws = CharacterSet.whitespacesAndNewlines
        return clauseSplit(ns.substring(to: cut).trimmingCharacters(in: ws)) + clauseSplit(ns.substring(from: cut).trimmingCharacters(in: ws))
    }

    private func next(_ work: String) -> (String, Int)? {
        let ns = work as NSString
        let lineEnd = ns.range(of: "\n").location
        var m = Splitter.firstSentence(work)
        if lineEnd != NSNotFound && (m == nil || lineEnd < (m!.0 as NSString).length) {
            var piece = ns.substring(to: lineEnd)
            let c = Splitter.clean(piece)
            if Splitter.test(Splitter.heading, piece) && !c.isEmpty && !Splitter.test(Splitter.closes, c) { piece += "." }   // a heading: a pause after it
            return (piece, lineEnd + 1)
        }
        if m == nil && first, let fm = Splitter.firstPart.firstMatch(in: work, range: Splitter.all(work)) {
            m = (ns.substring(with: fm.range(at: 1)), fm.range.length)
        }
        guard let got = m, !((got.0 as NSString).length < 12 && ns.length < 60) else { return nil }
        return got
    }

    public mutating func feed(_ delta: String) -> [String] {
        buf += delta
        var out: [String] = []
        while true {
            buf = Splitter.fenced.stringByReplacingMatches(in: buf, range: Splitter.all(buf), withTemplate: "\n")   // finished code blocks: away
            let ns = buf as NSString
            let openAt = ns.range(of: "```").location
            guard let got = next(openAt == NSNotFound ? buf : ns.substring(to: openAt)) else {
                if openAt != NSNotFound && openAt > 0 {   // the text before a code block that is still being written
                    out += take(ns.substring(to: openAt))
                    buf = ns.substring(from: openAt)
                }
                break
            }
            out += take(got.0)
            buf = (buf as NSString).substring(from: got.1)
            first = false
        }
        return out
    }

    private func take(_ piece: String) -> [String] {
        let t = Splitter.clean(piece)
        return t.isEmpty ? [] : Splitter.clauseSplit(t)
    }

    public mutating func flush() -> [String] {
        let rest = Splitter.openFence.stringByReplacingMatches(in: buf, range: Splitter.all(buf), withTemplate: " ")
        buf = ""
        return take(rest)
    }
}
