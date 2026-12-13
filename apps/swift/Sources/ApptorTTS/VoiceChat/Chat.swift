import Foundation

// VoiceChat: one spoken conversation. A port of core/src/voice-chat/chat.ts. The ear says when the person is done (or
// interrupts); the dialogue answers as a text stream; the splitter cuts it into pieces; the voice speaks each piece; the
// audio out plays them back to back. An interruption (the ear's .barge, interrupt(), or a new turn) stops all of them at
// once, and the history keeps only what was heard of the answer. The host brings the dialogue, the voice and the audio
// out, and feeds the microphone (16 kHz mono) to hear().

public struct ChatMessage: Sendable, Equatable {
    public enum Role: String, Sendable { case user, assistant }
    public var role: Role
    public var content: String
    public init(role: Role, content: String) { self.role = role; self.content = content }
}

/// The language model or any other dialogue backend: the answer to the history (last: the person) as text deltas.
/// Ends when the task that reads the stream is cancelled.
public protocol Dialogue: Sendable {
    func reply(history: [ChatMessage], lang: String) -> AsyncThrowingStream<String, Error>
    /// The next call will most likely continue this history: load what can be loaded before the person has finished.
    func prepare(history: [ChatMessage], lang: String) async
}

public extension Dialogue {
    func prepare(history: [ChatMessage], lang: String) async {}
}

/// Text to speech: the audio of one piece of text, as it is made, at sampleRate. Ends when the reading task is cancelled.
public protocol ChatVoice: Sendable {
    var sampleRate: Double { get }
    func speak(_ text: String) -> AsyncThrowingStream<[Float], Error>
}

/// Playback: pieces back to back.
public protocol AudioOut: Sendable {
    /// onStart: when this piece starts to sound.
    func play(_ audio: [Float], sampleRate: Double, onStart: (@Sendable () -> Void)?)
    /// stop at once and forget what is queued
    func stop()
    /// quieter while the ear checks whether the person interrupts
    func duck(_ on: Bool)
    /// returns when everything queued has been played
    func idle() async
}

public enum ChatState: String, Sendable { case off, listening, thinking, speaking }

public enum ChatEvent: Sendable {
    case state(ChatState)
    /// the ear heard a voice (listening)
    case speech
    /// live transcript of the person
    case partial(String)
    /// the person's turn, as it goes into the history
    case user(text: String, lang: String)
    /// the answer so far (text as the dialogue streams it)
    case delta(text: String, content: String)
    /// a piece starts to sound
    case piece(String)
    /// the answer is through: complete, or interrupted after what was heard
    case answer(content: String, heard: String, interrupted: Bool)
    case duck(Bool)
    case error(String)
}

public actor VoiceChat {
    private enum Input: Sendable { case ear(EarEvent), sounding(turn: Int, piece: String) }

    public let ear: LocalEar
    private let dialogue: any Dialogue
    private let voice: any ChatVoice
    private let out: any AudioOut
    private let onEvent: @Sendable (ChatEvent) -> Void
    private let input: AsyncStream<Input>.Continuation
    /// the person may interrupt by voice (else the ear is deaf while the assistant has its turn)
    public let barge: Bool
    public private(set) var lang: String
    public private(set) var history: [ChatMessage]
    public private(set) var state: ChatState = .off
    /// start() was called (and not stop()): between turns the ear listens; else typed turns only
    public private(set) var started = false
    private var turn = 0                  // a new turn or an interruption makes the running one old
    private var task: Task<Void, Never>?
    private var open = false              // an answer is running and not yet in the history
    private var content = ""
    private var heard: [String] = []      // pieces that started to sound
    private var failed: String?

    /// onEvent is called on the chat's own executor, in order. The ear's events must be passed to earEvent().
    public init(vad: any Vad, recognizer: any Recognizer, decider: (any Decider)? = nil, dialogue: any Dialogue, voice: any ChatVoice,
                out: any AudioOut, barge: Bool = true, lang: String = "de", partials: Bool = true, history: [ChatMessage] = [],
                log: @escaping @Sendable (String) -> Void = { _ in }, onEvent: @escaping @Sendable (ChatEvent) -> Void) {
        self.dialogue = dialogue; self.voice = voice; self.out = out; self.barge = barge; self.lang = lang
        self.history = history; self.onEvent = onEvent
        let (stream, continuation) = AsyncStream<Input>.makeStream()
        input = continuation
        ear = LocalEar(vad: vad, recognizer: recognizer, decider: decider, lang: lang, partials: partials, log: log) { continuation.yield(.ear($0)) }
        Task { await self.consume(stream) }
    }

    private func consume(_ stream: AsyncStream<Input>) async {
        for await item in stream {
            switch item {
            case let .ear(e): earEvent(e)
            case let .sounding(t, piece):
                guard t == turn else { continue }
                heard.append(piece)
                ear.said(piece)
                onEvent(.piece(piece))
                setState(.speaking)
            }
        }
    }

    private func setState(_ new: ChatState) {
        if new == state { return }
        state = new
        let mode: EarMode = new == .listening ? .listening : new == .off ? .off : !barge ? .off : new == .thinking ? .thinking : .speaking
        ear.setMode(mode)
        onEvent(.state(new))
    }

    /// Start listening (the microphone feeds hear()).
    public func start() {
        started = true
        if state == .off { setState(.listening) }
        let h = history, l = lang
        Task { await dialogue.prepare(history: h, lang: l) }
    }

    /// Stop everything; the ear goes deaf.
    public func stop() { started = false; cancel(); setState(.off) }

    /// 16 kHz mono from the microphone (any length). Safe to call from the audio thread's handler.
    public nonisolated func hear(_ audio: [Float]) { ear.push(audio) }

    /// The person typed instead of speaking: a turn like a spoken one.
    public func send(_ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { respond(t, lang) }
    }

    /// Stop the assistant by hand (a button): back to listening.
    public func interrupt() { cancel(); setState(started ? .listening : .off) }

    private func cancel() {
        turn += 1
        task?.cancel()
        task = nil
        out.stop()
        out.duck(false)
        if open { close(interrupted: true) }
    }

    /// What the person heard is what the assistant said: an interrupted answer is kept as far as it sounded.
    private func close(interrupted: Bool) {
        open = false
        let kept = interrupted ? (heard.isEmpty ? "" : heard.joined(separator: " ") + " …") : content
        if !kept.isEmpty { history.append(ChatMessage(role: .assistant, content: kept)) }
        onEvent(.answer(content: content, heard: heard.joined(separator: " "), interrupted: interrupted))
        let h = history, l = lang
        Task { await dialogue.prepare(history: h, lang: l) }
    }

    private func earEvent(_ e: EarEvent) {
        guard started else { return }
        switch e {
        case .speech: onEvent(.speech)
        case let .partial(text): onEvent(.partial(text))
        case let .end(text, lang): respond(text, lang)
        case .duck: out.duck(true); onEvent(.duck(true))
        case .resume: out.duck(false); onEvent(.duck(false))
        case .barge:   // the ear listens on already (and keeps the utterance): only the state follows
            cancel()
            onEvent(.duck(false))
            state = .listening
            onEvent(.state(.listening))
        case .pause, .reset: break
        }
    }

    /// One turn: the answer streams in, its pieces are voiced and played as soon as each is ready.
    private func respond(_ text: String, _ heardLang: String) {
        cancel()
        let t = turn
        if !heardLang.isEmpty { lang = heardLang }
        history.append(ChatMessage(role: .user, content: text))
        onEvent(.user(text: text, lang: lang))
        setState(.thinking)
        content = ""; heard = []; failed = nil; open = true
        let h = history, l = lang
        task = Task { await self.run(t, h, l) }
    }

    private func run(_ t: Int, _ h: [ChatMessage], _ l: String) async {
        let (pieces, put) = AsyncStream<String>.makeStream()
        async let thinking: Void = think(t, h, l, put)
        async let voicing: Void = speak(t, pieces)
        _ = await (thinking, voicing)
        if t == turn { await out.idle() }
        guard t == turn else { return }   // interrupted: cancel() closed the turn
        task = nil
        close(interrupted: false)
        if let failed { onEvent(.error(failed)) }
        setState(started ? .listening : .off)
    }

    /// the dialogue: deltas -> pieces
    private func think(_ t: Int, _ h: [ChatMessage], _ l: String, _ put: AsyncStream<String>.Continuation) async {
        defer { put.finish() }
        var splitter = Splitter()
        do {
            for try await delta in dialogue.reply(history: h, lang: l) {
                guard t == turn else { return }
                content += delta
                onEvent(.delta(text: delta, content: content))
                for p in splitter.feed(delta) { put.yield(p) }
            }
            guard t == turn else { return }
            for p in splitter.flush() { put.yield(p) }
        } catch {
            if t == turn && !(error is CancellationError) { failed = "\(error)" }
        }
    }

    /// the voice: one piece after the other, each as soon as it is complete
    private func speak(_ t: Int, _ pieces: AsyncStream<String>) async {
        for await piece in pieces {
            guard t == turn else { return }
            var first = true
            do {
                for try await audio in voice.speak(piece) {
                    guard t == turn else { return }
                    let isFirst = first
                    first = false
                    let input = self.input
                    var started: (@Sendable () -> Void)?
                    if isFirst { started = { input.yield(.sounding(turn: t, piece: piece)) } }
                    out.play(audio, sampleRate: voice.sampleRate, onStart: started)
                }
            } catch {
                if t == turn && !(error is CancellationError) { failed = "\(error)" }
            }
        }
    }
}

/// apptor's voice as the chat's voice: each piece of the answer is one call of ApptorTTS.speak.
public struct ApptorVoice: ChatVoice {
    public let tts: ApptorTTS
    public var settings: VoiceSettings
    public var sampleRate: Double { tts.sampleRate }

    public init(tts: ApptorTTS, settings: VoiceSettings = VoiceSettings()) { self.tts = tts; self.settings = settings }

    public func speak(_ text: String) -> AsyncThrowingStream<[Float], Error> {
        let chunks = tts.speak(text, settings: settings)
        let rate = tts.sampleRate
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    var first = true
                    for try await chunk in chunks {
                        // the pause between sentences belongs to the audio; none before the first sound of a piece
                        let pause = first ? 0 : Int(chunk.pauseBefore * rate)
                        first = false
                        continuation.yield(pause > 0 ? [Float](repeating: 0, count: pause) + chunk.samples : chunk.samples)
                    }
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
