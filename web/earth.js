import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { subsolarPoint, lonLatToVec, vecToLonLat, gmstDeg } from './sun.js';
import { makeStars, orientSky, makeSun, placeSun } from './sky.js';
import { loadInfoData, describe, getPlaces, tzOffsetRaster, offsetLabel } from './info.js';
import { moonState, nextEclipses, makeMoon, placeMoon } from './moon.js';
import { loadQuakes, loadLaunches, loadAurora, makeMarkers, setMarkers, countdown, ago } from './events.js';
import { setupSearch } from './search.js';
import { createSky } from './lookup.js';
import { parseTLE, makeSatellites, observerFrame, sunEcef, describeSat, findPasses, track, ecefOf, preciseEcef, RE as SAT_RE } from './sats.js';

// ---------- options from the URL ----------
// ?t=2024-06-21T12:00:00Z  fixed (paused) time     ?view=lon,lat,dist  starting camera
// ?tier=8|16  day-map detail                       ?clouds=0           start with clouds off
// ?layers=grid,tz,...  start with exactly these layers on
// ?look=lat,lon[,az,alt,fov]  start in the sky view above that place
// ?shot  test mode: no UI, no auto-rotate, no live feeds, sets window.earthReady once everything has loaded
const params = new URLSearchParams(location.search);
const SHOT = params.has('shot');
if (SHOT) document.body.classList.add('shot');
const $ = id => document.getElementById(id);
const host = window.chrome?.webview || null;          // present inside the desktop app (WebView2)
const SITE = 'https://rimrasen.github.io/earth/';     // the public web version, rebuilt daily with fresh clouds
// Day-map detail: the desktop app ships 8K + 16K maps, the web version 4K + 8K. ?tiers=8,16 overrides.
const TIERS = params.get('tiers') ? (([f, s]) => ({ fast: f, sharp: s }))(params.get('tiers').split(',').map(Number))
  : host ? { fast: 8, sharp: 16 } : { fast: 4, sharp: 8 };

// ---------- layers (remembered between visits) ----------
const LAYERS = ['clouds', 'moon', 'quakes', 'aurora', 'launches', 'grid', 'tropics', 'tz', 'terminator', 'atmo', 'ground', 'lines', 'names', 'milky', 'sats', 'roman'];
const L = { clouds: true, moon: true, quakes: true, aurora: true, launches: true, grid: false, tropics: false, tz: false, terminator: false,
  atmo: true, ground: true, lines: true, names: true, milky: true, sats: true, roman: true };
try { Object.assign(L, JSON.parse(localStorage.getItem('earth.layers.v1')) || {}); } catch { }
if (params.get('clouds') === '0') L.clouds = false;
if (params.has('layers')) { const on = params.get('layers').split(','); for (const k of LAYERS) L[k] = on.includes(k); }
const saveLayers = () => { try { localStorage.setItem('earth.layers.v1', JSON.stringify(L)); } catch { } };

// ---------- renderer, scene, camera ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: SHOT });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.002, 200);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.enablePan = false;
controls.minDistance = 1.08;
controls.maxDistance = 10;
controls.zoomSpeed = 0.8;
const sky = createSky({ renderer, onDirty: () => { dirty = true; } });

// ---------- time ----------
// live: follow the real clock.  Otherwise `sim` advances at `speed` (sim seconds per second) while playing.
// speed 'year' steps whole days at a fixed time of day, so seasons change without the planet strobing.
const T = {
  live: !params.get('t'), playing: !params.get('t'), speed: 1,
  sim: params.get('t') ? new Date(params.get('t')).getTime() : Date.now(),
  yearAcc: 0, scrubbing: null,
};
const simDate = () => new Date(T.sim);
const YEAR_DAYS_PER_SEC = 365.25 / 60;

// ---------- textures ----------
const maxAniso = renderer.capabilities.getMaxAnisotropy();
const wantTierParam = Number(params.get('tier')) || 0;
const cache = new Map();          // "tier:month" -> { promise, tex }
const key = (m, tier) => tier + ':' + m;
const progress = { got: 0, total: 0, done: false };
function showProgress() {
  if (progress.done) return;
  const ld = $('loading');
  if (ld && progress.total) ld.textContent = `LOADING EARTH…  ${(progress.got / 1048576).toFixed(1)} of ${(progress.total / 1048576).toFixed(1)} MB`;
}
async function fetchBlob(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  if (progress.done || !r.body) return r.blob();
  progress.total += Number(r.headers.get('content-length')) || 0;
  const reader = r.body.getReader(), parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); progress.got += value.length; showProgress();
  }
  return new Blob(parts, { type: r.headers.get('content-type') || '' });
}
function loadBitmapTexture(url, srgb = true) {
  return fetchBlob(url)
    .then(b => createImageBitmap(b, { imageOrientation: 'flipY', colorSpaceConversion: 'none', premultiplyAlpha: 'none' }))
    .then(bmp => {
      const t = new THREE.Texture(bmp);
      t.flipY = false;                      // already flipped while decoding
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = maxAniso;
      t.needsUpdate = true;
      t.onUpdate = () => { bmp.close(); t.onUpdate = null; };   // free the CPU copy once it is on the GPU
      return t;
    });
}
function loadDay(m, tier) {
  const k = key(m, tier);
  if (!cache.has(k)) {
    const e = { tex: null };
    e.promise = loadBitmapTexture(`./tex/${tier === 8 ? 'day' : 'day' + tier}_${String(m).padStart(2, '0')}.jpg`)
      .then(t => { e.tex = t; dirty = true; syncTextures(); return t; })
      .catch(err => { cache.delete(k); throw err; });
    cache.set(k, e);
  }
  return cache.get(k).promise;
}
function monthBlend(date) {
  const y = date.getUTCFullYear(), mo = date.getUTCMonth();
  const days = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  const f = (date.getUTCDate() - 1 + date.getUTCHours() / 24) / days - 0.5;
  const m = mo + 1;
  if (f < 0) return { a: m === 1 ? 12 : m - 1, b: m, mix: f + 1 };
  return { a: m, b: m === 12 ? 1 : m + 1, mix: f };
}
let lastFast = -1e9, assignedTier = 0;
function isFast() { return (T.speed === 'year' && T.playing && !T.live) || T.scrubbing === 'date'; }
function syncTextures() {
  const b = monthBlend(simDate());
  earthU.dayMix.value = b.mix;
  const now = performance.now();
  if (isFast()) lastFast = now;
  // the sharp maps wait until the first picture is up, so they don't slow it down
  const want = wantTierParam || (now - lastFast < 1500 || !progress.done ? TIERS.fast : TIERS.sharp);
  const other = want === TIERS.sharp ? TIERS.fast : TIERS.sharp;
  const ready = tier => { const A = cache.get(key(b.a, tier)), B = cache.get(key(b.b, tier)); return A?.tex && B?.tex ? [A.tex, B.tex, tier] : null; };
  let pair = ready(want);
  if (!pair) {
    loadDay(b.a, want).catch(() => {}); loadDay(b.b, want).catch(() => {});
    pair = ready(other);
    if (!pair && want === TIERS.sharp) { loadDay(b.a, TIERS.fast).catch(() => {}); loadDay(b.b, TIERS.fast).catch(() => {}); }
  }
  if (pair && (earthU.dayA.value !== pair[0] || earthU.dayB.value !== pair[1])) {
    earthU.dayA.value = pair[0]; earthU.dayB.value = pair[1]; assignedTier = pair[2]; dirty = true;
  }
  for (const [k, e] of cache) {           // drop maps for other months so graphics memory stays bounded
    const m = Number(k.split(':')[1]);
    if (m === b.a || m === b.b) continue;
    if (e.tex && e.tex !== earthU.dayA.value && e.tex !== earthU.dayB.value) { e.tex.dispose(); cache.delete(k); }
  }
}
function emptyTex(r = 0) {
  const t = new THREE.DataTexture(new Uint8Array([r]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  t.needsUpdate = true; return t;
}

// ---------- Earth ----------
const earthU = {
  dayA: { value: null }, dayB: { value: null }, dayMix: { value: 0 },
  nightMap: { value: null }, waterMap: { value: null }, cloudMap: { value: null },
  cloudsOn: { value: L.clouds ? 1 : 0 },
  sunDir: { value: new THREE.Vector3(1, 0, 0) },
  moonDir: { value: new THREE.Vector3(-1, 0, 0) }, moonPos: { value: new THREE.Vector3(-60, 0, 0) }, moonLight: { value: 0 },
  auroraMap: { value: emptyTex() }, auroraOn: { value: 0 },
  tzMap: { value: emptyTex() },
  ovGrid: { value: 0 }, ovTropics: { value: 0 }, ovTz: { value: 0 }, ovTerm: { value: 0 },
};
const SHARED_GLSL = /* glsl */`
  vec2 uvFromDir(vec3 d) { return vec2(atan(-d.z, d.x) / 6.28318530718 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.14159265359 + 0.5); }
  // fraction of the Sun hidden by the Moon, seen from point P on Earth (all in Earth radii)
  float eclipseAt(vec3 P, vec3 S, vec3 moonPos) {
    vec3 M = moonPos - P;
    float along = dot(M, S);
    if (along <= 0.0) return 0.0;
    float rm = 0.2724 / along, rs = 0.004652;
    float sep = length(M - S * along) / along;
    float o = clamp((rs + rm - sep) / (2.0 * min(rs, rm)), 0.0, 1.0);
    return o * min(1.0, (rm * rm) / (rs * rs));
  }`;
const earthMat = new THREE.ShaderMaterial({
  uniforms: earthU,
  vertexShader: /* glsl */`
    varying vec2 vUv; varying vec3 vN; varying vec3 vPos;
    void main() {
      vUv = uv; vN = normalize(position);
      vec4 wp = modelMatrix * vec4(position, 1.0); vPos = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D dayA, dayB, nightMap, waterMap, cloudMap, auroraMap, tzMap;
    uniform float dayMix, cloudsOn, moonLight, auroraOn, ovGrid, ovTropics, ovTz, ovTerm;
    uniform vec3 sunDir, moonDir, moonPos;
    varying vec2 vUv; varying vec3 vN; varying vec3 vPos;
    ${SHARED_GLSL}
    float lineAt(float v, float at, float w) { return 1.0 - smoothstep(0.6 * w, 1.6 * w, abs(v - at)); }
    float gridLine(float v, float step) { float w = fwidth(v); float d = abs(fract(v / step + 0.5) - 0.5) * step; return 1.0 - smoothstep(0.5 * w, 1.5 * w, d); }
    void main() {
      vec3 N = normalize(vN);
      vec3 V = normalize(cameraPosition - vPos);
      float mu = dot(N, sunDir);                 // cosine of the sun's zenith angle here
      vec3 day = mix(texture2D(dayA, vUv).rgb, texture2D(dayB, vUv).rgb, dayMix);
      vec3 night = texture2D(nightMap, vUv).rgb;
      float water = texture2D(waterMap, vUv).r;

      vec2 gx = dFdx(vUv), gy = dFdy(vUv);
      float cloudHere = cloudsOn * textureGrad(cloudMap, vUv, gx, gy).r;
      vec3 sp = normalize(N + sunDir * (0.004 / max(mu, 0.25)));
      float shade = cloudsOn * textureGrad(cloudMap, uvFromDir(sp), gx, gy).r;
      float sunK = 1.0 - 0.985 * eclipseAt(N, sunDir, moonPos);     // the Moon's shadow during a solar eclipse

      float twi = smoothstep(-0.105, 0.0, mu);
      float diff = 1.0 - exp(-3.2 * max(mu, 0.0));
      vec3 col = day * (diff * 1.15 * sunK * (1.0 - 0.45 * shade) + 0.035 * twi * sunK);
      float low = twi * (1.0 - smoothstep(0.0, 0.25, mu));
      col *= mix(vec3(1.0), vec3(1.15, 0.78, 0.55), low);

      vec3 H = normalize(sunDir + V);
      float nh = max(dot(N, H), 0.0);
      float spec = pow(nh, 400.0) * 0.55 + pow(nh, 40.0) * 0.05;
      col += vec3(1.0, 0.93, 0.8) * spec * water * smoothstep(0.0, 0.1, mu) * (1.0 - shade) * sunK;

      // night side: moonlight, city lights (hidden by cloud), aurora
      float nightF = 1.0 - smoothstep(-0.21, -0.035, mu);
      col += day * vec3(0.55, 0.65, 0.85) * max(dot(N, moonDir), 0.0) * moonLight * 0.07 * (1.0 - twi) * (1.0 - 0.6 * cloudHere);
      col += night * nightF * 1.1 * (1.0 - 0.7 * cloudHere);
      float au = auroraOn * smoothstep(0.04, 0.55, texture2D(auroraMap, vUv).r);
      col += (vec3(0.12, 1.0, 0.42) * au + vec3(0.7, 0.12, 0.35) * au * au * 0.5) * (1.0 - smoothstep(-0.15, 0.05, mu)) * 0.95;

      float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
      float lit = smoothstep(-0.15, 0.4, mu);
      vec3 haze = mix(vec3(0.95, 0.45, 0.2), vec3(0.35, 0.6, 1.0), smoothstep(0.0, 0.35, mu));
      col += haze * fres * lit * 0.55;

      // ---- overlays ----
      float lat = asin(clamp(N.y, -1.0, 1.0)) * 57.29578, lon = atan(-N.z, N.x) * 57.29578;
      if (ovTz > 0.0) {
        float tv = texture2D(tzMap, vUv).r * 255.0;
        if (tv > 0.5) {
          float off = (tv - 60.0) * 15.0;
          float odd = mod(floor(off / 60.0 + 0.01), 2.0);
          bool part = abs(mod(off, 60.0)) > 1.0;
          vec3 tint = part ? vec3(1.0, 0.55, 0.2) : (odd > 0.5 ? vec3(0.35, 0.6, 1.0) : vec3(0.95, 0.85, 0.5));
          col = col * mix(vec3(1.0), tint * 1.25, 0.28 * ovTz) + tint * (part ? 0.05 : 0.025) * ovTz;   // faint, keeps night dark
          col = mix(col, vec3(1.0), step(0.5, fwidth(tv)) * 0.5 * ovTz);
        }
      }
      if (ovGrid > 0.0) col = mix(col, vec3(0.82, 0.9, 1.0), max(gridLine(lat, 15.0), gridLine(lon, 15.0)) * 0.32 * ovGrid);
      if (ovTropics > 0.0) {
        float w = fwidth(lat), dash = step(0.45, fract(lon / 4.0));
        col = mix(col, vec3(1.0), lineAt(lat, 0.0, w) * 0.55 * ovTropics);
        col = mix(col, vec3(1.0, 0.72, 0.3), (lineAt(lat, 23.44, w) + lineAt(lat, -23.44, w)) * dash * 0.8 * ovTropics);
        col = mix(col, vec3(0.5, 0.85, 1.0), (lineAt(lat, 66.56, w) + lineAt(lat, -66.56, w)) * dash * 0.8 * ovTropics);
      }
      if (ovTerm > 0.0) {
        // sunset line, end of civil twilight (sun 6° down, dashed) and full night (18° down, dotted);
        // dashes are measured along the line: distance around the sub-solar axis
        float w = fwidth(mu);
        vec3 ax = normalize(cross(sunDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-4));
        float along = atan(dot(N, cross(sunDir, ax)), dot(N, ax)) * 57.29578;
        col = mix(col, vec3(1.0, 0.62, 0.25), lineAt(mu, 0.0, w) * 0.9 * ovTerm);
        col = mix(col, vec3(0.65, 0.7, 1.0), lineAt(mu, -0.1045, w) * step(0.45, fract(along / 2.5)) * 0.6 * ovTerm);
        col = mix(col, vec3(0.5, 0.55, 0.95), lineAt(mu, -0.3090, w) * step(0.7, fract(along / 1.2)) * 0.5 * ovTerm);
      }

      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 384, 192), earthMat);
scene.add(earth);

// ---------- clouds ----------
const cloudU = { cloudMap: earthU.cloudMap, sunDir: earthU.sunDir, moonDir: earthU.moonDir, moonPos: earthU.moonPos, moonLight: earthU.moonLight, opacity: { value: L.clouds ? 1 : 0 } };
const cloudMat = new THREE.ShaderMaterial({
  uniforms: cloudU,
  vertexShader: /* glsl */`
    varying vec2 vUv; varying vec3 vN; varying vec3 vPos;
    void main() { vUv = uv; vN = normalize(position); vec4 wp = modelMatrix * vec4(position, 1.0); vPos = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
  fragmentShader: /* glsl */`
    uniform sampler2D cloudMap; uniform vec3 sunDir, moonDir, moonPos; uniform float opacity, moonLight;
    varying vec2 vUv; varying vec3 vN; varying vec3 vPos;
    ${SHARED_GLSL}
    void main() {
      vec3 N = normalize(vN);
      float mu = dot(N, sunDir);
      float a = texture2D(cloudMap, vUv).r * opacity;
      float twi = smoothstep(-0.12, 0.02, mu);
      float sunK = 1.0 - 0.985 * eclipseAt(N, sunDir, moonPos);
      float diff = 1.0 - exp(-3.4 * max(mu, 0.0));
      vec3 c = vec3(1.0) * (diff * 1.05 + 0.03 * twi) * sunK;
      float low = twi * (1.0 - smoothstep(0.0, 0.2, mu));
      c *= mix(vec3(1.0), vec3(1.2, 0.72, 0.48), low);
      // night: clouds stay visible as a dim blue-grey (as in night satellite views), brighter under the Moon
      c += (vec3(0.032, 0.039, 0.056) + vec3(0.5, 0.6, 0.8) * max(dot(N, moonDir), 0.0) * moonLight * 0.16) * (1.0 - twi);
      a *= mix(0.6, 1.0, twi);
      gl_FragColor = vec4(c, a);
      #include <colorspace_fragment>
    }`,
  transparent: true, depthWrite: false,
});
const cloudMesh = new THREE.Mesh(new THREE.SphereGeometry(1.0035, 256, 128), cloudMat);
cloudMesh.visible = L.clouds;
scene.add(cloudMesh);

// ---------- atmosphere glow beyond the limb ----------
const atmoMat = new THREE.ShaderMaterial({
  uniforms: { sunDir: earthU.sunDir },
  vertexShader: /* glsl */`
    varying vec3 vPos;
    void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vPos = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
  fragmentShader: /* glsl */`
    uniform vec3 sunDir; varying vec3 vPos;
    void main() {
      vec3 rd = normalize(vPos - cameraPosition);
      float t = -dot(cameraPosition, rd);
      vec3 P = cameraPosition + rd * max(t, 0.0);
      float h = length(P) - 1.0;
      if (h < 0.0) discard;
      float dens = exp(-h / 0.012);
      vec3 n = normalize(P);
      float mu = dot(n, sunDir);
      float lit = smoothstep(-0.3, 0.25, mu);
      vec3 c = mix(vec3(1.0, 0.45, 0.15), vec3(0.32, 0.58, 1.0), smoothstep(-0.05, 0.3, mu));
      gl_FragColor = vec4(c * dens * lit * 1.1, 1.0);
      #include <colorspace_fragment>
    }`,
  side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});
scene.add(new THREE.Mesh(new THREE.SphereGeometry(1.08, 128, 64), atmoMat));

// ---------- sky: stars, Sun, Moon ----------
const sunSprite = makeSun();
scene.add(sunSprite);
let stars = null, moonMesh = null, moonNow = null;
const markers = makeMarkers(renderer.getPixelRatio());
markers.visible = false;              // until a feed has delivered something
scene.add(markers);

// ---------- live events ----------
const EV = { quakes: [], launches: [], aurora: null, eclipses: [], failed: new Set(), shown: [], pulse: false };
const upcomingLaunches = () => EV.launches.filter(l => !/^(Success|Failure|Partial Failure)$/i.test(l.status) && l.time > Date.now() - 3 * 3600000);
function refreshMarkers() {
  EV.shown = [...(L.quakes ? EV.quakes : []), ...(L.launches ? upcomingLaunches() : [])];
  const now = Date.now();
  if (EV.shown.length) setMarkers(markers, EV.shown, now);
  markers.visible = EV.shown.length > 0;
  EV.pulse = EV.shown.some(e => e.kind === 'quake' ? now - e.time < 86400000 : e.time - now < 86400000);
  dirty = true;
}
async function pollFeed(name, fn, everyMs) {
  if (SHOT) return;
  try { await fn(); EV.failed.delete(name); }
  catch (e) { EV.failed.add(name); console.warn('feed', name, e.message || e); }
  renderEvents(); refreshMarkers();
  setTimeout(() => pollFeed(name, fn, everyMs), everyMs);
}
function startFeeds() {
  pollFeed('quakes', async () => { EV.quakes = await loadQuakes(); }, 5 * 60000);
  pollFeed('launches', async () => { EV.launches = await loadLaunches(); }, 30 * 60000);
  pollFeed('aurora', async () => {
    const a = await loadAurora();
    EV.aurora?.tex.dispose(); EV.aurora = a;
    earthU.auroraMap.value = a.tex; earthU.auroraOn.value = L.aurora ? 1 : 0;
  }, 15 * 60000);
}
function updateEclipses() {
  try { EV.eclipses = nextEclipses(simDate(), 4); } catch (e) { EV.eclipses = []; }
}

// ---------- sun, moon, HUD, sliders ----------
const fmtLL = (lat, lon) => `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;
let lastHud = '', cloudsDate = null, tzDay = '';
const tmpM = new THREE.Vector3();
function updateSun() {
  const d = simDate();
  const s = subsolarPoint(d);
  earthU.sunDir.value.fromArray(lonLatToVec(s.lon, s.lat));
  placeSun(sunSprite, s.lon, s.lat);
  if (stars) orientSky(stars, s.gmst);
  try {
    moonNow = moonState(d);
    const v = lonLatToVec(moonNow.lon, moonNow.lat);
    earthU.moonDir.value.fromArray(v);
    earthU.moonPos.value.fromArray(v).multiplyScalar(moonNow.dist);
    earthU.moonLight.value = Math.pow(moonNow.frac, 1.5);
    if (moonMesh) placeMoon(moonMesh, tmpM.copy(earthU.moonPos.value));
  } catch { }
  syncTextures();
  if (L.tz) updateTzOverlay();
  if (sky.S.active) sky.update(d);
  updateSats(d, s);

  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const hud = time + '|' + d.toDateString();
  if (hud !== lastHud) {
    lastHud = hud;
    $('hud-time').textContent = time;
    $('hud-date').textContent = d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      + '  ·  ' + d.toISOString().slice(11, 16) + ' UTC';
  }
  if (sky.S.active) skyHud(d);
  else {
    $('hud-sun').textContent = 'Sun overhead: ' + fmtLL(s.lat, s.lon);
    $('hud-moon').textContent = moonNow ? `Moon: ${moonNow.name.toLowerCase()}, ${Math.round(moonNow.frac * 100)}% lit` + (cloudsDate ? `  ·  Clouds: ${cloudsDate}` : '') : '';
  }
  $('hud-mode').textContent = T.live ? '' : !T.playing ? 'Paused' : T.speed === 'year' ? 'Year in 1 min' : T.speed === 1 ? 'Replay' : T.speed === 3600 ? '1 h/s' : 'Day in 10 s';

  if (T.scrubbing !== 'time') $('timeSl').value = d.getHours() * 60 + d.getMinutes();
  if (T.scrubbing !== 'date') $('dateSl').value = dayOfYear(d);
  $('timeLbl').textContent = time;
  $('dateLbl').textContent = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  refreshInfo();
}
function skyHud(d) {
  const S = sky.S;
  const local = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: S.tz || 'UTC' });
  $('hud-sun').textContent = `Looking up from ${S.title} · ${local} there`;
  const sa = S.sunAlt;
  const sunTxt = sa > 0 ? `Sun ${Math.round(sa)}° up` : sa > -6 ? 'Twilight' : sa > -12 ? 'Nautical twilight' : sa > -18 ? 'Astronomical twilight' : 'Night';
  const m = moonNow ? `Moon ${Math.round(moonNow.frac * 100)}% lit, ${S.moonAlt > 0 ? Math.round(S.moonAlt) + '° up' : 'below the horizon'}` : '';
  $('hud-moon').textContent = sunTxt + (m ? '  ·  ' + m : '');
}
function dayOfYear(d) { return Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(d.getFullYear(), 0, 1)) / 86400000); }

// time-zone overlay texture: rebuilt when the date changes (daylight saving)
function updateTzOverlay() {
  const d = simDate(), k = d.toISOString().slice(0, 10);
  if (k === tzDay) return;
  const r = tzOffsetRaster(d);
  if (!r) return;
  tzDay = k;
  const old = earthU.tzMap.value;
  const t = new THREE.DataTexture(r.px, r.w, r.h, THREE.RedFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.NearestFilter; t.needsUpdate = true;
  earthU.tzMap.value = t; old.dispose(); dirty = true;
}
// zone labels along the equator, one per hour of the sea zones
const tzLabels = [];
for (let h = -11; h <= 12; h++) {
  const el = document.createElement('div'); el.className = 'tzl'; el.textContent = offsetLabel(h * 60);
  $('tzlabels').appendChild(el); tzLabels.push({ el, v: new THREE.Vector3().fromArray(lonLatToVec(h * 15, 0)) });
}
function positionTzLabels() {
  $('tzlabels').hidden = !L.tz;
  if (!L.tz) return;
  const cam = tmpV2.copy(camera.position).normalize();
  for (const t of tzLabels) {
    const facing = t.v.dot(cam) > 0.3;
    t.el.style.visibility = facing ? 'visible' : 'hidden';
    if (!facing) continue;
    tmpV.copy(t.v).multiplyScalar(1.002).project(camera);
    t.el.style.transform = `translate(${(tmpV.x + 1) / 2 * innerWidth}px, ${(1 - tmpV.y) / 2 * innerHeight}px) translate(-50%, -50%)`;
  }
}

// ---------- controls UI ----------
function setUi() {
  $('live').classList.toggle('on', T.live);
  $('play').textContent = T.playing ? '❚❚' : '▶';
  for (const b of $('speeds').children) b.classList.toggle('on', !T.live && T.playing && String(T.speed) === b.dataset.speed);
  for (const k of LAYERS) { const c = $('ly-' + k); if (c) c.checked = L[k]; }
  dirty = true;
}
function goLive() { T.live = true; T.playing = true; T.speed = 1; T.sim = Date.now(); setUi(); updateSun(); }
function setSpeed(sp) {
  if (sp === 1 && T.live) return;
  T.speed = sp; T.playing = true; T.live = false; T.yearAcc = 0; setUi(); updateSun();
}
function togglePlay() {
  if (T.live) { T.live = false; T.playing = false; }
  else T.playing = !T.playing;
  setUi(); updateSun();
}
function setTime(ms) { T.live = false; T.playing = false; T.sim = ms; setUi(); updateSun(); updateEclipses(); renderEvents(); }
function applyLayers() {
  earthU.cloudsOn.value = L.clouds ? 1 : 0; cloudU.opacity.value = L.clouds ? 1 : 0; cloudMesh.visible = L.clouds;
  if (moonMesh) moonMesh.visible = L.moon;
  earthU.auroraOn.value = L.aurora && EV.aurora ? 1 : 0;
  earthU.ovGrid.value = L.grid ? 1 : 0; earthU.ovTropics.value = L.tropics ? 1 : 0; earthU.ovTerm.value = L.terminator ? 1 : 0;
  earthU.ovTz.value = L.tz ? 1 : 0;
  if (L.tz) updateTzOverlay();
  for (const k of ['atmo', 'ground', 'lines', 'names', 'milky', 'roman']) sky.S[k] = L[k];
  if (sky.S.active) sky.setLayer('atmo', L.atmo);
  updateSats(simDate(), subsolarPoint(simDate()));
  refreshMarkers(); saveLayers(); setUi();
}
function toggleLayer(k, on = !L[k]) { L[k] = on; applyLayers(); }

$('live').onclick = goLive;
$('play').onclick = togglePlay;
for (const b of $('speeds').children) b.onclick = () => setSpeed(b.dataset.speed === 'year' ? 'year' : Number(b.dataset.speed));
for (const k of LAYERS) { const c = $('ly-' + k); if (c) c.onchange = () => toggleLayer(k, c.checked); }
function togglePanel(id, btn) {
  const p = $(id), open = p.hidden;
  for (const other of ['layers', 'events']) if (other !== id) { $(other).hidden = true; $('btn-' + other).classList.remove('on'); }
  p.hidden = !open; $(btn).classList.toggle('on', open);
  if (id === 'events' && open) { updateEclipses(); renderEvents(); }
}
$('btn-layers').onclick = () => togglePanel('layers', 'btn-layers');
$('btn-events').onclick = () => togglePanel('events', 'btn-events');
for (const x of document.querySelectorAll('.panel .x')) x.onclick = () => togglePanel(x.closest('.panel').id, 'btn-' + x.closest('.panel').id);
for (const [id, kind] of [['timeSl', 'time'], ['dateSl', 'date']]) {
  const el = $(id);
  el.addEventListener('pointerdown', () => { T.scrubbing = kind; T.live = false; T.playing = false; setUi(); });
  el.addEventListener('pointerup', () => { T.scrubbing = null; updateSun(); });
  el.addEventListener('input', () => {
    T.live = false; T.playing = false;
    const d = simDate();
    if (kind === 'time') { const m = Number(el.value); d.setHours(Math.floor(m / 60), m % 60, 0, 0); }
    else { const nd = new Date(d.getFullYear(), 0, 1 + Number(el.value), d.getHours(), d.getMinutes()); d.setTime(nd.getTime()); }
    T.sim = d.getTime(); setUi(); updateSun();
  });
}

// ---------- events panel ----------
const fmtWhen = d => d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined, hour: '2-digit', minute: '2-digit' });
function row(title, sub, onGo) {
  const li = document.createElement('li');
  const t = document.createElement('div'); t.className = 'et';
  const b = document.createElement('b'); b.textContent = title;
  const s = document.createElement('span'); s.textContent = sub;
  t.append(b, s);
  li.append(t);
  if (onGo) { const go = document.createElement('button'); go.className = 'btn go'; go.textContent = 'Go'; go.onclick = onGo; li.append(go); }
  return li;
}
function section(titleText, items, emptyText) {
  const sec = document.createElement('section');
  const h = document.createElement('h4'); h.textContent = titleText; sec.appendChild(h);
  if (!items.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = emptyText; sec.appendChild(p); }
  else { const ul = document.createElement('ul'); ul.append(...items); sec.appendChild(ul); }
  return sec;
}
function renderEvents() {
  const box = $('events-body');
  if (!box || $('events').hidden) return;
  if (sky.S.active) { renderTonight(box); return; }
  const now = Date.now();
  const ecl = EV.eclipses.map(e => row(
    `${e.kind[0].toUpperCase() + e.kind.slice(1)} ${e.type} eclipse${e.kind === 'penumbral' ? ' (subtle)' : ''}`,
    fmtWhen(e.peak) + (e.type === 'solar' && Number.isFinite(e.lat) ? ` · greatest near ${fmtLL(e.lat, e.lon)}` : ''),
    () => goEclipse(e)));
  const launches = upcomingLaunches().slice(0, 6).map(l => row(l.name, `${countdown(l.time, now)} · ${l.location || l.pad}`, () => { if (!L.launches) toggleLayer('launches', true); flyTo(l.lon, l.lat, 2.4); showEvent(l); }));
  const quakes = [...EV.quakes].sort((a, b) => b.mag - a.mag).slice(0, 6).map(q => row(`M${q.mag.toFixed(1)} · ${q.place}`, ago(q.time, now), () => { if (!L.quakes) toggleLayer('quakes', true); flyTo(q.lon, q.lat, 2.4); showEvent(q); }));
  const au = [];
  if (EV.aurora) {
    const a = EV.aurora;
    au.push(row(`North up to ${a.north}% · South up to ${a.south}%`, `Aurora chance, NOAA forecast for ${a.forecast.toISOString().slice(11, 16)} UTC`, () => {
      if (!L.aurora) toggleLayer('aurora', true);
      const north = a.north >= a.south; flyTo(Math.round(subsolarPoint(new Date()).lon + 180), north ? 68 : -68, 2.6);
      goLive();
    }));
  }
  const offline = EV.failed.size === 3 ? 'Live feeds are unavailable here (offline, or this page can’t reach other sites).' : 'Not available right now.';
  box.replaceChildren(
    section('Eclipses', ecl, 'Calculating…'),
    section('Rocket launches', launches, EV.failed.has('launches') ? offline : 'Loading…'),
    section('Strongest earthquakes, past week', quakes, EV.failed.has('quakes') ? offline : 'Loading…'),
    section('Aurora', au, EV.failed.has('aurora') ? offline : 'Loading…'));
}
// the Tonight panel in the sky view: when it gets dark there, and what's worth looking at
let tonightKey = '';
function renderTonight(box) {
  const S = sky.S, n = sky.tonight();
  const key = S.lat + ',' + S.lon + ',' + (n.set?.getTime() ?? 0) + ',' + n.planets.length + ',' + (SATS.S ? stationPasses().length + SATS.passes.key : '') + ',' + (n.roman?.length || 0);
  if (key === tonightKey && box.childElementCount) return;
  tonightKey = key;
  const tf = d => d ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: S.tz || 'UTC' }) : '—';
  const where = (alt, az) => `${Math.round(alt)}° up, ${sky.fmtAzAlt({ az, alt }).split(', ')[1]}`;
  const go = b => () => { setTime(b.date.getTime()); sky.lookTo(b.az, b.alt); };
  const head = document.createElement('p'); head.className = 'empty';
  head.textContent = n.polar === 'day' ? `${S.title}: the Sun doesn't set tonight (midnight sun).`
    : n.polar === 'night' ? `${S.title}: polar night, the Sun doesn't rise.`
    : `${S.title} · sunset ${tf(n.set)} · ${n.dark ? 'fully dark ' + tf(n.dark) + '–' + tf(n.dawn) : 'never fully dark'} · sunrise ${tf(n.rise)} (local time)`;
  const planets = n.planets.map(p => row(`${p.name}${p.faint ? ' (binoculars)' : ''}`,
    `best ${tf(p.date)}, ${where(p.alt, p.az)} · up ${tf(p.from)}–${tf(p.to)} · mag ${p.mag.toFixed(1)}`, go(p)));
  const moon = [];
  if (n.moon) {
    const m = n.moon, pct = Math.round(m.frac * 100);
    moon.push(row(`Moon, ${pct}% lit`, (m.best ? `best ${tf(m.best.date)}, ${where(m.best.alt, m.best.az)} · ` : 'not up while it’s dark · ') + `rises ${tf(m.rise)}, sets ${tf(m.set)}`,
      m.best ? go(m.best) : null));
  }
  const showers = n.showers.map(sh => row(`${sh.name} meteors`,
    (sh.daysToPeak === 0 ? 'peak tonight' : sh.daysToPeak > 0 ? `peak in ${sh.daysToPeak} days` : `peaked ${-sh.daysToPeak} days ago`) + ` · up to ${sh.zhr}/hour at peak`
    + (sh.best ? ` · radiant best ${tf(sh.best.date)}, ${where(sh.best.alt, sh.best.az)}` : ' · radiant too low here'),
    sh.best ? go(sh.best) : null));
  const dirName = az => sky.fmtAzAlt({ az, alt: 10 }).split(', ')[1];
  const day = d => d.toLocaleDateString(undefined, { weekday: 'short', timeZone: S.tz || 'UTC' });
  const passes = stationPasses().slice(0, 6).map(p => row(`${p.sp.label} · ${day(p.visStart)} ${tf(p.visStart)}`,
    `${Math.max(1, Math.round((p.visEnd - p.visStart) / 60000))} min · up to ${Math.round(p.maxElev)}° · ${dirName(p.visStartAz)} → ${dirName(p.endAz)} · mag ${p.mag.toFixed(1)}`,
    () => { setTime(p.visStart.getTime() - 20000); T.playing = true; T.speed = 1; setUi(); sky.lookTo(p.visStartAz + ((p.maxAz - p.visStartAz + 540) % 360 - 180) * 0.4, Math.min(40, p.maxElev * 0.6)); }));
  const rsize = d => d >= 1 ? `${d.toFixed(1)}°` : `${Math.round(d * 60)}′`;
  const roman = (n.roman || []).map(t => {
    const month = d => d.toLocaleDateString(undefined, { month: 'long', timeZone: S.tz || 'UTC' });
    const target = t.best || t.next;
    const when = t.best ? `best ${tf(t.best.date)}, ${where(t.best.alt, t.best.az)}`
      : t.next ? `not up while it’s dark tonight · well placed again from ${month(t.next.date)}`
      : 'never gets high in a dark sky here';
    return row(`${t.name}`, `${when} · ${t.what} · ${rsize(t.size)} across`, target ? () => {
      if (!L.roman) toggleLayer('roman', true);
      setTime(target.date.getTime());
      const p = sky.romanNow(t); sky.lookTo(p.az, p.alt, t.size * 2.2);
    } : null);
  });
  box.replaceChildren(head,
    ...(roman.length ? [section('Roman Space Telescope first images', roman, '')] : []),
    section('Space station passes (next 3 days)', passes, SATS.S ? 'No visible passes of the ISS, Tiangong or Hubble in the next 3 days.' : 'Satellite data not loaded.'),
    section('Planets', planets, 'No bright planets up while it’s dark.'),
    section('Moon', moon, '—'),
    ...(showers.length ? [section('Meteor showers', showers, '')] : []));
}
function goEclipse(e) {
  setTime(e.peak.getTime());
  if (e.type === 'solar' && Number.isFinite(e.lat)) { flyTo(e.lon, e.lat, 2.3); return; }
  // lunar: stand off to the side so both the Earth and the darkened Moon are in view
  if (!L.moon) toggleLayer('moon', true);
  const m = moonState(e.peak), dir = new THREE.Vector3().fromArray(lonLatToVec(m.lon, m.lat));
  const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
  const to = dir.clone().negate().multiplyScalar(Math.cos(0.3)).add(side.multiplyScalar(Math.sin(0.3))).normalize();
  flyToDir(to, 6.5);
}

// ---------- camera ----------
function placeCamera(lon, lat, dist) {
  camera.position.fromArray(lonLatToVec(lon, lat)).multiplyScalar(dist);
  camera.lookAt(0, 0, 0);
  controls.update();
}

// ---------- interaction ----------
let lastInteract = performance.now();
const IDLE_MS = 30000;
controls.autoRotateSpeed = 0.35;               // positive = camera drifts west, so the planet turns east like the real one
function interacted() { lastInteract = performance.now(); controls.autoRotate = false; $('hint').style.opacity = 0; }
controls.addEventListener('start', () => { interacted(); cancelFly(); });
controls.addEventListener('end', () => { lastInteract = performance.now(); });
renderer.domElement.addEventListener('wheel', interacted, { passive: true });

let fly = null;
function cancelFly() { if (fly) { fly = null; controls.enabled = true; } }
function flyToDir(dirVec, dist) {
  const from = camera.position.clone();
  fly = { from: from.clone().normalize(), to: dirVec.clone().normalize(), r0: from.length(), r1: dist ?? from.length(), t0: performance.now(), dur: 1500 };
  controls.enabled = false; interacted();
}
function flyTo(lon, lat, dist) {
  const cur = camera.position.length();
  flyToDir(new THREE.Vector3().fromArray(lonLatToVec(lon, lat)), dist === undefined ? cur : Math.min(cur, dist));
}
const raycaster = new THREE.Raycaster();
function pickEarth(x, y) {
  raycaster.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1), camera);
  return raycaster.intersectObject(earth)[0] || null;
}
let clickTimer = null;
renderer.domElement.addEventListener('dblclick', e => {
  clearTimeout(clickTimer);
  if (sky.S.active) return;
  const hit = pickEarth(e.clientX, e.clientY);
  if (!hit) return;
  const r = camera.position.length();
  flyToDir(hit.point, Math.max(controls.minDistance + 0.1, Math.min(r, r * 0.6 + 0.4)));
});
function stepFly(t) {
  const k = Math.min(1, (t - fly.t0) / fly.dur);
  const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  const q = new THREE.Quaternion().setFromUnitVectors(fly.from, fly.to);
  const dir = fly.from.clone().applyQuaternion(new THREE.Quaternion().slerp(q, e));
  camera.position.copy(dir.multiplyScalar(fly.r0 + (fly.r1 - fly.r0) * e));
  camera.lookAt(0, 0, 0);
  if (k >= 1) { cancelFly(); controls.update(); }
}

// click (no drag): an event marker if one is under the pointer, otherwise the place
const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3();
function pickMarker(x, y) {
  if (!markers.visible) return null;
  const cam = tmpV2.copy(camera.position).normalize();
  let best = null, bestD = 14;
  for (const e of EV.shown) {
    const v = lonLatToVec(e.lon, e.lat);
    if (v[0] * cam.x + v[1] * cam.y + v[2] * cam.z < 0.1) continue;
    tmpV.fromArray(v).multiplyScalar(1.003).project(camera);
    const d = Math.hypot((tmpV.x + 1) / 2 * innerWidth - x, (1 - tmpV.y) / 2 * innerHeight - y);
    if (d < bestD) { bestD = d; best = e; }
  }
  return best;
}
let down = null, infoAt = null, infoEvent = null, lastInfo = 0;
renderer.domElement.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!down || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), quick = performance.now() - down.t < 400;
  down = null;
  if (moved > 5 || !quick) return;
  clearTimeout(clickTimer);
  const x = e.clientX, y = e.clientY;
  if (sky.S.active) { showSkyObj(pickSatSky(x, y) || sky.pick(x, y)); return; }
  clickTimer = setTimeout(() => {           // wait a moment so a double-click flies instead
    const ev = pickMarker(x, y);
    if (ev) { showEvent(ev); return; }
    const sat = pickSatGlobe(x, y);
    if (sat) { showSkyObj(sat); return; }
    const hit = pickEarth(x, y);
    if (!hit) { closeInfo(); return; }
    showPlace(hit.point.clone().normalize());
  }, 260);
});
function showPlace(v) { infoAt = v; infoEvent = null; skyObj = null; lastInfo = 0; refreshInfo(true); }
let skyObj = null;          // a card that isn't a place on the globe: { ...card, anchor() -> screen {x, y} or null }
function showSkyObj(o) {
  infoAt = null; infoEvent = null; skyObj = o;
  if (!o) { closeInfo(); return; }
  if (!o.anchor) o.anchor = () => sky.screenOf(o.world);
  fillCard(o); positionInfo();
}
function showEvent(ev) { infoEvent = ev; infoAt = new THREE.Vector3().fromArray(lonLatToVec(ev.lon, ev.lat)); lastInfo = 0; refreshInfo(true); }
function closeInfo() { infoAt = null; infoEvent = null; skyObj = null; $('info').classList.remove('show'); $('pin').classList.remove('show'); dirty = true; }
document.querySelector('#info .x').onclick = closeInfo;
function fillCard({ title, sub, big, date, rows, link, noLook }) {
  const box = $('info');
  box.classList.toggle('nolook', !!noLook);
  box.querySelector('h3').textContent = title;
  box.querySelector('.ll').textContent = sub;
  box.querySelector('.big').textContent = big;
  box.querySelector('.date').textContent = date;
  box.querySelector('.rows').replaceChildren(...rows.filter(Boolean).map(r => { const d = document.createElement('div'); d.className = 'row'; d.textContent = r; return d; }));
  const a = box.querySelector('.more');
  a.hidden = !link; if (link) { a.href = link.href; a.textContent = link.text; }
  box.classList.add('show');
}
function refreshInfo(force) {
  if (!infoAt) return;
  const now = performance.now();
  if (!force && now - lastInfo < 250) return;
  lastInfo = now;
  const e = infoEvent;
  if (e && e.kind === 'quake') {
    fillCard({ title: `M${e.mag.toFixed(1)} earthquake`, sub: e.place, big: ago(e.time, Date.now()), date: fmtWhen(e.time) + ' (your time)',
      rows: [`Depth ${Math.round(e.depth)} km · ${fmtLL(e.lat, e.lon)}`], link: { href: e.url, text: 'Details at USGS ↗' } });
  } else if (e && e.kind === 'launch') {
    fillCard({ title: e.name, sub: [e.rocket, e.provider].filter(Boolean).join(' · '), big: countdown(e.time, Date.now()), date: fmtWhen(e.time) + ' (your time)',
      rows: [`${e.pad}${e.location ? ', ' + e.location : ''}`, e.statusName ? 'Status: ' + e.statusName : '', e.mission ? e.mission.slice(0, 220) + (e.mission.length > 220 ? '…' : '') : ''],
      link: { href: 'https://www.google.com/search?q=' + encodeURIComponent(e.name + ' launch'), text: 'Search for this launch ↗' } });
  } else {
    const ll = vecToLonLat(infoAt.x, infoAt.y, infoAt.z);
    const r = describe(ll.lat, ll.lon, simDate());
    fillCard({ title: r.title, sub: r.sub, big: r.localTime, date: r.localDate, rows: ['☀ ' + r.sunLine, r.riseSet] });
  }
  positionInfo();
}
function positionInfo() {
  if (!infoAt && !skyObj) return;
  const box = $('info'), pin = $('pin');
  let facing, x, y;
  if (skyObj) {
    const p = skyObj.anchor();
    facing = !!p; x = p?.x ?? 0; y = p?.y ?? 0;
  } else {
    facing = infoAt.dot(tmpV.copy(camera.position).normalize()) > 0.08;
    tmpV.copy(infoAt).multiplyScalar(1.001).project(camera);
    x = (tmpV.x + 1) / 2 * innerWidth; y = (1 - tmpV.y) / 2 * innerHeight;
  }
  pin.classList.toggle('show', facing);
  box.style.visibility = facing ? 'visible' : 'hidden';
  pin.style.transform = `translate(${x}px, ${y}px)`;
  const w = box.offsetWidth, h = box.offsetHeight;
  let bx = x + 18, by = y - h / 2;
  if (bx + w > innerWidth - 10) bx = x - 18 - w;
  bx = Math.max(10, Math.min(innerWidth - w - 10, bx));
  by = Math.max(10, Math.min(innerHeight - h - 80, by));
  box.style.transform = `translate(${bx}px, ${by}px)`;
}

// search
setupSearch({
  input: $('search'), list: $('results'), getPlaces,
  onPick: r => {
    if (sky.S.active) { closeInfo(); fadeSwap(() => enterSky(r.lon, r.lat)); return; }
    const v = new THREE.Vector3().fromArray(lonLatToVec(r.lon, r.lat)); flyTo(r.lon, r.lat, 2.0); showPlace(v);
  },
});

// keyboard
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && (e.target.type === 'text' || e.target.type === 'search')) return;
  if (e.target.tagName === 'INPUT' && e.key.startsWith('Arrow')) return;
  if (e.key === 'F11' || (e.key === 'Enter' && e.altKey)) { e.preventDefault(); toggleFullscreen(); }
  else if (e.key === 'Escape') { if (infoAt || skyObj) closeInfo(); else if (sky.S.active) backToEarth(); else host?.postMessage('exit-fullscreen'); }
  else if (sky.S.active && e.key.startsWith('Arrow')) { e.preventDefault(); const st = sky.S.fov / 12; sky.nudge(e.key === 'ArrowLeft' ? -st : e.key === 'ArrowRight' ? st : 0, e.key === 'ArrowUp' ? st : e.key === 'ArrowDown' ? -st : 0); }
  else if (sky.S.active && (e.key === '+' || e.key === '=')) sky.setFov(sky.S.fov / 1.25);
  else if (sky.S.active && (e.key === '-' || e.key === '_')) sky.setFov(sky.S.fov * 1.25);
  else if (sky.S.active && (e.key === 'a' || e.key === 'A')) toggleLayer('atmo');
  else if (sky.S.active && (e.key === 'h' || e.key === 'H')) toggleLayer('ground');
  else if (sky.S.active && (e.key === 'k' || e.key === 'K')) toggleLayer('lines');
  else if (sky.S.active && (e.key === 'n' || e.key === 'N')) toggleLayer('names');
  else if ((e.key === 'u' || e.key === 'U') && infoAt && !sky.S.active) lookUpHere();
  else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  else if (e.key === '/' || (e.key === 'f' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); $('search').focus(); }
  else if (e.key === 'l' || e.key === 'L') goLive();
  else if (sky.S.active) return;
  else if (e.key === 'c' || e.key === 'C') toggleLayer('clouds');
  else if (e.key === 'g' || e.key === 'G') toggleLayer('grid');
  else if (e.key === 'm' || e.key === 'M') toggleLayer('moon');
});
function toggleFullscreen() {
  if (host) { host.postMessage('fullscreen'); return; }
  try {
    const p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    p?.catch?.(() => {});
  } catch { }
}
$('fs').onclick = toggleFullscreen;

// hide the controls when the mouse rests (not while a panel or the search box is in use)
let idleTimer = null;
function wake() {
  document.body.classList.remove('idle'); clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const busy = $('bar').matches(':hover') || !$('layers').hidden || !$('events').hidden || document.activeElement === $('search') || $('searchbox').matches(':hover');
    if (!busy) document.body.classList.add('idle'); else wake();
  }, 4000);
}
for (const ev of ['pointermove', 'pointerdown', 'keydown']) window.addEventListener(ev, wake);
wake();

// ---------- satellites ----------
const SATS = { S: null, w: null, date: '', labels: [], issLine: null, lineAt: 0, fr: null, passes: { key: '', list: [] } };
function satsVisible() { return SATS.w && L.sats; }
function updateSats(d, s) {
  if (!SATS.w) return;
  const w = SATS.w, gmst = gmstDeg(d) * Math.PI / 180;
  w.globeU.gmst.value = gmst;
  w.globeU.sunApp.value.copy(earthU.sunDir.value);
  w.skyU.sunE.value.fromArray(sunEcef(s.lat, s.lon));
  if (L.sats) w.update(d.getTime());
  w.globe.visible = L.sats && !sky.S.active; w.sky.visible = L.sats;
  // the ISS's path over the next orbit, on the globe
  if (L.sats && !sky.S.active && Math.abs(d - SATS.lineAt) > 20000) drawIssPath(d);
  if (SATS.issLine) SATS.issLine.visible = L.sats && !sky.S.active;
}
const appOf = p => new THREE.Vector3(p[0], p[2], -p[1]).divideScalar(SAT_RE);     // Earth-fixed km -> globe frame
function drawIssPath(d) {
  const iss = SATS.S.specials.find(x => x.label === 'ISS');
  if (!iss) return;
  SATS.lineAt = d.getTime();
  const pts = track(iss.satrec, d, 93, 30).map(appOf);
  if (pts.length < 2) return;
  const col = new Float32Array(pts.length * 3);
  pts.forEach((_, k) => { const f = 1 - k / pts.length; col.set([1.0 * f, 0.7 * f, 0.3 * f], k * 3); });
  const g = new THREE.BufferGeometry().setFromPoints(pts);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (!SATS.issLine) {
    SATS.issLine = new THREE.Line(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }));
    SATS.issLine.frustumCulled = false; scene.add(SATS.issLine);
  } else { SATS.issLine.geometry.dispose(); SATS.issLine.geometry = g; }
}
// labels for the stations and Hubble, in either view
function placeSatLabels() {
  for (const l of SATS.labels) {
    let p = null;
    if (satsVisible()) {
      const e = preciseEcef(l.sp.satrec, simDate());
      if (e) p = sky.S.active ? skySatScreen(e, true) : globeSatScreen(e);
    }
    l.el.style.display = p ? 'block' : 'none';
    if (p) l.el.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
  }
}
const _v = new THREE.Vector3(), _c = new THREE.Vector3();
function globeSatScreen(e) {
  const q = appOf(e);
  // hidden behind the Earth? (does the line from the camera to it cross the globe first?)
  _c.copy(camera.position); const dv = _v.copy(q).sub(_c), len = dv.length(); dv.divideScalar(len);
  const b = _c.dot(dv), h = b * b - (_c.lengthSq() - 1);
  if (h > 0) { const t = -b - Math.sqrt(h); if (t > 0 && t < len) return null; }
  q.project(camera);
  if (q.z > 1 || Math.abs(q.x) > 1.05 || Math.abs(q.y) > 1.05) return null;
  return { x: (q.x + 1) / 2 * innerWidth, y: (1 - q.y) / 2 * innerHeight };
}
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function skyLocal(e) {
  const fr = SATS.fr, dd = [e[0] - fr.obs[0], e[1] - fr.obs[1], e[2] - fr.obs[2]], r = Math.hypot(...dd);
  return new THREE.Vector3(dot3(dd, fr.east), dot3(dd, fr.up), -dot3(dd, fr.north)).divideScalar(r);
}
// screen position in the sky view; for labels, only while it's lit and the sky is dark enough to see it
function skySatScreen(e, onlyVisible) {
  if (!SATS.fr) return null;
  const l = skyLocal(e);
  if (L.ground && l.y < 0) return null;
  if (onlyVisible) {
    const s = subsolarPoint(simDate()), sun = sunEcef(s.lat, s.lon), d = dot3(e, sun);
    if (d < 0 && Math.hypot(e[0] - d * sun[0], e[1] - d * sun[1], e[2] - d * sun[2]) < SAT_RE) return null;
    if (L.atmo && sky.S.sunAlt > -4) return null;
  }
  return sky.screenOf(l.multiplyScalar(90));
}
function satCard(i, viewFr) {
  const d = simDate(), s = subsolarPoint(d), info = describeSat(SATS.S, i, d, gmstDeg(d) * Math.PI / 180, sunEcef(s.lat, s.lon), viewFr);
  const rows = [`Altitude ${Math.round(info.altKm).toLocaleString()} km · ${info.speed.toFixed(2)} km/s · one orbit ${info.period < 300 ? Math.round(info.period) + ' min' : (info.period / 60).toFixed(1) + ' h'}`,
    `Orbit tilted ${info.inc.toFixed(1)}° to the equator · now over ${fmtLL(info.lat, info.lon)}`,
    info.lit ? 'In sunlight' : 'In the Earth\u2019s shadow',
    `Orbit data from ${new Date(SATS.S.epoch[i]).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} (CelesTrak)`];
  let big = info.kind;
  if (viewFr) {
    big = sky.fmtAzAlt({ az: info.az, alt: info.elev });
    rows[2] = info.lit ? `In sunlight · about magnitude ${info.mag.toFixed(1)} · ${Math.round(info.range).toLocaleString()} km away` : 'In the Earth\u2019s shadow, so you can\u2019t see it now';
  }
  return { noLook: true, title: info.name, sub: viewFr ? `${info.kind} · NORAD ${info.norad}` : `Satellite · NORAD ${info.norad}`, big, date: '', rows,
    link: { href: `https://celestrak.org/satcat/records.php?CATNR=${info.norad}`, text: 'Catalogue entry at CelesTrak ↗' } };
}
function satPositionsNow() {
  const d = simDate(), g = gmstDeg(d) * Math.PI / 180, t = d.getTime(), out = new Array(SATS.S.n);
  for (let i = 0; i < SATS.S.n; i++) out[i] = ecefOf(SATS.S, i, t, g);
  for (const sp of SATS.S.specials) { const p = preciseEcef(sp.satrec, d); if (p) out[sp.i] = p; }   // stations: exact, as drawn
  return out;
}
function satNow(i) {
  const d = simDate(), sp = SATS.S.specials.find(z => z.i === i);
  return (sp && preciseEcef(sp.satrec, d)) || ecefOf(SATS.S, i, d.getTime(), gmstDeg(d) * Math.PI / 180);
}
function pickSatGlobe(x, y) {
  if (!satsVisible()) return null;
  const P = satPositionsNow();
  // over the globe a click means the place under it, so only the stations are picked there;
  // any satellite can be picked against the black of space around it
  const overEarth = !!pickEarth(x, y);
  let best = -1, bd = 0;
  for (let i = 0; i < P.length; i++) {
    const station = SATS.S.kind[i] === 3;
    if (overEarth && !station) continue;
    const p = globeSatScreen(P[i]);
    if (!p) continue;
    const dd = Math.hypot(p.x - x, p.y - y) - (station ? 10 : 5);
    if (dd < bd) { bd = dd; best = i; }
  }
  if (best < 0) return null;
  const card = satCard(best, null);
  card.anchor = () => globeSatScreen(satNow(best));
  return card;
}
function pickSatSky(x, y) {
  if (!satsVisible() || !SATS.fr) return null;
  const P = satPositionsNow(), d = simDate(), s = subsolarPoint(d), sun = sunEcef(s.lat, s.lon), lim = sky.uniforms.lim.value, g = gmstDeg(d) * Math.PI / 180;
  let best = -1, bd = 10;
  for (let i = 0; i < P.length; i++) {
    const l = skyLocal(P[i]);
    if (L.ground && l.y < 0) continue;
    const p = sky.screenOf(l.multiplyScalar(90));
    if (!p) continue;
    const dd = Math.hypot(p.x - x, p.y - y);
    if (dd >= bd) continue;
    const r = describeSat(SATS.S, i, d, g, sun, SATS.fr);     // only ones you could see now: lit, and bright enough
    if (!r.lit || r.mag > lim + 0.5) continue;
    bd = dd; best = i;
  }
  if (best < 0) return null;
  const card = satCard(best, SATS.fr);
  card.anchor = () => skySatScreen(satNow(best), false);
  return card;
}
function setSkyObserver(lat, lon) {
  const fr = observerFrame(lat, lon); SATS.fr = fr; SATS.passes.key = '';
  if (!SATS.w) return;
  const u = SATS.w.skyU;
  u.obs.value.fromArray(fr.obs); u.east.value.fromArray(fr.east); u.north.value.fromArray(fr.north); u.up.value.fromArray(fr.up);
}
// visible passes of the stations and Hubble over the place you're looking up from, next 3 days
function stationPasses() {
  if (!SATS.S) return [];
  const S = sky.S, now = simDate(), key = `${S.lat},${S.lon},${Math.floor(now / 3600000)},${SATS.date}`;
  if (SATS.passes.key === key) return SATS.passes.list;
  const sunAt = d => { const s = subsolarPoint(d); return sunEcef(s.lat, s.lon); };
  const list = [];
  for (const sp of SATS.S.specials) for (const p of findPasses(sp.satrec, sp.mag, S.lat, S.lon, new Date(+now - 10 * 60000), 72, sunAt)) list.push({ ...p, sp });
  list.sort((a, b) => a.visStart - b.visStart);
  SATS.passes = { key, list };
  return list;
}
async function loadSats() {
  const meta0 = await fetch('./tex/sats.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null);
  let base = './', meta = meta0;
  if (host && !SHOT) {          // the desktop app borrows the website's daily copy when it's newer
    try {
      const ac = new AbortController(); setTimeout(() => ac.abort(), 8000);
      const remote = await fetch(SITE + 'tex/sats.json', { signal: ac.signal, cache: 'no-cache' }).then(r => r.json());
      if (remote?.date && (!meta?.date || remote.date > meta.date)) { base = SITE; meta = remote; }
    } catch { }
  }
  if (!meta) return;
  const text = await fetch(base + 'tex/sats.tle').then(r => { if (!r.ok) throw new Error('sats ' + r.status); return r.text(); });
  const S = parseTLE(text), w = makeSatellites(S, renderer.getPixelRatio());
  // the sky copy shares the star field's sense of how dark the sky is
  for (const k of ['lim', 'groundOn', 'atmoOn']) w.skyU[k] = sky.uniforms[k];
  SATS.S = S; SATS.w = w; SATS.date = meta.date;
  scene.add(w.globe); sky.scene.add(w.sky);
  for (const sp of S.specials) {
    const el = document.createElement('div'); el.className = 'satl'; el.textContent = sp.label;
    $('satlabels').appendChild(el); SATS.labels.push({ el, sp });
  }
  if (SATS.fr) setSkyObserver(sky.S.lat, sky.S.lon);
  updateSun(); dirty = true;
}

// ---------- Look Up: dive to a place and see its sky ----------
let skyBusy = false;
function fadeSwap(fn) {
  const f = $('fade');
  f.classList.add('on');
  return new Promise(res => setTimeout(() => { fn(); dirty = true; requestAnimationFrame(() => { f.classList.remove('on'); res(); }); }, 380));
}
function enterSky(lon, lat, opts = {}) {
  const r = describe(lat, lon, simDate());
  closeInfo();
  cancelFly(); controls.enabled = false; controls.autoRotate = false;
  document.body.classList.add('sky');
  $('hint').textContent = 'Drag to look around · Scroll to zoom · Click a star or planet · Esc back to Earth';
  sky.S.tz = r.tz;
  for (const k of ['atmo', 'ground', 'lines', 'names', 'milky', 'roman']) sky.S[k] = L[k];
  setSkyObserver(lat, lon);
  sky.enter({ lat, lon, title: r.title, date: simDate(), ...opts });
  $('btn-events').textContent = 'Tonight'; $('btn-events').title = 'When it gets dark here, and the planets, Moon and meteor showers to look for';
  tonightKey = ''; renderEvents();
  updateSun();
}
async function lookUp(lon, lat) {
  if (skyBusy || sky.S.active) return;
  skyBusy = true;
  closeInfo();
  flyTo(lon, lat, 1.6);
  fly.dur = 1300;
  await new Promise(r => setTimeout(r, 1250));
  flyToDir(new THREE.Vector3().fromArray(lonLatToVec(lon, lat)), 1.09);
  fly.dur = 700;
  await new Promise(r => setTimeout(r, 500));
  await fadeSwap(() => enterSky(lon, lat));
  skyBusy = false;
}
function lookUpHere() {
  if (!infoAt) return;
  const ll = vecToLonLat(infoAt.x, infoAt.y, infoAt.z);
  lookUp(ll.lon, ll.lat);
}
document.querySelector('#info .look').onclick = lookUpHere;
async function backToEarth() {
  if (skyBusy || !sky.S.active) return;
  skyBusy = true;
  const { lat, lon } = sky.S;
  closeInfo();
  await fadeSwap(() => {
    sky.exit();
    document.body.classList.remove('sky');
    $('btn-events').textContent = 'Events'; $('btn-events').title = 'Eclipses, launches, earthquakes and aurora';
    tonightKey = ''; renderEvents();
    $('hint').textContent = 'Drag to rotate · Scroll to zoom · Click a place or marker for details · Double-click to fly there · / to search · F11 full screen';
    placeCamera(lon, lat, 1.12);
    controls.enabled = true;
    updateSun();
  });
  flyTo(lon, lat, 2.4); fly.r1 = 2.4; fly.dur = 1600;
  skyBusy = false;
}
$('back').onclick = backToEarth;

// ---------- render loop (draws only when something changed) ----------
let dirty = true;
let lastSunUpdate = 0, lastPulse = 0;
let lastT = performance.now();
function frame(t) {
  const dt = Math.min(0.1, (t - lastT) / 1000); lastT = t;
  if (sky.S.active) { if (sky.tick(t)) dirty = true; }
  else {
    if (!SHOT && !controls.autoRotate && !fly && t - lastInteract > IDLE_MS) controls.autoRotate = true;
    if (fly) { stepFly(t); dirty = true; }
    const dist = camera.position.length();
    controls.rotateSpeed = Math.min(0.8, 0.06 + (dist - 1) * 0.35);
    controls.zoomSpeed = dist < 1.6 ? 0.5 : 0.8;
    if (controls.update(dt)) dirty = true;
  }

  if (T.live) {
    if (t - lastSunUpdate > 1000) { T.sim = Date.now(); lastSunUpdate = t; updateSun(); if (!$('events').hidden) renderEvents(); dirty = true; }
  } else if (T.playing) {
    if (T.speed === 'year') {
      T.yearAcc += dt * YEAR_DAYS_PER_SEC;
      const whole = Math.floor(T.yearAcc);
      if (whole) { T.yearAcc -= whole; T.sim += whole * 86400000; }
    } else T.sim += dt * 1000 * T.speed;
    updateSun(); dirty = true;
  } else if (t - lastSunUpdate > 1000) { lastSunUpdate = t; syncTextures(); }

  if (markers.visible && EV.pulse && t - lastPulse > 50) { lastPulse = t; markers.material.uniforms.time.value = t / 1000; dirty = true; }
  if (dirty) {
    if (sky.S.active) sky.render();
    else { renderer.render(scene, camera); positionTzLabels(); }
    placeSatLabels();
    positionInfo(); dirty = false;
  }
}

window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); dirty = true;
});

// ---------- desktop host (WebView2) or plain browser ----------
function gpuName() {
  const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
}
window.addEventListener('error', e => host?.postMessage('error:' + e.message));
window.addEventListener('unhandledrejection', e => host?.postMessage('error:' + (e.reason?.message || e.reason)));

// The web version is rebuilt every day with fresh clouds; the desktop app borrows them when it's online.
async function freshClouds() {
  const local = await fetch('./tex/clouds.json').then(r => r.json()).catch(() => null);
  if (local?.date) cloudsDate = fmtDay(local.date);
  if (!host || SHOT) return;
  try {
    const ac = new AbortController(); setTimeout(() => ac.abort(), 8000);
    const remote = await fetch(SITE + 'tex/clouds.json', { signal: ac.signal, cache: 'no-cache' }).then(r => r.json());
    if (!remote?.date || (local?.date && remote.date <= local.date)) return;
    const t = await loadBitmapTexture(SITE + 'tex/clouds.jpg', false);
    const old = earthU.cloudMap.value; earthU.cloudMap.value = t; old?.dispose();
    cloudsDate = fmtDay(remote.date); dirty = true; updateSun();
    host.postMessage('ready:clouds ' + remote.date);
  } catch { }
}
function fmtDay(iso) { return new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }

// ---------- start ----------
(async () => {
  const s = subsolarPoint(simDate());
  const v = (params.get('view') || '').split(',').map(Number);
  if (v.length === 3 && v.every(Number.isFinite)) placeCamera(v[0], v[1], v[2]);
  else {
    // default: the evening side, so day and night are both in view, with the whole globe in frame on any window shape
    const half = Math.min(17.5, Math.atan(Math.tan(17.5 * Math.PI / 180) * camera.aspect) * 180 / Math.PI) * Math.PI / 180;
    placeCamera(s.lon + 65, 18, Math.min(controls.maxDistance, Math.max(3.9, 1.22 / Math.sin(half))));
  }
  setUi();
  const look = (params.get('look') || '').split(',').map(Number);

  const b = monthBlend(simDate());
  const firstTier = wantTierParam || TIERS.fast;
  const days = Promise.all([loadDay(b.a, firstTier), loadDay(b.b, firstTier)]);   // start everything at once
  const [night, water, clouds] = await Promise.all([
    loadBitmapTexture('./tex/night.jpg'), loadBitmapTexture('./tex/water.png', false), loadBitmapTexture('./tex/clouds.jpg', false),
  ]);
  earthU.nightMap.value = night; earthU.waterMap.value = water; earthU.cloudMap.value = clouds;
  await days;
  updateSun();
  renderer.setAnimationLoop(frame);
  progress.done = true;
  const ld = $('loading'); ld.style.opacity = 0; setTimeout(() => ld.remove(), 900);

  const pending = [
    makeStars('./data/stars.json', renderer.getPixelRatio()).then(p => { stars = p; scene.add(p); }),
    loadBitmapTexture('./tex/moon.jpg').then(t => { moonMesh = makeMoon(t, earthU.sunDir); moonMesh.visible = L.moon; scene.add(moonMesh); return sky.load(t); }),
    loadInfoData().then(() => { if (L.tz) updateTzOverlay(); }),
  ].map(p => p.catch(e => host?.postMessage('error:' + e.message)));
  freshClouds();
  updateEclipses();
  startFeeds();
  applyLayers();
  await Promise.all(pending);
  await loadSats().catch(e => { console.warn('satellites', e.message); host?.postMessage('error:satellites ' + e.message); });
  updateSun(); applyLayers();
  if (look.length >= 2 && look.every(Number.isFinite)) {          // after the stars and place names have loaded
    const [la, lo, az, alt, fov] = look;
    enterSky(lo, la, { az, alt, fov, animate: !SHOT });
  }

  host?.postMessage('ready:' + gpuName());
  if (SHOT) {
    const want = wantTierParam || TIERS.sharp;
    const wait = () => { dirty = true; if (assignedTier === want && stars && (!sky.S.active || sky.S.ready)) setTimeout(() => { dirty = true; requestAnimationFrame(() => { window.earthReady = true; }); }, 300); else setTimeout(wait, 100); };
    wait();
  }
})();

// small API for the desktop host and for tests
window.earth = { SATS, sky, enterSky, lookUp, backToEarth, camera, controls, scene, renderer, T, L, EV, earthU, TIERS, describe, subsolarPoint, vecToLonLat, toggleLayer, setTime, flyTo, goEclipse, get tier() { return assignedTier; }, get moon() { return moonNow; } };
