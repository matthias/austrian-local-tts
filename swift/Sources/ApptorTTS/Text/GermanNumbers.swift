// German numbers as words (apptor-tts.js cardinal, ordinal, year; like num2words "de").

private let ONES = ["null", "eins", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun", "zehn", "elf", "zwölf",
                    "dreizehn", "vierzehn", "fünfzehn", "sechzehn", "siebzehn", "achtzehn", "neunzehn"]
private let TENS = ["", "", "zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig"]

private func below100(_ n: Int, _ final: Bool) -> String {
    if n < 20 { return n == 1 ? (final ? "eins" : "ein") : ONES[n] }
    let u = n % 10, t = n / 10
    return (u != 0 ? (u == 1 ? "ein" : ONES[u]) + "und" : "") + TENS[t]
}

private func below1000(_ n: Int, _ final: Bool) -> String {
    let h = n / 100, r = n % 100
    return (h != 0 ? (h == 1 ? "ein" : ONES[h]) + "hundert" : "") + (r != 0 ? below100(r, final) : "")
}

private func below1e6(_ n: Int) -> String {
    let t = n / 1000, r = n % 1000
    return (t != 0 ? below1000(t, false) + "tausend" : "") + (r != 0 ? below1000(r, true) : "")
}

/// cardinal("2011") -> "zweitausendelf". Any number of digits (JavaScript BigInt).
func cardinal(_ digits: String) -> String {
    var d = Substring(digits.drop { $0 == "0" })
    if d.isEmpty { return "null" }
    var parts: [String] = []
    for (exp, one, many) in [(12, "Billion", "Billionen"), (9, "Milliarde", "Milliarden"), (6, "Million", "Millionen")] {
        if d.count > exp {
            let k = String(d.dropLast(exp))
            d = Substring(d.suffix(exp).drop { $0 == "0" })
            parts.append(k == "1" ? "eine \(one)" : "\(cardinal(k)) \(many)")
        }
    }
    if !d.isEmpty { parts.append(below1e6(Int(d)!)) }
    return parts.joined(separator: " ")
}

func cardinal(_ n: Int) -> String { cardinal(String(n)) }

/// ordinal("3") -> "dritte"
func ordinal(_ digits: String) -> String {
    let n = Int(digits) ?? 0
    let word = cardinal(n), last = n % 100
    if last == 0 || last >= 20 { return word + "ste" }
    for (end, repl) in [("eins", "erste"), ("drei", "dritte"), ("sieben", "siebte"), ("acht", "achte")]
    where word.hasSuffix(end) && !word.hasSuffix("zehn") {
        return String(word.dropLast(end.count)) + repl
    }
    return word + "te"
}

/// year("1685") -> "sechzehnhundertfünfundachtzig"
func year(_ digits: String) -> String {
    let n = Int(digits) ?? 0
    let h = n / 100, r = n % 100
    return below100(h, true) + "hundert" + (r != 0 ? below100(r, true) : "")
}
