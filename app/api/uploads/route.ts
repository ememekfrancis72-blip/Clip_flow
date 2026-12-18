import { getDb, now, uid } from "@/lib/db";
import fs from "node:fs";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { config } from "@/lib/config";
import { parseProjectOptions, validateVideoFile } from "@/lib/project-options";
import { FEATURE_KEYS, isFeatureEnabled } from "@/lib/feature-flags";
import { transcriptionPreflight } from "@/lib/transcribe";
import { keys, workPath } from "@/lib/storage";
import { initUploadState, signUploadToken, UPLOAD_CHUNK_SIZE } from "@/lib/upload-session";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import type { PlanId } from "@/lib/config";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to upload a video.", 401);
  const limit = rateLimit(`upload:${clientIp(req)}`, 20, 60 * 60_000);
  if (!limit.ok) return fail("Upload limit reached. Try again later.", 429);

  const body = (await req.json().catch(() => null)) as
    | (Record<string, unknown> & { fileName?: string; size?: number; mime?: string })
    | null;
  if (!body) return fail("Invalid upload request.");

  const fileName = String(body.fileName ?? "video.mp4");
  const size = Number(body.size);
  const maxBytes = config.maxUploadMb * 1024 * 1024;
  const invalid = validateVideoFile(fileName, size, String(body.mime ?? ""), maxBytes);
  if (invalid) return fail(invalid, 400);

  if (!Number.isInteger(size) || size <= 0) return fail("Invalid file size.");

  const options = parseProjectOptions(body, user.plan as PlanId, fileName.replace(/\.[^.]+$/, ""));
  if (options.aiPrompt && !isFeatureEnabled(FEATURE_KEYS.aiAgent, user.id)) {
    return fail("AI prompt analysis is turned off.", 403);
  }

  // Stop before a large upload when the transcript step cannot work.
  const transcriptionIssue = await transcriptionPreflight(Boolean(options.transcript), user.id);
  if (transcriptionIssue) return fail(transcriptionIssue, 400);

  const id = uid();
  const ext = (fileName.toLowerCase().match(/\.(mp4|mov|webm)$/)?.[0] ?? ".mp4") as string;
  const sourceKey = keys.source(user.id, id, ext);

  getDb()
    .prepare(
      `INSERT INTO projects (id, user_id, title, source_type, original_video_key, file_size, status, clip_length, clip_count, aspect_ratio, caption_preset, transcript_mode, ai_prompt, ai_settings, analysis_start, analysis_end, min_clip_duration, max_clip_duration, clip_duration_exact, created_at, updated_at)
       VALUES (?, ?, ?, 'upload', ?, ?, 'uploading', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      user.id,
      options.title,
      sourceKey,
      size,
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

  const chunkSize = UPLOAD_CHUNK_SIZE;
  if (options.transcript) {
    fs.writeFileSync(workPath(id, "manual-transcript.txt"), options.transcript);
  }
  // Chunks are written in place at their final offset, so finalize needs no
  // concatenation pass. A manifest makes interrupted uploads resumable.
  initUploadState(id, size, chunkSize);
  const { token, expiresAt } = signUploadToken(id, user.id);

  return json(
    {
      uploadId: id,
      projectId: id,
      chunkSize,
      totalChunks: Math.ceil(size / chunkSize),
      transcript: options.transcript || null,
      // Short-lived signed upload URL: chunks go straight to storage without
      // relying on the session cookie.
      uploadUrl: `/api/uploads/${id}`,
      token,
      tokenExpiresAt: expiresAt,
      concurrency: config.uploadParallelism,
    },
    201,
  );
}
