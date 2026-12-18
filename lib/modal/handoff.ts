import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { config, signingSecret } from "../config";
import { getDb, now, uid } from "../db";
import { settleClipHoldTx } from "../credits";
import { effectiveSettings } from "../pipeline";
import { latestReframeAnalysis } from "../reframe";
import { keys, ensureParent, resolveKey, signUrl } from "../storage";
import { outputSize, type CropKeyframe } from "../ffmpeg";
import type { AssOptions } from "../subtitles";
import { loadTranscriptPayload, wordsForPayload } from "../transcribe";
import type { ClipRow, ClipSettings, JobRow, ProjectRow } from "../types";
import {
  MODAL_CALLBACK_MAX_BODY_BYTES,
  MODAL_JOB_KINDS,
  MODAL_PROTOCOL_VERSION,
  MODAL_SIGNATURE_HEADER,
  MODAL_TIMESTAMP_HEADER,
  parseModalCallback,
  signAttemptGrant,
  signRequest,
  signUploadGrant,
  verifyAttemptGrant,
  verifyRequestSignature,
  verifyUploadGrant,
  type ModalCallback,
  type ModalCompletedOutput,
  type ModalFileInput,
  type ModalFileOutput,
  type ModalManifest,
  type ModalRenderClipSpec,
} from "./protocol";

/**
 * Fly-side Modal handoff. This module owns all database transitions for a
 * remote attempt. The Modal worker never receives database or storage
 * credentials: it receives short-lived signed URLs and sends signed callbacks.
 */

const MAX_ATTEMPTS = 3;
const ATTEMPT_TTL_SECONDS = 2 * 60 * 60;
const INPUT_URL_TTL_SECONDS = 30 * 60;
const CANCEL_REAP_GRACE_SECONDS = 2 * 60;
const SUBMIT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 1024 * 1024 * 1024;
const THUMBNAIL_MAX_BYTES = 20 * 1024 * 1024;
const MODAL_HEARTBEAT_ID = "modal-dispatcher";
const ACTIVE_ATTEMPT = "('dispatching', 'submitted', 'running')";
const TERMINAL_ATTEMPT = new Set(["completed", "retry", "failed", "cancelled", "expired"]);

type AttemptRow = {
  id: string;
  job_id: string;
  attempt: number;
  status: string;
  modal_call_id: string | null;
  spec_json: string;
  outputs_json: string;
  last_seq: number;
  stage: string | null;
  progress: number;
  detail: string | null;
  eta_seconds: number | null;
  cancel_requested: number;
  submit_after: string | null;
  submit_errors: number;
  error_message: string | null;
  result_json: string | null;
  created_at: string;
  submitted_at: string | null;
  updated_at: string;
  completed_at: string | null;
  expires_at: string;
};

type StoredInput = { id: string; key: string; maxBytes: number };
type StoredSpec = {
  spec: ModalRenderClipSpec;
  inputs: StoredInput[];
  clipSettings: ClipSettings;
};
type StoredOutput = { id: string; key: string; maxBytes: number; contentType: string };

type ModalJobBuild =
  | {
      ok: true;
      attemptId: string;
      specJson: string;
      outputsJson: string;
      expiresAt: string;
    }
  | { ok: false; error: string };

export type DispatchResult = {
  ran: boolean;
  action?: "submitted" | "submit_failed" | "cancelled" | "failed" | "reaped" | "idle";
  attemptId?: string;
  jobId?: string;
  callId?: string;
  error?: string;
};

class HandoffError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function workerSecret(): string {
  return (process.env.WORKER_SECRET || "").trim();
}

function iso(ms = Date.now()): string {
  return new Date(ms).toISOString();
}

function withTransaction<T>(fn: () => T): T {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = fn();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      /* already rolled back */
    }
    throw error;
  }
}

function touchModalHeartbeat(activeAttempts: number) {
  try {
    const db = getDb();
    const queueDepth = Number(
      (db.prepare("SELECT COUNT(*) AS n FROM processing_jobs WHERE status = 'queued'").get() as { n: number }).n,
    );
    db.prepare(
      `INSERT INTO worker_heartbeats (worker_id, mode, pid, active_jobs, queue_depth, rss_mb, load1, last_seen_at)
       VALUES (?, 'modal', ?, ?, ?, NULL, NULL, ?)
       ON CONFLICT(worker_id) DO UPDATE SET
         mode = excluded.mode, pid = excluded.pid, active_jobs = excluded.active_jobs,
         queue_depth = excluded.queue_depth, last_seen_at = excluded.last_seen_at`,
    ).run(MODAL_HEARTBEAT_ID, process.pid, activeAttempts, queueDepth, now());
  } catch {
    /* Heartbeat is best effort, like the inline worker's. */
  }
}

function getAttempt(id: string): AttemptRow | undefined {
  return getDb().prepare("SELECT * FROM modal_attempts WHERE id = ?").get(id) as AttemptRow | undefined;
}

function getJob(id: string): JobRow | undefined {
  return getDb().prepare("SELECT * FROM processing_jobs WHERE id = ?").get(id) as JobRow | undefined;
}

function getClip(id: string | null): ClipRow | undefined {
  if (!id) return undefined;
  return getDb().prepare("SELECT * FROM clips WHERE id = ?").get(id) as ClipRow | undefined;
}

function getProject(id: string | null): ProjectRow | undefined {
  if (!id) return undefined;
  return getDb().prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
}

function parseStoredSpec(json: string): StoredSpec {
  const parsed = JSON.parse(json) as StoredSpec;
  if (!parsed || !parsed.spec || !Array.isArray(parsed.inputs) || !parsed.clipSettings) {
    throw new Error("Stored Modal attempt spec is invalid.");
  }
  return parsed;
}

function parseStoredOutputs(json: string): StoredOutput[] {
  const parsed = JSON.parse(json) as StoredOutput[];
  if (!Array.isArray(parsed) || !parsed.length) throw new Error("Stored Modal attempt outputs are invalid.");
  return parsed;
}

/* ------------------------------ Build the job ------------------------------ */

function buildRenderClipAttempt(job: JobRow): ModalJobBuild {
  const db = getDb();
  const clip = getClip(job.clip_id);
  const project = getProject(job.project_id);
  if (!clip) return { ok: false, error: "Clip not found." };
  if (!project || !project.original_video_key) return { ok: false, error: "The source video is missing." };
  if (!fs.existsSync(resolveKey(project.original_video_key))) {
    return { ok: false, error: "The source video file no longer exists." };
  }

  const settings = effectiveSettings(project, clip);
  const trimStart = Math.max(0, settings.trimStart ?? 0);
  const trimEnd = Math.max(0, settings.trimEnd ?? 0);
  const start = Math.min(clip.start_time + trimStart, clip.end_time - 1);
  const end = Math.max(start + 1, clip.end_time - trimEnd);
  if (start < 0 || end <= start) return { ok: false, error: "Clip timestamps fall outside the source video." };

  const aspect = settings.aspectRatio ?? "9:16";
  const quality = settings.resolution === 720 ? 720 : 1080;
  const size = outputSize(aspect, quality);

  const reframeMode = settings.reframeMode ?? "manual";
  let cropPath: CropKeyframe[] | undefined;
  if (reframeMode !== "manual" && reframeMode !== "center") {
    const analysis = latestReframeAnalysis(clip.id);
    if (analysis && analysis.keyframes.length >= 2) {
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

  let transcript = null;
  const transcriptRow = db
    .prepare("SELECT timestamps FROM transcripts WHERE project_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(project.id) as { timestamps: string } | undefined;
  if (transcriptRow) {
    try {
      transcript = loadTranscriptPayload(transcriptRow.timestamps);
    } catch {
      transcript = null;
    }
  }
  // Send only words that overlap this clip, not the whole transcript. The
  // worker builds captions with the same relative timings as the inline path.
  const words = transcript ? wordsForPayload(transcript).filter((w) => w.end > start && w.start < end) : [];
  const subtitle: AssOptions = {
    words,
    start,
    end,
    preset: settings.captionPreset ?? "bold",
    width: size.width,
    height: size.height,
    position: settings.captionPosition,
    size: settings.captionSize,
    primaryColor: settings.captionColor,
    highlightColor: settings.highlightColor,
    captionText: settings.captionText,
  };

  const maxInput = Math.max(1, config.maxUploadMb) * 1024 * 1024;
  const inputs: StoredInput[] = [{ id: "source", key: project.original_video_key, maxBytes: maxInput }];

  let watermarkPosition: string | undefined;
  if (settings.watermark && settings.watermarkKey) {
    try {
      if (fs.existsSync(resolveKey(settings.watermarkKey))) {
        inputs.push({ id: "watermark", key: settings.watermarkKey, maxBytes: Math.min(maxInput, 25 * 1024 * 1024) });
        watermarkPosition = settings.watermarkPosition || "bottom-right";
      }
    } catch {
      /* An unreadable watermark key is ignored, matching the inline render path. */
    }
  }

  const audioTracks: ModalRenderClipSpec["audioTracks"] = [];
  (settings.audioTracks ?? []).forEach((track, index) => {
    if (!track?.key) return;
    try {
      if (!fs.existsSync(resolveKey(track.key))) return;
      const inputId = `audio-${index}`;
      inputs.push({ id: inputId, key: track.key, maxBytes: maxInput });
      audioTracks.push({
        inputId,
        startSec: track.startSec,
        trimStart: track.trimStart,
        duration: track.duration,
        volume: track.volume,
        fadeIn: track.fadeIn,
        fadeOut: track.fadeOut,
        muted: track.muted,
      });
    } catch {
      /* Skip invalid optional audio tracks, as the local renderer does. */
    }
  });

  const spec: ModalRenderClipSpec = {
    start,
    end,
    trimStart,
    trimEnd,
    aspect,
    quality,
    volume: typeof settings.volume === "number" ? settings.volume : 1,
    normalizeAudio: Boolean(settings.normalizeAudio),
    background: settings.background ?? "none",
    cropX: settings.cropX ?? 0,
    cropY: settings.cropY ?? 0,
    cropPath,
    watermarkPosition,
    audioTracks,
    subtitle,
  };
  const outputs: StoredOutput[] = [
    {
      id: "video",
      key: keys.clipVideo(clip.user_id, clip.id),
      maxBytes: Math.min(MAX_OUTPUT_BYTES, maxInput),
      contentType: "video/mp4",
    },
    {
      id: "thumbnail",
      key: keys.clipThumb(clip.user_id, clip.id),
      maxBytes: THUMBNAIL_MAX_BYTES,
      contentType: "image/jpeg",
    },
  ];
  const clipSettings: ClipSettings = { ...settings, trimStart, trimEnd };
  return {
    ok: true,
    attemptId: uid(),
    specJson: JSON.stringify({ spec, inputs, clipSettings } satisfies StoredSpec),
    outputsJson: JSON.stringify(outputs),
    expiresAt: iso(Date.now() + ATTEMPT_TTL_SECONDS * 1000),
  };
}

/* ------------------------------ Claim and submit --------------------------- */

function claimNextModalJob(): { attemptId?: string; jobId?: string; error?: string } {
  return withTransaction(() => {
    const db = getDb();
    const ts = now();
    const placeholders = MODAL_JOB_KINDS.map(() => "?").join(", ");
    const job = db
      .prepare(
        `SELECT * FROM processing_jobs
         WHERE status = 'queued' AND type IN (${placeholders})
           AND (run_after IS NULL OR run_after <= ?)
           AND attempts < ?
           AND NOT EXISTS (
             SELECT 1 FROM modal_attempts
             WHERE modal_attempts.job_id = processing_jobs.id
               AND modal_attempts.status IN ${ACTIVE_ATTEMPT}
           )
         ORDER BY priority DESC, created_at ASC LIMIT 1`,
      )
      .get(...MODAL_JOB_KINDS, ts, MAX_ATTEMPTS) as JobRow | undefined;
    if (!job) return {};

    const attemptId = uid();
    const claimed = db
      .prepare(
        `UPDATE processing_jobs
         SET status = 'processing', attempts = attempts + 1, worker_id = ?, heartbeat_at = ?,
             stage = 'dispatching', progress = 1, detail = 'Sending job to Modal', error_message = NULL, updated_at = ?
         WHERE id = ? AND status = 'queued' AND attempts < ?`,
      )
      .run(`modal:${attemptId}`, ts, ts, job.id, MAX_ATTEMPTS);
    if (Number(claimed.changes) !== 1) return {};
    const claimedJob: JobRow = { ...job, status: "processing", attempts: job.attempts + 1, worker_id: `modal:${attemptId}` };

    if (job.type !== "render_clip") {
      db.prepare(
        "UPDATE processing_jobs SET status = 'failed', stage = 'failed', error_message = ?, updated_at = ? WHERE id = ?",
      ).run("This job type is not supported by the Modal worker.", ts, job.id);
      return { jobId: job.id, error: "This job type is not supported by the Modal worker." };
    }

    const built = buildRenderClipAttempt(claimedJob);
    if (!built.ok) {
      applyFailureTx(db, claimedJob, "failed", built.error, "failed");
      return { jobId: job.id, error: built.error };
    }

    db.prepare(
      `INSERT INTO modal_attempts
       (id, job_id, attempt, status, spec_json, outputs_json, created_at, updated_at, expires_at)
       VALUES (?, ?, ?, 'dispatching', ?, ?, ?, ?, ?)`,
    ).run(built.attemptId, job.id, claimedJob.attempts, built.specJson, built.outputsJson, ts, ts, built.expiresAt);
    if (claimedJob.clip_id) {
      db.prepare("UPDATE clips SET status = 'rendering', updated_at = ? WHERE id = ?").run(ts, claimedJob.clip_id);
    }
    return { attemptId: built.attemptId, jobId: job.id };
  });
}

function buildManifest(attempt: AttemptRow, job: JobRow, nowMs = Date.now()): ModalManifest {
  const stored = parseStoredSpec(attempt.spec_json);
  const expectedOutputs = parseStoredOutputs(attempt.outputs_json);
  const expiresAtMs = Date.parse(attempt.expires_at);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) throw new Error("This Modal attempt has expired.");
  const inputExpiry = Math.min(expiresAtMs, Math.floor(nowMs / 1000) + INPUT_URL_TTL_SECONDS);
  const baseUrl = config.appUrl.replace(/\/+$/, "");

  const inputs: ModalFileInput[] = stored.inputs.map((input) => ({
    id: input.id,
    url: `${baseUrl}${signUrl(input.key, Math.max(1, inputExpiry - Math.floor(nowMs / 1000)))}`,
    maxBytes: input.maxBytes,
    expiresAt: iso(inputExpiry * 1000),
  }));
  const outputs: ModalFileOutput[] = expectedOutputs.map((output) => {
    const token = signUploadGrant(
      {
        attemptId: attempt.id,
        outputId: output.id,
        key: output.key,
        maxBytes: output.maxBytes,
        expiresAt: Math.floor(expiresAtMs / 1000),
      },
      signingSecret(),
    );
    return {
      id: output.id,
      url: `${baseUrl}/api/worker/modal/uploads?token=${encodeURIComponent(token)}`,
      maxBytes: output.maxBytes,
      contentType: output.contentType,
      expiresAt: attempt.expires_at,
    };
  });
  const statusToken = signAttemptGrant(
    { attemptId: attempt.id, jobId: job.id, expiresAt: Math.floor(expiresAtMs / 1000) },
    signingSecret(),
  );

  return {
    v: MODAL_PROTOCOL_VERSION,
    attemptId: attempt.id,
    jobId: job.id,
    attempt: attempt.attempt,
    kind: "render_clip",
    issuedAt: iso(nowMs),
    expiresAt: attempt.expires_at,
    callbackUrl: `${baseUrl}/api/worker/modal/callback`,
    statusUrl: `${baseUrl}/api/worker/modal/jobs/${encodeURIComponent(attempt.id)}?token=${encodeURIComponent(statusToken)}`,
    inputs,
    outputs,
    spec: stored.spec,
  };
}

function submitRetryDelaySeconds(submitErrors: number): number {
  return Math.min(60, 5 * 2 ** Math.min(4, Math.max(0, submitErrors)));
}

async function submitModalAttempt(attemptId: string): Promise<DispatchResult> {
  const attempt = getAttempt(attemptId);
  if (!attempt) return { ran: false, action: "idle" };
  const job = getJob(attempt.job_id);
  if (!job) return { ran: false, action: "idle" };
  if (TERMINAL_ATTEMPT.has(attempt.status)) return { ran: false, action: "idle" };

  if (attempt.cancel_requested) {
    const cancelled = withTransaction(() => finalizeActiveAsCancelled(attempt.id));
    return { ran: true, action: "cancelled", attemptId: attempt.id, jobId: job.id, ...(cancelled ? {} : { error: "Already finished." }) };
  }

  const endpoint = config.modalEndpointUrl;
  if (!endpoint) return { ran: false, error: "MODAL_ENDPOINT_URL is not configured." };
  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    return { ran: true, action: "submit_failed", attemptId, jobId: job.id, error: "MODAL_ENDPOINT_URL is not a valid URL." };
  }
  const localHttp =
    parsedEndpoint.protocol === "http:" &&
    (["localhost", "127.0.0.1", "[::1]"].includes(parsedEndpoint.hostname));
  if (parsedEndpoint.protocol !== "https:" && !localHttp) {
    return {
      ran: true,
      action: "submit_failed",
      attemptId,
      jobId: job.id,
      error: "MODAL_ENDPOINT_URL must use HTTPS.",
    };
  }

  const secret = workerSecret();
  if (!secret) return { ran: false, error: "WORKER_SECRET is not configured." };

  let body: string;
  try {
    body = JSON.stringify(buildManifest(attempt, job));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not build the Modal job manifest.";
    withTransaction(() => applyFailureTx(getDb(), job, "failed", message, "failed"));
    return { ran: true, action: "failed", attemptId, jobId: job.id, error: message };
  }

  const signed = signRequest(secret, body);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        [MODAL_TIMESTAMP_HEADER]: signed.timestamp,
        [MODAL_SIGNATURE_HEADER]: signed.signature,
      },
      body,
      signal: AbortSignal.timeout(SUBMIT_TIMEOUT_MS),
    });
    const reply = (await res.json().catch(() => null)) as { accepted?: boolean; callId?: string; error?: string } | null;
    if (!res.ok || !reply?.accepted || !reply.callId) {
      throw new Error(reply?.error ? String(reply.error).slice(0, 200) : `Modal rejected the job (HTTP ${res.status}).`);
    }
    const ts = now();
    getDb()
      .prepare(
        `UPDATE modal_attempts
         SET status = CASE WHEN status = 'dispatching' THEN 'submitted' ELSE status END,
             modal_call_id = ?, submitted_at = COALESCE(submitted_at, ?),
             submit_errors = 0, error_message = NULL, updated_at = ?
         WHERE id = ? AND status IN ${ACTIVE_ATTEMPT}`,
      )
      .run(String(reply.callId).slice(0, 200), ts, ts, attemptId);
    touchModalHeartbeat(1);
    return { ran: true, action: "submitted", attemptId, jobId: job.id, callId: String(reply.callId) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Modal submission failed.";
    const errors = attempt.submit_errors + 1;
    const ts = Date.now();
    getDb()
      .prepare(
        `UPDATE modal_attempts
         SET submit_errors = ?, submit_after = ?, error_message = ?, updated_at = ?
         WHERE id = ? AND status IN ${ACTIVE_ATTEMPT}`,
      )
      .run(errors, iso(ts + submitRetryDelaySeconds(errors) * 1000), message.slice(0, 500), iso(ts), attemptId);
    return { ran: true, action: "submit_failed", attemptId, jobId: job.id, error: message.slice(0, 300) };
  }
}

/* ------------------------- Terminal state transitions ---------------------- */

function updateProjectAfterTerminal(db: ReturnType<typeof getDb>, job: JobRow, message: string, cancelled: boolean) {
  if (!job.project_id) return;
  db.prepare(
    "UPDATE projects SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ? AND status != 'completed'",
  ).run(cancelled ? "Processing cancelled by the user." : message, now(), job.project_id);
}

function applyRetryTx(db: ReturnType<typeof getDb>, job: JobRow, attempt: AttemptRow, message: string, retryAfterSeconds?: number): boolean {
  if (job.attempts >= MAX_ATTEMPTS) {
    applyFailureTx(db, job, "failed", message, "failed", attempt.id);
    return false;
  }
  const ts = now();
  const delay = retryAfterSeconds && retryAfterSeconds > 0 ? Math.min(3600, Math.ceil(retryAfterSeconds)) : job.attempts <= 1 ? 15 : 60;
  db.prepare(
    `UPDATE processing_jobs
     SET status = 'queued', stage = 'retrying', run_after = ?, error_message = ?, detail = ?,
         eta_seconds = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(iso(Date.now() + delay * 1000), message.slice(0, 1000), `Temporary error — retrying in ${delay}s`, ts, job.id);
  if (job.clip_id) {
    db.prepare("UPDATE clips SET status = 'ready', updated_at = ? WHERE id = ? AND status = 'rendering'").run(ts, job.clip_id);
  }
  if (job.project_id) {
    db.prepare(
      "UPDATE projects SET status = 'queued', error_message = ?, updated_at = ? WHERE id = ? AND status != 'completed'",
    ).run(`Temporary error — retrying automatically: ${message}`.slice(0, 1000), ts, job.project_id);
  }
  db.prepare(
    `UPDATE modal_attempts
     SET status = 'retry', error_message = ?, last_seq = MAX(last_seq, ?), completed_at = ?, updated_at = ?
     WHERE id = ? AND status IN ${ACTIVE_ATTEMPT}`,
  ).run(message.slice(0, 1000), attempt.last_seq, ts, ts, attempt.id);
  return true;
}

function applyFailureTx(
  db: ReturnType<typeof getDb>,
  job: JobRow,
  status: "failed" | "cancelled",
  message: string,
  stage: string,
  attemptId?: string,
  seq?: number,
) {
  const ts = now();
  const cancelled = status === "cancelled";
  const jobMessage = cancelled ? "Cancelled by user." : message.slice(0, 2000);
  db.prepare(
    `UPDATE processing_jobs
     SET status = ?, stage = ?, error_message = ?, detail = NULL, eta_seconds = NULL, updated_at = ?
     WHERE id = ?`,
  ).run(status, stage, jobMessage, ts, job.id);
  if (job.clip_id) {
    db.prepare("UPDATE clips SET status = 'ready', updated_at = ? WHERE id = ? AND status = 'rendering'").run(ts, job.clip_id);
    settleClipHoldTx(
      db,
      job.clip_id,
      false,
      cancelled ? "Clip render cancelled — credits refunded" : "Clip render failed — credits refunded",
    );
  }
  updateProjectAfterTerminal(db, job, message, cancelled);
  if (attemptId) {
    db.prepare(
      `UPDATE modal_attempts
       SET status = ?, error_message = ?, last_seq = MAX(last_seq, ?), completed_at = ?, updated_at = ?
       WHERE id = ? AND status IN ${ACTIVE_ATTEMPT}`,
    ).run(status, message.slice(0, 1000), seq ?? 0, ts, ts, attemptId);
  }
}

function finalizeActiveAsCancelled(attemptId: string): boolean {
  const db = getDb();
  const attempt = getAttempt(attemptId);
  if (!attempt || TERMINAL_ATTEMPT.has(attempt.status)) return false;
  const job = getJob(attempt.job_id);
  if (!job) return false;
  applyFailureTx(db, job, "cancelled", "Cancelled by user.", "cancelled", attempt.id, attempt.last_seq);
  return true;
}

/* ------------------------------ Signed callback ---------------------------- */

export function handleModalCallback(
  rawBody: string,
  headers: { get(name: string): string | null },
  nowMs = Date.now(),
): { status: number; body: Record<string, unknown> } {
  const secret = workerSecret();
  if (!secret) return { status: 503, body: { error: "WORKER_SECRET is not configured." } };
  if (Buffer.byteLength(rawBody, "utf8") > MODAL_CALLBACK_MAX_BODY_BYTES) {
    return { status: 413, body: { error: "Callback body is too large." } };
  }
  const verified = verifyRequestSignature({
    secret,
    body: rawBody,
    timestamp: headers.get(MODAL_TIMESTAMP_HEADER),
    signature: headers.get(MODAL_SIGNATURE_HEADER),
    nowMs,
  });
  if (!verified.ok) {
    const status = verified.reason === "not_configured" ? 503 : 401;
    return { status, body: { error: "Invalid or expired callback signature." } };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: "Callback body is not valid JSON." } };
  }
  const checked = parseModalCallback(parsed);
  if (!checked.ok) return { status: 400, body: { error: checked.error } };
  const callback = checked.value;

  try {
    const result = withTransaction(() => applyCallbackTx(callback, nowMs));
    touchModalHeartbeat(0);
    return result;
  } catch (error) {
    if (error instanceof HandoffError) return { status: error.status, body: { error: error.message } };
    console.error("[clipflow:modal] callback failed", error);
    return { status: 500, body: { error: "Callback could not be applied." } };
  }
}

function applyCallbackTx(callback: ModalCallback, nowMs: number): { status: number; body: Record<string, unknown> } {
  const db = getDb();
  const attempt = getAttempt(callback.attemptId);
  if (!attempt) throw new HandoffError(404, "Modal attempt not found.");
  if (attempt.job_id !== callback.jobId || attempt.attempt !== callback.attempt) {
    throw new HandoffError(409, "Callback does not match this attempt.");
  }
  if (callback.seq <= attempt.last_seq) {
    return { status: 200, body: { ok: true, duplicate: true, attemptStatus: attempt.status } };
  }
  if (TERMINAL_ATTEMPT.has(attempt.status)) {
    return { status: 200, body: { ok: true, ignored: true, attemptStatus: attempt.status } };
  }
  const job = getJob(attempt.job_id);
  if (!job) throw new HandoffError(404, "Processing job not found.");
  const ts = iso(nowMs);

  if (callback.event === "progress") {
    db.prepare(
      `UPDATE modal_attempts
       SET last_seq = ?, status = CASE WHEN status = 'dispatching' THEN 'submitted' ELSE 'running' END,
           stage = ?, progress = ?, detail = ?, eta_seconds = ?, updated_at = ?
       WHERE id = ? AND status IN ${ACTIVE_ATTEMPT}`,
    ).run(callback.seq, callback.stage, callback.progress, callback.detail ?? null, callback.etaSeconds ?? null, ts, attempt.id);
    db.prepare(
      `UPDATE processing_jobs
       SET status = 'processing', stage = ?, progress = ?, detail = ?, eta_seconds = ?, heartbeat_at = ?, updated_at = ?
       WHERE id = ? AND status = 'processing'`,
    ).run(callback.stage, callback.progress, callback.detail ?? null, callback.etaSeconds ?? null, ts, ts, job.id);
    if (job.project_id) {
      db.prepare("UPDATE projects SET error_message = NULL, updated_at = ? WHERE id = ? AND status != 'completed'").run(
        ts,
        job.project_id,
      );
    }
    return { status: 200, body: { ok: true, duplicate: false, cancelRequested: Boolean(attempt.cancel_requested) } };
  }

  if (callback.event === "retry") {
    if (attempt.cancel_requested) {
      applyFailureTx(db, job, "cancelled", "Cancelled by user.", "cancelled", attempt.id, callback.seq);
      return { status: 200, body: { ok: true, cancelled: true } };
    }
    db.prepare("UPDATE modal_attempts SET last_seq = ?, updated_at = ? WHERE id = ?").run(callback.seq, ts, attempt.id);
    const retried = applyRetryTx(db, job, { ...attempt, last_seq: callback.seq }, callback.error, callback.retryAfterSeconds);
    return { status: 200, body: { ok: true, retried, attemptStatus: retried ? "retry" : "failed" } };
  }

  if (callback.event === "failed") {
    if (attempt.cancel_requested) {
      applyFailureTx(db, job, "cancelled", "Cancelled by user.", "cancelled", attempt.id, callback.seq);
      return { status: 200, body: { ok: true, cancelled: true } };
    }
    applyFailureTx(db, job, "failed", callback.error, "failed", attempt.id, callback.seq);
    return { status: 200, body: { ok: true, attemptStatus: "failed" } };
  }

  if (callback.event === "cancelled") {
    applyFailureTx(db, job, "cancelled", callback.error || "Cancelled by user.", "cancelled", attempt.id, callback.seq);
    return { status: 200, body: { ok: true, attemptStatus: "cancelled" } };
  }

  // Completed: an explicit cancel always wins, even if the worker uploaded outputs.
  if (attempt.cancel_requested) {
    applyFailureTx(db, job, "cancelled", "Cancelled by user.", "cancelled", attempt.id, callback.seq);
    return { status: 200, body: { ok: true, cancelled: true } };
  }

  verifyCompletedOutputs(db, attempt, callback.outputs);
  const clip = getClip(job.clip_id);
  if (!clip) throw new HandoffError(409, "The clip for this Modal attempt no longer exists.");
  const stored = parseStoredSpec(attempt.spec_json);
  const expectedIds = parseStoredOutputs(attempt.outputs_json).map((o) => o.id);
  const videoKey = keys.clipVideo(clip.user_id, clip.id);
  const thumbKey = keys.clipThumb(clip.user_id, clip.id);
  if (!expectedIds.includes("video") || !expectedIds.includes("thumbnail")) {
    throw new HandoffError(409, "The stored Modal outputs are incomplete.");
  }

  db.prepare(
    "UPDATE clips SET video_key = ?, thumbnail_key = ?, status = 'rendered', settings = ?, updated_at = ? WHERE id = ?",
  ).run(videoKey, thumbKey, JSON.stringify(stored.clipSettings), ts, clip.id);
  settleClipHoldTx(db, clip.id, true);
  db.prepare(
    `UPDATE processing_jobs
     SET status = 'completed', stage = 'completed', progress = 100, error_message = NULL,
         detail = NULL, eta_seconds = NULL, heartbeat_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(ts, ts, job.id);
  db.prepare(
    `UPDATE modal_attempts
     SET status = 'completed', last_seq = ?, progress = 100, stage = 'completed', detail = NULL,
         eta_seconds = NULL, result_json = ?, completed_at = ?, updated_at = ?
     WHERE id = ? AND status IN ${ACTIVE_ATTEMPT}`,
  ).run(
    callback.seq,
    JSON.stringify({ outputs: callback.outputs, ...(callback.result ?? {}) }),
    ts,
    ts,
    attempt.id,
  );
  return { status: 200, body: { ok: true, attemptStatus: "completed" } };
}

function verifyCompletedOutputs(db: ReturnType<typeof getDb>, attempt: AttemptRow, outputs: ModalCompletedOutput[]) {
  const expected = parseStoredOutputs(attempt.outputs_json);
  const expectedIds = new Set(expected.map((o) => o.id));
  if (outputs.length !== expectedIds.size) {
    throw new HandoffError(409, "Completed callback does not contain every declared output.");
  }
  const seen = new Set<string>();
  for (const output of outputs) {
    if (!expectedIds.has(output.id) || seen.has(output.id)) {
      throw new HandoffError(409, "Completed callback contains an unexpected output.");
    }
    seen.add(output.id);
    const row = db
      .prepare("SELECT storage_key, size, sha256 FROM modal_outputs WHERE attempt_id = ? AND output_id = ?")
      .get(attempt.id, output.id) as { storage_key: string; size: number; sha256: string } | undefined;
    if (!row) throw new HandoffError(409, `Output "${output.id}" has not been uploaded.`);
    const expectedOutput = expected.find((o) => o.id === output.id)!;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolveKey(row.storage_key));
    } catch {
      throw new HandoffError(409, `Output "${output.id}" is missing from storage.`);
    }
    if (
      row.storage_key !== expectedOutput.key ||
      output.id !== expectedOutput.id ||
      Number(row.size) !== output.size ||
      Number(stat.size) !== output.size ||
      row.sha256 !== output.sha256
    ) {
      throw new HandoffError(409, `Output "${output.id}" does not match the uploaded file.`);
    }
  }
}

/* ------------------------- Signed output upload route ---------------------- */

export async function acceptModalUpload(
  req: Request,
  token: string | null,
  nowMs = Date.now(),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const grant = verifyUploadGrant(token, signingSecret(), nowMs);
  if (!grant) return { status: 403, body: { error: "This upload link is invalid or expired." } };
  const attempt = getAttempt(grant.attemptId);
  if (!attempt) return { status: 404, body: { error: "Modal attempt not found." } };

  const expected = (() => {
    try {
      return parseStoredOutputs(attempt.outputs_json).find((o) => o.id === grant.outputId);
    } catch {
      return undefined;
    }
  })();
  if (
    !expected ||
    expected.key !== grant.key ||
    expected.maxBytes !== grant.maxBytes ||
    !["dispatching", "submitted", "running"].includes(attempt.status) ||
    attempt.cancel_requested
  ) {
    return { status: 409, body: { error: "This upload is no longer allowed for this attempt." } };
  }
  if (Date.parse(attempt.expires_at) <= nowMs) {
    return { status: 409, body: { error: "This Modal attempt has expired." } };
  }
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared && declared > expected.maxBytes) {
    return { status: 413, body: { error: "Output is larger than the signed limit." } };
  }
  if (!req.body) return { status: 400, body: { error: "Upload body is empty." } };

  let target: string;
  try {
    target = resolveKey(expected.key);
  } catch {
    return { status: 400, body: { error: "Invalid output storage key." } };
  }
  ensureParent(target);
  const tmp = `${target}.modal-${attempt.id}-${grant.outputId}-${crypto.randomBytes(6).toString("hex")}.part`;
  const hash = crypto.createHash("sha256");
  let size = 0;
  let stream: fs.WriteStream | null = null;

  try {
    stream = fs.createWriteStream(tmp, { flags: "wx" });
    for await (const raw of req.body as unknown as AsyncIterable<Uint8Array>) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (!chunk.length) continue;
      size += chunk.length;
      if (size > expected.maxBytes) throw new HandoffError(413, "Output is larger than the signed limit.");
      hash.update(chunk);
      if (!stream.write(chunk)) await once(stream, "drain");
    }
    await new Promise<void>((resolve, reject) => {
      stream!.once("error", reject);
      stream!.end(() => resolve());
    });
    stream = null;
    if (size <= 0) throw new HandoffError(400, "Upload body is empty.");
    const digest = hash.digest("hex");

    return withTransaction(() => {
      const db = getDb();
      const current = getAttempt(attempt.id);
      if (
        !current ||
        !["dispatching", "submitted", "running"].includes(current.status) ||
        current.cancel_requested ||
        Date.parse(current.expires_at) <= nowMs
      ) {
        throw new HandoffError(409, "This upload is no longer allowed for this attempt.");
      }
      fs.renameSync(tmp, target);
      db.prepare(
        `INSERT INTO modal_outputs (attempt_id, output_id, storage_key, size, sha256, content_type, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(attempt_id, output_id) DO UPDATE SET
           storage_key = excluded.storage_key, size = excluded.size, sha256 = excluded.sha256,
           content_type = excluded.content_type, created_at = excluded.created_at`,
      ).run(attempt.id, expected.id, expected.key, size, digest, expected.contentType, iso(nowMs));
      db.prepare("UPDATE modal_attempts SET updated_at = ? WHERE id = ?").run(iso(nowMs), attempt.id);
      return { status: 201, body: { ok: true, outputId: expected.id, size, sha256: digest } };
    });
  } catch (error) {
    if (stream) stream.destroy();
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    if (error instanceof HandoffError) return { status: error.status, body: { error: error.message } };
    console.error("[clipflow:modal] output upload failed", error);
    return { status: 500, body: { error: "Could not save that output." } };
  }
}

/* -------------------- Signed status and cancellation poll ------------------ */

export function getModalAttemptStatus(
  attemptId: string,
  token: string | null,
  nowMs = Date.now(),
): { status: number; body: Record<string, unknown> } {
  const grant = verifyAttemptGrant(token, signingSecret(), nowMs);
  if (!grant || grant.attemptId !== attemptId) {
    return { status: 403, body: { error: "This status link is invalid or expired." } };
  }
  const attempt = getAttempt(attemptId);
  if (!attempt || attempt.job_id !== grant.jobId) return { status: 404, body: { error: "Modal attempt not found." } };
  const job = getJob(attempt.job_id);
  return {
    status: 200,
    body: {
      attemptId: attempt.id,
      jobId: attempt.job_id,
      attemptStatus: attempt.status,
      jobStatus: job?.status ?? null,
      cancelRequested: Boolean(attempt.cancel_requested) || Boolean(job?.cancel_requested),
      terminal: TERMINAL_ATTEMPT.has(attempt.status),
      expiresAt: attempt.expires_at,
    },
  };
}

/* ------------------------- Expiry / crashed worker sweep ------------------- */

export function reapExpiredModalAttempts(nowMs = Date.now()): number {
  const ts = iso(nowMs);
  const cancelCutoff = iso(nowMs - CANCEL_REAP_GRACE_SECONDS * 1000);
  const rows = getDb()
    .prepare(
      `SELECT id FROM modal_attempts
       WHERE status IN ${ACTIVE_ATTEMPT}
         AND (expires_at <= ? OR (cancel_requested = 1 AND updated_at <= ?))`,
    )
    .all(ts, cancelCutoff) as { id: string }[];
  let count = 0;
  for (const row of rows) {
    try {
      const done = withTransaction(() => reapAttemptTx(row.id, nowMs));
      if (done) count += 1;
    } catch (error) {
      console.error(`[clipflow:modal] could not reap attempt ${row.id}:`, error);
    }
  }
  return count;
}

function reapAttemptTx(attemptId: string, nowMs: number): boolean {
  const db = getDb();
  const attempt = getAttempt(attemptId);
  if (!attempt || TERMINAL_ATTEMPT.has(attempt.status)) return false;
  const job = getJob(attempt.job_id);
  if (!job) return false;
  const ts = iso(nowMs);

  if (attempt.cancel_requested) {
    applyFailureTx(db, job, "cancelled", "Cancelled by user.", "cancelled", attempt.id, attempt.last_seq);
    return true;
  }

  const message = "The Modal worker stopped reporting progress before the attempt expired.";
  if (job.attempts < MAX_ATTEMPTS) {
    db.prepare(
      `UPDATE modal_attempts
       SET status = 'expired', error_message = ?, completed_at = ?, updated_at = ?
       WHERE id = ? AND status IN ${ACTIVE_ATTEMPT}`,
    ).run(message, ts, ts, attempt.id);
    const nextDelay = job.attempts <= 1 ? 15 : 60;
    db.prepare(
      `UPDATE processing_jobs
       SET status = 'queued', stage = 'retrying', run_after = ?, error_message = ?, detail = ?,
           eta_seconds = NULL, updated_at = ?
       WHERE id = ?`,
    ).run(
      iso(nowMs + nextDelay * 1000),
      message,
      `Temporary error — retrying in ${nextDelay}s`,
      ts,
      job.id,
    );
    if (job.clip_id) {
      db.prepare("UPDATE clips SET status = 'ready', updated_at = ? WHERE id = ? AND status = 'rendering'").run(ts, job.clip_id);
    }
    if (job.project_id) {
      db.prepare(
        "UPDATE projects SET status = 'queued', error_message = ?, updated_at = ? WHERE id = ? AND status != 'completed'",
      ).run(`Temporary error — retrying automatically: ${message}`, ts, job.project_id);
    }
    return true;
  }

  applyFailureTx(db, job, "failed", message, "failed", attempt.id, attempt.last_seq);
  return true;
}

/* ------------------------------ Dispatch entry ----------------------------- */

/**
 * Called by the Fly dispatcher loop. It either retries a pending submission,
 * claims and submits one supported queued job, or reports idle. All writes are
 * idempotent: a repeated call never creates a second active attempt for a job.
 */
export async function dispatchNextModalJob(): Promise<DispatchResult> {
  const endpoint = config.modalEndpointUrl;
  if (!endpoint) return { ran: false, action: "idle", error: "MODAL_ENDPOINT_URL is not configured." };
  const secret = workerSecret();
  if (!secret) return { ran: false, action: "idle", error: "WORKER_SECRET is not configured." };

  const reaped = reapExpiredModalAttempts();
  if (reaped) touchModalHeartbeat(0);

  const ts = now();
  const pending = getDb()
    .prepare(
      `SELECT id FROM modal_attempts
       WHERE status = 'dispatching' AND (submit_after IS NULL OR submit_after <= ?) AND expires_at > ?
       ORDER BY created_at ASC LIMIT 1`,
    )
    .get(ts, ts) as { id: string } | undefined;
  if (pending) return submitModalAttempt(pending.id);

  const claimed = claimNextModalJob();
  if (!claimed.attemptId) {
    if (claimed.error) {
      return { ran: true, action: "failed", jobId: claimed.jobId, error: claimed.error };
    }
    return { ran: false, action: "idle" };
  }
  return submitModalAttempt(claimed.attemptId);
}

/** Used by tests and diagnostics. Never returns secret-bearing URL tokens. */
export function modalAttemptSummary(jobId: string) {
  const rows = getDb()
    .prepare(
      `SELECT id, attempt, status, modal_call_id, last_seq, cancel_requested, submit_errors,
              error_message, created_at, submitted_at, completed_at, expires_at
       FROM modal_attempts WHERE job_id = ? ORDER BY attempt ASC`,
    )
    .all(jobId) as Array<Record<string, unknown>>;
  return rows;
}

