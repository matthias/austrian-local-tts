import AVFoundation
import XCTest
@testable import ApptorTTS

final class SpeechTests: XCTestCase {
    nonisolated(unsafe) static var shared: ApptorTTS?
    func voice() throws -> ApptorTTS {
        if let t = SpeechTests.shared { return t }
        let dir = try voiceDirectory()
        let t = try ApptorTTS(resources: VoiceResources(directory: dir, dictionaries: dir))
        SpeechTests.shared = t
        return t
    }

    func testSpeaksEverySentence() async throws {
        let tts = try voice()
        let text = "Grüß Gott. Das ist ein Test.\nNeuer Absatz."
        var chunks: [SpeechChunk] = []
        for try await c in tts.speak(text, settings: VoiceSettings(speaker: .male)) { chunks.append(c) }
        XCTAssertEqual(chunks.map(\.sentence.index), [0, 1, 2])
        XCTAssertEqual(chunks.map(\.pauseBefore), [0, 0.12, 0.35])
        for c in chunks {
            XCTAssertGreaterThan(c.duration, 0.3)
            XCTAssertLessThanOrEqual(c.samples.map(abs).max()!, 0.95 + 1e-6)
        }
    }

    /// Cancelling the consuming task ends the stream without making the rest.
    func testCancellationStopsSynthesis() async throws {
        let tts = try voice()
        let text = Array(repeating: "Das ist ein ziemlich langer Satz über das Wiener Kaffeehaus und seine Gäste.", count: 30)
            .joined(separator: " ")
        let task = Task { () -> Int in
            var n = 0
            for try await _ in tts.speak(text) { n += 1 }
            return n
        }
        try await Task.sleep(nanoseconds: 300_000_000)
        let t0 = Date()
        task.cancel()
        let n = try await task.value
        XCTAssertLessThan(n, 30)
        XCTAssertLessThan(Date().timeIntervalSince(t0), 0.5)
    }

    /// The player reads every sentence in order and reports each; a jump reads on from there. The engine renders
    /// offline (manual rendering), as fast as the test pulls audio.
    @MainActor
    func testPlayerHighlightsAndJumps() async throws {
        let tts = try voice()
        let engine = AVAudioEngine()
        let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
        try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 4800)
        let player = SpeechPlayer(tts: tts, settings: VoiceSettings(speaker: .female), engine: engine)
        var heard: [Int] = []
        player.onSentence = { heard.append($0.index) }
        let text = "Erster Satz. Zweiter Satz. Dritter Satz. Vierter Satz."
        let buffer = AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 4800)!

        func render(until done: () -> Bool) async throws {
            for _ in 0..<2000 where !done() {
                _ = try engine.renderOffline(4800, to: buffer)
                try await Task.sleep(nanoseconds: 2_000_000)
            }
        }
        player.play(text)
        try await render { player.state == .finished }
        XCTAssertEqual(player.state, .finished)
        XCTAssertEqual(heard, [0, 1, 2, 3])

        heard = []
        player.play(text)
        try await render { player.currentSentence == 1 }
        player.jump(to: 3)
        try await render { player.state == .finished }
        XCTAssertEqual(heard.last, 3)
        XCTAssertFalse(heard.contains(2))
    }
}
