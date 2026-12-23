#!/bin/sh
# R1.3 container entrypoint. Railway mounts volumes as root, so when started as root this makes DATA_DIR owned by the
# unprivileged `node` user (and private), then runs the app as `node` with no way to regain privileges. It never deletes
# or moves files. Started as a non-root user, it runs the app unchanged.
set -eu
# New files (database, WAL, sessions, uploads) are private to the app user.
umask 077
DATA_DIR="${DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  # Only files not yet owned by node (a fresh or restored volume); quick on later starts.
  find "$DATA_DIR" ! -user node -exec chown node:node {} +
  chmod 700 "$DATA_DIR"
  exec setpriv --reuid=node --regid=node --init-groups --no-new-privs "$@"
fi
exec "$@"
