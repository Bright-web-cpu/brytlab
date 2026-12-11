#!/bin/sh
# Builds ai/ (BrytLab AI vocals). Needs: npm i onnxruntime-web@1.31.1 esbuild (in $ORTW, default /tmp/ortw)
# and the half-size model htdemucs16.onnx (see dev/stems/README.md) in $MODEL.
set -e
ORTW=${ORTW:-/tmp/ortw}; MODEL=${MODEL:-/tmp/dm/htdemucs16.onnx}
cd "$(dirname "$0")/../.."
mkdir -p ai
"$ORTW/node_modules/.bin/esbuild" dev/stems/worker.js --bundle --format=iife --minify --outfile=ai/stems-worker.js
D="$ORTW/node_modules/onnxruntime-web/dist"
cp "$D/ort.webgpu.min.js" "$D/ort-wasm-simd-threaded.asyncify.mjs" "$D/ort-wasm-simd-threaded.asyncify.wasm" \
   "$D/ort.wasm.min.js" "$D/ort-wasm-simd-threaded.mjs" "$D/ort-wasm-simd-threaded.wasm" ai/
if [ -f "$MODEL" ]; then
  rm -f ai/htdemucs16.onnx.*
  split -b 18100000 -d -a 1 "$MODEL" ai/htdemucs16.onnx.
  ls -l ai/htdemucs16.onnx.* | awk '{s+=$5} END {print "model parts total", s}'
fi
