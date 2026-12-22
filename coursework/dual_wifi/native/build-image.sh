#!/bin/bash
# Build only a standalone disk image in the project folder. Never attach a host partition.
set -euo pipefail
set -- native
source work/dualsta/lab.sh
out="$base/output/dual-wifi-native"
mkdir -p "$out"
for pkg in "$here"/native-pkgs/*.deb; do dpkg-deb -x "$pkg" "$root"; done
stage=$(mktemp -d "$root/native.XXXXXXXX")
mkdir -p "$stage"/{bin,sbin,lib,lib64,build,run,tmp,dev,sys,proc,etc/ssl/certs,lib/firmware}
cp -L "$root/usr/bin/busybox" "$stage/bin/"
for exe in "$root/usr/sbin/iw" "$base/dual_wifi/build/fdbt-wpa" "$base/dual_wifi/build/wpa_passphrase" /usr/bin/ip /usr/bin/curl; do
  cp -L "$exe" "$stage/bin/"
  for dep in $(ldd "$exe" | awk '/=> \// {print $3}'); do cp -L "$dep" "$stage/lib/"; done
done
mv "$stage/bin/ip" "$stage/sbin/ip"
mv "$stage/bin/"{fdbt-wpa,wpa_passphrase} "$stage/build/"
cp /etc/ssl/certs/ca-certificates.crt "$stage/etc/ssl/certs/"
cp -L /lib64/ld-linux-x86-64.so.2 "$stage/lib64/"
cp dual_wifi/{connect,lease}.sh "$stage/"
cp dual_wifi/native/init "$stage/init"
cp dual_wifi/native/{trial,primary-lease}.sh "$stage/"
chmod 755 "$stage/primary-lease.sh"
chmod 755 "$stage/init" "$stage/lease.sh" "$stage/build/"*
for mod in cryptd aesni-intel ghash-clmulni-intel ccm cmac libarc4 cfg80211 mac80211; do
  cp "$root/ko/$mod.ko" "$stage/lib/"
done
for mod in iwl mvm; do zstd -dq "$here/native-pkgs/test-$mod.ko.zst" -o "$stage/lib/$mod.ko"; done
modinfo "$stage/lib/iwl.ko" | grep -i 'd00007740'
for f in "$root"/usr/lib/firmware/intel/iwlwifi/iwlwifi-{so,ma,sc,bz,ty}-*-{gf,gf4}-*.{pnvm,ucode}.zst; do
  [[ -f "$f" ]] || continue
  name=$(basename "$f" .zst)
  case "$name" in *.pnvm|*-89.ucode|*-100.ucode|*-98.ucode|*-86.ucode|*-83.ucode) zstd -qd "$f" -o "$stage/lib/firmware/$name";; esac
done
cp "$root"/lib/firmware/regulatory.db* "$stage/lib/firmware/"
ls "$stage/lib/firmware/"
efi="$root/efi"
mkdir -p "$efi"
cp "$root/usr/lib/shim/shimx64.efi.dualsigned" "$efi/BOOTX64.EFI"
cp "$root/usr/lib/grub/x86_64-efi-signed/grubx64.efi.signed" "$efi/grubx64.efi"
cp "$root"/boot/vmlinuz-* "$efi/vmlinuz"
for app in "$efi"/{BOOTX64.EFI,grubx64.efi,vmlinuz}; do
  sbverify --list "$app" | grep -E 'signature [0-9]|subject:'
done
(cd "$stage"; find . -print0 | cpio --quiet -o --null --format=newc --owner=0:0 | gzip -1 > "$efi/initrd.gz")
cat > "$efi/grub.cfg" <<'GRUB'
set timeout=3
set default=0
menuentry 'WiFiAnalyzer - RAM-only wireless trial' {
    linux /EFI/BOOT/vmlinuz console=ttyS0,115200 console=tty0 quiet loglevel=3 panic=15
    initrd /EFI/BOOT/initrd.gz
}
GRUB
du -sh "$efi"
image="$root/trial.img"
truncate -s 128M "$image"
mkfs.fat -F 32 -n FDBT_TRIAL "$image" >/dev/null
mmd -i "$image" ::/EFI ::/EFI/BOOT ::/EFI/ubuntu
mcopy -i "$image" "$efi"/* ::/EFI/BOOT/
mcopy -i "$image" "$efi/grub.cfg" ::/EFI/ubuntu/grub.cfg
gzip -1 < "$image" > "$out/trial.img.gz"
sha256sum "$out/trial.img.gz"
source dual_wifi/native/test-image.sh
