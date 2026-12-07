import crypto from "node:crypto";
import { config } from "@/lib/config";
import { fail, json } from "@/lib/api";
import { runExternalJob } from "@/lib/queue";

/**
 * External worker adapter. A long-running container calls this endpoint in a
 * loop with `Authorization: Bearer $WORKER_SECRET`. Each call claims at most
 * one queued job, so scaling is controlled by the number of workers.
 */
export async function POST(req: Request) {
  const secret = process.env.WORKER_SECRET;
  if (!secret) return fail("WORKER_SECRET is not configured on this server.", 503);
  const header = req.headers.get("authorization") ?? "";
  const provided = header.replace(/^Bearer\s+/i, "");
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return fail("Invalid worker credentials.", 401);
  }
  const result = await runExternalJob();
  return json({ ...result, workerMode: config.workerMode });
}
