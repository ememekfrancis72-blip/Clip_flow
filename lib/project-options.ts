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
};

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

  return { title, clipLength, clipCount, aspectRatio, captionPreset, transcript };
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
