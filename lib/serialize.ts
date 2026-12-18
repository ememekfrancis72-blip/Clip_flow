import { signUrl } from "./storage";
import type { ClipRow, JobRow, ProjectRow } from "./types";

export function serializeClip(
  row: ClipRow,
  projectTitle?: string,
  opts: { transcript?: boolean } = {},
) {
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(row.settings);
  } catch {
    settings = {};
  }
  return {
    id: row.id,
    projectId: row.project_id,
    projectTitle: projectTitle ?? null,
    title: row.title,
    description: row.description,
    startTime: row.start_time,
    endTime: row.end_time,
    duration: row.duration,
    // Lists do not need the full transcript; it can be hundreds of KB per clip.
    transcript: opts.transcript === false ? "" : row.transcript,
    score: row.engagement_score,
    reason: row.reason,
    status: row.status,
    settings,
    thumbnailUrl: row.thumbnail_key ? signUrl(row.thumbnail_key) : null,
    videoUrl: row.video_key ? signUrl(row.video_key) : null,
    downloadUrl: row.video_key
      ? `${signUrl(row.video_key, 60 * 60 * 24)}&dl=${encodeURIComponent(
          `${row.title.replace(/[^\w\s-]/g, "").trim().slice(0, 60) || "clip"}.mp4`,
        )}`
      : null,
    createdAt: row.created_at,
  };
}

export function serializeProject(row: ProjectRow) {
  return {
    id: row.id,
    title: row.title,
    sourceType: row.source_type,
    sourceUrl: row.source_url,
    platform: row.platform,
    sourceVideoId: row.source_video_id,
    sourceContentType: row.source_content_type,
    sourceChannel: row.source_channel,
    sourceThumbnailUrl: row.source_thumbnail_url,
    sourceDuration: row.source_duration,
    sourceLive: row.source_live === 1,
    importNote: row.import_note,
    duration: row.duration,
    width: row.width,
    height: row.height,
    fileSize: row.file_size,
    status: row.status,
    error: row.error_message,
    coverUrl: row.thumbnail_key ? signUrl(row.thumbnail_key) : null,
    clipLength: row.clip_length,
    clipCount: row.clip_count,
    aspectRatio: row.aspect_ratio,
    captionPreset: row.caption_preset,
    transcriptMode: row.transcript_mode,
    aiPrompt: row.ai_prompt,
    aiSettings: row.ai_settings,
    analysisStart: row.analysis_start,
    analysisEnd: row.analysis_end,
    minClipDuration: row.min_clip_duration,
    maxClipDuration: row.max_clip_duration,
    clipDurationExact: row.clip_duration_exact === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function serializeJob(row: JobRow | undefined) {
  if (!row) return null;
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    stage: row.stage,
    progress: row.progress,
    detail: row.detail ?? null,
    etaSeconds: row.eta_seconds ?? null,
    attempts: row.attempts,
    running: row.status === "queued" || row.status === "processing",
    error: row.error_message,
    updatedAt: row.updated_at,
  };
}
