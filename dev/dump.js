const { features, conditions, S } = require('./lib.js');
const set = process.argv[2] || 'train', only = process.argv[3];
const K = ['attackDb', 'riseMs', 'decayDbS', 'hiDecayDbS', 'sustain', 'transCentroid', 'lateCentroid', 'hiShare', 'widthTrans', 'widthLate', 'tremDb', 'tremRate', 'panDb', 'panRate', 'vibCents', 'vibRate', 'harmonicShare'];
const out = {};
for (const id of Object.keys(S.STYLE)) { if (only && !id.includes(only)) continue; out[id] = conditions(id, set).map((c) => { const f = features(id, c); return Object.fromEntries([...K.map((k) => [k, +f[k].toFixed(3)]), ['shape', f.shape.map((v) => +v.toFixed(1))]]); });
  for (const f of out[id]) console.log(id.padEnd(15), K.map((k) => k.slice(0, 5) + '=' + (Math.abs(f[k]) >= 100 ? Math.round(f[k]) : f[k].toFixed(2))).join(' '), 'sh=' + f.shape.map((v) => Math.round(v)).join(','));
}
require('fs').writeFileSync('/tmp/feat_' + set + '.json', JSON.stringify(out));
