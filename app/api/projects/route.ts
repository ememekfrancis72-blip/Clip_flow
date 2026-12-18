import { getDb, now, uid } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { parseProjectOptions } from "@/lib/project-options";
import { FEATURE_KEYS, isFeatureEnabled } from "@/lib/feature-flags";
import { UNSUPPORTED_SOURCES } from "@/lib/import-video";
import { enqueueJob, latestJob, startInlineWorker } from "@/lib/queue";
import { serializeProject, serializeJob } from "@/lib/serialize";
import { signUrl } from "@/lib/storage";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import type { ProjectRow } from "@/lib/types";
import type { PlanId } from "@/lib/config";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("Unauthorized", 401);
  const rows = getDb()
    .prepare("SELECT * FROM projects WHERE user_id = ? ORDER BY created_at DESC")
    .all(user.id) as ProjectRow[];
  return json({ projects: rows.map(serializeProject) });
}

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to create clips.", 401);
  const limit = rateLimit(`project:${clientIp(req)}`, 30, 60 * 60_000);
  if (!limit.ok) return fail("Project limit reached for this hour.", 429);

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const sourceType = String(body.sourceType ?? "url");
  const rawUrl = String(body.url ?? "").trim();

  if (sourceType === "youtube") return fail(UNSUPPORTED_SOURCES.youtube, 400);
  if (sourceType === "gdrive") {
    return fail("Use /api/import/link or /api/import/google/import for Google Drive files.", 400, {
      code: "use_import_endpoint",
    });
  }
  if (sourceType !== "url") return fail("Use the upload endpoint for file uploads.", 400);

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return fail("Paste a valid, direct video URL.");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) return fail("Only http(s) URLs are supported.");

  const fallbackTitle = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() ?? "Imported video")
    .replace(/\.[^.]+$/, "")
    .slice(0, 90) || "Imported video";
  const options = parseProjectOptions(body, user.plan as PlanId, fallbackTitle);
  if (options.aiPrompt && !isFeatureEnabled(FEATURE_KEYS.aiAgent, user.id)) {
    return fail("AI prompt analysis is turned off.", 403);
  }
  const id = uid();

  getDb()
    .prepare(
      `INSERT INTO projects (id, user_id, title, source_type, source_url, status, clip_length, clip_count, aspect_ratio, caption_preset, transcript_mode, ai_prompt, ai_settings, analysis_start, analysis_end, min_clip_duration, max_clip_duration, clip_duration_exact, original_video_key, created_at, updated_at)
       VALUES (?, ?, ?, 'url', ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      user.id,
      options.title,
      rawUrl,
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
      `uploads/${user.id}/${id}/source.mp4`,
      now(),
      now(),
    );

  if (options.transcript) {
    const { workPath } = await import("@/lib/storage");
    const fs = await import("node:fs");
    fs.writeFileSync(workPath(id, "manual-transcript.txt"), options.transcript);
  }

  const jobId = enqueueJob({ type: "process", userId: user.id, projectId: id });
  startInlineWorker();
  const project = getDb().prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow;
  return json(
    {
      project: { ...serializeProject(project), coverUrl: project.thumbnail_key ? signUrl(project.thumbnail_key) : null },
      job: serializeJob(latestJob(id)),
      jobId,
    },
    201,
  );
}
