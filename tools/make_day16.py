"""16K monthly day maps. usage: python -I make_day16.py <raw dir> <out dir>"""
import sys, os
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
raw, out = sys.argv[1], sys.argv[2]
for m in range(1, 13):
    im = Image.open(os.path.join(raw, f'world.topo.bathy.2004{m:02d}.3x21600x10800.jpg')).convert('RGB')
    im = im.resize((16384, 8192), Image.LANCZOS)
    im.save(os.path.join(out, f'day16_{m:02d}.jpg'), quality=90, subsampling=0)
    print('day16', m, os.path.getsize(os.path.join(out, f'day16_{m:02d}.jpg')) // 1048576, 'MB', flush=True)
