#!/bin/bash
set -euo pipefail
set -- native
source work/dualsta/lab.sh
stage=$(mktemp -d "$root/guest.XXXXXXXX")
mkdir -p "$stage"/{dev,bin,lib,lib64,proc,sys,run,tmp,etc,root}
cp "$root"/ko/*.ko "$stage/lib/"
cp "$root/usr/bin/busybox" "$stage/bin/"
for exe in "$root/usr/sbin/iw" "$root/usr/sbin/hostapd" "$base/dual_wifi/build/fdbt-wpa" "$base/dual_wifi/build/wpa_passphrase" /usr/bin/ip /usr/bin/unshare /usr/bin/nsenter /usr/bin/curl; do
  cp -L "$exe" "$stage/bin/"
  for dep in $(ldd "$exe" | awk '/=> \// {print $3}'); do cp -L "$dep" "$stage/lib/"; done
done
cp -L /lib64/ld-linux-x86-64.so.2 "$stage/lib64/"
mkdir "$stage/build" "$stage/sbin"
mv "$stage/bin/ip" "$stage/sbin/ip"
mv "$stage/bin/"{fdbt-wpa,wpa_passphrase} "$stage/build/"
cp "$base/dual_wifi/"{connect,lease}.sh "$base/dual_wifi/native/"{trial,primary-lease}.sh "$stage/"
sed '/^wait_link()/,$d' "$here/init" | sed '
s/if \[ "$n" = 2 \]; then$/if true; then/
s/192\.0\.2\./192.0.$n./g
s/^interface wlan2$/interface wlan$n/
s@/tmp/leases@/tmp/leases$n@g
s@/tmp/udhcpd.pid@/tmp/udhcpd$n.pid@
s@/tmp/udhcpd.conf@/tmp/udhcpd$n.conf@g
/^  nsenter .*hostapd -B/i\  if [ "$n" = 1 ] \&\& grep -q mixed /proc/cmdline; then sed -i "s/WPA-PSK/SAE/" /tmp/ap$n.conf; printf "ieee80211w=2\\nsae_pwe=2\\n" >> /tmp/ap$n.conf; fi
' > "$stage/init"
cat >>"$stage/init" <<'EOF'
mode=2
if grep -q mixed /proc/cmdline; then mode=3; fi
printf 'FDBT-lab-1\n%s\nsimulated-network-1\nFDBT-lab-2\nsimulated-network-2\n' "$mode" > /tmp/choices
sh /trial.sh wlan0 </tmp/choices
[ ! -e /sys/class/net/fdbtaux0 ]
if ip rule show | grep -q 30512; then exit 1; fi
echo "CLIENT-PASS WPA$mode + WPA2"
EOF
cat > "$stage/lab-check" <<'EOF'
#!/bin/sh
set -eu
iw dev
iw dev wlan0 link
iw dev fdbtaux0 link
curl -fsS --interface "$1" --max-time 15 -o /tmp/a http://192.0.1.1:8080/part1 &
a=$!
curl -fsS --interface "$2" --max-time 15 -o /tmp/b http://192.0.2.1:8080/part2 &
b=$!
wait "$a"
wait "$b"
cat /tmp/web1/part1 /tmp/web2/part2 | sha256sum > /tmp/expected
cat /tmp/a /tmp/b | sha256sum > /tmp/actual
cat /tmp/actual /tmp/expected
cmp /tmp/expected /tmp/actual
EOF
chmod +x "$stage/init" "$stage/"*.sh "$stage/lab-check" "$stage/build/"*
cd "$stage"
find . -print0 | cpio --quiet -o --null --format=newc --owner=0:0 > "$stage.cpio"
cd "$base"
for scenario in mixed single; do
  log="$here/native-$scenario.log"
  timeout 130 qemu-system-x86_64 -machine pc,accel=tcg -cpu max -smp 2 -m 768M -no-reboot -nographic -monitor none -nodefaults -serial stdio -nic none -L "$root/usr/share/qemu" -bios "$root/usr/share/seabios/bios-256k.bin" -kernel "$root"/boot/vmlinuz-* -initrd "$stage.cpio" -append "console=ttyS0 rdinit=/init panic=1 quiet loglevel=3 $scenario" > "$log" 2>&1 || { tail -35 "$log"; exit 1; }
  grep -E 'associated|PASS|guest exit|SSID:|received' "$log"
  grep -q 'CLIENT-PASS' "$log" || { tail -26 "$log"; exit 1; }
done
