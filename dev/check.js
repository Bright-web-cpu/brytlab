// Classify the held-out performances with the built-in library.
delete require.cache[require.resolve('../analyzer.js')];
const A = require('../analyzer.js'), all = require('/tmp/feats.json');
let ok = 0, fam = 0, n = 0, top3 = 0; const miss = [];
for (const x of all.filter((x) => x.set === 'test')) { const g = A.classify(x.f); n++; const t = A.TONES.find((t) => t.id === x.id);
  if (g.primary.id === x.id) ok++; else miss.push(`${x.id} -> ${g.primary.id} (${(g.primary.score * 100) | 0}%, true ${(g.ranked.find((r) => r.id === x.id).score * 100) | 0}%)`);
  if (g.primary.fam === t.fam) fam++; if (g.ranked.slice(0, 3).some((r) => r.id === x.id)) top3++; }
console.log(`held-out: exact ${ok}/${n}, family ${fam}/${n}, in top 3 ${top3}/${n}`); console.log(miss.join('\n'));
