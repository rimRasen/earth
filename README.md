# Earth

A 3D globe that shows where it is day and night right now. Spin it, zoom in, watch the terminator sweep across the planet,
race through a day or a year of seasons, follow the Moon and eclipses, see the week's earthquakes, tonight's aurora and
the next rocket launches, and click any place for its local time, sunrise and sunset.

**Try it in your browser: https://rimrasen.github.io/earth/** (rebuilt every morning with the previous day's clouds)

![Earth at dusk over Europe, with the place card for Paris open](docs/screenshot.jpg)

It runs as a web page or as a Windows desktop app (a small WebView2 window). Both use the same code in `web/`.

## What it shows

- **The real day/night line.** The sun's position comes from the NOAA solar calculator algorithm, checked against NOAA's
  sunrise and sunset times (within a minute for London and New York). The line tilts with the seasons; the Arctic is dark
  in December and sunlit in June.
- **Twilight and city lights.** A warm band at dusk and dawn; NASA Black Marble city lights fade in as the sun drops
  2–12° below the horizon.
- **Seasons.** NASA Blue Marble Next Generation has one map per month (snow, vegetation); the globe blends the two
  either side of the date.
- **Real clouds, refreshed daily.** A GitHub Actions job builds them every morning from the previous day's NASA GIBS
  imagery: daylight true colour from NOAA-20, NOAA-21 and Aqua (combined, which removes each satellite's sun-glare
  stripes), and Aqua's infrared night-time cloud mask where there was no daylight, such as the polar night. Clouds stay
  dimly visible on the night side and brighten under the Moon. The desktop app downloads the fresh clouds when online.
- **The Moon** at its real position and phase (drawn 3× larger so it reads at globe scale), lighting the night side.
  **Eclipses** are real: the Moon's shadow crosses the Earth during solar eclipses and the Moon turns red in Earth's
  shadow during lunar ones. The Events panel lists the next ones with a Go button.
- **Live events:** earthquakes of the past week (USGS, M4.5+; red within the last day), the aurora forecast (NOAA SWPC)
  glowing on the night side, and upcoming rocket launches (The Space Devs) with countdowns. Click a marker for details.
- **Overlays:** latitude/longitude grid; equator, tropics and polar circles; time zones (current UTC offsets, daylight
  saving included); the sunset line with civil-twilight and full-night lines.
- **Search** for a city (accents optional), "city, country", or coordinates such as `48.86, 2.35` or `33.9S 18.4E`.
- **Ocean glint, atmosphere glow, and the stars:** about 8,900 stars at their real positions, turning with sidereal time.
- **Click a place** for the nearest city, local time and time zone, how high the sun is, and today's sunrise, sunset and
  day length (polar day and night included).

- **Look Up.** Click a place, then **Look up ↑**: the camera dives to the ground and tilts up to that place's sky at
  the app's time. Stars, the Sun, the Moon (real size, showing its phase) and the planets are at their real positions
  (astronomy-engine, topocentric), with constellation figures and names. The sky is a single-scattering atmosphere with
  ozone and an Earth-shadow test, so you get blue days, sunsets, and twilight that fades to night; fainter stars appear
  as it darkens, the Milky Way shows under a dark sky, and the Moon brightens the sky. Click a star or planet for what
  it is, how high it is, its distance, and when it rises and sets. **Tonight** lists when it gets dark there, the
  planets worth looking for with their best time and direction, the Moon, and any active meteor shower, each with a
  **Go** button that sets the time and turns you to face it. The time controls work here too.

- **Satellites.** Every active satellite (about 16,000, from CelesTrak's element sets, refreshed by the daily build)
  orbits the globe, coloured by kind: Starlink, OneWeb, navigation, geostationary, the space stations. The swarm is
  moved on the graphics card using SGP4's mean motion and secular rates, within about 10 km of full SGP4 for days
  after the data date; the ISS, Tiangong and Hubble use full SGP4 (satellite.js), and the ISS's next orbit is drawn.
  In the sky view you see only the ones still in sunlight while your sky is dark, as in reality. Click one for its
  altitude, speed, orbit and where it is. **Tonight** lists visible passes of the ISS, Tiangong and Hubble over the
  next three days; **Go** sets the clock a few seconds before the pass and plays it in real time.

- **Roman Space Telescope first images, in the sky.** The six first-image fields (Orion Nebula, Gum 31 in Carina,
  the Milky Way core, the Large Magellanic Cloud, Fornax A and Abell 3128) and the close-ups cut from them sit at
  their real position, size and orientation, so you can turn to Orion and zoom in on the Orion Nebula as Roman saw
  it. The positions were worked out from the pictures themselves: `tools/platesolve.py` finds the stars in each
  full-field release image and matches them against 2MASS (about 1 arcsecond), and each close-up is then located
  inside its field from its own stars. **Tonight** lists the six targets with their best time; **Go** turns and
  zooms to them. Click a picture for NASA's caption.

## Controls

| | |
|---|---|
| Drag / scroll | rotate / zoom |
| Click | details for that place or event marker |
| Double-click | fly there |
| / or Ctrl+F | search |
| Space | play / pause |
| L | back to live time |
| C / M / G | clouds / Moon / grid on or off |
| F11 | full screen |
| U | look up from the place on the card |
| In the sky: drag / scroll / arrows / + − | look around / zoom |
| In the sky: A / H / K / N | daylight sky / ground / constellations / names |
| Esc | close the card, then back to Earth |

The bar at the bottom has playback speeds (real time, 1 hour per second, a day in 10 seconds, a year in a minute at a
fixed time of day), time and date sliders, and the **Layers** and **Events** panels. Layer choices are remembered.
Left alone for 30 seconds, the globe slowly turns.

## Desktop app (Windows 10/11)

Needs Python 3 with Pillow and numpy for the one-time image build (`pip install pillow numpy`). Windows 11 already has the
WebView2 runtime and .NET Framework 4.8.

```powershell
git clone https://github.com/rimRasen/earth
cd earth
powershell -ExecutionPolicy Bypass -File tools\setup.ps1
.\Earth.exe
```

`setup.ps1` downloads three.js, astronomy-engine, the WebView2 SDK and NASA's original imagery (about 450 MB, cached in
`.cache\`), builds the images into `web\tex\` with `tools\fetch_build.py` (8K and 16K day maps, night lights, water mask,
Moon, clouds) and compiles `Earth.exe`. Options: `-CloudDate 2026-12-07` picks the day of satellite clouds (default:
yesterday), `-RebuildData` also rebuilds `web\data\`, `-SkipTextures` only fetches the libraries and compiles. After
changing `src\EarthApp.cs`, run `tools\build.ps1`.

The window remembers its size and position, pauses rendering when minimized, and writes a short `earth.log`
(start time, graphics card, page errors).

## Web version

The published site is built by `.github/workflows/pages.yml`: on every push and every morning it runs
`python tools/fetch_build.py --site`, which downloads the sources (cached between runs), builds yesterday's clouds and
writes a lighter copy to `browser/` (4K and 8K day maps, no 16K; three.js and astronomy-engine from the jsDelivr CDN).
To build it yourself, run the same command and serve `browser/` with any static web server. It shows the globe after
about 15 MB and loads the sharper maps in the background.

URL options for testing: `?t=2024-06-21T12:00:00Z` (fixed time), `?view=lon,lat,distance`, `?layers=grid,tz`,
`?clouds=0`, `?tiers=8,16`.

## Layout

```
web/        index.html, earth.js (scene, time, UI, overlays), sun.js (solar position), sky.js (stars, sun),
            moon.js (Moon, eclipses), events.js (live feeds, markers), search.js, info.js (place card, time zones)
web/data/   stars.json, places.json, tz.png + tz.json (time-zone lookup map)
src/        EarthApp.cs (WinForms + WebView2 host), manifest, icon
tools/      setup.ps1, build.ps1, fetch_build.py, build_browser.py, image and data builders (Python)
.github/    the daily web build
```

## Credits and licenses

The code in this repository is MIT licensed (see `LICENSE`). Data and imagery keep their own terms:

- **Imagery:** NASA Blue Marble Next Generation, NASA Black Marble 2016, and NASA GIBS / Worldview
  (NOAA-20 and NOAA-21 VIIRS, Aqua MODIS). NASA imagery is not copyrighted.
- **Moon:** USGS Astrogeology, LRO LROC WAC global mosaic (public domain).
- **Live feeds** (fetched by the page, not stored): USGS earthquake feed, NOAA SWPC OVATION aurora forecast,
  The Space Devs Launch Library 2.
- **Stars:** `web/data/stars.json` is derived from the [HYG database](https://github.com/astronexus/HYG-Database) v4.1
  and is licensed CC BY-SA 4.0.
- **Constellations:** figures, names and label positions in `web/data/sky.json` come from
  [d3-celestial](https://github.com/ofrohn/d3-celestial) (BSD 3-clause, © 2015 Olaf Frohn; full notice in
  `web/data/NOTICE.md`); its named stars come from HYG (CC BY-SA 4.0).
- **Time zones:** `web/data/tz.png` and `tz.json` are derived from
  [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder) and are licensed under the
  Open Database License (ODbL) 1.0.
- **Places:** `web/data/places.json` is derived from [Natural Earth](https://www.naturalearthdata.com/) populated places
  (public domain).
- **Roman images:** NASA, STScI, Caltech/IPAC (first images, December 2026). Small copies are in `web/data/roman/`
  with NASA's captions in `web/data/roman.json`; positions from `tools/make_roman_sky.py` using the 2MASS Point Source
  Catalog (IRSA).
- **Satellites:** element sets from [CelesTrak](https://celestrak.org/) (`GROUP=active`), fetched by the daily build;
  not stored in this repository.
- **Libraries** (downloaded by `setup.ps1` or loaded from jsDelivr, not stored here): [three.js](https://threejs.org/)
  (MIT), [astronomy-engine](https://github.com/cosinekitty/astronomy) (MIT),
  [satellite.js](https://github.com/shashwatak/satellite-js) (MIT) and the Microsoft WebView2 SDK (its own license,
  included in the package).
