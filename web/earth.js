import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { subsolarPoint, lonLatToVec, vecToLonLat } from './sun.js';
import { makeStars, orientSky, makeSun, placeSun } from './sky.js';
import { loadInfoData, describe } from './info.js';

// ---------- options from the URL ----------
// ?t=2024-06-21T12:00:00Z  fixed (paused) time     ?view=lon,lat,dist  starting camera
// ?tier=8|16  day-map detail                       ?clouds=0           start with clouds off
// ?shot  test mode: no UI, no auto-rotate, sets window.earthReady once everything has loaded
const params = new URLSearchParams(location.search);
const SHOT = params.has('shot');
if (SHOT) document.body.classList.add('shot');
const $ = id => document.getElementById(id);
const host = window.chrome?.webview || null;          // present inside the desktop app (WebView2)
// Day-map detail: the desktop app ships 8K + 16K maps, the web version 4K + 8K. ?tiers=8,16 overrides.
const TIERS = params.get('tiers') ? (([f, s]) => ({ fast: f, sharp: s }))(params.get('tiers').split(',').map(Number))
  : host ? { fast: 8, sharp: 16 } : { fast: 4, sharp: 8 };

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
controls.zoomToCursor = false;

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

// ---------- day-map textures: 16K normally, 8K while racing through dates ----------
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
function isFast() {
  return (T.speed === 'year' && T.playing && !T.live) || T.scrubbing === 'date';
}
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
    if (!pair && want === TIERS.sharp) { loadDay(b.a, TIERS.fast).catch(() => {}); loadDay(b.b, TIERS.fast).catch(() => {}); }   // quick first picture
  }
  if (pair && (earthU.dayA.value !== pair[0] || earthU.dayB.value !== pair[1])) {
    earthU.dayA.value = pair[0]; earthU.dayB.value = pair[1]; assignedTier = pair[2]; dirty = true;
  }
  // drop maps for other months so graphics memory stays bounded
  for (const [k, e] of cache) {
    const [tier, m] = k.split(':').map(Number);
    if (m === b.a || m === b.b) continue;
    if (e.tex && e.tex !== earthU.dayA.value && e.tex !== earthU.dayB.value) { e.tex.dispose(); cache.delete(k); }
  }
}

// ---------- Earth ----------
const earthU = {
  dayA: { value: null }, dayB: { value: null }, dayMix: { value: 0 },
  nightMap: { value: null }, waterMap: { value: null }, cloudMap: { value: null },
  cloudsOn: { value: params.get('clouds') === '0' ? 0 : 1 },
  sunDir: { value: new THREE.Vector3(1, 0, 0) },
};
const UV_FROM_DIR = /* glsl */`
  vec2 uvFromDir(vec3 d) { return vec2(atan(-d.z, d.x) / 6.28318530718 + 0.5, asin(clamp(d.y, -1.0, 1.0)) / 3.14159265359 + 0.5); }`;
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
    uniform sampler2D dayA, dayB, nightMap, waterMap, cloudMap;
    uniform float dayMix, cloudsOn; uniform vec3 sunDir;
    varying vec2 vUv; varying vec3 vN; varying vec3 vPos;
    ${UV_FROM_DIR}
    void main() {
      vec3 N = normalize(vN);
      vec3 V = normalize(cameraPosition - vPos);
      float mu = dot(N, sunDir);                 // cosine of the sun's zenith angle here
      vec3 day = mix(texture2D(dayA, vUv).rgb, texture2D(dayB, vUv).rgb, dayMix);
      vec3 night = texture2D(nightMap, vUv).rgb;
      float water = texture2D(waterMap, vUv).r;

      // cloud directly above (dims city lights) and the cloud that shades this spot from the sun
      vec2 gx = dFdx(vUv), gy = dFdy(vUv);
      float cloudHere = cloudsOn * textureGrad(cloudMap, vUv, gx, gy).r;
      vec3 sp = normalize(N + sunDir * (0.004 / max(mu, 0.25)));
      float shade = cloudsOn * textureGrad(cloudMap, uvFromDir(sp), gx, gy).r;

      // sunlight: soft exposure curve, softened across civil twilight
      float twi = smoothstep(-0.105, 0.0, mu);
      float diff = 1.0 - exp(-3.2 * max(mu, 0.0));
      vec3 col = day * (diff * 1.15 * (1.0 - 0.45 * shade) + 0.035 * twi);
      float low = twi * (1.0 - smoothstep(0.0, 0.25, mu));
      col *= mix(vec3(1.0), vec3(1.15, 0.78, 0.55), low);

      // sun glint on open water
      vec3 H = normalize(sunDir + V);
      float nh = max(dot(N, H), 0.0);
      float spec = pow(nh, 400.0) * 0.55 + pow(nh, 40.0) * 0.05;
      col += vec3(1.0, 0.93, 0.8) * spec * water * smoothstep(0.0, 0.1, mu) * (1.0 - shade);

      // city lights fade in as the sun drops 2..12 degrees below the horizon; cloud hides them
      float nightF = 1.0 - smoothstep(-0.21, -0.035, mu);
      col += night * nightF * 1.1 * (1.0 - 0.7 * cloudHere);

      // atmospheric haze on the lit limb
      float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
      float lit = smoothstep(-0.15, 0.4, mu);
      vec3 haze = mix(vec3(0.95, 0.45, 0.2), vec3(0.35, 0.6, 1.0), smoothstep(0.0, 0.35, mu));
      col += haze * fres * lit * 0.55;

      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 384, 192), earthMat);
scene.add(earth);

// ---------- clouds ----------
const cloudU = { cloudMap: earthU.cloudMap, sunDir: earthU.sunDir, opacity: { value: earthU.cloudsOn.value } };
const cloudMat = new THREE.ShaderMaterial({
  uniforms: cloudU,
  vertexShader: /* glsl */`
    varying vec2 vUv; varying vec3 vN; varying vec3 vPos;
    void main() { vUv = uv; vN = normalize(position); vec4 wp = modelMatrix * vec4(position, 1.0); vPos = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
  fragmentShader: /* glsl */`
    uniform sampler2D cloudMap; uniform vec3 sunDir; uniform float opacity;
    varying vec2 vUv; varying vec3 vN; varying vec3 vPos;
    void main() {
      vec3 N = normalize(vN);
      float mu = dot(N, sunDir);
      float a = texture2D(cloudMap, vUv).r * opacity;
      float twi = smoothstep(-0.12, 0.02, mu);
      float diff = 1.0 - exp(-3.4 * max(mu, 0.0));
      vec3 c = vec3(1.0) * (diff * 1.05 + 0.03 * twi);
      float low = twi * (1.0 - smoothstep(0.0, 0.2, mu));
      c *= mix(vec3(1.0), vec3(1.2, 0.72, 0.48), low);
      c += vec3(0.020, 0.026, 0.040) * (1.0 - twi);          // faint moonlit cloud on the night side
      a *= mix(0.45, 1.0, twi);
      gl_FragColor = vec4(c, a);
      #include <colorspace_fragment>
    }`,
  transparent: true, depthWrite: false,
});
const cloudMesh = new THREE.Mesh(new THREE.SphereGeometry(1.0035, 256, 128), cloudMat);
cloudMesh.visible = earthU.cloudsOn.value > 0;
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
      float t = -dot(cameraPosition, rd);           // closest approach of this view ray to Earth's centre
      vec3 P = cameraPosition + rd * max(t, 0.0);
      float h = length(P) - 1.0;                     // height of that point above the surface
      if (h < 0.0) discard;                          // ray hits the planet; the surface draws it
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

// ---------- sky ----------
const sunSprite = makeSun();
scene.add(sunSprite);
let stars = null;

// ---------- sun, HUD, sliders ----------
const fmtLL = (lat, lon) => `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;
let lastHud = '';
function updateSun() {
  const d = simDate();
  const s = subsolarPoint(d);
  earthU.sunDir.value.fromArray(lonLatToVec(s.lon, s.lat));
  placeSun(sunSprite, s.lon, s.lat);
  if (stars) orientSky(stars, s.gmst);
  syncTextures();

  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const hud = time + '|' + d.toDateString();
  if (hud !== lastHud) {
    lastHud = hud;
    $('hud-time').textContent = time;
    $('hud-date').textContent = d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
      + '  ·  ' + d.toISOString().slice(11, 16) + ' UTC';
  }
  $('hud-sun').textContent = 'Sun overhead: ' + fmtLL(s.lat, s.lon);
  $('hud-mode').textContent = T.live ? '' : !T.playing ? 'Paused' : T.speed === 'year' ? 'Year in 1 min' : T.speed === 1 ? 'Replay' : T.speed === 3600 ? '1 h/s' : 'Day in 10 s';

  if (T.scrubbing !== 'time') $('timeSl').value = d.getHours() * 60 + d.getMinutes();
  if (T.scrubbing !== 'date') $('dateSl').value = dayOfYear(d);
  $('timeLbl').textContent = time;
  $('dateLbl').textContent = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  refreshInfo();
}
function dayOfYear(d) { return Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(d.getFullYear(), 0, 1)) / 86400000); }

function setUi() {
  $('live').classList.toggle('on', T.live);
  $('play').textContent = T.playing ? '❚❚' : '▶';
  for (const b of $('speeds').children) b.classList.toggle('on', !T.live && T.playing && String(T.speed) === b.dataset.speed);
  $('clouds').classList.toggle('on', earthU.cloudsOn.value > 0);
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
function setClouds(on) { earthU.cloudsOn.value = on ? 1 : 0; cloudU.opacity.value = on ? 1 : 0; cloudMesh.visible = on; setUi(); }

$('live').onclick = goLive;
$('play').onclick = togglePlay;
for (const b of $('speeds').children) b.onclick = () => setSpeed(b.dataset.speed === 'year' ? 'year' : Number(b.dataset.speed));
$('clouds').onclick = () => setClouds(!(earthU.cloudsOn.value > 0));
for (const [id, kind] of [['timeSl', 'time'], ['dateSl', 'date']]) {
  const el = $(id);
  el.addEventListener('pointerdown', () => { T.scrubbing = kind; T.live = false; T.playing = false; setUi(); });
  el.addEventListener('pointerup', () => { T.scrubbing = null; updateSun(); });
  el.addEventListener('input', () => {
    T.live = false; T.playing = false;
    const d = simDate();
    if (kind === 'time') { const m = Number(el.value); d.setHours(Math.floor(m / 60), m % 60, 0, 0); }
    else { const tod = [d.getHours(), d.getMinutes()]; const nd = new Date(d.getFullYear(), 0, 1 + Number(el.value), tod[0], tod[1]); d.setTime(nd.getTime()); }
    T.sim = d.getTime(); setUi(); updateSun();
  });
}

// ---------- camera ----------
function placeCamera(lon, lat, dist) {
  camera.position.fromArray(lonLatToVec(lon, lat)).multiplyScalar(dist);
  camera.lookAt(0, 0, 0);
  controls.update();
}

// ---------- interaction: idle auto-rotate, click for info, double-click to fly ----------
let lastInteract = performance.now();
const IDLE_MS = 30000;
controls.autoRotateSpeed = 0.35;               // positive = camera drifts west, so the planet turns east like the real one
function interacted() { lastInteract = performance.now(); controls.autoRotate = false; $('hint').style.opacity = 0; }
controls.addEventListener('start', () => { interacted(); cancelFly(); });
controls.addEventListener('end', () => { lastInteract = performance.now(); });
renderer.domElement.addEventListener('wheel', interacted, { passive: true });

let fly = null;
function cancelFly() { if (fly) { fly = null; controls.enabled = true; } }
const raycaster = new THREE.Raycaster();
function pickEarth(x, y) {
  raycaster.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1), camera);
  return raycaster.intersectObject(earth)[0] || null;
}
let clickTimer = null;
renderer.domElement.addEventListener('dblclick', e => {
  clearTimeout(clickTimer);
  const hit = pickEarth(e.clientX, e.clientY);
  if (!hit) return;
  const from = camera.position.clone();
  const dist = Math.max(controls.minDistance + 0.1, Math.min(from.length(), from.length() * 0.6 + 0.4));
  fly = { from: from.clone().normalize(), to: hit.point.clone().normalize(), r0: from.length(), r1: dist, t0: performance.now(), dur: 1400 };
  controls.enabled = false;
  interacted();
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

// click (no drag) on the planet: show what's there
let down = null, infoAt = null, lastInfo = 0;
renderer.domElement.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
renderer.domElement.addEventListener('pointerup', e => {
  if (!down || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), quick = performance.now() - down.t < 400;
  down = null;
  if (moved > 5 || !quick) return;
  clearTimeout(clickTimer);
  const x = e.clientX, y = e.clientY;
  clickTimer = setTimeout(() => {           // wait a moment so a double-click flies instead
    const hit = pickEarth(x, y);
    if (!hit) { closeInfo(); return; }
    infoAt = hit.point.clone().normalize();
    lastInfo = 0; refreshInfo(true);
  }, 260);
});
function closeInfo() { infoAt = null; $('info').classList.remove('show'); $('pin').classList.remove('show'); dirty = true; }
document.querySelector('#info .x').onclick = closeInfo;
function refreshInfo(force) {
  if (!infoAt) return;
  const now = performance.now();
  if (!force && now - lastInfo < 250) return;
  lastInfo = now;
  const ll = vecToLonLat(infoAt.x, infoAt.y, infoAt.z);
  const r = describe(ll.lat, ll.lon, simDate());
  const box = $('info');
  box.querySelector('h3').textContent = r.title;
  box.querySelector('.ll').textContent = r.sub;
  box.querySelector('.big').textContent = r.localTime;
  box.querySelector('.date').textContent = r.localDate;
  box.querySelector('.sun').textContent = '☀ ' + r.sunLine;
  box.querySelector('.rs').textContent = r.riseSet;
  box.classList.add('show');
  positionInfo();
}
const tmpV = new THREE.Vector3();
function positionInfo() {
  if (!infoAt) return;
  const box = $('info'), pin = $('pin');
  const facing = infoAt.dot(tmpV.copy(camera.position).normalize()) > 0.08;
  tmpV.copy(infoAt).multiplyScalar(1.001).project(camera);
  const x = (tmpV.x + 1) / 2 * innerWidth, y = (1 - tmpV.y) / 2 * innerHeight;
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

// keyboard
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && e.key.startsWith('Arrow')) return;
  if (e.key === 'F11' || (e.key === 'Enter' && e.altKey)) { e.preventDefault(); toggleFullscreen(); } else if (e.key === 'Escape') { if (infoAt) closeInfo(); else host?.postMessage('exit-fullscreen'); }
  else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'l' || e.key === 'L') goLive();
  else if (e.key === 'c' || e.key === 'C') setClouds(!(earthU.cloudsOn.value > 0));
});

function toggleFullscreen() {
  if (host) { host.postMessage('fullscreen'); return; }
  try {
    const p = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    p?.catch?.(() => {});
  } catch { }
}
$('fs').onclick = toggleFullscreen;

// hide the controls when the mouse rests
let idleTimer = null;
function wake() { document.body.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (!$('bar').matches(':hover')) document.body.classList.add('idle'); }, 4000); }
window.addEventListener('pointermove', wake); window.addEventListener('pointerdown', wake); window.addEventListener('keydown', wake); wake();

// ---------- render loop (draws only when something changed) ----------
let dirty = true;
let lastSunUpdate = 0;
let lastT = performance.now();
function frame(t) {
  const dt = Math.min(0.1, (t - lastT) / 1000); lastT = t;
  if (!SHOT && !controls.autoRotate && !fly && t - lastInteract > IDLE_MS) controls.autoRotate = true;
  if (fly) { stepFly(t); dirty = true; }
  const dist = camera.position.length();
  controls.rotateSpeed = Math.min(0.8, 0.06 + (dist - 1) * 0.35);   // slower when close in
  controls.zoomSpeed = dist < 1.6 ? 0.5 : 0.8;
  if (controls.update(dt)) dirty = true;

  if (T.live) {
    if (t - lastSunUpdate > 1000) { T.sim = Date.now(); lastSunUpdate = t; updateSun(); dirty = true; }
  } else if (T.playing) {
    if (T.speed === 'year') {
      T.yearAcc += dt * YEAR_DAYS_PER_SEC;
      const whole = Math.floor(T.yearAcc);
      if (whole) { T.yearAcc -= whole; T.sim += whole * 86400000; }
    } else T.sim += dt * 1000 * T.speed;
    updateSun(); dirty = true;
  } else if (t - lastSunUpdate > 1000) { lastSunUpdate = t; syncTextures(); }

  if (dirty) { renderer.render(scene, camera); positionInfo(); dirty = false; }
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

  makeStars('./data/stars.json', renderer.getPixelRatio()).then(p => { stars = p; scene.add(p); updateSun(); dirty = true; })
    .catch(e => host?.postMessage('error:stars ' + e.message));
  loadInfoData().catch(e => host?.postMessage('error:info ' + e.message));

  host?.postMessage('ready:' + gpuName());
  if (SHOT) {
    const want = wantTierParam || TIERS.sharp;
    const wait = () => { dirty = true; if (assignedTier === want && stars) setTimeout(() => { dirty = true; requestAnimationFrame(() => { window.earthReady = true; }); }, 300); else setTimeout(wait, 100); };
    wait();
  }
})();

// small API for the desktop host and for tests
window.earth = { camera, controls, scene, renderer, T, earthU, TIERS, describe, subsolarPoint, vecToLonLat, get tier() { return assignedTier; } };
