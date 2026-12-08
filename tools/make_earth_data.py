"""Stars, places and timezone lookup for the Earth app.
usage: python -I make_earth_data.py <data dir> <out dir>
  stars.json   [[ra_deg, dec_deg, mag, bv], ...] one star per line, mag <= 6.5 (HYG v4.1, CC BY-SA 4.0)
  places.json  [[name, country, lat, lon, pop], ...] (Natural Earth populated places)
  tz.png + tz.json  0.1-degree timezone index map (timezone-boundary-builder with oceans, ODbL)
Inputs in <data dir>: hyg.csv, places.geojson, tz.zip (see setup.ps1 -RebuildData).
"""
import sys, os, csv, json, zipfile
import numpy as np
from PIL import Image, ImageDraw

data, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

# ---- stars ----
stars = []
with open(os.path.join(data, 'hyg.csv'), newline='', encoding='utf-8') as f:
    for r in csv.DictReader(f):
        try:
            mag = float(r['mag'])
        except ValueError:
            continue
        if r['id'] == '0' or r.get('proper') == 'Sol' or mag > 6.5:
            continue
        bv = float(r['ci']) if r['ci'] not in ('', None) else 0.6
        stars.append((float(r['ra']) * 15.0, float(r['dec']), mag, bv))
stars.sort(key=lambda s: s[2])
with open(os.path.join(out, 'stars.json'), 'w') as f:
    f.write('[
' + ',
'.join(json.dumps([round(s[0], 4), round(s[1], 4), round(s[2], 2), round(s[3], 2)], separators=(',', ':')) for s in stars) + '
]')
print('stars', len(stars), 'brightest', stars[0])

# ---- places ----
g = json.load(open(os.path.join(data, 'places.geojson'), encoding='utf-8'))
places = []
for ft in g['features']:
    p = ft['properties']
    lon, lat = ft['geometry']['coordinates'][:2]
    places.append([p.get('name') or p.get('nameascii'), p.get('adm0name') or '', round(lat, 3), round(lon, 3), int(p.get('pop_max') or 0)])
places.sort(key=lambda r: -r[4])
json.dump(places, open(os.path.join(out, 'places.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('places', len(places), places[:3])

# ---- timezones ----
W, H = 3600, 1800
z = zipfile.ZipFile(os.path.join(data, 'tz.zip'))
name = [n for n in z.namelist() if n.endswith('.json') or n.endswith('.geojson')][0]
tz = json.loads(z.read(name))
zones = sorted({ft['properties']['tzid'] for ft in tz['features']})
idx = {n: i + 1 for i, n in enumerate(zones)}          # 0 = unknown

def ring_px(ring):
    return [((lon + 180) / 360 * W, (90 - lat) / 180 * H) for lon, lat in ring]

def ring_area(ring):
    a = 0.0
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        a += x1 * y2 - x2 * y1
    return abs(a) / 2

polys = []   # (area, zone index, exterior ring, holes)
for ft in tz['features']:
    i = idx[ft['properties']['tzid']]
    geom = ft['geometry']
    parts = geom['coordinates'] if geom['type'] == 'MultiPolygon' else [geom['coordinates']]
    for poly in parts:
        ext = poly[0]
        polys.append((ring_area(ext), i, ext, poly[1:]))
# big shapes first, so enclaves drawn later sit on top of the zone around them; oceans first of all
polys.sort(key=lambda p: (not zones[p[1] - 1].startswith('Etc/'), -p[0]))
img = Image.new('I', (W, H), 0)
d = ImageDraw.Draw(img)
for area, i, ext, holes in polys:
    d.polygon(ring_px(ext), fill=i)
a = np.asarray(img, dtype=np.int32)
rgb = np.dstack([(a >> 8) & 255, a & 255, np.zeros_like(a)]).astype(np.uint8)
Image.fromarray(rgb, 'RGB').save(os.path.join(out, 'tz.png'), optimize=True)
json.dump(zones, open(os.path.join(out, 'tz.json'), 'w'), separators=(',', ':'))

def look(lat, lon):
    x = int((lon + 180) / 360 * W) % W; y = min(H - 1, int((90 - lat) / 180 * H))
    return zones[a[y, x] - 1] if a[y, x] else None
for nm, la, lo in [('London', 51.5, -0.13), ('Paris', 48.86, 2.35), ('New York', 40.71, -74.0), ('Chicago', 41.88, -87.63),
                   ('Tokyo', 35.68, 139.7), ('Sydney', -33.87, 151.2), ('Kathmandu', 27.7, 85.32), ('mid-Pacific', 0, -150), ('Montreal', 45.5, -73.57)]:
    print('tz', nm, look(la, lo))
print('zones', len(zones), 'unknown px', int((a == 0).sum()))
