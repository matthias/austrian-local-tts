# core

What every application in [apps/](../apps/) shares, and what another project can take over: the word fixes, the text
rules, the dictionaries and the test texts. The applications only wrap it for one platform. The TypeScript in `src/` is
the reference version; the Swift package ports it, and `tests/` checks that the port gives the same result. Node (22.18
or later) runs the `.ts` files as they are; the web widget bundles them (`apps/web/build.ts`).

| Path | What |
|---|---|
| `data/lexicon-at.json` | Word fixes, `{word: "phones"}` in apptor phones with the stress mark on the stressed vowel: technical, English and French words, names, abbreviations said as letters. Wins over every other source in both accents; matched as written, in lower case, capitalised and in upper case |
| `data/abbreviations-de.json` | `_letters`: abbreviations spelled letter by letter (ORF, ÖBB, VfGH); `_words`: read as a word (NATO, UNO, ZIB). CC BY-SA 4.0 (from Wiktionary) |
| `src/text.ts` | Text as it is said, before apptor's front end: `spokenAmounts` (42,50 €), `spokenNumbers` (7.500, 6:5, 2027/28, 1960er, 3D, Ö1), `spokenDates` (runs them all, then dates, ordinals, Roman numerals and years). Plain string functions |
| `src/g2p.ts` | Layers over apptor's letters-to-phonemes step: `austrianReadings` (t s → ts, sozial, erhöhen), `abbreviations` (spell or say as a word), `splitCompounds` (Kaffee\|haus\|kultur, Gaza\|streifen) |
| `src/sentences.ts` | Sentence split (ported from tiny-voca-de): "3. März", "z. B." and "Nr. 5" stay in one sentence |
| `src/apptor.ts` | `loadApptor`: loads the voice and wires `text.ts`, `g2p.ts`, the lexicon and the dictionaries into apptor's `apptor-tts.js`; `ApptorModel.speak` reads piece by piece. Runs in a browser worker and in Node |
| `src/overtones.ts` | `softenOvertones`: makes the voice less metallic after the speech model and Vocos: between 1.8 and 7 kHz, most of the overtones' amplitude becomes noise with the same spectral envelope, as in a real voice |
| `src/voice-chat/` | Real-time voice chat without DOM or Web Audio: `LocalEar` (turn-taking and barge-in, a port of flash-voice's ear), `SileroVad` / `EnergyVad`, `FlashTurn` (the decider), `Splitter` (streamed answer → pieces to speak), `VoiceChat`, OpenAI-compatible `openAIDialogue` and `httpRecognizer`; `Corrections` (a wrongly said word is corrected by saying it: "So: …?", kept after "Ja") with `httpPhones` (`tools/phones/serve.py`). Design: [voice-chat.md](voice-chat.md) |
| `src/learned.ts` | The person's own words: `LearnedWords` (the list), phones as text (`phonesText`, `parsePhones`), `stressLike`, the spoken rule `spokenCorrection`. `ApptorModel.setWord(word, phones \| null)` puts one over the lexicon while the voice runs |
| `src/apptor-tts.d.ts` | Types for apptor's `apptor-tts.js` (`vendor/apptor/`, loaded by URL at run time) |
| `tests/sentences.json` | 78 test texts: an article, numbers, dates, money, abbreviations, compounds, Ö1 news |
| `tests/reference.json` | What `src/` gives for each text in 4 settings (dictionaries on/off × accent 1.3/0): the text after `spokenDates`, then the symbols and stress of every piece |
| `tests/make-reference.ts` | Writes `reference.json` by running `src/` in Node |
| `dictionaries/` | `build_*.py`: the pronunciation dictionaries of the release [dictionaries-1](https://github.com/matthias/austrian-local-tts/releases/tag/dictionaries-1) (Wiktionary, anglicisms, Leo, CMUdict) and `data/abbreviations-de.json` |
| `fetch.sh` | Downloads into `models/` and `vendor/` (gitignored): apptor-tiny-tts-at v0.2 from Hugging Face, its speech model as `apptor-tiny-tts-at.fast.onnx` from the release [apptor-fast-1](https://github.com/matthias/austrian-local-tts/releases/tag/apptor-fast-1) (apptor's weights in tiny-voca-de's faster graph, made by `tools/own-voice/export_fast.py`), `apptor-tts.js`, ONNX Runtime Web, the dictionaries, Silero VAD and flash-turn (voice chat); `manifest.py` writes `models/files.json` |

## Setup

```bash
./core/fetch.sh                                                    # models/, vendor/ (126 MB)
node core/tests/make-reference.ts > core/tests/reference.json     # after a change to src/ or data/ (npm run reference)
```

## How a text is read

1. `sentences()` splits the block into sentences.
2. `spokenDates()` writes numbers, amounts, dates, ordinals, Roman numerals and years as words.
3. apptor's front end (`apptor-tts.js` with `models/apptor/frontend-de.json`) splits pieces and looks each word up, in
   this order: `data/lexicon-at.json`; at accent 0.5 or more apptor's Austrian readings and Leo; Wiktionary; apptor's
   exceptions; then `abbreviations` (spelled letters or a word in capitals); English words from CMUdict (any case);
   the letters-to-phonemes model last. `splitCompounds` reads a word no list has as its known parts;
   `austrianReadings` adjusts the phones at accent 0.5 or more.
4. The speech model gets the symbols and stress of each piece. Its audio goes through apptor's Vocos (optional) and
   `softenOvertones`, then the tail is trimmed.

## Porting

A port reads `data/*.json` and the dictionaries as they are, implements `src/text.ts`, `src/g2p.ts` and
`src/sentences.ts`, and runs the texts of `tests/sentences.json` through its front end. It is done when it gives
`tests/reference.json`, symbol for symbol and stress for stress. The Swift package
([apps/swift](../apps/swift/), `Text/` and `FrontEnd/G2P.swift`) does this in `FrontEndTests.testSameAsWebVersion`.

The word fixes and abbreviation lists are plain JSON, so other projects can use them without our code; the same
holds for a single rule of `text.ts` or `g2p.ts`, which can be ported together with the test texts that cover it.
