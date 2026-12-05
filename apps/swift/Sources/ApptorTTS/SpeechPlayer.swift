import AVFoundation
import Foundation

/// Plays what ApptorTTS speaks on an AVAudioEngine: starts with the first sentence while the rest is made, keeps
/// about `aheadSeconds` of audio queued, reports the sentence that is sounding, and can pause, resume, stop and jump.
///
/// The player never touches AVAudioSession: the app sets the category, mode and options it wants (ducking, mixing,
/// background audio, ear pods) and calls pause/resume on interruptions (see README: Audio session). On a route or
/// engine configuration change the player restarts the engine and reads on from the sentence that was sounding.
@MainActor
public final class SpeechPlayer: ObservableObject {
    public enum State: Equatable, Sendable { case idle, playing, paused, finished, failed(String) }

    @Published public private(set) var state: State = .idle
    /// Index into `sentences` of the sentence that is sounding (or paused), nil when idle.
    @Published public private(set) var currentSentence: Int?
    @Published public private(set) var sentences: [Sentence] = []
    /// Time from play/jump to the first audio scheduled, seconds.
    @Published public private(set) var firstAudioDelay: Double?

    public let tts: ApptorTTS
    public let engine: AVAudioEngine
    public var settings: VoiceSettings
    /// Audio made ahead of playback.
    public var aheadSeconds: Double = 20
    /// Called when a sentence starts to sound.
    public var onSentence: ((Sentence) -> Void)?

    private let node = AVAudioPlayerNode()
    private let format: AVAudioFormat
    private var text = ""
    private var task: Task<Void, Never>?
    private var generation = 0
    private var queuedSeconds = 0.0
    private var producing = false
    private var outstanding = 0
    nonisolated(unsafe) private var observer: NSObjectProtocol?

    /// engine: the app's own engine (the player attaches one node to its main mixer), or a new one.
    public init(tts: ApptorTTS, settings: VoiceSettings = VoiceSettings(), engine: AVAudioEngine = AVAudioEngine()) {
        self.tts = tts
        self.settings = settings
        self.engine = engine
        format = AVAudioFormat(standardFormatWithSampleRate: tts.sampleRate, channels: 1)!
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine,
                                                          queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.configurationChanged() }
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    /// Reads `text` from sentence `from` on.
    public func play(_ text: String, from: Int = 0) {
        self.text = text
        sentences = tts.sentences(in: text)
        start(from: from)
    }

    /// Reads on from sentence `index` of the current text (tap on a sentence).
    public func jump(to index: Int) {
        guard !sentences.isEmpty else { return }
        start(from: max(0, min(index, sentences.count - 1)))
    }

    /// Settings changed (voice, speed, accent...): what is queued was made with the old ones, so read again from the
    /// sentence that is sounding.
    public func update(_ settings: VoiceSettings) {
        self.settings = settings
        if state == .playing, let c = currentSentence { start(from: c) }
    }

    public func pause() {
        guard state == .playing else { return }
        node.pause()
        state = .paused
    }

    public func resume() {
        guard state == .paused else { return }
        if !engine.isRunning { try? engine.start() }
        node.play()
        state = .playing
    }

    public func stop() {
        cancel()
        state = .idle
        currentSentence = nil
    }

    private func cancel() {
        generation += 1
        task?.cancel()
        task = nil
        node.stop()
        queuedSeconds = 0
        outstanding = 0
        producing = false
    }

    private func start(from: Int) {
        cancel()
        guard from < sentences.count else { state = .finished; return }
        do {
            if !engine.isRunning { try engine.start() }
        } catch {
            state = .failed("audio engine: \(error.localizedDescription)")
            return
        }
        node.play()
        state = .playing
        currentSentence = from
        firstAudioDelay = nil
        let gen = generation
        let started = Date()
        let stream = tts.speak(sentences: Array(sentences[from...]), settings: settings)
        producing = true
        task = Task { [weak self] in
            do {
                var first = true
                for try await chunk in stream {
                    guard let self, self.generation == gen else { return }
                    if first { self.firstAudioDelay = Date().timeIntervalSince(started); first = false }
                    self.schedule(chunk, gen)
                    while self.queuedSeconds > self.aheadSeconds && self.generation == gen && !Task.isCancelled {
                        try await Task.sleep(nanoseconds: 200_000_000)
                    }
                }
                guard let self, self.generation == gen else { return }
                self.producing = false
                if self.outstanding == 0 { self.finish(gen) }
            } catch {
                guard let self, self.generation == gen, !(error is CancellationError) else { return }
                self.state = .failed("\(error)")
            }
        }
    }

    private func schedule(_ chunk: SpeechChunk, _ gen: Int) {
        let pauseFrames = Int(chunk.pauseBefore * chunk.sampleRate)
        if pauseFrames > 0, let silence = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(pauseFrames)) {
            silence.frameLength = AVAudioFrameCount(pauseFrames)
            memset(silence.floatChannelData![0], 0, pauseFrames * 4)
            enqueue(silence, seconds: chunk.pauseBefore, gen) { [weak self] in
                if chunk.piece == 0 { self?.sentenceStarted(chunk.sentence, gen) }
            }
        } else if chunk.piece == 0 {
            sentenceStarted(chunk.sentence, gen)
        }
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(max(chunk.samples.count, 1))) else { return }
        buffer.frameLength = AVAudioFrameCount(chunk.samples.count)
        chunk.samples.withUnsafeBufferPointer { buffer.floatChannelData![0].update(from: $0.baseAddress!, count: chunk.samples.count) }
        enqueue(buffer, seconds: chunk.duration, gen) {}
    }

    private func enqueue(_ buffer: AVAudioPCMBuffer, seconds: Double, _ gen: Int, then: @escaping @MainActor () -> Void) {
        queuedSeconds += seconds
        outstanding += 1
        node.scheduleBuffer(buffer, completionCallbackType: engine.isInManualRenderingMode ? .dataRendered : .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.generation == gen else { return }
                self.queuedSeconds -= seconds
                self.outstanding -= 1
                then()
                if self.outstanding == 0 && !self.producing { self.finish(gen) }
            }
        }
    }

    private func sentenceStarted(_ sentence: Sentence, _ gen: Int) {
        guard generation == gen else { return }
        currentSentence = sentence.index
        onSentence?(sentence)
    }

    private func finish(_ gen: Int) {
        guard generation == gen, state == .playing else { return }
        state = .finished
        currentSentence = nil
    }

    private func configurationChanged() {
        // the engine stopped (new output route, sample rate): go on from the sentence that was sounding
        let wasPlaying = state == .playing, wasPaused = state == .paused
        guard wasPlaying || wasPaused, let c = currentSentence else { return }
        start(from: c)
        if wasPaused { pause() }
    }
}
