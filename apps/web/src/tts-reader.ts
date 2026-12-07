// <tts-reader>: reads the text of the page aloud in Austrian German, entirely in the browser (apptor-tiny-tts-at in a
// worker, see tts-worker.ts).
//
//   <script type="module" src=".../tts-reader.js"></script>
//   <tts-reader selector="article"></tts-reader>
//
// Attributes (all optional): selector (the container to read, any CSS selector list: the first part that matches
// an element wins, its first element is read; default "article, main, body"), exclude (CSS selector list of elements
// inside it that are never read, highlighted or clicked, with all they contain, e.g. ".ad, figure, .share"; the page
// can also mark an element data-tts="off", and data-tts="on" inside an excluded part reads again),
// accent (0 Hochdeutsch .. 1 Austrian, default 1; up to 1.6 is accepted but distorts), melody (pitch range 0.2..1.5,
// default 1), pitch (semitones -6..6, default 0), vocos ("off" to switch the post-filter off), voice
// ("male" default | "female"), speed (the tempo as shown: 0.7..1.6 in steps of 0.1, default 1 = "1,0×"; the model gets it
// times BASE_SPEED), base (URL of the folder holding models/ and vendor/; default: this file's
// folder), ep ("auto" | "webgpu" | "wasm"), highlight ("off": do not mark the sentence being read), lang ("de" | "en"),
// dictionary (space-separated URLs of {word: "phones"} JSON files, relative to base, read before the letters-to-
// phonemes model; default DICTIONARIES below, "none" for none; models/wiktionary-de.json in place of models/wiktionary-frequent-de.json for all of Wiktionary), lexicon (URL of a JSON {word: "phones"} merged over lexicon-at.json, e.g. "m eː l ɑːˈ ŋ ʃ").
// keys ("off": no Tab / Shift+Tab / Esc), click ("off": clicking the text does not jump there).
// Look: icon ("off": no play/pause symbol), label ("off": no "Vorlesen" text; one of the two always stays), note (the hint and
// status line under the button: "always" (default; "on" too) | "active" (while active, see below) | "off"; idle it says
// "Text vorlesen lassen", while reading "Synthetische Stimme"; download progress and errors show whatever the mode),
// controls (shown from the start, space-separated: voice speed settings; default none),
// active-controls (shown only while active: reading, the pointer over the widget or the focus inside it; default: the
// ones not in controls, "" for none). By default the play button
// stands alone and the voice, speed and settings controls appear while it is active (reading, hover, focus). The settings button opens a
// dialog with the two voices (a switch), the tempo (Langsamer / Schneller and presets) and instructions.
// Nothing is downloaded before the first click on play. Voice and speed are remembered (localStorage, as shown).
//
// While it reads (loading, playing or paused): Tab jumps to the start of the next paragraph, Shift+Tab to the previous
// one, Esc stops and clears the highlight; when idle, Tab moves the focus as usual. The paragraph a key jumped to flashes
// and keeps an outline until the pointer moves. A click or tap on a paragraph reads it from its first sentence, only
// while reading. Clicks on links, buttons and form fields, and a drag that selects text, are left alone.
//
// Scripting (document.querySelector("tts-reader") after customElements.whenDefined("tts-reader")):
//   reader.toggle()     play / pause / resume, as the play button (needs a user gesture the first time: audio unlock)
//   reader.read(index)  read from sentence `index` (0: the start)
//   reader.pause(), reader.stop()
//   reader.state        "idle" | "loading" | "playing" | "paused"
//   reader.preload()    download the voice into the cache now (resolves when all is cached)
//   reader.cached       {state: "none" | "partial" | "all", bytes, total} or null; await reader.checkCache() to ask
//   events: tts-progress {loaded, total, done} (bytes, while downloading), tts-preload {preload, reason}
// preload attribute: "off" (default) | "auto" | "always": see preloadDecision in tts-cache.ts and README.md.
// The one-tag embed (tts-reader-embed.js) inserts the element; see README.md.

import { Player } from "./player.ts";
import { sentences } from "../../../core/src/sentences.ts";
import { plan, usesWebGPU, cacheState, fill, preloadDecision, clearCache, type CacheState, type Progress } from "./tts-cache.ts";
import type { Lexicon } from "../../../core/src/apptor.ts";
import type { BackendChoice, LoadInfo, WorkerMessage, WorkerRequest } from "./messages.ts";
export { preloadDecision, clearCache };

const HERE = new URL("./", import.meta.url);

// Pronunciations apptor's letters-to-phonemes model gets wrong (data/lexicon-at.json next to this file), plus a page's own
// (lexicon attribute). Lookups are exact, so each word is added as written, lower case, and capitalised.
async function lexicon(extra: string | null): Promise<Lexicon> {
  const get = (url: string): Promise<Lexicon> =>
    fetch(new URL(url, document.baseURI)).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  const merged = {...await get(new URL("data/lexicon-at.json", HERE).href), ...(extra ? await get(extra) : {})};
  const out: Lexicon = {};
  for (const [w, phones] of Object.entries(merged)) if (!w.startsWith("_"))
    for (const v of [w.toLowerCase(), w[0].toUpperCase() + w.slice(1).toLowerCase(), w.toUpperCase(), w]) out[v] = phones;
  return out;
}
const STORE = "tts-reader";
// The model's speed input is the tempo the widget shows times BASE_SPEED: at the model's own 1.0 the voices sound slow,
// so "1,0×" (normal) is 1.15 for the model. Shown 0,7× .. 1,6× is 0.8 .. 1.84 for the model; both apptor voices stay
// clear up to 2.0 (rendered at 0.8 .. 2.0: the length scales as 1 / speed, harmonics and formants stay sharp).
// The speed attribute, the saved speed and reader.speed are shown values.
export const BASE_SPEED = 1.15;
const SPEEDS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6];
const PRESETS = [0.8, 1, 1.3];      // "Langsam", "Normal", "Schnell" in the dialog
const AHEAD_SECONDS = 30;           // audio made ahead of playback
const BLOCKS = "h1,h2,h3,h4,h5,h6,p,li,blockquote,dt,dd";
const SKIP = "nav,aside,form,script,style,noscript,template,button,select,textarea,input,label,svg,canvas,iframe,video," +
  "audio,figure,table,pre,code,sup,[role=navigation],[role=complementary],[role=banner],[role=contentinfo]," +
  "[aria-hidden=true],[hidden],.screen-reader-text,.sr-only,.visually-hidden,body>header,body>footer,tts-reader";
// Voices F2 (0) and M2 (1) of apptor-tiny-tts-at. TUNING: per-voice defaults of the accent, melody and pitch
// attributes. Accent above 1 and a lower pitch for F2 both sounded metallic.
const TUNING = [{accent: 1, melody: 1, pitch: 0}, {accent: 1, melody: 1, pitch: 0}];
// Pronunciation dictionaries loaded when the page sets no dictionary attribute (3.9 MB, ~0.9 MB gzip; core/fetch.sh):
// Wiktionary's 50,000 most frequent words (core/dictionaries/build_frequent.py), English loanwords from Wiktionary, the
// Austrian Leo lexicon and English words from CMUdict as the last resort.
const DICTIONARIES = "models/wiktionary-frequent-de.json models/anglicisms-de.json models/leo-at.json models/en-cmudict.json";
const SENTENCE_GAP = 0.12;          // seconds between sentences of one block (0.35 between blocks)
const TEXT = {
  de: {play: "Vorlesen", pause: "Pause", resume: "Weiter", female: "Weibliche Stimme", male: "Männliche Stimme",
    speed: "Tempo", note: "Synthetische Stimme", idle: "Text vorlesen lassen", loading: "Stimme wird geladen", download: "Stimme wird heruntergeladen …",
    starting: "Stimme wird gestartet …", first: "Erster Satz wird berechnet …",
    dl: (a: string, b: string) => `Stimme wird geladen: ${a} von ${b} MB`, dlStart: (b: string) => `Stimme wird geladen, ${b} MB`, dlDone: "Stimme geladen",
    dlFailed: (a: string, b: string) => `Download unterbrochen bei ${a} von ${b} MB. Zum Fortsetzen noch einmal auf Vorlesen klicken.`,
    dlLabel: "Download der Stimme", ready: "Bereit", nothing: "Kein Text gefunden",
    error: "Fehler", f: "W", m: "M", region: "Text vorlesen",
    keys: "Während des Vorlesens springt Tab zum nächsten Absatz und Umschalt+Tab zum vorigen; Esc beendet das Vorlesen.",
    click: "Ein Klick auf einen Absatz liest ab dort.",
    voice: "Stimme", voices: ["weiblich", "männlich"], normal: "normal", presets: "Schnellwahl", presetNames: ["Langsam", "Normal", "Schnell"],
    slower: "Langsamer", faster: "Schneller", settings: "Einstellungen", close: "Schließen",
    settingsTitle: "Vorlesen: Einstellungen", howTitle: "So geht's",
    howPlay: ["Vorlesen", "startet, hält an, setzt fort"],
    howKeys: [["<kbd>Tab</kbd>", "nächster Absatz"], ["<kbd>Umschalt</kbd> + <kbd>Tab</kbd>", "voriger Absatz"], ["<kbd>Esc</kbd>", "beenden"]],
    howClick: ["Klick oder Tipp auf einen Absatz", "liest ab dort"],
    howWhile: "Während des Vorlesens",
    howSaved: "Stimme und Tempo werden in diesem Browser gespeichert.",
    about: "Synthetische Stimme, erzeugt in Ihrem Browser: Der Text verlässt das Gerät nicht. Beim ersten Vorlesen werden die Sprachmodelle einmalig geladen (einige 10 MB).",
    credit: 'Stimme: <a href="https://huggingface.co/apptor/apptor-tiny-tts-at" target="_blank" rel="noopener">apptor-tiny-tts-at</a> von apptor (Apache-2.0) · Wörterbücher: Wiktionary (CC BY-SA 4.0), CMUdict, SALB Leo · <a href="https://github.com/matthias/austrian-local-tts" target="_blank" rel="noopener">austrian-local-tts</a>'},
  en: {play: "Read aloud", pause: "Pause", resume: "Resume", female: "Female voice", male: "Male voice",
    speed: "Speed", note: "Synthetic voice", idle: "Listen to this text", loading: "Loading voice", download: "Downloading voice …",
    starting: "Starting voice …", first: "Preparing the first sentence …",
    dl: (a: string, b: string) => `Loading voice: ${a} of ${b} MB`, dlStart: (b: string) => `Loading voice, ${b} MB`, dlDone: "Voice loaded",
    dlFailed: (a: string, b: string) => `Download stopped at ${a} of ${b} MB. Click Read aloud again to continue.`,
    dlLabel: "Voice download", ready: "Ready", nothing: "No text found",
    error: "Error", f: "F", m: "M", region: "Read aloud",
    keys: "While reading, Tab jumps to the next paragraph and Shift+Tab to the previous one; Esc stops reading.",
    click: "Clicking a paragraph reads from there.",
    voice: "Voice", voices: ["female", "male"], normal: "normal", presets: "Presets", presetNames: ["Slow", "Normal", "Fast"],
    slower: "Slower", faster: "Faster", settings: "Settings", close: "Close",
    settingsTitle: "Read aloud: settings", howTitle: "How it works",
    howPlay: ["Read aloud", "starts, pauses, resumes"],
    howKeys: [["<kbd>Tab</kbd>", "next paragraph"], ["<kbd>Shift</kbd> + <kbd>Tab</kbd>", "previous paragraph"], ["<kbd>Esc</kbd>", "stop"]],
    howClick: ["Click or tap a paragraph", "reads from there"],
    howWhile: "While reading",
    howSaved: "Voice and speed are saved in this browser.",
    about: "Synthetic voice, made in your browser: the text does not leave the device. The first time, the speech models are downloaded once (some 10 MB).",
    credit: 'Voice: <a href="https://huggingface.co/apptor/apptor-tiny-tts-at" target="_blank" rel="noopener">apptor-tiny-tts-at</a> by apptor (Apache-2.0) · Dictionaries: Wiktionary (CC BY-SA 4.0), CMUdict, SALB Leo · <a href="https://github.com/matthias/austrian-local-tts" target="_blank" rel="noopener">austrian-local-tts</a>'},
};
const OFF = /^(off|false|0|no)$/i;
const mb = (bytes: number) => { const v = bytes / 1e6; return v.toLocaleString("de", {maximumFractionDigits: v < 10 ? 1 : 0}); };
// clicks on these are the page's own; a click on the readable text otherwise jumps there
const INTERACTIVE = "a[href],button,input,select,textarea,label,summary,audio,video,[contenteditable]," +
  "[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[tabindex]:not([tabindex='-1']),tts-reader";

// ---------------------------------------------------------------- page text: blocks -> sentences with DOM ranges
const visible = (e: Element) => e.getClientRects().length > 0 && (!e.checkVisibility || e.checkVisibility({visibilityProperty: true}));

/** The parts of a selector list: split at the commas outside parentheses, brackets and quotes
 *  ("article:not(.teaser, .ad), main" -> ["article:not(.teaser, .ad)", "main"]). */
export function selectorParts(list: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote: string | null = null, start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (c === "," && !depth) { parts.push(list.slice(start, i)); start = i + 1; }
  }
  parts.push(list.slice(start));
  return parts.map((x) => x.trim()).filter(Boolean);
}

/** The container to read: the first element of the first part of the selector list that exists; an invalid part is
 *  skipped with a warning. */
function findRoot(selector: string): Element {
  for (const s of selectorParts(selector)) {
    try { const e = document.querySelector(s); if (e) return e; }
    catch { console.warn(`<tts-reader>: "${s}" is not a valid selector`); }
  }
  return document.body;
}

/** A test for "never read": inside an element the exclude attribute matches, or inside [data-tts=off]; an element with
 *  data-tts="on" inside such a part (or on it) reads again. Exclusions above root do not count. Invalid parts of the
 *  exclude list are skipped with a warning. */
function excluder(root: Element, exclude = ""): (el: Element) => boolean {
  const valid = selectorParts(exclude).filter((s) => {
    try { document.querySelector(s); return true; } catch { console.warn(`<tts-reader>: exclude "${s}" is not a valid selector`); return false; }
  });
  const off = ["[data-tts=off]", ...valid].join(",");
  return (el) => {
    const ex = el.closest(off);
    if (!ex || !root.contains(ex) || ex === root && !root.matches("[data-tts=off]")) return false;
    const on = el.closest("[data-tts=on]");
    return !(on && ex.contains(on));
  };
}

/** Text of one block with whitespace collapsed, and for every character the text node and offset it came from. */
function blockText(block: Element, excluded: (el: Element) => boolean = () => false) {
  let text = "";
  const map: [Node, number][] = [];
  const add = (c: string, node: Node, offset: number) => {
    if (/\s/.test(c)) { if (!text || text.endsWith(" ")) return; c = " "; }
    text += c; map.push([node, offset]);
  };
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n: Node) => {
      if (n.nodeType !== 1) return NodeFilter.FILTER_ACCEPT;
      const e = n as Element;
      return e.matches(SKIP) || excluded(e) || !visible(e) && e.tagName !== "BR" ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 1) { if ((n as Element).tagName === "BR") add(" ", n, 0); continue; }
    const v = n.nodeValue ?? "";
    for (let i = 0; i < v.length; i++) add(v[i], n, i);
  }
  while (text.endsWith(" ")) { text = text.slice(0, -1); map.pop(); }
  return {text, map};
}

/** One sentence of the page: range null if its text was not found in the block's text. first: the block's first. */
export interface Sentence { text: string; range: Range | null; block: Element; first: boolean }

/** [{text, range, block, first}] for the readable text under root, in reading order. */
export function collectSentences(root: Element, exclude = ""): Sentence[] {
  const excluded = excluder(root, exclude);
  let blocks = [...root.querySelectorAll(BLOCKS)]
    .filter((e) => !e.closest(SKIP) && !excluded(e) && visible(e) && !e.querySelector(BLOCKS));
  if (!blocks.length && !excluded(root)) blocks = [root];
  const out: Sentence[] = [];
  for (const block of blocks) {
    const {text, map} = blockText(block, excluded);
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    let cursor = 0, first = true;
    for (const piece of sentences(text)) {
      const at = text.indexOf(piece, cursor);
      let range: Range | null = null;
      if (at >= 0) {
        cursor = at + piece.length;
        const [sn, so] = map[at], [en, eo] = map[at + piece.length - 1];
        range = document.createRange();
        sn.nodeType === 3 ? range.setStart(sn, so) : range.setStartBefore(sn);
        en.nodeType === 3 ? range.setEnd(en, eo + 1) : range.setEndAfter(en);
      }
      out.push({text: piece, range, block, first});
      first = false;
    }
  }
  return out;
}

// The page's styles: the sentence being read; while a reader is active, an outline on the paragraph under the pointer
// or holding the focus; after a Tab jump, a flash of the paragraph and an outline on it until the pointer moves.
// Blocks carry data-tts-reader-block (-current, -flash), the root element data-tts-reader-active (-keys).
let pageStyle = false;
function addPageStyle() {
  if (pageStyle) return;
  const style = document.createElement("style");
  const B = "[data-tts-reader-block]", A = "html[data-tts-reader-active]";
  style.textContent = `::highlight(tts-reader){background-color:rgba(255,214,10,.45);color:inherit}
${A} ${B}{cursor:pointer;border-radius:3px;outline:2px solid transparent;outline-offset:3px;
  transition:outline-color .15s,background-color .15s}
${A}:not([data-tts-reader-keys]) ${B}:hover,${A} ${B}:focus-within{outline-color:rgba(10,98,201,.4);background-color:rgba(10,98,201,.05)}
html[data-tts-reader-keys] [data-tts-reader-current]{outline:2px solid rgba(10,98,201,.75);outline-offset:3px;border-radius:3px}
[data-tts-reader-flash]{animation:tts-reader-flash .9s ease-out}
@keyframes tts-reader-flash{from{background-color:rgba(10,98,201,.18);outline-color:rgba(10,98,201,1)}}
@media (prefers-reduced-motion:reduce){${A} ${B}{transition:none}[data-tts-reader-flash]{animation:none}}
@media (forced-colors:active){::highlight(tts-reader){background-color:Highlight;color:HighlightText}
  ${A} ${B}:hover,${A} ${B}:focus-within{outline-color:LinkText;background-color:transparent}
  html[data-tts-reader-keys] [data-tts-reader-current]{outline-color:Highlight}}`;
  document.head.append(style);
  pageStyle = true;
}

function markSentence(range: Range | null) {
  if (!globalThis.CSS?.highlights) return;
  addPageStyle();
  if (!range) { CSS.highlights.delete("tts-reader"); return; }
  CSS.highlights.set("tts-reader", new Highlight(range));
  const r = range.getBoundingClientRect();
  if (r.bottom < 0 || r.top > innerHeight) range.startContainer.parentElement?.scrollIntoView({block: "center",
    behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"});
}

/** The text node and offset under a viewport point, or null. */
function caretAt(x: number, y: number): [Node, number] | null {
  if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); return p ? [p.offsetNode, p.offset] : null; }
  const r = document.caretRangeFromPoint?.(x, y);
  return r ? [r.startContainer, r.startOffset] : null;
}

/** Index of the sentence a click at (x, y) on `target` falls on: the last sentence of the clicked block that starts at
 *  or before the point; the block's first one if the point is not in its text. -1: not on the readable text. */
export function sentenceAt(list: Sentence[], target: Node, x: number, y: number): number {
  const inBlock: number[] = [];
  for (const [i, s] of list.entries()) if (s.block.contains(target)) inBlock.push(i);
  if (!inBlock.length) return -1;
  const at = caretAt(x, y);
  let found = inBlock[0];
  if (at && list[inBlock[0]].block.contains(at[0]))
    for (const i of inBlock) {
      try { const r = list[i].range; if (r && r.comparePoint(at[0], at[1]) >= 0) found = i; } catch {}
    }
  return found;
}

// Separators between parts of a line ("Von der Redaktion · 3. März 2024", "Wien | Kultur") become a pause: the front end
// would otherwise read a middle dot as "mal". A dot between two numbers (3·4) stays.
export const speakable = (text: string) => text.replace(/(?<!\d)\s*[·•|]\s*|\s*[·•|]\s*(?!\d)/g, ", ").replace(/^, |, $/g, "");

const editable = (e: EventTarget | null) => e instanceof Element && !!e.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])");

// ---------------------------------------------------------------- the worker, shared by all readers on the page
/** What a handler gets for each message type of the worker. */
type Handlers = {[K in WorkerMessage["type"]]?: (data: Extract<WorkerMessage, {type: K}>) => void};
interface Engine {
  worker: Worker;
  post: (request: WorkerRequest) => void;
  /** by request id, "ready" (load) or a reader's status key */
  handlers: Map<string, Handlers>;
  loaded: LoadInfo | null;
  loading: Promise<LoadInfo> | null;
  seq: number;
}
let shared: Engine | null = null;
function engine(): Engine {
  if (shared) return shared;
  const url = new URL("tts-worker.js", import.meta.url);   // dist/: the bundled worker next to this file
  // A worker must come from the page's origin; from elsewhere (a CDN) it starts as a same-origin module that imports it.
  const worker = url.origin === location.origin ? new Worker(url, {type: "module"})
    : new Worker(URL.createObjectURL(new Blob([`import ${JSON.stringify(url.href)};`], {type: "text/javascript"})), {type: "module"});
  const handlers = new Map<string, Handlers>();
  worker.onmessage = ({data}: MessageEvent<WorkerMessage>) => {
    const key = ("id" in data ? data.id : undefined) ?? (data.type === "status" ? "status" : "ready");
    if (data.type === "status") for (const h of handlers.values()) h.status?.(data);
    else (handlers.get(key)?.[data.type] as ((d: WorkerMessage) => void) | undefined)?.(data);
  };
  shared = {worker, post: (request) => worker.postMessage(request), handlers, loaded: null, loading: null, seq: 0};
  return shared;
}

// ---------------------------------------------------------------- the element
const CSS_TEXT = `
:host { --fg: #1d1d1f; --muted: #6e6e73; --line: rgba(0,0,0,.14); --bg: #fff; --accent: #0a62c9; --on: #fff;
  display: inline-block; font: 14px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); }
@media (prefers-color-scheme: dark) {
  :host { --fg: #f5f5f7; --muted: #a1a1a6; --line: rgba(255,255,255,.18); --bg: #1c1c1e; --accent: #4ea1ff; --on: #0b0b0c; } }
[hidden] { display: none !important; }
.bar { position: relative; display: inline-flex; align-items: center; gap: 6px; padding: 4px; border: 1px solid var(--line);
  border-radius: 999px; background: var(--bg); overflow: hidden; }
button { font: inherit; color: inherit; background: none; border: 0; border-radius: 999px; cursor: pointer;
  height: 32px; min-width: 32px; padding: 0 10px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button:hover { background: var(--line); }
button:disabled { opacity: .35; cursor: default; background: none; }
svg { width: 14px; height: 14px; fill: currentColor; flex: none; }
.play { background: var(--accent); color: var(--on); padding: 0 14px 0 12px; font-weight: 600; }
.play.icon-only { padding: 0; width: 32px; }
.play.label-only { padding: 0 14px; }
.play:hover { background: var(--accent); filter: brightness(1.08); }
.voice, .speed { display: inline-flex; align-items: center; border: 1px solid var(--line); border-radius: 999px; padding: 2px; }
.voice button { height: 26px; min-width: 28px; padding: 0 8px; font-size: 13px; color: var(--muted); }
.voice button[aria-checked=true] { background: var(--fg); color: var(--bg); font-weight: 600; }
.speed button { height: 26px; min-width: 26px; padding: 0; color: var(--muted); }
.speed svg { width: 12px; height: 12px; }
.speed output { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--muted); min-width: 34px; text-align: center; }
.settings { width: 32px; padding: 0; color: var(--muted); }
.settings svg { width: 17px; height: 17px; }
button { transition: background-color .15s, color .15s, filter .15s, opacity .15s; }
/* controls that come and go with reading: slide open / closed */
.reveal { animation: reveal .24s ease-out; overflow: hidden; }
.leave { animation: leave .18s ease-in forwards; overflow: hidden; }
@keyframes reveal { from { opacity: 0; max-width: 0; } to { opacity: 1; max-width: 160px; } }
@keyframes leave { from { opacity: 1; max-width: 160px; } to { opacity: 0; max-width: 0; } }
.note { transition: color .2s; }
/* the download bar (first load): under the controls, with the line below saying how many MB */
.dl { display: block; height: 6px; margin: 7px 6px 0; border-radius: 99px; background: var(--line); overflow: hidden;
  animation: fade .2s ease-out; }
.dl span { display: block; height: 100%; width: 0; border-radius: inherit; background: var(--accent); transition: width .3s ease-out; }
@media (forced-colors: active) { .dl { border: 1px solid CanvasText; } .dl span { background: Highlight; } }
dialog[open] { animation: pop .22s cubic-bezier(.2,.8,.3,1); }
dialog[open]::backdrop { animation: fade .22s ease-out; }
dialog.closing { animation: pop-out .16s ease-in forwards; }
dialog.closing::backdrop { animation: fade-out .16s ease-in forwards; }
@keyframes pop { from { opacity: 0; transform: translateY(10px) scale(.96); } }
@keyframes pop-out { to { opacity: 0; transform: translateY(10px) scale(.96); } }
@keyframes fade { from { opacity: 0; } }
@keyframes fade-out { to { opacity: 0; } }
.progress { position: absolute; left: 0; bottom: 0; height: 2px; width: 0; background: var(--accent); transition: width .2s; }
.progress.busy { width: 30%; animation: busy 1.1s ease-in-out infinite; }
@keyframes busy { from { transform: translateX(-100%); } to { transform: translateX(340%); } }
.note { display: block; margin: 4px 0 0 14px; font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
.note.status { color: var(--fg); }
.note.error { color: #c8102e; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
dialog { width: min(420px, calc(100vw - 32px)); box-sizing: border-box; padding: 20px 22px; border: 1px solid var(--line);
  border-radius: 14px; background: var(--bg); color: var(--fg); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 12px 40px rgba(0,0,0,.25); }
dialog::backdrop { background: rgba(0,0,0,.35); }
dialog header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
dialog h2 { font-size: 17px; margin: 0; }
dialog h3 { font-size: 13px; margin: 18px 0 6px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
dialog fieldset { border: 0; padding: 0; margin: 14px 0 0; }
dialog legend { font-weight: 600; margin-bottom: 6px; padding: 0; }
/* voices: a segmented switch, the thumb slides under the chosen one */
dialog .voices { position: relative; display: flex; padding: 3px; border: 1px solid var(--line); border-radius: 999px;
  background: color-mix(in srgb, var(--line) 35%, transparent); }
dialog .voices::before { content: ""; position: absolute; top: 3px; bottom: 3px; left: 3px; width: calc(50% - 3px);
  border-radius: 999px; background: var(--fg); box-shadow: 0 1px 3px rgba(0,0,0,.2); transition: transform .22s cubic-bezier(.2,.8,.3,1); }
dialog .voices:has(input[value="1"]:checked)::before { transform: translateX(100%); }
dialog .voices label { position: relative; flex: 1; display: flex; align-items: center; justify-content: center; padding: 8px 12px;
  border-radius: 999px; cursor: pointer; color: var(--muted); transition: color .2s; }
dialog .voices label:hover { color: var(--fg); }
dialog .voices input { position: absolute; opacity: 0; pointer-events: none; }
dialog .voices label:has(input:checked) { color: var(--bg); font-weight: 700; }
dialog .voices label:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
/* tempo: Langsamer | value | Schneller, presets under it */
dialog .stepper { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 8px; }
dialog .stepper button { height: auto; flex-direction: column; gap: 4px; padding: 8px 4px; border-radius: 12px; font-size: 12px; color: var(--muted); }
dialog .stepper .ico { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; border: 1.5px solid var(--line);
  color: var(--fg); transition: background-color .15s, border-color .15s; }
dialog .stepper button:hover { background: none; }
dialog .stepper button:hover .ico { background: var(--line); border-color: transparent; }
dialog .stepper button:active .ico { transform: scale(.94); }
dialog .stepper .ico svg { width: 18px; height: 18px; }
dialog .value { display: flex; flex-direction: column; align-items: center; min-width: 84px; padding: 4px 6px; border-radius: 10px; cursor: default; }
dialog .value:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
dialog .value b { font-size: 26px; font-weight: 650; font-variant-numeric: tabular-nums; letter-spacing: -.01em; }
dialog .value small { font-size: 11px; color: var(--muted); min-height: 14px; }
dialog .presets { display: flex; gap: 6px; margin-top: 10px; }
dialog .presets button { flex: 1; height: 32px; padding: 0 6px; font-size: 13px; border: 1px solid var(--line); }
dialog .presets button[aria-checked=true] { background: var(--fg); color: var(--bg); border-color: var(--fg); font-weight: 650; }
dialog table.how { width: 100%; border-collapse: collapse; font-size: 13px; }
dialog .how th, dialog .how td { padding: 7px 0; border-top: 1px solid var(--line); text-align: left; vertical-align: top; font-weight: 400; }
dialog .how tr:first-child > * { border-top: 0; }
dialog .how th { width: 46%; padding-right: 12px; }
dialog .how td { color: var(--muted); }
dialog .how th.group { width: auto; padding: 12px 0 2px; border-top: 0; font-size: 11px; font-weight: 600; color: var(--muted);
  text-transform: uppercase; letter-spacing: .04em; }
dialog .how .play-key { display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px 2px 7px; border-radius: 999px;
  background: var(--accent); color: var(--on); font-weight: 600; font-size: 12px; white-space: nowrap; }
dialog .how .play-key svg { width: 10px; height: 10px; }
dialog .saved { margin: 8px 0 0; font-size: 12px; color: var(--muted); }
dialog kbd { display: inline-block; font: 12px/1.4 ui-monospace, monospace; padding: 0 6px; white-space: nowrap; color: var(--fg);
  border: 1px solid color-mix(in srgb, var(--fg) 35%, transparent); border-bottom-width: 2px; border-radius: 5px; }
dialog .about { font-size: 12px; color: var(--muted); margin: 16px 0 0; }
dialog .credit { margin-top: 6px; }
dialog .credit a { color: inherit; }
dialog .close { width: 32px; padding: 0; color: var(--muted); }
@media (prefers-reduced-motion: reduce) { .progress.busy { animation: none; width: 100%; opacity: .5; }
  *, dialog::backdrop { animation: none !important; transition: none !important; } }
@media (forced-colors: active) { .play { border: 1px solid ButtonText; }
  .voice button[aria-checked=true] { outline: 2px solid Highlight; }
  dialog .voices::before { background: Highlight; } dialog .voices label:has(input:checked) { color: HighlightText; }
  dialog .presets button[aria-checked=true] { outline: 2px solid Highlight; }
  dialog .stepper .ico { border-color: ButtonText; } dialog kbd { border-color: CanvasText; color: CanvasText; }
  dialog .how .play-key { border: 1px solid ButtonText; } }`;

const ICON = {
  play: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9.5-5.5z"/></svg>',
  pause: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z"/></svg>',
  minus: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 7h10v2H3z"/></svg>',
  plus: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3h2v4h4v2H9v4H7V9H3V7h4z"/></svg>',
  close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.7 2.3 8 6.6l4.3-4.3 1.4 1.4L9.4 8l4.3 4.3-1.4 1.4L8 9.4l-4.3 4.3-1.4-1.4L6.6 8 2.3 3.7z"/></svg>',
  settings: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3.3h-4l-.4 2.6a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.6 7.6 0 0 0 0 2l-2.2 1.6 2 3.5 2.5-1a7.4 7.4 0 0 0 1.7 1l.4 2.6h4l.4-2.6a7.4 7.4 0 0 0 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" transform="translate(-1 0)"/></svg>',
};
const CONTROLS = ["voice", "speed", "settings"];
const list = (v: string | null) => new Set((v || "").split(/[\s,]+/).filter((x) => CONTROLS.includes(x)));

type ReaderState = "idle" | "loading" | "playing" | "paused";
type Control = (typeof CONTROLS)[number];
// timers kept per element: a block's flash, a control's leave animation
const flashTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
const leaveTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

class TTSReader extends HTMLElement {
  state: ReaderState = "idle";
  run = 0;
  active: string[] = [];
  position = 0;                     // sentence that is sounding (or next to sound)
  stats: {seconds: number; computeMs: number; firstAudioMs: number | null} = {seconds: 0, computeMs: 0, firstAudioMs: null};
  voice = 1;
  speed = 1;                        // shown value
  hover = false;
  focused = false;
  hoverOff?: ReturnType<typeof setTimeout>;
  sentences?: Sentence[];
  marked?: Set<Element>;
  current?: Element | null;
  playInner?: string;
  statusText: string | null = null;
  statusKind: string | null = null;
  warm = false;
  stale = false;
  player?: Player;
  timer?: ReturnType<typeof setInterval>;
  statusKey?: string;
  // files
  cacheInfo: {state: CacheState["state"]; bytes: number; total: number} | null = null;
  filling: Promise<void> | null = null;
  fillControl: AbortController | null = null;
  priority: RequestPriority = "auto";
  dlProgress?: {loaded: number; total: number};
  barShown = false;
  preloadPlanned = false;
  preloadInfo?: {preload: boolean; reason: string};
  watchingConnection = false;
  onKey?: (e: KeyboardEvent) => void;
  onClick?: (e: MouseEvent) => void;
  onPointer?: () => void;

  /** An element in the shadow root (there always is one). */
  $<E extends Element = HTMLElement>(selector: string): E { return this.shadowRoot!.querySelector<E>(selector)!; }

  get t() { return TEXT[this.lang === "en" ? "en" : "de"]; }
  get lang() { return (this.getAttribute("lang") || document.documentElement.lang || "de").startsWith("en") ? "en" : "de"; }
  /** The dictionary attribute: absent = DICTIONARIES; "none" (or "off") = none. */
  get dictionaries() {
    const a = this.getAttribute("dictionary");
    return a === null ? DICTIONARIES : OFF.test(a) || /^\s*none\s*$/i.test(a) ? "" : a;
  }
  get useVocos() { return !OFF.test(this.getAttribute("vocos") ?? ""); }
  get useHighlight() { return !OFF.test(this.getAttribute("highlight") ?? ""); }
  get useKeys() { return !OFF.test(this.getAttribute("keys") ?? ""); }
  get useClick() { return !OFF.test(this.getAttribute("click") ?? ""); }
  /** The note attribute: "always" (also absent, "on", "true"), "active", or "off" (also "false", "0", "no"). */
  get noteMode() {
    const v = (this.getAttribute("note") ?? "").trim().toLowerCase();
    return OFF.test(v) ? "off" : v === "active" ? "active" : "always";
  }
  get engaged() { return this.reading || !!this.hover || !!this.focused; }   // "while active" for active-controls
  get reading() { return this.state === "loading" || this.state === "playing" || this.state === "paused"; }
  speedText(s = this.speed) { return s.toLocaleString(this.lang, {minimumFractionDigits: 1, maximumFractionDigits: 1}) + "×"; }
  /** The nearest tempo the widget offers (shown value). */
  static snap(speed: number) { return SPEEDS.reduce((a, b) => (Math.abs(b - speed) < Math.abs(a - speed) ? b : a)); }

  connectedCallback() {
    if (this.shadowRoot) return;
    const saved: {voice?: number; speed?: number} = (() => { try { return JSON.parse(localStorage.getItem(STORE) || "{}"); } catch { return {}; } })();
    const voiceAttr = (this.getAttribute("voice") || "").toLowerCase();
    this.voice = saved.voice ?? (/^(f|female|w|weiblich|0)/.test(voiceAttr) ? 0 : 1);     // default: male
    this.speed = TTSReader.snap(Number(saved.speed ?? this.getAttribute("speed") ?? 1) || 1);   // shown value
    const t = this.t;
    const root = this.attachShadow({mode: "open"});
    root.innerHTML = `<style>${CSS_TEXT}</style>
      <div class="bar" role="group" aria-label="${t.region}">
        <button class="play" part="play" aria-describedby="hint"></button>
        <span class="voice" role="radiogroup" aria-label="${t.voice}" hidden>
          <button role="radio" data-v="0" aria-label="${t.female}" title="${t.female}">${t.f}</button>
          <button role="radio" data-v="1" aria-label="${t.male}" title="${t.male}">${t.m}</button>
        </span>
        <span class="speed" role="group" aria-label="${t.speed}" hidden>
          <button class="slower" aria-label="${t.slower}" title="${t.slower}">${ICON.minus}</button>
          <output aria-live="polite"></output>
          <button class="faster" aria-label="${t.faster}" title="${t.faster}">${ICON.plus}</button>
        </span>
        <button class="settings" part="settings" aria-label="${t.settings}" title="${t.settings}" aria-haspopup="dialog" hidden>${ICON.settings}</button>
        <span class="progress" hidden></span>
      </div>
      <span class="dl" part="download" role="progressbar" aria-label="${t.dlLabel}" aria-valuemin="0" aria-valuemax="100" hidden><span></span></span>
      <small class="note" part="note">${t.idle}</small>
      <span class="sr" role="status" aria-live="polite"></span>
      <span class="sr" id="hint"></span>
      <dialog part="dialog" aria-labelledby="title">
        <form method="dialog">
          <header><h2 id="title">${t.settingsTitle}</h2>
            <button class="close" value="close" aria-label="${t.close}" title="${t.close}">${ICON.close}</button></header>
          <fieldset><legend>${t.voice}</legend><span class="voices">
            <label><input type="radio" name="voice" value="0"><span>${t.voices[0]}</span></label>
            <label><input type="radio" name="voice" value="1"><span>${t.voices[1]}</span></label></span></fieldset>
          <fieldset class="tempo"><legend id="tempo">${t.speed}</legend>
            <div class="stepper">
              <button type="button" data-step="-1" tabindex="-1"><span class="ico">${ICON.minus}</span>${t.slower}</button>
              <span class="value" role="spinbutton" tabindex="0" aria-labelledby="tempo" aria-valuemin="${SPEEDS[0]}"
                aria-valuemax="${SPEEDS.at(-1)}"><b></b><small></small></span>
              <button type="button" data-step="1" tabindex="-1"><span class="ico">${ICON.plus}</span>${t.faster}</button>
            </div>
            <div class="presets" role="radiogroup" aria-label="${t.presets}">${PRESETS.map((s, i) =>
              `<button type="button" role="radio" data-speed="${s}" title="${this.speedText(s)}">${t.presetNames[i]}</button>`).join("")}</div>
            <span class="sr tempo-live" aria-live="polite"></span>
            <p class="saved">${t.howSaved}</p>
          </fieldset>
          <h3>${t.howTitle}</h3><table class="how"></table>
          <p class="about">${t.about}</p>
          <p class="about credit">${t.credit}</p>
        </form>
      </dialog>`;
    this.$(".play").onclick = () => this.toggle();
    for (const b of root.querySelectorAll<HTMLElement>(".voice button")) b.onclick = () => this.setVoice(Number(b.dataset.v));
    // radio groups made of buttons (voices in the bar, tempo presets): arrow keys choose the next one and move the focus
    const arrows = (group: HTMLElement, choose: (b: HTMLElement) => void) => group.addEventListener("keydown", (e) => {
      const steps: Record<string, number | undefined> = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1};
      const step = steps[e.key];
      if (!step) return;
      e.preventDefault();
      const items = [...group.querySelectorAll<HTMLElement>("[role=radio]")], k = items.indexOf(e.target as HTMLElement);
      const next = items[(k + step + items.length) % items.length];
      choose(next); this.render(); next.focus();
    });
    arrows(this.$(".voice"), (b) => this.setVoice(Number(b.dataset.v)));
    this.$(".slower").onclick = () => this.stepSpeed(-1);
    this.$(".faster").onclick = () => this.stepSpeed(1);
    this.$(".speed").onkeydown = (e) => {
      const steps: Record<string, number | undefined> = {ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1};
      const step = steps[e.key];
      if (step) { e.preventDefault(); this.stepSpeed(step); }
    };
    const dialog = this.$<HTMLDialogElement>("dialog"), form = dialog.querySelector("form")!;
    this.$(".settings").onclick = () => { this.render(); dialog.classList.remove("closing"); dialog.showModal(); };
    // closing animates out first (close button, Esc, a click on the backdrop)
    const close = () => {
      if (!dialog.open || dialog.classList.contains("closing")) return;
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) { dialog.close(); return; }
      dialog.classList.add("closing");
      setTimeout(() => { dialog.close(); dialog.classList.remove("closing"); }, 160);
    };
    dialog.onclick = (e) => { if (e.target === dialog) close(); };
    dialog.oncancel = (e) => { e.preventDefault(); close(); };
    form.onsubmit = (e) => { e.preventDefault(); close(); };
    form.oninput = (e) => { const input = e.target as HTMLInputElement; if (input.name === "voice") this.setVoice(Number(input.value)); };
    // tempo: the buttons and presets announce the new value; the spinbutton is read out by itself
    const announce = () => { dialog.querySelector(".tempo-live")!.textContent = this.speedValueText(); };
    for (const b of dialog.querySelectorAll<HTMLElement>("[data-step]")) b.onclick = () => { this.stepSpeed(Number(b.dataset.step)); announce(); };
    const presets = dialog.querySelector<HTMLElement>(".presets")!;
    for (const b of presets.querySelectorAll<HTMLElement>("button")) b.onclick = () => { this.setSpeed(Number(b.dataset.speed)); announce(); };
    arrows(presets, (b) => this.setSpeed(Number(b.dataset.speed)));
    dialog.querySelector<HTMLElement>(".value")!.onkeydown = (e) => {
      const k = SPEEDS.indexOf(this.speed);
      const keys: Record<string, number | undefined> = {ArrowUp: k + 1, ArrowRight: k + 1, ArrowDown: k - 1, ArrowLeft: k - 1, PageUp: k + 3, PageDown: k - 3,
        Home: 0, End: SPEEDS.length - 1};
      const to = keys[e.key];
      if (to === undefined) return;
      e.preventDefault();
      this.setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, to))]);
    };
    // "while active": reading, the pointer over the widget (mouse or pen; touch has no hover) or the focus inside it.
    // The pointer leaving waits a moment, so a pass over the edge does not make the controls flicker.
    this.addEventListener("pointerenter", (e) => {
      if (e.pointerType === "touch") return;
      clearTimeout(this.hoverOff); if (!this.hover) { this.hover = true; this.render(); }
    });
    this.addEventListener("pointerleave", (e) => {
      if (e.pointerType === "touch") return;
      clearTimeout(this.hoverOff); this.hoverOff = setTimeout(() => { this.hover = false; this.render(); }, 300);
    });
    this.addEventListener("focusin", () => { if (!this.focused) { this.focused = true; this.render(); } });
    this.addEventListener("focusout", () => setTimeout(() => {
      const now = this.matches(":focus-within");
      if (now !== this.focused) { this.focused = now; this.render(); }
    }));
    this.render();
    this.listen();
    this.schedulePreload();
  }

  // ------------------------------------------------ files: cache state, download bar, preload
  get base() { return new URL(this.getAttribute("base") || HERE.href, document.baseURI).href.replace(/\/?$/, "/"); }
  get preloadMode(): "off" | "auto" | "always" { const m = (this.getAttribute("preload") || "off").toLowerCase(); return m === "auto" || m === "always" ? m : "off"; }

  /** The files this reader's load downloads (depends on vocos, ep, dictionary; WebGPU is asked once). */
  async files() {
    const gpu = await usesWebGPU(this.getAttribute("ep") || "auto");
    return plan({vocos: this.useVocos, gpu, dictionary: this.dictionaries});
  }

  /** reader.cached: {state: "none" | "partial" | "all", bytes, total} (bytes in the Cache API). null until known: with
   *  preload off nothing is asked before the first click; await reader.checkCache() asks now (it reads the 1 KB size
   *  list and the Cache API, downloads nothing). */
  get cached() { return this.cacheInfo ? {state: this.cacheInfo.state, bytes: this.cacheInfo.bytes, total: this.cacheInfo.total} : null; }
  async checkCache() {
    this.cacheInfo = await cacheState(this.base, await this.files());
    return this.cached;
  }

  /** reader.preload(): downloads the voice into the cache now (no worker, no model start). Resolves when all is cached. */
  preload() { return this.download("auto"); }

  // One download at a time per reader. priority: "low" for a quiet preload; a click raises it to "high" for the files
  // still to come. Progress goes to the tts-progress event and, once shown, to the bar.
  download(priority: RequestPriority): Promise<void> {
    if (this.filling) { if (priority !== "low") this.priority = priority; return this.filling; }
    if (!globalThis.caches) return Promise.resolve();
    this.priority = priority;
    const controller = this.fillControl = new AbortController();
    this.filling = (async () => {
      await fill(this.base, await this.files(), {priority: () => this.priority, signal: controller.signal,
        onProgress: (p) => this.onDownload(p)});
    })().finally(() => { if (this.fillControl === controller) { this.filling = null; this.fillControl = null; } });
    return this.filling;
  }

  onDownload({loaded, total, done}: Progress) {
    this.dlProgress = {loaded, total};
    this.cacheInfo = {...this.cacheInfo, bytes: loaded, total, state: done ? "all" : loaded ? "partial" : "none"};
    this.dispatchEvent(new CustomEvent("tts-progress", {detail: {loaded, total, done}, bubbles: true, composed: true}));
    if (this.barShown) this.showBar();
  }

  showBar() {
    const bar = this.$(".dl"), {loaded = 0, total = 0} = this.dlProgress ?? {};
    const pct = total ? Math.min(100, Math.floor(100 * loaded / total)) : 0;
    bar.hidden = false;
    (bar.firstElementChild as HTMLElement).style.width = pct + "%";
    bar.setAttribute("aria-valuenow", String(pct));
    const text = this.t.dl(mb(loaded), mb(total));
    bar.setAttribute("aria-valuetext", text);
    this.setStatus(text);
  }

  hideBar() { this.barShown = false; this.$(".dl").hidden = true; }

  // preload="always" | "auto": once the page is loaded and idle, quietly (low priority, no bar, no worker)
  schedulePreload() {
    if (this.preloadMode === "off" || this.preloadPlanned) return;
    this.preloadPlanned = true;
    const idle = () => (window.requestIdleCallback ?? ((f: () => void, _options?: IdleRequestOptions) => setTimeout(f, 1500)))(() => this.quietPreload(), {timeout: 5000});
    document.readyState === "complete" ? idle() : addEventListener("load", idle, {once: true});
  }

  quietPreload() {
    this.preloadPlanned = false;
    this.checkCache().catch(() => {});
    this.preloadInfo = preloadDecision(this.preloadMode);
    this.dispatchEvent(new CustomEvent("tts-preload", {detail: this.preloadInfo, bubbles: true, composed: true}));
    if (!this.preloadInfo.preload) return;
    this.download("low").catch(() => {});
    // the connection turns metered or slow (or Save-Data goes on): stop; what is cached stays
    const c = navigator.connection;
    if (c && !this.watchingConnection) {
      this.watchingConnection = true;
      c.addEventListener("change", () => {
        if (!this.filling || this.priority !== "low") return;
        const now = preloadDecision(this.preloadMode);
        if (!now.preload) { this.preloadInfo = now; this.fillControl?.abort(); }
      });
    }
  }

  disconnectedCallback() {
    if (!this.shadowRoot) return;
    this.stop();
    document.removeEventListener("keydown", this.onKey!);
    document.removeEventListener("click", this.onClick!);
    document.removeEventListener("pointermove", this.onPointer!);
    this.markBlocks([]);
  }

  // Tab / Shift+Tab / Esc while reading, click or tap on the text while reading: listeners on the document, so they work
  // wherever the focus is. Bubble phase: an event the page has handled (preventDefault) is left alone.
  listen() {
    this.onKey ??= (e: KeyboardEvent) => {
      if (!this.useKeys || !this.reading || this.$<HTMLDialogElement>("dialog").open || e.defaultPrevented || e.isComposing ||
        e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "Escape") { this.stop(); return; }
      if (e.key !== "Tab" || editable(e.target)) return;
      e.preventDefault();
      document.documentElement.setAttribute("data-tts-reader-keys", "");
      this.skip(e.shiftKey ? -1 : 1);
    };
    this.onClick ??= (e: MouseEvent) => {
      if (!this.useClick || !this.reading || e.defaultPrevented || e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!(e.target instanceof Element) || e.target.closest(INTERACTIVE)) return;
      if (getSelection()?.isCollapsed === false) return;               // a drag that selected text
      const list = collectSentences(findRoot(this.getAttribute("selector") || "article, main, body"), this.getAttribute("exclude") || "");
      const i = sentenceAt(list, e.target, e.clientX, e.clientY);
      if (i < 0) return;
      let start = i;                                         // the clicked paragraph, from its first sentence
      while (start > 0 && !list[start].first) start--;
      this.read(start);
    };
    // the keyboard outline on the current paragraph goes once the pointer moves
    this.onPointer ??= () => document.documentElement.removeAttribute("data-tts-reader-keys");
    document.addEventListener("keydown", this.onKey);
    document.addEventListener("click", this.onClick);
    document.addEventListener("pointermove", this.onPointer, {passive: true});
  }

  /** Paragraph jump: +1 to the start of the next block, -1 to the start of the previous one. */
  skip(step: number) {
    const s = this.sentences;
    if (!s?.length) return;
    let i = Math.min(this.position, s.length - 1);
    while (i > 0 && !s[i].first) i--;                        // start of the current block
    if (step > 0) { do i++; while (i < s.length && !s[i].first); if (i >= s.length) { this.flash(s[i - 1]?.block); return; } }
    else { i = Math.max(0, i - 1); while (i > 0 && !s[i].first) i--; }
    this.read(i, {flash: true});
  }

  // data-tts-reader-block on the blocks being read (hover outline, cursor), removed from the ones before
  markBlocks(list: Sentence[]) {
    const now = new Set(list.map((s) => s.block));
    for (const b of this.marked ?? []) if (!now.has(b)) b.removeAttribute("data-tts-reader-block");
    for (const b of now) b.setAttribute("data-tts-reader-block", "");
    this.marked = now;
  }

  // data-tts-reader-current on the paragraph being read
  setCurrent(block: Element | null) {
    if (this.current === block) return;
    this.current?.removeAttribute("data-tts-reader-current");
    block?.setAttribute("data-tts-reader-current", "");
    this.current = block;
  }

  // a short flash of the paragraph a key jumped to (none with reduced motion: the outline stays)
  flash(block: Element | undefined) {
    if (!block || !this.useHighlight) return;
    block.removeAttribute("data-tts-reader-flash");
    void (block as HTMLElement).offsetWidth;                 // restart the animation
    block.setAttribute("data-tts-reader-flash", "");
    clearTimeout(flashTimers.get(block));
    flashTimers.set(block, setTimeout(() => block.removeAttribute("data-tts-reader-flash"), 900));
  }

  render() {
    const t = this.t, play = this.$(".play");
    // a jump while reading keeps the pause button; "loading" shows only while the models load
    const busy = this.state === "loading" && !this.warm;
    const sounding = this.state === "playing" || this.state === "loading";
    const label = this.state === "paused" ? t.resume : sounding ? (busy ? t.loading + "…" : t.pause) : t.play;
    let icon = !OFF.test(this.getAttribute("icon") ?? ""), text = !OFF.test(this.getAttribute("label") ?? "");
    if (!icon && !text) icon = true;
    // only when it changes: a render on focus or hover between mousedown and mouseup must not replace the element
    // being pressed, or the browser drops the click
    const inner = (icon ? (sounding ? ICON.pause : ICON.play) : "") + (text ? `<span>${label}</span>` : "");
    if (inner !== this.playInner) { play.innerHTML = inner; this.playInner = inner; }
    play.classList.toggle("icon-only", !text);
    play.classList.toggle("label-only", !icon);
    play.setAttribute("aria-label", label);
    play.title = text ? "" : label;
    // controls: shown always (controls) or once reading (active-controls)
    // default: none from the start, all three while reading
    const always = list(this.getAttribute("controls"));
    const later: Set<Control> = this.hasAttribute("active-controls") ? list(this.getAttribute("active-controls"))
      : new Set(CONTROLS.filter((c) => !always.has(c)));
    for (const name of CONTROLS) {
      const el = this.$("." + name), show = always.has(name) || (later.has(name) && this.engaged);
      const animate = !always.has(name);
      if (show) {
        clearTimeout(leaveTimers.get(el)); el.classList.remove("leave");
        if (el.hidden) { el.hidden = false; if (animate) el.classList.add("reveal"); }
      } else if (!el.hidden && !el.classList.contains("leave")) {
        if (!animate) { el.hidden = true; continue; }
        el.classList.remove("reveal"); el.classList.add("leave");
        leaveTimers.set(el, setTimeout(() => { el.hidden = true; el.classList.remove("leave"); }, 180));
      }
      el.onanimationend = () => el.classList.remove("reveal");
    }
    for (const b of this.shadowRoot!.querySelectorAll<HTMLElement>(".voice button")) {
      const on = Number(b.dataset.v) === this.voice;
      b.setAttribute("aria-checked", String(on)); b.tabIndex = on ? 0 : -1;
    }
    const k = SPEEDS.indexOf(this.speed);
    this.$(".speed output").textContent = this.speedText();
    this.$<HTMLButtonElement>(".slower").disabled = k === 0;
    this.$<HTMLButtonElement>(".faster").disabled = k === SPEEDS.length - 1;
    this.showStatus();
    // the dialog
    const form = this.$<HTMLFormElement>("dialog form");
    for (const r of form.querySelectorAll<HTMLInputElement>("input[name=voice]")) r.checked = Number(r.value) === this.voice;
    const value = form.querySelector(".value")!;
    value.querySelector("b")!.textContent = this.speedText();
    value.querySelector("small")!.textContent = this.speed === 1 ? t.normal : "";
    value.setAttribute("aria-valuenow", String(this.speed));
    value.setAttribute("aria-valuetext", this.speedValueText());
    form.querySelector<HTMLButtonElement>("[data-step='-1']")!.disabled = k === 0;
    form.querySelector<HTMLButtonElement>("[data-step='1']")!.disabled = k === SPEEDS.length - 1;
    const presets = [...form.querySelectorAll<HTMLButtonElement>(".presets button")];
    for (const b of presets) { const on = Number(b.dataset.speed) === this.speed; b.setAttribute("aria-checked", String(on)); b.tabIndex = on ? 0 : -1; }
    if (!presets.some((b) => b.tabIndex === 0)) presets[0].tabIndex = 0;
    // the play button, then what works while reading (touch devices: the tap first, the keys below)
    const row = ([key, what]: string[]) => `<tr><th scope="row">${key}</th><td>${what}</td></tr>`;
    const touch = matchMedia("(pointer: coarse) and (hover: none)").matches;
    const keys = this.useKeys ? t.howKeys : [], click = this.useClick ? [t.howClick] : [];
    const during = touch ? [...click, ...keys] : [...keys, ...click];
    form.querySelector(".how")!.innerHTML =
      `<tbody>${row([`<span class="play-key">${ICON.play}${t.howPlay[0]}</span>`, t.howPlay[1]])}</tbody>` +
      (during.length ? `<tbody><tr><th scope="rowgroup" colspan="2" class="group">${t.howWhile}</th></tr>${during.map(row).join("")}</tbody>` : "");
    this.$("#hint").textContent = [this.useKeys && t.keys, this.useClick && t.click].filter(Boolean).join(" ");
    const active = this.reading && this.useClick && this.useHighlight;
    if (active || this.reading) addPageStyle();
    document.documentElement.toggleAttribute("data-tts-reader-active", active);
  }

  say(text: string) { this.$(".sr").textContent = text; }
  speedValueText() { return this.speedText() + (this.speed === 1 ? ", " + this.t.normal : ""); }

  // The line under the bar: "Synthetische Stimme", or while loading the download / start status, or an error.
  // note="off" hides it except while it shows a status or an error.
  setStatus(text: string | null, kind = "status") { this.statusText = text; this.statusKind = text ? kind : null; this.showStatus(); }
  showStatus() {
    const note = this.$(".note");
    note.textContent = this.statusText ?? (this.reading ? this.t.note : this.t.idle);
    note.className = "note" + (this.statusKind ? " " + this.statusKind : "");
    // a status (download, start, error) always shows; "active" keeps the line's space while hidden, so nothing moves
    const mode = this.noteMode, shown = !!this.statusText || mode === "always" || mode === "active" && this.engaged;
    note.hidden = !shown && mode === "off";
    note.style.visibility = shown || mode === "off" ? "" : "hidden";
  }
  save() { try { localStorage.setItem(STORE, JSON.stringify({voice: this.voice, speed: this.speed})); } catch {} }

  progress(value: number | true | null) {        // null: hidden, true: busy, 0..1: share done
    const bar = this.$(".progress");
    bar.hidden = value === null;
    bar.classList.toggle("busy", value === true);
    bar.style.width = typeof value === "number" ? `${Math.round(100 * value)}%` : "";
  }

  // accent, melody and pitch in effect: the attribute, else the voice's default
  get tuningDefaults() { return TUNING[this.voice] ?? TUNING[1]; }
  get tuning() {
    const d = this.tuningDefaults;
    const number = (name: keyof typeof d, min: number, max: number) => Math.min(max, Math.max(min, Number(this.getAttribute(name) ?? d[name])));
    return {accent: number("accent", 0, 1.6), melody: number("melody", 0.2, 1.5), pitch: number("pitch", -6, 6)};
  }
  static observedAttributes = ["accent", "melody", "pitch", "keys", "click", "highlight", "icon", "label", "note", "controls", "active-controls", "preload"];
  attributeChangedCallback(name: string, before: string | null, now: string | null) {
    if (before === now || !this.shadowRoot) return;
    if (name === "preload") { this.schedulePreload(); return; }
    if (name === "highlight" && !this.useHighlight) { markSentence(null); this.setCurrent(null); }
    if (["accent", "melody", "pitch"].includes(name)) this.restart(); else this.render();
  }

  setVoice(v: number) {
    if (v === this.voice) return;
    this.voice = v; this.save(); this.render();
    this.restart();
  }

  /** setSpeed(shown tempo): snapped to the tempos on offer (0.7 .. 1.6). */
  setSpeed(s: number) {
    if (!Number.isFinite(Number(s))) { this.render(); return; }
    s = TTSReader.snap(Number(s));
    if (s === this.speed) { this.render(); return; }
    this.speed = s; this.save(); this.render();
    this.restart();
  }

  stepSpeed(step: number) { this.setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, SPEEDS.indexOf(this.speed) + step))]); }

  // Voice or speed changed: what is queued was made with the old one, so read again from the sentence that sounds now.
  restart() {
    if (this.state === "playing") this.read(this.position);
    else if (this.state === "paused") this.stale = true;
  }

  async toggle() {
    if (this.state === "playing" || this.state === "loading") { this.pause(); return; }
    if (this.state === "paused") {
      if (this.stale) { this.stale = false; await this.player?.resume(); this.read(this.position); }
      else { await this.player?.resume(); this.state = "playing"; this.render(); }
      return;
    }
    this.read(0);
  }

  pause() {
    if (this.state === "loading" && !this.warm) { this.stop(); return; }
    this.player?.pause();
    this.state = "paused"; this.render();
  }

  // cancels what is queued, without touching state, highlight or buttons (a jump goes on from here)
  halt() {
    const e = shared;
    for (const id of this.active) { e?.post({type: "cancel", id}); e?.handlers.delete(id); }
    this.active = [];
    this.run++;
    clearInterval(this.timer);
    this.player?.stop();
  }

  stop() {
    this.halt();
    if (this.barShown) { this.fillControl?.abort(); this.hideBar(); }   // a download the user started stops with them
    this.progress(null);
    markSentence(null);
    this.setCurrent(null);
    document.documentElement.removeAttribute("data-tts-reader-keys");
    if (this.statusKind !== "error") this.statusText = this.statusKind = null;
    this.state = "idle"; this.render();
  }

  get loadedHere() {
    const l = shared?.loaded;
    return !!l && (!!l.vocos || !this.useVocos);
  }

  load(): Promise<LoadInfo> {
    const e = engine();
    if (e.loading && e.loaded && (e.loaded.vocos || !this.useVocos)) return e.loading;
    if (e.loading && !e.loaded) return e.loading;
    e.handlers.set("ready", {});
    e.loading = new Promise((resolve, reject) => {
      e.handlers.set("ready", {ready: (d) => { e.loaded = d.info; resolve(d.info); }, error: (d) => { e.loading = null; reject(new Error(d.message)); }});
      const base = this.base, ep = (this.getAttribute("ep") || "auto") as BackendChoice;
      lexicon(this.getAttribute("lexicon")).then((lexicon) =>
        e.post({type: "load", base, vocos: this.useVocos, ep, vocosEp: ep, lexicon,
          dictionary: this.dictionaries || null}));
    });
    return e.loading;
  }

  /** Reads the page from sentence `from`, streaming: sentences go to the worker while less than 30 s are queued.
   *  A jump while reading (keys, click, voice or speed change) keeps the buttons as they are and moves the highlight
   *  at once, so nothing blinks. */
  async read(from: number, {flash = false}: {flash?: boolean} = {}) {
    const clicked = performance.now();
    this.halt();
    const myRun = this.run;
    this.warm = this.loadedHere;
    if (this.statusKind === "error") this.setStatus(null);
    this.state = "loading"; this.render();
    this.player ??= new Player(24000);
    await this.player.unlock();
    if (this.run !== myRun) return;
    this.sentences = collectSentences(findRoot(this.getAttribute("selector") || "article, main, body"), this.getAttribute("exclude") || "");
    if (!this.sentences.length) { this.stop(); this.say(this.t.nothing); this.setStatus(this.t.nothing, "error"); return; }
    this.markBlocks(this.sentences);
    if (from >= this.sentences.length) from = 0;
    this.position = from;
    if (this.useHighlight) {
      markSentence(this.sentences[from].range);
      this.setCurrent(this.sentences[from].block);
      if (flash) this.flash(this.sentences[from].block);
    }
    const e = engine();
    // download progress over all files that are downloading (cached files send none)
    const files = new Map<string, [number, number]>();
    e.handlers.set(this.statusKey ??= "status-" + Math.random(), {status: (d) => {
      if (this.run !== myRun || this.state !== "loading" || this.warm) return;
      if (d.total) {
        files.set(d.text, [Math.min(d.received ?? 0, d.total), d.total]);
        let got = 0, all = 0;
        for (const [r, t] of files.values()) { got += r; all += t; }
        this.progress(got / all);
        this.setStatus(`${this.t.download} ${Math.floor(100 * got / all)} %`);
      } else { this.progress(true); this.setStatus(this.t.starting); }
    }});
    this.setStatus(this.warm ? null : this.t.starting);
    if (!this.warm) { this.progress(true); this.say(this.t.loading); }
    // First the files into the cache, with the bar (none if all is cached: no flash). An interrupted download keeps
    // what it finished; the next click goes on from there.
    if (!this.warm && globalThis.caches) {
      let state: TTSReader["cached"] = null;
      try { state = this.filling ? null : await this.checkCache(); } catch {}
      if (this.run !== myRun) return;
      if (this.filling || (state && state.state !== "all")) {
        this.dlProgress = this.filling ? this.dlProgress : {loaded: state!.bytes, total: state!.total};
        this.barShown = true; this.progress(null); this.showBar();
        this.say(this.t.dlStart(mb(this.dlProgress?.total ?? 0)));
        try { await this.download("high"); } catch {
          if (this.run !== myRun) return;
          const {loaded = 0, total = 0} = this.dlProgress ?? {};
          this.stop();
          const text = this.t.dlFailed(mb(loaded), mb(total));
          this.say(text); this.setStatus(text, "error");
          return;
        }
        if (this.run !== myRun) return;
        this.hideBar(); this.say(this.t.dlDone);
        this.progress(true); this.setStatus(this.t.starting);
      }
    }
    try { await this.load(); } catch (err) {
      if (this.run === myRun) {
        this.stop();
        const message = (err as Error).message;
        this.say(`${this.t.error}: ${message}`); this.setStatus(`${this.t.error}: ${message}`, "error");
      }
      return;
    }
    if (this.run !== myRun) return;
    if (!this.warm) { this.progress(true); this.setStatus(this.t.first); }
    const options = {voice: this.voice, speed: this.speed * BASE_SPEED, vocos: this.useVocos, ...this.tuning};
    let sent = from, finished = from, inFlight = 0;
    const sentences = this.sentences, total = sentences.length, player = this.player;
    const end = () => {
      if (this.run === myRun && finished === total && !player.playing) {
        this.stop(); this.position = 0;
      }
    };
    const send = (i: number) => {
      const id = `tts-reader-${++e.seq}`;
      inFlight++;
      this.active.push(id);
      const done = () => { inFlight--; finished++; e.handlers.delete(id); this.active = this.active.filter((x) => x !== id); pump(); end(); };
      e.handlers.set(id, {
        chunk: (d) => {
          if (this.run !== myRun) return;
          if (this.stats.firstAudioMs === null || i === from && d.index === 0) this.stats.firstAudioMs = performance.now() - clicked;
          this.stats.seconds += d.stats.seconds;
          this.stats.computeMs += d.stats.phonemizeMs + d.stats.modelMs + d.stats.vocosMs;
          const s = sentences[i];
          const gap = d.index > 0 ? d.gap ?? 0 : i === from ? 0 : s.first ? 0.35 : SENTENCE_GAP;
          player.enqueue(d.audio, {gap, onStart: () => {
            if (this.run !== myRun) return;
            this.position = i;
            if (this.state === "loading") { this.state = "playing"; this.warm = true; this.progress(null); this.setStatus(null); this.render(); this.say(""); }
            if (this.useHighlight && d.index === 0) { markSentence(s.range); this.setCurrent(s.block); }
          }, onEnd: end});
        },
        done, error: done,
      });
      e.post({type: "speak", id, text: speakable(sentences[i].text), ...options});
    };
    const pump = () => {
      while (this.run === myRun && sent < total && inFlight < 2 && player.next - player.ctx!.currentTime < AHEAD_SECONDS) send(sent++);
    };
    this.timer = setInterval(() => { if (this.run !== myRun) clearInterval(this.timer); else { pump(); end(); } }, 500);
    pump();
  }
}

if (!customElements.get("tts-reader")) customElements.define("tts-reader", TTSReader);
