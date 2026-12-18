import { CAPTION_PRESETS } from "./subtitles";
import { CLIP_LENGTHS } from "./moments";
import { planFor, type PlanId } from "./config";
import type { AspectRatio, CaptionPreset } from "./types";

export const ASPECTS: AspectRatio[] = ["9:16", "16:9", "1:1", "4:5"];
export const CLIP_COUNTS = [3, 5, 10, 15];

export type ProjectOptions = {
  title: string;
  clipLength: string;
  clipCount: number;
  aspectRatio: AspectRatio;
  captionPreset: CaptionPreset;
  transcript: string;
  aiPrompt: string;
  aiSettings: string;
  analysisStart: number | null;
  analysisEnd: number | null;
  minClipDuration: number | null;
  maxClipDuration: number | null;
  clipDurationExact: boolean;
  preserveOriginalLanguage: boolean;
  autoTranslate: boolean;
  autoDub: boolean;
  captionLanguage: string;
};

function parseTimeToSeconds(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, value);
  const s = String(value).trim();
  if (!s) return null;
  // HH:MM:SS or MM:SS or SS
  if (/:/.test(s)) {
    const parts = s.split(":").map((p) => Number(p.trim()));
    if (parts.some((n) => !Number.isFinite(n))) return null;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 1) return parts[0];
    return null;
  }
  const n = Number(s);
  return Number.isFinite(n) ? Math.max(0, n) : null;
}

export function parseProjectOptions(
  input: Record<string, unknown>,
  planId: PlanId,
  fallbackTitle: string,
): ProjectOptions {
  const plan = planFor(planId);
  const title = String(input.title ?? fallbackTitle).trim().slice(0, 120) || fallbackTitle;
  const clipLength =
    typeof input.clipLength === "string" && input.clipLength in CLIP_LENGTHS
      ? input.clipLength
      : "auto";

  const requestedCount = Number(input.clipCount);
  const count = Number.isFinite(requestedCount) && requestedCount > 0 ? requestedCount : 5;
  const clipCount = Math.min(Math.max(1, Math.round(count)), plan.maxClips);

  const aspect = String(input.aspectRatio ?? "9:16");
  const aspectRatio = (ASPECTS.includes(aspect as AspectRatio) ? aspect : "9:16") as AspectRatio;

  const allowedPresets = CAPTION_PRESETS.filter((_, index) => index < plan.captionPresets);
  const requestedPreset = String(input.captionPreset ?? "bold");
  const captionPreset = (
    allowedPresets.some((p) => p.id === requestedPreset) ? requestedPreset : "bold"
  ) as CaptionPreset;

  const transcript = String(input.transcript ?? "").slice(0, 2_000_000);
  const aiPrompt = String(input.aiPrompt ?? input.ai_prompt ?? "").trim().slice(0, 2000);
  const aiSettings = String(input.aiSettings ?? input.ai_settings ?? "").slice(0, 4000);

  const analysisStart = parseTimeToSeconds(input.analysisStart ?? input.analysis_start);
  const analysisEnd = parseTimeToSeconds(input.analysisEnd ?? input.analysis_end);
  let minClipDuration = parseTimeToSeconds(input.minClipDuration ?? input.min_clip_duration);
  let maxClipDuration = parseTimeToSeconds(input.maxClipDuration ?? input.max_clip_duration);
  const clipDurationExact = Boolean(input.clipDurationExact ?? input.clip_duration_exact);

  const preserveOriginalLanguage = input.preserveOriginalLanguage !== false && input.preserve_original_language !== false;
  const autoTranslate = Boolean(input.autoTranslate ?? input.auto_translate);
  const autoDub = Boolean(input.autoDub ?? input.auto_dub);
  const captionLanguage = String(input.captionLanguage ?? input.caption_language ?? "auto").trim() || "auto";

  if (clipDurationExact && minClipDuration !== null && maxClipDuration === null) {
    maxClipDuration = minClipDuration;
  }
  if (minClipDuration !== null && maxClipDuration !== null && minClipDuration > maxClipDuration) {
    const t = minClipDuration; minClipDuration = maxClipDuration; maxClipDuration = t;
  }

  return {
    title,
    clipLength,
    clipCount,
    aspectRatio,
    captionPreset,
    transcript,
    aiPrompt,
    aiSettings,
    analysisStart,
    analysisEnd,
    minClipDuration,
    maxClipDuration,
    clipDurationExact,
    preserveOriginalLanguage,
    autoTranslate,
    autoDub,
    captionLanguage,
  };
}

export const UPLOAD_EXTENSIONS = [
  { ext: ".mp4", mime: "video/mp4" },
  { ext: ".mov", mime: "video/quicktime" },
  { ext: ".webm", mime: "video/webm" },
];

export function validateVideoFile(name: string, size: number, mime: string, maxBytes: number) {
  const lower = name.toLowerCase();
  const match = UPLOAD_EXTENSIONS.find((e) => lower.endsWith(e.ext));
  if (!match) {
    return `Unsupported file type. Upload MP4, MOV or WebM (received “${name}”).`;
  }
  if (mime && !mime.startsWith("video/") && mime !== "application/octet-stream") {
    return "The uploaded file does not look like a video.";
  }
  if (!Number.isFinite(size) || size <= 0) return "The file is empty.";
  if (size > maxBytes) {
    return `That file is larger than the ${Math.round(maxBytes / (1024 * 1024))} MB upload limit.`;
  }
  return null;
}
