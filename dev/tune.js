// Evaluate nearest-exemplar matching from /tmp/feats.json, and search per-dimension weights.
const A = require('../analyzer.js'), all = require('/tmp/feats.json');
const FAM = { concert_grand: 'piano', bright_grand: 'piano', upright: 'piano', house_piano: 'piano', electric_grand: 'piano', rhodes: 'ep', wurlitzer: 'ep', fm_ep: 'ep', clavinet: 'clav', drawbar_organ: 'organ', gospel_organ: 'organ', combo_organ: 'organ', pipe_organ: 'organ', warm_pad: 'pad', bright_pad: 'pad', choir: 'ens', strings: 'ens', synth_strings: 'pad', brass: 'brass', synth_brass: 'brass', bells: 'bells', harpsichord: 'clav', pluck: 'synth', synth_lead: 'synth' };
const train = all.filter((x) => x.set === 'train').map((x) => ({ id: x.id, v: A.toneVector(x.f) })), test = all.filter((x) => x.set === 'test').map((x) => ({ id: x.id, v: A.toneVector(x.f) }));
const D = train[0].v.length;
const dist = (a, b, w) => { let d = 0; for (let i = 0; i < D; i++) d += w[i] * (a[i] - b[i]) ** 2; return d; };
function score(w, pool, qs, loo) { let ok = 0, fam = 0; for (let i = 0; i < qs.length; i++) { let best = Infinity, id = null; for (let j = 0; j < pool.length; j++) { if (loo && i === j) continue; const d = dist(qs[i].v, pool[j].v, w); if (d < best) { best = d; id = pool[j].id; } } if (id === qs[i].id) ok++; if (FAM[id] === FAM[qs[i].id]) fam++; } return { ok, fam }; }
let w = new Array(D).fill(1);
const base = () => { const a = score(w, train, train, true), b = score(w, train, test); return `LOO ${a.ok}/${train.length} (fam ${a.fam}) TEST ${b.ok}/${test.length} (fam ${b.fam})`; };
console.log('start', base());
if (process.argv[2] === 'tune') {
  const vals = [0, 0.25, 0.5, 1, 2, 4];
  for (let pass = 0; pass < 3; pass++) for (let i = 0; i < D; i++) { let bestV = w[i], bestS = -1; for (const v of vals) { w[i] = v; const s = score(w, train, train, true); const sc = s.ok + 0.5 * s.fam; if (sc > bestS) { bestS = sc; bestV = v; } } w[i] = bestV; }
  console.log('tuned', JSON.stringify(w), base());
}
if (process.argv[3]) { w = JSON.parse(process.argv[3]); console.log('given', base()); }
// confusion on test with current w
const conf = {}; for (const q of test) { let best = Infinity, id; for (const p of train) { const d = dist(q.v, p.v, w); if (d < best) { best = d; id = p.id; } } if (id !== q.id) (conf[q.id] = conf[q.id] || []).push(id); }
console.log(conf);
