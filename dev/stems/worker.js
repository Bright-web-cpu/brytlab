// BrytLab AI vocals: runs Meta's Demucs (HT-Demucs v4, 4 stems) with ONNX Runtime Web, on this device only.
// Built into ai/stems-worker.js by dev/stems/build.sh. Messages in: {type:'load'} then {type:'run', L, R} (44.1 kHz).
// Messages out: {type:'dl', got, total, cached}, {type:'compile'}, {type:'ready', ep, threads}, {type:'prog', i, n},
// {type:'retry'} (graphics card failed, now on the processor), {type:'done', L, R, ep}, {type:'error', msg}.
import { separateSource } from './demucs/apply.js';

const BASE = new URL('./', self.location.href).href;
const MODEL = { parts: ['htdemucs16.onnx.0', 'htdemucs16.onnx.1', 'htdemucs16.onnx.2', 'htdemucs16.onnx.3', 'htdemucs16.onnx.4'], size: 90391116 };
const CACHE = 'brytlab-ai-model-1';
let ort = null, session = null, ep = '';

async function hasWebGPU() {
  try { return !!(self.navigator.gpu && (await self.navigator.gpu.requestAdapter())); } catch (e) { return false; }
}

async function loadRuntime(gpu) {
  if (ort) return;
  importScripts(BASE + (gpu ? 'ort.webgpu.min.js' : 'ort.wasm.min.js'));
  ort = self.ort;
  ort.env.wasm.wasmPaths = BASE;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
}

// The model in 5 parts of about 18 MB, kept in the browser's cache so it downloads once and then works offline.
async function modelBytes() {
  let cache = null; try { cache = await caches.open(CACHE); } catch (e) { cache = null; }
  const out = new Uint8Array(MODEL.size); let got = 0;
  for (const name of MODEL.parts) {
    const url = BASE + name;
    let res = cache ? await cache.match(url) : null, cached = !!res;
    if (!res) {
      res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`download failed (${res.status})`);
      const reader = res.body.getReader(), chunks = []; let n = 0;
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        chunks.push(value); n += value.length; postMessage({ type: 'dl', got: got + n, total: MODEL.size, cached: false });
      }
      const blob = new Blob(chunks);
      if (cache) { try { await cache.put(url, new Response(blob)); } catch (e) { /* storage full: still works this time */ } }
      res = new Response(blob);
    }
    const b = new Uint8Array(await res.arrayBuffer());
    if (got + b.length > MODEL.size) throw new Error('model download is the wrong size');
    out.set(b, got); got += b.length;
    postMessage({ type: 'dl', got, total: MODEL.size, cached });
  }
  if (got !== MODEL.size) { if (cache) await caches.delete(CACHE); throw new Error('model download is incomplete'); }
  return out;
}

async function load(noGpu) {
  if (session) { postMessage({ type: 'ready', ep, threads: ort.env.wasm.numThreads }); return; }
  const gpu = !noGpu && (await hasWebGPU());
  await loadRuntime(gpu);
  const bytes = await modelBytes();
  postMessage({ type: 'compile' });
  const tries = gpu ? [['webgpu'], ['wasm']] : [['wasm']];
  let last = null;
  for (const eps of tries) {
    try { session = await ort.InferenceSession.create(bytes, { executionProviders: eps, graphOptimizationLevel: 'all' }); ep = eps[0]; break; } catch (e) { last = e; }
  }
  if (!session) throw last || new Error('could not start the model');
  postMessage({ type: 'ready', ep, threads: ort.env.wasm.numThreads });
}

class Model {
  constructor(s) { this.s = s; this.sources = ['drums', 'bass', 'other', 'vocals']; this.samplerate = 44100; this.segment = 7.8; this.audioChannels = 2; }
  validLength(len) { const t = Math.floor(this.segment * this.samplerate); if (t < len) throw new Error('segment too long'); return t; }
  async forward(mix, mag) {
    const s = this.s, r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', mix.data, mix.shape), [s.inputNames[1]]: new ort.Tensor('float32', mag.data, mag.shape) });
    const a = r[s.outputNames[0]], b = r[s.outputNames[1]];
    const out = { outX: { data: a.data, shape: a.dims }, outXt: { data: b.data, shape: b.dims } };
    return out;
  }
}

// True when the output has no NaN and is not silent while the input is not.
function sane(L, R, x) {
  let o = 0, n = 0;
  for (let i = 0; i < L.length; i += 7) { const v = L[i] + R[i]; if (v !== v) return false; o += v * v; n += x[i] * x[i]; }
  return o > 0 || n < 1e-6;
}

onmessage = async (e) => {
  const d = e.data;
  try {
    if (d.type === 'load') await load();
    else if (d.type === 'run') {
      if (!session) await load();
      const prog = (i, n) => postMessage({ type: 'prog', i, n });
      let [L, R] = await separateSource(new Model(session), [d.L, d.R], 'vocals', prog);
      if (ep === 'webgpu' && !sane(L, R, d.L)) {
        // A graphics card gave a broken result (NaN or silence): run it again on the processor.
        try { await session.release(); } catch (e) { /* ignore */ }
        session = null; postMessage({ type: 'retry' }); await load(true);
        [L, R] = await separateSource(new Model(session), [d.L, d.R], 'vocals', prog);
      }
      postMessage({ type: 'done', L, R, ep }, [L.buffer, R.buffer]);
    }
  } catch (err) {
    postMessage({ type: 'error', msg: String((err && err.message) || err) });
  }
};
