# BrytLab

**Use it free: [brytlab.vercel.app](https://brytlab.vercel.app)** (no sign-up, works offline once opened).

Song analysis in the browser for producers and music directors. Open a song (up to 5 minutes analysed at once) and BrytLab estimates:

- the keyboard patch from 24 tone types modelled on classic Korg, Yamaha and Nord sounds, including layers/duals such as concert grand + warm pad, and where to find that sound on Nord, Yamaha and Korg keyboards
- matches against **My tones**: fingerprints of your own keyboard patches, recorded or uploaded, saved on your device and shareable with your band as a file
- every layer it can hear: vocal, keys, bass type, kick, snare/clap, hi-hats
- tempo (BPM), key, a 16-step groove grid and swing
- a song map of what plays in each 30-second part
- a band sheet you can copy and share

Everything runs locally in the browser (no server, no uploads). The site installs as an offline app (service worker in `sw.js`), and `index.html` also works on its own: download it and double-click.

Results are informed guesses from signal analysis, not a fingerprint. Confirm by ear.

## Files

- `index.html`: the complete app (built file)
- `template.html` + `analyzer.js`: sources; run `python3 build.py` to rebuild `index.html`
- `test.js`: synthesized test mixes (`node test.js`)
- `dev/`: the tone library tools. `synth.js` makes reference performances of all 24 tones, `featpar.js` analyses them, `train.js` writes the reference fingerprints into `analyzer.js`, `check.js` scores held-out performances
