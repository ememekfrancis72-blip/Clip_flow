/**
 * Fly <-> Modal handoff tests. Run with `npm run test:modal`.
 * Uses an isolated temp database, storage folder and a local mock submit
 * endpoint. No production secrets, network services or Modal deployment needed.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "clipflow-modal-test-"));
const dbPath = path.join(root, "test.db");
const storageDir = path.join(root, "storage");
const WORKER_SECRET = "test-worker-secret-" + "x".repeat(32);
const SIGNING_SECRET = "test-signing-secret-" + "y".repeat(32);
const APP_URL = "https://clipflow.test";
const results: Array<{ name: string; pass: boolean }> = [];
let failed = false;

const submissions: Array<{ raw: string; headers: http.IncomingHttpHeaders }> = [];
let submissionStatus = 200;
let callCounter = 0;

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    if (req.method === "POST" && req.url === "/submit") {
      submissions.push({ raw, headers: req.headers });
      if (submissionStatus >= 300) {
        res.statusCode = submissionStatus;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ accepted: false, error: "Mock endpoint is unavailable." }));
        return;
      }
      callCounter += 1;
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ accepted: true, callId: `modal-call-${callCounter}` }));
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;

process.env.DATABASE_PATH = dbPath;
process.env.STORAGE_DIR = storageDir;
process.env.WORKER_SECRET = WORKER_SECRET;
process.env.SIGNING_SECRET = SIGNING_SECRET;
process.env.APP_URL = APP_URL;
process.env.WORKER_MODE = "external";
process.env.MODAL_ENDPOINT_URL = `http://127.0.0.1:${port}/submit`;
process.env.FFMPEG_PATH = "/bin/false";
process.env.FFPROBE_PATH = "/bin/false";

const { getDb, uid, now } = await import("../../lib/db");
const { ensureSubscription } = await import("../../lib/auth");
const { enqueueJob, requestCancel } = await import("../../lib/queue");
const C = await import("../../lib/credits");
const storage = await import("../../lib/storage");
const protocol = await import("../../lib/modal/protocol");
const handoff = await import("../../lib/modal/handoff");

function check(name: string, fn: () => void | Promise<void>) {
  return (async () => {
    try {
      await fn();
      results.push({ name, pass: true });
      console.log(`PASS  ${name}`);
    } catch (error) {
      failed = true;
      results.push({ name, pass: false });
      console.log(`FAIL  ${name}`);
      console.error(error);
    }
  })();
}

type Fixture = {
  userId: string;
  projectId: string;
  clipId: string;
  jobId: string;
  sourcePath: string;
};

function createFixture(label: string, withHold = true): Fixture {
  const db = getDb();
  const ts = now();
  const userId = uid();
  const projectId = uid();
  const clipId = uid();
  const email = `${label}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}@example.com`;
  db.prepare("INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, 'x', 'free', ?)").run(
    userId,
    email,
    label,
    ts,
  );
  ensureSubscription(userId);
  const sourceKey = storage.keys.source(userId, projectId, ".mp4");
  const sourcePath = storage.resolveKey(sourceKey);
  storage.ensureParent(sourcePath);
  fs.writeFileSync(sourcePath, Buffer.from("test source video bytes"));
  db.prepare(
    `INSERT INTO projects
     (id, user_id, title, source_type, original_video_key, duration, width, height, file_size, status,
      clip_length, clip_count, aspect_ratio, caption_preset, created_at, updated_at)
     VALUES (?, ?, ?, 'upload', ?, 120, 1920, 1080, ?, 'completed', 'auto', 5, '9:16', 'bold', ?, ?)`,
  ).run(projectId, userId, label, sourceKey, 23, ts, ts);

  const transcript = {
    text: "Hello from the test clip.",
    language: "en",
    alignment: "word",
    provider: "groq",
    segments: [{ start: 0, end: 10, text: "Hello from the test clip." }],
    words: [
      { word: "Intro", start: 0, end: 0.4 },
      { word: "Hello", start: 2.1, end: 2.4 },
      { word: "from", start: 2.45, end: 2.7 },
      { word: "the", start: 2.75, end: 2.9 },
      { word: "test", start: 2.95, end: 3.2 },
      { word: "clip.", start: 3.25, end: 3.6 },
      { word: "Outro", start: 8.2, end: 8.6 },
    ],
  };
  db.prepare(
    "INSERT INTO transcripts (id, project_id, content, timestamps, language, alignment, provider, created_at) VALUES (?, ?, ?, ?, 'en', 'word', 'groq', ?)",
  ).run(uid(), projectId, transcript.text, JSON.stringify(transcript), ts);
  db.prepare(
    `INSERT INTO clips
     (id, project_id, user_id, title, description, start_time, end_time, duration, transcript,
      engagement_score, reason, status, settings, created_at, updated_at)
     VALUES (?, ?, ?, 'Test clip', '', 2, 8, 6, ?, 80, 'test', 'ready', ?, ?, ?)`,
  ).run(
    clipId,
    projectId,
    userId,
    transcript.text,
    JSON.stringify({ resolution: 720, aspectRatio: "9:16", captionPreset: "bold", trimStart: 0, trimEnd: 0 }),
    ts,
    ts,
  );
  if (withHold) {
    const reservation = C.reserveCredits({
      userId,
      projectId,
      clipId,
      amount: 5,
      idempotencyKey: `hold:${clipId}`,
      description: "Test clip render",
      feature: "clip_generation",
      holds: [{ clipId, amount: 5 }],
    });
    assert.ok(reservation.ok, "credit hold created");
  }
  const jobId = enqueueJob({ type: "render_clip", userId, projectId, clipId });
  return { userId, projectId, clipId, jobId, sourcePath };
}

function getJob(id: string) {
  return getDb().prepare("SELECT * FROM processing_jobs WHERE id = ?").get(id) as any;
}
function getAttempt(id: string) {
  return getDb().prepare("SELECT * FROM modal_attempts WHERE id = ?").get(id) as any;
}
function getClip(id: string) {
  return getDb().prepare("SELECT * FROM clips WHERE id = ?").get(id) as any;
}
function getHold(id: string) {
  return getDb().prepare("SELECT * FROM credit_clip_holds WHERE clip_id = ?").get(id) as any;
}
function usageCount(clipId: string) {
  return Number((getDb().prepare("SELECT COUNT(*) AS n FROM credit_usage WHERE clip_id = ?").get(clipId) as { n: number }).n);
}
function encodeCallback(callback: Record<string, unknown>) {
  return JSON.stringify(callback);
}
function sendSigned(
  manifest: any,
  seq: number,
  event: string,
  fields: Record<string, unknown> = {},
  opts: { secret?: string; timestamp?: number; nowMs?: number; rawOverride?: string } = {},
) {
  const raw =
    opts.rawOverride ??
    encodeCallback({
      v: 1,
      attemptId: manifest.attemptId,
      jobId: manifest.jobId,
      attempt: manifest.attempt,
      seq,
      sentAt: new Date().toISOString(),
      event,
      ...fields,
    });
  const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000);
  const signed = protocol.signRequest(opts.secret ?? WORKER_SECRET, raw, timestamp);
  return handoff.handleModalCallback(
    raw,
    new Headers({
      [protocol.MODAL_TIMESTAMP_HEADER]: signed.timestamp,
      [protocol.MODAL_SIGNATURE_HEADER]: signed.signature,
    }),
    opts.nowMs ?? Date.now(),
  );
}
function uploadOutput(manifest: any, id: string, bytes: Buffer) {
  const output = manifest.outputs.find((item: any) => item.id === id);
  assert.ok(output, `manifest has output ${id}`);
  const token = new URL(output.url).searchParams.get("token");
  return handoff.acceptModalUpload(
    new Request(output.url, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", "content-length": String(bytes.length) },
      body: new Uint8Array(bytes),
    }),
    token,
  );
}
async function dispatch() {
  return handoff.dispatchNextModalJob();
}
function latestManifest(): any {
  assert.ok(submissions.length > 0, "a submission was sent");
  return JSON.parse(submissions[submissions.length - 1].raw);
}

try {
  await check("submission is bearer-authenticated and body-signed with short-lived scoped URLs", async () => {
    const f = createFixture("manifest");
    const before = Date.now();
    const result = await dispatch();
    assert.equal(result.action, "submitted");
    assert.equal(result.jobId, f.jobId);
    assert.equal(submissions.length, 1);
    const sent = submissions[0];
    assert.equal(sent.headers.authorization, `Bearer ${WORKER_SECRET}`);
    const verified = protocol.verifyRequestSignature({
      secret: WORKER_SECRET,
      body: sent.raw,
      timestamp: String(sent.headers[protocol.MODAL_TIMESTAMP_HEADER]),
      signature: String(sent.headers[protocol.MODAL_SIGNATURE_HEADER]),
    });
    assert.deepEqual(verified, { ok: true });
    assert.equal(
      protocol.verifyRequestSignature({
        secret: WORKER_SECRET,
        body: sent.raw + " ",
        timestamp: String(sent.headers[protocol.MODAL_TIMESTAMP_HEADER]),
        signature: String(sent.headers[protocol.MODAL_SIGNATURE_HEADER]),
      }).ok,
      false,
    );

    const manifest = latestManifest();
    assert.equal(manifest.v, 1);
    assert.equal(manifest.kind, "render_clip");
    assert.equal(manifest.jobId, f.jobId);
    assert.equal(manifest.attempt, 1);
    assert.equal(manifest.attemptId, result.attemptId);
    assert.equal(manifest.spec.start, 2);
    assert.equal(manifest.spec.end, 8);
    assert.equal(manifest.spec.subtitle.words.length, 5);
    assert.equal(manifest.spec.subtitle.words[0].word, "Hello");
    assert.equal(manifest.spec.subtitle.words[4].word, "clip.");
    assert.ok(manifest.spec.subtitle.words[0].start >= 0, "caption times are clip-relative");

    const source = manifest.inputs.find((i: any) => i.id === "source");
    assert.ok(source);
    const inputUrl = new URL(source.url);
    assert.equal(inputUrl.origin, APP_URL);
    const key = inputUrl.pathname.split("/").slice(3).map(decodeURIComponent).join("/");
    assert.equal(key, storage.keys.source(f.userId, f.projectId, ".mp4"));
    assert.equal(storage.verifyUrl(key, inputUrl.searchParams.get("exp"), inputUrl.searchParams.get("sig")), true);
    const inputTtl = Number(inputUrl.searchParams.get("exp")) * 1000 - before;
    assert.ok(inputTtl > 25 * 60_000 && inputTtl <= 31 * 60_000, "input link lasts about 30 minutes");

    assert.deepEqual(manifest.outputs.map((o: any) => o.id).sort(), ["thumbnail", "video"]);
    const video = manifest.outputs.find((o: any) => o.id === "video");
    const grant = protocol.verifyUploadGrant(new URL(video.url).searchParams.get("token"), SIGNING_SECRET);
    assert.ok(grant);
    assert.equal(grant.outputId, "video");
    assert.equal(grant.key, storage.keys.clipVideo(f.userId, f.clipId));
    assert.equal(protocol.verifyUploadGrant("tampered." + video.url.split("token=")[1], SIGNING_SECRET), null);

    const status = new URL(manifest.statusUrl);
    const statusGrant = protocol.verifyAttemptGrant(status.searchParams.get("token"), SIGNING_SECRET);
    assert.ok(statusGrant);
    assert.equal(statusGrant.jobId, f.jobId);
    assert.ok(Date.parse(manifest.expiresAt) - before <= 2 * 3600_000 + 1000);

    assert.equal(getAttempt(result.attemptId!).status, "submitted");
    assert.equal(getJob(f.jobId).status, "processing");
    assert.equal(getClip(f.clipId).status, "rendering");
  });

  await check("completion requires uploaded outputs, settles once, and ignores replays and stale events", async () => {
    const manifest = latestManifest();
    const f = { jobId: manifest.jobId, clipId: getJob(manifest.jobId).clip_id as string };

    const progress = sendSigned(manifest, 1, "progress", { stage: "rendering", progress: 42, detail: "Rendering clip frames" });
    assert.equal(progress.status, 200);
    assert.equal(getAttempt(manifest.attemptId).status, "running");
    assert.equal(getJob(f.jobId).stage, "rendering");
    assert.equal(getJob(f.jobId).progress, 42);

    const duplicate = sendSigned(manifest, 1, "progress", { stage: "rendering", progress: 10 });
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.duplicate, true);
    assert.equal(getJob(f.jobId).progress, 42);

    const wrongSecret = sendSigned(manifest, 2, "failed", { error: "bad" }, { secret: "wrong" });
    assert.equal(wrongSecret.status, 401);
    const expired = sendSigned(
      manifest,
      2,
      "progress",
      { stage: "rendering", progress: 50 },
      { timestamp: Math.floor(Date.now() / 1000) - 1000 },
    );
    assert.equal(expired.status, 401);
    const tamperBody = encodeCallback({
      v: 1,
      attemptId: manifest.attemptId,
      jobId: manifest.jobId,
      attempt: manifest.attempt,
      seq: 2,
      sentAt: new Date().toISOString(),
      event: "progress",
      stage: "rendering",
      progress: 50,
    });
    const tamperSigned = protocol.signRequest(WORKER_SECRET, tamperBody);
    const tampered = handoff.handleModalCallback(
      tamperBody.replace("50", "51"),
      new Headers({
        [protocol.MODAL_TIMESTAMP_HEADER]: tamperSigned.timestamp,
        [protocol.MODAL_SIGNATURE_HEADER]: tamperSigned.signature,
      }),
    );
    assert.equal(tampered.status, 401);

    const early = sendSigned(manifest, 2, "completed", {
      outputs: [
        { id: "video", size: 10, sha256: "a".repeat(64) },
        { id: "thumbnail", size: 5, sha256: "b".repeat(64) },
      ],
    });
    assert.equal(early.status, 409);
    assert.equal(getAttempt(manifest.attemptId).status, "running");
    assert.equal(getJob(f.jobId).status, "processing");

    const videoBytes = Buffer.from("rendered-video-bytes");
    const thumbBytes = Buffer.from("jpg!");
    const up1 = await uploadOutput(manifest, "video", videoBytes);
    assert.equal(up1.status, 201);
    assert.equal(up1.body.sha256, crypto.createHash("sha256").update(videoBytes).digest("hex"));
    const up1Retry = await uploadOutput(manifest, "video", videoBytes);
    assert.equal(up1Retry.status, 201, "same-attempt upload retry is idempotent");
    const up2 = await uploadOutput(manifest, "thumbnail", thumbBytes);
    assert.equal(up2.status, 201);

    const wrongHash = sendSigned(manifest, 2, "completed", {
      outputs: [
        { id: "video", size: videoBytes.length, sha256: "c".repeat(64) },
        { id: "thumbnail", size: thumbBytes.length, sha256: up2.body.sha256 },
      ],
    });
    assert.equal(wrongHash.status, 409);
    assert.equal(getJob(f.jobId).status, "processing");

    const completed = sendSigned(manifest, 2, "completed", {
      outputs: [
        { id: "video", size: videoBytes.length, sha256: up1.body.sha256 },
        { id: "thumbnail", size: thumbBytes.length, sha256: up2.body.sha256 },
      ],
      result: { kind: "render_clip" },
    });
    assert.equal(completed.status, 200);
    assert.equal(completed.body.attemptStatus, "completed");

    const job = getJob(f.jobId);
    const clip = getClip(f.clipId);
    const attempt = getAttempt(manifest.attemptId);
    assert.equal(job.status, "completed");
    assert.equal(job.progress, 100);
    assert.equal(clip.status, "rendered");
    assert.equal(clip.video_key, storage.keys.clipVideo(clip.user_id, f.clipId));
    assert.equal(clip.thumbnail_key, storage.keys.clipThumb(clip.user_id, f.clipId));
    assert.equal(fs.readFileSync(storage.resolveKey(clip.video_key), "utf8"), videoBytes.toString("utf8"));
    assert.equal(getHold(f.clipId).status, "captured");
    assert.equal(usageCount(f.clipId), 1);
    assert.equal(attempt.status, "completed");
    assert.equal(attempt.last_seq, 2);

    const replay = sendSigned(manifest, 2, "completed", {
      outputs: [
        { id: "video", size: videoBytes.length, sha256: up1.body.sha256 },
        { id: "thumbnail", size: thumbBytes.length, sha256: up2.body.sha256 },
      ],
    });
    assert.equal(replay.status, 200);
    assert.equal((replay.body as any).duplicate, true);
    assert.equal(usageCount(f.clipId), 1, "replay does not capture credits twice");
    assert.equal(getHold(f.clipId).status, "captured");

    const late = sendSigned(manifest, 3, "progress", { stage: "rendering", progress: 50 });
    assert.equal(late.status, 200);
    assert.equal((late.body as any).ignored, true);
    assert.equal(getJob(f.jobId).progress, 100);

    const afterComplete = await uploadOutput(manifest, "video", videoBytes);
    assert.equal(afterComplete.status, 409, "output link stops working after completion");
  });

  await check("retryable worker error requeues, cancel is visible to the worker, and cancellation refunds once", async () => {
    const f = createFixture("retry-cancel");
    const first = await dispatch();
    assert.equal(first.action, "submitted");
    const manifest1 = latestManifest();
    assert.equal(manifest1.attempt, 1);

    const retry = sendSigned(manifest1, 1, "retry", {
      error: "Groq rate limit reached.",
      retryAfterSeconds: 120,
    });
    assert.equal(retry.status, 200);
    assert.equal((retry.body as any).retried, true);
    const queued = getJob(f.jobId);
    assert.equal(queued.status, "queued");
    assert.equal(queued.stage, "retrying");
    assert.equal(getAttempt(manifest1.attemptId).status, "retry");
    assert.equal(getHold(f.clipId).status, "reserved", "hold remains while a retry is queued");
    const delay = Date.parse(queued.run_after) - Date.now();
    assert.ok(delay > 100_000 && delay <= 121_000, `retryAfterSeconds is respected (${delay}ms)`);
    assert.equal((await dispatch()).ran, false, "job is not claimed before run_after");

    getDb().prepare("UPDATE processing_jobs SET run_after = NULL WHERE id = ?").run(f.jobId);
    const second = await dispatch();
    assert.equal(second.action, "submitted");
    const manifest2 = latestManifest();
    assert.equal(manifest2.attempt, 2);
    assert.notEqual(manifest2.attemptId, manifest1.attemptId);
    assert.equal(getJob(f.jobId).attempts, 2);

    const statusUrl = new URL(manifest2.statusUrl);
    const token = statusUrl.searchParams.get("token");
    let status = handoff.getModalAttemptStatus(manifest2.attemptId, token);
    assert.equal(status.status, 200);
    assert.equal((status.body as any).cancelRequested, false);
    assert.equal(handoff.getModalAttemptStatus(manifest2.attemptId, "bad-token").status, 403);

    const cancel = requestCancel(f.jobId);
    assert.equal(cancel.status, "cancelling");
    assert.equal(getAttempt(manifest2.attemptId).cancel_requested, 1);
    status = handoff.getModalAttemptStatus(manifest2.attemptId, token);
    assert.equal((status.body as any).cancelRequested, true);
    assert.equal((status.body as any).terminal, false);

    const blockedUpload = await uploadOutput(manifest2, "video", Buffer.from("must-not-land"));
    assert.equal(blockedUpload.status, 409, "cancelled attempt cannot upload outputs");

    const cancelled = sendSigned(manifest2, 1, "cancelled", { error: "Cancelled by user." });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.attemptStatus, "cancelled");
    assert.equal(getJob(f.jobId).status, "cancelled");
    assert.equal(getClip(f.clipId).status, "ready");
    assert.equal(getHold(f.clipId).status, "released");
    assert.equal(usageCount(f.clipId), 0);

    const replay = sendSigned(manifest2, 1, "completed", {
      outputs: [
        { id: "video", size: 10, sha256: "a".repeat(64) },
        { id: "thumbnail", size: 5, sha256: "b".repeat(64) },
      ],
    });
    assert.equal(replay.status, 200);
    assert.equal((replay.body as any).duplicate, true);
    assert.equal(getHold(f.clipId).status, "released");

    // A late "completed" event on another active cancelled attempt must cancel, not capture.
    const f2 = createFixture("cancel-wins");
    await dispatch();
    const manifest3 = latestManifest();
    requestCancel(f2.jobId);
    const upV = await uploadOutput(manifest3, "video", Buffer.from("late"));
    assert.equal(upV.status, 409);
    const lateComplete = sendSigned(manifest3, 1, "completed", {
      outputs: [
        { id: "video", size: 4, sha256: "a".repeat(64) },
        { id: "thumbnail", size: 5, sha256: "b".repeat(64) },
      ],
    });
    assert.equal(lateComplete.status, 200);
    assert.equal((lateComplete.body as any).cancelled, true);
    assert.equal(getHold(f2.clipId).status, "released");
    assert.equal(usageCount(f2.clipId), 0);
  });

  await check("retry attempts stop after three and refund a failed clip", async () => {
    const f = createFixture("exhaust");
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      getDb().prepare("UPDATE processing_jobs SET run_after = NULL WHERE id = ?").run(f.jobId);
      const result = await dispatch();
      assert.equal(result.action, "submitted", `attempt ${attempt} submitted`);
      const manifest = latestManifest();
      assert.equal(manifest.attempt, attempt);
      if (attempt < 3) {
        const retry = sendSigned(manifest, 1, "retry", { error: "FFmpeg render failed temporarily." });
        assert.equal(retry.status, 200);
        assert.equal((retry.body as any).retried, true);
        assert.equal(getJob(f.jobId).status, "queued");
      } else {
        const failedEvent = sendSigned(manifest, 1, "failed", { error: "FFmpeg render failed permanently." });
        assert.equal(failedEvent.status, 200);
        assert.equal((failedEvent.body as any).attemptStatus, "failed");
      }
    }
    assert.equal(getJob(f.jobId).status, "failed");
    assert.equal(getAttempt(latestManifest().attemptId).status, "failed");
    assert.equal(getClip(f.clipId).status, "ready");
    assert.equal(getHold(f.clipId).status, "released");
    assert.equal(usageCount(f.clipId), 0);
  });

  await check("submission failure retries the same attempt after backoff without claiming a new job", async () => {
    const f = createFixture("submit-retry");
    submissionStatus = 503;
    const failedSubmit = await dispatch();
    assert.equal(failedSubmit.action, "submit_failed");
    const attemptId = failedSubmit.attemptId!;
    assert.equal(getAttempt(attemptId).status, "dispatching");
    assert.equal(getAttempt(attemptId).submit_errors, 1);
    assert.ok(Date.parse(getAttempt(attemptId).submit_after) > Date.now());
    assert.equal(getJob(f.jobId).status, "processing");
    const sentBefore = submissions.length;
    assert.equal((await dispatch()).ran, false, "backoff prevents hammering Modal");

    submissionStatus = 200;
    getDb().prepare("UPDATE modal_attempts SET submit_after = NULL WHERE id = ?").run(attemptId);
    const retried = await dispatch();
    assert.equal(retried.action, "submitted");
    assert.equal(retried.attemptId, attemptId, "same attempt id is resubmitted");
    assert.equal(getAttempt(attemptId).submit_errors, 0);
    assert.equal(submissions.length, sentBefore + 1);
    assert.equal(latestManifest().attemptId, attemptId);
    assert.equal(
      Number((getDb().prepare("SELECT COUNT(*) AS n FROM modal_attempts WHERE job_id = ?").get(f.jobId) as { n: number }).n),
      1,
      "a failed submit does not create a duplicate attempt",
    );
    const manifest = latestManifest();
    const cancelled = sendSigned(manifest, 1, "cancelled", { error: "Cleanup." });
    assert.equal(cancelled.status, 200);
  });

  await check("expired and abandoned attempts are requeued, and cancellation is reaped after the grace period", async () => {
    const f = createFixture("expiry");
    const first = await dispatch();
    assert.equal(first.action, "submitted");
    const manifest1 = latestManifest();
    getDb().prepare("UPDATE modal_attempts SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), manifest1.attemptId);
    const reaped = handoff.reapExpiredModalAttempts();
    assert.equal(reaped, 1);
    assert.equal(getAttempt(manifest1.attemptId).status, "expired");
    assert.equal(getJob(f.jobId).status, "queued");
    assert.equal(getHold(f.clipId).status, "reserved");
    const stillActive = await uploadOutput(manifest1, "video", Buffer.from("too-late"));
    assert.equal(stillActive.status, 409);

    getDb().prepare("UPDATE processing_jobs SET run_after = NULL WHERE id = ?").run(f.jobId);
    const second = await dispatch();
    assert.equal(second.action, "submitted");
    const manifest2 = latestManifest();
    assert.equal(manifest2.attempt, 2);
    requestCancel(f.jobId);
    getDb().prepare("UPDATE modal_attempts SET updated_at = ? WHERE id = ?").run(new Date(Date.now() - 3 * 60_000).toISOString(), manifest2.attemptId);
    assert.equal(handoff.reapExpiredModalAttempts(), 1);
    assert.equal(getAttempt(manifest2.attemptId).status, "cancelled");
    assert.equal(getJob(f.jobId).status, "cancelled");
    assert.equal(getHold(f.clipId).status, "released");
  });

  await check("unsupported job types stay queued for a different worker", async () => {
    const db = getDb();
    const ts = now();
    const userId = uid();
    db.prepare("INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, 'Other', 'x', 'free', ?)").run(
      userId,
      `other-${Date.now()}-${crypto.randomBytes(3).toString("hex")}@example.com`,
      ts,
    );
    const jobId = uid();
    db.prepare(
      `INSERT INTO processing_jobs (id, user_id, type, status, stage, progress, created_at, updated_at)
       VALUES (?, ?, 'process', 'queued', 'queued', 0, ?, ?)`,
    ).run(jobId, userId, ts, ts);
    const result = await dispatch();
    assert.equal(result.ran, false);
    assert.equal(getJob(jobId).status, "queued");
    assert.equal(
      Number((db.prepare("SELECT COUNT(*) AS n FROM modal_attempts WHERE job_id = ?").get(jobId) as { n: number }).n),
      0,
    );
  });
} finally {
  try {
    getDb().close();
  } catch {
    /* ignore */
  }
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} handoff checks passed`);
process.exit(failed || passed !== results.length ? 1 : 0);
