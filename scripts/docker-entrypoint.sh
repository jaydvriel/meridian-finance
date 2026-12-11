#!/bin/sh
set -eu

DATA_DIR="${MERIDIAN_DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown node:node "$DATA_DIR"
  for entry in "$DATA_DIR"/* "$DATA_DIR"/.[!.]* "$DATA_DIR"/..?*; do
    [ -e "$entry" ] || continue
    base="$(basename "$entry")"
    [ "$base" = "lost+found" ] && continue
    chown -R node:node "$entry" 2>/dev/null || true
  done
  if command -v setpriv >/dev/null 2>&1; then
    exec setpriv --reuid=node --regid=node --init-groups "$@"
  elif command -v su >/dev/null 2>&1; then
    exec su -s /bin/sh node -c 'exec "$@"' -- sh "$@"
  fi
fi

exec "$@"
