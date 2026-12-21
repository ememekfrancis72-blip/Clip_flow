import crypto from "node:crypto";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getRole } from "@/lib/entitlements";
import { fail, json } from "@/lib/api";
import { renderPreflight } from "@/lib/ffmpeg";

/**
 * Worker health snapshot: who is alive, queue depth, active jobs and memory.
 * Allowed with the worker bearer secret (WORKER_SECRET) or an admin session.
 */
export async function GET(req: Request) {
  const secret = process.env.WORKER_SECRET;
  const header = req.headers.get("authorization") ?? "";
  const provided = header.replace(/^Bearer\s+/i, "");
  let allowed = false;
  if (secret && provided) {
    const a = Buffer.from(provided);
    const b = Buffer.from(secret);
    allowed = a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  if (!allowed) {
    const user = await getCurrentUser();
    if (user) {
      const role = getRole(user.id);
      allowed = ["founder", "super_admin", "support", "internal_tester"].includes(role);
    }
    if (!allowed) return fail("Unauthorized", 401);
  }
  const db = getDb();
  const workers = db.prepare("SELECT * FROM worker_heartbeats ORDER BY last_seen_at DESC LIMIT 20").all() as Array<
    Record<string, unknown>
  >;
  const queue = db
    .prepare("SELECT status, COUNT(*) AS count FROM processing_jobs GROUP BY status")
    .all() as Array<{ status: string; count: number }>;
  const oldest = db
    .prepare("SELECT id, type, stage, attempts, created_at, run_after FROM processing_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 5")
    .all();
  const current = db
    .prepare("SELECT id, type, stage, progress, detail, attempts, worker_id, heartbeat_at FROM processing_jobs WHERE status = 'processing' ORDER BY updated_at DESC LIMIT 20")
    .all();
  // Rendering dependencies must be visible before a user submits a video.
  const render = renderPreflight();
  return json({
    now: new Date().toISOString(),
    render: { ok: render.ok, issues: render.issues, ffmpeg: render.ffmpeg, fontsDir: render.fonts.dir, fontsSource: render.fonts.source },
    workers: workers.map((w) => ({ ...w, alive: Boolean(w.last_seen_at && Date.now() - new Date(String(w.last_seen_at)).getTime() < 120_000) })),
    queue: Object.fromEntries(queue.map((r) => [r.status, Number(r.count)])),
    oldestQueued: oldest,
    processing: current,
  });
}
