import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config, signingSecret } from "./config";
import { ensureParent, resolveKey, workPath } from "./storage";

/** Chunk size for resumable uploads. Kept at 6 MB so in-flight uploads still resume. */
export const UPLOAD_CHUNK_SIZE = 6 * 1024 * 1024;

export type UploadState = {
  chunkSize: number;
  totalChunks: number;
  totalSize: number;
  received: number[];
  updatedAt: string;
};

/* ------------------------------ Signed upload URLs -------------------------- */

type TokenPayload = { u: string; i: string; e: number };

/**
 * Short-lived HMAC token that authorises chunk uploads for one upload session.
 * It lets the browser send chunks to signed URLs without putting the session
 * cookie or any secret in the URL.
 */
export function signUploadToken(uploadId: string, userId: string, ttlSeconds = config.uploadTokenTtlSeconds): { token: string; expiresAt: number } {
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = Buffer.from(JSON.stringify({ u: userId, i: uploadId, e: expiresAt } satisfies TokenPayload)).toString("base64url");
  const sig = crypto.createHmac("sha256", signingSecret()).update(`upload:${payload}`).digest("base64url");
  return { token: `${payload}.${sig}`, expiresAt };
}

export function verifyUploadToken(token: string | null | undefined): { uploadId: string; userId: string } | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = crypto.createHmac("sha256", signingSecret()).update(`upload:${payload}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as TokenPayload;
    if (!data.u || !data.i || !data.e) return null;
    if (data.e < Math.floor(Date.now() / 1000)) return null;
    return { uploadId: data.i, userId: data.u };
  } catch {
    return null;
  }
}

/* ------------------------------- Upload manifest ---------------------------- */

export function uploadStatePath(projectId: string) {
  return workPath(projectId, "upload-state.json");
}

/** Legacy uploads stored one file per chunk; new uploads write in place. */
export function legacyPartsDir(projectId: string) {
  return workPath(projectId, "parts");
}

export function readUploadState(projectId: string): UploadState | null {
  try {
    const raw = fs.readFileSync(uploadStatePath(projectId), "utf8");
    const parsed = JSON.parse(raw) as UploadState;
    if (!parsed || !Array.isArray(parsed.received)) return null;
    return parsed;
  } catch {
    return null;
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __clipflowUploadQueues: Map<string, Promise<void>> | undefined;
}

function withUploadLock<T>(projectId: string, fn: () => Promise<T> | T): Promise<T> {
  const queues = (globalThis.__clipflowUploadQueues ??= new Map());
  const prev = queues.get(projectId) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(projectId, tail);
  void tail.finally(() => {
    if (queues.get(projectId) === tail) queues.delete(projectId);
  });
  return run;
}

function writeStateAtomic(projectId: string, state: UploadState) {
  const target = uploadStatePath(projectId);
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, target);
}

export function initUploadState(projectId: string, totalSize: number, chunkSize = UPLOAD_CHUNK_SIZE): UploadState {
  const state: UploadState = {
    chunkSize,
    totalChunks: Math.max(1, Math.ceil(totalSize / chunkSize)),
    totalSize,
    received: [],
    updatedAt: new Date().toISOString(),
  };
  writeStateAtomic(projectId, state);
  return state;
}

export function receivedChunks(projectId: string, totalSize: number): number[] {
  const state = readUploadState(projectId);
  if (state) return [...state.received].sort((a, b) => a - b);
  // Legacy sessions: part-N files inside work/<id>/parts.
  const dir = legacyPartsDir(projectId);
  const total = Math.max(1, Math.ceil(totalSize / UPLOAD_CHUNK_SIZE));
  const received: number[] = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      const m = /^part-(\d+)$/.exec(name);
      if (!m) continue;
      const index = Number(m[1]);
      if (index < 0 || index >= total) continue;
      const expected = index === total - 1 ? totalSize - index * UPLOAD_CHUNK_SIZE : UPLOAD_CHUNK_SIZE;
      try {
        if (fs.statSync(path.join(dir, name)).size === expected) received.push(index);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* no legacy folder */
  }
  return received.sort((a, b) => a - b);
}

export function markChunkReceived(projectId: string, index: number, totalSize: number, chunkSize = UPLOAD_CHUNK_SIZE, totalChunks?: number) {
  return withUploadLock(projectId, () => {
    let state = readUploadState(projectId);
    if (!state) {
      state = {
        chunkSize,
        totalChunks: totalChunks ?? Math.max(1, Math.ceil(totalSize / chunkSize)),
        totalSize,
        received: [],
        updatedAt: new Date().toISOString(),
      };
    }
    if (!state.received.includes(index)) state.received.push(index);
    state.received.sort((a, b) => a - b);
    state.updatedAt = new Date().toISOString();
    writeStateAtomic(projectId, state);
    return state;
  });
}

/* ---------------------------- Streaming chunk writer ------------------------ */

/**
 * Streams one request body straight into the target file at the chunk offset.
 * No whole-chunk buffer, and no final concatenation pass: chunks land in their
 * final position, so the upload is resumable and finalize is O(1) disk I/O.
 */
export async function writeChunkAtOffset(args: {
  target: string;
  index: number;
  expectedBytes: number;
  chunkSize: number;
  body: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array> | null;
}): Promise<{ bytes: number }> {
  const { target, index, expectedBytes, chunkSize, body } = args;
  if (!body) throw new UploadWriteError(400, "The chunk body is empty.");
  ensureParent(target);
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(target, "r+");
  } catch {
    handle = await fs.promises.open(target, "w+");
  }
  const offset = index * chunkSize;
  let written = 0;
  try {
    for await (const raw of body as AsyncIterable<Uint8Array>) {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (!buf.length) continue;
      if (written + buf.length > expectedBytes) {
        throw new UploadWriteError(400, `Chunk ${index} is larger than the expected ${expectedBytes} bytes.`);
      }
      // The write position must include bytes received in earlier stream
      // pieces, otherwise each piece overwrites the start of the chunk.
      let done = 0;
      while (done < buf.length) {
        const { bytesWritten } = await handle.write(
          buf,
          done,
          buf.length - done,
          offset + written + done,
        );
        if (!bytesWritten) throw new UploadWriteError(500, "Could not write the upload chunk to disk.");
        done += bytesWritten;
      }
      written += buf.length;
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
  if (written !== expectedBytes) {
    throw new UploadWriteError(400, `Chunk ${index} has ${written} bytes but ${expectedBytes} were expected.`);
  }
  return { bytes: written };
}

export class UploadWriteError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Old-style finalize: joins work/<id>/parts/part-N files into the target. */
export async function assembleLegacyParts(projectId: string, target: string, totalSize: number): Promise<void> {
  const partsDir = legacyPartsDir(projectId);
  const totalChunks = Math.ceil(totalSize / UPLOAD_CHUNK_SIZE);
  ensureParent(target);
  const out = fs.createWriteStream(target);
  await new Promise<void>((resolve, reject) => {
    out.once("open", () => resolve());
    out.once("error", reject);
  });
  try {
    for (let i = 0; i < totalChunks; i += 1) {
      const partPath = path.join(partsDir, `part-${i}`);
      if (!fs.existsSync(partPath)) throw new UploadWriteError(400, `Upload is missing part ${i + 1} of ${totalChunks}.`);
      await new Promise<void>((resolve, reject) => {
        const stream = fs.createReadStream(partPath);
        stream.on("error", reject);
        stream.on("end", () => resolve());
        stream.pipe(out, { end: false });
      });
    }
    await new Promise<void>((resolve) => out.end(() => resolve()));
    const stat = fs.statSync(target);
    if (stat.size !== totalSize) throw new UploadWriteError(400, `Uploaded file is ${stat.size} bytes but ${totalSize} were expected.`);
  } catch (error) {
    out.destroy();
    throw error;
  }
}

export function uploadTargetPath(originalVideoKey: string): string {
  return resolveKey(originalVideoKey);
}
