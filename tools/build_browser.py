"""Build the lighter web version of Earth from ..\\web into ..\\browser.
usage: python -I build_browser.py
Same page and code as the desktop app; day maps at 4K (first picture, racing through dates) and 8K (settled),
no 16K maps.
"""
import os, shutil
from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
web = os.path.join(here, '..', 'web')
out = os.path.join(here, '..', 'browser')
if os.path.isdir(out):
    shutil.rmtree(out)
os.makedirs(os.path.join(out, 'tex'))

for name in ['index.html', 'earth.js', 'sun.js', 'sky.js', 'info.js', 'moon.js', 'events.js', 'search.js', 'lookup.js', 'sats.js']:
    shutil.copy2(os.path.join(web, name), out)
# three.js comes from the jsDelivr CDN in the web version (the page host allows it); the desktop app ships its own copy
CDN = 'https://cdn.jsdelivr.net/npm/three@0.187.0'
p = os.path.join(out, 'index.html')
html = open(p, encoding='utf-8').read()
ASTRO = 'https://cdn.jsdelivr.net/npm/astronomy-engine@2.1.19/esm/astronomy.js'
SATJS = 'https://cdn.jsdelivr.net/npm/satellite.js@7.2.0/+esm'
local = '{ "imports": { "three": "./lib/three.module.js", "three/addons/controls/OrbitControls.js": "./lib/OrbitControls.js", "astronomy-engine": "./lib/astronomy.js", "satellite.js": "./lib/satellite.js" } }'
assert local in html
html = html.replace(local, '{ "imports": { "three": "%s/build/three.module.js", "three/addons/controls/OrbitControls.js": "%s/examples/jsm/controls/OrbitControls.js", "astronomy-engine": "%s", "satellite.js": "%s" } }' % (CDN, CDN, ASTRO, SATJS))
open(p, 'w', encoding='utf-8').write(html)
shutil.copytree(os.path.join(web, 'data'), os.path.join(out, 'data'))
for name in ['night.jpg', 'water.png', 'clouds.jpg', 'clouds.json', 'moon.jpg', 'sats.tle', 'sats.json']:
    if os.path.exists(os.path.join(web, 'tex', name)) or not name.startswith('sats'):
        shutil.copy2(os.path.join(web, 'tex', name), os.path.join(out, 'tex'))

for m in range(1, 13):
    src = Image.open(os.path.join(web, 'tex', f'day_{m:02d}.jpg')).convert('RGB')
    src.save(os.path.join(out, 'tex', f'day_{m:02d}.jpg'), quality=86, subsampling=0)
    src.resize((4096, 2048), Image.LANCZOS).save(os.path.join(out, 'tex', f'day4_{m:02d}.jpg'), quality=88, subsampling=0)

total = 0
for root, _, files in os.walk(out):
    for f in files:
        total += os.path.getsize(os.path.join(root, f))
biggest = max((os.path.getsize(os.path.join(r, f)), f) for r, _, fs in os.walk(out) for f in fs)
print(f'browser build: {sum(len(fs) for _, _, fs in os.walk(out))} files, {total / 1048576:.1f} MB, largest {biggest[1]} {biggest[0] / 1048576:.1f} MB')
