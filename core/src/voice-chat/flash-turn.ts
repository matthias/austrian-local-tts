// flash-turn (https://huggingface.co/apptor/flash-turn, Apache-2.0): the decider of flash-voice, a small text classifier
// (distilbert-base-multilingual-cased, vocabulary cut to 38k pieces, ONNX int8, 73 MB) for both questions of the ear:
//   turn:  the person paused - is what they said a finished thought?           outputs 0-1: not_finished, finished
//   barge: the assistant speaks and the person says something - what is it?    outputs 2-4: interrupts, listens, other
// A port of flash-voice's decider.py (Mini) and of the parts of Hugging Face tokenizers its tokenizer.json uses (BERT
// normalizer without lower case or accent stripping, BERT pre-tokenizer, WordPiece, [CLS] A [SEP] B [SEP], truncation
// "longest_first" to 96). ONNX Runtime is passed in; it runs in a browser (main thread or worker) and in Node.
import type { Ort, Session } from "../apptor-tts.d.ts";
import type { Decider } from "./ear.ts";

const MAX_LENGTH = 96;
const SAID_CHARS = 160;

/** The parts of tokenizer.json this tokenizer reads. */
export interface TokenizerJson {
  model: {type: string; vocab: Record<string, number>; unk_token: string; continuing_subword_prefix: string; max_input_chars_per_word: number};
  normalizer: {type: string; lowercase?: boolean; strip_accents?: boolean | null} | null;
}

const isControl = (c: string) => c !== "\t" && c !== "\n" && c !== "\r" && /\p{C}/u.test(c);
const isWhitespace = (c: string) => /^[ \t\n\r]$|^\p{Zs}$/u.test(c);
// Rust's char::is_ascii_punctuation (all of !"#$%&'()*+,-./:;<=>?@[\]^_`{|}~) or a Unicode punctuation category
const isPunctuation = (c: string) => /^[!-/:-@[-`{-~]$|^\p{P}$/u.test(c);
const isCjk = (cp: number) => (cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0x20000 && cp <= 0x2A6DF) ||
  (cp >= 0x2A700 && cp <= 0x2B73F) || (cp >= 0x2B740 && cp <= 0x2B81F) || (cp >= 0x2B920 && cp <= 0x2CEAF) ||
  (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0x2F800 && cp <= 0x2FA1F);

/** BERT WordPiece as Hugging Face tokenizers runs it for flash-turn's tokenizer.json (cased, accents kept). */
export class WordPiece {
  vocab: Map<string, number>;
  unk: number;
  prefix: string;
  maxChars: number;
  cls: number;
  sep: number;

  constructor(json: TokenizerJson) {
    const m = json.model;
    if (m.type !== "WordPiece") throw new Error(`tokenizer: ${m.type}, not WordPiece`);
    if (json.normalizer?.lowercase || json.normalizer?.strip_accents) throw new Error("tokenizer: lower case / accent stripping not ported");
    this.vocab = new Map(Object.entries(m.vocab));
    this.unk = this.vocab.get(m.unk_token)!;
    this.prefix = m.continuing_subword_prefix;
    this.maxChars = m.max_input_chars_per_word;
    this.cls = this.vocab.get("[CLS]")!;
    this.sep = this.vocab.get("[SEP]")!;
  }

  /** BertNormalizer (clean_text, handle_chinese_chars) + BertPreTokenizer: words and single punctuation marks. */
  words(text: string): string[] {
    let clean = "";
    for (const c of text) {
      const cp = c.codePointAt(0)!;
      if (cp === 0 || cp === 0xFFFD || isControl(c)) continue;
      clean += isWhitespace(c) ? " " : isCjk(cp) ? ` ${c} ` : c;
    }
    const out: string[] = [];
    let word = "";
    for (const c of clean) {
      if (/\s/u.test(c)) { if (word) out.push(word); word = ""; }
      else if (isPunctuation(c)) { if (word) out.push(word); out.push(c); word = ""; }
      else word += c;
    }
    if (word) out.push(word);
    return out;
  }

  /** Greedy longest match first; a word with a piece not in the vocabulary is [UNK] as a whole. */
  ids(text: string): number[] {
    const out: number[] = [];
    for (const word of this.words(text)) {
      const chars = [...word];
      if (chars.length > this.maxChars) { out.push(this.unk); continue; }
      const pieces: number[] = [];
      let start = 0, bad = false;
      while (start < chars.length) {
        let end = chars.length, id: number | undefined;
        for (; end > start; end--) {
          id = this.vocab.get((start > 0 ? this.prefix : "") + chars.slice(start, end).join(""));
          if (id !== undefined) break;
        }
        if (id === undefined) { bad = true; break; }
        pieces.push(id);
        start = end;
      }
      out.push(...(bad ? [this.unk] : pieces));
    }
    return out;
  }

  /** [CLS] a [SEP] b [SEP], cut "longest_first" to maxLength (as tokenizers' truncate_encodings). */
  pair(a: string, b: string, maxLength = MAX_LENGTH): number[] {
    let x = this.ids(a), y = this.ids(b);
    const max = maxLength - 3;
    if (x.length + y.length > max) {
      const swap = x.length > y.length;
      let n1 = Math.min(x.length, y.length), n2 = Math.max(x.length, y.length);
      n2 = n1 > max ? n1 : Math.max(n1, max - n1);
      if (n1 + n2 > max) { n1 = Math.floor(max / 2); n2 = n1 + (max % 2); }
      const [nx, ny] = swap ? [n2, n1] : [n1, n2];
      x = x.slice(0, nx); y = y.slice(0, ny);
    }
    return [this.cls, ...x, this.sep, ...y, this.sep];
  }
}

const PUNCT = /[.,;:!?…"„“”‚‘’«»()[\]–—-]+/g;

/** Punctuation removed, only a final "?" kept - as flash-turn was trained (speech recognition also writes full stops
 *  after cut-off phrases, but "?" only after questions). */
export function normalizeTurn(text: string): string {
  const q = text.trimEnd().endsWith("?");
  const t = text.replace(PUNCT, " ").split(/\s+/).filter(Boolean).join(" ");
  return q && t ? t + "?" : t;
}

const softmax = (x: number[]) => {
  const m = Math.max(...x), e = x.map((v) => Math.exp(v - m)), s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
};

export class FlashTurn implements Decider {
  ort: Ort;
  session: Session;
  tokenizer: WordPiece;

  constructor(ort: Ort, session: Session, tokenizer: WordPiece) {
    this.ort = ort; this.session = session; this.tokenizer = tokenizer;
  }

  /** model: flash-turn.onnx, tokenizer: tokenizer.json (parsed). One thread, as in flash-voice. */
  static async load(ort: Ort, model: Uint8Array | ArrayBuffer, tokenizer: TokenizerJson): Promise<FlashTurn> {
    const session = await ort.InferenceSession.create(model instanceof Uint8Array ? model : new Uint8Array(model),
      {executionProviders: ["wasm"], graphOptimizationLevel: "all", logSeverityLevel: 3});
    return new FlashTurn(ort, session, new WordPiece(tokenizer));
  }

  /** The five logits for one pair. */
  async logits(first: string, text: string): Promise<number[]> {
    const ids = this.tokenizer.pair(first, text), T = this.ort.Tensor;
    const out = await this.session.run({
      input_ids: new T("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
      attention_mask: new T("int64", new BigInt64Array(ids.length).fill(1n), [1, ids.length]),
    });
    return Array.from(out[this.session.outputNames[0]].data as Float32Array);
  }

  async finished(text: string): Promise<boolean | null> {
    const p = softmax((await this.logits("turn", normalizeTurn(text))).slice(0, 2));
    return p[1] >= 0.5;
  }

  async barge(said: string, text: string): Promise<{interrupts: number; listens: number; other: number}> {
    said = said.split(/\s+/).filter(Boolean).join(" ");
    if (said.length > SAID_CHARS) { const tail = said.slice(-SAID_CHARS), sp = tail.indexOf(" "); said = "…" + (sp >= 0 ? tail.slice(sp + 1) : tail); }
    const [interrupts, listens, other] = softmax((await this.logits("barge " + said, text)).slice(2));
    return {interrupts, listens, other};
  }
}
