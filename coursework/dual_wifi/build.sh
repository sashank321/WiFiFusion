#!/bin/bash
# Build a dedicated Linux test binary. Never replace the system supplicant.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
if [[ $# -gt 0 ]]; then archive=$(realpath "$1"); fi
dest="$here/build"
mkdir -p "$dest"
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
cd "$root"
tarball=wpa_supplicant-2.12.tar.gz
if [[ $# -gt 0 ]]; then
  cp -- "$archive" "$tarball"
else
  curl -fsSL "https://w1.fi/releases/$tarball" -o "$tarball"
fi
echo "08e23937e16d0155e55cab2b51f51fbe10d80a1aa91c4e15442645059b737ef6  $tarball" | sha256sum -c -
tar -xzf "$tarball"
cd wpa_supplicant-2.12
patch -p1 < "$here/keep-client-mode.patch"
cp COPYING "$dest/COPYING"
cp README "$dest/UPSTREAM-README"
cd wpa_supplicant
cat > .config <<'CONFIG'
CONFIG_DRIVER_NL80211=y
CONFIG_LIBNL32=y
CONFIG_CTRL_IFACE=y
CONFIG_BACKEND=file
CONFIG_TLS=openssl
CONFIG_IEEE80211W=y
CONFIG_SAE=y
CONFIG_NO_WEP=y
CONFIG_NO_TKIP=y
CONFIG
make -j4 wpa_supplicant wpa_passphrase
install -m 0755 wpa_supplicant "$dest/fdbt-wpa"
install -m 0755 wpa_passphrase "$dest/wpa_passphrase"
"$dest/fdbt-wpa" -v
