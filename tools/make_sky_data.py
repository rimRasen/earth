"""Sky data for the Look Up view.
usage: python -I make_sky_data.py <data dir> <out dir>
Writes <out dir>/sky.json:
  stars  [[ra_deg, dec_deg, mag, name, designation, dist_ly or null, spectral type], ...]
         named stars (and unnamed Bayer stars brighter than mag 3.5), brightest first
  const  [[abbr, name, label_ra, label_dec, [[ra, dec, ra, dec, ...], ...]], ...]  stick figures
Inputs in <data dir>:
  hyg.csv                    HYG v4.1 (CC BY-SA 4.0)
  constellations.lines.json  d3-celestial (BSD 3-clause, (c) 2015 Olaf Frohn)
  constellations.json        d3-celestial (same)
"""
import sys, os, csv, json

data, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

GREEK = dict(Alp='α', Bet='β', Gam='γ', Del='δ', Eps='ε', Zet='ζ', Eta='η', The='θ', Iot='ι', Kap='κ', Lam='λ', Mu='μ',
             Nu='ν', Xi='ξ', Omi='ο', Pi='π', Rho='ρ', Sig='σ', Tau='τ', Ups='υ', Phi='φ', Chi='χ', Psi='ψ', Ome='ω')
SUP = str.maketrans('0123456789', '⁰¹²³⁴⁵⁶⁷⁸⁹')

cons = json.load(open(os.path.join(data, 'constellations.json'), encoding='utf-8'))
gen = {f['id']: f['properties']['gen'] for f in cons['features']}
cname = {f['id']: f['properties']['name'] for f in cons['features']}

def ra_of(lon):
    return round(lon + 360 if lon < 0 else lon, 3)

def designation(r):
    con = r.get('con') or ''
    b = r.get('bayer') or ''
    if b and con in gen:
        base, _, n = b.partition('-')
        if base in GREEK:
            return GREEK[base] + (n.translate(SUP) if n else '') + ' ' + gen[con]
    if r.get('flam') and con in gen:
        return r['flam'] + ' ' + gen[con]
    return ''

stars = []
with open(os.path.join(data, 'hyg.csv'), newline='', encoding='utf-8') as f:
    for r in csv.DictReader(f):
        try:
            mag = float(r['mag'])
        except ValueError:
            continue
        if r['id'] == '0' or r.get('proper') == 'Sol' or mag > 6.5:
            continue
        name, des = (r.get('proper') or '').strip(), designation(r)
        if not name and not (des and mag <= 3.5 and r.get('bayer')):
            continue
        d = float(r['dist']) if r['dist'] else 0
        ly = round(d * 3.26156, 1) if 0 < d < 100000 else None
        stars.append([round(float(r['ra']) * 15, 4), round(float(r['dec']), 4), round(mag, 2), name or des, des if name else '', ly, (r.get('spect') or '')[:12]])
stars.sort(key=lambda s: s[2])

lines = json.load(open(os.path.join(data, 'constellations.lines.json'), encoding='utf-8'))
const = []
by_id = {f['id']: f for f in cons['features']}
for f in lines['features']:
    cid = f['id']
    polys = [[v for p in line for v in (ra_of(p[0]), round(p[1], 3))] for line in f['geometry']['coordinates']]
    lon, lat = by_id[cid]['geometry']['coordinates']
    const.append([cid, cname[cid], ra_of(lon), round(lat, 2), polys])

json.dump({'stars': stars, 'const': const}, open(os.path.join(out, 'sky.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('named stars', len(stars), ascii(stars[:3]))
print('constellations', len(const), sum(len(p) for c in const for p in c[4]) // 2, 'points')
