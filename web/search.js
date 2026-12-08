// Place search: city names (accents and case ignored), "city, country", or coordinates like "48.86, 2.35".
const fold = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export function setupSearch({ input, list, getPlaces, onPick }) {
  let results = [], active = -1;
  let index = null;
  function ensureIndex() {
    const p = getPlaces();
    if (!p) return null;
    if (!index) index = p.map(x => ({ x, n: fold(x.name), c: fold(x.country) }));
    return index;
  }

  function find(q) {
    const coords = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*°?\s*([NnSs])?\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*°?\s*([EeWw])?\s*$/);
    if (coords) {
      let lat = Number(coords[1]), lon = Number(coords[3]);
      if (/[sS]/.test(coords[2] || '')) lat = -Math.abs(lat);
      if (/[wW]/.test(coords[4] || '')) lon = -Math.abs(lon);
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return [{ label: `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`, sub: 'Coordinates', lat, lon }];
    }
    const idx = ensureIndex();
    if (!idx) return [];
    const [name, country] = fold(q).split(/\s*,\s*/);
    if (!name || name.length < 2) return [];
    const scored = [];
    for (const r of idx) {
      if (country && !r.c.startsWith(country)) continue;
      let s = -1;
      if (r.n === name) s = 3;
      else if (r.n.startsWith(name)) s = 2;
      else if (r.n.includes(' ' + name) || r.n.includes('-' + name)) s = 1;
      else if (r.n.includes(name)) s = 0.5;
      if (s >= 0) scored.push([s + Math.log10(1 + r.x.pop) / 10, r.x]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    return scored.slice(0, 8).map(([, x]) => ({ label: x.name, sub: x.country, lat: x.lat, lon: x.lon }));
  }

  function render() {
    list.replaceChildren(...results.map((r, i) => {
      const li = document.createElement('li');
      li.className = i === active ? 'on' : '';
      const b = document.createElement('b'); b.textContent = r.label;
      const s = document.createElement('span'); s.textContent = r.sub;
      li.append(b, s);
      li.onmousedown = e => { e.preventDefault(); pick(i); };
      return li;
    }));
    list.hidden = results.length === 0;
  }
  function pick(i) {
    const r = results[i];
    if (!r) return;
    input.value = r.sub === 'Coordinates' ? r.label : `${r.label}, ${r.sub}`;
    results = []; render(); input.blur();
    onPick(r);
  }
  input.addEventListener('input', () => {
    const q = input.value.trim();
    results = q ? find(q) : [];
    if (q && !results.length && !getPlaces()) results = [{ label: 'Loading places…', sub: '', lat: NaN, lon: NaN }];
    active = results.length ? 0 : -1; render();
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { active = Math.min(results.length - 1, active + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter') { if (results[active] && Number.isFinite(results[active].lat)) pick(active); e.preventDefault(); }
    else if (e.key === 'Escape') { input.value = ''; results = []; render(); input.blur(); }
    e.stopPropagation();
  });
  input.addEventListener('blur', () => setTimeout(() => { results = []; render(); }, 120));
}
