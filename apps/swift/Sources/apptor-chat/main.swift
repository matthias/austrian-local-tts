// apptor-chat: the voice chat on the command line, with the system's language model (Apple Intelligence) or another, the system's
// speech recognition and apptor's voice. With the microphone, or with a test speaker in place of the person: the other
// voice speaks the questions into the ear, and what the loudspeaker would play goes into a WAV file.
//
//     swift run -c release apptor-chat --mic
//     swift run -c release apptor-chat --say "Grüß Gott! Was kann man an einem Sonntag in Wien unternehmen?" --out chat.wav
//     swift run -c release apptor-chat --say "Erzähl mir etwas über den Stephansdom." --barge "Stopp, warte kurz." --say "Danke."
//
// --voice-dir DIR         the voice folder (default Demo/Voice; scripts/prepare-voice.sh)
// --voice male|female     the assistant's voice (default male; the test speaker is the other one)
// --say TEXT              a turn of the test speaker (several: one after the other); --type TEXT: a typed turn
// --barge TEXT            the test speaker says this into the answer to the --say before it, --barge-after seconds
//                         (default 1.5) after the answer started to sound
// --echo LEVEL            the test's microphone also hears the loudspeaker at this level (0.3: a laptop without echo cancellation)
// --llm apple|gateway|lmstudio|URL  the language model: the system's (default), Gemini over the Vercel AI Gateway (key:
//                         AI_GATEWAY_API_KEY), LM Studio's server on this computer, or another OpenAI-compatible server
// --model NAME            the model there (gateway: google/gemini-3.5-flash-lite; a server: the first of its /models)
// --asr apple|URL         speech recognition: the system's (default) or an OpenAI-compatible server (--asr-model NAME)
// --locale de_AT          the language the system's recognition listens for
// --decider DIR|none      flash-turn's folder (default: flash-turn in the voice folder, if it is there)
// --vad FILE|energy       silero_vad.onnx (default: in the voice folder), or the level alone
// --no-barge              the person cannot interrupt by voice
// --transcribe FILE       only: what the speech recognition hears in a sound file, three times, with the time it takes
import ApptorTTS
import AVFoundation
import Foundation

func arg(_ name: String) -> String? {
    let a = CommandLine.arguments
    guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
    return a[i + 1]
}
func flag(_ name: String) -> Bool { CommandLine.arguments.contains(name) }
func fail(_ message: String) -> Never { FileHandle.standardError.write(Data((message + "\n").utf8)); exit(1) }

let began = DispatchTime.now().uptimeNanoseconds
func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds - began) / 1e9 }
func say(_ message: String) { print(String(format: "%7.2f s  %@", now(), message)); fflush(stdout) }

/// What the test needs to know of the chat, written by its events.
final class Board: @unchecked Sendable {
    private let lock = NSLock()
    private var _state = ChatState.off, _pieces = 0, _answers = 0, _interrupted = 0, _firstPiece: Double?
    func event(_ e: ChatEvent) {
        lock.withLock {
            switch e {
            case let .state(s): _state = s
            case .piece: _pieces += 1; if _firstPiece == nil { _firstPiece = now() }
            case let .answer(_, _, interrupted): if interrupted { _interrupted += 1 } else { _answers += 1 }
            default: break
            }
        }
        switch e {
        case let .state(s): say("state: \(s.rawValue)")
        case .speech: say("the ear hears a voice")
        case let .partial(t): say("  … \(t)")
        case let .user(text, lang): say("person (\(lang)): \(text)")
        case let .delta(text, content): if text.count == content.count { say("first text from the model (\(text.count) characters)") }
        case let .piece(t): say("voice: \(t)")
        case let .answer(content, heard, interrupted):
            say(interrupted ? "answer interrupted; heard: \(heard.isEmpty ? "nothing" : heard)" : "answer complete (\(content.count) characters)")
        case let .duck(on): say(on ? "quieter (a voice while the assistant speaks)" : "loud again")
        case let .error(m): say("error: \(m)")
        }
    }
    var state: ChatState { lock.withLock { _state } }
    var answers: Int { lock.withLock { _answers } }
    var firstPiece: Double? { lock.withLock { _firstPiece } }
    func newQuestion() { lock.withLock { _firstPiece = nil } }
}

enum Step { case speak(String, [Float], barge: [Float]?), type(String) }

@available(macOS 26.0, *)
func run() async throws {

    let voiceDir = URL(fileURLWithPath: arg("--voice-dir") ?? "Demo/Voice")
    let speaker: Speaker = arg("--voice") == "female" ? .female : .male
    let tts = try await ApptorTTS.load(resources: VoiceResources(directory: voiceDir, dictionaries: voiceDir))
    say("voice loaded")

    // the language model
    let dialogue: any Dialogue
    switch arg("--llm") ?? "apple" {
    case "apple":
        if case let .unavailable(why) = AppleDialogue.state { fail("the system's language model: \(why)") }
        dialogue = AppleDialogue()
    case "gateway":
        guard let key = ProcessInfo.processInfo.environment["AI_GATEWAY_API_KEY"], !key.isEmpty else { fail("--llm gateway: AI_GATEWAY_API_KEY is not set") }
        dialogue = arg("--model").map { OpenAIDialogue.gateway(key: key, model: $0) } ?? OpenAIDialogue.gateway(key: key)
        say("language model: \(arg("--model") ?? "google/gemini-3.5-flash-lite") over the Vercel AI Gateway")
    case let other:
        let url = other == "lmstudio" ? OpenAIDialogue.lmStudio : URL(string: other)
        guard let url else { fail("--llm: apple, gateway, lmstudio or a URL") }
        let model: String
        if let m = arg("--model") { model = m } else {
            guard let first = try await OpenAIDialogue.models(url: url).first else { fail("\(url): no model; --model NAME") }
            model = first
        }
        dialogue = OpenAIDialogue(url: url, model: model)
        say("language model: \(model) at \(url.absoluteString)")
    }

    // speech recognition
    let recognizer: any Recognizer
    if let asr = arg("--asr"), asr != "apple" {
        guard let url = URL(string: asr) else { fail("--asr: not a URL") }
        recognizer = HTTPRecognizer(url: url, model: arg("--asr-model") ?? "whisper-1")
    } else {
        let apple = try await AppleRecognizer(locale: Locale(identifier: arg("--locale") ?? "de_AT"))
        if await apple.assets() != .installed { say("speech recognition: the system's model for \(apple.locale.identifier) is not installed (System Settings, or AppleRecognizer.install())") }
        await apple.warmUp()
        recognizer = apple
        say("speech recognition ready (\(apple.locale.identifier))")
    }

    if let file = arg("--transcribe") {   // what the recognition hears in a sound file, and how long it takes
        let f = try AVAudioFile(forReading: URL(fileURLWithPath: file))
        let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length))!
        try f.read(into: b)
        let samples = AudioConvert.resample(Array(UnsafeBufferPointer(start: b.floatChannelData![0], count: Int(b.frameLength))),
                                            from: f.processingFormat.sampleRate, to: EarAudio.sampleRate)
        for _ in 0..<3 {
            let t = now(), r = try await recognizer.transcribe(samples, fast: false, lang: "de")
            say(String(format: "%.2f s for %.1f s of sound: %@", now() - t, Double(samples.count) / EarAudio.sampleRate, r.text))
        }
        return
    }

    // voice activity and the decider
    let vad: any Vad
    let vadFile = arg("--vad").map { URL(fileURLWithPath: $0) } ?? voiceDir.appendingPathComponent("silero_vad.onnx")
    if arg("--vad") != "energy", FileManager.default.fileExists(atPath: vadFile.path) { vad = try SileroVad(file: vadFile) }
    else { vad = EnergyVad(); say("no silero_vad.onnx: voice activity by level") }
    var decider: (any Decider)?
    let deciderDir = arg("--decider").map { URL(fileURLWithPath: $0) } ?? voiceDir.appendingPathComponent("flash-turn")
    if arg("--decider") != "none", FileManager.default.fileExists(atPath: deciderDir.appendingPathComponent("flash-turn.onnx").path) {
        decider = try FlashTurn(folder: deciderDir)
        say("decider: flash-turn")
    } else { say("no decider: a turn ends after 1.1 s of silence") }

    let mic = flag("--mic")
    let engine = AVAudioEngine()
    let rate = tts.sampleRate
    if !mic {
        try engine.enableManualRenderingMode(.offline, format: AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!, maximumFrameCount: 4096)
    }
    let audio = ChatAudio(engine: engine)
    let board = Board()
    let chat = VoiceChat(vad: vad, recognizer: recognizer, decider: decider, dialogue: dialogue,
                         voice: ApptorVoice(tts: tts, settings: VoiceSettings(speaker: speaker)), out: audio, barge: !flag("--no-barge"),
                         log: { if flag("--verbose") { say($0) } }, onEvent: { board.event($0) })

    if mic {
        try audio.startMicrophone { chat.hear($0) }
        await chat.start()
        say("listening - speak (Ctrl-C ends)")
        while true { try await Task.sleep(nanoseconds: 1_000_000_000) }
    }

    // ---------------------------------------------------------------- the test speaker
    var steps: [Step] = []
    let other = VoiceSettings(speaker: speaker == .male ? .female : .male)
    func voiced(_ text: String) async throws -> [Float] {
        var samples: [Float] = []
        for try await chunk in tts.speak(text, settings: other) {
            samples += [Float](repeating: 0, count: Int(chunk.pauseBefore * rate)) + chunk.samples
        }
        return AudioConvert.resample(samples, from: rate, to: EarAudio.sampleRate)
    }
    let a = CommandLine.arguments
    var i = 1
    while i + 1 < a.count {
        if a[i] == "--say" {
            let b = i + 3 < a.count && a[i + 2] == "--barge" ? try await voiced(a[i + 3]) : nil
            steps.append(.speak(a[i + 1], try await voiced(a[i + 1]), barge: b))
        } else if a[i] == "--type" { steps.append(.type(a[i + 1])) }
        i += 1
    }
    if steps.isEmpty { fail("nothing to do: --mic, --say TEXT or --type TEXT") }
    let bargeAfter = Double(arg("--barge-after") ?? "1.5") ?? 1.5
    let echo = Float(arg("--echo") ?? "0") ?? 0

    await chat.start()
    try audio.prepare(sampleRate: rate)
    let perTick = Int(rate * EarAudio.frameMs / 1000)   // loudspeaker samples in one frame of the ear
    let render = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: AVAudioFrameCount(perTick))!
    var played: [Float] = [], pending: [Float] = [], bargeAudio: [Float]?
    var step = 0, tick = 0, answered = 0, nextAt = now() + 2, speaking = false, questionEnd: Double?, bargeAt: Double?, reported = true, endAt: Double?
    let clock = ContinuousClock(), start = clock.now
    while true {
        let t = now()
        if step < steps.count, !speaking, pending.isEmpty, bargeAudio == nil, t >= nextAt, board.state == .listening || step == 0 {
            board.newQuestion()
            reported = false
            switch steps[step] {
            case let .speak(text, samples, barge):
                say("test speaker: \(text)")
                pending = samples; bargeAudio = barge; bargeAt = nil
            case let .type(text):
                say("typed: \(text)")
                questionEnd = t
                await chat.send(text)
            }
            speaking = true
            step += 1
        }
        // what the microphone hears: the test speaker, else silence
        var frame = [Float](repeating: 0, count: EarAudio.frame)
        if !pending.isEmpty {
            let n = min(EarAudio.frame, pending.count)
            frame.replaceSubrange(0..<n, with: pending[0..<n])
            pending.removeFirst(n)
            if pending.isEmpty { questionEnd = now() }
        }
        // what the loudspeaker plays
        var out = [Float](repeating: 0, count: perTick)
        if engine.isRunning, (try? engine.renderOffline(AVAudioFrameCount(perTick), to: render)) == .success, render.frameLength > 0 {
            out = Array(UnsafeBufferPointer(start: render.floatChannelData![0], count: Int(render.frameLength)))
        }
        played += out
        if echo > 0, out.count == perTick {
            for k in 0..<EarAudio.frame {
                let x = Double(k) * Double(perTick) / Double(EarAudio.frame), j = Int(x), f = Float(x - Double(j))
                frame[k] += echo * (out[j] * (1 - f) + out[min(j + 1, perTick - 1)] * f)
            }
        }
        chat.hear(frame)

        if !reported, let q = questionEnd, let p = board.firstPiece, p >= q {
            say(String(format: "-> %.2f s from the end of the question to the voice", p - q))
            reported = true
            if bargeAudio != nil { bargeAt = p + bargeAfter }
        }
        if let at = bargeAt, let b = bargeAudio, now() >= at {
            say("test speaker interrupts")
            pending = b; bargeAudio = nil; bargeAt = nil; reported = false; questionEnd = nil
            board.newQuestion()
        }
        if speaking, pending.isEmpty, bargeAudio == nil, board.answers > answered, board.state == .listening {
            answered = board.answers
            speaking = false
            nextAt = now() + 1
            if step >= steps.count { endAt = now() + 0.5 }
        }
        if let e = endAt, now() >= e { break }
        if now() > 180 { say("stopped after 180 s"); break }
        tick += 1
        try await clock.sleep(until: start + .milliseconds(Int(Double(tick) * EarAudio.frameMs)))
    }
    await chat.stop()
    if let path = arg("--out") {
        try AudioConvert.wav(played, sampleRate: Int(rate)).write(to: URL(fileURLWithPath: path))
        say(String(format: "%@: %.1f s", path, Double(played.count) / rate))
    }
}

if #available(macOS 26.0, *) { try await run() } else { fail("apptor-chat needs macOS 26: the system's language model and speech recognition") }
exit(0)
