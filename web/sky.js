// Stars at their real positions (HYG catalogue, ~9,000 stars to magnitude 6.5) and the Sun.
import * as THREE from 'three';
import { lonLatToVec } from './sun.js';

const SKY_R = 60;

// Approximate star colour from the B-V colour index.
function bvToRgb(bv) {
  bv = Math.max(-0.4, Math.min(2.0, bv));
  let r, g, b;
  if (bv < 0.0) { r = 0.62 + 0.38 * (bv + 0.4) / 0.4; g = 0.72 + 0.28 * (bv + 0.4) / 0.4; b = 1.0; }
  else if (bv < 0.4) { r = 1.0; g = 1.0 - 0.06 * bv / 0.4; b = 1.0 - 0.22 * bv / 0.4; }
  else if (bv < 1.6) { const t = (bv - 0.4) / 1.2; r = 1.0; g = 0.94 - 0.34 * t; b = 0.78 - 0.55 * t; }
  else { r = 1.0; g = 0.58; b = 0.22; }
  return [r, g, b];
}

export async function makeStars(url, pixelRatio) {
  const rows = await (await fetch(url)).json();          // [[ra_deg, dec_deg, mag, bv], ...]
  const f = rows.flat();
  const n = rows.length;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [ra, dec, mag, bv] = [f[i * 4], f[i * 4 + 1], f[i * 4 + 2], f[i * 4 + 3]];
    const v = lonLatToVec(ra, dec);
    pos.set([v[0] * SKY_R, v[1] * SKY_R, v[2] * SKY_R], i * 3);
    const flux = Math.pow(10, -0.4 * (mag - 6.5));           // 1 at the faintest star kept
    const [r, g, b] = bvToRgb(bv);
    const k = Math.min(1, 0.16 + 0.1 * Math.log2(flux));      // compress the huge brightness range
    col.set([r * k, g * k, b * k], i * 3);
    size[i] = (1.2 + Math.min(4.2, 0.9 * Math.log2(1 + flux) * 0.55)) * pixelRatio;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('size', new THREE.BufferAttribute(size, 1));
  const mat = new THREE.ShaderMaterial({
    vertexShader: /* glsl */`
      attribute float size; attribute vec3 color; varying vec3 vC;
      void main() { vC = color; gl_PointSize = size; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      varying vec3 vC;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = smoothstep(1.0, 0.0, d); a *= a;
        gl_FragColor = vec4(vC * a, 1.0);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = -2;
  return pts;
}

// Sky (stars) turns with Greenwich sidereal time: a star at right ascension RA is over longitude RA - GMST.
export function orientSky(obj, gmstDeg) { obj.rotation.y = -gmstDeg * Math.PI / 180; }

export function makeSun() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grd.addColorStop(0.0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.06, 'rgba(255,252,240,1)');
  grd.addColorStop(0.12, 'rgba(255,230,180,0.55)');
  grd.addColorStop(0.35, 'rgba(255,200,130,0.12)');
  grd.addColorStop(1.0, 'rgba(255,190,120,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  sp.scale.setScalar(SKY_R * 0.16);
  sp.renderOrder = -1;
  return sp;
}

export function placeSun(sprite, lon, lat) {
  const v = lonLatToVec(lon, lat);
  sprite.position.set(v[0] * SKY_R * 0.95, v[1] * SKY_R * 0.95, v[2] * SKY_R * 0.95);
}
