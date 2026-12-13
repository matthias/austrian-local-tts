import Foundation

struct TTSMeta: Decodable, Sendable {
    let sample_rate: Int
    let voices: [String]
    let max_tokens: Int
    let inputs: [String]
}

/// Timings of one piece, in milliseconds.
public struct PieceTiming: Sendable {
    public var phonemizeMs: Double
    public var modelMs: Double
    public var vocosMs: Double
}

/// Speech model + Vocos post-filter, the overtones softened (Overtones.swift), then the tail trim and peak limit of
/// apptor-tts.js Voice.speak.
final class Synthesizer {
    let tts: ORTSession
    let vocos: ORTSession?
    let meta: TTSMeta
    private let kernels: (ORTTensor, ORTTensor, ORTTensor)?
    private let hasAccent: Bool

    init(tts: ORTSession, vocos: ORTSession?, meta: TTSMeta) throws {
        self.tts = tts
        self.vocos = vocos
        self.meta = meta
        hasAccent = meta.inputs.contains("accent")
        kernels = vocos == nil ? nil : try Synthesizer.vocosKernels()
    }

    /// The STFT and inverse STFT as convolution kernels (apptor-tts.js vocosKernels; vocos_export.py kernels()).
    static func vocosKernels(nFft: Int = 1024) throws -> (ORTTensor, ORTTensor, ORTTensor) {
        let bins = nFft / 2 + 1
        var real = [Float](repeating: 0, count: bins * nFft), imag = real
        var synth = [Float](repeating: 0, count: 2 * bins * nFft)
        let w = (0..<nFft).map { 0.5 - 0.5 * cos(2 * Double.pi * Double($0) / Double(nFft)) }
        for k in 0..<bins {
            let c = Double(k == 0 || k == nFft / 2 ? 1 : 2) / Double(nFft)
            for n in 0..<nFft {
                let a = 2 * Double.pi * Double((k * n) % nFft) / Double(nFft), cs = cos(a), sn = sin(a)
                real[k * nFft + n] = Float(w[n] * cs)
                imag[k * nFft + n] = Float(-w[n] * sn)
                synth[k * nFft + n] = Float(c * cs * w[n])
                synth[(bins + k) * nFft + n] = Float(-c * sn * w[n])
            }
        }
        return (try ORTTensor(real, shape: [Int64(bins), 1, Int64(nFft)]),
                try ORTTensor(imag, shape: [Int64(bins), 1, Int64(nFft)]),
                try ORTTensor(synth, shape: [Int64(2 * bins), 1, Int64(nFft)]))
    }

    func synthesize(_ p: Phonemes, voice: Int, speed: Float, accent: Float, melody: Float, pitch: Float,
                    useVocos: Bool, control: RunControl?) throws -> ([Float], PieceTiming) {
        let n = Int64(p.ids.count)
        var feeds: [(String, ORTInput)] = [
            ("tokens", .int64(p.ids, [1, n])), ("stress", .int64(p.stress, [1, n])), ("voice", .int64([Int64(voice)], [1])),
            ("speed", .scalar(speed)), ("pitch_shift", .scalar(pitch * 0.058)), ("pitch_range", .scalar(melody)),  // 0.058: one semitone
        ]
        if hasAccent { feeds.append(("accent", .scalar(accent))) }
        let t0 = DispatchTime.now()
        var audio = try tts.run(feeds, outputs: ["audio"], control: control)[0].values
        let t1 = DispatchTime.now()
        if useVocos, let vocos, let k = kernels {
            let out = try vocos.run([("audio", .float(audio[...], [1, Int64(audio.count)])), ("a_real", .tensor(k.0)),
                                     ("a_imag", .tensor(k.1)), ("synth", .tensor(k.2))], outputs: ["output"], control: control)[0].values
            audio = Array(out.prefix(min(out.count, audio.count)))
        }
        audio = Overtones.soften(audio, sampleRate: meta.sample_rate)   // less metallic; its time counts as Vocos time
        let t2 = DispatchTime.now()
        audio = Synthesizer.trimTail(audio, sampleRate: meta.sample_rate)
        let peak = audio.reduce(Float(0)) { max($0, abs($1)) }
        if peak > 0.95 { let g = 0.95 / peak; audio = audio.map { $0 * g } }
        func ms(_ a: DispatchTime, _ b: DispatchTime) -> Double { Double(b.uptimeNanoseconds - a.uptimeNanoseconds) / 1e6 }
        return (audio, PieceTiming(phonemizeMs: 0, modelMs: ms(t0, t1), vocosMs: ms(t1, t2)))
    }

    /// Cut the breathy noise after the last sound: keep up to the last 10 ms frame within 30 dB of the loudest one,
    /// then fade 40 ms (apptor-tts.js trimTail).
    static func trimTail(_ audio: [Float], sampleRate sr: Int, floorDb: Double = -30, fadeMs: Double = 40) -> [Float] {
        let hop = Int((Double(sr) / 100).rounded())
        var e: [Double] = []
        var s = 0
        while s + hop <= audio.count {
            var x = 0.0
            for n in 0..<hop { x += Double(audio[s + n]) * Double(audio[s + n]) }
            e.append(x)
            s += hop
        }
        let peak = max(0, e.max() ?? 0), floor = peak * pow(10, floorDb / 10)
        var last = e.count - 1
        while last > 0 && e[last] < floor { last -= 1 }
        let fade = Int((fadeMs * Double(sr) / 1000).rounded()), end = min(audio.count, (last + 1) * hop + fade)
        if peak == 0 || end >= audio.count { return audio }
        var out = Array(audio[0..<end])
        for i in 0..<fade { out[end - fade + i] *= Float(0.5 + 0.5 * cos(Double.pi * Double(i + 1) / Double(fade))) }
        return out
    }
}
