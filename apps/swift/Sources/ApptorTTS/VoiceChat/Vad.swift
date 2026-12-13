import Foundation

// Voice activity: is there a human voice in this frame? A port of core/src/voice-chat/vad.ts. Frames are 512 samples at
// 16 kHz (32 ms), as Silero VAD v5 wants them.

/// The audio the ear hears: 16 kHz mono in frames of 512 samples.
public enum EarAudio {
    public static let sampleRate = 16000.0
    public static let frame = 512
    public static let frameMs = 32.0
}

public protocol Vad: AnyObject, Sendable {
    /// Probability (0...1) of a voice in one frame of `EarAudio.frame` samples.
    func probability(_ frame: [Float]) throws -> Float
    /// Forget the frames before (a new session).
    func reset()
}

/// Silero VAD v5 (https://github.com/snakers4/silero-vad, MIT; silero_vad.onnx, 2.3 MB). It wants the last 64 samples
/// of the frame before as context and carries a state from frame to frame. Used from one ear at a time.
public final class SileroVad: Vad, @unchecked Sendable {
    private let session: ORTSession
    private var state = [Float](repeating: 0, count: 2 * 128)
    private var context = [Float](repeating: 0, count: 64)

    /// file: silero_vad.onnx (prepare-voice.sh puts it into the voice folder).
    public init(file: URL) throws {
        session = try ORTSession(path: file, threads: 1)
    }

    public func reset() {
        state = [Float](repeating: 0, count: 2 * 128)
        context = [Float](repeating: 0, count: 64)
    }

    public func probability(_ frame: [Float]) throws -> Float {
        var x = context
        x.append(contentsOf: frame.prefix(EarAudio.frame))
        if x.count < 64 + EarAudio.frame { x.append(contentsOf: [Float](repeating: 0, count: 64 + EarAudio.frame - x.count)) }
        context = Array(x.suffix(64))
        let out = try session.run([("input", .float(x[...], [1, Int64(x.count)])), ("state", .float(state[...], [2, 1, 128])),
                                   ("sr", .int64([Int64(EarAudio.sampleRate)], []))], outputs: ["output", "stateN"])
        state = out[1].values
        return out[0].values.first ?? 0
    }
}

/// A voice = the level this many dB over the noise floor; the floor follows the quiet frames. Not as good as Silero at
/// telling speech from noise (music, a fan), but needs no model.
public final class EnergyVad: Vad, @unchecked Sendable {
    private var floor = -60.0
    private let margin: Double

    public init(margin: Double = 12) { self.margin = margin }

    public func reset() { floor = -60 }

    public func probability(_ frame: [Float]) -> Float {
        var sum = 0.0
        for v in frame { sum += Double(v) * Double(v) }
        let db = 10 * log10(sum / Double(max(frame.count, 1)) + 1e-10)
        // the floor drops at once and rises slowly (only quiet frames pull it up)
        floor = db < floor ? db : floor + (db - floor) * (db < floor + margin ? 0.05 : 0.001)
        floor = max(floor, -80)
        return Float(min(1, max(0, (db - floor - margin / 2) / margin)))
    }
}
