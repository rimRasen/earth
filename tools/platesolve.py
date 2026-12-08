"""A small plate solver: where on the sky is a picture? (numpy + Pillow only)

Finds the stars in an image, then matches triangles of stars against a reference list (2MASS from IRSA, or the
stars of an already-solved image) to get the similarity transform from pixels to the sky's tangent plane.
Used by make_roman_sky.py.
"""
import io, json, math, urllib.parse, urllib.request
import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
D2R = math.pi / 180


# ---------- stars in an image ----------
def _box(a, r, axis):
    c = np.cumsum(np.pad(a, [(r + 1, r) if i == axis else (0, 0) for i in range(a.ndim)], mode='edge'), axis=axis, dtype=np.float64)
    hi = np.take(c, np.arange(2 * r + 1, c.shape[axis]), axis=axis)
    lo = np.take(c, np.arange(0, c.shape[axis] - 2 * r - 1), axis=axis)
    return ((hi - lo) / (2 * r + 1)).astype(np.float32)


def blur(a, r):
    for _ in range(3):                      # three box blurs ~ a Gaussian
        a = _box(_box(a, r, 0), r, 1)
    return a


def find_stars(gray, n=200, fwhm_px=3.0, edge=8, min_sep=None):
    """Brightest point sources: (x, y, flux) arrays, x right and y down in pixels, brightest first."""
    g = gray.astype(np.float32)
    r1 = max(1, int(round(fwhm_px / 3))); r2 = max(r1 * 4, int(round(fwhm_px * 3)))
    dog = blur(g, r1) - blur(g, r2)          # stars stand out, smooth nebulosity doesn't
    H, W = dog.shape
    m = dog.copy()
    pk = np.ones_like(dog, dtype=bool)
    for dy in (-2, -1, 0, 1, 2):
        for dx in (-2, -1, 0, 1, 2):
            if dx or dy:
                pk &= dog >= np.roll(np.roll(dog, dy, 0), dx, 1)
    pk[:edge] = pk[-edge:] = False; pk[:, :edge] = pk[:, -edge:] = False
    noise = np.median(np.abs(dog - np.median(dog))) * 1.48 + 1e-6
    pk &= dog > 6 * noise
    # skip saturated cores (flat tops): they centroid badly
    ys, xs = np.nonzero(pk)
    v = dog[ys, xs]
    o = np.argsort(-v)[: n * 4]
    ys, xs, v = ys[o], xs[o], v[o]
    out = []
    sep = min_sep or 4 * fwhm_px
    sep2, grid = sep * sep, {}                 # keep stars apart; a grid of cells makes the check cheap
    for y, x, f in zip(ys, xs, v):
        gx, gy = int(x // sep), int(y // sep)
        if any((x - a) ** 2 + (y - b) ** 2 < sep2 for i in (-1, 0, 1) for j in (-1, 0, 1) for a, b in grid.get((gx + i, gy + j), ())):
            continue
        grid.setdefault((gx, gy), []).append((x, y))
        win = dog[y - 2:y + 3, x - 2:x + 3].clip(0)
        s = win.sum() or 1
        cy = y + (win.sum(1) * np.arange(-2, 3)).sum() / s
        cx = x + (win.sum(0) * np.arange(-2, 3)).sum() / s
        out.append((cx, cy, f))
        if len(out) >= n:
            break
    a = np.array(out, dtype=np.float64).reshape(-1, 3)
    return a[:, 0], a[:, 1], a[:, 2]


def load_gray(path, max_side=None):
    im = Image.open(path).convert('RGB')
    k = 1.0
    if max_side and max(im.size) > max_side:
        k = max_side / max(im.size)
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    a = np.asarray(im, dtype=np.float32)
    return a.mean(axis=2), k, im.size


# ---------- tangent plane ----------
def to_plane(ra, dec, ra0, dec0):
    """Gnomonic projection, degrees in and out: xi toward east, eta toward north."""
    ra, dec = np.radians(ra), np.radians(dec); ra0, dec0 = math.radians(ra0), math.radians(dec0)
    cosc = np.sin(dec0) * np.sin(dec) + np.cos(dec0) * np.cos(dec) * np.cos(ra - ra0)
    xi = np.cos(dec) * np.sin(ra - ra0) / cosc
    eta = (np.cos(dec0) * np.sin(dec) - np.sin(dec0) * np.cos(dec) * np.cos(ra - ra0)) / cosc
    return np.degrees(xi), np.degrees(eta)


def from_plane(xi, eta, ra0, dec0):
    xi, eta = np.radians(xi), np.radians(eta); ra0, dec0 = math.radians(ra0), math.radians(dec0)
    rho = np.hypot(xi, eta); c = np.arctan(rho)
    with np.errstate(invalid='ignore', divide='ignore'):
        dec = np.arcsin(np.cos(c) * np.sin(dec0) + np.where(rho > 0, eta * np.sin(c) * np.cos(dec0) / rho, 0))
        ra = ra0 + np.arctan2(xi * np.sin(c), rho * np.cos(dec0) * np.cos(c) - eta * np.sin(dec0) * np.sin(c))
    return (np.degrees(ra) + 360) % 360, np.degrees(dec)


# ---------- 2MASS ----------
def twomass(ra0, dec0, radius_deg, top=400, jmin=5.0):
    q = (f"SELECT TOP {top} ra,dec,j_m FROM fp_psc WHERE CONTAINS(POINT('ICRS',ra,dec),"
         f"CIRCLE('ICRS',{ra0:.5f},{dec0:.5f},{radius_deg:.4f}))=1 AND j_m > {jmin} ORDER BY j_m")
    url = 'https://irsa.ipac.caltech.edu/TAP/sync?' + urllib.parse.urlencode({'QUERY': q, 'FORMAT': 'csv'})
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'earth-globe-builder/1.0'}), timeout=300) as r:
        rows = r.read().decode().strip().splitlines()[1:]
    a = np.array([[float(v) for v in l.split(',')] for l in rows if l], dtype=np.float64).reshape(-1, 3)
    return a[:, 0], a[:, 1], a[:, 2]


# ---------- triangle matching ----------
def _triangles(x, y, k=5):
    P = np.stack([x, y], 1)
    d = np.hypot(P[:, None, 0] - P[None, :, 0], P[:, None, 1] - P[None, :, 1])
    nn = np.argsort(d, axis=1)[:, :k + 1]
    tris = set()
    for row in nn:
        r = list(row)
        for a in range(len(r)):
            for b in range(a + 1, len(r)):
                for c in range(b + 1, len(r)):
                    tris.add(tuple(sorted((r[a], r[b], r[c]))))
    T = np.array(sorted(tris), dtype=np.int64)
    # order each triangle's vertices by the length of the opposite side, then invariants
    p = P[T]                                           # (m, 3, 2)
    opp = np.stack([np.hypot(*(p[:, 1] - p[:, 2]).T), np.hypot(*(p[:, 0] - p[:, 2]).T), np.hypot(*(p[:, 0] - p[:, 1]).T)], 1)
    o = np.argsort(opp, axis=1)
    T = np.take_along_axis(T, o, 1); L = np.take_along_axis(opp, o, 1)
    ok = L[:, 0] > 1e-9
    inv = np.stack([L[ok, 2] / L[ok, 1], L[ok, 1] / L[ok, 0]], 1)
    return T[ok], inv


def _similarity(src, dst, allow_flip):
    """Least-squares similarity (optionally with a mirror) mapping src (n,2) to dst (n,2)."""
    best = None
    for flip in ((False, True) if allow_flip else (False,)):
        s = src * ([-1, 1] if flip else [1, 1])
        ms, md = s.mean(0), dst.mean(0)
        a, b = s - ms, dst - md
        sxx = (a * a).sum()
        if sxx <= 0: continue
        c = (a[:, 0] * b[:, 0] + a[:, 1] * b[:, 1]).sum() / sxx
        d = (a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]).sum() / sxx
        M = np.array([[c, -d], [d, c]]) @ (np.diag([-1, 1]) if flip else np.eye(2))
        t = md - M @ (src.mean(0))
        err = np.hypot(*((src @ M.T + t) - dst).T).mean()
        if best is None or err < best[2]:
            best = (M, t, err)
    return best


def match(src_xy, dst_xy, tol, allow_flip=True, scale_range=None, max_cand=4000):
    """Find the transform taking source points (pixels) onto destination points (plane).
    tol: match distance in destination units. Returns (M, t, inliers) or None."""
    Ts, Is = _triangles(*src_xy.T); Td, Id = _triangles(*dst_xy.T)
    cands = []
    for i0 in range(0, len(Is), 400):
        diff = np.abs(Is[i0:i0 + 400, None, :] - Id[None, :, :]).max(2)
        a, b = np.nonzero(diff < 0.012)
        cands += list(zip(a + i0, b, diff[a, b]))
    cands.sort(key=lambda c: c[2])
    best = None
    tried = 0
    for a, b, _ in cands[:max_cand]:
        r = _similarity(src_xy[Ts[a]], dst_xy[Td[b]], allow_flip)
        if r is None or r[2] > tol * 2: continue
        M, t, _ = r
        sc = math.sqrt(abs(np.linalg.det(M)))
        if scale_range and not (scale_range[0] <= sc <= scale_range[1]): continue
        tried += 1
        proj = src_xy @ M.T + t
        d = np.hypot(proj[:, None, 0] - dst_xy[None, :, 0], proj[:, None, 1] - dst_xy[None, :, 1])
        j = d.argmin(1); ok = d[np.arange(len(j)), j] < tol
        n = int(ok.sum())
        if best is None or n > best[0]:
            best = (n, M, t, np.nonzero(ok)[0], j[ok])
    if not best or best[0] < 6:
        return None
    # refine on all inliers, twice
    n, M, t, si, di = best
    for _ in range(2):
        M, t, _ = _similarity(src_xy[si], dst_xy[di], allow_flip)
        proj = src_xy @ M.T + t
        d = np.hypot(proj[:, None, 0] - dst_xy[None, :, 0], proj[:, None, 1] - dst_xy[None, :, 1])
        j = d.argmin(1); ok = d[np.arange(len(j)), j] < tol
        si, di = np.nonzero(ok)[0], j[ok]
    res = np.hypot(*((src_xy[si] @ M.T + t) - dst_xy[di]).T)
    return {'M': M, 't': t, 'n': len(si), 'of': len(src_xy), 'rms': float(np.sqrt((res ** 2).mean())), 'tried': tried}


class WCS:
    """pixel (x right, y down) -> sky, through a tangent plane at (ra0, dec0) with plane = M @ pixel + t (degrees)."""
    def __init__(self, ra0, dec0, M, t, size):
        self.ra0, self.dec0, self.M, self.t, self.size = ra0, dec0, np.asarray(M), np.asarray(t), size

    def sky(self, x, y):
        p = np.stack([np.atleast_1d(x), np.atleast_1d(y)], 1).astype(np.float64) @ self.M.T + self.t
        return from_plane(p[:, 0], p[:, 1], self.ra0, self.dec0)

    def scale_arcsec(self):
        return math.sqrt(abs(np.linalg.det(self.M))) * 3600

    def to_json(self):
        return {'ra0': self.ra0, 'dec0': self.dec0, 'M': self.M.tolist(), 't': self.t.tolist(), 'size': list(self.size)}
