// Text for the voice: what is not read out (code, links, markdown, emojis), and where a streamed answer is cut into
// pieces that are voiced one after the other (a port of flash-voice's speech.py). Where a text is cut decides the
// intonation: at the end of a sentence, a long sentence at a natural pause near its middle, never inside a clause.
// The very first piece may end at a comma, so the first sound comes sooner.

// a point that ends no sentence: a date or ordinal ("der 8. Oktober"), a single letter ("z. B."), an abbreviation
const NO_END = /(?<![\p{L}\p{N}])(?:\d{1,2}|\p{L}|[IVX]{1,4}|bzw|ca|Dr|Prof|St|Nr|usw|vgl|etc|evtl|ggf|inkl|Mio|Mrd|Jh|Hr|Fr|Abb|bspw|sog|ugs|Mr|Mrs|Ms|vs|approx|incl|no|fig)\.$/iu;
const END = /[.!?…:;](\s+)/g;
const FIRST_PART = /^([\s\S]{25,}?,)(\s+)/;
const SPEECH_MAX = 200, SPEECH_MIN = 25;
const FENCE = "```";

/** A markdown answer -> what a voice says. */
export function clean(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, " ")                 // code is not read out
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")              // [link](url) -> link
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")            // list marks
    .replace(/[*_#`>~|]/g, "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")   // emojis
    .replace(/\s+/g, " ").trim();
}

/** [sentence, where the rest starts] for the first complete sentence of a streamed text, or null. Only a sign followed
 *  by a space ends one: a point at the very end of a streamed piece may belong to "example.com" or "8. Oktober". */
export function firstSentence(buf: string): [string, number] | null {
  for (const m of buf.matchAll(END)) {
    const sentence = buf.slice(0, m.index + 1);
    if (buf[m.index] === "." && NO_END.test(sentence)) continue;
    return [sentence, m.index + m[0].length];
  }
  return null;
}

function clauseSplit(s: string): string[] {
  if (s.length <= SPEECH_MAX) return [s];
  let best: number | null = null, score = Infinity;
  for (const m of s.matchAll(/(?:;|:| – | - |,)\s+/g)) {
    const cut = m.index + m[0].length;
    if (cut < SPEECH_MIN || s.length - cut < SPEECH_MIN) continue;
    const weight = /^[;:]/.test(m[0].trim()) ? 0 : 1;   // a semicolon or colon pauses more than a comma
    const sc = Math.abs(cut - s.length / 2) + weight * 20;
    if (sc < score) { best = cut; score = sc; }
  }
  if (best === null) {
    const sp = s.lastIndexOf(" ", Math.floor(s.length / 2) + 20);
    best = sp > SPEECH_MIN ? sp + 1 : null;
  }
  if (best === null) return [s];
  return [...clauseSplit(s.slice(0, best).trim()), ...clauseSplit(s.slice(best).trim())];
}

/** Feed it the streamed answer; it hands back the pieces to voice as soon as they are complete. A code block is shown,
 *  not spoken; a heading or list line is a piece of its own. */
export class Splitter {
  buf = "";
  first = true;

  private next(work: string): [string, number] | null {
    const lineEnd = work.indexOf("\n");
    let m = firstSentence(work);
    if (lineEnd >= 0 && (m === null || lineEnd < m[0].length)) {
      let piece = work.slice(0, lineEnd);
      if (/^\s*#/.test(piece) && clean(piece) && !/[.!?:]$/.test(clean(piece))) piece += ".";   // a heading: a pause after it
      return [piece, lineEnd + 1];
    }
    if (m === null && this.first) {
      const fm = FIRST_PART.exec(work);
      m = fm ? [fm[1], fm[0].length] : null;
    }
    if (m === null || (m[0].length < 12 && work.length < 60)) return null;
    return m;
  }

  feed(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    for (;;) {
      this.buf = this.buf.replace(/```[\s\S]*?```/g, "\n");   // finished code blocks: away
      const openAt = this.buf.indexOf(FENCE);
      const got = this.next(openAt < 0 ? this.buf : this.buf.slice(0, openAt));
      if (got === null) {
        if (openAt > 0) {   // the text before a code block that is still being written
          out.push(...this.take(this.buf.slice(0, openAt)));
          this.buf = this.buf.slice(openAt);
        }
        break;
      }
      out.push(...this.take(got[0]));
      this.buf = this.buf.slice(got[1]);
      this.first = false;
    }
    return out;
  }

  private take(piece: string): string[] {
    const t = clean(piece);
    return t ? clauseSplit(t) : [];
  }

  flush(): string[] {
    const rest = this.buf.replace(/```[\s\S]*/, " ");
    this.buf = "";
    return this.take(rest);
  }
}
