# incoming/

Recordings to measure against. Everything here except this file is gitignored: put only audio here that you may
use, and keep it and what is derived from it (`../data/`) on your machine.

| file | what |
|---|---|
| `<name>.mp3` (or `.m4a`, `.mp4`, `.aac`, `.ogg`, `.opus`, `.flac`, `.wav`) | one recording; `<name>` is how the report refers to it (for example `20261204-mittag`), without spaces |
| `<name>.txt` (optional) | names and terms that occur in the recording, spelled as they should be written (for example the headlines of a news programme); the first 600 characters are Whisper's prompt |

What works well:

- Read speech in Austrian standard German by trained speakers: radio and television news, audio books, parliament
  speeches. Spontaneous speech and dialect work, but list more differences that are the speaker's, not the front end's.
- Any length and bit rate from 64 kbit/s up; mono or stereo. Music and other languages are left out by `compare.py`.
- Several recordings with different speakers. A word is only listed when it occurs at least 3 times in at least 2
  recordings (`--min`, `--recordings`): 1 hour gives about 70 words, 15 hours are a good start.
- Text with numbers, dates, amounts and abbreviations in it, if those rules are to be checked.
