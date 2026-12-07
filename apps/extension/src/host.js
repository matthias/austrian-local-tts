// The extension's own page that makes and plays the speech: Chrome's offscreen document, Firefox's and Safari's
// background page. It owns the one worker (web/tts-worker.js, built from apps/web/src, with ONNX Runtime Web and the
// models) and one web/player.js per tab. Content scripts talk to it over a runtime port ("tts-reader"):
//
//   in : {ai: id, kind: "pick", data} -> {ai: id, answer}: a question to the browser's local AI model (ai.js)
//   in : {w: message for the worker, silent}   {p: "unlock" | "enqueue" | "pause" | "resume" | "stop", key, gap}
//   out: {w: message of the worker, a chunk's audio replaced by {key, length}}   {p: "start" | "end", key}   {p: "preempt" | "blocked"}
//
// The samples never leave this page: a chunk is kept here until the tab's player asks for it by key.

import { Player } from "./web/player.js";
import { answer as askModel } from "./ai.js";

const api = globalThis.browser ?? globalThis.chrome;
const WEB = api.runtime.getURL("web/");
const OFFSCREEN = new URLSearchParams(location.search).has("offscreen");
const WORKER_IDLE_MS = 10 * 60e3;    // no speech for this long: the worker and its models are dropped
const CLOSE_IDLE_MS = 5 * 60e3;      // offscreen document: no tab connected for this long: close

// One AudioContext for all tabs (one tab sounds at a time). Firefox lets a background page start audio only within a
// few seconds of a click on the toolbar button, so background.js calls this in its click handler, before the content
// script has even been injected. Chrome's offscreen document (reason AUDIO_PLAYBACK) needs no click.
let audio = null, current = null;      // current: the tab that sounds
function unlockAudio(sampleRate = 24000) {
  if (!audio || audio.sampleRate !== sampleRate || audio.state === "closed") audio = new AudioContext({sampleRate});
  audio.resume();
  return audio;
}
globalThis.ttsUnlockAudio = unlockAudio;

let worker = null, lastLoad = null, idle = null, closing = null, serial = 0;
const loads = [];                    // load requests the worker has not answered yet, in order
const ports = new Map();             // id -> {port, player, audio: key -> samples, active: ids, cancelled: ids}

function startWorker() {
  if (worker) return;
  worker = new Worker(new URL("tts-worker.js", WEB), {type: "module"});
  worker.onmessage = ({data}) => fromWorker(data);
  worker.onerror = (e) => { for (const l of loads.splice(0)) answer(l, {type: "error", message: e.message || "worker failed"}); stopWorker(); };
}
function stopWorker() { worker?.terminate(); worker = null; speaking = null; if (lastLoad) lastLoad.state = "gone"; }
function touch() {
  clearTimeout(idle);
  idle = setTimeout(() => { if (![...ports.values()].some((c) => c.active.size)) stopWorker(); else touch(); }, WORKER_IDLE_MS);
}

const post = (c, message) => { try { c.port.postMessage(message); } catch {} };
function answer(load, data) {
  load.state = data.type === "ready" ? "ready" : "error";
  load.answer = data;
  for (const c of load.waiting.splice(0)) post(c, {w: data});
}

function load(c, message, silent) {
  const key = JSON.stringify({...message, base: null});
  if (lastLoad?.key === key && lastLoad.state !== "error" && lastLoad.state !== "gone") {
    if (silent) return;
    if (lastLoad.state === "ready") post(c, {w: lastLoad.answer}); else lastLoad.waiting.push(c);
    return;
  }
  lastLoad = {key, message: {...message, base: WEB}, state: "loading", waiting: silent ? [] : [c]};
  loads.push(lastLoad);
  startWorker();
  worker.postMessage(lastLoad.message);
}

// Speak requests wait here and go to the worker one at a time. The worker cannot be told to skip a request it has
// already received when it runs on WASM (it works through its queue without looking at new messages), so a jump to
// another paragraph or page would otherwise wait for sentences nobody will hear.
const waiting = [];                  // {c, message}
let speaking = null;                 // id (with the port's prefix) the worker is on
function pump() {
  if (speaking || !waiting.length) return;
  // The worker was dropped while idle: bring the model back first (the worker handles messages in order).
  if (!worker && lastLoad) { lastLoad.state = "loading"; loads.push(lastLoad); startWorker(); worker.postMessage(lastLoad.message); }
  const {c, message} = waiting.shift();
  if (!worker) { c.active.delete(message.id); post(c, {w: {type: "error", id: message.id, message: "no model loaded"}}); pump(); return; }
  speaking = `${c.id}|${message.id}`;
  worker.postMessage({...message, id: speaking});
}

function toWorker(c, {w: message, silent}) {
  touch();
  if (message.type === "load") { load(c, message, silent); return; }
  if (message.type === "cancel") {
    if (!c.active.has(message.id)) return;
    const at = waiting.findIndex((w) => w.c === c && w.message.id === message.id);
    if (at >= 0) { waiting.splice(at, 1); c.active.delete(message.id); post(c, {w: {type: "done", id: message.id, stats: null}}); return; }
    c.cancelled.add(message.id);
    worker?.postMessage({...message, id: `${c.id}|${message.id}`});
    return;
  }
  if (message.type !== "speak") { worker?.postMessage({...message, id: `${c.id}|${message.id}`}); return; }
  c.active.add(message.id);
  waiting.push({c, message});
  pump();
}

function fromWorker(data) {
  if (data.type === "status") { for (const c of ports.values()) post(c, {w: data}); return; }
  if (data.id == null) { const l = loads.shift(); if (l) answer(l, data); return; }
  const cut = String(data.id).indexOf("|");
  const c = ports.get(Number(data.id.slice(0, cut))), id = data.id.slice(cut + 1);
  if (!c) { if (data.type !== "chunk" && data.id === speaking) { speaking = null; pump(); } return; }   // its tab is gone
  if (data.type === "chunk") {
    if (c.cancelled.has(id)) return;
    const key = `${id}#${data.index}`;
    c.audio.set(key, data.audio);
    post(c, {w: {...data, id, audio: {key, length: data.audio.length}}});
    return;
  }
  c.active.delete(id); c.cancelled.delete(id);
  post(c, {w: {...data, id}});
  if (data.id === speaking) { speaking = null; pump(); }
}

function toPlayer(c, m) {
  if (m.p === "unlock" || m.p === "resume") {
    // One tab sounds at a time: what the others had queued is dropped, their controls go back to idle.
    for (const other of ports.values()) if (other !== c && other.player) { if (other.player.next) post(other, {p: "preempt"}); other.player.stop(); other.audio.clear(); }
    current = c;
    c.player ??= new Player(m.sampleRate ?? 24000);
    c.player.ctx = unlockAudio(c.player.sampleRate);
    // Still not started after 3 s (the browser's autoplay rules, no audio device): tell the tab.
    clearTimeout(c.check);
    c.check = setTimeout(() => { if (ports.has(c.id) && audio.state !== "running" && current === c && !c.paused) post(c, {p: "blocked"}); }, 3000);
    c.paused = false;
  } else if (m.p === "enqueue") {
    const samples = c.audio.get(m.key);
    c.audio.delete(m.key);
    if (!samples || !c.player) { post(c, {p: "end", key: m.key}); return; }
    c.player.enqueue(samples, {gap: m.gap, onStart: () => post(c, {p: "start", key: m.key}), onEnd: () => post(c, {p: "end", key: m.key})});
  } else if (m.p === "pause") { if (current === c) { c.paused = true; audio?.suspend(); } }
  else if (m.p === "stop") { c.player?.stop(); c.audio.clear(); }
}

api.runtime.onConnect.addListener((port) => {
  if (port.name !== "tts-reader") return;
  clearTimeout(closing);
  const c = {id: ++serial, port, player: null, audio: new Map(), active: new Set(), cancelled: new Set()};
  ports.set(c.id, c);
  port.onMessage.addListener((m) => {
    if (m.w) toWorker(c, m); else if (m.p) toPlayer(c, m);
    else if (m.ai) askModel(m.kind, m.data).then((answer) => post(c, {ai: m.ai, answer}), (e) => post(c, {ai: m.ai, answer: {ok: false, reason: String(e?.message ?? e)}}));
  });
  port.onDisconnect.addListener(() => {
    void api.runtime.lastError;
    for (let i = waiting.length - 1; i >= 0; i--) if (waiting[i].c === c) waiting.splice(i, 1);
    for (const id of c.active) worker?.postMessage({type: "cancel", id: `${c.id}|${id}`});
    c.player?.stop();
    if (current === c) current = null;
    ports.delete(c.id);
    for (const l of [...loads, lastLoad]) if (l) l.waiting = l.waiting.filter((x) => x !== c);
    if (OFFSCREEN && !ports.size) closing = setTimeout(() => { if (!ports.size) window.close(); }, CLOSE_IDLE_MS);
  });
});
