#!/usr/bin/env node
/**
 * ClipFlow external worker.
 *
 * Loops `POST $APP_URL/api/worker/run` with `Authorization: Bearer $WORKER_SECRET`.
 * Each call claims and runs at most one queued job, so throughput scales with the
 * number of workers. Run the web process with WORKER_MODE=external so it does not
 * also process jobs inline.
 *
 * Env: APP_URL, WORKER_SECRET, WORKER_IDLE_MS (default 2000).
 */
const base = (process.env.APP_URL || "http://localhost:3002").replace(/\/+$/, "");
const secret = process.env.WORKER_SECRET || "";
const idleMs = Number(process.env.WORKER_IDLE_MS || 2000);

if (!secret) {
  console.error("[worker] WORKER_SECRET is not set. Refusing to start.");
  process.exit(1);
}

let stopping = false;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    console.log(`[worker] ${signal} received, finishing the current job`);
  });
}

async function runOnce() {
  const res = await fetch(`${base}/api/worker/run`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
  });
  if (res.status === 401) {
    console.error("[worker] rejected by the server (401). Check WORKER_SECRET.");
    process.exit(1);
  }
  if (res.status === 503) {
    console.error("[worker] server has no WORKER_SECRET configured (503).");
    process.exit(1);
  }
  if (!res.ok) {
    throw new Error(`run request failed with ${res.status}`);
  }
  const data = await res.json().catch(() => ({}));
  if (data.error) console.error(`[worker] job error: ${data.error}`);
  if (data.ran) console.log(`[worker] processed ${data.jobId ?? "a job"}`);
  return Boolean(data.ran);
}

async function main() {
  console.log(`[worker] started against ${base} (idle ${idleMs}ms)`);
  let failures = 0;
  while (!stopping) {
    try {
      const didWork = await runOnce();
      failures = 0;
      if (!didWork && !stopping) await sleep(idleMs);
    } catch (error) {
      failures += 1;
      // Back off up to 30s when the web process is unreachable.
      const backoff = Math.min(30_000, idleMs * 2 ** Math.min(failures, 4));
      console.error(`[worker] ${error instanceof Error ? error.message : error} — retrying in ${backoff}ms`);
      await sleep(backoff);
    }
  }
  console.log("[worker] stopped");
}

main();
