// Build the reference fingerprints (PROTOS) from /tmp/feats.json and write them into analyzer.js.
const fs = require('fs'), path = require('path'), AP = path.join(__dirname, '../analyzer.js');
const A = require('../analyzer.js'), all = require('/tmp/feats.json');
const protos = {};
for (const x of all.filter((x) => x.set === 'train')) (protos[x.id] = protos[x.id] || []).push(A.toneVector(x.f).map((v) => Math.round(v * 100) / 100));
// sigma: median distance from a held-out performance to the nearest reference of its own tone maps to a score of 0.8
const own = all.filter((x) => x.set === 'test').map((x) => { const v = A.toneVector(x.f); return Math.min(...protos[x.id].map((p) => A.toneDist(v, p))); }).sort((a, b) => a - b);
const sigma = +(own[own.length >> 1] / Math.sqrt(2 * Math.log(1 / 0.8))).toFixed(3);
const order = A.TONES.map((t) => t.id);
const body = '/*PROTOS*/const PROTOS = {\n' + order.map((id) => `    ${id}: [${protos[id].map((p) => '[' + p.join(',') + ']').join(', ')}],`).join('\n') + `\n  }, SIGMA = ${sigma};/*END PROTOS*/`;
let src = fs.readFileSync(AP, 'utf8'); const a = src.indexOf('/*PROTOS*/'), b = src.indexOf('/*END PROTOS*/') + '/*END PROTOS*/'.length;
src = src.slice(0, a) + body + src.slice(b); fs.writeFileSync(AP, src);
console.log('wrote', Object.keys(protos).length, 'tones, sigma', sigma, 'bytes', body.length);
