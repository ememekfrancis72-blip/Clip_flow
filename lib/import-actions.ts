import fs from "node:fs";
import path from "node:path";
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

const ACTIVE_IMPORT_STATUSES = "('importing','queued','processing','validating_url','retrieving_metadata')";

/**
 * Finds an earlier import of the same media by the same user.
 * - active: the import is still running, so the UI can open it instead of
 *   downloading the same video a second time.
 * - finished: a source file already exists and can be hard-linked (zero copy)
 *   into the new project, so the video is not downloaded again.
 */
export function findImportMatch(
  userId: string,
  platform: string,
  match: { videoId?: string | null; url?: string | null },
): { project: ProjectRow; active: boolean } | null {
  const db = getDb();
  const useId = Boolean(match.videoId);
  const column = useId ? "source_video_id" : "source_url";
  const value = (useId ? match.videoId : match.url) ?? "";
  if (!value) return null;
  const active = db
    .prepare(
      `SELECT * FROM projects WHERE user_id = ? AND platform = ? AND ${column} = ? AND status IN ${ACTIVE_IMPORT_STATUSES} ORDER BY created_at DESC LIMIT 1`,
    )
    .get(userId, platform, value) as ProjectRow | undefined;
  if (active) return { project: active, active: true };
  const finished = db
    .prepare(
      `SELECT * FROM projects WHERE user_id = ? AND platform = ? AND ${column} = ? AND status IN ('completed','awaiting_authorized_media') AND original_video_key IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
    )
    .get(userId, platform, value) as ProjectRow | undefined;
  if (finished?.original_video_key) {
    try {
      if (fs.existsSync(resolveKey(finished.original_video_key))) return { project: finished, active: false };
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** Hard-links (or copies) an existing downloaded source into a new project. */
export function linkReusedSource(from: ProjectRow, toProjectId: string): { sourceKey: string; bytes: number } | null {
  if (!from.original_video_key) return null;
  try {
    const src = resolveKey(from.original_video_key);
    if (!fs.existsSync(src)) return null;
    const ext = path.extname(from.original_video_key).toLowerCase() || ".mp4";
    const sourceKey = keys.source(from.user_id, toProjectId, ext);
    const target = resolveKey(sourceKey);
    ensureParent(target);
    try {
      fs.linkSync(src, target);
    } catch {
      fs.copyFileSync(src, target);
    }
    return { sourceKey, bytes: fs.statSync(target).size };
  } catch {
    return null;
  }
}

/**
 * Creates the project row for a Google Drive import and queues the background
 * download. Metadata and download permission are checked first, so a project is
 * only created for a file this user may actually fetch.
 */
export async function createDriveProject(params: {
  user: ActingUser;
  fileId: string;
  body: Record<string, unknown>;
}): Promise<{ project: ProjectRow; reused: boolean; reusedFile: boolean }> {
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
  if (existing) return { project: existing, reused: true, reusedFile: false };

  const fallbackTitle = file.name.replace(/\.[^.]+$/, "").slice(0, 90) || "Google Drive video";
  const options = parseProjectOptions(body, user.plan as PlanId, fallbackTitle);
  const id = uid();
  const sourceKey = keys.source(user.id, id, ".mp4");
  ensureParent(resolveKey(sourceKey));
  // Reuse a previously downloaded copy of the same Drive file when it exists.
  const reusable = db
    .prepare(
      "SELECT * FROM projects WHERE user_id = ? AND platform = 'google-drive' AND source_video_id = ? AND status IN ('completed','awaiting_authorized_media') AND original_video_key IS NOT NULL ORDER BY created_at DESC LIMIT 1",
    )
    .get(user.id, fileId) as ProjectRow | undefined;
  const reused = reusable ? linkReusedSource(reusable, id) : null;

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

  if (reused && reusable) {
    // The file is already on local storage: skip the download and go straight
    // to processing (the source key in the row points at the linked copy).
    db.prepare(
      `UPDATE projects SET original_video_key = ?, file_size = ?, duration = ?, width = ?, height = ?, status = 'queued',
         import_note = ?, updated_at = ? WHERE id = ?`,
    ).run(
      reused.sourceKey,
      reusable.file_size ?? reused.bytes,
      reusable.duration,
      reusable.width,
      reusable.height,
      "Reused the Google Drive copy already downloaded for this account.",
      now(),
      id,
    );
  }

  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow;
  return { project, reused: false, reusedFile: Boolean(reused) };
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
