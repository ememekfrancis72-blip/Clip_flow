import fs from "node:fs";
import { getDb, now, uid } from "./db";
import { config, type PlanId } from "./config";
import { parseProjectOptions } from "./project-options";
import { ensureParent, keys, resolveKey, workPath } from "./storage";
import { enqueueJob } from "./queue";
import {
  assertImportableDriveFile,
  driveConnected,
  driveConfigured,
  getDriveFile,
  DriveError,
} from "./google-drive";
import type { ProjectRow } from "./types";

type ActingUser = { id: string; plan: string };

/**
 * Creates the project row for a Google Drive import and queues the background
 * download. Metadata and download permission are checked first, so a project is
 * only created for a file this user may actually fetch.
 */
export async function createDriveProject(params: {
  user: ActingUser;
  fileId: string;
  body: Record<string, unknown>;
}): Promise<{ project: ProjectRow; reused: boolean }> {
  const { user, fileId, body } = params;
  if (!driveConfigured()) {
    throw new DriveError(
      "not_configured",
      "Google Drive import is not set up on this server. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
      503,
    );
  }
  if (!driveConnected(user.id)) {
    throw new DriveError(
      "not_connected",
      "Google Drive access is required. Connect your Google account to import this video.",
      401,
    );
  }

  const file = await getDriveFile(user.id, fileId);
  await assertImportableDriveFile(file, config.maxUploadMb * 1024 * 1024);

  const db = getDb();
  const existing = db
    .prepare(
      `SELECT * FROM projects WHERE user_id = ? AND platform = 'google-drive' AND source_video_id = ?
       AND status IN ('importing', 'queued', 'processing') ORDER BY created_at DESC LIMIT 1`,
    )
    .get(user.id, fileId) as ProjectRow | undefined;
  if (existing) return { project: existing, reused: true };

  const fallbackTitle = file.name.replace(/\.[^.]+$/, "").slice(0, 90) || "Google Drive video";
  const options = parseProjectOptions(body, user.plan as PlanId, fallbackTitle);
  const id = uid();
  const sourceKey = keys.source(user.id, id, ".mp4");
  ensureParent(resolveKey(sourceKey));

  db.prepare(
    `INSERT INTO projects (id, user_id, title, source_type, source_url, platform, source_video_id, source_content_type,
       original_video_key, file_size, status, clip_length, clip_count, aspect_ratio, caption_preset, transcript_mode,
       ai_prompt, ai_settings, analysis_start, analysis_end, min_clip_duration, max_clip_duration, clip_duration_exact,
       source_channel, source_thumbnail_url, import_note, created_at, updated_at)
     VALUES (?, ?, ?, 'gdrive', ?, 'google-drive', ?, 'file', ?, ?, 'importing', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Google Drive', ?, ?, ?, ?)`,
  ).run(
    id,
    user.id,
    options.title,
    `https://drive.google.com/file/d/${fileId}/view`,
    fileId,
    sourceKey,
    file.size,
    options.clipLength,
    options.clipCount,
    options.aspectRatio,
    options.captionPreset,
    options.transcript ? "manual" : null,
    options.aiPrompt || null,
    options.aiSettings || null,
    options.analysisStart,
    options.analysisEnd,
    options.minClipDuration,
    options.maxClipDuration,
    options.clipDurationExact ? 1 : 0,
    file.thumbnailLink,
    `Importing “${file.name}” from Google Drive.`,
    now(),
    now(),
  );

  if (options.transcript) {
    fs.writeFileSync(workPath(id, "manual-transcript.txt"), options.transcript);
  }

  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow;
  return { project, reused: false };
}

/** Queues the download job for a Drive project (called after the transaction). */
export function queueDriveImport(userId: string, projectId: string) {
  enqueueJob({ type: "import", userId, projectId });
}

/** Creates a project for a direct video URL; the worker fetches the file. */
export function createDirectUrlProject(params: {
  user: ActingUser;
  url: string;
  body: Record<string, unknown>;
}): { project: ProjectRow } {
  const { user, url, body } = params;
  const parsed = new URL(url);
  const fallbackTitle =
    decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() ?? "Imported video")
      .replace(/\.[^.]+$/, "")
      .slice(0, 90) || "Imported video";
  const options = parseProjectOptions(body, user.plan as PlanId, fallbackTitle);
  const id = uid();
  const db = getDb();
  const sourceKey = keys.source(user.id, id, ".mp4");

  db.prepare(
    `INSERT INTO projects (id, user_id, title, source_type, source_url, platform, original_video_key, status, clip_length, clip_count,
       aspect_ratio, caption_preset, transcript_mode, ai_prompt, ai_settings, analysis_start, analysis_end, min_clip_duration,
       max_clip_duration, clip_duration_exact, created_at, updated_at)
     VALUES (?, ?, ?, 'url', ?, 'direct', ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    user.id,
    options.title,
    url,
    sourceKey,
    options.clipLength,
    options.clipCount,
    options.aspectRatio,
    options.captionPreset,
    options.transcript ? "manual" : null,
    options.aiPrompt || null,
    options.aiSettings || null,
    options.analysisStart,
    options.analysisEnd,
    options.minClipDuration,
    options.maxClipDuration,
    options.clipDurationExact ? 1 : 0,
    now(),
    now(),
  );

  if (options.transcript) {
    fs.writeFileSync(workPath(id, "manual-transcript.txt"), options.transcript);
  }

  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow;
  return { project };
}
