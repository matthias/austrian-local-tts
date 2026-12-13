import Foundation

/// Less metallic (port of core/src/overtones.ts): the speech model's overtones between about 2 and 7 kHz repeat more
/// exactly from one pitch period to the next than a real voice's. Between `lo` and `hi`, `share` of their amplitude
/// becomes noise with the same spectral envelope, frame by frame; below and above nothing changes.
///
/// 512-point periodic Hann windows every 128 samples, the same window at synthesis. Per frame and bin:
/// X' = X·√(1 − w²) + E·e^(iφ)·w, with E the RMS of |X| over 9 bins, φ random, w = share inside lo..hi with 400 Hz ramps.
enum Overtones {
    private static let n = 512, hop = 128, bins = 257, smooth = 4, ramp = 400.0
    private static let window = (0..<n).map { 0.5 - 0.5 * cos(2 * Double.pi * Double($0) / Double(n)) }
    private static let cosine = (0..<n / 2).map { cos(2 * Double.pi * Double($0) / Double(n)) }
    private static let sine = (0..<n / 2).map { sin(2 * Double.pi * Double($0) / Double(n)) }
    private static let reversed: [Int] = (0..<n).map { i in
        var r = 0, x = i, b = 1
        while b < n { r = r << 1 | x & 1; x >>= 1; b <<= 1 }
        return r
    }

    /// In-place radix-2 FFT of n points; inverse: the conjugate transform, not yet divided by n.
    private static func fft(_ re: inout [Double], _ im: inout [Double], inverse: Bool) {
        for i in 0..<n { let j = reversed[i]; if i < j { re.swapAt(i, j); im.swapAt(i, j) } }
        var len = 2
        while len <= n {
            let half = len >> 1, step = n / len
            var i = 0
            while i < n {
                for k in 0..<half {
                    let c = cosine[k * step], s = inverse ? sine[k * step] : -sine[k * step], a = i + k, b = a + half
                    let xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c
                    re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi
                }
                i += len
            }
            len <<= 1
        }
    }

    /// Same length as `audio`; random, so two calls differ sample by sample.
    static func soften(_ audio: [Float], sampleRate: Int, lo: Double = 1800, hi: Double = 7000, share: Double = 0.9) -> [Float] {
        let w = (0..<bins).map { k -> Double in
            let f = Double(k) * Double(sampleRate) / Double(n)
            return share * max(0, min(1, (f - lo) / ramp, (hi - f) / ramp))
        }
        guard !audio.isEmpty, let first = w.firstIndex(where: { $0 > 0 }), let last = w.lastIndex(where: { $0 > 0 }) else { return audio }
        // n/2 of silence before and after, so the first and the last samples lie under whole windows too
        let frames = (audio.count + hop - 1) / hop + n / hop
        var padded = [Double](repeating: 0, count: (frames - 1) * hop + n)
        for (i, v) in audio.enumerated() { padded[n / 2 + i] = Double(v) }
        var out = [Double](repeating: 0, count: padded.count)
        var re = [Double](repeating: 0, count: n), im = re, power = [Double](repeating: 0, count: bins)
        var generator = SystemRandomNumberGenerator()
        for t in 0..<frames {
            let start = t * hop
            for i in 0..<n { re[i] = padded[start + i] * window[i]; im[i] = 0 }
            fft(&re, &im, inverse: false)
            for k in max(0, first - smooth)...min(bins - 1, last + smooth) { power[k] = re[k] * re[k] + im[k] * im[k] }
            for k in first...last {
                var sum = 0.0, count = 0.0
                for j in max(0, k - smooth)...min(bins - 1, k + smooth) { sum += power[j]; count += 1 }
                let keep = (1 - w[k] * w[k]).squareRoot(), noise = (sum / count).squareRoot() * w[k]
                let phase = Double.random(in: 0..<(2 * Double.pi), using: &generator)
                re[k] = re[k] * keep + noise * cos(phase); im[k] = im[k] * keep + noise * sin(phase)
                if k > 0 && k < n / 2 { re[n - k] = re[k]; im[n - k] = -im[k] }   // real signal: the upper half mirrors the lower
            }
            fft(&re, &im, inverse: true)
            for i in 0..<n { out[start + i] += re[i] / Double(n) * window[i] }
        }
        let gain = Double(hop) / window.reduce(0) { $0 + $1 * $1 }                // overlapping squared windows add up to 1 / gain
        return (0..<audio.count).map { Float(out[$0 + n / 2] * gain) }
    }
}
