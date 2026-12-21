import fs from "node:fs";
import path from "node:path";
import { getDb, now, uid } from "./db";
import { config, planFor } from "./config";
import { FEATURE_KEYS, isFeatureEnabled } from "./feature-flags";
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
  analyzeAudio,
  extractAudio,
  makeThumbnail,
  outputSize,
  probe,
  renderClip,
  resolveCaptionFontFamily,
  type AudioAnalysis,
  type MediaInfo,
} from "./ffmpeg";
import { cropPathForRender } from "./reframe";
import { buildAss, getPreset, type AssOptions } from "./subtitles";
import { detectMoments, lengthRange, transcriptTextForRange, type DetectionResult } from "./moments";
import { runAiAnalysis, saveAnalysis, filterSegmentsToRange, type AiSettings } from "./ai-agent";
import { cleanupWork, ensureParent, keys, removeKey, resolveKey, workPath } from "./storage";
import { loadTranscriptPayload, normalizeLanguageCode, parseManualTranscript, transcribe, wordsForPayload } from "./transcribe";
import {
  JobCancelledError,
  cacheGet,
  cacheSet,
  cleanupExpiredWork,
  hashConfig,
  logStage,
  mapLimit,
  sha256Hex,
  videoFingerprint,
} from "./perf";
import type { ClipRow, ClipSettings, ProjectRow, TranscriptPayload, Word } from "./types";

type StageDetail = {
  detail?: string | null;
  etaSeconds?: number | null;
};

export type JobContext = {
  jobId: string;
  stage: (stage: string, progress: number, detailOrOpts?: string | null | StageDetail, etaSeconds?: number | null) => void;
  shouldCancel: () => boolean;
  checkCancel: () => void;
};

/** Job context backed by the database. Cancellation is checked at most twice a second. */
class JobContextImpl implements JobContext {
  private lastCancelCheck = 0;
  private cancelRequested = false;
  constructor(public jobId: string) {}

  stage(stage: string, progress: number, detailOrOpts?: string | null | StageDetail, etaSeconds?: number | null) {
    const opts: StageDetail =
      typeof detailOrOpts === "string" || detailOrOpts === null || detailOrOpts === undefined
        ? { detail: detailOrOpts ?? null, etaSeconds }
        : detailOrOpts;
    jobUpdate(this.jobId, {
      stage,
      progress: Math.max(0, Math.min(99, Math.round(progress))),
      detail: opts.detail ?? null,
      eta_seconds: opts.etaSeconds ?? null,
      heartbeat_at: now(),
    });
  }

  shouldCancel(): boolean {
    const t = Date.now();
    if (t - this.lastCancelCheck < 500) return this.cancelRequested;
    this.lastCancelCheck = t;
    try {
      const row = getDb().prepare("SELECT cancel_requested FROM processing_jobs WHERE id = ?").get(this.jobId) as
        | { cancel_requested?: number }
        | undefined;
      this.cancelRequested = Boolean(row?.cancel_requested);
    } catch {
      /* keep previous answer */
    }
    return this.cancelRequested;
  }

  checkCancel() {
    if (this.shouldCancel()) throw new JobCancelledError();
  }
}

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

function transcriptionLanguageFor(project: ProjectRow): string | undefined {
  try {
    const raw = project.ai_settings ? (JSON.parse(project.ai_settings) as Record<string, unknown>) : {};
    const lang = (raw.language ?? {}) as Record<string, unknown>;
    if (lang.preserveOriginalLanguage !== false) return undefined;
    const cap = String(lang.captionLanguage ?? "auto").trim();
    return normalizeLanguageCode(cap);
  } catch {
    return undefined;
  }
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

export function effectiveSettings(project: ProjectRow, clip: ClipRow): ClipSettings {
  const user = getUserSettings(clip.user_id);
  const plan = planFor(
    (getDb().prepare("SELECT plan FROM users WHERE id = ?").get(clip.user_id) as { plan?: string } | undefined)?.plan,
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
    reframeLock: stored.reframeLock,
    reframeKeyframes: stored.reframeKeyframes,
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

export type RenderClipRowOptions = {
  onProgress?: (fraction: number) => void;
  /** Reused media info for the source, avoids probing the source per clip. */
  info?: MediaInfo;
  /** Reused transcript; undefined loads it from the database. */
  transcript?: TranscriptPayload | null;
  /** Precomputed word timings from the reused transcript. */
  words?: Word[];
  cancelCheck?: () => boolean;
};

/** Renders one clip (used for the initial pipeline and for editor re-renders). */
export async function renderClipRow(
  clipId: string,
  opts: RenderClipRowOptions = {},
): Promise<{ videoKey: string; thumbnailKey: string; warnings: string[] }> {
  const clip = getClip(clipId);
  if (!clip) throw new Error("Clip not found.");
  const project = getProject(clip.project_id);
  if (!project || !project.original_video_key) throw new Error("The source video is missing.");
  const source = resolveKey(project.original_video_key);
  if (!fs.existsSync(source)) throw new Error("The source video file no longer exists.");

  const settings = effectiveSettings(project, clip);
  const transcript = opts.transcript !== undefined ? opts.transcript : latestTranscript(project.id);
  // Reuse the pipeline's media info; only probe when it is not available.
  let info = opts.info;
  if (!info || !info.duration || !info.width || !info.height) {
    info = await probe(source);
  }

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

  // Recompose from cached raw tracking with the current settings, so the
  // inline render uses the same crop path as the preview.
  const cropPath = cropPathForRender(clip, settings);

  const words = opts.words ?? (transcript ? wordsForPayload(transcript) : []);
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
    fontFamily: resolveCaptionFontFamily(getPreset(settings.captionPreset ?? "bold").font).family,
  };
  const assPath = workPath(clip.id, `captions-${Date.now()}.ass`);
  fs.writeFileSync(assPath, buildAss(captionOpts), "utf8");

  const watermarkPath =
    settings.watermark && settings.watermarkKey && fs.existsSync(resolveKey(settings.watermarkKey))
      ? resolveKey(settings.watermarkKey)
      : undefined;

  const tmpOutput = workPath(clip.id, `render-${Date.now()}.mp4`);
  const render = await renderClip({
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
    cancelCheck: opts.cancelCheck,
  });

  const probeOut = await probe(tmpOutput);
  if (!probeOut.duration || probeOut.duration < 0.5) {
    throw new Error("The rendered clip is empty; rendering was rejected.");
  }

  const videoKey = keys.clipVideo(clip.user_id, clip.id);
  const finalPath = resolveKey(videoKey);
  ensureParent(finalPath);
  fs.renameSync(tmpOutput, finalPath);

  // Generate the thumbnail from the rendered clip while the output is hot.
  const thumbnailKey = keys.clipThumb(clip.user_id, clip.id);
  const thumbPath = resolveKey(thumbnailKey);
  ensureParent(thumbPath);
  await makeThumbnail(finalPath, Math.min(2, probeOut.duration / 2), thumbPath);

  getDb()
    .prepare("UPDATE clips SET video_key = ?, thumbnail_key = ?, status = 'rendered', settings = ?, updated_at = ? WHERE id = ?")
    .run(videoKey, thumbnailKey, JSON.stringify({ ...settings, trimStart, trimEnd }), now(), clip.id);

  // Remove temporary artifacts for this clip.
  for (const dir of [path.dirname(tmpOutput), path.dirname(assPath)]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  return { videoKey, thumbnailKey, warnings: render.warnings };
}

function fmtMb(bytes: number) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Removes the extracted audio once transcription and audio analysis are done. */
function removeExtractedAudio(projectId: string) {
  const dir = path.join(resolveKey(keys.work(projectId, "audio.flac")), "..");
  try {
    for (const name of fs.readdirSync(dir)) {
      if (/^audio(-part-\d+)?\.flac$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
    }
  } catch {
    /* ignore */
  }
}

function shiftAudioAnalysis(analysis: AudioAnalysis, offset: number): AudioAnalysis {
  if (!offset) return analysis;
  return {
    ...analysis,
    start: analysis.start + offset,
    silence: analysis.silence.map((s) => ({ ...s, start: s.start + offset, end: s.end + offset })),
    windows: analysis.windows.map((w) => ({ ...w, start: w.start + offset, end: w.end + offset })),
  };
}

/**
 * Downloads a connected-cloud source (currently Google Drive) into local
 * storage, verifies it with FFprobe, then hands the same project to the normal
 * clipping pipeline. The browser can close while this runs.
 */
export async function processImportJob(jobId: string) {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as
    | { id: string; project_id: string | null; user_id: string; status?: string }
    | undefined;
  if (!job?.project_id) throw new Error("Import job is missing its project.");
  if (job.status === "completed" || job.status === "cancelled") return { skipped: true };
  const project = getProject(job.project_id);
  if (!project) throw new Error("Project not found.");
  if (!project.original_video_key) throw new Error("This import has no storage key.");
  if (project.platform !== "google-drive" || !project.source_video_id) {
    throw new Error("This import source is not supported by the import job.");
  }

  const ctx = new JobContextImpl(jobId);
  const target = resolveKey(project.original_video_key);
  ensureParent(target);
  const started = Date.now();

  try {
    ctx.stage("importing", 2, "Requesting the file from Google Drive", null);
    const { downloadDriveFile } = await import("./google-drive");
    const { bytes } = await downloadDriveFile(project.user_id, project.source_video_id, target, {
      shouldCancel: () => ctx.shouldCancel(),
      onProgress: (got, total) => {
        const frac = total ? Math.min(1, got / total) : Math.min(0.95, got / (200 * 1024 * 1024));
        ctx.stage("importing", Math.round(2 + frac * 38), `Downloading ${fmtMb(got)}${total ? ` of ${fmtMb(total)}` : ""}`, null);
      },
    });
    logStage(jobId, "drive_download", Date.now() - started, `bytes=${bytes}`);

    ctx.stage("verifying_file", 44, "Checking the downloaded video", null);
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
    if (error instanceof JobCancelledError || ctx.shouldCancel()) {
      projectUpdate(project.id, { status: "failed", error_message: "Processing cancelled by the user." });
      jobUpdate(jobId, { status: "cancelled", stage: "cancelled", detail: "Cancelled", updated_at: now() });
      throw new JobCancelledError();
    }
    throw error;
  }

  // The media is now a normal local source, so the standard pipeline runs.
  return processProjectJob(jobId);
}

async function ensureSourceFile(project: ProjectRow, source: string, ctx: JobContext) {
  if (fs.existsSync(source)) return;
  const onProgress = (bytes: number, totalBytes: number | null) => {
    const frac = totalBytes ? Math.min(1, bytes / totalBytes) : Math.min(0.9, bytes / (100 * 1024 * 1024));
    ctx.stage("downloading", Math.round(3 + frac * 9), `Downloading ${fmtMb(bytes)}${totalBytes ? ` of ${fmtMb(totalBytes)}` : ""}`, null);
  };
  const shouldCancel = () => ctx.shouldCancel();
  if (project.source_media_url) {
    // An official platform API handed us a temporary, authorised download URL.
    ctx.stage("downloading", 3, "Starting video download", null);
    ensureParent(source);
    const { importVideoUrl } = await import("./import-video");
    try {
      await importVideoUrl(project.source_media_url, source, { onProgress, shouldCancel });
    } catch (error) {
      if (error instanceof JobCancelledError) throw error;
      // An expired signed URL cannot be retried: clear it so the user sees the real error.
      const message = error instanceof Error ? error.message : "The download failed.";
      if (/expired|403|401|410/i.test(message)) projectUpdate(project.id, { source_media_url: null });
      throw error;
    }
    projectUpdate(project.id, { source_media_url: null });
    project.source_media_url = null;
  } else if (project.source_type === "url" && project.source_url) {
    ctx.stage("downloading", 3, "Starting video download", null);
    ensureParent(source);
    const { importVideoUrl } = await import("./import-video");
    await importVideoUrl(project.source_url, source, { onProgress, shouldCancel });
  }
}

export async function processProjectJob(jobId: string) {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as
    | { id: string; project_id: string; user_id: string; status?: string }
    | undefined;
  if (!job) throw new Error("Job not found.");
  // Idempotent: a job that already finished is never run twice.
  if (job.status === "completed" || job.status === "cancelled") return { skipped: true };
  const project = getProject(job.project_id);
  if (!project) throw new Error("Project not found.");

  const ctx = new JobContextImpl(jobId);
  cleanupExpiredWork();
  projectUpdate(project.id, { status: "processing", error_message: null });
  ctx.stage("analyzing", 5, "Preparing video", null);
  let ownJob = false;

  try {
    // Imported links have no uploaded source yet; the worker downloads into
    // the standard source path, so derive and save that key first.
    const sourceKey = project.original_video_key || keys.source(project.user_id, project.id, ".mp4");
    if (!project.original_video_key) {
      projectUpdate(project.id, { original_video_key: sourceKey });
      project.original_video_key = sourceKey;
    }
    const source = resolveKey(sourceKey);
    await ensureSourceFile(project, source, ctx);
    ctx.checkCancel();
    if (!fs.existsSync(source)) {
      throw new Error(
        "No media file is available for this link yet. Attach a video file you own or are authorised to use, then retry.",
      );
    }

    // ---- Metadata / probe -------------------------------------------------
    let t = Date.now();
    const info = await probe(source);
    logStage(jobId, "probe", Date.now() - t);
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
    if (!project.width) project.width = info.width;
    if (!project.height) project.height = info.height;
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
      projectUpdate(project.id, { analysis_start: analysisStart, analysis_end: analysisEnd });
      project.analysis_start = analysisStart;
      project.analysis_end = analysisEnd;
    }

    // ---- Fingerprint and analysis cache keys ------------------------------
    const fingerprint = videoFingerprint(source);
    const rangeStart = project.analysis_start ?? 0;
    const rangeDuration =
      project.analysis_start !== null && project.analysis_end !== null
        ? project.analysis_end - project.analysis_start
        : info.duration;
    const rangeKey = { start: Math.round(rangeStart * 100) / 100, duration: Math.round(rangeDuration * 100) / 100 };
    const transcriptCacheCfg = hashConfig({
      v: 2,
      provider: config.transcriptionProvider === "groq" ? "groq" : config.transcriptionProvider === "custom" ? "custom" : "openai",
      model: config.transcriptionModel,
      ...rangeKey,
    });
    const audioCacheCfg = hashConfig({ v: 1, windowSec: 1, silenceThresholdDb: -40, sampleRate: 8000, ...rangeKey });

    // ---- Thumbnail (independent) runs in parallel with audio analysis -----
    let thumbnailError: unknown = null;
    const thumbPromise = (async () => {
      if (project.thumbnail_key && fs.existsSync(resolveKey(project.thumbnail_key))) return;
      const thumbKey = keys.projectThumb(project.user_id, project.id);
      const thumbPath = resolveKey(thumbKey);
      ensureParent(thumbPath);
      await makeThumbnail(source, Math.min(3, info.duration / 5), thumbPath);
      projectUpdate(project.id, { thumbnail_key: thumbKey });
      project.thumbnail_key = thumbKey;
    })().catch((error) => {
      thumbnailError = error;
    });

    // ---- Transcript + audio intelligence ----------------------------------
    ctx.stage("analyzing", 8, "Checking reusable analysis", null);
    let transcript = latestTranscript(project.id);
    let transcriptFromCache = false;
    if (!transcript) {
      const cached = cacheGet<TranscriptPayload>("transcript", fingerprint, transcriptCacheCfg);
      if (cached) {
        transcript = cached;
        saveTranscript(project.id, transcript);
        transcriptFromCache = true;
      }
    }
    const cachedAudio = cacheGet<AudioAnalysis>("audio", fingerprint, audioCacheCfg);
    const needsTranscript = !transcript;
    const aiPromptFlow = Boolean(project.ai_prompt && isFeatureEnabled(FEATURE_KEYS.aiAgent, project.user_id));
    const needsAudio = !aiPromptFlow && info.hasAudio && !cachedAudio;

    if (needsTranscript && !info.hasAudio) {
      throw new Error("This video has no audio track, so no speech can be analysed.");
    }

    let audioAnalysis: AudioAnalysis | undefined = cachedAudio ? shiftAudioAnalysis(cachedAudio, rangeStart) : undefined;
    if (cachedAudio) logStage(jobId, "audio_cache", 0, "hit");

    if (needsTranscript || needsAudio) {
      ctx.checkCancel();
      ctx.stage("extracting_audio", 10, "Extracting audio", null);
      const audioPath = workPath(project.id, "audio.flac");
      t = Date.now();
      let audioReady = false;
      try {
        await extractAudio(source, audioPath, rangeStart, rangeDuration);
        audioReady = true;
        logStage(jobId, "extract_audio", Date.now() - t, `range=${rangeDuration.toFixed(1)}s`);
      } catch (error) {
        if (needsTranscript) throw error;
        // Audio intelligence is optional for audio extraction failures.
      }

      let transcribePromise: Promise<TranscriptPayload | null> = Promise.resolve(transcript);
      let audioPromise: Promise<AudioAnalysis | null> = Promise.resolve(audioAnalysis ?? null);
      if (needsTranscript && audioReady) {
        if (transcriptFromCache) {
          ctx.stage("transcribing", 40, "Reused transcript from a previous analysis", null);
        } else {
          ctx.stage("transcribing", 12, "Transcribing speech", null);
        }
        const tTranscribe = Date.now();
        transcribePromise = transcribe(audioPath, rangeDuration, path.dirname(audioPath), rangeStart, project.user_id, {
          onProgress: (done, total) =>
            ctx.stage("transcribing", Math.round(12 + (28 * done) / Math.max(1, total)), `Transcribing your video. ${done} of ${total} audio sections completed.`, null),
          shouldCancel: () => ctx.shouldCancel(),
          language: transcriptionLanguageFor(project),
        }).then((payload) => {
          logStage(jobId, "transcribe", Date.now() - tTranscribe, `chunks=${Math.ceil(rangeDuration / config.transcribeChunkSeconds)}`);
          saveTranscript(project.id, payload);
          cacheSet("transcript", fingerprint, transcriptCacheCfg, payload);
          return payload;
        });
      }
      if (needsAudio && audioReady) {
        if (!needsTranscript) ctx.stage("analyzing_audio", 25, "Analysing audio features", null);
        const tAudio = Date.now();
        audioPromise = analyzeAudio(audioPath, 0, rangeDuration, { audioOnlyDuration: rangeDuration })
          .then((relative) => {
            logStage(jobId, "analyze_audio", Date.now() - tAudio, `range=${rangeDuration.toFixed(1)}s`);
            cacheSet("audio", fingerprint, audioCacheCfg, relative);
            return shiftAudioAnalysis(relative, rangeStart);
          })
          .catch(() => null);
      }

      // Transcription and audio feature extraction run at the same time.
      const [transcriptResult, audioResult] = await Promise.allSettled([transcribePromise, audioPromise]);
      if (needsTranscript && transcriptResult.status === "rejected") throw transcriptResult.reason;
      if (transcriptResult.status === "fulfilled" && transcriptResult.value) transcript = transcriptResult.value;
      if (needsAudio && audioResult.status === "fulfilled") audioAnalysis = audioResult.value ?? undefined;
      removeExtractedAudio(project.id);
    }
    await thumbPromise;
    if (thumbnailError) console.error(`[clipflow] thumbnail failed for ${project.id}:`, thumbnailError);

    if (!transcript) throw new Error("The transcript is missing.");
    ctx.stage("transcribing", 44, "Speech analysis complete", null);

    // AI-prompt driven flow: analyse the whole video and surface candidates for
    // review instead of auto-rendering clips. Triggered when a prompt was
    // supplied at creation time.
    if (project.ai_prompt && isFeatureEnabled(FEATURE_KEYS.aiAgent, project.user_id)) {
      ctx.stage("finding_moments", 50, "Starting AI moment analysis", null);
      let raw: Record<string, unknown> = {};
      try {
        raw = project.ai_settings ? JSON.parse(project.ai_settings) : {};
      } catch {
        raw = {};
      }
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
      jobUpdate(jobId, { stage: "completed", progress: 100, status: "completed" as string, detail: null, eta_seconds: null });
      cleanupWork(project.id);
      return { clips: 0, engine: "llm", analysisId };
    }

    const userPlan = planFor(
      (db.prepare("SELECT plan FROM users WHERE id = ?").get(project.user_id) as { plan?: string } | undefined)?.plan,
    );
    const requestedCount = Math.min(Math.max(1, project.clip_count || 5), userPlan.maxClips);

    // ---- Interesting moments (cached by fingerprint + settings) ------------
    ctx.stage("finding_moments", 46, "Finding interesting moments", null);
    const momentsCacheCfg = hashConfig({
      v: 2,
      transcript: sha256Hex(transcript.segments.map((s) => `${s.start.toFixed(2)}|${s.end.toFixed(2)}|${s.text}`).join("\n")),
      count: requestedCount,
      lengthId: project.clip_length,
      minClipDuration: project.min_clip_duration ?? null,
      maxClipDuration: project.max_clip_duration ?? null,
      audio: Boolean(audioAnalysis),
      aiAnalysis: isFeatureEnabled(FEATURE_KEYS.aiAnalysis, project.user_id) && Boolean(config.analysisKey),
      model: config.analysisModel,
      range: rangeKey,
    });
    let detection: DetectionResult | undefined;
    const cachedMoments = cacheGet<DetectionResult>("moments", fingerprint, momentsCacheCfg);
    if (cachedMoments && cachedMoments.candidates.length) {
      detection = cachedMoments;
      logStage(jobId, "moments_cache", 0, "hit");
      ctx.stage("finding_moments", 58, "Reused ranked moments from a previous analysis", null);
    } else {
      t = Date.now();
      detection = await detectMoments({
        transcript,
        duration: info.duration,
        count: requestedCount,
        lengthId: project.clip_length,
        minClipDuration: project.min_clip_duration,
        maxClipDuration: project.max_clip_duration,
        userId: project.user_id,
        audio: audioAnalysis,
        onProgress: (fraction) => ctx.stage("finding_moments", Math.round(48 + fraction * 10), "Ranking candidate moments", null),
        shouldCancel: () => ctx.shouldCancel(),
      });
      logStage(jobId, "detect_moments", Date.now() - t, `engine=${detection.engine} candidates=${detection.candidates.length}`);
      if (detection.candidates.length) cacheSet("moments", fingerprint, momentsCacheCfg, detection);
    }
    if (!detection.candidates.length) {
      throw new Error("No suitable moments were found in this video.");
    }
    projectUpdate(project.id, { transcript_mode: detection.engine });
    ctx.stage("finding_moments", 60, `${detection.candidates.length} candidate moments ready`, null);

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
            clips: detection.candidates.map((c, i) => ({ start: c.start, end: c.end, credits: clipCosts[i] })),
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
    const renderWarnings = new Set<string>();
    let capturedCredits = 0;
    const total = detection.candidates.length;
    const words = wordsForPayload(transcript);
    const renderStarted = Date.now();

    // Clips are inserted first so progress and partial results are visible.
    const work = detection.candidates.map((candidate, i) => {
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
        transcriptTextForRange(transcript!, candidate.start, candidate.end),
        candidate.score,
        candidate.reason,
        JSON.stringify(clipSettings),
        now(),
        now(),
      );
      return { clipId, candidate, index: i };
    });

    await mapLimit(work, config.clipRenderConcurrency, async (item) => {
      const { clipId, index } = item;
      const base = 60;
      const span = 35;
      ctx.checkCancel();
      try {
        const result = await renderClipRow(clipId, {
          info,
          transcript,
          words,
          cancelCheck: () => ctx.shouldCancel(),
          onProgress: (fraction) => {
            ctx.stage("rendering", base + (span * (index + fraction)) / total, `Rendering clip ${index + 1} of ${total}`, null);
          },
        });
        for (const warning of result.warnings) renderWarnings.add(warning);
        rendered += 1;
        capturedCredits += clipCosts[index] ?? 0;
      } catch (error) {
        if (error instanceof JobCancelledError) throw error;
        failed += 1;
        lastError = error instanceof Error ? error.message : "Rendering failed.";
        db.prepare("UPDATE clips SET status = 'failed', updated_at = ? WHERE id = ?").run(now(), clipId);
      }
    });
    logStage(jobId, "render_clips", Date.now() - renderStarted, `clips=${rendered}/${total}`);

    if (!rendered) {
      throw new Error(`Clip rendering failed for every moment. ${lastError}`);
    }

    ctx.stage("finalizing", 96, "Saving results", null);
    if (creditReservationId) {
      const policy = getCreditConfig().refundPolicy.partialSuccess;
      const captured = policy === "none" ? reservationTotal : capturedCredits;
      settleReservation(creditReservationId, captured, `Generated ${rendered} clip(s) from “${project.title}”`);
      projectUpdate(project.id, { credit_reservation_id: null, credit_captured: captured });
    }

    cleanupWork(project.id);
    jobUpdate(jobId, { stage: "completed", progress: 100, status: "completed", detail: null, eta_seconds: null });
    const notes = [...renderWarnings].join(" ");
    projectUpdate(project.id, {
      status: "completed",
      error_message: [failed ? `${failed} clip(s) could not be rendered: ${lastError}` : "", notes]
        .filter(Boolean)
        .join(" ") || null,
    });
    return { clips: rendered, engine: detection.engine, fallbackReason: detection.fallbackReason };
  } catch (error) {
    const cancelled = error instanceof JobCancelledError || ctx.shouldCancel();
    const message = cancelled ? "Processing cancelled by the user." : error instanceof Error ? error.message : "Processing failed.";
    cleanupWork(project.id);
    // Failed or cancelled jobs that produced no usable clip get their reservation back.
    const held = db
      .prepare("SELECT credit_reservation_id FROM projects WHERE id = ?")
      .get(project.id) as { credit_reservation_id: string | null } | undefined;
    if (held?.credit_reservation_id) {
      releaseReservation(held.credit_reservation_id, `Generation failed — credits refunded: “${project.title}”`);
      projectUpdate(project.id, { credit_reservation_id: null, charged: 0, credit_captured: 0 });
      project.charged = 0;
    }
    projectUpdate(project.id, { status: "failed", error_message: message });
    if (cancelled) {
      jobUpdate(jobId, { status: "cancelled", stage: "cancelled", detail: "Cancelled", error_message: "Cancelled by user.", eta_seconds: null });
      throw error instanceof JobCancelledError ? error : new JobCancelledError();
    }
    jobUpdate(jobId, { status: "failed", error_message: message, stage: "failed", detail: null, eta_seconds: null });
    throw error;
  }
}

export async function processRenderJob(jobId: string) {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as
    | { id: string; clip_id: string | null; status?: string }
    | undefined;
  if (!job?.clip_id) throw new Error("Render job is missing its clip.");
  if (job.status === "completed" || job.status === "cancelled") return { skipped: true };
  const clip = getClip(job.clip_id);
  if (!clip) throw new Error("Clip not found.");
  const ctx = new JobContextImpl(jobId);

  ctx.stage("rendering", 10, "Rendering clip", null);
  db.prepare("UPDATE clips SET status = 'rendering', updated_at = ? WHERE id = ?").run(now(), clip.id);
  const started = Date.now();
  try {
    await renderClipRow(clip.id, {
      cancelCheck: () => ctx.shouldCancel(),
      onProgress: (fraction) => {
        ctx.stage("rendering", Math.min(95, Math.round(10 + fraction * 85)), "Rendering clip frames", null);
      },
    });
    ctx.stage("finalizing", 98, "Saving clip", null);
    logStage(jobId, "render_clip", Date.now() - started);
    settleClipHold(clip.id, true);
    jobUpdate(jobId, { status: "completed", stage: "completed", progress: 100, detail: null, eta_seconds: null });
    return { repaired: false, lastError: null, lastErrorTime: null };
  } catch (error) {
    if (error instanceof JobCancelledError || ctx.shouldCancel()) {
      settleClipHold(clip.id, false, `Clip render cancelled — credits refunded`);
      db.prepare("UPDATE clips SET status = 'ready', updated_at = ? WHERE id = ?").run(now(), clip.id);
      jobUpdate(jobId, { status: "cancelled", stage: "cancelled", detail: "Cancelled", error_message: "Cancelled by user." });
      throw error instanceof JobCancelledError ? error : new JobCancelledError();
    }
    const message = error instanceof Error ? error.message : "Rendering failed.";
    // Eligible failure: release this clip's hold and refund the credits.
    settleClipHold(clip.id, false, `Clip render failed — credits refunded`);
    db.prepare("UPDATE clips SET status = 'ready', updated_at = ? WHERE id = ?").run(now(), clip.id);
    jobUpdate(jobId, { status: "failed", stage: "failed", error_message: message, detail: null });
    throw error;
  }
}

export async function processAiAnalysisJob(jobId: string) {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as
    | { id: string; project_id: string | null; user_id: string; analysis_id: string | null; status?: string }
    | undefined;
  if (!job?.analysis_id) throw new Error("AI analysis job is missing its analysis.");
  if (job.status === "completed" || job.status === "cancelled") return { skipped: true };
  const analysis = db.prepare("SELECT * FROM ai_analyses WHERE id = ?").get(job.analysis_id) as
    | { id: string; project_id: string; user_id: string; prompt: string; settings: string }
    | undefined;
  if (!analysis) throw new Error("Analysis not found.");
  const project = getProject(analysis.project_id);
  if (!project) throw new Error("Project not found.");
  if (!isFeatureEnabled(FEATURE_KEYS.aiAgent, analysis.user_id)) {
    throw new Error("AI prompt analysis is turned off.");
  }

  const ctx = new JobContextImpl(jobId);
  const stage = (name: string, progress: number, detail?: string | null) => {
    jobUpdate(jobId, {
      stage: name,
      progress: Math.max(0, Math.min(99, Math.round(progress))),
      detail: detail ?? null,
      heartbeat_at: now(),
    });
    db.prepare("UPDATE ai_analyses SET stage = ?, progress = ?, updated_at = ? WHERE id = ?").run(
      name,
      Math.max(0, Math.min(99, Math.round(progress))),
      now(),
      analysis.id,
    );
  };

  db.prepare("UPDATE ai_analyses SET status = 'processing', stage = 'preparing', progress = 0, updated_at = ? WHERE id = ?").run(
    now(),
    analysis.id,
  );
  jobUpdate(jobId, { stage: "preparing", progress: 0, status: "processing", detail: "Preparing analysis", heartbeat_at: now() });

  try {
    // Imported links have no uploaded source yet; the worker downloads into
    // the standard source path, so derive and save that key first.
    const sourceKey = project.original_video_key || keys.source(project.user_id, project.id, ".mp4");
    if (!project.original_video_key) {
      projectUpdate(project.id, { original_video_key: sourceKey });
      project.original_video_key = sourceKey;
    }
    const source = resolveKey(sourceKey);
    if (!fs.existsSync(source)) throw new Error("Source video is missing.");
    const info = await probe(source);
    const fingerprint = videoFingerprint(source);
    const rangeStart = project.analysis_start ?? 0;
    const rangeDuration =
      project.analysis_start !== null && project.analysis_end !== null
        ? project.analysis_end - project.analysis_start
        : info.duration;
    const rangeKey = { start: Math.round(rangeStart * 100) / 100, duration: Math.round(rangeDuration * 100) / 100 };
    const transcriptCacheCfg = hashConfig({
      v: 2,
      provider: config.transcriptionProvider === "groq" ? "groq" : config.transcriptionProvider === "custom" ? "custom" : "openai",
      model: config.transcriptionModel,
      ...rangeKey,
    });

    let transcript = latestTranscript(project.id);
    if (!transcript) {
      transcript = cacheGet<TranscriptPayload>("transcript", fingerprint, transcriptCacheCfg);
      if (transcript) saveTranscript(project.id, transcript);
    }
    if (!transcript) {
      if (!info.hasAudio) throw new Error("This video has no audio track.");
      stage("transcribing", 10, "Extracting audio");
      const audioPath = workPath(project.id, "audio.flac");
      await extractAudio(source, audioPath, rangeStart, rangeDuration);
      transcript = await transcribe(audioPath, rangeDuration, path.dirname(audioPath), rangeStart, project.user_id, {
        onProgress: (done, total) => stage("transcribing", Math.round(10 + (15 * done) / Math.max(1, total)), `Transcribing your video. ${done} of ${total} audio sections completed.`),
        shouldCancel: () => ctx.shouldCancel(),
        language: transcriptionLanguageFor(project),
      });
      saveTranscript(project.id, transcript);
      cacheSet("transcript", fingerprint, transcriptCacheCfg, transcript);
      removeKey(keys.work(project.id, "audio.flac"));
    }
    ctx.checkCancel();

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

    stage("analysing_segments", 25, "Analysing transcript windows");
    const result = await runAiAnalysis({
      transcript: filteredTranscript,
      duration: info.duration,
      settings,
      onProgress: (name, progress) => stage(name, progress, "Analysing transcript windows"),
    });

    ctx.checkCancel();
    // clear old candidates
    db.prepare("DELETE FROM ai_candidates WHERE analysis_id = ?").run(analysis.id);
    saveAnalysis({ analysisId: analysis.id, candidates: result.candidates });

    db.prepare(
      "UPDATE ai_analyses SET status = 'completed', stage = 'completed', progress = 100, model = ?, token_usage = ?, cost_estimate = ?, updated_at = ? WHERE id = ?",
    ).run(result.model, result.tokenUsage, result.costEstimate, now(), analysis.id);
    jobUpdate(jobId, { status: "completed", stage: "completed", progress: 100, detail: null, eta_seconds: null });
    return { candidates: result.candidates.length, model: result.model };
  } catch (error) {
    const cancelled = error instanceof JobCancelledError || ctx.shouldCancel();
    const message = cancelled ? "Analysis cancelled by the user." : error instanceof Error ? error.message : "AI analysis failed.";
    db.prepare("UPDATE ai_analyses SET status = ?, stage = ?, error_message = ?, updated_at = ? WHERE id = ?").run(
      cancelled ? "failed" : "failed",
      cancelled ? "cancelled" : "failed",
      message,
      now(),
      analysis.id,
    );
    jobUpdate(jobId, {
      status: cancelled ? "cancelled" : "failed",
      stage: cancelled ? "cancelled" : "failed",
      error_message: message,
      detail: null,
    });
    if (cancelled) throw error instanceof JobCancelledError ? error : new JobCancelledError();
    throw error;
  }
}

export { saveTranscript, latestTranscript, lengthRange, transcriptTextForRange, getPreset };
