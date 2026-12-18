import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getDb, now, uid } from "./db";
import { resolveKey, workPath, removeKey } from "./storage";
import type { ClipRow, ProjectRow } from "./types";

const PROJECT_ROOT = path.resolve(process.cwd());

export function pythonPath(): string {
  const fromEnv = process.env.FACE_TRACK_PYTHON;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const venv = path.join(PROJECT_ROOT, ".venv", "bin", "python");
  if (fs.existsSync(venv)) return venv;
  const venv2 = path.join(PROJECT_ROOT, ".venv", "bin", "python3");
  if (fs.existsSync(venv2)) return venv2;
  return "python3";
}

export function faceTrackingAvailable(): boolean {
  const script = path.join(PROJECT_ROOT, "scripts", "face_track.py");
  if (!fs.existsSync(script)) return false;
  const model = path.join(PROJECT_ROOT, "models", "face_detection_yunet.onnx");
  if (!fs.existsSync(model)) return false;
  const r = spawnSync(pythonPath(), ["-c", "import onnxruntime, PIL, numpy, cv2"], {
    encoding: "utf8",
    timeout: 15_000,
  });
  return r.status === 0;
}

export type CropKeyframe = {
  time: number;
  x: number;
  y: number;
  width: number;
  height: number;
  confidence: number;
};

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
};

function rowToAnalysis(row: any): ReframeAnalysis {
  let kf: CropKeyframe[] = [];
  try {
    kf = JSON.parse(row.crop_path);
    if (kf && typeof kf === "object" && "keyframes" in kf) kf = (kf as any).keyframes;
  } catch {
    kf = [];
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
    keyframes: kf,
    previewKey: row.preview_key,
  };
}

export function latestReframeAnalysis(clipId: string): ReframeAnalysis | null {
  const row = getDb()
    .prepare("SELECT * FROM reframe_analyses WHERE clip_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(clipId) as any;
  if (!row) return null;
  return rowToAnalysis(row);
}

function runProcess(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ status: number | null; stdout: string; stderr: string; timedOut: boolean }> {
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
      resolve({ status: 1, stdout, stderr: `${stderr}${error.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr, timedOut });
    });
  });
}

/**
 * Runs face detection/tracking for one clip. Asynchronous: the previous
 * spawnSync blocked the whole Node event loop (all HTTP requests) for the
 * duration of the tracking run.
 */
export async function analyzeReframe(
  clipId: string,
  userId: string,
  opts: {
    aspectRatio?: string;
    interval?: number;
    sensitivity?: string;
    camera?: string;
    preview?: boolean;
    trackingMode?: string;
  } = {},
): Promise<{ ok: boolean; analysis?: ReframeAnalysis; error?: string }> {
  const clip = getDb()
    .prepare("SELECT * FROM clips WHERE id = ? AND user_id = ?")
    .get(clipId, userId) as ClipRow | undefined;
  if (!clip) return { ok: false, error: "Clip not found." };
  const project = getDb()
    .prepare("SELECT * FROM projects WHERE id = ?")
    .get(clip.project_id) as ProjectRow | undefined;
  if (!project?.original_video_key) return { ok: false, error: "Source video is missing." };
  const source = resolveKey(project.original_video_key);
  if (!fs.existsSync(source)) return { ok: false, error: "Source video file no longer exists." };

  const aspect = opts.aspectRatio || (clip.settings ? (JSON.parse(clip.settings).aspectRatio ?? project.aspect_ratio) : project.aspect_ratio);
  const interval = opts.interval ?? 0.5;
  const sensitivity = opts.sensitivity ?? "balanced";
  const camera = opts.camera ?? "smooth";
  const trackingMode = opts.trackingMode ?? "auto";
  const modeArg = trackingMode === "speaker" ? "speaker" : trackingMode === "multi" ? "multi" : "auto";

  const start = clip.start_time;
  const end = clip.end_time;

  const outJson = workPath(clip.project_id, `reframe-${clipId}-${Date.now()}.json`);
  const previewPath = workPath(clip.project_id, `reframe-preview-${clipId}.png`);

  const script = path.join(PROJECT_ROOT, "scripts", "face_track.py");
  const args = [
    script,
    "--input", source,
    "--start", String(start),
    "--end", String(end),
    "--interval", String(interval),
    "--aspect", aspect,
    "--sensitivity", sensitivity,
    "--camera", camera,
    "--mode", modeArg,
    "--output", outJson,
  ];
  if (opts.preview !== false) {
    args.push("--preview-output", previewPath);
  }

  const r = await runProcess(pythonPath(), args, 10 * 60_000);
  if (r.status !== 0) {
    return {
      ok: false,
      error: r.timedOut ? "Face tracking timed out." : (r.stderr || r.stdout || "Face tracking failed.").slice(-500),
    };
  }
  if (!fs.existsSync(outJson)) {
    return { ok: false, error: "Face tracking produced no output." };
  }
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(outJson, "utf8"));
  } catch (e) {
    return { ok: false, error: "Could not parse face tracking output." };
  }

  // store preview image as a storage key
  let previewKey: string | null = null;
  if (fs.existsSync(previewPath)) {
    previewKey = `work/${clip.project_id}/reframe-preview-${clipId}.png`;
    // ensure it's under storage root (it already is via workPath)
  }

  const id = uid();
  getDb()
    .prepare(
      `INSERT INTO reframe_analyses
       (id, clip_id, user_id, project_id, tracking_mode, subject_id, selected_track, aspect_ratio,
        sample_interval, smoothing, camera, tracking_confidence, num_faces, num_tracks, fallback,
        fallback_reason, crop_path, preview_key, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`,
    )
    .run(
      id,
      clipId,
      userId,
      clip.project_id,
      parsed.tracking_mode ?? "face_tracking",
      parsed.subject_id ?? null,
      parsed.selected_track ?? null,
      parsed.aspect_ratio ?? aspect,
      parsed.sample_interval ?? interval,
      parsed.smoothing ?? sensitivity,
      parsed.camera ?? camera,
      parsed.tracking_confidence ?? 0,
      parsed.num_faces_total ?? 0,
      parsed.num_tracks ?? 0,
      parsed.fallback ? 1 : 0,
      parsed.fallback_reason ?? null,
      JSON.stringify(parsed.keyframes ?? []),
      previewKey,
      now(),
      now(),
    );

  // cleanup temp json
  try {
    fs.rmSync(outJson, { force: true });
  } catch {
    /* ignore */
  }

  const analysis = latestReframeAnalysis(clipId)!;
  return { ok: true, analysis };
}
