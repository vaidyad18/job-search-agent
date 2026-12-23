#!/bin/sh
# Container entrypoint (R1.3, R1.4). A freshly mounted or restored volume (the EBS volume at /data) is owned by root, so
# when started as root this makes DATA_DIR owned by the unprivileged `node` user and private (directories 700, files
# 600), then runs the app as `node` with no way to regain privileges. It never deletes or moves files. Started as a
# non-root user, it runs the app unchanged.
set -eu
# New files (database, WAL, sessions, uploads) are private to the app user.
umask 077
DATA_DIR="${DATA_DIR:-/data}"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  # Only files not yet owned by node (a fresh or restored volume); quick on later starts.
  find "$DATA_DIR" ! -user node -exec chown node:node {} +
  # Restored files can arrive group/world-readable (e.g. from a tar archive); make them owner-only.
  find "$DATA_DIR" -type d -perm /077 -exec chmod 700 {} +
  find "$DATA_DIR" -type f -perm /077 -exec chmod 600 {} +
  exec setpriv --reuid=node --regid=node --init-groups --no-new-privs "$@"
fi
exec "$@"
