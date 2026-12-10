// Names a song from a short clip with AudD (https://audd.io), only when someone presses "Name this song".
// The AudD key lives in a Vercel environment variable (AUDD_TOKEN), so it is never sent to the browser.
// GET answers whether naming is set up; POST takes a WAV clip (at most 2 MB) and answers with the title and artist.
const ORIGINS = /^(https:\/\/(brytlab\.vercel\.app|bright-web-cpu\.github\.io)|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const MAX_BYTES = 2 * 1024 * 1024;
const PER_MIN = 6, PER_DAY = 60; // per visitor, per server instance: keeps one person from using up the AudD allowance
const seen = new Map();

function limited(ip) {
  const now = Date.now(), day = 864e5, a = (seen.get(ip) || []).filter((t) => now - t < day);
  if (a.filter((t) => now - t < 6e4).length >= PER_MIN || a.length >= PER_DAY) { seen.set(ip, a); return true; }
  a.push(now); seen.set(ip, a);
  if (seen.size > 5000) seen.clear();
  return false;
}
const clean = (v) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);

export default {
  async fetch(request) {
    const origin = request.headers.get('origin') || '';
    const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' };
    if (ORIGINS.test(origin)) Object.assign(headers, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' });
    const send = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
    const token = process.env.AUDD_TOKEN;

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method === 'GET') return send({ ready: !!token });
    if (request.method !== 'POST') return send({ error: 'method' }, 405);
    if (origin && !ORIGINS.test(origin)) return send({ error: 'origin' }, 403);
    if (!token) return send({ error: 'not_set_up' }, 503);
    const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
    if (limited(ip)) return send({ error: 'busy' }, 429);

    const len = Number(request.headers.get('content-length') || 0);
    if (len > MAX_BYTES) return send({ error: 'too_big' }, 413);
    const clip = await request.arrayBuffer();
    if (clip.byteLength < 1000 || clip.byteLength > MAX_BYTES) return send({ error: 'bad_clip' }, 400);

    const form = new FormData();
    form.append('api_token', token);
    form.append('file', new Blob([clip], { type: 'audio/wav' }), 'clip.wav');
    let data;
    try {
      const r = await fetch('https://api.audd.io/', { method: 'POST', body: form, signal: AbortSignal.timeout(20000) });
      data = await r.json();
    } catch (e) { return send({ error: 'unreachable' }, 502); }

    if (!data || data.status !== 'success') {
      // 900s are key and allowance problems (bad key, free lookups used up); anything else is a problem with the clip or AudD.
      const err = (data && data.error) || {}, code = Number(err.error_code) || 0;
      const key = code >= 900 || /limit|token|subscri|balance|quota/i.test(String(err.error_message || ''));
      return send({ error: key ? 'key' : 'audd', code }, 502);
    }
    const s = Array.isArray(data.result) ? data.result[0] : data.result;
    if (!s || !s.title) return send({ found: false });
    const link = /^https:\/\//.test(s.song_link || '') ? clean(s.song_link) : '';
    return send({ found: true, title: clean(s.title), artist: clean(s.artist), album: clean(s.album), released: clean(s.release_date), link });
  },
};
