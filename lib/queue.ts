import { getDb, now, uid } from "./db";
import { config } from "./config";
import { processProjectJob, processRenderJob } from "./pipeline";
import type { JobRow } from "./types";

declare global {
  // eslint-disable-next-line no-var
  var __clipflowWorker: { running: boolean; timer: NodeJS.Timeout | null } | undefined;
}

export function enqueueJob(params: {
  type: "process" | "render_clip";
  userId: string;
  projectId?: string | null;
  clipId?: string | null;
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
  if (job.type === "render_clip") return processRenderJob(job.id);
  return processProjectJob(job.id);
}

/** Processes at most one queued job. Returns true when work was done. */
export async function pumpOnce(): Promise<boolean> {
  const job = claimNextJob();
  if (!job) return false;
  try {
    await runJob(job);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Job failed.";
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
        db.prepare("UPDATE projects SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?").run(
          message,
          now(),
          job.project_id,
        );
      }
    }
    console.error(`[clipflow] job ${job.id} failed: ${message}`);
  }
  return true;
}

export function startInlineWorker() {
  if (config.workerMode !== "inline") return;
  if (typeof window !== "undefined") return;
  if (!globalThis.__clipflowWorker) {
    // Jobs left "processing" by a restart are safe to retry once.
    getDb()
      .prepare(
        "UPDATE processing_jobs SET status = 'queued', stage = 'queued', updated_at = ? WHERE status = 'processing'",
      )
      .run(now());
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
      state.timer = setTimeout(tick, 1500);
    }
  };
  void tick();
}

/** Claim and run exactly one job — used by external worker runners. */
export async function runExternalJob(): Promise<{ ran: boolean; jobId?: string; error?: string }> {
  const job = claimNextJob();
  if (!job) return { ran: false };
  try {
    await runJob(job);
    return { ran: true, jobId: job.id };
  } catch (error) {
    return { ran: true, jobId: job.id, error: error instanceof Error ? error.message : "Job failed" };
  }
}

export function hasActiveJobs(userId: string) {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) as count FROM processing_jobs WHERE user_id = ? AND status IN ('queued','processing')",
    )
    .get(userId) as { count: number };
  return Number(row.count) > 0;
}
