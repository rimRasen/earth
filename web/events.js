// Live events: earthquakes (USGS), aurora forecast (NOAA SWPC) and upcoming rocket launches (The Space Devs).
// All three feeds allow browser access. Each fails quietly (offline, or a host that blocks other sites).
import * as THREE from 'three';
import { lonLatToVec } from './sun.js';

const QUAKES = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson';
const AURORA = 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';
const LAUNCHES = 'https://ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=10&mode=normal';

async function getJSON(url, timeoutMs = 15000) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ac.signal, cache: 'no-cache' });
    if (!r.ok) throw new Error(r.status + ' ' + url);
    return await r.json();
  } finally { clearTimeout(t); }
}

// ---------- earthquakes ----------
export async function loadQuakes() {
  const g = await getJSON(QUAKES);
  return g.features.map(f => ({
    kind: 'quake', mag: f.properties.mag, place: f.properties.place || 'Earthquake', time: new Date(f.properties.time),
    url: f.properties.url, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], depth: f.geometry.coordinates[2],
  })).filter(q => Number.isFinite(q.mag)).sort((a, b) => b.time - a.time);
}

// ---------- launches (rate-limited API: keep a copy for an hour) ----------
export async function loadLaunches() {
  const KEY = 'earth.launches.v1';
  try { const c = JSON.parse(localStorage.getItem(KEY)); if (c && Date.now() - c.t < 3600000) return revive(c.list); } catch { }
  const d = await getJSON(LAUNCHES);
  const list = (d.results || []).filter(l => l.pad && l.pad.latitude != null).map(l => ({
    kind: 'launch', name: l.name, net: l.net, status: l.status?.abbrev || '', statusName: l.status?.name || '',
    provider: l.launch_service_provider?.name || '', rocket: l.rocket?.configuration?.full_name || '',
    pad: l.pad.name, location: l.pad.location?.name || '', lat: Number(l.pad.latitude), lon: Number(l.pad.longitude),
    mission: l.mission?.description || '', webcast: !!l.webcast_live,
  }));
  try { localStorage.setItem(KEY, JSON.stringify({ t: Date.now(), list })); } catch { }
  return revive(list);
}
function revive(list) { return list.map(l => ({ ...l, time: new Date(l.net) })); }

// ---------- aurora: probability (0-100) on a 1-degree grid -> texture in the globe's map layout ----------
export async function loadAurora() {
  const d = await getJSON(AURORA, 20000);
  const W = 360, H = 181, px = new Uint8Array(W * H);
  let north = 0, south = 0;
  for (const [lon, lat, v] of d.coordinates) {
    const x = ((Math.round(lon) + 180) % 360 + 360) % 360;          // map column: longitude -180 at the left
    const y = Math.round(lat) + 90;                                   // row 0 = 90 S (texture is not flipped)
    px[y * W + x] = Math.min(255, Math.round(v * 2.55));
    if (lat > 0) north = Math.max(north, v); else south = Math.max(south, v);
  }
  const tex = new THREE.DataTexture(px, W, H, THREE.RedFormat, THREE.UnsignedByteType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return { tex, north, south, forecast: new Date(d['Forecast Time'] || d['Observation Time'] || Date.now()) };
}

// ---------- markers ----------
// Points on the surface; the planet hides the ones on the far side. Earthquakes: rings sized by magnitude and
// coloured by age. Launches: cyan diamonds.
export function makeMarkers(pixelRatio) {
  const geo = new THREE.BufferGeometry();
  const mat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, pr: { value: pixelRatio } },
    vertexShader: /* glsl */`
      attribute float size; attribute vec3 color; attribute float shape; attribute float fresh;
      uniform float time, pr; varying vec3 vC; varying float vShape, vFresh;
      void main() {
        vC = color; vShape = shape; vFresh = fresh;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        float pulse = fresh > 0.5 ? 1.0 + 0.35 * sin(time * 3.0) : 1.0;
        gl_PointSize = size * pr * pulse;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vC; varying float vShape, vFresh;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float a;
        if (vShape > 0.5) {                     // launch: diamond with a bright core
          float d = abs(p.x) + abs(p.y);
          a = smoothstep(1.0, 0.8, d) * (0.55 + 0.45 * smoothstep(0.5, 0.2, d));
        } else {                                // earthquake: ring with a soft dot
          float r = length(p);
          a = smoothstep(1.0, 0.85, r) * smoothstep(0.55, 0.7, r) + smoothstep(0.35, 0.0, r) * 0.9;
        }
        if (a < 0.02) discard;
        gl_FragColor = vec4(vC, a);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false,
  });
  const pts = new THREE.Points(geo, mat);
  pts.renderOrder = 3;
  pts.frustumCulled = false;
  return pts;
}

export function setMarkers(pts, items, now) {
  const n = items.length;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n), shape = new Float32Array(n), fresh = new Float32Array(n);
  items.forEach((e, i) => {
    const v = lonLatToVec(e.lon, e.lat);
    pos.set([v[0] * 1.003, v[1] * 1.003, v[2] * 1.003], i * 3);
    if (e.kind === 'quake') {
      const ageH = (now - e.time) / 3600000;
      const c = ageH < 24 ? [1.0, 0.25, 0.2] : ageH < 72 ? [1.0, 0.55, 0.2] : [1.0, 0.85, 0.35];
      col.set(c, i * 3);
      size[i] = 6 + (e.mag - 4.5) * 7;
      fresh[i] = ageH < 24 ? 1 : 0;
    } else {
      col.set([0.35, 0.9, 1.0], i * 3); size[i] = 13; shape[i] = 1; fresh[i] = (e.time - now) < 86400000 ? 1 : 0;
    }
  });
  const g = pts.geometry;
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('size', new THREE.BufferAttribute(size, 1));
  g.setAttribute('shape', new THREE.BufferAttribute(shape, 1));
  g.setAttribute('fresh', new THREE.BufferAttribute(fresh, 1));
  g.computeBoundingSphere();
}

export function countdown(t, now) {
  let s = Math.round((t - now) / 1000);
  const sign = s < 0 ? '+' : '−'; s = Math.abs(s);
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return `T${sign}${d ? d + 'd ' : ''}${h}h ${String(m).padStart(2, '0')}m`;
}

export function ago(t, now) {
  const m = Math.round((now - t) / 60000);
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}
