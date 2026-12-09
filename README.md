# BrytLab

Song analysis in the browser for producers and music directors. Open a song (up to 5 minutes analysed at once) and BrytLab estimates:

- the keyboard patch, including layers/duals such as grand piano + warm pad
- every layer it can hear: vocal, keys, bass type, kick, snare/clap, hi-hats
- tempo (BPM), key, a 16-step groove grid and swing
- a song map of what plays in each 30-second part
- a band sheet you can copy and share

Everything runs locally in the browser (no server, no uploads), so `index.html` also works offline: download it and double-click.

Results are informed guesses from signal analysis, not a fingerprint. Confirm by ear.

## Files

- `index.html`: the complete app (built file)
- `template.html` + `analyzer.js`: sources; run `python3 build.py` to rebuild `index.html`
- `test.js`: synthesized test mixes (`node test.js`)
