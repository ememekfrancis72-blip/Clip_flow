# ClipFlow production image.
# Long-running Node process with FFmpeg and a writable disk; runs the repo Dockerfile.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
# postinstall (static ffmpeg copy) is skipped here; the runner installs ffmpeg via apt.
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3002 \
    HOSTNAME=0.0.0.0 \
    FACE_MODEL_PATH=/app/models/face_detection_yunet.onnx \
    PERSON_MODEL_PATH=/app/models/person_detection_mediapipe_2023mar.onnx
# System ffmpeg/ffprobe + Python runtime for Smart Reframe face/person tracking.
# No OpenCV is needed: inference runs on onnxruntime, numpy and Pillow.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates python3 python3-pip \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/requirements-face.txt ./requirements-face.txt
COPY --from=build /app/next.config.ts ./next.config.ts
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/models ./models
COPY --from=build /app/scripts/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# Install Python dependencies for face detection/tracking into the system interpreter.
RUN python3 -m pip install --no-cache-dir --break-system-packages -r requirements-face.txt
RUN chmod +x /usr/local/bin/docker-entrypoint.sh \
 && chmod -R a+rX /app/public /app/scripts /app/.next /app/models
EXPOSE 3002
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
