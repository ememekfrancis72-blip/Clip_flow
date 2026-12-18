#!/usr/bin/env node
/**
 * Fly-side Modal dispatcher loop. It never talks to the database or Modal
 * directly: it calls POST $APP_URL/api/worker/modal/dispatch with the worker
 * bearer secret. Fly claims the job, signs the manifest and submits it.
 *
 * Env: APP_URL, WORKER_SECRET, MODAL_DISPATCH_IDLE_MS (default 2000).
 * This process is optional and is not started by the web app.
 */
const base = (process.env.APP_URL || "http://localhost:3002").replace(/\/+$/, "");
const secret = process.env.WORKER_SECRET || "";
const idleMs = Math.max(250, Number(process.env.MODAL_DISPATCH_IDLE_MS || 2000));

if (!secret) {
  console.error("[modal-dispatcher] WORKER_SECRET is not set. Refusing to start.");
  process.exit(1);
}

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    console.log(`[modal-dispatcher] ${signal} received; finishing the current request`);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function dispatchOnce() {
  const res = await fetch(`${base}/api/worker/modal/dispatch`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    console.error("[modal-dispatcher] rejected by the server (401). Check WORKER_SECRET.");
    process.exit(1);
  }
  if (res.status === 503) {
    console.error(`[modal-dispatcher] not ready: ${data.error || "server is not configured"}`);
    process.exit(1);
  }
  if (!res.ok) {
    console.error(`[modal-dispatcher] ${data.action || "error"}: ${data.error || `HTTP ${res.status}`}`);
    throw new Error(`dispatch request failed with ${res.status}`);
  }
  if (data.error) console.error(`[modal-dispatcher] ${data.action || "error"}: ${data.error}`);
  else if (data.action && data.action !== "idle") {
    console.log(`[modal-dispatcher] ${data.action} ${data.attemptId || ""} ${data.jobId || ""}`.trim());
  }
  return Boolean(data.ran);
}

async function main() {
  console.log(`[modal-dispatcher] started against ${base} (idle ${idleMs}ms)`);
  let failures = 0;
  while (!stopping) {
    try {
      const ran = await dispatchOnce();
      failures = 0;
      if (!ran && !stopping) await sleep(idleMs);
    } catch (error) {
      failures += 1;
      const wait = Math.min(30_000, idleMs * 2 ** Math.min(failures, 4));
      console.error(
        `[modal-dispatcher] ${error instanceof Error ? error.message : String(error)} — retrying in ${wait}ms`,
      );
      await sleep(wait);
    }
  }
  console.log("[modal-dispatcher] stopped");
}

main();
