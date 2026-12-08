"""Cloud layer from one day of NASA GIBS true-colour satellite mosaics.
usage: python -I make_clouds.py <gibs dir> <base day map (8K)> <out clouds.jpg>
Each satellite gives a cloud estimate (bright, grey, brighter than the cloud-free NASA base map).
Taking the minimum across satellites removes sun-glint stripes, which each satellite has in a different place.
Areas no satellite saw (polar night) fall back to NASA's static Blue Marble cloud map.
"""
import sys, os
import numpy as np
from PIL import Image, ImageFilter

gdir, base_path, out = sys.argv[1:4]
W, H = 8192, 4096
layers = ['VIIRS_NOAA20_CorrectedReflectance_TrueColor_8k.jpg', 'VIIRS_NOAA21_CorrectedReflectance_TrueColor_8k.jpg',
          'MODIS_Aqua_CorrectedReflectance_TrueColor_8k.jpg']

def arr(p, mode='RGB'):
    im = Image.open(p).convert(mode)
    if im.size != (W, H):
        im = im.resize((W, H), Image.LANCZOS)
    return np.asarray(im, dtype=np.float32) / 255.0

base = arr(base_path)
Lb = base @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
Lb = np.asarray(Image.fromarray((Lb * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2)), dtype=np.float32) / 255
floor = np.maximum(Lb, 0.10)

ests, valids = [], []
for n in layers:
    p = os.path.join(gdir, n)
    if not os.path.exists(p) or os.path.getsize(p) < 200000:
        print('skip', n); continue
    a = arr(p)
    mx, mn = a.max(axis=2), a.min(axis=2)
    L = a @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    sat = (mx - mn) / np.maximum(mx, 1e-3)
    grey = 1.0 - np.clip((sat - 0.12) / 0.25, 0, 1)
    c = np.clip((L - floor) / np.maximum(1.0 - floor, 0.08) * 1.35, 0, 1) * grey
    c *= 1.0 - np.clip((Lb - 0.55) / 0.25, 0, 1)   # over ice and snow the base is already white: clouds can't be told apart
    valid = mx > 0.015
    # erode the valid edge a little: swath edges and the polar-night boundary are noisy
    valid = np.asarray(Image.fromarray(valid.astype(np.uint8) * 255).filter(ImageFilter.MinFilter(5))) > 0
    ests.append(np.where(valid, c, np.inf)); valids.append(valid)
    print('layer', n, 'valid', round(float(valid.mean()), 3))

if ests:
    E = np.stack(ests)
    nvalid = np.stack(valids).sum(axis=0)
    cmin = np.min(E, axis=0)
    cmin = np.where(np.isfinite(cmin), cmin, 0)
else:                                    # no satellite layer that day: use the static map everywhere
    print('no satellite layers found, using the static cloud map only')
    nvalid = np.zeros((H, W), dtype=np.int32); cmin = np.zeros((H, W), dtype=np.float32)

fallback = arr(os.path.join(gdir, 'cloud_combined_2048.jpg'), 'L')
have = Image.fromarray(((nvalid > 0) * 255).astype(np.uint8)).resize((1024, 512), Image.BOX)
have = have.filter(ImageFilter.MinFilter(9)).filter(ImageFilter.GaussianBlur(14)).resize((W, H), Image.BILINEAR)
have = np.asarray(have, dtype=np.float32) / 255   # wide, soft hand-over to the fallback map
fb = np.clip((fallback - 0.12) / 0.75, 0, 1) * (1.0 - np.clip((Lb - 0.55) / 0.25, 0, 1))
cloud = cmin * have + fb * (1 - have)
cloud = np.clip((cloud - 0.10) / 0.75, 0, 1)
cloud = cloud * cloud * (3 - 2 * cloud)            # smoothstep: drop faint haze and sensor speckle
img = Image.fromarray((cloud * 255).astype(np.uint8), 'L').filter(ImageFilter.GaussianBlur(1.1))
img.save(out, quality=92)
cloud = np.asarray(img, dtype=np.float32) / 255
print('clouds', out, 'mean cover', round(float(cloud.mean()), 3), 'fallback share', round(float(1 - have.mean()), 3))
