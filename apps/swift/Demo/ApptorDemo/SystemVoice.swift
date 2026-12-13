import ApptorTTS
import AVFoundation
import SwiftUI

// The system's own German voice (AVSpeechSynthesizer) next to apptor's two: Anna (Premium) when it is downloaded
// (Settings: Accessibility, Read & Speak, System Voice, Manage Voices), else the best German voice there is.

/// The voices the demo offers.
enum DemoVoice: Hashable {
    case apptor(Speaker)
    case system

    static let all: [DemoVoice] = [.apptor(.male), .apptor(.female), .system]

    var label: String {
        switch self {
        case .apptor(.male): "männlich"
        case .apptor(.female): "weiblich"
        case .system: SystemVoice.best()?.name ?? "System"
        }
    }
}

enum SystemVoice {
    /// Anna (Premium), else any German premium, enhanced or default voice.
    static func best() -> AVSpeechSynthesisVoice? {
        let german = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("de") }
        return AVSpeechSynthesisVoice(identifier: "com.apple.voice.premium.de-DE.Anna")
            ?? german.first { $0.quality == .premium }
            ?? german.first { $0.quality == .enhanced }
            ?? AVSpeechSynthesisVoice(language: "de-DE")
    }

    static func utterance(_ text: String, _ settings: VoiceSettings) -> AVSpeechUtterance {
        let u = AVSpeechUtterance(string: text)
        u.voice = best()
        // tempo 0,7–1,6× and pitch in semitones as for apptor; accent, melody and the Vocos filter do not apply
        u.rate = min(AVSpeechUtteranceMaximumSpeechRate,
                     max(AVSpeechUtteranceMinimumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * settings.speed))
        u.pitchMultiplier = min(2, max(0.5, pow(2, settings.pitch / 12)))
        return u
    }
}

/// Reads a text sentence by sentence with the system voice, with the same state as apptor's SpeechPlayer.
@MainActor
final class SystemReader: NSObject, ObservableObject, @preconcurrency AVSpeechSynthesizerDelegate {
    @Published private(set) var state: SpeechPlayer.State = .idle
    @Published private(set) var currentSentence: Int?
    @Published private(set) var sentences: [Sentence] = []

    private let synth = AVSpeechSynthesizer()
    private var indexOf: [ObjectIdentifier: Int] = [:]
    private var last: ObjectIdentifier?
    private var settings = VoiceSettings()

    override init() {
        super.init()
        synth.delegate = self
    }

    func play(_ sentences: [Sentence], from start: Int = 0, settings: VoiceSettings) {
        cancel()
        self.sentences = sentences
        self.settings = settings
        for s in sentences where s.index >= start {
            let u = SystemVoice.utterance(s.text, settings)
            if s.index > start { u.preUtteranceDelay = TimeInterval(s.pauseBefore) }
            indexOf[ObjectIdentifier(u)] = s.index
            last = ObjectIdentifier(u)
            synth.speak(u)
        }
        state = last == nil ? .finished : .playing
    }

    func jump(to index: Int) { play(sentences, from: index, settings: settings) }

    /// new tempo or pitch: from the sentence that is sounding
    func update(_ settings: VoiceSettings) {
        self.settings = settings
        if state == .playing, let i = currentSentence { play(sentences, from: i, settings: settings) }
    }

    func pause() { if synth.pauseSpeaking(at: .word) { state = .paused } }
    func resume() { if synth.continueSpeaking() { state = .playing } }

    func stop() {
        cancel()
        sentences = []
        state = .idle
    }

    private func cancel() {
        indexOf = [:]
        last = nil
        currentSentence = nil
        synth.stopSpeaking(at: .immediate)
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
        if let i = indexOf[ObjectIdentifier(utterance)] { currentSentence = i }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        guard ObjectIdentifier(utterance) == last else { return }
        currentSentence = nil
        state = .finished
    }
}

/// The system voice in the voice chat: the synthesizer writes the audio, the chat plays it like apptor's.
final class SystemChatVoice: ChatVoice, @unchecked Sendable {
    let sampleRate: Double = 24_000
    private let settings: VoiceSettings

    init(settings: VoiceSettings = VoiceSettings()) { self.settings = settings }

    func speak(_ text: String) -> AsyncThrowingStream<[Float], Error> {
        let rate = sampleRate, settings = settings
        return AsyncThrowingStream { continuation in
            let box = SynthBox()          // kept by the closure until the last buffer
            nonisolated(unsafe) var samples: [Float] = []
            nonisolated(unsafe) var voiceRate = rate
            DispatchQueue.main.async {
                box.synth.write(SystemVoice.utterance(text, settings)) { buffer in
                    guard let pcm = buffer as? AVAudioPCMBuffer, pcm.frameLength > 0 else {
                        _ = box
                        // the whole piece at once, resampled in one go (per buffer it would click at the joins)
                        continuation.yield(AudioConvert.resample(samples, from: voiceRate, to: rate))
                        continuation.finish()
                        return
                    }
                    voiceRate = pcm.format.sampleRate
                    guard let float = AVAudioFormat(standardFormatWithSampleRate: voiceRate, channels: 1),
                          let out = AudioConvert.convert(pcm, to: float), let data = out.floatChannelData else { return }
                    samples += UnsafeBufferPointer(start: data[0], count: Int(out.frameLength))
                }
            }
            continuation.onTermination = { _ in DispatchQueue.main.async { box.synth.stopSpeaking(at: .immediate) } }
        }
    }
}

private final class SynthBox: @unchecked Sendable {
    let synth = AVSpeechSynthesizer()
}
