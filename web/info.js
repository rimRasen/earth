// "What's here?" — nearest city, local time, sun height, sunrise and sunset for a clicked point.
import { sunTimes, subsolarPoint, lonLatToVec } from './sun.js';

const D2R = Math.PI / 180;
let places = null, tzNames = null, tzMap = null, tzW = 0, tzH = 0;

export async function loadInfoData() {
  const [p, names, img] = await Promise.all([
    fetch('./data/places.json').then(r => r.json()),
    fetch('./data/tz.json').then(r => r.json()),
    fetch('./data/tz.png').then(r => r.blob()).then(b => createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })),
  ]);
  const short = { 'United States of America': 'United States', 'Democratic Republic of the Congo': 'DR Congo', 'Republic of the Congo': 'Congo',
    'United Republic of Tanzania': 'Tanzania', 'Russian Federation': 'Russia', 'Republic of Serbia': 'Serbia', 'The Bahamas': 'Bahamas' };
  places = p.map(([name, country, lat, lon, pop]) => ({ name, country: short[country] || country, lat, lon, pop, v: lonLatToVec(lon, lat) }));
  tzNames = names;
  tzW = img.width; tzH = img.height;
  const c = new OffscreenCanvas(tzW, tzH), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0);
  const px = g.getImageData(0, 0, tzW, tzH).data;
  tzMap = new Uint16Array(tzW * tzH);
  for (let i = 0; i < tzMap.length; i++) tzMap[i] = (px[i * 4] << 8) | px[i * 4 + 1];
  img.close();
}

function timeZoneAt(lat, lon) {
  if (!tzMap) return null;
  const x = Math.floor((lon + 180) / 360 * tzW) % tzW, y = Math.min(tzH - 1, Math.max(0, Math.floor((90 - lat) / 180 * tzH)));
  const i = tzMap[y * tzW + x];
  return i ? tzNames[i - 1] : null;
}

function nearestPlace(lat, lon) {
  if (!places) return null;
  const v = lonLatToVec(lon, lat);
  let best = null, bestDot = -2;
  for (const p of places) {
    const d = p.v[0] * v[0] + p.v[1] * v[1] + p.v[2] * v[2];
    // prefer bigger cities slightly when distances are similar
    const score = d + Math.log10(1 + p.pop) * 2e-6;
    if (score > bestDot) { bestDot = score; best = p; }
  }
  const km = Math.acos(Math.min(1, best.v[0] * v[0] + best.v[1] * v[1] + best.v[2] * v[2])) * 6371;
  return { ...best, km };
}

function fmtTime(d, tz, withZone = false) {
  try {
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: tz || 'UTC', ...(withZone ? { timeZoneName: 'short' } : {}) });
  } catch { return d.toISOString().slice(11, 16) + ' UTC'; }
}

function fmtLL(lat, lon) {
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}  ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
}

export function describe(lat, lon, date) {
  const tz = timeZoneAt(lat, lon);
  const ocean = !tz || tz.startsWith('Etc/');
  const near = nearestPlace(lat, lon);
  let title, sub = fmtLL(lat, lon);
  if (near && near.km < 60) title = `${near.name}, ${near.country}`;
  else if (near && near.km < 400) title = `${Math.round(near.km / 10) * 10} km from ${near.name}, ${near.country}`;
  else title = ocean ? 'Open ocean' : 'Remote area';
  if (title === 'Remote area' || title === 'Open ocean') {
    if (near) sub += ` · nearest city: ${near.name} (${Math.round(near.km / 50) * 50} km)`;
  }

  const s = subsolarPoint(date);
  const n = lonLatToVec(lon, lat), sv = lonLatToVec(s.lon, s.lat);
  const elev = Math.asin(Math.max(-1, Math.min(1, n[0] * sv[0] + n[1] * sv[1] + n[2] * sv[2]))) / D2R;
  let sunLine;
  if (elev > 0) sunLine = `Sun ${Math.round(elev)}° above the horizon`;
  else if (elev > -6) sunLine = 'Twilight · sun just below the horizon';
  else if (elev > -12) sunLine = 'Nautical twilight';
  else if (elev > -18) sunLine = 'Astronomical twilight';
  else sunLine = 'Night';

  const t = sunTimes(date, lat, lon);
  let riseSet;
  if (t.polar === 'day') riseSet = 'Midnight sun: the sun doesn\'t set today';
  else if (t.polar === 'night') riseSet = 'Polar night: the sun doesn\'t rise today';
  else {
    const len = (t.set - t.rise) / 3600000;
    riseSet = `Sunrise ${fmtTime(t.rise, tz)} · Sunset ${fmtTime(t.set, tz)} · ${Math.floor(len)} h ${Math.round((len % 1) * 60)} m of daylight`;
  }
  return { title, sub, localTime: fmtTime(date, tz, true), localDate: date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: tz || 'UTC' }), sunLine, riseSet, tz };
}
