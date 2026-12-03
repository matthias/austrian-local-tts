// apptor-say: text -> WAV, and the measurements in README.md.
//
//     swift run -c release apptor-say "Grüß Gott!" --voice male --out gruss.wav
//     swift run -c release apptor-say --bench [--runs 3] [--threads 0] [--no-vocos] [--no-dictionaries]
import ApptorTTS
import Foundation

func arg(_ name: String) -> String? {
    let a = CommandLine.arguments
    guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
    return a[i + 1]
}
func flag(_ name: String) -> Bool { CommandLine.arguments.contains(name) }

func peakMB() -> Double {
    var u = rusage()
    getrusage(RUSAGE_SELF, &u)
    return Double(u.ru_maxrss) / 1e6   // bytes on macOS
}

func footprintMB() -> Double {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let r = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
    }
    return r == KERN_SUCCESS ? Double(info.phys_footprint) / 1e6 : 0
}

func peakFootprintMB() -> Double {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let r = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) }
    }
    return r == KERN_SUCCESS ? Double(info.ledger_phys_footprint_peak) / 1e6 : 0
}

func writeWAV(_ samples: [Float], rate: Int, to url: URL) throws {
    var d = Data()
    func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
    func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
    let pcm = samples.map { Int16(max(-1, min(1, $0)) * 32767) }
    d.append(contentsOf: "RIFF".utf8); u32(UInt32(36 + pcm.count * 2)); d.append(contentsOf: "WAVEfmt ".utf8)
    u32(16); u16(1); u16(1); u32(UInt32(rate)); u32(UInt32(rate * 2)); u16(2); u16(16)
    d.append(contentsOf: "data".utf8); u32(UInt32(pcm.count * 2))
    pcm.withUnsafeBytes { d.append(contentsOf: $0) }
    try d.write(to: url)
}

nonisolated(unsafe) var clauseVariants: [ApptorOptions.ClauseSplit: ApptorTTS] = [:]
let voiceDir = URL(fileURLWithPath: arg("--voice-dir") ?? "Demo/Voice")
var options = ApptorOptions()
options.threads = Int(arg("--threads") ?? "0") ?? 0
options.loadVocos = !flag("--no-vocos")
let resources = VoiceResources(directory: voiceDir, dictionaries: flag("--no-dictionaries") ? nil : voiceDir)
let speaker: Speaker = arg("--voice") == "male" ? .male : .female

func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e9 }

if flag("--memory") {
    // one voice, as an app holds it: footprint (what iOS counts against an app) after load and its peak while speaking
    let base = footprintMB()
    let tts = try ApptorTTS(resources: resources, options: options)
    let loaded = footprintMB()
    let text = arg("--text") ?? "Wer in Wien ein Kaffeehaus betritt, bestellt selten einfach nur einen Kaffee, sondern wählt zwischen Melange, Einspänner und kleinem Braunen, und der Ober bringt dazu ein Glas Wasser. Das erste Kaffeehaus der Stadt soll 1685 eröffnet haben."
    for try await _ in tts.speak(text, settings: VoiceSettings(speaker: speaker, vocos: options.loadVocos)) {}
    print(String(format: "footprint: before load %.0f MB, after load %.0f MB, peak while speaking %.0f MB, now %.0f MB",
                 base, loaded, peakFootprintMB(), footprintMB()))
    exit(0)
}

if flag("--bench") {
    let runs = Int(arg("--runs") ?? "3") ?? 3
    let footprint0 = footprintMB()
    let t0 = now()
    let tts = try ApptorTTS(resources: resources, options: options)
    let loaded = now() - t0
    print(String(format: "load %.0f ms (incl. warm-up), footprint after load %.0f MB", loaded * 1000, footprintMB() - footprint0))
    // a sentence of about 10 s, and the test article
    let ten = "Wer in Wien ein Kaffeehaus betritt, bestellt selten einfach nur einen Kaffee, sondern wählt zwischen Melange, Einspänner und kleinem Braunen, und der Ober bringt dazu ein Glas Wasser."
    let article = """
        Wer in Wien ein Kaffeehaus betritt, bestellt selten einfach nur einen Kaffee. Man wählt zwischen Melange, Einspänner und kleinem Braunen, und der Ober bringt dazu ganz selbstverständlich ein Glas Wasser. Seit 2011 zählt die Wiener Kaffeehauskultur zum immateriellen Kulturerbe der UNESCO.
        Das erste Kaffeehaus der Stadt soll 1685 eröffnet haben. Die Legende erzählt von Säcken voller Bohnen, die nach der Belagerung von 1683 zurückblieben; belegt ist davon wenig. Sicher ist: Um 1900 trafen sich hier Schriftsteller, Maler und Musiker, oft stundenlang bei einer einzigen Tasse.
        """
    for vocos in options.loadVocos ? [false, true] : [false] {
        for (name, clause) in [("whole sentence", ApptorOptions.ClauseSplit.never), ("cut at commas", .everySentence)] {
            var firsts: [Double] = [], totals: [Double] = [], audio = 0.0
            for _ in 0..<runs {
                var o = options; o.clauseSplit = clause
                let s = ApptorTTS.sentences(in: ten)
                let start = now()
                var first: Double?
                audio = 0
                for try await c in try ApptorTTSWithClause(tts, clause).speak(sentences: s, settings: VoiceSettings(speaker: speaker, vocos: vocos)) {
                    if first == nil { first = now() - start }
                    audio += c.duration + c.pauseBefore
                }
                firsts.append(first!); totals.append(now() - start)
            }
            print(String(format: "10 s sentence (%.2f s audio), vocos %@, %@: first audio %.0f ms, all %.0f ms, %.0fx real time",
                         audio, vocos ? "on" : "off", name, firsts.min()! * 1000, totals.min()! * 1000, audio / totals.min()!))
        }
        var best = Double.infinity, audio = 0.0, first = 0.0
        for _ in 0..<runs {
            let start = now()
            var f: Double?
            audio = 0
            for try await c in tts.speak(article, settings: VoiceSettings(speaker: speaker, vocos: vocos)) {
                if f == nil { f = now() - start }
                audio += c.duration + c.pauseBefore
            }
            let t = now() - start
            if t < best { best = t; first = f! }
        }
        print(String(format: "article (%.1f s audio), vocos %@: first audio %.0f ms, all %.0f ms, %.0fx real time",
                     audio, vocos ? "on" : "off", first * 1000, best * 1000, audio / best))
    }
    print(String(format: "peak resident %.0f MB, footprint now %.0f MB, letters-to-phonemes model runs %d",
                 peakMB(), footprintMB(), tts.modelWordCount))
    exit(0)
}

/// The same voice with another clause split (ApptorOptions is fixed per instance; the bench needs both).
func ApptorTTSWithClause(_ tts: ApptorTTS, _ clause: ApptorOptions.ClauseSplit) throws -> ApptorTTS {
    if tts.options.clauseSplit == clause { return tts }
    if let cached = clauseVariants[clause] { return cached }
    var o = tts.options; o.clauseSplit = clause
    let t = try ApptorTTS(resources: resources, options: o)
    clauseVariants[clause] = t
    return t
}

guard let text = CommandLine.arguments.dropFirst().first(where: { !$0.hasPrefix("--") && CommandLine.arguments[CommandLine.arguments.firstIndex(of: $0)! - 1].hasPrefix("--") == false }) else {
    print("usage: apptor-say \"text\" [--voice male|female] [--accent 1] [--out file.wav] | --bench")
    exit(1)
}
let tts = try ApptorTTS(resources: resources, options: options)
var settings = VoiceSettings(speaker: speaker)
if let a = arg("--accent").flatMap(Float.init) { settings.accent = a }
if let s = arg("--speed").flatMap(Float.init) { settings.speed = s }
var all: [Float] = []
let start = now()
for try await c in tts.speak(text, settings: settings) {
    all += [Float](repeating: 0, count: Int(c.pauseBefore * c.sampleRate)) + c.samples
    print(String(format: "%5.0f ms  %@", (now() - start) * 1000, c.sentence.text))
}
let out = URL(fileURLWithPath: arg("--out") ?? "apptor-say.wav")
try writeWAV(all, rate: Int(tts.sampleRate), to: out)
print(String(format: "%.1f s audio -> %@", Double(all.count) / tts.sampleRate, out.path))
