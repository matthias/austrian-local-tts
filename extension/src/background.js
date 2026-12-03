// Toolbar button and keyboard shortcut (the "_execute_action" command): start or pause reading in the active tab.
// Chrome: service worker; Firefox and Safari: a script of the background page, next to host.js.

const api = globalThis.browser ?? globalThis.chrome;
const HIGHLIGHT = "::highlight(tts-reader){background-color:rgba(255,214,10,.45);color:inherit}";

api.action.onClicked.addListener(async (tab) => {
  globalThis.ttsUnlockAudio?.();                     // Firefox, Safari: host.js is in this page; audio starts with the click
  const toggle = () => api.tabs.sendMessage(tab.id, {type: "toggle"}, {frameId: 0});
  try { await toggle(); return; } catch {}          // no content script in this tab yet
  try {
    const target = {tabId: tab.id};
    await api.scripting.insertCSS({target, css: HIGHLIGHT});   // as extension CSS: a page's CSP cannot refuse it
    await api.scripting.executeScript({target, files: ["content.js"]});
    await toggle();
  } catch (e) {
    // Pages no extension may touch (browser pages, the extension stores, PDF viewer).
    api.action.setBadgeText({tabId: tab.id, text: "×"});
    api.action.setTitle({tabId: tab.id, title: `Diese Seite kann nicht vorgelesen werden (${e.message})`});
  }
});

// Chrome: the host is an offscreen document (a service worker has no Worker with WebGPU and no audio).
let creating = null;
async function host() {
  if (!api.offscreen) return;                        // Firefox, Safari: host.js runs in this background page
  const open = await api.runtime.getContexts({contextTypes: ["OFFSCREEN_DOCUMENT"]});
  if (open.length) return;
  creating ??= api.offscreen.createDocument({url: "host.html?offscreen", reasons: ["AUDIO_PLAYBACK", "WORKERS"],
    justification: "Speech synthesis (ONNX Runtime Web in a worker) and playback of the speech for the page being read."})
    .finally(() => { creating = null; });
  await creating;
}

api.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== api.runtime.id) return;
  if (message.type === "host") { host().then(() => respond({ok: true}), (e) => respond({ok: false, message: String(e)})); return true; }
  if (message.type === "ping") { respond({ok: true}); return; }   // keeps Firefox's background page while a tab reads
  if (message.type === "json") {
    // Only JSON files that belong to the reader (lexicon-at.json).
    if (!/^web\/[\w./-]+\.json$/.test(message.path) || message.path.includes("..")) { respond({ok: false}); return; }
    fetch(api.runtime.getURL(message.path)).then((r) => r.json()).then((data) => respond({ok: true, data}), () => respond({ok: false}));
    return true;
  }
});
