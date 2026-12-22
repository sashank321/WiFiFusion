#!/bin/sh
set -eu
[ "$1" = bound ] || exit 0
/lease.sh "$1"
: >/etc/resolv.conf
for server in ${dns:-}; do
  case "$server" in ''|*[!0-9.]*) continue;; esac
  printf 'nameserver %s\n' "$server" >> /etc/resolv.conf
done
