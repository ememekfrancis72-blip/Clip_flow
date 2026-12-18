import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "./config";
import { getDb, now } from "./db";
import { WORK, resolveKey } from "./storage";

/** Thrown inside a job when the user has cancelled it. Not a failure. */
export class JobCancelledError extends Error {
  constructor(message = "Processing cancelled by the user.") {
    super(message);
    this.name = "JobCancelledError";
  }
}

/** Logs a measured stage duration so performance is visible in server logs. */
export function logStage(jobId: string, stage: string, ms: number, detail?: string) {
  console.log(`[clipflow:perf] job=${jobId} stage=${stage} ms=${Math.round(ms)}${detail ? ` ${detail}` : ""}`);
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

/**
 * Content fingerprint for a local video: size, mtime and hashes of three 1 MB
 * samples (start, middle, end). Fast even for multi-gigabyte files, and it
 * changes when the file is replaced or edited.
 */
export function videoFingerprint(file: string): string {
  try {
    const stat = fs.statSync(file);
    const fd = fs.openSync(file, "r");
    try {
      const sample = Math.min(1024 * 1024, stat.size);
      const hash = crypto.createHash("sha256");
      hash.update(`${stat.size}:${Math.round(stat.mtimeMs)}:`);
      const buf = Buffer.allocUnsafe(sample);
      const offsets = stat.size <= sample * 3 ? [0] : [0, Math.floor((stat.size - sample) / 2), stat.size - sample];
      for (const offset of offsets) {
        const read = fs.readSync(fd, buf, 0, sample, offset);
        hash.update(buf.subarray(0, read));
      }
      return hash.digest("hex").slice(0, 40);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return `missing:${file}`;
  }
}

/** Stable hash for a set of analysis settings. */
export function hashConfig(value: unknown): string {
  return sha256Hex(JSON.stringify(value)).slice(0, 24);
}

/* ------------------------------ Analysis cache ----------------------------- */

export type CacheKind = "transcript" | "audio" | "moments";

export function cacheKey(kind: CacheKind, fingerprint: string, configHash: string): string {
  return `${kind}:${fingerprint}:${configHash}`;
}

export function cacheGet<T>(kind: CacheKind, fingerprint: string, configHash: string): T | null {
  try {
    const row = getDb()
      .prepare("SELECT payload, expires_at FROM analysis_cache WHERE cache_key = ?")
      .get(cacheKey(kind, fingerprint, configHash)) as { payload: string; expires_at: string | null } | undefined;
    if (!row) return null;
    if (row.expires_at && row.expires_at < now()) {
      getDb().prepare("DELETE FROM analysis_cache WHERE cache_key = ?").run(cacheKey(kind, fingerprint, configHash));
      return null;
    }
    return JSON.parse(row.payload) as T;
  } catch {
    return null;
  }
}

export function cacheSet(kind: CacheKind, fingerprint: string, configHash: string, payload: unknown) {
  try {
    const created = now();
    const expires = new Date(Date.now() + config.analysisCacheTtlDays * 86_400_000).toISOString();
    getDb()
      .prepare(
        `INSERT OR REPLACE INTO analysis_cache (cache_key, kind, video_fingerprint, config_hash, payload, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(cacheKey(kind, fingerprint, configHash), kind, fingerprint, configHash, JSON.stringify(payload), created, expires);
    cleanupExpiredCache();
  } catch {
    /* cache is best-effort */
  }
}

let lastCacheSweep = 0;
export function cleanupExpiredCache() {
  if (Date.now() - lastCacheSweep < 10 * 60_000) return;
  lastCacheSweep = Date.now();
  try {
    getDb().prepare("DELETE FROM analysis_cache WHERE expires_at IS NOT NULL AND expires_at < ?").run(now());
  } catch {
    /* ignore */
  }
}

/* ---------------------------- Temporary work files -------------------------- */

let lastWorkSweep = 0;

/**
 * Removes expired intermediate work folders (audio, frames, partial renders)
 * so temp storage cannot grow forever. Skips folders for active jobs and
 * anything modified within the retention window.
 */
export function cleanupExpiredWork(maxAgeHours = config.workRetentionHours) {
  if (Date.now() - lastWorkSweep < 30 * 60_000) return 0;
  lastWorkSweep = Date.now();
  const cutoff = Date.now() - maxAgeHours * 3_600_000;
  let removed = 0;
  let db: ReturnType<typeof getDb> | null = null;
  try {
    db = getDb();
  } catch {
    db = null;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(WORK, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(WORK, entry.name);
    try {
      const stat = fs.statSync(dir);
      if (stat.mtimeMs > cutoff) continue;
      if (!entry.name.startsWith("voice-") && db) {
        const active = db
          .prepare("SELECT 1 AS x FROM processing_jobs WHERE project_id = ? AND status IN ('queued','processing') LIMIT 1")
          .get(entry.name);
        if (active) continue;
      }
      fs.rmSync(dir, { recursive: true, force: true });
      removed += 1;
    } catch {
      /* ignore */
    }
  }
  if (removed) console.log(`[clipflow:perf] removed ${removed} expired work folders`);
  return removed;
}

/* --------------------------------- Semaphore -------------------------------- */

/** Small async semaphore: limits concurrent FFmpeg/transcription work. */
export class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];
  constructor(private readonly limit: number) {}
  async acquire(): Promise<() => void> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    };
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export const ffmpegLimiter = new Semaphore(config.ffmpegConcurrency);

/** Runs tasks with bounded concurrency; preserves result order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function memorySummary() {
  const mem = process.memoryUsage();
  let load1 = 0;
  try {
    load1 = os.loadavg()[0] ?? 0;
  } catch {
    load1 = 0;
  }
  return { rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10, load1: Math.round(load1 * 100) / 100 };
}

/** Resolves a possibly relative work path safely. */
export function workDirSize(dir: string): number {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) total += workDirSize(p);
      else total += fs.statSync(p).size;
    }
  } catch {
    /* ignore */
  }
  return total;
}

export function resolveOrNull(key: string | null | undefined): string | null {
  if (!key) return null;
  try {
    return resolveKey(key);
  } catch {
    return null;
  }
}
