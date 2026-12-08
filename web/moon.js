// The Moon: position and phase (astronomy-engine), the 3D Moon itself, and eclipse search.
import * as THREE from 'three';
import * as A from 'astronomy-engine';

const ER_KM = 6378.137, AU_KM = 149597870.7;
export const MOON_R = 1737.4 / ER_KM;          // in Earth radii
export const MOON_DRAW_SCALE = 3;              // drawn 3x larger than true so it reads at globe scale

const norm180 = d => ((d % 360) + 540) % 360 - 180;

// Sub-lunar point (where the Moon is overhead), distance in Earth radii, lit fraction and phase.
export function moonState(date) {
  const t = A.MakeTime(date);
  const v = A.RotateVector(A.Rotation_EQJ_EQD(t), A.GeoMoon(t));
  const eq = A.EquatorFromVector(v);
  const lon = norm180(eq.ra * 15 - A.SiderealTime(t) * 15);
  const elong = A.MoonPhase(t);                // 0 new, 90 first quarter, 180 full, 270 last quarter
  return { lat: eq.dec, lon, dist: eq.dist * AU_KM / ER_KM, frac: A.Illumination(A.Body.Moon, t).phase_fraction, elong, name: phaseName(elong) };
}

function phaseName(e) {
  if (e < 6 || e >= 354) return 'New Moon';
  if (e < 84) return 'Waxing crescent';
  if (e < 96) return 'First quarter';
  if (e < 174) return 'Waxing gibbous';
  if (e < 186) return 'Full Moon';
  if (e < 264) return 'Waning gibbous';
  if (e < 276) return 'Last quarter';
  return 'Waning crescent';
}

// The next few eclipses after `date`, solar and lunar, soonest first.
export function nextEclipses(date, count = 4) {
  const out = [];
  let l = A.SearchLunarEclipse(date), s = A.SearchGlobalSolarEclipse(date);
  for (let i = 0; i < count; i++) {
    out.push({ type: 'lunar', kind: l.kind, peak: l.peak.date, minutes: (l.sd_total || l.sd_partial || l.sd_penum) * 2 });
    out.push({ type: 'solar', kind: s.kind, peak: s.peak.date, lat: s.latitude, lon: s.longitude });
    l = A.NextLunarEclipse(l.peak); s = A.NextGlobalSolarEclipse(s.peak);
  }
  return out.sort((a, b) => a.peak - b.peak).slice(0, count);
}

export function makeMoon(mapTexture, sunDirUniform) {
  const u = {
    map: { value: mapTexture }, sunDir: sunDirUniform,
    trueCenter: { value: new THREE.Vector3(60, 0, 0) },     // real position, for the eclipse shadow
    drawScale: { value: MOON_DRAW_SCALE },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: /* glsl */`
      varying vec2 vUv; varying vec3 vN; varying vec3 vPos;
      void main() {
        vUv = uv; vN = normalize(mat3(modelMatrix) * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0); vPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D map; uniform vec3 sunDir, trueCenter; uniform float drawScale;
      varying vec2 vUv; varying vec3 vN; varying vec3 vPos;
      void main() {
        vec3 N = normalize(vN);
        float mu = dot(N, sunDir);
        vec3 albedo = texture2D(map, vUv).rgb;
        float light = smoothstep(-0.02, 0.06, mu) * (0.25 + 0.95 * max(mu, 0.0));
        // Earth's shadow: umbra and penumbra radii at this distance (Earth radii), slightly enlarged by the atmosphere
        vec3 P = trueCenter + (vPos - trueCenter) / drawScale;
        vec3 axis = -sunDir;
        float along = dot(P, axis);
        float perp = length(P - axis * along);
        float ru = (1.0 - along * 0.004557) * 1.02, rp = (1.0 + along * 0.004650) * 1.02;
        float lit = along > 0.0 ? smoothstep(ru, rp, perp) : 1.0;
        float red = along > 0.0 ? 1.0 - smoothstep(ru * 0.85, ru * 1.05, perp) : 0.0;   // sunlight bent through the atmosphere
        vec3 col = albedo * light * (lit * 1.15) + albedo * vec3(0.55, 0.16, 0.06) * red * 0.35 * smoothstep(-0.02, 0.06, mu);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(MOON_R * MOON_DRAW_SCALE, 96, 48), mat);
  mesh.userData.u = u;
  return mesh;
}

// Place the Moon at its real direction and distance, near side facing Earth.
export function placeMoon(mesh, posVec) {
  mesh.position.copy(posVec);
  mesh.userData.u.trueCenter.value.copy(posVec);
  mesh.lookAt(0, 0, 0);          // +Z towards Earth
  mesh.rotateY(-Math.PI / 2);    // the map's longitude 0 (+X) towards Earth
}
