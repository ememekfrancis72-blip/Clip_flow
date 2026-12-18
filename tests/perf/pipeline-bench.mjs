#!/usr/bin/env node
/**
 * Isolated pipeline benchmark. Runs the real processing pipeline against
 * synthetic videos with local mock transcription and LLM endpoints, so the
 * numbers measure ClipFlow's own work (FFmpeg, queue, DB, caching), not
 * third-party API latency.
 *
 * Usage:
 *   rm -rf /tmp/benchbuild && npx tsc --outDir /tmp/benchbuild --rootDir lib \
 *     --module commonjs --moduleResolution node --target ES2022 --esModuleInterop \
 *     --skipLibCheck --strict lib/pipeline.ts lib/queue.ts lib/ffmpeg.ts \
 *     lib/transcribe.ts lib/moments.ts lib/import-video.ts lib/google-drive.ts lib/reframe.ts
 *   BENCH_LABEL=before node tests/perf/pipeline-bench.mjs
 *
 * Requires /tmp/bench-media/{small,v10,v30,v60}.mp4 and FFPEG_PATH/FFPROBE_PATH.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");
const BUILD = process.env.BENCH_BUILD || "/tmp/benchbuild";
const MEDIA = process.env.BENCH_MEDIA || "/tmp/bench-media";
const DB_DIR = "/tmp/bench-db";
const STORAGE_DIR = "/tmp/bench-storage";
const LABEL = process.env.BENCH_LABEL || "run";
const TRANSCRIBE_MS = Number(process.env.BENCH_TRANSCRIBE_MS || 500);
const LLM_MS = Number(process.env.BENCH_LLM_MS || 400);
const PIPE = process.env.BENCH_PIPE === "1";

function log(...args) {
  console.log(...args);
}

function verboseTranscript() {
  // A plausible transcript: 60 segments over 600s with word timings inside.
  const segments = [];
  const words = [];
  const lines = [
    "Here is the thing nobody tells you about building a product.",
    "Most people think the secret is working harder every single day.",
    "Turns out the real lesson is choosing the one problem that matters.",
    "I remember when I lost my first customer because I ignored support.",
    "The reason that hurt was simple: I never asked what they needed.",
    "So the point is this, build for people who already trust you.",
  ];
  for (let i = 0; i < 60; i += 1) {
    const start = i * 10;
    const end = start + 9.2;
    const text = lines[i % lines.length];
    const tokens = text.split(" ");
    const segWords = [];
    const share = (end - start) / tokens.length;
    for (let w = 0; w < tokens.length; w += 1) {
      segWords.push({ word: ` ${tokens[w]}`, start: +(start + w * share).toFixed(2), end: +(start + (w + 1) * share).toFixed(2) });
    }
    segments.push({ start, end, text });
    words.push(...segWords);
  }
  return { text: segments.map((s) => s.text).join(" "), language: "en", segments, words };
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

function startMocks() {
  const stats = { transcribeCalls: 0, transcribeInFlight: 0, transcribeMaxInFlight: 0, llmCalls: 0, llmInFlight: 0, llmMaxInFlight: 0 };
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req).catch(() => Buffer.alloc(0));
    if (req.url.endsWith("/audio/transcriptions")) {
      stats.transcribeCalls += 1;
      stats.transcribeInFlight += 1;
      stats.transcribeMaxInFlight = Math.max(stats.transcribeMaxInFlight, stats.transcribeInFlight);
      // Latency scales with uploaded audio size (real providers take longer for
      // longer audio). ~4 KB of compressed speech audio per millisecond of work.
      const scaled = 250 + Math.round(Math.min(4 * 1024 * 1024, body.length) / 4000);
      await new Promise((r) => setTimeout(r, Math.max(300, scaled)));
      stats.transcribeInFlight -= 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(verboseTranscript()));
      return;
    }
    if (req.url.endsWith("/chat/completions")) {
      stats.llmCalls += 1;
      stats.llmInFlight += 1;
      stats.llmMaxInFlight = Math.max(stats.llmMaxInFlight, stats.llmInFlight);
      await new Promise((r) => setTimeout(r, LLM_MS));
      stats.llmInFlight -= 1;
      let prompt = "";
      try {
        const parsed = JSON.parse(body.toString("utf8"));
        prompt = parsed.messages?.map((m) => m.content).join("\n") ?? "";
      } catch {}
      let duration = 600;
      const m = /video is ([\d.]+) seconds long/i.exec(prompt) || /Video duration: ([\d.]+)s/i.exec(prompt);
      if (m) duration = Number(m[1]);
      const clips = [];
      const len = Math.min(22, Math.max(8, duration - 2));
      const starts = duration > 60 ? [duration * 0.15, duration * 0.45, duration * 0.75] : [0, Math.max(0, duration - len)];
      for (let i = 0; i < starts.length; i += 1) {
        const start = Math.min(Math.max(0, starts[i]), Math.max(0, duration - len - 0.5));
        clips.push({
          start: +start.toFixed(2),
          end: +(start + len).toFixed(2),
          title: `Benchmark moment ${i + 1}`,
          description: "A synthetic clip for benchmarking.",
          reason: "Sample candidate",
          score: 90 - i * 5,
          promptMatch: 85,
          engagement: 80,
          emotional: 70,
          storytelling: 75,
          hook: 80,
          context: 75,
          visual: 60,
        });
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ clips, candidates: clips }) } }], usage: { total_tokens: 1000 } }));
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, stats })));
}

function mediaFile(name) {
  return path.join(MEDIA, `${name}.mp4`);
}

async function main() {
  if (!fs.existsSync(mediaFile("v10"))) {
    console.error("Missing benchmark media. Generate /tmp/bench-media first.");
    process.exit(1);
  }
  fs.rmSync(DB_DIR, { recursive: true, force: true });
  fs.rmSync(STORAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(DB_DIR, { recursive: true });
  const { server, port, stats } = await startMocks();

  for (const key of ["GROQ_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "WHISPER_CMD"]) delete process.env[key];
  Object.assign(process.env, {
    DATABASE_PATH: path.join(DB_DIR, "bench.db"),
    STORAGE_DIR,
    WORKER_MODE: "external",
    TRANSCRIPTION_API_KEY: "bench-key",
    TRANSCRIPTION_BASE_URL: `http://127.0.0.1:${port}/v1`,
    TRANSCRIPTION_MODEL: "bench-whisper",
    DEEPSEEK_API_KEY: "bench-key",
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${port}/v1`,
    DEEPSEEK_MODEL: "bench-llm",
    FFMPEG_PATH: path.join(ROOT, "bin/ffmpeg"),
    FFPROBE_PATH: path.join(ROOT, "bin/ffprobe"),
    SIGNING_SECRET: "bench-secret",
    APP_URL: "http://127.0.0.1:3002",
    NODE_ENV: "test",
  });

  const dbMod = require(path.join(BUILD, "db.js"));
  const storage = require(path.join(BUILD, "storage.js"));
  const ffmpeg = require(path.join(BUILD, "ffmpeg.js"));
  const pipeline = require(path.join(BUILD, "pipeline.js"));
  const { getDb, now, uid } = dbMod;
  const db = getDb();

  const userId = "bench-user";
  db.prepare("INSERT INTO users (id, email, name, password_hash, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    userId, "bench@example.com", "Bench", "x", "premium", now(),
  );
  db.prepare("INSERT INTO internal_access (id, user_id, role, granted_by, created_at, active, reason) VALUES (?, ?, 'internal_tester', 'bench', ?, 1, 'bench')").run(uid(), userId, now());
  for (const key of ["ai_analysis", "ai_transcription", "ai_agent"]) {
    db.prepare("INSERT OR REPLACE INTO feature_flags (key, name, description, enabled, allowed_roles, updated_at) VALUES (?, ?, '', 1, '[]', ?)").run(key, key, now());
  }

  const results = { label: LABEL, env: { transcribeMs: TRANSCRIBE_MS, llmMs: LLM_MS }, runs: {}, micro: {}, stats };

  async function timeMicro(name, fn) {
    const t = Date.now();
    const value = await fn();
    results.micro[name] = Date.now() - t;
    return value;
  }

  // Micro timings on the 10-minute and 60-minute files.
  const v10 = mediaFile("v10");
  const v60 = mediaFile("v60");
  await timeMicro("probe_v10_ms", () => ffmpeg.probe(v10));
  const audio10 = workFile("micro", "audio10.flac");
  await timeMicro("extractAudio_v10_ms", () => ffmpeg.extractAudio(v10, audio10));
  let audio10Analysis;
  await timeMicro("analyzeAudio_v10_source_ms", async () => { audio10Analysis = await ffmpeg.analyzeAudio(v10); });
  try { await timeMicro("analyzeAudio_v10_extracted_ms", async () => { await ffmpeg.analyzeAudio(audio10); }); } catch { results.micro.analyzeAudio_v10_extracted_ms = -1; }
  await timeMicro("analyzeAudio_v60_source_ms", async () => { await ffmpeg.analyzeAudio(v60); });
  const thumb = workFile("micro", "thumb.jpg");
  await timeMicro("thumbnail_v10_ms", () => ffmpeg.makeThumbnail(v10, 3, thumb));
  fs.rmSync(path.join(STORAGE_DIR, "work", "micro"), { recursive: true, force: true });

  function workFile(dir, name) {
    const p = path.join(STORAGE_DIR, "work", dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    return p;
  }

  async function runProject(name, file, opts = {}) {
    const projectId = uid();
    const jobId = uid();
    const sourceKey = `uploads/${userId}/${projectId}/source.mp4`;
    const source = storage.resolveKey(sourceKey);
    storage.ensureParent(source);
    if (opts.link) fs.linkSync(file, source);
    else fs.copyFileSync(file, source);
    const stat = fs.statSync(file);
    db.prepare(
      `INSERT INTO projects (id, user_id, title, source_type, original_video_key, file_size, status, clip_length, clip_count, aspect_ratio, caption_preset, created_at, updated_at)
       VALUES (?, ?, ?, 'upload', ?, ?, 'queued', ?, ?, '9:16', 'bold', ?, ?)`,
    ).run(projectId, userId, name, sourceKey, stat.size, "15-30", opts.clips ?? 2, now(), now());
    db.prepare(
      `INSERT INTO processing_jobs (id, project_id, user_id, type, status, stage, progress, created_at, updated_at)
       VALUES (?, ?, ?, 'process', 'queued', 'queued', 0, ?, ?)`,
    ).run(jobId, projectId, userId, now(), now());

    const stageLog = [];
    let lastStage = "";
    const started = Date.now();
    const poll = setInterval(() => {
      try {
        const row = db.prepare("SELECT stage, progress, status FROM processing_jobs WHERE id = ?").get(jobId);
        if (row && row.stage !== lastStage) {
          lastStage = row.stage;
          stageLog.push({ stage: row.stage, atMs: Date.now() - started, progress: row.progress });
        }
      } catch {}
    }, 100);
    let error = null;
    try {
      await pipeline.processProjectJob(jobId);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    clearInterval(poll);
    const totalMs = Date.now() - started;
    const clips = db.prepare("SELECT id, start_time, end_time, status, video_key, thumbnail_key FROM clips WHERE project_id = ?").all(projectId);
    const job = db.prepare("SELECT status, stage, progress, error_message FROM processing_jobs WHERE id = ?").get(jobId);
    const project = db.prepare("SELECT status, duration, error_message FROM projects WHERE id = ?").get(projectId);
    const out = {
      totalMs,
      error,
      job,
      projectStatus: project?.status,
      clips: clips.length,
      rendered: clips.filter((c) => c.status === "rendered" && c.video_key && fs.existsSync(storage.resolveKey(c.video_key))).length,
      transcript: db.prepare("SELECT provider, alignment FROM transcripts WHERE project_id = ?").get(projectId) ?? null,
      stages: stageLog,
    };
    if (opts.keepProject) out.projectId = projectId;
    results.runs[name] = out;
    log(`${name.padEnd(16)} total=${totalMs}ms clips=${out.rendered}/${out.clips} status=${job?.status}${error ? ` error=${error.slice(0, 80)}` : ""}`);
  }

  await runProject("small_15s", mediaFile("small"), { link: true });
  await runProject("small_15s_repeat", mediaFile("small"), { link: true });
  await runProject("v10_10min", v10, { link: true, keepProject: true });
  {
    if (fs.existsSync(v60)) {
      await runProject("v30_30min", mediaFile("v30"), { link: true });
      await runProject("v60_60min", v60, { link: true });
      // Repeat the 10-minute source to measure cache reuse on a new project.
      await runProject("v10_repeat", v10, { link: true });
      // Retry the same project pipeline (simulates a retry after failure/completion).
      const first = results.runs.v10_10min;
      if (first?.projectId) {
        const jobId = uid();
        db.prepare(
          `INSERT INTO processing_jobs (id, project_id, user_id, type, status, stage, progress, created_at, updated_at)
           VALUES (?, ?, ?, 'process', 'queued', 'queued', 0, ?, ?)`,
        ).run(jobId, first.projectId, userId, now(), now());
        const t = Date.now();
        let err = null;
        try { await pipeline.processProjectJob(jobId); } catch (e) { err = (e instanceof Error ? e.message : String(e)).slice(0, 100); }
        results.runs.v10_retry_same_project = { totalMs: Date.now() - t, error: err };
        log(`v10_retry_same   total=${results.runs.v10_retry_same_project.totalMs}ms${err ? ` error=${err}` : ""}`);
      }
    }
  }

  fs.writeFileSync(`/tmp/bench-pipeline-${LABEL}.json`, JSON.stringify(results, null, 2));
  log(`transcription calls=${stats.transcribeCalls} maxParallel=${stats.transcribeMaxInFlight} llmCalls=${stats.llmCalls} llmMaxParallel=${stats.llmMaxInFlight}`);
  log(`saved /tmp/bench-pipeline-${LABEL}.json`);
  server.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
