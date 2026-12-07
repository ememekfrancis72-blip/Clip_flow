import { getDb, now, uid } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { parseProjectOptions } from "@/lib/project-options";
import { parseSourceUrl, looksLikeDirectVideo, PLATFORM_LABEL, KIND_LABEL } from "@/lib/providers/parse";
import { resolveSource, SourceError } from "@/lib/providers";
import { enqueueJob, latestJob, startInlineWorker } from "@/lib/queue";
import { serializeJob, serializeProject } from "@/lib/serialize";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import type { ProjectRow } from "@/lib/types";
import type { PlanId } from "@/lib/config";

export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to import a video.", 401);
  const limit = rateLimit(`import:${clientIp(req)}`, 20, 60 * 60_000);
  if (!limit.ok) return fail("Import limit reached for this hour. Try again later.", 429);

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const rawUrl = String(body.url ?? "").trim();
  if (!rawUrl) return fail("Paste a YouTube, Twitch or Kick link first.");

  if (looksLikeDirectVideo(rawUrl)) {
    return fail(
      "That link points straight at a video file. Use the direct video URL tab so ClipFlow can fetch the file itself.",
      400,
      { code: "direct_file" },
    );
  }

  const parsed = parseSourceUrl(rawUrl);
  if (!parsed.ok) return fail(parsed.error, 400, { code: "invalid_url" });
  const link = parsed.link;

  const userTitle = String(body.title ?? "").trim();
  const options = parseProjectOptions(body, user.plan as PlanId, `${PLATFORM_LABEL[link.platform]} import`);
  const id = uid();
  const db = getDb();

  db.prepare(
    `INSERT INTO projects (id, user_id, title, source_type, source_url, platform, source_video_id, source_content_type, source_channel,
       status, clip_length, clip_count, aspect_ratio, caption_preset, transcript_mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'validating_url', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    user.id,
    options.title,
    link.platform,
    link.canonicalUrl,
    link.platform,
    link.id,
    link.kind,
    link.channel,
    options.clipLength,
    options.clipCount,
    options.aspectRatio,
    options.captionPreset,
    options.transcript ? "manual" : null,
    now(),
    now(),
  );

  const setProject = (patch: Record<string, string | number | null>) => {
    const entries = Object.entries(patch);
    if (!entries.length) return;
    db.prepare(
      `UPDATE projects SET ${entries.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
    ).run(...entries.map(([, value]) => value), now(), id);
  };

  try {
    if (options.transcript) {
      const { workPath } = await import("@/lib/storage");
      const fs = await import("node:fs");
      fs.writeFileSync(workPath(id, "manual-transcript.txt"), options.transcript);
    }

    setProject({ status: "retrieving_metadata" });
    const resolved = await resolveSource(link, { userId: user.id, projectId: id });
    const { metadata } = resolved;
    const notes = resolved.notes.join("\n");
    const title = userTitle ? options.title : metadata.title;

    const plan = resolved.media;

    setProject({
      title,
      source_channel: metadata.channel,
      source_thumbnail_url: metadata.thumbnailUrl,
      source_duration: metadata.durationSeconds,
      source_live: metadata.isLive ? 1 : 0,
    });

    if (plan.kind === "fetch") {
      setProject({
        status: "queued",
        source_media_url: plan.url,
        import_note: notes || null,
        error_message: null,
      });
      enqueueJob({ type: "process", userId: user.id, projectId: id });
      startInlineWorker();
    } else if (plan.kind === "needs-connect") {
      setProject({
        status: "awaiting_authorized_media",
        import_note: [plan.reason, notes].filter(Boolean).join("\n"),
      });
    } else {
      setProject({
        status: "awaiting_authorized_media",
        import_note: [plan.reason, notes].filter(Boolean).join("\n"),
      });
    }

    const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow;
    const job = latestJob(id);
    return json(
      {
        project: serializeProject(project),
        job: serializeJob(job),
        jobId: job?.id ?? null,
        platform: link.platform,
        platformLabel: PLATFORM_LABEL[link.platform],
        contentType: link.kind,
        contentTypeLabel: KIND_LABEL[link.kind],
        mediaState: plan.kind,
        message:
          plan.kind === "fetch"
            ? `Importing from ${PLATFORM_LABEL[link.platform]} through its official API.`
            : plan.reason,
      },
      201,
    );
  } catch (error) {
    db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    if (error instanceof SourceError) {
      return fail(error.message, error.status, { code: error.code });
    }
    return fail(
      error instanceof Error ? error.message : "That link could not be imported.",
      502,
    );
  }
}
