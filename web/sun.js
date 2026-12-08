// Sun position from the NOAA solar calculator algorithm (Meeus, "Astronomical Algorithms").
// Accurate to about 0.01 degrees for dates within a few centuries of 2000.

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

function norm360(d) { d %= 360; return d < 0 ? d + 360 : d; }
function norm180(d) { d = norm360(d); return d > 180 ? d - 360 : d; }

export function julianDay(date) { return date.getTime() / 86400000 + 2440587.5; }

// Greenwich mean sidereal time, degrees.
export function gmstDeg(date) {
  const jd = julianDay(date), T = (jd - 2451545) / 36525;
  return norm360(280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * T * T - T * T * T / 38710000);
}

// Returns { lat, lon } of the subsolar point (degrees), plus declination,
// right ascension and GMST for anything else that needs them.
export function subsolarPoint(date) {
  const jd = julianDay(date), T = (jd - 2451545) / 36525;
  const L0 = norm360(280.46646 + T * (36000.76983 + T * 0.0003032));
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const Mr = M * D2R;
  const C = Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T))
          + Math.sin(2 * Mr) * (0.019993 - 0.000101 * T)
          + Math.sin(3 * Mr) * 0.000289;
  const omega = (125.04 - 1934.136 * T) * D2R;
  const lambda = (L0 + C - 0.00569 - 0.00478 * Math.sin(omega)) * D2R;
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = (eps0 + 0.00256 * Math.cos(omega)) * D2R;
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda)) * R2D;
  const ra = norm360(Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)) * R2D);
  const gmst = gmstDeg(date);
  return { lat: decl, lon: norm180(ra - gmst), decl, ra, gmst };
}

// Earth-fixed frame used by the globe: +Y = north pole, lon 0 at +X, lon 90E at -Z.
// This matches the UV layout of three.js SphereGeometry with an equirectangular map.
export function lonLatToVec(lonDeg, latDeg) {
  const lo = lonDeg * D2R, la = latDeg * D2R;
  return [Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo)];
}

export function vecToLonLat(x, y, z) {
  const r = Math.hypot(x, y, z);
  return { lon: Math.atan2(-z, x) * R2D, lat: Math.asin(y / r) * R2D };
}

// Sunrise and sunset (UTC Date objects) for a location on the day containing `date`
// (that location's local solar day). Returns { rise, set, polar } where polar is
// 'day' or 'night' when the sun never sets or never rises.
export function sunTimes(date, latDeg, lonDeg) {
  const h0 = -0.833; // standard refraction + solar radius
  // local solar noon estimate for the UTC day nearest local noon
  const dayStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  let noon = dayStart + (12 - lonDeg / 15) * 3600000;
  if (noon - date.getTime() > 12 * 3600000) noon -= 86400000;
  if (date.getTime() - noon > 12 * 3600000) noon += 86400000;
  // refine solar noon twice using the subsolar longitude
  for (let i = 0; i < 2; i++) {
    const s = subsolarPoint(new Date(noon));
    noon += norm180(s.lon - lonDeg) / 15 * 3600000;
  }
  const s = subsolarPoint(new Date(noon));
  const la = latDeg * D2R, de = s.decl * D2R;
  const cosH = (Math.sin(h0 * D2R) - Math.sin(la) * Math.sin(de)) / (Math.cos(la) * Math.cos(de));
  if (cosH < -1) return { polar: 'day', noon: new Date(noon) };
  if (cosH > 1) return { polar: 'night', noon: new Date(noon) };
  const H = Math.acos(cosH) * R2D / 15 * 3600000;
  return { rise: new Date(noon - H), set: new Date(noon + H), noon: new Date(noon) };
}
