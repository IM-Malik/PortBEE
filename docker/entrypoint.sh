#!/bin/sh
# Starts PortBee in the container: makes sure the data folder belongs to the portbee user, keeps a
# copy of it the first time a new version starts, then runs PortBee as portbee (never as root).
set -eu
cd /opt/portbee
DATA=/opt/portbee/data

if [ "$(id -u)" = 0 ]; then
  mkdir -p "$DATA"
  # A host folder (./data) is usually made by root: hand it to portbee once.
  if [ "$(stat -c %u "$DATA")" != "10001" ]; then
    echo "[portbee] Giving the data folder to the portbee user (uid 10001)."
    chown -R 10001:10001 "$DATA"
  fi
  chmod 700 "$DATA"

  # A new version on existing data: copy the data first (without the config backups, which an
  # update never changes), so going back to the version before can put it back. The last 3 are kept.
  last="$(cat "$DATA/.portbee-version" 2>/dev/null || true)"
  if [ -n "$last" ] && [ "$last" != "${PORTBEE_VERSION:-}" ]; then
    mkdir -p "$DATA/docker-backups"
    copy="$DATA/docker-backups/data-before-${PORTBEE_VERSION}-from-${last}-$(date -u +%Y%m%d-%H%M%S).tar.gz"
    echo "[portbee] Version ${last} -> ${PORTBEE_VERSION}: copying the data first, to ${copy#/opt/portbee/}."
    tar czf "$copy" -C "$DATA" --exclude=./docker-backups --exclude=./backups/config .
    chmod 600 "$copy"
    ls -1t "$DATA"/docker-backups/data-before-*.tar.gz 2>/dev/null | tail -n +4 | xargs -r rm -f
    chown -R 10001:10001 "$DATA/docker-backups"
  fi
  if [ -n "${PORTBEE_VERSION:-}" ]; then
    echo "$PORTBEE_VERSION" > "$DATA/.portbee-version"
    chown 10001:10001 "$DATA/.portbee-version"
  fi

  exec setpriv --reuid=10001 --regid=10001 --init-groups --inh-caps=-all -- "$@"
fi

# Started as another user already (docker run --user): run as that user.
exec "$@"
