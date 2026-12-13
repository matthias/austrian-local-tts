// What the voice chat's text parts give for a set of inputs, from the parts themselves (core/src/voice-chat): the
// splitter's pieces for answers streamed in chunks of several sizes, the ear's rules for backchannels, speech
// recognition's hallucinations and echo, and flash-turn's tokenizer. A port (the Swift package's VoiceChatTests) has to
// give the same. The tokenizer part needs core/models/flash-turn/tokenizer.json (core/fetch.sh) and is left out without it.
//
//     node core/tests/make-voice-chat-reference.ts > core/tests/voice-chat-reference.json
import { existsSync, readFileSync } from "node:fs";
import { BACKCHANNEL, JUNK, isEcho } from "../src/voice-chat/ear.ts";
import { WordPiece, normalizeTurn } from "../src/voice-chat/flash-turn.ts";
import { Splitter, clean } from "../src/voice-chat/splitter.ts";

const answers = [
  "Ein Sonntag in Wien bietet viele Möglichkeiten. Man kann zum Beispiel ein Konzert besuchen oder durch die Altstadt spazieren.",
  "Na klar, das geht! Am 8. Oktober 2026 hat das Museum von 10 bis 18 Uhr offen; der Eintritt kostet ca. 12 Euro.",
  "Das kommt darauf an, z. B. auf das Wetter. Dr. Huber meint: lieber früh losgehen. Usw. usf.",
  "# Rezept\n\nDu brauchst:\n- 250 g Mehl\n- 3 Eier\n1. Alles verrühren.\n2. Eine Stunde rasten lassen.\n\nDann **langsam** backen.",
  "So geht es:\n```python\nprint('hallo')\n```\nDas gibt hallo aus. Mehr steht auf [der Seite](https://example.com/doku) oder unter https://example.org.",
  "Ja.",
  "Gerne, ich erkläre es kurz, und zwar so, dass es auch ohne Vorwissen verständlich bleibt, denn der Stephansdom hat eine lange Geschichte, die im zwölften Jahrhundert beginnt, über viele Umbauten führt und bis heute nicht abgeschlossen ist, weil immer irgendwo ein Gerüst steht.",
  "Der Zug fährt um 7:45 ab – Gleis 3; nimm den Ausgang Mariahilfer Straße. Karl V. regierte von 1519 bis 1556. Passt das? 😀 Super!",
  "Ohne Punkt und Komma einfach immer weiter reden bis der Satz irgendwann wirklich sehr lang geworden ist und keine Pause mehr kommt an der man ihn teilen könnte weil nirgends ein Zeichen steht das eine Pause anzeigt und der Sprecher deshalb selbst entscheiden muss wo er Luft holt",
  "Text davor.\n```\nfolgt ein Block ohne Ende",
  "| Tag | Wetter |\n|---|---|\n| Mo | Regen |\n\n> Zitat: _Es wird schön._ ~Oder~ `nicht`.",
  "Erstens: früh aufstehen. Zweitens: Kaffee! Drittens … na ja, der Rest ergibt sich; versprochen.",
];
const chunks = [1, 5, 13, 1000];
const split = answers.flatMap((text) => chunks.map((chunk) => {
  const s = new Splitter(), pieces: string[] = [];
  for (let i = 0; i < text.length; i += chunk) pieces.push(...s.feed(text.slice(i, i + chunk)));
  pieces.push(...s.flush());
  return {text, chunk, pieces};
}));

const phrases = ["Mhm.", "ja genau", "Okay, alles klar!", "jo eh", "Ja, aber warte kurz", "Stopp", "Danke", "Nein", "na ja", "Aha?",
  "Untertitel der Amara.org-Community", "Vielen Dank.", "Vielen Dank für die Auskunft", "Thanks for watching!", "Tschüss", "…", "", "Wie spät ist es?",
  "MHM MHM", "genau, richtig", "I see", "uh-huh", "ok", "okay dann erzähl weiter"];
const echoes: [string, string][] = [
  ["bietet viele Möglichkeiten", "Ein Sonntag in Wien bietet viele Möglichkeiten."],
  ["Stopp, warte kurz", "Ein Sonntag in Wien bietet viele Möglichkeiten."],
  ["Wien bietet aber wenig", "Ein Sonntag in Wien bietet viele Möglichkeiten."],
  ["", "Ein Sonntag in Wien."], ["Ein Sonntag", ""], ["EIN SONNTAG, in Wien!", "Ein Sonntag in Wien."],
];

const turns = ["Ich wollte noch sagen, dass", "Wie spät ist es?", "Ja – genau: das „Ding“ da (also das).", "  Passt das so ?  ", "...", "Grüß Gott! Was kann man in Wien unternehmen"];
const pairs: [string, string][] = [
  ["turn", "Wie spät ist es?"], ["turn", "Ich wollte noch sagen dass"],
  ["barge …der Stephansdom ist eine bedeutende Kirche in Wien", "Stopp, warte kurz!"],
  ["turn", "Donaudampfschifffahrtsgesellschaftskapitän Übergrößenträger naïve café 東京 x\u0000y​z"],
  ["barge " + "und so weiter und so fort ".repeat(20), "ja ".repeat(80)],
  ["barge " + "kurz", "Das ist ein sehr langer Einwurf, ".repeat(12)],
  ["turn", "a".repeat(120) + " b"],
];
const file = new URL("../models/flash-turn/tokenizer.json", import.meta.url);
const tokenizer = existsSync(file) ? new WordPiece(JSON.parse(readFileSync(file, "utf8"))) : null;

console.log(JSON.stringify({
  clean: answers.map((text) => ({text, clean: clean(text)})),
  split,
  phrases: phrases.map((text) => ({text, backchannel: BACKCHANNEL.test(text), junk: JUNK.test(text)})),
  echoes: echoes.map(([heard, said]) => ({heard, said, echo: isEcho(heard, said)})),
  turns: turns.map((text) => ({text, normalized: normalizeTurn(text)})),
  pairs: tokenizer ? pairs.map(([a, b]) => ({a, b, ids: tokenizer.pair(a, b)})) : [],
}, null, 1));
