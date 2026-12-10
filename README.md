# BrytLab

**Use it free: [brytlab.vercel.app](https://brytlab.vercel.app)** (no sign-up, works offline once opened).

**Demo video (1 minute):** [brytlab.vercel.app/brytlab-demo.mp4](https://brytlab.vercel.app/brytlab-demo.mp4)

Song analysis in the browser for producers and music directors. Open a song (up to 5 minutes analysed at once) and BrytLab estimates:

- the keyboard patch from 24 tone types modelled on classic Korg, Yamaha and Nord sounds, including layers/duals such as concert grand + warm pad, and where to find that sound on Nord, Yamaha and Korg keyboards
- matches against **My tones**: fingerprints of your own keyboard patches, recorded or uploaded, saved on your device and shareable with your band as a file
- every layer it can hear: vocal, keys, bass type, kick, snare/clap, hi-hats
- tempo (BPM), the key in sharps and flats (such as E♭ or F♯) and the chord progression in numbers (1 5 6m 4), bar by bar
- a song map of what plays in each 30-second part
- a band sheet you can copy and share
- Listen: hears a song playing on a speaker (microphone) or, in Chrome and Edge on a computer, in another browser tab, then analyses it (nothing is uploaded)
- Remove vocals: plays the chosen part without the lead singer (cancels the centre of a stereo mix, keeps bass and kick) and saves it as a WAV file
- the song's name: read from the title and artist saved in the file, or, with **Name this song**, looked up by the [AudD](https://audd.io) music recognition service from a 12-second clip (sent only when you press the button)

## Screenshots

| Home | Results |
| --- | --- |
| ![BrytLab home page](screenshots/1-home-desktop.png) | ![Results at a glance](screenshots/2-results-desktop.png) |
| ![Layers, chord progression and keys patch](screenshots/3-layers-chords-desktop.png) | ![Band sheet and keyboard recipe](screenshots/4-band-sheet-desktop.png) |

| Phone home | Phone results |
| --- | --- |
| <img src="screenshots/5-home-phone.png" alt="BrytLab on a phone" width="300"> | <img src="screenshots/6-results-phone.png" alt="Results on a phone" width="300"> |

Everything runs locally in the browser (no server, no uploads). The site installs as an offline app (service worker in `sw.js`), and `index.html` also works on its own: download it and double-click.

Results are informed guesses from signal analysis, not a fingerprint. Confirm by ear.

## Files

- `index.html`: the complete app (built file)
- `template.html` + `analyzer.js`: sources; run `python3 build.py` to rebuild `index.html`
- `test.js`: synthesized test mixes (`node test.js`)
- `api/identify.mjs`: Vercel function behind **Name this song**. It keeps the AudD key in the `AUDD_TOKEN` environment variable; the button stays hidden until that is set
- `dev/`: the tone library tools. `synth.js` makes reference performances of all 24 tones, `featpar.js` analyses them, `train.js` writes the reference fingerprints into `analyzer.js`, `check.js` scores held-out performances
