const A = require('./analyzer.js');
const SR = A.SR, DUR = 12;
let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);
// chord progression: 4 chords, 2 notes per beat-ish
const chords = [[60, 64, 67, 72], [57, 60, 64, 69], [53, 57, 60, 65], [55, 59, 62, 67]];
function render(voice, { stereo = 0, events = 'arp' } = {}) {
  const L = new Float32Array(SR * DUR), R = new Float32Array(SR * DUR);
  const notes = [];
  if (events === 'arp') for (let b = 0; b < DUR * 2; b++) { const c = chords[Math.floor(b / 6) % 4]; notes.push({ t: b * 0.5, m: c[b % 4], d: 0.5 }); notes.push({ t: b * 0.5, m: c[0] - 12, d: 0.5 }); }
  else for (let i = 0; i < DUR / 3; i++) chords[i % 4].forEach((m) => notes.push({ t: i * 3, m, d: 3 }));
  for (const n of notes) voice(L, R, n, stereo);
  return { L, R };
}
const piano = (L, R, { t, m, d }, st) => { const f0 = midiHz(m), s0 = Math.floor(t * SR), len = Math.floor(Math.min(2.5, d + 1.5) * SR);
  const pan = 0.5 + 0.3 * ((m - 60) / 24);
  for (let h = 1; h <= 12; h++) { const f = f0 * h * Math.sqrt(1 + 0.0004 * h * h); if (f > 8000) break; const a = 0.6 / h ** 1.1, dec = 1.2 + h * 1.1, rel = t + d;
    for (let i = 0; i < len && s0 + i < L.length; i++) { const tt = i / SR; let env = a * Math.exp(-dec * tt) * Math.min(1, tt / 0.003); if (tt > d) env *= Math.exp(-8 * (tt - d)); const v = env * Math.sin(2 * Math.PI * f * tt); L[s0 + i] += v * (1 - pan); R[s0 + i] += v * pan; } } };
const rhodes = (L, R, { t, m, d }) => { const f0 = midiHz(m), s0 = Math.floor(t * SR), len = Math.floor((d + 1) * SR);
  for (let i = 0; i < len && s0 + i < L.length; i++) { const tt = i / SR; let env = Math.exp(-2.5 * tt) * Math.min(1, tt / 0.004); if (tt > d) env *= Math.exp(-6 * (tt - d));
    const v = env * (0.5 * Math.sin(2 * Math.PI * f0 * tt + 1.2 * Math.exp(-8 * tt) * Math.sin(2 * Math.PI * f0 * tt)) + 0.15 * Math.exp(-15 * tt) * Math.sin(2 * Math.PI * f0 * 7.1 * tt));
    const trem = Math.sin(2 * Math.PI * 5 * (t + tt)); L[s0 + i] += v * (0.5 + 0.45 * trem); R[s0 + i] += v * (0.5 - 0.45 * trem); } };
const pad = (bright) => (L, R, { t, m, d }) => { const f0 = midiHz(m), s0 = Math.floor(t * SR), len = Math.floor((d + 1.2) * SR); const dets = [-0.15, -0.09, -0.04, 0.0, 0.05, 0.1, 0.16];
  const ph = dets.map(() => [rnd(), rnd()]);
  for (let i = 0; i < len && s0 + i < L.length; i++) { const tt = i / SR; let env = Math.min(1, tt / 0.8); if (tt > d) env *= Math.exp(-3 * (tt - d)); env *= 0.18;
    let l = 0, r = 0; for (let j = 0; j < dets.length; j++) { const fl = f0 * 2 ** (dets[j] / 12), fr = f0 * 2 ** (-dets[j] / 12);
      for (let h = 1; h <= (bright ? 14 : 5); h++) { const a = (bright ? 1 / h : 1 / (h * h)); l += a * Math.sin(2 * Math.PI * (fl * h * tt + ph[j][0])); r += a * Math.sin(2 * Math.PI * (fr * h * tt + ph[j][1])); } }
    L[s0 + i] += env * l / dets.length; R[s0 + i] += env * r / dets.length; } };
const organ = (L, R, { t, m, d }) => { const f0 = midiHz(m), s0 = Math.floor(t * SR), len = Math.floor((d + 0.05) * SR); const bars = [[0.5, 0.8], [1, 0.8], [2, 0.6], [3, 0.4], [4, 0.3], [6, 0.2]];
  for (let i = 0; i < len && s0 + i < L.length; i++) { const tt = i / SR; let env = Math.min(1, tt / 0.004) * 0.2 * (tt > d ? Math.exp(-60 * (tt - d)) : 1);
    let v = 0; for (const [h, a] of bars) v += a * Math.sin(2 * Math.PI * f0 * h * tt); const les = Math.sin(2 * Math.PI * 6.7 * (t + tt));
    L[s0 + i] += env * v * (0.7 + 0.3 * les); R[s0 + i] += env * v * (0.7 - 0.3 * les); } };
const strings = (L, R, { t, m, d }) => { const f0 = midiHz(m), s0 = Math.floor(t * SR), len = Math.floor((d + 0.6) * SR);
  for (const side of [0, 1]) { let ph = rnd(); const vr = 5.5 + side * 0.4; for (let i = 0; i < len && s0 + i < L.length; i++) { const tt = i / SR; let env = Math.min(1, tt / 0.25) * 0.1; if (tt > d) env *= Math.exp(-5 * (tt - d));
    const f = f0 * (1 + 0.006 * Math.sin(2 * Math.PI * vr * tt)) * (side ? 1.003 : 0.997); ph += f / SR; let v = 0; for (let h = 1; h <= 12; h++) v += Math.sin(2 * Math.PI * h * ph) / h * (h > 3 ? 1.2 : 1); (side ? R : L)[s0 + i] += env * v; } } };
function mix(...parts) { const L = new Float32Array(SR * DUR), R = new Float32Array(SR * DUR); for (const [p, g] of parts) for (let i = 0; i < L.length; i++) { L[i] += p.L[i] * g; R[i] += p.R[i] * g; } return { L, R }; }
function drums() { const L = new Float32Array(SR * DUR); for (let b = 0; b < DUR * 4; b++) { const s0 = Math.floor(b * 0.25 * SR), hit = b % 4 === 2 ? 0.5 : 0.15; for (let i = 0; i < 4000 && s0 + i < L.length; i++) L[s0 + i] += hit * (rnd() * 2 - 1) * Math.exp(-i / (b % 4 === 2 ? 1500 : 300)); if (b % 4 === 0) for (let i = 0; i < 6000; i++) L[s0 + i] += 0.8 * Math.sin(2 * Math.PI * 55 * i / SR * (1 + 2 * Math.exp(-i / 400))) * Math.exp(-i / 2000); } return { L, R: L.slice() }; }

function hats() { const L = new Float32Array(SR * DUR); let prev = 0; for (let b = 0; b < DUR * 8; b++) { const s0 = Math.floor(b * 0.125 * SR); for (let i = 0; i < 1200 && s0 + i < L.length; i++) { const n = rnd() * 2 - 1, hp = n - prev; prev = n; L[s0 + i] += 0.25 * hp * Math.exp(-i / 250); } } return { L, R: L.slice() }; }
function hatsSwing() { const L = new Float32Array(SR * DUR); let prev = 0; for (let b = 0; b < DUR * 8; b++) { const s0 = Math.floor((b * 0.125 + (b % 2 ? 0.04 : 0)) * SR); for (let i = 0; i < 1200 && s0 + i < L.length; i++) { const n = rnd() * 2 - 1, hp = n - prev; prev = n; L[s0 + i] += 0.25 * hp * Math.exp(-i / 250); } } return { L, R: L.slice() }; }
function bassLine(pluck) { const L = new Float32Array(SR * DUR); const roots = [36, 33, 29, 31]; for (let b = 0; b < DUR * 2; b++) { const f0 = midiHz(roots[Math.floor(b / 6) % 4]), s0 = Math.floor(b * 0.5 * SR); for (let i = 0; i < SR * 0.48 && s0 + i < L.length; i++) { const t = i / SR, env = pluck ? Math.exp(-4 * t) : Math.min(1, t / 0.01); L[s0 + i] += 0.5 * env * (Math.sin(2 * Math.PI * f0 * t) + 0.3 * Math.sin(4 * Math.PI * f0 * t) + 0.15 * Math.sin(6 * Math.PI * f0 * t)); } } return { L, R: L.slice() }; }
function voice() { const L = new Float32Array(SR * DUR); const mel = [67, 69, 72, 69, 67, 64, 65, 67]; let ph = 0; for (let i = 0; i < L.length; i++) { const t = i / SR, idx = Math.floor(t / 1.5) % 8, fr = (t % 1.5) / 1.5; const m = mel[idx] + (fr < 0.15 ? (mel[(idx + 7) % 8] - mel[idx]) * (1 - fr / 0.15) : 0); const f = midiHz(m) * (1 + 0.025 * Math.sin(2 * Math.PI * 5.5 * t) * Math.min(1, fr * 3)); ph += f / SR; let v = 0; for (let h = 1; h <= 15; h++) { const hf = h * f, fm = Math.exp(-(((hf - 700) / 250) ** 2)) + 0.6 * Math.exp(-(((hf - 1200) / 300) ** 2)) + 0.3 * Math.exp(-(((hf - 2600) / 400) ** 2)); v += fm * Math.sin(2 * Math.PI * h * ph); } const gate = fr < 0.92 ? 1 : 0.1; L[i] = 0.25 * v * gate; } return { L, R: L.slice() }; }
const cases = {
  'piano': render(piano), 'rhodes': render(rhodes), 'organ (sustained chords)': render(organ, { events: 'chords' }), 'organ (arp)': render(organ),
  'warm pad': render(pad(false), { events: 'chords' }), 'bright pad': render(pad(true), { events: 'chords' }), 'strings': render(strings, { events: 'chords' }),
};
cases['piano + warm pad'] = mix([cases.piano, 1], [cases['warm pad'], 0.9]);
cases['piano + strings'] = mix([cases.piano, 1], [cases.strings, 1]);
cases['piano + drums'] = mix([cases.piano, 1], [drums(), 0.6]);
cases['piano + warm pad + drums'] = mix([cases['piano + warm pad'], 1], [drums(), 0.6]);
cases['drums + hats'] = mix([drums(), 1], [hats(), 1]);
cases['SWUNG drums + hats'] = mix([drums(), 1], [hatsSwing(), 1]);
cases['pluck bass'] = bassLine(true);
cases['voice'] = voice();
cases['FULL: voice+piano+pad+bass+drums+hats'] = mix([cases['piano + warm pad'], 0.8], [voice(), 0.7], [bassLine(false), 0.8], [drums(), 0.6], [hats(), 0.5]);
cases['FULL: rhodes+bass+drums (no voice)'] = mix([cases.rhodes, 1], [bassLine(true), 0.8], [drums(), 0.6], [hats(), 0.5]);
cases['rhodes + pad'] = mix([cases.rhodes, 1], [cases['warm pad'], 0.8]);
for (const [name, { L, R }] of Object.entries(cases)) {
  const M = L.map((v, i) => (v + R[i]) / 2), S = L.map((v, i) => (v - R[i]) / 2);
  const t0 = Date.now(); const r = A.analyze(L, R); const g = r.guess, f = r.features;
  console.log(`${name.padEnd(26)} -> ${g.primary.name} ${(g.primary.score * 100) | 0}%` + (g.layer ? ` + ${g.layer.name} ${(g.layer.score * 100) | 0}%` : '') + `  [2nd ${g.ranked[1].name} ${(g.ranked[1].score*100)|0}] gap ${g.layerGap.toFixed(2)} conf ${(g.confidence*100)|0} ${Date.now() - t0}ms`);
  if(process.argv[3]) console.log(r.layers._dbg);
  if(name.includes('SWUNG')||name.includes('drums + hats')||name=='piano') console.log('HS',f.harmonicShare.toFixed(2));
  const mu=r.music; console.log('     MUSIC:', mu.bpm, (mu.tempoConf*100|0)+'%', mu.key, (mu.keyConf*100|0)+'% alt', mu.altKey, '|', mu.feel, 'swing', mu.swing.toFixed(2)); if(name.includes('drums')) mu.grid.forEach(g=>console.log('      ', g.name.padEnd(14), g.active?'on ':'off', g.cells.map(c=>c>0.5?'X':c>0.25?'x':'.').join('')));
  console.log('     LAYERS:', r.layers.map(l => `${l.name} [${l.detail}] ${(l.conf*100)|0}%`).join(' | '));
  if (process.argv[2]) console.log("    ", ["sustain","floorDb","onsetRate","attackDb","decayDbS","hiDecayDbS","transCentroid","lateCentroid","hiShare","widthTrans","widthLate","tremDb","tremRate","panDb","notes"].map(k=>k.slice(0,6)+"="+(Math.round(f[k]*100)/100)).join(" "), "gap", g.layerGap.toFixed(2));
}
