// Stand-ins for what web/src/tts-reader.ts uses and a content script cannot have on someone else's page. build.sh has
// esbuild put these exports in place of the globals of the same name (--inject) inside the content script bundle.
//
//   Worker         -> messages over a runtime port to the extension's host page (host.js), which owns the real worker
//   fetch          -> files of the extension come from the background (a page's CSP would refuse the request)
//   localStorage   -> storage.local of the extension: voice and speed are the same on every site
//   customElements, HTMLElement -> the element is built without the page's registry (null in Chrome's content
//                     scripts, and a page may define <tts-reader> itself)

export const api = globalThis.browser ?? globalThis.chrome;
export const TTS_BASE_URL = api.runtime.getURL("web/tts-reader.js");   // import.meta.url of tts-reader.js
const realFetch = globalThis.fetch.bind(globalThis);

// ---------------------------------------------------------------- the port to host.js
let port = null, connecting = null, lastLoad = null;
const listeners = new Set();        // (message) => void, for everything the host sends
export const hostEvents = {onDisconnect: null};

async function connect() {
  await api.runtime.sendMessage({type: "host"});           // background: make sure the host page exists
  const p = api.runtime.connect({name: "tts-reader"});
  p.onMessage.addListener((m) => { for (const l of listeners) l(m); });
  p.onDisconnect.addListener(() => { void api.runtime.lastError; if (port === p) port = null; hostEvents.onDisconnect?.(); });
  // A new host knows nothing of the model this page loaded before: load it again, without an answer.
  if (lastLoad) p.postMessage({w: lastLoad, silent: true});
  port = p;
}

let queue = Promise.resolve();
export function send(message) {
  queue = queue.then(async () => {
    if (!port) await (connecting ??= connect().finally(() => { connecting = null; }));
    port.postMessage(message);
  }).catch((e) => { port = null; hostEvents.onDisconnect?.(e); });
  return queue;
}
export function listen(fn) { listeners.add(fn); }

// A question to the host's local AI model (ai.js): resolves with its answer, {ok: false, reason} if there is none.
let asks = 0;
const asking = new Map();
listen((m) => { if (m.ai) { asking.get(m.ai)?.(m.answer); asking.delete(m.ai); } });
export function ask(kind, data) {
  return new Promise((resolve) => {
    const id = ++asks;
    asking.set(id, resolve);
    send({ai: id, kind, data});
    setTimeout(() => { if (asking.delete(id)) resolve({ok: false, reason: "timeout"}); }, 20e3);
  });
}

// ---------------------------------------------------------------- Worker
export class Worker {
  constructor() {
    this.onmessage = null;
    listen((m) => { if (m.w) this.onmessage?.({data: m.w}); });
  }
  postMessage(data) {
    if (data.type === "load") lastLoad = data;
    send({w: data});
  }
  terminate() {}
}

// ---------------------------------------------------------------- fetch
export function fetch(url, options) {
  const href = String(url?.url ?? url), base = api.runtime.getURL("");
  if (!href.startsWith(base)) return realFetch(url, options);
  const none = {ok: false, status: 404, headers: {get: () => null}, json: async () => ({})};
  if ((options?.method ?? "GET") !== "GET" || !href.endsWith(".json")) return Promise.resolve(none);   // only small JSON files
  return api.runtime.sendMessage({type: "json", path: href.slice(base.length)}).then((r) =>
    (r?.ok ? {ok: true, status: 200, headers: {get: () => null}, json: async () => r.data} : none));
}

// ---------------------------------------------------------------- localStorage
const stored = {};
export const storageReady = api.storage.local.get(null).then((all) => { Object.assign(stored, all); }, () => {});
export const localStorage = {
  getItem: (key) => stored[key] ?? null,
  setItem: (key, value) => { stored[key] = String(value); api.storage.local.set({[key]: String(value)}).catch(() => {}); },
};

// ---------------------------------------------------------------- the element without a registry
export const TAG = "tts-reader-x";   // not "tts-reader": a page's own definition would run on it too
export const defined = {};
export const customElements = {get: (name) => defined[name], define: (name, cls) => { defined[name] = cls; }};

// `class TTSReader extends HTMLElement`: super() returns a plain element that carries the class's methods as own
// properties (no prototype change: Firefox's content script wrappers do not allow one).
export function HTMLElement() {
  const element = document.createElement(TAG);
  for (let proto = new.target.prototype; proto && proto !== HTMLElement.prototype; proto = Object.getPrototypeOf(proto))
    for (const key of Reflect.ownKeys(proto)) if (key !== "constructor" && !Object.getOwnPropertyDescriptor(element, key))
      Object.defineProperty(element, key, Object.getOwnPropertyDescriptor(proto, key));
  return element;
}
HTMLElement.prototype = globalThis.HTMLElement.prototype;
