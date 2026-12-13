// Corrections: the voice said a word wrongly, the person says it right, and from then on the voice says it her way.
//
//   she:   "Nein, das heißt Melange."            (the spoken rule, learned.ts spokenCorrection; or she taps the word
//                                                 and says it alone)
//   voice: "So: Melange?"                        (the word with the phones heard in her audio: PhonesService)
//   she:   "Ja."  -> kept (LearnedWords)         "Nein." -> the next proposal, then "say it once more", then typing
//
// Nothing is kept that she has not confirmed by ear: what is heard in one utterance is right about half the time.
// The audio never decides alone, and never without a correction: a word that is right would be changed in one case
// of four. No DOM: the host brings the voice's front end (CorrectionVoice), the phones service and the list.
import type { Unit } from "../apptor-tts.d.ts";
import { NO, YES, afterNo, parsePhones, phonesText, spokenCorrection, stressLike, type LearnedWords } from "../learned.ts";
import { wav } from "./backends.ts";

/** The voice's front end, as the corrections need it. */
export interface CorrectionVoice {
  /** the phones a lexicon entry may use, and which of them are vowels */
  alphabet(): Promise<{phones: Set<string>; vowels: Set<string>}>;
  /** each word as the voice reads it now */
  reading(words: string[]): Promise<Unit[][]>;
  /** the phones of a text, without pauses and punctuation */
  phones(text: string): Promise<string[]>;
  /** sets a word of the lexicon at once, or takes it back (null) */
  setWord(word: string, phones: string | null): Promise<void>;
}

/** Phones out of audio (tools/phones/serve.py): the word as heard, as readings to try by ear, the likeliest first. */
export interface PhonesService {
  propose(request: {
    /** 16 kHz mono: her whole turn */
    audio: Float32Array;
    /** the phones of what she said before and after the word (known words: they locate the word in the audio) */
    before: string[]; after: string[];
    /** the word as the voice reads it now */
    start: string[];
    word: string;
  }): Promise<{proposals: string[][]; heard: string[]}>;
}

/** The service over HTTP: POST url/phones {audio: a WAV in base64, before, after, start, word} -> {proposals, heard}. */
export function httpPhones(url: string): PhonesService {
  return {
    async propose({audio, ...rest}) {
      const bytes = new Uint8Array(await wav(audio).arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const response = await fetch(url.replace(/\/$/, "") + "/phones", {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({audio: btoa(binary), ...rest})});
      if (!response.ok) throw new Error(`phones service: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
      return await response.json() as {proposals: string[][]; heard: string[]};
    },
  };
}

/** What the voice says in a correction (German; a host may bring its own). */
export const CORRECTION_TEXTS = {
  ask: (word: string) => `So: ${word}?`,
  next: (word: string) => `Oder so: ${word}?`,
  kept: (word: string) => `Gut, ${word}. Das merke ich mir.`,
  sayAlone: (word: string) => `Sag mir bitte nur das Wort ${word}.`,
  again: "Dann sag es bitte noch einmal, nur das Wort.",
  same: "Ich höre keinen Unterschied. Sag bitte nur das Wort, langsam.",
  giveUp: "Ich höre es nicht heraus. Tipp das Wort bitte an und schreib, wie man es spricht.",
  noService: "Vorsprechen geht hier nicht. Tipp das Wort bitte an und schreib, wie man es spricht.",
  failed: "Das hat gerade nicht geklappt. Versuch es bitte noch einmal.",
  dropped: "Gut, ich lasse es, wie es war.",
};

/** where a correction stands: the voice asked "So: …?" (confirm), or waits for the word alone (listen) */
export type CorrectionState =
  | {step: "confirm"; word: string; proposals: string[]; k: number; tries: number}
  | {step: "listen"; word: string; tries: number}
  | null;

export interface CorrectionsOptions {
  voice: CorrectionVoice;
  words: LearnedWords;
  /** null: no phones from audio here, corrections by typing only */
  service?: PhonesService | null;
  texts?: typeof CORRECTION_TEXTS;
  log?: (message: string) => void;
}

const MAX_TRIES = 2;           // utterances of the word before the voice asks for typing
const SHORT_WORDS = 3;         // in "So: …?": this many words or fewer are the word said again, more are a new subject
const LETTERS = /^[A-Za-zÀ-ÖØ-öø-ÿ'’ -]+$/;   // ordinary letters (no phonetic symbols): text that sounds like the word

export class Corrections {
  voice: CorrectionVoice;
  words: LearnedWords;
  service: PhonesService | null;
  texts: typeof CORRECTION_TEXTS;
  log: (message: string) => void;
  state: CorrectionState = null;
  onstate: (state: CorrectionState) => void = () => {};

  constructor({voice, words, service = null, texts = CORRECTION_TEXTS, log = () => {}}: CorrectionsOptions) {
    this.voice = voice; this.words = words; this.service = service; this.texts = texts; this.log = log;
  }

  private set(state: CorrectionState) { this.state = state; try { this.onstate(state); } catch (e) { console.error(e); } }

  /** the word as it was before this correction began: her earlier entry, or the lexicon's and the model's reading */
  private restore(word: string): Promise<void> { return this.voice.setWord(word, this.words.get(word)?.phones ?? null); }

  /** She picked a word (a tap): the next thing she says is that word. -> what the voice says. */
  async ask(word: string): Promise<string> {
    await this.drop();
    if (!this.service) return this.texts.noService;
    this.set({step: "listen", word, tries: 0});
    return this.texts.sayAlone(word);
  }

  /** Leaves a running correction; the word is read as before. */
  async drop(): Promise<void> {
    const s = this.state;
    if (!s) return;
    this.set(null);
    if (s.step === "confirm") await this.restore(s.word);
  }

  /** "Ja" or "Nein" to "So: …?" (also from buttons). -> what the voice says. */
  async answer(yes: boolean): Promise<string | null> {
    const s = this.state;
    if (s?.step !== "confirm") return null;
    if (yes) {
      this.words.set(s.word, {phones: s.proposals[s.k], from: "spoken"});
      this.set(null);
      this.log(`kept: ${s.word} = ${s.proposals[s.k]}`);
      return this.texts.kept(s.word);
    }
    if (s.k + 1 < s.proposals.length) {
      await this.voice.setWord(s.word, s.proposals[s.k + 1]);
      this.set({...s, k: s.k + 1});
      return this.texts.next(s.word);
    }
    await this.restore(s.word);
    if (s.tries >= MAX_TRIES) { this.set(null); return this.texts.giveUp; }
    this.set({step: "listen", word: s.word, tries: s.tries});
    return this.texts.again;
  }

  /** A finished turn of the person. audio: the turn's audio (16 kHz), null for a typed turn. answer: what the assistant
   *  said last. -> what the voice says in place of the dialogue's answer, or null: an ordinary turn. */
  async turn({text, audio, answer}: {text: string; audio: Float32Array | null; answer: string}): Promise<string | null> {
    const s = this.state;
    try {
      if (s?.step === "confirm") {
        if (YES.test(text)) return await this.answer(true);
        if (NO.test(text)) return await this.answer(false);
        // "Nein, Melange." or the word alone: she says it once more
        const no = afterNo(text), rest = no ? no[1] : text;
        if (audio && rest.split(/\s+/).length <= SHORT_WORDS) {
          await this.restore(s.word);
          return await this.hear(s.word, audio, no ? no[0] : "", "", s.tries);
        }
        await this.drop();   // she went on to something else
        return null;
      }
      if (s?.step === "listen") {
        if (!audio || text.split(/\s+/).length > SHORT_WORDS + 2) { await this.drop(); return null; }
        const no = afterNo(text);
        return await this.hear(s.word, audio, no ? no[0] : "", "", s.tries);
      }
      const c = audio && this.service ? spokenCorrection(text, answer) : null;
      if (!c) return null;
      this.log(`correction: "${c.said}" -> ${c.word}`);
      return await this.hear(c.word, audio!, c.before, c.after, 0);
    } catch (e) {
      this.log(`correction failed: ${(e as Error)?.message ?? e}`);
      await this.drop().catch(() => {});
      return this.texts.failed;
    }
  }

  /** Her audio of the word -> proposals -> "So: …?" */
  private async hear(word: string, audio: Float32Array, before: string, after: string, tries: number): Promise<string> {
    if (!this.service) { this.set(null); return this.texts.noService; }
    const [[start], b, a, {vowels}] = await Promise.all([this.voice.reading([word]),
      before ? this.voice.phones(before) : [], after ? this.voice.phones(after) : [], this.voice.alphabet()]);
    const now = phonesText(start);
    const {proposals, heard} = await this.service.propose({audio, before: b, after: a, start: start.map(([p]) => p), word});
    this.log(`heard: ${heard.join(" ")}; proposals: ${proposals.map((p) => p.join(" ")).join(" | ")}`);
    const fresh = [...new Set(proposals.filter((p) => p.length).map((p) => phonesText(stressLike(p, start, vowels))))].filter((p) => p !== now);
    tries++;
    if (!fresh.length) {
      if (tries >= MAX_TRIES) { this.set(null); return this.texts.giveUp; }
      this.set({step: "listen", word, tries});
      return this.texts.same;
    }
    await this.voice.setWord(word, fresh[0]);
    this.set({step: "confirm", word, proposals: fresh, k: 0, tries});
    return this.texts.ask(word);
  }

  /** A word typed: as phones ("m e l ɑːˈ ŋ ʃ"), or as letters that sound like it ("Melansch": read by the voice's own
   *  letters-to-phonemes step). Kept at once: she can hear it and change it in the list. */
  async typed(word: string, sounds: string): Promise<{phones: string} | {error: string}> {
    word = word.trim(); sounds = sounds.trim();
    if (!word || /\s/.test(word)) return {error: "Ein Wort, ohne Leerzeichen."};
    if (!sounds) return {error: "Schreib, wie man es spricht."};
    if (this.state?.word === word) await this.drop();
    const {phones: valid} = await this.voice.alphabet();
    const parsed = parsePhones(sounds, valid);
    let phones: string, letters = false;
    if ("units" in parsed && (sounds.includes(" ") || !LETTERS.test(sounds))) phones = phonesText(parsed.units);
    else if (LETTERS.test(sounds) && !sounds.split(/\s+/).every((piece) => piece.length <= 2)) {   // "m e l q" was meant as phones
      // letters: each part read as a word of its own, the main stress stays on the first part that has one
      const parts = await this.voice.reading(sounds.split(/[\s-]+/).filter(Boolean));
      let main = false;
      phones = phonesText(parts.flat().map(([p, st]): Unit => { const s = st === 1 && main ? 2 : st; main ||= st === 1; return [p, s]; }));
      letters = true;
    } else return {error: `Keine Laute der Stimme: ${("unknown" in parsed ? parsed.unknown : []).join(" ") || sounds}`};
    this.words.set(word, {phones, from: "typed", ...(letters ? {sounds} : {})});
    await this.voice.setWord(word, phones);
    return {phones};
  }

  /** Forgets a word: the voice reads it as before. */
  async remove(word: string): Promise<void> {
    if (this.state?.word === word) this.set(null);
    this.words.delete(word);
    await this.voice.setWord(word, null);
  }
}
