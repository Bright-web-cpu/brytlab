// Nearest-exemplar check: leave-one-out on train, then held-out test conditions.
const { features, conditions, S, A } = require('./lib.js');
const ids = Object.keys(S.STYLE);
const train = [], test = [];
for (const id of ids) { for (const c of conditions(id, 'train')) train.push({ id, v: A.toneVector(features(id, c)) }); for (const c of conditions(id, 'test')) test.push({ id, v: A.toneVector(features(id, c)) }); }
const nn = (v, pool) => { const best = {}; for (const e of pool) { const d = A.toneDist(v, e.v); if (!(e.id in best) || d < best[e.id]) best[e.id] = d; } return Object.entries(best).sort((a, b) => a[1] - b[1]); };
let ok = 0; for (let i = 0; i < train.length; i++) { const r = nn(train[i].v, train.filter((_, j) => j !== i)); if (r[0][0] === train[i].id) ok++; else console.log('LOO miss', train[i].id, '->', r[0][0], r[0][1].toFixed(2), '| true at', r.findIndex((x) => x[0] === train[i].id) + 1); }
console.log('LOO', ok + '/' + train.length);
let ok2 = 0; const dists = []; for (const t of test) { const r = nn(t.v, train); dists.push(r[0][1]); if (r[0][0] === t.id) ok2++; else console.log('TEST miss', t.id, '->', r[0][0], r[0][1].toFixed(2), '| true', (r.find((x) => x[0] === t.id)[1]).toFixed(2), 'rank', r.findIndex((x) => x[0] === t.id) + 1); }
console.log('TEST', ok2 + '/' + test.length, 'median nn dist', dists.sort((a, b) => a - b)[dists.length >> 1].toFixed(2));
require('fs').writeFileSync('/tmp/vecs.json', JSON.stringify({ train, test }));
