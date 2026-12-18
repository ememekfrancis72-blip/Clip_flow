import { getDb, now, uid } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { fail, isSameOrigin, json } from "@/lib/api";
import { detectionPayload, detectSource } from "@/lib/providers/registry";
import { resolveSource, SourceError } from "@/lib/providers";
import { parseSourceUrl } from "@/lib/providers/parse";
import { createDirectUrlProject, createDriveProject, findImportMatch, linkReusedSource, queueDriveImport } from "@/lib/import-actions";
import { DriveError } from "@/lib/google-drive";
import { enqueueJob, latestJob, startInlineWorker } from "@/lib/queue";
import { serializeJob, serializeProject } from "@/lib/serialize";
import { clientIp, rateLimit } from "@/lib/rate-limit";
import { parseProjectOptions } from "@/lib/project-options";
import { PLATFORM_LABEL, KIND_LABEL } from "@/lib/providers/parse";
import type { ProjectRow } from "@/lib/types";
import type { PlanId } from "@/lib/config";

/**
 * One entry point for every pasted link: direct video files, Google Drive, and
 * the platform adapters. Each source is detected by the registry first, so a
 * recognised-but-unavailable platform gets an honest answer instead of a
 * generic error.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return fail("Cross-origin request rejected.", 403);
  const user = await getCurrentUser();
  if (!user) return fail("Sign in to import a video.", 401);
  const limit = rateLimit(`import:${clientIp(req)}`, 20, 60 * 60_000);
  if (!limit.ok) return fail("Import limit reached for this hour. Try again later.", 429);

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail("Invalid request body.");
  const rawUrl = String(body.url ?? "").trim();
  if (!rawUrl) return fail("Paste a video link first.");

  const detection = detectSource(rawUrl);
  if (!detection.ok) return fail(detection.error, 400, { code: "invalid_url" });
  const source = detection.source;

  // Direct file URLs are fetched server-side, then join the normal pipeline.
  if (source.platform === "direct") {
    const existing = findImportMatch(user.id, "direct", { url: source.canonicalUrl });
    if (existing?.active) {
      const job = latestJob(existing.project.id);
      return json(
        {
          project: serializeProject(existing.project),
          job: serializeJob(job),
          jobId: job?.id ?? null,
          platform: "direct",
          platformLabel: "Direct video file",
          contentType: "file",
          contentTypeLabel: "Video file",
          mediaState: "fetch",
          reused: true,
          message: "That video is already importing. Opening the existing project.",
        },
        200,
      );
    }
    const { project } = createDirectUrlProject({ user, url: source.canonicalUrl, body });
    let reusedFile = false;
    if (existing && !existing.active) {
      const linked = linkReusedSource(existing.project, project.id);
      if (linked) {
        reusedFile = true;
        const old = existing.project;
        getDb()
          .prepare(
            `UPDATE projects SET original_video_key = ?, file_size = ?, duration = ?, width = ?, height = ?, status = 'queued',
               import_note = ?, updated_at = ? WHERE id = ?`,
          )
          .run(
            linked.sourceKey,
            old.file_size ?? linked.bytes,
            old.duration,
            old.width,
            old.height,
            "Reused the video file already downloaded for this link. No second download was needed.",
            now(),
            project.id,
          );
        project.original_video_key = linked.sourceKey;
        project.file_size = old.file_size ?? linked.bytes;
        project.duration = old.duration;
        project.width = old.width;
        project.height = old.height;
      }
    }
    enqueueJob({ type: "process", userId: user.id, projectId: project.id });
    startInlineWorker();
    return json(
      {
        project: serializeProject(project),
        job: serializeJob(latestJob(project.id)),
        platform: "direct",
        platformLabel: "Direct video file",
        contentType: "file",
        contentTypeLabel: "Video file",
        mediaState: "fetch",
        reusedFile,
        message: reusedFile
          ? "Reusing the video file already downloaded for this link, then clipping starts."
          : "Downloading the video file, then clipping starts.",
      },
      reusedFile ? 200 : 201,
    );
  }

  if (source.platform === "google-drive") {
    try {
      const { project, reused, reusedFile } = await createDriveProject({ user, fileId: source.id ?? "", body });
      if (!reused) {
        if (reusedFile) enqueueJob({ type: "process", userId: user.id, projectId: project.id });
        else queueDriveImport(user.id, project.id);
        startInlineWorker();
      }
      return json(
        {
          project: serializeProject(project),
          job: serializeJob(latestJob(project.id)),
          platform: "google-drive",
          platformLabel: "Google Drive",
          contentType: "file",
          contentTypeLabel: "Drive video",
          mediaState: "fetch",
          reused: reused || reusedFile,
          reusedFile,
          message: reused
            ? "That Drive file is already importing. Opening the existing project."
            : reusedFile
              ? `Reusing the Drive copy of “${project.title}” already downloaded, then clipping starts.`
              : `Downloading “${project.title}” from Google Drive, then clipping starts.`,
        },
        reused ? 200 : 201,
      );
    } catch (error) {
      if (error instanceof DriveError) {
        return fail(error.message, error.status, {
          code: error.code,
          connectUrl:
            error.code === "not_connected"
              ? "/api/import/google/connect?next=/dashboard/create%3Ftab%3Dcloud"
              : undefined,
        });
      }
      return fail("Google Drive could not start that import. Try again.", 502);
    }
  }

  if (source.platform !== "youtube" && source.platform !== "twitch" && source.platform !== "kick") {
    // Detected, but no authorised media retrieval exists in this build.
    return fail(
      `${source.label} link recognised, but ${source.statusLabel.toLowerCase()}. ${
        source.note
      } Upload the original file to clip it.`,
      400,
      { code: "source_unavailable", platform: source.platform, status: source.status },
    );
  }

  const parsed = parseSourceUrl(rawUrl);
  if (!parsed.ok) return fail(parsed.error, 400, { code: "invalid_url" });
  const link = parsed.link;

  // Same platform video already importing: open that job instead of creating a
  // duplicate download.
  const existingImport = findImportMatch(user.id, link.platform, { videoId: link.id, url: link.canonicalUrl });
  if (existingImport?.active) {
    const existingJob = latestJob(existingImport.project.id);
    return json(
      {
        project: serializeProject(existingImport.project),
        job: serializeJob(existingJob),
        jobId: existingJob?.id ?? null,
        platform: link.platform,
        platformLabel: PLATFORM_LABEL[link.platform],
        contentType: link.kind,
        contentTypeLabel: KIND_LABEL[link.kind],
        mediaState: "fetch",
        detection: detectionPayload(source),
        reused: true,
        message: `That ${PLATFORM_LABEL[link.platform]} video is already importing. Opening the existing project.`,
      },
      200,
    );
  }

  const userTitle = String(body.title ?? "").trim();
  const options = parseProjectOptions(body, user.plan as PlanId, `${PLATFORM_LABEL[link.platform]} import`);
  const id = uid();
  const database = getDb();

  database
    .prepare(
      `INSERT INTO projects (id, user_id, title, source_type, source_url, platform, source_video_id, source_content_type, source_channel,
         status, clip_length, clip_count, aspect_ratio, caption_preset, transcript_mode, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'validating_url', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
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
    database
      .prepare(
        `UPDATE projects SET ${entries.map(([key]) => `${key} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
      )
      .run(...entries.map(([, value]) => value), now(), id);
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
      let reusedFile = false;
      if (existingImport && !existingImport.active) {
        const linked = linkReusedSource(existingImport.project, id);
        if (linked) {
          reusedFile = true;
          const old = existingImport.project;
          setProject({
            status: "queued",
            original_video_key: linked.sourceKey,
            file_size: old.file_size ?? linked.bytes,
            duration: old.duration,
            width: old.width,
            height: old.height,
            source_media_url: null,
            import_note: "Reused the video file already downloaded for this link. No second download was needed.",
            error_message: null,
            ai_settings: options.aiSettings || null,
          });
        }
      }
      if (!reusedFile) {
        setProject({
          status: "queued",
          source_media_url: plan.url,
          import_note: notes || null,
          error_message: null,
          ai_settings: options.aiSettings || null,
        });
      }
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

    const project = database.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow;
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
        detection: detectionPayload(source),
        message:
          plan.kind === "fetch"
            ? `Importing the video from ${PLATFORM_LABEL[link.platform]}, then clipping starts.`
            : plan.reason,
      },
      201,
    );
  } catch (error) {
    database.prepare("DELETE FROM projects WHERE id = ?").run(id);
    if (error instanceof SourceError) {
      return fail(error.message, error.status, { code: error.code });
    }
    return fail(error instanceof Error ? error.message : "That link could not be imported.", 502);
  }
}
