/* BrytLab chord AI: a JavaScript port of madmom's CNN chord recogniser (Korzeniowski and Widmer 2016, "A fully
   convolutional deep auditory model for musical chord recognition"; madmom 0.16.1 models, CC BY-NC-SA 4.0, see LICENSE).
   chordNet(weights, meta, x, sr) -> [{ start, end, chord }] with chords like 'C', 'Am', 'N', 10 frames a second.
   x: mono Float32Array in -1..1 at 22050 or 44100 Hz. Weights: chords.bin (float16) + chords.json. No libraries. */
(function (root) {
  const h2f = (() => { const t = new Float32Array(65536); for (let h = 0; h < 65536; h++) { const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023; t[h] = s * (e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15)); } return t; })();
  function unpack(buf, meta) {
    const u = new Uint16Array(buf), all = new Float32Array(u.length); for (let i = 0; i < u.length; i++) all[i] = h2f[u[i]];
    let o = 0; const take = (n) => { const a = all.subarray(o, o + n); o += n; return a; };
    const layers = meta.layers.map((l) => {
      if (l[0] !== 'conv') return { conv: false };
      const [, ci, co, kt, kf] = l, w = take(ci * co * kt * kf), b = take(co), wl = new Float32Array(w.length);
      for (let o = 0; o < co; o++) for (let c = 0; c < ci; c++) for (let dt = 0; dt < kt; dt++) for (let df = 0; df < kf; df++) wl[((dt * kf + df) * ci + c) * co + o] = w[((o * ci + c) * kt + dt) * kf + df];
      return { conv: true, ci, co, kt, kf, wl, b };
    });
    const bands = meta.bands.map(([s, n]) => ({ s, w: take(n) }));
    const [F, K] = meta.crf; const crf = { pi: take(K), tau: take(K), c: take(K), A: take(K * K), W: take(F * K), F, K };
    return { layers, bands, crf };
  }
  // in-place radix-2 FFT
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
      for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < half; k++) { const a = i + k, b = a + half, xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr; re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
    }
  }
  // log filtered spectrogram (madmom: 8192-sample Hann frames at 44.1 kHz, 10 fps, 24 bands an octave 60 to 2600 Hz,
  // log10(1 + x)) for frames f0..f1-1 of a signal nTotal samples long, of which xs holds the samples from off on.
  // Frames outside the signal are zero rows (the network's padding).
  function spec(xs, off, nTotal, sr, bands, f0, f1) {
    const N = Math.round(8192 * sr / 44100), hop = sr / 10, nf = Math.ceil(nTotal / hop), B = bands.length, out = new Float32Array((f1 - f0) * B), sc = 44100 / sr;
    const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
    const re = new Float64Array(N), im = new Float64Array(N), mag = new Float32Array(N >> 1);
    for (let f = Math.max(f0, 0); f < Math.min(f1, nf); f++) {
      const s0 = Math.floor(f * hop) - (N >> 1);
      for (let i = 0; i < N; i++) { const j = s0 + i, k = j - off; re[i] = j >= 0 && j < nTotal && k >= 0 && k < xs.length ? xs[k] * win[i] : 0; im[i] = 0; }
      fft(re, im); for (let k = 0; k < N >> 1; k++) mag[k] = Math.hypot(re[k], im[k]) * sc;
      const o = (f - f0) * B; for (let b = 0; b < B; b++) { const { s, w } = bands[b]; let v = 0; for (let k = 0; k < w.length; k++) v += mag[s + k] * w[k]; out[o + b] = Math.log10(1 + v); }
    }
    return out;
  }
  const nFrames = (nTotal, sr) => Math.ceil(nTotal / (sr / 10));
  // the samples a worker needs for frames f0..f1-1 (with the network's 11 frames of context each side)
  function needs(nTotal, sr, f0, f1) { const N = Math.round(8192 * sr / 44100), hop = sr / 10; return [Math.max(0, Math.floor((f0 - 11) * hop) - (N >> 1)), Math.min(nTotal, Math.floor((f1 + 11) * hop) + (N >> 1) + 1)]; }
  // conv (valid, correlation with pre-flipped kernels, batch norm folded in) + ReLU, channels last: a[t][f][c].
  // Weights are re-laid as [kt][kf][ci][co] so the inner loop runs over the output channels; zeros (after ReLU) are skipped.
  function conv(z, L) {
    const { T, F, C } = z, a = z.a, To = T - L.kt + 1, Fo = F - L.kf + 1, co = L.co, w = L.wl, b = L.b, kt = L.kt, kf = L.kf;
    const out = new Float32Array(To * Fo * co), acc = new Float32Array(co);
    for (let t = 0; t < To; t++) for (let f = 0; f < Fo; f++) {
      acc.set(b);
      for (let dt = 0; dt < kt; dt++) for (let df = 0; df < kf; df++) {
        const ai = ((t + dt) * F + f + df) * C, wb = (dt * kf + df) * C * co;
        for (let c = 0; c < C; c++) { const v = a[ai + c]; if (v === 0) continue; const wi = wb + c * co; for (let o = 0; o < co; o++) acc[o] += v * w[wi + o]; }
      }
      const oi = (t * Fo + f) * co; for (let o = 0; o < co; o++) out[oi + o] = acc[o] > 0 ? acc[o] : 0;
    }
    return { a: out, T: To, F: Fo, C: co };
  }
  function pool(z) { const { T, F, C } = z, Fo = F >> 1, out = new Float32Array(T * Fo * C); for (let t = 0; t < T; t++) for (let f = 0; f < Fo; f++) { const i0 = (t * F + 2 * f) * C, o0 = (t * Fo + f) * C; for (let c = 0; c < C; c++) { const x = z.a[i0 + c], y = z.a[i0 + C + c]; out[o0 + c] = x > y ? x : y; } } return { a: out, T, F: Fo, C }; }
  // CNN features (128 per frame) for frames f0..f1-1, worked out in blocks of time so memory stays small
  function featRange(net, xs, off, nTotal, sr, f0, f1, onProg) {
    const PAD = 11, BLK = 200, B = net.bands.length, feat = new Float32Array((f1 - f0) * 128);
    for (let s = f0; s < f1; s += BLK) {
      const n = Math.min(BLK, f1 - s), T = n + 2 * PAD;
      let z = { a: spec(xs, off, nTotal, sr, net.bands, s - PAD, s + n + PAD), T, F: B, C: 1 };
      for (const L of net.layers) z = L.conv ? conv(z, L) : pool(z);
      // superframes of 3 and global average over time and frequency
      const C = z.C, k = 1 / (3 * z.F);
      for (let t = 0; t < n; t++) { const fo = (s - f0 + t) * 128; for (let dt = 0; dt < 3; dt++) for (let f = 0; f < z.F; f++) { const r = ((t + dt) * z.F + f) * C; for (let c = 0; c < C; c++) feat[fo + c] += z.a[r + c] * k; } }
      if (onProg) onProg(Math.min(1, (s + n - f0) / (f1 - f0)));
    }
    return feat;
  }
  function viterbi(crf, feat, nf) {
    const { K, F, A, W, c, pi, tau } = crf; let v = Float64Array.from(pi); const bt = new Uint8Array(nf * K), y = new Uint8Array(nf);
    for (let i = 0; i < nf; i++) {
      const nv = new Float64Array(K);
      for (let k = 0; k < K; k++) { let best = -Infinity, arg = 0; for (let j = 0; j < K; j++) { const s = A[j * K + k] + v[j]; if (s > best) { best = s; arg = j; } } bt[i * K + k] = arg; let o = 0; for (let f = 0; f < F; f++) o += feat[i * F + f] * W[f * K + k]; nv[k] = c[k] + o + best; }
      v = nv;
    }
    let k = 0; for (let j = 1; j < K; j++) if (v[j] + tau[j] > v[k] + tau[k]) k = j;
    y[nf - 1] = k; for (let i = nf - 2; i >= 0; i--) y[i] = bt[(i + 1) * K + y[i + 1]];
    return y;
  }
  const PC = ['A', 'A#', 'B', 'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#'];
  function decode(net, feat, nf) {
    const y = viterbi(net.crf, feat, nf), out = [], lab = (k) => (k === 24 ? 'N' : PC[k % 12] + (k >= 12 ? 'm' : ''));
    for (let i = 0; i < nf;) { let j = i; while (j < nf && y[j] === y[i]) j++; out.push({ start: i / 10, end: j / 10, chord: lab(y[i]) }); i = j; }
    return out;
  }
  function chordNet(net, x, sr, onProg) { const nf = nFrames(x.length, sr); return decode(net, featRange(net, x, 0, x.length, sr, 0, nf, onProg), nf); }
  const api = { unpack, chordNet, featRange, decode, needs, nFrames };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BrytChordNet = api;
})(typeof self !== 'undefined' ? self : this);
