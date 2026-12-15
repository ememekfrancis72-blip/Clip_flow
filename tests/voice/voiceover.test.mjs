import crypto from "node:crypto";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";

const port = 3012 + Math.floor(Math.random() * 40);
const base = `http://127.0.0.1:${port}`;
const dbPath = `/tmp/clipflow-voice-${process.pid}.db`;
const samplePath = `/tmp/clipflow-voice-sample-${process.pid}.mp4`;
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

const FFMPEG = process.env.FFMPEG_PATH || `${process.cwd()}/bin/ffmpeg`;
const FFPROBE = process.env.FFPROBE_PATH || `${process.cwd()}/bin/ffprobe`;
function runFfmpeg(args) {
  execFileSync(FFMPEG, args, { stdio: "ignore" });
}

// Build a tiny video with audio so upload, dubbing and timeline rendering all have media to work on.
runFfmpeg([
  "-y",
  "-f", "lavfi", "-i", "testsrc=duration=5:size=320x240:rate=30",
  "-f", "lavfi", "-i", "sine=frequency=1000:duration=5",
  "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", samplePath,
]);

const srt = `1
00:00:00,000 --> 00:00:05,000
Hello world this is a test video with spoken audio.
`;

for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });

const server = spawn("./node_modules/.bin/next", ["start", "-H", "127.0.0.1", "-p", String(port)], {
  env: {
    ...process.env,
    DATABASE_PATH: dbPath,
    FAKE_TTS: "1",
    DEFAULT_TTS_PROVIDER: "fake",
    FFMPEG_PATH: FFMPEG,
    FFPROBE_PATH: FFPROBE,
    APP_URL: base,
    WORKER_MODE: "inline",
  },
  stdio: "ignore",
});

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${base}/api/settings`);
      if (res.status < 500) return;
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Server did not become ready");
}

function cookieFrom(res) {
  return (res.headers.get("set-cookie") || "").split(";")[0];
}

async function jreq(path, options = {}, cookie = "") {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.cookie = cookie;
  if (options.body && !headers["content-type"] && !headers["Content-Type"]) {
    headers["content-type"] = "application/json";
  }
  if (options.body && headers["content-type"] === "application/json") headers.origin = new URL(base).host ? base : base;
  const res = await fetch(base + path, { ...options, headers });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
  return { status: res.status, data, res };
}

async function poll(fn, timeoutMs = 120000, intervalMs = 1000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const out = await fn();
    if (out.done) return out;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return { done: false, timeout: true };
}

let db;
try {
  await waitForServer();

  // 1. Sign up.
  const signup = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", origin: base },
    body: JSON.stringify({ name: "Voice Test", email: `voicetest-${Date.now()}@example.com`, password: "Password123" }),
  });
  const cookie = cookieFrom(signup);
  const signupBody = await signup.json();
  check("signup", signup.status === 201 && Boolean(cookie), `status ${signup.status}`);
  const userId = signupBody.user.id;

  // Touch the dashboard so the inline worker is running before we queue jobs.
  await fetch(`${base}/dashboard`, { headers: { Cookie: cookie } });

  // 2. Upload a small video with a manual transcript.
  const size = fs.statSync(samplePath).size;
  const init = await fetch(`${base}/api/uploads`, {
    method: "POST",
    headers: { "Content-Type": "application/json", origin: base, Cookie: cookie },
    body: JSON.stringify({ fileName: "sample.mp4", size, mime: "video/mp4", transcript: srt }),
  });
  const initData = await init.json();
  check("upload init", init.status === 201, `status ${init.status}`);
  const uploadId = initData.uploadId;
  const projectId = initData.projectId;
  const totalChunks = initData.totalChunks;
  const fd = fs.openSync(samplePath, "r");
  for (let i = 0; i < totalChunks; i += 1) {
    const length = Math.min(6 * 1024 * 1024, size - i * 6 * 1024 * 1024);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, i * 6 * 1024 * 1024);
    const res = await fetch(`${base}/api/uploads/${uploadId}?index=${i}`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream", origin: base, Cookie: cookie },
      body: buffer,
    });
    if (!res.ok) throw new Error(`chunk ${i} failed: ${res.status}`);
  }
  fs.closeSync(fd);
  const complete = await fetch(`${base}/api/uploads/${uploadId}/complete`, {
    method: "POST",
    headers: { origin: base, Cookie: cookie },
    body: JSON.stringify({}),
  });
  const completeData = await complete.json();
  check("upload complete", complete.status === 201, `status ${complete.status}`);

  // 3. Wait for project processing.
  const projectDone = await poll(async () => {
    const r = await jreq(`/api/projects/${projectId}`, {}, cookie);
    if (r.status !== 200) return { done: false };
    const status = r.data.project?.status;
    if (status === "completed" || status === "failed") return { done: true, data: r.data };
    return { done: false };
  }, 180000, 1500);
  check("project processing", projectDone.done && projectDone.data?.project?.status === "completed", projectDone.data?.project?.status);
  const projectData = projectDone.data;
  const clipId = projectData.clips?.[0]?.id;
  check("clip created", Boolean(clipId), clipId || "no clip");

  // 4. Narrator voiceover.
  const narCreate = await jreq("/api/voiceovers", {
    method: "POST",
    headers: { origin: base, Cookie: cookie },
    body: JSON.stringify({
      mode: "narrator",
      title: "Test narration",
      script: "Hello world. This is a fake narration test with enough words to generate audio.",
      provider: "fake",
      voiceId: "fake-default",
      language: "en",
      style: "natural",
      speed: 1,
    }),
  }, cookie);
  check("narrator create", narCreate.status === 201, `status ${narCreate.status}`);
  const narId = narCreate.data.voiceover?.id;
  await fetch(`${base}/dashboard`, { headers: { Cookie: cookie } });

  const narDone = await poll(async () => {
    const r = await jreq(`/api/voiceovers/${narId}`, {}, cookie);
    if (r.status !== 200) return { done: false };
    const status = r.data.voiceover?.status;
    if (status === "completed" || status === "failed") return { done: true, data: r.data };
    return { done: false };
  }, 120000, 1000);
  check("narrator generation", narDone.done && narDone.data?.voiceover?.status === "completed", narDone.data?.voiceover?.status || narDone.data?.voiceover?.error);
  const narAudioKey = narDone.data?.voiceover?.audio_key;
  check("narrator audio key", Boolean(narAudioKey), narAudioKey || "");

  // Download narrator audio.
  if (narAudioKey) {
    const urlRes = await jreq(`/api/voice/audio-url?key=${encodeURIComponent(narAudioKey)}`, {}, cookie);
    const audioUrl = urlRes.data.url.startsWith("http") ? urlRes.data.url : base + urlRes.data.url;
    const audioRes = await fetch(audioUrl);
    const audioBuf = Buffer.from(await audioRes.arrayBuffer());
    fs.writeFileSync(`/tmp/clipflow-nar-${process.pid}.mp3`, audioBuf);
    check("narrator audio download", audioRes.ok && audioBuf.length > 0, `${audioBuf.length} bytes`);
    try {
      const probe = JSON.parse(execFileSync(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", `/tmp/clipflow-nar-${process.pid}.mp3`]).toString());
      const dur = Number(probe.format?.duration);
      check("narrator audio duration", dur > 0, `${dur}s`);
    } catch (e) {
      check("narrator audio duration", false, e.message);
    }
  }

  // 5. Segment regeneration.
  const segs = narDone.data.segments || (await jreq(`/api/voiceovers/${narId}`, {}, cookie)).data.segments;
  const firstSeg = segs?.[0];
  if (firstSeg) {
    const regen = await jreq(`/api/voiceovers/${narId}/segments/${firstSeg.id}/regenerate`, {
      method: "POST",
      headers: { origin: base, Cookie: cookie },
      body: JSON.stringify({ text: "Regenerated segment text for the integration test." }),
    }, cookie);
    check("segment regeneration", regen.status === 200, `status ${regen.status}`);
    const afterRegen = await jreq(`/api/voiceovers/${narId}`, {}, cookie);
    check("regenerated audio key", Boolean(afterRegen.data.voiceover?.audio_key), afterRegen.data.voiceover?.audio_key || "");
  } else {
    check("segment regeneration", false, "no segments");
  }

  // 6. Dubbing.
  const dubCreate = await jreq("/api/voiceovers", {
    method: "POST",
    headers: { origin: base, Cookie: cookie },
    body: JSON.stringify({
      mode: "dub",
      title: "Test dub",
      projectId,
      provider: "fake",
      voiceId: "fake-default",
      language: "en",
      settings: { keepOriginal: true, originalVolume: 0.15, speechVolume: 1, ducking: false },
    }),
  }, cookie);
  check("dub create", dubCreate.status === 201, `status ${dubCreate.status}`);
  const dubId = dubCreate.data.voiceover?.id;
  await fetch(`${base}/dashboard`, { headers: { Cookie: cookie } });

  const dubDone = await poll(async () => {
    const r = await jreq(`/api/voiceovers/${dubId}`, {}, cookie);
    if (r.status !== 200) return { done: false };
    const status = r.data.voiceover?.status;
    if (status === "completed" || status === "failed") return { done: true, data: r.data };
    return { done: false };
  }, 180000, 1500);
  check("dubbing generation", dubDone.done && dubDone.data?.voiceover?.status === "completed", dubDone.data?.voiceover?.status || dubDone.data?.voiceover?.error);
  const dubAudioKey = dubDone.data?.voiceover?.audio_key;

  // 7. Dub export.
  if (dubId) {
    const exportRes = await jreq(`/api/voiceovers/${dubId}/export`, {
      method: "POST",
      headers: { origin: base, Cookie: cookie },
      body: JSON.stringify({}),
    }, cookie);
    check("dub export", exportRes.status === 200, `status ${exportRes.status}`);
    if (exportRes.status === 200) {
      const mediaRes = await fetch(exportRes.data.url.startsWith("http") ? exportRes.data.url : base + exportRes.data.url);
      const buf = Buffer.from(await mediaRes.arrayBuffer());
      fs.writeFileSync(`/tmp/clipflow-dub-${process.pid}.mp4`, buf);
      check("dub export download", mediaRes.ok && buf.length > 0, `${buf.length} bytes`);
      try {
        const probe = JSON.parse(execFileSync(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", `/tmp/clipflow-dub-${process.pid}.mp4`]).toString());
        const hasVideo = probe.streams?.some((s) => s.codec_type === "video");
        const hasAudio = probe.streams?.some((s) => s.codec_type === "audio");
        check("dub export media", hasVideo && hasAudio, `video=${hasVideo} audio=${hasAudio}`);
      } catch (e) {
        check("dub export media", false, e.message);
      }
    }
  }

  // 8. Timeline rendering with audio track.
  if (clipId && narAudioKey) {
    const patch = await jreq(`/api/clips/${clipId}`, {
      method: "PATCH",
      headers: { origin: base, Cookie: cookie },
      body: JSON.stringify({
        audioTracks: [
          {
            key: narAudioKey,
            label: "AI voiceover",
            volume: 1,
            startSec: 0,
            duration: narDone.data.voiceover?.audio_duration || 2,
          },
        ],
      }),
    }, cookie);
    check("clip audio track patch", patch.status === 200, `status ${patch.status}`);
    const jobId = patch.data?.jobId;
    if (jobId) {
      const renderDone = await poll(async () => {
        const r = await jreq(`/api/jobs/${jobId}`, {}, cookie);
        if (r.status !== 200) return { done: false };
        const status = r.data.job?.status;
        if (status === "completed" || status === "failed") return { done: true, data: r.data };
        return { done: false };
      }, 180000, 1500);
      check("timeline render", renderDone.done && renderDone.data?.job?.status === "completed", renderDone.data?.job?.status || renderDone.data?.job?.error);
      if (renderDone.done && renderDone.data?.job?.status === "completed") {
        const clipRes = await jreq(`/api/clips/${clipId}`, {}, cookie);
        const videoUrl = clipRes.data.clip?.videoUrl;
        if (videoUrl) {
          const mediaRes = await fetch(videoUrl.startsWith("http") ? videoUrl : base + videoUrl);
          const buf = Buffer.from(await mediaRes.arrayBuffer());
          fs.writeFileSync(`/tmp/clipflow-render-${process.pid}.mp4`, buf);
          check("rendered clip download", mediaRes.ok && buf.length > 0, `${buf.length} bytes`);
          try {
            const probe = JSON.parse(execFileSync(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", `/tmp/clipflow-render-${process.pid}.mp4`]).toString());
            const hasAudio = probe.streams?.some((s) => s.codec_type === "audio");
            check("rendered clip has audio", hasAudio, `audio=${hasAudio}`);
          } catch (e) {
            check("rendered clip has audio", false, e.message);
          }
        }
      }
    } else {
      check("timeline render", false, "no job id");
    }
  }

  // 9. Caption export (SRT).
  if (narId) {
    const cap = await fetch(`${base}/api/voiceovers/${narId}/captions?format=srt`, { headers: { Cookie: cookie } });
    const capText = await cap.text();
    check("caption srt export", cap.ok && capText.includes("-->"), `${cap.status} ${capText.slice(0, 40)}`);
  }

  // 10. SSE progress stream returns completed state.
  if (narId) {
    const evRes = await fetch(`${base}/api/voiceovers/${narId}/events`, { headers: { Cookie: cookie } });
    const reader = evRes.body.getReader();
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value || new Uint8Array());
    reader.cancel();
    check("events stream", evRes.ok && chunk.includes("data:"), `${evRes.status}`);
  }

  // 11. Voice preview caching.
  const prev1 = await jreq("/api/voice/preview?provider=fake&voiceId=fake-default", {}, cookie);
  const prev2 = await jreq("/api/voice/preview?provider=fake&voiceId=fake-default", {}, cookie);
  check("voice preview cached", prev1.status === 200 && prev2.status === 200 && prev2.data.cached === true, `cached=${prev2.data?.cached}`);

  // 12. Batch creation.
  const batch = await jreq("/api/voiceovers/batch", {
    method: "POST",
    headers: { origin: base, Cookie: cookie },
    body: JSON.stringify({
      items: [
        { mode: "narrator", script: "Batch one.", provider: "fake", voiceId: "fake-default", language: "en" },
        { mode: "narrator", script: "Batch two.", provider: "fake", voiceId: "fake-default", language: "en" },
      ],
    }),
  }, cookie);
  check("batch create", batch.status === 201 && batch.data?.queued === 2, `queued=${batch.data?.queued}`);
} finally {
  db?.close();
  server.kill("SIGTERM");
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });
  try { fs.rmSync(samplePath, { force: true }); } catch {}
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
