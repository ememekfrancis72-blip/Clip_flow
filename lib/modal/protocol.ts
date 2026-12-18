import crypto from "node:crypto";
import type { AssOptions } from "../subtitles";
import type { CropKeyframe } from "../ffmpeg";

/**
 * Fly <-> Modal wire protocol. Keep this file free of database, filesystem and
 * Next.js imports so the Modal worker bundle stays small and both sides can be
 * tested against the same rules.
 */

export const MODAL_PROTOCOL_VERSION = 1 as const;
export const MODAL_CALLBACK_MAX_SKEW_SECONDS = 300;
export const MODAL_CALLBACK_MAX_BODY_BYTES = 2 * 1024 * 1024;

export const MODAL_TIMESTAMP_HEADER = "x-clipflow-timestamp";
export const MODAL_SIGNATURE_HEADER = "x-clipflow-signature";

export type ModalJobKind = "render_clip";
export const MODAL_JOB_KINDS: ModalJobKind[] = ["render_clip"];

export type ModalFileInput = {
  id: string;
  url: string;
  maxBytes: number;
  expiresAt: string;
};

export type ModalFileOutput = {
  id: string;
  url: string;
  maxBytes: number;
  contentType: string;
  expiresAt: string;
};

export type ModalAudioTrackSpec = {
  inputId: string;
  startSec?: number;
  trimStart?: number;
  duration?: number;
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
  muted?: boolean;
};

export type ModalRenderClipSpec = {
  start: number;
  end: number;
  trimStart: number;
  trimEnd: number;
  aspect: string;
  quality: 720 | 1080;
  volume: number;
  normalizeAudio: boolean;
  background: "none" | "blur";
  cropX: number;
  cropY: number;
  cropPath?: CropKeyframe[];
  watermarkPosition?: string;
  audioTracks: ModalAudioTrackSpec[];
  subtitle: AssOptions;
};

export type ModalJobSpec = {
  render_clip: ModalRenderClipSpec;
};

export type ModalManifest<K extends ModalJobKind = ModalJobKind> = {
  v: typeof MODAL_PROTOCOL_VERSION;
  attemptId: string;
  jobId: string;
  attempt: number;
  kind: K;
  issuedAt: string;
  expiresAt: string;
  callbackUrl: string;
  statusUrl: string;
  inputs: ModalFileInput[];
  outputs: ModalFileOutput[];
  spec: ModalJobSpec[K];
};

export type ModalCompletedOutput = {
  id: string;
  size: number;
  sha256: string;
};

export type ModalCallbackEvent =
  | {
      event: "progress";
      stage: string;
      progress: number;
      detail?: string | null;
      etaSeconds?: number | null;
    }
  | {
      event: "retry";
      error: string;
      retryAfterSeconds?: number;
      stage?: string;
      progress?: number;
    }
  | {
      event: "failed";
      error: string;
      stage?: string;
    }
  | {
      event: "cancelled";
      error?: string;
    }
  | {
      event: "completed";
      outputs: ModalCompletedOutput[];
      result?: Record<string, unknown>;
    };

export type ModalCallback = ModalCallbackEvent & {
  v: typeof MODAL_PROTOCOL_VERSION;
  attemptId: string;
  jobId: string;
  attempt: number;
  seq: number;
  sentAt: string;
};

/* --------------------------------- Signing -------------------------------- */

/** Constant-time comparison for two strings of any length. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) {
    // Still compare a same-length dummy value so length leaks do not skip work.
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

/**
 * HMAC over an exact request body and Unix timestamp (seconds). The timestamp
 * is inside the signed data, so it cannot be changed without the secret.
 */
export function signRequest(
  secret: string,
  body: string | Buffer,
  timestamp: number = Math.floor(Date.now() / 1000),
): { timestamp: string; signature: string } {
  if (!secret) throw new Error("A signing secret is required.");
  const raw = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}\n`)
    .update(raw)
    .digest("hex");
  return { timestamp: String(timestamp), signature };
}

export function verifyRequestSignature(params: {
  secret: string;
  body: string | Buffer;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  nowMs?: number;
  maxSkewSeconds?: number;
}): { ok: true } | { ok: false; reason: string } {
  const { secret, body, timestamp, signature } = params;
  if (!secret) return { ok: false, reason: "not_configured" };
  if (!timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) {
    return { ok: false, reason: "missing_signature" };
  }
  const ts = Number(timestamp);
  const now = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const maxSkew = params.maxSkewSeconds ?? MODAL_CALLBACK_MAX_SKEW_SECONDS;
  if (!Number.isFinite(ts) || Math.abs(now - ts) > maxSkew) {
    return { ok: false, reason: "expired_signature" };
  }
  const expected = signRequest(secret, body, ts).signature;
  return safeEqual(signature.toLowerCase(), expected) ? { ok: true } : { ok: false, reason: "bad_signature" };
}

export function authorizationMatches(header: string | null | undefined, secret: string): boolean {
  if (!secret || !header) return false;
  const provided = header.replace(/^Bearer\s+/i, "").trim();
  return safeEqual(provided, secret);
}

/* ------------------------- Scoped capability tokens ------------------------ */

type UploadGrant = {
  v: 1;
  t: "upload";
  a: string;
  o: string;
  k: string;
  m: number;
  e: number;
};

type AttemptGrant = {
  v: 1;
  t: "attempt";
  a: string;
  j: string;
  e: number;
};

function signCapability(purpose: string, payload: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(`${purpose}:${payload}`).digest("base64url");
}

function encodeCapability<T extends { e: number }>(purpose: string, value: T, secret: string): string {
  const payload = Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return `${payload}.${signCapability(purpose, payload, secret)}`;
}

function decodeCapability<T extends { v: 1; t: string; e: number }>(
  purpose: string,
  token: string | null | undefined,
  expectedType: T["t"],
  secret: string,
  nowMs = Date.now(),
): T | null {
  if (!token || !secret) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) return null;
  const expected = signCapability(purpose, payload, secret);
  if (!safeEqual(signature, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as T;
    if (parsed.v !== 1 || parsed.t !== expectedType) return null;
    if (!Number.isFinite(parsed.e) || parsed.e <= Math.floor(nowMs / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Write-only capability for exactly one output key of one Modal attempt. */
export function signUploadGrant(
  grant: { attemptId: string; outputId: string; key: string; maxBytes: number; expiresAt: number },
  secret: string,
): string {
  const value: UploadGrant = {
    v: 1,
    t: "upload",
    a: grant.attemptId,
    o: grant.outputId,
    k: grant.key,
    m: grant.maxBytes,
    e: Math.floor(grant.expiresAt),
  };
  return encodeCapability("upload", value, secret);
}

export function verifyUploadGrant(
  token: string | null | undefined,
  secret: string,
  nowMs = Date.now(),
): { attemptId: string; outputId: string; key: string; maxBytes: number; expiresAt: number } | null {
  const grant = decodeCapability<UploadGrant>("upload", token, "upload", secret, nowMs);
  if (!grant || !grant.a || !grant.o || !grant.k || !Number.isFinite(grant.m) || grant.m <= 0) return null;
  return {
    attemptId: grant.a,
    outputId: grant.o,
    key: grant.k,
    maxBytes: grant.m,
    expiresAt: grant.e,
  };
}

/** Read-only capability for the worker to check cancellation/status. */
export function signAttemptGrant(
  grant: { attemptId: string; jobId: string; expiresAt: number },
  secret: string,
): string {
  const value: AttemptGrant = {
    v: 1,
    t: "attempt",
    a: grant.attemptId,
    j: grant.jobId,
    e: Math.floor(grant.expiresAt),
  };
  return encodeCapability("attempt", value, secret);
}

export function verifyAttemptGrant(
  token: string | null | undefined,
  secret: string,
  nowMs = Date.now(),
): { attemptId: string; jobId: string; expiresAt: number } | null {
  const grant = decodeCapability<AttemptGrant>("attempt", token, "attempt", secret, nowMs);
  if (!grant || !grant.a || !grant.j) return null;
  return { attemptId: grant.a, jobId: grant.j, expiresAt: grant.e };
}

/* ------------------------------ Validation -------------------------------- */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

const boundedString = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

export function parseModalCallback(raw: unknown): { ok: true; value: ModalCallback } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "Callback body must be a JSON object." };
  if (raw.v !== MODAL_PROTOCOL_VERSION) return { ok: false, error: "Unsupported callback version." };
  if (!boundedString(raw.attemptId, 120)) return { ok: false, error: "Missing attemptId." };
  if (!boundedString(raw.jobId, 120)) return { ok: false, error: "Missing jobId." };
  if (!Number.isInteger(raw.attempt) || Number(raw.attempt) < 1) return { ok: false, error: "Invalid attempt." };
  if (!Number.isInteger(raw.seq) || Number(raw.seq) < 1 || Number(raw.seq) > 1_000_000) {
    return { ok: false, error: "Invalid sequence." };
  }
  if (!boundedString(raw.sentAt, 40) || !Number.isFinite(Date.parse(raw.sentAt))) {
    return { ok: false, error: "Invalid sentAt." };
  }
  const event = raw.event;
  const base = {
    v: MODAL_PROTOCOL_VERSION,
    attemptId: raw.attemptId,
    jobId: raw.jobId,
    attempt: Number(raw.attempt),
    seq: Number(raw.seq),
    sentAt: raw.sentAt,
  };

  if (event === "progress") {
    if (!boundedString(raw.stage, 80)) return { ok: false, error: "Missing progress stage." };
    if (!Number.isFinite(raw.progress)) return { ok: false, error: "Invalid progress value." };
    return {
      ok: true,
      value: {
        ...base,
        event,
        stage: raw.stage,
        progress: Math.max(0, Math.min(99, Math.round(Number(raw.progress)))),
        detail: typeof raw.detail === "string" ? raw.detail.slice(0, 500) : null,
        etaSeconds: Number.isFinite(raw.etaSeconds) ? Math.max(0, Math.round(Number(raw.etaSeconds))) : null,
      },
    };
  }
  if (event === "retry") {
    if (!boundedString(raw.error, 2000)) return { ok: false, error: "Missing retry error." };
    return {
      ok: true,
      value: {
        ...base,
        event,
        error: raw.error,
        retryAfterSeconds: Number.isFinite(raw.retryAfterSeconds)
          ? Math.max(1, Math.min(3600, Math.ceil(Number(raw.retryAfterSeconds))))
          : undefined,
        stage: typeof raw.stage === "string" ? raw.stage.slice(0, 80) : undefined,
        progress: Number.isFinite(raw.progress) ? Math.max(0, Math.min(99, Math.round(Number(raw.progress)))) : undefined,
      },
    };
  }
  if (event === "failed") {
    if (!boundedString(raw.error, 2000)) return { ok: false, error: "Missing failure error." };
    return {
      ok: true,
      value: {
        ...base,
        event,
        error: raw.error,
        stage: typeof raw.stage === "string" ? raw.stage.slice(0, 80) : undefined,
      },
    };
  }
  if (event === "cancelled") {
    return {
      ok: true,
      value: {
        ...base,
        event,
        error: typeof raw.error === "string" ? raw.error.slice(0, 500) : undefined,
      },
    };
  }
  if (event === "completed") {
    if (!Array.isArray(raw.outputs) || raw.outputs.length > 32) {
      return { ok: false, error: "Completed callback needs an outputs array." };
    }
    const outputs: ModalCompletedOutput[] = [];
    for (const item of raw.outputs) {
      if (!isRecord(item)) return { ok: false, error: "Invalid completed output." };
      if (!boundedString(item.id, 64) || !Number.isInteger(item.size) || Number(item.size) < 1) {
        return { ok: false, error: "Invalid completed output id or size." };
      }
      if (!boundedString(item.sha256, 64) || !/^[a-f0-9]{64}$/.test(item.sha256)) {
        return { ok: false, error: "Invalid completed output digest." };
      }
      outputs.push({ id: item.id, size: Number(item.size), sha256: item.sha256 });
    }
    if (!outputs.length) return { ok: false, error: "Completed callback has no outputs." };
    return {
      ok: true,
      value: {
        ...base,
        event,
        outputs,
        result: isRecord(raw.result) ? (raw.result as Record<string, unknown>) : undefined,
      },
    };
  }
  return { ok: false, error: "Unknown callback event." };
}
