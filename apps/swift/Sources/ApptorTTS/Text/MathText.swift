import Foundation

// Mathematics read aloud (apptor-tts.js speakMath, from math_de.py): formulas, LaTeX and symbols -> words, on the raw
// text: "ζ(s) = 1/2" -> "Zeta von ess gleich ein halb". Runs only when the text has one of the trigger characters.

private let M_GREEK: [String: String] = [
    "alpha": "Alpha", "beta": "Beta", "gamma": "Gamma", "delta": "Delta", "epsilon": "Epsilon", "varepsilon": "Epsilon",
    "zeta": "Zeta", "eta": "Eta", "theta": "Theta", "vartheta": "Theta", "iota": "Iota", "kappa": "Kappa", "lambda": "Lambda",
    "mu": "Mü", "nu": "Nü", "xi": "Xi", "omicron": "Omikron", "pi": "Pi", "rho": "Rho", "sigma": "Sigma", "tau": "Tau",
    "upsilon": "Ypsilon", "phi": "Phi", "varphi": "Phi", "chi": "Chi", "psi": "Psi", "omega": "Omega",
]
/// The values of M_GREEK in the JavaScript object's order (for the function-name pattern).
private let M_GREEK_VALUES = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Epsilon", "Zeta", "Eta", "Theta", "Theta",
    "Iota", "Kappa", "Lambda", "Mü", "Nü", "Xi", "Omikron", "Pi", "Rho", "Sigma", "Tau", "Ypsilon", "Phi", "Phi", "Chi",
    "Psi", "Omega"]
private let M_GREEK_CHARS: [Unicode.Scalar: String] = {
    let chars = Array("αβγδεζηθικλμνξοπρστυφχψωΓΔΘΛΞΠΣΦΨΩϑϕϵ".unicodeScalars)
    let names = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota", "kappa", "lambda", "mu", "nu",
                 "xi", "omicron", "pi", "rho", "sigma", "sigma", "tau", "upsilon", "phi", "chi", "psi", "omega", "gamma",
                 "delta", "theta", "lambda", "xi", "pi", "sigma", "phi", "psi", "omega", "theta", "phi", "epsilon"]
    var out: [Unicode.Scalar: String] = [:]
    for (i, c) in chars.enumerated() where i < names.count { out[c] = names[i] }
    return out
}()
private let M_WORDS: [(String, String)] = [
    ("\\infty", "unendlich"), ("∞", "unendlich"), ("\\to", "gegen"), ("\\rightarrow", "gegen"), ("→", "gegen"),
    ("\\Rightarrow", "daraus folgt"), ("⇒", "daraus folgt"), ("\\Leftrightarrow", "genau dann wenn"), ("⇔", "genau dann wenn"),
    ("\\cdot", "mal"), ("·", "mal"), ("⋅", "mal"), ("\\times", "mal"), ("×", "mal"), ("\\div", "durch"), ("÷", "durch"),
    ("\\leq", "kleiner gleich"), ("\\le", "kleiner gleich"), ("≤", "kleiner gleich"),
    ("\\geq", "größer gleich"), ("\\ge", "größer gleich"), ("≥", "größer gleich"),
    ("\\neq", "ungleich"), ("\\ne", "ungleich"), ("≠", "ungleich"), ("\\approx", "ungefähr"), ("≈", "ungefähr"),
    ("\\equiv", "identisch"), ("≡", "identisch"), ("\\sim", "ungefähr"), ("\\pm", "plus minus"), ("±", "plus minus"),
    ("\\in", "Element von"), ("∈", "Element von"), ("\\notin", "nicht Element von"), ("∉", "nicht Element von"),
    ("\\subset", "Teilmenge von"), ("⊂", "Teilmenge von"), ("\\cup", "vereinigt mit"), ("∪", "vereinigt mit"),
    ("\\cap", "geschnitten mit"), ("∩", "geschnitten mit"), ("\\forall", "für alle"), ("∀", "für alle"),
    ("\\exists", "es gibt"), ("∃", "es gibt"), ("\\partial", "d"), ("∂", "d"), ("\\nabla", "Nabla"),
    ("\\ldots", "und so weiter"), ("\\dots", "und so weiter"), ("\\cdots", "und so weiter"), ("…", "und so weiter"),
    ("\\mathbb{N}", "die natürlichen Zahlen"), ("ℕ", "die natürlichen Zahlen"), ("\\mathbb{Z}", "die ganzen Zahlen"),
    ("ℤ", "die ganzen Zahlen"), ("\\mathbb{Q}", "die rationalen Zahlen"), ("ℚ", "die rationalen Zahlen"),
    ("\\mathbb{R}", "die reellen Zahlen"), ("ℝ", "die reellen Zahlen"), ("\\mathbb{C}", "die komplexen Zahlen"),
    ("ℂ", "die komplexen Zahlen"), ("\\Re", "Realteil"), ("\\Im", "Imaginärteil"), ("\\ln", "Logarithmus naturalis"),
    ("\\log", "Logarithmus"), ("\\exp", "e hoch"), ("\\sin", "Sinus"), ("\\cos", "Kosinus"), ("\\tan", "Tangens"),
    ("\\lim", "Limes"), ("\\max", "Maximum"), ("\\min", "Minimum"), ("\\gcd", "größter gemeinsamer Teiler"), ("√", "Wurzel aus"),
    ("∑", "Summe"), ("∏", "Produkt"), ("∫", "Integral"), ("−", "-"), ("≪", "viel kleiner als"), ("≫", "viel größer als"),
]
/// Longest first; ties keep their order (JavaScript's sort is stable).
private let M_WORDS_SORTED: [(String, String)] = M_WORDS.enumerated()
    .sorted { $0.element.0.jsLength != $1.element.0.jsLength ? $0.element.0.jsLength > $1.element.0.jsLength : $0.offset < $1.offset }
    .map { $0.element }
private let M_BIG = ["sum": "Summe", "prod": "Produkt", "int": "Integral", "lim": "Limes"]
private let M_FUNCS_LIST: [(String, String)] = [("Re", "Realteil"), ("Im", "Imaginärteil"), ("ln", "Logarithmus naturalis"),
    ("log", "Logarithmus"), ("exp", "e hoch"), ("sin", "Sinus"), ("cos", "Kosinus"), ("tan", "Tangens"),
    ("li", "Integrallogarithmus"), ("Li", "Integrallogarithmus")]
private let M_FUNCS = Dictionary(uniqueKeysWithValues: M_FUNCS_LIST)
private let M_FRACTIONS = ["1/2": "ein halb", "1/3": "ein Drittel", "2/3": "zwei Drittel", "1/4": "ein Viertel",
    "3/4": "drei Viertel", "1/5": "ein Fünftel", "1/8": "ein Achtel", "1/10": "ein Zehntel"]
private let M_LETTERS = ["a": "a", "b": "be", "c": "ze", "d": "de", "e": "e", "f": "eff", "g": "ge", "h": "ha", "i": "i",
    "j": "jott", "k": "ka", "l": "ell", "m": "emm", "n": "enn", "o": "o", "p": "pe", "q": "ku", "r": "err", "s": "ess",
    "t": "te", "u": "u", "v": "vau", "w": "we", "x": "iks", "y": "üpsilon", "z": "zett"]
private func table(_ from: String, _ to: String) -> [Unicode.Scalar: Character] {
    Dictionary(uniqueKeysWithValues: zip(from.unicodeScalars, to))
}
private let M_SUPER = table("⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿⁱ", "0123456789+-ni")
private let M_SUB = table("₀₁₂₃₄₅₆₇₈₉₊₋ₙᵢ", "0123456789+-ni")
private let M_ARG = "\\{((?:[^{}]|\\{[^{}]*\\})*)\\}"
private let M_OPERAND = "(?:(?<=[0-9])|(?<=\\))|(?<=(?<!\(W))[A-Za-z]))"
private let M_TRIGGER: Set<Unicode.Scalar> = Set("\\^_=+<>/$∑∏∫√∞≤≥≠≈±·×÷→⇒∈ℕℤℚℝℂ⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉".unicodeScalars)
    .union(M_GREEK_CHARS.keys)
private let FUNC_NAMES = (M_GREEK_VALUES + M_FUNCS_LIST.map { $0.0 }).enumerated()
    .sorted { $0.element.jsLength != $1.element.jsLength ? $0.element.jsLength > $1.element.jsLength : $0.offset < $1.offset }
    .map { NSRegularExpression.escapedPattern(for: $0.element) }.joined(separator: "|")

private func number(_ s: String) -> String? {
    guard let n = Int(s) else { return nil }
    return String(n)
}

private func fractionWords(_ a: String, _ b: String) -> String? {
    guard let x = number(a), let y = number(b) else { return nil }
    return M_FRACTIONS["\(x)/\(y)"]
}

private func mFraction(_ a: String, _ b: String) -> String {
    let a = a.jsTrim, b = b.jsTrim
    if a.jsTest("^[0-9]+\\z"), b.jsTest("^[0-9]+\\z"), let f = fractionWords(a, b) { return " \(f) " }
    func simple(_ x: String) -> Bool { x.jsTest("^[^\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF+\\-]+\\z") }
    return " \(simple(a) ? a : "( " + a + " )") durch \(simple(b) ? b : "( " + b + " )") "
}

private func mLatex(_ text: String) -> String {
    var t = text
    t = t.jsReplace("\\\\(?:text|mathrm|mathit|operatorname|mathbf|textbf)\(S)*\(M_ARG)", template: " $1 ")
    t = t.jsReplace("\\\\(?:left|right|big|Big|bigg|Bigg)(?![A-Za-z])\(S)*", template: "")
    t = t.jsReplace("\\\\[,;:!]|\\\\quad|\\\\qquad|~", template: " ")
    for _ in 0..<3 {
        t = t.jsReplace("\\\\[dt]?frac\(S)*\(M_ARG)\(S)*\(M_ARG)") { g in mFraction(g[1]!, g[2]!) }
        t = t.jsReplace("\\\\sqrt\(S)*\\[([^\\]]+)\\]\(S)*\(M_ARG)", template: " $1-te Wurzel aus ( $2 ) ")
        t = t.jsReplace("\\\\sqrt\(S)*\(M_ARG)", template: " Wurzel aus ( $1 ) ")
    }
    let lim = "(?:_\(S)*(?:\\{([^{}]*)\\}|(\(NS)))\(S)*)?(?:\\^\(S)*(?:\\{([^{}]*)\\}|(\(NS)))\(S)*)?"
    t = t.jsReplace("\\\\(sum|prod|int|lim)(?![A-Za-z])\(S)*\(lim)") { g in
        let cmd = g[1]!, name = M_BIG[cmd]!
        let low = nonEmpty(g[2]) ?? nonEmpty(g[3]), high = nonEmpty(g[4]) ?? nonEmpty(g[5])
        if cmd == "lim" { return low.map { " \(name) für \($0) " } ?? " \(name) " }
        return " \(name)" + (low.map { " von \($0)" } ?? "") + (high.map { " bis \($0)" } ?? "") + " über "
    }
    for (cmd, word) in M_WORDS_SORTED where cmd.hasPrefix("\\") {
        t = t.jsReplace(NSRegularExpression.escapedPattern(for: cmd) + "(?![A-Za-z])") { _ in " \(word) " }
    }
    return t.jsReplace("\\\\([A-Za-z]+)") { g in " \(M_GREEK[g[1]!] ?? g[1]!) " }
}

/// JavaScript `a || b` for strings: "" and undefined are false.
private func nonEmpty(_ s: String?) -> String? {
    guard let s, !s.isEmpty else { return nil }
    return s
}

private func mPower(_ base: String, _ e1: String?, _ e2: String?) -> String {
    let exp = (e1 ?? e2 ?? "").jsTrim
    if exp == "2" { return "\(base) Quadrat" }
    if exp == "3" { return "\(base) hoch drei" }
    let words = exp.jsSplit("\(S)+").filter { !$0.isEmpty }.count
    return "\(base) hoch \(exp)" + (words <= 2 ? " " : " Ende Exponent ")
}

func speakMath(_ text: String) -> String {
    if !text.unicodeScalars.contains(where: { M_TRIGGER.contains($0) }) { return text }
    var t = text
    t = t.jsReplace("\\$\\$([\\s\\S]+?)\\$\\$") { g in " " + mLatex(g[1]!) + " " }
    t = t.jsReplace("(?<![\\p{L}\\p{N}_$])\\$([^$\\n]{1,300}?)\\$(?![0-9])") { g in " " + mLatex(g[1]!) + " " }
    t = t.jsReplace("\\\\\\(([\\s\\S]+?)\\\\\\)|\\\\\\[([\\s\\S]+?)\\\\\\]") { g in " " + mLatex(g[1] ?? g[2]!) + " " }
    if t.contains("\\") { t = mLatex(t) }
    var greek = String.UnicodeScalarView()
    for c in t.unicodeScalars {
        if let name = M_GREEK_CHARS[c] { greek.append(contentsOf: " \(M_GREEK[name]!) ".unicodeScalars) } else { greek.append(c) }
    }
    t = String(greek)
    t = t.jsReplace("[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻ⁿⁱ]+") { g in "^{" + String(g[0]!.unicodeScalars.map { M_SUPER[$0]! }) + "}" }
    t = t.jsReplace("[₀₁₂₃₄₅₆₇₈₉₊₋ₙᵢ]+") { g in "_{" + String(g[0]!.unicodeScalars.map { M_SUB[$0]! }) + "}" }
    for (sym, word) in M_WORDS_SORTED where !sym.hasPrefix("\\") { t = t.jsReplaceAll(sym, " \(word) ") }
    t = t.jsReplace("(\(W)|\\))\(S)*\\^\(S)*(?:\\{([^{}]*)\\}|(-?\(W)+))") { g in mPower(g[1]!, g[2], g[3]) }
    t = t.jsReplace("(?<=\(W))_\(S)*(?:\\{([^{}]*)\\}|(\(W)))") { g in " " + (g[1] ?? g[2]!) + " " }
    t = t.jsReplace("(?<!\(W))(?:(\(FUNC_NAMES))\(S)*|([A-Za-z]))\\(([^()]{1,40})\\)") { g in
        let n = nonEmpty(g[1]) ?? g[2] ?? ""
        return "\(M_FUNCS[n] ?? n) von \(g[3]!)"
    }
    t = t.jsReplace("(?<![\\p{L}\\p{N}_\\\\])(log|ln|sin|cos|tan|exp)(?!\(W))") { g in M_FUNCS[g[1]!]! }
    if t.contains("Integral") { t = t.jsReplace("(?<!\(W))d([a-z])(?!\(W))", template: "de $1") }
    t = t.jsReplace("(?<![0-9/])24\(S)*/\(S)*7(?![0-9/])", template: "vierundzwanzig sieben")
    t = t.jsReplace("(?:(?<=[0-9])|(?<=(?<!\(W))[A-Za-z]))!(?=\(S)|\\z|[.,;:)])", template: " Fakultät")
    t = t.jsReplace("(?<=[0-9\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF])([+-])\(S)*i([a-z])(?!\(W))",
                    template: " $1 i mal $2")
    t = t.jsReplace("(?<![0-9/])([0-9]+)\(S)*/\(S)*([0-9]+)(?![0-9/])") { g in
        if let f = fractionWords(g[1]!, g[2]!) { return " \(f) " }
        return " \(g[1]!) durch \(g[2]!) "
    }
    t = t.jsReplace("\(M_OPERAND)\(S)*/\(S)*(?=\(W)|\\()", template: " durch ")
    t = t.jsReplace("\(S)*=\(S)*", template: " gleich ")
    t = t.jsReplace("(?<=\(W)|\\))\(S)*\\+\(S)*(?=\(W)|\\()", template: " plus ")
    t = t.jsReplace("(?<=\(S)|\\()\\+(?=\(W))", template: " plus ")
    t = t.jsReplace("\(M_OPERAND)\(S)*-\(S)*(?=\(W)|\\()(?![A-Za-zÄÖÜäöüß]{2})", template: " minus ")
    t = t.jsReplace("\(M_OPERAND)\(S)*\\*\(S)*(?=\(W)|\\()", template: " mal ")
    t = t.jsReplace("(?<=\(W)|\\))\(S)*<\(S)*(?=\(W)|[(-])", template: " kleiner als ")
    t = t.jsReplace("(?<=\(W)|\\))\(S)*>\(S)*(?=\(W)|[(-])", template: " größer als ")
    t = t.jsReplace("(?<=\(S)|\\()-(?=[A-Za-z](?!\(W)))", template: "minus ")
    t = t.jsReplace("\\(\(S)*([^()]*?\(B0)(?:plus|minus|mal|durch|hoch)\(B1)[^()]*?)\(S)*\\)", template: " Klammer auf $1 Klammer zu ")
    t = t.jsReplace("[{}]", template: " ")
    t = t.jsReplace("(?<![\\p{L}\\p{N}_.\\-'])([A-Za-z])(?![\\p{L}\\p{N}_\\-']|\\.\(W))") { g in M_LETTERS[g[1]!.lowercased()]! }
    t = t.jsReplace("[ \\t]+", template: " ")
    return t.jsReplace(" ([.,;:!?])", template: "$1").jsTrim
}
