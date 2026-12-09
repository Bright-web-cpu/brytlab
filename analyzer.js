/* Keyboard tone analyzer: pure JS DSP, runs in browser and Node.
   Input: mid and side Float32Arrays at SR (22050). Output: features + ranked patch guesses. */
(function (root) {
  const SR = 22050, N = 2048, HOP = 512, FPS = SR / HOP;
  const LO = Math.round(150 * N / SR), HI = Math.round(6000 * N / SR);
  const SPLIT = Math.round(2000 * N / SR);

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }

  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  function stft(x) {
    const frames = Math.max(1, Math.floor((x.length - N) / HOP) + 1), B = N / 2;
    const R = new Float32Array(frames * B), I = new Float32Array(frames * B), re = new Float64Array(N), im = new Float64Array(N);
    for (let f = 0; f < frames; f++) {
      const o = f * HOP;
      for (let i = 0; i < N; i++) { re[i] = (x[o + i] || 0) * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k < B; k++) { R[f * B + k] = re[k]; I[f * B + k] = im[k]; }
    }
    return { R, I, frames, B };
  }

  function median(buf, n) { // small-n median via insertion sort
    for (let i = 1; i < n; i++) { const v = buf[i]; let j = i - 1; while (j >= 0 && buf[j] > v) { buf[j + 1] = buf[j]; j--; } buf[j + 1] = v; }
    return buf[n >> 1];
  }

  // Harmonic/percussive separation (median filtering). Returns harmonic magnitude in band LO..HI.
  // Harmonic/percussive separation (median filtering) on magnitude in band LO..HI.
  function hpss(mag, frames, B, K = 17) {
    const W = HI - LO, h = K >> 1, buf = new Float32Array(K);
    const out = new Float32Array(frames * W);
    for (let f = 0; f < frames; f++) for (let k = 0; k < W; k++) {
      let n = 0;
      for (let d = -h; d <= h; d++) { const ff = f + d; if (ff >= 0 && ff < frames) buf[n++] = mag[ff * B + LO + k]; }
      const Hm = median(buf, n);
      n = 0;
      for (let d = -h; d <= h; d++) { const kk = LO + k + d; if (kk >= 0 && kk < B) buf[n++] = mag[f * B + kk]; }
      const Pm = median(buf, n), a = Hm * Hm, b = Pm * Pm;
      out[f * W + k] = a + b > 0 ? mag[f * B + LO + k] * a / (a + b) : 0;
    }
    return { H: out, W };
  }

  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const ramp = (x, a, b) => clamp((x - a) / (b - a)); // 0 at a, 1 at b (a>b allowed)
  const db = (x) => 10 * Math.log10(x + 1e-12);
  const mean = (a) => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
  const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

  // Strength of periodic modulation (3.5–8 Hz) in a dB envelope, returns {depth (dB), rate}
  function modulation(env) {
    const L = env.length; if (L < FPS * 3) return { depth: 0, rate: 0 };
    const hp = env.map((_, i) => { let s = 0, n = 0; for (let d = -12; d <= 12; d++) if (env[i + d] !== undefined) { s += env[i + d]; n++; } return env[i] - s / n; });
    let best = 0, rate = 0; const spec = [];
    for (let fr = 1.5; fr <= 12; fr += 0.25) {
      let re = 0, im = 0; for (let i = 0; i < L; i++) { const a = 2 * Math.PI * fr * i / FPS; re += hp[i] * Math.cos(a); im += hp[i] * Math.sin(a); }
      const p = 2 * Math.hypot(re, im) / L; spec.push(p);
      if (fr >= 3.5 && fr <= 8 && p > best) { best = p; rate = fr; }
    }
    const floor = pct(spec, 0.5) || 1e-6;
    return { depth: best * clamp((best / floor - 1.5) / 2), rate }; // only count it if it is a clear peak
  }

  function analyze(left, right, onProgress = () => {}, opts = {}) {
    right = right || left;
    const SL = stft(left); onProgress(0.2);
    const SRt = stft(right); onProgress(0.4);
    const { frames, B } = SL;
    const mag = new Float32Array(frames * B), sideP = new Float32Array(frames * B);
    const Lp = new Float32Array(frames), Rp = new Float32Array(frames);
    for (let f = 0; f < frames; f++) for (let k = 0; k < B; k++) {
      const i = f * B + k, mr = (SL.R[i] + SRt.R[i]) / 2, mi = (SL.I[i] + SRt.I[i]) / 2, sr = (SL.R[i] - SRt.R[i]) / 2, si = (SL.I[i] - SRt.I[i]) / 2;
      mag[i] = Math.hypot(mr, mi); sideP[i] = sr * sr + si * si;
      if (k >= LO && k < HI) { Lp[f] += SL.R[i] ** 2 + SL.I[i] ** 2; Rp[f] += SRt.R[i] ** 2 + SRt.I[i] ** 2; }
    }
    const { H, W } = hpss(mag, frames, B); onProgress(0.7);
    const hz = (k) => (LO + k) * SR / N;

    const E = new Float32Array(frames), Elo = new Float32Array(frames), Ehi = new Float32Array(frames), C = new Float32Array(frames);
    const Me = new Float32Array(frames), Se = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      let e = 0, lo = 0, hi = 0, c = 0, a = 0, me = 0, se = 0;
      for (let k = 0; k < W; k++) {
        const m = H[f * W + k], v = m * m; e += v; a += m; c += m * hz(k);
        if (LO + k < SPLIT) lo += v; else hi += v;
        me += mag[f * B + LO + k] ** 2; se += sideP[f * B + LO + k];
      }
      E[f] = e; Elo[f] = lo; Ehi[f] = hi; C[f] = a > 0 ? c / a : 0; Me[f] = me; Se[f] = se;
    }
    let Emax = 0; for (const v of E) if (v > Emax) Emax = v; Emax = Emax || 1;
    const act = (f) => E[f] > Emax * 3e-3;
    const active = []; for (let f = 0; f < frames; f++) if (act(f)) active.push(f);

    // Quarter-octave band energies of the harmonic layer, lightly smoothed (averages out chorus beating)
    const edges = []; for (let fr = 150; fr < 6000; fr *= 2 ** 0.25) edges.push(Math.round(fr * N / SR) - LO);
    const NB = edges.length - 1, Bd = new Float32Array(frames * NB);
    for (let f = 0; f < frames; f++) for (let b = 0; b < NB; b++) { let s = 0; for (let k = edges[b]; k < edges[b + 1]; k++) s += H[f * W + k] ** 2; Bd[f * NB + b] = s; }
    const Bs = new Float32Array(frames * NB);
    for (let f = 0; f < frames; f++) for (let b = 0; b < NB; b++) { let s = 0, n = 0; for (let d = -5; d <= 5; d++) if (f + d >= 0 && f + d < frames) { s += Bd[(f + d) * NB + b]; n++; } Bs[f * NB + b] = s / n; }

    // Sustain ratio: per band, min vs max energy in a sliding ~1s window. Decaying notes -> low, held tones -> high.
    const SW = Math.round(1.0 * FPS), sus = [];
    for (let f = 0; f + SW < frames; f += 2) {
      if (!act(f + (SW >> 1))) continue;
      let mn = 0, mx = 0;
      for (let b = 0; b < NB; b++) { let lo = Infinity, hi = 0; for (let d = 0; d < SW; d++) { const v = Bs[(f + d) * NB + b]; if (v < lo) lo = v; if (v > hi) hi = v; } mn += lo; mx += hi; }
      sus.push(mn / (mx + 1e-12));
    }

    // Onsets: relative rise in band magnitudes
    const flux = new Float32Array(frames);
    for (let f = 1; f < frames; f++) {
      let up = 0, ref = 0;
      for (let b = 0; b < NB; b++) { const a = Math.sqrt(Bd[f * NB + b]), p = Math.sqrt(Bd[(f - 1) * NB + b]); if (a > p) up += a - p; ref += Math.sqrt(Bs[f * NB + b]); }
      flux[f] = act(f) ? up / (ref + 1e-9) : 0;
    }
    const onsets = [], minGap = Math.round(0.1 * FPS);
    for (let f = 2; f < frames - 2; f++) {
      let lm = 0; for (let d = -10; d <= 10; d++) if (f + d >= 0 && f + d < frames) lm += flux[f + d]; lm /= 21;
      if (flux[f] >= flux[f - 1] && flux[f] > flux[f + 1] && flux[f] > Math.max(1.5 * lm, 0.15)) {
        if (onsets.length && f - onsets[onsets.length - 1] < minGap) { if (flux[f] > flux[onsets[onsets.length - 1]]) onsets[onsets.length - 1] = f; }
        else onsets.push(f);
      }
    }

    const floors = [], rises = [], decays = [], hiDecays = [], transC = [], lateC = [], transW = [], lateW = [];
    for (let i = 0; i < onsets.length; i++) {
      const o = onsets[i], end = Math.min(frames - 1, (onsets[i + 1] ?? frames) - 1);
      let pk = o; for (let f = o; f <= Math.min(end, o + 3); f++) if (E[f] > E[pk]) pk = f;
      rises.push(db(E[pk]) - db(E[Math.max(0, o - 3)]));
      transC.push(C[pk]); transW.push(Se[pk] / (Me[pk] + 1e-12));
      const len = end - pk;
      if (len >= Math.round(0.2 * FPS)) {
        const L = Math.min(len, Math.round(0.5 * FPS));
        const slope = (arr) => { let sx = 0, sy = 0, sxx = 0, sxy = 0; for (let j = 0; j <= L; j++) { const y = db(arr[pk + j]); sx += j; sy += y; sxx += j * j; sxy += j * y; } const n = L + 1; return (n * sxy - sx * sy) / (n * sxx - sx * sx) * FPS; };
        decays.push(slope(E)); hiDecays.push(slope(Ehi) - slope(Elo));
        if (len >= Math.round(0.35 * FPS)) { let m = Infinity; for (let f = end - 2; f <= end; f++) m = Math.min(m, E[f]); floors.push(db(m) - db(E[pk]) - slope(E) * 0 ); }
        for (let f = Math.max(pk + 3, end - 3); f <= end; f++) { lateC.push(C[f]); lateW.push(Se[f] / (Me[f] + 1e-12)); }
      }
    }
    const mE = modulation(active.map((f) => db(E[f])));
    const mPan = modulation(active.map((f) => db(Lp[f]) - db(Rp[f])));
    const allW = active.map((f) => Se[f] / (Me[f] + 1e-12));
    const allC = active.map((f) => C[f]);
    const features = {
      sustain: sus.length ? pct(sus, 0.5) : 0,
      onsetRate: onsets.length / (frames / FPS),
      attackDb: rises.length ? pct(rises, 0.6) : 0,
      decayDbS: decays.length ? pct(decays, 0.5) : 0,
      floorDb: floors.length ? pct(floors, 0.5) : 0,
      hiDecayDbS: hiDecays.length ? pct(hiDecays, 0.5) : 0,
      centroid: pct(allC, 0.5),
      transCentroid: transC.length ? pct(transC, 0.5) : pct(allC, 0.5),
      lateCentroid: lateC.length ? pct(lateC, 0.5) : pct(allC, 0.5),
      hiShare: mean(active.map((f) => Ehi[f] / (E[f] + 1e-12))),
      width: pct(allW, 0.5), widthTrans: transW.length ? pct(transW, 0.5) : pct(allW, 0.5), widthLate: lateW.length ? pct(lateW, 0.5) : pct(allW, 0.5),
      tremDb: mE.depth, tremRate: mE.rate, panDb: mPan.depth, panRate: mPan.rate,
      harmonicShare: mean(active.map((f) => E[f] / (Me[f] + 1e-12))),
      notes: decays.length, seconds: frames / FPS,
    };
    onProgress(0.95);
    let guess = classify(features);
    if (opts.noLayers) return { features, guess };
    let layers = mixLayers(mag, sideP, frames, B, guess, features);
    const vocal = layers.find((l) => l.kind === 'voice');
    if (vocal && vocal.conf > 0.3) {
      // Vocals usually sit in the centre: read the keys again from the stereo sides only and keep the clearer reading.
      const sd = left.map((v, i) => (v - right[i]) / 2);
      const alt = analyze(sd, sd, () => {}, { noLayers: true });
      if (alt.guess.confidence > guess.confidence) { const m = layers.music; guess = alt.guess; guess.fromSides = true; layers = mixLayers(mag, sideP, frames, B, guess, alt.features); layers.music = layers.music || m; }
    }
    const music = layers.music;
    return { features, guess, layers: Array.from(layers), music, env: Array.from(E, (v) => v / Emax), onsets, fps: FPS };
  }

  // Fuzzy scoring of patch families from features (calibrated on synthesized references).
  function classify(f) {
    const perc = ramp(f.attackDb, 4, 8);                  // hammer / tine / mallet attack
    const decaying = ramp(f.decayDbS, -4, -12);           // notes fade after the strike
    const steady = 1 - ramp(f.decayDbS, -3, -9);
    const slow = 1 - perc, padSteady = slow * (0.4 + 0.6 * (1 - ramp(f.decayDbS, -5, -14)));
    const warm = ramp(f.lateCentroid, 1000, 650), bright = ramp(f.lateCentroid, 850, 1250);
    const wide = ramp(f.widthLate, 0.2, 0.8), narrow = 1 - wide;
    const wobble = Math.max(ramp(f.panDb, 2, 8), ramp(f.tremDb, 1.8, 4)); // tremolo / autopan / leslie
    const hiFast = ramp(f.hiDecayDbS, 0, -30);            // upper partials die first
    const tBright = ramp(f.transCentroid, 700, 1300);

    const P = {
      'Acoustic grand piano': perc * decaying * (0.5 + 0.5 * hiFast) * (1 - 0.7 * wobble) * ramp(f.transCentroid, 450, 700),
      'Electric piano (Rhodes-style)': perc * decaying * (0.45 + 0.55 * wobble) * (1 - 0.5 * tBright) * (0.5 + 0.5 * ramp(f.transCentroid, 750, 500)),
      'FM / digital electric piano': perc * decaying * tBright * (0.4 + 0.6 * ramp(f.hiShare, 0.1, 0.35)) * (1 - 0.4 * hiFast),
      'Bells / mallets': perc * ramp(f.decayDbS, -3, -8) * ramp(f.hiShare, 0.2, 0.5),
      'Drawbar organ': steady * narrow * (0.55 + 0.45 * Math.max(wobble, ramp(f.sustain, 0.3, 0.7))) * (1 - 0.3 * ramp(f.lateCentroid, 1300, 2200)),
      'Warm pad': padSteady * warm * (0.35 + 0.65 * wide),
      'Bright / synth pad': padSteady * bright * (0.35 + 0.65 * wide) * 0.95,
      'Strings ensemble': padSteady * ramp(f.lateCentroid, 800, 1200) * (0.35 + 0.65 * wide) * (0.75 + 0.25 * ramp(f.lateCentroid - f.transCentroid, 0, 150)),
    };
    const ranked = Object.entries(P).map(([name, s]) => ({ name, score: clamp(s) })).sort((a, b) => b.score - a.score);
    const primary = ranked[0];
    const sustained = ['Warm pad', 'Bright / synth pad', 'Strings ensemble', 'Drawbar organ'];
    // Layer evidence: a struck sound whose sustained part is wider, flatter, or holds up more than a struck sound alone.
    const cues = {
      widthGain: ramp(f.widthLate - f.widthTrans, 0.03, 0.25) * (1 - ramp(f.panDb, 3, 8)),
      floor: ramp(f.floorDb, -12, -6),
      flatterDecay: ramp(f.decayDbS, -24, -12),
      held: ramp(f.sustain, 0.02, 0.15),
    };
    const layerGap = sustained.includes(primary.name) ? 0 : clamp(perc * (0.45 * cues.widthGain + 0.25 * cues.floor + 0.15 * cues.flatterDecay + 0.15 * cues.held) * 1.6);
    let layer = null;
    if (layerGap >= 0.33) {
      const lift = f.lateCentroid - f.transCentroid;
      const name = lift > 60 ? (f.lateCentroid > 1500 ? 'Bright / synth pad' : 'Strings ensemble') : 'Warm pad';
      layer = { name, score: layerGap, cues };
    }
    const evidence = ramp(f.notes, 2, 12) * 0.5 + ramp(f.seconds, 4, 15) * 0.5;
    const margin = primary.score - ranked[1].score;
    const confidence = 0.9 * clamp(primary.score * (0.55 + 0.45 * evidence) * (0.7 + 0.6 * margin) * (0.6 + 0.4 * ramp(f.harmonicShare, 0.3, 0.7)));
    return { ranked, primary, layer, layerGap, cues, confidence };
  }

  // Whole-mix layer detection: drums, bass, lead voice, plus the keyboard result.
  function mixLayers(mag, sideP, frames, B, guess, kf) {
    const bin = (hz) => Math.max(1, Math.min(B - 1, Math.round(hz * N / SR)));
    const K = 17, h = K >> 1, buf = new Float32Array(K);
    const Hm = new Float32Array(frames * B), Pm = new Float32Array(frames * B);
    for (let f = 0; f < frames; f++) for (let k = 1; k < B; k++) {
      let n = 0; for (let d = -h; d <= h; d++) { const ff = f + d; if (ff >= 0 && ff < frames) buf[n++] = mag[ff * B + k]; }
      const a = median(buf, n) ** 2; n = 0;
      for (let d = -h; d <= h; d++) { const kk = k + d; if (kk >= 1 && kk < B) buf[n++] = mag[f * B + kk]; }
      const b = median(buf, n) ** 2, m = mag[f * B + k], t = a + b || 1e-20;
      Hm[f * B + k] = m * a / t; Pm[f * B + k] = m * b / t;
    }
    const bandE = (M, lo, hi) => { const a = bin(lo), b = bin(hi), out = new Float32Array(frames); for (let f = 0; f < frames; f++) { let s = 0; for (let k = a; k < b; k++) s += M[f * B + k] ** 2; out[f] = s; } return out; };
    const flat = (f, lo, hi) => { const a = bin(lo), b = bin(hi); let g = 0, m = 0; for (let k = a; k < b; k++) { const v = Pm[f * B + k] ** 2 + 1e-12; g += Math.log(v); m += v; } const n = b - a; return Math.exp(g / n) / (m / n); };
    let tot = 0; const totF = new Float32Array(frames);
    for (let f = 0; f < frames; f++) { let s = 0; for (let k = 1; k < B; k++) s += mag[f * B + k] ** 2; totF[f] = s; tot += s; }
    const secs = frames / FPS;
    // Hits: local peaks in a percussive band envelope that stand well above their surroundings.
    function hits(env, minRatio) {
      const out = []; const mx = Math.max(...env) || 1;
      for (let f = 2; f < frames - 2; f++) {
        if (!(env[f] > env[f - 1] && env[f] >= env[f + 1] && env[f] > mx * 0.05)) continue;
        let loc = []; for (let d = -12; d <= 12; d++) if (env[f + d] !== undefined) loc.push(env[f + d]);
        if (env[f] > minRatio * pct(loc, 0.5) && (!out.length || f - out[out.length - 1] > 3)) out.push(f);
      }
      return out;
    }
    const regular = (hs) => { if (hs.length < 4) return 0; const d = []; for (let i = 1; i < hs.length; i++) d.push(hs[i] - hs[i - 1]); const base = pct(d, 0.3) || 1; return mean(d.map((x) => { const r = x / base; return 1 - Math.min(1, Math.abs(r - Math.round(r)) * 2); })); };
    const share = (env) => env.reduce((a, b) => a + b, 0) / (tot || 1);
    const L = [];
    const add = (name, detail, conf, kind) => { if (conf >= 0.25) L.push({ name, detail, conf: clamp(conf), kind }); };

    // Kick: low-band percussive hits
    const kE = bandE(Pm, 35, 130), kHarm = bandE(Hm, 35, 130), kH = hits(kE, 4).filter((f) => kE[f] > 0.8 * kHarm[f]);
    add('Kick drum', kH.length ? `About ${Math.round(kH.length / secs * 60)} hits a minute` : '', ramp(kH.length / secs, 0.3, 1.2) * ramp(share(kE), 0.002, 0.02) * (0.6 + 0.4 * regular(kH)), 'drums');
    // Snare / clap: noisy hits in 1.5–5 kHz with body
    const sE = bandE(Pm, 1500, 5000), sH = hits(sE, 4).filter((f) => flat(f, 1500, 8000) > 0.25);
    const snareFlat = sH.length ? mean(sH.map((f) => flat(f, 1500, 8000))) : 0;
    add('Snare or clap', sH.length ? (snareFlat > 0.5 ? 'Bright and noisy, clap-like' : 'Snare-like crack') + `, ${Math.round(sH.length / secs * 60)} hits a minute` : '', ramp(sH.length / secs, 0.25, 1) * ramp(share(sE), 0.0005, 0.006), 'drums');
    // Hats / shakers: noisy hits above 6 kHz, usually fast and regular
    const hE = bandE(Pm, 6000, 10800), hH = hits(hE, 2.5).filter((f) => flat(f, 6000, 10800) > 0.3);
    const hr = hH.length / secs;
    add(hr > 6 ? 'Hi-hats (fast 16th notes or rolls)' : 'Hi-hats or shaker', hH.length ? `About ${Math.round(hr * 60)} hits a minute` : '', ramp(hr, 0.8, 3) * ramp(share(hE), 0.0002, 0.003), 'drums');

    // Bass: harmonic energy below ~150 Hz
    const bE = bandE(Hm, 35, 160), bSub = bandE(Hm, 35, 75), bUp = bandE(Hm, 160, 500);
    const bShare = share(bE), subRatio = bSub.reduce((a, b) => a + b, 0) / (bE.reduce((a, b) => a + b, 0) || 1);
    const bMid = bandE(Hm, 160, 1000), bMax = Math.max(...bE) || 1;
    const dominance = bE.reduce((a, b) => a + b, 0) / (bE.reduce((a, b) => a + b, 0) + bMid.reduce((a, b) => a + b, 0) + 1e-12);
    const duty = Array.from(bE).filter((v) => v > bMax * 0.1).length / frames;
    if (bShare > 0.05 && duty > 0.35 && dominance > 0.55) {
      const bh = hits(bE.map((v, i) => v), 2.2), dec = [];
      for (const o of bh) { let pk = o; for (let f = o; f < Math.min(frames, o + 3); f++) if (bE[f] > bE[pk]) pk = f; if (pk + 10 < frames) dec.push((db(bE[pk + 10]) - db(bE[pk])) / (10 / FPS)); }
      const d = dec.length ? pct(dec, 0.5) : 0;
      const type = d < -10 ? (subRatio > 0.6 ? 'Deep plucked bass or 808 with a decaying boom' : 'Plucked bass (bass guitar or plucky synth bass)') : (subRatio > 0.6 ? 'Deep sustained sub bass' : 'Sustained synth bass or held bass guitar notes');
      add('Bass', type, ramp(bShare, 0.05, 0.2) * ramp(duty, 0.35, 0.6) * ramp(dominance, 0.55, 0.75), 'bass');
    }

    // Lead voice: a centred, dominant pitch in 150–1100 Hz that glides and wobbles instead of sitting on fixed notes.
    const a = bin(150), b = bin(1100), pitch = new Float32Array(frames), side = new Float32Array(frames), dom = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      let pk = a, e = 0, se = 0; for (let k = a; k < b; k++) { const v = mag[f * B + k]; e += v * v; se += sideP[f * B + k]; if (v > mag[f * B + pk]) pk = k; }
      const y0 = mag[f * B + pk - 1], y1 = mag[f * B + pk], y2 = mag[f * B + pk + 1], den = y0 - 2 * y1 + y2;
      pitch[f] = (pk + (den ? 0.5 * (y0 - y2) / den : 0)) * SR / N; side[f] = se / (e + 1e-12);
      let near = 0; for (let k = Math.max(a, pk - 2); k <= Math.min(b - 1, pk + 2); k++) near += mag[f * B + k] ** 2; dom[f] = near / (e + 1e-12);
    }
    let glide = 0, steadyN = 0, voiced = 0;
    for (let f = 1; f < frames; f++) {
      if (dom[f] < 0.25 || dom[f - 1] < 0.25 || totF[f] < 1e-6) continue;
      const c = Math.abs(1200 * Math.log2(pitch[f] / pitch[f - 1]));
      if (c < 100) { voiced++; if (c > 6 && c < 80) glide++; else if (c <= 6) steadyN++; }
    }
    const gl = voiced ? glide / voiced : 0, centred = 1 - ramp(pct(Array.from(side), 0.5), 0.15, 0.5);
    add('Lead vocal (or a gliding lead line)', gl > 0.5 ? 'Pitch slides and vibrato, sitting in the centre' : 'Some sliding pitch in the centre', ramp(gl, 0.3, 0.6) * ramp(voiced / frames, 0.1, 0.4) * (0.4 + 0.6 * centred), 'voice');

    // Keyboard layers from the main classifier
    const g = guess, vox = L.find((l) => l.kind === 'voice'), notBass = (1 - (bShare > 0.05 ? ramp(dominance, 0.75, 0.9) : 0)) * (vox && !g.fromSides ? 1 - 0.6 * vox.conf : 1) * ramp(kf.harmonicShare, 0.3, 0.5);
    if (g.primary.score >= 0.15) add(g.primary.name, g.layer ? 'Main struck sound' : (kf.widthLate > 0.4 ? 'Wide in stereo' : 'Main keyboard sound'), g.primary.score * (0.5 + 0.5 * g.confidence) * notBass, 'keys');
    if (vox && !L.some((l) => l.kind === 'keys') && g.primary.score >= 0.15) add(`Keyboard or pad, probably ${g.primary.name.toLowerCase()}`, 'Hard to read under the vocal: select a section without singing for a clearer answer', 0.3 * ramp(kf.harmonicShare, 0.3, 0.5), 'keys');
    if (g.layer) add(g.layer.name, 'Layered under the main keyboard sound', g.layer.score * notBass, 'keys');
    const second = g.ranked.find((r) => r !== g.primary && (!g.layer || r.name !== g.layer.name) && r.score >= 0.5);
    if (second) add(second.name, 'Possible extra layer or alternative reading', second.score * 0.6 * notBass, 'keys');
    const has = (re) => L.some((l) => re.test(l.name));
    L.music = musicInfo(mag, Hm, Pm, frames, B, bandE, { kE, sE, hE, bE, hH, sH, kH }, [has(/^Kick/), has(/^Snare/), has(/^Hi-hats/), has(/^Bass/), L.some((l) => l.kind === 'keys')]);
    return L.sort((x, y) => ['voice', 'keys', 'bass', 'drums'].indexOf(x.kind) - ['voice', 'keys', 'bass', 'drums'].indexOf(y.kind) || y.conf - x.conf);
  }

  // Tempo, key and a 16-step groove grid.
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  function corr(a, b) { const ma = mean(a), mb = mean(b); let n = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); x += (a[i] - ma) ** 2; y += (b[i] - mb) ** 2; } return n / Math.sqrt(x * y + 1e-12); }
  function musicInfo(mag, Hm, Pm, frames, B, bandE, bands, present) {
    const secs = frames / FPS;
    // onset strength: log spectral flux over the whole spectrum
    const os = new Float32Array(frames);
    for (let f = 1; f < frames; f++) { let s = 0; for (let k = 2; k < B; k++) { const d = Math.log1p(100 * mag[f * B + k]) - Math.log1p(100 * mag[(f - 1) * B + k]); if (d > 0) s += d; } os[f] = s; }
    const om = mean(Array.from(os)); for (let f = 0; f < frames; f++) os[f] = Math.max(0, os[f] - om);
    // tempo: comb autocorrelation (beat and its multiples), then fine search of period and phase
    const ac = (lag) => { const l0 = Math.floor(lag), fr = lag - l0; let s0 = 0, s1 = 0; for (let f = 0; f + l0 + 1 < frames; f++) { s0 += os[f] * os[f + l0]; s1 += os[f] * os[f + l0 + 1]; } return ((1 - fr) * s0 + fr * s1) / (frames - lag); };
    const cands = [];
    for (let bpm = 60; bpm <= 190; bpm += 0.5) {
      const lag = 60 * FPS / bpm; let v = 0;
      for (let m = 1; m <= 4; m++) if (m * lag < frames * 0.6) v += ac(m * lag) / Math.sqrt(m);
      v += 0.5 * ac(lag / 2);
      cands.push({ bpm, v: v * Math.exp(-0.5 * (Math.log2(bpm / 115) / 1.0) ** 2) });
    }
    cands.sort((x, y) => y.v - x.v);
    const vals = cands.map((c) => c.v), meanV = mean(vals) || 1e-9;
    const lin = (t) => { const i = Math.floor(t), fr = t - i; return i >= 0 && i + 1 < frames ? os[i] * (1 - fr) + os[i + 1] * fr : 0; };
    const gridScore = (bpm) => { const P = 60 * FPS / bpm; let bestS = -1, bestO = 0; for (let o = 0; o < P; o += 0.25) { let s = 0, n = 0; for (let t = o; t < frames - 1; t += P / 2) { s += lin(t) * (n % 2 ? 0.6 : 1); n++; } s /= n || 1; if (s > bestS) { bestS = s; bestO = o; } } return { s: bestS, o: bestO }; };
    let bpm = cands[0].bpm, gs = gridScore(bpm);
    for (let d = -2; d <= 2; d += 0.1) { const b2 = cands[0].bpm + d, g2 = gridScore(b2); if (g2.s > gs.s) { gs = g2; bpm = b2; } }
    const rival = cands.find((c) => Math.abs(c.bpm - cands[0].bpm) > 4 && Math.abs(c.bpm / cands[0].bpm - 2) > 0.05 && Math.abs(c.bpm / cands[0].bpm - 0.5) > 0.03);
    const tempoConf = clamp(((cands[0].v - (rival ? rival.v : 0)) / (cands[0].v + 1e-12)) * 2.2) * clamp((cands[0].v / meanV - 1) / 1.5) * ramp(secs, 4, 12);
    const beat = 60 * FPS / bpm, at = (arr, t) => { const i = Math.round(t); return i >= 0 && i < frames ? arr[i] : 0; };
    const ph = gs.o;
    const kick = bands.kE; let db0 = 0, dv = -1;
    for (let j = 0; j < 4; j++) { let s = 0; for (let t = ph + j * beat; t < frames; t += 4 * beat) s += Math.max(at(kick, t), at(kick, t + 1)); if (s > dv) { dv = s; db0 = j; } }
    let start = ph + db0 * beat; while (start - 4 * beat >= -beat / 8) start -= 4 * beat;
    // groove grid: average novelty per 16th step across bars, per instrument band
    const nov = (env) => { const out = new Float32Array(frames); for (let f = 1; f < frames; f++) out[f] = Math.max(0, Math.sqrt(env[f]) - Math.sqrt(env[f - 1])); return out; };
    const kAll = bandE(Hm, 150, 4000);
    const rows = [['Kick', nov(bands.kE)], ['Snare / clap', nov(bands.sE)], ['Hi-hats', nov(bands.hE)], ['Bass', nov(bands.bE)], ['Keys / chords', nov(kAll)]];
    const step = beat / 4, bars = Math.max(1, Math.floor((frames - start) / (16 * step)));
    const grid = rows.map(([name, env], ri) => {
      const cells = new Array(16).fill(0); let n = 0;
      for (let bar = 0; bar < bars; bar++) { n++; for (let i = 0; i < 16; i++) { const t = start + (bar * 16 + i) * step; let m = 0; for (let d = -1; d <= 1; d++) m = Math.max(m, at(env, t + d)); cells[i] += m; } }
      const mx = Math.max(...cells) || 1, tot = mean(Array.from(env)) * 16 * 3 * n;
      return { name, cells: cells.map((c) => c / mx), active: present[ri] && mx > 1e-6 };
    });
    // swing: where do off-beat 16ths land? Look at hats (or the busiest row) between grid points.
    let swing = 0;
    { // swing from alternating long/short gaps between the busiest hits (phase-free)
      const hs = grid[2].active && bands.hH.length > 8 ? bands.hH : bands.sH.concat(bands.kH).sort((a, b) => a - b);
      const gaps = []; for (let i = 1; i < hs.length; i++) gaps.push(hs[i] - hs[i - 1]);
      const r = []; for (let i = 0; i + 1 < gaps.length; i++) { const a = gaps[i], b = gaps[i + 1]; if (a + b > step * 1.4 && a + b < step * 2.6) r.push(Math.abs(a - b) / (a + b)); }
      swing = r.length >= 6 ? clamp((pct(r, 0.5) - 0.08) / 0.3) : 0; }
    if (!(grid[0].active || grid[1].active || grid[2].active) || tempoConf < 0.2) swing = Math.min(swing, 0.1);
    // feel label
    const g = Object.fromEntries(grid.map((r) => [r.name, r]));
    const on = (r, i) => r.active && r.cells[i] > 0.5;
    let feel = grid.slice(0, 3).some((r) => r.active) ? 'Straight groove' : 'No drums: pulse taken from the other instruments';
    if ([0, 4, 8, 12].every((i) => on(g.Kick, i))) feel = 'Four-on-the-floor (dance / house)';
    else if (on(g['Snare / clap'], 8) && !on(g['Snare / clap'], 4) && !on(g['Snare / clap'], 12)) feel = 'Half-time feel (snare on 3)';
    else if (on(g['Snare / clap'], 4) && on(g['Snare / clap'], 12)) feel = 'Backbeat (snare on 2 and 4)';
    if (g['Hi-hats'].active && g['Hi-hats'].cells.filter((c) => c > 0.5).length >= 12) feel += ', busy 16th hats';
    if (swing > 0.18) feel += ', swung';
    // key from a chromagram of the harmonic layer
    const chroma = new Array(12).fill(0);
    for (let k = Math.round(55 * N / SR); k < Math.round(2000 * N / SR); k++) {
      const hz = k * SR / N, pc = ((Math.round(12 * Math.log2(hz / 261.63)) % 12) + 12) % 12; let s = 0;
      for (let f = 0; f < frames; f++) s += Hm[f * B + k];
      chroma[pc] += s;
    }
    let hTot = 0, aTot = 0; for (let i = 0; i < Hm.length; i += 7) { hTot += Hm[i] ** 2; aTot += mag[i] ** 2; }
    const harm = hTot / (aTot + 1e-12), kk = keyFromChroma(chroma, harm);
    const cmax = Math.max(...chroma) || 1;
    return { swingPct: Math.round(50 + swing * 25), bpm: Math.round(bpm * 2) / 2, tempoConf, altBpm: [Math.round(bpm / 2), Math.round(bpm * 2)], key: kk.key, keyConf: kk.keyConf, altKey: kk.altKey, harm, chroma: chroma.map((c) => c / cmax), notes: NOTES, grid, swing, feel, bars, start: start / FPS };
  }

  function keyFromChroma(chroma, harm) {
    const keys = [];
    for (let r = 0; r < 12; r++) { const rot = (p) => p.map((_, i) => p[(i - r + 12) % 12]); keys.push({ name: `${NOTES[r]} major`, v: corr(chroma, rot(MAJ)) }, { name: `${NOTES[r]} minor`, v: corr(chroma, rot(MIN)) }); }
    keys.sort((a, b) => b.v - a.v);
    return { key: keys[0].name, altKey: keys[1].name, keyConf: clamp((keys[0].v - 0.3) / 0.5) * clamp(0.4 + (keys[0].v - keys[1].v) * 8) * ramp(harm, 0.2, 0.5) };
  }

  const SHORTN = { 'Acoustic grand piano': 'Grand piano', 'Electric piano (Rhodes-style)': 'Electric piano', 'FM / digital electric piano': 'FM e-piano', 'Bells / mallets': 'Bells', 'Drawbar organ': 'Organ', 'Warm pad': 'Warm pad', 'Bright / synth pad': 'Synth pad', 'Strings ensemble': 'Strings' };
  function summary(r) {
    const keys = r.layers.filter((l) => l.kind === 'keys');
    const patch = keys.length && SHORTN[r.guess.primary.name] ? SHORTN[r.guess.primary.name] + (r.guess.layer ? ` + ${SHORTN[r.guess.layer.name]}` : '') : '';
    return { bpm: r.music.bpm, patch, parts: r.layers.filter((l) => l.conf >= 0.4).map((l) => ({ kind: l.kind, name: l.kind === 'keys' ? (SHORTN[l.name] || 'Keys') : l.name.replace(/ \(.*\)$/, '').replace('Lead vocal', 'Vocal') })) };
  }

  // Long selections: analyse in ~30 s parts, then combine. Keeps memory flat and gives a section timeline.
  function analyzeLong(left, right, onProgress = () => {}) {
    right = right || left;
    const len = left.length;
    if (len <= 40 * SR) {
      const r = analyze(left, right, onProgress), t1 = len / SR;
      r.sections = [{ t0: 0, t1, ...summary(r) }]; r.music.segments = [{ t0: 0, t1, bpm: r.music.bpm, start: r.music.start }];
      delete r.env; delete r.onsets; return r;
    }
    const n = Math.round(len / (30 * SR)), seg = Math.ceil(len / n), parts = [];
    for (let i = 0; i < n; i++) {
      const a = i * seg, b = Math.min(len, a + seg);
      const r = analyze(left.subarray(a, b), right.subarray(a, b), (p) => onProgress((i + p) / n, i + 1, n));
      parts.push({ t0: a / SR, t1: b / SR, r });
    }
    return merge(parts);
  }
  function merge(parts) {
    const n = parts.length, keyed = (p) => p.r.layers.some((l) => l.kind === 'keys');
    // tempo: fold half/double readings onto the most confident one, then weighted median
    const ref = parts.reduce((a, b) => (b.r.music.tempoConf > a.r.music.tempoConf ? b : a)).r.music.bpm;
    const bp = parts.map((p) => { let v = p.r.music.bpm; while (v / ref > 1.5) v /= 2; while (ref / v > 1.5) v *= 2; return { v, w: p.r.music.tempoConf + 0.05 }; }).sort((a, b) => a.v - b.v);
    const half = bp.reduce((s, x) => s + x.w, 0) / 2; let acc = 0, bpm = bp[0].v; for (const x of bp) { acc += x.w; if (acc >= half) { bpm = x.v; break; } }
    const agree = bp.filter((x) => Math.abs(x.v - bpm) <= 2).length / n;
    const tempoConf = clamp(mean(parts.map((p) => p.r.music.tempoConf)) * (0.4 + 0.6 * agree) * 1.1);
    // key: pool chroma from every part
    const chroma = new Array(12).fill(0); let hw = 0;
    for (const p of parts) { const w = p.r.music.harm; hw += w; p.r.music.chroma.forEach((c, i) => { chroma[i] += c * w; }); }
    const kk = keyFromChroma(chroma, hw / n);
    // clearest keys reading and clearest groove
    const kp = parts.filter(keyed).sort((a, b) => b.r.guess.confidence - a.r.guess.confidence)[0] || parts.reduce((a, b) => (b.r.guess.confidence > a.r.guess.confidence ? b : a));
    const drums = (p) => p.r.layers.filter((l) => l.kind === 'drums').length;
    const gp = parts.reduce((a, b) => ((drums(b) + 0.5) * (b.r.music.tempoConf + 0.1) > (drums(a) + 0.5) * (a.r.music.tempoConf + 0.1) ? b : a));
    const gm = gp.r.music;
    const music = { ...gm, bpm: Math.round(bpm * 2) / 2, tempoConf, altBpm: [Math.round(bpm / 2), Math.round(bpm * 2)], key: kk.key, keyConf: kk.keyConf, altKey: kk.altKey, chroma,
      segments: parts.map((p) => ({ t0: p.t0, t1: p.t1, bpm: p.r.music.bpm, start: p.r.music.start })), grooveFrom: [gp.t0, gp.t1] };
    // layers: strongest reading of each, with how much of the song it covers
    const by = new Map();
    for (const p of parts) for (const l of p.r.layers) { const k = l.name, e = by.get(k); if (!e) by.set(k, { ...l, count: 1 }); else { e.count++; if (l.conf > e.conf) { e.conf = l.conf; e.detail = l.detail; } } }
    const order = ['voice', 'keys', 'bass', 'drums'];
    let layers = [...by.values()].map((l) => ({ ...l, conf: l.conf * (0.75 + 0.25 * l.count / n), detail: l.count < n ? `${l.detail}${l.detail ? '. ' : ''}Heard in ${l.count} of ${n} parts` : l.detail }));
    let keysL = layers.filter((l) => l.kind === 'keys').sort((a, b) => b.conf - a.conf);
    if (keysL.some((l) => !l.name.startsWith('Keyboard or pad'))) keysL = keysL.filter((l) => !l.name.startsWith('Keyboard or pad'));
    keysL = keysL.slice(0, 4);
    layers = layers.filter((l) => l.kind !== 'keys').concat(keysL).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.conf - a.conf);
    return { features: kp.r.features, guess: kp.r.guess, keysFrom: [kp.t0, kp.t1], layers, music, sections: parts.map((p) => ({ t0: p.t0, t1: p.t1, ...summary(p.r) })) };
  }

  const api = { analyze, analyzeLong, classify, SR };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ToneAnalyzer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
