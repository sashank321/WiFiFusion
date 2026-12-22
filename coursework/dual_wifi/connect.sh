#!/bin/sh
# Native Linux experiment. Keep the system's existing primary connection.
set -eu
export LC_ALL=C
umask 077
die() { echo "$*" >&2; exit 1; }
[ "$#" = 2 ] || [ "$#" = 3 ] || die "Usage: sudo sh connect.sh PRIMARY_INTERFACE SECOND_SSID [SECOND_FREQUENCY_MHZ]"
[ "$(id -u)" = 0 ] || die "Requires root on native Linux."
primary=$1
ssid=$2
aux=fdbtaux0
table=30512
here=$(CDPATH='' cd "$(dirname "$0")" && pwd)
bin=$here/build
[ -x "$bin/fdbt-wpa" ] && [ -x "$bin/wpa_passphrase" ] || die "Run build.sh first."
for tool in iw ip busybox; do command -v "$tool" >/dev/null || die "Missing $tool"; done
ipbin=''
for path in /usr/sbin/ip /usr/bin/ip /sbin/ip /bin/ip; do
  if [ -x "$path" ]; then ipbin=$path; break; fi
done
ip() { "$ipbin" "$@"; }
ip -V | grep -q 'iproute2' || die "Full iproute2 required."
busybox --list | grep -qx udhcpc || die "Install a BusyBox build with udhcpc."
case "$primary" in ''|-*|*[!a-zA-Z0-9_.-]*) die "Invalid interface name.";; esac
[ -d "/sys/class/net/$primary/phy80211" ] || die "No Linux Wi-Fi radio on that interface. WSL cannot use the Windows radio."
[ ! -e "/sys/class/net/$aux" ] || die "$aux already exists."
[ -n "$ssid" ] && [ "${#ssid}" -le 32 ] || die "Expected a 1 to 32 byte SSID."
[ -z "$(ip -4 route show table "$table" 2>/dev/null)" ] || die "Test route table already in use."
if ip -4 rule show | grep -Eq '^(30512|30513):|lookup 30512( |$)'; then die "Test routing rules in use."; fi
bssid() { iw dev "$1" link | awk '/^Connected to /{print $3}'; }
first=$(bssid "$primary")
[ -n "$first" ] || die "Connect the primary adapter to Wi-Fi first."
firstfreq=$(iw dev "$primary" link | awk '/freq:/{print int($2)}')
[ -n "$firstfreq" ] || die "Primary frequency unavailable."
freq=${3:-$firstfreq}
case "$freq" in 24[0-9][0-9]|5[0-8][0-9][0-9]) ;; *) die "Expected a 2.4 or 5 GHz frequency in MHz."; esac
[ -x "$here/lease.sh" ] || die "Make lease.sh executable before running."
oldssid=$(iw dev "$primary" link | sed -n 's/^[[:space:]]*SSID: //p')
[ "$oldssid" != "$ssid" ] || die "Choose a different Wi-Fi network."
dir=$(mktemp -d /run/fdbt.XXXXXXXX)
created=0
src_rule=0
dev_rule=0
child=''
tty=''
cleanup() {
  trap - EXIT INT HUP TERM
  set +e
  if [ -n "$tty" ]; then stty "$tty"; fi
  if [ -n "$child" ]; then kill "$child" 2>/dev/null; wait "$child" 2>/dev/null; fi
  if [ "$dev_rule" = 1 ]; then ip -4 rule del pref 30513 oif "$aux" table "$table"; fi
  if [ "$src_rule" = 1 ]; then ip -4 rule del pref 30512 from "$addr/32" table "$table"; fi
  if [ "$created" = 1 ]; then iw dev "$aux" del; fi
  rm -f "$dir/client.conf" "$dir/lease" "$dir/client.log"
  rmdir "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT HUP TERM
if [ -t 0 ]; then
  printf 'Second network WPA2 password: ' >&2
  tty=$(stty -g)
  stty -echo
fi
key=$("$bin/wpa_passphrase" "$ssid" | sed -n 's/^[[:space:]]*psk=\([0-9a-f]\{64\}\)$/\1/p')
if [ -n "$tty" ]; then stty "$tty"; tty=''; echo >&2; fi
[ "${#key}" = 64 ] || die "Expected a WPA2 Personal passphrase (8 to 63 characters)."
hex=$(printf '%s' "$ssid" | od -An -tx1 -v | tr -d ' \n')
cat >"$dir/client.conf" <<EOF
network={
  ssid=$hex
  key_mgmt=WPA-PSK
  proto=RSN
  pairwise=CCMP
  psk=$key
  scan_freq=$freq
  freq_list=$freq
}
EOF
unset key
iw dev "$primary" interface add "$aux" type __p2pcl || die "The driver refused the second client."
created=1
if command -v nmcli >/dev/null && nmcli -t -f RUNNING general | grep -q running; then
  nmcli device set "$aux" managed no || die "NetworkManager did not release the auxiliary client."
fi
if [ "$(cat /sys/class/net/$aux/address)" = "$(cat /sys/class/net/$primary/address)" ]; then
  mac=$(od -An -N5 -tx1 /dev/urandom | awk '{print "02:" $1 ":" $2 ":" $3 ":" $4 ":" $5}')
  ip link set "$aux" address "$mac"
fi
"$bin/fdbt-wpa" -i "$aux" -c "$dir/client.conf" >"$dir/client.log" 2>&1 &
child=$!
for i in $(seq 1 30); do
  kill -0 "$child" 2>/dev/null || die "Driver could not start the auxiliary client."
  [ "$(bssid "$primary")" = "$first" ] || die "The primary connection changed."
  if grep -q 'CTRL-EVENT-CONNECTED' "$dir/client.log"; then break; fi
  sleep 1
done
second=$(bssid "$aux")
[ -n "$second" ] && [ "$second" != "$first" ] && grep -q 'CTRL-EVENT-CONNECTED' "$dir/client.log" ||
  die "Second association failed. Check the channel, passphrase and driver support."
export FDBT_LEASE="$dir/lease"
busybox udhcpc -f -q -n -t 4 -T 3 -i "$aux" -s "$here/lease.sh"
read -r addr gw lifetime < "$dir/lease"
if ip -4 -o addr show | awk '{split($4,a,"/");print a[1]}' | grep -Fxq "$addr"; then
  die "The second network assigned an IP already used by the laptop."
fi
ip addr add "$addr/32" dev "$aux" noprefixroute
ip -4 route add table "$table" default via "$gw" dev "$aux" onlink src "$addr"
ip -4 rule add pref 30512 from "$addr/32" table "$table"
src_rule=1
ip -4 rule add pref 30513 oif "$aux" table "$table"
dev_rule=1
ip -4 route get "$gw" from "$addr" | grep -Fq "dev $aux " || die "Auxiliary routing failed."
[ "$(bssid "$primary")" = "$first" ] && [ "$(bssid "$aux")" = "$second" ] || die "Association lost."
echo "Two associations active on $firstfreq and $freq MHz. $aux has $addr. Ctrl+C removes the temporary link."
# Limit the trial to ten minutes or half the DHCP lease. No automatic renewals.
remaining=$((lifetime / 2))
if [ "$remaining" -gt 600 ]; then remaining=600; fi
while [ "$remaining" -gt 0 ]; do
  sleep 1
  kill -0 "$child" 2>/dev/null && [ "$(bssid "$primary")" = "$first" ] && [ "$(bssid "$aux")" = "$second" ] || die "Association lost."
  remaining=$((remaining - 1))
done
