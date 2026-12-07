// Sentence splitting for German text (a port of tiny_voca.infer.sentences): the widget reads, highlights and jumps
// sentence by sentence. "3. März", "z. B." and "Nr. 5" stay inside one sentence. No I/O.

const SPACE = /[\s﻿]+/gu;
const SENTENCE_END = /(?:(?<=[.!?…])|(?<=[.!?…]["')\]“»]))\s+(?=["'(\[„»]?[A-ZÄÖÜ0-9])/u;
const NOT_AN_END_DE = /(?:(?:^|(?<=[\s(]))(?:ca|bzw|usw|vgl|ggf|evtl|inkl|exkl|zzgl|bspw|sog|nr|str|tel|abs|hr|fr|dr|prof|st|mio|mrd|jh|jan|feb|mär|apr|jun|jul|aug|sep|sept|okt|nov|dez|[a-zäöü])|\d)\.$/iu;

export function sentences(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  for (const piece of text.replace(SPACE, " ").trim().split(SENTENCE_END)) {
    current = current ? `${current} ${piece}` : piece;
    if (!NOT_AN_END_DE.test(current)) { parts.push(current); current = ""; }
  }
  if (current) parts.push(current);
  return parts.filter((part) => /[\p{L}\p{N}]/u.test(part));
}
