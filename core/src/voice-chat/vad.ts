// Voice activity: is there a human voice in this frame? Frames are 512 samples at 16 kHz (32 ms), as Silero VAD v5 wants
// them. Two kinds: Silero (a 2.3 MB ONNX model, MIT; core/fetch.sh puts it in models/silero_vad.onnx) and a level over
// the noise floor (no model; for tests, or where ONNX Runtime is not there).
import type { Ort, Session } from "../apptor-tts.d.ts";

export const SAMPLE_RATE = 16000;
export const FRAME = 512;
export const FRAME_MS = FRAME * 1000 / SAMPLE_RATE;

export interface Vad {
  /** probability (0..1) of a voice in one frame of FRAME samples */
  probability(frame: Float32Array): number | Promise<number>;
  /** forget the frames before (a new session) */
  reset(): void;
}

/** Silero VAD v5 (https://github.com/snakers4/silero-vad, MIT). It wants the last 64 samples of the frame before as
 *  context and carries a state from frame to frame. */
export class SileroVad implements Vad {
  ort: Ort;
  session: Session;
  state!: Float32Array;
  context!: Float32Array;

  constructor(ort: Ort, session: Session) {
    this.ort = ort; this.session = session; this.reset();
  }

  /** bytes: models/silero_vad.onnx. One thread is plenty (well under 1 ms per frame). */
  static async load(ort: Ort, bytes: Uint8Array | ArrayBuffer): Promise<SileroVad> {
    const session = await ort.InferenceSession.create(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
      {executionProviders: ["wasm"], logSeverityLevel: 3});
    return new SileroVad(ort, session);
  }

  reset(): void { this.state = new Float32Array(2 * 128); this.context = new Float32Array(64); }

  async probability(frame: Float32Array): Promise<number> {
    const T = this.ort.Tensor;
    const x = new Float32Array(64 + FRAME);
    x.set(this.context); x.set(frame.subarray(0, FRAME), 64);
    this.context = x.slice(-64);
    const out = await this.session.run({
      input: new T("float32", x, [1, x.length]),
      state: new T("float32", this.state, [2, 1, 128]),
      sr: new T("int64", BigInt64Array.of(BigInt(SAMPLE_RATE)), []),
    });
    const [prob, state] = this.session.outputNames;
    this.state = (out[state].data as Float32Array).slice();
    return (out[prob].data as Float32Array)[0];
  }
}

/** A voice = the level this many dB over the noise floor; the floor follows the quiet frames. Not as good as Silero at
 *  telling speech from noise (music, a fan), but needs nothing. */
export class EnergyVad implements Vad {
  floor = -60;
  margin: number;

  constructor(margin = 12) { this.margin = margin; }

  reset(): void { this.floor = -60; }

  probability(frame: Float32Array): number {
    let sum = 0;
    for (const v of frame) sum += v * v;
    const db = 10 * Math.log10(sum / frame.length + 1e-10);
    // the floor drops at once and rises slowly (only quiet frames pull it up)
    this.floor = db < this.floor ? db : this.floor + (db - this.floor) * (db < this.floor + this.margin ? 0.05 : 0.001);
    this.floor = Math.max(this.floor, -80);
    return Math.min(1, Math.max(0, (db - this.floor - this.margin / 2) / this.margin));
  }
}
