// Satellites: every active satellite from CelesTrak's daily element sets.
// The whole swarm is moved on the graphics card with a two-body orbit plus the Earth's oblateness (J2) and
// the decay rate from the element set: good to a few kilometres around the element date, plenty for a dot.
// The space stations and Hubble use the full SGP4 model (satellite.js) for their labels, cards and passes.
import * as THREE from 'three';
import * as SAT from 'satellite.js';

const RE_72 = 6378.135, XKE = 60 / Math.sqrt(RE_72 ** 3 / 398600.8), J2_72 = 0.001082616, J4_72 = -1.65597e-6;
const RE = 6378.137, MU = 398600.4418, TAU = Math.PI * 2, D2R = Math.PI / 180, R2D = 180 / Math.PI;
const DAY = 86400000;
export const KINDS = ['Other', 'Starlink', 'OneWeb', 'Space station', 'Navigation (GPS, Galileo…)', 'Geostationary'];
const COLORS = [[0.9, 0.9, 0.92], [0.55, 0.72, 1.0], [0.55, 0.95, 1.0], [1.0, 0.7, 0.3], [0.5, 1.0, 0.62], [0.88, 0.62, 1.0]];
// brightness at 1,000 km, roughly half lit (standard magnitude); a rough guide for how easy each one is to see
const STD_MAG = [5.5, 5.0, 6.5, 0, 6.5, 7.0];
export const SPECIAL = { 25544: { label: 'ISS', mag: -1.8 }, 48274: { label: 'Tiangong', mag: -1.0 }, 20580: { label: 'Hubble', mag: 2.2 } };

function kindOf(name, norad, revPerDay, e) {
  if (SPECIAL[norad]?.label !== 'Hubble' && (SPECIAL[norad] || /^(ISS|CSS) \(/.test(name))) return 3;
  if (/^STARLINK/.test(name)) return 1;
  if (/^ONEWEB/.test(name)) return 2;
  if (/GPS|NAVSTAR|GALILEO|BEIDOU|GLONASS|IRNSS|QZS/.test(name)) return 4;
  if (revPerDay > 0.9 && revPerDay < 1.1 && e < 0.1) return 5;
  return 0;
}

// Parse three-line element sets into flat arrays.
export function parseTLE(text) {
  const L = text.split(/\r?\n/);
  const rows = [];
  for (let k = 0; k + 2 < L.length; k++) {
    if (!L[k + 1].startsWith('1 ') || !L[k + 2].startsWith('2 ')) continue;
    rows.push([L[k].trim(), L[k + 1], L[k + 2]]); k += 2;
  }
  const n = rows.length;
  const S = {
    n, names: new Array(n), norad: new Int32Array(n), kind: new Uint8Array(n),
    epoch: new Float64Array(n), nRad: new Float64Array(n), ndot: new Float64Array(n),
    M0: new Float64Array(n), O0: new Float64Array(n), w0: new Float64Array(n),
    dM: new Float64Array(n), dO: new Float64Array(n), dw: new Float64Array(n),
    a: new Float64Array(n), e: new Float64Array(n), inc: new Float64Array(n), lines: new Map(), specials: [],
  };
  rows.forEach(([name, l1, l2], i) => {
    const yy = +l1.slice(18, 20), doy = +l1.slice(20, 32);
    S.epoch[i] = Date.UTC(yy < 57 ? 2000 + yy : 1900 + yy, 0, 1) + (doy - 1) * DAY;
    const ndot2 = +l1.slice(33, 43);                              // half the first derivative of mean motion, rev/day²
    const inc = +l2.slice(8, 16) * D2R, O = +l2.slice(17, 25) * D2R, e = +('0.' + l2.slice(26, 33).trim());
    const w = +l2.slice(34, 42) * D2R, M = +l2.slice(43, 51) * D2R, rev = +l2.slice(52, 63), norad = +l2.slice(2, 7);
    // as SGP4 does (Hoots & Roehrich, Spacetrack Report 3, WGS-72 constants): recover the Brouwer mean motion
    // from the element set's Kozai one, then the secular rates of the mean anomaly, node and perigee
    const ci = Math.cos(inc), c2 = ci * ci, c4 = c2 * c2, om = 1 - e * e, rt = Math.sqrt(om);
    let no = rev * TAU / 1440;                                    // rad/min
    const ak = (XKE / no) ** (2 / 3), d1 = 0.75 * J2_72 * (3 * c2 - 1) / (rt * om);
    let del = d1 / (ak * ak);
    const adel = ak * (1 - del * del - del * (1 / 3 + 134 * del * del / 81));
    del = d1 / (adel * adel); no /= 1 + del;
    const ao = (XKE / no) ** (2 / 3), pinv = 1 / (ao * ao * om * om);
    const t1 = 1.5 * J2_72 * pinv * no, t2 = 0.5 * t1 * J2_72 * pinv, t3 = -0.46875 * J4_72 * pinv * pinv * no;
    const mdot = no + 0.5 * t1 * rt * (3 * c2 - 1) + 0.0625 * t2 * rt * (13 - 78 * c2 + 137 * c4);
    const wdot = -0.5 * t1 * (1 - 5 * c2) + 0.0625 * t2 * (7 - 114 * c2 + 395 * c4) + t3 * (3 - 36 * c2 + 49 * c4);
    const Odot = -t1 * ci + (0.5 * t2 * (4 - 19 * c2) + 2 * t3 * (3 - 7 * c2)) * ci;
    S.names[i] = name; S.norad[i] = norad; S.kind[i] = kindOf(name, norad, rev, e);
    S.nRad[i] = no / 60; S.ndot[i] = ndot2 * TAU / 86400 / 86400; S.M0[i] = M; S.O0[i] = O; S.w0[i] = w;
    S.dM[i] = (mdot - no) / 60; S.dO[i] = Odot / 60; S.dw[i] = wdot / 60;
    S.a[i] = ao * RE_72; S.e[i] = e; S.inc[i] = inc;
    if (SPECIAL[norad]) {
      S.lines.set(norad, [l1, l2]);
      S.specials.push({ i, norad, ...SPECIAL[norad], satrec: SAT.twoline2satrec(l1, l2) });
    }
  });
  return S;
}

const mod = x => x - TAU * Math.floor(x / TAU);
// Orbital elements that pass exactly through an SGP4 state (TEME position km, velocity km/s): used so the stations' dots
// sit exactly where SGP4 puts them, with the same shader as everything else.
function elementsFromState(r, v) {
  const mu = 398600.8, rr = Math.hypot(r.x, r.y, r.z), vv = Math.hypot(v.x, v.y, v.z), rv = r.x * v.x + r.y * v.y + r.z * v.z;
  const h = [r.y * v.z - r.z * v.y, r.z * v.x - r.x * v.z, r.x * v.y - r.y * v.x], hh = Math.hypot(...h);
  const nv = [-h[1], h[0], 0], nn = Math.hypot(nv[0], nv[1]) || 1e-12;
  const k = vv * vv - mu / rr, ev = [(k * r.x - rv * v.x) / mu, (k * r.y - rv * v.y) / mu, (k * r.z - rv * v.z) / mu];
  const e = Math.hypot(...ev), a = 1 / (2 / rr - vv * vv / mu), inc = Math.acos(h[2] / hh);
  const O = Math.atan2(nv[1], nv[0]);
  let w = Math.acos(Math.max(-1, Math.min(1, (nv[0] * ev[0] + nv[1] * ev[1]) / (nn * e)))); if (ev[2] < 0) w = TAU - w;
  let nu = Math.acos(Math.max(-1, Math.min(1, (ev[0] * r.x + ev[1] * r.y + ev[2] * r.z) / (e * rr)))); if (rv < 0) nu = TAU - nu;
  const E = 2 * Math.atan(Math.sqrt((1 - e) / (1 + e)) * Math.tan(nu / 2));
  return { a, e, inc, O: mod(O), w: mod(w), M: mod(E - e * Math.sin(E)) };
}
// mean anomaly, node and perigee at time t, for satellite i
function anglesAt(S, i, t) {
  const dt = (t - S.epoch[i]) / 1000;
  return [mod(S.M0[i] + (S.nRad[i] + S.dM[i]) * dt + S.ndot[i] * dt * dt), mod(S.O0[i] + S.dO[i] * dt), mod(S.w0[i] + S.dw[i] * dt)];
}
// Earth-fixed position (km; x toward longitude 0, z north) of satellite i at time t, same maths as the shader
export function ecefOf(S, i, t, gmstRad) {
  const [M, O, w] = anglesAt(S, i, t), e = S.e[i], a = S.a[i], inc = S.inc[i];
  let E = M + e * Math.sin(M);
  for (let k = 0; k < 6; k++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  const xp = a * (Math.cos(E) - e), yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const cO = Math.cos(O), sO = Math.sin(O), cw = Math.cos(w), sw = Math.sin(w), ci = Math.cos(inc), si = Math.sin(inc);
  const x = xp * (cO * cw - sO * sw * ci) + yp * (-cO * sw - sO * cw * ci);
  const y = xp * (sO * cw + cO * sw * ci) + yp * (-sO * sw + cO * cw * ci);
  const z = xp * (sw * si) + yp * (cw * si);
  const cg = Math.cos(gmstRad), sg = Math.sin(gmstRad);
  return [cg * x + sg * y, -sg * x + cg * y, z];
}

const SAT_GLSL = /* glsl */`
  attribute vec3 orb;    // semi-major axis (km), eccentricity, inclination
  attribute vec3 ang;    // mean anomaly, ascending node, argument of perigee at the current time
  attribute float kind, stdMag;
  uniform float gmst;
  vec3 satEcef() {
    float e = orb.y, M = ang.x, E = M + e * sin(M);
    for (int k = 0; k < 5; k++) E -= (E - e * sin(E) - M) / (1.0 - e * cos(E));
    float xp = orb.x * (cos(E) - e), yp = orb.x * sqrt(1.0 - e * e) * sin(E);
    float cO = cos(ang.y), sO = sin(ang.y), cw = cos(ang.z), sw = sin(ang.z), ci = cos(orb.z), si = sin(orb.z);
    vec3 r = xp * vec3(cO * cw - sO * sw * ci, sO * cw + cO * sw * ci, sw * si) + yp * vec3(-cO * sw - sO * cw * ci, -sO * sw + cO * cw * ci, cw * si);
    float cg = cos(gmst), sg = sin(gmst);
    return vec3(cg * r.x + sg * r.y, -sg * r.x + cg * r.y, r.z);
  }
  // in the Earth's shadow? (cylinder; sunE is the Sun's direction in the same Earth-fixed frame)
  float sunlit(vec3 p, vec3 sunE) { float d = dot(p, sunE); return (d < 0.0 && length(p - d * sunE) < ${RE.toFixed(3)}) ? 0.0 : 1.0; }
  vec3 kindColor(float k) {
    ${COLORS.map((c, i) => `if (k < ${i}.5) return vec3(${c.map(v => v.toFixed(2)).join(', ')});`).join('\n    ')}
    return vec3(1.0);
  }`;

export function makeSatellites(S, pixelRatio) {
  const n = S.n;
  const geo = new THREE.BufferGeometry();
  const orb = new Float32Array(n * 3), kind = new Float32Array(n), stdMag = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    orb.set([S.a[i], S.e[i], S.inc[i]], i * 3); kind[i] = S.kind[i];
    stdMag[i] = SPECIAL[S.norad[i]]?.mag ?? STD_MAG[S.kind[i]];
  }
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));   // unused; the shader places them
  geo.setAttribute('orb', new THREE.BufferAttribute(orb, 3));
  geo.setAttribute('ang', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('kind', new THREE.BufferAttribute(kind, 1));
  geo.setAttribute('stdMag', new THREE.BufferAttribute(stdMag, 1));
  const ang = geo.attributes.ang;
  let lastT = NaN;
  function update(t) {                       // move everything to time t (ms)
    if (t === lastT) return false;
    lastT = t;
    const A = ang.array;
    for (let i = 0; i < n; i++) {
      const dt = (t - S.epoch[i]) / 1000;
      A[i * 3] = mod(S.M0[i] + (S.nRad[i] + S.dM[i]) * dt + S.ndot[i] * dt * dt);
      A[i * 3 + 1] = mod(S.O0[i] + S.dO[i] * dt);
      A[i * 3 + 2] = mod(S.w0[i] + S.dw[i] * dt);
    }
    const O3 = geo.attributes.orb.array;
    for (const sp of S.specials) {
      const pv = SAT.propagate(sp.satrec, new Date(t));
      if (!pv || !pv.position) continue;
      const k = elementsFromState(pv.position, pv.velocity), i = sp.i;
      O3[i * 3] = k.a; O3[i * 3 + 1] = k.e; O3[i * 3 + 2] = k.inc;
      A[i * 3] = k.M; A[i * 3 + 1] = k.O; A[i * 3 + 2] = k.w;
    }
    geo.attributes.orb.needsUpdate = true;
    ang.needsUpdate = true;
    return true;
  }

  // around the globe (Earth radii, the app's frame: +Y north, longitude 0 at +X, 90°E at -Z)
  const globeU = { gmst: { value: 0 }, sunApp: { value: new THREE.Vector3(1, 0, 0) }, pr: { value: pixelRatio }, opacity: { value: 1 } };
  const globe = new THREE.Points(geo, new THREE.ShaderMaterial({
    uniforms: globeU,
    vertexShader: SAT_GLSL + /* glsl */`
      uniform vec3 sunApp; uniform float pr;
      varying vec3 vC; varying float vA;
      void main() {
        vec3 p = satEcef() / ${RE.toFixed(3)};
        vec3 q = vec3(p.x, p.z, -p.y);
        float lit = sunlit(q * ${RE.toFixed(3)}, sunApp);
        vC = kindColor(kind);
        bool station = kind > 2.5 && kind < 3.5, high = kind > 3.5;      // navigation and geostationary: far out, so a bit bolder
        vA = (station ? 1.0 : high ? 0.9 : 0.5) * mix(0.25, 1.0, lit);
        gl_PointSize = pr * (station ? 5.0 : high ? 2.3 : 1.7);
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(q, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float opacity; varying vec3 vC; varying float vA;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = 1.0 - smoothstep(0.55, 1.0, d);
        gl_FragColor = vec4(vC, a * vA * opacity);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false,
  }));
  globe.frustumCulled = false; globe.renderOrder = 4;

  // in the sky above an observer: only the ones still in sunlight while the observer's sky is dark enough
  const skyU = {
    gmst: globeU.gmst, sunE: { value: new THREE.Vector3(1, 0, 0) }, obs: { value: new THREE.Vector3() },
    east: { value: new THREE.Vector3() }, north: { value: new THREE.Vector3() }, up: { value: new THREE.Vector3() },
    pr: { value: pixelRatio }, lim: { value: 6 }, groundOn: { value: 1 }, atmoOn: { value: 1 }, R: { value: 90 },
  };
  const sky = new THREE.Points(geo, new THREE.ShaderMaterial({
    uniforms: skyU,
    vertexShader: SAT_GLSL + /* glsl */`
      uniform vec3 sunE, obs, east, north, up; uniform float pr, lim, groundOn, atmoOn, R;
      varying vec3 vC; varying float vA;
      void main() {
        vec3 p = satEcef(), d = p - obs;
        float range = length(d);
        vec3 l = vec3(dot(d, east), dot(d, up), -dot(d, north)) / range;   // this view's frame: x east, y up, z south
        float altDeg = degrees(asin(clamp(l.y, -1.0, 1.0)));
        float X = 1.0 / (max(l.y, 0.0) + 0.50572 * pow(max(altDeg, 0.0) + 6.07995, -1.6364));
        float m = stdMag + 5.0 * log(range / 1000.0) / log(10.0) + atmoOn * 0.25 * (X - 1.0);
        float b = lim + 0.8 - m;          // a little generous: they're easy to pick out once you know they move
        vA = sunlit(p, sunE) * smoothstep(-0.4, 0.8, b) * ((groundOn > 0.5 && l.y < 0.0) ? 0.0 : 1.0);
        vC = mix(vec3(1.0, 0.97, 0.9), kindColor(kind), 0.75) * clamp(0.45 + 0.16 * b, 0.0, 1.4);   // tinted, so they stand out from stars
        gl_PointSize = pr * clamp(2.4 + 0.9 * b, 2.4, 9.0);
        gl_Position = projectionMatrix * viewMatrix * vec4(l * R, 1.0);
        if (vA <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vC; varying float vA;
      void main() {
        vec2 q = gl_PointCoord - 0.5; float r2 = dot(q, q) * 4.0;
        gl_FragColor = vec4(vC * (exp(-r2 * 5.0) + 0.2 * exp(-r2 * 1.6)) * vA, 1.0);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  sky.frustumCulled = false; sky.renderOrder = 3;

  return { S, geo, globe, sky, globeU, skyU, update };
}

// ---------- observer geometry (WGS84) ----------
export function observerFrame(latDeg, lonDeg) {
  const f = latDeg * D2R, l = lonDeg * D2R, e2 = 6.69437999014e-3;
  const N = RE / Math.sqrt(1 - e2 * Math.sin(f) ** 2);
  return {
    obs: [N * Math.cos(f) * Math.cos(l), N * Math.cos(f) * Math.sin(l), N * (1 - e2) * Math.sin(f)],
    east: [-Math.sin(l), Math.cos(l), 0],
    north: [-Math.sin(f) * Math.cos(l), -Math.sin(f) * Math.sin(l), Math.cos(f)],
    up: [Math.cos(f) * Math.cos(l), Math.cos(f) * Math.sin(l), Math.sin(f)],
  };
}
// Sun direction in the Earth-fixed frame from the sub-solar point
export const sunEcef = (lat, lon) => [Math.cos(lat * D2R) * Math.cos(lon * D2R), Math.cos(lat * D2R) * Math.sin(lon * D2R), Math.sin(lat * D2R)];
const inShadow = (p, s) => { const d = p[0] * s[0] + p[1] * s[1] + p[2] * s[2]; return d < 0 && Math.hypot(p[0] - d * s[0], p[1] - d * s[1], p[2] - d * s[2]) < RE; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// precise Earth-fixed position (km) from SGP4, or null if the elements have decayed
export function preciseEcef(satrec, date) {
  const pv = SAT.propagate(satrec, date);
  if (!pv || !pv.position) return null;
  const g = SAT.gstime(date), p = SAT.eciToEcf(pv.position, g);
  return [p.x, p.y, p.z];
}

// Details for the card. i: index; date: Date; gmstRad; sunE: Sun direction (Earth-fixed); fr: observer frame or null
export function describeSat(S, i, date, gmstRad, sunE, fr) {
  const sp = S.specials.find(s => s.i === i);
  const p = (sp && preciseEcef(sp.satrec, date)) || ecefOf(S, i, date.getTime(), gmstRad);
  const r = Math.hypot(...p), alt = r - RE, v = Math.sqrt(MU * (2 / r - 1 / S.a[i]));
  const period = TAU / S.nRad[i] / 60;
  const lat = Math.asin(p[2] / r) * R2D, lon = Math.atan2(p[1], p[0]) * R2D;
  const out = {
    name: sp ? `${sp.label} · ${S.names[i]}` : S.names[i], norad: S.norad[i], kind: KINDS[S.kind[i]],
    altKm: alt, speed: v, period, inc: S.inc[i] * R2D, lat, lon, lit: !inShadow(p, sunE),
    ageDays: (date - S.epoch[i]) / DAY, special: sp || null,
  };
  if (fr) {
    const d = [p[0] - fr.obs[0], p[1] - fr.obs[1], p[2] - fr.obs[2]], range = Math.hypot(...d);
    const e = dot(d, fr.east) / range, u = dot(d, fr.up) / range, nn = dot(d, fr.north) / range;
    out.elev = Math.asin(u) * R2D; out.az = (Math.atan2(e, nn) * R2D + 360) % 360; out.range = range;
    out.mag = (sp?.mag ?? STD_MAG[S.kind[i]]) + 5 * Math.log10(range / 1000);
  }
  return out;
}

// Visible passes of a satellite over an observer: above 10°, in sunlight, with the observer's sky dark (Sun below -6°).
// sunAt(date) -> Sun direction in the Earth-fixed frame. Steps of 20 s; times good to about that.
export function findPasses(satrec, mag, lat, lon, from, hours, sunAt) {
  const fr = observerFrame(lat, lon), out = [];
  const step = 20000, end = +from + hours * 3600000;
  let cur = null;
  for (let t = +from; t <= end; t += step) {
    const date = new Date(t), p = preciseEcef(satrec, date);
    if (!p) break;
    const d = [p[0] - fr.obs[0], p[1] - fr.obs[1], p[2] - fr.obs[2]], range = Math.hypot(...d);
    const elev = Math.asin(dot(d, fr.up) / range) * R2D;
    if (elev < 10) { if (cur) { if (cur.visible) out.push(cur); cur = null; } continue; }
    const az = (Math.atan2(dot(d, fr.east), dot(d, fr.north)) * R2D + 360) % 360;
    const s = sunAt(date), sunAlt = Math.asin(dot(s, fr.up)) * R2D;
    const vis = sunAlt < -6 && !inShadow(p, s);
    if (!cur) cur = { start: date, startAz: az, maxElev: elev, maxAt: date, maxAz: az, end: date, endAz: az, visible: false, mag: 99 };
    cur.end = date; cur.endAz = az;
    if (elev > cur.maxElev) { cur.maxElev = elev; cur.maxAt = date; cur.maxAz = az; }
    if (vis) { cur.visible = true; cur.mag = Math.min(cur.mag, mag + 5 * Math.log10(range / 1000)); if (!cur.visStart) { cur.visStart = date; cur.visStartAz = az; } cur.visEnd = date; }
  }
  if (cur?.visible) out.push(cur);
  return out;
}

// Path of a satellite (Earth-fixed, km) over the next `minutes`, for drawing its orbit on the globe
export function track(satrec, from, minutes, stepSec = 30) {
  const pts = [];
  for (let s = 0; s <= minutes * 60; s += stepSec) { const p = preciseEcef(satrec, new Date(+from + s * 1000)); if (p) pts.push(p); }
  return pts;
}

export { RE };
