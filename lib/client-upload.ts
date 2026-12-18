/**
 * Browser-side resumable uploader. Shared by the upload studio and the
 * "attach source" flow.
 *
 * - Chunks are sent in parallel with a concurrency that adapts to the network.
 * - Each chunk can retry with exponential backoff and jitter.
 * - The server keeps a manifest, so a reload or dropped connection resumes
 *   with only the missing chunks.
 * - Progress, speed and remaining time come from real XHR upload events.
 */

export type UploadInitResponse = {
  uploadId?: string;
  projectId?: string;
  uploadUrl?: string;
  token?: string;
  chunkSize?: number;
  totalChunks?: number;
  concurrency?: number;
  error?: string;
};

export type UploadStats = {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBps: number;
  etaSeconds: number | null;
  activeChunks: number;
  totalChunks: number;
  completedChunks: number;
};

const FALLBACK_CHUNK = 6 * 1024 * 1024;

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "—";
  if (bytesPerSecond >= 1024 * 1024) return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bytesPerSecond >= 1024) return `${Math.round(bytesPerSecond / 1024)} KB/s`;
  return `${Math.round(bytesPerSecond)} B/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "";
  const s = Math.round(seconds);
  if (s < 60) return `${Math.max(1, s)}s left`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  if (m < 60) return `${m}m ${rest}s left`;
  return `${Math.floor(m / 60)}h ${m % 60}m left`;
}

/**
 * Checks the file before any bytes are sent: extension, MIME (when present),
 * size, and the first bytes of the container so a renamed image or text file
 * fails immediately instead of at the end of the upload.
 */
export async function validateVideoForUpload(file: File, maxUploadMb: number): Promise<string | null> {
  const lower = file.name.toLowerCase();
  if (!/\.(mp4|mov|webm)$/.test(lower)) {
    return "Unsupported file type. Choose an MP4, MOV or WebM video.";
  }
  if (file.type && !file.type.startsWith("video/") && file.type !== "application/octet-stream") {
    return "That file does not look like a video. Choose an MP4, MOV or WebM video.";
  }
  if (!file.size) return "That file is empty.";
  if (file.size > maxUploadMb * 1024 * 1024) {
    return `That file is larger than the ${maxUploadMb} MB upload limit.`;
  }
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const ascii = (a: number, b: number) => String.fromCharCode(...head.slice(a, b));
    const brand = head.length >= 12 ? ascii(4, 8) : "";
    const looksMp4 = ["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(brand);
    const looksWebm = head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    if (!looksMp4 && !looksWebm) {
      return "That file is not a readable MP4, MOV or WebM video. Choose the original video file.";
    }
  } catch {
    /* If the browser cannot read the header, let the server verify it. */
  }
  return null;
}

function abortError(): Error {
  try {
    return new DOMException("Upload cancelled.", "AbortError");
  } catch {
    return new Error("Upload cancelled.");
  }
}

export function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: string }).name === "AbortError");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

class ChunkError extends Error {
  status: number;
  retryable: boolean;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.retryable = status === 0 || status === 408 || status === 429 || status >= 500;
  }
}

function putChunk(args: {
  url: string;
  blob: Blob;
  signal: AbortSignal;
  onLoaded: (loaded: number) => void;
  attempt: number;
  chunkBytes: number;
}): Promise<void> {
  const { url, blob, signal, onLoaded, attempt, chunkBytes } = args;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        /* ignore */
      }
      finish(() => reject(abortError()));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    xhr.open("PUT", url, true);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    // Generous timeout that still catches a silently dead connection. Grows on retries.
    xhr.timeout = Math.max(60_000, Math.min(10 * 60_000, Math.round((chunkBytes / (40 * 1024)) * 1000) * (attempt + 1)));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onLoaded(Math.min(event.loaded, chunkBytes));
    };
    xhr.onload = () => {
      finish(() => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onLoaded(chunkBytes);
          resolve();
          return;
        }
        let message = `Upload part failed (HTTP ${xhr.status}).`;
        try {
          const body = JSON.parse(xhr.responseText) as { error?: string };
          if (body.error) message = body.error;
        } catch {
          /* ignore */
        }
        reject(new ChunkError(xhr.status, message));
      });
    };
    xhr.onerror = () => finish(() => reject(new ChunkError(0, "Network error while uploading. Retrying…")));
    xhr.ontimeout = () => finish(() => reject(new ChunkError(0, "The upload timed out. Retrying…")));
    xhr.onabort = () => finish(() => reject(abortError()));
    xhr.send(blob);
  });
}

function pickConcurrency(serverHint: number | undefined): number {
  const nav = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  const base = Math.max(1, Math.min(6, serverHint || 3));
  if (nav.connection?.saveData) return 1;
  const type = nav.connection?.effectiveType ?? "";
  if (type.includes("2g")) return 1;
  if (type.includes("3g")) return Math.min(base, 2);
  return Math.min(base, 4);
}

export async function resumableUpload(opts: {
  file: File;
  init: () => Promise<UploadInitResponse>;
  signal: AbortSignal;
  onStats: (stats: UploadStats) => void;
  onPhase: (phase: string) => void;
}): Promise<{ uploadId: string; init: Required<Pick<UploadInitResponse, "uploadId">> & UploadInitResponse }> {
  const { file, init, signal, onStats, onPhase } = opts;
  onPhase("Creating upload session…");
  const session = await init();
  if (!session.uploadId) throw new Error(session.error || "Could not start the upload.");
  const uploadId = session.uploadId;
  const chunkSize = session.chunkSize || FALLBACK_CHUNK;
  const totalChunks = session.totalChunks || Math.max(1, Math.ceil(file.size / chunkSize));
  const uploadUrl = session.uploadUrl || `/api/uploads/${uploadId}`;
  const token = session.token || "";
  const tokenQuery = token ? `&token=${encodeURIComponent(token)}` : "";

  // Resume: ask the server which chunks it already has.
  onPhase("Checking for an interrupted upload…");
  let received = new Set<number>();
  try {
    const statusRes = await fetch(`${uploadUrl}?token=${encodeURIComponent(token)}`, { signal, cache: "no-store" });
    if (statusRes.ok) {
      const data = (await statusRes.json().catch(() => ({}))) as { received?: number[] };
      if (Array.isArray(data.received)) received = new Set(data.received.filter((i) => Number.isInteger(i) && i >= 0 && i < totalChunks));
    }
  } catch (error) {
    if (isAbortError(error)) throw error;
    /* offline: start with no known chunks; PUTs will retry */
  }

  let completedBytes = 0;
  for (const i of received) completedBytes += chunkSizeFor(i);
  function chunkSizeFor(index: number) {
    return Math.min(chunkSize, Math.max(0, file.size - index * chunkSize));
  }

  const chunkLoaded = new Map<number, number>();
  const samples: Array<{ t: number; bytes: number }> = [];
  let lastReport = 0;
  let speedBps = 0;

  function currentLoaded() {
    let active = 0;
    for (const v of chunkLoaded.values()) active += v;
    return Math.min(file.size, completedBytes + active);
  }

  function report(force = false) {
    const nowMs = Date.now();
    if (!force && nowMs - lastReport < 120) return;
    lastReport = nowMs;
    const loaded = currentLoaded();
    samples.push({ t: nowMs, bytes: loaded });
    while (samples.length > 2 && nowMs - samples[0].t > 6000) samples.shift();
    if (samples.length >= 2) {
      const first = samples[0];
      const dt = (nowMs - first.t) / 1000;
      if (dt > 0.2) {
        const inst = Math.max(0, (loaded - first.bytes) / dt);
        speedBps = speedBps > 0 ? speedBps * 0.65 + inst * 0.35 : inst;
      }
    }
    onStats({
      loadedBytes: loaded,
      totalBytes: file.size,
      percent: file.size > 0 ? Math.min(100, (loaded / file.size) * 100) : 0,
      speedBps,
      etaSeconds: speedBps > 1024 ? Math.max(0, (file.size - loaded) / speedBps) : null,
      activeChunks: chunkLoaded.size,
      totalChunks,
      completedChunks: received.size,
    });
  }

  report(true);
  const pending = [...Array(totalChunks).keys()].filter((i) => !received.has(i));
  if (received.size > 0 && pending.length > 0) {
    onPhase(`Resuming upload · ${received.size} of ${totalChunks} parts already uploaded`);
  }

  let concurrency = pickConcurrency(session.concurrency);
  let active = 0;
  let nextIndex = 0;
  let lastSlowCheck = Date.now();
  let bytesAtSlowCheck = currentLoaded();

  await new Promise<void>((resolve, reject) => {
    let failed = false;
    const fail = (error: unknown) => {
      if (failed) return;
      failed = true;
      reject(error);
    };
    if (signal.aborted) {
      fail(abortError());
      return;
    }
    const launch = () => {
      if (failed) return;
      if (signal.aborted) {
        fail(abortError());
        return;
      }
      if (nextIndex >= pending.length) {
        if (active === 0) resolve();
        return;
      }
      while (active < concurrency && nextIndex < pending.length && !failed) {
        const index = pending[nextIndex];
        nextIndex += 1;
        active += 1;
        chunkLoaded.set(index, 0);
        const start = index * chunkSize;
        const blob = file.slice(start, Math.min(file.size, start + chunkSize));
        const expected = chunkSizeFor(index);
        void (async () => {
          let attempt = 0;
          const maxAttempts = 6;
          try {
            while (true) {
              try {
                await putChunk({
                  url: `${uploadUrl}?index=${index}${tokenQuery}`,
                  blob,
                  signal,
                  attempt,
                  chunkBytes: expected,
                  onLoaded: (loaded) => {
                    chunkLoaded.set(index, loaded);
                    report();
                  },
                });
                break;
              } catch (error) {
                if (isAbortError(error)) throw error;
                const retryable = error instanceof ChunkError ? error.retryable : true;
                attempt += 1;
                if (!retryable || attempt >= maxAttempts) throw error;
                chunkLoaded.set(index, 0);
                report(true);
                onPhase(`Reconnecting · retry ${attempt} for part ${index + 1}`);
                const backoff = Math.min(10_000, 600 * 2 ** (attempt - 1)) + Math.random() * 400;
                await sleep(backoff, signal);
              }
            }
            chunkLoaded.delete(index);
            completedBytes += expected;
            received.add(index);
            // Adaptive concurrency: back off on a slow link so uploads do not
            // crowd out the user's connection.
            const nowMs = Date.now();
            if (nowMs - lastSlowCheck > 4000) {
              const speed = ((currentLoaded() - bytesAtSlowCheck) / Math.max(1, nowMs - lastSlowCheck)) * 1000;
              if (speed > 0 && speed < 120 * 1024 && concurrency > 1) concurrency -= 1;
              else if (speed > 900 * 1024 && concurrency < 4) concurrency += 1;
              lastSlowCheck = nowMs;
              bytesAtSlowCheck = currentLoaded();
            }
            active -= 1;
            report(true);
            onPhase(`Uploading video · part ${received.size} of ${totalChunks}`);
            launch();
          } catch (error) {
            active -= 1;
            fail(error);
          }
        })();
      }
    };
    launch();
  });

  report(true);
  return { uploadId, init: session as { uploadId: string } & UploadInitResponse };
}
