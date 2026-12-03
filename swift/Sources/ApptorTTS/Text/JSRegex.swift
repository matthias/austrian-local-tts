import Foundation

// Regular expressions with JavaScript semantics, on ICU (NSRegularExpression). The patterns in this package are written
// for ICU from the JavaScript originals: JavaScript's \d is ASCII ([0-9]), its \s is the set below (S), and its `$`
// without the m flag is the end of the input (\z here). Matching and replacing work on UTF-16, as in JavaScript.

/// JavaScript's \s (WhiteSpace and LineTerminator).
let S = "[\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]"
/// JavaScript's \S.
let NS = "[^\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]"
/// Python's \w in apptor-tts.js (W).
let W = "[\\p{L}\\p{N}_]"
let B0 = "(?<!\(W))"
let B1 = "(?!\(W))"

final class RegexCache: @unchecked Sendable {
    static let shared = RegexCache()
    private var cache: [String: NSRegularExpression] = [:]
    private let lock = NSLock()

    func get(_ pattern: String, _ options: NSRegularExpression.Options) -> NSRegularExpression {
        let key = "\(options.rawValue)|\(pattern)"
        lock.lock(); defer { lock.unlock() }
        if let r = cache[key] { return r }
        do {
            let r = try NSRegularExpression(pattern: pattern, options: options)
            cache[key] = r
            return r
        } catch {
            fatalError("bad pattern \(pattern): \(error)")
        }
    }
}

func re(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression {
    RegexCache.shared.get(pattern, options)
}

extension String {
    /// Groups of a match: [0] the whole match, nil for a group that did not take part (JavaScript's undefined).
    private func groups(_ m: NSTextCheckingResult, _ ns: NSString) -> [String?] {
        (0..<m.numberOfRanges).map { i in
            let r = m.range(at: i)
            return r.location == NSNotFound ? nil : ns.substring(with: r)
        }
    }

    /// text.replace(/pattern/g, fn)
    func jsReplace(_ pattern: String, _ options: NSRegularExpression.Options = [], _ fn: ([String?]) -> String) -> String {
        let ns = self as NSString
        let matches = re(pattern, options).matches(in: self, range: NSRange(location: 0, length: ns.length))
        if matches.isEmpty { return self }
        var out = ""
        var last = 0
        for m in matches {
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
            out += fn(groups(m, ns))
            last = m.range.location + m.range.length
        }
        out += ns.substring(from: last)
        return out
    }

    /// text.replace(/pattern/g, (...groups, at, whole) => ...): `fn` gets the groups and the match's UTF-16 offset in
    /// `self`. When it returns nil the match does not count and the search goes on one position later, as when a
    /// JavaScript lookbehind that ICU cannot express (unbounded length) fails there; `fn` checks that lookbehind itself.
    func jsReplace(_ pattern: String, _ options: NSRegularExpression.Options = [],
                   at fn: (_ groups: [String?], _ at: Int) -> String?) -> String {
        let ns = self as NSString, n = ns.length, r = re(pattern, options)
        var out = "", last = 0, pos = 0
        while pos <= n, let m = r.firstMatch(in: self, options: [.withTransparentBounds, .withoutAnchoringBounds],
                                             range: NSRange(location: pos, length: n - pos)) {
            guard let rep = fn(groups(m, ns), m.range.location) else { pos = m.range.location + 1; continue }
            out += ns.substring(with: NSRange(location: last, length: m.range.location - last)) + rep
            last = m.range.location + m.range.length
            pos = m.range.length == 0 ? last + 1 : last
        }
        return out + ns.substring(from: last)
    }

    /// The text before UTF-16 offset `at` (whole.slice(0, at)).
    func jsPrefix(_ at: Int) -> String { (self as NSString).substring(to: at) }

    /// String.prototype.trimEnd
    var jsTrimEnd: String {
        var scalars = Array(unicodeScalars)
        while let c = scalars.last, isJSSpace(c) { scalars.removeLast() }
        var s = String.UnicodeScalarView()
        s.append(contentsOf: scalars)
        return String(s)
    }

    /// text.match(/pattern/)?.[group]
    func jsFirst(_ pattern: String, _ options: NSRegularExpression.Options = [], group: Int = 0) -> String? {
        let ns = self as NSString
        guard let m = re(pattern, options).firstMatch(in: self, range: NSRange(location: 0, length: ns.length)) else { return nil }
        let r = m.range(at: group)
        return r.location == NSNotFound ? nil : ns.substring(with: r)
    }

    /// text.replace(/pattern/g, "template") with $1, $2 (a group that did not take part gives "").
    func jsReplace(_ pattern: String, _ options: NSRegularExpression.Options = [], template: String) -> String {
        jsReplace(pattern, options) { g in
            var out = ""
            var chars = Array(template.unicodeScalars)[...]
            while let c = chars.first {
                chars = chars.dropFirst()
                if c == "$", let d = chars.first, let n = Int(String(d)), n < g.count {
                    chars = chars.dropFirst()
                    out += g[n] ?? ""
                } else {
                    out.unicodeScalars.append(c)
                }
            }
            return out
        }
    }

    func jsTest(_ pattern: String, _ options: NSRegularExpression.Options = []) -> Bool {
        re(pattern, options).firstMatch(in: self, range: NSRange(location: 0, length: (self as NSString).length)) != nil
    }

    /// All matches, each as its groups.
    func jsMatches(_ pattern: String, _ options: NSRegularExpression.Options = []) -> [[String?]] {
        let ns = self as NSString
        return re(pattern, options).matches(in: self, range: NSRange(location: 0, length: ns.length)).map { groups($0, ns) }
    }

    /// text.split(/pattern/) (no capture groups in the patterns used here).
    func jsSplit(_ pattern: String, _ options: NSRegularExpression.Options = []) -> [String] {
        let ns = self as NSString
        let matches = re(pattern, options).matches(in: self, range: NSRange(location: 0, length: ns.length))
        var out: [String] = []
        var last = 0
        for m in matches {
            if m.range.length == 0 && m.range.location == last && last == 0 { continue }
            out.append(ns.substring(with: NSRange(location: last, length: m.range.location - last)))
            last = m.range.location + m.range.length
        }
        out.append(ns.substring(from: last))
        return out
    }

    /// text.split(literal).join(replacement), on UTF-16 code units.
    func jsReplaceAll(_ literal: String, _ replacement: String) -> String {
        replacingOccurrences(of: literal, with: replacement, options: .literal)
    }

    /// String.prototype.trim (JavaScript white space and line terminators).
    var jsTrim: String {
        let scalars = Array(unicodeScalars)
        var a = 0, b = scalars.count
        while a < b, isJSSpace(scalars[a]) { a += 1 }
        while b > a, isJSSpace(scalars[b - 1]) { b -= 1 }
        var s = String.UnicodeScalarView()
        s.append(contentsOf: scalars[a..<b])
        return String(s)
    }

    /// .length in JavaScript (UTF-16 code units).
    var jsLength: Int { utf16.count }

    /// .slice(from, to) on UTF-16 code units (negative counts from the end).
    func jsSlice(_ from: Int, _ to: Int? = nil) -> String {
        let n = utf16.count
        func clamp(_ i: Int) -> Int { i < 0 ? max(0, n + i) : min(i, n) }
        let a = clamp(from), b = clamp(to ?? n)
        if b <= a { return "" }
        let units = Array(utf16)[a..<b]
        return String(decoding: units, as: UTF16.self)
    }

    /// w[0].toUpperCase() + w.slice(1)
    var jsCapitalized: String {
        guard let first = utf16.first else { return self }
        return String(decoding: [first], as: UTF16.self).uppercased() + jsSlice(1)
    }

    /// [...text]: code points.
    var codePoints: [String] { unicodeScalars.map { String($0) } }
}

func isJSSpace(_ c: Unicode.Scalar) -> Bool {
    switch c.value {
    case 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
        return true
    default:
        return false
    }
}
