import { getDb, now, uid } from "./db";
import { config } from "./config";
import { processProjectJob, processRenderJob } from "./pipeline";
import { isTranscriptionRateLimited, transcriptionRateLimitUntil } from "./transcribe";
import { internalEntitlement, logInternalUsage } from "./entitlements";
import { JobCancelledError, memorySummary } from "./perf";
import type { JobRow } from "./types";

declare global {
  // eslint-disable-next-line no-var
  var __clipflowWorker:
    | { active: number; timer: NodeJS.Timeout | null; interval: NodeJS.Timeout | null }
    | undefined;
}

/**
 * A job is claimed at most this many times. Anything left queued/processing with
 * no attempts left is parked as failed, so a job that kills the process cannot
 * put the worker into a boot -> requeue -> crash loop.
 */
const MAX_ATTEMPTS = 3;

const WORKER_ID = `w-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

/** Base priority per job type; higher runs first. */
const TYPE_PRIORITY: Record<string, number> = {
  import: 30,
  process: 20,
  ai_analyze: 18,
  render_clip: 12,
  voiceover_generate: 10,
};

function planPriority(userId: string): number {
  try {
    const row = getDb().prepare("SELECT plan FROM users WHERE id = ?").get(userId) as { plan?: string } | undefined;
    if (row?.plan === "premium") return 8;
    if (row?.plan === "pro") return 4;
  } catch {
    /* ignore */
  }
  return 0;
}

/**
 * Parks jobs that have burned every attempt, and fails their project so the
 * dashboard shows the real state instead of "processing" forever. Runs before
 * every claim, so it also covers jobs left behind by a crashed process.
 */
function quarantineExhaustedJobs() {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, project_id FROM processing_jobs
       WHERE status IN ('queued', 'processing') AND attempts >= ?
         AND NOT EXISTS (
           SELECT 1 FROM modal_attempts
           WHERE modal_attempts.job_id = processing_jobs.id
             AND modal_attempts.status IN ('dispatching', 'submitted', 'running')
         )`,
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
  priority?: number;
}) {
  const id = uid();
  const priority =
    params.priority ?? (TYPE_PRIORITY[params.type] ?? 10) + planPriority(params.userId);
  getDb()
    .prepare(
      `INSERT INTO processing_jobs (id, project_id, user_id, clip_id, type, status, stage, progress, priority, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'queued', 'queued', 0, ?, ?, ?)`,
    )
    .run(
      id,
      params.projectId ?? null,
      params.userId,
      params.clipId ?? null,
      params.type,
      priority,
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
  const ts = now();
  const row = db
    .prepare(
      `SELECT * FROM processing_jobs
       WHERE status = 'queued' AND (run_after IS NULL OR run_after <= ?)
       ORDER BY priority DESC, created_at ASC LIMIT 1`,
    )
    .get(ts) as JobRow | undefined;
  if (!row) return null;
  const result = db
    .prepare(
      "UPDATE processing_jobs SET status = 'processing', attempts = attempts + 1, worker_id = ?, heartbeat_at = ?, run_after = NULL, updated_at = ? WHERE id = ? AND status = 'queued'",
    )
    .run(WORKER_ID, ts, ts, row.id);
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

/** Errors that will not get better by retrying (validation, permissions, credits). */
function isNonRetryable(message: string): boolean {
  return /cancelled|no audio track|no suitable moments|credit|not supported|unsupported|too large|larger than|not a readable video|no usable|turned off|not configured|invalid|outside the source|source video is missing|no media file|private or removed|expired|HTTP 4(?!29)\d\d|not found|missing its|no speech/i.test(
    message,
  );
}

/** Transient failures worth retrying after a short backoff. */
function isRetryableError(message: string): boolean {
  if (isNonRetryable(message)) return false;
  return /network|fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|socket|HTTP 5\d\d|provider returned 5\d\d|rate limit|429|FFmpeg render failed|FFmpeg failed to start|Command .* failed|timed out|stopped early|empty body|try again|temporar|unavailable/i.test(
    message,
  );
}

function retryDelaySeconds(attempt: number) {
  return attempt <= 1 ? 15 : 60;
}

function markCancelled(job: JobRow) {
  const db = getDb();
  const ts = now();
  db.prepare(
    "UPDATE processing_jobs SET status = 'cancelled', stage = 'cancelled', error_message = 'Cancelled by user.', detail = 'Cancelled', eta_seconds = NULL, updated_at = ? WHERE id = ?",
  ).run(ts, job.id);
  if (job.type === "render_clip" && job.clip_id) {
    db.prepare("UPDATE clips SET status = 'ready', updated_at = ? WHERE id = ? AND status = 'rendering'").run(ts, job.clip_id);
  }
  if (job.type === "ai_analyze" && job.analysis_id) {
    db.prepare("UPDATE ai_analyses SET status = 'failed', stage = 'cancelled', error_message = 'Cancelled by user.', updated_at = ? WHERE id = ?").run(ts, job.analysis_id);
  }
  if (job.project_id) {
    const project = db.prepare("SELECT status FROM projects WHERE id = ?").get(job.project_id) as { status?: string } | undefined;
    if (project && project.status !== "completed") {
      db.prepare(
        "UPDATE projects SET status = 'failed', error_message = 'Processing cancelled by the user.', updated_at = ? WHERE id = ?",
      ).run(ts, job.project_id);
    }
  }
  console.log(`[clipflow] job ${job.id} cancelled`);
}

/**
 * Records a failed job once, so a claimed job can never stay "processing"
 * forever. Used by both the inline loop and the external worker endpoint.
 */
function markFailed(job: JobRow, message: string) {
  const db = getDb();
  db.prepare(
    "UPDATE processing_jobs SET status = 'failed', error_message = ?, stage = 'failed', detail = NULL, eta_seconds = NULL, updated_at = ? WHERE id = ?",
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

/** Re-queues a job after a transient failure with backoff. */
function requeueAfterError(job: JobRow, message: string) {
  const isRateLimit = /429|rate limit/i.test(message) || isTranscriptionRateLimited();
  let delaySec = retryDelaySeconds(job.attempts);
  let runAfter = new Date(Date.now() + delaySec * 1000).toISOString();
  let detail = `Temporary error — retrying in ${delaySec}s`;
  let userMessage = `Temporary error — retrying automatically: ${message}`;
  if (isRateLimit) {
    const until = transcriptionRateLimitUntil();
    const waitMs = until > Date.now() ? until - Date.now() : 5 * 60 * 1000;
    runAfter = new Date(Date.now() + waitMs).toISOString();
    detail = "Groq transcription capacity is temporarily exhausted. Your job is queued and will retry automatically.";
    userMessage = "Groq transcription capacity is temporarily exhausted. Your job is queued and will retry automatically.";
  }
  const db = getDb();
  db.prepare(
    `UPDATE processing_jobs
     SET status = 'queued', stage = 'retrying', run_after = ?, error_message = ?, detail = ?, eta_seconds = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(runAfter, message, detail, now(), job.id);
  if (job.project_id) {
    db.prepare(
      "UPDATE projects SET status = 'queued', error_message = ?, updated_at = ? WHERE id = ? AND status != 'completed'",
    ).run(userMessage, now(), job.project_id);
  }
  console.warn(`[clipflow] job ${job.id} will retry: ${message}`);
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
    const cancelled = error instanceof JobCancelledError || (error instanceof Error && error.name === "JobCancelledError");
    const message = error instanceof Error ? error.message : "Job failed.";
    if (cancelled) {
      markCancelled(job);
      logJobUsage(job, false, message, startedAt);
      return null;
    }
    if (isRetryableError(message) && job.attempts < MAX_ATTEMPTS) {
      requeueAfterError(job, message);
      logJobUsage(job, false, message, startedAt);
      return message;
    }
    markFailed(job, message);
    logJobUsage(job, false, message, startedAt);
    return message;
  }
}

/** Records worker health for /api/worker/health. */
export function touchHeartbeat(activeJobs = 0) {
  try {
    const db = getDb();
    const queueDepth = (db.prepare("SELECT COUNT(*) AS n FROM processing_jobs WHERE status = 'queued'").get() as { n: number }).n;
    const mem = memorySummary();
    db.prepare(
      `INSERT INTO worker_heartbeats (worker_id, mode, pid, active_jobs, queue_depth, rss_mb, load1, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(worker_id) DO UPDATE SET
         mode = excluded.mode, pid = excluded.pid, active_jobs = excluded.active_jobs,
         queue_depth = excluded.queue_depth, rss_mb = excluded.rss_mb, load1 = excluded.load1, last_seen_at = excluded.last_seen_at`,
    ).run(WORKER_ID, config.workerMode, process.pid, activeJobs, Number(queueDepth), mem.rssMb, mem.load1, now());
  } catch {
    /* health tracking is best effort */
  }
}

/** Processes at most one queued job. Returns true when work was done. */
export async function pumpOnce(): Promise<boolean> {
  const job = claimNextJob();
  if (!job) return false;
  await runClaimedJob(job);
  return true;
}

function scheduleRecheck() {
  const state = globalThis.__clipflowWorker;
  if (!state || state.timer) return;
  let pending = 0;
  try {
    pending = Number(
      (getDb().prepare("SELECT COUNT(*) AS n FROM processing_jobs WHERE status = 'queued'").get() as { n: number }).n,
    );
  } catch {
    pending = 0;
  }
  if (pending > 0) {
    state.timer = setTimeout(() => {
      const current = globalThis.__clipflowWorker;
      if (current) current.timer = null;
      ensureSlots();
    }, 400);
  }
}

function ensureSlots() {
  const state = globalThis.__clipflowWorker;
  if (!state) return;
  while (state.active < config.workerConcurrency) {
    state.active += 1;
    void runSlot();
  }
  scheduleRecheck();
}

async function runSlot() {
  const state = globalThis.__clipflowWorker;
  if (!state) return;
  let didWork = false;
  try {
    didWork = await pumpOnce();
  } catch (error) {
    console.error("[clipflow] worker error", error);
  } finally {
    state.active -= 1;
    touchHeartbeat(state.active);
    if (didWork) ensureSlots();
    else scheduleRecheck();
  }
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
    globalThis.__clipflowWorker = { active: 0, timer: null, interval: null };
    // Heartbeat while work is active, so health checks see a live worker.
    globalThis.__clipflowWorker.interval = setInterval(() => {
      const current = globalThis.__clipflowWorker;
      if (!current || current.active <= 0) return;
      getDb()
        .prepare("UPDATE processing_jobs SET heartbeat_at = ? WHERE status = 'processing' AND worker_id = ?")
        .run(now(), WORKER_ID);
      touchHeartbeat(current.active);
    }, 10_000);
    globalThis.__clipflowWorker.interval.unref?.();
    touchHeartbeat(0);
    console.log(`[clipflow] inline processing worker started (concurrency ${config.workerConcurrency})`);
  }
  ensureSlots();
}

/**
 * Claims and runs exactly one job — used by external worker runners. Returns
 * ran=false when nothing is eligible (including jobs waiting for a retry).
 */
export async function runExternalJob(): Promise<{ ran: boolean; jobId?: string; error?: string }> {
  const job = claimNextJob();
  if (!job) {
    touchHeartbeat(0);
    return { ran: false };
  }
  touchHeartbeat(1);
  const error = await runClaimedJob(job);
  touchHeartbeat(0);
  return error ? { ran: true, jobId: job.id, error } : { ran: true, jobId: job.id };
}

/** Requests cancellation. Queued jobs stop immediately; running jobs stop at the next check. */
export function requestCancel(jobId: string): { ok: boolean; status?: string; message?: string } {
  const db = getDb();
  const job = db.prepare("SELECT * FROM processing_jobs WHERE id = ?").get(jobId) as JobRow | undefined;
  if (!job) return { ok: false, message: "Job not found." };
  if (!["queued", "processing"].includes(job.status)) {
    return { ok: false, status: job.status, message: "This job is no longer running." };
  }
  db.prepare("UPDATE processing_jobs SET cancel_requested = 1, updated_at = ? WHERE id = ?").run(now(), job.id);
  if (job.status === "queued") {
    markCancelled(job);
    return { ok: true, status: "cancelled" };
  }
  // A Modal attempt runs outside this process. Mark it so the worker's next
  // signed status poll stops, and result uploads/completion are rejected.
  db.prepare(
    "UPDATE modal_attempts SET cancel_requested = 1, updated_at = ? WHERE job_id = ? AND status IN ('dispatching', 'submitted', 'running')",
  ).run(now(), job.id);
  return { ok: true, status: "cancelling" };
}

export function hasActiveJobs(userId: string) {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) as count FROM processing_jobs WHERE user_id = ? AND status IN ('queued','processing')",
    )
    .get(userId) as { count: number };
  return Number(row.count) > 0;
}

export { WORKER_ID };
