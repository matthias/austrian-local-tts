// One-tag embed of <tts-reader> (a classic script, for pages that cannot add a module or an element of their own:
// CMS templates, the browser extension, a WordPress plugin).
//
//   <script src=".../tts-reader-embed.js" data-selector="article" data-voice="male" defer></script>
//
// Once the page is parsed it loads tts-reader.js from the same folder and inserts <tts-reader> before the first element
// the selector matches (the first of a comma list that exists; "article, main, body" if none is given; inside <body> at
// the top if that is what matched). Every data-* attribute of the script tag becomes an attribute of the widget
// (data-selector -> selector, data-exclude -> exclude, data-model -> model, data-keys -> keys, ...). Runs once per page.
// The element: document.querySelector("tts-reader"); after customElements.whenDefined("tts-reader") it has toggle(),
// read(index), pause(), stop() and state (see tts-reader.ts). window.ttsReaderEmbed is a promise of it.
// Built as a classic script (esbuild --format=iife).
declare global { interface Window { ttsReaderEmbed?: Promise<HTMLElement> } }

(function () {
  const script = document.currentScript as HTMLScriptElement | null;
  if (!script || window.ttsReaderEmbed) return;
  const module = new URL("tts-reader.js", script.src).href;
  const attributes = {...script.dataset};
  window.ttsReaderEmbed = new Promise((resolve, reject) => {
    const start = () => {
      const selector = attributes.selector || "article, main, body";
      let target: Element | null = null;
      // the parts of the list: commas inside :not(...), [...] or quotes do not split
      const parts: string[] = [];
      let depth = 0, quote: string | null = null, from = 0;
      for (let i = 0; i < selector.length; i++) {
        const c = selector[i];
        if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; }
        else if (c === '"' || c === "'") quote = c;
        else if (c === "(" || c === "[") depth++;
        else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
        else if (c === "," && !depth) { parts.push(selector.slice(from, i)); from = i + 1; }
      }
      parts.push(selector.slice(from));
      for (const s of parts) {
        if (!s.trim()) continue;
        try { if ((target = document.querySelector(s.trim()))) break; } catch { console.warn(`tts-reader-embed: "${s.trim()}" is not a valid selector`); }
      }
      target ??= document.body;
      const reader = document.createElement("tts-reader");
      for (const [key, value] of Object.entries(attributes))
        reader.setAttribute(key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), value ?? "");
      if (!attributes.selector) reader.setAttribute("selector", selector);
      if (target === document.body || target === document.documentElement) document.body.prepend(reader);
      else target.before(reader);
      import(module).then(() => customElements.whenDefined("tts-reader")).then(() => resolve(reader), reject);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, {once: true});
    else start();
  });
})();

export {};
