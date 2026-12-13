// Less metallic: the speech model's vocoder makes overtones between about 2 and 7 kHz that repeat more exactly from one
// pitch period to the next than a real voice's (band signal against itself one period later, voiced frames, median:
// M2 0.42 at 2–3.5 kHz and 0.42 at 3.5–5 kHz; real speakers 0.35–0.45 and 0.27–0.37), and apptor's Vocos keeps that.
// softenOvertones replaces a share of that band by noise with the same spectral envelope, frame by frame, as a real
// voice's breath does: after it, M2 has about 0.27 in both bands. The band also gets about 4 dB quieter (the noise of
// overlapping frames partly cancels); below lo and above hi nothing changes.
//
// Short-time spectrum: 512-point periodic Hann windows every 128 samples, the same window at synthesis. Per frame and
// bin: X' = X·√(1 − w²) + E·e^(iφ)·w, with E the RMS of |X| over 9 bins (about 420 Hz, so the overtones are averaged
// away), φ random, and w = share inside lo..hi, with 400 Hz ramps at both ends.

const N = 512, HOP = 128, BINS = N / 2 + 1, SMOOTH = 4, RAMP = 400;
const WINDOW = Float64Array.from({length: N}, (_, n) => 0.5 - 0.5 * Math.cos(2 * Math.PI * n / N));
const COS = Float64Array.from({length: N / 2}, (_, k) => Math.cos(2 * Math.PI * k / N));
const SIN = Float64Array.from({length: N / 2}, (_, k) => Math.sin(2 * Math.PI * k / N));
const REVERSED = Uint16Array.from({length: N}, (_, i) => { let r = 0; for (let b = 1, x = i; b < N; b <<= 1, x >>= 1) r = r << 1 | x & 1; return r; });

/** In-place radix-2 FFT of N points; inverse: the conjugate transform, not yet divided by N. */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  for (let i = 0; i < N; i++) { const j = REVERSED[i]; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1, step = N / len;
    for (let i = 0; i < N; i += len) for (let k = 0; k < half; k++) {
      const c = COS[k * step], s = inverse ? SIN[k * step] : -SIN[k * step], a = i + k, b = a + half;
      const xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
}

/** audio with the overtones between lo and hi Hz made less regular: share (0..1) of their amplitude becomes noise of
 *  the same spectral envelope. Same length; random, so two calls differ sample by sample. */
export function softenOvertones(audio: Float32Array, sampleRate: number, lo = 1800, hi = 7000, share = 0.9, random: () => number = Math.random): Float32Array {
  const w = Float64Array.from({length: BINS}, (_, k) => { const f = k * sampleRate / N; return share * Math.max(0, Math.min(1, (f - lo) / RAMP, (hi - f) / RAMP)); });
  let first = 0, last = BINS - 1;
  while (first < BINS && !w[first]) first++;
  while (last >= first && !w[last]) last--;
  if (first > last || !audio.length) return audio;
  // N/2 of silence before and after, so the first and the last samples lie under whole windows too
  const frames = Math.ceil(audio.length / HOP) + N / HOP, padded = new Float64Array((frames - 1) * HOP + N);
  padded.set(audio, N / 2);
  const out = new Float64Array(padded.length), re = new Float64Array(N), im = new Float64Array(N), power = new Float64Array(BINS);
  for (let t = 0; t < frames; t++) {
    const start = t * HOP;
    for (let n = 0; n < N; n++) { re[n] = padded[start + n] * WINDOW[n]; im[n] = 0; }
    fft(re, im, false);
    for (let k = Math.max(0, first - SMOOTH); k <= Math.min(BINS - 1, last + SMOOTH); k++) power[k] = re[k] ** 2 + im[k] ** 2;
    for (let k = first; k <= last; k++) {
      let sum = 0, count = 0;
      for (let j = Math.max(0, k - SMOOTH); j <= Math.min(BINS - 1, k + SMOOTH); j++) { sum += power[j]; count++; }
      const keep = Math.sqrt(1 - w[k] ** 2), noise = Math.sqrt(sum / count) * w[k], phase = 2 * Math.PI * random();
      re[k] = re[k] * keep + noise * Math.cos(phase); im[k] = im[k] * keep + noise * Math.sin(phase);
      if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }   // real signal: the upper half mirrors the lower
    }
    fft(re, im, true);
    for (let n = 0; n < N; n++) out[start + n] += re[n] / N * WINDOW[n];
  }
  const gain = HOP / WINDOW.reduce((s, v) => s + v * v, 0);                // overlapping squared windows add up to 1 / gain
  return Float32Array.from({length: audio.length}, (_, i) => out[i + N / 2] * gain);
}
