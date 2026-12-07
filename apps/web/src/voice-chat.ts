// <voice-chat>: a spoken conversation in the page, with interruptions (core/src/voice-chat, see core/voice-chat.md).
// The turn-taking (voice activity, end of turn, barge-in) and the voice (apptor-tiny-tts-at in tts-worker.ts) run in the
// browser; what the host brings: a dialogue backend (an LLM) and speech recognition, by attribute (any OpenAI-compatible
// server) or by property (anything that implements Dialogue / Recognizer).
//
//   <script type="module" src="/tts/voice-chat.js"></script>
//   <voice-chat llm="http://localhost:11434/v1" model="..." asr="http://localhost:8090/v1"></voice-chat>
//
// Attributes: llm, model (an OpenAI-compatible /chat/completions stream), asr, asr-model (an OpenAI-compatible
// /audio/transcriptions), llm-extra (JSON merged into every LLM request, e.g. {"reasoning_effort": "none"} so a
// thinking model answers at once), system (the system prompt), voice (male | female), accent (0..1), speed (tempo, 1 normal),
// barge (off: no interrupting by voice), vad (silero, the default, models/silero_vad.onnx | energy: a level detector on
// the main thread), decider (flash-turn, the default: models/flash-turn/, 73 MB, ends a finished turn at the first pause;
// off: pauses and word rules only); the ear (Silero, flash-turn and the turn-taking) runs in ear-worker.js, base (folder with models/, vendor/, data/; default the
// folder of this file), ep (webgpu | wasm | auto).
// Properties: dialogue, recognizer, decider, vad (set before start(); a page's own vad or decider keeps the ear on the
// main thread), earInfo (where the ear runs, after start()); chat (the VoiceChat), speaker (the WorkerSpeaker).
// Methods: start({mic}) (from a click), stop(), send(text), interrupt(), hear(frame16k) (other audio than the mic).
// Events: voice-chat-state, -user, -partial, -delta, -piece, -answer, -duck, -error (detail: as VoiceChatEvents).
import { EnergyVad, LocalEar, VoiceChat, httpRecognizer, openAIDialogue,
  type ChatState, type Decider, type Dialogue, type Ear, type Recognizer, type Vad, type VoiceChatEvents } from "../../../core/src/voice-chat/index.ts";
import { Microphone } from "./mic.ts";
import { PlayerOut, WorkerSpeaker } from "./tts-speaker.ts";
import { EarWorker, WorkerDecider, WorkerEar, WorkerVad } from "./ear-worker-client.ts";

export * from "../../../core/src/voice-chat/index.ts";
export { EarWorker, Microphone, PlayerOut, WorkerDecider, WorkerEar, WorkerSpeaker, WorkerVad };

const HERE = new URL("./", import.meta.url);
const OFF = /^(off|false|0|no)$/i;

const CSS = `
:host { --fg: #1d1d1f; --muted: #6e6e73; --line: rgba(0,0,0,.14); --bg: #fff; --soft: #f2f2f5; --accent: #0a62c9; --on: #fff;
  display: block; font: 15px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); }
@media (prefers-color-scheme: dark) {
  :host { --fg: #f5f5f7; --muted: #a1a1a6; --line: rgba(255,255,255,.18); --bg: #1c1c1e; --soft: #2c2c2e; --accent: #4ea1ff; --on: #0b0b0c; } }
[hidden] { display: none !important; }
.card { border: 1px solid var(--line); border-radius: 16px; background: var(--bg); padding: 14px; display: grid; gap: 12px; }
.top { display: flex; align-items: center; gap: 12px; }
.orb { width: 56px; height: 56px; border-radius: 50%; border: 0; background: var(--accent); color: var(--on); cursor: pointer;
  display: grid; place-items: center; flex: none; transition: transform .08s, box-shadow .2s; }
.orb svg { width: 26px; height: 26px; }
.orb:focus-visible, button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.s-listening .orb { box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent) 25%, transparent); }
.s-thinking .orb { animation: pulse 1s ease-in-out infinite; }
.s-speaking .orb { box-shadow: 0 0 0 8px color-mix(in srgb, var(--accent) 30%, transparent); }
@keyframes pulse { 50% { opacity: .55; } }
@media (prefers-reduced-motion: reduce) { .s-thinking .orb { animation: none; } .orb { transition: none; } }
.status { flex: 1; min-width: 0; }
.title { font-weight: 600; }
.hint { color: var(--muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hint.error { color: #c62828; white-space: normal; }
button.stop, form button { border: 1px solid var(--line); background: var(--soft); color: var(--fg); border-radius: 999px;
  padding: 6px 14px; font: inherit; cursor: pointer; }
.log { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; max-height: 340px; overflow: auto; }
.log li { padding: 8px 12px; border-radius: 12px; max-width: 85%; }
.log .user { background: var(--accent); color: var(--on); justify-self: end; }
.log .assistant { background: var(--soft); justify-self: start; }
.log .cut { opacity: .75; }
.log .cut::after { content: " ✂"; }
.log .said { font-weight: 500; }
.log .unsaid { color: var(--muted); }
form { display: flex; gap: 8px; }
form input { flex: 1; min-width: 0; border: 1px solid var(--line); border-radius: 999px; padding: 7px 14px; font: inherit;
  background: var(--bg); color: var(--fg); }
`;
const MIC = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
  <rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>`;
const STOP = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>`;
const T = {
  off: ["Gespräch", "Tippe auf das Mikrofon, um zu sprechen"],
  loading: ["Stimme wird geladen …", ""],
  listening: ["Ich höre zu", "Sprich jetzt"],
  hearing: ["Ich höre …", ""],
  thinking: ["Einen Moment …", ""],
  speaking: ["Ich spreche", "Unterbrich mich einfach"],
  start: "Gespräch beginnen", end: "Gespräch beenden", stop: "Stopp", type: "Oder hier tippen …", send: "Senden",
  noDialogue: "Kein Dialog-Backend: Attribut llm und model, oder die Eigenschaft dialogue",
  noAsr: "Keine Spracherkennung (Attribut asr oder Eigenschaft recognizer): nur Tippen",
};

export class VoiceChatElement extends HTMLElement {
  dialogue: Dialogue | null = null;
  recognizer: Recognizer | null = null;
  decider: Decider | null = null;
  chat: VoiceChat | null = null;
  speaker: WorkerSpeaker | null = null;
  out = new PlayerOut();
  mic: Microphone | null = null;
  vad: Vad | null = null;
  earWorker: EarWorker | null = null;
  /** where the ear runs and with which models (after start): vad "Silero" | "level" | "page", decider "flash-turn" | "page" | null */
  earInfo: {where: "worker" | "main"; vad: string; decider: string | null} | null = null;
  private root: ShadowRoot;
  private $: Record<string, HTMLElement> = {};
  private ready: Promise<VoiceChat> | null = null;
  private live: {li: HTMLLIElement; said: string[]} | null = null;
  private meter = 0;

  constructor() {
    super();
    this.root = this.attachShadow({mode: "open"});
    this.root.innerHTML = `<style>${CSS}</style><div class="card s-off" part="card">
      <div class="top"><button class="orb" type="button" aria-label="${T.start}">${MIC}</button>
        <div class="status" role="status"><div class="title"></div><div class="hint"></div></div>
        <button class="stop" type="button" hidden>${T.stop}</button></div>
      <ol class="log" aria-live="polite"></ol>
      <form><input type="text" placeholder="${T.type}" aria-label="${T.type}"><button type="submit">${T.send}</button></form></div>`;
    for (const k of ["card", "orb", "title", "hint", "stop", "log"]) this.$[k] = this.root.querySelector("." + k)!;
    this.$.input = this.root.querySelector("input")!;
    this.$.orb.onclick = () => (this.chat?.started ? this.stop() : this.start().catch(() => {}));
    this.$.stop.onclick = () => this.interrupt();
    this.root.querySelector("form")!.onsubmit = (e) => {
      e.preventDefault();
      const input = this.$.input as HTMLInputElement, text = input.value.trim();
      if (text) { input.value = ""; this.send(text).catch(() => {}); }
    };
    this.show("off");
  }

  get base(): URL { return new URL(this.getAttribute("base") || HERE.href, document.baseURI); }

  private show(state: ChatState | "loading" | "hearing", hint?: string, error = false) {
    const [title, h] = T[state];
    this.$.card.className = `card s-${state === "hearing" ? "listening" : state}`;
    this.$.title.textContent = title;
    this.$.hint.textContent = hint ?? h;
    this.$.hint.classList.toggle("error", error);
    this.$.stop.hidden = !(state === "thinking" || state === "speaking");
    this.$.orb.setAttribute("aria-label", this.chat?.started ? T.end : T.start);
    this.$.orb.innerHTML = this.chat?.started ? STOP : MIC;
  }

  private fail(message: string) { this.show(this.chat?.state ?? "off", message, true); }

  /** The ear in ear-worker.js: Silero, flash-turn and the state machine there, speech recognition answered here. A page
   *  that set its own vad or decider (objects here) gets the ear here, with the worker's models for the rest. What
   *  does not load: the level detector instead of Silero, pauses and word rules instead of flash-turn. */
  private async makeEar(recognizer: Recognizer): Promise<Ear> {
    const log = (m: string) => console.debug(m);
    const wantSilero = (this.getAttribute("vad") || "silero") !== "energy" && !this.vad;
    const wantTurn = !OFF.test(this.getAttribute("decider") || "") && !this.decider;
    const here = !!(this.vad || this.decider);
    let models = {vad: false, decider: false};
    if (wantSilero || wantTurn || !here) {
      this.earWorker ??= new EarWorker(new URL("ear-worker.js", HERE));
      try { models = await this.earWorker.load(this.base, {vad: wantSilero, decider: wantTurn}); } catch (e) {
        console.warn("voice-chat: ear worker did not start, the ear runs here:", e);
        this.earWorker.terminate(); this.earWorker = null;
      }
    }
    if (wantSilero && !models.vad) console.warn("voice-chat: Silero VAD not loaded, a level detector instead");
    const silero = wantSilero && models.vad, turn = wantTurn && models.decider;
    if (!here && this.earWorker) {
      this.earInfo = {where: "worker", vad: silero ? "Silero" : "level", decider: turn ? "flash-turn" : null};
      return this.earWorker.startEar(recognizer, {vad: silero ? "silero" : "energy", decider: turn, log});
    }
    const vad = this.vad ?? (silero ? new WorkerVad(this.earWorker!) : new EnergyVad());
    const decider = this.decider ?? (turn ? new WorkerDecider(this.earWorker!) : null);
    this.earInfo = {where: "main", vad: this.vad ? "page" : silero ? "Silero" : "level",
      decider: this.decider ? "page" : turn ? "flash-turn" : null};
    return new LocalEar({vad, recognizer, decider, log});
  }

  /** Loads the voice and the VAD and makes the VoiceChat (once). */
  private prepare(): Promise<VoiceChat> {
    return this.ready ??= (async () => {
      const llm = this.getAttribute("llm"), model = this.getAttribute("model");
      const dialogue = this.dialogue ?? (llm && model ? openAIDialogue({url: llm, model, system: this.getAttribute("system") || undefined,
        extra: JSON.parse(this.getAttribute("llm-extra") || "{}")}) : null);
      if (!dialogue) throw new Error(T.noDialogue);
      const asr = this.getAttribute("asr");
      this.recognizer ??= asr ? httpRecognizer({url: asr, model: this.getAttribute("asr-model") || undefined}) : null;
      this.show("loading");
      this.speaker ??= new WorkerSpeaker(new URL("tts-worker.js", HERE));
      this.speaker.settings = {
        voice: /^(f|female|w|weiblich|0)/i.test(this.getAttribute("voice") || "") ? 0 : 1,
        speed: Number(this.getAttribute("speed")) || 1,
        accent: this.hasAttribute("accent") ? Number(this.getAttribute("accent")) : 1,
      };
      this.speaker.onstatus = (s) => this.show("loading", s.progress != null ? `${s.text} ${Math.round(s.progress * 100)} %` : s.text);
      const recognizer: Recognizer = this.recognizer ?? {transcribe: () => Promise.reject(new Error(T.noAsr))};
      const [ear] = await Promise.all([this.makeEar(recognizer),
        this.speaker.load({base: this.base, ep: (this.getAttribute("ep") || "auto") as "auto"})]);
      const chat = new VoiceChat({ear, dialogue, speaker: this.speaker, out: this.out, barge: !OFF.test(this.getAttribute("barge") || "")});
      this.wire(chat);
      this.chat = chat;
      this.show("off");
      return chat;
    })().catch((e) => { this.ready = null; this.fail(String(e.message || e)); throw e; });
  }

  private wire(chat: VoiceChat) {
    const fire = <K extends keyof VoiceChatEvents>(type: K) =>
      chat.on(type, (detail) => this.dispatchEvent(new CustomEvent(`voice-chat-${type}`, {detail, bubbles: true, composed: true})));
    for (const type of ["state", "speech", "partial", "user", "delta", "piece", "answer", "duck", "error"] as const) fire(type);
    chat.on("state", ({state}) => this.show(state));
    chat.on("speech", () => this.show("hearing"));
    chat.on("partial", ({text}) => this.show("hearing", `„${text.length > 120 ? "…" + text.slice(-120) : text}“`));
    chat.on("user", ({text}) => { this.add("user", text); this.live = null; });
    chat.on("delta", ({content}) => {
      this.live ??= {li: this.add("assistant", ""), said: []};
      this.render(content);
    });
    chat.on("piece", ({text}) => { this.live?.said.push(text); this.render(); });
    chat.on("answer", ({interrupted}) => {
      if (this.live && interrupted && !this.live.said.length) this.live.li.remove();   // cut before a word sounded
      else if (this.live) { this.live.li.classList.toggle("cut", interrupted); this.render(undefined, interrupted); }
      if (interrupted) this.live = null;
    });
    chat.on("error", ({message}) => this.fail(message));
  }

  private content = "";
  /** The answer: what was spoken in bold, the rest (not spoken yet, or cut off) grey. */
  private render(content = this.content, cut = false) {
    this.content = content;
    if (!this.live) return;
    const said = this.live.said.join(" "), li = this.live.li;
    li.replaceChildren();
    const a = document.createElement("span"), b = document.createElement("span");
    a.className = "said"; b.className = "unsaid";
    a.textContent = said;
    b.textContent = cut ? "" : (said ? " " : "") + this.rest(content, said);
    li.append(a, b);
    this.$.log.scrollTop = this.$.log.scrollHeight;
  }

  /** content without its spoken start (the splitter cleaned the spoken pieces: compare letters only) */
  private rest(content: string, said: string): string {
    const letters = said.replace(/[^\p{L}\p{N}]/gu, "").length;
    let n = 0, i = 0;
    for (; i < content.length && n < letters; i++) if (/[\p{L}\p{N}]/u.test(content[i])) n++;
    while (i < content.length && /[^\p{L}\p{N}\s]/u.test(content[i])) i++;
    return content.slice(i).trim();
  }

  private add(role: "user" | "assistant", text: string): HTMLLIElement {
    const li = document.createElement("li");
    li.className = role;
    li.textContent = text;
    this.$.log.append(li);
    this.$.log.scrollTop = this.$.log.scrollHeight;
    return li;
  }

  /** Start the conversation; mic: false when the host feeds hear() itself. Call from a click. */
  async start({mic = true}: {mic?: boolean} = {}): Promise<void> {
    await this.out.unlock();
    const chat = await this.prepare();
    if (mic) {
      if (!this.recognizer) { this.fail(T.noAsr); return; }
      try {
        this.mic = new Microphone();
        this.mic.onframe = (f) => chat.hear(f);
        this.mic.onended = () => this.stop();
        await this.mic.start();
      } catch (e) { this.mic?.stop(); this.mic = null; this.fail(`Mikrofon: ${(e as Error).message || e}`); throw e; }
      const tick = () => {   // the orb follows the voice while listening
        if (!this.mic) return;
        (this.$.orb as HTMLElement).style.transform = chat.state === "listening" ? `scale(${1 + Math.min(this.mic.level() * 4, 0.2)})` : "";
        this.meter = requestAnimationFrame(tick);
      };
      tick();
    }
    chat.start();
    this.show(chat.state);
  }

  stop(): void {
    cancelAnimationFrame(this.meter);
    this.mic?.stop(); this.mic = null;
    this.$.orb.style.transform = "";
    this.chat?.stop();
    this.show("off");
  }

  /** A typed turn (works without a microphone). */
  async send(text: string): Promise<void> {
    await this.out.unlock();
    (await this.prepare()).send(text);
  }

  interrupt(): void { this.chat?.interrupt(); }

  /** 16 kHz mono audio from elsewhere than the microphone (start({mic: false}) first). */
  hear(frame: Float32Array): void { this.chat?.hear(frame); }

  disconnectedCallback() { this.stop(); }
}

if (!customElements.get("voice-chat")) customElements.define("voice-chat", VoiceChatElement);
