#!/usr/bin/env bash
# Build the maskd Node-API addon from a maskd checkout and install it here.
#
#   ./scripts/build-addon.sh
#   MASK_CHECKOUT=~/src/maskd ./scripts/build-addon.sh
#
# The addon is maskd's in-process engine compiled as a native module. It needs
# Rust nightly (maskd's MSRV is above the current stable) and, for neural
# detection, the separately built `opf-worker`.

set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
checkout="${MASKD_CHECKOUT:-$root/../../maskd}"
napi="$checkout/crates/maskd-napi"

if [[ ! -f "$napi/Cargo.toml" ]]; then
  echo "error: no maskd-napi crate under $napi (set MASKD_CHECKOUT)" >&2
  exit 1
fi

case "$(uname -s)" in
  Darwin) platform=darwin ;;
  Linux) platform=linux ;;
  *) echo "error: unsupported platform $(uname -s)" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo "error: unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac

echo "building the addon from $napi"
(cd "$napi" && cargo +nightly build --release)

built="$napi/target/release/libmaskd_napi.so"
[[ -f "$built" ]] || built="$napi/target/release/libmaskd_napi.dylib"
[[ -f "$built" ]] || { echo "error: addon library not found under $napi/target/release" >&2; exit 1; }

target="$root/native/maskd_napi.$platform-$arch.node"
mkdir -p "$root/native"
[[ -f "$target" ]] && mv "$target" "$target.$(date +%Y%m%d%H%M%S).stale.node"
cp "$built" "$target"
echo "installed $target ($(wc -c < "$target") bytes)"
echo "Restart DeepSeek Harness (or reload the plugin) to load the new module."
