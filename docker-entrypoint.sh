#!/bin/sh
# Drop privileges before running the app.
#
# The image starts as root for exactly one reason: platforms like Railway mount
# the persistent volume owned by root, and a process running as the unprivileged
# `node` user then gets EACCES writing the SQLite database. Rather than run the
# whole container as root (the old RAILWAY_RUN_UID=0 workaround), we fix the data
# directory's ownership here and immediately hand off to `node` via gosu, so the
# application itself never runs with root privileges.
set -e

# Make the data dir writable by the app user. `|| true` keeps a read-only or
# already-correct mount from aborting boot; the app surfaces a real write error
# later if the volume is genuinely unusable.
mkdir -p /app/data
chown -R node:node /app/data 2>/dev/null || true

# Hand off to the unprivileged user. "$@" is the image CMD (node dist/index.js).
exec gosu node "$@"
