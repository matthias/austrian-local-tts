import Foundation

public enum ApptorError: Error, CustomStringConvertible {
    case missingResource(String)
    case badResource(String)

    public var description: String {
        switch self {
        case let .missingResource(s): "missing resource: \(s)"
        case let .badResource(s): "bad resource: \(s)"
        }
    }
}

/// The two voices of apptor-tiny-tts-at.
public enum Speaker: Int, Sendable, CaseIterable {
    case female = 0   // F2
    case male = 1     // M2
}

/// How a voice speaks. The defaults are the ones chosen by ear for the web widget.
public struct VoiceSettings: Sendable, Equatable {
    public var speaker: Speaker
    /// Tempo as the web widget shows it: 0.7 ... 1.6 (`tempos`), 1 = "1,0×". The model gets it times `baseSpeed`.
    public var speed: Float
    /// Austrian accent, 0 (Hochdeutsch) ... 1 (default; up to 1.6 is accepted but distorts); from 0.5 on the Austrian readings and word splitting are used.
    public var accent: Float
    /// Pitch range (melody), 0.2 ... 1.5
    public var melody: Float
    /// Pitch in semitones, -6 ... 6
    public var pitch: Float
    /// The Vocos post-filter (fuller sound; about as much compute again as the speech model).
    public var vocos: Bool

    /// apps/web/src/tts-reader.ts BASE_SPEED: at the model's own 1.0 the voices sound slow, so "1,0×" is 1.15 for the model.
    public static let baseSpeed: Float = 1.15
    /// The tempos on offer (tts-reader.ts SPEEDS) and the presets Langsam, Normal, Schnell.
    public static let tempos: [Float] = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6]
    public static let presets: [(name: String, speed: Float)] = [("Langsam", 0.8), ("Normal", 1), ("Schnell", 1.3)]
    /// The speed input of the model.
    public var modelSpeed: Float { speed * VoiceSettings.baseSpeed }

    public init(speaker: Speaker = .male, speed: Float = 1, accent: Float? = nil, melody: Float? = nil,
                pitch: Float? = nil, vocos: Bool = true) {
        let d = VoiceSettings.defaults(speaker)
        self.speaker = speaker
        self.speed = speed
        self.accent = accent ?? d.accent
        self.melody = melody ?? d.melody
        self.pitch = pitch ?? d.pitch
        self.vocos = vocos
    }

    /// Both voices: accent 1, melody 1, pitch 0 (apps/web/src/tts-reader.ts MODELS.apptor.tuning)
    public static func defaults(_ speaker: Speaker) -> (accent: Float, melody: Float, pitch: Float) {
        (1, 1, 0)
    }

    var austrian: Bool { accent >= 0.5 }
}

/// Where the model and dictionary files are. See README: Resources.
public struct VoiceResources: Sendable {
    /// apptor-tiny-tts-at.fast.onnx, apptor-tiny-tts-at.json, apptor-g2p-de.onnx/.json, apptor-vocos-de.int8.onnx, frontend-de.json,
    /// exceptions-de.json, austrian-de.json, lexicon-at.json
    public var directory: URL
    /// Word tables made by scripts/build-tables.mjs (wiktionary-frequent-de.aptb, leo-at.aptb, known.aptb); nil: none.
    public var dictionaries: URL?
    /// Extra pronunciations {word: "phones"}, over lexicon-at.json (as the widget's lexicon attribute).
    public var lexicon: [String: String]

    public init(directory: URL, dictionaries: URL? = nil, lexicon: [String: String] = [:]) {
        self.directory = directory
        self.dictionaries = dictionaries
        self.lexicon = lexicon
    }

    /// The files in a folder of the app bundle ("Voice"), dictionaries included when they are there.
    public static func bundled(_ bundle: Bundle = .main, folder: String = "Voice") throws -> VoiceResources {
        guard let dir = bundle.url(forResource: folder, withExtension: nil) else { throw ApptorError.missingResource(folder) }
        let hasTables = FileManager.default.fileExists(atPath: dir.appendingPathComponent("known.aptb").path)
        return VoiceResources(directory: dir, dictionaries: hasTables ? dir : nil)
    }
}

public struct ApptorOptions: Sendable {
    /// ONNX Runtime threads per model run (0: one per performance core).
    public var threads: Int = 0
    /// Load the Vocos post-filter (VoiceSettings.vocos switches it per call).
    public var loadVocos: Bool = true
    /// Run a short sentence at load, so the first real one does not pay for ONNX Runtime's first-run setup.
    public var warmUp: Bool = true
    /// Cut long sentences at commas so playback starts sooner. .everySentence is what the web widget does.
    public var clauseSplit: ClauseSplit = .everySentence

    public enum ClauseSplit: Sendable { case everySentence, firstSentence, never }

    public init() {}
}

/// A sentence of the text, as the web widget splits it.
public struct Sentence: Sendable, Equatable {
    public let index: Int
    /// Where it is in the text given to speak/sentences.
    public let range: Range<String.Index>
    public let text: String
    /// Silence before it when it follows the sentence before (0.35 s at a new paragraph, else 0.12 s).
    public let pauseBefore: Double
}

/// Audio of one piece: a sentence, or a clause of a long sentence.
public struct SpeechChunk: Sendable {
    public let sentence: Sentence
    /// 0 for the first piece of the sentence.
    public let piece: Int
    public let isLastPiece: Bool
    /// 24 kHz mono float samples, peak <= 0.95.
    public let samples: [Float]
    public let sampleRate: Double
    /// Silence to play before these samples (0 for the first chunk of a call).
    public let pauseBefore: Double
    public let timing: PieceTiming
    public var duration: Double { Double(samples.count) / sampleRate }
}

/// apptor-tiny-tts-at with its front end: load once, then speak. All work runs on one serial queue of its own, so
/// several streams may be open; each chunk is made when its stream asks for it.
public final class ApptorTTS: @unchecked Sendable {
    public let sampleRate: Double
    public let options: ApptorOptions
    /// Time the load took, seconds.
    public let loadSeconds: Double

    private let queue = DispatchQueue(label: "ApptorTTS", qos: .userInitiated)
    private let phonemizer: Phonemizer
    private let synthesizer: Synthesizer

    /// Loads the models (blocking; about 0.1 to 0.5 s). From async code use `ApptorTTS.load`.
    public init(resources: VoiceResources, options: ApptorOptions = ApptorOptions()) throws {
        let start = DispatchTime.now()
        self.options = options
        let dir = resources.directory
        func file(_ name: String) throws -> URL {
            let url = dir.appendingPathComponent(name)
            guard FileManager.default.fileExists(atPath: url.path) else { throw ApptorError.missingResource(url.path) }
            return url
        }
        func json<T: Decodable>(_ name: String, _ type: T.Type) throws -> T {
            try JSONDecoder().decode(T.self, from: Data(contentsOf: try file(name)))
        }
        func words(_ name: String) throws -> [String: String] {
            let obj = try JSONSerialization.jsonObject(with: Data(contentsOf: try file(name))) as? [String: Any] ?? [:]
            return obj.compactMapValues { $0 as? String }
        }
        let meta = try json("apptor-tiny-tts-at.json", TTSMeta.self)
        sampleRate = Double(meta.sample_rate)
        let tables = try json("frontend-de.json", FrontEndTables.self)
        // lexicon-at.json (+ the caller's): each word as written, lower case, capitalised and upper case (tts-reader.ts)
        var merged = try ApptorTTS.orderedWords(try file("lexicon-at.json"))
        merged += resources.lexicon.sorted { $0.key < $1.key }
        var lexicon: [String: String] = [:]
        for (w, phones) in merged where !w.hasPrefix("_") {
            for v in [w.lowercased(), w.jsCapitalizedLower, w.uppercased(), w] { lexicon[v] = phones }
        }
        var plain: [WordTable] = [], austrian: WordTable?, known: WordTable?, english: WordTable?
        if let d = resources.dictionaries {
            for url in try FileManager.default.contentsOfDirectory(at: d, includingPropertiesForKeys: nil)
            where url.pathExtension == "aptb" {
                let t = try WordTable(url: url)
                if url.lastPathComponent == "known.aptb" { known = t } else if t.isFallback { english = t }
                else if t.isAustrian { austrian = t } else { plain.append(t) }
            }
        }
        let g2pSession = try ORTSession(path: try file("apptor-g2p-de.onnx"), threads: 1)
        let g2p = G2P(session: g2pSession, meta: try json("apptor-g2p-de.json", G2PMeta.self), lexicon: lexicon,
                      exceptions: try words("exceptions-de.json"), austrian: try words("austrian-de.json"),
                      plain: plain, austrianDictionary: austrian, known: known, english: english,
                      abbreviations: try words("abbreviations-de.json"))
        phonemizer = Phonemizer(tables: tables, g2p: g2p, maxTokens: meta.max_tokens)
        let tts = try ORTSession(path: try file("apptor-tiny-tts-at.fast.onnx"), threads: options.threads)
        let vocos = options.loadVocos ? try ORTSession(path: try file("apptor-vocos-de.int8.onnx"), threads: options.threads) : nil
        synthesizer = try Synthesizer(tts: tts, vocos: vocos, meta: meta)
        if options.warmUp {
            let p = try phonemizer.phonemize("Hallo.", austrian: false)
            _ = try synthesizer.synthesize(p, voice: 0, speed: 1, accent: 1, melody: 1, pitch: 0, useVocos: vocos != nil, control: nil)
        }
        loadSeconds = Double(DispatchTime.now().uptimeNanoseconds - start.uptimeNanoseconds) / 1e9
    }

    /// Loads off the calling thread.
    public static func load(resources: VoiceResources, options: ApptorOptions = ApptorOptions()) async throws -> ApptorTTS {
        try await withCheckedThrowingContinuation { c in
            DispatchQueue.global(qos: .userInitiated).async {
                c.resume(with: Result { try ApptorTTS(resources: resources, options: options) })
            }
        }
    }

    /// The words of a {word: phones} JSON file in the file's order (JavaScript object order for these keys).
    private static func orderedWords(_ url: URL) throws -> [(String, String)] {
        let obj = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any] ?? [:]
        let text = String(decoding: try Data(contentsOf: url), as: UTF8.self)
        let ns = text as NSString
        func at(_ key: String) -> Int {
            let r = ns.range(of: "\"\(key)\"", options: .literal)
            return r.location == NSNotFound ? Int.max : r.location
        }
        return obj.compactMap { k, v in (v as? String).map { (k, $0) } }.sorted { at($0.0) < at($1.0) }
    }

    // ---------------------------------------------------------------- sentences

    /// The sentences of `text` as the web widget reads a page: each line is a block (paragraph), each block is split
    /// into sentences after . ! ? … (not after abbreviations or ordinal numbers).
    public func sentences(in text: String) -> [Sentence] {
        ApptorTTS.sentences(in: text)
    }

    public static func sentences(in text: String) -> [Sentence] {
        var out: [Sentence] = []
        let utf16 = Array(text.utf16)
        var lineStart = 0
        var first = true
        func block(_ a: Int, _ b: Int) {
            // white space -> one space, keeping where each character came from (tts-reader.ts blockText)
            var collapsed: [UInt16] = []
            var map: [Int] = []
            var i = a
            var pendingSpace = false
            while i < b {
                let c = utf16[i]
                if let s = Unicode.Scalar(c), isJSSpace(s) {
                    if !collapsed.isEmpty { pendingSpace = true }
                } else {
                    if pendingSpace { collapsed.append(32); map.append(i - 1); pendingSpace = false }
                    collapsed.append(c); map.append(i)
                }
                i += 1
            }
            let blockText = String(decoding: collapsed, as: UTF16.self)
            if !blockText.jsTest("[\\p{L}\\p{N}]") { return }
            let ns = blockText as NSString
            var cursor = 0
            var firstInBlock = true
            for piece in widgetSentences(blockText) {
                let r = ns.range(of: piece, options: .literal, range: NSRange(location: cursor, length: ns.length - cursor))
                guard r.location != NSNotFound, r.length > 0 else { continue }
                cursor = r.location + r.length
                let lo = map[r.location], hi = map[r.location + r.length - 1] + 1
                let range = String.Index(utf16Offset: lo, in: text)..<String.Index(utf16Offset: hi, in: text)
                let pause = out.isEmpty ? 0 : (firstInBlock && !first ? 0.35 : 0.12)
                out.append(Sentence(index: out.count, range: range, text: piece, pauseBefore: pause))
                firstInBlock = false
            }
            first = false
        }
        for (i, c) in utf16.enumerated() where c == 10 {
            block(lineStart, i)
            lineStart = i + 1
        }
        block(lineStart, utf16.count)
        return out
    }

    // ---------------------------------------------------------------- speaking

    /// Speaks `text` from sentence `from` on: one chunk per sentence (or clause of a long sentence), made one at a time
    /// as the consumer asks, so playback can start after the first. Cancelling the consuming task stops the synthesis,
    /// also in the middle of a model run, and ends the stream.
    public func speak(_ text: String, settings: VoiceSettings = VoiceSettings(), from: Int = 0) -> AsyncThrowingStream<SpeechChunk, Error> {
        speak(sentences: Array(sentences(in: text).dropFirst(from)), settings: settings)
    }

    /// Speaks the given sentences (from `sentences(in:)`). The stream is pulled: a chunk is made when the consumer
    /// asks for the next one, so a player decides how far synthesis runs ahead of playback.
    public func speak(sentences: [Sentence], settings: VoiceSettings) -> AsyncThrowingStream<SpeechChunk, Error> {
        let control = RunControl()
        let state = CancelState()
        let reader = SpeakState(sentences: sentences, settings: settings)
        return AsyncThrowingStream(unfolding: { [self] in
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<SpeechChunk?, Error>) in
                    queue.async { [self] in
                        if state.cancelled { return c.resume(returning: nil) }
                        do { c.resume(returning: try nextChunk(reader, state, control)) } catch {
                            if state.cancelled { c.resume(returning: nil) } else { c.resume(throwing: error) }   // cancelled: the stream just ends
                        }
                    }
                }
            } onCancel: {
                state.cancel()
                control.terminate()
            }
        })
    }

    /// The next chunk of a speak call (on `queue`).
    private func nextChunk(_ r: SpeakState, _ state: CancelState, _ control: RunControl) throws -> SpeechChunk? {
        while r.parts.isEmpty || r.part >= r.parts.count {
            guard r.sentence < r.sentences.count, !state.cancelled else { return nil }
            let k = r.sentence
            r.sentence += 1
            let t0 = DispatchTime.now()
            let quick = options.clauseSplit == .everySentence || (options.clauseSplit == .firstSentence && k == 0)
            r.parts = try phonemizer.parts(r.sentences[k].text, austrian: r.settings.austrian, quickStart: quick)
            r.part = 0
            r.current = r.sentences[k]
            r.phonemizeMs = Double(DispatchTime.now().uptimeNanoseconds - t0.uptimeNanoseconds) / 1e6 / Double(max(r.parts.count, 1))
        }
        let i = r.part, part = r.parts[i], sentence = r.current!
        r.part += 1
        let st = r.settings
        var (audio, timing) = try synthesizer.synthesize(part.phonemes, voice: st.speaker.rawValue, speed: st.modelSpeed,
                                                         accent: st.accent, melody: st.melody, pitch: st.pitch,
                                                         useVocos: st.vocos, control: control)
        timing.phonemizeMs = r.phonemizeMs
        let pause = r.first ? 0 : (i > 0 ? 0.12 : sentence.pauseBefore)
        r.first = false
        return SpeechChunk(sentence: sentence, piece: i, isLastPiece: i == r.parts.count - 1, samples: audio,
                           sampleRate: sampleRate, pauseBefore: pause, timing: timing)
    }

    /// Model input for each piece of `text` (for tests and tools): sentences as `sentences(in:)` gives them, each cut
    /// like `speak` does.
    public func phonemes(_ text: String, accent: Float) throws -> [[Phonemes]] {
        try queue.sync {
            try sentences(in: text).map { s in
                try phonemizer.parts(s.text, austrian: accent >= 0.5, quickStart: options.clauseSplit != .never).map(\.phonemes)
            }
        }
    }

    /// Letters-to-phonemes model runs so far (words not found in any table).
    public var modelWordCount: Int { queue.sync { phonemizer.g2p.modelRuns } }
}

final class SpeakState: @unchecked Sendable {
    let sentences: [Sentence]
    let settings: VoiceSettings
    var sentence = 0
    var parts: [Part] = []
    var part = 0
    var current: Sentence?
    var phonemizeMs = 0.0
    var first = true
    init(sentences: [Sentence], settings: VoiceSettings) { self.sentences = sentences; self.settings = settings }
}

final class CancelState: @unchecked Sendable {
    private let lock = NSLock()
    private var flag = false
    var cancelled: Bool { lock.lock(); defer { lock.unlock() }; return flag }
    func cancel() { lock.lock(); flag = true; lock.unlock() }
}

extension String {
    /// w[0].toUpperCase() + w.slice(1).toLowerCase()
    var jsCapitalizedLower: String {
        guard let first = utf16.first else { return self }
        return String(decoding: [first], as: UTF16.self).uppercased() + jsSlice(1).lowercased()
    }
}
