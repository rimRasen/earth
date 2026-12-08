<#
  Earth: download everything the app needs, build the images and compile Earth.exe.

  powershell -ExecutionPolicy Bypass -File tools\setup.ps1 [-CloudDate 2026-12-07] [-RebuildData] [-SkipTextures]

  Needs Windows 10/11 (curl.exe and .NET Framework 4.8 are built in) and Python 3 with Pillow and numpy
  (pip install pillow numpy). Downloads about 400 MB into .cache\ and writes about 350 MB of images to web\tex\.
  -CloudDate     day of satellite imagery used for the cloud layer (default: yesterday, UTC)
  -RebuildData   also rebuild web\data\ (stars, constellations, places, time zones) from their sources (about 80 MB more)
  -SkipTextures  only fetch three.js and WebView2 and compile
#>
param(
  [string]$CloudDate = (Get-Date).ToUniversalTime().AddDays(-1).ToString('yyyy-MM-dd'),
  [switch]$RebuildData,
  [switch]$SkipTextures
)
$ErrorActionPreference = 'Stop'
$root  = Split-Path $PSScriptRoot -Parent
$cache = Join-Path $root '.cache'
$raw   = Join-Path $cache 'raw'
$tex   = Join-Path $root 'web\tex'
$lib   = Join-Path $root 'web\lib'
New-Item -ItemType Directory -Force $cache, $raw, $tex, $lib | Out-Null

function Get-File([string]$Url, [string]$Dest) {
  if ((Test-Path $Dest) -and (Get-Item $Dest).Length -gt 0) { return }
  Write-Host "  downloading $(Split-Path $Dest -Leaf)"
  & curl.exe -sSL --fail --retry 3 -o "$Dest.part" $Url
  if ($LASTEXITCODE -ne 0) { throw "download failed: $Url" }
  Move-Item -Force "$Dest.part" $Dest
}

Write-Host '1/5  three.js 0.187.0, astronomy-engine 2.1.19 and satellite.js 7.2.0'
$three = 'https://cdn.jsdelivr.net/npm/three@0.187.0'
Get-File "$three/build/three.module.js" (Join-Path $lib 'three.module.js')
Get-File "$three/build/three.core.js" (Join-Path $lib 'three.core.js')
Get-File "$three/examples/jsm/controls/OrbitControls.js" (Join-Path $lib 'OrbitControls.js')
Get-File "$three/LICENSE" (Join-Path $lib 'three-LICENSE.txt')
Get-File 'https://cdn.jsdelivr.net/npm/astronomy-engine@2.1.19/esm/astronomy.js' (Join-Path $lib 'astronomy.js')
Get-File 'https://cdn.jsdelivr.net/npm/satellite.js@7.2.0/+esm' (Join-Path $lib 'satellite.js')
Get-File 'https://cdn.jsdelivr.net/npm/satellite.js@7.2.0/LICENSE.md' (Join-Path $lib 'satellite-LICENSE.txt')

Write-Host '2/5  WebView2 SDK 1.0.4370.26'
$nupkg = Join-Path $cache 'webview2.zip'
Get-File 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg' $nupkg
$wv = Join-Path $cache 'webview2'
if (-not (Test-Path $wv)) { Expand-Archive $nupkg $wv }
Copy-Item "$wv\lib\net462\Microsoft.Web.WebView2.Core.dll", "$wv\lib\net462\Microsoft.Web.WebView2.WinForms.dll", "$wv\runtimes\win-x64\native\WebView2Loader.dll" $root -Force
Copy-Item "$wv\LICENSE.txt" (Join-Path $root 'WebView2-LICENSE.txt') -Force -ErrorAction SilentlyContinue

if (-not $SkipTextures) {
  & python -c "import PIL, numpy" 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'Python 3 with Pillow and numpy is needed: pip install pillow numpy' }
  Write-Host '3/5  NASA imagery, USGS Moon map, and clouds from NASA GIBS (tools\fetch_build.py)'
  & python -I (Join-Path $PSScriptRoot 'fetch_build.py') --sharp --date $CloudDate
  if ($LASTEXITCODE) { throw 'fetch_build failed' }
}

if ($RebuildData) {
  Write-Host '     rebuilding stars, places and time zones'
  $d = Join-Path $cache 'data'
  New-Item -ItemType Directory -Force $d | Out-Null
  Get-File 'https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv' (Join-Path $d 'hyg.csv')
  Get-File 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places_simple.geojson' (Join-Path $d 'places.geojson')
  Get-File 'https://github.com/evansiroky/timezone-boundary-builder/releases/download/2026f/timezones-with-oceans.geojson.zip' (Join-Path $d 'tz.zip')
  & python -I (Join-Path $PSScriptRoot 'make_earth_data.py') $d (Join-Path $root 'web\data'); if ($LASTEXITCODE) { throw 'make_earth_data failed' }
  Get-File 'https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/constellations.lines.json' (Join-Path $d 'constellations.lines.json')
  Get-File 'https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/constellations.json' (Join-Path $d 'constellations.json')
  & python -I (Join-Path $PSScriptRoot 'make_sky_data.py') $d (Join-Path $root 'web\data'); if ($LASTEXITCODE) { throw 'make_sky_data failed' }
  Get-File 'https://raw.githubusercontent.com/ofrohn/d3-celestial/master/data/mw.json' (Join-Path $d 'mw.json')
  & python -I (Join-Path $PSScriptRoot 'make_milkyway.py') (Join-Path $d 'mw.json') (Join-Path $root 'web\data\milkyway.png'); if ($LASTEXITCODE) { throw 'make_milkyway failed' }
}

Write-Host '4/5  compiling Earth.exe'
& (Join-Path $PSScriptRoot 'build.ps1')
Write-Host "Done. Run $(Join-Path $root 'Earth.exe')"
