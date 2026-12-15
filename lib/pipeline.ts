import fs from "node:fs";
import path from "node:path";
import { getDb, now, uid } from "./db";
import { planFor } from "./config";
import {
  defaultGenerationFeatures,
  estimateGeneration,
  getCreditConfig,
  releaseReservation,
  reserveCredits,
  settleClipHold,
  settleReservation,
} from "./credits";
import { getUserSettings } from "./settings";
import {
  extractAudio,
  makeThumbnail,
  outputSize,
  probe,
  renderClip,
  type MediaInfo,
  type CropKeyframe,
} from "./ffmpeg";
import { latestReframeAnalysis } from "./reframe";
import {
  buildAss,
  getPreset,
  type AssOptions,
} from "./subtitles";
import {
  detectMoments,
  lengthRange,
  transcriptTextForRange,
} from "./moments";
import { runAiAnalysis, saveAnalysis, filterSegmentsToRange, type AiSettings } from "./ai-agent";
import {
  cleanupWork,
  ensureParent,
  keys,
  removeKey,
  resolveKey,
  workPath,
} from "./storage";
import {
  loadTranscriptPayload,
  parseManualTranscript,
  transcribe,
  wordsForPayload,
} from "./transcribe";
import type {
  ClipRow,
  ClipSettings,
  ProjectRow,
  TranscriptPayload,
} from "./types";

type JobContext = {
  jobId: string;
  stage: (stage: string, progress: number) => void;
};

function jobUpdate(jobId: string, patch: Record<string, string | number | null>) {
  const entries = Object.entries(patch);
  if (!entries.length) return;
  const assignments = entries.map(([key]) => `${key} = ?`).join(", ");
  getDb()
    .prepare(`UPDATE processing_jobs SET ${assignments}, updated_at = ? WHERE id = ?`)
    .run(...entries.map(([, value]) => value), now(), jobId);
}

function projectUpdate(id: string, patch: Record<string, string | number | null>) {
  const entries = Object.entries(patch);
  if (!entries.length) return;
  const assignments = entries.map(([key]) => `${key} = ?`).join(", ");
  getDb()
    .prepare(`UPDATE projects SET ${assignments}, updated_at = ? WHERE id = ?`)
    .run(...entries.map(([, value]) => value), now(), id);
}

function getProject(id: string) {
  return getDb().prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
}

function getClip(id: string) {
  return getDb().prepare("SELECT * FROM clips WHERE id = ?").get(id) as ClipRow | undefined;
}

function latestTranscript(projectId: string): TranscriptPayload | null {
  const row = getDb()
    .prepare("SELECT timestamps FROM transcripts WHERE project_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(projectId) as { timestamps: string } | undefined;
  if (!row) return null;
  try {
    return loadTranscriptPayload(row.timestamps);
  } catch {
    return null;
  }
}

function saveTranscript(projectId: string, payload: TranscriptPayload) {
  getDb().prepare("DELETE FROM transcripts WHERE project_id = ?").run(projectId);
  getDb()
    .prepare(
      "INSERT INTO transcripts (id, project_id, content, timestamps, language, alignment, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      uid(),
      projectId,
      payload.text,
      JSON.stringify(payload),
      payload.language,
      payload.alignment,
      payload.provider,
      now(),
    );
}

function effectiveSettings(project: ProjectRow, clip: ClipRow): ClipSettings {
  const user = getUserSettings(clip.user_id);
  const plan = planFor(
    (getDb().prepare("SELECT plan FROM users WHERE id = ?").get(clip.user_id) as { plan?: string })
      ?.plan,
  );
  let stored: ClipSettings = {};
  try {
    stored = JSON.parse(clip.settings) as ClipSettings;
  } catch {
    stored = {};
  }
  const resolution = Math.min(
    Number(stored.resolution ?? user.defaultResolution) || 1080,
    plan.maxExportHeight,
  ) as 720 | 1080;
  return {
    aspectRatio: stored.aspectRatio ?? project.aspect_ratio ?? user.defaultAspect,
    resolution: resolution >= 1080 ? 1080 : 720,
    captionPreset: stored.captionPreset ?? project.caption_preset ?? user.defaultCaption,
    captionPosition: stored.captionPosition ?? user.captionPosition,
    captionSize: stored.captionSize ?? user.captionSize,
    captionColor: stored.captionColor ?? user.captionColor,
    highlightColor: stored.highlightColor ?? user.highlightColor,
    background: stored.background ?? user.background,
    cropX: stored.cropX ?? 0,
    cropY: stored.cropY ?? 0,
    reframeMode: stored.reframeMode,
    reframeSubject: stored.reframeSubject,
    reframeSensitivity: stored.reframeSensitivity,
    reframeCamera: stored.reframeCamera,
    reframeZoom: stored.reframeZoom,
    reframeAnalysisId: stored.reframeAnalysisId,
    volume: stored.volume ?? user.volume ?? 1,
    normalizeAudio: stored.normalizeAudio ?? user.normalizeAudio,
    audioTracks: Array.isArray(stored.audioTracks) ? stored.audioTracks : [],
    watermark: stored.watermark ?? user.watermarkEnabled,
    watermarkPosition: stored.watermarkPosition ?? user.watermarkPosition,
    watermarkKey: stored.watermarkKey ?? user.logoKey ?? undefined,
    trimStart: stored.trimStart ?? 0,
    trimEnd: stored.trimEnd ?? 0,
    captionText: stored.captionText ?? "",
  };
}

/** Renders one clip (used for the initial pipeline and for editor re-renders). */
export async function renderClipRow(
  clipId: string,
  opts: { onProgress?: (fraction: number) => void } = {},
): Promise<{ videoKey: string; thumbnailKey: string }> {
  const clip = getClip(clipId);
  if (!clip) throw new Error("Clip not found.");
  const project = getProject(clip.project_id);
  if (!project || !project.original_video_key) throw new Error("The source video is missing.");
  const source = resolveKey(project.original_video_key);
  if (!fs.existsSync(source)) throw new Error("The source video file no longer exists.");

  const settings = effectiveSettings(project, clip);
  const transcript = latestTranscript(project.id);
  const info: MediaInfo = await probe(source);

  const trimStart = Math.max(0, settings.trimStart ?? 0);
  const trimEnd = Math.max(0, settings.trimEnd ?? 0);
  const start = Math.min(clip.start_time + trimStart, clip.end_time - 1);
  const end = Math.max(start + 1, clip.end_time - trimEnd);
  if (start < 0 || end > info.duration + 0.05) {
    throw new Error("Clip timestamps fall outside the source video.");
  }

  const aspect = settings.aspectRatio ?? "9:16";
  const quality = settings.resolution === 720 ? 720 : 1080;
  const output = outputSize(aspect, quality);

  const reframeMode = (settings as { reframeMode?: string }).reframeMode ?? "manual";
  let cropPath: CropKeyframe[] | undefined;
  if (reframeMode && reframeMode !== "manual" && reframeMode !== "center") {
    const analysis = latestReframeAnalysis(clip.id);
    if (analysis && analysis.keyframes.length >= 2) {
      const rawDur = clip.end_time - clip.start_time;
      const renderDur = end - start;
      const shifted: CropKeyframe[] = [];
      for (const kf of analysis.keyframes) {
        const t = kf.time - trimStart;
        if (t < -1e-6 || t > renderDur + 1e-6) continue;
        shifted.push({ ...kf, time: Math.max(0, t) });
      }
      if (shifted.length >= 2) cropPath = shifted;
    }
  }

  const words = transcript ? wordsForPayload(transcript) : [];
  const captionOpts: AssOptions = {
    words,
    start,
    end,
    preset: settings.captionPreset ?? "bold",
    width: output.width,
    height: output.height,
    position: settings.captionPosition,
    size: settings.captionSize,
    primaryColor: settings.captionColor,
    highlightColor: settings.highlightColor,
    captionText: settings.captionText,
  };
  const assPath = workPath(clip.id, `captions-${Date.now()}.ass`);
  fs.writeFileSync(assPath, buildAss(captionOpts), "utf8");

  const watermarkPath =
    settings.watermark && settings.watermarkKey && fs.existsSync(resolveKey(settings.watermarkKey))
      ? resolveKey(settings.watermarkKey)
      : undefined;

  const tmpOutput = workPath(clip.id, `render-${Date.now()}.mp4`);
  await renderClip({
    input: source,
    output: tmpOutput,
    start,
    end,
    aspect,
    quality,
    sourceWidth: info.width,
    sourceHeight: info.height,
    hasAudio: info.hasAudio,
    subtitlesPath: assPath,
    background: settings.background,
    cropX: settings.cropX,
    cropY: settings.cropY,
    cropPath,
    volume: settings.volume,
    normalizeAudio: settings.normalizeAudio,
    audioTracks: (settings.audioTracks ?? []).map((t) => ({
      path: resolveKey(t.key),
      startSec: t.startSec,
      trimStart: t.trimStart,
      duration: t.duration,
      volume: t.volume,
      fadeIn: t.fadeIn,
      fadeOut: t.fadeOut,
      muted: t.muted,
    })),
    watermarkPath,
    watermarkPosition: settings.watermarkPosition,
    onProgress: opts.onProgress,
  });

  const probeOut = await probe(tmpOutput);
  if (!probeOut.duration || probeOut.duration < 0.5) {
    throw new Error("The rendered clip is empty; rendering was rejected.");
  }

  const videoKey = keys.clipVideo(clip.user_id, clip.id);
  const finalPath = resolveKey(videoKey);
  ensureParent(finalPath);
  fs.renameSync(tmpOutput, finalPath);

  const thumbnailKey = keys.clipThumb(clip.user_id, clip.id);
  const thumbPath = resolveKey(thumbnailKey);
  ensureParent(thumbPath);
  await makeThumbnail(finalPath, Math.min(2, probeOut.duration / 2), thumbPath);

  getDb()
    .prepare(
      "UPDATE clips SET video_key = ?, thumbnail_key = ?, status = 'rendered', settings = ?, updated_at = ? WHERE id = ?",
    )
    .run(
      videoKey,
      thumbnailKey,
      JSON.stringify({ ...settings, trimStart, trimEnd }),
      now(),
      clip.id,
    );

  // Remove temporary artifacts for this clip.
  for (const dir of [path.dirname(tmpOutput), path.dirname(assPath)]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  return { videoKey, thumbnailKey };
}

/**
 * Downloads a connected-cloud source (currently Google Drive) into local
 * storage, verifies it with FFprobe, then hands the same project to the normal
 * clipping pipeline. The browser can close while this runs.
 */
export async function processImportJob(jobId: string) {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as
    | { id: string; project_id: string | null; user_id: string }
    | undefined;
  if (!job?.project_id) throw new Error("Import job is missing its project.");
  const project = getProject(job.project_id);
  if (!project) throw new Error("Project not found.");
  if (!project.original_video_key) throw new Error("This import has no storage key.");
  if (project.platform !== "google-drive" || !project.source_video_id) {
    throw new Error("This import source is not supported by the import job.");
  }

  const target = resolveKey(project.original_video_key);
  ensureParent(target);

  const stage = (name: string) => {
    jobUpdate(jobId, { stage: name });
  };

  try {
    stage("importing");
    const { downloadDriveFile } = await import("./google-drive");
    const { bytes } = await downloadDriveFile(project.user_id, project.source_video_id, target);

    stage("verifying_file");
    const info = await probe(target);
    if (!info.duration || info.duration <= 0) throw new Error("The imported file is not a readable video.");

    projectUpdate(project.id, {
      file_size: bytes,
      duration: info.duration,
      width: info.width,
      height: info.height,
      status: "queued",
      import_note: null,
      error_message: null,
    });
  } catch (error) {
    try {
      fs.rmSync(target, { force: true });
    } catch {
      /* ignore */
    }
    cleanupWork(project.id);
    throw error;
  }

  // The media is now a normal local source, so the standard pipeline runs.
  return processProjectJob(jobId);
}

export async function processProjectJob(jobId: string) {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as
    | { id: string; project_id: string; user_id: string }
    | undefined;
  if (!job) throw new Error("Job not found.");
  const project = getProject(job.project_id);
  if (!project) throw new Error("Project not found.");

  const ctx: JobContext = {
    jobId,
    stage: (stage, progress) => {
      jobUpdate(jobId, { stage, progress: Math.max(0, Math.min(99, Math.round(progress))) });
    },
  };

  projectUpdate(project.id, { status: "processing", error_message: null });
  ctx.stage("analyzing", 5);

  try {
    const source = resolveKey(project.original_video_key!);
    if (!fs.existsSync(source)) {
      if (project.source_media_url) {
        // An official platform API handed us a temporary, authorised download URL.
        ctx.stage("downloading", 3);
        ensureParent(source);
        const { importVideoUrl } = await import("./import-video");
        try {
          await importVideoUrl(project.source_media_url, source);
        } catch (error) {
          projectUpdate(project.id, { source_media_url: null });
          throw error;
        }
        projectUpdate(project.id, { source_media_url: null });
        project.source_media_url = null;
      } else if (project.source_type === "url" && project.source_url) {
        ctx.stage("downloading", 3);
        ensureParent(source);
        const { importVideoUrl } = await import("./import-video");
        await importVideoUrl(project.source_url, source);
      }
    }
    if (!fs.existsSync(source)) {
      throw new Error(
        "No media file is available for this link yet. Attach a video file you own or are authorised to use, then retry.",
      );
    }

    const info = await probe(source);
    if (info.duration > 3 * 60 * 60) {
      throw new Error("Videos longer than 3 hours are not supported in this environment.");
    }
    if (!project.duration) {
      projectUpdate(project.id, {
        duration: info.duration,
        width: info.width,
        height: info.height,
        file_size: info.size,
      });
      project.duration = info.duration;
    }
    // Validate/clamp the requested analysis range against the real duration.
    let analysisStart = project.analysis_start;
    let analysisEnd = project.analysis_end;
    if (analysisStart !== null && analysisStart !== undefined) {
      analysisStart = Math.max(0, Math.min(analysisStart, info.duration));
    }
    if (analysisEnd !== null && analysisEnd !== undefined) {
      analysisEnd = Math.max(0, Math.min(analysisEnd, info.duration));
    }
    if (analysisStart !== null && analysisEnd !== null && analysisStart >= analysisEnd) {
      analysisStart = 0;
      analysisEnd = info.duration;
    }
    if (analysisStart !== null || analysisEnd !== null) {
      projectUpdate(project.id, {
        analysis_start: analysisStart,
        analysis_end: analysisEnd,
      });
      project.analysis_start = analysisStart;
      project.analysis_end = analysisEnd;
    }
    if (!project.thumbnail_key) {
      const thumbKey = keys.projectThumb(project.user_id, project.id);
      const thumbPath = resolveKey(thumbKey);
      ensureParent(thumbPath);
      await makeThumbnail(source, Math.min(3, info.duration / 5), thumbPath);
      projectUpdate(project.id, { thumbnail_key: thumbKey });
    }

    let transcript = latestTranscript(project.id);
    if (!transcript) {
      if (!info.hasAudio) {
        throw new Error("This video has no audio track, so no speech can be analysed.");
      }
      ctx.stage("transcribing", 15);
      const audioPath = workPath(project.id, "audio.flac");
      const rangeStart = project.analysis_start ?? 0;
      const rangeDuration =
        project.analysis_start !== null && project.analysis_end !== null
          ? project.analysis_end - project.analysis_start
          : info.duration;
      await extractAudio(source, audioPath, rangeStart, rangeDuration);
      transcript = await transcribe(audioPath, rangeDuration, path.dirname(audioPath), rangeStart);
      saveTranscript(project.id, transcript);
      removeKey(keys.work(project.id, "audio.flac"));
      ctx.stage("transcribing", 40);
    } else {
      ctx.stage("transcribing", 40);
    }

    // AI-prompt driven flow: analyse the whole video and surface candidates for
    // review instead of auto-rendering clips. Triggered when a prompt was
    // supplied at creation time.
    if (project.ai_prompt) {
      ctx.stage("finding_moments", 50);
      let raw: Record<string, unknown> = {};
      try { raw = project.ai_settings ? JSON.parse(project.ai_settings) : {}; } catch { raw = {}; }
      const aspect = (raw.aspectRatio as string) || project.aspect_ratio || "9:16";
      const minDur =
        project.min_clip_duration ?? (raw.minClipDuration as number | undefined) ?? (raw.customMin as number | undefined);
      const maxDur =
        project.max_clip_duration ?? (raw.maxClipDuration as number | undefined) ?? (raw.customMax as number | undefined);
      const aiSettings: AiSettings = {
        prompt: project.ai_prompt,
        durationRange:
          minDur || maxDur
            ? "custom"
            : (((raw.durationRange as string) || project.clip_length || "30-60") as AiSettings["durationRange"]),
        customMin: minDur ?? undefined,
        customMax: maxDur ?? undefined,
        clipCount: (raw.clipCount as number | "all") || project.clip_count || 5,
        selectionPreference: (raw.selectionPreference as AiSettings["selectionPreference"]) || "balanced",
        aspectRatio: aspect as AiSettings["aspectRatio"],
        quickCategories: Array.isArray(raw.quickCategories) ? (raw.quickCategories as string[]) : [],
      };
      const analysisId = uid();
      db.prepare(
        "INSERT INTO ai_analyses (id, project_id, user_id, prompt, settings, status, stage, progress, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', 'queued', 0, ?, ?)",
      ).run(analysisId, project.id, project.user_id, project.ai_prompt, JSON.stringify(aiSettings), now(), now());
      const { enqueueJob } = await import("./queue");
      enqueueJob({ type: "ai_analyze", userId: project.user_id, projectId: project.id, analysisId });
      projectUpdate(project.id, { transcript_mode: "llm", status: "completed", error_message: null });
      jobUpdate(jobId, { stage: "completed", progress: 100, status: "completed" });
      cleanupWork(project.id);
      return { clips: 0, engine: "llm", analysisId };
    }

    const userPlan = planFor(
      (db.prepare("SELECT plan FROM users WHERE id = ?").get(project.user_id) as { plan?: string })
        ?.plan,
    );
    const requestedCount = Math.min(Math.max(1, project.clip_count || 5), userPlan.maxClips);

    ctx.stage("finding_moments", 50);
    const detection = await detectMoments({
      transcript,
      duration: info.duration,
      count: requestedCount,
      lengthId: project.clip_length,
      minClipDuration: project.min_clip_duration,
      maxClipDuration: project.max_clip_duration,
    });
    if (!detection.candidates.length) {
      throw new Error("No suitable moments were found in this video.");
    }
    projectUpdate(project.id, { transcript_mode: detection.engine });
    ctx.stage("finding_moments", 60);

    // Price the whole batch with the central Credit Engine before any clip is
    // rendered. One reservation is held atomically and settled with the real
    // cost of the clips that succeed; failed clips are refunded proportionally.
    const planId = userPlan.id;
    const quality = planId === "free" ? "standard" : "high";
    const resolution = planId === "free" ? 720 : 1080;
    const generationFeatures = defaultGenerationFeatures(planId);
    const clipCosts: number[] = [];
    for (const candidate of detection.candidates) {
      const est = estimateGeneration({
        durationSec: Math.max(1, candidate.end - candidate.start),
        quality,
        resolution,
        features: generationFeatures,
        planId,
      });
      clipCosts.push(est.ok ? est.total : 0);
    }
    const reservationTotal = clipCosts.reduce((sum, n) => sum + n, 0);
    let creditReservationId: string | null = null;
    if (reservationTotal > 0) {
      const existingRes = db
        .prepare("SELECT id FROM credit_reservations WHERE idempotency_key = ?")
        .get(`project:${project.id}:job:${jobId}`) as { id: string } | undefined;
      if (existingRes) {
        creditReservationId = existingRes.id;
      } else {
        const res = reserveCredits({
          userId: project.user_id,
          amount: reservationTotal,
          idempotencyKey: `project:${project.id}:job:${jobId}`,
          description: `Generate ${detection.candidates.length} clip(s) from “${project.title}”`,
          feature: "clip_generation",
          projectId: project.id,
          breakdown: {
            quality,
            resolution,
            clips: detection.candidates.map((c, i) => ({
              start: c.start,
              end: c.end,
              credits: clipCosts[i],
            })),
          },
        });
        if (!res.ok) {
          throw new Error(
            `${res.message} This batch needs ${res.required} credits and you have ${res.available}. ${res.shortfall} credits short.`,
          );
        }
        creditReservationId = res.reservation.id;
        projectUpdate(project.id, { charged: 1, credit_reservation_id: creditReservationId });
        project.charged = 1;
      }
    }

    db.prepare("DELETE FROM clips WHERE project_id = ?").run(project.id);

    let rendered = 0;
    let failed = 0;
    let lastError = "";
    let capturedCredits = 0;
    const total = detection.candidates.length;

    for (let i = 0; i < detection.candidates.length; i += 1) {
      const candidate = detection.candidates[i];
      const clipId = uid();
      const clipSettings: ClipSettings = {
        aspectRatio: project.aspect_ratio,
        captionPreset: project.caption_preset,
        resolution: userPlan.maxExportHeight >= 1080 ? 1080 : 720,
      };
      db.prepare(
        `INSERT INTO clips (id, project_id, user_id, title, description, start_time, end_time, duration, transcript, engagement_score, reason, status, settings, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'rendering', ?, ?, ?)`,
      ).run(
        clipId,
        project.id,
        project.user_id,
        candidate.title,
        candidate.description,
        candidate.start,
        candidate.end,
        Math.round((candidate.end - candidate.start) * 100) / 100,
        transcriptTextForRange(transcript, candidate.start, candidate.end),
        candidate.score,
        candidate.reason,
        JSON.stringify(clipSettings),
        now(),
        now(),
      );

      const base = 60;
      const span = 35;
      try {
        await renderClipRow(clipId, {
          onProgress: (fraction) => {
            ctx.stage("rendering", base + (span * (i + fraction)) / total);
          },
        });
        rendered += 1;
        capturedCredits += clipCosts[i] ?? 0;
      } catch (error) {
        failed += 1;
        lastError = error instanceof Error ? error.message : "Rendering failed.";
        db.prepare("UPDATE clips SET status = 'failed', updated_at = ? WHERE id = ?").run(
          now(),
          clipId,
        );
      }
    }

    if (!rendered) {
      throw new Error(`Clip rendering failed for every moment. ${lastError}`);
    }

    if (creditReservationId) {
      const policy = getCreditConfig().refundPolicy.partialSuccess;
      const captured = policy === "none" ? reservationTotal : capturedCredits;
      settleReservation(
        creditReservationId,
        captured,
        `Generated ${rendered} clip(s) from “${project.title}”`,
      );
      projectUpdate(project.id, { credit_reservation_id: null, credit_captured: captured });
    }

    cleanupWork(project.id);
    jobUpdate(jobId, { stage: "completed", progress: 100, status: "completed" });
    projectUpdate(project.id, {
      status: "completed",
      error_message: failed ? `${failed} clip(s) could not be rendered: ${lastError}` : null,
    });
    return { clips: rendered, engine: detection.engine, fallbackReason: detection.fallbackReason };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Processing failed.";
    cleanupWork(project.id);
    // Failed jobs that produced no usable clip get their reservation back.
    const held = db
      .prepare("SELECT credit_reservation_id FROM projects WHERE id = ?")
      .get(project.id) as { credit_reservation_id: string | null } | undefined;
    if (held?.credit_reservation_id) {
      releaseReservation(held.credit_reservation_id, `Generation failed — credits refunded: “${project.title}”`);
      projectUpdate(project.id, { credit_reservation_id: null, charged: 0, credit_captured: 0 });
      project.charged = 0;
    }
    projectUpdate(project.id, { status: "failed", error_message: message });
    jobUpdate(jobId, { status: "failed", error_message: message, stage: "failed" });
    throw error;
  }
}

export async function processRenderJob(jobId: string) {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as
    | { id: string; clip_id: string | null }
    | undefined;
  if (!job?.clip_id) throw new Error("Render job is missing its clip.");
  const clip = getClip(job.clip_id);
  if (!clip) throw new Error("Clip not found.");

  jobUpdate(jobId, { stage: "rendering", progress: 10 });
  db.prepare("UPDATE clips SET status = 'rendering', updated_at = ? WHERE id = ?").run(
    now(),
    clip.id,
  );
  try {
    await renderClipRow(clip.id, {
      onProgress: (fraction) => {
        jobUpdate(jobId, { progress: Math.min(95, Math.round(10 + fraction * 85)) });
      },
    });
    // Capture this clip's credit hold on success (idempotent if already settled).
    settleClipHold(clip.id, true);
    jobUpdate(jobId, { status: "completed", stage: "completed", progress: 100 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Rendering failed.";
    // Eligible failure: release this clip's hold and refund the credits.
    settleClipHold(clip.id, false, `Clip render failed — credits refunded`);
    db.prepare("UPDATE clips SET status = 'ready', updated_at = ? WHERE id = ?").run(now(), clip.id);
    jobUpdate(jobId, { status: "failed", stage: "failed", error_message: message });
    throw error;
  }
}

export async function processAiAnalysisJob(jobId: string) {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as
    | { id: string; project_id: string | null; user_id: string; analysis_id: string | null }
    | undefined;
  if (!job?.analysis_id) throw new Error("AI analysis job is missing its analysis.");
  const analysis = db
    .prepare("SELECT * FROM ai_analyses WHERE id = ?")
    .get(job.analysis_id) as
    | { id: string; project_id: string; user_id: string; prompt: string; settings: string }
    | undefined;
  if (!analysis) throw new Error("Analysis not found.");
  const project = getProject(analysis.project_id);
  if (!project) throw new Error("Project not found.");

  const ctx = {
    jobId,
    stage: (stage: string, progress: number) => {
      jobUpdate(jobId, { stage, progress: Math.max(0, Math.min(99, Math.round(progress))) });
      db.prepare("UPDATE ai_analyses SET stage = ?, progress = ?, updated_at = ? WHERE id = ?").run(
        stage,
        Math.max(0, Math.min(99, Math.round(progress))),
        now(),
        analysis.id,
      );
    },
  };

  db.prepare("UPDATE ai_analyses SET status = 'processing', stage = 'preparing', progress = 0, updated_at = ? WHERE id = ?").run(
    now(),
    analysis.id,
  );
  jobUpdate(jobId, { stage: "preparing", progress: 0, status: "processing" });

  try {
    const source = resolveKey(project.original_video_key!);
    if (!fs.existsSync(source)) throw new Error("Source video is missing.");
    const info = await probe(source);

    let transcript = latestTranscript(project.id);
    if (!transcript) {
      if (!info.hasAudio) throw new Error("This video has no audio track.");
      ctx.stage("transcribing", 10);
      const audioPath = workPath(project.id, "audio.flac");
      const rangeStart = project.analysis_start ?? 0;
      const rangeDuration =
        project.analysis_start !== null && project.analysis_end !== null
          ? project.analysis_end - project.analysis_start
          : info.duration;
      await extractAudio(source, audioPath, rangeStart, rangeDuration);
      transcript = await transcribe(audioPath, rangeDuration, path.dirname(audioPath), rangeStart);
      saveTranscript(project.id, transcript);
      removeKey(keys.work(project.id, "audio.flac"));
    }

    const settings = JSON.parse(analysis.settings) as AiSettings;
    settings.prompt = analysis.prompt;

    // Filter transcript to the requested analysis range (if any).
    let filteredTranscript = transcript;
    if (project.analysis_start !== null || project.analysis_end !== null) {
      const rs = project.analysis_start ?? 0;
      const re = project.analysis_end ?? info.duration;
      filteredTranscript = {
        ...transcript,
        segments: filterSegmentsToRange(transcript.segments, rs, re),
      };
    }

    ctx.stage("analysing_segments", 25);
    const result = await runAiAnalysis({
      transcript: filteredTranscript,
      duration: info.duration,
      settings,
      onProgress: (stage, progress) => ctx.stage(stage, progress),
    });

    // clear old candidates
    db.prepare("DELETE FROM ai_candidates WHERE analysis_id = ?").run(analysis.id);
    saveAnalysis({ analysisId: analysis.id, candidates: result.candidates });

    db.prepare(
      "UPDATE ai_analyses SET status = 'completed', stage = 'completed', progress = 100, model = ?, token_usage = ?, cost_estimate = ?, updated_at = ? WHERE id = ?",
    ).run(result.model, result.tokenUsage, result.costEstimate, now(), analysis.id);
    jobUpdate(jobId, { status: "completed", stage: "completed", progress: 100 });
    return { candidates: result.candidates.length, model: result.model };
  } catch (error) {
    const message = error instanceof Error ? error.message : "AI analysis failed.";
    db.prepare(
      "UPDATE ai_analyses SET status = 'failed', stage = 'failed', error_message = ?, updated_at = ? WHERE id = ?",
    ).run(message, now(), analysis.id);
    jobUpdate(jobId, { status: "failed", stage: "failed", error_message: message });
    throw error;
  }
}

export { saveTranscript, latestTranscript, lengthRange, transcriptTextForRange, getPreset };
