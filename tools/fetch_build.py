"""Download NASA/USGS sources and build the globe's images. Used by tools/setup.ps1 (desktop) and the daily GitHub
Pages workflow (web).

usage: python -I tools/fetch_build.py [--date YYYY-MM-DD] [--sharp] [--clouds-only] [--site]
  --date         day of satellite imagery for the clouds (default: yesterday, UTC)
  --sharp        also build the 16K day maps (desktop app)
  --clouds-only  rebuild only the clouds (the static maps must exist)
  --site         afterwards build the web version into browser/ (tools/build_browser.py)
Downloads are cached in .cache/ (about 400 MB); images go to web/tex/.
"""
import argparse, datetime, os, shutil, subprocess, sys, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(ROOT, 'tools')
CACHE = os.path.join(ROOT, '.cache')
RAW = os.path.join(CACHE, 'raw')
TEX = os.path.join(ROOT, 'web', 'tex')
EO = 'https://assets.science.nasa.gov/content/dam/science/esd/eo/images'
GIBS = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi'
MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
UA = {'User-Agent': 'earth-globe-builder/1.0'}


def get(url, dest, min_bytes=1, optional=False):
    if os.path.exists(dest) and os.path.getsize(dest) >= min_bytes:
        return True
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    for attempt in range(4):
        try:
            print('  downloading', os.path.basename(dest), flush=True)
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300) as r, open(dest + '.part', 'wb') as f:
                shutil.copyfileobj(r, f, 1 << 20)
            if os.path.getsize(dest + '.part') < min_bytes:
                raise IOError(f'only {os.path.getsize(dest + ".part")} bytes')
            os.replace(dest + '.part', dest)
            return True
        except Exception as e:
            print('   ', e, flush=True)
            time.sleep(5 * (attempt + 1))
    if os.path.exists(dest + '.part'):
        os.remove(dest + '.part')
    if optional:
        return False
    raise SystemExit(f'download failed: {url}')


def run(script, *args):
    subprocess.run([sys.executable, '-I', os.path.join(TOOLS, script), *map(str, args)], check=True)


def wms(layer, date, w, fmt):
    return (f'{GIBS}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS={layer}&CRS=EPSG:4326&BBOX=-90,-180,90,180'
            f'&WIDTH={w}&HEIGHT={w // 2}&FORMAT={fmt}&TIME={date}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--date', default=(datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=1)).strftime('%Y-%m-%d'))
    ap.add_argument('--sharp', action='store_true')
    ap.add_argument('--clouds-only', action='store_true')
    ap.add_argument('--site', action='store_true')
    a = ap.parse_args()
    os.makedirs(TEX, exist_ok=True)

    if not a.clouds_only:
        print('NASA Blue Marble (12 months), Black Marble, USGS Moon', flush=True)
        for i, m in enumerate(MONTHS, 1):
            get(f'{EO}/bmng/bmng-topography-bathymetry/{m}/world.topo.bathy.2004{i:02d}.3x21600x10800.jpg',
                os.path.join(RAW, f'world.topo.bathy.2004{i:02d}.3x21600x10800.jpg'), 10_000_000)
        get(f'{EO}/bmng/bmng-topography/december/world.topo.200412.3x21600x10800.jpg', os.path.join(RAW, 'world.topo.200412.3x21600x10800.jpg'), 10_000_000)
        get(f'{EO}/imagerecords/144000/144898/BlackMarble_2016_3km.jpg', os.path.join(RAW, 'BlackMarble_2016_3km.jpg'), 1_000_000)
        get('https://astrogeology.usgs.gov/ckan/dataset/db948a2d-4d6a-4775-a0d3-12613d36f9e7/resource/'
            'd24d5ef3-abc5-42ee-ac7c-4c3261106327/download/moon_lro_lroc-wac_mosaic_global_1024.jpg', os.path.join(RAW, 'moon_1024.jpg'), 50_000)
        shutil.copy2(os.path.join(RAW, 'moon_1024.jpg'), os.path.join(TEX, 'moon.jpg'))
        if not all(os.path.exists(os.path.join(TEX, f)) for f in ['night.jpg', 'water.png'] + [f'day_{m:02d}.jpg' for m in range(1, 13)]):
            run('make_earth_textures.py', RAW, TEX, 8192)
        if a.sharp and not all(os.path.exists(os.path.join(TEX, f'day16_{m:02d}.jpg')) for m in range(1, 13)):
            run('make_day16.py', RAW, TEX)

    print(f'clouds from NASA GIBS, {a.date}', flush=True)
    g = os.path.join(CACHE, 'gibs-' + a.date)
    for layer in ['VIIRS_NOAA20_CorrectedReflectance_TrueColor', 'VIIRS_NOAA21_CorrectedReflectance_TrueColor', 'MODIS_Aqua_CorrectedReflectance_TrueColor']:
        get(wms(layer, a.date, 8192, 'image/jpeg'), os.path.join(g, layer + '_8k.jpg'), 200_000, optional=True)
    get(wms('MODIS_Aqua_Cloud_Fraction_Night', a.date, 4096, 'image/png'), os.path.join(g, 'MODIS_Aqua_Cloud_Fraction_Night.png'), 100_000, optional=True)
    get('https://gibs.earthdata.nasa.gov/colormaps/v1.3/MODIS_Cloud_Fraction.xml', os.path.join(g, 'MODIS_Cloud_Fraction.xml'), 1000, optional=True)
    get('https://assets.science.nasa.gov/content/dam/science/esd/eo/content-feature/bluemarble/images/cloud_combined_2048.jpg',
        os.path.join(g, 'cloud_combined_2048.jpg'), 100_000)
    month = int(a.date[5:7])
    run('make_clouds.py', g, os.path.join(TEX, f'day_{month:02d}.jpg'), os.path.join(TEX, 'clouds.jpg'), a.date)

    # every active satellite (CelesTrak element sets; they're updated every few hours, so fetch once per run)
    print('satellites from CelesTrak', flush=True)
    now = datetime.datetime.now(datetime.timezone.utc)
    dest = os.path.join(CACHE, 'sats', now.strftime('active-%Y-%m-%dT%H.tle'))
    if get('https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=tle', dest, 500_000, optional=True):
        count = sum(1 for line in open(dest, encoding='ascii', errors='replace') if line.startswith('1 '))
        shutil.copy2(dest, os.path.join(TEX, 'sats.tle'))
        with open(os.path.join(TEX, 'sats.json'), 'w') as f:
            f.write('{"date":"%s","count":%d}' % (now.strftime('%Y-%m-%dT%H:%M:%SZ'), count))
        print('  satellites', count, flush=True)
    else:
        print('  satellite download failed; keeping the previous copy', flush=True)

    if a.site:
        run('build_browser.py')


if __name__ == '__main__':
    main()
