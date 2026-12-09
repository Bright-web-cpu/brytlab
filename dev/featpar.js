// Compute features for all conditions in parallel (4 processes). Usage: node featpar.js  -> /tmp/feats.json
const { fork } = require('child_process');
if (process.argv[2] === 'child') {
  const { features, conditions, S } = require('./lib.js');
  const ids = JSON.parse(process.argv[3]), out = [];
  for (const id of ids) for (const set of ['train', 'test']) conditions(id, set).forEach((c, i) => out.push({ id, set, i, f: features(id, c) }));
  process.send(out); process.exit(0);
} else {
  const { S } = require('./lib.js'), ids = Object.keys(S.STYLE), groups = [[], [], [], []];
  ids.forEach((id, i) => groups[i % 4].push(id));
  const all = []; let left = 4;
  for (const g of groups) { const c = fork(__filename, ['child', JSON.stringify(g)]); c.on('message', (m) => { all.push(...m); if (--left === 0) { require('fs').writeFileSync('/tmp/feats.json', JSON.stringify(all)); console.log('done', all.length); } }); }
}
