"""Cloud layer from one day of NASA GIBS satellite data.
usage: python -I make_clouds.py <gibs dir> <base day map (8K)> <out clouds.jpg> [date]

1. Daylight: true-colour mosaics from NOAA-20, NOAA-21 and Aqua. Each gives a cloud estimate (bright, grey, brighter
   than the cloud-free NASA base map); the minimum across satellites removes sun-glint stripes, which each satellite has
   in a different place.
2. Where no satellite had daylight (polar night): Aqua MODIS night-time cloud fraction, an infrared cloud mask that
   works in the dark.
3. Anything still missing: NASA's static Blue Marble cloud map.
Also writes clouds.json next to the output: { date, sources }.
"""
import sys, os, json, re
import numpy as np
from PIL import Image, ImageFilter

gdir, base_path, out = sys.argv[1:4]
date = sys.argv[4] if len(sys.argv) > 4 else None
W, H = 8192, 4096
VISIBLE = ['VIIRS_NOAA20_CorrectedReflectance_TrueColor_8k.jpg', 'VIIRS_NOAA21_CorrectedReflectance_TrueColor_8k.jpg',
           'MODIS_Aqua_CorrectedReflectance_TrueColor_8k.jpg']
NIGHT = 'MODIS_Aqua_Cloud_Fraction_Night.png'
COLORMAP = 'MODIS_Cloud_Fraction.xml'
STATIC = 'cloud_combined_2048.jpg'


def arr(p, mode='RGB', resample=Image.LANCZOS):
    im = Image.open(p).convert(mode)
    if im.size != (W, H):
        im = im.resize((W, H), resample)
    return np.asarray(im, dtype=np.float32) / 255.0


def soft(mask, shrink=9, blur=14):
    """0/1 mask -> wide soft 0..1 weight, computed small and scaled up."""
    m = Image.fromarray((mask * 255).astype(np.uint8)).resize((1024, 512), Image.BOX)
    m = m.filter(ImageFilter.MinFilter(shrink)).filter(ImageFilter.GaussianBlur(blur)).resize((W, H), Image.BILINEAR)
    return np.asarray(m, dtype=np.float32) / 255


base = arr(base_path)
Lb = base @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
Lb = np.asarray(Image.fromarray((Lb * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2)), dtype=np.float32) / 255
floor = np.maximum(Lb, 0.10)
icy = np.clip((Lb - 0.55) / 0.25, 0, 1)      # over ice and snow the base is already white: clouds can't be told apart
sources = []

# ---- 1. daylight true colour ----
ests, valids = [], []
for n in VISIBLE:
    p = os.path.join(gdir, n)
    if not os.path.exists(p) or os.path.getsize(p) < 200000:
        print('skip', n); continue
    a = arr(p)
    mx, mn = a.max(axis=2), a.min(axis=2)
    L = a @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    sat = (mx - mn) / np.maximum(mx, 1e-3)
    grey = 1.0 - np.clip((sat - 0.12) / 0.25, 0, 1)
    c = np.clip((L - floor) / np.maximum(1.0 - floor, 0.08) * 1.35, 0, 1) * grey * (1.0 - icy)
    valid = mx > 0.015
    valid = np.asarray(Image.fromarray(valid.astype(np.uint8) * 255).filter(ImageFilter.MinFilter(5))) > 0
    ests.append(np.where(valid, c, np.inf)); valids.append(valid)
    sources.append(n.split('_Corrected')[0])
    print('daylight', n, 'valid', round(float(valid.mean()), 3))
if ests:
    cmin = np.min(np.stack(ests), axis=0)
    cmin = np.where(np.isfinite(cmin), cmin, 0)
    seen = (np.stack(valids).sum(axis=0) > 0).astype(np.float32)
else:
    cmin = np.zeros((H, W), np.float32); seen = np.zeros((H, W), np.float32)
w_day = soft(seen, 15, 26)   # wide margin: the last degrees before polar night are washed out by the low sun

# ---- 2. night-time infrared cloud fraction (colour-coded by GIBS: decode with its colour map) ----
night = np.zeros((H, W), np.float32); have_night = np.zeros((H, W), np.float32)
pn, pc = os.path.join(gdir, NIGHT), os.path.join(gdir, COLORMAP)
if os.path.exists(pn) and os.path.exists(pc):
    lut = {}
    for rgb, val, nodata in re.findall(r'rgb="(\d+,\d+,\d+)"[^>]*?value="([\d.]+)"(?:[^>]*?nodata="(true)")?', open(pc).read()):
        if not nodata:
            r, g, b = map(int, rgb.split(','))
            lut[(r << 16) | (g << 8) | b] = float(val) / 100.0
    im = Image.open(pn).convert('RGBA')
    px = np.asarray(im)
    key = (px[..., 0].astype(np.int32) << 16) | (px[..., 1].astype(np.int32) << 8) | px[..., 2]
    ok = px[..., 3] > 0
    frac = np.full(key.shape, np.nan, np.float32)
    ks, inv = np.unique(key[ok], return_inverse=True)
    vals = np.array([lut.get(int(k), np.nan) for k in ks], np.float32)
    frac[ok] = vals[inv]
    have = np.isfinite(frac)
    frac = np.where(have, frac, 0)
    # fraction is a ~5 km statistic: smooth it, then shape it like cloud opacity
    f_img = Image.fromarray((frac * 255).astype(np.uint8)).resize((W, H), Image.BILINEAR).filter(ImageFilter.GaussianBlur(3))
    night = np.clip((np.asarray(f_img, np.float32) / 255 - 0.35) / 0.65, 0, 1) * 0.85
    have_night = soft(np.asarray(Image.fromarray(have.astype(np.uint8) * 255).resize((W, H), Image.NEAREST)) > 0, 5, 8)
    sources.append('MODIS_Aqua_Cloud_Fraction_Night')
    print('night fraction: decoded', len(vals), 'colours, coverage', round(float(have.mean()), 3))

# ---- 3. static fallback ----
static = np.clip((arr(os.path.join(gdir, STATIC), 'L') - 0.12) / 0.75, 0, 1) * (1.0 - icy)

fill = night * have_night + static * (1 - have_night)
if os.environ.get('CLOUDS_DEBUG'):
    x = int(os.environ['CLOUDS_DEBUG'])
    for lat in range(70, 44, -2):
        y = int((90 - lat) / 180 * H)
        print(f'  lat {lat}: seen {seen[y, x]:.0f} w_day {w_day[y, x]:.2f} cmin {cmin[y, x]:.2f} night {night[y, x]:.2f} have_night {have_night[y, x]:.2f} static {static[y, x]:.2f}')
cloud = cmin * w_day + fill * (1 - w_day)
cloud = np.clip((cloud - 0.10) / 0.75, 0, 1)
cloud = cloud * cloud * (3 - 2 * cloud)            # smoothstep: drop faint haze and sensor speckle
img = Image.fromarray((cloud * 255).astype(np.uint8), 'L').filter(ImageFilter.GaussianBlur(1.1))
img.save(out, quality=92)
json.dump({'date': date, 'sources': sources}, open(os.path.join(os.path.dirname(out), 'clouds.json'), 'w'))
print('clouds', out, 'mean cover', round(float(np.asarray(img).mean() / 255), 3),
      'daylight share', round(float(w_day.mean()), 3), 'night-IR share', round(float(((1 - w_day) * have_night).mean()), 3))
