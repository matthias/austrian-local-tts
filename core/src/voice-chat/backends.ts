// Backends over HTTP that many servers speak: an OpenAI-compatible chat stream for the dialogue (Ollama, LM Studio,
// llama.cpp, vLLM, OpenAI, OpenRouter, a host's own proxy) and an OpenAI-compatible transcription endpoint for the
// recognizer (flash-voice lite, whisper.cpp's server, speaches, OpenAI). A host with its own backend implements
// Dialogue or Recognizer instead.
import type { ChatMessage, Dialogue } from "./chat.ts";
import type { Recognizer } from "./ear.ts";
import { SAMPLE_RATE } from "./vad.ts";

export const SYSTEM_PROMPT: Record<string, string> = {
  de: "Du bist ein freundlicher Sprachassistent aus Österreich. Deine Antworten werden vorgelesen: antworte so, wie man " +
    "spricht, kurz, meist in ein bis drei Sätzen. Kein Markdown, keine Listen, keine Tabellen, keine Emojis, keine Links. " +
    // the voice reads standard German only: dialect spellings ("a", "net", "ma") come out with long vowels
    "Schreib österreichisches Standarddeutsch, wie in den Radionachrichten. Österreichische Wörter wie Jänner, heuer " +
    "oder Sackerl sind richtig. Schreib nie Dialekt oder Umgangssprache in Dialektschreibung, auch nicht einzelne Wörter " +
    "und auch nicht, wenn man dich darum bittet: sag dann in einem Satz, dass deine Stimme nur Standarddeutsch spricht. " +
    "Sprüche und Zitate im Dialekt gibst du in Standarddeutsch wieder. " +
    "Wird deine Antwort unterbrochen, endet sie mit „…“: dann hat der Mensch nur bis dorthin zugehört.",
  en: "You are a friendly voice assistant. Your answers are read aloud: answer the way people speak, briefly, mostly in " +
    "one to three sentences. No markdown, lists, tables, emojis or links. An answer that ends in \"…\" was interrupted: " +
    "the person heard it only up to there.",
};

export interface OpenAIDialogueOptions {
  /** e.g. http://localhost:11434/v1 (Ollama); /chat/completions is added */
  url: string;
  model: string;
  /** sent as a bearer token; keep it out of pages others can read */
  key?: string;
  /** a string, or one per language; default SYSTEM_PROMPT */
  system?: string | Record<string, string>;
  /** merged into every request body, e.g. {temperature: 0.7} */
  extra?: Record<string, unknown>;
}

/** Lines of a server-sent-event stream ("data: ..."). */
async function* sseData(response: Response): AsyncGenerator<string> {
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    buf += decoder.decode(value, {stream: true});
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line.startsWith("data:")) yield line.slice(5).trim();
    }
  }
}

export function openAIDialogue({url, model, key, system = SYSTEM_PROMPT, extra = {}}: OpenAIDialogueOptions): Dialogue {
  return {
    async* reply(history: ChatMessage[], {signal, lang}) {
      const prompt = typeof system === "string" ? system : system[lang] ?? system.de ?? "";
      const response = await fetch(url.replace(/\/$/, "") + "/chat/completions", {
        method: "POST", signal,
        headers: {"Content-Type": "application/json", ...(key ? {Authorization: `Bearer ${key}`} : {})},
        body: JSON.stringify({model, stream: true, ...extra,
          messages: [...(prompt ? [{role: "system", content: prompt}] : []), ...history]}),
      });
      if (!response.ok) throw new Error(`LLM: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
      // reasoning (reasoning_content, or <think> in the text) is not spoken
      let thinking = false, pending = "";
      for await (const data of sseData(response)) {
        if (data === "[DONE]") break;
        let text: string = JSON.parse(data).choices?.[0]?.delta?.content ?? "";
        if (!text) continue;
        text = pending + text; pending = "";
        let out = "";
        while (text) {
          const tag = thinking ? "</think>" : "<think>";
          const at = text.indexOf(tag);
          if (at < 0) {
            // a tag may be split over two deltas: keep a possible start of one
            const keep = [...Array(tag.length - 1).keys()].map((k) => k + 1).reverse().find((k) => tag.startsWith(text.slice(-k))) ?? 0;
            if (!thinking) out += text.slice(0, text.length - keep);
            pending = text.slice(text.length - keep);
            break;
          }
          if (!thinking) out += text.slice(0, at);
          thinking = !thinking;
          text = text.slice(at + tag.length);
        }
        if (out) yield out;
      }
      if (pending && !thinking) yield pending;
    },
  };
}

/** 16 kHz mono Float32 -> a 16-bit WAV file. */
export function wav(audio: Float32Array, sampleRate = SAMPLE_RATE): Blob {
  const data = new DataView(new ArrayBuffer(44 + audio.length * 2));
  const text = (o: number, s: string) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
  text(0, "RIFF"); data.setUint32(4, 36 + audio.length * 2, true); text(8, "WAVE"); text(12, "fmt ");
  data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
  data.setUint32(24, sampleRate, true); data.setUint32(28, sampleRate * 2, true); data.setUint16(32, 2, true);
  data.setUint16(34, 16, true); text(36, "data"); data.setUint32(40, audio.length * 2, true);
  for (let i = 0; i < audio.length; i++) data.setInt16(44 + i * 2, Math.max(-1, Math.min(1, audio[i])) * 32767, true);
  return new Blob([data.buffer], {type: "audio/wav"});
}

export interface HttpRecognizerOptions {
  /** e.g. http://localhost:8090/v1 (flash-voice lite); /audio/transcriptions is added */
  url: string;
  model?: string;
  key?: string;
  /** sent as "language"; else the ear's language of the call (its lang, "de" at first). A server that is not told the
   *  language guesses it, and on short clips wrongly (Cohere Transcribe answers German in English), so it is always sent;
   *  the language of the answer is then the one sent (servers that are told one still report "en"). */
  language?: string;
}

/** OpenAI-compatible speech to text: POST /audio/transcriptions (multipart: file, model, language) -> {text}. */
export function httpRecognizer({url, model = "whisper-1", key, language}: HttpRecognizerOptions): Recognizer {
  return {
    async transcribe(audio, {lang}) {
      const form = new FormData();
      form.append("file", wav(audio), "speech.wav");
      form.append("model", model);
      const sent = language ?? lang;
      if (sent) form.append("language", sent);
      const response = await fetch(url.replace(/\/$/, "") + "/audio/transcriptions", {
        method: "POST", body: form, headers: key ? {Authorization: `Bearer ${key}`} : {}});
      if (!response.ok) throw new Error(`speech recognition: HTTP ${response.status}`);
      const j = await response.json() as {text?: string; language?: string};
      return {text: j.text ?? "", lang: sent || (j.language && j.language.length <= 3 ? j.language : lang)};
    },
  };
}
