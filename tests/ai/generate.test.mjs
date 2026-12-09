import fs from "node:fs";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";

const port = 3060 + Math.floor(Math.random() * 30);
const base = `http://127.0.0.1:${port}`;
const dbPath = `/tmp/clipflow-gen-${process.pid}.db`;
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });

const server = spawn("./node_modules/.bin/next", ["start", "-H", "127.0.0.1", "-p", String(port)], {
  env: { ...process.env, DATABASE_PATH: dbPath, OPENAI_API_KEY: "sk-fake-invalid", APP_URL: base },
  stdio: "ignore",
});

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${base}/api/settings`);
      if (res.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("Server did not become ready");
}

let failed = false;
try {
  await waitForServer();

  // unauth guard
  const u = await fetch(`${base}/api/ai/analysis/nope/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  check("generate unauth -> 401", u.status === 401, `status ${u.status}`);

  // signup
  const signup = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: `gentest${Date.now()}@example.com`, password: "Password123", name: "Gen Test" }),
  });
  const cookie = (signup.headers.get("set-cookie") || "").split(";")[0];
  const signupJson = await signup.json().catch(() => ({}));
  check("signup", signup.status === 201 && Boolean(cookie), `status ${signup.status}`);

  // open db and find user id
  const db = new DatabaseSync(dbPath);
  const userRow = db.prepare("SELECT id FROM users ORDER BY created_at DESC LIMIT 1").get();
  // fallback: last user
  const userId = userRow?.id;
  check("user id found", Boolean(userId), String(userId));

  const now = new Date().toISOString();
  const projectId = crypto.randomUUID();
  const analysisId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO projects (id, user_id, title, source_type, status, clip_length, clip_count, aspect_ratio, caption_preset, analysis_start, analysis_end, min_clip_duration, max_clip_duration, duration, created_at, updated_at)
     VALUES (?, ?, ?, 'url', 'queued', 'auto', 5, '9:16', 'bold', 30, 90, 10, 20, 120, ?, ?)`,
  ).run(projectId, userId, "Gen Test Project", now, now);

  db.prepare(
    `INSERT INTO ai_analyses (id, project_id, user_id, prompt, settings, status, stage, progress, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'completed', 'completed', 100, ?, ?)`,
  ).run(analysisId, projectId, userId, "test", JSON.stringify({ aspectRatio: "9:16" }), now, now);

  const c1 = crypto.randomUUID();
  const c2 = crypto.randomUUID();
  db.prepare(
    `INSERT INTO ai_candidates (id, analysis_id, start_time, end_time, title, description, reason, overall, selected, created_at)
     VALUES (?, ?, ?, ?, ?, '', '', 80, 1, ?)`,
  ).run(c1, analysisId, 35, 38, "short", now);
  db.prepare(
    `INSERT INTO ai_candidates (id, analysis_id, start_time, end_time, title, description, reason, overall, selected, created_at)
     VALUES (?, ?, ?, ?, ?, '', '', 70, 1, ?)`,
  ).run(c2, analysisId, 40, 80, "long", now);

  const genRes = await fetch(`${base}/api/ai/analysis/${analysisId}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({}),
  });
  const genJson = await genRes.json().catch(() => ({}));
  check("generate -> 200", genRes.status === 200, `status ${genRes.status} ${JSON.stringify(genJson)}`);
  check("created 2 clips", Array.isArray(genJson.created) && genJson.created.length === 2, `created ${genJson.created?.length}`);

  const clips = db.prepare("SELECT start_time, end_time FROM clips WHERE project_id = ?").all(projectId);
  check("2 clip rows", clips.length === 2, `count ${clips.length}`);

  let allInRange = true;
  let minOk = true;
  let maxOk = true;
  for (const cl of clips) {
    if (cl.start_time < 30 || cl.end_time > 90) allInRange = false;
    const dur = cl.end_time - cl.start_time;
    if (dur < 10 - 1e-6) minOk = false;
    if (dur > 20 + 1e-6) maxOk = false;
  }
  check("all clips within analysis range", allInRange, JSON.stringify(clips));
  check("min clip duration enforced", minOk, JSON.stringify(clips));
  check("max clip duration enforced", maxOk, JSON.stringify(clips));

  db.close();
} catch (error) {
  failed = true;
  console.error("Test error:", error);
} finally {
  server.kill();
}

const passCount = results.filter((r) => r.pass).length;
console.log(`\n${passCount}/${results.length} checks passed`);
process.exit(failed || passCount !== results.length ? 1 : 0);
