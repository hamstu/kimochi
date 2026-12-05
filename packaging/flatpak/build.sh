#!/usr/bin/env bash
# Build Kimochi's Flatpak bundle from a Kimochi .deb of this machine's architecture.
#   packaging/flatpak/build.sh <Kimochi_x.y.z_arch.deb> [out.flatpak]
# Needs flatpak and flatpak-builder; installs the GNOME runtime and SDK from Flathub (per user)
# when missing. CI builds the same manifest in flathub's container (.github/workflows/flatpak.yml).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
deb="$(realpath "${1:?usage: build.sh <Kimochi .deb> [out.flatpak]}")"
out="$(realpath -m "${2:-Kimochi.flatpak}")"
cp "$deb" "$here/kimochi.deb"
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak-builder --user --install-deps-from=flathub --force-clean --ccache \
  --state-dir="$here/.flatpak-builder" --repo="$here/repo" "$here/build-dir" "$here/dev.kimochi.app.yml"
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
  "$here/repo" "$out" dev.kimochi.app
echo "Built $out"
echo "Install: flatpak install --user $out   Run: flatpak run dev.kimochi.app"
