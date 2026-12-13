import XCTest
@testable import ApptorTTS

// The voice chat's port (Sources/ApptorTTS/VoiceChat) against the web version (core/src/voice-chat): the same pieces,
// rules and token ids for core/tests/voice-chat-reference.json (made by core/tests/make-voice-chat-reference.ts), and
// the ear and the chat on stand-ins for the microphone, the recognizer, the language model, the voice and the loudspeaker.

private struct Reference: Decodable {
    struct Clean: Decodable { let text: String; let clean: String }
    struct Split: Decodable { let text: String; let chunk: Int; let pieces: [String] }
    struct Phrase: Decodable { let text: String; let backchannel: Bool; let junk: Bool }
    struct Echo: Decodable { let heard: String; let said: String; let echo: Bool }
    struct Turn: Decodable { let text: String; let normalized: String }
    struct Pair: Decodable { let a: String; let b: String; let ids: [Int64] }
    let clean: [Clean], split: [Split], phrases: [Phrase], echoes: [Echo], turns: [Turn], pairs: [Pair]
}

/// Events as they come, and a wait for one of them.
private final class Events<E: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [E] = []
    func add(_ e: E) { lock.withLock { list.append(e) } }
    var all: [E] { lock.withLock { list } }
    func wait(_ seconds: Double = 5, for found: @Sendable ([E]) -> Bool) async -> Bool {
        let until = Date().addingTimeInterval(seconds)
        while Date() < until {
            if found(all) { return true }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
        return found(all)
    }
}

/// A voice in every frame that starts above 0.5.
private final class MarkVad: Vad, @unchecked Sendable {
    func probability(_ frame: [Float]) -> Float { (frame.first ?? 0) > 0.5 ? 1 : 0 }
    func reset() {}
}

private struct FixedRecognizer: Recognizer {
    let text: String
    func transcribe(_ audio: [Float], fast: Bool, lang: String) async throws -> (text: String, lang: String?) { (text, "de") }
}

private struct ScriptedDialogue: Dialogue {
    let deltas: [String]
    func reply(history: [ChatMessage], lang: String) -> AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { c in
            let task = Task {
                for d in deltas {
                    try? await Task.sleep(nanoseconds: 20_000_000)
                    if Task.isCancelled { break }
                    c.yield(d)
                }
                c.finish()
            }
            c.onTermination = { _ in task.cancel() }
        }
    }
}

/// 0.2 s of sound for every piece.
private struct BeepVoice: ChatVoice {
    let sampleRate = 24000.0
    func speak(_ text: String) -> AsyncThrowingStream<[Float], Error> {
        AsyncThrowingStream { c in c.yield([Float](repeating: 0.1, count: 4800)); c.finish() }
    }
}

/// A loudspeaker that only keeps time.
private final class TimedOut: AudioOut, @unchecked Sendable {
    private let lock = NSLock()
    private var end = Date.distantPast, generation = 0
    func play(_ audio: [Float], sampleRate: Double, onStart: (@Sendable () -> Void)?) {
        let (start, gen): (Date, Int) = lock.withLock {
            let s = max(end, Date())
            end = s.addingTimeInterval(Double(audio.count) / sampleRate)
            return (s, generation)
        }
        Task {
            try? await Task.sleep(nanoseconds: UInt64(max(0, start.timeIntervalSinceNow) * 1e9))
            if self.lock.withLock({ self.generation == gen }) { onStart?() }
        }
    }
    func stop() { lock.withLock { generation += 1; end = .distantPast } }
    func duck(_ on: Bool) {}
    func idle() async {
        while true {
            let left = lock.withLock { end.timeIntervalSinceNow }
            if left <= 0 { return }
            try? await Task.sleep(nanoseconds: UInt64(left * 1e9))
        }
    }
}

final class VoiceChatTests: XCTestCase {
    private func repository(_ path: String) -> URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../\(path)").standardized
    }
    private func reference() throws -> Reference {
        try JSONDecoder().decode(Reference.self, from: Data(contentsOf: repository("core/tests/voice-chat-reference.json")))
    }

    func testSplitterSameAsWebVersion() throws {
        let ref = try reference()
        for c in ref.clean { XCTAssertEqual(Splitter.clean(c.text), c.clean) }
        for s in ref.split {
            var splitter = Splitter(), pieces: [String] = []
            let ns = s.text as NSString
            var i = 0
            while i < ns.length {   // chunks of UTF-16 units, as JavaScript slices; a pair of surrogates stays together
                var n = min(s.chunk, ns.length - i)
                if i + n < ns.length, UTF16.isTrailSurrogate(ns.character(at: i + n)) { n += 1 }
                pieces += splitter.feed(ns.substring(with: NSRange(location: i, length: n)))
                i += n
            }
            pieces += splitter.flush()
            XCTAssertEqual(pieces, s.pieces, "chunks of \(s.chunk): \(s.text.prefix(40))")
        }
        print("splitter: \(ref.split.count) streams compared")
    }

    func testEarRulesSameAsWebVersion() throws {
        let ref = try reference()
        for p in ref.phrases {
            XCTAssertEqual(EarRules.test(EarRules.backchannel, p.text), p.backchannel, "backchannel: \(p.text)")
            XCTAssertEqual(EarRules.test(EarRules.junk, p.text), p.junk, "junk: \(p.text)")
        }
        for e in ref.echoes { XCTAssertEqual(EarRules.isEcho(e.heard, e.said), e.echo, "echo: \(e.heard)") }
        for t in ref.turns { XCTAssertEqual(FlashTurn.normalizeTurn(t.text), t.normalized) }
    }

    func testTokenizerSameAsWebVersion() throws {
        let file = repository("core/models/flash-turn/tokenizer.json")
        guard FileManager.default.fileExists(atPath: file.path) else { throw XCTSkip("no core/models/flash-turn (core/fetch.sh)") }
        let tokenizer = try WordPiece(json: Data(contentsOf: file)), ref = try reference()
        XCTAssertFalse(ref.pairs.isEmpty)
        for p in ref.pairs { XCTAssertEqual(tokenizer.pair(p.a, p.b), p.ids, "\(p.a.prefix(30)) | \(p.b.prefix(30))") }
    }

    /// flash-turn itself: a question is a finished thought, a sentence that breaks off is not.
    func testDecider() async throws {
        let folder = repository("core/models/flash-turn")
        guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("flash-turn.onnx").path) else { throw XCTSkip("no core/models/flash-turn (core/fetch.sh)") }
        let decider = try FlashTurn(folder: folder)
        let done = try await decider.finished("Wie spät ist es?", lang: "de"), open = try await decider.finished("Ich wollte noch sagen, dass", lang: "de")
        XCTAssertEqual(done, true)
        XCTAssertEqual(open, false)
        let stop = try await decider.barge(said: "Der Stephansdom ist eine bedeutende Kirche in Wien.", text: "Stopp, warte kurz!", lang: "de")
        XCTAssertNotNil(stop)
        XCTAssertGreaterThan(stop!.interrupts, stop!.listens)
    }

    private func frames(_ seconds: Double, voice: Bool) -> [Float] {
        [Float](repeating: voice ? 1 : 0, count: Int(seconds * EarAudio.sampleRate / Double(EarAudio.frame)) * EarAudio.frame)
    }

    /// One second of voice, then silence: the ear says speech, pause and the end of the turn with the recognizer's text.
    /// A voice while the assistant speaks: quieter, then the interruption.
    func testEar() async throws {
        let events = Events<EarEvent>()
        let ear = LocalEar(vad: MarkVad(), recognizer: FixedRecognizer(text: "Wie spät ist es?"), partials: false) { events.add($0) }
        ear.push(frames(1, voice: true) + frames(1.5, voice: false))
        let ended = await events.wait { $0.contains(.end(text: "Wie spät ist es?", lang: "de")) }
        XCTAssertTrue(ended, "\(events.all)")
        XCTAssertEqual(Array(events.all.prefix(2)), [.speech(again: false), .pause])

        ear.setMode(.speaking)
        ear.said("Es ist zehn Uhr.")
        ear.push(frames(0.5, voice: false) + frames(1, voice: true))
        let barged = await events.wait { $0.contains(.barge) }
        XCTAssertTrue(barged, "\(events.all)")
        XCTAssertTrue(events.all.contains(.duck))
        ear.push(frames(1.5, voice: false))   // the interrupting utterance is heard on, from its first syllable
        let again = await events.wait { $0.filter { $0 == .end(text: "Wie spät ist es?", lang: "de") }.count == 2 }
        XCTAssertTrue(again, "\(events.all)")

        // the assistant's own words coming back are no interruption
        let echo = Events<EarEvent>()
        let ear2 = LocalEar(vad: MarkVad(), recognizer: FixedRecognizer(text: "ist zehn Uhr"), partials: false) { echo.add($0) }
        ear2.setMode(.speaking)
        ear2.said("Es ist zehn Uhr.")
        ear2.push(frames(1, voice: true) + frames(0.5, voice: false))
        let resumed = await echo.wait { $0.contains(.resume) }
        XCTAssertTrue(resumed, "\(echo.all)")
        XCTAssertFalse(echo.all.contains(.barge))
    }

    private func chat(_ events: Events<String>) -> VoiceChat {
        VoiceChat(vad: MarkVad(), recognizer: FixedRecognizer(text: "Was gibt es Neues?"),
                  dialogue: ScriptedDialogue(deltas: ["Erster Satz ist da. Zwei", "ter Satz kommt danach. ", "Und der dritte Satz ist der letzte."]),
                  voice: BeepVoice(), out: TimedOut(), partials: false) { e in
            switch e {
            case let .state(s): events.add("state \(s.rawValue)")
            case let .user(text, _): events.add("user \(text)")
            case let .piece(p): events.add("piece \(p)")
            case let .answer(_, heard, interrupted): events.add("answer \(interrupted ? "interrupted" : "complete") \(heard)")
            case let .error(m): events.add("error \(m)")
            default: break
            }
        }
    }

    /// A typed turn: the answer's sentences sound one after the other and the whole answer goes into the history.
    func testChatTurn() async throws {
        let events = Events<String>(), chat = chat(events)
        await chat.send("Hallo")
        let done = await events.wait { $0.contains { $0.hasPrefix("answer") } && $0.last == "state off" }
        XCTAssertTrue(done, "\(events.all)")
        XCTAssertEqual(events.all, ["user Hallo", "state thinking", "piece Erster Satz ist da.", "state speaking", "piece Zweiter Satz kommt danach.",
                                    "piece Und der dritte Satz ist der letzte.",
                                    "answer complete Erster Satz ist da. Zweiter Satz kommt danach. Und der dritte Satz ist der letzte.", "state off"])
        let history = await chat.history
        XCTAssertEqual(history, [ChatMessage(role: .user, content: "Hallo"),
                                 ChatMessage(role: .assistant, content: "Erster Satz ist da. Zweiter Satz kommt danach. Und der dritte Satz ist der letzte.")])
    }

    /// A spoken turn that the person interrupts by voice: the history keeps the answer only as far as it sounded.
    func testChatInterruption() async throws {
        let events = Events<String>(), chat = chat(events)
        await chat.start()
        chat.hear(frames(1, voice: true) + frames(1.5, voice: false))
        let speaking = await events.wait { $0.contains("piece Erster Satz ist da.") }
        XCTAssertTrue(speaking, "\(events.all)")
        chat.hear(frames(0.3, voice: false) + frames(1, voice: true))
        let interrupted = await events.wait { $0.contains { $0.hasPrefix("answer interrupted") } }
        XCTAssertTrue(interrupted, "\(events.all)")
        let history = await chat.history
        XCTAssertEqual(history.first, ChatMessage(role: .user, content: "Was gibt es Neues?"))
        XCTAssertEqual(history.count, 2)
        XCTAssertTrue(history[1].content.hasPrefix("Erster Satz ist da.") && history[1].content.hasSuffix(" …"), history[1].content)
        let state = await chat.state
        XCTAssertEqual(state, .listening)
        await chat.stop()
    }
}
