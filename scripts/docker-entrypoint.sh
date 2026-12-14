#!/bin/sh
set -e
# Fly mounts the volume owned by root; hand ownership to the node user.
if [ -d /data ]; then
  chown -R node:node /data
fi
exec su node -s /bin/sh -c 'exec npm run start'
