import AVFoundation
import Foundation

/// The chat's microphone and loudspeaker on one AVAudioEngine. With voice processing (the system's echo cancellation)
/// the microphone hears little of what the loudspeaker plays, so the person can interrupt without headphones.
///
/// The class never touches AVAudioSession: on iOS the app sets .playAndRecord with mode .voiceChat first (see
/// SpokenAudioSession.activateForChat) and asks for the microphone (AVAudioApplication.requestRecordPermission).
public final class ChatAudio: AudioOut, @unchecked Sendable {
    public let engine: AVAudioEngine
    private let node = AVAudioPlayerNode()
    private let lock = NSLock()
    private var format: AVAudioFormat?
    private var generation = 0
    private var outstanding = 0
    private var waiting: [@Sendable () -> Void] = []        // onStart of the pieces that are queued behind the sounding one
    private var idlers: [CheckedContinuation<Void, Never>] = []
    private var tapped = false
    /// the loudspeaker's level while the ear checks whether the person interrupts
    public var duckLevel: Float = 0.25

    /// engine: the app's own engine, or a new one (also one in manual rendering mode: tests, files).
    public init(engine: AVAudioEngine = AVAudioEngine()) {
        self.engine = engine
        engine.attach(node)
    }

    /// Starts the microphone: 16 kHz mono in pieces to `onAudio` (on an audio thread: hand them to VoiceChat.hear).
    /// voiceProcessing: the system's echo cancellation and noise suppression; must be decided before the engine runs.
    public func startMicrophone(voiceProcessing: Bool = true, onAudio: @escaping @Sendable ([Float]) -> Void) throws {
        let input = engine.inputNode
        if voiceProcessing && !input.isVoiceProcessingEnabled {
            engine.stop()
            try input.setVoiceProcessingEnabled(true)
            // other apps' audio stays as loud as it can while the chat is open
            input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
        }
        let micFormat = input.outputFormat(forBus: 0)
        guard micFormat.sampleRate > 0, micFormat.channelCount > 0,
              let mono = AVAudioFormat(standardFormatWithSampleRate: micFormat.sampleRate, channels: 1),
              let target = AVAudioFormat(standardFormatWithSampleRate: EarAudio.sampleRate, channels: 1),
              let converter = AVAudioConverter(from: mono, to: target) else { throw RecognizerError.audio }
        if tapped { input.removeTap(onBus: 0) }
        input.installTap(onBus: 0, bufferSize: 1024, format: micFormat) { buffer, _ in
            // the first channel only (voice processing can hand over more than one), then 16 kHz
            let n = Int(buffer.frameLength)
            guard n > 0, let data = buffer.floatChannelData, let one = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: buffer.frameLength),
                  let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(Double(n) * EarAudio.sampleRate / mono.sampleRate) + 32) else { return }
            one.frameLength = buffer.frameLength
            one.floatChannelData![0].update(from: data[0], count: n)
            var given = false
            var error: NSError?
            converter.convert(to: out, error: &error) { _, status in
                if given { status.pointee = .noDataNow; return nil }
                given = true
                status.pointee = .haveData
                return one
            }
            if error == nil, out.frameLength > 0 { onAudio(Array(UnsafeBufferPointer(start: out.floatChannelData![0], count: Int(out.frameLength)))) }
        }
        tapped = true
        if !engine.isRunning { try engine.start() }
    }

    public func stopMicrophone() {
        if tapped { engine.inputNode.removeTap(onBus: 0); tapped = false }
    }

    /// Connects the player for audio at this sample rate (the voice's) and starts the engine. play() does it by itself;
    /// an engine in manual rendering mode must be prepared before the first render.
    public func prepare(sampleRate: Double) throws { try connect(sampleRate) }

    private func connect(_ sampleRate: Double) throws {
        if format?.sampleRate != sampleRate {
            let f = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1)!
            engine.connect(node, to: engine.mainMixerNode, format: f)
            format = f
        }
        if !engine.isRunning { try engine.start() }
        if !node.isPlaying { node.play() }
    }

    // ---------------------------------------------------------------- AudioOut
    public func play(_ audio: [Float], sampleRate: Double, onStart: (@Sendable () -> Void)?) {
        guard !audio.isEmpty, (try? connect(sampleRate)) != nil, let format,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(audio.count)) else { onStart?(); return }
        buffer.frameLength = AVAudioFrameCount(audio.count)
        audio.withUnsafeBufferPointer { buffer.floatChannelData![0].update(from: $0.baseAddress!, count: audio.count) }
        let (gen, now): (Int, Bool) = lock.withLock {
            outstanding += 1
            if outstanding > 1 { waiting.append(onStart ?? {}) }
            return (generation, outstanding == 1)
        }
        if now { onStart?() }
        node.scheduleBuffer(buffer, completionCallbackType: engine.isInManualRenderingMode ? .dataRendered : .dataPlayedBack) { [weak self] _ in
            self?.played(gen)
        }
    }

    /// A piece is through: the next one starts to sound.
    private func played(_ gen: Int) {
        let (next, done): ((@Sendable () -> Void)?, [CheckedContinuation<Void, Never>]) = lock.withLock {
            guard gen == generation else { return (nil, []) }
            outstanding -= 1
            let next = waiting.isEmpty ? nil : waiting.removeFirst()
            if outstanding > 0 { return (next, []) }
            let d = idlers
            idlers = []
            return (next, d)
        }
        next?()
        for c in done { c.resume() }
    }

    public func stop() {
        let done: [CheckedContinuation<Void, Never>] = lock.withLock {
            generation += 1
            outstanding = 0
            waiting = []
            let d = idlers
            idlers = []
            return d
        }
        node.stop()
        for c in done { c.resume() }
    }

    public func duck(_ on: Bool) { node.volume = on ? duckLevel : 1 }

    public func idle() async {
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            let free = lock.withLock {
                if outstanding == 0 { return true }
                idlers.append(c)
                return false
            }
            if free { c.resume() }
        }
    }
}
