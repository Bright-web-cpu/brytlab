# Inline analyzer.js into template.html to produce the single-file app (index.html).
a = open('analyzer.js').read()
assert '</script' not in a
c = open('ai/chords/chordnet.js').read()
assert '</script' not in c
open('index.html', 'w').write(open('template.html').read().replace('/*ANALYZER*/', a).replace('/*CHORDNET*/', c))
print('index.html built')
