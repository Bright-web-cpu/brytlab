# AI vocals (Demucs in the browser)

BrytLab's **Vocals only** and **choir parts** use HT-Demucs v4 (Meta) to take the singing out of the band,
on the user's device, with ONNX Runtime Web. Licences: see `../../ai/NOTICE.txt`.

How the files in `ai/` are made:

1. `npm i demucs@1.0.0 onnxruntime-web@1.31.1 esbuild` (in `/tmp/ortw`, or set `ORTW`). The demucs package
   ships `htdemucs.onnx` (about 170 MB, float32).
2. `python3 to_fp16.py htdemucs.onnx htdemucs16.onnx` stores the weights as float16 where that is exact and
   casts them back, so the download halves to about 90 MB with bit-identical output.
3. `MODEL=htdemucs16.onnx sh build.sh` bundles `worker.js` with `demucs/apply.js` and `demucs/dsp.js` into
   `ai/stems-worker.js`, copies the ONNX Runtime files and splits the model into five parts of 18.1 MB.

The worker caches the model parts in Cache Storage (`brytlab-ai-model-1`), so the model downloads once.
It uses WebGPU where the browser has it (checking the output and falling back to the processor if it is
broken), otherwise WebAssembly with up to 4 threads when the page is cross-origin isolated (`vercel.json`
sends COOP same-origin and COEP credentialless). Changes from the npm package code: an `only` source so just
the vocals are kept, a faster FFT, and a fix to `istft`, which cropped past the end of its buffer (NaN output).
If the ONNX Runtime files change, bump `AI_RT` in `sw.js`; if the model changes, rename its parts and bump
the cache name in `worker.js`.
