# Voice chat: what flash-voice does, and what this repo takes over

Notes on the real-time voice chat of [flash-voice](https://github.com/matthias/flash-voice) (read at
ViktorsGitUser/flash-voice `4edb0e6`; the fork matthias/flash-voice only adds TTS work), and the design of
`core/src/voice-chat/`, built from it.

## flash-voice: how a conversation runs

```
browser page (web/index.html)                          Python server (flashvoice/, FastAPI)
 mic (getUserMedia: echoCancellation,      WS /api/ear      ear.py: Silero VAD every 32 ms (512 samples)
   noiseSuppression, autoGainControl)  ──────────────────►    -> ASR service (Fluid / Whisper, HTTP)
 AudioWorklet: down to 16 kHz Int16,     binary PCM +         -> decider (flash-turn 73 MB ONNX, or an LLM, or rules)
   512-sample frames                     {"t":"mode"},     events: speech, partial, pause, reset, end{text,lang},
 orb, transcript                         {"t":"said"}  ◄── duck, resume, barge
                                         POST /api/turn     app.py: LLM stream (OpenAI-compatible) -> Splitter
 plays the answer (WebAudio, a gain     ──────────────────►  (speech.py) -> TTS service /speak_stream, piece by
   node for ducking)                    NDJSON: delta,       piece; base64 WAV in NDJSON lines
                                        audio{text,cont},
                                        done, error
```

- **Browser:** microphone with the browser's echo cancellation, an AudioWorklet that averages down to 16 kHz Int16
  frames of 512 samples, the WebSocket, playback with a GainNode (ducking), the conversation history (the server keeps
  nothing), the UI state (listening / thinking / speaking).
- **Server:** everything that decides: VAD, ASR, the decider, the LLM call, sentence splitting, TTS. The ASR, TTS and
  decider are separate HTTP services, so each runs where it fits (GPU or CPU).

### Turn-taking (ear.py)

The ear listens the whole time, also while the assistant speaks. The page tells it the mode (`listening`,
`thinking`, `speaking`, `off`) and each sentence the assistant starts to say (`said`, for the echo check).

- **Start of speech:** VAD probability ≥ 0.5 for 3 frames (~100 ms) while listening, 5 frames (~160 ms) while the
  assistant speaks. A 13-frame pre-roll (~0.4 s) is kept, so the first syllable is in the recording. Speech goes on
  while the probability stays ≥ 0.35.
- **End of turn:** at the first pause of 400 ms the utterance is transcribed and the decider is asked "is the thought
  finished?". Yes: the turn ends at once. No: wait up to 1.8 s of silence. No decider: 1.1 s of silence. Less than
  200 ms of voice followed by 600 ms of silence is a click or a cough: dropped (`reset`).
- **Barge-in:** voice while the assistant speaks → `duck` (the page turns the answer down to 25 % at once). After
  700 ms of voice (or a 350 ms pause) the first part is transcribed:
  - nothing, a Whisper hallucination, or mostly words the assistant just said (≥ 60 % of the words in `said`): echo →
    `resume`;
  - a backchannel ("mhm", "ja", "genau", "okay" …) → `resume`;
  - else the decider: interrupts / listens / talks to someone else. Without a decider: 2 words or more interrupt.
  - still talking after 2.5 s: an interruption, whatever else.
  - Interruption → `barge`: the page stops the LLM request and playback, and the ear goes on hearing the same
    utterance from its first syllable (nothing is lost).
- A generation counter makes the answers of checks for an old utterance harmless; a late `speaking` right after a
  barge is ignored.

### Latency tricks

- **The answer starts before the end-of-turn timeout:** at the 400 ms pause the transcript and the decider run, so a
  finished question is answered after ~0.4 s of silence instead of ~1 s.
- **Pre-roll** keeps the first syllable; **barge-in keeps the utterance** that interrupted.
- **Streaming everywhere:** LLM tokens → Splitter → TTS per piece → audio per piece. The first piece may end at a
  comma (≥ 25 characters), so the first sound comes sooner; long sentences are cut at a clause near their middle
  (max 200 characters); code blocks, links, markdown and emojis are not spoken.
- **Ducking before deciding:** the page turns the voice down within ~0.2 s; the decision (~1 s) comes later.
- **Live transcript** (partials) only when ASR is fast; on a slow CPU the ear transcribes in pieces at short gaps while
  the person speaks, so only the last piece is left at the pause.
- **Page:** a fresh AudioContext per session (iOS), audio pieces decoded strictly in order with a time limit, a greeting
  cached on the device, back-pressure on the WebSocket (`bufferedAmount`), a wake lock.

## This repo: `core/src/voice-chat/`

Here the voice already runs in the browser (`ApptorModel.speak`, piece by piece, in `apps/web/src/tts-worker.ts`), so
the default is the other way round: **the turn-taking runs in the browser**, and only what a host must provide is
behind an interface. The modules are free of DOM and Web Audio; they take 16 kHz Float32 frames and give events, so
they run in a browser, a worker or Node.

| File | What |
|---|---|
| `ear.ts` | `LocalEar`: a port of flash-voice's ear (pre-roll, pause check, decider, duck / resume / barge, echo and backchannel checks, generation counter). `RemoteEar`: the same interface over flash-voice's `WS /api/ear` protocol, for a host that runs the ear on a server |
| `vad.ts` | `Vad` interface; `SileroVad` (Silero VAD v5, MIT, `models/silero_vad.onnx` from `core/fetch.sh`, ONNX Runtime passed in); `EnergyVad` (no model, a level over an adaptive noise floor) |
| `flash-turn.ts` | `FlashTurn`: flash-voice's default decider, [flash-turn](https://huggingface.co/apptor/flash-turn) (Apache-2.0, 73 MB ONNX int8, `models/flash-turn/` from `core/fetch.sh`), with a port of the BERT WordPiece tokenizer its `tokenizer.json` describes. Token ids are the same as Hugging Face tokenizers' on 37 test pairs (umlauts, CJK, emoji, control characters, 120-letter words, truncation of both parts); the logits differ by up to 0.55 from native ONNX Runtime (int8 kernels), no decision changed |
| `splitter.ts` | `Splitter` and `clean`: a port of flash-voice's speech.py (streamed text → pieces to speak) |
| `chat.ts` | `VoiceChat`: ear events → dialogue → splitter → speaker → audio out; barge-in stops all of them. The history keeps only what was heard of an interrupted answer |
| `backends.ts` | `openAIDialogue` (any OpenAI-compatible `/chat/completions` stream: Ollama, LM Studio, llama.cpp, OpenAI, a host's own proxy) and `httpRecognizer` (OpenAI-compatible `/audio/transcriptions`: flash-voice lite, whisper.cpp server, OpenAI) |

The interfaces a host fills in:

| Interface | What | Here |
|---|---|---|
| `Recognizer` | `transcribe(audio16k, {fast, lang, signal}) → {text, lang}` | `httpRecognizer` |
| `Dialogue` | `reply(history, {signal, lang}) → AsyncIterable<string>` (text deltas) | `openAIDialogue`; the wizards app plugs in its own |
| `Decider` | `finished(text, lang)`, `barge(said, text, lang)`; optional | `FlashTurn` |
| `Speaker` | `speak(text, {signal}) → AsyncIterable<Float32Array>` | `apps/web`: the TTS worker |
| `AudioOut` | `play(audio, rate, onStart)`, `stop()`, `duck(on)`, `idle()` | `apps/web`: `Player` with a gain node |
| `Ear` | `push(frame)`, `setMode`, `said`, events | `LocalEar`, `RemoteEar` (the transport seam) |

`apps/web/src/voice-chat.ts` wraps it as `<voice-chat>`: microphone (`mic.ts`, AudioWorklet to 16 kHz), the TTS worker
as `Speaker`, `Player` as `AudioOut`, and the whole ear in a worker of its own (`ear-worker.ts`: `LocalEar` with Silero and
flash-turn in one ONNX Runtime WASM, one thread). The page sends the frames, the mode and what the assistant says
(`WorkerEar` in `ear-worker-client.ts`) and gets the ear's events; speech recognition stays the page's: the ear asks for
it by message and the page's `Recognizer` answers. A page that brings its own `Vad` or `Decider` (objects on the main
thread) keeps `LocalEar` on the main thread, with the worker's models for the rest (`WorkerVad`, `WorkerDecider`). The
main thread loads no ONNX Runtime. In the demo's run, flash-turn on the main thread blocked the page
5 times for more than 50 ms (up to 199 ms); in the worker not once, with the same decisions and times. A Silero frame
took 0.4 ms there and back (median; 1.0 ms p95) against 32 ms of audio per frame, with the ear still on the main thread;
in the worker a frame that comes while flash-turn answers waits for it. Demo:
`apps/web/voice-chat-test.html`.

With flash-turn the demo's questions end after 0.46–0.56 s of silence (without: ~1 s), and a sentence with a 1.4 s
pause in the middle ("Wenn ich morgen nach Graz fahre, | brauche ich dann einen Schirm?") is held at the pause ("not
finished") and answered 0.52 s after its end; without it, the first half is answered and the second half interrupts
that answer. In WASM one question took 60–140 ms (native ONNX Runtime: ~18 ms) on a heavily loaded machine; short
closings such as "Danke, das passt." score as not finished (0.37, also natively), so they end at the 1.8 s cap.

## Corrections: the voice learns how one person says a word

`corrections.ts` and `../learned.ts` (no DOM), `tools/phones/serve.py` (the phones service, on the Mac), the panel
in `apps/web/src/learned-ui.ts`. The voice says a word wrongly, she says it right, the voice says it back, and after
her "Ja" it is kept in her own list (`LearnedWords`; in the browser: localStorage) and put over the lexicon while the
voice runs (`ApptorModel.setWord`, in the worker: the message `read` with `set`).

```
she:    "Nein, das heißt Melange."     the spoken rule (spokenCorrection), or she taps the word and says it alone
voice:  "So: Melange?"                 the word with the phones the service proposes for her audio
she:    "Ja."  -> kept                 "Nein." -> the next proposal, then "say it once more", then typing
```

* **Which turns are corrections.** `spokenCorrection(text, answer)`: "das heißt X", "das spricht man X aus", "man sagt
  X", "das wird X ausgesprochen", "nicht X, sondern Y", "Nein, X." where X is (nearly) a word of the assistant's last
  answer; "Das heißt, ich brauche einen Schirm?" is none. `VoiceChat.intercept` gives the host the turn before the
  dialogue: a correction is answered by the voice itself, every other turn goes to the LLM as before. Nothing is
  learned from turns that correct nothing: a recogniser contradicts a correct word in one case of four.
* **Her audio.** The element keeps the audio of the last turn as its speech recognition got it; a typed turn has none.
* **Phones out of it** (`PhonesService`, `httpPhones(url)` → `tools/phones/serve.py`): the service gets the audio, the
  phones of what she said around the word (they locate the word, nothing is cut by hand) and the word as the voice
  reads it now. It starts from that reading and takes over from what the phone recogniser heard only the changes the
  audio supports, at two thresholds, plus what was heard as it is: up to three proposals. The recogniser hears no
  stress: `stressLike` puts it on the vowel that had it.
* **Confirmed by ear.** A proposal is set, the voice asks "So: …?", and only "Ja" (said, or the button) keeps it.
  Anything else than yes, no or the word again leaves the correction, and the word is read as before.
* **Without the service, or when it does not get there:** she types how the word sounds ("Melansch": read by the
  voice's own letters-to-phonemes step) or its phones; the list shows every word with its phones, to hear, change and
  forget.

Measured on this Mac with the test speaker (our voice in place of a person, so better than a person would do):
"So: Melange?" came 2.2–3.0 s after her sentence (speech recognition, the phones service at 0.4–1.6 s per request under
heavy load, the voice); the recogniser's first request after a start took its load time on top. On 24 lexicon words
said in "Nein, das heißt X." with one phone wrong at the start, the right reading was among the proposals for 11 and
the first proposal for 8. Not measured: real people correcting the voice; `serve.py --keep DIR` collects such
corrections.
