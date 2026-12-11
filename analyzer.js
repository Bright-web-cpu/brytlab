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
  // Two real signals of the same length through one complex FFT per frame (x as the real part, y as the imaginary part),
  // then pulled apart: about half the work of two separate STFTs.
  function stft2(x, y) {
    const frames = Math.max(1, Math.floor((x.length - N) / HOP) + 1), B = N / 2;
    const XR = new Float32Array(frames * B), XI = new Float32Array(frames * B), YR = new Float32Array(frames * B), YI = new Float32Array(frames * B);
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let f = 0; f < frames; f++) {
      const o = f * HOP;
      for (let i = 0; i < N; i++) { re[i] = (x[o + i] || 0) * win[i]; im[i] = (y[o + i] || 0) * win[i]; }
      fft(re, im);
      for (let k = 0; k < B; k++) {
        const j = k ? N - k : 0, i = f * B + k;
        XR[i] = (re[k] + re[j]) / 2; XI[i] = (im[k] - im[j]) / 2; YR[i] = (im[k] + im[j]) / 2; YI[i] = (re[j] - re[k]) / 2;
      }
    }
    return [{ R: XR, I: XI, frames, B }, { R: YR, I: YI, frames, B }];
  }

  // Median filters for harmonic/percussive separation, for bins k0..k1-1: T = median along time (17 frames),
  // F = median along frequency (17 bins, window clipped to kMin..B-1). Sliding sorted windows give exactly the
  // median of each window, several times faster, so long songs analyse quicker.
  function hpMed(mag, frames, B, k0, k1, kMin, K = 17) {
    const h = K >> 1, W = k1 - k0, T = new Float32Array(frames * W), F = new Float32Array(frames * W), S = new Float32Array(K);
    let n = 0;
    const ins = (v) => { let j = n - 1; while (j >= 0 && S[j] > v) { S[j + 1] = S[j]; j--; } S[j + 1] = v; n++; };
    const del = (v) => { let j = 0; while (j < n - 1 && S[j] !== v) j++; for (; j < n - 1; j++) S[j] = S[j + 1]; n--; };
    for (let k = k0; k < k1; k++) {
      n = 0; for (let f = 0; f <= h && f < frames; f++) ins(mag[f * B + k]);
      for (let f = 0; f < frames; f++) {
        T[f * W + k - k0] = S[n >> 1];
        if (f - h >= 0) del(mag[(f - h) * B + k]);
        if (f + h + 1 < frames) ins(mag[(f + h + 1) * B + k]);
      }
    }
    const s0 = Math.max(kMin, k0 - h), e = Math.min(B, k1 + h);
    for (let f = 0; f < frames; f++) {
      const o = f * B; n = 0; for (let k = s0; k <= s0 + h && k < e; k++) ins(mag[o + k]);
      for (let k = s0; k < e; k++) {
        if (k >= k0 && k < k1) F[f * W + k - k0] = S[n >> 1];
        if (k - h >= s0) del(mag[o + k - h]);
        if (k + h + 1 < e) ins(mag[o + k + h + 1]);
      }
    }
    return { T, F, W, k0 };
  }

  // Harmonic/percussive separation (median filtering): harmonic magnitude in band LO..HI.
  function hpss(mag, frames, B, M) {
    M = M || hpMed(mag, frames, B, LO, HI, 0);
    const W = HI - LO, out = new Float32Array(frames * W), off = LO - M.k0;
    for (let f = 0; f < frames; f++) for (let k = 0; k < W; k++) {
      const j = f * M.W + off + k, Hm = M.T[j], Pm = M.F[j], a = Hm * Hm, b = Pm * Pm;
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
    const same = right === left || (right.buffer === left.buffer && right.byteOffset === left.byteOffset && right.length === left.length);
    const [SL, SRt] = same ? ((S) => [S, S])(stft(left)) : stft2(left, right); onProgress(0.4);
    const { frames, B } = SL;
    const mag = new Float32Array(frames * B), sideP = new Float32Array(frames * B), phs = new Float32Array(frames * B);
    const Lp = new Float32Array(frames), Rp = new Float32Array(frames);
    for (let f = 0; f < frames; f++) for (let k = 0; k < B; k++) {
      const i = f * B + k, mr = (SL.R[i] + SRt.R[i]) / 2, mi = (SL.I[i] + SRt.I[i]) / 2, sr = (SL.R[i] - SRt.R[i]) / 2, si = (SL.I[i] - SRt.I[i]) / 2;
      mag[i] = Math.sqrt(mr * mr + mi * mi); phs[i] = Math.atan2(mi, mr); sideP[i] = sr * sr + si * si;
      if (k >= LO && k < HI) { Lp[f] += SL.R[i] ** 2 + SL.I[i] ** 2; Rp[f] += SRt.R[i] ** 2 + SRt.I[i] ** 2; }
    }
    // One set of median filters serves the keys band and, later, the whole-mix layers.
    const HP = opts.noLayers ? hpMed(mag, frames, B, LO, HI, 0) : hpMed(mag, frames, B, 1, B, 1);
    const { H, W } = hpss(mag, frames, B, HP); onProgress(0.7);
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
    // Attack time: how long each note takes to reach most of its peak (piano near 0, brass ~60 ms, strings and pads longer).
    const riseT = [];
    for (const o of onsets) {
      if (o < 1 || o >= frames - 2) continue;
      let lo = o; for (let f = Math.max(0, o - 8); f <= o; f++) if (Me[f] < Me[lo]) lo = f;
      let pk = o; for (let f = o + 1; f < Math.min(frames - 1, o + Math.round(1.2 * FPS)); f++) { const v = Me[f - 1] + Me[f] + Me[f + 1]; if (v > Me[pk - 1] + Me[pk] + Me[pk + 1]) pk = f; else if (v < 0.8 * (Me[pk - 1] + Me[pk] + Me[pk + 1])) break; }
      let g = lo; while (g < pk && Me[g] < 0.6 * Me[pk]) g++;
      riseT.push((g - lo) / FPS * 1000);
    }
    // Vibrato: frequency wobble of held partials (strings, choir, brass, leads), from the phase change between frames.
    const kA = Math.round(200 * N / SR), kB = Math.round(2000 * N / SR), near = new Uint8Array(frames);
    for (const o of onsets) for (let f = Math.max(0, o - 2); f < Math.min(frames, o + 6); f++) near[f] = 1;
    const vibs = [], vrs = [], TW = 2 * Math.PI, wrap = (x) => x - TW * Math.round(x / TW);
    let tracks = new Map();
    const close = (tr) => {
      const n = tr.length; if (n < 14) return;
      const c = tr.map((x) => 1200 * Math.log2(Math.max(20, x))); let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let j = 0; j < n; j++) { sx += j; sy += c[j]; sxx += j * j; sxy += j * c[j]; }
      const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n, r = c.map((v, j) => v - a - b * j);
      let zc = 0; for (let j = 1; j < n; j++) if ((r[j] > 0) !== (r[j - 1] > 0)) zc++;
      vibs.push(Math.min(60, Math.sqrt(mean(r.map((v) => v * v))))); vrs.push(zc / 2 / (n / FPS));
    };
    for (let f = 1; f < frames; f++) {
      const next = new Map();
      if (act(f) && !near[f]) {
        let mx = 0; for (let k = kA; k <= kB; k++) if (mag[f * B + k] > mx) mx = mag[f * B + k];
        for (let k = kA + 1; k < kB; k++) {
          const v = mag[f * B + k]; if (v < 0.12 * mx || v < mag[f * B + k - 1] || v < mag[f * B + k + 1]) continue;
          const dev = wrap(phs[f * B + k] - phs[(f - 1) * B + k] - TW * k * HOP / N);
          const fr = (k + dev / TW * N / HOP) * SR / N;
          const prev = tracks.get(k) || tracks.get(k - 1) || tracks.get(k + 1);
          if (prev) { tracks.delete(k); tracks.delete(k - 1); tracks.delete(k + 1); prev.push(fr); next.set(k, prev); if (prev.length >= 48) { close(prev); next.set(k, []); } }
          else next.set(k, [fr]);
        }
      }
      for (const tr of tracks.values()) close(tr);
      tracks = next;
    }
    for (const tr of tracks.values()) close(tr);
    // Tone colour: energy of the held sound per octave (150 Hz to 6 kHz), in dB below the loudest octave.
    const oct = [150, 300, 600, 1200, 2400, 4800, 6000].map((fr) => Math.round(fr * N / SR) - LO), shp = new Array(6).fill(0);
    for (const f of active) for (let b = 0; b < 6; b++) for (let k = oct[b]; k < Math.min(W, oct[b + 1]); k++) shp[b] += H[f * W + k] ** 2;
    const smx = Math.max(...shp) || 1, shape = shp.map((v) => Math.max(-40, db(v / smx)));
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
      riseMs: riseT.length ? pct(riseT, 0.5) : 0, vibCents: vibs.length >= 3 ? pct(vibs, 0.5) : 0, vibRate: vrs.length >= 3 ? pct(vrs, 0.5) : 0, shape,
      notes: decays.length, seconds: frames / FPS,
    };
    onProgress(0.95);
    let guess = classify(features);
    if (opts.noLayers) return { features, guess };
    const FC = fineChroma(left, right);
    let layers = mixLayers(mag, sideP, frames, B, guess, features, FC, HP);
    const vocal = layers.find((l) => l.kind === 'voice');
    if (vocal && vocal.conf > 0.3) {
      // Vocals usually sit in the centre: read the keys again from the stereo sides only and keep the clearer reading.
      const sd = left.map((v, i) => (v - right[i]) / 2);
      const alt = analyze(sd, sd, () => {}, { noLayers: true });
      if (alt.guess.confidence > guess.confidence) { const m = layers.music; guess = alt.guess; guess.fromSides = true; layers = mixLayers(mag, sideP, frames, B, guess, alt.features, FC, HP); layers.music = layers.music || m; }
    }
    const music = layers.music;
    return { features, guess, layers: Array.from(layers), music, env: Array.from(E, (v) => v / Emax), onsets, fps: FPS };
  }

  // Tone fingerprint: the features that describe a sound, scaled so that one unit is roughly one clear audible step.
  function toneVector(f) {
    const vibReal = f.vibCents * ramp(f.vibRate, 4, 5) * ramp(f.vibRate, 8, 7);
    const fast = Math.max(f.panDb / 2, f.tremDb) * (Math.max(f.panRate, f.tremRate) >= 6 ? 1 : 0);
    const sh = f.shape || [0, 0, 0, 0, 0, 0];
    return [
      clamp(f.attackDb, 0, 30) / 3, Math.log2(1 + f.riseMs / 20) / 0.6, clamp(f.decayDbS, -60, 10) / 5, clamp(f.hiDecayDbS, -60, 30) / 12, f.sustain / 0.12,
      Math.log2(Math.max(100, f.transCentroid)) / 0.25, Math.log2(Math.max(100, f.lateCentroid)) / 0.25, f.hiShare / 0.05,
      Math.min(f.widthTrans, 1.5) / 0.2, Math.min(f.widthLate, 1.5) / 0.2, clamp(f.tremDb, 0, 6), Math.log2(1 + clamp(f.panDb, 0, 24)) / 0.7, fast / 1.5,
      Math.min(f.vibCents, 30) / 4, Math.min(vibReal, 30) / 3,
      ...sh.map((v) => Math.max(-40, v) / 7),
    ];
  }
  // Per-dimension weights, chosen by leave-one-out matching on the reference set.
  const TW = [0.25, 0.25, 0.5, 1, 1, 0.25, 0.25, 0.25, 1, 0.25, 0.25, 1, 0.25, 0.25, 0.25, 1, 0.25, 0.25, 1, 1, 1], TWS = TW.reduce((a, b) => a + b, 0);
  function toneDist(a, b) { let d = 0; for (let i = 0; i < TW.length; i++) d += TW[i] * ((a[i] || 0) - (b[i] || 0)) ** 2; return Math.sqrt(d / TWS); }

  // ---------- Tone library ----------
  // Each tone: where to find it on Nord, Yamaha, Korg, Roland, Casio and Kurzweil keyboards (category level, not an exact preset).
  const FAMS = { piano: 'Acoustic and electric grand', ep: 'Electric piano', clav: 'Clav and harpsichord', organ: 'Organ', pad: 'Pad', ens: 'Strings and choir', brass: 'Brass', bells: 'Bells and mallets', synth: 'Synth pluck and lead' };
  const T = (id, name, short, fam, sustained, desc, nord, yamaha, korg) => ({ id, name, short, fam, famName: FAMS[fam], sustained, desc, brands: { Nord: nord, Yamaha: yamaha, Korg: korg } });
  const TONES = [
    T('concert_grand', 'Concert grand piano', 'Concert grand', 'piano', false, 'A full, rich concert grand with a long ring.', 'Piano section, Grand category', 'CFX grand (CP88/73, Montage, MODX)', 'German Grand or Berlin Grand (Kronos, Nautilus)'),
    T('bright_grand', 'Bright pop grand', 'Bright grand', 'piano', false, 'A bright, punchy grand that cuts through a band mix.', 'Piano section, a bright grand from the Grand category', 'C7 or C3 grand', 'Japanese Grand'),
    T('upright', 'Upright piano', 'Upright', 'piano', false, 'A smaller, darker upright piano with a shorter ring.', 'Piano section, Upright category', 'U1 or SU7 upright', 'an Upright piano program'),
    T('house_piano', 'House piano (M1 style)', 'House piano', 'piano', false, 'The bright, boxy, quickly fading dance piano made famous by the Korg M1.', 'Piano section, Digital category, or an M1-style sample', 'a bright grand with short decay', 'M1-style "Piano 16\'" program'),
    T('electric_grand', 'Electric grand (CP-80 style)', 'Electric grand', 'piano', false, 'A metallic, chorused electric grand like the Yamaha CP-80.', 'Piano section, Electric category (electric grand)', 'CP80 electric grand', 'an Electric Grand program'),
    T('rhodes', 'Rhodes / tine electric piano', 'Rhodes', 'ep', false, 'A warm, bell-like tine electric piano, often with tremolo.', 'Piano section, Electric category (Mk I / Mk II tine EP)', 'RD types (73 RD, 78 RD and others)', 'EP-1 tine electric piano'),
    T('wurlitzer', 'Wurlitzer electric piano', 'Wurlitzer', 'ep', false, 'A reedy, barky electric piano with a nasal bite.', 'Piano section, Electric category (Wurlitzer)', 'WR or WR Wide', 'EP-1 reed (Wurly) electric piano'),
    T('fm_ep', 'FM electric piano (DX7 style)', 'FM e-piano', 'ep', false, 'The glassy, bell-topped FM piano of the Yamaha DX7.', 'Piano section, Digital category (DX-style EP)', 'FM piano (DX7 style, FM-X on Montage/MODX)', 'FM e-piano (opsix or MOD-7)'),
    T('clavinet', 'Clavinet', 'Clav', 'clav', false, 'A bright, percussive, funky clav.', 'Piano section, Clav/Harpsichord category (Clavinet)', 'Clavi', 'a Clav program'),
    T('harpsichord', 'Harpsichord', 'Harpsichord', 'clav', false, 'A bright plucked harpsichord.', 'Piano section, Clav/Harpsichord category', 'Harpsichord', 'Harpsichord'),
    T('drawbar_organ', 'Drawbar organ, slow rotary', 'Drawbar organ', 'organ', true, 'A tonewheel (B3-type) organ with the rotary on slow.', 'Organ section, B3, rotary slow', 'tonewheel organ (YC series), rotary slow', 'CX-3 tonewheel organ, rotary slow'),
    T('gospel_organ', 'Gospel organ, fast rotary', 'Gospel organ', 'organ', true, 'A full-drawbar tonewheel organ with the rotary on fast.', 'Organ section, B3, drawbars out, rotary fast', 'tonewheel organ (YC series), rotary fast', 'CX-3 tonewheel organ, rotary fast'),
    T('combo_organ', 'Combo organ (Vox / Farfisa style)', 'Combo organ', 'organ', true, 'A buzzy transistor combo organ with vibrato.', 'Organ section, Vox Continental or Farfisa model', 'transistor organ (YC series)', 'a combo / transistor organ program'),
    T('pipe_organ', 'Church pipe organ', 'Pipe organ', 'organ', true, 'A church pipe organ in a big room.', 'Organ section, Pipe organ model', 'pipe organ', 'a Pipe Organ program'),
    T('warm_pad', 'Warm pad', 'Warm pad', 'pad', true, 'A soft, dark, slowly swelling pad.', 'Synth section, warm analog-style pad', 'Pad category (warm pad)', 'Pad category (warm pad)'),
    T('bright_pad', 'Bright synth pad', 'Synth pad', 'pad', true, 'A bright, shimmering synth pad.', 'Synth section, bright pad', 'Pad category (bright synth pad)', 'Pad category (bright synth pad)'),
    T('synth_strings', 'Synth strings', 'Synth strings', 'pad', true, 'Smooth string-machine style strings, no real vibrato.', 'Nord Sample Library, string machine', 'Synth strings (Strings or Pad category)', 'Synth strings'),
    T('strings', 'Strings ensemble', 'Strings', 'ens', true, 'An orchestral string section with natural vibrato.', 'Nord Sample Library, strings', 'Strings category', 'Strings category'),
    T('choir', 'Choir / voices pad', 'Choir', 'ens', true, 'Sung "aah" voices, like a choir pad.', 'Nord Sample Library, choir', 'Choir category', 'Choir category'),
    T('brass', 'Brass section', 'Brass', 'brass', true, 'A real-sounding horn section (trumpets, trombones).', 'Nord Sample Library, brass section', 'Brass category', 'Brass category'),
    T('synth_brass', 'Synth brass', 'Synth brass', 'brass', true, 'A bright, swelling analog-style synth brass.', 'Synth section, brass patch', 'Synth brass', 'Synth brass'),
    T('bells', 'Bells / mallets', 'Bells', 'bells', false, 'Bells, celesta, vibes or marimba.', 'Nord Sample Library, mallets and bells', 'Chromatic percussion (vibes, marimba, celesta)', 'Bell / mallet category'),
    T('pluck', 'Pluck synth', 'Pluck', 'synth', false, 'A short, bright synth pluck, often with delay.', 'Synth section, pluck patch', 'Synth pluck', 'Synth pluck'),
    T('synth_lead', 'Synth lead', 'Lead', 'synth', true, 'A single-note synth lead line.', 'Synth section, lead patch', 'Synth lead', 'Lead category'),
  ];
  // Roland, Casio and Kurzweil: [Roland, Casio, Kurzweil], named after each maker's own sound categories
  // (Roland FANTOM/JUNO/JUPITER categories, Casio tone groups, Kurzweil PC4 categories). Category level, not an exact preset.
  const MORE = {
    concert_grand: ['Ac.Piano category, a concert grand', 'PIANO group, GRAND PIANO (CONCERT on Privia)', 'Piano category, a concert grand'],
    bright_grand: ['Pop Piano category', 'PIANO group, a bright grand (BRIGHT or MODERN)', 'Piano category, a bright pop grand'],
    upright: ['Ac.Piano category, an upright piano', 'PIANO group, a mellow or upright piano', 'Piano category, an upright piano'],
    house_piano: ['Pop Piano category, a bright dance piano', 'PIANO group, a bright dance piano', 'Piano category, a bright dance piano'],
    electric_grand: ['Ac.Piano or E.Grand category, an electric grand', 'PIANO group, ELEC.GRAND PIANO', 'Piano or E. Piano category, an electric grand'],
    rhodes: ['E.Piano1 category (vintage tine e-piano)', "E.PIANO group, ELEC.PIANO 1 (60'S E.PIANO on Privia)", 'E. Piano category, a tine (Rhodes-style) e-piano'],
    wurlitzer: ['E.Piano1 category (reed, Wurly-style e-piano)', 'E.PIANO group, a reed (Wurly-style) e-piano if your model has one', 'E. Piano category, a reed (Wurly-style) e-piano'],
    fm_ep: ['E.Piano2 category (FM e-piano)', 'E.PIANO group, FM E.PIANO', 'E. Piano category, an FM e-piano (VAST FM)'],
    clavinet: ['Clav category', 'E.PIANO group, CLAVI', 'Clav category'],
    harpsichord: ['Harpsichord category', 'PIANO group, HARPSICHORD', 'Clav category, a harpsichord'],
    drawbar_organ: ['E.Organ category (tonewheel organ), rotary slow', 'ORGAN group, DRAWBAR or ROTARY ORGAN, rotary slow', 'Organ category, KB3 organ, Leslie slow'],
    gospel_organ: ['E.Organ category (tonewheel organ), drawbars out, rotary fast', 'ORGAN group, ROTARY ORGAN, rotary fast', 'Organ category, KB3 organ, drawbars out, Leslie fast'],
    combo_organ: ['E.Organ category, a transistor (combo) organ', 'ORGAN group, a 60s combo organ if your model has one', 'Organ category, a Vox or Farfisa style organ'],
    pipe_organ: ['Pipe Organ category', 'ORGAN group, PIPE ORGAN', 'Organ category, a pipe organ'],
    warm_pad: ['Synth Pad/Str category, a soft pad', 'SYNTH group, WARM PAD', 'Strings/Pad category, a warm pad'],
    bright_pad: ['Synth Pad/Str or Synth Bellpad category, a bright pad', 'SYNTH group, a bright pad (BRIGHT SAW PAD or similar)', 'Strings/Pad category, a bright synth pad'],
    synth_strings: ['Synth Pad/Str category, synth strings', 'STRINGS group, SYNTH-STRINGS', 'Strings/Pad category, synth strings'],
    strings: ['Ensemble Strings category', 'STRINGS group, STRING ENSEMBLE or STEREO STRINGS', 'Strings/Pad category, orchestral strings'],
    choir: ['Vox/Choir category', 'STRINGS group, CHOIR AAHS', 'Strings/Pad category, a choir or voices pad'],
    brass: ['Ensemble Brass category', 'BRASS group, BRASS or STEREO BRASS', 'Brass/Wind category, a brass section'],
    synth_brass: ['Synth Brass category', 'BRASS group, SYNTH-BRASS', 'Synth or Brass/Wind category, synth brass'],
    bells: ['Bell, Mallet or Celesta category', 'E.PIANO group, VIBRAPHONE or CELESTA', 'Drum/Perc or Misc category, bells and mallets'],
    pluck: ['Synth PolyKey or Synth Seq/Pop category, a pluck', 'SYNTH group, a pluck (PLUCK LEAD or similar)', 'Synth category, a pluck'],
    synth_lead: ['Synth Lead category', 'SYNTH group, SQUARE LEAD or SAW LEAD', 'Synth category, a lead'],
  };
  for (const t of TONES) { const m = MORE[t.id]; Object.assign(t.brands, { Roland: m[0], Casio: m[1], Kurzweil: m[2] }); }
  const TONE = Object.fromEntries(TONES.map((t) => [t.id, t]));
  // Reference fingerprints, measured from synthesized performances of each tone (dev/train.js writes this block).
  /*PROTOS*/const PROTOS = {
    concert_grand: [[0.87,1.85,-2.69,-1.17,0.32,41.32,40.52,0.6,0.24,0.26,0.96,0.69,0.64,0,0,-0.04,0,-0.7,-1.24,-1.96,-3.29], [1.32,2.89,-1.81,-0.87,2.87,42.77,41.21,0.87,0.42,0.42,0.72,0.09,0,0.04,0,-0.99,0,-0.66,-1.19,-1.9,-3.1], [0.75,1.85,-2.68,-0.47,0.34,39.99,39.79,0.41,1.23,2.2,0.57,0.59,0,0.42,0.56,0,-0.74,-1.24,-1.78,-2.61,-4.21], [0.88,1.85,-2.13,-0.91,0.5,42.1,41.23,1.05,0.65,0.59,0.13,0.71,0,0,0,-0.18,0,-0.2,-0.85,-1.47,-2.78], [1.4,2.89,-1.88,-1.03,2.57,40.8,39.26,0.39,0.35,0.76,0.58,0.32,0,0.09,0.12,0,-0.17,-0.76,-1.57,-2.27,-3.7], [0.63,0,-2.35,-0.44,0.64,42.22,41.73,1.32,0.83,0.94,0.82,0.46,0,0,0,-0.24,0,-0.11,-0.82,-1.39,-2.63], [0.92,1.85,-2.64,-1.44,0.38,39.51,38.91,0.32,0.26,0.29,1.03,0.6,0.69,0,0,0,-0.45,-1.04,-1.68,-2.49,-4.23], [1.57,2.89,-1.91,0.13,1.49,42.21,41.68,1.42,1.95,4.63,0.21,0.35,0,0.51,0.68,-0.67,0,-0.75,-0.88,-1.57,-2.71]],
    bright_grand: [[2.4,2.89,-3.01,-1.51,1.95,43.68,41.07,1.33,0.04,0.04,1.16,0.01,0,0.04,0.05,-0.18,0,-0.29,-0.64,-1.18,-2.3], [1.1,2.89,-3.77,-1.69,0.6,43.19,42.24,2.32,0.09,0.09,1.49,0.53,0,0,0,-0.39,0,-0.41,-0.69,-1.08,-2.11], [1.61,2.89,-2.19,-1.22,1.99,42.81,40.89,1.04,0.51,1.52,0.67,0.67,0.45,0.35,0.46,0,-0.28,-0.51,-1.11,-1.56,-2.73], [2.96,2.89,-2.86,-1.2,1.62,44.56,42.36,2.3,0.24,0.25,0.99,0.05,0,0.02,0,-5.71,0,-0.05,-0.36,-0.83,-1.94], [1.28,2.89,-3.48,-1.91,0.48,42.73,41.41,1.46,0.25,0.57,0.18,0.49,0,0,0,-0.04,0,-0.32,-0.82,-1.25,-2.37], [2.14,2.89,-3.06,-0.99,2.13,44.73,43.4,3.24,0.27,0.26,1.03,0.04,0.69,0.01,0,-5.71,-0.15,0,-0.41,-0.74,-1.86], [2.54,2.89,-3.18,-1.64,1.84,42.74,39.55,0.68,0.05,0.04,1.13,0.06,0,0.06,0.07,0,-0.2,-0.53,-1.03,-1.67,-2.9], [1.02,2.89,-2.82,0.09,0.6,43.43,43.19,2.93,2.16,4.98,0.12,0.09,0.08,0,0,-0.59,0,-0.48,-0.54,-0.98,-2.12]],
    upright: [[5.31,2.89,-6.3,-0.31,0.64,37.82,37.36,0.06,0,0.01,2.24,0.07,0,0.15,0,-0.08,0,-1.31,-2.32,-3.62,-5.66], [2.5,2.89,-7.81,0.36,0.03,38.91,38.8,0.27,0.01,0.01,3.26,0.25,0,0,0,-0.35,0,-0.99,-1.96,-3.1,-4.72], [2.88,2.89,-3.85,-0.28,1.65,36.77,36.35,0.03,0.22,1.74,1.04,1.2,0.69,0.8,1.06,0,-0.92,-1.93,-3.14,-4.36,-5.71], [4.83,2.89,-4.43,-1.36,0.62,40.68,39.48,0.28,0.03,0.02,1.43,0.04,0,1.57,0,-5.71,0,-0.3,-1.49,-2.59,-4.38], [2.48,2.89,-7.14,-0.89,0.02,36.84,36.44,0.06,0.15,0.88,0.3,0.7,0,0,0,0,-0.43,-1.65,-2.78,-4.05,-5.71], [3.64,2.89,-4.34,-0.73,0.85,40.88,40.43,0.63,0.03,0.04,1.86,0.07,0,0,0,-5.71,0,-0.06,-1.25,-2.29,-3.92], [4.63,2.89,-5.61,-0.9,1.05,36.24,35.21,0.01,0.01,0.01,2.03,0.05,0,0.12,0.17,0,-0.79,-1.98,-3.3,-4.69,-5.71], [1.55,2.89,-3.41,0.39,0.13,38.4,38.7,0.13,1.76,5.36,0.21,0.7,0.14,0,0,-0.5,0,-0.71,-2.15,-3.4,-5.07]],
    house_piano: [[10,3.61,-12,-0.7,0.06,41.11,40.13,0.8,0.04,0.04,2.45,0.04,1.63,0,0,-0.87,0,-0.08,-0.5,-1.74,-3.9], [6.55,2.89,-7.92,-0.97,0.63,42.52,41.41,1.82,0.15,0.15,3.16,0.01,0,0.06,0,-1.28,-0.02,0,-0.2,-1.17,-2.87], [5.29,2.89,-6.52,0.11,0.87,39.6,39.77,0.45,0.18,3.69,1.83,1.26,0,1.09,0.45,-0.44,0,-0.15,-1.15,-2.25,-5.17], [10,3.61,-12,-1.41,0,43.73,43.1,3.84,0.38,0.38,4.08,0.04,0,0,0,-5.71,-0.52,0,-0.18,-0.68,-2.47], [7.06,2.89,-7.96,-0.99,0.39,39.72,39.1,0.43,0.11,1.48,2.29,0.31,0,0.24,0.32,-0.55,0,-0.12,-0.97,-2.12,-4.42], [10,3.61,-12,-0.54,0.13,43.83,43.47,4.59,0.38,0.38,4.05,0.16,2.7,0,0,-5.71,-0.65,0,-0.22,-0.64,-2.26], [10,3.61,-12,-1.35,0.06,39.33,38.25,0.2,0.07,0.06,1.02,0.12,0,0,0,-0.49,0,-0.18,-1.22,-2.56,-5.71], [4.42,2.89,-4.82,0.64,0.69,41.96,42.12,1.94,0.29,4.59,0.29,0.47,0.19,1.3,1.73,-1.12,-0.11,0,-0.14,-1.12,-3.05]],
    electric_grand: [[2.68,2.89,-7.52,-1.4,0.11,41.18,40.33,0.74,1.38,4.99,3.03,0.38,0,0,0,-0.03,0,-0.65,-1.2,-1.86,-3.29], [3.8,2.89,-4.6,-1.17,0.9,41.5,40.59,0.69,1.64,3.18,1.89,0.07,0,1.98,2.64,-0.95,0,-0.59,-1.2,-2,-3.38], [1.21,2.89,-3.18,-0.48,0.27,40.48,40.81,0.57,1.89,3.48,1.14,0.46,0,0,0,0,-0.52,-1.02,-1.54,-2.29,-3.74], [2.81,3.61,-5.73,-1.24,0.08,42.54,41.47,1.62,1.63,3.61,0.2,0.41,0,0,0,-0.43,0,-0.23,-0.81,-1.45,-2.64], [3.97,2.89,-4.34,-1.63,0.75,40.31,39.06,0.25,1.33,2.79,1.48,0.4,0,1.74,0.71,0,-0.05,-0.76,-1.56,-2.32,-3.73], [2.26,2.89,-4.26,-0.98,0.13,42.59,42.18,2.15,2.3,3.35,2.14,0.19,1.43,0,0,-0.31,0,0,-0.57,-1.2,-2.32], [2.48,2.89,-7.02,-1.93,0.17,39.48,38.46,0.28,1.01,3.47,2.87,0.43,1.91,0,0,0,-0.56,-1.13,-1.79,-2.63,-4.63], [1.86,2.89,-1.66,-0.49,1.25,42.01,41.65,0.66,2.88,5.75,0.01,0.77,0,1.39,1.86,-1.03,0,-0.43,-1.29,-2.01,-3.28]],
    rhodes: [[1.12,2.89,-3.47,-5,0,36.41,34.49,0.07,1.91,2.03,1.48,5.87,0,0,0,0,-0.09,-1.55,-2.82,-3.3,-5.71], [2.96,2.89,-3.97,-5,2.31,38.93,36.04,0.07,3.31,2.2,1.42,5.87,0,0.04,0,-1,0,-0.89,-2.75,-3.14,-4.4], [1.08,2.89,-3.28,-0.32,0.04,35.08,34.95,0.14,1.9,2.46,1.01,3.26,0,0,0,0,-0.88,-2.29,-2.68,-4.27,-5.71], [1.47,2.89,-3.66,-5,0.02,38.74,36.34,0.08,2.06,2.08,0.25,5.87,0,0,0,-0.58,0,-0.46,-1.97,-2.98,-4.21], [3.31,2.89,-4.1,-2.83,1.75,36.35,34.29,0.04,2.16,2.26,1.13,4.96,0,0.48,0.64,0,-0.2,-1.79,-2.99,-3.33,-5.71], [0.78,1.85,-3.37,-5,0.07,39.41,35.8,0.23,2.06,2.04,1.15,5.87,0,0,0,-0.51,0,-0.26,-1.68,-2.94,-3.75], [1.14,2.89,-3.63,-5,0.01,34.35,32.67,0.02,1.6,2.26,1.36,5.33,0,0,0,0,-0.89,-2.41,-2.98,-4.31,-5.71], [2.19,2.89,-3.13,-0.48,1.6,37.66,38.16,0.23,3.42,6.87,0.48,2.04,0,2.63,3.5,-0.66,0,-0.94,-2.35,-2.6,-5.71]],
    wurlitzer: [[5.34,2.89,-5.96,-0.13,0.88,40.94,40.17,1.02,0,0,2.44,0,0,0.06,0.08,-0.64,-0.19,0,-0.25,-1.46,-5.71], [2.74,2.89,-7.02,-0.63,0.15,41.78,41.25,3.12,0,0,2.99,0,0,0,0,-0.65,0,-0.09,-0.06,-0.88,-2.67], [3.75,2.89,-4.17,0.8,1.51,39.35,38.9,0.46,0.26,2.63,1.43,0.86,0,0.59,0.79,-0.12,0,-0.04,-0.54,-2.39,-5.71], [6.83,2.89,-6.71,-0.34,0.47,44,43.4,4.39,0,0,2.04,0,0,0.06,0.08,-5.71,-0.41,-0.23,0,-0.44,-2.41], [2.73,2.89,-6.91,0.03,0.14,39.47,39.28,0.95,0.11,0.68,1.34,0.4,0,0,0,-0.27,-0.26,0,-0.6,-1.69,-5.71], [5.24,2.89,-6.08,-0.29,1.07,44.13,43.39,5.28,0,0,2.22,0,0,0.05,0.07,-5.71,-0.47,-0.05,0,-0.3,-1.58], [5.16,2.89,-5.67,-0.11,1,38.98,38.47,0.19,0,0,2.31,0,0,0.13,0.17,-0.35,-0.07,0,-0.79,-2.45,-5.71], [1.57,2.89,-3.08,-0.12,0.27,41.49,41.17,2.56,1.77,4.47,0.35,0.69,0,0,0,-0.65,0,-0.08,-0.04,-0.91,-4.08]],
    fm_ep: [[1.25,2.89,-4,-5,0,41.82,36.92,1.03,0.34,0.65,1.57,0.13,0,0,0,0,-0.13,-1.45,-2.01,-1.48,-1.91], [4.37,3.61,-6.12,-5,0.87,42.39,37.93,0.55,0.27,5.59,1.65,0.11,0,0.23,0,-0.93,0,-0.9,-2.85,-1.96,-2.15], [0.79,1.85,-3.21,-2.5,0.03,42.73,41.76,2.08,0.93,1.73,0.99,0.84,0,0,0,0,-0.96,-1.98,-1.99,-1.38,-2.45], [2.5,2.89,-4.63,-1.64,0.01,39.95,36.74,0.33,0.64,3.28,0.69,0.12,0,0,0,-0.49,0,-0.58,-1.92,-2.08,-2.24], [3.89,2.89,-5.35,-2.17,0.96,42.66,37.94,1.03,0.22,5.52,1.15,0.4,0,0.4,0,0,-0.27,-1.69,-2.43,-1.43,-2.23], [0.86,1.85,-2.78,0.49,0.03,39.69,37.11,0.62,0.83,6.28,1.87,0.1,0,0,0,-0.43,0,-0.4,-1.66,-1.9,-2.16], [1.17,2.89,-3.62,-5,0.01,41.09,35.84,1.25,0.16,0.38,1.68,0.06,0,0,0,0,-0.87,-1.93,-2.2,-1.5,-3.15], [1.85,4.16,-2.14,-1.52,1.16,43.38,41.75,1.74,1.45,4.97,0.06,0.4,0,1.09,0.15,-0.92,0,-1.1,-3.22,-1.38,-1.94]],
    clavinet: [[10,3.61,-12,-0.03,0,41.71,41.09,0.64,0,0,3.2,0,0,0,0,-0.57,-0.05,0,-1.36,-1.62,-2.86], [5.98,2.89,-7.87,-0.4,0.79,42.68,41.98,1.33,0,0,2.9,0,0,0.05,0,-1.94,-0.48,0,-0.49,-1.82,-2.66], [3.81,2.89,-6.78,0.16,0.19,41.27,41.01,0.6,0.26,2.64,1.82,0.87,1.21,2.58,1.07,-0.33,0,-0.59,-1.76,-1.86,-3.19], [10,3.61,-12,0.01,0,42.85,42.59,1.02,0,0,4.23,0,0,0,0,-1.52,-0.42,0,-0.23,-1.63,-2.24], [6.13,2.89,-7.53,-0.82,0.57,41.5,40.16,0.45,0.03,1.09,2.18,0.32,0,0.14,0.16,-0.91,-0.01,0,-1.21,-1.88,-3.16], [10,3.61,-12,0.14,0.01,42.82,42.46,1.72,0,0,6,0,0,0,0,-1.85,-0.52,0,-0.27,-1.38,-2.43], [9.45,3.61,-12,0.29,0.01,40.59,39.96,0.5,0,0,3.89,0,2.59,0,0,-0.34,0,-0.72,-1.7,-1.97,-3.55], [4.86,2.89,-4.65,0.25,0.6,42.52,43.05,1.36,0.19,4.67,0.38,0.44,0,1.36,1.82,-1.59,-0.42,0,-0.52,-1.62,-2.35]],
    harpsichord: [[0.97,1.85,-2.67,-0.63,0.7,43.76,43.4,4.17,0.2,0.2,1,0,0.66,0,0,-0.61,-0.05,0,-0.12,-0.45,-1.43], [2.11,2.89,-3.2,-0.29,1.82,44.76,44.22,6.09,0.2,0.2,1.26,0,0.84,0.04,0,-1.56,-0.4,0,-0.01,-0.25,-1.22], [0.77,1.85,-2.17,-0.27,0.92,43.51,43.43,3.34,1.34,2.19,0.75,0.44,0,0.24,0.32,-0.14,0,-0.03,-0.18,-0.59,-1.43], [1.2,1.85,-2.61,-0.33,0.49,44.49,44.13,6.82,0.2,0.2,0.29,0,0.19,0.1,0,-1.05,-0.36,-0.01,0,-0.24,-1.1], [2.33,2.89,-3.22,-0.51,1.68,44.11,43.2,3.74,0.31,0.68,1.1,0.19,0,0.09,0.11,-0.82,-0.21,0,-0.33,-0.67,-1.68], [0.74,0,-2.51,-0.24,0.79,44.64,44.36,7.58,0.2,0.2,0.82,0,0,0,0,-0.98,-0.34,-0.02,0,-0.09,-1.03], [0.83,1.85,-2.76,-0.78,0.8,43.34,42.84,3.33,0.2,0.2,1.02,0,0,0,0,-0.15,0,0,-0.3,-0.58,-1.63], [1.79,2.89,-1.77,-0.11,1.89,44.71,44.5,6.73,1.79,4.46,0.06,0.17,0,0.48,0.53,-1.48,-0.65,-0.16,0,-0.23,-1.22]],
    drawbar_organ: [[0.32,1.85,0.22,0.46,3.66,34.59,34.65,0,0.21,0.17,0.02,0.01,0,1.59,0,-0.19,0,-1.13,-5.71,-5.71,-5.71], [0.72,2.89,-2.1,-4,2.66,35.4,35.48,0,0.16,0.18,1.45,0.02,0.97,0.19,0,-0.24,0,-0.59,-3.17,-5.71,-5.71], [0.13,1.85,0.7,-3.08,1.86,32.67,33.16,0,1.39,1.51,0.16,0.3,0,1.56,0,0,-0.53,-2.58,-5.71,-5.71,-5.71], [0.06,1.85,0.39,-0.71,4.37,36.79,36.75,0,0.15,0.01,0.1,0.01,0,1.34,0,-0.5,0,-0.19,-1.59,-5.71,-5.71], [0.79,2.89,-1.43,-2,2.39,34.22,34.04,0,0.38,0.96,1.13,0.22,0,0.31,0.13,-0.1,0,-1.31,-5.71,-5.71,-5.71], [0.42,1.85,-0.43,-0.19,3.51,38.34,38.35,0.06,0.05,0.01,0.12,0.01,0,1.11,0,-0.58,0,-0.17,-1.37,-5.71,-5.71], [0.35,0,0.09,0.91,3.72,32.99,32.97,0,0.17,0.18,0,0.01,0,1.61,0,0,-0.28,-2.58,-5.71,-5.71,-5.71], [1,3.61,-0.33,-1.48,1.11,35.15,35.38,0,2.79,5.15,0.3,0.46,0,0.98,1.3,-0.35,0,-0.82,-3.61,-5.71,-5.71]],
    gospel_organ: [[0.29,0,-1.14,-0.01,2.24,40.28,40.07,0.58,0.45,0.26,0.28,2.7,0.9,0,0,-0.22,0,-0.26,-0.68,-2.1,-5.71], [1.59,1.85,-2.95,-0.58,1.52,40.77,40.63,1.07,0.45,0.32,1.32,2.69,0.9,7.5,10,-0.26,-0.05,0,-0.55,-1.53,-3.98], [0.43,0,-0.67,0.1,2.32,39.2,39.67,0.34,1.72,1.97,0.22,1.35,0.31,1.64,2.19,-0.24,0,-0.49,-1.03,-2.67,-5.71], [0.32,0,-1.97,-0.38,2.29,42.64,42.77,2.2,0.44,0.27,0.27,2.71,0.91,1.78,2.38,-0.4,-0.05,0,-0.36,-0.97,-2.82], [1.68,2.89,-2.35,-0.9,1.76,39.25,38.74,0.39,0.51,0.7,1.02,2.36,0.71,7.5,10,-0.08,0,-0.18,-0.86,-2.41,-5.71], [0.15,0,-1.54,0.5,1.91,42.72,42.64,2.35,0.45,0.26,0.3,2.7,0.9,0,0,-0.59,0,-0.04,-0.5,-1,-2.56], [0.28,0,-1.42,0.12,2.06,38.7,38.1,0.13,0.44,0.26,0.17,2.7,0.9,7.5,0,-0.06,0,-0.36,-1.19,-3.24,-5.71], [0.5,0,-0.6,0.14,2.03,40.66,40.98,0.92,2.76,3.48,0.04,0.7,0.13,3.73,4.98,-0.44,0,-0.07,-0.63,-1.57,-3.59]],
    combo_organ: [[0.14,0,-2.54,0.46,2.63,41.89,41.32,0.64,0,0,1.32,0,0,0,0,-0.18,0,-1.05,-1.4,-2.03,-3.6], [0.47,0,-1.8,0.19,2.05,42.97,43.29,1.6,0,0,0.34,0,0,0,0,-0.92,0,-0.74,-1.2,-1.59,-2.79], [0.74,2.89,-2.39,0.92,3.25,40.76,41.14,0.5,1.37,1.91,0.81,1.22,0,0,0,0,-0.21,-1.15,-1.56,-2.25,-4.16], [0.42,0,-3.03,0.3,1.46,43.48,43.42,1.54,0,0,1.12,0,0,0,0,-4.53,0,-0.23,-1.21,-1.67,-2.82], [0.55,0,-0.97,0.38,2.33,41.56,41.81,0.89,0.26,0.29,0.37,0.13,0.25,0,0,0,-0.15,-0.93,-1.24,-1.81,-3.37], [0.36,0,-4.27,0.58,1.69,43.45,43.8,1.32,0,0,1.25,0,0,0,0,-5.71,0,0,-1.17,-1.59,-2.67], [1.48,0,-1.59,-0.2,3.1,39.87,40.47,0.34,0,0,1.3,0,0,0,0,0,-0.59,-1.22,-1.77,-2.64,-5.36], [0.63,1.85,-0.58,0.31,2.57,42.47,42.75,1.27,2.45,3.32,0.06,0.16,0.04,3.8,5.07,-0.66,0,-0.69,-1.22,-1.62,-2.76]],
    pipe_organ: [[0,0,0,0,3.7,40.85,40.85,2.37,4.11,4.11,0.12,0.3,0,0.21,0,-0.46,0,-0.67,-0.42,-1.29,-3.47], [0,0,0,0,3.94,41.75,41.75,2.73,3.95,3.95,0.14,0.21,0,0.23,0,-1.21,0,-0.79,-0.31,-1.13,-2.66], [0.38,4.61,0.61,-0.17,4.18,39.84,39.22,0.65,1.39,1.77,0.21,0.13,0,0.08,0,0,-0.28,-0.64,-1.03,-1.9,-5.35], [0,0,0,0,4.51,42.86,42.86,4.52,4.2,4.2,0.1,0.19,0,0.13,0,-5.71,0,-0.49,-0.18,-0.55,-1.93], [0.9,2.89,0.09,-0.02,5.12,39.95,40.77,1.13,0.2,0.43,0.21,0.06,0,0.04,0,-0.04,0,-0.18,-0.83,-1.51,-3.49], [0.86,3.61,0.68,0.1,3.35,43.21,43.76,3.5,3.51,3.18,0.13,0.12,0,0.16,0,-5.71,-0.1,0,-0.1,-0.47,-2.07], [0.95,2.89,-0.38,0.17,3.49,39.85,38.99,0.9,2.8,5.05,0.21,0.04,0,0.24,0,-0.08,0,-0.65,-0.94,-1.93,-4.04], [0.98,2.89,-0.05,0.58,4.82,42.02,42.85,3.31,2.29,4.01,0.06,0.13,0.04,0.13,0,-0.54,0,-0.33,-0.4,-0.72,-1.98]],
    warm_pad: [[1.58,4.16,-0.43,0.37,0.87,36.01,36.21,0.01,3.17,7.5,0.47,0.89,0,2.39,0,-0.18,0,-1.64,-2.93,-5.2,-5.71], [1.2,3.61,-1.6,0.58,1.05,37.92,37.92,0.07,3.7,6.08,0.32,0.94,0,2.07,0,-0.93,0,-1.02,-2.42,-4.25,-5.71], [1.58,4.99,-0.88,0.75,0.74,34.99,34.59,0,3.8,5.42,0.25,0.48,0,1.92,0,0,-0.64,-2.28,-3.82,-5.71,-5.71], [1.38,2.89,-2.03,0.61,1.46,39.13,39.59,0.13,3.6,6.56,0.61,0.41,0.41,2.04,0,-5.71,0,-0.32,-1.85,-3.31,-5.71], [2.08,4.61,-0.98,0.15,0.86,36.61,36.74,0.01,3.44,7.5,0.3,0.91,0,2.05,0,0,-0.19,-1.74,-3.17,-5.44,-5.71], [0.86,2.89,-2.64,1.07,0.98,39.62,39.69,0.27,3.5,6.85,0.45,0.9,0.3,1.87,0.25,-5.71,0,-0.12,-1.67,-3.11,-5.58], [2.1,5.86,-1.02,0.53,0.76,33.98,34.56,0,4.17,7.5,0.17,0.86,0,2.04,0,0,-0.77,-2.22,-3.99,-5.71,-5.71], [1.08,2.89,-0.14,0.3,1.5,37,37.25,0.02,3.85,7.37,0.4,0.99,0,2.11,0,-0.92,0,-1.11,-2.69,-4.5,-5.71]],
    bright_pad: [[0.91,4.16,-0.47,-0.05,1.02,42.17,42.28,0.87,2.99,4.44,0.3,0.52,0,2.32,0.95,-0.23,0,-0.62,-1.06,-1.79,-3.47], [1.33,3.61,-1.86,0.53,1.2,42.72,43.07,1.53,3.63,6.03,0.34,0.45,0,2.14,2.85,-0.97,0,-0.52,-1,-1.62,-3.08], [1.42,7,1.21,-0.09,1.16,41.19,41.74,0.54,4.74,7.5,0.21,0.31,0,2.04,1.32,0,-0.26,-0.85,-1.32,-2.27,-4.16], [0.95,2.89,-1.75,0.6,1.68,43.42,43.73,1.96,3.89,6.16,0.34,0.79,0,2.1,2.8,-5.71,0,-0.12,-0.65,-1.23,-2.65], [0.79,3.61,-1.94,0.46,1,41.77,42.34,0.74,3.56,6.58,0.18,0.69,0,2.17,0.89,0,-0.03,-0.59,-1.11,-1.82,-3.78], [0.9,2.89,-0.34,0.6,1.32,43.64,44.09,2.4,3.67,6.27,0.21,0.34,0,2.07,2.77,-5.71,-0.12,0,-0.62,-1.18,-2.56], [1.41,4.99,0.04,0.44,1.1,40.67,40.56,0.5,5.78,6.1,0.18,0.5,0,2.16,0.88,0,-0.42,-0.96,-1.49,-2.38,-4.91], [0.76,3.61,-0.61,0.46,1.6,42.31,42.55,1.05,4.3,6.27,0.07,0.68,0,2.22,2.32,-1.07,0,-0.69,-1.16,-1.85,-3.44]],
    synth_strings: [[1.56,4.16,-1.24,0.52,1.03,39.96,40.4,0.25,3.23,6.69,0.34,0.69,0,1.79,0,-0.23,0,-0.7,-1.46,-2.79,-5.38], [1.4,3.61,-1.37,0.52,1.24,40.54,41.03,0.43,3.21,5.13,0.39,0.53,0,1.76,0.09,-0.94,0,-0.67,-1.42,-2.67,-5.02], [1.4,6.09,0.05,0.44,1.07,39.32,39.42,0.15,4.6,7.5,0.33,0.5,0,1.82,0,0,-0.42,-1.11,-1.91,-3.24,-5.71], [0.95,2.89,-1.38,0.39,2.12,41.36,41.63,0.52,3.81,5.46,0.39,0.94,0,1.63,0,-5.71,0,-0.18,-1.03,-2.25,-4.6], [1.76,5.32,-0.55,0.29,1.22,39.07,39.65,0.2,4.3,4.84,0.1,0.58,0,1.78,0,0,-0.06,-0.77,-1.55,-2.82,-5.53], [0.97,3.61,-1.01,0.69,1.41,41.42,42.04,0.67,3.18,6.36,0.35,0.78,0,1.66,1.51,-5.71,0,-0.07,-1.02,-2.24,-4.5], [1.64,6.31,1.94,0.45,1.13,38.63,39.11,0.13,4.14,7.5,0.15,0.37,0,1.87,0.5,0,-0.52,-1.04,-1.87,-3.38,-5.71], [0.99,2.89,-0.65,0.12,1.43,40.2,40.44,0.35,3.55,5.13,0.13,0.59,0,1.74,0.09,-0.84,0,-0.69,-1.53,-2.78,-5.22]],
    strings: [[1.13,3.61,-0.02,0.11,1.96,41.93,42.24,1.62,4.18,7.5,0.18,0.73,0.14,1.84,2.46,-0.18,0,-0.52,-0.63,-1.35,-3.29], [0.92,2.89,-0.65,0.21,2.63,43.19,43.46,2.3,4.42,6.53,0.42,1.54,0,1.61,2.15,-1.14,0,-0.65,-0.81,-1.26,-2.79], [1.34,4.61,0.32,0.11,1.7,39.97,40.38,0.51,4.41,7.44,0.22,1.16,0,1.58,2.1,0,-0.47,-0.94,-1.34,-2.28,-5.71], [0.72,2.89,-0.52,0.5,3.32,43.92,44.22,3.02,3.57,6.52,0.14,0.8,0,1.66,2.22,-5.71,0,-0.42,-0.42,-0.88,-2.33], [1.53,2.89,-0.2,0.07,1.99,42.34,42.54,1.03,4.75,7.5,0.16,0.44,0,1.88,2.5,0,-0.15,-0.63,-0.91,-1.67,-3.71], [0.78,2.89,-0.54,0.24,2.32,44.26,44.5,3.49,3.47,6.3,0.34,0.93,0.23,1.81,2.41,-5.71,-0.32,0,-0.52,-0.91,-2.18], [0.85,2.89,-0.62,0.02,1.7,40.05,40.05,0.71,4.52,7.02,0.26,0.66,0,1.66,2.21,0,-0.3,-0.65,-0.96,-2.04,-5.71], [1.39,6.09,-0.44,0.14,2.79,41.92,42.79,1.3,4.99,7.5,0.08,0.27,0.05,1.54,2.06,-0.86,0,-0.61,-1.03,-1.55,-3.11]],
    choir: [[0.7,2.89,-0.96,0.29,2.81,41.7,42.05,1.63,1.71,3.13,0.23,0.36,0.15,1.83,2.44,-3.37,-1.77,0,-1.86,-1.58,-5.71], [1.11,2.89,-1.53,0.78,2.51,41.86,42.25,1.93,1.57,3.44,0.52,0.55,0,1.86,2.04,-4.1,-1.77,0,-2.11,-1.48,-5.71], [0.86,2.89,-0.99,0.68,2.41,41.65,42.05,1.29,1.82,3.61,0.03,0.56,0,2,2.67,-3.28,-1.86,0,-1.96,-1.78,-5.71], [1.09,2.89,-1.65,1.34,2.32,41.85,42.34,2.23,1.77,3.44,0.21,0.84,0,0,0,-5.71,-1.85,0,-2.03,-1.49,-5.71], [0.76,2.89,-1.48,0.37,2.32,41.65,42,1.64,1.17,2.3,0.28,0.84,0,2,2.66,-3.27,-1.86,0,-1.79,-1.54,-5.71], [1.24,2.89,-1.65,1.69,1.96,41.69,42.09,1.53,1.28,3.16,0.63,0.89,0.42,0,0,-5.71,-2.1,0,-2.23,-1.78,-5.71], [1.05,2.89,-1.77,0.67,2.66,41.46,41.86,1.07,2.12,3.38,0.38,0.23,0,1.52,2.03,-3.25,-2.06,0,-1.67,-1.86,-5.71], [1.18,2.89,-1.6,1.01,2.37,41.77,42.22,1.6,2.71,4.52,0.48,1.29,0,0,0,-3.78,-2.12,0,-1.68,-1.68,-5.71]],
    brass: [[7.2,4.16,-10.64,-0.79,0.15,39.59,38.78,0.25,0.43,2.79,1.29,0.62,0.86,0.78,0.64,-0.18,0,-0.52,-1.23,-2.64,-5.47], [0.83,0,-0.6,0.15,1.02,40.45,39.79,0.45,0.9,0.79,0.36,0.05,0.24,1.61,2.15,-0.84,0,-0.6,-1.26,-2.46,-4.68], [4.61,4.16,-7.63,-0.01,0.37,37.76,37.93,0.1,0.69,3.55,1.45,0.81,0,1.27,1.04,0,-0.59,-1.07,-1.87,-3.8,-5.71], [9,4.16,-11.62,0,0.06,42.17,41.77,1.11,0.41,3.96,1.11,0.49,0,0.77,1.03,-5.71,0,0,-0.65,-1.52,-3.55], [0.72,2.89,-1.78,-1.3,0.97,38.13,38.2,0.1,0.56,0.69,0.04,0.1,0,4.47,0,0,-0.24,-0.93,-1.91,-3.49,-5.71], [6.5,4.16,-10.33,-0.4,0.22,42.45,42.22,1.73,0.48,3.01,1.35,0.54,0.9,0,0,-5.71,-0.09,0,-0.69,-1.38,-3.2], [7.12,4.16,-10.56,-1.11,0.14,38.16,37.16,0.06,0.5,4.93,1.06,0.88,0.7,0.83,1.11,0,-0.35,-0.88,-1.9,-3.84,-5.71], [0.48,1.85,-0.68,0.43,1.55,39.4,40.18,0.29,2.76,3.68,0.03,0.47,0.09,4.71,6.29,-0.67,0,-0.64,-1.39,-2.66,-5.19]],
    synth_brass: [[8.49,3.61,-12,-0.6,0.23,40.33,39.76,0.27,3.9,5.43,0.98,0.03,0.66,0,0,-0.27,0,-0.64,-1.38,-2.54,-4.38], [0.86,2.89,-1.78,0.32,4.67,39.35,39.92,0.27,2.44,7.5,0.32,0.06,0,2.6,3.47,-0.96,0,-0.73,-1.73,-2.96,-4.67], [2.89,4.61,-6.49,0.49,0.82,39.18,39.47,0.17,4.73,5.11,1.1,0.93,0,1.68,2.24,0,-0.33,-0.9,-1.96,-3.17,-4.89], [10,4.16,-12,-0.22,0.06,42.54,42.49,0.9,3,4.46,1.18,0.01,0,2.68,1.11,-5.71,0,-0.13,-0.85,-1.64,-3.28], [1.21,2.89,-0.76,0.07,3.48,38.58,38.5,0.07,2.59,7.5,0.25,0,0,2.19,2.92,0,-0.1,-1.02,-2.21,-3.61,-5.48], [7.66,3.61,-12,-0.45,0.42,42.53,42.19,1.31,3.26,5.06,0.95,0.02,0,0,0,-5.71,-0.06,0,-0.7,-1.54,-3.01], [8.33,3.61,-11.29,-0.76,0.23,38.89,38.08,0.09,4.46,5.03,1.41,0.11,0,0,0,0,-0.46,-1,-2.04,-3.46,-5.17], [0.82,1.85,-0.09,-0.01,4.77,38.8,38.88,0.09,3.22,6.44,0.22,0.13,0.14,1.28,1.71,-1.11,0,-0.73,-2.25,-3.44,-5.46]],
    bells: [[0.99,1.85,-3.57,-1.81,0.37,40.23,39.33,0.79,0.21,0.21,1.3,0.74,0,0,0,-0.49,-0.05,0,-1.08,-1.71,-3.41], [2.55,2.89,-3.56,-1.2,0.14,44.6,43.72,3.28,1.5,1.49,1.23,0.3,0,0,0,-5.71,-5.71,-0.99,0,-1.49,-1.78], [0.88,1.85,-2.99,-1.38,0.51,39.09,38.35,0.59,1.3,2.17,0.91,0.72,0.61,0,0,-0.45,0,-0.76,-1.49,-2.24,-4.04], [1.37,2.89,-3.61,-1.41,0.18,42.54,41.62,1.7,0.5,0.54,0.18,0.79,0,0,0,-5.71,-0.62,0,-0.44,-1.24,-2.38], [2.53,2.89,-3.39,-1.42,0.14,42.8,41.5,1.7,0.52,0.65,0.88,0.36,0,0.02,0,-5.71,-5.71,0,-0.98,-1.41,-2.54], [0.89,1.85,-2.01,-0.83,0.37,42.38,42.01,2.74,0.71,0.81,1.1,0.42,0.73,0,0,-5.71,-0.62,0,-0.13,-1.25,-2.41], [1.02,1.85,-3.52,-2.49,0.39,38.44,37.55,0.23,0.19,0.3,1.3,0.64,0,0,0,-0.68,0,-0.79,-1.55,-2.68,-4.76], [2.16,3.61,-3.88,0.43,0.09,43.64,44.08,4.94,2.12,3.69,0.31,1.1,0,0.33,0.44,-5.71,-5.71,-0.88,0,-1.09,-2.12]],
    pluck: [[2.32,2.89,-6.76,-2.54,0.18,39.88,38.3,0.15,0.16,0.94,2.8,1.93,0,0,0,-0.17,0,-0.84,-1.69,-2.8,-4.66], [3.28,5.32,-8.01,-1.38,0.93,41.2,39.69,0.32,0.13,1.1,1.49,3,1.09,0,0,-0.92,0,-0.64,-1.38,-2.42,-4.08], [1.88,2.89,-4.26,-0.4,0.29,39.2,38.81,0.12,1.06,3.57,1.66,0.86,0,0,0,0,-0.62,-1.41,-2.17,-3.39,-5.3], [3.12,2.89,-7.16,-2.12,0.12,41.62,39.89,0.49,0.16,1.19,0.03,0.56,0,0,0,-0.66,0,-0.29,-1.11,-1.98,-3.63], [3.24,2.89,-7.7,-0.89,0.74,39.19,38.06,0.14,0.23,2.75,1.38,1.97,0,0,0,0,-0.09,-0.8,-1.96,-2.84,-4.8], [1.9,2.89,-6.07,-1.88,0.2,41.61,40.31,0.83,0.2,0.79,2.38,1.68,0,0,0,-0.55,0,-0.05,-0.93,-1.77,-3.3], [2.42,2.89,-7.33,-2.33,0.2,38.3,36.85,0.05,0.17,0.91,2.7,2.05,0,0,0,0,-0.54,-1.3,-2.31,-3.62,-5.71], [2.54,4.16,-3.97,-0.07,0.83,40.99,40.95,0.47,1.84,6.6,0.22,0.31,0.14,1.54,2.05,-0.8,0,-0.69,-1.52,-2.27,-3.96]],
    synth_lead: [[3.64,2.89,-3.58,-1.2,0.11,43.57,43.09,1.72,0,0,2.12,0,0,1.02,0.84,-5.71,0,-0.2,-0.86,-1.3,-2.29], [3.82,2.89,-4.81,-0.89,0.07,43.96,43.65,2.52,0,0,2.6,0,0,0.99,0.81,-5.71,-1.02,0,-1.07,-1.3,-2.29], [1.52,2.89,-1.83,-0.3,0.22,43.01,43.43,1.5,0.88,2.52,1.01,1.14,0,1.03,1.37,-2,0,-1.25,-1.33,-1.75,-2.69], [5.12,2.89,-3.04,-0.42,0.09,44.63,43.95,3.17,0,0,2.45,0,0,1.1,0.78,-5.71,-5.71,0,-1.09,-1.2,-2.14], [3.38,2.89,-2.32,-0.71,0.11,43.24,43.15,1.61,0.17,0.38,1.78,0.3,0,1.07,1.43,-5.71,0,-0.53,-1.12,-1.49,-2.57], [4.05,1.85,-5.93,-0.89,0.05,44.63,44.24,3.23,0,0,2.93,0,0,0,0,-5.71,-5.71,0,-0.53,-1.07,-1.91], [3.29,2.89,-2.53,-1.25,0.15,42.95,42.1,1.2,0,0,1.54,0,0,0.98,0.8,-2.2,0,-1.16,-1.35,-1.81,-2.81], [0.9,2.89,-1.22,0.36,0.33,44.42,44.83,4.04,2.28,3.87,0.26,0.84,0,1.08,1.44,-5.71,-0.44,0,-0.7,-0.96,-2.12]],
  }, SIGMA = 0.613;/*END PROTOS*/
  const RULE_W = 0.8; // how strongly the family rules can lift a fingerprint match
  function toneScores(v, protos = PROTOS, sigma = SIGMA) {
    const out = [];
    for (const [id, vs] of Object.entries(protos)) { let m = Infinity; for (const p of vs) m = Math.min(m, toneDist(v, p)); out.push({ id, dist: m, score: Math.exp(-0.5 * (m / sigma) ** 2) }); }
    return out.sort((a, b) => b.score - a.score);
  }
  // Match a song's keys against tones the user taught BrytLab (fingerprints saved on their device).
  function matchMine(f, mine) {
    if (!mine || !mine.length) return [];
    // A patch recorded in mono (phone microphone) says nothing about stereo width, so width is left out of its match.
    const v = toneVector(f), protos = {}; mine.forEach((t, i) => { const p = t.vec.slice(); if (t.mono) [8, 9, 11].forEach((k) => { p[k] = v[k]; }); protos[i] = [p]; });
    return toneScores(v, protos, SIGMA * 1.4).map((r) => ({ ...mine[+r.id], score: r.score, dist: r.dist }));
  }

  // Broad sound families from physical cues (attack, decay, brightness, width, wobble). These are robust to how a part
  // is played and mixed, so they steer the fingerprint match: the fingerprint picks the exact tone inside a family.
  function familyRules(f) {
    const perc = ramp(f.attackDb, 4, 8), decaying = ramp(f.decayDbS, -4, -12), steady = 1 - ramp(f.decayDbS, -3, -9);
    const slow = 1 - perc, padSteady = slow * (0.4 + 0.6 * (1 - ramp(f.decayDbS, -5, -14)));
    const warm = ramp(f.lateCentroid, 1000, 650), bright = ramp(f.lateCentroid, 850, 1250);
    const wide = ramp(f.widthLate, 0.2, 0.8), narrow = 1 - wide;
    const wobble = Math.max(ramp(f.panDb, 2, 8), ramp(f.tremDb, 1.8, 4)), hiFast = ramp(f.hiDecayDbS, 0, -30), tBright = ramp(f.transCentroid, 700, 1300);
    return {
      grand: perc * decaying * (0.5 + 0.5 * hiFast) * (1 - 0.7 * wobble) * ramp(f.transCentroid, 450, 700),
      tine: perc * decaying * (0.45 + 0.55 * wobble) * (1 - 0.5 * tBright) * (0.5 + 0.5 * ramp(f.transCentroid, 750, 500)),
      fm: perc * decaying * tBright * (0.4 + 0.6 * ramp(f.hiShare, 0.1, 0.35)) * (1 - 0.4 * hiFast),
      bells: perc * ramp(f.decayDbS, -3, -8) * ramp(f.hiShare, 0.2, 0.5),
      organ: steady * narrow * (0.55 + 0.45 * Math.max(wobble, ramp(f.sustain, 0.3, 0.7))) * (1 - 0.3 * ramp(f.lateCentroid, 1300, 2200)),
      warmpad: padSteady * warm * (0.35 + 0.65 * wide),
      brightpad: padSteady * bright * (0.35 + 0.65 * wide) * 0.95,
      ensemble: padSteady * ramp(f.lateCentroid, 800, 1200) * (0.35 + 0.65 * wide) * (0.75 + 0.25 * ramp(f.lateCentroid - f.transCentroid, 0, 150)),
    };
  }
  const RULE_OF = { concert_grand: 'grand', bright_grand: 'grand', upright: 'grand', house_piano: 'grand', electric_grand: 'grand', rhodes: 'tine', wurlitzer: 'tine', fm_ep: 'fm', bells: 'bells',
    drawbar_organ: 'organ', gospel_organ: 'organ', combo_organ: 'organ', pipe_organ: 'organ', warm_pad: 'warmpad', synth_strings: 'warmpad', bright_pad: 'brightpad', strings: 'ensemble', choir: 'ensemble' };

  function classify(f) {
    const v = toneVector(f), rules = familyRules(f), fp = toneScores(v), knn = Object.fromEntries(fp.map((r) => [r.id, r.score]));
    const bestIn = {}; for (const r of fp) { const k = RULE_OF[r.id]; if (k && !(k in bestIn)) bestIn[k] = r.score; }
    const ranked = fp.map((r) => { const k = RULE_OF[r.id], viaRule = k ? clamp(rules[k]) * (0.55 + 0.45 * r.score / (bestIn[k] || 1)) : 0;
      return { ...r, knn: r.score, score: Math.max(r.score, RULE_W * viaRule), name: TONE[r.id].name, fam: TONE[r.id].fam }; }).sort((a, b) => b.score - a.score);
    const primary = ranked[0] || { id: 'concert_grand', name: TONE.concert_grand.name, fam: 'piano', score: 0 };
    const famBest = {}; for (const r of ranked) if (!(r.fam in famBest)) famBest[r.fam] = r.score;
    const famRank = Object.entries(famBest).sort((a, b) => b[1] - a[1]);
    const perc = ramp(f.attackDb, 4, 8);
    // Layer evidence: a struck sound whose sustained part is wider, flatter, or holds up more than a struck sound alone.
    const cues = {
      widthGain: ramp(f.widthLate - f.widthTrans, 0.03, 0.25) * (1 - ramp(f.panDb, 3, 8)),
      floor: ramp(f.floorDb, -12, -6),
      flatterDecay: ramp(f.decayDbS, -24, -12),
      held: ramp(f.sustain, 0.02, 0.15),
    };
    const layerGap = TONE[primary.id].sustained ? 0 : clamp(perc * (0.45 * cues.widthGain + 0.25 * cues.floor + 0.15 * cues.flatterDecay + 0.15 * cues.held) * 1.6);
    let layer = null;
    if (layerGap >= 0.33) {
      const lift = f.lateCentroid - f.transCentroid;
      const id = lift > 60 ? (f.lateCentroid > 1500 ? 'bright_pad' : 'strings') : 'warm_pad';
      layer = { id, name: TONE[id].name, score: layerGap, cues };
    }
    const evidence = ramp(f.notes, 2, 12) * 0.5 + ramp(f.seconds, 4, 15) * 0.5;
    const margin = primary.score - (ranked[1] ? ranked[1].score : 0);
    const famMargin = famRank[0][1] - (famRank[1] ? famRank[1][1] : 0);
    const confidence = 0.9 * clamp(primary.score * (0.55 + 0.45 * evidence) * (0.7 + 0.4 * margin + 0.4 * famMargin) * (0.6 + 0.4 * ramp(f.harmonicShare, 0.3, 0.7)));
    return { ranked, primary, family: { fam: primary.fam, name: FAMS[primary.fam], score: famRank[0][1] }, layer, layerGap, cues, confidence };
  }

  // Whole-mix layer detection: drums, bass, lead voice, plus the keyboard result.
  function mixLayers(mag, sideP, frames, B, guess, kf, FC, M) {
    const bin = (hz) => Math.max(1, Math.min(B - 1, Math.round(hz * N / SR)));
    M = M || hpMed(mag, frames, B, 1, B, 1);
    const Hm = new Float32Array(frames * B), Pm = new Float32Array(frames * B);
    for (let f = 0; f < frames; f++) for (let k = 1; k < B; k++) {
      const j = f * M.W + k - 1, a = M.T[j] ** 2, b = M.F[j] ** 2, m = mag[f * B + k], t = a + b || 1e-20;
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
    if (vox && !L.some((l) => l.kind === 'keys') && g.primary.score >= 0.5) add(`Keyboard or pad, probably ${g.primary.name.toLowerCase()}`, 'Hard to read under the vocal: select a section without singing for a clearer answer', 0.3 * ramp(kf.harmonicShare, 0.3, 0.5), 'keys');
    if (g.layer) add(g.layer.name, 'Layered under the main keyboard sound', g.layer.score * notBass, 'keys');
    const second = g.ranked.find((r) => r.fam !== g.primary.fam && (!g.layer || r.name !== g.layer.name) && r.score >= 0.75 && r.score >= 0.92 * g.primary.score);
    if (second) add(second.name, 'Possible extra layer or alternative reading', second.score * 0.6 * notBass, 'keys');
    const has = (re) => L.some((l) => re.test(l.name));
    L.music = musicInfo(mag, Hm, Pm, frames, B, bandE, { kE, sE, hE, bE, hH, sH, kH }, [has(/^Kick/), has(/^Snare/), has(/^Hi-hats/), has(/^Bass/), L.some((l) => l.kind === 'keys')], FC);
    return L.sort((x, y) => ['voice', 'keys', 'bass', 'drums'].indexOf(x.kind) - ['voice', 'keys', 'bass', 'drums'].indexOf(y.kind) || y.conf - x.conf);
  }

  // Tempo, key and a 16-step groove grid.
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const NOTES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  function corr(a, b) { const ma = mean(a), mb = mean(b); let n = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); x += (a[i] - ma) ** 2; y += (b[i] - mb) ** 2; } return n / Math.sqrt(x * y + 1e-12); }
  function musicInfo(mag, Hm, Pm, frames, B, bandE, bands, present, FC) {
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
    for (let f = 0; f < FC.nf; f++) for (let i = 0; i < 12; i++) chroma[i] += FC.T[f * 12 + i] + 0.5 * FC.Bs[f * 12 + i];
    let hTot = 0, aTot = 0; for (let i = 0; i < Hm.length; i += 7) { hTot += Hm[i] ** 2; aTot += mag[i] ** 2; }
    const harm = hTot / (aTot + 1e-12), k0 = keyFromChroma(chroma, harm);
    const cmax = Math.max(...chroma) || 1;
    // chords with the key from the notes, then the key again with the chords' vote, then the chords once more if it changed
    let chords = chordInfo(FC, ph / FPS, beat / FPS, start / FPS, tempoConf, k0.key);
    const kk = chords ? keyFromChroma(chroma, harm, chords.bars) : k0;
    if (chords && kk.key !== k0.key) chords = chordInfo(FC, ph / FPS, beat / FPS, start / FPS, tempoConf, kk.key) || chords;
    return { swingPct: Math.round(50 + swing * 25), bpm: Math.round(bpm * 2) / 2, tempoConf, altBpm: [Math.round(bpm / 2), Math.round(bpm * 2)], key: kk.key, keyConf: kk.keyConf, altKey: kk.altKey, harm, chroma: chroma.map((c) => c / cmax), notes: NOTES, grid, swing, feel, bars, start: start / FPS, chords };
  }

  // Pitch classes over time, from a long FFT (8192 points, 2.7 Hz apart) so bass notes land on the right note. Only tonal
  // peaks count: each bin is compared with the average around it, which keeps drums and noise out.
  const FC_N = 8192, FC_HOP = 1024, FC_FPS = SR / FC_HOP, FC_LO = Math.round(70 * FC_N / SR), FC_HI = Math.round(2100 * FC_N / SR), FC_BLO = Math.round(45 * FC_N / SR), FC_BHI = Math.round(200 * FC_N / SR);
  const FC_PC = new Int8Array(FC_HI), FC_W = new Float32Array(FC_HI);
  for (let k = FC_BLO; k < FC_HI; k++) { const st = 12 * Math.log2((k * SR / FC_N) / 261.63), nr = Math.round(st); FC_PC[k] = ((nr % 12) + 12) % 12; FC_W[k] = Math.max(0, 1 - 2 * Math.abs(st - nr)); }
  const FC_WIN = new Float32Array(FC_N).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / FC_N));
  function fineChroma(left, right) {
    const n = left.length, nf = Math.max(1, Math.floor((n - FC_N) / FC_HOP) + 1), T = new Float32Array(nf * 12), Bs = new Float32Array(nf * 12);
    const re = new Float64Array(FC_N), im = new Float64Array(FC_N), m = new Float32Array(FC_HI + 16);
    for (let f = 0; f < nf; f++) {
      const o = f * FC_HOP; for (let i = 0; i < FC_N; i++) { const j = o + i; re[i] = j < n ? (left[j] + right[j]) * 0.5 * FC_WIN[i] : 0; im[i] = 0; }
      fft(re, im);
      for (let k = FC_BLO - 8; k < FC_HI + 8; k++) m[k] = Math.sqrt(Math.sqrt(re[k] * re[k] + im[k] * im[k]));
      let acc = 0; for (let k = FC_BLO - 8; k < FC_BLO + 8; k++) acc += m[k];
      for (let k = FC_BLO; k < FC_HI; k++) {
        const avg = acc / 16; acc += m[k + 8] - m[k - 8];
        const v = m[k] - avg * 1.15; if (v <= 0 || m[k] < m[k - 1] || m[k] < m[k + 1]) continue; // local peaks above the floor
        const w = v * FC_W[k], pc = FC_PC[k];
        if (k < FC_BHI) Bs[f * 12 + pc] += w;
        if (k >= FC_LO) T[f * 12 + pc] += w;
      }
    }
    return { T, Bs, nf };
  }

  // Chords: the pitch classes of each beat matched to major, minor and diminished triads (with a pull towards the chords of
  // the key and towards the bass note), smoothed so a chord doesn't flicker, grouped into bars, then the loop that repeats.
  const CH_Q = { maj: [0, 4, 7], min: [0, 3, 7], dim: [0, 3, 6] };
  const CH_TPL = {}; for (const q in CH_Q) for (let r = 0; r < 12; r++) { const t = new Array(12).fill(0); CH_Q[q].forEach((iv) => { t[(r + iv) % 12] = 1; }); CH_TPL[r + q] = t; }
  function chordPrior(tok, key) {
    const [root, q] = key.split(' '), r = NOTES.indexOf(root), T = q === 'minor' ? (r + 3) % 12 : r, c = parseInt(tok, 10), d = (c - T + 12) % 12, qq = tok.replace(/^\d+/, '');
    if (qq === 'maj') return [0, 5, 7].includes(d) ? 0.1 : [2, 4, 9, 10].includes(d) ? 0.02 : -0.03;
    if (qq === 'min') return [2, 4, 9].includes(d) ? 0.1 : d === 5 ? 0.01 : -0.03;
    return d === 11 ? 0.03 : -1; // diminished only on the 7 of the key
  }
  function chordInfo(FC, beatT0, beatSec, downT, tempoConf, key) {
    const dur = FC.nf / FC_FPS + FC_N / SR / 2, ok = tempoConf >= 0.15 && beatSec > 0.25 && beatSec < 1.6, bs = ok ? beatSec : 1;
    let t = ok ? beatT0 : 0; while (t - bs > -bs * 0.5) t -= bs;
    const beats = [];
    for (; t + bs * 0.5 < dur; t += bs) {
      const f0 = Math.max(0, Math.round((t - FC_N / SR / 2) * FC_FPS)), f1 = Math.min(FC.nf, Math.round((t + bs - FC_N / SR / 2) * FC_FPS));
      const c = new Array(12).fill(0), b = new Array(12).fill(0); let e = 0;
      for (let f = f0; f < Math.max(f1, f0 + 1) && f < FC.nf; f++) for (let i = 0; i < 12; i++) { c[i] += FC.T[f * 12 + i]; b[i] += FC.Bs[f * 12 + i]; }
      for (let i = 0; i < 12; i++) e += c[i];
      beats.push({ t: Math.max(0, t), c, b, e });
    }
    if (beats.length < 6) return null;
    const toks = Object.keys(CH_TPL), eMed = pct(beats.map((x) => x.e), 0.5) || 1e-9, all = toks.concat('N');
    const em = beats.map((x) => {
      const o = {}, quiet = x.e < eMed * 0.1, bt = x.b.reduce((p, v) => p + v, 0);
      for (const tk of toks) { const r = parseInt(tk, 10); o[tk] = quiet ? -1 : corr(x.c, CH_TPL[tk]) + chordPrior(tk, key) + (bt > 0 ? 0.25 * (x.b[r] / bt) : 0); }
      o.N = quiet ? 1 : 0.1; return o;
    });
    const SW = 0.22; let prev = Object.fromEntries(all.map((tk) => [tk, em[0][tk]])); const back = [];
    for (let i = 1; i < beats.length; i++) {
      const cur = {}, bk = {}; let bT = null, bV = -1e9; for (const tk of all) if (prev[tk] > bV) { bV = prev[tk]; bT = tk; }
      for (const tk of all) { const jump = bV - (tk === 'N' || bT === 'N' ? 0.08 : SW); if (prev[tk] >= jump) { cur[tk] = prev[tk] + em[i][tk]; bk[tk] = tk; } else { cur[tk] = jump + em[i][tk]; bk[tk] = bT; } }
      back.push(bk); prev = cur;
    }
    let last = all.reduce((x, y) => (prev[y] > prev[x] ? y : x)); const path = [last];
    for (let i = back.length - 1; i >= 0; i--) { last = back[i][last]; path.unshift(last); }
    const margin = mean(beats.map((x, i) => { const pt = path[i]; if (pt === 'N') return 0; let sec = -9; for (const tk of toks) if (parseInt(tk, 10) !== parseInt(pt, 10) && em[i][tk] > sec) sec = em[i][tk]; return clamp((em[i][pt] - sec) / 0.2); }));
    // where do bars start? the beat phase where chords change most often (ties: the kick's downbeat)
    const kickP = (((Math.round((downT - beats[0].t) / bs)) % 4) + 4) % 4;
    let phase = kickP, bestSc = -1e9;
    for (let p = 0; p < 4; p++) { let sc = p === kickP ? 0.5 : 0; for (let i = 1; i < path.length; i++) if (path[i] !== path[i - 1]) { const r = (((i - p) % 4) + 4) % 4; sc += r === 0 ? 1 : r === 2 ? 0.3 : -0.6; } if (sc > bestSc) { bestSc = sc; phase = p; } }
    const half = (i0) => { const cnt = new Map(); for (let i = i0; i < i0 + 2 && i < path.length; i++) if (path[i] !== 'N') cnt.set(path[i], (cnt.get(path[i]) || 0) + 1 + (i === i0 ? 0.1 : 0)); const top = [...cnt.entries()].sort((x, y) => y[1] - x[1])[0]; return top ? top[0] : 'N'; };
    let bars = [], times = [];
    if (phase >= 2) { const cnt = new Map(); for (let i = 0; i < phase; i++) if (path[i] !== 'N') cnt.set(path[i], (cnt.get(path[i]) || 0) + 1); const top = [...cnt.entries()].sort((x, y) => y[1] - x[1])[0]; if (top) { bars.push([top[0]]); times.push(beats[0].t); } }
    for (let i = phase; i + 2 <= path.length; i += 4) { const h1 = half(i), h2 = i + 2 < path.length ? half(i + 2) : h1, u = [h1, h2].filter((x, j, a) => x !== 'N' && a.indexOf(x) === j); bars.push(u.length ? u : ['N']); times.push(beats[i].t); }
    const tokB = (b) => b.join(' ');
    let barSec = 4 * bs;
    // a tempo read at double speed shows every chord twice: merge pairs of identical bars
    const pairs = Math.floor(bars.length / 2);
    if (ok && pairs >= 2 && bars.filter((b, i) => i % 2 === 0 && i + 1 < bars.length && tokB(b) === tokB(bars[i + 1])).length >= 0.85 * pairs) { bars = bars.filter((_, i) => i % 2 === 0); times = times.filter((_, i) => i % 2 === 0); barSec *= 2; }
    // the loop: the shortest period that repeats about as well as the best one
    const tb = bars.map(tokB), agreeAt = (L) => { let a = 0, n = 0; for (let i = 0; i + L < tb.length; i++) { if (tb[i] === 'N' && tb[i + L] === 'N') continue; n++; if (tb[i] === tb[i + L]) a++; } return n >= 2 ? a / n : 0; };
    const cand = [1, 2, 3, 4, 6, 8].filter((L) => L + 2 <= tb.length).map((L) => ({ L, a: agreeAt(L) }));
    const best = cand.reduce((x, y) => (y.a > x.a ? y : x), { L: 0, a: 0 });
    let loopLen = 0, agree = 0;
    for (const c of cand) if (c.a >= best.a - 0.08 && c.a >= 0.45) { loopLen = c.L; agree = c.a; break; }
    let loop;
    if (loopLen) {
      loop = [];
      for (let p = 0; p < loopLen; p++) { const cnt = new Map(); for (let i = p; i < tb.length; i += loopLen) if (tb[i] !== 'N') cnt.set(tb[i], (cnt.get(tb[i]) || 0) + 1); const top = [...cnt.entries()].sort((x, y) => y[1] - x[1])[0]; loop.push(top ? top[0].split(' ') : ['N']); }
      if (loop.length === 4 && tokB(loop[0]) === tokB(loop[2]) && tokB(loop[1]) === tokB(loop[3])) loop = loop.slice(0, 2);
    } else loop = bars.slice(0, Math.min(8, bars.length));
    const used = bars.filter((b) => b[0] !== 'N').length / Math.max(1, bars.length);
    const conf = clamp(margin * 1.5) * (loopLen ? 0.55 + 0.45 * agree : 0.5) * ramp(used, 0.3, 0.7);
    return { bars, times, barSec, loop, loopLen, agree, conf };
  }

  function keyFromChroma(chroma, harm, bars) {
    const keys = [];
    for (let r = 0; r < 12; r++) { const rot = (p) => p.map((_, i) => p[(i - r + 12) % 12]); keys.push({ name: `${NOTES[r]} major`, v: corr(chroma, rot(MAJ)) }, { name: `${NOTES[r]} minor`, v: corr(chroma, rot(MIN)) }); }
    // the chords heard also vote: a key whose own chords cover the song, and whose home chord comes up often, wins
    const cb = (bars || []).filter((b) => b[0] !== 'N');
    if (cb.length >= 3) for (const k of keys) {
      const [root, q] = k.name.split(' '), r = NOTES.indexOf(root), home = q === 'minor' ? `${r}min` : `${r}maj`;
      let dia = 0, n = 0, homeN = 0; for (const b of cb) { for (const t of b) { n++; if (chordPrior(t, k.name) >= 0.03) dia++; } if (b.includes(home)) homeN++; }
      k.v += 0.6 * (dia / n) + 0.25 * (homeN / cb.length) + (cb[0].includes(home) ? 0.06 : 0) + (cb[cb.length - 1].includes(home) ? 0.04 : 0);
    }
    keys.sort((a, b) => b.v - a.v);
    return { key: keys[0].name, altKey: keys[1].name, keyConf: clamp((keys[0].v - (cb.length >= 3 ? 1 : 0.3)) / 0.5) * clamp(0.4 + (keys[0].v - keys[1].v) * 8) * ramp(harm, 0.2, 0.5) };
  }

  const SHORTN = Object.fromEntries(TONES.map((t) => [t.name, t.short]));
  function summary(r) {
    const keys = r.layers.filter((l) => l.kind === 'keys');
    const patch = keys.length && SHORTN[r.guess.primary.name] ? SHORTN[r.guess.primary.name] + (r.guess.layer ? ` + ${SHORTN[r.guess.layer.name]}` : '') : '';
    return { bpm: r.music.bpm, patch, loop: r.music.chords && r.music.chords.conf >= 0.15 ? r.music.chords.loop : null, parts: r.layers.filter((l) => l.conf >= 0.4).map((l) => ({ kind: l.kind, name: l.kind === 'keys' ? (SHORTN[l.name] || 'Keys') : l.name.replace(/ \(.*\)$/, '').replace('Lead vocal', 'Vocal') })) };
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
    const sp = splitParts(len), n = sp.length, parts = [];
    sp.forEach(([a, b], i) => {
      const r = analyze(left.subarray(a, b), right.subarray(a, b), (p) => onProgress((i + p) / n, i + 1, n));
      parts.push({ t0: a / SR, t1: b / SR, r });
    });
    return merge(parts);
  }
  // Where a long selection is cut: equal parts of about 30 s. The page uses this to analyse parts on several cores at once.
  function splitParts(len) {
    if (len <= 40 * SR) return [[0, len]];
    const n = Math.round(len / (30 * SR)), seg = Math.ceil(len / n), out = [];
    for (let i = 0; i < n; i++) { const a = i * seg; out.push([a, Math.min(len, a + seg)]); }
    return out;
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
    const kk = keyFromChroma(chroma, hw / n, [].concat(...parts.map((p) => (p.r.music.chords ? p.r.music.chords.bars : []))));
    // clearest keys reading and clearest groove
    const kp = parts.filter(keyed).sort((a, b) => b.r.guess.confidence - a.r.guess.confidence)[0] || parts.reduce((a, b) => (b.r.guess.confidence > a.r.guess.confidence ? b : a));
    const drums = (p) => p.r.layers.filter((l) => l.kind === 'drums').length;
    const gp = parts.reduce((a, b) => ((drums(b) + 0.5) * (b.r.music.tempoConf + 0.1) > (drums(a) + 0.5) * (a.r.music.tempoConf + 0.1) ? b : a));
    const gm = gp.r.music;
    const music = { ...gm, bpm: Math.round(bpm * 2) / 2, tempoConf, altBpm: [Math.round(bpm / 2), Math.round(bpm * 2)], key: kk.key, keyConf: kk.keyConf, altKey: kk.altKey, chroma,
      segments: parts.map((p) => ({ t0: p.t0, t1: p.t1, bpm: p.r.music.bpm, start: p.r.music.start })), grooveFrom: [gp.t0, gp.t1] };
    // chords: the loop heard in the most parts, and every bar of the song in order
    const lk = (c) => { const t = c.loop.map((b) => b.join(' ')); return t.map((_, i) => t.slice(i).concat(t.slice(0, i)).join('|')).sort()[0]; }, byLoop = new Map(); // a loop and its rotations count as one
    for (const p of parts) { const c = p.r.music.chords; if (!c || c.conf < 0.1) continue; const k = lk(c), e = byLoop.get(k) || { n: 0, c, t0: p.t0, t1: p.t1 }; e.n++; if (c.conf > e.c.conf) { e.c = c; e.t0 = p.t0; e.t1 = p.t1; } byLoop.set(k, e); }
    const topLoop = [...byLoop.values()].sort((a, b) => b.n - a.n || b.c.conf - a.c.conf)[0];
    if (topLoop) {
      const bars = [], times = []; for (const p of parts) { const c = p.r.music.chords; if (!c) continue; c.bars.forEach((b, i) => { bars.push(b); times.push(p.t0 + c.times[i]); }); }
      music.chords = { ...topLoop.c, bars, times, conf: clamp(topLoop.c.conf * (0.6 + 0.4 * topLoop.n / n)), heardIn: topLoop.n, of: n, from: [topLoop.t0, topLoop.t1] };
      // start the loop where the song does
      const lp = music.chords.loop, Lc = lp.length;
      if (music.chords.loopLen && bars.length >= Lc) { let bR = 0, bM = -1; for (let r = 0; r < Lc; r++) { let m = 0; for (let i = 0; i < Math.min(bars.length, 2 * Lc); i++) if (bars[i].join(' ') === lp[(i + r) % Lc].join(' ')) m++; if (m > bM) { bM = m; bR = r; } } music.chords.loop = lp.slice(bR).concat(lp.slice(0, bR)); }
    } else music.chords = null;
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

  const api = { analyze, analyzeLong, splitParts, mergeParts: merge, classify, toneVector, toneDist, matchMine, TONES, FAMS, SR };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.ToneAnalyzer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
