// Quick check on test.js-style voices (different synth settings from the library), using cached features.
const fs = require('fs'), A = require('../analyzer.js');
const F = '/tmp/oldfeats.json';
let feats;
if (fs.existsSync(F)) feats = JSON.parse(fs.readFileSync(F));
else {
  // build from test.js voices by requiring a trimmed copy
  const src = fs.readFileSync(__dirname + '/../test.js', 'utf8').split('for (const [name, { L, R }] of Object.entries(cases))')[0].replace("require('./analyzer.js')", "require('../analyzer.js')");
  const m = {}; new Function('require', 'module', src + '\nmodule.cases = cases;')(require, m);
  feats = {}; for (const k of ['piano', 'rhodes', 'organ (sustained chords)', 'organ (arp)', 'warm pad', 'bright pad', 'strings', 'piano + warm pad', 'piano + strings', 'piano + drums', 'rhodes + pad']) feats[k] = A.analyze(m.cases[k].L, m.cases[k].R, () => {}, { noLayers: true }).features;
  fs.writeFileSync(F, JSON.stringify(feats));
}
for (const [k, f] of Object.entries(feats)) { const g = A.classify(f); console.log(k.padEnd(26), '->', g.primary.name, (g.primary.score * 100 | 0) + '%', g.layer ? '+ ' + g.layer.name : '', '| 2nd', g.ranked[1].name, (g.ranked[1].score * 100 | 0)); }
