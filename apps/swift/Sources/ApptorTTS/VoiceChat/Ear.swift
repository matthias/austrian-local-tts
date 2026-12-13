import Foundation

// The ear: listens the whole time, also while the assistant speaks, and says when the person's turn ends and when they
// interrupt. A port of core/src/voice-chat/ear.ts (LocalEar; itself a port of flash-voice's ear.py): 16 kHz audio in,
// events out. The host says what the assistant is doing (setMode) and what it is saying (said: for the echo check).
//
// * listening: the utterance starts at the first voice (with ~0.4 s before it, so the first syllable is kept). At the
//   first pause (0.4 s) it is transcribed and the decider is asked "is the thought finished?" - yes: .end at once;
//   no: wait up to 1.8 s of silence. Without a decider: 1.1 s of silence.
// * speaking / thinking: a voice for 160 ms -> .duck (turn the assistant down). Its first part is transcribed: the
//   assistant's own words coming back (echo), nothing, or "mhm", "ja", "genau" ... -> .resume. Otherwise the decider:
//   interrupts / listens / talks to someone else; without one, two words or more interrupt. Interruption -> .barge: the
//   host stops the assistant, and the utterance goes on being heard from its first syllable.

public enum EarMode: Sendable, Equatable { case listening, thinking, speaking, off }

public enum EarEvent: Sendable, Equatable {
    case speech(again: Bool), partial(String), pause, reset, end(text: String, lang: String), duck, resume, barge
}

/// Speech to text. audio: 16 kHz mono. fast: a quick look (live transcript, the interruption check), may be rougher.
public protocol Recognizer: Sendable {
    func transcribe(_ audio: [Float], fast: Bool, lang: String) async throws -> (text: String, lang: String?)
}

public struct BargeScores: Sendable {
    public var interrupts: Float, listens: Float, other: Float
    public init(interrupts: Float, listens: Float, other: Float) { self.interrupts = interrupts; self.listens = listens; self.other = other }
}

/// The two questions of flash-voice's decider (flash-turn, an LLM, ...). nil: no answer, the rules decide.
public protocol Decider: Sendable {
    func finished(_ text: String, lang: String) async throws -> Bool?
    func barge(said: String, text: String, lang: String) async throws -> BargeScores?
}

enum EarRules {
    static let preRoll = 13                       // frames kept before the voice starts (~0.4 s)
    static let startP: Float = 0.5, keepP: Float = 0.35   // a voice starts above startP and goes on above keepP
    static let listenStartFrames = 3              // ~100 ms of voice: someone speaks
    static let bargeStartFrames = 5               // while the assistant speaks: ~160 ms (echo remains and clicks are shorter)
    static let pauseCheckMs = 400.0               // first pause: transcribe, ask the decider whether the thought is finished
    static let endSureMs = 1100.0                 // end of turn without the decider
    static let endMaxMs = 1800.0                  // the decider said "not finished": wait this long at most
    static let maxUtterS = 30.0
    static let bargeDecideMs = 700.0              // voice this long while the assistant speaks: decide (or earlier, when it stops)
    static let bargeForceMs = 2500.0              // still speaking after this long: an interruption, whatever else
    static let slowS = 0.6, slowRTF = 0.25        // recognition slower than this (and than 1/4 of the audio): no live transcript
    static let partialEveryMs = 1000.0
    static let bc = "m+h*m+|hm+|uh[- ]?huh|aha|ah|oh|ja+|jo|jaja|eh|genau|okay|ok|gut|passt|stimmt|richtig|super|alles klar|verstehe|" +
        "achso|ach so|na ja|nein|nee|danke|yes|yeah|yep|yup|right|sure|cool|nice|i see|got it|true|no|nope|thanks"
    /// one or more backchannels: "ja genau", "okay, alles klar", "jo eh"
    static let backchannel = try! NSRegularExpression(
        pattern: "^[^\\p{L}\\p{N}]*(?:\(bc))(?:[^\\p{L}\\p{N}]+(?:\(bc)))*[^\\p{L}\\p{N}]*$", options: [.caseInsensitive])
    /// well-known hallucinations of speech recognition on silence and noise
    static let junk = try! NSRegularExpression(
        pattern: "^[^\\p{L}\\p{N}]*(untertitel.*|vielen dank\\.?|thank you\\.?|thanks for watching.*|bye\\.?|tschüss\\.?|subtitles by.*|amara\\.org.*)[^\\p{L}\\p{N}]*$",
        options: [.caseInsensitive])
    static let word = try! NSRegularExpression(pattern: "[\\p{L}\\p{N}_]+")

    static func test(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(location: 0, length: (s as NSString).length)) != nil
    }

    static func words(_ t: String) -> [String] {
        let s = t.lowercased() as NSString
        return word.matches(in: s as String, range: NSRange(location: 0, length: s.length)).map { s.substring(with: $0.range) }
    }

    /// What the microphone heard is (mostly) the assistant's own voice: most of its words are in what it just said.
    static func isEcho(_ heard: String, _ said: String) -> Bool {
        let h = words(heard), s = Set(words(said))
        if h.isEmpty || s.isEmpty { return false }
        return Double(h.filter { s.contains($0) }.count) / Double(h.count) >= 0.6
    }

    static func now() -> Double { Date().timeIntervalSinceReferenceDate * 1000 }
}

public actor LocalEar {
    private enum Input: Sendable { case audio([Float]), mode(EarMode), said(String), close, sync(CheckedContinuation<Void, Never>) }
    private struct Check { var n: Int; var text: String?; var lang: String; var finished: Bool? }
    private enum Barge { case ducked, deciding }

    private let vad: any Vad
    private let recognizer: any Recognizer
    private let decider: (any Decider)?
    private let onEvent: @Sendable (EarEvent) -> Void
    private let logger: @Sendable (String) -> Void
    private let input: AsyncStream<Input>.Continuation
    public private(set) var lang: String
    public private(set) var partials: Bool
    public private(set) var mode: EarMode = .listening
    private var pre: [[Float]] = []
    private var buf: [Float] = []
    private var saidList: [String] = []   // the assistant's last sentences (echo)
    private var barged = 0.0
    private var closed = false
    // the utterance being heard (reset)
    private var gen = 0
    private var utt: [[Float]]?
    private var run = 0                   // frames of voice in a row (before it counts as speech)
    private var voiced = 0.0              // ms of voice in the utterance
    private var silence = 0.0             // ms of silence since the last voice
    private var checked: Check?           // the last pause check
    private var task = false              // a pause or interruption check is running
    private var barge: Barge?
    private var lastVoice = 0             // index of the last frame with voice in utt
    private var ptask = false             // a live transcript is running
    private var plast = 0.0
    private var paused = false            // .pause was sent (the host may show "one moment")

    /// lang: the language until one is heard. partials: live transcript while the person speaks; switched off by itself
    /// when recognition is slow. onEvent is called on the ear's own executor, in order.
    public init(vad: any Vad, recognizer: any Recognizer, decider: (any Decider)? = nil, lang: String = "de", partials: Bool = true,
                log: @escaping @Sendable (String) -> Void = { _ in }, onEvent: @escaping @Sendable (EarEvent) -> Void) {
        self.vad = vad; self.recognizer = recognizer; self.decider = decider; self.lang = lang; self.partials = partials
        self.onEvent = onEvent
        logger = { log("[ear] \($0)") }
        let (stream, continuation) = AsyncStream<Input>.makeStream()
        input = continuation
        Task { await self.consume(stream) }
    }

    // ---------------------------------------------------------------- what the host says (in order with the audio)
    /// 16 kHz mono, any length.
    public nonisolated func push(_ audio: [Float]) { input.yield(.audio(audio)) }
    public nonisolated func setMode(_ mode: EarMode) { input.yield(.mode(mode)) }
    /// A sentence the assistant starts to say.
    public nonisolated func said(_ text: String) { input.yield(.said(text)) }
    public nonisolated func close() { input.yield(.close); input.finish() }

    /// Returns when everything pushed so far has been handled (tests); a check that was started then may still run.
    public nonisolated func drained() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            if case .terminated = input.yield(.sync(c)) { c.resume() }
        }
    }

    private func consume(_ stream: AsyncStream<Input>) async {
        for await item in stream {
            switch item {
            case let .audio(a): await audio(a)
            case let .mode(m): apply(m)
            case let .said(t):
                saidList.append(String(t.prefix(500)))
                if saidList.count > 4 { saidList.removeFirst() }
            case .close: closed = true; reset()
            case let .sync(c): c.resume()
            }
        }
    }

    private func reset() {
        gen += 1
        utt = nil; run = 0; voiced = 0; silence = 0; checked = nil; task = false
        barge = nil; lastVoice = 0; ptask = false; plast = 0; paused = false
    }

    private func send(_ event: EarEvent) { onEvent(event) }
    private func log(_ message: String) { logger(message) }

    private func wentSlow(_ seconds: Double, _ audioSeconds: Double) {
        if partials && seconds > EarRules.slowS && seconds > EarRules.slowRTF * audioSeconds {
            partials = false
            log(String(format: "slow speech recognition (%.1f s for %.1f s): no live transcript", seconds, audioSeconds))
        }
    }

    private func transcribe(_ frames: [[Float]], fast: Bool) async throws -> (text: String, lang: String) {
        let t0 = EarRules.now(), audio = Array(frames.joined())
        let r = try await recognizer.transcribe(audio, fast: fast, lang: lang)
        wentSlow((EarRules.now() - t0) / 1000, Double(audio.count) / EarAudio.sampleRate)
        return (r.text.trimmingCharacters(in: .whitespacesAndNewlines), r.lang ?? lang)
    }

    private func apply(_ new: EarMode) {
        if new == mode { return }
        if (new == .speaking || new == .thinking) && utt != nil && EarRules.now() - barged < 2000 { return }   // late, right after a barge
        let old = mode
        mode = new
        if new == .listening && (old == .speaking || old == .thinking) && barge != nil { return }   // the utterance goes on
        if (old == .speaking && new == .thinking) || (old == .thinking && new == .speaking) { return }   // both the assistant's turn
        if barge != nil { log("mode \(old) -> \(new): check dropped"); send(.resume) }
        reset()
    }

    // ---------------------------------------------------------------- the microphone
    private func audio(_ audio: [Float]) async {
        if closed { return }
        buf.append(contentsOf: audio)
        var o = 0
        while o + EarAudio.frame <= buf.count {
            await frame(Array(buf[o..<o + EarAudio.frame]))
            o += EarAudio.frame
        }
        buf.removeFirst(o)
    }

    private func frame(_ f: [Float]) async {
        let p: Float
        do { p = try vad.probability(f) } catch { log("frame: \(error)"); return }
        if mode == .off || closed { return }   // interrupting switched off: deaf while the assistant has its turn
        guard utt != nil else {
            pre.append(f)
            if pre.count > EarRules.preRoll { pre.removeFirst() }
            let need = mode == .listening ? EarRules.listenStartFrames : EarRules.bargeStartFrames
            run = p >= EarRules.startP ? run + 1 : 0
            if run >= need {
                utt = pre; pre = []
                voiced = Double(run) * EarAudio.frameMs; silence = 0
                if mode == .listening { send(.speech(again: false)) } else {   // the assistant speaks or thinks: turn it down, then find out what it is
                    barge = .ducked
                    send(.duck)
                    log("voice while the assistant speaks - quieter")
                }
            }
            return
        }
        utt!.append(f)
        if p >= EarRules.keepP {
            voiced += EarAudio.frameMs; silence = 0; lastVoice = utt!.count
            if paused && mode == .listening { paused = false; send(.speech(again: true)) }
            if let c = checked, c.n < lastVoice { checked = nil }   // spoke on after the pause
        } else { silence += EarAudio.frameMs }
        if mode == .listening {
            if partials && !ptask && !task && voiced >= 600 && silence < 300 && EarRules.now() - plast >= EarRules.partialEveryMs {
                plast = EarRules.now()
                ptask = true
                let frames = Array(utt!.suffix(625)), g = gen   // the last 20 s
                Task { await self.partial(frames, g) }
            }
            await listening()
        } else { speaking() }
    }

    // ---------------------------------------------------------------- the person's turn
    private func listening() async {
        guard let u = utt else { return }
        if Double(u.count) * EarAudio.frameMs > EarRules.maxUtterS * 1000 { return await finish() }
        if voiced < 200 && silence >= 600 {   // a click, a cough: not speech
            log("too short - dropped")
            reset()
            return send(.reset)
        }
        if silence >= EarRules.pauseCheckMs && checked == nil && !task {
            task = true
            let n = u.count, g = gen, frames = u
            Task { await self.pauseCheck(frames, n, g) }
            if !paused { paused = true; send(.pause) }
        }
        if checked?.finished == true && silence >= EarRules.pauseCheckMs { return await finish() }
        let limit: Double
        if let c = checked { limit = c.finished == false ? EarRules.endMaxMs : EarRules.endSureMs }
        else { limit = decider != nil ? EarRules.endMaxMs : EarRules.endSureMs }
        if silence >= limit && !task { await finish() }
    }

    private func partial(_ frames: [[Float]], _ g: Int) async {
        if let r = try? await transcribe(frames, fast: true), g == gen, utt != nil, mode == .listening, !r.text.isEmpty {
            send(.partial(r.text))
        }
        if g == gen { ptask = false }
    }

    private func pauseCheck(_ frames: [[Float]], _ n: Int, _ g: Int) async {
        do {
            let t0 = EarRules.now()
            let (text, lang) = try await transcribe(frames, fast: false)
            let t1 = EarRules.now()
            var finished: Bool?
            if let decider, !text.isEmpty, !EarRules.test(EarRules.junk, text) { finished = (try? await decider.finished(text, lang: lang)) ?? nil }
            if g != gen { return }
            if utt != nil && lastVoice <= n {
                checked = Check(n: n, text: text, lang: lang, finished: finished)
                log(String(format: "pause: %@ (recognition %.2f s, decider %.2f s)",
                           finished == true ? "finished" : finished == false ? "not finished" : "no decider", (t1 - t0) / 1000, (EarRules.now() - t1) / 1000))
            }
        } catch {
            log("pause check: \(error)")
            if g == gen { checked = Check(n: n, text: nil, lang: lang, finished: nil) }   // the pause alone ends it
        }
        if g == gen { task = false }
        if g == gen && utt != nil && mode == .listening { await listening() }
    }

    private func finish() async {
        guard let frames = utt else { return }
        let chk = checked, last = lastVoice, g = gen
        mode = .thinking   // until the host says otherwise
        var text = "", heardLang = lang
        if let c = chk, let t = c.text, c.n >= last { text = t; heardLang = c.lang }   // nothing said since the check
        else {
            do { (text, heardLang) = try await transcribe(frames, fast: false) } catch { log("speech recognition: \(error)") }
        }
        if g != gen { return }
        reset()
        if text.isEmpty || EarRules.test(EarRules.junk, text) {
            log("nothing understandable - dropped")
            mode = .listening
            return send(.reset)
        }
        if !heardLang.isEmpty { lang = heardLang }
        log(String(format: "utterance finished (%.1f s)", Double(frames.count) * EarAudio.frameMs / 1000))
        send(.end(text: text, lang: lang))
    }

    // ---------------------------------------------------------------- while the assistant speaks: interruption?
    private func speaking() {
        if barge == .ducked {
            if voiced >= EarRules.bargeDecideMs || (silence >= 350 && voiced >= 100) {
                barge = .deciding
                task = true
                let frames = utt!, g = gen
                Task { await self.bargeCheck(frames, g) }
            } else if silence >= 600 {   // too short to be anything
                log("too short - go on")
                send(.resume)
                reset()
            }
        } else if barge == .deciding && voiced >= EarRules.bargeForceMs { doBarge("speaks long") }
    }

    private enum Verdict: String { case interrupts, listens, other }

    private func bargeCheck(_ frames: [[Float]], _ g: Int) async {
        do {
            let (text, lang) = try await transcribe(frames, fast: true)
            let said = saidList.joined(separator: " ")
            if g != gen || barge != .deciding { if g == gen { task = false }; return }
            if text.isEmpty || EarRules.test(EarRules.junk, text) || EarRules.isEcho(text, said) {
                log("echo or nothing - go on")
                send(.resume)
                return reset()
            }
            let w = EarRules.words(text), long = w.count >= 4 && voiced >= 1000
            let byRule: Verdict = long || w.count >= 2 ? .interrupts : .listens
            var verdict: Verdict
            if EarRules.test(EarRules.backchannel, text) { verdict = .listens }
            else if let decider {
                do {
                    if let p = try await decider.barge(said: said, text: text, lang: lang) {
                        verdict = p.interrupts >= p.listens && p.interrupts >= p.other ? .interrupts : p.listens >= p.other ? .listens : .other
                        if long && !(verdict == .other && p.other >= 0.8) { verdict = .interrupts }   // a longer turn: only a clear "someone else" goes on
                    } else { verdict = byRule }
                } catch { verdict = .interrupts }
            } else { verdict = byRule }
            if g != gen || barge != .deciding { if g == gen { task = false }; return }
            if verdict == .interrupts { doBarge("interruption") }
            else { log("\(verdict.rawValue) - go on"); send(.resume); reset() }
        } catch {
            log("interruption check: \(error)")
            if g == gen && barge != nil { send(.resume); reset() }
        }
        if g == gen { task = false }
    }

    /// The assistant stops; what the person says is heard on from its first syllable.
    private func doBarge(_ why: String) {
        log("interruption (\(why))")
        barge = nil; mode = .listening; checked = nil; barged = EarRules.now()
        send(.barge)
    }
}
