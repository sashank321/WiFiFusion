#!/bin/sh
# The physical boot image never mounts a Windows volume.
set -eu
umask 077
export LC_ALL=C
first=$1
second=fdbtaux0
p1=''
p2=''
tty=''
cleanup() {
  trap - EXIT INT TERM HUP
  set +e
  [ -z "$tty" ] || stty "$tty"
  for pid in "$p2" "$p1"; do
    [ -n "$pid" ] || continue
    kill "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
  done
  rm -f /run/main.conf /run/second-in /run/main.log /run/aux.log
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
fail() { echo "$*" >&2; exit 1; }
read_pass() {
  printf '%s' "$1"
  if [ -t 0 ]; then tty=$(stty -g); stty -echo; fi
  IFS= read -r secret
  if [ -n "$tty" ]; then stty "$tty"; tty=''; fi
  echo
  [ "${#secret}" -ge 8 ] && [ "${#secret}" -le 63 ] || fail "Use a regular password, 8 to 63 characters."
  case "$secret" in *[![:print:]]*) fail 'Use a printable ASCII password for this trial.';; esac
}
printf 'First Wi-Fi name: '
IFS= read -r network
[ -n "$network" ] && [ "${#network}" -le 32 ] || fail 'Check the first network name.'
printf 'Security of first network (2 = WPA2, 3 = WPA3 Personal): '
read -r security
case "$security" in 2|3) ;; *) fail 'Expected 2 or 3.';; esac
read_pass 'First password (hidden): '
hex=$(printf '%s' "$network" | od -An -tx1 -v | tr -d ' \n')
{
  if [ "$security" = 3 ]; then echo sae_pwe=2; fi
  echo 'network={'
  echo "  ssid=$hex"
  echo '  proto=RSN'
  echo '  pairwise=CCMP'
  if [ "$security" = 3 ]; then
    echo '  key_mgmt=SAE'
    echo '  ieee80211w=2'
    printf '  sae_password="%s"\n' "$secret"
  else
    echo '  key_mgmt=WPA-PSK'
    printf '%s\n' "$secret" | /build/wpa_passphrase "$network" 2>/dev/null | sed -n '/^[[:space:]]*psk=/p'
  fi
  echo '}'
} >/run/main.conf
unset secret
/build/fdbt-wpa -i "$first" -c /run/main.conf >/run/main.log 2>&1 &
p1=$!
echo 'Connecting first network ...'
for i in $(seq 1 35); do
  grep -q CTRL-EVENT-CONNECTED /run/main.log && break
  kill -0 "$p1" 2>/dev/null || break
  sleep 1
done
grep -q CTRL-EVENT-CONNECTED /run/main.log || fail 'First connection failed. Check name, security and password.'
rm -f /run/main.conf
export FDBT_LEASE=/run/first-lease
busybox udhcpc -f -q -n -t 4 -T 3 -i "$first" -s /primary-lease.sh
read -r a router lifetime < "$FDBT_LEASE"
/sbin/ip addr add "$a/32" dev "$first"
/sbin/ip route add default via "$router" dev "$first" onlink src "$a"
printf 'Second Wi-Fi name (WPA2 Personal): '
IFS= read -r other
[ -n "$other" ] && [ "$network" != "$other" ] && [ "${#other}" -le 32 ] || fail 'Use a different second network.'
mainfreq=$(iw dev "$first" link | awk '/freq:/{print int($2)}')
echo 'Looking for the second network ...'
freq=$(iw dev "$first" scan ssid "$other" 2>/dev/null | TARGET="$other" awk -v main="$mainfreq" '/^[ \t]*freq:/{f=int($2)} /^[ \t]*SSID: /{sub(/^[ \t]*SSID: /,""); if ($0==ENVIRON["TARGET"] && (!best || f==main)) best=f} END {print best}')
if [ -z "$freq" ]; then freq=$mainfreq; fi
echo "Trying $freq MHz."
read_pass 'Second password (hidden): '
mkfifo /run/second-in
sh /connect.sh "$first" "$other" "$freq" </run/second-in >/run/aux.log 2>&1 &
p2=$!
printf '%s\n' "$secret" > /run/second-in
unset secret
for i in $(seq 1 55); do
  grep -q 'Two associations active' /run/aux.log && break
  kill -0 "$p2" 2>/dev/null || break
  sleep 1
done
if ! grep -q 'Two associations active' /run/aux.log; then
  tail -3 /run/aux.log
  fail 'No dual association confirmed.'
fi
b=$(/sbin/ip -4 -o addr show dev "$second" | awk '{split($4,x,"/"); print x[1];exit}')
[ -n "$b" ] && [ "$b" != "$a" ] || fail 'Missing second IPv4 address.'
echo "Both associated. $first = $a and $second = $b."
if [ -x /lab-check ]; then
  /lab-check "$a" "$b"
else
  url=https://dl.google.com/android/repository/android-ndk-r27c-windows.zip
  fetch() {
    curl -4 --interface "$1" --max-time 50 -fsS --range "$2" --max-filesize 1048576 \
      -o "$3" -D "$3.hdr" -w 'Address %{local_ip} received %{size_download} bytes, HTTP %{http_code}\n' "$url" &&
      grep -qi "^content-range: bytes $2/" "$3.hdr" && [ "$(wc -c < "$3")" -eq 1048576 ]
  }
  echo 'Checking two 1 MiB HTTPS ranges in parallel ...'
  fetch "$a" 0-1048575 /tmp/a &
  left=$!
  fetch "$b" 1048576-2097151 /tmp/b &
  right=$!
  success=1
  wait "$left" || success=0
  wait "$right" || success=0
  [ "$success" = 1 ] || fail 'Internet test failed on one or both links.'
fi
for dev in "$first" "$second"; do
  iw dev "$dev" link | grep -q '^Connected to ' || fail 'Association dropped during the test.'
  echo "$dev received $(cat /sys/class/net/$dev/statistics/rx_bytes) bytes including protocol traffic."
done
echo 'PASS: two simultaneous Wi-Fi associations and both transfers completed.'
