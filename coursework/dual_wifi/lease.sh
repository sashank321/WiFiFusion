#!/bin/sh
# Never apply DHCP settings to the primary network, DNS or the main routing table.
set -eu
[ "$1" = bound ] || exit 0
gateway=${router%% *}
case "$ip$gateway" in ''|*[!0-9.]*) exit 1;; esac
case "$lease" in ''|*[!0-9]*) exit 1;; esac
[ "$lease" -ge 10 ] && [ "$lease" -le 4294967295 ] || exit 1
[ -n "$ip" ] && [ -n "$gateway" ] || exit 1
printf '%s %s %s\n' "$ip" "$gateway" "$lease" > "$FDBT_LEASE"
