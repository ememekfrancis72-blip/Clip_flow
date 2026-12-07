#!/usr/bin/env bash
# Copies the bundled FFmpeg/ffprobe binaries from node_modules into ./bin so the
# app can find them without a system install (the cloud VM has no root access).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ ! -x node_modules/ffmpeg-static/ffmpeg ]; then
  echo "ffmpeg-static is missing. Run: npm install" >&2
  exit 1
fi

mkdir -p bin
cp node_modules/ffmpeg-static/ffmpeg bin/ffmpeg
cp node_modules/ffprobe-static/bin/linux/x64/ffprobe bin/ffprobe
chmod +x bin/ffmpeg bin/ffprobe
echo "Bundled binaries ready:"
./bin/ffmpeg -version | head -1
./bin/ffprobe -version | head -1
