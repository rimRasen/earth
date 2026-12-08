# Earth

A 3D globe that shows where it is day and night right now. Spin it, zoom in, watch the terminator sweep across the planet,
race through a day or a year of seasons, and click any place for its local time, sunrise and sunset.

![Earth at dusk over Europe, with the place card for Paris open](docs/screenshot.jpg)

It runs as a Windows desktop app (a small WebView2 window) or as a plain web page. Both use the same code in `web/`.

## What it shows

- **The real day/night line.** The sun's position comes from the NOAA solar calculator algorithm, checked against NOAA's
  sunrise and sunset times (within a minute for London and New York). The line tilts with the seasons; the Arctic is dark
  in December and sunlit in June.
- **Twilight and city lights.** A warm band at dusk and dawn; NASA Black Marble city lights fade in as the sun drops
  2–12° below the horizon.
- **Seasons.** NASA Blue Marble Next Generation has one map per month (snow, vegetation); the globe blends the two
  either side of the date.
- **Clouds** from one real day of NASA GIBS satellite imagery (NOAA-20, NOAA-21 and Aqua combined, which removes each
  satellite's sun-glare stripes). Toggle with **C**.
- **Ocean glint, atmosphere glow, and the stars** — about 8,900 stars at their real positions, turning with sidereal time.
- **Click a place** for the nearest city, local time and time zone, how high the sun is, and today's sunrise, sunset and
  day length (polar day and night included).

## Controls

| | |
|---|---|
| Drag / scroll | rotate / zoom |
| Click | details for that place |
| Double-click | fly there |
| Space | play / pause |
| L | back to live time |
| C | clouds on / off |
| F11 | full screen |

The bar at the bottom has playback speeds (real time, 1 hour per second, a day in 10 seconds, a year in a minute at a
fixed time of day) and time and date sliders. Left alone for 30 seconds, the globe slowly turns.

## Desktop app (Windows 10/11)

Needs Python 3 with Pillow and numpy for the one-time image build (`pip install pillow numpy`). Windows 11 already has the
WebView2 runtime and .NET Framework 4.8.

```powershell
git clone https://github.com/rimRasen/earth
cd earth
powershell -ExecutionPolicy Bypass -File tools\setup.ps1
.\Earth.exe
```

`setup.ps1` downloads three.js, the WebView2 SDK and NASA's original imagery (about 400 MB, cached in `.cache\`), builds
the textures into `web\tex\` (8K and 16K day maps, night lights, water mask, clouds) and compiles `Earth.exe`.
Options: `-CloudDate 2026-12-07` picks the day of satellite clouds (default: yesterday), `-RebuildData` also rebuilds
`web\data\`, `-SkipTextures` only fetches the libraries and compiles. After changing `src\EarthApp.cs`, run
`tools\build.ps1`.

The window remembers its size and position, pauses rendering when minimized, and writes a short `earth.log`
(start time, graphics card, page errors).

## Web version

```powershell
python tools\build_browser.py
```

writes a lighter copy to `browser\` (4K and 8K day maps, no 16K, three.js from the jsDelivr CDN). Serve that folder with
any static web server; it shows the globe after about 15 MB and loads the sharper maps in the background.
URL options for testing: `?t=2024-06-21T12:00:00Z` (fixed time), `?view=lon,lat,distance`, `?clouds=0`, `?tiers=8,16`.

## Layout

```
web/        index.html, earth.js (scene, time, UI), sun.js (solar position), sky.js (stars, sun), info.js (place card)
web/data/   stars.json, places.json, tz.png + tz.json (time-zone lookup map)
src/        EarthApp.cs (WinForms + WebView2 host), manifest, icon
tools/      setup.ps1, build.ps1, build_browser.py, image and data builders (Python)
```

## Credits and licenses

The code in this repository is MIT licensed (see `LICENSE`). Data and imagery keep their own terms:

- **Imagery:** NASA Blue Marble Next Generation, NASA Black Marble 2016, and NASA GIBS / Worldview
  (NOAA-20 and NOAA-21 VIIRS, Aqua MODIS). NASA imagery is not copyrighted.
- **Stars:** `web/data/stars.json` is derived from the [HYG database](https://github.com/astronexus/HYG-Database) v4.1
  and is licensed CC BY-SA 4.0.
- **Time zones:** `web/data/tz.png` and `tz.json` are derived from
  [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder) and are licensed under the
  Open Database License (ODbL) 1.0.
- **Places:** `web/data/places.json` is derived from [Natural Earth](https://www.naturalearthdata.com/) populated places
  (public domain).
- **Libraries** (downloaded by `setup.ps1`, not stored here): [three.js](https://threejs.org/) (MIT) and Microsoft
  WebView2 SDK (its own license, included in the package).
