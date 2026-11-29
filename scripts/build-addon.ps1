#!/usr/bin/env pwsh
# Build the maskd Node-API addon from a maskd checkout and install it here.
#
#   ./scripts/build-addon.ps1
#   ./scripts/build-addon.ps1 -MaskdCheckout D:\Workspace\maskd
#
# The addon is maskd's in-process engine compiled as a native module. It needs
# Rust (nightly: maskd's MSRV is above the current stable) and, for neural
# detection, the separately built `opf-worker.exe`.

[CmdletBinding()]
param(
  [string]$MaskdCheckout = $(Join-Path $PSScriptRoot '..\..\maskd'),
  [switch]$WithOpfWorker
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$maskd = (Resolve-Path $MaskdCheckout -ErrorAction SilentlyContinue)
if ($null -eq $maskd) { throw "maskd checkout not found at $MaskdCheckout" }
$napi = Join-Path $maskd 'crates\maskd-napi'
if (-not (Test-Path (Join-Path $napi 'Cargo.toml'))) { throw "no maskd-napi crate under $napi" }

Write-Host "building the addon from $napi"
Push-Location $napi
try {
  cargo +nightly build --release
  if ($LASTEXITCODE -ne 0) { throw "cargo build failed (exit $LASTEXITCODE)" }
} finally {
  Pop-Location
}

$built = Join-Path $napi 'target\release\maskd_napi.dll'
if (-not (Test-Path $built)) { throw "expected $built" }

# The host keeps a loaded `.node` mapped until it exits, so a rebuild lands under
# a new name and the loader picks the newest artefact.
$target = Join-Path $root 'native\maskd_napi.win32-x64.node'
if (Test-Path $target) {
  $stamped = Join-Path $root ('native\maskd_napi.win32-x64.{0}.node' -f (Get-Date -Format 'yyyyMMddHHmmss'))
  Move-Item $target $stamped
}
Copy-Item $built $target -Force
Write-Host "installed $target ($((Get-Item $target).Length) bytes)"

if ($WithOpfWorker) {
  $out = Join-Path $env:DSH_HOME 'maskd\bin'
  & (Join-Path $maskd 'scripts\build-opf-worker.ps1') -OutDir $out
}

Write-Host 'Restart DeepSeek Harness (or reload the plugin) to load the new module.'
