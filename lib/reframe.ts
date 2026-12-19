import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getDb, now, uid } from "./db";
import { ffmpegPath, outputSize, run as runFfmpeg } from "./ffmpeg";
import { resolveKey, workPath } from "./storage";
import { loadTranscriptPayload, wordsForPayload } from "./transcribe";
import {
  composeReframe,
  cropAtTime,
  keyframesForOutput,
  normalizeComposeSettings,
  parseAspect,
  type CameraPreset,
  type ComposeDiagnostics,
  type ComposeSettings,
  type ComposeWord,
  type CropKeyframe,
  type ManualCropKeyframe,
  type RawTracking,
  type ReframeMode,
  type Sensitivity,
  type SpeakerSegment,
} from "./reframe-compose";
import type { ClipRow, ClipSettings, ProjectRow } from "./types";

export type { CropKeyframe };

const PROJECT_ROOT = path.resolve(process.cwd());
const SCRIPT = path.join(PROJECT_ROOT, "scripts", "face_track.py");
const FACE_MODEL = process.env.FACE_MODEL_PATH || path.join(PROJECT_ROOT, "models", "face_detection_yunet.onnx");
const PERSON_MODEL =
  process.env.PERSON_MODEL_PATH || path.join(PROJECT_ROOT, "models", "person_detection_mediapipe_2023mar.onnx");
const STATUS_TTL_MS = 30_000;

export function pythonPath(): string {
  const fromEnv = process.env.FACE_TRACK_PYTHON;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const venv = path.join(PROJECT_ROOT, ".venv", "bin", "python");
  if (fs.existsSync(venv)) return venv;
  const venv2 = path.join(PROJECT_ROOT, ".venv", "bin", "python3");
  if (fs.existsSync(venv2)) return venv2;
  return "python3";
}

export type FaceTrackingStatus = {
  available: boolean;
  reason: string | null;
  details: Record<string, unknown> | null;
};

let cachedStatus: { at: number; status: FaceTrackingStatus } | null = null;

/** Real availability check: Python packages import and both ONNX models load. */
export function faceTrackingStatus(force = false): FaceTrackingStatus {
  if (!force && cachedStatus && Date.now() - cachedStatus.at < STATUS_TTL_MS) return cachedStatus.status;
  let status: FaceTrackingStatus;
  if (!fs.existsSync(SCRIPT)) {
    status = { available: false, reason: "Tracking script scripts/face_track.py is missing.", details: null };
  } else if (!fs.existsSync(FACE_MODEL)) {
    status = { available: false, reason: `Face model file is missing: ${FACE_MODEL}`, details: null };
  } else {
    const r = spawnSync(pythonPath(), [SCRIPT, "--check"], { encoding: "utf8", timeout: 30_000 });
    let details: Record<string, unknown> | null = null;
    if (r.stdout) {
      try {
        details = JSON.parse(r.stdout.trim().split("\n").pop() || "null") as Record<string, unknown>;
      } catch {
        details = null;
      }
    }
    if (r.error) {
      const code = (r.error as NodeJS.ErrnoException).code;
      status = {
        available: false,
        reason:
          code === "ENOENT"
            ? "Python 3 was not found. Install Python 3 or set FACE_TRACK_PYTHON to a Python executable."
            : `Could not start the Python tracking engine: ${r.error.message}`,
        details,
      };
    } else if (r.status === 0 && details?.ok) {
      status = { available: true, reason: null, details };
    } else {
      const stderr = (r.stderr || "").trim();
      const detailError = details?.error ? String(details.error) : "";
      const reason =
        detailError ||
        stderr.split("\n").find((line) => line.trim()) ||
        `Smart Reframe engine check failed (exit ${r.status ?? "unknown"}).`;
      status = {
        available: false,
        reason: reason.replace(/\s+/g, " ").slice(0, 400),
        details,
      };
    }
  }
  cachedStatus = { at: Date.now(), status };
  return status;
}

export function faceTrackingAvailable(): boolean {
  return faceTrackingStatus().available;
}

export type ReframeAnalysis = {
  id: string;
  clipId: string;
  trackingMode: string;
  subjectId: string | null;
  selectedTrack: number | null;
  aspectRatio: string;
  sampleInterval: number;
  smoothing: string;
  camera: string;
  trackingConfidence: number;
  numFaces: number;
  numTracks: number;
  fallback: boolean;
  fallbackReason: string | null;
  keyframes: CropKeyframe[];
  previewKey: string | null;
  diagnostics: ComposeDiagnostics | null;
  speakerSegments: SpeakerSegment[];
};

function rowToAnalysis(row: any): ReframeAnalysis {
  let keyframes: CropKeyframe[] = [];
  let diagnostics: ComposeDiagnostics | null = null;
  let speakerSegments: SpeakerSegment[] = [];
  try {
    const parsed = JSON.parse(row.crop_path);
    if (Array.isArray(parsed)) {
      keyframes = parsed;
    } else if (parsed && typeof parsed === "object") {
      keyframes = Array.isArray(parsed.keyframes) ? parsed.keyframes : [];
      diagnostics = parsed.diagnostics ?? null;
      speakerSegments = Array.isArray(parsed.speakerSegments) ? parsed.speakerSegments : [];
    }
  } catch {
    keyframes = [];
  }
  return {
    id: row.id,
    clipId: row.clip_id,
    trackingMode: row.tracking_mode,
    subjectId: row.subject_id,
    selectedTrack: row.selected_track,
    aspectRatio: row.aspect_ratio,
    sampleInterval: row.sample_interval,
    smoothing: row.smoothing,
    camera: row.camera,
    trackingConfidence: row.tracking_confidence,
    numFaces: row.num_faces,
    numTracks: row.num_tracks,
    fallback: row.fallback === 1,
    fallbackReason: row.fallback_reason,
    keyframes,
    previewKey: row.preview_key,
    diagnostics,
    speakerSegments,
  };
}

export function latestReframeAnalysis(clipId: string): ReframeAnalysis | null {
  const row = getDb()
    .prepare("SELECT * FROM reframe_analyses WHERE clip_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(clipId) as any;
  if (!row) return null;
  return rowToAnalysis(row);
}

function safeJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function runProcess(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ status: number | null; stdout: string; stderr: string; timedOut: boolean; spawnError?: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (b: Buffer) => {
      if (stdout.length < 4 * 1024 * 1024) stdout += b.toString();
    });
    child.stderr.on("data", (b: Buffer) => {
      stderr = (stderr + b.toString()).slice(-8000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ status: 1, stdout, stderr: `${stderr}${error.message}`, timedOut, spawnError: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr, timedOut });
    });
  });
}

// One tracker process at a time keeps a 1 vCPU host from being exhausted by
// several Smart Reframe requests. Composing from cached data does not queue.
let trackerQueue: Promise<unknown> = Promise.resolve();
function withTrackerLock<T>(task: () => Promise<T>): Promise<T> {
  const next = trackerQueue.then(task, task);
  trackerQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

type RawTrackRow = {
  clip_id: string;
  source_start: number;
  source_end: number;
  source_size: number;
  source_mtime: number;
  raw_json: string;
  updated_at: string;
};

export function getRawTrackingRow(clipId: string): RawTrackRow | null {
  try {
    const row = getDb().prepare("SELECT * FROM reframe_tracks WHERE clip_id = ?").get(clipId) as RawTrackRow | undefined;
    return row ?? null;
  } catch {
    return null;
  }
}

function clipWords(clip: ClipRow): ComposeWord[] {
  const start = clip.start_time;
  const end = clip.end_time;
  let words: Array<{ word: string; start: number; end: number }> = [];
  try {
    const row = getDb()
      .prepare("SELECT timestamps FROM transcripts WHERE project_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(clip.project_id) as { timestamps: string } | undefined;
    if (row) {
      const payload = loadTranscriptPayload(row.timestamps);
      words = wordsForPayload(payload);
    }
  } catch {
    words = [];
  }
  if (!words.length && clip.transcript) {
    const parsed = safeJson<any>(clip.transcript, null);
    const segments = Array.isArray(parsed?.segments) ? parsed.segments : [];
    for (const seg of segments) {
      if (Array.isArray(seg?.words)) words.push(...seg.words);
    }
  }
  return words
    .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.end > start && w.start < end)
    .map((w) => ({ word: w.word, start: Math.max(0, w.start - start), end: Math.max(0, w.end - start) }))
    .sort((a, b) => a.start - b.start);
}

export type ReframeComposeOptions = {
  aspectRatio?: string;
  interval?: number;
  sensitivity?: string;
  camera?: string;
  trackingMode?: string;
  subject?: string;
  zoom?: number;
  lock?: boolean;
  cropX?: number;
  cropY?: number;
  manualKeyframes?: ManualCropKeyframe[];
  trimStart?: number;
  trimEnd?: number;
  preview?: boolean;
  force?: boolean;
  maxFrames?: number;
};

function mergedSettings(
  clip: ClipRow,
  project: ProjectRow,
  opts: ReframeComposeOptions,
  words: ComposeWord[],
): ComposeSettings {
  const stored = safeJson<Record<string, unknown>>(clip.settings, {});
  const pick = <T,>(a: T | undefined, b: unknown, fallback: T): T => {
    if (a !== undefined && a !== null) return a;
    if (b !== undefined && b !== null) return b as T;
    return fallback;
  };
  return normalizeComposeSettings({
    mode: pick(opts.trackingMode, stored.reframeMode, "auto") as ReframeMode,
    aspectRatio: pick(opts.aspectRatio, stored.aspectRatio ?? project.aspect_ratio, "9:16") as string,
    zoom: pick(opts.zoom, stored.reframeZoom, 1),
    camera: pick(opts.camera, stored.reframeCamera, "smooth") as CameraPreset,
    sensitivity: pick(opts.sensitivity, stored.reframeSensitivity, "balanced") as Sensitivity,
    subject: pick(opts.subject, stored.reframeSubject, "auto") as string,
    lock: pick(opts.lock, stored.reframeLock, false),
    cropX: pick(opts.cropX, stored.cropX, 0),
    cropY: pick(opts.cropY, stored.cropY, 0),
    manualKeyframes: pick(opts.manualKeyframes, stored.reframeKeyframes, [] as ManualCropKeyframe[]),
    words,
  });
}

function previewKeyFor(clip: ClipRow): string {
  return `work/${clip.project_id}/reframe-preview-${clip.id}.png`;
}

/** Render the actual cropped frame (not an overlay box) at the middle of the clip. */
async function renderPreviewImage(
  clip: ClipRow,
  project: ProjectRow,
  raw: RawTracking,
  compose: ReturnType<typeof composeReframe>,
  opts: ReframeComposeOptions,
): Promise<string | null> {
  if (opts.preview === false) return null;
  const stored = safeJson<Record<string, unknown>>(clip.settings, {});
  const clipDur = Math.max(0.1, raw.clip_end - raw.clip_start);
  const trimStart = Math.max(0, Math.min(Number(opts.trimStart ?? stored.trimStart ?? 0) || 0, clipDur - 0.1));
  const trimEnd = Math.max(0, Math.min(Number(opts.trimEnd ?? stored.trimEnd ?? 0) || 0, clipDur - 0.1 - trimStart));
  const renderDur = Math.max(0.1, clipDur - trimStart - trimEnd);
  const outKfs = keyframesForOutput(compose.keyframes, trimStart, renderDur);
  const kf = cropAtTime(outKfs.length ? outKfs : compose.keyframes, Math.min(renderDur / 2, renderDur));
  if (!kf) return null;
  const projectSource = project.original_video_key ? resolveKey(project.original_video_key) : null;
  if (!projectSource || !fs.existsSync(projectSource)) return null;
  const srcW = raw.source.width;
  const srcH = raw.source.height;
  const absTime = Math.max(0, Math.min(raw.clip_start + trimStart + renderDur / 2, raw.source.duration - 0.05));
  const cropW = Math.max(2, Math.min(srcW, Math.round(kf.width * srcW)));
  const cropH = Math.max(2, Math.min(srcH, Math.round(kf.height * srcH)));
  const cw = cropW - (cropW % 2);
  const ch = cropH - (cropH % 2);
  const x = Math.max(0, Math.min(srcW - cw, Math.round(kf.x * srcW - cw / 2)));
  const y = Math.max(0, Math.min(srcH - ch, Math.round(kf.y * srcH - ch / 2)));
  const { w: aw, h: ah } = parseAspect(compose.diagnostics.aspectRatio);
  const target = aw >= ah ? outputSize("16:9", 360) : outputSize("9:16", 360);
  const outW = aw >= ah ? Math.max(2, Math.round((target.height * aw) / ah / 2) * 2) : target.width;
  const outH = aw >= ah ? target.height : Math.max(2, Math.round((outW * ah) / aw / 2) * 2);
  const outPath = workPath(clip.project_id, `reframe-preview-${clip.id}.png`);
  try {
    await runFfmpeg(
      ffmpegPath(),
      [
        "-y",
        "-loglevel",
        "error",
        "-ss",
        absTime.toFixed(3),
        "-i",
        projectSource,
        "-frames:v",
        "1",
        "-vf",
        `crop=${cw}:${ch}:${x}:${y},scale=${outW}:${outH}:flags=lanczos`,
        outPath,
      ],
      { label: "Reframe preview", timeoutMs: 60_000 },
    );
    return fs.existsSync(outPath) ? previewKeyFor(clip) : null;
  } catch {
    return null;
  }
}

function storeAnalysis(
  clip: ClipRow,
  userId: string,
  raw: RawTracking,
  compose: ReturnType<typeof composeReframe>,
  previewKey: string | null,
  settings: ComposeSettings,
): ReframeAnalysis {
  const id = uid();
  const db = getDb();
  db.prepare(
    `INSERT INTO reframe_analyses
     (id, clip_id, user_id, project_id, tracking_mode, subject_id, selected_track, aspect_ratio,
      sample_interval, smoothing, camera, tracking_confidence, num_faces, num_tracks, fallback,
      fallback_reason, crop_path, preview_key, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`,
  ).run(
    id,
    clip.id,
    userId,
    clip.project_id,
    compose.trackingMode,
    compose.subjectId,
    compose.selectedTrack,
    settings.aspectRatio,
    Number(raw.effective_interval ?? raw.base_interval ?? 0.5),
    settings.sensitivity ?? "balanced",
    settings.camera ?? "smooth",
    compose.confidence,
    Number(raw.diagnostics?.face_detections ?? 0),
    raw.tracks?.length ?? 0,
    compose.fallback ? 1 : 0,
    compose.fallbackReason,
    JSON.stringify({
      version: 2,
      keyframes: compose.keyframes,
      diagnostics: compose.diagnostics,
      speakerSegments: compose.speakerSegments,
      activeSpeakerTrackId: compose.activeSpeakerTrackId,
    }),
    previewKey,
    now(),
    now(),
  );
  // Record the analysis used by the clip so a reopened project can find it.
  const stored = safeJson<Record<string, unknown>>(clip.settings, {});
  stored.reframeAnalysisId = id;
  db.prepare("UPDATE clips SET settings = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(stored), now(), clip.id);
  return latestReframeAnalysis(clip.id)!;
}

function loadClipProject(clipId: string, userId: string): { clip: ClipRow; project: ProjectRow } | { error: string } {
  const clip = getDb().prepare("SELECT * FROM clips WHERE id = ? AND user_id = ?").get(clipId, userId) as ClipRow | undefined;
  if (!clip) return { error: "Clip not found." };
  const project = getDb().prepare("SELECT * FROM projects WHERE id = ?").get(clip.project_id) as ProjectRow | undefined;
  if (!project?.original_video_key) return { error: "Source video is missing." };
  const source = resolveKey(project.original_video_key);
  if (!fs.existsSync(source)) return { error: "Source video file no longer exists." };
  return { clip, project };
}

async function ensureRawTracking(
  clip: ClipRow,
  project: ProjectRow,
  interval: number,
  force: boolean,
  maxFrames = 240,
): Promise<{ ok: true; raw: RawTracking; reused: boolean } | { ok: false; error: string }> {
  const source = resolveKey(project.original_video_key!);
  const stat = fs.statSync(source);
  const start = clip.start_time;
  const end = clip.end_time;
  const existing = getRawTrackingRow(clip.id);
  if (
    !force &&
    existing &&
    Math.abs(existing.source_start - start) < 1e-3 &&
    Math.abs(existing.source_end - end) < 1e-3 &&
    existing.source_size === stat.size &&
    Math.abs(existing.source_mtime - stat.mtimeMs) < 2000
  ) {
    const cached = safeJson<RawTracking | null>(existing.raw_json, null);
    if (cached && Array.isArray(cached.tracks)) return { ok: true, raw: cached, reused: true };
  }
  return withTrackerLock(async () => {
    // Re-check after waiting in the queue: another request may have filled the cache.
    const latest = getRawTrackingRow(clip.id);
    if (
      !force &&
      latest &&
      Math.abs(latest.source_start - start) < 1e-3 &&
      Math.abs(latest.source_end - end) < 1e-3 &&
      latest.source_size === stat.size &&
      Math.abs(latest.source_mtime - stat.mtimeMs) < 2000
    ) {
      const cached = safeJson<RawTracking | null>(latest.raw_json, null);
      if (cached && Array.isArray(cached.tracks)) return { ok: true, raw: cached, reused: true };
    }
    const outJson = workPath(clip.project_id, `reframe-raw-${clip.id}-${Date.now()}.json`);
    const args = [
      SCRIPT,
      "--input",
      source,
      "--start",
      start.toFixed(3),
      "--end",
      end.toFixed(3),
      "--interval",
      String(Math.max(0.25, Math.min(2, interval))),
      "--max-frames",
      String(Math.max(8, Math.min(400, maxFrames))),
      "--output",
      outJson,
    ];
    const r = await runProcess(pythonPath(), args, 10 * 60_000);
    let parsed: RawTracking | null = null;
    try {
      parsed = fs.existsSync(outJson) ? (JSON.parse(fs.readFileSync(outJson, "utf8")) as RawTracking) : null;
    } catch {
      parsed = null;
    }
    try {
      fs.rmSync(outJson, { force: true });
    } catch {
      /* ignore */
    }
    if (r.status !== 0 || !parsed || !Array.isArray(parsed.tracks)) {
      const tail = (r.stderr || r.stdout || (r.spawnError ?? "") || "Face tracking failed.").trim();
      return {
        ok: false,
        error: r.timedOut
          ? "Smart Reframe tracking timed out."
          : `Smart Reframe tracking failed: ${tail.slice(-500)}`,
      };
    }
    const updatedAt = now();
    getDb()
      .prepare(
        `INSERT INTO reframe_tracks
         (clip_id, user_id, project_id, source_start, source_end, source_size, source_mtime, raw_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(clip_id) DO UPDATE SET
           source_start = excluded.source_start, source_end = excluded.source_end,
           source_size = excluded.source_size, source_mtime = excluded.source_mtime,
           raw_json = excluded.raw_json, updated_at = excluded.updated_at`,
      )
      .run(
        clip.id,
        clip.user_id,
        clip.project_id,
        start,
        end,
        stat.size,
        stat.mtimeMs,
        JSON.stringify(parsed),
        updatedAt,
        updatedAt,
      );
    return { ok: true, raw: parsed, reused: false };
  });
}

/**
 * Runs detection/tracking when the raw cache is missing or stale, then
 * composes the crop path for the requested settings. Paid path: the caller
 * reserves credits once.
 */
export async function analyzeReframe(
  clipId: string,
  userId: string,
  opts: ReframeComposeOptions = {},
): Promise<{ ok: boolean; analysis?: ReframeAnalysis; error?: string; reusedTracking?: boolean }> {
  const loaded = loadClipProject(clipId, userId);
  if ("error" in loaded) return { ok: false, error: loaded.error };
  const { clip, project } = loaded;
  const status = faceTrackingStatus();
  if (!status.available) {
    return { ok: false, error: `Smart Reframe engine is not available: ${status.reason || "unknown reason"}` };
  }
  const rawResult = await ensureRawTracking(
    clip,
    project,
    opts.interval ?? 0.5,
    Boolean(opts.force),
    opts.maxFrames ?? 240,
  );
  if (!rawResult.ok) return { ok: false, error: rawResult.error };
  const words = clipWords(clip);
  const settings = mergedSettings(clip, project, opts, words);
  const compose = composeReframe(rawResult.raw, settings);
  const previewKey = await renderPreviewImage(clip, project, rawResult.raw, compose, opts);
  const analysis = storeAnalysis(clip, userId, rawResult.raw, compose, previewKey, settings);
  return { ok: true, analysis, reusedTracking: rawResult.reused };
}

/**
 * Cheap recomposition for slider/mode changes: uses cached raw detections and
 * never starts Python. Does not charge credits.
 */
export async function recomposeReframe(
  clipId: string,
  userId: string,
  opts: ReframeComposeOptions = {},
): Promise<{ ok: boolean; analysis?: ReframeAnalysis; error?: string; needsTracking?: boolean }> {
  const loaded = loadClipProject(clipId, userId);
  if ("error" in loaded) return { ok: false, error: loaded.error };
  const { clip, project } = loaded;
  const rawRow = getRawTrackingRow(clip.id);
  if (!rawRow) {
    return {
      ok: false,
      needsTracking: true,
      error: "No tracking data is cached for this clip. Run Analyse faces first.",
    };
  }
  const raw = safeJson<RawTracking | null>(rawRow.raw_json, null);
  if (!raw || !Array.isArray(raw.tracks)) {
    return { ok: false, needsTracking: true, error: "Cached tracking data is unreadable. Run Analyse faces again." };
  }
  if (Math.abs(raw.clip_start - clip.start_time) > 0.01 || Math.abs(raw.clip_end - clip.end_time) > 0.01) {
    return {
      ok: false,
      needsTracking: true,
      error: "The clip time range changed since tracking ran. Run Analyse faces again.",
    };
  }
  const words = clipWords(clip);
  const settings = mergedSettings(clip, project, opts, words);
  const compose = composeReframe(raw, settings);
  const previewKey = await renderPreviewImage(clip, project, raw, compose, opts);
  const analysis = storeAnalysis(clip, userId, raw, compose, previewKey, settings);
  return { ok: true, analysis };
}

/**
 * Shared export path: recompose from cached raw tracking with the clip's
 * current settings so preview, inline render and Modal render agree.
 */
export function cropPathForRender(clip: ClipRow, settings: ClipSettings): CropKeyframe[] | undefined {
  const mode = settings.reframeMode ?? "manual";
  if (mode === "manual" || mode === "center") return undefined;
  const trimStart = Math.max(0, Number(settings.trimStart ?? 0) || 0);
  const trimEnd = Math.max(0, Number(settings.trimEnd ?? 0) || 0);
  const start = Math.min(clip.start_time + trimStart, clip.end_time - 1);
  const end = Math.max(start + 1, clip.end_time - trimEnd);
  const renderDur = end - start;
  const rawRow = getRawTrackingRow(clip.id);
  if (rawRow) {
    const raw = safeJson<RawTracking | null>(rawRow.raw_json, null);
    if (
      raw &&
      Array.isArray(raw.tracks) &&
      Math.abs(raw.clip_start - clip.start_time) <= 0.01 &&
      Math.abs(raw.clip_end - clip.end_time) <= 0.01
    ) {
      try {
        const project = getDb().prepare("SELECT * FROM projects WHERE id = ?").get(clip.project_id) as ProjectRow | undefined;
        if (project) {
          const words = clipWords(clip);
          const composeSettings = mergedSettings(clip, project, {}, words);
          const compose = composeReframe(raw, composeSettings);
          const shifted = keyframesForOutput(compose.keyframes, trimStart, renderDur);
          if (shifted.length >= 2) return shifted;
        }
      } catch {
        /* fall back to the stored path below */
      }
    }
  }
  // Legacy rows saved before raw tracking was cached still render.
  const analysis = latestReframeAnalysis(clip.id);
  if (!analysis || analysis.keyframes.length < 2) return undefined;
  const shifted = keyframesForOutput(analysis.keyframes, trimStart, renderDur);
  return shifted.length >= 2 ? shifted : undefined;
}
