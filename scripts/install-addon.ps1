#!/usr/bin/env pwsh
# Install a freshly built maskd addon into this bundle.
#
# Windows keeps a loaded .node mapped until the process exits, so this script
# refuses to run while the harness is up rather than half-replacing the file.
#
#   ./scripts/install-addon.ps1 -Source D:\Workspace\maskd\crates\maskd-napi\target\release\maskd_napi.win32-x64.node
#
# With no -Source it uses the sibling maskd checkout's release build.

[CmdletBinding()]
param(
  [string]$Source = $(Join-Path $PSScriptRoot '..\..\maskd\crates\maskd-napi\target\release\maskd_napi.win32-x64.node'),
  [string]$Target = $(Join-Path $PSScriptRoot '..\native')
)

$ErrorActionPreference = 'Stop'
$platform = if ($IsWindows) { 'win32' } elseif ($IsMacOS) { 'darwin' } else { 'linux' }
$arch = switch ($env:PROCESSOR_ARCHITECTURE) {
  'AMD64' { 'x64' }
  'ARM64' { 'arm64' }
  default { 'x64' }
}
$destination = Join-Path (Resolve-Path $Target) "maskd_napi.$platform-$arch.node"

if (-not (Test-Path $Source)) {
  throw "addon not found at $Source; build it first with crates/maskd-napi's scripts/build-napi.ps1"
}

$incoming = (Get-FileHash $Source -Algorithm SHA256).Hash
if (Test-Path $destination) {
  $current = (Get-FileHash $destination -Algorithm SHA256).Hash
  if ($current -eq $incoming) {
    Write-Host "already up to date: $destination"
    exit 0
  }
}

try {
  Copy-Item -LiteralPath $Source -Destination $destination -Force
} catch {
  throw @"
could not replace $destination: $($_.Exception.Message)

The harness maps the addon while it runs. Quit DeepSeek Harness, run this script
again, then start it. The settings tab reports `stale_addon` until then.
"@
}

$installed = (Get-FileHash $destination -Algorithm SHA256).Hash
if ($installed -ne $incoming) {
  throw "verification failed: $destination does not match $Source"
}
Get-ChildItem (Split-Path $destination) -Filter '*.stale.node' -ErrorAction SilentlyContinue | ForEach-Object {
  # Left behind by the rename trick used to swap a mapped addon; only removable
  # once the process that mapped it exits.
  Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue
}
# The loader prefers the newest matching artefact, so older `...update.node` copies
# are dead weight once the canonical file is in place.
$installedName = Split-Path $destination -Leaf
$platform = if ($IsWindows) { 'win32' } elseif ($IsMacOS) { 'darwin' } else { 'linux' }
Get-ChildItem (Split-Path $destination) -Filter "maskd_napi.$platform-$arch*.node" -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -ne $installedName -and $_.Name -notlike '*.stale.node' } |
  ForEach-Object { Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue }
Write-Host "installed $destination"
Write-Host "restart DeepSeek Harness to load it"
