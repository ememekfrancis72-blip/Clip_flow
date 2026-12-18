/**
 * Checks the shared frame helpers: clamping, trim math and undo-friendly patches.
 * Run: npm run test:studio
 */
import assert from "node:assert/strict";
import { clampFrame, trimmedDuration } from "../../lib/studio-frame.ts";
import { applyPatch, frameFromClip } from "../../lib/studio-state.ts";

const base = {
  start: 0,
  duration: 12,
  trimStart: 0,
  trimEnd: 0,
  aspectRatio: "9:16",
  resolution: 1080,
  captionsEnabled: true,
  captionPreset: "bold",
  captionText: "",
  captionPosition: "bottom",
  captionSize: 1,
  captionColor: "#FFFFFF",
  highlightColor: "#22D3EE",
  background: "none",
  cropX: 0,
  cropY: 0,
  reframeMode: "manual",
  reframeSubject: "auto",
  reframeSensitivity: "balanced",
  reframeCamera: "smooth",
  reframeZoom: 1,
  volume: 1,
  normalizeAudio: true,
  audioTracks: [],
  watermark: false,
  watermarkPosition: "bottom-right",
};

// Clamping: the frame never carries out-of-range values.
const weird = clampFrame({
  ...base,
  trimStart: -5,
  trimEnd: 999,
  captionSize: 9,
  cropX: 4,
  volume: -3,
  reframeZoom: 0,
  watermarkPosition: "middle",
  aspectRatio: "3:2",
});
assert.equal(weird.trimStart, 0, "negative trim start is clamped to 0");
assert.equal(weird.trimEnd, 999, "the frame clamp does not know the clip length; trim math does");
assert.equal(trimmedDuration(clampFrame({ ...weird }), 12), 1, "trim math gives back whatever is left, never negative");
assert.equal(weird.captionSize, 1.4, "caption size is capped at 1.4");
assert.equal(weird.cropX, 1, "crop offset is clamped to 1");
assert.equal(weird.volume, 0, "negative volume is clamped to 0");
assert.equal(weird.reframeZoom, 0.5, "zoom is floored at 0.5");
assert.equal(weird.watermarkPosition, "bottom-right", "unknown watermark position falls back");
assert.equal(weird.aspectRatio, "9:16", "unknown aspect ratio falls back");

// Trim math: the output length counts both ends.
const trimmed = clampFrame({ ...base, trimStart: 2, trimEnd: 1 });
assert.equal(trimmedDuration(trimmed, 12), 9, "trim reduces the output length");
assert.equal(trimmedDuration(clampFrame({ ...base, trimStart: 11, trimEnd: 11 }), 12), 1, "a clip trimmed past its end keeps the one second minimum");

// Patches keep the other fields and stay clamped.
const next = applyPatch(base, { captionSize: 1.2, volume: 0.5 });
assert.equal(next.captionSize, 1.2);
assert.equal(next.volume, 0.5);
assert.equal(next.captionColor, base.captionColor, "a patch does not touch unrelated fields");
const clampedNext = applyPatch(base, { captionSize: 5 });
assert.equal(clampedNext.captionSize, 1.4, "a patch is clamped too");

// frameFromClip reads the stored settings and applies the export height limit.
const fromClip = frameFromClip({
  clipDuration: 8,
  clipSettings: { trimStart: 1, trimEnd: 2, aspectRatio: "16:9", captionPreset: "neon", resolution: 1080 },
  maxExportHeight: 720,
});
assert.equal(fromClip.trimStart, 1);
assert.equal(fromClip.trimEnd, 2);
assert.equal(fromClip.aspectRatio, "16:9");
assert.equal(fromClip.captionPreset, "neon");
assert.equal(fromClip.resolution, 720, "the export height limit caps the resolution");

// Missing settings fall back to safe defaults instead of undefined values.
const empty = frameFromClip({ clipDuration: 5, clipSettings: null, maxExportHeight: 1080 });
assert.equal(empty.trimStart, 0);
assert.equal(empty.trimEnd, 0);
assert.equal(empty.captionsEnabled, true);
assert.equal(empty.aspectRatio, "9:16");
assert.equal(empty.resolution, 1080);

console.log("studio frame helpers: ok");