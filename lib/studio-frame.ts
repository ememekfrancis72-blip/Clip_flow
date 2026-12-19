export type AspectRatio = "9:16" | "16:9" | "1:1" | "4:5";

export type ClipPresetId =
  | "clean"
  | "bold"
  | "minimal"
  | "podcast"
  | "highlight"
  | "social"
  | "neon"
  | "retro"
  | "cinematic"
  | "comic";

export type ClipFrame = {
  /** Timeline position of the first frame in seconds. */
  start: number;
  /** Duration in seconds. */
  duration: number;
  /** The video is the rendered clip file. It plays between start and start+duration. */
  trimStart: number;
  trimEnd: number;
  aspectRatio: AspectRatio;
  resolution: 720 | 1080;
  /** Set to false to hide captions in the preview and the export. */
  captionsEnabled: boolean;
  captionPreset: ClipPresetId;
  captionText: string;
  captionPosition: "top" | "middle" | "bottom";
  captionSize: number;
  captionColor: string;
  highlightColor: string;
  background: "none" | "blur";
  cropX: number;
  cropY: number;
  reframeMode: "auto" | "speaker" | "multi" | "center" | "manual";
  reframeSubject: "auto" | "person1" | "person2" | "person3";
  reframeSensitivity: "low" | "balanced" | "high";
  reframeCamera: "smooth" | "dynamic" | "fast" | "cinematic" | "normal" | "responsive";
  reframeZoom: number;
  reframeLock: boolean;
  /** Manual crop overrides. time is seconds from the clip start; x/y are 0..1 crop centre. */
  reframeKeyframes: Array<{ time: number; x: number; y: number }>;
  volume: number;
  normalizeAudio: boolean;
  /** Voiceover and music tracks. One element per audio track. */
  audioTracks: Array<{
    key: string;
    label?: string;
    startSec?: number;
    duration?: number;
    trimStart?: number;
    volume?: number;
    fadeIn?: number;
    fadeOut?: number;
    muted?: boolean;
  }>;
  watermark: boolean;
  watermarkPosition: "top-left" | "top-right" | "bottom-left" | "bottom-right";
};

/** Every number in a frame is clamped before it reaches storage or FFmpeg. */
export function clampFrame(frame: ClipFrame): ClipFrame {
  const volume = (v: number | undefined, fallback = 1) =>
    Number.isFinite(v) ? Math.min(2, Math.max(0, Number(v))) : fallback;
  const size = (v: number | undefined, fallback = 1) =>
    Number.isFinite(v) ? Math.min(1.4, Math.max(0.7, Number(v))) : fallback;
  const zoom = (v: number | undefined, fallback = 1) =>
    Number.isFinite(v) ? Math.min(2, Math.max(0.5, Number(v))) : fallback;
  const offset = (v: number | undefined, fallback = 0) =>
    Number.isFinite(v) ? Math.min(1, Math.max(-1, Number(v))) : fallback;
  const start = Number.isFinite(frame.trimStart) ? Math.max(0, frame.trimStart) : 0;
  const end = Number.isFinite(frame.trimEnd) ? Math.max(0, frame.trimEnd) : 0;
  return {
    ...frame,
    trimStart: start,
    trimEnd: end,
    aspectRatio: (["9:16", "16:9", "1:1", "4:5"] as AspectRatio[]).includes(frame.aspectRatio)
      ? frame.aspectRatio
      : "9:16",
    resolution: frame.resolution === 720 ? 720 : 1080,
    captionsEnabled: Boolean(frame.captionsEnabled),
    captionPreset: (["clean", "bold", "minimal", "podcast", "highlight", "social", "neon", "retro", "cinematic", "comic"] as ClipPresetId[]).includes(
      frame.captionPreset,
    )
      ? frame.captionPreset
      : "bold",
    captionPosition: (["top", "middle", "bottom"] as const).includes(frame.captionPosition)
      ? frame.captionPosition
      : "bottom",
    captionSize: size(frame.captionSize),
    captionColor: /^#[0-9a-fA-F]{6}$/.test(frame.captionColor) ? frame.captionColor : "#FFFFFF",
    highlightColor: /^#[0-9a-fA-F]{6}$/.test(frame.highlightColor)
      ? frame.highlightColor
      : "#22D3EE",
    background: frame.background === "blur" ? "blur" : "none",
    cropX: offset(frame.cropX),
    cropY: offset(frame.cropY),
    reframeMode: (
      ["auto", "speaker", "multi", "center", "manual"] as ClipFrame["reframeMode"][]
    ).includes(frame.reframeMode)
      ? frame.reframeMode
      : "manual",
    reframeSubject: (["auto", "person1", "person2", "person3"] as ClipFrame["reframeSubject"][]).includes(
      frame.reframeSubject,
    )
      ? frame.reframeSubject
      : "auto",
    reframeSensitivity: (["low", "balanced", "high"] as ClipFrame["reframeSensitivity"][]).includes(
      frame.reframeSensitivity,
    )
      ? frame.reframeSensitivity
      : "balanced",
    reframeCamera: (["smooth", "dynamic", "fast", "cinematic", "normal", "responsive"] as ClipFrame["reframeCamera"][]).includes(
      frame.reframeCamera,
    )
      ? frame.reframeCamera
      : "smooth",
    reframeZoom: zoom(frame.reframeZoom),
    reframeLock: Boolean(frame.reframeLock),
    reframeKeyframes: (Array.isArray(frame.reframeKeyframes) ? frame.reframeKeyframes : [])
      .filter((k) => k && Number.isFinite(k.time) && Number.isFinite(k.x) && Number.isFinite(k.y))
      .slice(0, 60)
      .map((k) => ({
        time: Math.max(0, k.time),
        x: Math.min(1, Math.max(0, k.x)),
        y: Math.min(1, Math.max(0, k.y)),
      }))
      .sort((a, b) => a.time - b.time),
    volume: volume(frame.volume),
    normalizeAudio: Boolean(frame.normalizeAudio),
    audioTracks: (frame.audioTracks ?? []).map((track) => ({
      ...track,
      key: String(track.key ?? ""),
      startSec: Number.isFinite(track.startSec) ? Math.max(0, track.startSec ?? 0) : 0,
      trimStart: Number.isFinite(track.trimStart) ? Math.max(0, track.trimStart ?? 0) : 0,
      volume: volume(track.volume, 1),
    })),
    watermark: Boolean(frame.watermark),
    watermarkPosition: ([
      "top-left",
      "top-right",
      "bottom-left",
      "bottom-right",
    ] as ClipFrame["watermarkPosition"][]).includes(frame.watermarkPosition)
      ? frame.watermarkPosition
      : "bottom-right",
  };
}

/** Changes from the toolbar that are cheap to save and cheap to preview. */
export type FramePatch = Partial<ClipFrame>;

/** Duration after trim, clamped so the preview can never run past the clip. */
export function trimmedDuration(frame: ClipFrame, clipDuration: number): number {
  const start = Math.min(frame.trimStart, Math.max(0, clipDuration - 1));
  const end = Math.min(frame.trimEnd, Math.max(0, clipDuration - 1 - start));
  return Math.max(0, clipDuration - start - end);
}

/**
 * Maps a source position (clip start to clip end) to the rendered time.
 * The editor previews the rendered clip, so a source time maps to
 * source - trimStart. The same mapping drives the preview timeline.
 */
export function previewTimeForSource(sourceTime: number, frame: ClipFrame): number {
  return Math.max(0, sourceTime - frame.trimStart);
}

export function sourceTimeForPreview(renderedTime: number, frame: ClipFrame): number {
  return frame.trimStart + renderedTime;
}

/** Picks a caption from the word timings at the rendered time. Returns null when none. */
export function captionAtTime(
  words: Array<{ word: string; start: number; end: number }>,
  time: number,
): string | null {
  for (const w of words) {
    if (time >= w.start - 0.04 && time <= w.end + 0.04) return w.word;
  }
  return null;
}

export const ASPECT_RATIOS: Array<{ id: AspectRatio; label: string; ratio: string }> = [
  { id: "9:16", label: "9:16", ratio: "9 / 16" },
  { id: "16:9", label: "16:9", ratio: "16 / 9" },
  { id: "1:1", label: "1:1", ratio: "1 / 1" },
  { id: "4:5", label: "4:5", ratio: "4 / 5" },
];

export const CAPTION_PRESET_LIST: Array<{ id: ClipPresetId; label: string }> = [
  { id: "clean", label: "Clean" },
  { id: "bold", label: "Bold" },
  { id: "minimal", label: "Minimal" },
  { id: "podcast", label: "Podcast" },
  { id: "highlight", label: "Highlight" },
  { id: "social", label: "Social Media" },
  { id: "neon", label: "Neon" },
  { id: "retro", label: "Retro" },
  { id: "cinematic", label: "Cinematic" },
  { id: "comic", label: "Comic" },
];

/** The shared frame every new clip starts from. */
export function blankFrame(clipDuration: number, aspect: AspectRatio = "9:16"): ClipFrame {
  return {
    start: 0,
    duration: Math.max(0.1, clipDuration),
    trimStart: 0,
    trimEnd: 0,
    aspectRatio: aspect,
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
    reframeLock: false,
    reframeKeyframes: [],
    volume: 1,
    normalizeAudio: true,
    audioTracks: [],
    watermark: false,
    watermarkPosition: "bottom-right",
  };
}