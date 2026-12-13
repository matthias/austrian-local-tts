// The <voice-chat> element's part for corrections of the pronunciation (core/src/voice-chat/corrections.ts): the bar
// under the conversation for one word (hear it, say it, type how it sounds; "So: …?" with Ja and Nein), and the list
// "Meine Aussprachen" (hear, change, forget, add). The list is kept in this browser (localStorage), nowhere else.
import { Corrections, LearnedWords, httpPhones, type CorrectionState, type CorrectionVoice, type PhonesService } from "../../../core/src/voice-chat/index.ts";
import type { WorkerSpeaker } from "./tts-speaker.ts";

export const LEARNED_KEY = "voice-chat-learned-words";

export const LEARNED_CSS = `
.w { cursor: pointer; border-radius: 4px; }
.w:hover, .w.picked { background: color-mix(in srgb, var(--accent) 22%, transparent); }
.fix { border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; display: grid; gap: 8px; }
.fix-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fix-word { font-weight: 600; }
.fix-phones { color: var(--muted); font: 13px ui-monospace, monospace; }
.fix-space { flex: 1; }
.fix button, .words button { border: 1px solid var(--line); background: var(--soft); color: var(--fg); border-radius: 999px;
  padding: 4px 12px; font: inherit; font-size: 14px; cursor: pointer; }
.fix button.yes { background: var(--accent); color: var(--on); border-color: var(--accent); }
.fix button.close, .words button.icon { padding: 4px 9px; }
.fix-note, .words-note { font-size: 13px; color: var(--muted); }
.fix-note.error, .words-note.error { color: #c62828; }
.words summary { cursor: pointer; color: var(--muted); font-size: 13px; }
.words ul { list-style: none; margin: 8px 0; padding: 0; display: grid; gap: 6px; }
.words li { display: grid; grid-template-columns: minmax(70px, 1fr) minmax(0, 2fr) auto auto; gap: 6px; align-items: center; }
.words li span { overflow: hidden; text-overflow: ellipsis; }
.words input, .fix input { min-width: 0; border: 1px solid var(--line); border-radius: 8px; padding: 4px 8px; font: 13px ui-monospace, monospace;
  background: var(--bg); color: var(--fg); }
.words form, .fix form { display: flex; gap: 6px; }
.words form input, .fix form input { flex: 1; border-radius: 999px; padding: 5px 12px; }
.words p { margin: 6px 0; font-size: 13px; color: var(--muted); }
`;

export const LEARNED_HTML = `
<div class="fix" hidden>
  <div class="fix-top"><span class="fix-word"></span><span class="fix-phones"></span><span class="fix-space"></span>
    <button type="button" class="yes" hidden>Ja</button><button type="button" class="no" hidden>Nein</button>
    <button type="button" class="play">Anhören</button><button type="button" class="say">Vorsprechen</button>
    <button type="button" class="close" aria-label="Schließen">×</button></div>
  <form><input type="text" class="sounds" placeholder="klingt wie … (z. B. Melansch)" aria-label="Klingt wie"><button type="submit">Merken</button></form>
  <div class="fix-note" role="status"></div>
</div>
<details class="words">
  <summary></summary>
  <p>So spricht die Stimme diese Wörter. Die Liste bleibt in diesem Browser. Tippe im Gespräch ein Wort an, um es zu ändern.</p>
  <ul></ul>
  <form><input type="text" class="new-word" placeholder="Wort" aria-label="Wort"><input type="text" class="new-sounds" placeholder="klingt wie …" aria-label="Klingt wie">
    <button type="submit">Dazu</button></form>
  <div class="words-note" role="status"></div>
</details>`;

const T = {
  title: (n: number) => `Meine Aussprachen (${n})`,
  confirm: "Stimmt es so?",
  listen: "Ich höre zu: sag nur das Wort.",
  kept: "Gemerkt.",
  forget: "Vergessen",
  play: "Anhören",
  needMic: "Zum Vorsprechen zuerst das Gespräch beginnen.",
  noService: "Vorsprechen braucht den Laute-Dienst (Attribut phones). Tippen geht immer.",
};

/** The voice's front end over the TTS worker. */
export function workerVoice(speaker: WorkerSpeaker): CorrectionVoice {
  let alphabet: Promise<{phones: Set<string>; vowels: Set<string>}> | null = null;
  const voice: CorrectionVoice = {
    alphabet: () => alphabet ??= speaker.read({}).then((m) => ({phones: new Set(m.phones), vowels: new Set(m.vowels)})),
    reading: (words) => speaker.read({words}).then((m) => m.words),
    phones: async (text) => {
      const [{phones}, m] = await Promise.all([voice.alphabet(), speaker.read({texts: [text]})]);
      return m.texts[0].symbols.filter((s) => phones.has(s));
    },
    setWord: (word, phones) => speaker.read({set: {[word]: phones}}).then(() => {}),
  };
  return voice;
}

export function browserWords(): LearnedWords {
  return new LearnedWords({
    read: () => { try { return localStorage.getItem(LEARNED_KEY); } catch { return null; } },
    write: (json) => localStorage.setItem(LEARNED_KEY, json),
  });
}

/** What the panel needs from the element. */
export interface LearnedHost {
  /** the voice, loaded (loads it if needed) */
  speaker(): Promise<WorkerSpeaker>;
  /** the assistant says this */
  say(text: string): Promise<void>;
  /** plays a word with the voice, outside the conversation */
  play(word: string): Promise<void>;
  /** the microphone is on (a word can be said) */
  listening(): boolean;
  changed(): void;
}

export class LearnedPanel {
  words: LearnedWords;
  corrections: Corrections | null = null;
  service: PhonesService | null;
  private host: LearnedHost;
  private $: Record<string, HTMLElement> = {};
  private picked: string | null = null;
  private making: Promise<Corrections> | null = null;

  constructor(root: ParentNode, host: LearnedHost, {words = browserWords(), service = null}: {words?: LearnedWords; service?: PhonesService | string | null} = {}) {
    this.host = host; this.words = words;
    this.service = typeof service === "string" ? httpPhones(service) : service;
    const q = <E extends HTMLElement>(s: string) => root.querySelector<E>(s)!;
    this.$ = {fix: q(".fix"), word: q(".fix-word"), phones: q(".fix-phones"), yes: q(".fix .yes"), no: q(".fix .no"), play: q(".fix .play"),
      say: q(".fix .say"), close: q(".fix .close"), form: q(".fix form"), sounds: q(".fix .sounds"), note: q(".fix-note"),
      list: q(".words"), title: q(".words summary"), ul: q(".words ul"), add: q(".words form"), newWord: q(".new-word"), newSounds: q(".new-sounds"),
      listNote: q(".words-note")};
    const guard = (fn: () => Promise<unknown>, note = this.$.note) => () => { fn().catch((e) => this.note(String(e?.message ?? e), true, note)); };
    this.$.yes.onclick = guard(() => this.reply(true));
    this.$.no.onclick = guard(() => this.reply(false));
    this.$.play.onclick = guard(async () => { if (this.picked) await this.host.play(this.picked); });
    this.$.say.onclick = guard(() => this.sayIt());
    this.$.close.onclick = guard(() => this.close());
    this.$.form.onsubmit = (e) => { e.preventDefault(); guard(() => this.type(this.picked!, this.$.sounds as HTMLInputElement))(); };
    this.$.add.onsubmit = (e) => {
      e.preventDefault();
      guard(async () => {
        const w = this.$.newWord as HTMLInputElement;
        if (await this.type(w.value, this.$.newSounds as HTMLInputElement, this.$.listNote)) w.value = "";
      }, this.$.listNote)();
    };
    words.onchange = () => { this.list(); this.note("", false, this.$.listNote); this.host.changed(); };
    this.list();
  }

  /** The corrections, once the voice is loaded. */
  ready(): Promise<Corrections> {
    return this.making ??= this.host.speaker().then((speaker) => {
      const c = new Corrections({voice: workerVoice(speaker), words: this.words, service: this.service, log: (m) => console.debug(`[learn] ${m}`)});
      c.onstate = (s) => this.state(s);
      return this.corrections = c;
    }).catch((e) => { this.making = null; throw e; });
  }

  private note(text: string, error = false, el = this.$.note) { el.textContent = text; el.classList.toggle("error", error); }

  /** A word of the conversation was tapped. */
  async pick(word: string): Promise<void> {
    const c = await this.ready();
    if (c.state && c.state.word !== word) await c.drop();
    this.show(word);
    this.note(this.service ? "" : T.noService);
    await this.phonesOf(word);
  }

  private show(word: string) {
    this.picked = word;
    this.$.fix.hidden = false;
    this.$.word.textContent = `„${word}“`;
    (this.$.sounds as HTMLInputElement).value = "";
    this.$.say.hidden = !this.service;
  }

  private async phonesOf(word: string) {
    const c = await this.ready();
    const [units] = await c.voice.reading([word]);
    if (this.picked === word) this.$.phones.textContent = units.map(([p, s]) => p + ["", "ˈ", "ˌ"][s]).join(" ");
  }

  private async close() {
    await this.corrections?.drop();
    this.picked = null;
    this.$.fix.hidden = true;
  }

  private async sayIt() {
    if (!this.picked) return;
    if (!this.host.listening()) return this.note(T.needMic, true);
    const c = await this.ready();
    await this.host.say(await c.ask(this.picked));
  }

  private async reply(yes: boolean) {
    const text = await this.corrections?.answer(yes);
    if (text) await this.host.say(text);
  }

  /** word typed as it sounds (or as phones) -> kept, and played */
  private async type(word: string, input: HTMLInputElement, note = this.$.note): Promise<boolean> {
    const c = await this.ready(), r = await c.typed(word, input.value);
    if ("error" in r) { this.note(r.error, true, note); return false; }
    input.value = "";
    this.note(`${T.kept} ${r.phones}`, false, note);
    if (this.picked === word.trim()) this.$.phones.textContent = r.phones;
    await this.host.play(word.trim());
    return true;
  }

  /** where a correction stands -> the bar */
  private state(s: CorrectionState) {
    this.$.yes.hidden = this.$.no.hidden = s?.step !== "confirm";
    if (!s) { if (this.picked) void this.phonesOf(this.picked).catch(() => {}); return this.note(""); }
    if (this.picked !== s.word) this.show(s.word);
    if (s.step === "confirm") { this.$.phones.textContent = s.proposals[s.k]; this.note(`${T.confirm} (${s.k + 1} von ${s.proposals.length})`); }
    else this.note(T.listen);
  }

  private list() {
    const entries = this.words.list();
    this.$.title.textContent = T.title(entries.length);
    this.$.ul.replaceChildren(...entries.map(([word, entry]) => {
      const li = document.createElement("li"), name = document.createElement("span"), phones = document.createElement("input");
      const play = document.createElement("button"), del = document.createElement("button");
      name.textContent = word; name.title = entry.sounds ? `klingt wie ${entry.sounds}` : entry.from === "spoken" ? "vorgesprochen" : "getippt";
      phones.type = "text"; phones.value = entry.phones; phones.setAttribute("aria-label", `Laute von ${word}`);
      phones.onchange = () => {
        this.ready().then((c) => c.typed(word, phones.value)).then((r) => {
          if ("error" in r) { this.note(r.error, true, this.$.listNote); phones.value = entry.phones; } else return this.host.play(word);
        }).catch((e) => this.note(String(e?.message ?? e), true, this.$.listNote));
      };
      play.type = del.type = "button"; play.className = del.className = "icon";
      play.textContent = "▶"; play.setAttribute("aria-label", `${T.play}: ${word}`);
      del.textContent = "✕"; del.setAttribute("aria-label", `${T.forget}: ${word}`);
      play.onclick = () => { this.host.play(word).catch((e) => this.note(String(e?.message ?? e), true, this.$.listNote)); };
      del.onclick = () => {
        // before the voice is loaded there is nothing to take back: the list alone changes
        (this.making ? this.ready().then((c) => c.remove(word)) : Promise.resolve(void this.words.delete(word)))
          .catch((e) => this.note(String(e?.message ?? e), true, this.$.listNote));
      };
      li.append(name, phones, play, del);
      return li;
    }));
  }
}

/** text -> el: its words as spans to tap (class w), the rest as text. */
export function tappable(el: HTMLElement, text: string): void {
  el.replaceChildren(...text.split(/([\p{L}\p{M}][\p{L}\p{M}'’-]{2,})/u).map((part, i) => {
    if (i % 2 === 0) return document.createTextNode(part);
    const w = document.createElement("span");
    w.className = "w"; w.textContent = part;
    return w;
  }));
}
