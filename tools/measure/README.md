# measure: recorded speech against the front end

Finds where flash-voice's German front end (Austrian accent) says something else than recorded speakers:
abbreviations, numbers and dates, single words, differences that repeat across words.

The recordings are yours to supply, see [incoming/README.md](incoming/README.md). `incoming/`, `data/` (audio,
transcripts, clips) and the reports are gitignored and stay on your machine.

## Steps

| script | does | writes |
|---|---|---|
| `transcribe.py` | Whisper large-v3-turbo (mlx-whisper) with word times and word probabilities; `incoming/<name>.txt` is Whisper's prompt, so names are spelled as written there | `data/wav/*.wav`, `data/transcripts/*.json` |
| `recognise.py` | phone recogniser `facebook/wav2vec2-lv-60-espeak-cv-ft` on the audio: what was said, as eSpeak phones, without any text | `data/heard/*.json` |
| `frontend.py` | transcript text through flash-voice's `normalize_de.py` and `g2p_de.py` (austrian=True): spoken wording and phones per written word | `data/frontend/*.json` |
| `compare.py` | aligns both phone sequences, learns the recogniser's usual confusions from all data, ranks what is unusual | `report/report.md`, `report/words.json` |
| `listen.py` | cuts the occurrences of a word out of the local audio | `data/clips/*.wav` |

Why this comparison: the recogniser was trained on eSpeak NG's phone labels, the same phones the front end writes
(tiny-voca-de aligns its training audio with the same model), so both sides are in one notation and no synthesis is
needed. Synthesising the transcript and comparing two ASR transcripts only shows that a word is unintelligible, not
which sound differs, and Whisper corrects wrong readings back to the right spelling.

## Set-up (once)

```bash
cd tools/measure
uv venv --python 3.12 venv
uv pip install --python venv/bin/python mlx-whisper torch transformers onnxruntime numpy num2words soundfile scipy huggingface_hub
venv/bin/python -c "from huggingface_hub import snapshot_download; snapshot_download('mlx-community/whisper-large-v3-turbo', local_dir='models/whisper-large-v3-turbo')"
```

Needs `ffmpeg`, Apple silicon (mlx), a [flash-voice](https://github.com/ViktorsGitUser/flash-voice) checkout
(`FLASH_VOICE`, whatever branch is checked out there) and the letters-to-phonemes model at
`core/models/apptor/apptor-g2p-de.onnx` (from `core/fetch.sh`; `APPTOR_G2P_MODEL` to change). The recogniser
(1.3 GB) is downloaded on the first `recognise.py`.

## Run

```bash
export FLASH_VOICE=/path/to/flash-voice
./run.sh                # everything in incoming/ that is not done yet, then the report
```

Single steps:

```bash
venv/bin/python transcribe.py                   # all without a transcript
venv/bin/python recognise.py                    # all without data/heard
venv/bin/python frontend.py                     # always all (seconds)
venv/bin/python compare.py --min 3 --recordings 2 --out report
venv/bin/python listen.py Klagenfurt --play
```

After a change to the front end only the last two steps of `run.sh` are needed (no audio work):

```bash
venv/bin/python frontend.py && venv/bin/python compare.py --out report-after
```

Whisper and the recogniser both use the GPU: never run them at the same time (both stall). Speed on an M4: Whisper
8x real time, recogniser 24x. Finished files are skipped, so new recordings in `incoming/` add to what is there.

## Reading the report

1. **Abbreviations**: distance of the front end's reading and of the letter-by-letter reading to the phones heard
   around the word. Letter names are short and the recogniser is unsure about them: up to 0.4 counts as the same.
2. **Numbers, dates**: by written pattern (digits as 0); "said" shows the front end's wording, where most errors are
   visible without phones ("dreißig null").
3. **Words**: a position counts when at least 60 % of the occurrences agree on a phone the front end does not have and
   the recogniser hears that phone for the front end's phone in under 5 % of all cases. "reading from": `list` (a word
   list or dictionary entry is wrong), `split` (compound split), `model` (the letters-to-phonemes model).
4. **Repeating differences**: P(heard | front end) over all words. High shares are the recogniser's habit or the
   speakers' accent; they are not errors of single words.
5. **Stress**: length and level only; near chance. For listening, not for fixes.

Limits: Whisper's spelling errors show up as "different word?" (check with `listen.py`); the recogniser does not
hear stress; careless speakers are in the data too. The report measures flash-voice's Python front end, not the
JavaScript and Swift front ends in this repository.
