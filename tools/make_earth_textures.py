"""Build globe textures from NASA originals.
usage: python -I make_earth_textures.py <raw dir> <out tex dir> [width]
"""
import sys, os
import numpy as np
from PIL import Image, ImageFilter

Image.MAX_IMAGE_PIXELS = None
raw, out = sys.argv[1], sys.argv[2]
W = int(sys.argv[3]) if len(sys.argv) > 3 else 8192
H = W // 2
os.makedirs(out, exist_ok=True)


def load(name, w):
    im = Image.open(os.path.join(raw, name))
    im.draft('RGB', (w, w // 2))  # fast JPEG DCT downscale, never below the target
    return im.convert('RGB')


ONLY_WATER = len(sys.argv) > 4 and sys.argv[4] == 'water'

# Day: one per month
for m in (range(1, 13) if not ONLY_WATER else []):
    src = f'world.topo.bathy.2004{m:02d}.3x21600x10800.jpg'
    im = load(src, W).resize((W, H), Image.LANCZOS)
    im.save(os.path.join(out, f'day_{m:02d}.jpg'), quality=92, subsampling=0)
    print('day', m, im.size, flush=True)

# Night: Black Marble 2016
if not ONLY_WATER:
    im = load('BlackMarble_2016_3km.jpg', W).resize((W, H), Image.LANCZOS)
    im.save(os.path.join(out, 'night.jpg'), quality=93, subsampling=0)
    print('night', im.size, flush=True)

# Water mask: the bathymetry and plain versions are identical on land and differ at sea.
mw = min(W * 2, 21600)
a = np.asarray(load('world.topo.bathy.200412.3x21600x10800.jpg', mw).resize((mw, mw // 2), Image.BOX), dtype=np.int16)
b = np.asarray(load('world.topo.200412.3x21600x10800.jpg', mw).resize((mw, mw // 2), Image.BOX), dtype=np.int16)
d = np.abs(a - b).sum(axis=2)
flat = (np.abs(b - np.array([2, 5, 20], dtype=np.int16)) <= 6).all(axis=2)  # plain map paints all water one flat color
water = ((d > 24) | flat).astype(np.uint8) * 255
mask = Image.fromarray(water, 'L').filter(ImageFilter.MedianFilter(5)).resize((W, H), Image.BOX)
mask.save(os.path.join(out, 'water.png'), optimize=True)
wf = np.asarray(mask).mean() / 255
lat = np.cos(np.linspace(np.pi/2, -np.pi/2, H))[:, None]
wa = (np.asarray(mask) / 255 * lat).sum() / (lat.sum() * W)
print('water', mask.size, f'area-weighted water fraction {wa:.3f} (Earth ~0.71)', flush=True)
