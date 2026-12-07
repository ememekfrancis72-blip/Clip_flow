/**
 * End-to-end API test for ClipFlow.
 * Usage: node tests/e2e.mjs   (requires a running server on :3002 and /tmp/cf-test/sample.mp4)
 */
import fs from "node:fs";
import { execFileSync } from "node:child_process";

const BASE = process.env.TEST_BASE_URL || "http://localhost:3002";
const HOST = BASE;
const SAMPLE = process.env.TEST_VIDEO || "/tmp/cf-test/sample.mp4";
const SRT_PATH = process.env.TEST_TRANSCRIPT || "/tmp/cf-test/transcript.srt";
const FFPROBE = process.env.FFPROBE_PATH || "bin/ffprobe";
const CHUNK = 6 * 1024 * 1024;

if (!fs.existsSync(SAMPLE)) {
  console.error(`Missing sample video at ${SAMPLE}. Generate one with FFmpeg first.`);
  process.exit(1);
}
const SRT = fs.readFileSync(SRT_PATH, "utf8");

let cookie = "";
const log = (...args) => console.log(...args);
const fail = (message) => {
  console.error("FAIL:", message);
  process.exit(1);
};

async function request(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(BASE + path, { ...options, headers, redirect: "manual" });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  if (setCookie.length) cookie = setCookie[0].split(";")[0];
  return res;
}

async function json(path, options) {
  const res = await request(path, options);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 200) };
  }
  return { status: res.status, data };
}

function ffprobe(file) {
  const raw = execFileSync(FFPROBE, [
    "-v", "error", "-print_format", "json", "-show_streams", "-show_format", file,
  ]);
  const parsed = JSON.parse(raw.toString());
  const video = parsed.streams.find((s) => s.codec_type === "video");
  const audio = parsed.streams.find((s) => s.codec_type === "audio");
  return {
    duration: Number(parsed.format.duration),
    width: video?.width,
    height: video?.height,
    videoCodec: video?.codec_name,
    audioCodec: audio?.codec_name,
    size: Number(parsed.format.size),
  };
}

async function signup(email) {
  cookie = "";
  const { status, data } = await json("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json", origin: HOST },
    body: JSON.stringify({ name: "Test User", email, password: "testing-password-123" }),
  });
  if (status !== 201) fail(`signup ${email} returned ${status}: ${JSON.stringify(data)}`);
  return data.user;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const email = `creator-${Date.now()}@example.com`;
  const user = await signup(email);
  log("1. signup ok:", user.email);

  const unauthed = await fetch(`${BASE}/api/projects`);
  if (unauthed.status !== 401) fail(`unauthenticated projects returned ${unauthed.status}`);
  log("2. unauthenticated access rejected (401)");

  const size = fs.statSync(SAMPLE).size;
  const init = await json("/api/uploads", {
    method: "POST",
    headers: { "content-type": "application/json", origin: HOST },
    body: JSON.stringify({
      fileName: "sample.mp4",
      size,
      mime: "video/mp4",
      title: "E2E sample",
      clipLength: "30-60",
      clipCount: 5,
      aspectRatio: "9:16",
      captionPreset: "bold",
      transcript: SRT,
    }),
  });
  if (init.status !== 201) fail(`upload init failed: ${JSON.stringify(init.data)}`);
  const { uploadId, totalChunks } = init.data;
  log(`3. upload session created (${totalChunks} chunks)`);

  const fd = fs.openSync(SAMPLE, "r");
  for (let i = 0; i < totalChunks; i += 1) {
    const length = Math.min(CHUNK, size - i * CHUNK);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, i * CHUNK);
    const res = await request(`/api/uploads/${uploadId}?index=${i}`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream", origin: HOST },
      body: buffer,
    });
    if (!res.ok) fail(`chunk ${i} failed: ${res.status} ${await res.text()}`);
  }
  fs.closeSync(fd);
  log("4. all chunks uploaded");

  const complete = await json(`/api/uploads/${uploadId}/complete`, {
    method: "POST",
    headers: { origin: HOST },
    body: JSON.stringify({}),
  });
  if (complete.status !== 201) fail(`complete failed: ${JSON.stringify(complete.data)}`);
  const projectId = complete.data.projectId;
  log(`5. upload finalized: project ${projectId}, duration ${complete.data.duration}s`);

  let project;
  let job;
  const started = Date.now();
  for (let i = 0; i < 160; i += 1) {
    const { data, status } = await json(`/api/projects/${projectId}`);
    if (status !== 200) fail(`project fetch ${status}`);
    project = data.project;
    job = data.job;
    if (i % 5 === 0) log(`   [${Math.round((Date.now() - started) / 1000)}s] ${project.status} / ${job?.stage} ${job?.progress}%`);
    if (project.status === "completed" || project.status === "failed") break;
    await sleep(2000);
  }
  if (project.status !== "completed") fail(`processing ended as ${project.status}: ${project.error}`);
  log(`6. processing completed in ${Math.round((Date.now() - started) / 1000)}s`);

  const projectRes = await json(`/api/projects/${projectId}`);
  const clips = projectRes.data.clips;
  if (!clips.length) fail("no clips returned");
  for (const clip of clips) {
    if (!(clip.endTime > clip.startTime)) fail(`invalid timestamps on ${clip.id}`);
    if (clip.endTime > project.duration + 0.1) fail("clip exceeds duration");
    if (!clip.videoUrl) fail(`clip ${clip.id} has no video`);
  }
  log(`7. ${clips.length} clips with valid timestamps`);
  log("   titles:", clips.map((c) => c.title).join(" | "));

  const media = await fetch(BASE + clips[0].videoUrl);
  if (!media.ok) fail(`media fetch ${media.status}`);
  const range = await fetch(BASE + clips[0].videoUrl, { headers: { range: "bytes=0-1023" } });
  if (range.status !== 206) fail(`range request returned ${range.status}`);
  const buffer = Buffer.from(await media.arrayBuffer());
  fs.writeFileSync("/tmp/cf-test/clip.mp4", buffer);
  const probe = ffprobe("/tmp/cf-test/clip.mp4");
  if (probe.width !== 720 || probe.height !== 1280) fail(`unexpected portrait size ${probe.width}x${probe.height}`);
  if (probe.videoCodec !== "h264") fail(`unexpected video codec ${probe.videoCodec}`);
  if (probe.audioCodec !== "aac") fail(`unexpected audio codec ${probe.audioCodec}`);
  log(`8. clip download verified: ${probe.width}x${probe.height}, ${probe.videoCodec}/${probe.audioCodec}, ${probe.duration.toFixed(1)}s`);

  const badMedia = await fetch(BASE + clips[0].videoUrl.replace(/sig=[a-f0-9]+/, "sig=deadbeef"));
  if (badMedia.status !== 403) fail(`tampered media link returned ${badMedia.status}`);
  log("9. tampered media signature rejected (403)");

  const clipId = clips[0].id;
  const patch = await json(`/api/clips/${clipId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: HOST },
    body: JSON.stringify({ trimStart: 2, trimEnd: 1, aspectRatio: "1:1", captionSize: 1.2 }),
  });
  if (patch.status !== 200) fail(`editor patch failed: ${JSON.stringify(patch.data)}`);
  let renderJob;
  for (let i = 0; i < 60; i += 1) {
    const { data } = await json(`/api/jobs/${patch.data.jobId}`);
    renderJob = data.job;
    if (renderJob.status === "completed" || renderJob.status === "failed") break;
    await sleep(1500);
  }
  if (renderJob.status !== "completed") fail(`re-render failed: ${renderJob.error}`);
  const edited = await json(`/api/clips/${clipId}`);
  const editedMedia = await fetch(BASE + edited.data.clip.videoUrl);
  const editedBuffer = Buffer.from(await editedMedia.arrayBuffer());
  fs.writeFileSync("/tmp/cf-test/edited.mp4", editedBuffer);
  const editedProbe = ffprobe("/tmp/cf-test/edited.mp4");
  if (editedProbe.width !== 720 || editedProbe.height !== 720) fail(`square export is ${editedProbe.width}x${editedProbe.height}`);
  log(`10. editor re-render verified: square ${editedProbe.width}x${editedProbe.height}`);

  const zipRes = await request("/api/export/zip", {
    method: "POST",
    headers: { "content-type": "application/json", origin: HOST },
    body: JSON.stringify({ clipIds: clips.slice(0, 2).map((c) => c.id) }),
  });
  if (zipRes.status !== 200) fail(`zip export returned ${zipRes.status}`);
  const zipBuffer = Buffer.from(await zipRes.arrayBuffer());
  if (zipBuffer.subarray(0, 2).toString() !== "PK") fail("zip export is not a zip file");
  fs.writeFileSync("/tmp/cf-test/clips.zip", zipBuffer);
  log(`11. ZIP export verified (${(zipBuffer.length / 1024 / 1024).toFixed(1)} MB)`);

  await signup(`intruder-${Date.now()}@example.com`);
  const forbidden = await json(`/api/projects/${projectId}`);
  if (forbidden.status !== 404) fail(`cross-user project access returned ${forbidden.status}`);
  const forbiddenClip = await json(`/api/clips/${clipId}`);
  if (forbiddenClip.status !== 404) fail(`cross-user clip access returned ${forbiddenClip.status}`);
  log("12. per-user isolation verified (404 for another account)");

  // Back to the original account.
  const relogin = await json("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", origin: HOST },
    body: JSON.stringify({ email, password: "testing-password-123" }),
  });
  if (relogin.status !== 200) fail(`login failed: ${JSON.stringify(relogin.data)}`);

  const fake = Buffer.from("this is not a video at all, just text pretending to be one");
  const fakeInit = await json("/api/uploads", {
    method: "POST",
    headers: { "content-type": "application/json", origin: HOST },
    body: JSON.stringify({ fileName: "fake.mp4", size: fake.length, mime: "video/mp4" }),
  });
  if (fakeInit.status !== 201) fail(`fake init failed unexpectedly: ${fakeInit.status}`);
  await request(`/api/uploads/${fakeInit.data.uploadId}?index=0`, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream", origin: HOST },
    body: fake,
  });
  const fakeComplete = await json(`/api/uploads/${fakeInit.data.uploadId}/complete`, {
    method: "POST",
    headers: { origin: HOST },
    body: JSON.stringify({}),
  });
  if (fakeComplete.status !== 400) fail(`invalid video finalize returned ${fakeComplete.status}`);
  log("13. invalid video rejected with:", String(fakeComplete.data.error || "").slice(0, 80));

  const badExt = await json("/api/uploads", {
    method: "POST",
    headers: { "content-type": "application/json", origin: HOST },
    body: JSON.stringify({ fileName: "notes.txt", size: 100, mime: "text/plain" }),
  });
  if (badExt.status !== 400) fail(`bad extension returned ${badExt.status}`);
  log("14. invalid file type rejected at init");

  const page = await request(`/dashboard/projects/${projectId}`);
  if (page.status !== 200) fail(`project page returned ${page.status}`);
  const dash = await request("/dashboard");
  if (dash.status !== 200) fail(`dashboard returned ${dash.status}`);
  log("15. authenticated dashboard + project pages render (200)");

  console.log("\nALL CHECKS PASSED");
}

main().catch((error) => {
  console.error("TEST ERROR", error);
  process.exit(1);
});
