// BrytLab "Exact chords": a small server-side bridge to Music.AI (the engine behind Moises), so the API key stays secret.
// Settings (Vercel > Project > Settings > Environment Variables):
//   MUSICAI_API_KEY   the key from music.ai > Settings > Applications
//   MUSICAI_WORKFLOW  the slug of your chords workflow (made from the "Transcribe chords" template)
// Steps the page uses:
//   GET  /api/chords?step=check          -> { on: true|false }
//   GET  /api/chords?step=upload         -> { uploadUrl, downloadUrl } (the page PUTs the audio straight to Music.AI storage)
//   POST /api/chords?step=put            -> body: WAV up to 4 MB, for browsers that can't PUT directly; -> { downloadUrl }
//   POST /api/chords?step=job            -> body { inputUrl } -> { id }
//   GET  /api/chords?step=status&id=...  -> { status } or, when done, { status: 'SUCCEEDED', chords: [{ start, end, chord }], key }
const API = 'https://api.music.ai/v1';
const KEY = process.env.MUSICAI_API_KEY || '', FLOW = process.env.MUSICAI_WORKFLOW || '';
const OK_ORIGIN = /^https:\/\/(brytlab[\w-]*\.vercel\.app|bright-web-cpu\.github\.io)$|^http:\/\/localhost(:\d+)?$/;


async function mai(method, path, body) {
  const r = await fetch(API + path, { method, headers: { Authorization: KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error((j && (j.message || j.error)) || r.statusText); e.code = r.status; throw e; }
  return j;
}
const readBody = (req, max) => new Promise((ok, bad) => {
  const parts = []; let n = 0;
  req.on('data', (c) => { n += c.length; if (n > max) { bad(Object.assign(new Error('too big'), { code: 413 })); req.destroy(); } else parts.push(c); });
  req.on('end', () => ok(Buffer.concat(parts))); req.on('error', bad);
});
// Music.AI's chord files differ a little by workflow; take any list of { start, end, <chord name> } we can find.
function findChords(x, depth = 0) {
  if (!x || depth > 4) return null;
  if (Array.isArray(x)) {
    const name = (o) => o && (o.chord_majmin || o.chord_simple_pop || o.chord_basic_pop || o.chord || o.label || o.name || o.chord_complex_pop);
    if (x.length && x.every((o) => o && typeof o === 'object' && typeof name(o) === 'string' && (typeof o.start === 'number' || typeof o.start === 'string'))) return x.map((o) => ({ start: +o.start, end: +(o.end != null ? o.end : o.start), chord: String(name(o)) }));
    for (const v of x) { const c = findChords(v, depth + 1); if (c) return c; }
    return null;
  }
  if (typeof x === 'object') { for (const k of Object.keys(x)) { const c = findChords(x[k], depth + 1); if (c) return c; } }
  return null;
}
const KEYRX = /^\s*[A-G][#b]?\s*:?\s*(major|minor|maj|min|m)?\s*$/i;
const findKey = (x, depth = 0) => {
  if (!x || typeof x !== 'object' || depth > 4) return '';
  for (const k of Object.keys(x)) { const v = x[k]; if (/^(key|root_key|song_key|global_key)$/i.test(k) && typeof v === 'string' && KEYRX.test(v)) return v; const f = findKey(v, depth + 1); if (f) return f; }
  return '';
};

module.exports = async function handler(req, res) {
  const origin = req.headers.origin || '';
  res.setHeader('Cache-Control', 'no-store');
  if (origin && !OK_ORIGIN.test(origin)) { res.statusCode = 403; return res.end('{"error":"not allowed"}'); }
  if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
  if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Methods', 'GET, POST'); res.setHeader('Access-Control-Allow-Headers', 'Content-Type'); res.statusCode = 204; return res.end(); }
  res.setHeader('Content-Type', 'application/json');
  const send = (code, obj) => { res.statusCode = code; res.end(JSON.stringify(obj)); };
  const u = new URL(req.url, 'http://x'), step = u.searchParams.get('step');
  if (step === 'check') return send(200, { on: !!(KEY && FLOW) });
  if (!KEY || !FLOW) return send(503, { error: 'Exact chords are not switched on yet.' });
  try {
    if (step === 'upload' && req.method === 'GET') { const j = await mai('GET', '/upload'); return send(200, { uploadUrl: j.uploadUrl, downloadUrl: j.downloadUrl }); }
    if (step === 'put' && req.method === 'POST') {
      const b = await readBody(req, 4.4e6);
      if (b.length < 1000 || b.toString('latin1', 0, 4) !== 'RIFF') return send(400, { error: 'Send a WAV file.' });
      const j = await mai('GET', '/upload'), r = await fetch(j.uploadUrl, { method: 'PUT', body: b });
      if (!r.ok) return send(502, { error: 'Upload to Music.AI failed.' });
      return send(200, { downloadUrl: j.downloadUrl });
    }
    if (step === 'job' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req, 4000)).toString() || '{}'), url = String(b.inputUrl || '');
      // only files BrytLab itself just uploaded to Music.AI's storage, so the bridge can't be used for other links
      let h = ''; try { h = new URL(url).hostname; } catch (e) { /* bad url */ }
      if (!/^(storage\.googleapis\.com|[\w.-]+\.music\.ai|[\w.-]+\.moises\.ai)$/.test(h)) return send(400, { error: 'Unknown file.' });
      const j = await mai('POST', '/job', { name: 'BrytLab chords', workflow: FLOW, params: { inputUrl: url } });
      return send(200, { id: j.id });
    }
    if (step === 'status' && req.method === 'GET') {
      const id = u.searchParams.get('id') || '';
      if (!/^[\w-]{8,64}$/.test(id)) return send(400, { error: 'Bad id.' });
      const j = await mai('GET', `/job/${id}`);
      if (j.status === 'FAILED') { mai('DELETE', `/job/${id}`).catch(() => {}); return send(200, { status: 'FAILED', error: (j.error && (j.error.message || j.error.title)) || 'Music.AI could not read this part.' }); }
      if (j.status !== 'SUCCEEDED') return send(200, { status: j.status || 'QUEUED' });
      // results are links to files (or values); read each JSON one and look for the chord list and the key
      let chords = findChords(j.result), key = findKey(j.result);
      for (const v of Object.values(j.result || {})) {
        if (chords && key) break;
        if (typeof v !== 'string' || !/^https:\/\//.test(v)) continue;
        try { const r = await fetch(v); const d = JSON.parse(await r.text()); chords = chords || findChords(d); key = key || findKey(d) || (typeof d === 'string' && KEYRX.test(d) ? d : ''); } catch (e) { /* not JSON: skip */ }
      }
      mai('DELETE', `/job/${id}`).catch(() => {});
      if (!chords) return send(200, { status: 'FAILED', error: 'Music.AI finished but sent no chords. Check that the workflow is a chords workflow.' });
      return send(200, { status: 'SUCCEEDED', chords: chords.slice(0, 4000), key });
    }
    return send(404, { error: 'Unknown step.' });
  } catch (e) {
    return send(e.code === 413 ? 413 : 502, { error: e.code === 413 ? 'Too big.' : e.code === 401 ? 'The Music.AI key was refused.' : /credit|balance|payment/i.test(e.message) ? 'The Music.AI account is out of credit.' : `Music.AI: ${e.message}`.slice(0, 200) });
  }
};
module.exports.config = { api: { bodyParser: false } };
