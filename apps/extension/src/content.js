// Content script, injected into the active tab on the first click on the toolbar button (background.js). It puts
// web/src/tts-reader.ts's element in a corner of the page and has it read the page's main text. build.sh bundles this
// file with tts-reader.ts and what it imports (web/src, core/src; untouched), player.js and shim.js from here.

import { collectSentences } from "../../web/src/tts-reader.ts";
import { api, defined, storageReady, hostEvents, ask } from "./shim.js";

const ROOT = "data-tts-reader-root";
const SKIP = "nav,aside,footer,header,form,figure,figcaption,table,script,style,noscript,button,[role=navigation]," +
  "[role=complementary],[aria-hidden=true],.references,.mw-editsection,[data-tts=off]";   // data-tts="off": the widget's own marker

let box = null, reader = null, note = null;
const message = (text) => { if (note) { note.textContent = text; note.style.setProperty("display", text ? "block" : "none", "important"); } };

// ---------------------------------------------------------------- what to read
const length = (e) => e.textContent.replace(/\s+/g, " ").trim().length;

/** The page's main text: the article / main element that holds most of the paragraph text, else the element whose
 *  own paragraphs are the longest (as the read-page mode of web/app.js does). */
function mainContent() {
  const paragraphs = [...document.querySelectorAll("p")].filter((p) => !p.closest(SKIP) && p.getClientRects().length);
  const score = (e) => paragraphs.reduce((n, p) => n + (e.contains(p) ? length(p) : 0), 0);
  const marked = [...document.querySelectorAll("article,main,[role=main]")].map((e) => [e, score(e)]);
  const best = Math.max(0, ...marked.map(([, n]) => n));
  const total = paragraphs.reduce((n, p) => n + length(p), 0);
  if (best >= 200 || best > 0 && best >= 0.5 * total) {     // a short article still beats reading the whole body
    // Several qualify (main around article, a list of articles in main): the innermost one with most of the text.
    const good = marked.filter(([, n]) => n >= 0.6 * best).map(([e]) => e);
    return good.find((e) => !good.some((other) => other !== e && e.contains(other))) ?? good[0];
  }
  const sums = new Map();
  for (const p of paragraphs) sums.set(p.parentElement, (sums.get(p.parentElement) || 0) + length(p));
  const [parent, sum] = [...sums].sort((a, b) => b[1] - a[1])[0] ?? [];
  return sum >= 200 ? parent : document.body;
}

// ---------------------------------------------------------------- main text by a local AI model, checked by rules
// Where the browser has a language model on the device (Chrome's built-in one, asked in the host page: ai.js), it
// picks the main text's element from a short list of candidates; the pick is remembered per site as a CSS selector.
// Every pick, fresh or remembered, has to pass fits(); otherwise mainContent() above decides, as it does where there
// is no model.
const paragraphsOf = (e) => [...e.querySelectorAll("p")].filter((p) => !p.closest(SKIP) && p.getClientRects().length);
const textIn = (e) => paragraphsOf(e).reduce((n, p) => n + length(p), 0);
const linkShare = (e) => { const all = length(e); return all ? [...e.querySelectorAll("a")].reduce((n, a) => n + length(a), 0) / all : 1; };

/** A CSS selector that finds exactly this element on this page, built from its id or stable-looking classes; null if
 *  there is none short enough to keep. */
function selectorFor(e) {
  const stable = (name) => /^[a-z][\w-]*$/i.test(name) && !/\d{3,}|^(css|sc|jsx|svelte)-|__\w{5,}$/.test(name);
  const one = (el) => {
    if (el.id && stable(el.id)) return "#" + CSS.escape(el.id);
    const classes = [...el.classList].filter(stable).slice(0, 2).map((c) => "." + CSS.escape(c)).join("");
    const role = el.getAttribute("role") === "main" ? "[role=main]" : "";
    return el.tagName.toLowerCase() + classes + role;
  };
  let selector = one(e);
  for (let up = e.parentElement, depth = 0; depth < 3; up = up?.parentElement, depth++) {
    const found = document.querySelectorAll(selector);
    if (found.length === 1 && found[0] === e) return selector;
    if (!up || up === document.documentElement) break;
    selector = one(up) + " > " + selector;
  }
  return null;
}

/** Elements that could be the main text, largest paragraph text first: article / main, and every element whose
 *  paragraphs hold at least a quarter of the page's. Of a chain of nested ones with the same text, the innermost,
 *  and the innermost that still has the h1. */
function candidates() {
  const total = textIn(document.body), sums = new Map();
  for (const p of paragraphsOf(document.body)) for (let e = p.parentElement; e && e !== document.documentElement; e = e.parentElement)
    sums.set(e, (sums.get(e) || 0) + length(p));
  for (const e of document.querySelectorAll("article,main,[role=main]")) if (!sums.has(e)) sums.set(e, textIn(e));
  let list = [...sums].filter(([e, n]) => n >= 200 && n >= 0.25 * total && !e.closest(SKIP)).sort((a, b) => b[1] - a[1]);
  const titled = (e) => !!e.querySelector("h1");
  list = list.filter(([e, n]) => !list.some(([inner, m]) => inner !== e && e.contains(inner) && m >= 0.95 * n && titled(inner) === titled(e)));
  return list.slice(0, 8).map(([e, n]) => ({element: e, selector: selectorFor(e), tag: e.tagName.toLowerCase(), id: e.id || undefined,
    class: [...e.classList].slice(0, 4).join(" ") || undefined, role: e.getAttribute("role") || undefined, paragraphText: n,
    paragraphs: paragraphsOf(e).length, hasTitle: titled(e), headings: e.querySelectorAll("h1,h2,h3").length, linkShare: Math.round(100 * linkShare(e)) / 100,
    start: e.innerText.replace(/\s+/g, " ").trim().slice(0, 120)}));
}

/** The rules a pick has to pass: on the page and visible, not navigation, mostly text and not links, and no less than
 *  half the paragraph text the rule-based choice has. */
function fits(e, reference) {
  return !!e && e.isConnected && e.getClientRects().length > 0 && !e.closest(SKIP) && !e.matches(SKIP) &&
    textIn(e) >= 200 && textIn(e) >= 0.5 * textIn(reference) && linkShare(e) < 0.5;
}

/** The element to read and how it was found ("selection" aside): "remembered" | "model" | "rules". */
async function chooseRoot() {
  const rules = mainContent();
  const site = location.hostname, {selectors = {}} = await api.storage.local.get("selectors").catch(() => ({}));
  const forget = () => { delete selectors[site]; api.storage.local.set({selectors}).catch(() => {}); };
  if (selectors[site]) {
    let e = null;
    try { e = document.querySelector(selectors[site]); } catch {}
    if (fits(e, rules)) return {root: e, by: "remembered"};
    forget();
  }
  const list = candidates();
  if (list.length < 2) return {root: rules, by: "rules"};            // nothing to choose between
  const asked = ask("pick", {title: document.title, candidates: list.map(({element, selector, ...rest}, index) => ({index, ...rest}))})
    .then((answer) => {
      const pick = answer?.ok ? list[answer.index] : null;
      if (!pick || !fits(pick.element, rules)) return null;
      if (pick.selector) { selectors[site] = pick.selector; api.storage.local.set({selectors}).catch(() => {}); }
      return pick.element;
    }, () => null);
  // The model may need seconds to start: after 4 s the rules decide this time, the model's answer is kept for the next.
  const picked = await Promise.race([asked, new Promise((r) => setTimeout(r, 4000, undefined))]);
  return picked ? {root: picked, by: "model"} : {root: rules, by: "rules"};
}

/** Marks the element to read and returns the sentence to start at: the one the selection starts in, else 0. */
async function prepare() {
  const selection = getSelection();
  const selected = selection.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).cloneRange() : null;
  let {root, by} = await chooseRoot();
  if (selected && !root.contains(selected.startContainer)) { root = document.body; by = "selection"; }
  for (const e of document.querySelectorAll(`[${ROOT}]`)) e.removeAttribute(ROOT);
  root.setAttribute(ROOT, by);
  if (!selected) return 0;
  const at = collectSentences(root).findIndex((s) => s.range && s.range.compareBoundaryPoints(Range.START_TO_END, selected) > 0);
  return Math.max(0, at);
}

// ---------------------------------------------------------------- the control in the corner
function show() {
  box = document.createElement("div");
  // Styles as properties (CSSOM): no style sheet a page's CSP could refuse.
  const css = (e, rules) => { for (const [k, v] of Object.entries(rules)) e.style.setProperty(k, v, "important"); };
  css(box, {all: "initial", position: "fixed", right: "16px", bottom: "16px", "z-index": "2147483647"});
  const shadow = box.attachShadow({mode: "closed"});
  const panel = document.createElement("div");
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  css(panel, {display: "flex", "align-items": "flex-start", gap: "4px", padding: "8px 8px 6px", "border-radius": "22px",
    background: dark ? "#1c1c1e" : "#fff", "box-shadow": "0 4px 18px rgba(0,0,0,.28)", "color-scheme": dark ? "dark" : "light"});
  const close = document.createElement("button");
  close.textContent = "×";
  close.title = "Schließen";
  close.setAttribute("aria-label", "Vorlesen beenden und schließen");
  css(close, {all: "unset", cursor: "pointer", font: "18px/1 system-ui, sans-serif", width: "28px", height: "40px",
    "text-align": "center", color: dark ? "#a1a1a6" : "#6e6e73"});
  close.onclick = hide;

  reader = new defined["tts-reader"]();
  reader.setAttribute("selector", `[${ROOT}]`);
  reader.setAttribute("controls", "voice speed");           // play/pause, voice and speed from the start
  reader.setAttribute("dictionary", "models/wiktionary-frequent-de.dict models/anglicisms-de.json models/leo-at.json models/en-cmudict.dict");
  // Firefox (seen on macOS, Developer Edition 162): WebGPU is there, but ONNX Runtime's shaders do not compile on it ("Failed to create a WebGPU
  // compute pipeline ... no matching function for call to 'set_output_by_indices'"): WASM.
  if (api.runtime.getURL("").startsWith("moz-extension:")) reader.setAttribute("ep", "wasm");
  note = document.createElement("div");
  css(note, {display: "none", "max-width": "280px", margin: "0 0 6px", padding: "8px 12px", "border-radius": "12px", font: "13px/1.35 system-ui, sans-serif",
    background: dark ? "#3a2a00" : "#fff4ce", color: dark ? "#ffe8a3" : "#4a3800", "box-shadow": "0 4px 18px rgba(0,0,0,.28)"});
  note.setAttribute("role", "status");
  panel.append(reader, close);
  shadow.append(note, panel);
  document.documentElement.append(box);
  reader.connectedCallback();
  // The widget's play button starts at the top of the selector; from idle, start as the toolbar button does.
  reader.shadowRoot.addEventListener("click", (e) => {
    if (reader.state !== "idle" || !e.target.closest?.(".play")) return;
    e.stopPropagation();
    start();
  }, true);
}

function hide() {
  reader?.disconnectedCallback();
  box?.remove();
  box = reader = note = null;
  for (const e of document.querySelectorAll(`[${ROOT}]`)) e.removeAttribute(ROOT);
}

let starting = false;
async function start() {
  if (starting) return;
  starting = true;
  message("");
  const from = await prepare().finally(() => { starting = false; });
  if (!reader) return;
  reader.read(from);
  // read() makes the player before its first await
  if (reader.player) {
    reader.player.onPreempt = () => reader?.stop();
    reader.player.onBlocked = () => { reader?.stop(); message("Ton blockiert. Bitte das Vorleser-Symbol in der Symbolleiste anklicken."); };
  }
}

async function toggle() {
  await storageReady;
  if (!reader) show();
  if (reader.state === "idle") start(); else reader.toggle();
}

// The host went away (extension reloaded or updated, background page suspended): nothing sounds any more.
hostEvents.onDisconnect = () => { if (reader && reader.state !== "idle") reader.stop(); };

api.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type !== "toggle") return;
  toggle();
  respond({ok: true});
});

// Firefox suspends an idle background page, and with it the worker and the audio: keep it awake while reading.
setInterval(() => { if (reader && reader.state !== "idle") api.runtime.sendMessage({type: "ping"}).catch(() => {}); }, 20e3);
