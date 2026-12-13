import pickle, sys, numpy as np, json
from madmom.ml.nn import NeuralNetwork
from madmom.ml.crf import ConditionalRandomField
from madmom.models import CHORDS_CNN_FEAT, CHORDS_CFCRF
from madmom.audio.filters import LogarithmicFilterbank
from madmom.audio.stft import fft_frequencies
nn = NeuralNetwork.load(CHORDS_CNN_FEAT[0]); crf = ConditionalRandomField.load(CHORDS_CFCRF[0])
out = []; desc = []
L = nn.layers; i = 0
while i < len(L):
    l = L[i]; n = type(l).__name__
    if n == 'ConvolutionalLayer':
        bn = L[i + 1]; assert type(bn).__name__ == 'BatchNormLayer'
        W = l.weights[:, :, ::-1, ::-1].transpose(1, 0, 2, 3).astype(np.float64)  # out,in,kt,kf (flipped: correlation)
        s = bn.gamma * bn.inv_std
        Wf = W * s[:, None, None, None]; bf = (float(l.bias[0]) - bn.mean) * s + bn.beta
        desc.append(['conv', W.shape[1], W.shape[0], W.shape[2], W.shape[3]]); out += [Wf.ravel(), bf]
        i += 2
    elif n == 'MaxPoolLayer':
        desc.append(['pool', 2]); i += 1
    else: raise Exception(n)
fb = LogarithmicFilterbank(fft_frequencies(4096, 44100), num_bands=24, fmin=60, fmax=2600, norm_filters=True, unique_filters=True)
fb = np.asarray(fb); bands = []
for b in range(fb.shape[1]):
    nz = np.nonzero(fb[:, b])[0]; s, e = int(nz[0]), int(nz[-1]) + 1; bands.append([s, e - s]); out.append(fb[s:e, b])
out += [crf.pi, crf.tau, crf.c, crf.A.ravel(), crf.W.ravel()]
flat = np.concatenate([np.asarray(x, np.float64).ravel() for x in out])
meta = {'layers': desc, 'bands': bands, 'crf': [int(crf.W.shape[0]), int(crf.W.shape[1])], 'n': int(flat.size)}
np.asarray(flat, np.float16).tofile(sys.argv[1] + '.bin'); np.asarray(flat, np.float32).tofile(sys.argv[1] + '.f32')
json.dump(meta, open(sys.argv[1] + '.json', 'w'))
print(meta['layers'], len(bands), flat.size, np.abs(flat).max(), 'f16 err', np.abs(flat - flat.astype(np.float16)).max())
