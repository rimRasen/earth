"""Put the Roman Space Telescope first images on the sky, for the Look Up view.

usage:
  python -I make_roman_sky.py fields <originals dir> <work dir>
      solve the six full-field NASA/STScI images against 2MASS (IRSA TAP); writes <work>/fields.json
  python -I make_roman_sky.py place <wallpaper dir> <originals dir> <work dir> [--redo]
      find each wallpaper (a crop of a full field) inside its field; writes <work>/walls.json
  python -I make_roman_sky.py verify <wallpaper dir> <originals dir> <work dir>
      check each placement by correlating the wallpaper with the field there; re-place failures by picture search
  python -I make_roman_sky.py export <wallpaper dir> <work dir> <web dir>
      writes <web>/data/roman.json and small copies of the pictures in <web>/data/roman/

The originals are the full-field release images (stsci-opo.org / assets.science.nasa.gov, file names below).
The wallpaper folder holds "Roman - <title>.jpg" crops and an info.json of NASA captions.
Images: NASA, STScI, Caltech/IPAC.
"""
import sys, os, json, math, glob, re
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from PIL import Image
from platesolve import *

# name, original file, approximate centre (deg), full-resolution width in pixels (from the image metadata; with
# Roman's 0.11" pixels this gives the expected scale), what it is, distance
FIELDS = [
  ('Orion Nebula', 'STScI-01M912197P56F57W76FA1F75HH.jpg', 83.82, -5.39, 55320),
  ('Carina Nebula Complex', 'STScI-01M9127D0NP9VQR3GVYXKY7AYM.jpg', 159.3, -58.6, 45680),
  ('Milky Way Core', 'STScI-01M91239P2E7R443PXVB8R7Y3H.jpg', 266.42, -29.0, 97501),
  ('Fornax A', 'STScI-01M90ZZTSTZEH4SZN6SVCJZVN4.jpg', 50.674, -37.208, 30237),
  ('Abell 3128', 'STScI-01M8YEM6DKGDVYNZAXYC0F3DBX.jpg', 52.47, -52.6, 31000),
  ('LMC', 'STScI-01M9156ZBWMDGWC0AP3K21FE14.jpg', 79.65, -69.35, None),
]
ABOUT = {
    'Orion Nebula': ('star-forming nebula, about 1,350 light-years away', 'Orion Nebula'),
    'Carina Nebula Complex': ('nebula around the star cluster NGC 3324, about 7,600 light-years away', 'Gum 31 (Carina)'),
    'Milky Way Core': ('the centre of our galaxy, about 26,000 light-years away', 'Milky Way core'),
    'Fornax A': ('radio galaxy NGC 1316, about 62 million light-years away', 'Fornax A'),
    'Abell 3128': ('galaxy cluster, about 800 million light-years away', 'Abell 3128'),
    'LMC': ('Large Magellanic Cloud, a neighbour galaxy about 160,000 light-years away', 'Large Magellanic Cloud'),
}
FIELD_OF = [('Carina', 'Carina Nebula Complex'), ('Orion', 'Orion Nebula'), ('LMC', 'LMC'), ('Milky Way Core', 'Milky Way Core'),
            ('Fornax A', 'Fornax A'), ('Abell 3128', 'Abell 3128')]


def solve_fields(orig, work):
    out = {}
    for name, fn, ra0, dec0, fullW in FIELDS:
        gray, k, size = load_gray(os.path.join(orig, fn), max_side=3000)
        W, H = size
        est = (0.11 * fullW / W) / 3600 if fullW else 2.0 / 3600
        xs, ys, f = find_stars(gray, n=160, fwhm_px=3)
        ra, dec, j = twomass(ra0, dec0, math.hypot(W, H) / 2 * est * 1.6, top=500)
        xi, eta = to_plane(ra, dec, ra0, dec0)
        src = np.stack([xs, ys], 1); dst = np.stack([xi, eta], 1)
        best = None
        for tolpx in (4, 8):
            r = match(src, dst, tol=tolpx * est, scale_range=(est / 4, est * 4))
            if r and (best is None or r['n'] > best['n']): best = r
            if best and best['n'] >= 15: break
        if not best:
            print(name, 'NO MATCH'); continue
        w = WCS(ra0, dec0, best['M'], best['t'], size)
        print(f"{name}: {best['n']}/{best['of']} stars matched 2MASS, rms {best['rms']*3600:.2f}\", {w.scale_arcsec():.3f}\"/px", flush=True)
        out[name] = {'file': fn, 'downscale': k, 'wcs': w.to_json(), 'n': best['n'], 'rms_arcsec': best['rms'] * 3600}
    json.dump(out, open(os.path.join(work, 'fields.json'), 'w'), indent=1)


def vote(src, tgt, tol, smin, smax=3.0):
    best = (0, None, None)
    for ls in np.arange(math.log(smin), math.log(smax), 0.008):
        s = math.exp(ls)
        sh = tgt[None, :, :] - s * src[:, None, :]
        q = np.floor(sh / tol).astype(np.int64)
        key = ((q[..., 0] + 100000) * 200003 + (q[..., 1] + 100000))
        # one vote per source star per shift cell (a whole tiny wallpaper landing on one star doesn't count)
        pair = np.unique(key * 1000 + np.arange(len(src))[:, None], axis=None) // 1000
        u, c = np.unique(pair, return_counts=True)
        i = c.argmax()
        if c[i] > best[0]:
            kx, ky = divmod(int(u[i]), 200003)
            best = (int(c[i]), s, np.array([(kx - 100000 + 0.5) * tol, (ky - 100000 + 0.5) * tol]))
    return best



def _fit(src, tgt, s, t, tol):
    """Refine scale + shift on matched stars (each field star used once). Returns s, t, matched count, rms."""
    ok = np.zeros(len(src), bool); j = np.zeros(len(src), int)
    for _ in range(3):
        pr = s * src + t
        d = np.hypot(pr[:, None, 0] - tgt[None, :, 0], pr[:, None, 1] - tgt[None, :, 1])
        j = d.argmin(1); ok = d[np.arange(len(j)), j] < tol
        _, first = np.unique(np.where(ok, j, -1 - np.arange(len(j))), return_index=True)
        keep = np.zeros_like(ok); keep[first] = True; ok &= keep
        if ok.sum() < 3: break
        a, b = src[ok], tgt[j[ok]]
        am, bm = a.mean(0), b.mean(0)
        s = ((a - am) * (b - bm)).sum() / ((a - am) ** 2).sum(); t = bm - s * am
    nm = int(ok.sum())
    rms = float(np.sqrt((np.hypot(*((s * src[ok] + t) - tgt[j[ok]]).T) ** 2).mean())) if nm else 99.0
    return s, t, nm, rms


def place(walls, orig, work, redo_only=False):
    """Each wallpaper is a crop of a full field, so wallpaper -> field pixels is a scale and a shift. First against the
    field's stars at 3000 px; close-ups that don't fit get a second try against the field at full resolution."""
    fields = json.load(open(os.path.join(work, 'fields.json')))
    path_out = os.path.join(work, 'walls.json')
    out = json.load(open(path_out)) if redo_only and os.path.exists(path_out) else {}
    cache = {}
    def field_stars(fname, full):
        key = (fname, full)
        if key not in cache:
            gray, k, size = load_gray(os.path.join(orig, fields[fname]['file']), max_side=None if full else 3000)
            x, y, f = find_stars(gray, n=16000 if full else 5000, fwhm_px=3, min_sep=4 if full else 5)
            cache[key] = (np.stack([x, y], 1), k)
            del gray
        return cache[key]
    for path in sorted(glob.glob(os.path.join(walls, 'Roman - *.jpg'))):
        name = os.path.basename(path)[8:-4]
        prev = out.get(name)
        if redo_only and prev and prev.get('good') and math.sqrt(abs(np.linalg.det(np.array(prev['wcs']['M'])))) * 3600 > 0.095:
            continue
        fname = next(f for p, f in FIELD_OF if name.startswith(p))
        W = fields[fname]['wcs']
        fscale3k = math.sqrt(abs(np.linalg.det(np.array(W['M'])))) * 3600       # "/px of the 3000-px field
        g, kw, _ = load_gray(path, max_side=2400)
        sx, sy, _ = find_stars(g, n=70, fwhm_px=3)
        src = np.stack([sx, sy], 1)
        best = None
        for full in (False, True):
            tgt, kf = field_stars(fname, full)
            fscale = fscale3k * (fields[fname]['downscale'] / kf)                  # "/px of this version of the field
            # a wallpaper can't be finer than Roman's own 0.11" pixel; close-ups are at most a few times coarser
            smin, smax = 0.095 / fscale / kw, (3.0 if not full else 0.6) / fscale / kw
            n, s, t = vote(src, tgt, tol=3.0, smin=smin, smax=smax)
            if s is None: continue
            s, t, nm, rms = _fit(src, tgt, s, t, 3.0)
            # back to the 3000-px field's pixels, where the field's sky solution lives
            r = (fields[fname]['downscale']) / kf
            cand = (nm, rms, s * r, t * r, full)
            if best is None or (nm >= 6 and rms < 1.5 and (best[0] < 6 or best[1] >= 1.5 or nm > best[0])): best = cand
            if nm >= 10 and rms < 1.0: break
        nm, rms, s, t, full = best
        M = np.array(W['M']) * (s * kw); tt = np.array(W['M']) @ t + np.array(W['t'])
        ww = WCS(W['ra0'], W['dec0'], M, tt, Image.open(path).size)
        good = nm >= 6 and rms < 1.5 and ww.scale_arcsec() > 0.095
        print(f"{'ok' if good else '??'} {name}: {nm}/{len(src)} stars, rms {rms:.2f}px, {ww.scale_arcsec():.3f}\"/px, "
              f"{ww.size[0] * ww.scale_arcsec() / 60:.1f}' wide{' (full-resolution pass)' if full else ''}", flush=True)
        out[name] = {'field': fname, 'n': nm, 'rms_field_px': rms, 'good': good, 'scale_arcsec': ww.scale_arcsec(), 'wcs': ww.to_json()}
        json.dump(out, open(path_out, 'w'), indent=1)

def _hp(a, r=6):
    """Fine detail only: the image minus a blurred copy (nebula glow removed, stars and edges kept)."""
    return a - blur(a, r)


def _ncc_map(F, T):
    """Normalised cross-correlation of template T over image F (valid positions), via FFT."""
    from numpy.fft import rfft2, irfft2
    th, tw = T.shape; fh, fw = F.shape
    t = T - T.mean(); tn = math.sqrt((t * t).sum()) or 1
    sh = (fh + th, fw + tw)
    num = irfft2(rfft2(F, sh) * np.conj(rfft2(t, sh)), sh)[:fh - th + 1, :fw - tw + 1]
    c1 = np.pad(np.cumsum(np.cumsum(F, 0), 1), ((1, 0), (1, 0))); c2 = np.pad(np.cumsum(np.cumsum(F * F, 0), 1), ((1, 0), (1, 0)))
    win = lambda c: c[th:, tw:] - c[:-th, tw:] - c[th:, :-tw] + c[:-th, :-tw]
    n = th * tw
    var = win(c2) - win(c1) ** 2 / n
    ok = var > 0.05 * np.median(var[var > 0]) if (var > 0).any() else var > 0     # flat (black border) windows can't match
    out = np.zeros_like(num)
    out[ok] = num[ok] / (np.sqrt(var[ok]) * tn)
    return np.clip(out, -1, 1)


def match_picture(wall_path, field_path, field_scale, smin=0.095, smax=0.40, tpx=128):
    """Where is this close-up in the field? Search scales from smin to smax arcsec/px (of the wallpaper) by
    correlating fine detail. field_scale: arcsec per pixel of the field image as stored. Returns (corr, s, x, y):
    wallpaper pixel (u, v) -> field pixel (x + s*u, y + s*v)."""
    Fimg = Image.open(field_path).convert('L'); Wimg = Image.open(wall_path).convert('L')
    best = (-1, None, None, None)
    levels = {}                                             # the field, shrunk and filtered, at a few fixed scales
    def level(d):
        if d not in levels:
            Fd = np.asarray(Fimg.resize((round(Fimg.width / d), round(Fimg.height / d)), Image.BILINEAR), np.float32)
            levels[d] = _hp(Fd)
        return levels[d]
    for ls in np.arange(math.log(smin), math.log(smax), 0.03):
        sw = math.exp(ls)                                   # arcsec per wallpaper pixel
        s = sw / field_scale                                # field pixels per wallpaper pixel
        tw_field = Wimg.width * s                           # template width in field pixels
        d = min((1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24), key=lambda v: abs(math.log(max(1.0, tw_field / tpx) / v)))
        Fh = level(d)
        Td = np.asarray(Wimg.resize((max(8, round(Wimg.width * s / d)), max(8, round(Wimg.height * s / d))), Image.LANCZOS), np.float32)
        if Td.shape[0] >= Fh.shape[0] or Td.shape[1] >= Fh.shape[1]: continue
        m = _ncc_map(Fh, _hp(Td))
        i = int(m.argmax()); y, x = divmod(i, m.shape[1])
        if m.flat[i] > best[0]: best = (float(m.flat[i]), s, x * d, y * d)
    return best


def check(wall_path, field_path, A, b, size=360):
    """Correlation of fine detail between the wallpaper and the field cut out where the wallpaper is said to be.
    A, b: wallpaper pixel -> field pixel (as stored)."""
    F = Image.open(field_path).convert('L'); Wl = Image.open(wall_path).convert('L')
    sc = size / Wl.width; h = round(Wl.height * sc)
    patch = np.asarray(F.transform((size, h), Image.AFFINE, (A[0][0] / sc, A[0][1] / sc, b[0], A[1][0] / sc, A[1][1] / sc, b[1]), resample=Image.BILINEAR), np.float32)
    wl = np.asarray(Wl.resize((size, h), Image.LANCZOS), np.float32)
    a, c = _hp(patch, 4), _hp(wl, 4)
    a = a - a.mean(); c = c - c.mean()
    return float((a * c).sum() / (math.sqrt((a * a).sum() * (c * c).sum()) + 1e-9))


def wall_to_field(fd, p):
    """wallpaper pixel -> field pixel (full stored image) from the two sky solutions."""
    Mf = np.array(fd['wcs']['M']); tf = np.array(fd['wcs']['t'])
    A = np.linalg.inv(Mf) @ np.array(p['wcs']['M']) / fd['downscale']
    b = np.linalg.inv(Mf) @ (np.array(p['wcs']['t']) - tf) / fd['downscale']
    return A, b


def verify_and_fix(walls, orig, work):
    """Check every placement against the pictures; re-place the ones that don't match by correlation search."""
    fields = json.load(open(os.path.join(work, 'fields.json')))
    placed = json.load(open(os.path.join(work, 'walls.json')))
    for name, p in sorted(placed.items()):
        fd = fields[p['field']]
        wall = os.path.join(walls, f'Roman - {name}.jpg'); fpath = os.path.join(orig, fd['file'])
        A, b = wall_to_field(fd, p)
        c = check(wall, fpath, A, b)
        how = 'stars'
        if c < 0.4:
            fscale = math.sqrt(abs(np.linalg.det(np.array(fd['wcs']['M'])))) * 3600 * fd['downscale']    # "/px of the stored field
            corr, s, x, y = match_picture(wall, fpath, fscale)
            if s is not None:
                A2 = np.array([[s, 0.0], [0.0, s]]); b2 = np.array([x, y])
                c2 = check(wall, fpath, A2, b2)
                if c2 > c:
                    # back to sky: field(stored) px -> 3000-px field px -> plane
                    Mf = np.array(fd['wcs']['M']); tf = np.array(fd['wcs']['t'])
                    M = Mf @ (A2 * fd['downscale']); t = Mf @ (b2 * fd['downscale']) + tf
                    size = Image.open(wall).size
                    p['wcs'] = WCS(fd['wcs']['ra0'], fd['wcs']['dec0'], M, t, size).to_json()
                    c, how = c2, 'picture'
        p['check'] = round(c, 3); p['good'] = c >= 0.4; p['how'] = how
        sc = math.sqrt(abs(np.linalg.det(np.array(p['wcs']['M'])))) * 3600
        print(f"{'PASS' if p['good'] else 'FAIL'} {name}: detail correlation {c:+.2f} (placed by {how}), {sc:.3f}\"/px", flush=True)
        json.dump(placed, open(os.path.join(work, 'walls.json'), 'w'), indent=1)


def place_rotated(walls, orig, work, names=None):
    """For close-ups that may be rotated or mirrored relative to their field: match triangles of the close-up's
    brightest stars against the brightest stars of each tile of the field (tiles about the close-up's size, for a few
    plausible scales), then keep the candidate whose picture really matches (check)."""
    fields = json.load(open(os.path.join(work, 'fields.json')))
    path_out = os.path.join(work, 'walls.json')
    placed = json.load(open(path_out))
    starcache = {}
    for name, p in sorted(placed.items()):
        if p.get('good') or (names and not any(n in name for n in names)): continue
        fd = fields[p['field']]; fpath = os.path.join(orig, fd['file']); wall = os.path.join(walls, f'Roman - {name}.jpg')
        if p['field'] not in starcache:
            gray, kf, fsize = load_gray(fpath)
            x, y, f = find_stars(gray, n=25000, fwhm_px=2.5, min_sep=3)
            starcache[p['field']] = (np.stack([x, y], 1), fsize); del gray
        tgt, fsize = starcache[p['field']]
        fscale = math.sqrt(abs(np.linalg.det(np.array(fd['wcs']['M'])))) * 3600 * fd['downscale']   # "/px of the stored field
        g, kw, (ww, wh) = load_gray(wall, max_side=1600)
        sx, sy, _ = find_stars(g, n=40, fwhm_px=3)
        src = np.stack([sx, sy], 1)
        Wfull = Image.open(wall).size[0]
        cands = []
        for sw in (0.11, 0.17, 0.26, 0.40):                         # arcsec per wallpaper pixel, roughly
            side = Wfull * sw / fscale * 1.6                         # tile side in field pixels
            if side < 40: continue
            step = side / 2
            lo, hi = 0.7 * sw / fscale / kw, 1.45 * sw / fscale / kw  # allowed scale: wallpaper (shrunk) px -> field px
            for y0 in np.arange(0, fsize[1] - step, step):
                for x0 in np.arange(0, fsize[0] - step, step):
                    sel = (tgt[:, 0] >= x0) & (tgt[:, 0] < x0 + side) & (tgt[:, 1] >= y0) & (tgt[:, 1] < y0 + side)
                    loc = tgt[sel][:70]
                    if len(loc) < 12: continue
                    r = match(src, loc, tol=2.5, allow_flip=True, scale_range=(lo, hi), max_cand=600)
                    if r and r['n'] >= 7: cands.append((r['n'], -r['rms'], r['M'], r['t']))
        cands.sort(key=lambda c: (c[0], c[1]), reverse=True)
        best = None
        for n, nr, M, t in cands[:12]:
            A = np.asarray(M) * kw; b = np.asarray(t)
            c = check(wall, fpath, A, b)
            if best is None or c > best[0]: best = (c, A, b, n)
            if c >= 0.5: break
        if best and best[0] >= 0.4:
            c, A, b, n = best
            Mf = np.array(fd['wcs']['M']); tf = np.array(fd['wcs']['t'])
            p['wcs'] = WCS(fd['wcs']['ra0'], fd['wcs']['dec0'], Mf @ (A * fd['downscale']), Mf @ (b * fd['downscale']) + tf, Image.open(wall).size).to_json()
            p['check'] = round(c, 3); p['good'] = True; p['how'] = 'stars, rotated'
            ang = math.degrees(math.atan2(A[1][0], A[0][0])); flip = np.linalg.det(A) < 0
            print(f"PASS {name}: correlation {c:+.2f}, {n} stars, rotated {ang:.0f}°{' and mirrored' if flip else ''}", flush=True)
            json.dump(placed, open(path_out, 'w'), indent=1)
        else:
            print(f"FAIL {name}: {len(cands)} candidates, best correlation {best[0] if best else float('nan'):+.2f}", flush=True)


def _square_template(Wimg, ang):
    """The wallpaper's central square, rotated by ang degrees (counter-clockwise), cut to the part with no corners."""
    side = min(Wimg.size)
    sq = Wimg.crop(((Wimg.width - side) // 2, (Wimg.height - side) // 2, (Wimg.width + side) // 2, (Wimg.height + side) // 2))
    r = sq.rotate(ang, resample=Image.BILINEAR)
    a = math.radians(ang % 90)
    inner = side / (math.cos(a) + math.sin(a))
    o = (side - inner) / 2
    return r.crop((round(o), round(o), round(o + inner), round(o + inner))), inner


def search_rotated(wall_path, field_path, field_scale, smin=0.09, smax=0.45, tpx=96, angles=None):
    """Search position, scale and rotation of a close-up in its field by correlating structure.
    Returns (corr, s, ang, cx, cy): field pixels per wallpaper pixel, rotation, and the field position of the
    wallpaper's centre. Works one shrunken copy of the field at a time, to keep memory low."""
    Fimg = Image.open(field_path).convert('L'); Wimg = Image.open(wall_path).convert('L')
    Wsmall = Wimg.copy(); Wsmall.thumbnail((1024, 1024), Image.LANCZOS); kw = Wsmall.width / Wimg.width
    del Wimg
    angles = angles if angles is not None else np.arange(0, 360, 5)
    temps = {a: _square_template(Wsmall, a) for a in angles}
    inner = temps[angles[0]][1]
    # every scale to try, grouped by the shrink factor of the field that suits it
    groups = {}
    for ls in np.arange(math.log(smin), math.log(smax), 0.05):
        s = math.exp(ls) / field_scale
        side_f = inner / kw * s
        d = min((1, 1.5, 2, 3, 4, 6, 8, 12, 16), key=lambda v: abs(math.log(max(1.0, side_f / tpx) / v)))
        groups.setdefault(d, []).append(s)
    best = (-1, None, None, None, None)
    for d, scales in sorted(groups.items(), reverse=True):
        Fh = _hp(np.asarray(Fimg.resize((round(Fimg.width / d), round(Fimg.height / d)), Image.BILINEAR), np.float32), 3)
        for ang in angles:
            T, inn = temps[ang]
            for s in scales:
                n = max(8, round(inn / kw * s / d))
                if n >= min(Fh.shape): continue
                Td = _hp(np.asarray(T.resize((n, n), Image.LANCZOS), np.float32), 3)
                m = _ncc_map(Fh, Td)
                i = int(m.argmax()); y, x = divmod(i, m.shape[1])
                if m.flat[i] > best[0]:
                    best = (float(m.flat[i]), s, float(ang), (x + n / 2) * d, (y + n / 2) * d)
                del m
        del Fh
    return best


def affine_from(s, ang, cx, cy, wsize):
    """wallpaper pixel -> field pixel for a close-up of size wsize, scale s, rotated ang (image rotated
    counter-clockwise by ang to line up with the field), centred at (cx, cy) in the field."""
    a = math.radians(ang)
    # rotating the template by +ang (PIL, counter-clockwise on screen, y down) maps wallpaper offset (u, v) to
    # field offset s * R(-ang) (u, v) in pixel axes
    A = np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]]) * s
    c = np.array([wsize[0] / 2, wsize[1] / 2])
    return A, np.array([cx, cy]) - A @ c


def check_structure(wall_path, field_path, A, b, size=240, r=10):
    """Like check, but on structure (nebula edges and lanes) rather than single stars."""
    F = Image.open(field_path).convert('L'); Wl = Image.open(wall_path).convert('L')
    sc = size / Wl.width; h = round(Wl.height * sc)
    patch = np.asarray(F.transform((size, h), Image.AFFINE, (A[0][0] / sc, A[0][1] / sc, b[0], A[1][0] / sc, A[1][1] / sc, b[1]), resample=Image.BILINEAR), np.float32)
    wl = np.asarray(Wl.resize((size, h), Image.LANCZOS), np.float32)
    a, c = _hp(patch, r), _hp(wl, r)
    a = a - a.mean(); c = c - c.mean()
    return float((a * c).sum() / (math.sqrt((a * a).sum() * (c * c).sum()) + 1e-9))


class _Pair:
    """A close-up and its field, loaded once, for scoring many candidate placements."""
    def __init__(self, wall_path, field_path, size=480):
        self.F = Image.open(field_path).convert('L'); W = Image.open(wall_path).convert('L')
        self.wsize = W.size; self.sc = size / W.width; self.h = round(W.height * self.sc); self.size = size
        w = np.asarray(W.resize((size, self.h), Image.LANCZOS), np.float32)
        self.w4 = _hp(w, 4); self.w4 -= self.w4.mean(); self.w10 = _hp(w, 10); self.w10 -= self.w10.mean()
    def score(self, A, b, r=4):
        sc = self.sc
        p = np.asarray(self.F.transform((self.size, self.h), Image.AFFINE, (A[0][0] / sc, A[0][1] / sc, b[0], A[1][0] / sc, A[1][1] / sc, b[1]), resample=Image.BILINEAR), np.float32)
        a = _hp(p, r); a -= a.mean(); w = self.w4 if r == 4 else self.w10
        return float((a * w).sum() / (math.sqrt((a * a).sum() * (w * w).sum()) + 1e-9))


def refine(pair, s, ang, cx, cy):
    """Coordinate search on rotation, scale and centre, first on structure, then on stars."""
    x = [ang, math.log(s), cx, cy]
    def f(v, r):
        A, b = affine_from(math.exp(v[1]), v[0], v[2], v[3], pair.wsize)
        return pair.score(A, b, r)
    for r, steps in ((10, [2.0, 0.02, 8.0, 8.0]), (4, [0.5, 0.005, 2.0, 2.0])):
        best = f(x, r)
        for _ in range(4):
            improved = False
            for i in range(4):
                for sgn in (1, -1):
                    for _ in range(12):
                        y = list(x); y[i] += sgn * steps[i]
                        v = f(y, r)
                        if v > best: best, x, improved = v, y, True
                        else: break
            steps = [t / 2 for t in steps]
            if not improved and steps[0] < 0.1: break
    A, b = affine_from(math.exp(x[1]), x[0], x[2], x[3], pair.wsize)
    return pair.score(A, b, 4), pair.score(A, b, 10), A, b


def place_rotsearch(walls, orig, work, names, out_name):
    """Full search over rotation and scale for close-ups the other methods can't place; results to out_name."""
    fields = json.load(open(os.path.join(work, 'fields.json')))
    placed = json.load(open(os.path.join(work, 'walls.json')))
    out_path = os.path.join(work, out_name)
    res = json.load(open(out_path)) if os.path.exists(out_path) else {}      # resume: skip the ones already done
    for name in names:
        if name in res: continue
        p = placed[name]; fd = fields[p['field']]
        wall = os.path.join(walls, f'Roman - {name}.jpg'); fpath = os.path.join(orig, fd['file'])
        fscale = math.sqrt(abs(np.linalg.det(np.array(fd['wcs']['M'])))) * 3600 * fd['downscale']
        c, s, ang, cx, cy = search_rotated(wall, fpath, fscale, tpx=80, angles=np.arange(0, 360, 6))
        pair = _Pair(wall, fpath)
        stars, structure, A, b = refine(pair, s, ang, cx, cy)
        good = stars >= 0.4 and structure >= 0.6
        Mf = np.array(fd['wcs']['M']); tf = np.array(fd['wcs']['t'])
        w = WCS(fd['wcs']['ra0'], fd['wcs']['dec0'], Mf @ (A * fd['downscale']), Mf @ (b * fd['downscale']) + tf, pair.wsize)
        rot = math.degrees(math.atan2(-A[1][0], A[0][0]))
        print(f"{'PASS' if good else 'FAIL'} {name}: search {c:.2f}, stars {stars:+.2f}, structure {structure:+.2f}, "
              f"{w.scale_arcsec():.3f}\"/px, rotated {rot:.1f}°", flush=True)
        res[name] = {'good': good, 'check': round(stars, 3), 'structure': round(structure, 3), 'how': 'picture, rotated', 'wcs': w.to_json()}
        json.dump(res, open(os.path.join(work, out_name), 'w'), indent=1)


def export(walls, work, web):
    fields = json.load(open(os.path.join(work, 'fields.json')))
    placed = json.load(open(os.path.join(work, 'walls.json')))
    info = json.load(open(os.path.join(walls, 'info.json'), encoding='utf-8'))
    od = os.path.join(web, 'data', 'roman'); os.makedirs(od, exist_ok=True)
    for f in glob.glob(os.path.join(od, '*.jpg')): os.remove(f)
    targets, images = [], []
    for name, fd in fields.items():
        w = WCS(**{k: fd['wcs'][k] for k in ('ra0', 'dec0', 'M', 't')}, size=fd['wcs']['size'])
        W, H = fd['wcs']['size']
        ra, dec = w.sky([W / 2], [H / 2])
        what, label = ABOUT[name]
        targets.append({'name': label, 'field': name, 'ra': round(float(ra[0]), 5), 'dec': round(float(dec[0]), 5),
                        'size': round(max(W, H) * w.scale_arcsec() / 3600, 4), 'what': what})
    for name, p in placed.items():
        if not p['good']:
            print('skipped (not placed confidently):', name); continue
        src = os.path.join(walls, f'Roman - {name}.jpg')
        slug = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-') + '.jpg'
        im = Image.open(src).convert('RGB')
        wdeg = im.width * math.sqrt(abs(np.linalg.det(np.array(p['wcs']['M']))))
        side = 1600 if wdeg > 0.5 else 1024
        k = min(1, side / max(im.size))
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
        # sky background to black: close-ups are processed a little differently from their fields, and with the
        # viewer's max blending any grey background would show as a box over the field
        a = np.asarray(im, np.float32)
        lo = np.percentile(a.reshape(-1, 3), 4, axis=0)
        a = np.clip((a - lo) * (255 / np.maximum(255 - lo, 1)), 0, 255)
        Image.fromarray(a.astype(np.uint8)).save(os.path.join(od, slug), quality=84)
        wc = p['wcs']
        meta = info.get(f'Roman - {name}.jpg', {})
        images.append({'title': meta.get('title', name).replace(' - ', ': ', 1), 'file': slug, 'target': ABOUT[p['field']][1],
                       'wcs': {'ra0': wc['ra0'], 'dec0': wc['dec0'], 'M': [[float(v) for v in r] for r in wc['M']], 't': [float(v) for v in wc['t']], 'size': wc['size']},
                       'widthDeg': round(wdeg, 5), 'heightDeg': round(im.height * wdeg / im.width, 5),
                       'caption': meta.get('caption', ''), 'url': meta.get('url', ''), 'credit': meta.get('credit', 'NASA, STScI, Caltech/IPAC')})
    images.sort(key=lambda i: -i['widthDeg'])
    json.dump({'targets': targets, 'images': images}, open(os.path.join(web, 'data', 'roman.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
    total = sum(os.path.getsize(f) for f in glob.glob(os.path.join(od, '*.jpg')))
    print(f'{len(targets)} targets, {len(images)} pictures, {total / 1e6:.1f} MB')


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'fields': solve_fields(sys.argv[2], sys.argv[3])
    elif cmd == 'place': place(sys.argv[2], sys.argv[3], sys.argv[4], redo_only='--redo' in sys.argv)
    elif cmd == 'verify': verify_and_fix(sys.argv[2], sys.argv[3], sys.argv[4])
    elif cmd == 'rotated': place_rotated(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5:] or None)
    elif cmd == 'rotsearch': place_rotsearch(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[6:], sys.argv[5])
    elif cmd == 'export': export(sys.argv[2], sys.argv[3], sys.argv[4])
