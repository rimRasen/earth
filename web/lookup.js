// Look Up: the sky above one place on Earth, at the app's current (or chosen) time.
// World frame here is the observer's horizon: +Y up (zenith), -Z north, +X east.
// Everything fixed to the stars lives in `celestial`, a group in J2000 equatorial coordinates (EQJ)
// whose matrix (from astronomy-engine) turns the sky for the time and place.
import * as THREE from 'three';
import * as A from 'astronomy-engine';

const R = 100;                         // radius of the sky sphere
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const AU_KM = 149597870.7;
const eqj = (raDeg, decDeg) => {
  const ra = raDeg * D2R, de = decDeg * D2R;
  return new THREE.Vector3(Math.cos(de) * Math.cos(ra), Math.cos(de) * Math.sin(ra), Math.sin(de));
};
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const compassName = az => COMPASS[Math.round(((az % 360) + 360) % 360 / 45) % 8];
const FULL_DIR = { N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest' };

// major meteor showers: active window and peak (month, day), radiant (J2000 degrees), zenithal hourly rate
const SHOWERS = [
  { name: 'Quadrantids', from: [12, 28], to: [1, 12], peak: [1, 3], ra: 230, dec: 49, zhr: 110 },
  { name: 'Lyrids', from: [4, 14], to: [4, 30], peak: [4, 22], ra: 271, dec: 34, zhr: 18 },
  { name: 'Eta Aquariids', from: [4, 19], to: [5, 28], peak: [5, 6], ra: 338, dec: -1, zhr: 50 },
  { name: 'Southern Delta Aquariids', from: [7, 12], to: [8, 23], peak: [7, 30], ra: 340, dec: -16, zhr: 25 },
  { name: 'Perseids', from: [7, 17], to: [8, 24], peak: [8, 12], ra: 48, dec: 58, zhr: 100 },
  { name: 'Orionids', from: [10, 2], to: [11, 7], peak: [10, 21], ra: 95, dec: 16, zhr: 20 },
  { name: 'Leonids', from: [11, 6], to: [11, 30], peak: [11, 17], ra: 152, dec: 22, zhr: 15 },
  { name: 'Geminids', from: [12, 4], to: [12, 20], peak: [12, 14], ra: 112, dec: 33, zhr: 150 },
  { name: 'Ursids', from: [12, 17], to: [12, 26], peak: [12, 22], ra: 217, dec: 76, zhr: 10 },
];

const PLANETS = [
  { body: 'Mercury', color: [1.0, 0.92, 0.82] }, { body: 'Venus', color: [1.0, 0.98, 0.9] },
  { body: 'Mars', color: [1.0, 0.66, 0.45] }, { body: 'Jupiter', color: [1.0, 0.95, 0.85] },
  { body: 'Saturn', color: [1.0, 0.9, 0.7] }, { body: 'Uranus', color: [0.75, 0.95, 1.0] },
  { body: 'Neptune', color: [0.6, 0.75, 1.0] },
];

function bvToRgb(bv) {
  bv = Math.max(-0.4, Math.min(2.0, bv));
  if (bv < 0.0) return [0.62 + 0.38 * (bv + 0.4) / 0.4, 0.72 + 0.28 * (bv + 0.4) / 0.4, 1.0];
  if (bv < 0.4) return [1.0, 1.0 - 0.06 * bv / 0.4, 1.0 - 0.22 * bv / 0.4];
  if (bv < 1.6) { const t = (bv - 0.4) / 1.2; return [1.0, 0.94 - 0.34 * t, 0.78 - 0.55 * t]; }
  return [1.0, 0.58, 0.22];
}

// ---------- shaders ----------
// Point lights in the sky (stars and planets): size and brightness from magnitude against the
// current limiting magnitude; dimmed and reddened near the horizon by the air.
const pointMat = u => new THREE.ShaderMaterial({
  uniforms: u,
  vertexShader: /* glsl */`
    attribute float mag; attribute vec3 color;
    uniform float lim, pr, groundOn, atmoOn, gain;
    varying vec3 vC; varying float vA;
    void main() {
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vec3 d = normalize(wp.xyz);
      float altDeg = degrees(asin(clamp(d.y, -1.0, 1.0)));
      float X = 1.0 / (max(d.y, 0.0) + 0.50572 * pow(max(altDeg, 0.0) + 6.07995, -1.6364));   // airmass
      float m = mag + atmoOn * 0.25 * (X - 1.0);
      float b = lim - m;
      vA = smoothstep(-0.4, 0.8, b) * ((groundOn > 0.5 && d.y < -0.001) ? 0.0 : 1.0);
      vC = color * exp(-atmoOn * vec3(0.03, 0.07, 0.17) * (X - 1.0)) * clamp(0.32 + 0.16 * b, 0.0, 1.5) * gain;
      gl_PointSize = pr * clamp(1.7 + 0.95 * b, 1.7, 13.0);
      gl_Position = projectionMatrix * viewMatrix * wp;
      if (vA <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    }`,
  fragmentShader: /* glsl */`
    varying vec3 vC; varying float vA;
    void main() {
      vec2 p = gl_PointCoord - 0.5;
      float r2 = dot(p, p) * 4.0;
      float a = exp(-r2 * 5.0) + 0.25 * exp(-r2 * 1.6);
      gl_FragColor = vec4(vC * a * vA, 1.0);
      #include <colorspace_fragment>
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});

// Daylight and twilight sky: single scattering (Rayleigh + Mie) through a spherical atmosphere,
// integrated per vertex on a dense dome; the phase functions are applied per pixel so the glow
// around the Sun stays sharp. Points in the Earth's shadow are skipped, which gives real twilight.
const DOME_VS = /* glsl */`
  uniform vec3 sunDir;
  uniform float pathCap;
  varying vec3 vDir, vR, vM;
  const vec3 bO = vec3(0.65e-6, 1.881e-6, 0.085e-6);   // ozone: absorbs orange, keeps the twilight zenith blue
  float ozone(float h) { return max(0.0, 1.0 - abs(h - 25e3) / 15e3); }
  const float Re = 6360e3, Ra = 6460e3, HR = 7994.0, HM = 1200.0;
  const vec3 bR = vec3(5.8e-6, 13.5e-6, 33.1e-6);
  const float bM = 10e-6;
  vec2 rsi(vec3 o, vec3 d, float r) {
    float b = dot(o, d), c = dot(o, o) - r * r, h = b * b - c;
    if (h < 0.0) return vec2(1e9, -1e9);
    h = sqrt(h); return vec2(-b - h, -b + h);
  }
  void main() {
    vec3 dir = normalize(position);
    vDir = dir;
    vec3 sd = dir.y < 0.0 ? normalize(vec3(dir.x, 0.0015, dir.z)) : dir;   // below the horizon: the horizon's own colour
    vec3 o = vec3(0.0, Re + 2.0, 0.0);
    float tmax = min(rsi(o, sd, Ra).y, pathCap);       // by day, haze limits how far you see along the horizon
    vec2 g = rsi(o, sd, Re); if (g.x > 0.0 && g.y > 0.0) tmax = min(tmax, g.x);
    const int N = 24, NL = 8;
    float ds = tmax / float(N), odR = 0.0, odM = 0.0, odO = 0.0;
    vec3 sumR = vec3(0.0), sumM = vec3(0.0);
    for (int i = 0; i < N; i++) {
      vec3 p = o + sd * (ds * (float(i) + 0.5));
      float h = length(p) - Re;
      float hr = exp(-h / HR) * ds, hm = exp(-h / HM) * ds;
      odR += hr; odM += hm; odO += ozone(h) * ds;
      vec2 sh = rsi(p, sunDir, Re);
      if (sh.x > 0.0 && sh.y > 0.0) continue;                 // in the Earth's shadow
      float tl = rsi(p, sunDir, Ra).y, dl = tl / float(NL), lR = 0.0, lM = 0.0, lO = 0.0;
      for (int j = 0; j < NL; j++) {
        float hq = length(p + sunDir * (dl * (float(j) + 0.5))) - Re;
        lR += exp(-hq / HR) * dl; lM += exp(-hq / HM) * dl; lO += ozone(hq) * dl;
      }
      vec3 att = exp(-(bR * (odR + lR) + bM * 1.1 * (odM + lM) + bO * (odO + lO)));
      sumR += hr * att; sumM += hm * att;
    }
    vR = sumR * bR; vM = sumM * bM;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
  }`;
const DOME_FS = /* glsl */`
  uniform vec3 sunDir, moonDir;
  uniform float exposure, moonSky, groundOn, nightK, fill;
  varying vec3 vDir, vR, vM;
  void main() {
    vec3 d = normalize(vDir);
    float mu = dot(d, sunDir);
    float pR = 0.0596831 * (1.0 + mu * mu);
    const float g = 0.76;
    float pM = 0.1193662 * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
    vec3 sky = 22.0 * (pR * vR + pM * vM);
    // twilight: light scattered more than once keeps the sky glowing after single scattering fades;
    // strongest low in the sky on the Sun's side
    float up = max(d.y, 0.0);
    vec2 hs = normalize(sunDir.xz + 1e-5), hd = normalize(d.xz + 1e-5);
    float sunward = 0.5 + 0.5 * dot(hs, hd);
    float lobe = sunward * sunward * exp(-up * 5.0);
    float dep = degrees(asin(clamp(-sunDir.y, -1.0, 1.0)));
    sky += fill * (vec3(0.32, 0.5, 1.0) * (0.55 + 3.0 * smoothstep(4.0, 10.0, dep)) + vec3(1.0, 0.62, 0.32) * 2.2 * lobe);
    vec3 col = 1.0 - exp(-exposure * sky);
    col += vec3(0.018, 0.032, 0.08) * smoothstep(3.0, 7.0, dep) * (1.0 - smoothstep(10.0, 16.0, dep)) * (1.0 - 0.4 * up) * nightK;   // deep blue of nautical twilight
    // night: faint airglow, brighter toward the horizon, plus a blue glow when the Moon is up
    col += nightK * (vec3(0.005, 0.0075, 0.015) + vec3(0.012, 0.016, 0.026) * pow(1.0 - up, 8.0));
    float mm = max(dot(d, moonDir), 0.0);
    col += moonSky * vec3(0.05, 0.085, 0.16) * (0.55 + 0.45 * (1.0 - up) + 0.6 * pow(mm, 8.0));
    float a = 1.0;
    if (d.y < 0.0) {
      if (groundOn < 0.5) discard;
      // ground: dark, lit by the sky, fading into haze at the horizon
      vec3 ground = mix(vec3(dot(col, vec3(0.3, 0.55, 0.15))), col, 0.45) * vec3(0.42, 0.40, 0.34) * 0.22 + vec3(0.002, 0.0025, 0.003);
      col = mix(col, ground, smoothstep(0.0, 0.035, -d.y));
    }
    gl_FragColor = vec4(col, a);
  }`;

function interp(x, table) {           // table sorted by descending x
  if (x >= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) if (x >= table[i][0]) {
    const [x0, y0] = table[i - 1], [x1, y1] = table[i];
    return y1 + (y0 - y1) * (x - x1) / (x0 - x1);
  }
  return table[table.length - 1][1];
}
// by day haze limits how far you see along the horizon; in twilight the far, still-sunlit air lights the horizon
const pathCapFor = sunAltDeg => 120e3 + 1.5e6 * THREE.MathUtils.smoothstep(-sunAltDeg, -1, 3);
// Sky brightness in one direction, in the vertical plane through the Sun: the same scattering as the
// dome shader, used to set the exposure.
const lumCache = new Map();
function skyLum(viewAltDeg, sunAltDeg) {
  const key = viewAltDeg + ':' + Math.round(sunAltDeg * 10);
  if (lumCache.has(key)) return lumCache.get(key);
  const Re = 6360e3, Ra = 6460e3, HR = 7994, HM = 1200, bR = [5.8e-6, 13.5e-6, 33.1e-6], bM = 10e-6, bO = [0.65e-6, 1.881e-6, 0.085e-6];
  const oz = h => Math.max(0, 1 - Math.abs(h - 25e3) / 15e3);
  const a = Math.round(sunAltDeg * 10) / 10 * D2R, L = [Math.cos(a), Math.sin(a)];
  const va = viewAltDeg * D2R, V = [Math.cos(va), Math.sin(va)];
  const rsi = (ox, oy, dx, dy, r) => { const b = ox * dx + oy * dy, c = ox * ox + oy * oy - r * r, h = b * b - c; return h < 0 ? null : [-b - Math.sqrt(h), -b + Math.sqrt(h)]; };
  const y0 = Re + 2, tmax = Math.min(rsi(0, y0, V[0], V[1], Ra)[1], pathCapFor(sunAltDeg));
  const N = 24, NL = 8, ds = tmax / N;
  let odR = 0, odM = 0, odO = 0; const sR = [0, 0, 0], sM = [0, 0, 0];
  for (let i = 0; i < N; i++) {
    const px = V[0] * ds * (i + 0.5), py = y0 + V[1] * ds * (i + 0.5), h = Math.hypot(px, py) - Re;
    const hr = Math.exp(-h / HR) * ds, hm = Math.exp(-h / HM) * ds;
    odR += hr; odM += hm; odO += oz(h) * ds;
    const sh = rsi(px, py, L[0], L[1], Re);
    if (sh && sh[0] > 0 && sh[1] > 0) continue;                 // in the Earth's shadow
    const tl = rsi(px, py, L[0], L[1], Ra)[1], dl = tl / NL;
    let lR = 0, lM = 0, lO = 0;
    for (let j = 0; j < NL; j++) {
      const t = dl * (j + 0.5), hq = Math.hypot(px + L[0] * t, py + L[1] * t) - Re;
      lR += Math.exp(-hq / HR) * dl; lM += Math.exp(-hq / HM) * dl; lO += oz(hq) * dl;
    }
    for (let k = 0; k < 3; k++) {
      const att = Math.exp(-(bR[k] * (odR + lR) + bM * 1.1 * (odM + lM) + bO[k] * (odO + lO)));
      sR[k] += hr * att; sM[k] += hm * att;
    }
  }
  const mu = V[0] * L[0] + V[1] * L[1], g = 0.76;
  const pR = 0.0596831 * (1 + mu * mu), pM = 0.1193662 * ((1 - g * g) * (1 + mu * mu)) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));
  const rgb = [0, 1, 2].map(k => 22 * (pR * sR[k] * bR[k] + pM * sM[k] * bM));
  const v = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  lumCache.set(key, v);
  return v;
}

// ---------- the view ----------
export function createSky({ renderer, onDirty }) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.5, 1000);
  camera.rotation.order = 'YXZ';
  const celestial = new THREE.Group();
  celestial.matrixAutoUpdate = false;
  scene.add(celestial);

  const S = {
    active: false, ready: false, lat: 0, lon: 0, title: '',
    az: 180, alt: 25, fov: 70,
    atmo: true, ground: true, lines: true, names: true, milky: true, roman: true,
    sunAlt: 0, moonAlt: 0, date: new Date(),
    bodies: [],                // { name, kind, local: Vector3 (EQJ unit), mag, ... } for picking and labels
    tilt: null,                // the opening tilt-up animation
  };
  const dirty = () => onDirty();

  // dome
  const domeU = {
    sunDir: { value: new THREE.Vector3(0, 1, 0) }, moonDir: { value: new THREE.Vector3(0, -1, 0) },
    pathCap: { value: 120e3 }, exposure: { value: 1 }, moonSky: { value: 0 }, groundOn: { value: 1 }, nightK: { value: 1 }, fill: { value: 0 },
  };
  const dome = new THREE.Mesh(new THREE.SphereGeometry(R * 1.2, 160, 180),
    new THREE.ShaderMaterial({ uniforms: domeU, vertexShader: DOME_VS, fragmentShader: DOME_FS, side: THREE.BackSide, depthWrite: false }));
  dome.renderOrder = -10;
  scene.add(dome);
  // plain dark backdrop below the horizon when the atmosphere is switched off but the ground is on
  const groundOnly = new THREE.Mesh(new THREE.SphereGeometry(R * 1.19, 64, 32, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x07090b, side: THREE.BackSide, depthWrite: false }));
  groundOnly.renderOrder = -9;
  scene.add(groundOnly);

  // stars, planets
  const pr = renderer.getPixelRatio();
  const ptU = { lim: { value: 6.5 }, pr: { value: pr }, groundOn: { value: 1 }, atmoOn: { value: 1 }, gain: { value: 1 } };
  let stars = null;
  const planetGeo = new THREE.BufferGeometry();
  planetGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(PLANETS.length * 3), 3));
  planetGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(PLANETS.flatMap(p => p.color)), 3));
  planetGeo.setAttribute('mag', new THREE.BufferAttribute(new Float32Array(PLANETS.length), 1));
  const planetU = { ...ptU, gain: { value: 1.25 } };
  const planets = new THREE.Points(planetGeo, pointMat(planetU));
  planets.frustumCulled = false; planets.renderOrder = 3;
  celestial.add(planets);

  // constellation figures
  const lineU = { opacity: { value: 0.3 }, groundOn: ptU.groundOn };
  const lineMat = new THREE.ShaderMaterial({
    uniforms: lineU,
    vertexShader: /* glsl */`
      varying float vY;
      void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vY = normalize(wp.xyz).y; gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: /* glsl */`
      uniform float opacity, groundOn; varying float vY;
      void main() { if (groundOn > 0.5 && vY < 0.0) discard; gl_FragColor = vec4(vec3(0.45, 0.62, 0.95) * opacity, 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  let lines = null;

  // Milky Way: a soft glow from a brightness map in RA/Dec, visible only under a dark sky
  const mwU = { map: { value: null }, k: { value: 0 }, groundOn: ptU.groundOn, atmoOn: ptU.atmoOn };
  const milky = new THREE.Mesh(new THREE.SphereGeometry(R * 0.995, 96, 48), new THREE.ShaderMaterial({
    uniforms: mwU,
    vertexShader: /* glsl */`
      varying vec3 vL, vW;
      void main() { vL = position; vec4 wp = modelMatrix * vec4(position, 1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: /* glsl */`
      uniform sampler2D map; uniform float k, groundOn, atmoOn; varying vec3 vL, vW;
      void main() {
        vec3 d = normalize(vL), w = normalize(vW);
        if (groundOn > 0.5 && w.y < 0.0) discard;
        vec2 uv = vec2(fract(atan(d.y, d.x) / 6.28318530718 + 1.0), asin(clamp(d.z, -1.0, 1.0)) / 3.14159265359 + 0.5);
        float m = texture2D(map, uv).r;
        float ext = mix(1.0, smoothstep(0.0, 0.4, w.y), atmoOn);           // fades into the murk near the horizon
        gl_FragColor = vec4(vec3(0.8, 0.84, 1.0) * pow(m, 1.6) * k * ext, 1.0);
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  milky.renderOrder = -5; milky.visible = false;
  celestial.add(milky);

  // Roman Space Telescope first images, at their real place, size and orientation (positions solved from their stars
  // against 2MASS, tools/make_roman_sky.py). Max blending: overlapping pictures of the same sky don't add up, and the
  // black around them never darkens the sky.
  const romanU = { k: { value: 1 }, groundOn: ptU.groundOn };
  const roman = { items: [], targets: [], loaded: false, group: new THREE.Group() };
  celestial.add(roman.group);
  const fromPlane = (xi, eta, ra0, dec0) => {
    const x = xi * D2R, y = eta * D2R, r0 = ra0 * D2R, d0 = dec0 * D2R, rho = Math.hypot(x, y), c = Math.atan(rho);
    const dec = Math.asin(Math.cos(c) * Math.sin(d0) + (rho > 0 ? y * Math.sin(c) * Math.cos(d0) / rho : 0));
    const ra = r0 + Math.atan2(x * Math.sin(c), rho * Math.cos(d0) * Math.cos(c) - y * Math.sin(d0) * Math.sin(c));
    return [(ra * R2D + 360) % 360, dec * R2D];
  };
  const toPlane = (ra, dec, ra0, dec0) => {
    const a = ra * D2R, d = dec * D2R, a0 = ra0 * D2R, d0 = dec0 * D2R;
    const cc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(a - a0);
    return [Math.cos(d) * Math.sin(a - a0) / cc * R2D, (Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(a - a0)) / cc * R2D];
  };
  const pixToSky = (w, x, y) => fromPlane(w.M[0][0] * x + w.M[0][1] * y + w.t[0], w.M[1][0] * x + w.M[1][1] * y + w.t[1], w.ra0, w.dec0);
  function romanMesh(item, tex) {
    const w = item.wcs, [W, H] = w.size, N = 12, pos = [], uv = [], idx = [];
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
      const [ra, dec] = pixToSky(w, W * i / N, H * j / N), v = eqj(ra, dec).multiplyScalar(R * 0.98);
      pos.push(v.x, v.y, v.z); uv.push(i / N, 1 - j / N);
    }
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i; idx.push(a, a + 1, a + N + 1, a + 1, a + N + 2, a + N + 1); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, fade: { value: 1 }, ...romanU },
      vertexShader: /* glsl */`
        varying vec2 vUv; varying float vY;
        void main() { vUv = uv; vec4 wp = modelMatrix * vec4(position, 1.0); vY = normalize(wp.xyz).y; gl_Position = projectionMatrix * viewMatrix * wp; }`,
      fragmentShader: /* glsl */`
        uniform sampler2D map; uniform float k, groundOn, fade; varying vec2 vUv; varying float vY;
        void main() {
          if (groundOn > 0.5 && vY < 0.0) discard;
          float e = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
          vec3 c = texture2D(map, vUv).rgb * k * fade * smoothstep(0.0, 0.06, e);
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
      side: THREE.DoubleSide, transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    }));
    m.renderOrder = 0; m.frustumCulled = false;
    m.renderOrder = -4 + 1 / (1 + item.widthDeg);           // small, detailed ones after big ones
    return m;
  }
  async function loadRoman() {
    if (roman.loaded) return;
    roman.loaded = true;
    const d = await fetch('./data/roman.json').then(r => r.ok ? r.json() : null).catch(() => null);
    if (!d) return;
    roman.targets = d.targets.map(t => ({ ...t, local: eqj(t.ra, t.dec), kind: 'roman-target' }));
    for (const t of roman.targets) t.label = addLabel(t.name, 'rom', t.local, null, () => S.roman && S.names && S.fov > t.size * 5);   // not once you're zoomed onto it
    const loader = new THREE.TextureLoader();
    await Promise.all(d.images.map(async item => {
      const tex = await loader.loadAsync('./data/roman/' + item.file).catch(() => null);
      if (!tex) return;
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const mesh = romanMesh(item, tex);
      roman.items.push({ ...item, mesh });
      roman.group.add(mesh);
    }));
    applyLight();
  }

  // Sun
  const sunTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d'), grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    grd.addColorStop(0.0, 'rgba(255,255,255,1)'); grd.addColorStop(0.035, 'rgba(255,253,245,1)');
    grd.addColorStop(0.05, 'rgba(255,240,210,0.5)'); grd.addColorStop(0.2, 'rgba(255,220,170,0.10)'); grd.addColorStop(1, 'rgba(255,200,140,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 256, 256);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: sunTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  sun.scale.setScalar(R * 0.9 * 0.0093 / 0.035 * 0.5 * 2);   // disc (0.53°) fills the bright core of the sprite
  sun.renderOrder = 2;
  celestial.add(sun);

  // Moon: real size, lit by the Sun, so its phase shows when you zoom in
  const moonU = { map: { value: null }, sunW: { value: new THREE.Vector3() }, k: { value: 1 } };
  const moon = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), new THREE.ShaderMaterial({
    uniforms: moonU,
    vertexShader: /* glsl */`
      varying vec2 vUv; varying vec3 vN;
      void main() { vUv = uv; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform sampler2D map; uniform vec3 sunW; uniform float k; varying vec2 vUv; varying vec3 vN;
      void main() {
        vec3 c = texture2D(map, vUv).rgb;
        float l = max(dot(normalize(vN), sunW), 0.0);
        gl_FragColor = vec4(c * (l * 1.6 + 0.012) * k, 1.0);
        #include <colorspace_fragment>
      }`,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: true,
  }));
  moon.matrixAutoUpdate = false; moon.visible = false; moon.renderOrder = 1;
  celestial.add(moon);
  const moonGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: sunTex, color: 0xb8c8ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.25 }));
  moonGlow.renderOrder = 1;
  celestial.add(moonGlow);

  // ---------- labels (HTML) ----------
  const labelBox = document.getElementById('skylabels');
  const labels = [];             // { el, local: Vector3 (EQJ) | null, world: Vector3 | null, kind, show(): bool }
  function addLabel(text, kind, local, world, show) {
    const el = document.createElement('div'); el.className = 'skl ' + kind; el.textContent = text;
    labelBox.appendChild(el);
    const l = { el, local, world, kind, show: show || (() => true), on: false };
    labels.push(l); return l;
  }
  for (let i = 0; i < 8; i++) {
    const az = i * 45 * D2R;
    addLabel(COMPASS[i], 'cmp' + (i % 2 ? ' minor' : ''), null, new THREE.Vector3(Math.sin(az), 0.004, -Math.cos(az)).multiplyScalar(R));
  }

  // ---------- data ----------
  let named = [];                // named stars for picking and labels
  async function load(moonTex) {
    moonU.map.value = moonTex;
    new THREE.TextureLoader().loadAsync('./data/milkyway.png').then(t => {
      t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter;
      mwU.map.value = t; applyLight();
    }).catch(() => {});
    const [rows, sky] = await Promise.all([fetch('./data/stars.json').then(r => r.json()), fetch('./data/sky.json').then(r => r.json())]);
    const n = rows.length, pos = new Float32Array(n * 3), col = new Float32Array(n * 3), mag = new Float32Array(n);
    rows.forEach(([ra, dec, m, bv], i) => {
      const v = eqj(ra, dec).multiplyScalar(R);
      pos.set([v.x, v.y, v.z], i * 3); col.set(bvToRgb(bv), i * 3); mag[i] = m;
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('mag', new THREE.BufferAttribute(mag, 1));
    stars = new THREE.Points(g, pointMat(ptU));
    stars.frustumCulled = false; stars.renderOrder = 2;
    celestial.add(stars);

    const seg = [];
    for (const [, , , , polys] of sky.const) for (const p of polys) for (let i = 0; i + 3 < p.length; i += 2) {
      const a = eqj(p[i], p[i + 1]).multiplyScalar(R * 0.99), b = eqj(p[i + 2], p[i + 3]).multiplyScalar(R * 0.99);
      seg.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
    lines = new THREE.LineSegments(lg, lineMat); lines.frustumCulled = false; lines.renderOrder = 1;
    celestial.add(lines);
    for (const [, name, ra, dec] of sky.const) addLabel(name, 'con', eqj(ra, dec), null, () => S.lines && S.names && dark() > 0.3);

    named = sky.stars.map(([ra, dec, m, name, des, ly, sp]) => ({ name, des, mag: m, ly, sp, ra, dec, local: eqj(ra, dec), kind: 'star' }));
    for (const s of named) if (s.mag < 1.6 || (s.name.length < 12 && s.mag < 2.1 && !/^[α-ω]/.test(s.name))) {
      s.label = addLabel(s.name, 'star', s.local, null, () => S.names && s.mag < ptU.lim.value - 1.2 && (s.mag < 1.6 || S.fov < 50));
    }
    for (const p of PLANETS) p.label = addLabel(p.body, 'pl', new THREE.Vector3(), null, () => S.names && p.mag < ptU.lim.value - 0.3);
    S.moonLabel = addLabel('Moon', 'pl', new THREE.Vector3(), null, () => S.names);
    S.sunLabel = addLabel('Sun', 'pl', new THREE.Vector3(), null, () => S.names);
    S.ready = true;
    if (S.active) { update(S.date); dirty(); }
  }

  // ---------- time and place ----------
  const M = new THREE.Matrix4();
  let observer = new A.Observer(0, 0, 0);
  const dark = () => THREE.MathUtils.clamp((-S.sunAlt - 2) / 12, 0, 1);       // 0 in daylight, 1 once it's properly dark
  function update(date) {
    S.date = date;
    const t = A.MakeTime(date);
    const r = A.Rotation_EQJ_HOR(t, observer).rot;
    // EQJ -> HOR (x north, y west, z up) -> here (x east, y up, z south)
    M.set(-r[0][1], -r[1][1], -r[2][1], 0,
           r[0][2],  r[1][2],  r[2][2], 0,
          -r[0][0], -r[1][0], -r[2][0], 0,
           0, 0, 0, 1);
    celestial.matrix.copy(M); celestial.matrixWorldNeedsUpdate = true;

    const topo = body => A.Equator(body, t, observer, false, true);
    const sunEq = topo(A.Body.Sun), sunL = eqj(sunEq.ra * 15, sunEq.dec);
    sun.position.copy(sunL).multiplyScalar(R * 0.9);
    const sunW = sunL.clone().applyMatrix4(M).normalize();
    S.sunAlt = Math.asin(sunW.y) * R2D;
    domeU.sunDir.value.copy(sunW);

    const moonEq = topo(A.Body.Moon), moonL = eqj(moonEq.ra * 15, moonEq.dec);
    const moonW = moonL.clone().applyMatrix4(M).normalize();
    S.moonAlt = Math.asin(moonW.y) * R2D;
    const ill = A.Illumination(A.Body.Moon, t);
    S.moonFrac = ill.phase_fraction; S.moonMag = ill.mag; S.moonKm = moonEq.dist * AU_KM;
    const rad = Math.asin(1737.4 / S.moonKm);                   // angular radius
    const mp = moonL.clone().multiplyScalar(R * 0.8);
    const f = moonL.clone().negate(), up = new THREE.Vector3(0, 0, 1);
    up.addScaledVector(f, -up.dot(f)).normalize();
    const east = new THREE.Vector3().crossVectors(f, up);
    moon.matrix.makeBasis(f, up, east).scale(new THREE.Vector3().setScalar(R * 0.8 * Math.tan(rad))).setPosition(mp);
    moon.visible = !!moonU.map.value; moonU.sunW.value.copy(sunW);
    moonGlow.position.copy(mp); moonGlow.scale.setScalar(R * 0.8 * Math.tan(rad) * 26);
    moonGlow.material.opacity = 0.22 * Math.pow(S.moonFrac, 1.5) * (0.3 + 0.7 * dark());
    domeU.moonDir.value.copy(moonW);
    // moonlight in the sky: only when the Moon is up and the sky is dark enough to notice
    domeU.moonSky.value = S.atmo ? Math.pow(S.moonFrac, 1.5) * THREE.MathUtils.smoothstep(S.moonAlt, -2, 8) * dark() : 0;

    S.bodies = [
      { name: 'Sun', kind: 'sun', local: sunL, mag: -26.7, km: sunEq.dist * AU_KM },
      { name: 'Moon', kind: 'moon', local: moonL, mag: S.moonMag, km: S.moonKm, frac: S.moonFrac },
    ];
    const pp = planetGeo.attributes.position.array, pm = planetGeo.attributes.mag.array;
    PLANETS.forEach((p, i) => {
      const e = topo(A.Body[p.body]);
      const v = eqj(e.ra * 15, e.dec);
      p.local = v; p.mag = A.Illumination(A.Body[p.body], t).mag;
      pp.set([v.x * R * 0.97, v.y * R * 0.97, v.z * R * 0.97], i * 3); pm[i] = p.mag;
      if (p.label) p.label.local.copy(v);
      S.bodies.push({ name: p.body, kind: 'planet', local: v, mag: p.mag, km: e.dist * AU_KM });
    });
    planetGeo.attributes.position.needsUpdate = true; planetGeo.attributes.mag.needsUpdate = true;
    if (S.moonLabel) { S.moonLabel.local.copy(moonL); S.sunLabel.local.copy(sunL); }
    applyLight();
  }

  // how bright the sky is decides how faint a star you can see
  function applyLight() {
    const sa = S.sunAlt;
    let lim;
    if (!S.atmo) lim = 6.6;
    else {
      lim = sa > 0 ? -3.5 : sa > -6 ? -3.5 + (-sa / 6) * 5.5 : sa > -12 ? 2 + ((-sa - 6) / 6) * 2.6 : sa > -18 ? 4.6 + ((-sa - 12) / 6) * 1.9 : 6.5;
      if (S.moonAlt > 0) lim -= 1.3 * Math.pow(S.moonFrac, 1.5) * Math.min(1, S.moonAlt / 10) * Math.min(1, (lim + 1) / 5);
    }
    lim += Math.max(0, Math.min(1.5, Math.log2(70 / S.fov) * 0.5));    // zooming in helps, as with binoculars
    ptU.lim.value = planetU.lim.value = lim;
    // exposure: the eye adapts as the sky darkens, so twilight keeps its colour while it fades to night
    const dep = Math.max(0, -sa);
    // light scattered more than once: by twilight it's most of the sky's light; with a low Sun it keeps the sky blue
    const fill = 0.012 * Math.pow(10, -dep / 2.6) * THREE.MathUtils.smoothstep(dep, 0, 3)
      + 0.35 * skyLum(90, Math.max(sa, -1)) * (1 - THREE.MathUtils.smoothstep(sa, 2, 15)) * (1 - THREE.MathUtils.smoothstep(dep, 0, 3));
    domeU.fill.value = fill;
    domeU.pathCap.value = pathCapFor(sa);
    const target = interp(sa, [[10, 0.31], [0, 0.31], [-3, 0.27], [-6, 0.21], [-9, 0.13], [-12, 0.06], [-15, 0.016], [-18, 0]]);
    // by day the eye adapts to the sky overhead; in twilight, between overhead and the glow low over the Sun
    const zen = skyLum(90, sa) + fill * 0.8, low = skyLum(6, sa) + fill * 2.2;
    const wLow = 0.5 * THREE.MathUtils.smoothstep(-sa, -2, 3);
    const Lz = Math.pow(zen, 1 - wLow) * Math.pow(low, wLow);
    // ...and the glow low over the Sun may not burn out to white as the sky darkens around it
    const Lh = skyLum(3, sa) + fill * 2.2;
    const hTarget = interp(sa, [[1, 0.99999], [-1, 0.99], [-6, 0.8], [-9, 0.5], [-12, 0.22], [-15, 0.06], [-18, 0.01]]);
    domeU.exposure.value = target > 0 ? Math.min(1e9, -Math.log(1 - target) / Math.max(Lz, 1e-12), -Math.log(1 - hTarget) / Math.max(Lh, 1e-12)) : 0;
    domeU.nightK.value = S.atmo ? 1 : 0;
    dome.visible = S.atmo;
    groundOnly.visible = !S.atmo && S.ground;
    domeU.groundOn.value = ptU.groundOn.value = S.ground ? 1 : 0;
    ptU.atmoOn.value = S.atmo ? 1 : 0;
    lines.visible = S.lines;
    // the Milky Way needs a properly dark sky: gone in twilight and under a bright Moon
    const limSky = lim - Math.max(0, Math.min(1.5, Math.log2(70 / S.fov) * 0.5));
    mwU.k.value = 0.065 * THREE.MathUtils.smoothstep(limSky, 4.8, 6.4);
    milky.visible = S.milky && !!mwU.map.value && mwU.k.value > 0.002;
    roman.group.visible = S.roman;
    romanU.k.value = S.atmo ? 0.25 + 0.75 * dark() : 1;
    if (S.roman && S.active) loadRoman();
    lineU.opacity.value = 0.32 * (S.atmo ? 0.08 + 0.92 * dark() : 1);
    sun.visible = !(S.ground && S.sunAlt < -1);
    moonU.k.value = S.atmo ? 0.75 + 0.25 * dark() : 1;
    dirty();
  }
  if (!lines) lines = { visible: true };

  // ---------- camera ----------
  // close-ups fade in as you zoom onto them: zoomed out, their field shows that patch of sky just as well
  function fadeRoman() {
    for (const it of roman.items) {
      const f = it.widthDeg >= 0.5 ? 1 : THREE.MathUtils.smoothstep(it.widthDeg / S.fov, 0.12, 0.4);
      it.mesh.material.uniforms.fade.value = f; it.mesh.visible = f > 0.001;
    }
  }
  function aim() {
    fadeRoman();
    camera.fov = S.fov; camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    camera.rotation.set(S.alt * D2R, -S.az * D2R, 0);
    camera.updateMatrixWorld();
  }
  function enter({ lat, lon, title, date, az, alt, fov, animate = true }) {
    S.lat = lat; S.lon = lon; S.title = title || '';
    observer = new A.Observer(lat, lon, 0);
    S.active = true;
    update(date);
    // face something worth seeing: the Moon if it's up, else a low Sun, else the brightest planet or star
    // comfortably above the horizon, else the equator side of the sky
    if (az === undefined) {
      const azOf = w => (Math.atan2(w.x, -w.z) * R2D + 360) % 360;
      const altOf = w => Math.asin(w.y / w.length()) * R2D;
      let w = null;
      if (S.moonAlt > 5 && S.moonAlt < 70) w = domeU.moonDir.value;
      else if (S.sunAlt > -8 && S.sunAlt < 30) w = domeU.sunDir.value;
      else if (S.sunAlt < -8) {
        const cands = [...S.bodies.filter(b => b.kind === 'planet' && b.mag < 1), ...named.filter(s => s.mag < 0.6)]
          .map(b => ({ b, w: worldOf(b.local) })).filter(c => altOf(c.w) > 14 && altOf(c.w) < 65)
          .sort((a, b) => (a.b.mag + Math.abs(altOf(a.w) - 35) / 25) - (b.b.mag + Math.abs(altOf(b.w) - 35) / 25));   // bright, and not too low or high
        if (cands.length) w = cands[0].w;
      }
      az = w ? azOf(w) : (lat >= 0 ? 180 : 0);
    }
    // about 70° across on a wide window; a tall phone screen gets a wider vertical view so it isn't a keyhole
    const aspect = innerWidth / innerHeight;
    S.az = az; S.fov = fov || (aspect >= 1 ? 70 : Math.min(100, 2 * Math.atan(Math.tan(35 * D2R) / aspect) * R2D));
    const target = alt ?? 22;
    if (animate) { S.alt = -4; S.tilt = { from: -4, to: target, t0: performance.now(), dur: 2600 }; }
    else { S.alt = target; S.tilt = null; }
    applyLight(); aim(); dirty();
  }
  function exit() { S.active = false; S.tilt = null; labelBox.hidden = true; }

  // ---------- input ----------
  const pointers = new Map();
  let drag = null, pinch = null;
  const el = renderer.domElement;
  el.addEventListener('pointerdown', e => {
    if (!S.active) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    S.tilt = null; S.turn = null;
    if (pointers.size === 1) drag = { x: e.clientX, y: e.clientY, az: S.az, alt: S.alt };
    else if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), fov: S.fov }; drag = null; }
  });
  el.addEventListener('pointermove', e => {
    if (!S.active || !pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      setFov(pinch.fov * pinch.d / Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)));
    } else if (drag) {
      const k = S.fov / innerHeight;
      S.az = (drag.az - (e.clientX - drag.x) * k / Math.max(0.35, Math.cos(S.alt * D2R)) + 360) % 360;
      S.alt = THREE.MathUtils.clamp(drag.alt + (e.clientY - drag.y) * k, -30, 90);
      aim(); dirty();
    }
  });
  const up = e => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; if (!pointers.size) drag = null; };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  el.addEventListener('wheel', e => {
    if (!S.active) return;
    e.preventDefault();
    setFov(S.fov * Math.exp(e.deltaY * 0.0012));
  }, { passive: false });
  function setFov(f) { S.fov = THREE.MathUtils.clamp(f, 0.05, 100); applyLight(); aim(); dirty(); }
  function nudge(dAz, dAlt) { S.tilt = null; S.az = (S.az + dAz + 360) % 360; S.alt = THREE.MathUtils.clamp(S.alt + dAlt, -30, 90); aim(); dirty(); }

  // ---------- each frame ----------
  const tmp = new THREE.Vector3(), fwd = new THREE.Vector3();
  function tick(t) {
    if (S.turn) {                      // turning to face something
      const a = S.turn, k = Math.min(1, (t - a.t0) / a.dur), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      S.az = (a.az0 + a.daz * e + 360) % 360; S.alt = a.alt0 + (a.alt1 - a.alt0) * e;
      if (a.fov1) { S.fov = Math.exp(Math.log(a.fov0) + (Math.log(a.fov1) - Math.log(a.fov0)) * e); if (k >= 1) applyLight(); }
      if (k >= 1) S.turn = null;
      aim(); return true;
    }
    if (!S.tilt) return false;
    const k = Math.min(1, (t - S.tilt.t0) / S.tilt.dur);
    const e = 1 - Math.pow(1 - k, 3);
    S.alt = S.tilt.from + (S.tilt.to - S.tilt.from) * e;
    if (k >= 1) S.tilt = null;
    aim(); return true;
  }
  function lookTo(az, alt, fov) {
    S.tilt = null;
    const daz = ((az - S.az + 540) % 360) - 180;
    // when zooming in, aim straight at it; otherwise keep some horizon in view
    S.turn = { az0: S.az, daz, alt0: S.alt, alt1: fov ? THREE.MathUtils.clamp(alt, -5, 89) : THREE.MathUtils.clamp(alt, 5, 75), t0: performance.now(), dur: fov ? 2200 : 1400,
      fov0: S.fov, fov1: fov ? THREE.MathUtils.clamp(fov, 0.05, 100) : 0 };
    dirty();
  }
  function screenOf(world) {
    camera.getWorldDirection(fwd);
    if (tmp.copy(world).normalize().dot(fwd) < 0.05) return null;
    tmp.copy(world).project(camera);
    if (Math.abs(tmp.x) > 1.1 || Math.abs(tmp.y) > 1.1) return null;
    return { x: (tmp.x + 1) / 2 * innerWidth, y: (1 - tmp.y) / 2 * innerHeight };
  }
  const worldOf = local => local.clone().applyMatrix4(M).normalize().multiplyScalar(R);
  function placeLabels() {
    labelBox.hidden = !S.active;
    if (!S.active) return;
    for (const l of labels) {
      let on = l.show();
      let w = null;
      if (on) {
        w = l.world || worldOf(l.local);
        if (S.ground && w.y < -0.3 && l.kind.indexOf('cmp') < 0) on = false;
      }
      const p = on ? screenOf(w) : null;
      if (!p) { if (l.on) { l.el.style.display = 'none'; l.on = false; } continue; }
      if (!l.on) { l.el.style.display = 'block'; l.on = true; }
      l.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
    }
  }
  function render() { aim(); renderer.render(scene, camera); placeLabels(); }

  // ---------- picking ----------
  function pick(x, y) {
    let best = null, bestD = 16;
    const consider = (o, w, extra = 0) => {
      if (S.ground && w.y < -0.5) return;
      const p = screenOf(w); if (!p) return;
      const d = Math.hypot(p.x - x, p.y - y) - extra;
      if (d < bestD) { bestD = d; best = o; }
    };
    for (const b of S.bodies) if (b.kind === 'sun' || b.kind === 'moon' || b.mag < ptU.lim.value + 0.5) consider(b, worldOf(b.local), b.kind === 'planet' || b.kind === 'moon' ? 6 : 0);
    for (const s of named) if (s.mag < ptU.lim.value + 0.3) consider(s, worldOf(s.local), Math.max(0, 3 - s.mag));
    if (best) return describeObj(best);
    // inside one of the Roman pictures? (the most detailed one under the pointer)
    if (S.roman && roman.items.length) {
      const dir = new THREE.Vector3((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1, 0.5).unproject(camera).normalize();
      if (!(S.ground && dir.y < 0)) {
        const l = dir.clone().applyMatrix4(M.clone().invert());
        const ra = (Math.atan2(l.y, l.x) * R2D + 360) % 360, dec = Math.asin(l.z) * R2D;
        let hit = null;
        for (const it of roman.items) {
          const w = it.wcs, [xi, eta] = toPlane(ra, dec, w.ra0, w.dec0), a = xi - w.t[0], b = eta - w.t[1];
          const det = w.M[0][0] * w.M[1][1] - w.M[0][1] * w.M[1][0];
          const px = (w.M[1][1] * a - w.M[0][1] * b) / det, py = (-w.M[1][0] * a + w.M[0][0] * b) / det;
          if (px >= 0 && py >= 0 && px <= w.size[0] && py <= w.size[1] && (!hit || it.widthDeg < hit.widthDeg)) hit = it;
        }
        if (hit) return describeRoman(hit, dir.multiplyScalar(R));
      }
    }
    // nothing bright here: say which constellation this patch of sky belongs to
    const ndc = new THREE.Vector3((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1, 0.5).unproject(camera).normalize();
    const local = ndc.clone().applyMatrix4(M.clone().invert());
    const ra = (Math.atan2(local.y, local.x) * R2D + 360) % 360, dec = Math.asin(local.z) * R2D;
    const c = A.Constellation(ra / 15, dec);
    const azAlt = dirToAzAlt(ndc);
    return { title: c.name, sub: 'Constellation', big: fmtAzAlt(azAlt), date: '', rows: ['Nothing bright to see right here'], world: ndc.multiplyScalar(R) };
  }
  function dirToAzAlt(w) { const v = w.clone().normalize(); return { az: (Math.atan2(v.x, -v.z) * R2D + 360) % 360, alt: Math.asin(v.y) * R2D }; }
  function fmtAzAlt({ az, alt }) {
    if (alt < -0.5) return `${Math.round(-alt)}° below the horizon`;
    return `${Math.round(alt)}° up, ${FULL_DIR[compassName(az)]}`;
  }
  const fmtKm = km => km > 1e9 ? `${(km / AU_KM).toFixed(2)} AU (${(km / 1e9).toFixed(2)} billion km)` : km > 1e6 ? `${(km / 1e6).toFixed(1)} million km` : `${Math.round(km).toLocaleString()} km`;
  function riseSet(body) {
    try {
      const t0 = A.MakeTime(new Date(S.date.getTime() - 12 * 3600000));
      const r = A.SearchRiseSet(body, observer, +1, t0, 2), s = A.SearchRiseSet(body, observer, -1, t0, 2);
      const fmt = x => x ? x.date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: S.tz || 'UTC' }) : '—';
      const next = [r && { k: 'Rises', d: r.date }, s && { k: 'Sets', d: s.date }].filter(Boolean)
        .filter(e => e.d > S.date).sort((a, b) => a.d - b.d)[0];
      if (!r && !s) return S.moonAlt > 0 ? 'Up all day' : '';
      return `Rises ${fmt(r)} · Sets ${fmt(s)}` + (next ? ` (local time)` : '');
    } catch { return ''; }
  }
  function describeObj(o) {
    const w = worldOf(o.local), aa = dirToAzAlt(w);
    const raDec = `RA ${fmtRa(o.ra ?? raOf(o.local))} · Dec ${(o.dec ?? decOf(o.local)).toFixed(1)}°`;
    const con = A.Constellation((o.ra ?? raOf(o.local)) / 15, o.dec ?? decOf(o.local)).name;
    if (o.kind === 'star') {
      return { title: o.name, sub: (o.des ? o.des + ' · ' : '') + 'Star in ' + con, big: fmtAzAlt(aa), date: raDec,
        rows: [`Brightness: magnitude ${o.mag.toFixed(1)}`, o.ly ? `Distance: ${o.ly < 100 ? o.ly.toFixed(1) : Math.round(o.ly).toLocaleString()} light-years` : '', o.sp ? `Spectral type ${o.sp}` : ''], world: w };
    }
    const lightMin = o.km / 299792.458 / 60;
    const rows = [o.kind === 'moon' ? `${Math.round(o.frac * 100)}% lit` : `Brightness: magnitude ${o.mag.toFixed(1)}`,
      `Distance: ${fmtKm(o.km)}` + (lightMin > 1 ? ` · light takes ${lightMin < 90 ? Math.round(lightMin) + ' min' : (lightMin / 60).toFixed(1) + ' h'}` : ''),
      riseSet(A.Body[o.name])];
    const sub = o.kind === 'planet' ? 'Planet, in ' + con : o.kind === 'moon' ? 'In ' + con : 'In ' + con + ' · never look straight at it';
    return { title: o.name, sub, big: fmtAzAlt(aa), date: raDec, rows, world: w };
  }
  function describeRoman(it, world) {
    const aa = dirToAzAlt(world), w = it.widthDeg, h = it.heightDeg;
    const size = d => d >= 1 ? `${d.toFixed(1)}°` : `${Math.round(d * 60)}′`;
    const moonish = Math.max(w, h) / 0.52;
    return { title: it.title, sub: 'Roman Space Telescope · first images, December 2026', big: fmtAzAlt(aa),
      date: `${size(w)} × ${size(h)} of sky` + (moonish >= 0.25 ? ` · ${moonish >= 1 ? moonish.toFixed(1) + '× the Moon\u2019s width' : 'about ' + Math.round(moonish * 100) + '% of the Moon\u2019s width'}` : ''),
      rows: [it.caption.length > 260 ? it.caption.slice(0, 257).replace(/\s+\S*$/, '') + '…' : it.caption, `Credit: ${it.credit}`],
      link: it.url ? { href: it.url, text: 'Read on NASA ↗' } : null, world };
  }
  // the Roman targets for Tonight: best time while it's properly dark, like the meteor-shower radiants
  function romanTonight(times, sunAlt) {
    return roman.targets.map(t => {
      let b = null, from = null, to = null;
      times.forEach((tm, i) => {
        if (sunAlt[i] > -12) return;
        const r = A.Rotation_EQJ_HOR(tm, observer), h = A.HorizonFromVector(A.RotateVector(r, new A.Vector(t.local.x, t.local.y, t.local.z, tm)), 'normal');
        if (h.lat < 10) return;
        if (!from) from = tm.date; to = tm.date;
        if (!b || h.lat > b.alt) b = { alt: h.lat, az: h.lon, date: tm.date };
      });
      return { ...t, best: b && { ...b, from, to }, next: b ? null : romanNextDark(t, times[0].date) };
    });
  }
  // The first night, within a year, when a target is at least 20° up in a dark sky: its best moment that night.
  // null if it never gets that high here.
  function romanNextDark(t, from) {
    const day = 86400000, step = 40 * 60000;
    for (let d = 1; d <= 366; d += 4) {
      let b = null;
      for (let ms = 0; ms < day; ms += step) {
        const tm = A.MakeTime(new Date(from.getTime() + d * day + ms));
        const r = A.Rotation_EQJ_HOR(tm, observer), h = A.HorizonFromVector(A.RotateVector(r, new A.Vector(t.local.x, t.local.y, t.local.z, tm)), 'normal');
        if (h.lat < 20 || (b && h.lat <= b.alt)) continue;
        if (horizonOf(A.Body.Sun, tm).altitude > -12) continue;
        b = { alt: h.lat, az: h.lon, date: tm.date };
      }
      if (b) return b;
    }
    return null;
  }
  function romanNow(t) {
    const w = t.local.clone().applyMatrix4(M).normalize();
    return { az: (Math.atan2(w.x, -w.z) * R2D + 360) % 360, alt: Math.asin(w.y) * R2D };
  }
  const raOf = v => (Math.atan2(v.y, v.x) * R2D + 360) % 360, decOf = v => Math.asin(v.z) * R2D;
  const fmtRa = deg => { const h = deg / 15, hh = Math.floor(h), mm = Math.round((h - hh) * 60); return `${hh}h ${String(mm % 60).padStart(2, '0')}m`; };

  // ---------- tonight: when it gets dark, and what's worth looking at ----------
  let tonightCache = { key: '', v: null };
  function horizonOf(body, time) {
    const e = A.Equator(body, time, observer, true, true);
    return A.Horizon(time, observer, e.ra, e.dec, 'normal');
  }
  function tonight() {
    const now = S.date;
    const key = `${S.lat.toFixed(3)},${S.lon.toFixed(3)},${Math.floor(now / 1800000)}`;
    if (tonightCache.key === key) return tonightCache.v;
    const Sun = A.Body.Sun, day = 86400000;
    // is the Sun up? whichever comes next, sunset or sunrise (an altitude test is thrown off by refraction near the horizon)
    const nSet = A.SearchRiseSet(Sun, observer, -1, A.MakeTime(now), 1.2), nRise = A.SearchRiseSet(Sun, observer, +1, A.MakeTime(now), 1.2);
    const sunUp = nSet && nRise ? nSet.date < nRise.date : horizonOf(Sun, A.MakeTime(now)).altitude > 0;
    // the night ahead, or the one we're in: from the last (or next) sunset to the following sunrise
    let set = A.SearchRiseSet(Sun, observer, -1, A.MakeTime(sunUp ? now : new Date(+now - day)), 1.2);
    if (set && !sunUp && set.date > now) set = null;
    const polar = !set ? (sunUp ? 'day' : 'night') : null;
    const start = set ? set.date : now;
    const rise = A.SearchRiseSet(Sun, observer, +1, A.MakeTime(start), 1.5);
    const end = rise ? rise.date : new Date(+start + day);
    const dark = A.SearchAltitude(Sun, observer, -1, A.MakeTime(start), 1, -18);
    const dawn = dark ? A.SearchAltitude(Sun, observer, +1, dark, 1, -18) : null;
    const out = { set: set?.date, rise: rise?.date, dark: dark?.date, dawn: dawn && dawn.date < end ? dawn.date : null, polar, planets: [], moon: null, showers: [] };
    if (polar === 'day') { tonightCache = { key, v: out }; return out; }

    // sample the night every 15 minutes
    const step = 15 * 60000, n = Math.min(96, Math.ceil((end - start) / step));
    const times = [], sunAlt = [];
    for (let i = 0; i <= n; i++) { const t = A.MakeTime(new Date(+start + i * step)); times.push(t); sunAlt.push(horizonOf(Sun, t).altitude); }
    const best = (alt, az, darkEnough, minAlt) => {
      let b = null, from = null, to = null;
      for (let i = 0; i <= n; i++) {
        if (!darkEnough(sunAlt[i]) || alt[i] < minAlt) continue;
        if (!from) from = times[i].date; to = times[i].date;
        // best: high in the sky, but not so deep in twilight that the sky is still bright
        const score = alt[i] - 1.5 * Math.max(0, sunAlt[i] + 12);
        if (!b || score > b.score) b = { alt: alt[i], az: az[i], date: times[i].date, score };
      }
      return b && { ...b, from, to };
    };
    const track = body => { const alt = [], az = []; for (const t of times) { const h = horizonOf(body, t); alt.push(h.altitude); az.push(h.azimuth); } return { alt, az }; };
    for (const p of PLANETS) {
      const tr = track(A.Body[p.body]);
      const inner = p.body === 'Mercury' || p.body === 'Venus';
      const b = best(tr.alt, tr.az, sa => sa < (p.body === 'Venus' ? -3 : inner ? -4 : -6), p.body === 'Mercury' ? 6 : inner ? 4 : 8);
      const mag = A.Illumination(A.Body[p.body], A.MakeTime(b ? b.date : now)).mag;
      if (b && mag < 6.5) out.planets.push({ name: p.body, mag, ...b, faint: mag > 5.5 });
    }
    out.planets.sort((a, b) => a.mag - b.mag);
    const mt = track(A.Body.Moon), mb = best(mt.alt, mt.az, sa => sa < -3, 3);
    const mr = A.SearchRiseSet(A.Body.Moon, observer, +1, A.MakeTime(start), 1), ms = A.SearchRiseSet(A.Body.Moon, observer, -1, A.MakeTime(start), 1);
    out.moon = { frac: A.Illumination(A.Body.Moon, A.MakeTime(mb ? mb.date : start)).phase_fraction, rise: mr?.date, set: ms?.date, best: mb };
    // meteor showers active tonight (dates of the major showers, International Meteor Organization)
    const y = now.getUTCFullYear(), doy = d => Math.floor((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / day);
    const today = doy(now);
    for (const sh of SHOWERS) {
      const [a, b] = [sh.from, sh.to].map(([m, d]) => doy(new Date(Date.UTC(y, m - 1, d))));
      const active = a <= b ? today >= a && today <= b : today >= a || today <= b;
      if (!active) continue;
      const v = eqj(sh.ra, sh.dec), alt = [], az = [];
      for (const t of times) {
        const r = A.Rotation_EQJ_HOR(t, observer), h = A.HorizonFromVector(A.RotateVector(r, new A.Vector(v.x, v.y, v.z, t)), 'normal');
        alt.push(h.lat); az.push(h.lon);
      }
      const b2 = best(alt, az, sa => sa < -12, 10);
      let pk = new Date(Date.UTC(y, sh.peak[0] - 1, sh.peak[1]));
      if (pk - now < -200 * day) pk = new Date(Date.UTC(y + 1, sh.peak[0] - 1, sh.peak[1]));
      if (pk - now > 200 * day) pk = new Date(Date.UTC(y - 1, sh.peak[0] - 1, sh.peak[1]));
      out.showers.push({ ...sh, peakDate: pk, daysToPeak: Math.round((pk - now) / day), best: b2 });
    }
    out.roman = roman.targets.length ? romanTonight(times, sunAlt) : [];
    tonightCache = { key, v: out };
    return out;
  }

  function setLayer(k, on) { S[k] = on; applyLight(); }
  window.addEventListener('resize', () => { if (S.active) { aim(); dirty(); } });

  return { S, scene, camera, uniforms: ptU, roman, romanNow, loadRoman, load, enter, exit, update, render, tick, pick, screenOf, setFov, nudge, setLayer, dirToAzAlt, fmtAzAlt, tonight, lookTo };
}
