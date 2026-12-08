# Compile Earth.exe (the desktop window) with the C# compiler that ships with .NET Framework 4.8.
# The WebView2 DLLs must already be in the project folder (tools\setup.ps1 puts them there).
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
foreach ($f in 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll') {
  if (-not (Test-Path (Join-Path $root $f))) { throw "$f is missing: run tools\setup.ps1 first" }
}
Push-Location $root
try {
  # A running Earth.exe can't be overwritten, but it can be renamed: build beside it and swap.
  & $csc -nologo -target:winexe -platform:x64 -optimize -out:Earth.new.exe -win32icon:src\earth.ico -win32manifest:src\EarthApp.manifest `
    -r:Microsoft.Web.WebView2.Core.dll -r:Microsoft.Web.WebView2.WinForms.dll -r:System.Windows.Forms.dll -r:System.Drawing.dll src\EarthApp.cs
  if ($LASTEXITCODE) { throw 'compile failed' }
  if (Test-Path Earth.old.exe) { Remove-Item Earth.old.exe -Force -ErrorAction SilentlyContinue }
  if (Test-Path Earth.exe) { Rename-Item Earth.exe Earth.old.exe }
  Rename-Item Earth.new.exe Earth.exe
  if (Test-Path Earth.old.exe) { Remove-Item Earth.old.exe -Force -ErrorAction SilentlyContinue }
  Write-Host 'Built Earth.exe'
} finally { Pop-Location }
