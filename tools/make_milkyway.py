"""Milky Way brightness map for the Look Up view.
usage: python -I make_milkyway.py <mw.json> <out.png>
Input: d3-celestial data/mw.json (BSD 3-clause, (c) 2015 Olaf Frohn): five nested brightness outlines.
Output: 2048 x 1024 greyscale, equirectangular in J2000 right ascension (0 at the left edge, increasing to the right)
and declination (+90 at the top).
"""
import sys, json
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

src, out = sys.argv[1], sys.argv[2]
W, H = 2048, 1024
S = 2                                   # draw at twice the size, then shrink: smooth edges

def ring_mask(ring):
    # unwrap longitudes so the ring is continuous
    pts = [list(ring[0])]
    for lon, lat in ring[1:]:
        prev = pts[-1][0]
        while lon - prev > 180: lon -= 360
        while lon - prev < -180: lon += 360
        pts.append([lon, lat])
    span = pts[-1][0] - pts[0][0]
    if abs(span) > 180:                  # goes all the way round the sky: close it over the north pole
        pts += [[pts[-1][0], 90], [pts[0][0], 90]]
    w, h = W * S, H * S
    img = Image.new('1', (w * 3, h), 0)
    xy = [((lon + 360) / 360 * w + 0, (90 - lat) / 180 * h) for lon, lat in pts]
    ImageDraw.Draw(img).polygon(xy, fill=1)
    a = np.asarray(img, dtype=bool)
    return a[:, :w] | a[:, w:2 * w] | a[:, 2 * w:]

levels = json.load(open(src, encoding='utf-8'))['features']
acc = np.zeros((H * S, W * S), np.float32)
for f in levels:
    m = np.zeros((H * S, W * S), bool)
    for poly in f['geometry']['coordinates']:
        for ring in poly:
            m ^= ring_mask(ring)         # even-odd: holes and bands come out right
    acc += m
acc /= len(levels)
# lon -> RA: d3-celestial longitudes are right ascension in degrees (negative = RA + 360), already handled by the wrap
img = Image.fromarray((acc * 255).astype(np.uint8)).resize((W, H), Image.LANCZOS).filter(ImageFilter.GaussianBlur(4.5))
img.save(out, optimize=True)
a = np.asarray(img)
print('milky way', out, a.shape, 'covered %.1f%%' % (100 * (a > 20).mean()), 'max', a.max())
