# Data licenses

- `stars.json` — derived from the HYG database v4.1 (https://github.com/astronexus/HYG-Database), CC BY-SA 4.0.
  Columns: right ascension (degrees), declination (degrees), visual magnitude, B-V colour index; stars to magnitude 6.5.
- `roman.json`, `roman/*.jpg` — Roman Space Telescope first images and their captions, NASA, STScI, Caltech/IPAC
  (https://science.nasa.gov/mission/roman-space-telescope/first-images/), reduced in size. Sky positions solved
  against the Two Micron All Sky Survey (2MASS), a joint project of the University of Massachusetts and IPAC/Caltech,
  funded by NASA and the NSF.
- `tz.png`, `tz.json` — derived from timezone-boundary-builder, timezones-with-oceans
  (https://github.com/evansiroky/timezone-boundary-builder), Open Database License (ODbL) 1.0.
  `tz.png` is a 0.1° grid: zone index = red × 256 + green (0 = unknown), into the list in `tz.json`.
- `places.json` — derived from Natural Earth populated places (https://www.naturalearthdata.com/), public domain.
  Rows: name, country, latitude, longitude, population.
- `sky.json` — named stars from the HYG database v4.1 (CC BY-SA 4.0, as above), and constellation figures, names and
  label positions from d3-celestial (https://github.com/ofrohn/d3-celestial), used under its BSD 3-clause licence.
- `milkyway.png` — the Milky Way brightness outlines from d3-celestial (`data/mw.json`), rasterised and blurred
  (2048 × 1024, equirectangular in J2000 RA/Dec), under the same licence:

  > Copyright (c) 2015, Olaf Frohn. All rights reserved.
  >
  > Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
  > following conditions are met: 1. Redistributions of source code must retain the above copyright notice, this list
  > of conditions and the following disclaimer. 2. Redistributions in binary form must reproduce the above copyright
  > notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided
  > with the distribution. 3. Neither the name of the copyright holder nor the names of its contributors may be used to
  > endorse or promote products derived from this software without specific prior written permission.
  >
  > THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
  > INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
  > DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
  > SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
  > SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
  > WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
  > OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
