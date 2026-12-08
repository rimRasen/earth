<#
  Earth: download everything the app needs, build the images and compile Earth.exe.

  powershell -ExecutionPolicy Bypass -File tools\setup.ps1 [-CloudDate 2026-12-07] [-RebuildData] [-SkipTextures]

  Needs Windows 10/11 (curl.exe and .NET Framework 4.8 are built in) and Python 3 with Pillow and numpy
  (pip install pillow numpy). Downloads about 400 MB into .cache\ and writes about 350 MB of images to web\tex\.
  -CloudDate     day of satellite imagery used for the cloud layer (default: yesterday, UTC)
  -RebuildData   also rebuild web\data\ (stars, places, time zones) from their sources (about 80 MB more)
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

Write-Host '1/5  three.js 0.187.0'
$three = 'https://cdn.jsdelivr.net/npm/three@0.187.0'
Get-File "$three/build/three.module.js" (Join-Path $lib 'three.module.js')
Get-File "$three/build/three.core.js" (Join-Path $lib 'three.core.js')
Get-File "$three/examples/jsm/controls/OrbitControls.js" (Join-Path $lib 'OrbitControls.js')
Get-File "$three/LICENSE" (Join-Path $lib 'three-LICENSE.txt')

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

  Write-Host '3/5  NASA Blue Marble (12 months) and Black Marble'
  $eo = 'https://assets.science.nasa.gov/content/dam/science/esd/eo/images'
  $months = 'january','february','march','april','may','june','july','august','september','october','november','december'
  for ($i = 0; $i -lt 12; $i++) {
    $n = '{0:D2}' -f ($i + 1)
    Get-File "$eo/bmng/bmng-topography-bathymetry/$($months[$i])/world.topo.bathy.2004$n.3x21600x10800.jpg" (Join-Path $raw "world.topo.bathy.2004$n.3x21600x10800.jpg")
  }
  Get-File "$eo/bmng/bmng-topography/december/world.topo.200412.3x21600x10800.jpg" (Join-Path $raw 'world.topo.200412.3x21600x10800.jpg')
  Get-File "$eo/imagerecords/144000/144898/BlackMarble_2016_3km.jpg" (Join-Path $raw 'BlackMarble_2016_3km.jpg')
  & python -I (Join-Path $PSScriptRoot 'make_earth_textures.py') $raw $tex 8192;  if ($LASTEXITCODE) { throw 'make_earth_textures failed' }
  & python -I (Join-Path $PSScriptRoot 'make_day16.py') $raw $tex;               if ($LASTEXITCODE) { throw 'make_day16 failed' }

  Write-Host "4/5  clouds from NASA GIBS satellite imagery of $CloudDate"
  $gibs = Join-Path $cache "gibs-$CloudDate"
  New-Item -ItemType Directory -Force $gibs | Out-Null
  foreach ($layer in 'VIIRS_NOAA20_CorrectedReflectance_TrueColor', 'VIIRS_NOAA21_CorrectedReflectance_TrueColor', 'MODIS_Aqua_CorrectedReflectance_TrueColor') {
    $q = "SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=$layer&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=8192&HEIGHT=4096&FORMAT=image/jpeg&TIME=$CloudDate"
    try { Get-File "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?$q" (Join-Path $gibs "${layer}_8k.jpg") } catch { Write-Host "  (no $layer for $CloudDate)" }
  }
  Get-File 'https://assets.science.nasa.gov/content/dam/science/esd/eo/content-feature/bluemarble/images/cloud_combined_2048.jpg' (Join-Path $gibs 'cloud_combined_2048.jpg')
  $base = Join-Path $tex ('day_{0:D2}.jpg' -f ([datetime]$CloudDate).Month)
  & python -I (Join-Path $PSScriptRoot 'make_clouds.py') $gibs $base (Join-Path $tex 'clouds.jpg'); if ($LASTEXITCODE) { throw 'make_clouds failed' }
}

if ($RebuildData) {
  Write-Host '     rebuilding stars, places and time zones'
  $d = Join-Path $cache 'data'
  New-Item -ItemType Directory -Force $d | Out-Null
  Get-File 'https://raw.githubusercontent.com/astronexus/HYG-Database/main/hyg/CURRENT/hygdata_v41.csv' (Join-Path $d 'hyg.csv')
  Get-File 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places_simple.geojson' (Join-Path $d 'places.geojson')
  Get-File 'https://github.com/evansiroky/timezone-boundary-builder/releases/download/2026f/timezones-with-oceans.geojson.zip' (Join-Path $d 'tz.zip')
  & python -I (Join-Path $PSScriptRoot 'make_earth_data.py') $d (Join-Path $root 'web\data'); if ($LASTEXITCODE) { throw 'make_earth_data failed' }
}

Write-Host '5/5  compiling Earth.exe'
& (Join-Path $PSScriptRoot 'build.ps1')
Write-Host "Done. Run $(Join-Path $root 'Earth.exe')"
