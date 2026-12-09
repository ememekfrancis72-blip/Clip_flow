/**
 * AI API smoke tests. Boots the production build on a spare port with an
 * isolated database and a fake OpenAI key. Exercises auth guards and basic
 * route shapes without requiring a real video or a live LLM.
 *
 * Run after `npm run build`:  npm run test:ai-api
 */
import fs from "node:fs";
import { spawn } from "node:child_process";

const port = 3050 + Math.floor(Math.random() * 40);
const base = `http://127.0.0.1:${port}`;
const dbPath = `/tmp/clipflow-ai-${process.pid}.db`;
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });

const server = spawn(
  "./node_modules/.bin/next",
  ["start", "-H", "127.0.0.1", "-p", String(port)],
  {
    env: {
      ...process.env,
      DATABASE_PATH: dbPath,
      OPENAI_API_KEY: "sk-fake-invalid",
      OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
      APP_URL: base,
    },
    stdio: "ignore",
  },
);

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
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

let failed = false;
try {
  await waitForServer();

  // unauthenticated guards
  const a1 = await fetch(`${base}/api/ai/analysis?projectId=foo`);
  check("GET analysis unauth -> 401", a1.status === 401, `status ${a1.status}`);

  const a2 = await fetch(`${base}/api/ai/analyze`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId: "foo" }) });
  check("POST analyze unauth -> 401", a2.status === 401, `status ${a2.status}`);

  const a3 = await fetch(`${base}/api/ai/analysis/foo/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ candidateIds: [] }) });
  check("POST generate unauth -> 401", a3.status === 401, `status ${a3.status}`);

  // signup then authed invalid project
  const signup = await fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "aitest@example.com", password: "Password123", name: "AI Test" }),
  });
  const cookie = (signup.headers.get("set-cookie") || "").split(";")[0];
  check("signup", signup.status === 201 && Boolean(cookie), `status ${signup.status}`);

  const r1 = await fetch(`${base}/api/ai/analysis?projectId=does-not-exist`, { headers: { Cookie: cookie } });
  const b1 = await r1.json().catch(() => ({}));
  check("GET analysis unknown project -> 200 with null", r1.status === 200 && b1.analysis === null, `status ${r1.status}`);

  const r2 = await fetch(`${base}/api/ai/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ projectId: "does-not-exist", settings: { prompt: "hi" } }),
  });
  check("POST analyze unknown project -> non-2xx", r2.status >= 400, `status ${r2.status}`);

} catch (error) {
  failed = true;
  console.error("Test error:", error);
} finally {
  server.kill();
}

const passCount = results.filter((r) => r.pass).length;
console.log(`\n${passCount}/${results.length} checks passed`);
process.exit(failed || passCount !== results.length ? 1 : 0);
