// Words the voice learned from one person: how she says them, kept on her device and put over the lexicon
// (ApptorModel.setWord). This file: the list (LearnedWords), phones as text and back, where the stress goes, and the
// sentences that correct a word in a conversation ("Das heißt Melange."). No DOM; the conversation's part is
// voice-chat/corrections.ts.
import type { Lexicon, Unit } from "./apptor-tts.d.ts";

/** how the word got here: said (and confirmed by ear), or typed (phones, or letters that sound like it: sounds) */
export interface LearnedWord { phones: string; at: number; from: "spoken" | "typed"; sounds?: string }
/** where the list is kept (the browser: localStorage) */
export interface LearnedBacking { read(): string | null; write(json: string): void }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The person's own words, by spelling (upper and lower case are one word). */
export class LearnedWords {
  onchange: () => void = () => {};
  private entries: Record<string, LearnedWord> = {};
  private backing: LearnedBacking | null;

  constructor(backing: LearnedBacking | null = null) {
    this.backing = backing;
    try {
      const stored = JSON.parse(backing?.read() || "{}") as Record<string, LearnedWord>;
      for (const [w, e] of Object.entries(stored)) if (w && typeof e?.phones === "string") this.entries[w] = e;
    } catch { /* an unreadable list is an empty one */ }
  }

  /** newest first */
  list(): [string, LearnedWord][] { return Object.entries(this.entries).sort((a, b) => b[1].at - a[1].at); }
  get(word: string): LearnedWord | null { const k = this.key(word); return k === null ? null : this.entries[k]; }
  /** {word: phones}, for the lexicon */
  lexicon(): Lexicon { return Object.fromEntries(Object.entries(this.entries).map(([w, e]) => [w, e.phones])); }

  set(word: string, entry: Omit<LearnedWord, "at">): void {
    const old = this.key(word);
    if (old !== null) delete this.entries[old];
    this.entries[word] = {...entry, at: Date.now()};
    this.save();
  }

  delete(word: string): boolean {
    const k = this.key(word);
    if (k === null) return false;
    delete this.entries[k];
    this.save();
    return true;
  }

  private key(word: string): string | null { return Object.keys(this.entries).find((w) => same(w, word)) ?? null; }
  private save() {
    try { this.backing?.write(JSON.stringify(this.entries)); } catch (e) { console.warn("learned words not saved:", e); }
    this.onchange();
  }
}

// ---------------------------------------------------------------- phones as text
const MARK = ["", "ˈ", "ˌ"];
/** Units as a lexicon entry: phones separated by spaces, ˈ / ˌ after the vowel with the main / secondary stress. */
export const phonesText = (units: Unit[]): string => units.map(([p, s]) => p + MARK[s]).join(" ");

/** A typed lexicon entry -> units, or the pieces that are no phones of the voice. */
export function parsePhones(text: string, valid: Set<string>): {units: Unit[]} | {unknown: string[]} {
  const units: Unit[] = [], unknown: string[] = [];
  for (const piece of text.trim().split(/\s+/).filter(Boolean)) {
    const phone = piece.replace(/[ˈˌ]/g, "");
    if (!valid.has(phone)) unknown.push(piece);
    else units.push([phone, piece.includes("ˈ") ? 1 : piece.includes("ˌ") ? 2 : 0]);
  }
  return unknown.length || !units.length ? {unknown} : {units};
}

const REDUCED = new Set(["ə", "ɐ", "ɜ"]);
/** Phones heard have no stress: the main stress goes on the vowel that carries it in like (the first, second ... vowel
 *  of the word), else on the first full vowel. */
export function stressLike(phones: string[], like: Unit[], vowels: Set<string>): Unit[] {
  const units: Unit[] = phones.map((p) => [p, 0]);
  const at = units.flatMap(([p], i) => (vowels.has(p) ? [i] : []));
  if (!at.length) return units;
  const likeVowels = like.filter(([p]) => vowels.has(p));
  const nth = likeVowels.findIndex(([, s]) => s === 1);
  const full = at.find((i) => !REDUCED.has(units[i][0])) ?? at[0];
  units[nth >= 0 ? at[Math.min(nth, at.length - 1)] : full][1] = 1;
  return units;
}

// ---------------------------------------------------------------- the spoken rule
const letters = (w: string) => w.toLowerCase().normalize("NFD").replace(/[^a-zäöüß]/g, "");
function distance(a: string, b: string): number {
  const d = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return d[b.length];
}
/** 0: the same letters .. 1: nothing in common */
export const unlike = (a: string, b: string): number => {
  const x = letters(a), y = letters(b);
  return distance(x, y) / Math.max(x.length, y.length, 1);
};

const W = "[\\p{L}\\p{M}][\\p{L}\\p{M}'’-]*";
const NO_WORDS = "nein|na|naa|nee|nö|falsch|halt|stopp|stop|moment";
const SOFT = "(?:(?:aber|eigentlich|richtig|doch|so)\\s+)*";
const END = "[\\s.!?…\"“”„]*";
// each: (what she says before the word)(the word)(what she says after it)
const RULES: {re: RegExp; near: number}[] = [
  // "Nein, das heißt Melange."  "Es heißt aber Melange."
  {re: new RegExp(`^((?:(?:${NO_WORDS})[,.!]?\\s+)*(?:das|es)\\s+hei(?:ß|ss)t\\s+${SOFT})(${W})()${END}$`, "iu"), near: 0.5},
  // "Das spricht man Melange aus."  "Man sagt Melange."
  {re: new RegExp(`^(.*?\\b(?:(?:das|es)\\s+(?:spricht|sagt)\\s+man|man\\s+(?:spricht|sagt)(?:\\s+(?:das|es|da))?)\\s+${SOFT})(${W})((?:\\s+aus)?)${END}$`, "iu"), near: 0.5},
  // "Das wird Melange ausgesprochen."
  {re: new RegExp(`^(.*?\\b(?:das|es)\\s+wird\\s+${SOFT})(${W})(\\s+(?:aus)?gesprochen)${END}$`, "iu"), near: 0.5},
  // "Nicht Melange, sondern Melange."
  {re: new RegExp(`^(.*?\\bnicht\\s+${W}[,;]?\\s+sondern\\s+)(${W})()${END}$`, "iu"), near: 0.5},
  // "Nein, Melange."  (one word of the answer again, nothing else)
  {re: new RegExp(`^((?:(?:${NO_WORDS})[,.!]?\\s+)+)(${W})()${END}$`, "iu"), near: 0.34},
];

export interface SpokenCorrection {
  /** the word of the assistant's answer that is meant, as the answer spells it */
  word: string;
  /** as the speech recognition wrote it */
  said: string;
  /** what she said before and after the word */
  before: string; after: string;
}

/** Does this turn correct the pronunciation of a word the assistant just said? The word she names must be (nearly) a
 *  word of the answer: "Das heißt, ich brauche einen Schirm?" and "Das heißt Urlaub!" are no corrections. */
export function spokenCorrection(text: string, answer: string): SpokenCorrection | null {
  const candidates = [...new Set(answer.match(new RegExp(W, "gu")) ?? [])].filter((w) => letters(w).length >= 3);
  if (!candidates.length) return null;
  for (const {re, near} of RULES) {
    const m = re.exec(text.trim());
    if (!m) continue;
    const said = m[2];
    if (letters(said).length < 3) continue;
    let best: string | null = null, score = near;
    for (const w of candidates) { const u = unlike(w, said); if (u <= score && (u < score || best === null)) { best = w; score = u; } }
    if (best) return {word: best, said, before: m[1].trim(), after: m[3].trim()};
  }
  return null;
}

const ROUND = "[^\\p{L}\\p{N}]*";
/** "Ja.", "Genau, passt." */
export const YES = new RegExp(`^${ROUND}(?:ja+|jo|jawohl|genau|richtig|stimmt|passt|korrekt|perfekt|super|gut|so ist es|yes)` +
  `(?:${ROUND}(?:ja|jo|genau|richtig|stimmt|passt|so|gut|danke|super))*${ROUND}$`, "iu");
/** "Nein.", "Nicht ganz." */
export const NO = new RegExp(`^${ROUND}(?:nein|na+|nee+|nö|falsch|nicht ganz|noch nicht|fast|leider nicht|no)` +
  `(?:${ROUND}(?:nein|nicht|falsch|ganz|leider|noch|fast))*${ROUND}$`, "iu");
/** a "nein" in front: "Nein, Melange." -> ["Nein,", "Melange."] */
export function afterNo(text: string): [no: string, rest: string] | null {
  const m = new RegExp(`^((?:(?:${NO_WORDS})[,.!]?\\s+)+)(.+)$`, "iu").exec(text.trim());
  return m ? [m[1].trim(), m[2].trim()] : null;
}
