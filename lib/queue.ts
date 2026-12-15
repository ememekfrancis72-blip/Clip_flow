import { getDb, now, uid } from "./db";
import { config } from "./config";
import { processProjectJob, processRenderJob } from "./pipeline";
import { internalEntitlement, logInternalUsage } from "./entitlements";
import type { JobRow } from "./types";

declare global {
  var __clipflowWorker: { running: boolean; timer: NodeJS.Timeout | null } | undefined;
}

/**
 * A job is claimed at most this many times. Anything left queued/processing with
 * no attempts left is parked as failed, so a job that kills the process cannot
 * put the worker into a boot -> requeue -> crash loop.
 */
const MAX_ATTEMPTS = 3;

/**
 * Parks jobs that have burned every attempt, and fails their project so the
 * dashboard shows the real state instead of "processing" forever. Runs before
 * every claim, so it also covers jobs left behind by a crashed process.
 */
function quarantineExhaustedJobs() {
  const db = getDb();
  const rows = db
    .prepare(
      "SELECT id, project_id FROM processing_jobs WHERE status IN ('queued', 'processing') AND attempts >= ?",
    )
    .all(MAX_ATTEMPTS) as { id: string; project_id: string | null }[];
  for (const row of rows) {
    db.prepare(
      "UPDATE processing_jobs SET status = 'failed', stage = 'failed', error_message = ?, updated_at = ? WHERE id = ? AND status IN ('queued', 'processing')",
    ).run(
      `Stopped after ${MAX_ATTEMPTS} attempts. Retry the project to run it again.`,
      now(),
      row.id,
    );
    if (row.project_id) {
      db.prepare(
        "UPDATE projects SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ? AND status != 'completed'",
      ).run(
        `Processing stopped after ${MAX_ATTEMPTS} failed attempts. Retry the project to try again.`,
        now(),
        row.project_id,
      );
    }
    console.error(`[clipflow] job ${row.id} quarantined after ${MAX_ATTEMPTS} attempts`);
  }
}

export function enqueueJob(params: {
  type: "process" | "render_clip" | "ai_analyze" | "import" | "voiceover_generate";
  userId: string;
  projectId?: string | null;
  clipId?: string | null;
  analysisId?: string | null;
  voiceoverId?: string | null;
}) {
  const id = uid();
  getDb()
    .prepare(
      `INSERT INTO processing_jobs (id, project_id, user_id, clip_id, type, status, stage, progress, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'queued', 'queued', 0, ?, ?)`,
    )
    .run(
      id,
      params.projectId ?? null,
      params.userId,
      params.clipId ?? null,
      params.type,
      now(),
      now(),
    );
  if (params.analysisId) {
    getDb().prepare("UPDATE processing_jobs SET analysis_id = ? WHERE id = ?").run(params.analysisId, id);
  }
  if (params.voiceoverId) {
    getDb().prepare("UPDATE processing_jobs SET voiceover_id = ? WHERE id = ?").run(params.voiceoverId, id);
  }
  if (config.workerMode === "inline") startInlineWorker();
  return id;
}

export function latestJob(projectId: string) {
  return getDb()
    .prepare(
      "SELECT * FROM processing_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT 1",
    )
    .get(projectId) as JobRow | undefined;
}

function claimNextJob(): JobRow | null {
  quarantineExhaustedJobs();
  const db = getDb();
  const row = db
    .prepare(
      "SELECT * FROM processing_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1",
    )
    .get() as JobRow | undefined;
  if (!row) return null;
  const result = db
    .prepare(
      "UPDATE processing_jobs SET status = 'processing', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'",
    )
    .run(now(), row.id);
  if (Number(result.changes) !== 1) return null;
  return { ...row, status: "processing", attempts: row.attempts + 1 };
}

async function runJob(job: JobRow) {
  if (job.type === "import") {
    const { processImportJob } = await import("./pipeline");
    return processImportJob(job.id);
  }
  if (job.type === "render_clip") return processRenderJob(job.id);
  if (job.type === "ai_analyze") {
    const { processAiAnalysisJob } = await import("./pipeline");
    return processAiAnalysisJob(job.id);
  }
  if (job.type === "voiceover_generate") {
    const { processVoiceoverJob } = await import("./voice/process");
    return processVoiceoverJob(job.id);
  }
  return processProjectJob(job.id);
}

/**
 * Records a failed job once, so a claimed job can never stay "processing"
 * forever. Used by both the inline loop and the external worker endpoint.
 */
function markFailed(job: JobRow, message: string) {
  const db = getDb();
  db.prepare(
    "UPDATE processing_jobs SET status = 'failed', error_message = ?, stage = 'failed', updated_at = ? WHERE id = ?",
  ).run(message, now(), job.id);
  if (job.type === "render_clip" && job.clip_id) {
    db.prepare(
      "UPDATE clips SET status = 'ready', updated_at = ? WHERE id = ? AND status = 'rendering'",
    ).run(now(), job.clip_id);
  }
  if (job.project_id) {
    const project = db
      .prepare("SELECT status FROM projects WHERE id = ?")
      .get(job.project_id) as { status?: string } | undefined;
    if (project && project.status !== "completed") {
      db.prepare(
        "UPDATE projects SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?",
      ).run(message, now(), job.project_id);
    }
  }
  console.error(`[clipflow] job ${job.id} failed: ${message}`);
}

/** Claims and runs one job, returning the failure message when it throws. */
function logJobUsage(job: JobRow, success: boolean, error: string | null, startedAt: number) {
  if (!internalEntitlement(job.user_id).active) return;
  const db = getDb();
  let feature = job.type;
  let videoDuration: number | null = null;
  let provider: string | null = null;
  let estimatedCreditCost: number | null = null;
  let outputQuality: string | null = null;
  if (job.type === "voiceover_generate" && job.voiceover_id) {
    const vo = db
      .prepare(
        "SELECT mode, provider, audio_duration, credits_charged, settings FROM voiceovers WHERE id = ?",
      )
      .get(job.voiceover_id) as
      | { mode: string; provider: string; audio_duration: number; credits_charged: number; settings: string }
      | undefined;
    if (vo) {
      feature = vo.mode === "dub" ? "dubbing" : "voiceover";
      videoDuration = vo.audio_duration || null;
      provider = vo.provider;
      estimatedCreditCost = vo.credits_charged || null;
      try {
        outputQuality = JSON.parse(vo.settings || "{}").outputQuality ?? null;
      } catch {
        outputQuality = null;
      }
    }
  } else if (job.project_id) {
    const project = db.prepare("SELECT duration FROM projects WHERE id = ?").get(job.project_id) as
      | { duration: number | null }
      | undefined;
    videoDuration = project?.duration ?? null;
    feature = job.type === "ai_analyze" ? "ai_analysis" : "processing";
  } else if (job.clip_id) {
    const clip = db.prepare("SELECT duration FROM clips WHERE id = ?").get(job.clip_id) as
      | { duration: number | null }
      | undefined;
    videoDuration = clip?.duration ?? null;
    feature = "render";
  }
  logInternalUsage({
    userId: job.user_id,
    feature,
    projectId: job.project_id,
    clipId: job.clip_id,
    videoDuration,
    outputQuality,
    provider,
    processingTimeMs: Date.now() - startedAt,
    estimatedCreditCost,
    estimatedProviderCost: null,
    success,
  });
}

async function runClaimedJob(job: JobRow) {
  const startedAt = Date.now();
  try {
    await runJob(job);
    logJobUsage(job, true, null, startedAt);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Job failed.";
    markFailed(job, message);
    logJobUsage(job, false, message, startedAt);
    return message;
  }
}

/** Processes at most one queued job. Returns true when work was done. */
export async function pumpOnce(): Promise<boolean> {
  const job = claimNextJob();
  if (!job) return false;
  await runClaimedJob(job);
  return true;
}

export function startInlineWorker() {
  if (config.workerMode !== "inline") return;
  if (typeof window !== "undefined") return;
  if (!globalThis.__clipflowWorker) {
    // Jobs left "processing" by a restart are retried, but only while they still
    // have an attempt left; the rest are quarantined instead of looping forever.
    quarantineExhaustedJobs();
    getDb()
      .prepare(
        "UPDATE processing_jobs SET status = 'queued', stage = 'queued', updated_at = ? WHERE status = 'processing' AND attempts < ?",
      )
      .run(now(), MAX_ATTEMPTS);
    globalThis.__clipflowWorker = { running: false, timer: null };
    console.log("[clipflow] inline processing worker started");
  }
  const state = globalThis.__clipflowWorker;
  if (!state || state.running) return;

  const tick = async () => {
    if (!state) return;
    state.running = true;
    try {
      let didWork = true;
      while (didWork) {
        didWork = await pumpOnce();
      }
    } catch (error) {
      console.error("[clipflow] worker error", error);
    } finally {
      state.running = false;
      // Go idle instead of polling the database every 1.5s forever. The next
      // enqueue (or a page load) restarts the loop; the pending re-check closes
      // the race where a job is queued just as this tick finishes.
      const pending = getDb()
        .prepare("SELECT COUNT(*) as n FROM processing_jobs WHERE status = 'queued'")
        .get() as { n: number };
      state.timer = Number(pending.n) > 0 ? setTimeout(tick, 500) : null;
    }
  };
  void tick();
}

/** Claim and run exactly one job — used by external worker runners. */
export async function runExternalJob(): Promise<{ ran: boolean; jobId?: string; error?: string }> {
  const job = claimNextJob();
  if (!job) return { ran: false };
  const error = await runClaimedJob(job);
  return error ? { ran: true, jobId: job.id, error } : { ran: true, jobId: job.id };
}

export function hasActiveJobs(userId: string) {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) as count FROM processing_jobs WHERE user_id = ? AND status IN ('queued','processing')",
    )
    .get(userId) as { count: number };
  return Number(row.count) > 0;
}
