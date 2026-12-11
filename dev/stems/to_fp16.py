"""Halves the Demucs model download: stores as float16 every float32 weight that float16 holds exactly (almost all
of them in htdemucs.onnx) and adds a Cast back to float32 in front of each, so the output is bit-identical
(ONNX Runtime folds the Casts when it loads).
Usage: python3 to_fp16.py htdemucs.onnx htdemucs16.onnx   (needs: pip install onnx numpy)
htdemucs.onnx comes from the npm package `demucs` (bakkot/demucs-js); see ../../ai/NOTICE.txt for its licence."""
import sys
import numpy as np
import onnx
from onnx import helper, numpy_helper, TensorProto

src, dst = sys.argv[1], sys.argv[2]
m = onnx.load(src)
g = m.graph
casts, keep = [], []
for t in g.initializer:
    a = numpy_helper.to_array(t) if t.data_type == TensorProto.FLOAT else None
    if a is not None and a.size >= 16 and np.array_equal(a.astype(np.float16).astype(np.float32), a):
        h = numpy_helper.from_array(a.astype(np.float16), t.name + '__fp16')
        keep.append(h)
        casts.append(helper.make_node('Cast', [h.name], [t.name], to=TensorProto.FLOAT, name=t.name + '__cast'))
    else:
        keep.append(t)
del g.initializer[:]
g.initializer.extend(keep)
nodes = casts + list(g.node)
del g.node[:]
g.node.extend(nodes)
onnx.save(m, dst)
print('saved', dst)
