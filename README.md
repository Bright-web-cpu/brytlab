# BrytLab

**Use it free: [brytlab.vercel.app](https://brytlab.vercel.app)** (no sign-up, works offline once opened).

**Demo video (1 minute):** [brytlab.vercel.app/brytlab-demo.mp4](https://brytlab.vercel.app/brytlab-demo.mp4)

Song analysis in the browser for producers and music directors. Open a song (up to 10 minutes analysed at once) and BrytLab estimates:

- the keyboard patch from 24 tone types modelled on classic Korg, Yamaha and Nord sounds, including layers/duals such as concert grand + warm pad, and where to find that sound on Nord, Yamaha, Korg, Roland, Casio and Kurzweil keyboards
- matches against **My tones**: fingerprints of your own keyboard patches, recorded or uploaded, saved on your device and shareable with your band as a file
- every layer it can hear: vocal, keys and bass type
- tempo (BPM), the key in sharps and flats (such as E♭ or F♯) and the chord progression in numbers (1 5 6m 4), bar by bar
- a song map of what plays in each 30-second part
- a band sheet you can copy and share
- Listen: hears a song playing on a speaker (microphone) or, in Chrome and Edge on a computer, in another browser tab, then analyses it (nothing is uploaded)
- Vocals only: plays and saves just the singing of the chosen part, separated from the band by **Demucs** (Meta's AI model) running on your device; asks once before a one-time download of about 110 MB, then works offline. If you say no to the download, a quick filter (centre of the stereo mix, no drums or bass) is used instead
- the song's name and artist, read from the title saved in the file (MP3, M4A, FLAC, OGG, WAV)
- chords with lyrics: the chord numbers (or letters) written above the words, from timed lyrics found on [LRCLIB](https://lrclib.net) when the file has a title, or from lyrics you paste and time by tapping as each line starts; the line being sung lights up as the song plays

## Screenshots

| Home | Results |
| --- | --- |
| ![BrytLab home page](screenshots/1-home-desktop.png) | ![Results at a glance](screenshots/2-results-desktop.png) |
| ![Layers, chord progression and keys patch](screenshots/3-layers-chords-desktop.png) | ![Band sheet and keyboard recipe](screenshots/4-band-sheet-desktop.png) |

| Phone home | Phone results |
| --- | --- |
| <img src="screenshots/5-home-phone.png" alt="BrytLab on a phone" width="300"> | <img src="screenshots/6-results-phone.png" alt="Results on a phone" width="300"> |

Everything runs locally in the browser (no server, no uploads), including the AI vocals. The site installs as an offline app (service worker in `sw.js`), and `index.html` also works on its own: download it and double-click.

Results are informed guesses from signal analysis, not a fingerprint. Confirm by ear.

## Files

- `index.html`: the complete app (built file)
- `template.html` + `analyzer.js`: sources; run `python3 build.py` to rebuild `index.html`
- `test.js`: synthesized test mixes (`node test.js`)
- `ai/`: the AI vocals (Demucs model in five parts, ONNX Runtime Web and `stems-worker.js`), downloaded only when someone asks for clean vocals; how it is built and the licences: `dev/stems/README.md` and `ai/NOTICE.txt`. The Demucs weights are for personal and research use only, so BrytLab stays free and non-commercial.
- `dev/`: the tone library tools. `synth.js` makes reference performances of all 24 tones, `featpar.js` analyses them, `train.js` writes the reference fingerprints into `analyzer.js`, `check.js` scores held-out performances

## Chords

- **Chord AI on the device** (`ai/chords/`): madmom's CNN chord recogniser (Korzeniowski and Widmer 2016) ported to JavaScript (`chordnet.js`, inlined by `build.py`). Weights `chords-v1.bin` (float16, 2 MB) are CC BY-NC-SA 4.0, so BrytLab must stay non-commercial. Re-export with `dev/chords-export.py` in a Python env with madmom 0.16.1.
- **Exact chords (Moises engine)**: `api/chords.js` is a Vercel function that forwards to Music.AI. Set `MUSICAI_API_KEY` and `MUSICAI_WORKFLOW` (slug of a workflow made from the "Transcribe chords" template) in Vercel's environment variables; the button only shows when both are set.
