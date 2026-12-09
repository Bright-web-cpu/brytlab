// Dev helpers: cached renders + feature extraction.
const fs = require('fs'), path = require('path');
const S = require('./synth.js'), A = require('../analyzer.js');
const DIR = '/tmp/tonecache';
function cached(id, opt) {
  const key = id + '_' + Object.entries(opt).map(([k, v]) => k + '-' + (typeof v === 'object' ? JSON.stringify(v).replace(/[^a-z0-9.]/gi, '') : v)).join('_');
  const f = path.join(DIR, key + '.f32');
  if (fs.existsSync(f)) { const b = fs.readFileSync(f), a = new Float32Array(b.buffer, b.byteOffset, b.length / 4), n = a.length / 2; return { L: a.slice(0, n), R: a.slice(n) }; }
  const r = S.render(id, opt), out = new Float32Array(r.L.length * 2); out.set(r.L); out.set(r.R, r.L.length); fs.writeFileSync(f, Buffer.from(out.buffer)); return r;
}
function features(id, opt) { const { L, R } = cached(id, opt); return A.analyze(L, R, () => {}, { noLayers: true }).features; }
// Training and test conditions for each tone type
function conditions(id, set) {
  const st = S.STYLE[id];
  if (set === 'train') return [
    { style: st[0], seed: 1 }, { style: st[st.length - 1], seed: 2, tr: 5 }, { style: st[0], seed: 3, tr: -5, verb: { wet: 0.3, size: 1.3 } }, { style: st[0], seed: 4, tr: 7, bpm: 95, prog: 1 },
    { style: st[st.length - 1], seed: 5, tr: -2, bpm: 110, prog: 2, verb: { wet: 0.15, size: 0.9 } }, { style: st[0], seed: 6, tr: 12, bpm: 128, prog: 2 }, { style: st[0], seed: 7, tr: -9, prog: 1 },
    { style: st[st.length - 1], seed: 8, tr: 3, bpm: 88, verb: { wet: 0.4, size: 1.6 } },
  ];
  return [{ style: st[0], seed: 11, prog: 2, bpm: 104, tr: 2 }, { style: st[st.length - 1], seed: 12, prog: 1, bpm: 132, tr: -3, verb: { wet: 0.2, size: 1 } }, { style: st[0], seed: 13, bpm: 116, tr: -7, verb: { wet: 0.35, size: 1.4 } }];
}
module.exports = { cached, features, conditions, S, A };
