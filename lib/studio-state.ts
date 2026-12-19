import { clampFrame, type ClipFrame, type FramePatch } from "./studio-frame.ts";
import type { Segment } from "./types";

/** The actions the undo stack needs to record. */
export type EditAction = "update" | "trim" | "delete" | "reorder" | "restore";

export type HistoryEntry = {
  action: EditAction;
  before: ClipFrame;
  after: ClipFrame;
};

/**
 * Applies a patch and returns the new frame. Nothing outside ClipFrame is
 * stored, so the undo stack stays small and the frame is easy to persist.
 */
export function applyPatch(frame: ClipFrame, patch: FramePatch): ClipFrame {
  return clampFrame({ ...frame, ...patch });
}

/** Builds a history entry with clamped copies of the two frames. */
export function historyEntry(before: ClipFrame, after: ClipFrame, action: EditAction = "update"): HistoryEntry {
  return { action, before: clampFrame(before), after: clampFrame(after) };
}

/** Deep copy of the parts of a frame that the editor renders and saves. */
export function cloneFrame(frame: ClipFrame): ClipFrame {
  return clampFrame({
    ...frame,
    audioTracks: (frame.audioTracks ?? []).map((t) => ({ ...t })),
  });
}

/**
 * Turns a clip's stored settings plus the project defaults into a usable frame.
 * The project supplies the defaults so a clip that was edited before still
 * shows the same look as when it was rendered.
 */
export function frameFromClip(opts: {
  clipDuration: number;
  clipSettings?: Record<string, unknown> | null;
  projectDefaults?: Record<string, unknown> | null;
  aspectRatio?: string;
  captionPreset?: string;
  captionPosition?: string;
  resolution?: number | null;
  maxExportHeight?: number;
  trimStart?: number;
  trimEnd?: number;
}): ClipFrame {
  const stored = (opts.clipSettings ?? {}) as Record<string, unknown>;
  const defaults = (opts.projectDefaults ?? {}) as Record<string, unknown>;
  const pick = <T,>(key: string, fallback: T): T => {
    const value = stored[key] ?? defaults[key];
    return (value === undefined || value === null ? fallback : value) as T;
  };
  const duration = Math.max(0.1, opts.clipDuration);
  // trimStart/trimEnd come from JSON as unknown values, so they are converted
  // and clamped here before they reach the frame.
  const safeTrim = (value: unknown) => {
    const n = Number(value ?? 0);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  };
  const trimStart = safeTrim(opts.trimStart ?? stored.trimStart);
  const trimEnd = safeTrim(opts.trimEnd ?? stored.trimEnd);
  const aspect = (opts.aspectRatio ?? stored.aspectRatio ?? defaults.aspectRatio ?? "9:16") as ClipFrame["aspectRatio"];
  const maxHeight = Math.min(1080, Math.max(720, Number(opts.maxExportHeight ?? 1080) || 1080));
  const resolution = Math.min(Number(pick("resolution", opts.resolution ?? maxHeight)) || maxHeight, maxHeight) as 720 | 1080;
  const frame: ClipFrame = {
    start: 0,
    duration,
    trimStart,
    trimEnd,
    aspectRatio: aspect,
    resolution: resolution === 720 ? 720 : 1080,
    captionsEnabled: pick("captionsEnabled", true) as boolean,
    captionPreset: pick("captionPreset", opts.captionPreset ?? "bold") as ClipFrame["captionPreset"],
    captionText: pick("captionText", "") as string,
    captionPosition: pick("captionPosition", opts.captionPosition ?? "bottom") as ClipFrame["captionPosition"],
    captionSize: Number(pick("captionSize", 1)),
    captionColor: pick("captionColor", "#FFFFFF") as string,
    highlightColor: pick("highlightColor", "#22D3EE") as string,
    background: pick("background", "none") as ClipFrame["background"],
    cropX: Number(pick("cropX", 0)),
    cropY: Number(pick("cropY", 0)),
    reframeMode: pick("reframeMode", "manual") as ClipFrame["reframeMode"],
    reframeSubject: pick("reframeSubject", "auto") as ClipFrame["reframeSubject"],
    reframeSensitivity: pick("reframeSensitivity", "balanced") as ClipFrame["reframeSensitivity"],
    reframeCamera: pick("reframeCamera", "smooth") as ClipFrame["reframeCamera"],
    reframeZoom: Number(pick("reframeZoom", 1)),
    reframeLock: Boolean(pick("reframeLock", false)),
    reframeKeyframes: (Array.isArray(pick("reframeKeyframes", [])) ? pick("reframeKeyframes", []) : []) as ClipFrame["reframeKeyframes"],
    volume: Number(pick("volume", 1)),
    normalizeAudio: Boolean(pick("normalizeAudio", true)),
    audioTracks: (Array.isArray(pick("audioTracks", [])) ? pick("audioTracks", []) : []) as ClipFrame["audioTracks"],
    watermark: Boolean(pick("watermark", false)),
    watermarkPosition: pick("watermarkPosition", "bottom-right") as ClipFrame["watermarkPosition"],
  };
  return clampFrame(frame);
}

/** Plain language for the autosave line. */
export function formatDurationShort(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return `${m}:${String(rest).padStart(2, "0")}`;
}

/** Grouped segment text for the transcript panel, cut into readable blocks. */
export function transcriptBlocks(segments: Segment[], maxPerBlock = 4): string[] {
  if (!segments.length) return [];
  const blocks: string[] = [];
  for (let i = 0; i < segments.length; i += maxPerBlock) {
    const chunk = segments.slice(i, i + maxPerBlock);
    blocks.push(
      chunk
        .map((s) => (s.text || "").trim())
        .filter(Boolean)
        .join(" "),
    );
  }
  return blocks;
}