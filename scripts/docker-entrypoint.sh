#!/bin/sh
set -e
# Fly volumes are mounted owned by root; give the node user ownership.
if [ -d /data ]; then
  chown -R node:node /data
fi
mkdir -p /app/data /app/storage
chown -R node:node /app/data /app/storage
exec su node -s /bin/sh -c 'exec npm run start'
