// Synthesized reference performances for every BrytLab tone type (dev only: used to build and test the tone library).
const SR = 22050;
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);
function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (s * 16807) % 2147483647) / 2147483647); }
const PROGS = [
  [[60, 64, 67, 72], [57, 60, 64, 69], [53, 57, 60, 65], [55, 59, 62, 67]],
  [[62, 65, 69, 74], [58, 62, 65, 70], [60, 64, 67, 72], [57, 61, 64, 69]],
  [[55, 59, 62, 67], [52, 55, 59, 64], [60, 64, 67, 72], [62, 66, 69, 74]],
];
// Note lists for each playing style. bpm sets the grid; tr transposes.
function events(style, { dur = 12, bpm = 120, tr = 0, prog = 0, rnd }) {
  const P = PROGS[prog % PROGS.length], beat = 60 / bpm, out = [], add = (t, m, d, v = 1) => { if (t < dur - 0.05) out.push({ t, m: m + tr, d, v }); };
  const bars = Math.ceil(dur / (4 * beat));
  for (let bar = 0; bar < bars; bar++) {
    const c = P[bar % 4], t0 = bar * 4 * beat;
    if (style === 'arp') for (let i = 0; i < 8; i++) { add(t0 + i * beat / 2, c[i % 4], beat / 2, 0.8 + 0.2 * rnd()); if (i % 4 === 0) add(t0 + i * beat / 2, c[0] - 12, beat * 2, 0.9); }
    else if (style === 'comp') for (let i = 0; i < 4; i++) c.forEach((m) => add(t0 + i * beat, m, beat * 0.9, 0.85 + 0.15 * rnd()));
    else if (style === 'chords') c.forEach((m) => add(t0, m, 4 * beat - 0.02, 1));
    else if (style === 'stabs') for (let i = 0; i < 4; i++) c.forEach((m) => add(t0 + (i + 0.5) * beat, m, beat * 0.35, 0.9));
    else if (style === 'funk') for (let i = 0; i < 16; i++) { if ([0, 3, 6, 8, 10, 11, 14].includes(i)) { add(t0 + i * beat / 4, c[(i * 3) % 4] - 12 * (i % 2), beat * 0.2, 0.8 + 0.2 * rnd()); if (i % 4 === 2) add(t0 + i * beat / 4, c[1], beat * 0.2); } }
    else if (style === 'mel') { const mel = [0, 2, 4, 7, 9, 7, 4, 2]; for (let i = 0; i < 4; i++) add(t0 + i * beat, c[0] + 12 + mel[(bar * 4 + i) % 8], beat * (i === 3 ? 0.95 : 0.9), 1); }
  }
  return out;
}
// One-pole-free little reverb (Schroeder): 4 combs + 2 allpasses per side, different lengths left/right.
function reverb(L, R, wet = 0.25, size = 1) {
  const run = (x, ds) => { const y = new Float32Array(x.length); for (const d0 of ds.c) { const d = Math.round(d0 * size), buf = new Float32Array(d); let i = 0; const g = 0.78 + 0.1 * Math.min(1, size - 0.6); for (let n = 0; n < x.length; n++) { const o = buf[i]; buf[i] = x[n] + o * g; y[n] += o * 0.25; i = (i + 1) % d; } }
    for (const d of ds.a) { const buf = new Float32Array(d); let i = 0; for (let n = 0; n < y.length; n++) { const b = buf[i], v = y[n]; buf[i] = v + b * 0.5; y[n] = b - v * 0.5; i = (i + 1) % d; } } return y; };
  const wl = run(L, { c: [558, 594, 638, 678], a: [278, 111] }), wr = run(R, { c: [581, 617, 661, 701], a: [290, 123] });
  for (let n = 0; n < L.length; n++) { L[n] = L[n] * (1 - wet) + wl[n] * wet * 1.6; R[n] = R[n] * (1 - wet) + wr[n] * wet * 1.6; }
}
const TAU = 2 * Math.PI;
// Write a note: fn(tt, i) -> [l, r]
function put(L, R, t, len, fn) { const s0 = Math.floor(t * SR), n = Math.floor(len * SR); for (let i = 0; i < n && s0 + i < L.length; i++) { const [l, r] = fn(i / SR, i); L[s0 + i] += l; R[s0 + i] += r; } }
const rel = (tt, d, k) => (tt > d ? Math.exp(-k * (tt - d)) : 1);
const att = (tt, a) => Math.min(1, tt / a);
const panOf = (m, w) => 0.5 + w * Math.max(-1, Math.min(1, (m - 60) / 24));

function pianoV({ hs, slope, dec0, decH, B, width, two = 0, floor = 0.4, slowK = 0.35, relK = 7, detC = 0 }) {
  return (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), p = panOf(m, width), len = Math.min(4, d + 1.2);
    const parts = []; for (let h = 1; h <= hs; h++) { const f = f0 * h * Math.sqrt(1 + B * h * h); if (f > 9000) break; parts.push([f, v * 0.5 / h ** slope, dec0 + decH * h, rnd()]); }
    const det = 2 ** (detC / 1200);
    put(L, R, t, len, (tt) => { let s = 0; const k = att(tt, 0.002) * rel(tt, d, relK); for (const [f, a, dc, ph] of parts) { const e = a * ((1 - floor) * Math.exp(-dc * tt) + floor * Math.exp(-dc * slowK * tt)); s += e * (detC ? 0.5 * (Math.sin(TAU * (f * tt + ph)) + Math.sin(TAU * (f * det * tt + ph))) : Math.sin(TAU * (f * tt + ph))); }
      if (tt < 0.006) s += v * 0.08 * (rnd() * 2 - 1) * (1 - tt / 0.006); s *= k; return [s * (1 - p) * 1.4, s * p * 1.4]; }); };
}
const V = {};
V.concert_grand = pianoV({ hs: 18, slope: 1.0, dec0: 0.6, decH: 0.55, B: 0.0003, width: 0.4, floor: 0.45, slowK: 0.3 });
V.bright_grand = pianoV({ hs: 22, slope: 0.6, dec0: 1.0, decH: 0.8, B: 0.0004, width: 0.2, floor: 0.35 });
V.upright = pianoV({ hs: 10, slope: 1.3, dec0: 1.8, decH: 1.3, B: 0.0006, width: 0.07, floor: 0.25, detC: 6 });
V.house_piano = (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), amps = [1, 0.95, 0.8, 0.75, 0.5, 0.4, 0.35, 0.25, 0.2, 0.15, 0.12, 0.1], p = panOf(m, 0.25);
  put(L, R, t, Math.min(2, d + 0.6), (tt) => { let s = 0; const k = att(tt, 0.002) * rel(tt, d, 14); amps.forEach((a, j) => { const h = j + 1; s += a * Math.exp(-(4 + h * 0.6) * tt) * Math.sin(TAU * f0 * h * tt * (1 + 0.0002 * h * h)); }); s *= 0.32 * v * k; return [s * (1 - p) * 1.4, s * p * 1.4]; }); };
V.electric_grand = (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), p = panOf(m, 0.2), ph = rnd();
  put(L, R, t, Math.min(3, d + 1), (tt) => { const k = att(tt, 0.002) * rel(tt, d, 8), ch = 0.004 * Math.sin(TAU * 0.7 * (t + tt)); let l = 0, r = 0;
    for (let h = 1; h <= 16; h++) { const f = f0 * h * Math.sqrt(1 + 0.002 * h * h); if (f > 9000) break; const a = 0.5 / h ** 0.8 * Math.exp(-(1.6 + h * 0.8) * tt); l += a * Math.sin(TAU * (f * (1 + ch) * tt + ph)); r += a * Math.sin(TAU * (f * (1 - ch) * tt + ph)); }
    return [l * k * v * (1.2 - p), r * k * v * (0.2 + p)]; }); };
V.rhodes = (L, R, { t, m, d, v }) => { const f0 = midiHz(m);
  put(L, R, t, d + 1, (tt) => { const k = Math.exp(-2.5 * tt) * att(tt, 0.004) * rel(tt, d, 6);
    const s = k * v * (0.5 * Math.sin(TAU * f0 * tt + 1.2 * Math.exp(-8 * tt) * Math.sin(TAU * f0 * tt)) + 0.15 * Math.exp(-15 * tt) * Math.sin(TAU * f0 * 7.1 * tt));
    const tr = Math.sin(TAU * 5 * (t + tt)); return [s * (0.5 + 0.45 * tr), s * (0.5 - 0.45 * tr)]; }); };
V.wurlitzer = (L, R, { t, m, d, v }) => { const f0 = midiHz(m), amps = [1, 0.35, 0.7, 0.2, 0.45, 0.1, 0.25, 0.05, 0.12];
  put(L, R, t, d + 0.8, (tt) => { const k = Math.exp(-3.2 * tt) * att(tt, 0.003) * rel(tt, d, 8); let s = 0;
    amps.forEach((a, j) => { const h = j + 1; s += a * (h >= 3 ? 1 + 1.5 * Math.exp(-12 * tt) : 1) * Math.sin(TAU * f0 * h * tt); });
    s *= 0.28 * v * k * (1 - 0.35 * (0.5 + 0.5 * Math.sin(TAU * 5.5 * (t + tt)))); return [s, s]; }); };
V.fm_ep = (L, R, { t, m, d, v }) => { const f0 = midiHz(m);
  put(L, R, t, d + 1.2, (tt) => { const k = Math.exp(-2 * tt) * att(tt, 0.002) * rel(tt, d, 6);
    const body = Math.sin(TAU * f0 * tt + 0.8 * Math.exp(-3 * tt) * Math.sin(TAU * f0 * tt)), tine = Math.sin(TAU * f0 * tt + 2.5 * Math.exp(-20 * tt) * Math.sin(TAU * f0 * 14 * tt)) - Math.sin(TAU * f0 * tt);
    const ch = Math.sin(TAU * 0.9 * (t + tt)) * 0.003, s = 0.45 * v * k * (body + 0.8 * tine), s2 = 0.45 * v * k * (Math.sin(TAU * f0 * (1 + ch) * tt + 0.8 * Math.exp(-3 * tt) * Math.sin(TAU * f0 * tt)) + 0.8 * tine);
    return [s, s2]; }); };
V.clavinet = (L, R, { t, m, d, v }) => { const f0 = midiHz(m), parts = []; for (let h = 1; h <= 30; h++) { if (f0 * h > 9000) break; parts.push([h, Math.abs(Math.sin(Math.PI * h * 0.2)) / h * Math.abs(Math.sin(Math.PI * h * 0.13)) * 3]); }
  put(L, R, t, d + 0.15, (tt) => { const k = att(tt, 0.001) * rel(tt, d, 35); let s = 0; for (const [h, a] of parts) s += a * Math.exp(-(4 + h * 0.25) * tt) * Math.sin(TAU * f0 * h * tt); s *= 0.35 * v * k; return [s, s]; }); };
function organV({ bars, rot, dop, ampD, click = 0, vib = 0, vibR = 6.5, width = 0.3, attk = 0.004, relK = 60 }) {
  return (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), ph = bars.map(() => rnd());
    put(L, R, t, d + 0.08, (tt) => { const k = att(tt, attk) * rel(tt, d, relK) * 0.18, T = t + tt, ro = Math.sin(TAU * rot * T), dp = 1 + dop * Math.cos(TAU * rot * T), vb = 1 + vib * Math.sin(TAU * vibR * T);
      let s = 0; bars.forEach(([h, a], j) => { s += a * Math.sin(TAU * (f0 * h * tt * dp * vb + ph[j])); }); if (click && tt < 0.004) s += click * (rnd() * 2 - 1);
      s *= k * v; return [s * (1 - ampD * ro) * (0.5 + width), s * (1 + ampD * ro) * (0.5 + width)]; }); };
}
V.drawbar_organ = organV({ bars: [[0.5, 1], [1.5, 0.8], [1, 1], [2, 0.3]], rot: 0.8, dop: 0.0015, ampD: 0.25 });
V.gospel_organ = organV({ bars: [[0.5, 0.9], [1.5, 0.8], [1, 1], [2, 0.8], [3, 0.7], [4, 0.6], [5, 0.4], [6, 0.4], [8, 0.35]], rot: 6.8, dop: 0.003, ampD: 0.35, click: 0.3 });
V.combo_organ = (L, R, { t, m, d, v }) => { const f0 = midiHz(m);
  put(L, R, t, d + 0.05, (tt) => { const k = att(tt, 0.003) * rel(tt, d, 80) * 0.12 * v, vb = 1 + 0.006 * Math.sin(TAU * 6 * (t + tt)); let s = 0;
    for (let h = 1; h <= 15; h++) { if (f0 * h > 9000) break; s += (h % 2 ? 1 : 0.25) / h ** 0.85 * Math.sin(TAU * f0 * h * vb * tt); } s *= k; return [s, s]; }); };
V.pipe_organ = organV({ bars: [[1, 1], [2, 0.7], [3, 0.3], [4, 0.5], [6, 0.25], [8, 0.3], [12, 0.15], [16, 0.1]], rot: 0, dop: 0, ampD: 0, attk: 0.07, relK: 25, width: 0.5 });
V.pipe_organ.verb = { wet: 0.45, size: 1.6 };
function padV(bright) { return (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), dets = [-0.15, -0.09, -0.04, 0, 0.05, 0.1, 0.16], ph = dets.map(() => [rnd(), rnd()]);
  put(L, R, t, d + 1.2, (tt) => { const k = att(tt, 0.8) * rel(tt, d, 3) * 0.18 * v; let l = 0, r = 0;
    dets.forEach((dt, j) => { const fl = f0 * 2 ** (dt / 12), fr = f0 * 2 ** (-dt / 12); for (let h = 1; h <= (bright ? 14 : 5); h++) { const a = bright ? 1 / h : 1 / (h * h); l += a * Math.sin(TAU * (fl * h * tt + ph[j][0])); r += a * Math.sin(TAU * (fr * h * tt + ph[j][1])); } });
    return [k * l / dets.length, k * r / dets.length]; }); }; }
V.warm_pad = padV(false); V.bright_pad = padV(true);
const formant = (f, F) => F.reduce((s, [c, bw, g]) => s + g / (1 + ((f - c) / bw) ** 2), 0);
V.choir = (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), N = 5, vs = Array.from({ length: N }, (_, j) => ({ det: 2 ** ((rnd() - 0.5) * 16 / 1200), vr: 4.6 + rnd() * 1.2, vp: rnd(), p: (j + 0.5) / N, ph: 0 }));
  const F = [[750, 90, 1], [1150, 110, 0.6], [2600, 180, 0.35], [3000, 250, 0.2]];
  const hs = []; for (let h = 1; h <= 30; h++) if (f0 * h < 6000) hs.push([h, formant(f0 * h, F) / h ** 0.5]);
  put(L, R, t, d + 1, (tt) => { const k = att(tt, 0.35) * rel(tt, d, 4) * 0.09 * v; let l = 0, r = 0;
    for (const q of vs) { const f = f0 * q.det * (1 + 0.008 * Math.sin(TAU * (q.vr * tt + q.vp))); q.ph += f / SR; let s = 0; for (const [h, a] of hs) s += a * Math.sin(TAU * h * q.ph); l += s * (1 - q.p); r += s * q.p; }
    return [l * k, r * k]; }); };
V.choir.verb = { wet: 0.3, size: 1.2 };
V.strings = (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m);
  for (const side of [0, 1]) { let ph = rnd(); const vr = 5.5 + side * 0.4, s0 = Math.floor(t * SR), n = Math.floor((d + 0.6) * SR), out = side ? R : L;
    for (let i = 0; i < n && s0 + i < L.length; i++) { const tt = i / SR, k = att(tt, 0.25) * rel(tt, d, 5) * 0.1 * v, f = f0 * (1 + 0.006 * Math.sin(TAU * vr * tt)) * (side ? 1.003 : 0.997); ph += f / SR; let s = 0; for (let h = 1; h <= 12; h++) s += Math.sin(TAU * h * ph) / h * (h > 3 ? 1.2 : 1); out[s0 + i] += k * s; } } };
V.strings.verb = { wet: 0.25, size: 1.1 };
V.synth_strings = (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), dets = [-12, -7, -3, 3, 7, 12].map((c) => 2 ** (c / 1200)), ph = dets.map(() => rnd());
  const hs = []; for (let h = 1; h <= 14; h++) if (f0 * h < 8000) hs.push([h, 1 / h / (1 + (f0 * h / 2500) ** 2)]);
  put(L, R, t, d + 0.8, (tt) => { const k = att(tt, 0.5) * rel(tt, d, 4) * 0.1 * v; let l = 0, r = 0;
    dets.forEach((dt, j) => { let s = 0; for (const [h, a] of hs) s += a * Math.sin(TAU * (f0 * dt * h * tt + ph[j])); if (j % 2) r += s; else l += s; }); return [l * k, r * k]; }); };
V.brass = (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), pl = [0.997, 1.001, 1.003, 0.999].map((x, j) => ({ det: x, p: 0.35 + 0.1 * j, ph: rnd() }));
  put(L, R, t, d + 0.25, (tt) => { const k = att(tt, 0.05) * rel(tt, d, 18) * 0.08 * v, fc = f0 * (tt < 0.08 ? 2 + 6 * tt / 0.08 : 6 + 2 * Math.exp(-6 * (tt - 0.08))), vb = 1 + (tt > 0.4 ? 0.004 * Math.sin(TAU * 5 * tt) : 0); let l = 0, r = 0;
    for (const q of pl) { let s = 0; for (let h = 1; h <= 20; h++) { const f = f0 * h; if (f > 8000) break; s += 1 / h / (1 + (f / fc) ** 4) * Math.sin(TAU * (f * q.det * vb * tt + q.ph * h)); } l += s * (1 - q.p); r += s * q.p; }
    return [l * k, r * k]; }); };
V.brass.verb = { wet: 0.2, size: 1 };
V.synth_brass = (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), ph = [rnd(), rnd()];
  put(L, R, t, d + 0.3, (tt) => { const k = att(tt, 0.015) * rel(tt, d, 10) * 0.12 * v, fc = f0 * (3 + 10 * Math.exp(-6 * tt)); let l = 0, r = 0;
    for (let h = 1; h <= 24; h++) { const f = f0 * h; if (f > 9000) break; const a = 1 / h / (1 + (f / fc) ** 2); l += a * Math.sin(TAU * (f * 0.994 * tt + ph[0] * h)); r += a * Math.sin(TAU * (f * 1.006 * tt + ph[1] * h)); }
    return [l * k, r * k]; }); };
V.bells = (L, R, { t, m, d, v }) => { const f0 = midiHz(m + 12), P = [[1, 1, 2], [2.76, 0.5, 4], [5.4, 0.25, 6], [8.9, 0.12, 9]], p = panOf(m, 0.35);
  put(L, R, t, Math.min(3, d + 2), (tt) => { let s = 0; for (const [r, a, dc] of P) if (f0 * r < 9500) s += a * Math.exp(-dc * tt) * Math.sin(TAU * f0 * r * tt); s *= 0.3 * v * att(tt, 0.001); return [s * (1 - p) * 1.4, s * p * 1.4]; }); };
V.harpsichord = (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), parts = [];
  for (const [mul, g] of [[1, 1], [2, 0.6]]) for (let h = 1; h <= 30; h++) { const f = f0 * mul * h; if (f > 9500) break; parts.push([f, g / h ** 0.6 * (0.2 + Math.abs(Math.sin(Math.PI * h * 0.12))), 1 + 0.15 * h, rnd()]); }
  put(L, R, t, d + 0.3, (tt) => { let s = 0; for (const [f, a, dc, ph] of parts) s += a * Math.exp(-dc * tt) * Math.sin(TAU * (f * tt + ph)); if (tt < 0.003) s += 0.3 * (rnd() * 2 - 1); s *= 0.12 * v * att(tt, 0.001) * rel(tt, d, 25); return [s * 0.6, s * 0.4]; }); };
V.pluck = (L, R, { t, m, d, v }, rnd) => { const f0 = midiHz(m), ph = rnd();
  put(L, R, t, d + 0.6, (tt) => { const fc = f0 * (1.5 + 14 * Math.exp(-15 * tt)), k = Math.exp(-4 * tt) * att(tt, 0.002) * rel(tt, d + 0.3, 10) * 0.25 * v; let s = 0;
    for (let h = 1; h <= 25; h++) { const f = f0 * h; if (f > 9000) break; s += 1 / h / (1 + (f / fc) ** 2) * Math.sin(TAU * (f * tt + ph * h)); } return [s * k, s * k]; }); };
V.pluck.post = (L, R, bpm) => { const dl = Math.round(60 / bpm * 0.75 * SR); for (let n = L.length - 1; n >= dl; n--) { R[n] += 0.5 * L[n - dl]; } for (let n = L.length - 1; n >= 2 * dl; n--) { L[n] += 0.3 * L[n - 2 * dl]; } };
V.synth_lead = (L, R, { t, m, d, v }, rnd, prev) => { const f1 = midiHz(m), f0 = prev ? midiHz(prev.m) : f1; let ph = rnd();
  const s0 = Math.floor(t * SR), n = Math.floor((d + 0.05) * SR);
  for (let i = 0; i < n && s0 + i < L.length; i++) { const tt = i / SR, glide = Math.min(1, tt / 0.05), f = (f0 + (f1 - f0) * glide) * (1 + (tt > 0.25 ? 0.005 * Math.sin(TAU * 5.5 * tt) : 0)); ph += f / SR;
    let s = 0; for (let h = 1; h <= 25; h++) { if (f * h > 9000) break; s += (1 / h + (h % 2 ? 0.6 / h : 0)) * Math.sin(TAU * h * ph); } s *= 0.13 * v * att(tt, 0.005) * rel(tt, d, 60); L[s0 + i] += s; R[s0 + i] += s; } };
V.synth_lead.mono = true;

const STYLE = { concert_grand: ['arp', 'comp'], bright_grand: ['comp', 'arp'], upright: ['comp', 'arp'], house_piano: ['stabs', 'comp'], electric_grand: ['arp', 'comp'],
  rhodes: ['arp', 'comp'], wurlitzer: ['comp', 'arp'], fm_ep: ['arp', 'comp'], clavinet: ['funk', 'comp'],
  drawbar_organ: ['chords', 'comp'], gospel_organ: ['chords', 'comp'], combo_organ: ['comp', 'chords'], pipe_organ: ['chords'],
  warm_pad: ['chords'], bright_pad: ['chords'], choir: ['chords'], strings: ['chords'], synth_strings: ['chords'], brass: ['stabs', 'chords'], synth_brass: ['stabs', 'chords'],
  bells: ['arp', 'mel'], harpsichord: ['arp', 'comp'], pluck: ['arp', 'stabs'], synth_lead: ['mel'] };
// Render one performance of a tone type.
function render(id, { style, dur = 12, bpm = 120, tr = 0, prog = 0, seed = 1, verb = null, gain = 1 } = {}) {
  const rnd = rng(seed * 7919 + id.length), voice = V[id]; style = style || STYLE[id][0];
  const L = new Float32Array(SR * dur), R = new Float32Array(SR * dur);
  const ev = events(style, { dur, bpm, tr, prog, rnd }); let prev = null;
  for (const e of ev) { voice(L, R, e, rnd, prev); prev = e; }
  if (voice.post) voice.post(L, R, bpm);
  const vb = verb === false ? null : verb || voice.verb; if (vb) reverb(L, R, vb.wet, vb.size);
  let pk = 0; for (let i = 0; i < L.length; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i])); const g = gain * 0.7 / (pk || 1);
  for (let i = 0; i < L.length; i++) { L[i] *= g; R[i] *= g; }
  return { L, R };
}
module.exports = { SR, V, STYLE, render, events, reverb, rng, midiHz };
