import AVFoundation
import Foundation
#if canImport(Speech)
import Speech
#endif

// Speech to text for the ear: the system's own recognition (Speech framework, on the device), or any server that speaks
// OpenAI's /audio/transcriptions (flash-voice lite, whisper.cpp's server, mlx-audio, OpenAI).

/// Mono float samples -> another sample rate and sample format (the ear and the recognizers want 16 kHz).
public enum AudioConvert {
    public static func buffer(_ samples: [Float], sampleRate: Double) -> AVAudioPCMBuffer? {
        guard let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1),
              let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(max(samples.count, 1))) else { return nil }
        b.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { b.floatChannelData![0].update(from: $0.baseAddress!, count: samples.count) }
        return b
    }

    /// One buffer as a whole into `format`.
    public static func convert(_ input: AVAudioPCMBuffer, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
        if input.format == format { return input }
        guard let converter = AVAudioConverter(from: input.format, to: format) else { return nil }
        let capacity = AVAudioFrameCount(Double(input.frameLength) * format.sampleRate / input.format.sampleRate) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        nonisolated(unsafe) var given = false
        nonisolated(unsafe) let source = input
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if given { status.pointee = .endOfStream; return nil }
            given = true
            status.pointee = .haveData
            return source
        }
        return error == nil ? out : nil
    }

    /// Mono samples at `from` Hz -> mono samples at `to` Hz.
    public static func resample(_ samples: [Float], from: Double, to: Double) -> [Float] {
        if from == to || samples.isEmpty { return samples }
        guard let input = buffer(samples, sampleRate: from), let format = AVAudioFormat(standardFormatWithSampleRate: to, channels: 1),
              let out = convert(input, to: format) else { return [] }
        return Array(UnsafeBufferPointer(start: out.floatChannelData![0], count: Int(out.frameLength)))
    }

    /// 16-bit mono WAV.
    public static func wav(_ samples: [Float], sampleRate: Int) -> Data {
        var d = Data(capacity: 44 + samples.count * 2)
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(UInt32(36 + samples.count * 2)); d.append(contentsOf: Array("WAVEfmt ".utf8))
        u32(16); u16(1); u16(1); u32(UInt32(sampleRate)); u32(UInt32(sampleRate * 2)); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(UInt32(samples.count * 2))
        for s in samples { u16(UInt16(bitPattern: Int16(max(-1, min(1, s)) * 32767))) }
        return d
    }
}

public enum RecognizerError: Error, CustomStringConvertible {
    case unsupported(String), notInstalled(String), audio, http(Int)
    public var description: String {
        switch self {
        case let .unsupported(l): "speech recognition: \(l) is not supported on this device"
        case let .notInstalled(l): "speech recognition: the model for \(l) is not installed"
        case .audio: "speech recognition: audio format"
        case let .http(code): "speech recognition: HTTP \(code)"
        }
    }
}

#if canImport(Speech)
/// The system's speech recognition (SpeechAnalyzer and SpeechTranscriber, macOS 26 / iOS 26): on the device, one
/// language. The model for a language comes with the system or is installed by it (install()).
@available(macOS 26.0, iOS 26.0, *)
public actor AppleRecognizer: Recognizer {
    public enum Assets: Sendable { case installed, downloadable, unsupported }

    public nonisolated let locale: Locale
    private var format: AVAudioFormat?

    /// locale: the language that is spoken, e.g. de_AT. Throws when the system has no recognition for it.
    public init(locale: Locale = Locale(identifier: "de_AT")) async throws {
        guard let l = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else { throw RecognizerError.unsupported(locale.identifier) }
        self.locale = l
    }

    /// Whether the system has the model for this language.
    public func assets() async -> Assets {
        if await SpeechTranscriber.installedLocales.contains(where: { $0.identifier == locale.identifier }) { return .installed }
        switch await AssetInventory.status(forModules: [SpeechTranscriber(locale: locale, preset: .transcription)]) {
        case .installed: return .installed
        case .unsupported: return .unsupported
        default: return .downloadable
        }
    }

    /// Has the system download the model (its size is the system's matter; the app asks the person first).
    public func install() async throws {
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [SpeechTranscriber(locale: locale, preset: .transcription)]) {
            try await request.downloadAndInstall()
        }
    }

    /// Loads the model, so that the first utterance is not the slow one.
    public func warmUp() async {
        _ = try? await transcribe([Float](repeating: 0, count: 8000), fast: true, lang: "")
    }

    public func transcribe(_ audio: [Float], fast: Bool, lang: String) async throws -> (text: String, lang: String?) {
        let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        if format == nil { format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) }
        // half a second of silence after the last word: the recognizer finishes a word only when it hears what follows
        guard let format, let mono = AudioConvert.buffer(audio + [Float](repeating: 0, count: 8000), sampleRate: EarAudio.sampleRate),
              let buffer = AudioConvert.convert(mono, to: format) else { throw RecognizerError.audio }
        let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
        continuation.yield(AnalyzerInput(buffer: buffer))
        continuation.finish()
        let results = Task {
            var text = ""
            for try await r in transcriber.results { text += String(r.text.characters) }
            return text
        }
        do {
            if let last = try await analyzer.analyzeSequence(stream) { try await analyzer.finalizeAndFinish(through: last) }
            else { await analyzer.cancelAndFinishNow() }
        } catch {
            results.cancel()
            throw error
        }
        return (try await results.value.trimmingCharacters(in: .whitespacesAndNewlines), locale.language.languageCode?.identifier)
    }
}
#endif

/// OpenAI-compatible speech to text: POST <url>/audio/transcriptions (multipart: file, model, language) -> {text}.
public struct HTTPRecognizer: Recognizer {
    public var url: URL
    public var model: String
    public var key: String?
    /// sent as "language"; else the ear's language of the call. A server that is not told the language guesses it, and on
    /// short clips wrongly, so it is always sent.
    public var language: String?

    /// url: e.g. http://localhost:8090/v1 (flash-voice lite)
    public init(url: URL, model: String = "whisper-1", key: String? = nil, language: String? = nil) {
        self.url = url; self.model = model; self.key = key; self.language = language
    }

    public func transcribe(_ audio: [Float], fast: Bool, lang: String) async throws -> (text: String, lang: String?) {
        let boundary = "apptor-\(UUID().uuidString)", sent = language ?? lang
        var body = Data()
        func field(_ name: String, _ value: String) {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8))
        }
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\n".utf8))
        body.append(AudioConvert.wav(audio, sampleRate: Int(EarAudio.sampleRate)))
        body.append(Data("\r\n".utf8))
        field("model", model)
        if !sent.isEmpty { field("language", sent) }
        body.append(Data("--\(boundary)--\r\n".utf8))
        var request = URLRequest(url: url.appendingPathComponent("audio/transcriptions"))
        request.httpMethod = "POST"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        if let key { request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        let (data, response) = try await URLSession.shared.upload(for: request, from: body)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else { throw RecognizerError.http(code) }
        let j = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        return (j?["text"] as? String ?? "", sent.isEmpty ? nil : sent)
    }
}
