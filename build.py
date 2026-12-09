# Inline analyzer.js into template.html to produce the single-file app (index.html).
a = open('analyzer.js').read()
assert '</script' not in a
open('index.html', 'w').write(open('template.html').read().replace('/*ANALYZER*/', a))
print('index.html built')
