// The browser's own on-device language model, where there is one: Chrome's built-in model (Gemini Nano) through the
// Prompt API (`LanguageModel`, in extension pages since Chrome 138). Nothing is sent anywhere, and this file never
// starts the model's download: it answers only when the model is already on the device ("available"). Firefox and
// Safari have no such API for extensions without a download from a server, so there the answer is always
// {ok: false} and the content script's rules decide.

const SYSTEM = `You pick the element of a web page that holds its main content: the article, post, documentation page or
story a visitor came to read. Not navigation, sidebars, teaser lists, comments, cookie notices or footers.
You get the page title and a numbered list of candidate elements with: tag, id, class, role, paragraphText (characters
of paragraph text inside), paragraphs, hasTitle (it contains the page's h1 heading), headings, linkShare (share of the
text that is link text, 0..1) and the start of the text. Prefer the innermost candidate that holds the whole main text
together with its title. Answer with the candidate's index, or -1 if none of them is main content.`;

const OPTIONS = {expectedOutputs: [{type: "text", languages: ["en"]}]};

export async function available() {
  const LM = globalThis.LanguageModel;
  if (!LM) return "no LanguageModel API";
  try { return await LM.availability(OPTIONS); } catch (e) { return String(e?.message ?? e); }
}

/** kind "pick": data {title, candidates: [{index, ...}]} -> {ok: true, index} | {ok: false, reason}. */
export async function answer(kind, data) {
  if (kind !== "pick") return {ok: false, reason: "unknown question"};
  const state = await available();
  if (state !== "available") return {ok: false, reason: state};
  const session = await globalThis.LanguageModel.create({...OPTIONS, initialPrompts: [{role: "system", content: SYSTEM}]});
  try {
    const n = data.candidates.length;
    const reply = await session.prompt(`Page title: ${data.title}\nCandidates:\n${data.candidates.map((c) => JSON.stringify(c)).join("\n")}`, {
      responseConstraint: {type: "object", properties: {index: {type: "integer", minimum: -1, maximum: n - 1}}, required: ["index"], additionalProperties: false},
      signal: AbortSignal.timeout(15e3),
    });
    const index = JSON.parse(reply).index;
    return Number.isInteger(index) && index >= 0 && index < n ? {ok: true, index} : {ok: false, reason: "no candidate"};
  } finally { session.destroy(); }
}
