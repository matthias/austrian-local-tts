// The microphone for the voice chat: getUserMedia with the browser's echo cancellation (it removes the assistant's own
// voice coming back from the speakers), an AudioWorklet that averages it down to 16 kHz, frames of 512 samples (32 ms)
// as Float32Array to onframe. As flash-voice's page does it.

const WORKLET = `class Down extends AudioWorkletProcessor {
  constructor() { super(); this.r = sampleRate / 16000; this.next = this.r; this.i = 0; this.sum = 0; this.cnt = 0; this.out = new Float32Array(512); this.n = 0; }
  process(inputs) {
    const x = inputs[0] && inputs[0][0]; if (!x) return true;
    for (let k = 0; k < x.length; k++) {
      this.sum += x[k]; this.cnt++; this.i++;
      if (this.i >= this.next) {
        this.out[this.n++] = this.sum / this.cnt; this.sum = 0; this.cnt = 0; this.next += this.r;
        if (this.n === 512) { this.port.postMessage(this.out.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("down16k", Down);`;

export class Microphone {
  onframe: (frame: Float32Array) => void = () => {};
  /** the microphone stopped (unplugged, permission taken back) */
  onended: () => void = () => {};
  ctx: AudioContext | null = null;
  stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private analyser: AnalyserNode | null = null;

  /** Call from a click handler (the permission prompt and the AudioContext want a user gesture). */
  async start(): Promise<void> {
    this.ctx = new AudioContext();
    const resumed = this.ctx.resume();
    this.stream = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true, autoGainControl: true}});
    await resumed;
    this.stream.getAudioTracks().forEach((t) => { t.onended = () => this.onended(); });
    await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], {type: "text/javascript"})));
    const source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, "down16k");
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => this.onframe(e.data);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    const sink = this.ctx.createGain();   // a silent path to the output keeps the worklet running
    sink.gain.value = 0;
    source.connect(this.node); source.connect(this.analyser);
    this.node.connect(sink); sink.connect(this.ctx.destination);
  }

  /** RMS of the last ~20 ms (for a level meter) */
  level(): number {
    if (!this.analyser) return 0;
    const b = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(b);
    let s = 0;
    for (const v of b) s += v * v;
    return Math.sqrt(s / b.length);
  }

  stop(): void {
    try { this.node?.disconnect(); } catch {}
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.node = null; this.analyser = null; this.stream = null; this.ctx = null;
  }
}
